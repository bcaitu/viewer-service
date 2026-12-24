import { annotation, state } from '../core/engine.js';
import { api } from '../core/session.js';
import { annotationUid, drawFindings, onBoxDrawn, onBoxEdited, removeStale, where } from './boxes.js';
import { locate, showBox, stackViewports } from '../images/flat.js';
import { jumpTo } from '../images/volume.js';
import { focus3d } from '../images/render3d.js';
import { closeSeg, segOpenFor, segStatus, startSplit } from '../segmentation/segbar.js';
import { lesionVoxels, specks, syncMasks } from '../segmentation/maskedit.js';
import { valueAt } from '../segmentation/labelmap.js';
import { pieces } from '../segmentation/segops.js';
import { grid } from '../segmentation/maskcodec.js';
import { trackAxes } from './axes.js';
import { centreOf, largestSliceCentre } from '../segmentation/measure.js';
import { card, newLesionCard } from './cards.js';
import { clinicalName, factsOf } from './facts.js';
import { ask } from './ask.js';
import { t } from '../core/i18n.js';
import { layers, registerLayer } from '../screen/layers.js';
import { showPane } from '../screen/layout.js';
import { header, showError, toast } from './panelhead.js';
import { $, FILTERS, clearPending, p, titled } from './panelstate.js';
import { addInVolume, created, openTools, setAdding, wireSegSaver } from './paneladd.js';

export { cancelAdding } from './paneladd.js';

function settle(i, decision, advance = false) {
  const pending = p.rejecting.has(i.key) || p.correcting.has(i.key);
  clearPending(i);
  p.editing = null;
  if (i.decision !== decision) decide(i, { decision }, advance);
  else if (pending) render();
  else if (advance) nextOpen();
}

const fresh = (i) => titled().find((x) => x.key === i.key) ?? i;

function drawing(i) {
  if (i.kind === 'mask3d') return { mask: (i.decision === 'adjust' ? i.adjusted_mask : i.mask) || undefined };
  return { box: i.adjusted_box || (i.source === 'ai' ? null : i.box) };
}

const REPLACES = {
  accept: ['Accept means the AI\'s original outline was right. Your corrected outline would no longer count.', 'Use the AI original'],
  reject: ['Reject means this is not a lesion. Your corrected outline would no longer count.', 'Reject it'],
  uncertain: ['Uncertain means you cannot decide. Your corrected outline would no longer count.', 'Mark uncertain'],
};

async function beforeAnswer(i, answer) {
  if (i.kind !== 'mask3d') return true;
  if (segOpenFor() === i.key && !(await closeSeg())) return false;
  if (fresh(i).decision !== 'adjust') return true;
  const [text, replace] = REPLACES[answer];
  return ask({
    title: `You corrected ${i.title} · ${clinicalName(i)}`,
    text: `${text} Your correction is already saved and counts as your decision.`,
    choices: [{ label: 'Keep my correction', value: false, kind: 'safe' }, { label: replace, value: true, kind: 'replace' }],
  });
}

function handlers(i) {
  const mask = i.kind === 'mask3d';
  const answerWith = (answer, fn) => async () => { if (await beforeAnswer(i, answer)) fn(fresh(i)); };
  return {
    select: () => jump(i),
    accept: answerWith('accept', (x) => settle(x, 'accept')),
    correct: () => {
      clearPending(i);
      p.correcting.add(i.key);
      if (!mask) p.editing = i.key;
      jump(i, mask ? 'paint' : null);
    },
    reject: answerWith('reject', (x) => {
      if (x.decision === 'reject') return;
      clearPending(x); p.editing = null; p.rejecting.add(x.key); render();
    }),
    uncertain: answerWith('uncertain', (x) => settle(x, 'uncertain')),
    reason: (reason) => decide(i, { decision: 'reject', reason, comment: i.comment ?? null }, p.keyboard),
    editBox: () => { if (!mask) p.editing = i.key; jump(i, mask ? 'paint' : null); },
    done: () => { p.editing = null; render(); },
    remove: () => remove(i),
    centre: () => look(i, 'centre'),
    largest: () => look(i, 'largest'),
    station: (code) => decide(fresh(i), { decision: fresh(i).decision ?? 'undecided', reason: fresh(i).reason, comment: fresh(i).comment ?? null, station: code, ...drawing(fresh(i)) }, false, true),
    split: async (parts) => { jump(i, null); await openTools(i, null); startSplit(parts); },
    revert: async () => {
      if (!window.confirm(t('Go back to the AI outline of this lesion? Your painted version stays in the history but no longer counts.'))) return;
      if (segOpenFor() === i.key && !(await closeSeg())) return;
      decide(i, { decision: 'undecided' });
    },
    comment: (text) => decide(i, { decision: i.decision, reason: i.reason, comment: text || null, ...drawing(i) }, false, true),
    clear: async () => {
      if (mask && segOpenFor() === i.key && !(await closeSeg())) return;
      clearPending(i);
      p.editing = null;
      if (fresh(i).decision) decide(i, { decision: 'undecided' }); else render();
    },
  };
}

