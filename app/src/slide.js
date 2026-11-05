import { UserError, setTool, state } from './engine.js';
import { corner, headText, makePane, setActive, visible } from './panes.js';
import { isTrackpad } from './input.js';
import { drawMarks, markDown, marksBusy, onMarkDrawn, onMarkEdited, setAddingMarks, setMarks } from './slidemarks.js';
import { drawLevel, fetchBitmap, levelFor, request, slideUrl } from './slidetiles.js';

// whole-slide images on a plain canvas: level-0 pixels to screen through a centre (cx, cy) and a scale
const views = [];
let frame = 0;
const MAX_SCALE = 4;
const MAGNIFICATIONS = [1.25, 2.5, 5, 10, 20, 40];
const BAR_UM = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

export const slideOf = (sop) => views.find((v) => v.s.sop_instance_uid === sop)?.s ?? null;

// Aperio writes the scan date as MM/DD/YY
export function scanDate(s) {
  const d = /^(\d\d)\/(\d\d)\/(\d\d)$/.exec(s?.scanned ?? '');
  return d ? `${d[2]}.${d[1]}.20${d[3]}` : s?.scanned ?? null;
}

export function redraw() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const wanted = [];
    views.forEach((v) => { if (visible(v.id)) draw(v, wanted); });
    request(wanted, redraw);
  });
}

const size = (v) => [v.canvas.clientWidth, v.canvas.clientHeight];
const clampScale = (v, k) => Math.min(MAX_SCALE, Math.max(v.fitScale * 0.5, k));

function fit(v) {
  const [w, h] = size(v);
  v.scale = v.fitScale = Math.min(w / v.s.width, h / v.s.height) * 0.96;
  [v.cx, v.cy] = [v.s.width / 2, v.s.height / 2];
  v.fitted = true;
}

function draw(v, wanted) {
  const { canvas, ctx, s } = v;
  const [w, h] = size(v);
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  if (!v.fitted) fit(v);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const [ox, oy] = v.toScreen(0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(ox, oy, s.width * v.scale, s.height * v.scale);
  ctx.imageSmoothingQuality = 'high';
  if (v.overview) ctx.drawImage(v.overview, ox, oy, s.width * v.scale, s.height * v.scale);
  // coarser levels already in memory fill in while the sharper tiles arrive
  const target = levelFor(s, v.scale * dpr);
  for (let k = s.levels.length - 1; k >= target; k -= 1) drawLevel(v, k, w, h, k === target ? wanted : null);
  drawMarks(v, ctx);
  canvas.style.cursor = marksBusy() || state.tool === 'Length' ? 'crosshair' : state.tool === 'Zoom' ? 'zoom-in' : 'grab';
  overlay(v, w, h);
}

function scaleBar(umPerPx) {
  const um = BAR_UM.filter((n) => n / umPerPx <= 110).pop() ?? 1;
  const bar = document.createElement('span');
  bar.className = 'scale';
  bar.style.width = `${Math.round(um / umPerPx)}px`;
  const line = document.createElement('div');
  line.append(bar, um >= 1000 ? `${um / 1000} mm` : `${um} µm`);
  return line;
}

function overlay(v, w, h) {
  const mag = v.s.magnification ? v.s.magnification * v.scale : null;
  const key = `${mag?.toFixed(2)}|${v.scale.toPrecision(4)}`;
  if (key !== v.shownKey) {
    v.shownKey = key;
    corner(v.id, 'br', [mag ? `${mag < 10 ? mag.toFixed(1) : Math.round(mag)}× on screen` : `Zoom ${v.scale.toPrecision(3)}×`,
      v.s.mpp ? scaleBar(v.s.mpp / v.scale) : 'No physical scale in this slide']);
    v.pane.querySelectorAll('.mags button').forEach((b) => b.classList.toggle('on', mag != null && Math.abs(mag / Number(b.dataset.mag) - 1) < 0.03));
  }
  if (!v.mini || !v.overview) return;
  const { mini } = v;
  const mctx = mini.getContext('2d');
  mctx.drawImage(v.overview, 0, 0, mini.width, mini.height);
  const f = mini.width / v.s.width;
  const [a, b] = v.toImage(0, 0);
  const [c, d] = v.toImage(w, h);
  mctx.strokeStyle = '#e5534b';
  mctx.lineWidth = 2;
  mctx.strokeRect(a * f, b * f, (c - a) * f, (d - b) * f);
}

function animateTo(v, to, ms = 300) {
  const from = { cx: v.cx, cy: v.cy, scale: v.scale };
  const goal = { cx: to.cx ?? v.cx, cy: to.cy ?? v.cy, scale: clampScale(v, to.scale ?? v.scale) };
  const t0 = performance.now();
  cancelAnimationFrame(v.anim);
  const step = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    const e = 1 - (1 - t) ** 3;
    v.scale = Math.exp(Math.log(from.scale) + (Math.log(goal.scale) - Math.log(from.scale)) * e);
    v.cx = from.cx + (goal.cx - from.cx) * e;
    v.cy = from.cy + (goal.cy - from.cy) * e;
    redraw();
    if (t < 1) v.anim = requestAnimationFrame(step);
  };
  v.anim = requestAnimationFrame(step);
}

