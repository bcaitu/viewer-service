import { state } from './engine.js';
import { SIZES, fillControls, markup } from './segmarkup.js';
import { encode, grid } from './maskcodec.js';
import {
  beginEdit, checkpoint, chooseColour, colourOf, editVoxels, editingKey, endEdit, history, noteSaved, ownerOf, redo, renameEdit,
  setEditVoxels, undo,
} from './maskedit.js';
import { editable, fillBetween, fillHoles, keepLargest, margin, removeSmall, smooth } from './segops.js';
import { brushRadius, onEdits, options, segTool, setRadius, setRange, setSphere, useTool, wireSegInput } from './segtools.js';

const SAVE_DELAY_MS = 900;
const b = { el: null, open: false, item: null, label: '', saver: null, timer: null, saving: false, again: false, first: true, dirty: false, savedOnce: false, status: ['idle', ''], changed: () => {} };
const $ = (s) => b.el.querySelector(s);

export const segOpenFor = () => (b.open ? b.item?.key ?? 'new' : null);
export const segStatus = () => b.status;
export const setSegSaver = (saver, changed) => { b.saver = saver; b.changed = changed; };

function status(kind, text) {
  b.status = [kind, text];
  if (b.el) { $('.sbstatus').textContent = text; $('.sbstatus').dataset.kind = kind; }
  b.changed();
}

const minDiameter = () => Math.max(0.5, Math.min(grid().sp[0], grid().sp[1]));

function showSize() {
  const d = brushRadius() * 2;
  $('.sbsize input[type=number]').value = d.toFixed(1);
  $('.sbsize input[type=range]').value = d;
  $('.sbvox').textContent = `≈ ${Math.max(1, Math.round(d / Math.min(grid().sp[0], grid().sp[1])))} voxels across`;
}

function setDiameter(d) {
  setRadius(Math.min(50, Math.max(minDiameter(), Math.round(d * 2) / 2)) / 2);
  showSize();
}

const sizeStep = (dir) => {
  const d = brushRadius() * 2;
  const next = dir > 0 ? SIZES.find((s) => s > d + 1e-6) : [...SIZES].reverse().find((s) => s < d - 1e-6);
  setDiameter(next ?? d);
};

function refresh() {
  if (!b.el) return;
  const tool = segTool();
  b.el.querySelectorAll('.sbtool').forEach((n) => n.classList.toggle('on', n.dataset.tool === tool));
  $('.sbopts').dataset.tool = tool;
  const h = history();
  $('[data-act=undo]').disabled = !h.undo;
  $('[data-act=redo]').disabled = !h.redo;
  $('[data-act=revert]').hidden = b.item?.source !== 'ai';
  $('[data-act=delete]').hidden = b.item?.source === 'ai';
  $('.swatch').style.background = `rgb(${colourOf(b.item?.key ?? 'new', b.item?.source !== 'ai').join(',')})`;
}

function ensureEditing() {
  if (!editingKey()) beginEdit(b.item);
}

const HINTS = {
  navigate: 'Pick a tool to change this lesion', paint: 'Paint on any plane — every change saves by itself',
  erase: 'Erase on any plane — every change saves by itself', draw: 'Drag an outline on a slice to add its inside',
  cut: 'Drag an outline on a slice to remove its inside',
};

function pick(tool) {
  if (tool !== 'navigate') ensureEditing();
  useTool(tool);
  if (b.status[0] === 'idle') status('idle', b.item || tool !== 'navigate' ? HINTS[tool] : 'Paint the lesion the AI missed');
  refresh();
}

function schedule() {
  clearTimeout(b.timer);
  b.timer = setTimeout(save, SAVE_DELAY_MS);
}

function changed() {
  if (!checkpoint()) return;
  b.dirty = true;
  status('dirty', 'Unsaved changes…');
  refresh();
  schedule();
}

