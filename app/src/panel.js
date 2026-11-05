import { annotation, state } from './engine.js';
import { api } from './session.js';
import { annotationUid, drawFindings, onBoxDrawn, onBoxEdited, removeStale, where } from './boxes.js';
import { locate, showBox, stackViewports } from './flat.js';
import { jumpTo } from './volume.js';
import { focus3d } from './render3d.js';
import { cancelPaint, paintState, paintingKey, syncMasks } from './maskedit.js';
import { card, newLesionCard } from './cards.js';
import { factsOf } from './facts.js';
import { layers, registerLayer } from './layers.js';
import { header, showError, toast } from './panelhead.js';
import { $, FILTERS, clearPending, p, titled } from './panelstate.js';
import { addInVolume, busy, created, paint, paintHandlers, saveNew, savePaint, setAdding } from './paneladd.js';

export { cancelAdding } from './paneladd.js';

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
  const mask = i.kind === 'mask3d';
  const guard = (fn) => (...a) => (paintingKey() && paintingKey() !== i.key ? busy() : fn(...a));
  return {
    ...paintHandlers(() => savePaint(i)),
    select: () => { if (!paintingKey()) jump(i); else if (paintingKey() !== i.key) busy(); },
    accept: guard(() => { if (paintingKey()) cancelPaint(); settle(i, 'accept'); }),
    correct: guard(() => {
      clearPending(i);
      p.correcting.add(i.key);
      if (!mask) { p.editing = i.key; jump(i); } else if (i.decision === 'adjust') jump(i); else paint(i);
    }),
    reject: guard(() => {
      if (i.decision === 'reject') return;
      if (paintingKey()) cancelPaint();
      clearPending(i); p.editing = null; p.rejecting.add(i.key); render();
    }),
    uncertain: guard(() => { if (paintingKey()) cancelPaint(); settle(i, 'uncertain'); }),
    reason: (reason) => decide(i, { decision: 'reject', reason, comment: i.comment ?? null }, p.keyboard),
    editBox: guard(() => paint(i)),
    ...(mask ? {} : { done: () => { p.editing = null; render(); } }),
    remove: guard(() => remove(i)),
    comment: (text) => decide(i, {
      decision: i.decision, reason: i.reason, comment: text || null,
      ...(mask ? { mask: i.adjusted_mask || i.mask || undefined } : { box: i.adjusted_box || (i.source === 'ai' ? null : i.box) }),
    }, false, true),
    clear: () => {
      if (paintingKey() === i.key) cancelPaint();
      clearPending(i);
      p.editing = null;
      if (i.decision) decide(i, { decision: 'undecided' }); else render();
    },
  };
}

export function render() {
  const list = titled();
  header(p.context, list.filter((i) => i.source === 'ai'));
  const shown = list.filter((i) => FILTERS[p.filter](i));
  $('#findings').replaceChildren(...shown.map((i) => card(i, {
    facts: factsOf(i), active: p.active === i.key, editing: p.editing === i.key, saving: p.saving === i.key,
    rejecting: p.rejecting.has(i.key), correcting: p.correcting.has(i.key), modality: state.modality, paint: paintState(),
  }, handlers(i))));
  if (p.adding === 'mask') $('#findings').prepend(newLesionCard(paintState(), paintHandlers(saveNew)));
  if (!shown.length && p.adding !== 'mask') {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = !p.context.ai ? 'The AI has not analysed this study yet.' : !list.length ? 'The AI marked nothing in this study.' : 'No findings in this group.';
    $('#findings').append(empty);
  }
  if (p.volume) {
    syncMasks(list);
  } else if (p.surface) {
    p.surface.draw(list.filter((i) => i.kind !== 'mask3d'), p.editing);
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

export async function decide(item, body, advance = false, keep = false) {
  p.saving = item.key;
  render();
  try {
    replace(await api(`/findings/${item.key}/decision`, { method: 'PUT', body: JSON.stringify({ ...body, ...logged(item, keep) }) }));
    if (!keep) p.lastAt = performance.now();
    if (body.decision !== 'adjust' && body.decision !== 'added') clearPending(item);
    showError('');
    toast(body.decision === 'undecided' ? 'Decision cleared' : 'Saved');
  } catch (e) {
    showError(`Not saved (${item.key}): ${e.message}${body.mask ? ' — your painting is kept: press Edit, then Save to send it again' : ''}`);
    advance = false;
    return false;
  } finally {
    p.saving = null;
    render();
  }
  if (advance) nextOpen();
  return true;
}

export function jump(item) {
  if (p.active !== item.key) p.focusAt = performance.now();
  p.active = item.key;
  render();
  document.querySelector(`.card[data-key="${item.key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (item.kind === 'mask3d' || item.kind === 'box3d') {
    jumpTo(item.kind === 'mask3d' ? item.geometry.focus_lps : [0, 1, 2].map((a) => (item.box[a] + item.box[a + 3]) / 2));
    if (item.kind === 'mask3d') focus3d(item.geometry);
    return;
  }
  if (p.surface) { p.surface.show(item.sop_instance_uid, item.adjusted_box || item.box); return; }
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
  if (paintingKey()) return;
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

export function step(delta) {
  const list = titled().filter((i) => FILTERS[p.filter](i));
  if (!list.length) return;
  const at = list.findIndex((i) => i.key === p.active);
  jump(list[(at + delta + list.length) % list.length]);
}

// surface: a view that draws its own finding boxes (slides) instead of the engine's annotations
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
  $('#add-lesion').addEventListener('click', () => {
    if (!volume) setAdding(!p.adding);
    else if (p.adding) paintHandlers().cancel();
    else addInVolume();
  });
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