function zoomAt(v, factor, at) {
  const [w, h] = size(v);
  const [x, y] = at ?? [w / 2, h / 2];
  const [X, Y] = v.toImage(x, y);
  v.scale = clampScale(v, v.scale * factor);
  v.cx = X - (x - w / 2) / v.scale;
  v.cy = Y - (y - h / 2) / v.scale;
  redraw();
}

function panBy(v, dx, dy) {
  v.cx = Math.min(v.s.width, Math.max(0, v.cx - dx / v.scale));
  v.cy = Math.min(v.s.height, Math.max(0, v.cy - dy / v.scale));
  redraw();
}

function onDown(v, e) {
  if (e.button === 0 && markDown(v, e)) { e.preventDefault(); return; }
  if (e.button > 2) return;
  e.preventDefault();
  const zoom = e.button === 2 || (e.button === 0 && state.tool === 'Zoom');
  const r = v.canvas.getBoundingClientRect();
  const anchor = [e.clientX - r.left, e.clientY - r.top];
  let last = [e.clientX, e.clientY];
  v.canvas.classList.add('grabbing');
  const move = (ev) => {
    const [dx, dy] = [ev.clientX - last[0], ev.clientY - last[1]];
    last = [ev.clientX, ev.clientY];
    if (zoom) zoomAt(v, Math.exp(-dy * 0.01), anchor); else panBy(v, dx, dy);
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    v.canvas.classList.remove('grabbing');
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function onWheel(v, e) {
  e.preventDefault();
  e.stopPropagation();
  const r = v.canvas.getBoundingClientRect();
  const at = [e.clientX - r.left, e.clientY - r.top];
  const pad = isTrackpad(e);
  const d = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 16 : 1);
  // a pinch arrives as Ctrl + wheel; two fingers move the slide; a mouse wheel zooms at the cursor
  if (e.ctrlKey || e.metaKey) zoomAt(v, Math.exp(-d * (pad ? 0.01 : 0.0015)), at);
  else if (pad) panBy(v, -e.deltaX, -e.deltaY);
  else zoomAt(v, Math.exp(-d * 0.0015), at);
}

function controls(v) {
  if (v.s.magnification) {
    const box = document.createElement('div');
    box.className = 'mags';
    MAGNIFICATIONS.filter((x) => x <= v.s.magnification).forEach((x) => {
      const b = document.createElement('button');
      Object.assign(b, { type: 'button', textContent: `${x}×`, title: `Show as under a ${x}× objective` });
      b.dataset.mag = x;
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('dblclick', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.stopPropagation(); animateTo(v, { scale: x / v.s.magnification }); });
      box.append(b);
    });
    v.pane.querySelector('.vmax').before(box);
  }
  v.mini = document.createElement('canvas');
  v.mini.className = 'minimap';
  v.mini.hidden = true;
  v.mini.title = 'Whole slide: click to go there';
  const jump = (e) => {
    const r = v.mini.getBoundingClientRect();
    animateTo(v, { cx: ((e.clientX - r.left) / r.width) * v.s.width, cy: ((e.clientY - r.top) / r.height) * v.s.height }, 200);
  };
  v.mini.addEventListener('mousedown', (e) => { e.stopPropagation(); jump(e); });
  v.mini.addEventListener('dblclick', (e) => e.stopPropagation());
  v.pane.querySelector('.vcanvas').append(v.mini);
}

