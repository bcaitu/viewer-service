import {
  AngleTool, CrosshairsTool, Enums, LengthTool, MouseBindings, OrientationAxis, PanTool, RenderingEngine, StackScrollTool,
  ToolGroupManager, TrackballRotateTool, ViewportType, WindowLevelTool, ZoomTool, adaptersSEG, addTool, setTool,
  csTools, csToolsEnums, metaData, segmentation, setVolumesForViewports, state, volumeLoader,
} from './engine.js';
import { fetchInstance, imageIds, info } from './dicomweb.js';
import { bindSlider, corner, headText, makePane, scaleBar, visible } from './panes.js';

export const MPR = ['AXIAL', 'CORONAL', 'SAGITTAL'];
export const VOLUME_ID = 'cornerstoneStreamingImageVolume:SCAN';
export const SEG_VOLUME_ID = 'SEG_VOLUME';
const SEG_ID = 'SEG';
// must match the .vhead colours in app.css
const PLANE_COLOUR = { AXIAL: '#e5534b', CORONAL: '#3fb950', SAGITTAL: '#e3b341' };
// not red, green or yellow: those are the crosshair colours
const AI_COLOUR = [210, 124, 255, 255];
const CT_PRESETS = {
  'Soft tissue': [400, 40], Mediastinum: [350, 50], Lung: [1500, -600], Bone: [1800, 400], Liver: [150, 60], Brain: [80, 40],
};
const SHORT = { AXIAL: 'Axial', CORONAL: 'Coronal', SAGITTAL: 'Sagittal', VR3D: '3D' };
const SLICES = 'Slices only';
const WITH3D = 'With 3D';
export const VOLUME_PRESETS = [
  { name: 'axial', group: SLICES, label: 'Large axial', cols: [1.5, 1], rows: [1, 1], areas: [['AXIAL', 'CORONAL'], ['AXIAL', 'SAGITTAL']] },
  { name: 'row', group: SLICES, label: 'Three side by side', cols: [1, 1, 1], rows: [1], areas: [['AXIAL', 'CORONAL', 'SAGITTAL']] },
  { name: 'axonly', group: SLICES, label: 'Axial only', cols: [1], rows: [1], areas: [['AXIAL']] },
  { name: 'quad', group: WITH3D, label: '2 × 2 with 3D', cols: [1, 1], rows: [1, 1], areas: [['AXIAL', 'VR3D'], ['CORONAL', 'SAGITTAL']] },
  { name: 'focus3d', group: WITH3D, label: 'Large 3D', cols: [2, 1], rows: [1, 1, 1], areas: [['VR3D', 'AXIAL'], ['VR3D', 'CORONAL'], ['VR3D', 'SAGITTAL']] },
  { name: 'ax3d', group: WITH3D, label: 'Axial + 3D', cols: [1, 1], rows: [1], areas: [['AXIAL', 'VR3D']] },
  { name: 'only3d', group: WITH3D, label: '3D only', cols: [1], rows: [1], areas: [['VR3D']] },
].map((p) => ({ ...p, short: SHORT }));
const sliders = {};
const RADIOLOGY = { H: 'S', F: 'I' };
export const vol = { volume: null, ids: [], segLoaded: false, segVisible: true, with3d: false, description: '' };

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const letters = (v) => [...csTools.utilities.orientation.getOrientationStringLPS(v)].map((c) => RADIOLOGY[c] ?? c).join('').slice(0, 2);
const dominant = (v) => v.map(Math.abs).reduce((best, x, a, all) => (x > all[best] ? a : best), 0);

function pickSeries(series) {
  const seg = series.find((s) => s.modality === 'SEG');
  const scans = series.filter((s) => ['CT', 'MR'].includes(s.modality));
  const referenced = scans.find((s) => s.seriesUid === seg?.instances[0]?.referencedSeries);
  return { seg, scan: referenced ?? scans.sort((a, b) => b.instances.length - a.instances.length)[0] };
}

