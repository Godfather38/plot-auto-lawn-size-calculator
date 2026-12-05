/* 70-epoch geometry and inference, kept identical to PlotAuto. */
import { readFile } from 'node:fs/promises';
import { parsePolygons } from './geometry.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { PNG } from 'pngjs';

const NAIP = 'https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer/exportImage';
const USE_BUILDINGS = true;   // model input: red, green, blue, near-infrared, mapped building outlines
const R = 6378137, FT = 10.7639, S = 512;
const CLASSES = ['lawn', 'tree', 'house', 'pool/water', 'paved', 'car', 'bed/dirt', 'tree over roof or pavement'];
const MODEL = process.env.PLOT_MODEL || new URL('../models/plotauto-naip-70.onnx', import.meta.url);
let ort = null, session = null, runtime = '';

const merc = ([lng, lat]) => [R * lng * Math.PI / 180, R * Math.asinh(Math.tan(lat * Math.PI / 180))];
function rings(parcel) {
  const geom = parcel.geometry || parcel;
  if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) throw Error('Lot outline must be a Polygon or MultiPolygon');
  return geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
}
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
export class PlotError extends Error {
  constructor(status,message,retryAfter=0) {super(message);this.status=status;this.retryAfter=retryAfter;}
}
function naipUrl(bounds,bandIds){
  const q=new URLSearchParams({f:'image',bbox:bounds.join(','),bboxSR:'3857',imageSR:'3857',size:S+','+S,format:'png24',adjustAspectRatio:'false',interpolation:'RSP_BilinearInterpolation',renderingRule:'{"rasterFunction":"None"}',bandIds});
  return NAIP+'?'+q;
}