async function loadOverview(v) {
  try {
    v.overview = await fetchBitmap(`${slideUrl(v.s)}/overview?size=1024`);
    const k = Math.min(200 / v.s.width, 130 / v.s.height);
    [v.mini.width, v.mini.height] = [Math.round(v.s.width * k), Math.round(v.s.height * k)];
    v.mini.hidden = false;
    redraw();
  } catch {
    v.mini.hidden = true;
  }
}

function makeView(s, n) {
  const id = `SL${n}`;
  const pane = makePane(id, s.name || `Slide ${n + 1}`);
  const canvas = document.createElement('canvas');
  canvas.className = 'slidecanvas';
  pane.querySelector('.vcanvas').prepend(canvas);
  const v = { id, s, pane, canvas, ctx: canvas.getContext('2d'), cx: 0, cy: 0, scale: 1, fitScale: 1, fitted: false, redraw };
  v.toScreen = (X, Y) => { const [w, h] = size(v); return [w / 2 + (X - v.cx) * v.scale, h / 2 + (Y - v.cy) * v.scale]; };
  v.toImage = (x, y) => { const [w, h] = size(v); return [v.cx + (x - w / 2) / v.scale, v.cy + (y - h / 2) / v.scale]; };
  canvas.addEventListener('mousedown', (e) => onDown(v, e));
  canvas.addEventListener('wheel', (e) => onWheel(v, e), { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  controls(v);
  headText(id, [s.mpp && `${s.mpp.toFixed(4)} µm per pixel`, s.magnification && `${s.magnification}× scan`].filter(Boolean).join(' · '));
  corner(id, 'tl', [scanDate(s) && `Scanned ${scanDate(s)}`]);
  return v;
}

export function slidePresets() {
  const ids = views.map((v) => v.id);
  if (ids.length === 1) return [{ name: 'one', group: 'Slide', label: 'Slide', cols: [1], rows: [1], areas: [ids] }];
  const pick = () => (ids.includes(state.active) ? state.active : ids[0]);
  const cols = 2;
  const rows = Math.ceil(ids.length / cols);
  const areas = [...Array(rows).keys()].map((r) => [0, 1].map((c) => ids[r * cols + c] ?? '.'));
  return [
    { name: 'all', group: 'All slides', label: 'All slides', cols: [1, 1], rows: Array(rows).fill(1), areas },
    { name: 'one', group: 'Single slide', label: 'Selected slide only', make: () => ({ cols: [1], rows: [1], areas: [[pick()]] }) },
  ];
}

const target = () => views.find((v) => v.id === (state.hovered || state.active)) ?? views[0];

const surface = {
  draw: (items, editing) => { setMarks(items, editing); redraw(); },
  show(sop, [x1, y1, x2, y2]) {
    const v = views.find((x) => x.s.sop_instance_uid === sop);
    if (!v) return;
    setActive(v.id);
    const [w, h] = size(v);
    // the finding fills about a third of the pane, never past the scanner's own resolution
    const scale = Math.min(1, w / ((x2 - x1) * 3), h / ((y2 - y1) * 3));
    animateTo(v, { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, scale: Math.max(scale, v.fitScale) });
  },
  adding: (on) => { setAddingMarks(on); redraw(); },
  onEdited: onMarkEdited,
  onDrawn: onMarkDrawn,
  fit: () => { views.forEach((v) => { v.fitted = false; }); redraw(); },
  zoom: (factor) => { const v = target(); if (v) zoomAt(v, factor); },
};

export function openSlides(slides, onPanes) {
  if (!slides.length) throw new UserError('This study has no slide the viewer can open.');
  slides.forEach((s, n) => views.push(makeView(s, n)));
  onPanes?.();
  views.forEach(loadOverview);
  state.fit = redraw;
  state.tools = ['Pan', 'Zoom', 'Length'];
  setTool('Pointer');
  redraw();
  return surface;
}