let fragmentList = null;
function fragments() {
  if (!fragmentList) {
    const mm3 = grid().sp.reduce((x, y) => x * y, 1);
    fragmentList = pieces(specks()).map((part) => ({ mm3: part.length * mm3, show: () => jumpTo(centreOf(part)) }));
  }
  return fragmentList;
}

let axesFor = null;
function axesOfActive(list) {
  const item = list.find((i) => i.key === p.active && i.kind === 'mask3d');
  const key = item ? `${item.key}|${item.decision}|${item.adjusted_mask?.voxels ?? item.mask?.voxels ?? ''}|${segOpenFor()}` : null;
  if (key === axesFor) return;
  axesFor = key;
  trackAxes(item ? () => lesionVoxels(item) : null);
}

export function render() {
  const list = titled();
  if (p.volume) syncMasks(list);
  header(p.context, list.filter((i) => i.source === 'ai'), p.volume ? fragments : null);
  const shown = list.filter((i) => FILTERS[p.filter](i));
  $('#findings').replaceChildren(...shown.map((i) => card(i, {
    facts: factsOf(i), active: p.active === i.key, editing: p.editing === i.key, saving: p.saving === i.key,
    rejecting: p.rejecting.has(i.key), correcting: p.correcting.has(i.key), modality: state.modality,
    seg: segOpenFor() === i.key, segStatus: segStatus(),
  }, handlers(i))));
  if (segOpenFor() === 'new') $('#findings').prepend(newLesionCard({ segStatus: segStatus() }));
  if (!shown.length && segOpenFor() !== 'new') {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = !p.context.ai ? 'The AI has not analysed this study yet.' : !list.length ? 'The AI marked nothing in this study.' : 'No findings in this group.';
    $('#findings').append(empty);
  }
  if (p.volume) {
    axesOfActive(list);
  } else if (p.surface) {
    p.surface.draw(list.filter((i) => i.kind !== 'mask3d'), p.editing);
  } else {
    const flat = list.filter((i) => i.kind !== 'mask3d');
    removeStale(new Set(flat.map((i) => i.key)));
    stackViewports().forEach((vp) => drawFindings(vp, flat, p.editing));
  }
}

const replace = (updated) => { p.items = p.items.map((i) => (i.key === updated.key ? updated : i)); };

export function logged(item, keep) {
  if (keep && item.logged) return item.logged;
  const now = performance.now();
  const since = p.active === item.key ? Math.max(p.focusAt, p.lastAt) : p.lastAt;
  return {
    overlay_visible: p.volume ? layers.seg : layers.marks,
    reading_ms: Math.round(now - since),
    case_ms: Math.round(now - p.opened),
  };
}

export async function decide(item, body, advance = false, keep = false) {
  const station = body.station !== undefined ? body.station : fresh(item).station;
  if (station) body = { ...body, station };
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
    return false;
  } finally {
    p.saving = null;
    render();
  }
  if (advance) nextOpen();
  return true;
}