async function save() {
  clearTimeout(b.timer);
  b.timer = null;
  if (!editingKey() || !b.dirty) return true;
  if (b.saving) { b.again = true; return false; }
  const voxels = editVoxels();
  if (!voxels.length) {
    status('warn', b.item?.source === 'ai' ? 'The lesion is empty, so it is not saved. Choose Reject if it is not a lesion.' : 'Nothing painted yet');
    return false;
  }
  const mask = encode(voxels);
  b.saving = true;
  status('saving', 'Saving…');
  try {
    // a new lesion takes its key before the panel lists it, so the panel never draws it a second time
    const item = b.item ? await b.saver.save(b.item, mask, b.first) : await b.saver.create(mask, renameEdit);
    if (!b.item) $('.sbname').textContent = `${item.title ?? ''} · Lesion missed by the AI`;
    Object.assign(b, { item, first: false, dirty: false, savedOnce: true });
    noteSaved(item.key, mask);
    status('saved', `Saved at ${new Date().toLocaleTimeString()}`);
    return true;
  } catch (e) {
    status('error', `Not saved: ${e.message}. Your painting is kept — it is sent again with the next change, or press Retry.`);
    return false;
  } finally {
    b.saving = false;
    refresh();
    if (b.again) { b.again = false; schedule(); }
  }
}

function applyOp(name) {
  ensureEditing();
  const v = editVoxels();
  const ok = editable(options().range);
  const next = {
    between: () => fillBetween(v, ok), holes: () => fillHoles(v, ok), smooth: () => smooth(v, ok),
    grow: () => margin(v, 1, ok), shrink: () => margin(v, -1, ok), largest: () => keepLargest(v), specks: () => removeSmall(v, 10),
  }[name]();
  setEditVoxels(next);
  changed();
}

function drawn(voxels, add) {
  ensureEditing();
  const now = new Set(editVoxels());
  const ok = editable(options().range);
  voxels.forEach((i) => { if (add && ok(i)) now.add(i); if (!add) now.delete(i); });
  setEditVoxels(now);
  changed();
}

// over the top of the image area, below the pane headers, never wider than the images
function place() {
  const g = document.getElementById('grid').getBoundingClientRect();
  b.el.style.maxWidth = `${Math.round(g.width - 16)}px`;
  b.el.style.left = `${Math.round(g.left + Math.max(8, (g.width - b.el.offsetWidth) / 2))}px`;
  b.el.style.top = `${Math.round(g.top + 34)}px`;
}

function drag(e) {
  const start = [e.clientX - b.el.offsetLeft, e.clientY - b.el.offsetTop];
  const move = (ev) => { b.el.style.left = `${ev.clientX - start[0]}px`; b.el.style.top = `${ev.clientY - start[1]}px`; };
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function build() {
  b.el = document.createElement('div');
  b.el.id = 'segbar';
  b.el.hidden = true;
  b.el.setAttribute('role', 'toolbar');
  b.el.setAttribute('aria-label', 'Segment editor');
  b.el.innerHTML = markup();
  document.body.append(b.el);
  fillControls(b.el, {
    tool: pick, size: setDiameter, op: (op) => { $('.sbops').hidden = true; applyOp(op); },
    colour: (n) => { chooseColour(b.item?.key ?? 'new', n); $('.swatches').hidden = true; refresh(); },
  });
  $('.swatch').addEventListener('click', () => { $('.swatches').hidden = !$('.swatches').hidden; });
  $('.grip').addEventListener('mousedown', drag);
  const acts = {
    undo: () => { if (undo()) { b.dirty = true; schedule(); refresh(); } }, redo: () => { if (redo()) { b.dirty = true; schedule(); refresh(); } },
    close: () => closeSeg(), smaller: () => sizeStep(-1), bigger: () => sizeStep(1),
    revert: () => revert(), delete: () => remove(), ops: () => { $('.sbops').hidden = !$('.sbops').hidden; },
  };
  b.el.addEventListener('click', (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a) acts[a](); });
  $('.sbsize input[type=number]').addEventListener('change', (e) => setDiameter(Number(e.target.value)));
  $('.sbsize input[type=range]').addEventListener('input', (e) => setDiameter(Number(e.target.value)));
  $('[data-opt=sphere]').addEventListener('change', (e) => setSphere(e.target.checked));
  const range = () => setRange($('[data-opt=range]').checked ? [Number($('[data-r="0"]').value), Number($('[data-r="1"]').value)].sort((x, y) => x - y) : null);
  b.el.querySelectorAll('[data-opt=range], [data-r]').forEach((n) => n.addEventListener('change', range));
  ['keydown', 'wheel'].forEach((t) => b.el.addEventListener(t, (e) => { if (e.target.matches('input')) e.stopPropagation(); }));
  $('.sbstatus').addEventListener('click', () => { if (b.status[0] === 'error') save(); });
  onEdits({ stroke: changed, draw: drawn, slice: () => { if (b.timer) save(); }, other: otherLesion });
  wireSegInput();
  window.addEventListener('resize', () => b.open && place());
  window.addEventListener('beforeunload', (e) => { if (b.dirty) e.preventDefault(); });
}

