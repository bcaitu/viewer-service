import { UserError, cs, csTools, dicomLoader, say, setPressed, state } from './engine.js';
import { api, authHeader, captureToken, token } from './session.js';
import { loadStudy } from './dicomweb.js';
import { openFlat, resetFlat } from './flat.js';
import { MPR, applyWindow, openVolume, resetVolume, setLayout3d, setSegVisible, vol, windowPresets } from './volume.js';
import { show3d } from './render3d.js';
import { cancelAdding, startPanel, step, toggleMarks } from './panel.js';
import { decorate } from './icons.js';
import { wireInput } from './input.js';

const $ = (s) => document.querySelector(s);

async function toggle3d() {
  const on = !vol.with3d;
  setLayout3d(on);
  if (on) await show3d().catch((e) => console.error('3D failed', e));
  return on;
}

function marks(volume) {
  if (!volume) return toggleMarks();
  setSegVisible(!vol.segVisible);
  return vol.segVisible;
}

async function boot() {
  decorate();
  captureToken();
  if (!token()) throw new UserError('This page opens from OmniMammo. Please open the study there again.');
  await cs.init();
  dicomLoader.init({ maxWebWorkers: Math.min(4, navigator.hardwareConcurrency || 2), beforeSend: () => authHeader() });
  await csTools.init();
  say('Loading the study…');
  const [context, items] = await Promise.all([api('/context'), api('/findings')]);
  const series = await loadStudy(context.study_uids);
  state.modality = context.modality ?? series.find((s) => s.modality !== 'SEG')?.modality;
  $('#modality').textContent = state.modality ?? '—';
  const volume = ['CT', 'MR'].includes(state.modality);
  document.body.classList.toggle('volume', volume);
  if (volume) {
    await openVolume(series);
    windowPresets().forEach((n) => $('#preset').add(new Option(n, n)));
    $('#preset').addEventListener('change', () => applyWindow($('#preset').value));
    setPressed($('button[data-action="ai"]'), vol.segLoaded);
  } else {
    await openFlat(series, state.modality);
  }
  startPanel(context, items, volume);
  wireInput({
    volume,
    planes: MPR,
    fit: (ids) => (volume ? resetVolume() : resetFlat(ids)),
    step,
    marks: () => marks(volume),
    toggle3d,
    escape: cancelAdding,
  });
  say('');
  requestAnimationFrame(() => requestAnimationFrame(() => state.fit?.()));
  window.__viewerReady = true;
}

boot().catch((e) => {
  console.error(e);
  say(e instanceof UserError ? e.message : `The viewer could not open this study: ${e.message ?? e}`, true);
});