function overlay(id) {
  const vp = state.engine?.getViewport(id);
  if (!vp) return;
  const { focalPoint, viewPlaneNormal, viewUp } = vp.getCamera();
  // flips and rotations already live in the camera vectors
  const right = cross(viewUp, viewPlaneNormal);
  const text = { top: letters(viewUp), bottom: letters(viewUp.map((x) => -x)), left: letters(right.map((x) => -x)), right: letters(right) };
  vp.element.querySelectorAll('.orient').forEach((m) => { m.textContent = text[m.dataset.side]; });
  const a = dominant(viewPlaneNormal);
  const pos = `${(focalPoint[a] >= 0 ? 'LPS' : 'RAI')[a]} ${Math.abs(focalPoint[a]).toFixed(1)} mm`;
  const voi = vp.getProperties().voiRange;
  const slice = `Im ${(vp.getSliceIndex?.() ?? 0) + 1} / ${vp.getNumberOfSlices?.() ?? '?'}`;
  corner(id, 'tl', vol.header ?? []);
  const slab = vol.slab?.[id] ? (vol.slab[id] > 1000 ? 'MIP whole volume' : `MIP ${vol.slab[id]} mm`) : null;
  corner(id, 'br', [slab, slice, pos, voi && `W ${Math.round(voi.upper - voi.lower)}  L ${Math.round((voi.upper + voi.lower) / 2)}`, scaleBar(vp)]);
  headText(id, `${slice} · ${pos}`);
  sliders[id]?.();
}

function addOrientation(id) {
  const host = document.querySelector(`#vp-${id} .vcanvas`);
  ['top', 'bottom', 'left', 'right'].forEach((side) => {
    const mark = document.createElement('div');
    mark.className = `orient ${side}`;
    mark.dataset.side = side;
    host.append(mark);
  });
  // engine events do not bubble, so listen on the viewport element itself
  host.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(id));
}

function setupTools() {
  [CrosshairsTool, WindowLevelTool, ZoomTool, PanTool, LengthTool, AngleTool, StackScrollTool, TrackballRotateTool].forEach(addTool);
  const mpr = ToolGroupManager.createToolGroup('tg-mpr');
  [WindowLevelTool, ZoomTool, PanTool, LengthTool, AngleTool, StackScrollTool].forEach((t) => mpr.addTool(t.toolName));
  mpr.addTool(CrosshairsTool.toolName, {
    getReferenceLineColor: (id) => PLANE_COLOUR[id],
    // a gap around the centre keeps the lines off the lesion a jump lands on
    referenceLinesCenterGapRatio: 0.08,
  });
  MPR.forEach((id) => mpr.addViewport(id, 'engine'));
  mpr.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  mpr.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  mpr.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });
  const vr = ToolGroupManager.createToolGroup('tg-3d');
  [TrackballRotateTool, ZoomTool, PanTool].forEach((t) => vr.addTool(t.toolName));
  vr.setToolActive(TrackballRotateTool.toolName, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  vr.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  vr.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  vr.addViewport('VR3D', 'engine');
  state.toolGroup = mpr;
  state.tools = ['WindowLevel', 'Pan', 'Zoom', 'Crosshairs', 'Length', 'Angle'];
  setTool('Pointer');
}

async function loadSegmentation(segBuf) {
  const result = await adaptersSEG.Cornerstone3D.Segmentation
    .createFromDICOMSegBuffer(vol.ids, segBuf, { metadataProvider: metaData });
  const slices = result?.labelMapImages?.[0];
  if (!slices?.length) throw new Error('the AI segmentation has no slices');
  const segVolume = await volumeLoader.createAndCacheDerivedLabelmapVolume(VOLUME_ID, { volumeId: SEG_VOLUME_ID });
  const target = segVolume.voxelManager.getCompleteScalarDataArray();
  const [cols, rows] = segVolume.dimensions;
  const sliceLen = cols * rows;
  // the adapter answers in the order of the ids we gave it; the volume stacks slices by position
  const order = new Map(vol.volume.imageIds.map((id, k) => [id, k]));
  slices.forEach((img, i) => {
    const px = img?.voxelManager?.getScalarData?.() ?? img?.getPixelData?.();
    if (px && order.has(vol.ids[i])) target.set(px.length === sliceLen ? px : px.subarray(0, sliceLen), order.get(vol.ids[i]) * sliceLen);
  });
  segVolume.voxelManager.setCompleteScalarDataArray(target);
  await segmentation.addSegmentations([{
    segmentationId: SEG_ID,
    representation: { type: csToolsEnums.SegmentationRepresentations.Labelmap, data: { volumeId: SEG_VOLUME_ID } },
  }]);
  for (const id of MPR) {
    await segmentation.addSegmentationRepresentations(id, [{ segmentationId: SEG_ID, type: csToolsEnums.SegmentationRepresentations.Labelmap }]);
    segmentation.config.color.setSegmentIndexColor(id, SEG_ID, 1, AI_COLOUR);
  }
  segmentation.config.style.setStyle({ type: csToolsEnums.SegmentationRepresentations.Labelmap }, {
    renderFill: true, renderFillInactive: true, fillAlpha: 0.35, fillAlphaInactive: 0.35,
    renderOutline: true, renderOutlineInactive: true, outlineWidth: 2, outlineWidthInactive: 2,
  });
  vol.segLoaded = true;
}

