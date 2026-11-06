import { UserError, cs, csTools, dicomLoader, say, setPressed, state } from './engine.js';
import { api, authHeader, captureToken, token } from './session.js';
import { loadStudy } from './dicomweb.js';
import { flatPresets, openFlat, paneList, resetFlat } from './flat.js';
import {
  MPR, SCANNER_WINDOW, VOLUME_PRESETS, applyWindow, openVolume, resetVolume, setScanVisible, setSegOpacity, setSegVisible, vol, windowPresets,
} from './volume.js';
import { repaint3d, setLook, setTissue, show3d } from './render3d.js';
import { LOOK_FOR_WINDOW, looksFor } from './looks.js';
import { setPresets, toggle3dLayout } from './layout.js';
import { addSlabControls } from './slab.js';
import { answer, cancelAdding, startPanel, step } from './panel.js';
import { startSlideStudy, startStudy } from './study.js';
import { openSlides, slidePresets } from './slide.js';
import { layers, registerLayer, setLayer, toggleLayer } from './layers.js';
import { wireSidebars } from './sidebars.js';
import { decorate } from './icons.js';
import { wireInput } from './input.js';
import { segKey, segWheel } from './segbar.js';

const $ = (s) => document.querySelector(s);

let pending3d = null;

async function apply3d(def) {
  const on = def.areas.flat().includes('VR3D');
  vol.with3d = on;
  setPressed($('button[data-action="3d"]'), on);
  // a remembered 3D layout can arrive before the scan exists; it is drawn once the scan is open
  if (!vol.volume) { pending3d = def; return; }
  if (on) await show3d().catch((e) => console.error('3D failed', e));
}

// the 3D view's own controls: which tissue it shows, and how see-through the body is; neither touches the slices' contrast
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

// histopathology slides need no DICOM engine: the slide view draws its own tiles and finding boxes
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
  startSlideStudy(slides, context.ai?.model);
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
  captureToken();
  if (!token()) throw new UserError('This page opens from OmniMammo. Please open the study there again.');
  say('Loading the study…');
  const [context, items] = await Promise.all([api('/context'), api('/findings')]);
  if (context.modality === 'SM') return bootSlides(context, items);
  await cs.init();
  dicomLoader.init({ maxWebWorkers: Math.min(4, navigator.hardwareConcurrency || 2), beforeSend: () => authHeader() });
  await csTools.init();
  const series = await loadStudy(context.study_uids);
  state.modality = context.modality ?? series.find((s) => s.modality !== 'SEG')?.modality;
  $('#modality').textContent = state.modality ?? '—';
  const volume = ['CT', 'MR'].includes(state.modality);
  document.body.classList.toggle('volume', volume);
  if (volume) {
    await openVolume(series, () => setPresets(VOLUME_PRESETS, { mode: 'volume', apply: apply3d }));
    if (pending3d) apply3d(pending3d);
    windowPresets().forEach((n, k) => $('#preset').add(new Option(k ? `${n}  (${k})` : n, n)));
    $('#preset').addEventListener('change', () => { if ($('#preset').value !== 'Custom') applyWindow($('#preset').value); });
    // a window dragged by hand is shown as Custom, so the menu never names a window that is not on screen
    document.addEventListener('omni-window', (e) => {
      if (e.detail.name === 'Custom' && !$('#preset option[value="Custom"]')) $('#preset').add(new Option('Custom', 'Custom'));
      $('#preset').value = e.detail.name;
    });
    // lymph nodes are read in the mediastinal window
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
  startStudy({ series, volume, scanUid: vol.scanUid, segUid: vol.segUid, panes: volume ? [] : paneList(), aiName: context.ai?.model, segOpacity: setSegOpacity });
  if (volume && !vol.segLoaded) setLayer('seg', false);
  wireInput({
    volume,
    planes: MPR,
    fit: (ids) => (volume ? resetVolume() : resetFlat(ids)),
    step,
    marks: () => toggleLayer(aiLayer),
    // scan only hides the AI marks too, and brings back whatever the doctor had before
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
  // CT and MRI open on the first finding, so every plane starts through it rather than through the middle of the scan
  if (volume && items.length) step(1);
  window.__viewerReady = true;
}

boot().catch((e) => {
  console.error(e);
  say(e instanceof UserError ? e.message : `The viewer could not open this study: ${e.message ?? e}`, true);
});
