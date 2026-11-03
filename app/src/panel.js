import { MouseBindings, annotation, primaryTool, setTool, state } from './engine.js';
import { api } from './session.js';
import { BOX_TOOL, annotationUid, drawFindings, onBoxDrawn, onBoxEdited, removeStale, where } from './boxes.js';
import { locate, showBox, stackViewports } from './flat.js';
import { jumpTo, scanSop } from './volume.js';
import { focus3d } from './render3d.js';
import { cancelDrawing, drawNewBox, fromFlat, setBoxes, toFlat } from './box3d.js';
import { icon } from './icons.js';
import { card } from './cards.js';
import { box3dOf, factsOf, sizeOf } from './facts.js';
import { layers, registerLayer } from './layers.js';

const MARK = { accept: ' ✓', reject: ' ✗', adjust: ' ✓', uncertain: ' ?', added: '' };
const FILTERS = {
  all: () => true,
  open: (i) => !i.decision,
  accepted: (i) => ['accept', 'adjust', 'added'].includes(i.decision),
  rejected: (i) => i.decision === 'reject',
};
const p = {
  items: [], context: null, active: null, editing: null, saving: null, rejecting: new Set(), correcting: new Set(),
  adding: null, volume: false, filter: 'all', sort: 'ai', marks: true,
  opened: performance.now(), focusAt: performance.now(), lastAt: performance.now(),
};
const $ = (s) => document.querySelector(s);
let toastTimer;