export function setSegVisible(on) {
  if (!vol.segLoaded) return;
  vol.segVisible = on;
  const specifier = { segmentationId: SEG_ID, type: csToolsEnums.SegmentationRepresentations.Labelmap };
  MPR.forEach((id) => segmentation.config.visibility.setSegmentationRepresentationVisibility(id, specifier, on));
  state.engine.renderViewports(MPR);
}

export function setScanVisible(on) {
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    vp.getActors().find((a) => a.referencedId === VOLUME_ID || a.uid === VOLUME_ID)?.actor.setVisibility(on);
    vp.render();
  });
}

// the loading-completed event can come before every slice is readable, so wait for the data itself
export function whenLoaded(volume = vol.volume) {
  const size = volume.dimensions.reduce((a, b) => a * b, 1);
  const ready = () => volume.loadStatus?.loaded && volume.voxelManager.getScalarDataLength() === size;
  return new Promise((resolve) => {
    const check = () => (ready() ? resolve() : setTimeout(check, 300));
    check();
  });
}

function percentiles(lo, hi) {
  const vm = vol.volume.voxelManager;
  const n = vm.getScalarDataLength();
  const step = Math.max(1, Math.floor(n / 200000));
  const s = [];
  for (let i = 0; i < n; i += step) s.push(vm.getAtIndex(i));
  s.sort((x, y) => x - y);
  return [s[Math.floor((s.length - 1) * lo)], s[Math.floor((s.length - 1) * hi)]];
}

// MRI has no fixed intensity scale, so its windows come from the scan's own percentiles
const MR_PRESETS = {
  'Auto: tissue': [0.01, 0.99], 'Auto: wide': [0.002, 0.998],
  'Auto: bright (enhancement)': [0.6, 0.999], 'Auto: low signal': [0.005, 0.9],
};

export function windowPresets() {
  return ['Scanner (DICOM)', ...Object.keys(state.modality === 'CT' ? CT_PRESETS : MR_PRESETS)];
}

export async function applyWindow(name) {
  let range;
  if (CT_PRESETS[name]) {
    const [w, c] = CT_PRESETS[name];
    range = { lower: c - w / 2, upper: c + w / 2 };
  } else if (MR_PRESETS[name]) {
    await whenLoaded();
    const [lo, hi] = percentiles(...MR_PRESETS[name]);
    range = { lower: lo, upper: hi };
  } else {
    const voi = metaData.get('voiLutModule', vol.volume.imageIds[0]);
    const c = Number([voi?.windowCenter].flat()[0]);
    const w = Number([voi?.windowWidth].flat()[0]);
    if (!(w > 0)) return;
    range = { lower: c - w / 2, upper: c + w / 2 };
  }
  MPR.forEach((id) => state.engine.getViewport(id).setProperties({ voiRange: range }));
  state.engine.renderViewports(MPR);
  document.dispatchEvent(new CustomEvent('omni-window', { detail: { name } }));
}

