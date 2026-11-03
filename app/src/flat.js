import {
  AngleTool, Enums, LengthTool, MagnifyTool, MouseBindings, PanTool, RenderingEngine, StackScrollTool, ToolGroupManager,
  ViewportType, WindowLevelTool, ZoomTool, addTool, setTool, csUtils, state,
} from './engine.js';
import { imageIds, info } from './dicomweb.js';
import { BOX_TOOL, FindingBoxTool, where } from './boxes.js';
import { animate, frameTarget } from './camera.js';
import { bindSlider, corner, headText, makePane, scaleBar, visible } from './panes.js';

const MAMMO = ['RCC', 'LCC', 'RMLO', 'LMLO'];
const panes = [];

const ones = (n) => Array(n).fill(1);
const range = (n) => [...Array(n).keys()];

function gridFor(n) {
  return n <= 1 ? [1, 1] : n === 2 ? [1, 2] : n === 3 ? [1, 3] : n === 4 ? [2, 2]
    : n <= 6 ? [2, 3] : n <= 9 ? [3, 3] : [Math.ceil(n / 4), 4];
}

export function flatPresets(modality) {
  const ids = panes.map((p) => p.id);
  const pick = () => (ids.includes(state.active) ? state.active : panes.find((p) => p.vp)?.id ?? ids[0]);
  const one = { name: 'one', group: 'Single image', label: 'Selected image only', make: () => ({ cols: [1], rows: [1], areas: [[pick()]] }) };
  const pair = (name, label, a, b) => ({ name, group: 'Pairs', label, cols: [1, 1], rows: [1], areas: [[ids[a], ids[b]]] });
  if (modality === 'MG') {
    // the four standard views stay a 2×2 block; any extra images go in columns to its right
    const extra = ids.slice(4);
    const more = range(Math.ceil(extra.length / 2));
    return [
      { name: 'all', group: 'All views', label: 'All views', cols: ones(2 + more.length), rows: [1, 1],
        areas: [[ids[0], ids[1], ...more.map((k) => extra[2 * k])], [ids[2], ids[3], ...more.map((k) => extra[2 * k + 1] ?? '.')]] },
      pair('cc', 'CC: right + left', 0, 1), pair('mlo', 'MLO: right + left', 2, 3),
      pair('right', 'Right breast: CC + MLO', 0, 2), pair('left', 'Left breast: CC + MLO', 1, 3), one,
    ];
  }
  const [rows, cols] = gridFor(ids.length);
  const areas = range(rows).map((r) => range(cols).map((c) => ids[r * cols + c] ?? '.'));
  return [{ name: 'all', group: 'All images', label: 'All images', cols: ones(cols), rows: ones(rows), areas }, one];
}

function plan(series, modality) {
  const images = series
    .filter((s) => !['SEG', 'SR', 'PR', 'KO'].includes(s.modality))
    .flatMap((s) => s.instances.map((inst) => ({ ids: imageIds(s, inst), inst, series: s })));
  if (modality !== 'MG') return images.map((im, n) => ({ ...im, title: `Image ${im.inst.number ?? n + 1}` }));
  const chosen = MAMMO.map((v) => images.find((im) => im.inst.view === v));
  const extra = images.filter((im) => !chosen.includes(im));
  return [
    ...MAMMO.map((v, n) => ({ ...(chosen[n] ?? { ids: [] }), title: `${v[0]} ${v.slice(1)}`, edge: v[0] === 'R' ? 1 : 0 })),
    ...extra.map((im, n) => ({ ...im, title: im.inst.view ? `${im.inst.view} (extra)` : `Other image ${n + 1}` })),
  ];
}

function overlay(p) {
  const { vp } = p;
  const voi = vp.getProperties().voiRange;
  const n = vp.getImageIds().length;
  const current = info(vp.getCurrentImageId());
  corner(p.id, 'br', [
    voi && `W ${Math.round(voi.upper - voi.lower)}  L ${Math.round((voi.upper + voi.lower) / 2)}`,
    `Zoom ${vp.getZoom().toFixed(2)}×`,
    current?.pixelSpacing?.length || current?.imagerSpacing?.length ? scaleBar(vp) : 'not calibrated',
  ]);
  headText(p.id, n > 1 ? `frame ${vp.getCurrentImageIdIndex() + 1} / ${n}` : '');
  p.slider?.();
}

