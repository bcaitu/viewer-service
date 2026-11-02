import { MouseBindings, annotation, primaryTool, state } from './engine.js';
import { api } from './session.js';
import { BOX_TOOL, annotationUid, boxMm, drawFindings, onBoxDrawn, onBoxEdited, removeStale, where } from './boxes.js';
import { locate, showImage, stackViewports } from './flat.js';
import { describeLesion, jumpTo } from './volume.js';
import { info } from './dicomweb.js';

// the bridge accepts exactly these codes; the wording differs because CT findings are lymph nodes
const REASONS = {
  breast: [
    ['normal-tissue', 'Normal tissue / background'], ['vessel', 'Vessel'], ['lymph-node', 'Lymph node'],
    ['benign', 'Benign finding (cyst, fibroadenoma…)'], ['artefact', 'Artefact'], ['implant', 'Implant'],
    ['outside-breast', 'Outside the breast'], ['duplicate', 'Same lesion as another finding'], ['other', 'Other (write a comment)'],
  ],
  CT: [
    ['normal-tissue', 'Not a node: normal tissue or another structure'], ['vessel', 'Vessel'], ['artefact', 'Artefact'],
    ['duplicate', 'Same node as another finding'], ['other', 'Other (write a comment)'],
  ],
};
const STATE = { accept: 'Accepted', reject: 'Rejected', adjust: 'Box adjusted', added: 'Added by you' };
const MARK = { accept: ' ✓', reject: ' ✗', adjust: ' ✓', added: '' };
const ACCEPTED = ['accept', 'adjust', 'added'];
const p = { items: [], context: null, active: null, editing: null, saving: null, rejecting: new Set(), adding: null, volume: false };
const $ = (s) => document.querySelector(s);

function showError(text) {
  $('#error').hidden = !text;
  $('#error').textContent = text;
}

function titled() {
  let ai = 0;
  let reader = 0;
  const only = $('#only-accepted').checked;
  return p.items.map((i) => {
    const title = i.source === 'ai' ? `F${++ai}` : `R${++reader}`;
    const conf = i.confidence != null ? ` ${(i.confidence * 100).toFixed(0)}%` : '';
    return { ...i, title, onImage: `${title}${MARK[i.decision] ?? ''}${conf}`, visible: !only || ACCEPTED.includes(i.decision) };
  });
}

function describe(item) {
  if (item.kind === 'mask3d') return describeLesion(item);
  const found = locate(item.sop_instance_uid, item.frame);
  if (!found) return { where: 'image not in this study', size: '' };
  const box = item.adjusted_box || item.box;
  const mm = boxMm(found.imageId, box);
  const frames = info(found.imageId)?.frames > 1 ? ` · frame ${item.frame}` : '';
  return {
    where: `${found.title}${frames}`,
    size: mm ? `${mm.width.toFixed(0)} × ${mm.height.toFixed(0)} mm${mm.plane === 'patient' ? '' : ` (${mm.plane})`}`
      : `${Math.round(box[2] - box[0])} × ${Math.round(box[3] - box[1])} px (image not calibrated)`,
  };
}

function confidence(i) {
  if (i.confidence_hidden) return 'AI confidence is shown after your decision';
  return i.confidence == null ? 'AI confidence: not provided by the model' : `AI confidence ${(i.confidence * 100).toFixed(0)}% (shown after your decision)`;
}

function button(text, d, on, action) {
  const b = document.createElement('button');
  b.textContent = text;
  b.dataset.d = d;
  b.classList.toggle('on', on);
  b.addEventListener('click', (e) => { e.stopPropagation(); action(); });
  return b;
}

function card(i) {
  const ai = i.source === 'ai';
  const c = document.createElement('div');
  c.className = `finding ${i.source} ${i.decision ?? 'open'} ${p.active === i.key ? 'on' : ''}`;
  c.dataset.key = i.key;
  c.innerHTML = `<div class="fhead"><span class="fname"></span><span class="flabel"></span><span class="fstate"></span></div>
    <div class="fmeta where"></div><div class="fmeta size"></div><div class="decide"></div>`;
  const { where: place, size } = describe(i);
  c.querySelector('.fname').textContent = i.title;
  c.querySelector('.flabel').textContent = ai ? i.label : 'missed by the AI';
  c.querySelector('.fstate').textContent = p.saving === i.key ? 'Saving…' : STATE[i.decision] ?? 'Not decided';
  c.querySelector('.where').textContent = place;
  c.querySelector('.size').textContent = size;
  const row = c.querySelector('.decide');
  if (ai) {
    row.append(button('✓ Accept', 'accept', i.decision === 'accept', () => decide(i, { decision: 'accept' })));
    row.append(button('✗ Reject', 'reject', i.decision === 'reject' || p.rejecting.has(i.key), () => { p.rejecting.add(i.key); render(); }));
  }
  if (i.kind !== 'mask3d') {
    const editing = p.editing === i.key;
    row.append(button(editing ? 'Done' : '⤢ Adjust box', 'adjust', editing, () => (editing ? stopEditing() : edit(i))));
  }
  if (!ai) row.append(button('Remove', 'remove', false, () => remove(i)));
  if (p.editing === i.key) c.insertAdjacentHTML('beforeend', '<div class="editing">Drag the box corners on the image. Changes save by themselves.</div>');
  if (ai && (p.rejecting.has(i.key) || i.decision === 'reject')) {
    const reason = document.createElement('select');
    reason.add(new Option('Why is it wrong? (required)', ''));
    REASONS[state.modality === 'CT' ? 'CT' : 'breast'].forEach(([v, t]) => reason.add(new Option(t, v)));
    reason.value = i.reason ?? '';
    reason.addEventListener('click', (e) => e.stopPropagation());
    reason.addEventListener('change', () => reason.value && decide(i, { decision: 'reject', reason: reason.value, comment: i.comment ?? null }));
    c.append(reason);
  }
  if (i.decision) {
    const note = document.createElement('textarea');
    note.rows = 1;
    note.maxLength = 2000;
    note.placeholder = 'Comment (optional)';
    note.value = i.comment ?? '';
    note.addEventListener('click', (e) => e.stopPropagation());
    note.addEventListener('blur', () => {
      if (note.value === (i.comment ?? '')) return;
      decide(i, { decision: i.decision, reason: i.reason, comment: note.value || null, box: i.adjusted_box || (ai ? null : i.box) });
    });
    c.append(note);
  }
  if (ai) c.insertAdjacentHTML('beforeend', `<div class="conf">${confidence(i)}</div>`);
  c.addEventListener('click', () => jump(i));
  c.hidden = !i.visible;
  return c;
}