export function jump(item, tool = null) {
  if (p.active !== item.key) p.focusAt = performance.now();
  p.active = item.key;
  render();
  document.querySelector(`.card[data-key="${item.key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (item.kind === 'mask3d' || item.kind === 'box3d') {
    jumpTo(item.kind === 'mask3d' ? centreOf(lesionVoxels(item)) ?? item.geometry.focus_lps : [0, 1, 2].map((a) => (item.box[a] + item.box[a + 3]) / 2));
    if (item.kind !== 'mask3d') { closeSeg(); return; }
    const voxels = lesionVoxels(item);
    focus3d(item.geometry, voxels?.length ? valueAt(voxels[0]) : null);
    if (tool) openTools(item, tool);
    else if (segOpenFor() && segOpenFor() !== item.key) closeSeg();
    return;
  }
  if (p.surface) { p.surface.show(item.sop_instance_uid, item.adjusted_box || item.box); return; }
  const found = locate(item.sop_instance_uid, item.frame);
  if (!found) return;
  annotation.selection.setAnnotationSelected(annotationUid(item.key), true);
  if (showPane(found.pane.id)) requestAnimationFrame(() => requestAnimationFrame(() => showBox(found, item.adjusted_box || item.box)));
  else showBox(found, item.adjusted_box || item.box);
}

function look(item, where) {
  const voxels = lesionVoxels(item);
  const at = where === 'largest' ? largestSliceCentre(voxels) : centreOf(voxels);
  if (at) jumpTo(at);
}

function nextOpen() {
  const list = titled().filter((i) => i.source === 'ai' && FILTERS[p.filter](i));
  const at = list.findIndex((i) => i.key === p.active);
  const next = [...list.slice(at + 1), ...list.slice(0, at + 1)].find((i) => !i.decision);
  if (next) jump(next);
}

export function answer(kind) {
  const list = titled().filter((i) => i.source === 'ai');
  const item = list.find((i) => i.key === p.active) ?? list.find((i) => !i.decision);
  if (!item || (kind === 'correct' && item.kind === 'heatmap')) return;
  if (p.active !== item.key) {
    jump(item);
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

export async function remove(item) {
  try {
    await api(`/findings/${item.key}`, { method: 'DELETE' });
    p.items = p.items.filter((i) => i.key !== item.key);
    toast('Removed');
    render();
  } catch (e) {
    showError(`Not saved: ${e.message}`);
  }
}

export function step(delta) {
  const list = titled().filter((i) => FILTERS[p.filter](i));
  if (!list.length) return;
  const at = list.findIndex((i) => i.key === p.active);
  jump(list[(at + delta + list.length) % list.length]);
}

export function startPanel(context, items, volume, surface = null) {
  Object.assign(p, { context, items, volume, surface });
  $('#volume-note').hidden = !volume;
  registerLayer('marks', (on) => { p.marks = on; render(); });
  document.querySelectorAll('#filters button').forEach((b) => b.addEventListener('click', () => {
    p.filter = b.dataset.filter;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
  $('#sort').addEventListener('change', () => { p.sort = $('#sort').value; render(); });
  $('#add-lesion').hidden = false;
  $('#add-lesion').addEventListener('click', () => (volume ? addInVolume() : setAdding(!p.adding)));
  document.querySelectorAll('.pnav [data-nav]').forEach((b) => b.addEventListener('click', () => step(Number(b.dataset.nav))));
  if (volume) wireSegSaver();
  const edited = (key, box) => {
    const item = p.items.find((i) => i.key === key);
    if (item) decide(item, { decision: item.source === 'ai' ? 'adjust' : 'added', box, comment: item.comment ?? null });
  };
  onBoxEdited(edited);
  surface?.onEdited(edited);
  surface?.onDrawn((sop, box) => { setAdding(false); created({ sop_instance_uid: sop, frame: 1, box }); });
  onBoxDrawn((imageId, box) => {
    setAdding(false);
    const [sop, frame] = where(imageId).split(':');
    created({ sop_instance_uid: sop, frame: Number(frame), box });
  });
  document.addEventListener('mousedown', () => { p.keyboard = false; }, true);
  render();
}

