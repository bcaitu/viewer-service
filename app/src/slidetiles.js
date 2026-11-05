import { authHeader } from './session.js';

// the server cuts every zoom level into tiles; the ones on screen are fetched, nearest the middle first
const bitmaps = new Map();
const loading = new Set();
const failed = new Set();
let queue = [];
let loaded = () => {};
const PARALLEL = 6;
const MAX_BITMAPS = 500;

export const slideUrl = (s) => `/api/v1/viewer/slides/${encodeURIComponent(s.sop_instance_uid)}`;

export async function fetchBitmap(url) {
  const r = await fetch(url, { headers: authHeader() });
  if (!r.ok) throw new Error(`slide image ${r.status}`);
  return createImageBitmap(await r.blob());
}

function keep(url, b) {
  bitmaps.set(url, b);
  while (bitmaps.size > MAX_BITMAPS) {
    const [oldest, old] = bitmaps.entries().next().value;
    bitmaps.delete(oldest);
    old.close();
  }
}

function pump() {
  while (loading.size < PARALLEL && queue.length) {
    const url = queue.shift();
    if (bitmaps.has(url) || loading.has(url) || failed.has(url)) continue;
    loading.add(url);
    fetchBitmap(url).then((b) => keep(url, b)).catch(() => failed.add(url)).finally(() => { loading.delete(url); loaded(); });
  }
}

// tiles that left the screen before their turn are never fetched
export function request(wanted, onLoaded) {
  queue = wanted;
  loaded = onLoaded;
  pump();
}

// the finest level needed: the coarsest whose pixels are still no larger than a screen pixel
export function levelFor(s, devicePerPixel) {
  let best = 0;
  s.levels.forEach((lv, k) => { if (s.width / lv.width <= 1.0001 / devicePerPixel) best = k; });
  return best;
}

export function drawLevel(v, k, w, h, wanted) {
  const { s, ctx } = v;
  const lv = s.levels[k];
  const [tw, th] = lv.tile;
  const sx = (s.width / lv.width) * v.scale;
  const sy = (s.height / lv.height) * v.scale;
  const [ox, oy] = v.toScreen(0, 0);
  const c0 = Math.max(0, Math.floor(-ox / sx / tw));
  const c1 = Math.min(Math.ceil(lv.width / tw) - 1, Math.floor((w - ox) / sx / tw));
  const r0 = Math.max(0, Math.floor(-oy / sy / th));
  const r1 = Math.min(Math.ceil(lv.height / th) - 1, Math.floor((h - oy) / sy / th));
  const mid = [(w / 2 - ox) / sx / tw, (h / 2 - oy) / sy / th];
  const missing = [];
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      const url = `${slideUrl(s)}/tiles/${k}/${c}/${r}`;
      const b = bitmaps.get(url);
      if (!b) {
        if (wanted && !failed.has(url)) missing.push([Math.hypot(c + 0.5 - mid[0], r + 0.5 - mid[1]), url]);
        continue;
      }
      bitmaps.delete(url);
      bitmaps.set(url, b);
      const cw = Math.min(tw, lv.width - c * tw);
      const ch = Math.min(th, lv.height - r * th);
      // shared edges are rounded the same way on both sides, so neighbouring tiles never leave a hairline
      const x0 = Math.round(ox + c * tw * sx);
      const y0 = Math.round(oy + r * th * sy);
      ctx.drawImage(b, 0, 0, cw, ch, x0, y0, Math.round(ox + (c * tw + cw) * sx) - x0, Math.round(oy + (r * th + ch) * sy) - y0);
    }
  }
  missing.sort((a, b) => a[0] - b[0]);
  wanted?.push(...missing.map(([, url]) => url));
}
