import { Enums, state } from './engine.js';
import { MPR } from './volume.js';

const NS = 'http://www.w3.org/2000/svg';
const MIN_MM = 2;
const NEW_HALF_DEPTH_MM = 5;
let boxes = [];
let changed = () => {};
let drawing = null;

const dominant = (v) => v.map(Math.abs).reduce((best, x, a, all) => (x > all[best] ? a : best), 0);

function axes(vp) {
  const a = dominant(vp.getCamera().viewPlaneNormal);
  return [a, [0, 1, 2].filter((x) => x !== a)];
}

function node(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
  return n;
}

function worldAt(vp, ev) {
  const r = vp.getCanvas().getBoundingClientRect();
  return vp.canvasToWorld([ev.clientX - r.left, ev.clientY - r.top]);
}

function follow(onMove, onDone) {
  const move = (ev) => onMove(ev);
  const up = (ev) => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    onDone(ev);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function grab(ev, id, item, what) {
  // the viewport listens for mousedown itself, so the event must stop here or W/L runs too
  ev.preventDefault();
  ev.stopPropagation();
  const vp = state.engine.getViewport(id);
  const [, [u, v]] = axes(vp);
  const start = worldAt(vp, ev);
  const orig = { lo: [...item.box.lo], hi: [...item.box.hi] };
  follow((e) => {
    const w = worldAt(vp, e);
    if (what === 'move') {
      [u, v].forEach((x) => {
        item.box.lo[x] = orig.lo[x] + w[x] - start[x];
        item.box.hi[x] = orig.hi[x] + w[x] - start[x];
      });
    } else if (what.side === 'lo') {
      item.box.lo[what.axis] = Math.min(w[what.axis], item.box.hi[what.axis] - MIN_MM);
    } else {
      item.box.hi[what.axis] = Math.max(w[what.axis], item.box.lo[what.axis] + MIN_MM);
    }
    redrawBoxes();
  }, () => changed(item));
}

function startDrawing(ev, id) {
  ev.preventDefault();
  ev.stopPropagation();
  const vp = state.engine.getViewport(id);
  const [a, [u, v]] = axes(vp);
  const start = worldAt(vp, ev);
  const slice = vp.getCamera().focalPoint[a];
  const item = { id: 'new', kind: 'reader', editing: true, box: { lo: [0, 0, 0], hi: [0, 0, 0] } };
  // a box drawn on one plane starts 10 mm deep; the other planes adjust its depth
  item.box.lo[a] = slice - NEW_HALF_DEPTH_MM;
  item.box.hi[a] = slice + NEW_HALF_DEPTH_MM;
  const span = (w) => [u, v].forEach((x) => {
    item.box.lo[x] = Math.min(start[x], w[x]);
    item.box.hi[x] = Math.max(start[x], w[x]);
  });
  span(start);
  boxes = [...boxes, item];
  follow((e) => { span(worldAt(vp, e)); redrawBoxes(); }, () => {
    boxes = boxes.filter((b) => b !== item);
    const big = [u, v].every((x) => item.box.hi[x] - item.box.lo[x] >= MIN_MM);
    finishDrawing(big ? item.box : null);
  });
}

function finishDrawing(box) {
  document.body.classList.remove('drawing');
  const done = drawing;
  drawing = null;
  redrawBoxes();
  done?.(box);
}

function layer(id) {
  const host = document.querySelector(`#vp-${id} .vcanvas`);
  let svg = host.querySelector('svg.boxes');
  if (!svg) {
    svg = node('svg', { class: 'boxes' });
    svg.addEventListener('mousedown', (ev) => { if (drawing) startDrawing(ev, id); });
    host.appendChild(svg);
    host.addEventListener(Enums.Events.IMAGE_RENDERED, () => draw(id));
  }
  return svg;
}

function draw(id) {
  const vp = state.engine?.getViewport(id);
  if (!vp) return;
  const svg = layer(id);
  svg.replaceChildren();
  const [a, [u, v]] = axes(vp);
  const slice = vp.getCamera().focalPoint[a];
  boxes.filter((b) => b.visible !== false).forEach((b) => {
    const at = (pu, pv) => { const w = [0, 0, 0]; w[a] = slice; w[u] = pu; w[v] = pv; return vp.worldToCanvas(w); };
    const p = [at(b.box.lo[u], b.box.lo[v]), at(b.box.hi[u], b.box.lo[v]), at(b.box.hi[u], b.box.hi[v]), at(b.box.lo[u], b.box.hi[v])];
    const inside = slice >= b.box.lo[a] && slice <= b.box.hi[a];
    // a finding is marked only on the slices it occupies; while being corrected it stays visible to show its extent
    if (!inside && !b.editing) return;
    const shape = node('polygon', {
      points: p.map((q) => q.join(',')).join(' '),
      class: `box ${b.kind} ${b.status ?? ''} ${inside ? 'in' : 'out'} ${b.editing ? 'editing' : ''}`,
    });
    svg.append(shape);
    const top = p.reduce((m, q) => (q[1] < m[1] || (q[1] === m[1] && q[0] < m[0]) ? q : m));
    const tag = node('text', { x: top[0], y: top[1] - 4, class: `tag ${b.kind}` });
    tag.textContent = b.id;
    svg.append(tag);
    if (!b.editing) return;
    shape.addEventListener('mousedown', (ev) => grab(ev, id, b, 'move'));
    [[0, 1, v, 'lo'], [1, 2, u, 'hi'], [2, 3, v, 'hi'], [3, 0, u, 'lo']].forEach(([i, j, axis, side]) => {
      const flat = Math.abs(p[j][0] - p[i][0]) > Math.abs(p[j][1] - p[i][1]);
      const cursor = flat ? 'ns-resize' : 'ew-resize';
      const edge = node('line', { x1: p[i][0], y1: p[i][1], x2: p[j][0], y2: p[j][1], class: 'edge', style: `cursor:${cursor}` });
      const knob = node('circle', { cx: (p[i][0] + p[j][0]) / 2, cy: (p[i][1] + p[j][1]) / 2, r: 5, class: 'knob', style: `cursor:${cursor}` });
      [edge, knob].forEach((n) => { n.addEventListener('mousedown', (ev) => grab(ev, id, b, { axis, side })); svg.append(n); });
    });
  });
}

export function redrawBoxes() {
  MPR.forEach(draw);
}

export function setBoxes(list, onChange) {
  boxes = list;
  changed = onChange;
  redrawBoxes();
}

export function drawNewBox() {
  if (drawing) finishDrawing(null);
  document.body.classList.add('drawing');
  return new Promise((resolve) => { drawing = resolve; });
}

export function cancelDrawing() {
  if (drawing) finishDrawing(null);
}

export const toFlat = (b) => [...b.lo, ...b.hi].map((x) => Math.round(x * 100) / 100);
export const fromFlat = (f) => ({ lo: f.slice(0, 3), hi: f.slice(3, 6) });
