import { MouseBindings, annotation, primaryTool, state } from './engine.js';
import { api } from './session.js';
import { BOX_TOOL, annotationUid, boxMm, drawFindings, onBoxDrawn, onBoxEdited, removeStale, where } from './boxes.js';
import { locate, showBox, stackViewports } from './flat.js';
import { jumpTo, lesionFacts, scanSop } from './volume.js';
import { focus3d } from './render3d.js';
import { cancelDrawing, drawNewBox, fromFlat, setBoxes, toFlat } from './box3d.js';
import { info } from './dicomweb.js';
import { icon } from './icons.js';
import { card } from './cards.js';
import { registerLayer } from './layers.js';

const MARK = { accept: ' ✓', reject: ' ✗', adjust: ' ✓', added: '' };
const SIDE = { R: 'Right', L: 'Left' };
const FILTERS = {
  all: () => true,
  open: (i) => !i.decision,
  accepted: (i) => ['accept', 'adjust', 'added'].includes(i.decision),
  rejected: (i) => i.decision === 'reject',
};
const p = { items: [], context: null, active: null, editing: null, saving: null, rejecting: new Set(), adding: null, volume: false, filter: 'all', marks: true };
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
  return p.items.map((i) => {
    const title = i.source === 'ai' ? `F${++ai}` : `R${++reader}`;
    const conf = i.confidence != null ? ` ${(i.confidence * 100).toFixed(0)}%` : '';
    const visible = (p.marks && FILTERS[p.filter](i)) || p.editing === i.key;
    return { ...i, title, onImage: `${title}${MARK[i.decision] ?? ''}${conf}`, visible };
  });
}

const AXES = 'right–left × front–back × head–foot';
const size3d = (f) => `${[0, 1, 2].map((a) => Math.round(f[a + 3] - f[a])).join(' × ')} mm`;
const centre3d = (f) => [0, 1, 2].map((a) => (f[a] + f[a + 3]) / 2);
const box3dOf = (i) => (i.kind === 'box3d' ? i.box : i.adjusted_box?.length === 6 ? i.adjusted_box : null);

function factsOf(item) {
  if (item.kind === 'box3d') return [['Size', size3d(item.box), AXES]];
  if (item.kind === 'mask3d') return [...lesionFacts(item), ...(box3dOf(item) ? [['Your box', size3d(box3dOf(item)), AXES]] : [])];
  const found = locate(item.sop_instance_uid, item.frame);
  if (!found) return [['Location', 'Image not in this study']];
  const box = item.adjusted_box || item.box;
  const mm = boxMm(found.imageId, box);
  const view = /^([RL]) (CC|MLO)$/.exec(found.title);
  const frames = info(found.imageId)?.frames > 1 ? ` · frame ${item.frame}` : '';
  return [
    ['Location', `${view ? `${SIDE[view[1]]} breast · ${view[2]}` : found.title}${frames}`],
    ['Size', mm ? `${mm.width.toFixed(0)} × ${mm.height.toFixed(0)} mm` : `${Math.round(box[2] - box[0])} × ${Math.round(box[3] - box[1])} px`,
      mm ? (mm.plane === 'patient' ? '' : `measured at the ${mm.plane}`) : 'the image carries no pixel size'],
  ];
}

