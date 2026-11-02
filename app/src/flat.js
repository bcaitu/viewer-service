import {
  Enums, LengthTool, MouseBindings, PanTool, RenderingEngine, StackScrollTool, ToolGroupManager, ViewportType,
  WindowLevelTool, ZoomTool, activateTool, addTool, state,
} from './engine.js';
import { imageIds, info } from './dicomweb.js';
import { BOX_TOOL, FindingBoxTool, where } from './boxes.js';
import { corner, headText, makePane, scaleBar, setLayout, visible } from './panes.js';

const MAMMO = ['RCC', 'LCC', 'RMLO', 'LMLO'];
const GROUP = 'tg-flat';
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
    .flatMap((s) => s.instances.map((inst) => ({ ids: imageIds(s, inst), inst })));
  if (modality !== 'MG') {
    return images.map((im, n) => ({ ...im, title: `Image ${im.inst.number ?? n + 1}` }));
  }
  const chosen = MAMMO.map((v) => images.find((im) => im.inst.view === v));
  const extra = images.filter((im) => !chosen.includes(im));
  return [
    ...MAMMO.map((v, n) => ({ ...(chosen[n] ?? { ids: [] }), title: `${v[0]} ${v.slice(1)}`, area: anchor(v[0] === 'R' ? 1 : 0) })),
    ...extra.map((im, n) => ({ ...im, title: im.inst.view ? `${im.inst.view} (extra)` : `Other image ${n + 1}` })),
  ];
}

// the four standard views stay a 2×2 block; any extra images go in columns to its right
function placeMammo(items) {
  const extraCols = Math.ceil((items.length - 4) / 2);
  setLayout({ cols: `repeat(${2 + extraCols}, minmax(0, 1fr))`, rows: 'repeat(2, minmax(0, 1fr))' });
  panes.forEach((p, n) => {
    p.pane.style.gridRow = n < 4 ? String(n < 2 ? 1 : 2) : String(((n - 4) % 2) + 1);
    p.pane.style.gridColumn = n < 4 ? String((n % 2) + 1) : String(3 + Math.floor((n - 4) / 2));
  });
}

function overlay(p) {
  const vp = p.vp;
  const voi = vp.getProperties().voiRange;
  const n = vp.getImageIds().length;
  corner(p.id, 'br', [
    voi && `W ${Math.round(voi.upper - voi.lower)}  L ${Math.round((voi.upper + voi.lower) / 2)}`,
    `Zoom ${vp.getZoom().toFixed(2)}×`,
    info(vp.getCurrentImageId())?.pixelSpacing?.length || info(vp.getCurrentImageId())?.imagerSpacing?.length ? scaleBar(vp) : 'not calibrated',
  ]);
  headText(p.id, n > 1 ? `frame ${vp.getCurrentImageIdIndex() + 1} / ${n}` : '');
}

function setupTools() {
  [WindowLevelTool, PanTool, ZoomTool, LengthTool, StackScrollTool, FindingBoxTool].forEach(addTool);
  const group = ToolGroupManager.createToolGroup(GROUP);
  [WindowLevelTool, PanTool, ZoomTool, LengthTool, StackScrollTool].forEach((t) => group.addTool(t.toolName));
  group.addTool(BOX_TOOL, { getTextLines: (data) => (data.label ? [data.label] : []) });
  group.setToolPassive(BOX_TOOL);
  group.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  group.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  group.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });
  panes.forEach((p) => p.vp && group.addViewport(p.id, 'engine'));
  state.toolGroup = group;
  state.tools = ['WindowLevel', 'Length', 'Pan', 'Zoom'];
  activateTool('WindowLevel');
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
  if (modality === 'MG') placeMammo(items);
  const shown = panes.filter((p) => p.ids?.length);
  state.engine.setViewports(shown.map((p) => ({
    viewportId: p.id, type: ViewportType.STACK,
    element: p.pane.querySelector('.vcanvas'), defaultOptions: { background: [0, 0, 0] },
  })));
  await Promise.all(shown.map(async (p) => {
    p.vp = state.engine.getViewport(p.id);
    await p.vp.setStack(p.ids, 0);
    if (p.area) p.vp.setDisplayArea(p.area);
    p.vp.element.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(p));
    p.vp.render();
  }));
  setupTools();
  state.fit = fitFlat;
}

export function fitFlat() {
  if (!state.engine) return;
  state.engine.resize(true, false);
  panes.forEach((p) => { if (p.vp && p.area) p.vp.setDisplayArea(p.area); });
  state.engine.renderViewports(panes.filter((p) => p.vp && visible(p.id)).map((p) => p.id));
}

export function resetFlat() {
  panes.forEach((p) => {
    if (!p.vp) return;
    p.vp.resetCamera();
    if (p.area) p.vp.setDisplayArea(p.area);
    p.vp.render();
  });
}

export const stackViewports = () => panes.filter((p) => p.vp).map((p) => p.vp);

export function locate(sop, frame = 1) {
  for (const vp of stackViewports()) {
    const imageId = vp.getImageIds().find((id) => where(id) === `${sop}:${frame}`);
    if (imageId) return { vp, imageId, title: panes.find((p) => p.vp === vp)?.title };
  }
  return null;
}

export function showImage(vp, imageId) {
  const index = vp.getImageIds().indexOf(imageId);
  if (index >= 0 && vp.getCurrentImageIdIndex() !== index) vp.setImageIdIndex(index);
  vp.render();
}
