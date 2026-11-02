import {
  AngleTool, Enums, LengthTool, MagnifyTool, MouseBindings, PanTool, RenderingEngine, StackScrollTool, ToolGroupManager,
  ViewportType, WindowLevelTool, ZoomTool, activateTool, addTool, csUtils, state,
} from './engine.js';
import { imageIds, info } from './dicomweb.js';
import { BOX_TOOL, FindingBoxTool, where } from './boxes.js';
import { animate, frameTarget } from './camera.js';
import { corner, headText, makePane, scaleBar, setLayout, visible } from './panes.js';

const MAMMO = ['RCC', 'LCC', 'RMLO', 'LMLO'];
const panes = [];

// chest walls meet in the middle of the screen: right breasts anchored right, left breasts anchored left
const anchor = (edge) => ({
  storeAsInitialCamera: true,
  imageArea: [0.92, 0.92],
  imageCanvasPoint: { imagePoint: [edge, 0.5], canvasPoint: [edge, 0.5] },
});

function gridFor(n) {
  const [rows, cols] = n <= 1 ? [1, 1] : n === 2 ? [1, 2] : n === 3 ? [1, 3] : n === 4 ? [2, 2]
    : n <= 6 ? [2, 3] : n <= 9 ? [3, 3] : [Math.ceil(n / 4), 4];
  return { rows: `repeat(${rows}, minmax(0, 1fr))`, cols: `repeat(${cols}, minmax(0, 1fr))` };
}

function plan(series, modality) {
  const images = series
    .filter((s) => !['SEG', 'SR', 'PR', 'KO'].includes(s.modality))
    .flatMap((s) => s.instances.map((inst) => ({ ids: imageIds(s, inst), inst, series: s })));
  if (modality !== 'MG') return images.map((im, n) => ({ ...im, title: `Image ${im.inst.number ?? n + 1}` }));
  const chosen = MAMMO.map((v) => images.find((im) => im.inst.view === v));
  const extra = images.filter((im) => !chosen.includes(im));
  return [
    ...MAMMO.map((v, n) => ({ ...(chosen[n] ?? { ids: [] }), title: `${v[0]} ${v.slice(1)}`, area: anchor(v[0] === 'R' ? 1 : 0) })),
    ...extra.map((im, n) => ({ ...im, title: im.inst.view ? `${im.inst.view} (extra)` : `Other image ${n + 1}` })),
  ];
}

// the four standard views stay a 2×2 block; any extra images go in columns to its right
function placeMammo(count) {
  setLayout({ cols: `repeat(${2 + Math.ceil((count - 4) / 2)}, minmax(0, 1fr))`, rows: 'repeat(2, minmax(0, 1fr))' });
  panes.forEach((p, n) => {
    p.pane.style.gridRow = String(n < 4 ? (n < 2 ? 1 : 2) : ((n - 4) % 2) + 1);
    p.pane.style.gridColumn = String(n < 4 ? (n % 2) + 1 : 3 + Math.floor((n - 4) / 2));
  });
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
  activateTool('WindowLevel');
}

function fitPane(p) {
  p.vp.resetCamera();
  p.vp.setViewPresentation({ rotation: 0, flipHorizontal: false, flipVertical: false });
  if (p.area) p.vp.setDisplayArea(p.area);
  p.fitScale = p.vp.getCamera().parallelScale;
}

export async function openFlat(series, modality) {
  const items = plan(series, modality);
  if (!items.some((i) => i.ids?.length)) throw new Error('this study has no images to show');
  if (modality !== 'MG') setLayout(gridFor(items.length));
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
  if (modality === 'MG') placeMammo(items.length);
  const shown = panes.filter((p) => p.ids?.length);
  state.engine.setViewports(shown.map((p) => ({
    viewportId: p.id, type: ViewportType.STACK,
    element: p.pane.querySelector('.vcanvas'), defaultOptions: { background: [0, 0, 0] },
  })));
  await Promise.all(shown.map(async (p) => {
    p.vp = state.engine.getViewport(p.id);
    await p.vp.setStack(p.ids, 0);
    fitPane(p);
    p.vp.element.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(p));
    p.vp.render();
  }));
  setupTools();
  state.fit = fitFlat;
}

export function fitFlat() {
  if (!state.engine) return;
  state.engine.resize(true, false);
  panes.forEach((p) => { if (p.vp) fitPane(p); });
  state.engine.renderViewports(panes.filter((p) => p.vp && visible(p.id)).map((p) => p.id));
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
