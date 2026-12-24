import {
  AngleTool, BrushTool, CrosshairsTool, Enums, LengthTool, MouseBindings, OrientationAxis, PanTool, RenderingEngine,
  StackScrollTool, ToolGroupManager, TrackballRotateTool, ViewportType, WindowLevelTool, ZoomTool, addTool, setTool,
  csTools, csToolsEnums, metaData, segmentation, setVolumesForViewports, state, volumeLoader,
} from '../core/engine.js';
import { createLabelmap, lm } from '../segmentation/labelmap.js';
import { fetchInstance, imageIds, info } from '../core/dicomweb.js';
import { ZOOM_3D_CONFIG, ZOOM_CONFIG } from '../screen/camera.js';
import { bindSlider, corner, headText, longDate, makePane, scaleBar, visible } from '../screen/panes.js';

export const MPR = ['AXIAL', 'CORONAL', 'SAGITTAL'];
export const VOLUME_ID = 'cornerstoneStreamingImageVolume:SCAN';
export { SEG_VOLUME_ID } from '../segmentation/labelmap.js';
export const PAINT = { brush: 'OmniBrush' };
const PLANE_COLOUR = { AXIAL: '#e5534b', CORONAL: '#3fb950', SAGITTAL: '#e3b341' };
const CT_PRESETS = {
  Mediastinum: [350, 50], Lung: [1500, -600], Bone: [1800, 400], 'Soft tissue': [400, 40], Liver: [150, 60], Brain: [80, 40],
};
export const SCANNER_WINDOW = 'Scanner default';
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
export const vol = { volume: null, ids: [], segLoaded: false, segVisible: true, with3d: false, description: '' };

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const SIDES = [['R', 'L'], ['A', 'P'], ['I', 'S']];
const letters = (v) => {
  const order = [0, 1, 2].sort((a, b) => Math.abs(v[b]) - Math.abs(v[a]));
  const side = (a) => SIDES[a][v[a] > 0 ? 1 : 0];
  return side(order[0]) + (Math.abs(v[order[1]]) >= 0.3 ? side(order[1]) : '');
};

function pickSeries(series, segUid, wanted) {
  const segs = series.filter((s) => s.modality === 'SEG');
  const seg = segs.find((s) => s.seriesUid === segUid) ?? segs[0];
  const scans = series.filter((s) => ['CT', 'MR'].includes(s.modality));
  const referenced = scans.find((s) => s.seriesUid === seg?.instances[0]?.referencedSeries);
  const chosen = scans.find((s) => s.seriesUid === wanted);
  const scan = chosen ?? referenced ?? scans.sort((a, b) => b.instances.length - a.instances.length)[0];
  const fits = referenced ? referenced === scan : !chosen;
  return { seg: fits ? seg : null, scan, segHome: fits ? null : referenced?.seriesUid ?? null, segAway: fits ? null : seg?.seriesUid ?? null };
}

function overlay(id) {
  const vp = state.engine?.getViewport(id);
  if (!vp) return;
  const { viewPlaneNormal, viewUp } = vp.getCamera();
  const right = cross(viewUp, viewPlaneNormal);
  const text = { top: letters(viewUp), bottom: letters(viewUp.map((x) => -x)), left: letters(right.map((x) => -x)), right: letters(right) };
  vp.element.querySelectorAll('.orient').forEach((m) => { m.textContent = text[m.dataset.side]; });
  const voi = vp.getProperties().voiRange;
  const slice = `Slice ${(vp.getSliceIndex?.() ?? 0) + 1} / ${vp.getNumberOfSlices?.() ?? '?'}`;
  corner(id, 'tl', vol.header ?? []);
  const slab = vol.slab?.[id] ? (vol.slab[id] > 1000 ? 'MIP whole volume' : `MIP ${vol.slab[id]} mm`) : null;
  const manual = voi && vol.window && (Math.abs(voi.lower - vol.window.lower) > 0.5 || Math.abs(voi.upper - vol.window.upper) > 0.5);
  if (manual && id === 'AXIAL' && !vol.previewing) document.dispatchEvent(new CustomEvent('omni-window', { detail: { name: 'Custom' } }));
  const wl = voi && `${manual ? 'Custom' : vol.windowName ?? ''} · W ${Math.round(voi.upper - voi.lower)} L ${Math.round((voi.upper + voi.lower) / 2)}`;
  corner(id, 'br', [slab, wl, scaleBar(vp)]);
  headText(id, slice);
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
  host.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(id));
}

