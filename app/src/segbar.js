import { state } from './engine.js';
import { SIZES, fillControls, markup } from './segmarkup.js';
import { encode, grid, toIjk } from './maskcodec.js';
import {
  beginEdit, checkpoint, editVoxels, editingKey, endEdit, history, noteSaved, ownerOf, redo, renameEdit, setEditVoxels, undo,
} from './maskedit.js';
import { editable } from './segops.js';
import { applyPreview, cancelPreview, inPreview, preview } from './segpreview.js';
import { brushRadius, onEdits, options, segTool, setRadius, setRange, setSphere, useTool, wireSegInput } from './segtools.js';
import { setSegOutline } from './volume.js';

const SAVE_DELAY_MS = 900;
const b = {
  el: null, open: false, item: null, label: '', saver: null, timer: null, saving: false, again: false, first: true,
  dirty: false, savedOnce: false, status: ['idle', ''], changed: () => {}, note: null,
};
const $ = (s) => b.el.querySelector(s);
const STATUS = { idle: '', dirty: 'Changes not saved yet…', saving: 'Saving…' };

export const segOpenFor = () => (b.open ? b.item?.key ?? 'new' : null);
export const segStatus = () => b.status;
export const setSegSaver = (saver, changed) => { b.saver = saver; b.changed = changed; };

function status(kind, text = STATUS[kind]) {
  b.status = [kind, text];
  if (b.el) {
    $('.sbstatus').textContent = text;
    $('.sbstatus').dataset.kind = kind;
    $('.sbdone span').textContent = kind === 'dirty' || kind === 'saving' || kind === 'error' ? 'Save and close' : 'Done';
  }
  b.changed();
}

const inPlane = () => Math.min(grid().sp[0], grid().sp[1]);

function showSize() {
  const d = brushRadius() * 2;
  $('.sbsize input[type=number]').value = d.toFixed(1);
  $('.sbsize input[type=range]').value = d;
  $('.sbvox').textContent = `≈ ${Math.max(1, Math.round(d / inPlane()))} voxels across`;
}

function setDiameter(d) {
  setRadius(Math.min(50, Math.max(Math.max(0.5, inPlane()), Math.round(d * 2) / 2)) / 2);
  showSize();
}

const sizeStep = (dir) => {
  const d = brushRadius() * 2;
  setDiameter((dir > 0 ? SIZES.find((s) => s > d + 1e-6) : [...SIZES].reverse().find((s) => s < d - 1e-6)) ?? d);
};

function refresh() {
  if (!b.el) return;
  const tool = segTool();
  b.el.querySelectorAll('.sbtool').forEach((n) => { n.classList.toggle('on', n.dataset.tool === tool); n.setAttribute('aria-checked', String(n.dataset.tool === tool)); });
  $('.sbopts').dataset.tool = tool;
  const h = history();
  $('[data-act=undo]').disabled = !h.undo || !!inPreview();
  $('[data-act=redo]').disabled = !h.redo || !!inPreview();
  $('.sbopts').hidden = !!inPreview();
  $('.sbpreview').hidden = !inPreview();
}

const ensureEditing = () => { if (!editingKey()) beginEdit(b.item); };

// a second click on the tool in hand puts it down: the mouse then only looks
function pick(tool) {
  if (inPreview()) return;
  const next = tool === segTool() ? 'navigate' : tool;
  if (next !== 'navigate') ensureEditing();
  useTool(next);
  refresh();
}

function schedule() {
  clearTimeout(b.timer);
  b.timer = setTimeout(save, SAVE_DELAY_MS);
}

function changed() {
  if (inPreview() || !checkpoint()) return;
  b.dirty = true;
  status('dirty');
  refresh();
  schedule();
}

