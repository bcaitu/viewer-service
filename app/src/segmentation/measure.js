import { grid, ijkOf, toWorld } from './maskcodec.js';

function hull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const half = (seq) => {
    const out = [];
    for (const q of seq) {
      while (out.length >= 2) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(q);
    }
    return out;
  };
  const lower = half(pts);
  const upper = half(pts.reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function world(g, u, v, k) {
  return [0, 1, 2].map((a) => g.o[a] + u * g.d[a] + v * g.d[3 + a] + k * g.sp[2] * g.d[6 + a]);
}

function pieces(cells) {
  const left = new Set(cells.map(([i, j]) => `${i},${j}`));
  const out = [];
  for (const [i0, j0] of cells) {
    if (!left.delete(`${i0},${j0}`)) continue;
    const piece = [[i0, j0]];
    for (let n = 0; n < piece.length; n++) {
      const [i, j] = piece[n];
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        if (left.delete(`${i + di},${j + dj}`)) piece.push([i + di, j + dj]);
      }
    }
    out.push(piece);
  }
  return out;
}

export function measure(voxels) {
  if (!voxels?.length) return null;
  const g = grid();
  const bySlice = new Map();
  for (const idx of voxels) {
    const [i, j, k] = ijkOf(g, idx);
    if (!bySlice.has(k)) bySlice.set(k, []);
    bySlice.get(k).push([i, j]);
  }
  let k = null;
  let cells = [];
  for (const [slice, all] of bySlice) {
    if (all.length <= cells.length) continue;
    const piece = pieces(all).reduce((a, b) => (b.length > a.length ? b : a));
    if (piece.length > cells.length) [k, cells] = [slice, piece];
  }
  const pts = cells.map(([i, j]) => [i * g.sp[0], j * g.sp[1]]);
  const pixel = (g.sp[0] + g.sp[1]) / 2;
  const h = hull(pts);
  let best = [0, 0, 0];
  for (let a = 0; a < h.length; a++) for (let b = a + 1; b < h.length; b++) {
    const d = Math.hypot(h[a][0] - h[b][0], h[a][1] - h[b][1]);
    if (d > best[0]) best = [d, a, b];
  }
  const [p, q] = best[0] ? [h[best[1]], h[best[2]]] : [pts[0], pts[0]];
  const axis = best[0] ? [(q[0] - p[0]) / best[0], (q[1] - p[1]) / best[0]] : [1, 0];
  const across = [-axis[1], axis[0]];
  const proj = pts.map((s) => s[0] * across[0] + s[1] * across[1]);
  const [lo, hi] = [Math.min(...proj), Math.max(...proj)];
  const mean = pts.reduce((m, s) => [m[0] + s[0] / pts.length, m[1] + s[1] / pts.length], [0, 0]);
  const along = mean[0] * axis[0] + mean[1] * axis[1];
  const at = (t, c) => [axis[0] * t + across[0] * c, axis[1] * t + across[1] * c];
  const r1 = (x) => Math.round(x * 10) / 10;
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    long_axis_mm: r1(best[0] + pixel),
    short_axis_mm: r1(hi - lo + pixel),
    long_axis_lps: [world(g, ...p, k), world(g, ...q, k)].map((w) => w.map(r2)),
    short_axis_lps: [world(g, ...at(along, lo), k), world(g, ...at(along, hi), k)].map((w) => w.map(r2)),
    slice: k,
  };
}

export function centreOf(voxels) {
  if (!voxels?.length) return null;
  const g = grid();
  const sum = [0, 0, 0];
  voxels.forEach((idx) => toWorld(g, idx).forEach((x, a) => { sum[a] += x; }));
  const mean = sum.map((s) => s / voxels.length);
  let best = null;
  let bestD = Infinity;
  for (const idx of voxels) {
    const w = toWorld(g, idx);
    const d = (w[0] - mean[0]) ** 2 + (w[1] - mean[1]) ** 2 + (w[2] - mean[2]) ** 2;
    if (d < bestD) { bestD = d; best = w; }
  }
  return best;
}

export function largestSliceCentre(voxels) {
  const m = measure(voxels);
  if (!m) return null;
  const [a, b] = m.long_axis_lps;
  return [0, 1, 2].map((x) => (a[x] + b[x]) / 2);
}
