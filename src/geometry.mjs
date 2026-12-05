// Validate user-supplied WGS84 GeoJSON before projection or image requests.
export function parsePolygons(raw, maxPoints = 600) {
  const g = raw?.type === 'Feature' ? raw.geometry : raw;
  const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : null;
  const fail = () => { throw Error('Use closed WGS84 GeoJSON rings with valid longitude/latitude, within one small lot.'); };
  if (!Array.isArray(polys) || !polys.length || polys.length > 16) fail();
  let remaining = maxPoints;
  return polys.map(poly => {
    if (!Array.isArray(poly) || !poly.length || poly.length > 32) fail();
    return poly.map(ring => {
      if (!Array.isArray(ring) || ring.length < 4 || (remaining -= ring.length) < 0) fail();
      const out = ring.map(p => {
        if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])
          || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 80) fail();
        return [p[0], p[1]];
      });
      const [x0,y0] = out[0], [x1,y1] = out.at(-1);
      if (x0 !== x1 || y0 !== y1) fail();
      let area = 0;
      for (let i=0;i<out.length-1;i++) {
        const [ax,ay]=out[i], [bx,by]=out[i+1];
        area += (ax-x0)*(by-y0) - (ay-y0)*(bx-x0);
      }
      if (!area) fail();
      return out;
    });
  });
}
export function rect(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)
    || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) throw Error('Enter west, south, east, north in that order.');
  const [w,s,e,n] = bounds;
  return {type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]};
}
