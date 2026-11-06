import { NEIGHBOURS, grid, ijkOf, indexOf, inside } from './maskcodec.js';

// distance from each lesion voxel to the lesion edge, in millimetres along the voxel grid
function depth(g, have, order) {
  const dist = new Map(order.map((i) => [i, Infinity]));
  const queue = [];
  for (const idx of order) {
    const [i, j, k] = ijkOf(g, idx);
    const edge = NEIGHBOURS.some(([di, dj, dk]) => !inside(g, i + di, j + dj, k + dk) || !have.has(indexOf(g, i + di, j + dj, k + dk)));
    if (edge) { dist.set(idx, Math.min(g.sp[0], g.sp[1], g.sp[2]) / 2); queue.push(idx); }
  }
  // a few relaxation sweeps from the edge inwards, weighted by the real spacing of each step
  for (let n = 0; n < queue.length; n++) {
    const idx = queue[n];
    const [i, j, k] = ijkOf(g, idx);
    NEIGHBOURS.forEach(([di, dj, dk]) => {
      if (!inside(g, i + di, j + dj, k + dk)) return;
      const m = indexOf(g, i + di, j + dj, k + dk);
      if (!have.has(m)) return;
      const step = Math.abs(di) * g.sp[0] + Math.abs(dj) * g.sp[1] + Math.abs(dk) * g.sp[2];
      if (dist.get(idx) + step < dist.get(m)) { dist.set(m, dist.get(idx) + step); queue.push(m); }
    });
  }
  return dist;
}

function seedsOf(g, order, dist, count) {
  // a node's centre lies deep inside it: shallow points along a thin edge would start slivers, not nodes
  const deepest = Math.max(...order.map((i) => dist.get(i)));
  const floor = Math.max(1.5, 0.35 * deepest);
  const ranked = order.filter((i) => dist.get(i) >= floor).sort((a, b) => dist.get(b) - dist.get(a));
  const centre = (idx) => ijkOf(g, idx).map((x, a) => x * g.sp[a]);
  // the deepest points that are not inside each other's ball: one per node; looser when that finds too few
  for (const overlap of [1, 0.75, 0.5, 0.3]) {
    const seeds = [];
    for (const idx of ranked) {
      const p = centre(idx);
      const far = seeds.every((s) => Math.hypot(...p.map((x, a) => x - s.p[a])) >= overlap * (dist.get(idx) + s.d));
      if (far) seeds.push({ idx, p, d: dist.get(idx) });
      if (seeds.length === count) return seeds;
    }
    if (overlap === 0.3) return seeds;
  }
  return [];
}

// merged nodes split where the lesion is thinnest: each part grows from its own centre, deepest voxels first
export function split(voxels, count) {
  const g = grid();
  const order = [...voxels];
  const have = new Set(order);
  const dist = depth(g, have, order);
  const seeds = seedsOf(g, order, dist, count);
  if (seeds.length < 2) return null;
  const label = new Map(seeds.map((s, n) => [s.idx, n]));
  const heap = seeds.map((s) => s.idx);
  const sift = () => heap.sort((a, b) => dist.get(a) - dist.get(b));
  sift();
  let since = 0;
  while (heap.length) {
    const idx = heap.pop();
    const [i, j, k] = ijkOf(g, idx);
    for (const [di, dj, dk] of NEIGHBOURS) {
      if (!inside(g, i + di, j + dj, k + dk)) continue;
      const m = indexOf(g, i + di, j + dj, k + dk);
      if (!have.has(m) || label.has(m)) continue;
      label.set(m, label.get(idx));
      heap.push(m);
      since += 1;
    }
    // re-sorting after every few additions keeps the flood close to deepest-first without a full priority queue
    if (since > 64) { sift(); since = 0; }
  }
  // a part far smaller than the rest is a sliver between two nodes: it joins the part it touches most
  const sizes = seeds.map(() => 0);
  label.forEach((n) => { sizes[n] += 1; });
  const tiny = new Set(sizes.map((n, k) => (n < 0.04 * order.length ? k : -1)).filter((k) => k >= 0));
  if (tiny.size && tiny.size < seeds.length) {
    const touch = new Map();
    label.forEach((n, idx) => {
      if (!tiny.has(n)) return;
      const [i, j, k] = ijkOf(g, idx);
      NEIGHBOURS.forEach(([di, dj, dk]) => {
        const m = inside(g, i + di, j + dj, k + dk) ? label.get(indexOf(g, i + di, j + dj, k + dk)) : undefined;
        if (m != null && !tiny.has(m)) { const t = touch.get(n) ?? new Map(); t.set(m, (t.get(m) ?? 0) + 1); touch.set(n, t); }
      });
    });
    const biggest = sizes.indexOf(Math.max(...sizes));
    const into = (n) => [...(touch.get(n) ?? new Map())].sort((a, b) => b[1] - a[1])[0]?.[0] ?? biggest;
    label.forEach((n, idx) => { if (tiny.has(n)) label.set(idx, into(n)); });
  }
  const parts = seeds.map(() => []);
  label.forEach((n, idx) => parts[n].push(idx));
  const out = parts.map((p) => Int32Array.from(p)).filter((p) => p.length).sort((a, b) => b.length - a.length);
  return out.length > 1 ? out : null;
}
