import { EDIT, lm } from './labelmap.js';
import { vol } from './volume.js';
import { NEIGHBOURS, grid, ijkOf, indexOf, inside, toIjk } from './maskcodec.js';

// like Slicer's masking: an operation may only fill empty voxels, and only those inside the intensity range when one is set
export function editable(range) {
  const seg = lm.volume.voxelManager;
  const scan = vol.volume.voxelManager;
  return (i) => {
    const v = seg.getAtIndex(i);
    if (v !== 0 && v !== EDIT) return false;
    if (!range) return true;
    const x = scan.getAtIndex(i);
    return x >= range[0] && x <= range[1];
  };
}

export function pieces(voxels) {
  const g = grid();
  const left = new Set(voxels);
  const found = [];
  for (const seed of voxels) {
    if (!left.has(seed)) continue;
    left.delete(seed);
    const part = [seed];
    for (let n = 0; n < part.length; n++) {
      const [i, j, k] = ijkOf(g, part[n]);
      for (const [di, dj, dk] of NEIGHBOURS) {
        if (!inside(g, i + di, j + dj, k + dk)) continue;
        const m = indexOf(g, i + di, j + dj, k + dk);
        if (left.has(m)) { left.delete(m); part.push(m); }
      }
    }
    found.push(part);
  }
  return found;
}

export function keepLargest(voxels) {
  const parts = pieces(voxels);
  return Int32Array.from(parts.reduce((a, b) => (b.length > a.length ? b : a), []));
}

export function removeSmall(voxels, minVoxels) {
  return Int32Array.from(pieces(voxels).filter((p) => p.length >= minVoxels).flat());
}

function boundary(g, have) {
  const out = [];
  for (const idx of have) {
    const [i, j, k] = ijkOf(g, idx);
    if (NEIGHBOURS.some(([di, dj, dk]) => !inside(g, i + di, j + dj, k + dk) || !have.has(indexOf(g, i + di, j + dj, k + dk)))) out.push(idx);
  }
  return out;
}

// Slicer's Margin: grow or shrink by a distance in millimetres, measured with the real voxel spacing
export function margin(voxels, mm, ok) {
  const g = grid();
  const r = Math.abs(mm);
  const reach = g.sp.map((s) => Math.floor(r / s));
  const offsets = [];
  for (let dk = -reach[2]; dk <= reach[2]; dk++) for (let dj = -reach[1]; dj <= reach[1]; dj++) for (let di = -reach[0]; di <= reach[0]; di++) {
    if ((di * g.sp[0]) ** 2 + (dj * g.sp[1]) ** 2 + (dk * g.sp[2]) ** 2 <= r * r && (di || dj || dk)) offsets.push([di, dj, dk]);
  }
  const have = new Set(voxels);
  const next = new Set(voxels);
  for (const idx of boundary(g, have)) {
    const [i, j, k] = ijkOf(g, idx);
    for (const [di, dj, dk] of offsets) {
      if (!inside(g, i + di, j + dj, k + dk)) continue;
      const m = indexOf(g, i + di, j + dj, k + dk);
      if (mm > 0 && !have.has(m) && ok(m)) next.add(m);
      if (mm < 0 && have.has(m)) next.delete(m);
    }
    if (mm < 0) next.delete(idx);
  }
  return Int32Array.from(next);
}

function bySlice(g, voxels) {
  const slices = new Map();
  for (const idx of voxels) {
    const [i, j, k] = ijkOf(g, idx);
    if (!slices.has(k)) slices.set(k, { pts: new Set(), lo: [i, j], hi: [i, j] });
    const s = slices.get(k);
    s.pts.add(j * g.nx + i);
    s.lo = [Math.min(s.lo[0], i), Math.min(s.lo[1], j)];
    s.hi = [Math.max(s.hi[0], i), Math.max(s.hi[1], j)];
  }
  return slices;
}

// a 3 × 3 majority on every slice: rounds off jagged brush edges without moving the outline
export function smooth(voxels, ok) {
  const g = grid();
  const out = [];
  for (const [k, s] of bySlice(g, voxels)) {
    for (let j = Math.max(0, s.lo[1] - 1); j <= Math.min(g.ny - 1, s.hi[1] + 1); j++) {
      for (let i = Math.max(0, s.lo[0] - 1); i <= Math.min(g.nx - 1, s.hi[0] + 1); i++) {
        let n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (s.pts.has((j + dj) * g.nx + i + di)) n += 1;
        const idx = indexOf(g, i, j, k);
        if (n >= 5 && (s.pts.has(j * g.nx + i) || ok(idx))) out.push(idx);
      }
    }
  }
  return Int32Array.from(out);
}

