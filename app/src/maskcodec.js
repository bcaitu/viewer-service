import { info } from './dicomweb.js';
import { vol } from './volume.js';
import { lm } from './labelmap.js';
import { measure } from './measure.js';

let keys = null;

export function grid() {
  const v = lm.volume;
  const [nx, ny, nz] = v.dimensions;
  return { nx, ny, nz, slice: nx * ny, sp: v.spacing, o: v.origin, d: v.direction };
}

export const ijkOf = (g, idx) => {
  const k = Math.floor(idx / g.slice);
  const j = Math.floor((idx - k * g.slice) / g.nx);
  return [idx - k * g.slice - j * g.nx, j, k];
};

export const indexOf = (g, i, j, k) => k * g.slice + j * g.nx + i;
export const inside = (g, i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < g.nx && j < g.ny && k < g.nz;

export function toWorld(g, idx) {
  const [i, j, k] = ijkOf(g, idx);
  return [0, 1, 2].map((a) => g.o[a] + i * g.sp[0] * g.d[a] + j * g.sp[1] * g.d[3 + a] + k * g.sp[2] * g.d[6 + a]);
}

// continuous voxel coordinates of a patient-space point
export function toIjk(g, w) {
  const p = [0, 1, 2].map((a) => w[a] - g.o[a]);
  return [0, 1, 2].map((b) => (p[0] * g.d[3 * b] + p[1] * g.d[3 * b + 1] + p[2] * g.d[3 * b + 2]) / g.sp[b]);
}

export const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// the AI lesion is the face-connected voxels around its focus point, the same rule the bridge used to list it
export function component(focus) {
  const g = grid();
  const data = lm.base;
  const [ci, cj, ck] = toIjk(g, focus).map(Math.round);
  let seed = -1;
  // the focus is a lesion voxel, but rounding to the grid can land beside it
  for (let r = 0; r <= 2 && seed < 0; r++) {
    for (let dk = -r; dk <= r && seed < 0; dk++) for (let dj = -r; dj <= r && seed < 0; dj++) for (let di = -r; di <= r && seed < 0; di++) {
      if (inside(g, ci + di, cj + dj, ck + dk) && data[indexOf(g, ci + di, cj + dj, ck + dk)]) seed = indexOf(g, ci + di, cj + dj, ck + dk);
    }
  }
  if (seed < 0) return { voxels: new Int32Array(), value: 0 };
  const value = data[seed];
  const seen = new Set([seed]);
  const queue = [seed];
  for (let n = 0; n < queue.length; n++) {
    const [i, j, k] = ijkOf(g, queue[n]);
    for (const [di, dj, dk] of NEIGHBOURS) {
      if (!inside(g, i + di, j + dj, k + dk)) continue;
      const m = indexOf(g, i + di, j + dj, k + dk);
      if (!seen.has(m) && data[m] === value) { seen.add(m); queue.push(m); }
    }
  }
  return { voxels: Int32Array.from(queue), value };
}

function sliceKeys() {
  keys ??= vol.volume.imageIds.map((id) => { const x = info(id); return x.frame > 1 ? `${x.sop}:${x.frame}` : x.sop; });
  return keys;
}

// per scan image, runs of [first pixel, length] in row-major order: readable without this viewer, straight from the DICOM pixels
export function encode(voxels) {
  const g = grid();
  const names = sliceKeys();
  const slices = {};
  const sum = [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const sorted = Int32Array.from(voxels).sort();
  const worlds = new Float64Array(sorted.length * 3);
  sorted.forEach((idx, n) => {
    const k = Math.floor(idx / g.slice);
    const p = idx - k * g.slice;
    const runs = (slices[names[k]] ??= []);
    const last = runs[runs.length - 1];
    if (last && last[0] + last[1] === p) last[1] += 1; else runs.push([p, 1]);
    toWorld(g, idx).forEach((x, a) => {
      worlds[n * 3 + a] = x;
      sum[a] += x;
      lo[a] = Math.min(lo[a], x);
      hi[a] = Math.max(hi[a], x);
    });
  });
  const mean = sum.map((s) => s / sorted.length);
  let best = 0;
  let bestD = Infinity;
  for (let n = 0; n < sorted.length; n++) {
    const d = (worlds[n * 3] - mean[0]) ** 2 + (worlds[n * 3 + 1] - mean[1]) ** 2 + (worlds[n * 3 + 2] - mean[2]) ** 2;
    if (d < bestD) { bestD = d; best = n; }
  }
  const pad = [0, 1, 2].map((a) => (Math.abs(g.d[a]) * g.sp[0] + Math.abs(g.d[3 + a]) * g.sp[1] + Math.abs(g.d[6 + a]) * g.sp[2]) / 2);
  const r2 = (x) => Math.round(x * 100) / 100;
  const { long_axis_mm, short_axis_mm, long_axis_lps, short_axis_lps } = measure(sorted);
  return {
    long_axis_mm, short_axis_mm, long_axis_lps, short_axis_lps,
    series_uid: vol.scanUid, slices, voxels: sorted.length,
    volume_cm3: Math.round(sorted.length * g.sp[0] * g.sp[1] * g.sp[2] / 10) / 100,
    focus_lps: [0, 1, 2].map((a) => r2(worlds[best * 3 + a])),
    box_lps: { lo: lo.map((x, a) => r2(x - pad[a])), hi: hi.map((x, a) => r2(x + pad[a])) },
  };
}

export function decode(mask) {
  const g = grid();
  const at = new Map(sliceKeys().map((key, k) => [key, k]));
  const out = [];
  Object.entries(mask.slices).forEach(([key, runs]) => {
    const k = at.get(key);
    if (k == null) return;
    runs.forEach(([start, length]) => { for (let p = start; p < start + length; p++) out.push(k * g.slice + p); });
  });
  return Int32Array.from(out);
}

// order-free: the database may hand the image keys back in another order
export const signature = (mask) => `${mask.voxels}|${Object.keys(mask.slices).sort().join(',')}`;