function redraw(list) {
  if (p.volume) return;
  const flat = list.filter((i) => i.kind !== 'mask3d');
  removeStale(new Set(flat.map((i) => i.key)));
  stackViewports().forEach((vp) => drawFindings(vp, flat, p.editing));
}

export function render() {
  const list = titled();
  const ai = list.filter((i) => i.source === 'ai');
  const { context } = p;
  $('#context').innerHTML = '';
  $('#context').append(
    Object.assign(document.createElement('div'), { textContent: `Reviewer: ${context.reviewer?.name ?? ''}` }),
    Object.assign(document.createElement('div'), {
      textContent: context.ai ? `AI: ${context.ai.model ?? 'unnamed model'} ${context.ai.version ?? ''}` : 'No AI result for this study yet',
    }),
  );
  if (context.ai) $('#context').append(Object.assign(document.createElement('div'), { textContent: `${ai.filter((i) => i.decision).length} of ${ai.length} AI findings decided` }));
  $('#warnings').replaceChildren(...(context.ai?.warnings ?? []).map((w) => Object.assign(document.createElement('div'), { textContent: `⚠ ${w}` })));
  $('#findings').replaceChildren(...list.map(card));
  if (context.ai && !list.length) $('#findings').append(Object.assign(document.createElement('div'), { className: 'lbl', textContent: 'The AI marked nothing in this study.' }));
  redraw(list);
}

const replace = (updated) => { p.items = p.items.map((i) => (i.key === updated.key ? updated : i)); };

async function decide(item, body) {
  p.saving = item.key;
  render();
  try {
    replace(await api(`/findings/${item.key}/decision`, { method: 'PUT', body: JSON.stringify(body) }));
    p.rejecting.delete(item.key);
    showError('');
  } catch (e) {
    showError(`NOT SAVED (${item.key}): ${e.message}`);
  } finally {
    p.saving = null;
    render();
  }
}

function jump(item) {
  p.active = item.key;
  if (item.kind === 'mask3d') {
    jumpTo(item.geometry.focus_lps);
  } else {
    const found = locate(item.sop_instance_uid, item.frame);
    if (found) {
      showImage(found.vp, found.imageId);
      annotation.selection.setAnnotationSelected(annotationUid(item.key), true);
    }
  }
  render();
}

function edit(item) {
  p.editing = item.key;
  jump(item);
}

function stopEditing() {
  p.editing = null;
  render();
}

async function remove(item) {
  try {
    await api(`/findings/${item.key}`, { method: 'DELETE' });
    p.items = p.items.filter((i) => i.key !== item.key);
    render();
  } catch (e) {
    showError(`NOT SAVED: ${e.message}`);
  }
}

function startAdding() {
  const group = state.toolGroup;
  p.adding = primaryTool();
  state.tools.forEach((t) => group.setToolPassive(t));
  group.setToolActive(BOX_TOOL, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  $('#add-lesion').classList.add('on');
  $('#add-lesion').textContent = 'Drag a box around the lesion on the image…';
}

function stopAdding() {
  const group = state.toolGroup;
  group.setToolPassive(BOX_TOOL);
  group.setToolActive(p.adding, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  p.adding = null;
  $('#add-lesion').classList.remove('on');
  $('#add-lesion').textContent = '+ Add a lesion the AI missed';
}

export function step(delta) {
  const list = titled().filter((i) => i.visible);
  if (!list.length) return;
  const at = list.findIndex((i) => i.key === p.active);
  jump(list[(at + delta + list.length) % list.length]);
}

export function startPanel(context, items, volume) {
  Object.assign(p, { context, items, volume });
  $('#only-accepted-row').hidden = volume;
  $('#add-lesion').hidden = volume;
  $('#volume-note').hidden = !volume;
  $('#only-accepted').addEventListener('change', render);
  $('#add-lesion').addEventListener('click', () => (p.adding ? stopAdding() : startAdding()));
  onBoxEdited((key, box) => {
    const item = p.items.find((i) => i.key === key);
    if (item) decide(item, { decision: item.source === 'ai' ? 'adjust' : 'added', box, comment: item.comment ?? null });
  });
  onBoxDrawn(async (imageId, box) => {
    if (p.adding) stopAdding();
    const [sop, frame] = where(imageId).split(':');
    try {
      const created = await api('/findings', { method: 'POST', body: JSON.stringify({ sop_instance_uid: sop, frame: Number(frame), box }) });
      p.items.push(created);
      p.active = created.key;
      showError('');
    } catch (e) {
      showError(`NOT SAVED (new lesion): ${e.message}`);
    }
    render();
  });
  render();
}
