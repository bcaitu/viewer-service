import { MouseBindings, csTools, setTool, state } from './engine.js';
import { info } from './dicomweb.js';
import { PAINT, vol } from './volume.js';
import { VALUE, labelmapChanged, lm, lockAllBut, readLabelmap, writeVoxels } from './labelmap.js';

// what each lesion shows on the labelmap now: the AI's own voxels, or a doctor's painted correction
const shown = new Map();
const aiVoxels = new Map();
// painted but not yet stored by the bridge: kept on screen, so a failed save loses nothing
const pending = new Set();
const ed = { key: null, before: null, tool: 'brush', size: 4, restore: 'Pointer' };
let keys = null;

function grid() {
  const v = lm.volume;
  const [nx, ny, nz] = v.dimensions;
  return { nx, ny, nz, slice: nx * ny, sp: v.spacing, o: v.origin, d: v.direction };
}

function toWorld(g, idx) {
  const k = Math.floor(idx / g.slice);
  const j = Math.floor((idx - k * g.slice) / g.nx);
  const i = idx - k * g.slice - j * g.nx;
  return [0, 1, 2].map((a) => g.o[a] + i * g.sp[0] * g.d[a] + j * g.sp[1] * g.d[3 + a] + k * g.sp[2] * g.d[6 + a]);
}

function toIjk(g, w) {
  const p = [0, 1, 2].map((a) => w[a] - g.o[a]);
  return [0, 1, 2].map((b) => Math.round((p[0] * g.d[3 * b] + p[1] * g.d[3 * b + 1] + p[2] * g.d[3 * b + 2]) / g.sp[b]));
}

const inside = (g, i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < g.nx && j < g.ny && k < g.nz;

// the AI lesion is the face-connected voxels around its focus point, the same rule the bridge used to list it
function component(focus) {
  const g = grid();
  const data = lm.base;
  const [ci, cj, ck] = toIjk(g, focus);
  let seed = -1;
  // the focus is a lesion voxel, but rounding to the grid can land beside it
  for (let r = 0; r <= 2 && seed < 0; r++) {
    for (let dk = -r; dk <= r && seed < 0; dk++) for (let dj = -r; dj <= r && seed < 0; dj++) for (let di = -r; di <= r && seed < 0; di++) {
      const [i, j, k] = [ci + di, cj + dj, ck + dk];
      if (inside(g, i, j, k) && data[k * g.slice + j * g.nx + i]) seed = k * g.slice + j * g.nx + i;
    }
  }
  if (seed < 0) return { voxels: new Int32Array(), value: 0 };
  const value = data[seed];
  const seen = new Set([seed]);
  const queue = [seed];
  for (let n = 0; n < queue.length; n++) {
    const idx = queue[n];
    const k = Math.floor(idx / g.slice);
    const j = Math.floor((idx - k * g.slice) / g.nx);
    const i = idx - k * g.slice - j * g.nx;
    for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      if (!inside(g, i + di, j + dj, k + dk)) continue;
      const m = idx + di + dj * g.nx + dk * g.slice;
      if (!seen.has(m) && data[m] === value) { seen.add(m); queue.push(m); }
    }
  }
  return { voxels: Int32Array.from(queue), value };
}

function aiLesion(item) {
  if (!aiVoxels.has(item.key)) aiVoxels.set(item.key, component(item.geometry.focus_lps));
  return aiVoxels.get(item.key);
}

function sliceKeys() {
  keys ??= vol.volume.imageIds.map((id) => { const x = info(id); return x.frame > 1 ? `${x.sop}:${x.frame}` : x.sop; });
  return keys;
}

// per scan image, runs of [first pixel, length] in row-major order: readable without this viewer, straight from the DICOM pixels
function encode(voxels) {
  const g = grid();
  const names = sliceKeys();
  const slices = {};
  let sum = [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const sorted = Int32Array.from(voxels).sort();
  const worlds = [];
  for (const idx of sorted) {
    const k = Math.floor(idx / g.slice);
    const p = idx - k * g.slice;
    const runs = (slices[names[k]] ??= []);
    const last = runs[runs.length - 1];
    if (last && last[0] + last[1] === p) last[1] += 1; else runs.push([p, 1]);
    const w = toWorld(g, idx);
    worlds.push(w);
    sum = sum.map((s, a) => s + w[a]);
    w.forEach((x, a) => { lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); });
  }
  const mean = sum.map((s) => s / worlds.length);
  const focus = worlds.reduce((best, w) => (Math.hypot(...w.map((x, a) => x - mean[a])) < Math.hypot(...best.map((x, a) => x - mean[a])) ? w : best));
  const pad = [0, 1, 2].map((a) => (Math.abs(g.d[a]) * g.sp[0] + Math.abs(g.d[3 + a]) * g.sp[1] + Math.abs(g.d[6 + a]) * g.sp[2]) / 2);
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    series_uid: vol.scanUid, slices, voxels: sorted.length,
    volume_cm3: Math.round(sorted.length * g.sp[0] * g.sp[1] * g.sp[2] / 10) / 100,
    focus_lps: focus.map(r2), box_lps: { lo: lo.map((x, a) => r2(x - pad[a])), hi: hi.map((x, a) => r2(x + pad[a])) },
  };
}