export async function openVolume(series, onPanes) {
  const { seg, scan } = pickSeries(series);
  if (!scan) throw new Error('this study has no CT or MRI series');
  vol.scanUid = scan.seriesUid;
  vol.segUid = seg?.seriesUid ?? null;
  vol.ids = scan.instances.flatMap((inst) => imageIds(scan, inst));
  vol.description = [`Se ${scan.number ?? '—'}`, scan.description].filter(Boolean).join(' · ');
  const tag = (t) => scan.instances[0]?.json?.[t]?.Value?.[0];
  const day = tag('00080020');
  vol.header = [vol.description, tag('00180050') && `Slice thickness ${Number(tag('00180050')).toFixed(1)} mm`,
    day?.length === 8 && `Study date ${day.slice(6)}.${day.slice(4, 6)}.${day.slice(0, 4)}`];
  [...MPR, 'VR3D'].forEach((id) => makePane(id, id === 'VR3D' ? '3D' : id[0] + id.slice(1).toLowerCase(), id));
  MPR.forEach(addOrientation);
  onPanes?.();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  state.engine = new RenderingEngine('engine');
  state.engine.setViewports([
    ...MPR.map((id) => ({
      viewportId: id, type: ViewportType.ORTHOGRAPHIC, element: document.querySelector(`#vp-${id} .vcanvas`),
      defaultOptions: { orientation: OrientationAxis[id], background: [0, 0, 0] },
    })),
    { viewportId: 'VR3D', type: ViewportType.VOLUME_3D, element: document.querySelector('#vp-VR3D .vcanvas'),
      defaultOptions: { orientation: OrientationAxis.CORONAL, background: [0, 0, 0] } },
  ]);
  vol.volume = await volumeLoader.createAndCacheVolume(VOLUME_ID, { imageIds: vol.ids });
  vol.volume.load();
  await setVolumesForViewports(state.engine, [{ volumeId: VOLUME_ID }], MPR);
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    sliders[id] = bindSlider(id, () => [vp.getSliceIndex(), vp.getNumberOfSlices()], (i) => {
      const d = i - vp.getSliceIndex();
      if (d) vp.scroll(d);
    });
  });
  setupTools();
  state.fit = fitVolume;
  if (seg) {
    await loadSegmentation(await fetchInstance(seg, seg.instances[0]));
    await labelmapMounted();
  }
  return { hasSeg: !!seg };
}

// attaching the labelmap re-centres the crosshairs, so the study is ready only after it has attached
function labelmapMounted(timeoutMs = 15000) {
  const mounted = MPR.map((id) => new Promise((resolve) => {
    const vp = state.engine.getViewport(id);
    const done = () => vp.getActors().length > 1;
    if (done()) { resolve(); return; }
    const on = () => { if (done()) { vp.element.removeEventListener(Enums.Events.ACTORS_CHANGED, on); resolve(); } };
    vp.element.addEventListener(Enums.Events.ACTORS_CHANGED, on);
  }));
  return Promise.race([Promise.all(mounted), new Promise((r) => setTimeout(r, timeoutMs))]);
}

export function fitVolume() {
  if (!state.engine) return;
  state.engine.resize(true, true);
  state.engine.renderViewports([...MPR, 'VR3D'].filter(visible));
}

export function resetVolume() {
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    const before = vp.getCamera().focalPoint;
    // a silent full reset, then back to the same slice: announcing it would re-centre the crosshairs
    vp.resetCamera({ suppressEvents: true });
    const { focalPoint, position, viewPlaneNormal: n } = vp.getCamera();
    const d = n.reduce((sum, v, a) => sum + v * (before[a] - focalPoint[a]), 0);
    vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + d * n[a]), position: position.map((v, a) => v + d * n[a]) });
  });
  if (vol.with3d) state.engine.getViewport('VR3D').resetCamera();
  csTools.utilities.triggerAnnotationRenderForViewportIds(MPR);
  state.engine.renderViewports([...MPR, 'VR3D'].filter(visible));
}

export function setSegOpacity(alpha) {
  if (!vol.segLoaded) return;
  segmentation.config.style.setStyle({ type: csToolsEnums.SegmentationRepresentations.Labelmap }, { fillAlpha: alpha, fillAlphaInactive: alpha });
  state.engine.renderViewports(MPR);
}

export function jumpTo(point) {
  const crosshairs = ToolGroupManager.getToolGroup('tg-mpr')?.getToolInstance(CrosshairsTool.toolName);
  // through the crosshairs tool: it re-centres the panes on its own centre, so a bare camera move would snap back
  crosshairs?.setToolCenter(point);
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    const { focalPoint, position, viewPlaneNormal: n } = vp.getCamera();
    const d = n.reduce((sum, v, a) => sum + v * (point[a] - focalPoint[a]), 0);
    vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + d * n[a]), position: position.map((v, a) => v + d * n[a]) });
  });
  state.engine.renderViewports(MPR);
}

// a box the doctor draws lives in patient space; the bridge files it under one image of the scan
export const scanSop = () => info(vol.ids[Math.floor(vol.ids.length / 2)])?.sop;