function setupTools() {
  [WindowLevelTool, PanTool, ZoomTool, MagnifyTool, LengthTool, AngleTool, StackScrollTool, FindingBoxTool].forEach(addTool);
  const group = ToolGroupManager.createToolGroup('tg-flat');
  [WindowLevelTool, PanTool, ZoomTool, MagnifyTool, LengthTool, AngleTool, StackScrollTool].forEach((t) => group.addTool(t.toolName));
  group.addTool(BOX_TOOL, { getTextLines: (data) => (data.label ? [data.label] : []) });
  group.setToolPassive(BOX_TOOL);
  group.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  group.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  group.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });
  panes.forEach((p) => p.vp && group.addViewport(p.id, 'engine'));
  state.toolGroup = group;
  state.tools = ['WindowLevel', 'Pan', 'Zoom', 'Magnify', 'Length', 'Angle'];
  setTool('Pointer');
}

// chest walls meet in the middle of the screen: a right breast's image edge sits on the pane's right, a left breast's on its left
function anchor(p) {
  const { vp } = p;
  const id = vp.getCurrentImageId();
  const [cols, rows] = vp.getImageData().dimensions;
  const xs = [0, cols].map((x) => vp.worldToCanvas(csUtils.imageToWorldCoords(id, [x, rows / 2]))[0]);
  const width = vp.element.clientWidth;
  const shift = p.edge === 1 ? width - Math.max(...xs) : -Math.min(...xs);
  const middle = [width / 2, vp.element.clientHeight / 2];
  const from = vp.canvasToWorld(middle);
  const to = vp.canvasToWorld([middle[0] - shift, middle[1]]);
  const { focalPoint, position } = vp.getCamera();
  vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + to[a] - from[a]), position: position.map((v, a) => v + to[a] - from[a]) });
}

function fitPane(p) {
  if (Math.round(p.vp.getViewPresentation().rotation ?? 0) % 360) p.vp.setRotation(0);
  // the whole image fits the pane; mammograms then slide to their chest-wall edge
  p.vp.resetCamera();
  if (p.edge != null) anchor(p);
  p.fitScale = p.vp.getCamera().parallelScale;
}

export async function openFlat(series, modality, onPanes) {
  const items = plan(series, modality);
  if (!items.some((i) => i.ids?.length)) throw new Error('this study has no images to show');
  state.engine = new RenderingEngine('engine');
  items.forEach((it, n) => {
    const id = `IMG${n}`;
    const pane = makePane(id, it.title);
    panes.push({ ...it, id, pane });
    if (!it.ids?.length) {
      pane.classList.add('empty');
      pane.querySelector('.vcanvas').append(`No ${it.title} image in this study`);
    }
  });
  // the panes must have their final size before the first fit, or every later fit starts from a wrong camera
  onPanes?.();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const shown = panes.filter((p) => p.ids?.length);
  state.engine.setViewports(shown.map((p) => ({
    viewportId: p.id, type: ViewportType.STACK,
    element: p.pane.querySelector('.vcanvas'), defaultOptions: { background: [0, 0, 0] },
  })));
  await Promise.all(shown.map(async (p) => {
    p.vp = state.engine.getViewport(p.id);
    await p.vp.setStack(p.ids, 0);
    fitPane(p);
    p.slider = bindSlider(p.id, () => [p.vp.getCurrentImageIdIndex(), p.vp.getImageIds().length], (i) => p.vp.setImageIdIndex(i));
    p.vp.element.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(p));
    p.vp.render();
  }));
  setupTools();
  state.fit = fitFlat;
}

export function fitFlat() {
  if (!state.engine) return;
  state.engine.resize(true, false);
  // the new canvas size takes effect on the next draw; fitting before it would place images by the old size
  requestAnimationFrame(() => {
    const shown = panes.filter((p) => p.vp && visible(p.id));
    shown.forEach(fitPane);
    state.engine.renderViewports(shown.map((p) => p.id));
  });
}

export function resetFlat(ids) {
  panes.filter((p) => p.vp && (!ids || ids.includes(p.id))).forEach((p) => { fitPane(p); p.vp.render(); });
}

export const stackViewports = () => panes.filter((p) => p.vp).map((p) => p.vp);
export const paneList = () => panes;

export function locate(sop, frame = 1) {
  for (const p of panes) {
    const imageId = p.vp?.getImageIds().find((id) => where(id) === `${sop}:${frame}`);
    if (imageId) return { vp: p.vp, imageId, title: p.title, pane: p };
  }
  return null;
}

export function showBox(found, [x1, y1, x2, y2]) {
  const { vp, imageId, pane } = found;
  const index = vp.getImageIds().indexOf(imageId);
  if (index >= 0 && vp.getCurrentImageIdIndex() !== index) vp.setImageIdIndex(index);
  const corners = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map((pt) => csUtils.imageToWorldCoords(imageId, pt));
  return animate(vp, frameTarget(vp, corners, pane.fitScale), 320);
}