function decode(mask) {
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
const signature = (mask) => `${mask.voxels}|${Object.keys(mask.slices).sort().join(',')}`;

function current(item) {
  return shown.get(item.key) ?? (item.source === 'ai' ? aiLesion(item) : { voxels: new Int32Array(), value: 0 });
}

function takeAway(entry) {
  const vm = lm.volume.voxelManager;
  entry.voxels.forEach((i) => { if (vm.getAtIndex(i) === entry.value) vm.setAtIndex(i, 0); });
}

export function syncMasks(items) {
  if (!lm.volume) return;
  let changed = false;
  const live = new Set(items.map((i) => i.key));
  for (const item of items) {
    if (item.kind !== 'mask3d' || item.key === ed.key || pending.has(item.key)) continue;
    const mask = item.source === 'ai' ? (item.decision === 'adjust' ? item.adjusted_mask : null) : item.mask;
    const want = mask ? signature(mask) : 'ai';
    if ((shown.get(item.key)?.sig ?? 'ai') === want) continue;
    takeAway(current(item));
    if (mask) {
      const entry = { sig: want, value: item.source === 'ai' ? VALUE.fixed : VALUE.added, voxels: decode(mask) };
      writeVoxels(entry.voxels, entry.value);
      shown.set(item.key, entry);
    } else {
      const ai = aiLesion(item);
      writeVoxels(ai.voxels, ai.value);
      shown.delete(item.key);
    }
    changed = true;
  }
  for (const [key, entry] of shown) {
    if (!live.has(key) && key !== ed.key && !pending.has(key)) { takeAway(entry); shown.delete(key); changed = true; }
  }
  if (changed) labelmapChanged();
}

function hold(tool) {
  const group = state.toolGroup;
  state.tools.forEach((t) => group.setToolPassive(t));
  Object.values(PAINT).forEach((t) => group.setToolPassive(t));
  group.setToolActive(PAINT[tool], { bindings: [{ mouseButton: MouseBindings.Primary }] });
}

export function startPaint(item, from = null) {
  if (ed.key) return;
  const before = item ? current(item) : from ?? { voxels: new Int32Array(), value: 0 };
  Object.assign(ed, { key: item?.key ?? 'new', before, restore: state.tool ?? 'Pointer', tool: 'brush' });
  writeVoxels(before.voxels, VALUE.edit);
  lockAllBut(VALUE.edit);
  csTools.utilities.segmentation.setBrushSizeForToolGroup('tg-mpr', ed.size);
  hold(ed.tool);
  labelmapChanged();
}

export function paintTool(tool) {
  ed.tool = tool;
  if (ed.key) hold(tool);
}

export function paintSize(mm) {
  ed.size = mm;
  csTools.utilities.segmentation.setBrushSizeForToolGroup('tg-mpr', mm);
}

function release() {
  lockAllBut(null);
  Object.values(PAINT).forEach((t) => state.toolGroup.setToolPassive(t));
  setTool(ed.restore);
  ed.key = null;
  ed.before = null;
}

const editVoxels = () => {
  const data = readLabelmap();
  const out = [];
  for (let i = 0; i < data.length; i++) if (data[i] === VALUE.edit) out.push(i);
  return Int32Array.from(out);
};

// the painted lesion, or null when nothing is painted; the labelmap keeps it in its saved colour
export function finishPaint(reader) {
  const voxels = editVoxels();
  if (!voxels.length) return null;
  const mask = encode(voxels);
  const entry = { sig: signature(mask), value: reader ? VALUE.added : VALUE.fixed, voxels };
  writeVoxels(voxels, entry.value);
  if (ed.key !== 'new') { shown.set(ed.key, entry); pending.add(ed.key); } else ed.drawn = entry;
  release();
  labelmapChanged();
  return mask;
}

export const stored = (key) => pending.delete(key);

// a new lesion gets its key only after the bridge stored it; until then a failed save can be painted on and sent again
export function adoptDrawn(key) {
  if (ed.drawn) shown.set(key, ed.drawn);
  ed.drawn = null;
}

export function resumeDrawn() {
  const from = ed.drawn;
  ed.drawn = null;
  startPaint(null, from);
}

export function cancelPaint() {
  if (!ed.key) return;
  writeVoxels(editVoxels(), 0);
  writeVoxels(ed.before.voxels, ed.before.value);
  release();
  labelmapChanged();
}

export const paintingKey = () => ed.key;
export const paintState = () => ({ tool: ed.tool, size: ed.size });
