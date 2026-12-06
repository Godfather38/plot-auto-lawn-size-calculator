import {inverse} from './projection.mjs';

const side = 512;
const stride = side + 1;
const step = [1, stride, -1, -stride]; // east, south, west, north on the pixel grid

function corners(vertices) {
  // Collapse straight grid edges without moving any classification boundary.
  return vertices.filter((vertex, i) => {
    const before = vertices[(i + vertices.length - 1) % vertices.length];
    const after = vertices[(i + 1) % vertices.length];
    return vertex - before !== after - vertex;
  });
}

function signedArea(ring) {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    area += (a % stride) * Math.floor(b / stride) - (b % stride) * Math.floor(a / stride);
  }
  return area / 2;
}

function contains(ring, x, y) {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ay = Math.floor(a / stride), by = Math.floor(b / stride);
    // A horizontal ray crosses vertical edges only.
    if ((ay > y) !== (by > y) && a % stride > x) inside = !inside;
  }
  return inside;
}

// Trace clockwise around lawn cells. At corner contacts keep lawn on the right.
// A boundary can revisit a vertex at a pinch; emit a separate simple ring there.
function trace(start, direction, edges, positions, record) {
  const path = [start];
  positions[start] = 1;
  let vertex = start;
  do {
    edges[vertex] &= ~(1 << direction);
    vertex += step[direction];
    if (positions[vertex]) {
      const index = positions[vertex] - 1;
      const loop = path.slice(index);
      for (let i = index + 1; i < path.length; i++) positions[path[i]] = 0;
      path.length = index + 1;
      record(corners(loop));
    } else {
      path.push(vertex);
      positions[vertex] = path.length;
    }
    if (vertex === start) break;
    const right = (direction + 1) % 4;
    if (edges[vertex] & (1 << right)) direction = right;
    else if (!(edges[vertex] & (1 << direction))) direction = (direction + 3) % 4;
  } while (true);
  positions[start] = 0;
}

/** Convert one native ASTRA class to RFC 7946 polygon rings. Class 1 is visible lawn. */
export function lawnGeometry(labels, bounds, classId = 1) {
  if (!Number.isInteger(classId) || classId < 1 || classId > 8) throw Error("Invalid ASTRA class");
  if (labels?.length !== side * side || bounds?.length !== 4 || !bounds.every(Number.isFinite)) {
    throw Error('Invalid ASTRA raster or crop bounds');
  }
  const [west, south, east, north] = bounds;
  if (east <= west || north <= south) throw Error('Invalid ASTRA crop extent');
  const lng = Array.from({length:stride}, (_, i) => inverse([west + (east-west)*i/side, south])[1]);
  const lat = Array.from({length:stride}, (_, i) => inverse([west, north - (north-south)*i/side])[0]);
  function geographicRing(ring) {
    // Reversing grid Y reverses winding; GeoJSON exteriors must run counterclockwise.
    const points = ring.reverse().map(v => [lng[v % stride], lat[Math.floor(v / stride)]]);
    points.push(points[0].slice());
    return points;
  }

  const visited = new Uint8Array(labels.length), queue = new Int32Array(labels.length);
  const edges = new Uint8Array(stride*stride), positions = new Int32Array(edges.length);
  const coordinates = [];
  for (let seed = 0; seed < labels.length; seed++) {
    if (labels[seed] !== classId || visited[seed]) continue;
    // Separate four-connected patches so corner-touching lawns retain independent shells.
    queue[0] = seed;
    visited[seed] = 1;
    let tail = 1;
    const starts = [];
    function visit(neighbor, vertex, direction) {
      if (neighbor >= 0 && neighbor < labels.length && labels[neighbor] === classId) {
        if (!visited[neighbor]) {
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      } else {
        edges[vertex] |= 1 << direction;
        starts.push(4*vertex + direction);
      }
    }
    for (let head = 0; head < tail; head++) {
      const cell = queue[head], x = cell % side, y = Math.floor(cell / side);
      const vertex = y*stride + x;
      visit(cell-side, vertex, 0);
      visit(x === side-1 ? -1 : cell+1, vertex+1, 1);
      visit(cell+side, vertex+stride+1, 2);
      visit(x === 0 ? -1 : cell-1, vertex+stride, 3);
    }
    const shells = [], holes = [];
    function record(ring) {
      if (signedArea(ring) > 0) shells.push([ring]);
      else holes.push(ring);
    }
    for (const edge of starts) {
      const vertex = Math.floor(edge / 4), direction = edge % 4;
      if (edges[vertex] & (1 << direction)) trace(vertex, direction, edges, positions, record);
    }
    for (const ring of holes) {
      const [a,b] = ring;
      const shell = shells.length === 1 ? shells[0] : shells.find(([outer]) => contains(
        outer, ((a % stride) + (b % stride))/2, (Math.floor(a/stride) + Math.floor(b/stride))/2
      ));
      if (!shell) throw Error('Invalid ASTRA mask topology');
      shell.push(ring);
    }
    for (const polygon of shells) coordinates.push(polygon.map(geographicRing));
  }
  return coordinates.length ? {type:'MultiPolygon', coordinates} : null;
}