function header(ai) {
  const { context } = p;
  const decided = ai.filter((i) => i.decision).length;
  $('#pcount').textContent = ai.length;
  $('#pmodel').textContent = context.ai ? `${context.ai.model ?? 'Unnamed model'}${context.ai.version ? ` · version ${context.ai.version}` : ''}` : 'No AI result for this study yet';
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

const accepted = (i) => ['accept', 'adjust'].includes(i.decision) && !p.rejecting.has(i.key);

function handlers(i) {
  return {
    select: () => jump(i),
    accept: () => { if (accepted(i)) return; p.rejecting.delete(i.key); decide(i, { decision: 'accept' }); },
    reject: () => { if (i.decision === 'reject') return; p.editing = null; p.rejecting.add(i.key); render(); },
    reason: (reason) => decide(i, { decision: 'reject', reason, comment: i.comment ?? null }),
    fixBox: () => { p.editing = i.key; jump(i); },
    done: () => { p.editing = null; render(); },
    useAiBox: () => decide(i, { decision: 'accept', comment: i.comment ?? null }),
    remove: () => remove(i),
    comment: (text) => decide(i, { decision: i.decision, reason: i.reason, comment: text || null, box: i.adjusted_box || (i.source === 'ai' ? null : i.box) }),
    clear: () => {
      p.rejecting.delete(i.key);
      p.editing = null;
      if (i.decision) decide(i, { decision: 'undecided' }); else render();
    },
  };
}

export function render() {
  const list = titled();
  header(list.filter((i) => i.source === 'ai'));
  const shown = list.filter((i) => FILTERS[p.filter](i));
  $('#findings').replaceChildren(...shown.map((i) => card(i, {
    facts: factsOf(i), active: p.active === i.key, editing: p.editing === i.key, saving: p.saving === i.key,
    rejecting: p.rejecting.has(i.key), modality: state.modality,
  }, handlers(i))));
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = !p.context.ai ? 'The AI has not analysed this study yet.' : !list.length ? 'The AI marked nothing in this study.' : 'No findings in this group.';
    $('#findings').append(empty);
  }
  if (p.volume) {
    // the AI lesion's box is shown for the lesion in hand only; the segmentation already shows every lesion
    setBoxes(list.filter((i) => i.key === p.active || i.key === p.editing || (i.kind === 'box3d' && i.visible)).map((i) => ({
      key: i.key, id: i.title, kind: i.source === 'ai' ? 'ai' : 'reader', status: i.decision, editing: p.editing === i.key,
      box: box3dOf(i) ? fromFlat(box3dOf(i)) : { lo: [...i.geometry.box_lps.lo], hi: [...i.geometry.box_lps.hi] },
    })), (b) => {
      const item = p.items.find((i) => i.key === b.key);
      if (item) decide(item, { decision: item.source === 'ai' ? 'adjust' : 'added', box: toFlat(b.box), comment: item.comment ?? null });
    });
  } else {
    const flat = list.filter((i) => i.kind !== 'mask3d');
    removeStale(new Set(flat.map((i) => i.key)));
    stackViewports().forEach((vp) => drawFindings(vp, flat, p.editing));
  }
}

const replace = (updated) => { p.items = p.items.map((i) => (i.key === updated.key ? updated : i)); };

async function decide(item, body) {
  p.saving = item.key;
  render();
  try {
    replace(await api(`/findings/${item.key}/decision`, { method: 'PUT', body: JSON.stringify(body) }));
    p.rejecting.delete(item.key);
    showError('');
    toast(body.decision === 'undecided' ? 'Decision cleared' : 'Saved');
  } catch (e) {
    showError(`Not saved (${item.key}): ${e.message}`);
  } finally {
    p.saving = null;
    render();
  }
}

function jump(item) {
  p.active = item.key;
  render();
  if (item.kind === 'mask3d' || item.kind === 'box3d') {
    jumpTo(item.kind === 'mask3d' ? item.geometry.focus_lps : centre3d(item.box));
    if (item.kind === 'mask3d') focus3d(item.geometry);
    return;
  }
  const found = locate(item.sop_instance_uid, item.frame);
  if (!found) return;
  annotation.selection.setAnnotationSelected(annotationUid(item.key), true);
  showBox(found, item.adjusted_box || item.box);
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
    group.setToolActive(p.adding, { bindings: [{ mouseButton: MouseBindings.Primary }] });
    p.adding = null;
  }
  addButton(on);
}

async function addInVolume() {
  p.adding = 'box3d';
  addButton(true);
  const box = await drawNewBox();
  p.adding = null;
  addButton(false);
  if (!box) return;
  try {
    const created = await api('/findings', { method: 'POST', body: JSON.stringify({ sop_instance_uid: scanSop(), frame: 1, box: toFlat(box) }) });
    p.items.push(created);
    // a box drawn on one plane gets a default depth, so it opens for editing in the other planes
    p.active = created.key;
    p.editing = created.key;
    showError('');
    toast('Lesion added — set its depth in the other planes');
  } catch (e) {
    showError(`Not saved (new lesion): ${e.message}`);
  }
  render();
}

export function step(delta) {
  const list = titled().filter((i) => FILTERS[p.filter](i));
  if (!list.length) return;
  const at = list.findIndex((i) => i.key === p.active);
  jump(list[(at + delta + list.length) % list.length]);
}

export const cancelAdding = () => (p.volume ? cancelDrawing() : setAdding(false));

export function startPanel(context, items, volume) {
  Object.assign(p, { context, items, volume });
  $('#volume-note').hidden = !volume;
  registerLayer('marks', (on) => { p.marks = on; render(); });
  document.querySelectorAll('#filters button').forEach((b) => b.addEventListener('click', () => {
    p.filter = b.dataset.filter;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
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
  onBoxDrawn(async (imageId, box) => {
    setAdding(false);
    const [sop, frame] = where(imageId).split(':');
    try {
      const created = await api('/findings', { method: 'POST', body: JSON.stringify({ sop_instance_uid: sop, frame: Number(frame), box }) });
      p.items.push(created);
      p.active = created.key;
      showError('');
      toast('Lesion added');
    } catch (e) {
      showError(`Not saved (new lesion): ${e.message}`);
    }
    render();
  });
  render();
}
