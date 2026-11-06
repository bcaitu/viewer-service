import { Enums, state } from './engine.js';
import { measure } from './measure.js';

const NS = 'http://www.w3.org/2000/svg';
const a = { source: null, m: null, timer: null };

// the long and short axis of the selected lesion, drawn on the axial slice they are measured on
export function trackAxes(source) {
  a.source = source;
  recompute();
}

function recompute() {
  const voxels = a.source?.();
  a.m = voxels?.length ? measure(voxels) : null;
  draw();
}

const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

function line(svg, vp, [p, q], cls, text) {
  const [x1, y1] = vp.worldToCanvas(p);
  const [x2, y2] = vp.worldToCanvas(q);
  const l = document.createElementNS(NS, 'line');
  Object.entries({ x1, y1, x2, y2, class: cls }).forEach(([k, v]) => l.setAttribute(k, v));
  const t = document.createElementNS(NS, 'text');
  const [tx, ty] = x2 >= x1 ? [x2 + 6, y2] : [x1 + 6, y1];
  Object.entries({ x: tx, y: ty + 4, class: cls }).forEach(([k, v]) => t.setAttribute(k, v));
  t.textContent = text;
  svg.append(l, t);
}

function draw() {
  const vp = state.engine?.getViewport('AXIAL');
  const host = document.querySelector('#vp-AXIAL .vcanvas');
  if (!vp || !host) return;
  let svg = host.querySelector('svg.axes');
  if (!svg) {
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'axes');
    host.append(svg);
    host.addEventListener(Enums.Events.IMAGE_RENDERED, draw);
  }
  svg.replaceChildren();
  if (!a.m || document.body.classList.contains('no-text')) return;
  const { focalPoint, viewPlaneNormal } = vp.getCamera();
  const p = a.m.long_axis_lps[0];
  // only on the measured slice: on any other slice the lines would point at tissue that is not there
  if (Math.abs(dot(p.map((x, i) => x - focalPoint[i]), viewPlaneNormal)) > 0.6) return;
  line(svg, vp, a.m.long_axis_lps, 'long', `long ${Math.round(a.m.long_axis_mm)} mm`);
  line(svg, vp, a.m.short_axis_lps, 'short', `short ${Math.round(a.m.short_axis_mm)} mm`);
}

document.addEventListener('omni-labelmap', () => {
  clearTimeout(a.timer);
  a.timer = setTimeout(recompute, 250);
});
