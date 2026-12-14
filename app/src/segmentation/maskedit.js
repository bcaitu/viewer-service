import { EDIT, dimOthers, labelmapChanged, lm, lockAllBut, readLabelmap, setColour, valueFor, writeVoxels } from './labelmap.js';
import { component, decode, signature } from './maskcodec.js';
import { noteActor } from '../screen/measures.js';

const shown = new Map();
const aiVoxels = new Map();
const pending = new Set();
const UNDO_LIMIT = 40;
const ed = { key: null, item: null, before: null, undo: [], redo: [], sig: null };
let listed = [];

const PALETTE = [[57, 197, 207], [255, 126, 182], [77, 159, 255], [180, 140, 255], [46, 230, 168],
  [255, 159, 67], [255, 99, 216], [140, 200, 255], [210, 124, 255], [245, 245, 245]];
const tint = new Map();
export function colourFor(key) {
  if (!tint.has(key)) tint.set(key, PALETTE[tint.size % PALETTE.length]);
  return tint.get(key);
}

function aiLesion(item) {
  if (!aiVoxels.has(item.key)) aiVoxels.set(item.key, component(item.geometry.focus_lps));
  return aiVoxels.get(item.key);
}

function current(item) {
  return shown.get(item.key) ?? (item.source === 'ai' ? aiLesion(item) : { voxels: new Int32Array(), value: 0 });
}

export function specks() {
  if (!lm.volume) return [];
  const listedVoxels = new Set();
  listed.filter((i) => i.kind === 'mask3d' && i.source === 'ai').forEach((i) => aiLesion(i).voxels.forEach((v) => listedVoxels.add(v)));
  const rest = [];
  for (let i = 0; i < lm.base.length; i++) if (lm.base[i] && !listedVoxels.has(i)) rest.push(i);
  return rest;
}

export function lesionVoxels(item) {
  if (ed.key === item.key) return editVoxels();
  return item.kind === 'mask3d' && lm.volume ? current(item).voxels : null;
}

function takeAway(entry) {
  const vm = lm.volume.voxelManager;
  entry.voxels.forEach((i) => { if (vm.getAtIndex(i) === entry.value) vm.setAtIndex(i, 0); });
}

function show(key, voxels, sig) {
  const value = valueFor(key);
  setColour(value, colourFor(key));
  writeVoxels(voxels, value);
  shown.set(key, { sig, value, voxels });
}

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
    if (shown.get(item.key)?.sig === want || (!mask && item.source !== 'ai')) continue;
    if (shown.has(item.key)) takeAway(shown.get(item.key));
    show(item.key, mask ? decode(mask) : aiLesion(item).voxels, want);
    changed = true;
  }
  for (const [key, entry] of shown) {
    if (!live.has(key) && key !== ed.key && !pending.has(key)) { takeAway(entry); shown.delete(key); changed = true; }
  }
  if (changed) labelmapChanged();
}

export function beginEdit(item) {
  if (ed.key) return;
  const key = item?.key ?? 'new';
  const before = item ? current(item) : { voxels: new Int32Array(), value: 0 };
  Object.assign(ed, { key, item, before, undo: [before.voxels], redo: [], sig: shown.get(key)?.sig ?? null });
  setColour(EDIT, colourFor(key));
  writeVoxels(before.voxels, EDIT);
  lockAllBut(EDIT);
  dimOthers(true);
  labelmapChanged();
  document.dispatchEvent(new CustomEvent('omni-editing', { detail: key }));
}

export const editingKey = () => ed.key;
export const editingItem = () => ed.item;

export function editVoxels() {
  const data = readLabelmap();
  const out = [];
  for (let i = 0; i < data.length; i++) if (data[i] === EDIT) out.push(i);
  return Int32Array.from(out);
}

export function setEditVoxels(next) {
  const vm = lm.volume.voxelManager;
  writeVoxels(editVoxels(), 0);
  next.forEach((i) => { if (vm.getAtIndex(i) === 0) vm.setAtIndex(i, EDIT); });
  labelmapChanged();
}

const same = (a, b) => a.length === b.length && a.every((v, n) => v === b[n]);

export function checkpoint() {
  const now = editVoxels();
  if (same(now, ed.undo[ed.undo.length - 1])) return false;
  ed.undo.push(now);
  if (ed.undo.length > UNDO_LIMIT) ed.undo.shift();
  ed.redo = [];
  noteActor('paint');
  return true;
}

export function undo() {
  if (ed.undo.length < 2) return false;
  ed.redo.push(ed.undo.pop());
  setEditVoxels(ed.undo[ed.undo.length - 1]);
  noteActor('paint');
  return true;
}

export function redo() {
  if (!ed.redo.length) return false;
  const next = ed.redo.pop();
  ed.undo.push(next);
  setEditVoxels(next);
  noteActor('paint');
  return true;
}

export const history = () => ({ undo: ed.undo.length > 1, redo: ed.redo.length > 0 });
export const changedSinceStart = () => !same(editVoxels(), ed.before.voxels);

export function noteSaved(key, mask) {
  pending.delete(key);
  if (ed.key === key) ed.sig = signature(mask); else if (shown.has(key)) shown.get(key).sig = signature(mask);
}

export function renameEdit(key) {
  ed.key = key;
}

export function endEdit(keep, saved) {
  if (!ed.key) return;
  const voxels = editVoxels();
  writeVoxels(voxels, 0);
  if (keep && voxels.length && ed.key !== 'new') {
    show(ed.key, voxels, ed.sig ?? 'unsaved');
    if (!saved) pending.add(ed.key);
  } else if (ed.before.voxels.length) {
    writeVoxels(ed.before.voxels, ed.before.value);
  }
  lockAllBut(null);
  dimOthers(false);
  Object.assign(ed, { key: null, item: null, before: null, undo: [], redo: [], sig: null });
  labelmapChanged();
  document.dispatchEvent(new CustomEvent('omni-editing', { detail: null }));
}
