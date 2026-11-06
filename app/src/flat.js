import {
  AngleTool, Enums, LengthTool, MagnifyTool, MouseBindings, PanTool, RenderingEngine, StackScrollTool, ToolGroupManager,
  ViewportType, WindowLevelTool, ZoomTool, addTool, setTool, csUtils, state,
} from './engine.js';
import { imageIds, info } from './dicomweb.js';
import { BOX_TOOL, FindingBoxTool, where } from './boxes.js';
import { ZOOM_CONFIG, animate, frameTarget } from './camera.js';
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

const studyDate = (d) => { const v = d?.['00080020']?.Value?.[0]; return v?.length === 8 ? `${v.slice(6)}.${v.slice(4, 6)}.${v.slice(0, 4)}` : null; };

function overlay(p) {
  const { vp } = p;
  const voi = vp.getProperties().voiRange;
  const n = vp.getImageIds().length;
  const current = info(vp.getCurrentImageId());
  const region = current?.regions?.[0];
  const calibrated = current?.pixelSpacing?.length || current?.imagerSpacing?.length;
  const date = studyDate(current?.json);
  corner(p.id, 'tl', [date && `Study date ${date}`]);
  corner(p.id, 'br', [
    // ultrasound arrives ready to read; nobody windows it
    p.series?.modality !== 'US' && voi && `W ${Math.round(voi.upper - voi.lower)}  L ${Math.round((voi.upper + voi.lower) / 2)}`,
    `Zoom ${vp.getZoom().toFixed(2)}×`,
    calibrated ? scaleBar(vp) : region ? scaleBar(vp, region.dx * 10) : 'No physical scale in this image',
  ]);
  headText(p.id, n > 1 ? `frame ${vp.getCurrentImageIdIndex() + 1} / ${n}` : '');
  p.slider?.();
}

