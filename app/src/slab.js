import { Enums, state } from './engine.js';
import { MPR, VOLUME_ID, vol } from './volume.js';

const SLABS = [[0, 'Slice'], [5, 'MIP 5 mm'], [10, 'MIP 10 mm'], [20, 'MIP 20 mm'], [40, 'MIP 40 mm'], [5000, 'MIP all']];

// a thick slab with maximum intensity projection; only the scan takes it, the AI overlay stays a single slice
export function setSlab(id, mm) {
  const vp = state.engine.getViewport(id);
  const uid = vp.getActors().find((a) => a.referencedId === VOLUME_ID || a.uid === VOLUME_ID)?.uid;
  if (!uid) return;
  vp.setBlendMode(mm ? Enums.BlendModes.MAXIMUM_INTENSITY_BLEND : Enums.BlendModes.COMPOSITE, [uid]);
  vp.setSlabThickness(mm || 0.05, [uid]);
  vol.slab = { ...vol.slab, [id]: mm };
  vp.render();
}

function addSlab(id) {
  const select = document.createElement('select');
  select.className = 'slab';
  select.title = 'Thick slab: maximum intensity projection (MIP)';
  SLABS.forEach(([mm, text]) => select.add(new Option(text, String(mm))));
  select.addEventListener('change', () => setSlab(id, Number(select.value)));
  ['mousedown', 'dblclick', 'keydown'].forEach((t) => select.addEventListener(t, (e) => e.stopPropagation()));
  document.querySelector(`#vp-${id} .vmax`).before(select);
}

export const addSlabControls = () => MPR.forEach(addSlab);
