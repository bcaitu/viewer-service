import { UserError, activateTool, cs, csTools, dicomLoader, say, setPressed, state } from './engine.js';
import { api, authHeader, captureToken, token } from './session.js';
import { loadStudy } from './dicomweb.js';
import { openFlat, resetFlat } from './flat.js';
import { applyWindow, openVolume, resetVolume, setLayout3d, setSegVisible, vol, windowPresets } from './volume.js';
import { show3d } from './render3d.js';
import { startPanel, step } from './panel.js';
import { toggleMaximize } from './panes.js';

const $ = (s) => document.querySelector(s);
const KEYS = { w: 'WindowLevel', c: 'Crosshairs', l: 'Length', p: 'Pan', z: 'Zoom' };

async function toggle3d() {
  const on = !vol.with3d;
  setPressed($('#show-3d'), on);
  setLayout3d(on);
  if (!on) return;
  try {
    await show3d();
  } catch (e) {
    console.error('3D failed', e);
    say('');
  }
}

function wireControls(volume) {
  document.querySelectorAll('button[data-tool]').forEach((b) => b.addEventListener('click', () => activateTool(b.dataset.tool)));
  $('#info-toggle').addEventListener('click', () => setPressed($('#info-toggle'), !document.body.classList.toggle('no-info')));
  $('#reset').addEventListener('click', () => (volume ? resetVolume() : resetFlat()));
  $('#help-btn').addEventListener('click', () => $('#help').showModal());
  if (volume) {
    windowPresets().forEach((n) => $('#preset').add(new Option(n, n)));
    $('#preset').addEventListener('change', () => applyWindow($('#preset').value));
    $('#seg-toggle').disabled = !vol.segLoaded;
    $('#seg-toggle').addEventListener('click', () => { setSegVisible(!vol.segVisible); setPressed($('#seg-toggle'), vol.segVisible); });
    $('#show-3d').addEventListener('click', toggle3d);
  }
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => state.fit?.(), 120); });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (KEYS[k]) activateTool(KEYS[k]);
    else if (k === 'n') step(e.shiftKey ? -1 : 1);
    else if (k === 'i') $('#info-toggle').click();
    else if (k === 'r') $('#reset').click();
    else if (k === 'h' && volume) $('#seg-toggle').click();
    else if (k === '3' && volume) toggle3d();
    else if (k === '?') $('#help').showModal();
    else if (k === 'escape') document.querySelector('#grid .vp.max') && toggleMaximize(document.querySelector('#grid .vp.max').id.slice(3));
  });
}

async function boot() {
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
  if (volume) await openVolume(series);
  else await openFlat(series, state.modality);
  startPanel(context, items, volume);
  wireControls(volume);
  say('');
  requestAnimationFrame(() => requestAnimationFrame(() => state.fit?.()));
  window.__viewerReady = true;
}

boot().catch((e) => {
  console.error(e);
  say(e instanceof UserError ? e.message : `The viewer could not open this study: ${e.message ?? e}`, true);
});
