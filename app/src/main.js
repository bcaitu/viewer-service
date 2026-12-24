import { UserError, cs, csTools, dicomLoader, say, setPressed, state } from './core/engine.js';
import { api, authHeader, captureToken, token, watchExpiry } from './core/session.js';
import { loadStudy } from './core/dicomweb.js';
import { flatPresets, openFlat, paneList, resetFlat } from './images/flat.js';
import {
  MPR, SCANNER_WINDOW, VOLUME_PRESETS, applyWindow, openVolume, resetVolume, setScanVisible, setSegOpacity, setSegVisible, vol, windowPresets,
} from './images/volume.js';
import { repaint3d, setLook, setTissue, show3d } from './images/render3d.js';
import { LOOK_FOR_WINDOW, looksFor } from './images/looks.js';
import { setPresets, toggle3dLayout } from './screen/layout.js';
import { addSlabControls } from './images/slab.js';
import { answer, cancelAdding, startPanel, step } from './findings/panel.js';
import { startSlideStudy, startStudy } from './study/study.js';
import { openSlides, setHeatOpacity, slidePresets } from './slide/slide.js';
import { HEAT_OPACITY } from './slide/slidemarks.js';
import { layers, registerLayer, setLayer, toggleLayer } from './screen/layers.js';
import { wireSidebars } from './screen/sidebars.js';
import { decorate } from './core/icons.js';
import { wireInput } from './screen/input.js';
import { wireWindows } from './screen/windows.js';
import { wireMenubar } from './screen/menubar.js';
import { startLanguage } from './core/i18n.js';
import { wireDecideBar } from './findings/decidebar.js';
import { verdictBadges } from './findings/verdicts.js';
import { segKey, segWheel } from './segmentation/segbar.js';

const $ = (s) => document.querySelector(s);

let pending3d = null;

async function apply3d(def) {
  const on = def.areas.flat().includes('VR3D');
  vol.with3d = on;
  setPressed($('button[data-action="3d"]'), on);
  if (!vol.volume) { pending3d = def; return; }
  if (on) await show3d().catch((e) => console.error('3D failed', e));
}

function threeDControls() {
  const head = document.querySelector('#vp-VR3D .vhead');
  head.querySelector('.vmax').insertAdjacentHTML('beforebegin', `<select class="look" aria-label="3D look" title="What the 3D view shows"></select>
    <label class="tissue" title="How visible the body tissue is in the 3D view. 0 % shows only the AI lesions. This does not change the image contrast.">Body opacity <input type="range" min="0" max="200" step="10" value="100" aria-label="Body opacity in 3D"><b>100 %</b></label>`);
  const select = head.querySelector('.look');
  looksFor(state.modality).forEach((l) => select.add(new Option(l.label, l.name)));
  const input = head.querySelector('.tissue input');
  select.addEventListener('change', () => setLook(select.value));
  input.addEventListener('input', () => {
    head.querySelector('.tissue b').textContent = `${input.value} %`;
    setTissue(Number(input.value) / 100);
  });
  [select, input].forEach((n) => ['mousedown', 'dblclick', 'keydown'].forEach((t) => n.addEventListener(t, (e) => e.stopPropagation())));
  document.addEventListener('omni-look', (e) => {
    select.value = e.detail.name;
    input.disabled = e.detail.mip;
    head.querySelector('.tissue').classList.toggle('off', e.detail.mip);
  });
  document.addEventListener('omni-window', (e) => {
    const name = LOOK_FOR_WINDOW[e.detail.name];
    if (name && looksFor(state.modality).some((l) => l.name === name)) { select.value = name; setLook(name); }
  });
}

async function bootSlides(context, items) {
  state.modality = 'SM';
  $('#modality').textContent = 'Pathology';
  document.body.classList.add('slide');
  const slides = await api('/slides');
  const surface = openSlides(slides, () => setPresets(slidePresets(), { mode: 'SM', apply: () => {} }));
  let marksBefore = layers.marks;
  wireSidebars();
  document.addEventListener('omni-layer', (e) => {
    if (e.detail.name === 'marks') setPressed($('button[data-action="ai"]'), e.detail.on);
  });
  startPanel(context, items, false, surface);
  wireMenubar();
  wireDecideBar();
  startSlideStudy(slides, context.ai?.model, items.some((i) => i.kind === 'heatmap') && { set: setHeatOpacity, start: HEAT_OPACITY });
  wireInput({
    volume: false, planes: [], fit: () => surface.fit(), zoom: surface.zoom, step,
    marks: () => toggleLayer('marks'),
    scanOnly: (on) => {
      if (on) { marksBefore = layers.marks; setLayer('marks', false); } else setLayer('marks', marksBefore);
    },
    toggle3d: async () => false,
    escape: cancelAdding,
    answer,
  });
  say('');
  window.__viewerReady = true;
}

