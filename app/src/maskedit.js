import { EDIT, SWATCHES, labelmapChanged, lm, lockAllBut, readLabelmap, setColour, valueFor, writeVoxels } from './labelmap.js';
import { component, decode, signature } from './maskcodec.js';

// what each lesion shows on the labelmap now: the AI's own voxels, or a doctor's painted correction
const shown = new Map();
const aiVoxels = new Map();
// painted but not yet stored by the bridge: kept on screen, so a failed save loses nothing
const pending = new Set();
const UNDO_LIMIT = 40;
const ed = { key: null, item: null, before: null, undo: [], redo: [], sig: null };
let listed = [];

// colours carry no meaning a doctor must learn: corrected lesions amber, lesions the doctor added cyan
export const colourOf = (key, reader) => SWATCHES[reader ? 1 : 0][1];

function aiLesion(item) {
  if (!aiVoxels.has(item.key)) aiVoxels.set(item.key, component(item.geometry.focus_lps));
  return aiVoxels.get(item.key);
}

function current(item) {
  return shown.get(item.key) ?? (item.source === 'ai' ? aiLesion(item) : { voxels: new Int32Array(), value: 0 });
}

// pieces of the AI segmentation too small to be listed as findings
export function specks() {
  if (!lm.volume) return [];
  const listedVoxels = new Set();
  listed.filter((i) => i.kind === 'mask3d' && i.source === 'ai').forEach((i) => aiLesion(i).voxels.forEach((v) => listedVoxels.add(v)));
  const rest = [];
  for (let i = 0; i < lm.base.length; i++) if (lm.base[i] && !listedVoxels.has(i)) rest.push(i);
  return rest;
}

// the voxels a lesion shows now: the one being edited, a doctor's saved painting, or the AI's own
export function lesionVoxels(item) {
  if (ed.key === item.key) return editVoxels();
  return item.kind === 'mask3d' && lm.volume ? current(item).voxels : null;
}

function takeAway(entry) {
  const vm = lm.volume.voxelManager;
  entry.voxels.forEach((i) => { if (vm.getAtIndex(i) === entry.value) vm.setAtIndex(i, 0); });
}

function show(key, voxels, reader, sig) {
  const value = valueFor(key);
  setColour(value, colourOf(key, reader));
  writeVoxels(voxels, value);
  shown.set(key, { sig, value, voxels });
}

// which listed lesion a voxel belongs to now; null for empty space and for AI specks that are not findings
export function ownerOf(index) {
  if (ed.key && lm.volume.voxelManager.getAtIndex(index) === EDIT) return ed.key;
  for (const [key, entry] of shown) if (entry.voxels.includes(index)) return key;
  for (const item of listed) {
    if (item.kind !== 'mask3d' || item.source !== 'ai' || shown.has(item.key) || item.key === ed.key) continue;
    if (aiLesion(item).voxels.includes(index)) return item.key;
  }
  return null;
}

export function syncMasks(items) {
  if (!lm.volume) return;
  listed = items;
  let changed = false;
  const live = new Set(items.map((i) => i.key));
  for (const item of items) {
    if (item.kind !== 'mask3d' || item.key === ed.key || pending.has(item.key)) continue;
    const mask = item.source === 'ai' ? (item.decision === 'adjust' ? item.adjusted_mask : null) : item.mask;
    const want = mask ? signature(mask) : 'ai';
    if ((shown.get(item.key)?.sig ?? 'ai') === want) continue;
    takeAway(current(item));
    if (mask) {
      show(item.key, decode(mask), item.source !== 'ai', want);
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

// the lesion in hand turns into value 200 and every other lesion is locked, so no tool can touch them
export function beginEdit(item) {
  if (ed.key) return;
  const key = item?.key ?? 'new';
  const before = item ? current(item) : { voxels: new Int32Array(), value: 0 };
  Object.assign(ed, { key, item, before, undo: [before.voxels], redo: [], sig: shown.get(key)?.sig ?? null });
  setColour(EDIT, colourOf(key, !item || item.source !== 'ai'));
  writeVoxels(before.voxels, EDIT);
  lockAllBut(EDIT);
  labelmapChanged();
}

export const editingKey = () => ed.key;
export const editingItem = () => ed.item;

export function editVoxels() {
  const data = readLabelmap();
  const out = [];
  for (let i = 0; i < data.length; i++) if (data[i] === EDIT) out.push(i);
  return Int32Array.from(out);
}

// other lesions keep their voxels: an operation only ever writes into empty space or the lesion in hand
export function setEditVoxels(next) {
  const vm = lm.volume.voxelManager;
  writeVoxels(editVoxels(), 0);
  next.forEach((i) => { if (vm.getAtIndex(i) === 0) vm.setAtIndex(i, EDIT); });
  labelmapChanged();
}

const same = (a, b) => a.length === b.length && a.every((v, n) => v === b[n]);

// one undo step per stroke or operation; false when nothing changed
export function checkpoint() {
  const now = editVoxels();
  if (same(now, ed.undo[ed.undo.length - 1])) return false;
  ed.undo.push(now);
  if (ed.undo.length > UNDO_LIMIT) ed.undo.shift();
  ed.redo = [];
  return true;
}

export function undo() {
  if (ed.undo.length < 2) return false;
  ed.redo.push(ed.undo.pop());
  setEditVoxels(ed.undo[ed.undo.length - 1]);
  return true;
}

export function redo() {
  if (!ed.redo.length) return false;
  const next = ed.redo.pop();
  ed.undo.push(next);
  setEditVoxels(next);
  return true;
}

export const history = () => ({ undo: ed.undo.length > 1, redo: ed.redo.length > 0 });
export const changedSinceStart = () => !same(editVoxels(), ed.before.voxels);

export function noteSaved(key, mask) {
  pending.delete(key);
  if (ed.key === key) ed.sig = signature(mask); else if (shown.has(key)) shown.get(key).sig = signature(mask);
}

// a new lesion gets its key only after the bridge stored it
export function renameEdit(key) {
  ed.key = key;
}

// keep: the lesion stays as painted, in its own colour; otherwise it goes back to what it was before
export function endEdit(keep, saved) {
  if (!ed.key) return;
  const voxels = editVoxels();
  writeVoxels(voxels, 0);
  if (keep && voxels.length && ed.key !== 'new') {
    show(ed.key, voxels, ed.item?.source !== 'ai', ed.sig ?? 'unsaved');
    if (!saved) pending.add(ed.key);
  } else if (ed.before.voxels.length) {
    writeVoxels(ed.before.voxels, ed.before.value);
  }
  lockAllBut(null);
  Object.assign(ed, { key: null, item: null, before: null, undo: [], redo: [], sig: null });
  labelmapChanged();
}