async function save() {
  clearTimeout(b.timer);
  b.timer = null;
  if (!editingKey() || !b.dirty || inPreview()) return !b.dirty;
  if (b.saving) { b.again = true; return false; }
  const voxels = editVoxels();
  if (!voxels.length) {
    status('warn', b.item?.source === 'ai' ? 'The lesion is empty, so it is not saved. Choose Reject if it is not a lesion.' : 'Nothing painted yet');
    return false;
  }
  const mask = encode(voxels);
  b.saving = true;
  status('saving');
  try {
    // a new lesion takes its key before the panel lists it, so the panel never draws it a second time
    const item = b.item ? await b.saver.save(b.item, mask, b.first) : await b.saver.create(mask, renameEdit);
    if (!b.item) $('.sbname').textContent = `${item.title ?? ''} · Lesion missed by the AI`;
    Object.assign(b, { item, first: false, dirty: false, savedOnce: true });
    noteSaved(item.key, mask);
    status('saved', `✓ All changes saved · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
    return true;
  } catch (e) {
    status('error', `✗ Not saved (${e.message}) — click here to retry. Your painting is kept.`);
    return false;
  } finally {
    b.saving = false;
    refresh();
    if (b.again) { b.again = false; schedule(); }
  }
}

// slice numbers as the axial pane shows them
function sliceNumber(k) {
  const vp = state.engine.getViewport('AXIAL');
  const here = Math.round(toIjk(grid(), vp.getCamera().focalPoint)[2]);
  const n = vp.getNumberOfSlices();
  return (vp.getSliceIndex() === here ? k : n - 1 - k) + 1;
}

function runOp(op) {
  $('.sbops').hidden = true;
  if (inPreview()) return;
  ensureEditing();
  const shown = preview(op, {
    range: options().range, mm: Number($('[data-n=margin]').value) || 1, parts: Number($('[data-n=parts]').value) || 2, slice: sliceNumber,
  });
  if (shown.error) { status('warn', shown.error); return; }
  $('.pvtitle').textContent = `Preview: ${shown.title}`;
  $('.pvtext').textContent = shown.text;
  refresh();
}

async function apply() {
  const extra = applyPreview();
  refresh();
  if (checkpoint()) { b.dirty = true; status('dirty'); }
  await save();
  for (const part of extra) await b.saver.createPart(encode(part), `Split from ${b.label.split(' · ')[0]} (merged nodes)`);
  if (extra.length) status('saved', `✓ Split saved: this finding and ${extra.length} new finding${extra.length > 1 ? 's' : ''}`);
}

function drawn(voxels, add) {
  ensureEditing();
  const now = new Set(editVoxels());
  const ok = editable(options().range);
  voxels.forEach((i) => { if (add && ok(i)) now.add(i); if (!add) now.delete(i); });
  setEditVoxels([...now]);
  changed();
}

// docked over the top of the image area, so it never covers the anatomy; the panes move down to make room
function place() {
  const g = document.getElementById('grid');
  const r = g.getBoundingClientRect();
  Object.assign(b.el.style, { left: `${Math.round(r.left)}px`, top: `${Math.round(r.top)}px`, width: `${Math.round(r.width)}px` });
  const h = b.open ? b.el.offsetHeight : 0;
  if (Math.abs((parseFloat(g.style.paddingTop) || 0) - h) > 1) {
    g.style.paddingTop = h ? `${h}px` : '';
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
}

function build() {
  b.el = document.createElement('div');
  b.el.id = 'segbar';
  b.el.hidden = true;
  b.el.setAttribute('role', 'toolbar');
  b.el.setAttribute('aria-label', 'Segment editor');
  b.el.innerHTML = markup();
  document.body.append(b.el);
  fillControls(b.el, { tool: pick, size: setDiameter, op: runOp });
  const acts = {
    undo: () => { if (undo()) { b.dirty = true; status('dirty'); schedule(); refresh(); } },
    redo: () => { if (redo()) { b.dirty = true; status('dirty'); schedule(); refresh(); } },
    done: () => closeSeg(), smaller: () => sizeStep(-1), bigger: () => sizeStep(1),
    ops: () => { $('.sbops').hidden = !$('.sbops').hidden; }, usewindow: () => { windowAsRange(); updateRange(); },
    apply: () => apply(), cancel: () => { cancelPreview(); refresh(); status(b.dirty ? 'dirty' : 'idle'); },
  };
  b.el.addEventListener('click', (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a) acts[a](); });
  document.addEventListener('mousedown', (e) => { if (b.el && !e.target.closest('.sbmenu')) $('.sbops').hidden = true; }, true);
  $('.sbsize input[type=number]').addEventListener('change', (e) => setDiameter(Number(e.target.value)));
  $('.sbsize input[type=range]').addEventListener('input', (e) => setDiameter(Number(e.target.value)));
  $('[data-opt=sphere]').addEventListener('change', (e) => setSphere(e.target.checked));
  $('[data-opt=outline]').addEventListener('change', (e) => setSegOutline(e.target.checked));
  b.el.querySelectorAll('[data-opt=range], [data-r]').forEach((n) => n.addEventListener('change', updateRange));
  ['keydown', 'wheel'].forEach((t) => b.el.addEventListener(t, (e) => { if (e.target.matches('input')) e.stopPropagation(); }));
  $('.sbstatus').addEventListener('click', () => { if (b.status[0] === 'error') save(); });
  onEdits({ stroke: changed, draw: drawn, slice: () => { if (b.timer) save(); }, other: otherLesion });
  wireSegInput();
  window.addEventListener('resize', () => b.open && place());
  // a preview line or a wrapped status changes the toolbar's height; the panes follow it
  new ResizeObserver(() => b.open && place()).observe(b.el);
  window.addEventListener('beforeunload', (e) => { if (b.dirty) e.preventDefault(); });
}

function updateRange() {
  const on = $('[data-opt=range]').checked;
  setRange(on ? [Number($('[data-r="0"]').value), Number($('[data-r="1"]').value)].sort((x, y) => x - y) : null);
  $('.sbrange').classList.toggle('on', on);
}

// one lesion is edited at a time; touching another one with the eraser switches to it and says so
function otherLesion(index) {
  const key = ownerOf(index);
  if (!key) {
    status('warn', 'That spot is a tiny fragment of the AI segmentation, not a listed lesion, so it is not part of the review.');
    return true;
  }
  if (key === segOpenFor()) return false;
  b.note = 'Switched to this lesion — only one lesion is edited at a time. Erase again.';
  b.saver.select(key, segTool());
  return true;
}

// the range starts as the window the doctor is reading with: HU on CT, the scanner's own scale on MRI
function windowAsRange() {
  const voi = state.engine?.getViewport('AXIAL')?.getProperties().voiRange;
  if (!voi) return;
  $('[data-r="0"]').value = Math.round(voi.lower);
  $('[data-r="1"]').value = Math.round(voi.upper);
}

export async function openSeg(item, label, start = null) {
  if (b.open && segOpenFor() === (item?.key ?? 'new')) { if (start && start !== segTool()) pick(start); return; }
  if (!(await closeSeg())) return;
  if (!b.el) build();
  Object.assign(b, { open: true, item, label, first: true, dirty: false, savedOnce: false });
  b.el.hidden = false;
  $('.sbname').textContent = label;
  $('.sbunit').textContent = state.modality === 'CT' ? 'HU' : '(scanner units)';
  if (!$('[data-opt=range]').checked) windowAsRange();
  $('[data-n=parts]').value = String(item?.geometry?.pipeline?.sub_node_count ?? 2);
  showSize();
  useTool('navigate');
  if (start) pick(start);
  status(b.note ? 'warn' : 'idle', b.note ?? '');
  b.note = null;
  refresh();
  place();
}

// saves what is pending first; a new lesion that could not be saved is only dropped once the doctor agrees
export async function closeSeg() {
  if (!b.open) return true;
  if (inPreview()) cancelPreview();
  const ok = await save();
  if (!ok && !b.item && b.dirty && !window.confirm('The new lesion is not saved. Close and lose it?')) return false;
  if (editingKey()) endEdit(b.dirty || b.savedOnce, !b.dirty);
  useTool('navigate');
  Object.assign(b, { open: false, item: null, dirty: false });
  b.el.hidden = true;
  place();
  b.changed();
  return true;
}

// the split shown in the editor, started from the merged-nodes warning on the card
export function startSplit(parts) {
  if (!b.open) return;
  $('[data-n=parts]').value = String(parts);
  runOp('split');
}

export function segKey(e) {
  if (!b.open || e.target.closest?.('input, textarea, select')) return false;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) { (k === 'y' || e.shiftKey ? $('[data-act=redo]') : $('[data-act=undo]')).click(); return true; }
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const tool = { b: 'paint', e: 'erase', d: 'draw', k: 'cut' }[k];
  if (tool) { pick(tool); return true; }
  if (k === '[' || k === ']') { sizeStep(k === ']' ? 1 : -1); return true; }
  if (k === 'escape') {
    if (inPreview()) $('[data-act=cancel]').click();
    else if (segTool() !== 'navigate') pick(segTool());
    else closeSeg();
    return true;
  }
  return false;
}

export function segWheel(e) {
  if (!b.open || !e.shiftKey || !['paint', 'erase'].includes(segTool())) return false;
  sizeStep(-(e.deltaY || e.deltaX));
  return true;
}

document.addEventListener('omni-segtool', refresh);