function setupTools() {
  [WindowLevelTool, PanTool, ZoomTool, MagnifyTool, LengthTool, AngleTool, StackScrollTool, FindingBoxTool].forEach(addTool);
  const group = ToolGroupManager.createToolGroup('tg-flat');
  [WindowLevelTool, PanTool, ZoomTool, MagnifyTool, LengthTool, AngleTool, StackScrollTool].forEach((t) => group.addTool(t.toolName, t === ZoomTool ? ZOOM_CONFIG : {}));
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

// the breast's extent in image pixels: columns and rows where enough pixels are tissue, so burned-in labels do not count
function tissueBox(p) {
  const image = p.vp.getCornerstoneImage?.();
  const px = image?.getPixelData?.();
  const { rows, columns: cols } = image ?? {};
  if (!px || !rows || !cols) return null;
  const step = 4;
  const sample = [];
  for (let i = 0; i < px.length; i += 97) sample.push(px[i]);
  sample.sort((a, b) => a - b);
  const [lo, hi] = [sample[Math.floor(sample.length * 0.02)], sample[Math.floor(sample.length * 0.98)]];
  const dark = p.inst?.json?.['00280004']?.Value?.[0] === 'MONOCHROME1';
  const cut = dark ? hi - 0.15 * (hi - lo) : lo + 0.15 * (hi - lo);
  const isTissue = (v) => (dark ? v < cut : v > cut);
  const colHits = new Uint32Array(cols);
  for (let y = 0; y < rows; y += step) for (let x = 0; x < cols; x += step) if (isTissue(px[y * cols + x])) colHits[x] += 1;
  const tissueCols = [...colHits.keys()].filter((x) => colHits[x] > 0.03 * (rows / step));
  if (!tissueCols.length) return null;
  const [x0, x1] = [tissueCols[0], tissueCols[tissueCols.length - 1]];
  const rowHits = new Uint32Array(rows);
  for (let y = 0; y < rows; y += step) for (let x = x0; x <= x1; x += step) if (isTissue(px[y * cols + x])) rowHits[y] += 1;
  const tissueRows = [...rowHits.keys()].filter((y) => rowHits[y] > 0.03 * ((x1 - x0) / step));
  if (!tissueRows.length) return null;
  return { x0, x1, y0: tissueRows[0], y1: tissueRows[tissueRows.length - 1], cols, rows };
}

// moves the camera so a point of the image lands on a point of the pane
function place(vp, imagePoint, canvasPoint) {
  const at = vp.worldToCanvas(csUtils.imageToWorldCoords(vp.getCurrentImageId(), imagePoint));
  const middle = [vp.element.clientWidth / 2, vp.element.clientHeight / 2];
  const from = vp.canvasToWorld(middle);
  const to = vp.canvasToWorld([middle[0] - (canvasPoint[0] - at[0]), middle[1] - (canvasPoint[1] - at[1])]);
  const { focalPoint, position } = vp.getCamera();
  vp.setCamera({ focalPoint: focalPoint.map((v, a) => v + to[a] - from[a]), position: position.map((v, a) => v + to[a] - from[a]) });
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// right and left are compared side by side, so each view pair (CC with CC, MLO with MLO) shares one physical scale:
// the smallest at which each breast, measured from its chest wall, fits its pane, never smaller than the whole image
function pairScale(shown, view) {
  const need = shown.filter((p) => p.edge != null && p.tissue && p.title.endsWith(view)).map((p) => {
    const id = p.vp.getCurrentImageId();
    const w = (x, y) => csUtils.imageToWorldCoords(id, [x, y]);
    const t = p.tissue;
    const wall = p.edge === 1 ? t.cols : 0;
    const width = dist(w(wall, t.y0), w(p.edge === 1 ? t.x0 : t.x1, t.y0));
    const height = dist(w(t.x0, t.y0), w(t.x0, t.y1));
    const aspect = p.vp.element.clientWidth / p.vp.element.clientHeight;
    return Math.min((Math.max(height, width / aspect) * 1.06) / 2, p.wholeScale);
  });
  return need.length ? Math.max(...need) : null;
}

function fitPane(p, scale) {
  if (Math.round(p.vp.getViewPresentation().rotation ?? 0) % 360) p.vp.setRotation(0);
  p.vp.resetCamera();
  p.wholeScale = p.vp.getCamera().parallelScale;
  if (p.edge != null) {
    const t = p.tissue;
    if (scale && t) p.vp.setCamera({ parallelScale: scale });
    // chest walls meet in the middle of the screen: a right breast's image edge on the pane's right, a left breast's on its left
    const row = t ? (t.y0 + t.y1) / 2 : p.vp.getImageData().dimensions[1] / 2;
    const wall = p.edge === 1 ? (t?.cols ?? p.vp.getImageData().dimensions[0]) : 0;
    place(p.vp, [wall, row], [p.edge === 1 ? p.vp.element.clientWidth : 0, p.vp.element.clientHeight / 2]);
  }
  p.fitScale = p.vp.getCamera().parallelScale;
}

function fitShown(ids) {
  const shown = panes.filter((p) => p.vp && visible(p.id));
  // a first plain fit gives every pane its whole-image scale, which caps the pair scale
  shown.forEach((p) => fitPane(p, null));
  const scales = { CC: pairScale(shown, 'CC'), MLO: pairScale(shown, 'MLO') };
  shown.filter((p) => !ids || ids.includes(p.id)).forEach((p) => fitPane(p, scales[p.title.split(' ').pop()] ?? null));
  return shown;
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
    if (p.edge != null) p.tissue = tissueBox(p);
    p.slider = bindSlider(p.id, () => [p.vp.getCurrentImageIdIndex(), p.vp.getImageIds().length], (i) => p.vp.setImageIdIndex(i));
    p.vp.element.addEventListener(Enums.Events.IMAGE_RENDERED, () => overlay(p));
    p.vp.render();
  }));
  fitShown();
  state.engine.renderViewports(shown.map((p) => p.id));
  setupTools();
  state.fit = fitFlat;
}

export function fitFlat() {
  if (!state.engine) return;
  state.engine.resize(true, false);
  // the new canvas size takes effect on the next draw; fitting before it would place images by the old size
  requestAnimationFrame(() => state.engine.renderViewports(fitShown().map((p) => p.id)));
}

export function resetFlat(ids) {
  state.engine.renderViewports(fitShown(ids).map((p) => p.id));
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