function setupTools() {
  [CrosshairsTool, WindowLevelTool, ZoomTool, PanTool, LengthTool, AngleTool, StackScrollTool, TrackballRotateTool, BrushTool].forEach(addTool);
  const mpr = ToolGroupManager.createToolGroup('tg-mpr');
  [WindowLevelTool, ZoomTool, PanTool, LengthTool, AngleTool, StackScrollTool].forEach((t) => mpr.addTool(t.toolName, t === ZoomTool ? ZOOM_CONFIG : {}));
  mpr.addToolInstance(PAINT.brush, BrushTool.toolName, { activeStrategy: 'FILL_INSIDE_CIRCLE', brushSize: 2.5 });
  mpr.addTool(CrosshairsTool.toolName, {
    getReferenceLineColor: (id) => PLANE_COLOUR[id],
    referenceLinesCenterGapRatio: 0.08,
  });
  MPR.forEach((id) => mpr.addViewport(id, 'engine'));
  mpr.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  mpr.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  mpr.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });
  const vr = ToolGroupManager.createToolGroup('tg-3d');
  [TrackballRotateTool, ZoomTool, PanTool].forEach((t) => vr.addTool(t.toolName, t === ZoomTool ? ZOOM_3D_CONFIG : {}));
  vr.setToolActive(TrackballRotateTool.toolName, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  vr.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  vr.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  vr.addViewport('VR3D', 'engine');
  state.toolGroup = mpr;
  state.tools = ['WindowLevel', 'Pan', 'Zoom', 'Crosshairs', 'Length', 'Angle'];
  setTool('Pointer');
}

const segLook = { outline: false, alpha: 0.35 };

function applySegStyle() {
  if (!lm.volume) return;
  const shown = vol.segVisible;
  const fill = shown ? !segLook.outline : true;
  const alpha = shown ? segLook.alpha : 0;
  segmentation.config.style.setStyle({ type: csToolsEnums.SegmentationRepresentations.Labelmap }, {
    renderFill: fill, renderFillInactive: fill, fillAlpha: alpha, fillAlphaInactive: alpha,
    renderOutline: shown, renderOutlineInactive: shown, outlineWidth: 2, outlineWidthInactive: 2,
  });
  state.engine.renderViewports(MPR);
}

export function setSegVisible(on) {
  if (!lm.volume) return;
  vol.segVisible = on;
  applySegStyle();
}

export function setScanVisible(on) {
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    vp.getActors().find((a) => a.referencedId === VOLUME_ID || a.uid === VOLUME_ID)?.actor.setVisibility(on);
    vp.render();
  });
}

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

const MR_PRESETS = {
  'Auto: tissue': [0.01, 0.99], 'Auto: wide': [0.002, 0.998],
  'Auto: bright (enhancement)': [0.6, 0.999], 'Auto: low signal': [0.005, 0.9],
};

export function windowPresets() {
  return [SCANNER_WINDOW, ...Object.keys(state.modality === 'CT' ? CT_PRESETS : MR_PRESETS)];
}

export async function windowRange(name) {
  if (CT_PRESETS[name]) {
    const [w, c] = CT_PRESETS[name];
    return { lower: c - w / 2, upper: c + w / 2 };
  }
  if (MR_PRESETS[name]) {
    await whenLoaded();
    const [lo, hi] = percentiles(...MR_PRESETS[name]);
    return { lower: lo, upper: hi };
  }
  const voi = metaData.get('voiLutModule', vol.volume.imageIds[0]);
  const c = Number([voi?.windowCenter].flat()[0]);
  const w = Number([voi?.windowWidth].flat()[0]);
  return w > 0 ? { lower: c - w / 2, upper: c + w / 2 } : null;
}

export async function applyWindow(name) {
  const range = await windowRange(name);
  if (!range) return;
  vol.window = range;
  vol.windowName = name;
  MPR.forEach((id) => state.engine.getViewport(id).setProperties({ voiRange: range }));
  state.engine.renderViewports(MPR);
  document.dispatchEvent(new CustomEvent('omni-window', { detail: { name } }));
}

export async function openVolume(series, onPanes, segUid, wanted) {
  const { seg, scan, segHome, segAway } = pickSeries(series, segUid, wanted);
  vol.segHome = segHome;
  vol.segAway = segAway;
  if (!scan) throw new Error('this study has no CT or MRI series');
  vol.scanUid = scan.seriesUid;
  vol.segUid = seg?.seriesUid ?? null;
  vol.ids = scan.instances.flatMap((inst) => imageIds(scan, inst));
  vol.description = [`Se ${scan.number ?? '—'}`, scan.description].filter(Boolean).join(' · ');
  const tag = (t) => scan.instances[0]?.json?.[t]?.Value?.[0];
  const day = tag('00080020');
  vol.header = [vol.description, tag('00180050') && `Slice thickness ${Number(tag('00180050')).toFixed(1)} mm`,
    day?.length === 8 && `Study date ${longDate(day)}`];
  [...MPR, 'VR3D'].forEach((id) => makePane(id, id === 'VR3D' ? '3D' : id[0] + id.slice(1).toLowerCase(), id));
  MPR.forEach(addOrientation);
  onPanes?.();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  state.engine = new RenderingEngine('engine');
  state.engine.setViewports([
    ...MPR.map((id) => ({
      viewportId: id, type: ViewportType.ORTHOGRAPHIC, element: document.querySelector(`#vp-${id} .vcanvas`),
      defaultOptions: { orientation: OrientationAxis[`${id}_REFORMAT`], background: [0, 0, 0] },
    })),
    { viewportId: 'VR3D', type: ViewportType.VOLUME_3D, element: document.querySelector('#vp-VR3D .vcanvas'),
      defaultOptions: { orientation: OrientationAxis.CORONAL, background: [0, 0, 0] } },
  ]);
  const segBytes = seg ? fetchInstance(seg, seg.instances[0]) : null;
  segBytes?.catch(() => {});
  vol.volume = await volumeLoader.createAndCacheVolume(VOLUME_ID, { imageIds: vol.ids });
  vol.volume.load();
  await setVolumesForViewports(state.engine, [{ volumeId: VOLUME_ID }], MPR);
  MPR.forEach(fitExactly);
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    sliders[id] = bindSlider(id, () => [vp.getSliceIndex(), vp.getNumberOfSlices()], (i) => {
      const d = i - vp.getSliceIndex();
      if (d) vp.scroll(d);
    });
  });
  setupTools();
  state.fit = fitVolume;
  vol.segLoaded = await createLabelmap(vol, VOLUME_ID, segBytes && await segBytes, MPR);
  await labelmapMounted();
  return { hasSeg: !!seg };
}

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

