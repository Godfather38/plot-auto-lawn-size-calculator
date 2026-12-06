/* Lawn model for the browser. No key. Pictures: USDA NAIP (public domain), colour + near-infrared.
   LawnModel.load({modelUrl, ortPath}) once, then LawnModel.measure(parcelGeoJSON) per lot.
   Returns visible lawn, ground hidden under trees (unverified), and whether to ask the customer about shade. */
(function (g) {
  'use strict';
  const NAIP = 'https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer/exportImage';
  const USE_BUILDINGS = true;   // model input: red, green, blue, near-infrared, mapped building outlines
  const R = 6378137, FT = 10.7639;
  let S = 512;   // picture size the model was trained at; set by load({size})
  const CLASSES = ['lawn', 'tree', 'house', 'pool/water', 'paved', 'car', 'bed/dirt', 'tree over roof or pavement'];
  const COLORS = [[40, 230, 70], [20, 110, 40], [230, 60, 60], [40, 150, 255], [170, 170, 170], [255, 230, 0], [170, 110, 50], [90, 90, 60]];
  let session = null, provider = '';
  const merc = ([lng, lat]) => [R * lng * Math.PI / 180, R * Math.asinh(Math.tan(lat * Math.PI / 180))];
  function rings(parcel) {
    const geom = parcel.geometry || parcel;
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) throw Error('Lot outline must be a Polygon or MultiPolygon');
    return geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  }
  // Same framing Plot uses: a square around the lot with a 10 m margin.
  function frame(polys) {
    const pts = polys.flatMap(p => p[0]).map(merc), lat = polys[0][0][0][1], scale = 1 / Math.cos(lat * Math.PI / 180);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const w = Math.min(...xs), e = Math.max(...xs), s = Math.min(...ys), n = Math.max(...ys);
    const half = Math.max(e - w, n - s, 24 * scale) / 2 + 10 * scale;
    if (half / scale > 115) throw Error('Lot is too large to measure from one picture');
    const cx = (w + e) / 2, cy = (s + n) / 2;
    return { bounds: [cx - half, cy - half, cx + half, cy + half], metresPerPixel: 2 * half / scale / S };
  }
  // One 512 px crop of the chosen bands, resampled by the USDA server exactly as it was for training.
  async function crop(bounds, bandIds, signal) {
    const q = new URLSearchParams({ f: 'image', bbox: bounds.join(','), bboxSR: '3857', imageSR: '3857', size: S + ',' + S, format: 'png24',
      adjustAspectRatio: 'false', interpolation: 'RSP_BilinearInterpolation', renderingRule: '{"rasterFunction":"None"}', bandIds });
    const r = await fetch(NAIP + '?' + q, { signal });
    if (!r.ok || !(r.headers.get('Content-Type') || '').startsWith('image/png')) throw Error('No picture is available for this lot');
    const c = new OffscreenCanvas(S, S), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(await createImageBitmap(await r.blob()), 0, 0, S, S);
    return { canvas: c, ctx };
  }
  // Colour and near-infrared together, one try each.
  async function photo(bounds, signal) {
    const [rgb, nir] = await Promise.all([crop(bounds, '0,1,2', signal), crop(bounds, '3,0,1', signal)]);
    return { canvas: rgb.canvas, ctx: rgb.ctx, nir: nir.ctx.getImageData(0, 0, S, S).data, zoom: 'NAIP' };
  }
  function lotMask(polys, bounds) {
    const c = new OffscreenCanvas(S, S), ctx = c.getContext('2d', { willReadFrequently: true }), [w, s, e, n] = bounds;
    const px = p => { const m = merc(p); return [(m[0] - w) * S / (e - w), (n - m[1]) * S / (n - s)]; };
    ctx.fillStyle = '#fff'; ctx.beginPath();
    for (const poly of polys) for (const ring of poly) { ring.forEach((p, i) => { const [x, y] = px(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); }
    ctx.fill('evenodd');
    const d = ctx.getImageData(0, 0, S, S).data, m = new Uint8Array(S * S);
    for (let i = 0; i < S * S; i++) m[i] = d[i * 4] > 127 ? 1 : 0;
    return m;
  }
  /* load() as soon as the page opens, so the wait is over before anyone clicks.
     threads: 'auto' = up to 4 when the page is served with the two isolation headers (see _headers), otherwise 1.
     serverUrl: address of the server copy of this model (server/measure.mjs). With it, route decides where the math runs:
       'browser', 'server', or 'auto' = first lot runs both and keeps whichever answers first, later lots use only the winner. */
  let loading = null, threadsUsed = 1, serverUrl = '', route = 'browser', winner = '';
  function load(opts = {}) { return loading || (loading = start(opts).catch(err => { loading = null; throw err; })); }
  async function start({ modelUrl, ortPath, size = 512, preferGpu = true, threads = 'auto', serverUrl: url = '', route: want } = {}) {
    S = size; serverUrl = url; route = want || (url ? 'auto' : 'browser');
    if (route === 'server') return { provider: 'server', threads: 0, route };
    if (!g.ort) throw Error('ONNX Runtime Web is not loaded');
    if (ortPath) g.ort.env.wasm.wasmPaths = new URL(ortPath, g.location.href).href;   // must be a full address
    const cores = navigator.hardwareConcurrency || 1;
    threadsUsed = g.crossOriginIsolated ? Math.max(1, Math.min(4, threads === 'auto' ? Math.ceil(cores / 2) : threads)) : 1;
    g.ort.env.wasm.numThreads = threadsUsed;
    g.ort.env.wasm.proxy = typeof document !== 'undefined' && !preferGpu;   // run the math off the page's main thread so the page never freezes
    const tries = preferGpu && navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
    for (const ep of tries) {
      try { session = await g.ort.InferenceSession.create(modelUrl, { executionProviders: [ep] }); provider = ep; return { provider, threads: threadsUsed, route }; }
      catch (err) { if (ep === tries[tries.length - 1]) throw err; }
    }
  }
  async function run(rgba, nir, bld, flip) {
    const n = S * S, C = USE_BUILDINGS ? 5 : 4, x = new Float32Array(C * n);
    for (let row = 0; row < S; row++) for (let col = 0; col < S; col++) {
      const from = row * S + (flip ? S - 1 - col : col), src = from * 4, dst = row * S + col;
      x[dst] = rgba[src] / 255; x[n + dst] = rgba[src + 1] / 255; x[2 * n + dst] = rgba[src + 2] / 255; x[3 * n + dst] = nir[src] / 255;
      if (USE_BUILDINGS) x[4 * n + dst] = bld[from];
    }
    const out = await session.run({ [session.inputNames[0]]: new g.ort.Tensor('float32', x, [1, C, S, S]) });
    return out[session.outputNames[0]].data;
  }
  // The math in this browser. Returns raw counts and the class map.
  async function local(polys, bounds, picture, flipAverage, buildings) {
    const pic = await picture, t = performance.now();
    const rgba = pic.ctx.getImageData(0, 0, S, S).data, n = S * S, C = CLASSES.length;
    const bld = buildings && buildings.length ? lotMask(buildings.flatMap(rings), bounds) : new Uint8Array(n);
    const a = await run(rgba, pic.nir, bld, false), b = flipAverage ? await run(rgba, pic.nir, bld, true) : null;
    const mask = lotMask(polys, bounds), label = new Uint8Array(n), count = new Float64Array(C + 1), p = new Float32Array(C);
    const soft = (arr, i, add) => {
      let m = -Infinity, z = 0; for (let c = 0; c < C; c++) m = Math.max(m, arr[c * n + i]);
      for (let c = 0; c < C; c++) z += Math.exp(arr[c * n + i] - m);
      for (let c = 0; c < C; c++) { const v = Math.exp(arr[c * n + i] - m) / z; p[c] = add ? p[c] + v : v; }
    };
    for (let row = 0; row < S; row++) for (let col = 0; col < S; col++) {
      const i = row * S + col;
      if (!mask[i]) continue;
      soft(a, i, false); if (b) soft(b, row * S + (S - 1 - col), true);
      let best = 0; for (let c = 1; c < C; c++) if (p[c] > p[best]) best = c;
      label[i] = best + 1; count[best + 1]++; count[0]++;
    }
    return { where: 'browser', label, count, modelMs: Math.round(performance.now() - t) };
  }
  async function measure(parcel, { signal, buildings = [], flipAverage = true } = {}) {
    const started = performance.now(), polys = rings(parcel), { bounds, metresPerPixel } = frame(polys);
    const browser = async () => {
      if (!loading) throw Error('Browser model unavailable');
      await loading;
      if (signal?.aborted) throw signal.reason;
      return local(polys, bounds, photo(bounds, signal), flipAverage, buildings);
    };
    const got = await browser();
    if (signal?.aborted) throw signal.reason;
    const { label, count } = got;
    const sqft = px => Math.round(px * metresPerPixel * metresPerPixel * FT);
    const areas = {}; CLASSES.forEach((name, c) => { areas[name] = sqft(count[c + 1]); });
    const lot = sqft(count[0]), underTrees = areas.tree, share = lot ? underTrees / lot : 0;
    return {
      lawnSqFt: areas.lawn, underTreesSqFt: underTrees, lotSqFt: lot, underTreesShare: share,
      areas, zoom: 'NAIP', provider, bounds: got.bounds || bounds, ranOn: got.where,
      ms: { total: Math.round(performance.now() - started), model: got.modelMs, server: got.serverMs || null },
      labels: label,
    };
  }
  g.LawnModel = { load, measure, CLASSES, COLORS };
})(globalThis);