// one lesion is edited at a time; touching another one with the eraser switches to it and says so
function otherLesion(index) {
  const key = ownerOf(index);
  if (!key) {
    status('warn', 'That spot is a speck of the AI segmentation, not a listed lesion, so it is not part of the review.');
    return true;
  }
  if (key === segOpenFor()) return false;
  b.note = 'Switched to this lesion (only one lesion is edited at a time). Erase again.';
  b.saver.select(key, segTool());
  return true;
}

// the intensity range starts as the window the doctor is reading with: HU on CT, the scanner's own scale on MRI
function windowAsRange() {
  const voi = state.engine?.getViewport('AXIAL')?.getProperties().voiRange;
  if (!voi) return;
  $('[data-r="0"]').value = Math.round(voi.lower);
  $('[data-r="1"]').value = Math.round(voi.upper);
}

async function revert() {
  if (!window.confirm('Go back to the AI segmentation of this lesion? Your painted version stays in the history but no longer counts.')) return;
  clearTimeout(b.timer);
  const item = b.item;
  b.dirty = false;
  endEdit(false);
  await closeSeg();
  b.saver.revert(item);
}

async function remove() {
  if (b.item && !window.confirm('Delete this lesion you painted?')) return;
  clearTimeout(b.timer);
  const item = b.item;
  b.dirty = false;
  endEdit(false);
  await closeSeg();
  if (item) b.saver.remove(item);
}

export async function openSeg(item, label, start = null) {
  if (b.open && segOpenFor() === (item?.key ?? 'new')) { if (start) pick(start); return; }
  if (!(await closeSeg())) return;
  if (!b.el) build();
  Object.assign(b, { open: true, item, label, first: true, dirty: false, savedOnce: false });
  b.el.hidden = false;
  $('.sbname').textContent = label;
  if (!$('[data-opt=range]').checked) windowAsRange();
  showSize();
  b.status = ['idle', ''];
  pick(start ?? 'navigate');
  if (b.note) { status('warn', b.note); b.note = null; }
  place();
}

// saves what is pending first; a new lesion that could not be saved is only dropped once the doctor agrees
export async function closeSeg() {
  if (!b.open) return true;
  const ok = await save();
  if (!ok && !b.item && b.dirty && !window.confirm('The new lesion is not saved. Close and lose it?')) return false;
  if (editingKey()) endEdit(b.dirty || b.savedOnce, !b.dirty);
  useTool('navigate');
  Object.assign(b, { open: false, item: null, dirty: false });
  b.el.hidden = true;
  b.changed();
  return true;
}

export function segKey(e) {
  if (!b.open || e.target.closest?.('input, textarea, select')) return false;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) { (k === 'y' || e.shiftKey ? $('[data-act=redo]') : $('[data-act=undo]')).click(); return true; }
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const tool = { b: 'paint', e: 'erase', d: 'draw', k: 'cut' }[k];
  if (tool) { pick(tool); return true; }
  if (k === '[' || k === ']') { sizeStep(k === ']' ? 1 : -1); return true; }
  if (k === 'escape') { if (segTool() !== 'navigate') pick('navigate'); else closeSeg(); return true; }
  return false;
}

export function segWheel(e) {
  if (!b.open || !e.shiftKey || !['paint', 'erase'].includes(segTool())) return false;
  sizeStep(-(e.deltaY || e.deltaX));
  return true;
}

document.addEventListener('omni-segtool', refresh);