function retryDelay(header) {
  if(!header) return 350+Math.random()*250;
  const secs=Number(header);
  return Math.max(0,Number.isFinite(secs)?secs*1000:Date.parse(header)-Date.now()) || 350;
}
async function cappedPng(r) {
  const cap = 2_000_000;
  const reader = r.body.getReader();
  const parts=[]; let bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>cap)throw new PlotError(502,'USDA response exceeded the image size limit.');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
  const out=new Uint8Array(bytes);let offset=0;
  for(const part of parts){out.set(part,offset);offset+=part.length;}
  return out.buffer;
}
async function crop(bounds,bands,deadline,signal) {
  for(let attempt=0;attempt<2;attempt++){
    const remaining=deadline-Date.now();
    if(signal?.aborted || remaining<300) throw new PlotError(504,'Measurement timed out. Please try again.');
    let delay=350+Math.random()*250;
    try {
      const timer=AbortSignal.timeout(Math.min(8000,remaining));
      const r=await fetch(naipUrl(bounds,bands),{signal:signal?AbortSignal.any([signal,timer]):timer});
      if(r.ok && (r.headers.get('content-type')||'').startsWith('image/png')) return await cappedPng(r);
      const status=r.status; delay=retryDelay(r.headers.get('retry-after'));
      await r.body?.cancel().catch(()=>{});
      if(![429,500,502,503,504].includes(status)) throw new PlotError(502,'USDA returned no usable image for this parcel.');
      if(attempt || delay>2000 || Date.now()+delay+500>=deadline) throw new PlotError(503,'USDA imagery is temporarily busy.',Math.max(2,Math.ceil(delay/1000)));
    } catch (e) {
      if(e instanceof PlotError) throw e;
      if(attempt || signal?.aborted) throw new PlotError(504,'USDA imagery timed out. Please try again.');
    }
    await sleep(delay, undefined, {signal});
  }
}
export async function prepare({parcel,buildings=[]},deadline,signal) {
  let polys,area;
  try {polys=parsePolygons(parcel);if(!Array.isArray(buildings)||buildings.length>16) throw Error();let points=0; for(const b of buildings) for(const p of parsePolygons(b)) for(const r of p) if((points+=r.length)>1200) throw Error();area=frame(polys);if(!area.bounds.every(Number.isFinite)||!Number.isFinite(area.metresPerPixel)) throw Error();}
  catch {throw new PlotError(400,'Provide a valid lot outline that fits in one picture.');}
  const t=performance.now();
  const crops=await Promise.allSettled([crop(area.bounds,'0,1,2',deadline,signal),crop(area.bounds,'3,0,1',deadline,signal)]);
  const bad=crops.find(x=>x.status==='rejected');if(bad) throw bad.reason;
  return {polys,buildings,...area,rgb:crops[0].value,ir:crops[1].value,pictureMs:Math.round(performance.now()-t)};
}
function pixels(bytes) {
  const h = Buffer.from(bytes);
  if (h.length < 33 || h.toString('ascii',12,16)!=='IHDR' || h.readUInt32BE(16)!==S || h.readUInt32BE(20)!==S) throw Error('USDA returned an unexpected image size.');
  const png=PNG.sync.read(Buffer.from(bytes));
  if(png.width!==S||png.height!==S) throw Error('USDA returned an unexpected image size.');
  return png.data;
}
// Even-odd fill, 4x4 samples per pixel, inside when more than half covered (canvas antialias then >127).
function lotMask(polys, bounds) {
  const [w, s, e, n] = bounds, Q = 4, N = S * Q, cover = new Uint8Array(S * S), edges = [];
  for (const poly of polys) for (const ring of poly) {
    const p = ring.map(c => { const m = merc(c); return [(m[0] - w) * N / (e - w), (n - m[1]) * N / (n - s)]; });
    for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; if (a[1] !== b[1]) edges.push(a[1] < b[1] ? [a, b] : [b, a]); }
  }
  for (let sy = 0; sy < N; sy++) {
    const y = sy + 0.5, xs = [];
    for (const [a, b] of edges) if (y >= a[1] && y < b[1]) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] - 0.5)), to = Math.min(N - 1, Math.ceil(xs[i + 1] - 0.5) - 1);
      for (let sx = from; sx <= to; sx++) cover[(sy >> 2) * S + (sx >> 2)]++;
    }
  }
  const m = new Uint8Array(S * S);
  for (let i = 0; i < S * S; i++) m[i] = cover[i] > Q * Q / 2 ? 1 : 0;
  return m;
}
let loading;
export function load() {
  return loading ??= (async () => {
    ort = await import('onnxruntime-web');
    ort.env.wasm.numThreads = 1;
    session = await ort.InferenceSession.create(await readFile(MODEL), { executionProviders: ['wasm'] });
    runtime = 'web';
  })().catch(error => { loading = null; throw error; });
}
async function run(rgba, nir, bld, flip) {
  const n = S * S, C = USE_BUILDINGS ? 5 : 4, x = new Float32Array(C * n);
  for (let row = 0; row < S; row++) for (let col = 0; col < S; col++) {
    const from = row * S + (flip ? S - 1 - col : col), src = from * 4, dst = row * S + col;
    x[dst] = rgba[src] / 255; x[n + dst] = rgba[src + 1] / 255; x[2 * n + dst] = rgba[src + 2] / 255; x[3 * n + dst] = nir[src] / 255;
    if (USE_BUILDINGS) x[4 * n + dst] = bld[from];
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, C, S, S]) });
  return out[session.outputNames[0]].data;
}
export async function infer({polys,buildings,bounds,metresPerPixel,rgb,ir,pictureMs}) {
  if (!session) await load();
  const fetched=performance.now(), pic={rgba:pixels(rgb),nir:pixels(ir),zoom:'NAIP'};
  const n = S * S, C = CLASSES.length;
  const bld = buildings && buildings.length ? lotMask(buildings.flatMap(rings), bounds) : new Uint8Array(n);
  const a = await run(pic.rgba, pic.nir, bld, false), b = await run(pic.rgba, pic.nir, bld, true);
  const mask = lotMask(polys, bounds), count = new Float64Array(C + 1), p = new Float32Array(C), label = new Uint8Array(n);
  const soft = (arr, i, add) => {
    let m = -Infinity, z = 0; for (let c = 0; c < C; c++) m = Math.max(m, arr[c * n + i]);
    for (let c = 0; c < C; c++) z += Math.exp(arr[c * n + i] - m);
    for (let c = 0; c < C; c++) { const v = Math.exp(arr[c * n + i] - m) / z; p[c] = add ? p[c] + v : v; }
  };
  for (let row = 0; row < S; row++) for (let col = 0; col < S; col++) {
    const i = row * S + col;
    if (!mask[i]) continue;
    soft(a, i, false); soft(b, row * S + (S - 1 - col), true);
    let best = 0; for (let c = 1; c < C; c++) if (p[c] > p[best]) best = c;
    label[i] = best + 1; count[best + 1]++; count[0]++;
  }
  const sqft = px => Math.round(px * metresPerPixel * metresPerPixel * FT);
  const areas = {}; CLASSES.forEach((name, c) => { areas[name] = sqft(count[c + 1]); });
  return {
    lawnSqFt: areas.lawn, underTreesSqFt: areas.tree, lotSqFt: sqft(count[0]), areas, zoom: pic.zoom, runtime, bounds, metresPerPixel, labels: Buffer.from(label).toString('base64'),
    ms: { picture: pictureMs, model: Math.round(performance.now() - fetched) },
  };
}