function toast(text) {
  const t = $('#toast');
  t.innerHTML = icon('check', 15);
  t.append(text);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

function showError(text) {
  $('#error').hidden = !text;
  $('#error').textContent = text;
}

function titled() {
  let ai = 0;
  let reader = 0;
  const list = p.items.map((i) => {
    const title = i.source === 'ai' ? `F${++ai}` : `R${++reader}`;
    const conf = i.confidence != null ? ` ${(i.confidence * 100).toFixed(0)}%` : '';
    const visible = (p.marks && FILTERS[p.filter](i)) || p.editing === i.key;
    return { ...i, title, onImage: `${title}${MARK[i.decision] ?? ''}${conf}`, visible };
  });
  return p.sort === 'size' ? [...list].sort((a, b) => sizeOf(b) - sizeOf(a)) : list;
}

function modelLine(ai) {
  const box = $('#pmodel');
  box.replaceChildren();
  if (!ai) { box.textContent = 'No AI result for this study yet'; return; }
  const version = String(ai.version ?? '').trim();
  const known = version && !['unknown', 'none', 'null'].includes(version.toLowerCase());
  box.append(`${ai.model ?? 'Unnamed model'} · ${known ? `version ${version}` : 'version not recorded'}`);
  box.title = Object.entries(ai.details ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (!known) {
    const warn = document.createElement('div');
    warn.className = 'modelwarn';
    warn.textContent = 'Decisions on this study cannot be traced to an exact model version.';
    box.append(warn);
  }
}

function header(ai) {
  const { context } = p;
  const decided = ai.filter((i) => i.decision).length;
  $('#pcount').textContent = ai.length;
  modelLine(context.ai);
  $('#pbar').style.width = ai.length ? `${(100 * decided) / ai.length}%` : '0';
  $('.progress').classList.toggle('done', ai.length > 0 && decided === ai.length);
  $('#plabel').textContent = !ai.length ? '' : decided === ai.length ? `All ${ai.length} findings reviewed` : `${decided} of ${ai.length} reviewed`;
  $('#reviewer').textContent = `Reviewer: ${context.reviewer?.name ?? '—'}`;
  $('#notices').replaceChildren(...(context.ai?.warnings ?? []).map((w) => {
    const n = document.createElement('div');
    n.className = 'notice';
    n.innerHTML = icon('warn', 16);
    n.append(w);
    return n;
  }));
}

function clearPending(i) {
  p.rejecting.delete(i.key);
  p.correcting.delete(i.key);
}

// an answer that needs nothing more; picking the saved answer again only drops a half-made other one
function settle(i, decision, advance = false) {
  const pending = p.rejecting.has(i.key) || p.correcting.has(i.key);
  clearPending(i);
  p.editing = null;
  if (i.decision !== decision) decide(i, { decision }, advance);
  else if (pending) render();
  else if (advance) nextOpen();
}

function handlers(i) {
  return {
    select: () => jump(i),
    accept: () => settle(i, 'accept'),
    correct: () => { clearPending(i); p.correcting.add(i.key); p.editing = i.key; jump(i); },
    reject: () => { if (i.decision === 'reject') return; clearPending(i); p.editing = null; p.rejecting.add(i.key); render(); },
    uncertain: () => settle(i, 'uncertain'),
    reason: (reason) => decide(i, { decision: 'reject', reason, comment: i.comment ?? null }, p.keyboard),
    editBox: () => { p.editing = i.key; jump(i); },
    done: () => { p.editing = null; render(); },
    remove: () => remove(i),
    comment: (text) => decide(i, { decision: i.decision, reason: i.reason, comment: text || null, box: i.adjusted_box || (i.source === 'ai' ? null : i.box) }, false, true),
    clear: () => {
      clearPending(i);
      p.editing = null;
      if (i.decision) decide(i, { decision: 'undecided' }); else render();
    },
  };
}

function view3dBoxes(list) {
  // the AI lesion's box is shown for the lesion in hand only; the segmentation already shows every lesion
  setBoxes(list.filter((i) => i.key === p.active || i.key === p.editing || (i.kind === 'box3d' && i.visible)).map((i) => ({
    key: i.key, id: i.title, kind: i.source === 'ai' ? 'ai' : 'reader', status: i.decision, editing: p.editing === i.key,
    box: box3dOf(i) ? fromFlat(box3dOf(i)) : { lo: [...i.geometry.box_lps.lo], hi: [...i.geometry.box_lps.hi] },
  })), (b) => {
    const item = p.items.find((i) => i.key === b.key);
    if (item) decide(item, { decision: item.source === 'ai' ? 'adjust' : 'added', box: toFlat(b.box), comment: item.comment ?? null });
  });
}

export function render() {
  const list = titled();
  header(list.filter((i) => i.source === 'ai'));
  const shown = list.filter((i) => FILTERS[p.filter](i));
  $('#findings').replaceChildren(...shown.map((i) => card(i, {
    facts: factsOf(i), active: p.active === i.key, editing: p.editing === i.key, saving: p.saving === i.key,
    rejecting: p.rejecting.has(i.key), correcting: p.correcting.has(i.key), modality: state.modality,
  }, handlers(i))));
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = !p.context.ai ? 'The AI has not analysed this study yet.' : !list.length ? 'The AI marked nothing in this study.' : 'No findings in this group.';
    $('#findings').append(empty);
  }
  if (p.volume) {
    view3dBoxes(list);
  } else {
    const flat = list.filter((i) => i.kind !== 'mask3d');
    removeStale(new Set(flat.map((i) => i.key)));
    stackViewports().forEach((vp) => drawFindings(vp, flat, p.editing));
  }
}

const replace = (updated) => { p.items = p.items.map((i) => (i.key === updated.key ? updated : i)); };

// what the doctor could see and how long they looked, stored with every decision for the reader study
function logged(item, keep) {
  if (keep && item.logged) return item.logged;
  const now = performance.now();
  const since = p.active === item.key ? Math.max(p.focusAt, p.lastAt) : p.lastAt;
  return {
    overlay_visible: p.volume ? layers.seg : layers.marks,
    reading_ms: Math.round(now - since),
    case_ms: Math.round(now - p.opened),
  };
}

async function decide(item, body, advance = false, keep = false) {
  p.saving = item.key;
  render();
  try {
    replace(await api(`/findings/${item.key}/decision`, { method: 'PUT', body: JSON.stringify({ ...body, ...logged(item, keep) }) }));
    if (!keep) p.lastAt = performance.now();
    if (body.decision !== 'adjust' && body.decision !== 'added') clearPending(item);
    showError('');
    toast(body.decision === 'undecided' ? 'Decision cleared' : 'Saved');
  } catch (e) {
    showError(`Not saved (${item.key}): ${e.message}`);
    advance = false;
  } finally {
    p.saving = null;
    render();
  }
  if (advance) nextOpen();
}

function jump(item) {
  if (p.active !== item.key) p.focusAt = performance.now();
  p.active = item.key;
  render();
  document.querySelector(`.card[data-key="${item.key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (item.kind === 'mask3d' || item.kind === 'box3d') {
    jumpTo(item.kind === 'mask3d' ? item.geometry.focus_lps : [0, 1, 2].map((a) => (item.box[a] + item.box[a + 3]) / 2));
    if (item.kind === 'mask3d') focus3d(item.geometry);
    return;
  }
  const found = locate(item.sop_instance_uid, item.frame);
  if (!found) return;
  annotation.selection.setAnnotationSelected(annotationUid(item.key), true);
  showBox(found, item.adjusted_box || item.box);
}

function nextOpen() {
  const list = titled().filter((i) => i.source === 'ai' && FILTERS[p.filter](i));
  const at = list.findIndex((i) => i.key === p.active);
  const next = [...list.slice(at + 1), ...list.slice(0, at + 1)].find((i) => !i.decision);
  if (next) jump(next);
}

// keyboard answers act on the selected finding, or on the first one still to review
export function answer(kind) {
  const list = titled().filter((i) => i.source === 'ai');
  const item = list.find((i) => i.key === p.active) ?? list.find((i) => !i.decision);
  if (!item) return;
  if (p.active !== item.key) {
    jump(item);
    // the doctor was reading the images before picking this finding, so the time runs from the previous answer
    p.focusAt = p.lastAt;
  }
  const on = handlers(item);
  p.keyboard = true;
  if (kind === 'accept' || kind === 'uncertain') {
    settle(item, kind, true);
  } else {
    on[kind]();
    if (kind === 'reject') requestAnimationFrame(() => document.querySelector(`.card[data-key="${item.key}"] select.reason`)?.focus());
  }
}

async function remove(item) {
  try {
    await api(`/findings/${item.key}`, { method: 'DELETE' });
    p.items = p.items.filter((i) => i.key !== item.key);
    toast('Removed');
    render();
  } catch (e) {
    showError(`Not saved: ${e.message}`);
  }
}

function addButton(on) {
  $('#add-lesion').classList.toggle('on', on);
  $('#add-lesion span').textContent = on ? 'Drag a box around the lesion on the image…' : 'Mark a lesion the AI missed';
}

function setAdding(on) {
  const group = state.toolGroup;
  if (on) {
    p.adding = primaryTool();
    state.tools.forEach((t) => group.setToolPassive(t));
    group.setToolActive(BOX_TOOL, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  } else if (p.adding) {
    group.setToolPassive(BOX_TOOL);
    setTool(p.adding);
    p.adding = null;
  }
  addButton(on);
}

async function created(body, editing) {
  try {
    const item = await api('/findings', { method: 'POST', body: JSON.stringify(body) });
    p.items.push(item);
    p.active = item.key;
    if (editing) p.editing = item.key;
    showError('');
    toast(editing ? 'Lesion added — set its depth in the other planes' : 'Lesion added');
  } catch (e) {
    showError(`Not saved (new lesion): ${e.message}`);
  }
  render();
}

async function addInVolume() {
  p.adding = 'box3d';
  addButton(true);
  const box = await drawNewBox();
  p.adding = null;
  addButton(false);
  // a box drawn on one plane gets a default depth, so it opens for editing in the other planes
  if (box) created({ sop_instance_uid: scanSop(), frame: 1, box: toFlat(box) }, true);
}

export function step(delta) {
  const list = titled().filter((i) => FILTERS[p.filter](i));
  if (!list.length) return;
  const at = list.findIndex((i) => i.key === p.active);
  jump(list[(at + delta + list.length) % list.length]);
}

export function cancelAdding() {
  if (!p.adding) return false;
  if (p.volume) cancelDrawing(); else setAdding(false);
  return true;
}

export function startPanel(context, items, volume) {
  Object.assign(p, { context, items, volume });
  $('#volume-note').hidden = !volume;
  registerLayer('marks', (on) => { p.marks = on; render(); });
  document.querySelectorAll('#filters button').forEach((b) => b.addEventListener('click', () => {
    p.filter = b.dataset.filter;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
  $('#sort').addEventListener('change', () => { p.sort = $('#sort').value; render(); });
  $('#add-lesion').hidden = false;
  $('#add-lesion').addEventListener('click', () => {
    if (!volume) setAdding(!p.adding);
    else if (p.adding) cancelDrawing();
    else addInVolume();
  });
  onBoxEdited((key, box) => {
    const item = p.items.find((i) => i.key === key);
    if (item) decide(item, { decision: item.source === 'ai' ? 'adjust' : 'added', box, comment: item.comment ?? null });
  });
  onBoxDrawn((imageId, box) => {
    setAdding(false);
    const [sop, frame] = where(imageId).split(':');
    created({ sop_instance_uid: sop, frame: Number(frame), box }, false);
  });
  document.addEventListener('mousedown', () => { p.keyboard = false; }, true);
  render();
}