async function boot() {
  decorate();
  startLanguage();
  captureToken();
  watchExpiry(() => say('This viewer link has expired. Open the study again from OmniMammo.', true));
  if (!token()) throw new UserError('This page opens from OmniMammo. Please open the study there again.');
  say('Loading the study…');
  const [context, items] = await Promise.all([api('/context'), api('/findings')]);
  if (context.modality === 'SM') return bootSlides(context, items);
  await cs.init();
  dicomLoader.init({ maxWebWorkers: Math.min(4, navigator.hardwareConcurrency || 2), beforeSend: () => authHeader(), wasmBasePath: '/viewer/vendor/wasm/' });
  await csTools.init();
  const series = await loadStudy(context.study_uids);
  state.modality = context.modality ?? series.find((s) => s.modality !== 'SEG')?.modality;
  $('#modality').textContent = state.modality ?? '—';
  const volume = ['CT', 'MR'].includes(state.modality);
  document.body.classList.toggle('volume', volume);
  if (volume) {
    const segUid = items.find((i) => i.geometry?.seg_series_uid)?.geometry.seg_series_uid;
    await openVolume(series, () => setPresets(VOLUME_PRESETS, { mode: 'volume', apply: apply3d }), segUid,
      new URLSearchParams(window.location.search).get('series'));
    if (pending3d) apply3d(pending3d);
    windowPresets().forEach((n, k) => $('#preset').add(new Option(k ? `${n}  (${k})` : n, n)));
    $('#preset').addEventListener('change', () => { if ($('#preset').value !== 'Custom') applyWindow($('#preset').value); });
    wireWindows();
    document.addEventListener('omni-window', (e) => {
      if (e.detail.name === 'Custom' && !$('#preset option[value="Custom"]')) $('#preset').add(new Option('Custom', 'Custom'));
      $('#preset').value = e.detail.name;
    });
    await applyWindow(state.modality === 'CT' ? 'Mediastinum' : SCANNER_WINDOW);
    registerLayer('scan', (on) => { setScanVisible(on); repaint3d(); });
    registerLayer('seg', (on) => { setSegVisible(on); repaint3d(); });
    threeDControls();
    addSlabControls();
  } else {
    await openFlat(series, state.modality, () => setPresets(flatPresets(state.modality), { mode: state.modality, apply: () => {} }));
  }
  const aiLayer = volume ? 'seg' : 'marks';
  let aiBefore = layers[aiLayer];
  wireSidebars();
  document.addEventListener('omni-layer', (e) => {
    if (e.detail.name === aiLayer) setPressed($('button[data-action="ai"]'), e.detail.on);
  });
  startPanel(context, items, volume);
  if (!volume) verdictBadges(context.ai?.classification ?? [], paneList());
  wireMenubar();
  wireDecideBar();
  startStudy({ series, volume, scanUid: vol.scanUid, segUid: vol.segUid, segHome: vol.segHome, segAway: vol.segAway, panes: volume ? [] : paneList(), aiName: context.ai?.model, segOpacity: setSegOpacity });
  if (volume && !vol.segLoaded) setLayer('seg', false);
  wireInput({
    volume,
    planes: MPR,
    fit: (ids) => (volume ? resetVolume() : resetFlat(ids)),
    step,
    marks: () => toggleLayer(aiLayer),
    scanOnly: (on) => {
      if (on) { aiBefore = layers[aiLayer]; setLayer(aiLayer, false); } else setLayer(aiLayer, aiBefore);
    },
    toggle3d: async () => toggle3dLayout(),
    escape: cancelAdding,
    answer,
    ...(volume ? { segKey, segWheel, window: (k) => { const name = windowPresets()[k]; if (name) applyWindow(name); } } : {}),
  });
  say('');
  requestAnimationFrame(() => requestAnimationFrame(() => state.fit?.()));
  window.__viewerReady = true;
}

boot().catch((e) => {
  console.error(e);
  say(e instanceof UserError ? e.message : `The viewer could not open this study: ${e.message ?? e}`, true);
});
