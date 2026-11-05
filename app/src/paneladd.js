import { MouseBindings, primaryTool, setTool, state } from './engine.js';
import { api } from './session.js';
import { BOX_TOOL } from './boxes.js';
import { scanSop } from './volume.js';
import {
  adoptDrawn, cancelPaint, finishPaint, paintSize, paintTool, paintingKey, resumeDrawn, startPaint, stored,
} from './maskedit.js';
import { setLayer } from './layers.js';
import { showError, toast } from './panelhead.js';
import { $, p } from './panelstate.js';
import { decide, jump, render } from './panel.js';

export const busy = () => {
  if (!paintingKey()) return false;
  toast('Save or cancel the lesion you are painting first');
  return true;
};

export function paint(i) {
  p.editing = i.key;
  jump(i);
  if (i.kind !== 'mask3d') return;
  // the doctor must see what they paint, whatever the AI layer was set to
  setLayer('seg', true);
  startPaint(i);
  render();
}

export async function savePaint(i) {
  const mask = finishPaint(i.source !== 'ai');
  if (!mask) { showError('Nothing is painted. Paint the lesion, or choose Reject if it is not a lesion.'); return; }
  p.editing = null;
  if (await decide(i, { decision: i.source === 'ai' ? 'adjust' : 'added', mask, comment: i.comment ?? null })) stored(i.key);
}

export const paintHandlers = (save) => ({
  tool: (t) => { paintTool(t); render(); },
  size: paintSize,
  done: save,
  cancel: () => { cancelPaint(); p.editing = null; p.adding = null; addButton(false); render(); },
});

function addButton(on) {
  $('#add-lesion').classList.toggle('on', on);
  $('#add-lesion span').textContent = p.volume
    ? (on ? 'Painting a new lesion… (Esc cancels)' : 'Paint a lesion the AI missed')
    : (on ? 'Drag a box around the lesion on the image…' : 'Mark a lesion the AI missed');
}

export function setAdding(on) {
  const group = state.toolGroup;
  if (p.surface) {
    p.adding = on ? 'slide' : null;
    p.surface.adding(on);
  } else if (on) {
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

export async function created(body) {
  try {
    const item = await api('/findings', { method: 'POST', body: JSON.stringify(body) });
    p.items.push(item);
    p.active = item.key;
    showError('');
    toast('Lesion added');
    return item;
  } catch (e) {
    showError(`Not saved (new lesion): ${e.message}${body.mask ? ' — your painting is kept: press Save to send it again' : ''}`);
    return null;
  } finally {
    render();
  }
}

export function addInVolume() {
  if (busy()) return;
  p.adding = 'mask';
  p.editing = null;
  setLayer('seg', true);
  startPaint(null);
  addButton(true);
  render();
}

export async function saveNew() {
  const mask = finishPaint(true);
  if (!mask) { showError('Nothing is painted yet. Paint the missed lesion on any plane, then press Save.'); return; }
  p.adding = null;
  addButton(false);
  const item = await created({ sop_instance_uid: scanSop(), frame: 1, mask });
  if (item) { adoptDrawn(item.key); render(); return; }
  p.adding = 'mask';
  addButton(true);
  resumeDrawn();
  render();
}

export function cancelAdding() {
  if (paintingKey()) { paintHandlers().cancel(); return true; }
  if (!p.adding) return false;
  setAdding(false);
  return true;
}