const fitted = new Map();
const dotv = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossv = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function sliceFit(vp) {
  const v = vol.volume;
  const w = vp.element.clientWidth;
  const h = vp.element.clientHeight;
  if (!v?.dimensions || !w || !h) return null;
  const { viewUp, viewPlaneNormal } = vp.getCamera();
  const right = crossv(viewUp, viewPlaneNormal);
  const dir = v.direction;
  const axes = [0, 1, 2].map((a) => [dir[3 * a], dir[3 * a + 1], dir[3 * a + 2]].map((x) => x * v.spacing[a]));
  const corners = [];
  for (const i of [-0.5, v.dimensions[0] - 0.5]) for (const j of [-0.5, v.dimensions[1] - 0.5]) for (const k of [-0.5, v.dimensions[2] - 0.5]) {
    corners.push([0, 1, 2].map((c) => v.origin[c] + i * axes[0][c] + j * axes[1][c] + k * axes[2][c]));
  }
  const span = (u) => Math.max(...corners.map((c) => dotv(c, u))) - Math.min(...corners.map((c) => dotv(c, u)));
  const centre = [0, 1, 2].map((c) => corners.reduce((s, p) => s + p[c], 0) / corners.length);
  return { scale: Math.max(span(viewUp) / 2, span(right) / (2 * (w / h))) * 1.01, centre };
}

export function fitViewport(vp) {
  const fit = vp && sliceFit(vp);
  if (!fit) return null;
  const { focalPoint, position, viewPlaneNormal: n } = vp.getCamera();
  const depth = dotv(n, focalPoint.map((x, a) => x - fit.centre[a]));
  const focal = fit.centre.map((x, a) => x + depth * n[a]);
  vp.setCamera({ parallelScale: fit.scale, focalPoint: focal, position: position.map((x, a) => x + focal[a] - focalPoint[a]) });
  return fit.scale;
}

function fitExactly(id) {
  const scale = fitViewport(state.engine.getViewport(id));
  if (scale) fitted.set(id, scale);
}

export function fitVolume() {
  if (!state.engine) return;
  state.engine.resize(true, true);
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    const fit = vp && sliceFit(vp);
    if (!fit) return;
    const before = fitted.get(id);
    if (!before) { fitExactly(id); return; }
    vp.setCamera({ parallelScale: fit.scale * (vp.getCamera().parallelScale / before) });
    fitted.set(id, fit.scale);
  });
  state.engine.renderViewports([...MPR, 'VR3D'].filter(visible));
}

export function resetVolume() {
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    const before = vp.getCamera().focalPoint;
    vp.resetCamera({ suppressEvents: true });
    const { focalPoint, position, viewPlaneNormal: n } = vp.getCamera();
    const d = n.reduce((sum, v, a) => sum + v * (before[a] - focalPoint[a]), 0);
    vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + d * n[a]), position: position.map((v, a) => v + d * n[a]) });
    fitExactly(id);
  });
  if (vol.with3d) { const vr = state.engine.getViewport('VR3D'); vr.resetCamera(); fitViewport(vr); }
  csTools.utilities.triggerAnnotationRenderForViewportIds(MPR);
  state.engine.renderViewports([...MPR, 'VR3D'].filter(visible));
}

export function setSegOutline(on) {
  segLook.outline = on;
  applySegStyle();
}

export function setSegOpacity(alpha) {
  segLook.alpha = alpha;
  applySegStyle();
}

export function jumpTo(point) {
  const crosshairs = ToolGroupManager.getToolGroup('tg-mpr')?.getToolInstance(CrosshairsTool.toolName);
  crosshairs?.setToolCenter(point);
  MPR.forEach((id) => {
    const vp = state.engine.getViewport(id);
    const { focalPoint, position, viewPlaneNormal: n } = vp.getCamera();
    const d = n.reduce((sum, v, a) => sum + v * (point[a] - focalPoint[a]), 0);
    vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + d * n[a]), position: position.map((v, a) => v + d * n[a]) });
  });
  state.engine.renderViewports(MPR);
}

export const scanSop = () => info(vol.ids[Math.floor(vol.ids.length / 2)])?.sop;