// holes are empty voxels on a slice that the outside cannot reach without crossing the lesion
export function fillHoles(voxels, ok) {
  const g = grid();
  const out = new Set(voxels);
  for (const [k, s] of bySlice(g, voxels)) {
    const [x0, y0, x1, y1] = [s.lo[0] - 1, s.lo[1] - 1, s.hi[0] + 1, s.hi[1] + 1];
    const outside = new Set();
    const queue = [];
    for (let i = x0; i <= x1; i++) queue.push([i, y0], [i, y1]);
    for (let j = y0; j <= y1; j++) queue.push([x0, j], [x1, j]);
    while (queue.length) {
      const [i, j] = queue.pop();
      const key = j * g.nx + i;
      if (i < x0 || j < y0 || i > x1 || j > y1 || outside.has(key) || s.pts.has(key)) continue;
      outside.add(key);
      queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
    }
    for (let j = y0 + 1; j < y1; j++) for (let i = x0 + 1; i < x1; i++) {
      const key = j * g.nx + i;
      const idx = indexOf(g, i, j, k);
      if (!s.pts.has(key) && !outside.has(key) && inside(g, i, j, k) && ok(idx)) out.add(idx);
    }
  }
  return Int32Array.from(out);
}

function distanceField(g, s, box) {
  const edge = [...s.pts].filter((p) => [1, -1, g.nx, -g.nx].some((d) => !s.pts.has(p + d)));
  const [x0, y0, x1, y1] = box;
  const field = new Float32Array((x1 - x0 + 1) * (y1 - y0 + 1));
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
    let best = Infinity;
    for (const p of edge) {
      const d = ((p % g.nx - i) * g.sp[0]) ** 2 + ((Math.floor(p / g.nx) - j) * g.sp[1]) ** 2;
      if (d < best) best = d;
    }
    field[(j - y0) * (x1 - x0 + 1) + i - x0] = s.pts.has(j * g.nx + i) ? -Math.sqrt(best) : Math.sqrt(best);
  }
  return field;
}

// Slicer's Fill between slices: the empty slices between two painted ones get an outline morphed from both
export function fillBetween(voxels, ok) {
  const g = grid();
  const slices = bySlice(g, voxels);
  const ks = [...slices.keys()].sort((a, b) => a - b);
  const out = new Set(voxels);
  for (let n = 0; n + 1 < ks.length; n++) {
    const [ka, kb] = [ks[n], ks[n + 1]];
    if (kb - ka < 2) continue;
    const a = slices.get(ka);
    const b = slices.get(kb);
    const box = [Math.min(a.lo[0], b.lo[0]) - 1, Math.min(a.lo[1], b.lo[1]) - 1, Math.max(a.hi[0], b.hi[0]) + 1, Math.max(a.hi[1], b.hi[1]) + 1];
    const [fa, fb] = [distanceField(g, a, box), distanceField(g, b, box)];
    const w = box[2] - box[0] + 1;
    for (let k = ka + 1; k < kb; k++) {
      const t = (k - ka) / (kb - ka);
      for (let q = 0; q < fa.length; q++) {
        const [i, j] = [box[0] + (q % w), box[1] + Math.floor(q / w)];
        if ((1 - t) * fa[q] + t * fb[q] < 0 && inside(g, i, j, k) && ok(indexOf(g, i, j, k))) out.add(indexOf(g, i, j, k));
      }
    }
  }
  return Int32Array.from(out);
}

// an outline drawn on one plane, filled on the slice that plane shows
export function polygonVoxels(points, focal, normal) {
  const g = grid();
  const along = [0, 1, 2].map((b) => Math.abs(normal[0] * g.d[3 * b] + normal[1] * g.d[3 * b + 1] + normal[2] * g.d[3 * b + 2]));
  const axis = along.indexOf(Math.max(...along));
  const [u, v] = [0, 1, 2].filter((x) => x !== axis);
  const fixed = Math.round(toIjk(g, focal)[axis]);
  const poly = points.map((w) => { const p = toIjk(g, w); return [p[u], p[v]]; });
  const lo = [Math.floor(Math.min(...poly.map((p) => p[0]))), Math.floor(Math.min(...poly.map((p) => p[1])))];
  const hi = [Math.ceil(Math.max(...poly.map((p) => p[0]))), Math.ceil(Math.max(...poly.map((p) => p[1])))];
  const out = [];
  const size = [g.nx, g.ny, g.nz];
  for (let b = Math.max(0, lo[1]); b <= Math.min(size[v] - 1, hi[1]); b++) {
    for (let a = Math.max(0, lo[0]); a <= Math.min(size[u] - 1, hi[0]); a++) {
      let inPoly = false;
      for (let n = 0, m = poly.length - 1; n < poly.length; m = n++) {
        const [xa, ya] = poly[n];
        const [xb, yb] = poly[m];
        if ((ya > b) !== (yb > b) && a < ((xb - xa) * (b - ya)) / (yb - ya) + xa) inPoly = !inPoly;
      }
      if (!inPoly) continue;
      const ijk = [0, 0, 0];
      ijk[axis] = fixed;
      ijk[u] = a;
      ijk[v] = b;
      if (inside(g, ...ijk)) out.push(indexOf(g, ...ijk));
    }
  }
  return out;
}
