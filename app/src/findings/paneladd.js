import { MouseBindings, primaryTool, setTool, state } from '../core/engine.js';
import { api } from '../core/session.js';
import { BOX_TOOL } from './boxes.js';
import { scanSop } from '../images/volume.js';
import { closeSeg, openSeg, segOpenFor, setSegSaver } from '../segmentation/segbar.js';
import { clinicalName } from './facts.js';
import { setLayer } from '../screen/layers.js';
import { showError, toast } from './panelhead.js';
import { $, p, titled } from './panelstate.js';
import { decide, logged, remove, render } from './panel.js';

const replace = (updated) => { p.items = p.items.map((i) => (i.key === updated.key ? updated : i)); };
export const segLabel = (i) => `${i.title ?? ''} · ${clinicalName(i)}`;

export function wireSegSaver() {
  setSegSaver({
    save: async (item, mask, first) => {
      const updated = await api(`/findings/${item.key}/decision`, {
        method: 'PUT',
        body: JSON.stringify({ decision: item.source === 'ai' ? 'adjust' : 'added', mask, comment: item.comment ?? null, ...logged(item, !first) }),
      });
      replace(updated);
      if (first) p.lastAt = performance.now();
      showError('');
      render();
      return { ...updated, title: item.title };
    },
    create: async (mask, adopt) => {
      const item = await api('/findings', { method: 'POST', body: JSON.stringify({ sop_instance_uid: scanSop(), frame: 1, mask }) });
      adopt(item.key);
      p.items.push(item);
      p.active = item.key;
      addButton(false);
      toast('Lesion added');
      render();
      return { ...item, title: `R${p.items.filter((i) => i.source !== 'ai').length}` };
    },
    createPart: async (mask, comment) => {
      const item = await api('/findings', { method: 'POST', body: JSON.stringify({ sop_instance_uid: scanSop(), frame: 1, mask, comment }) });
      p.items.push(item);
      render();
      return item;
    },
    revert: (item) => decide(item, { decision: 'undecided' }),
    select: (key, tool) => {
      const item = titled().find((i) => i.key === key);
      if (!item) return;
      p.active = key;
      p.focusAt = performance.now();
      render();
      openTools(item, tool);
    },
    remove: (item) => remove(item),
  }, render);
}

export function openTools(i, tool = null) {
  setLayer('seg', true);
  return openSeg(i, segLabel(i), tool);
}

function addButton(on) {
  $('#add-lesion').classList.toggle('on', on);
  $('#add-lesion span').textContent = p.volume
    ? (on ? 'Painting a new lesion… (Esc to stop)' : 'Paint a lesion the AI missed')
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
    showError(`Not saved (new lesion): ${e.message}`);
    return null;
  } finally {
    render();
  }
}

export async function addInVolume() {
  if (segOpenFor() === 'new') { await closeSeg(); addButton(false); render(); return; }
  p.editing = null;
  setLayer('seg', true);
  addButton(true);
  await openSeg(null, 'New lesion · missed by the AI', 'paint');
  render();
}

export function cancelAdding() {
  if (!p.adding) return false;
  setAdding(false);
  return true;
}
