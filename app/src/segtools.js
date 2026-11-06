import { Enums, MouseBindings, csTools, setTool, state } from './engine.js';
import { MPR, PAINT } from './volume.js';
import { polygonVoxels } from './segops.js';
import { dab, redrawSoon } from './segbrush.js';
import { EDIT, lm } from './labelmap.js';
import { grid, indexOf, inside, toIjk } from './maskcodec.js';

const NS = 'http://www.w3.org/2000/svg';
// the engine's brush only draws the cursor circle (its size is a radius in millimetres); the strokes are ours
const t = { tool: 'navigate', sphere: false, range: null, radius: 2.5, restore: 'Pointer', ours: false, onStroke: () => {}, onDraw: () => {}, onSlice: () => {}, onOther: () => false };

export const segTool = () => t.tool;
export const brushRadius = () => t.radius;
export const options = () => ({ sphere: t.sphere, range: t.range });

function configure() {
  const tool = state.toolGroup?.getToolInstance(PAINT.brush);
  if (tool) tool.configuration.activeStrategy = 'FILL_INSIDE_CIRCLE';
  csTools.utilities.segmentation.setBrushSizeForToolGroup('tg-mpr', t.radius);
}

function quietly(fn) {
  t.ours = true;
  try { fn(); } finally { t.ours = false; }
}

export function useTool(name) {
  const group = state.toolGroup;
  if (!group) return;
  if (t.tool === 'navigate' && name !== 'navigate') t.restore = state.tool ?? 'Pointer';
  Object.values(PAINT).forEach((p) => group.setToolPassive(p));
  t.tool = name;
  document.body.dataset.segtool = name;
  if (name === 'navigate') { quietly(() => setTool(t.restore)); return; }
  quietly(() => setTool('Pointer'));
  if (name === 'paint' || name === 'erase') {
    configure();
    group.setToolActive(PAINT.brush, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  }
}

export function setRadius(mm) {
  t.radius = mm;
  if (state.toolGroup) csTools.utilities.segmentation.setBrushSizeForToolGroup('tg-mpr', mm);
}

export function setSphere(on) { t.sphere = on; }
export function setRange(range) { t.range = range; }

export function onEdits({ stroke, draw, slice, other }) {
  t.onStroke = stroke;
  t.onDraw = draw;
  t.onSlice = slice;
  t.onOther = other;
}

function voxelAt(e, id) {
  const vp = state.engine.getViewport(id);
  const r = vp.getCanvas().getBoundingClientRect();
  const g = grid();
  const [i, j, k] = toIjk(g, vp.canvasToWorld([e.clientX - r.left, e.clientY - r.top])).map(Math.round);
  return inside(g, i, j, k) ? indexOf(g, i, j, k) : -1;
}

// picking a viewer tool from the main toolbar puts the painting tool down
document.addEventListener('omni-tool', () => { if (!t.ours && t.tool !== 'navigate') { t.tool = 'navigate'; document.body.dataset.segtool = 'navigate'; Object.values(PAINT).forEach((p) => state.toolGroup?.setToolPassive(p)); document.dispatchEvent(new CustomEvent('omni-segtool')); } });

const paneOfEvent = (e) => MPR.find((id) => document.querySelector(`#vp-${id} .vcanvas`)?.contains(e.target));

function outline(id, points) {
  const host = document.querySelector(`#vp-${id} .vcanvas`);
  let svg = host.querySelector('svg.segdraw');
  if (!svg) {
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'segdraw');
    host.append(svg);
  }
  svg.replaceChildren();
  if (!points) return;
  const line = document.createElementNS(NS, 'polygon');
  line.setAttribute('points', points.map((p) => p.join(',')).join(' '));
  line.setAttribute('class', t.tool);
  svg.append(line);
}

function drawStart(e, id) {
  const vp = state.engine.getViewport(id);
  const r = vp.getCanvas().getBoundingClientRect();
  const at = (ev) => [ev.clientX - r.left, ev.clientY - r.top];
  const points = [at(e)];
  const move = (ev) => { points.push(at(ev)); outline(id, points); };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    outline(id, null);
    if (points.length < 3) return;
    const { focalPoint, viewPlaneNormal } = vp.getCamera();
    t.onDraw(polygonVoxels(points.map((p) => vp.canvasToWorld(p)), focalPoint, viewPlaneNormal), t.tool === 'draw');
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function strokeStart(e, id) {
  const vp = state.engine.getViewport(id);
  const r = vp.getCanvas().getBoundingClientRect();
  const world = (ev) => vp.canvasToWorld([ev.clientX - r.left, ev.clientY - r.top]);
  const normal = vp.getCamera().viewPlaneNormal;
  const opts = { radius: t.radius, sphere: t.sphere, range: t.range, erase: t.tool === 'erase' };
  let last = world(e);
  dab(last, normal, opts);
  redrawSoon();
  // dabs close enough together that a fast stroke leaves no gaps
  const move = (ev) => {
    const p = world(ev);
    const steps = Math.max(1, Math.ceil(Math.hypot(...p.map((x, a) => x - last[a])) / Math.max(0.3, opts.radius * 0.5)));
    for (let s = 1; s <= steps; s++) dab(last.map((x, a) => x + ((p[a] - x) * s) / steps), normal, opts);
    last = p;
    redrawSoon();
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    t.onStroke();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

export function wireSegInput() {
  const grid = document.getElementById('grid');
  // before the engine sees it: with a segment tool in hand the left button paints, erases or outlines
  grid.addEventListener('mousedown', (e) => {
    const id = paneOfEvent(e);
    if (!id || e.button !== 0) return;
    // the default is stopped below, so the size field would keep the keyboard and B, E, D would type into it
    if (t.tool !== 'navigate') document.activeElement?.blur?.();
    if (t.tool === 'draw' || t.tool === 'cut') {
      e.preventDefault();
      e.stopPropagation();
      drawStart(e, id);
    } else if (t.tool === 'paint' || t.tool === 'erase') {
      // erasing starts on another lesion's voxel: that lesion is locked, so the editor moves to it instead of doing nothing
      const at = t.tool === 'erase' ? voxelAt(e, id) : -1;
      const value = at >= 0 ? lm.volume.voxelManager.getAtIndex(at) : 0;
      e.preventDefault();
      e.stopPropagation();
      if (value && value !== EDIT && t.onOther(at)) return;
      strokeStart(e, id);
    }
  }, true);
  MPR.forEach((id) => document.querySelector(`#vp-${id} .vcanvas`)?.addEventListener(Enums.Events.VOLUME_NEW_IMAGE, () => t.onSlice()));
}
