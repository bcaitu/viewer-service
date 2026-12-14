import { COLOURS } from '../findings/boxes.js';
import { state } from '../core/engine.js';
import { fetchBitmap, slideUrl } from './slidetiles.js';

const m = { items: [], editing: null, adding: false, local: null, draft: null, ruler: null, edited: () => {}, drawn: () => {} };
export const HEAT_OPACITY = 0.6;
const heat = { opacity: HEAT_OPACITY, layers: new Map() };
export const setHeat = (x) => { heat.opacity = x; };
const GRIP = 7;
const MIN_PX = 4;
const RULER = '#2f81f7';

export function setMarks(items, editing) {
  m.items = items;
  if (m.local && m.local.key !== editing) m.local = null;
  m.editing = editing;
}

export const setAddingMarks = (on) => { m.adding = on; m.draft = null; };
export const onMarkEdited = (fn) => { m.edited = fn; };
export const onMarkDrawn = (fn) => { m.drawn = fn; };
export const marksBusy = () => m.adding;

const colour = (i) => COLOURS[i.source === 'reader' ? 'added' : i.decision ?? 'open'];
const shown = (i) => (m.local?.key === i.key ? m.local.box : i.adjusted_box || i.box);

export function length(um) {
  return um >= 1000 ? `${(um / 1000).toFixed(2)} mm` : `${Math.round(um)} µm`;
}

function label(ctx, text, x, y, fill) {
  if (!text || document.body.classList.contains('no-text')) return;
  ctx.font = '600 12px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 8;
  ctx.fillStyle = 'rgba(8, 10, 13, .78)';
  ctx.fillRect(x, y - 18, w, 17);
  ctx.fillStyle = fill;
  ctx.fillText(text, x + 4, y - 5);
}

function corners(v, b) {
  const [x0, y0] = v.toScreen(b[0], b[1]);
  const [x1, y1] = v.toScreen(b[2], b[3]);
  const pad = (a, c) => (c - a < 8 ? [(a + c) / 2 - 4, (a + c) / 2 + 4] : [a, c]);
  const [l, r] = pad(x0, x1);
  const [t, bt] = pad(y0, y1);
  return [l, t, r, bt];
}

function heatLayer(v, i) {
  const url = `${slideUrl(v.s)}/heatmaps/${encodeURIComponent(i.key)}`;
  const have = heat.layers.get(url);
  if (have === undefined) {
    heat.layers.set(url, null);
    fetchBitmap(url).then((b) => { heat.layers.set(url, b); v.redraw(); }).catch(() => heat.layers.set(url, false));
  }
  return have || null;
}

function drawHeat(v, ctx, i) {
  const layer = heatLayer(v, i);
  if (!layer) return;
  const [x0, y0] = v.toScreen(0, 0);
  const [x1, y1] = v.toScreen(v.s.width, v.s.height);
  ctx.save();
  ctx.globalAlpha = heat.opacity * (i.decision === 'reject' ? 0.35 : 1);
  ctx.drawImage(layer, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
  const [bx, by] = corners(v, i.box);
  label(ctx, i.onImage, bx, by, colour(i));
}

export function drawMarks(v, ctx) {
  const sop = v.s.sop_instance_uid;
  for (const i of m.items) {
    if (i.sop_instance_uid !== sop || (i.visible === false && i.key !== m.editing)) continue;
    if (i.kind === 'heatmap') {
      drawHeat(v, ctx, i);
      continue;
    }
    const [x0, y0, x1, y1] = corners(v, shown(i));
    const editing = i.key === m.editing;
    ctx.save();
    ctx.strokeStyle = colour(i);
    ctx.lineWidth = editing ? 3 : 2;
    ctx.setLineDash(i.decision === 'reject' ? [6, 4] : []);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    label(ctx, i.onImage, x0, y0, colour(i));
    if (editing) {
      ctx.fillStyle = colour(i);
      [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], [x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2]]
        .forEach(([x, y]) => ctx.fillRect(x - 4, y - 4, 8, 8));
    }
    ctx.restore();
  }
  ctx.save();
  if (m.draft?.sop === sop) {
    const [x0, y0, x1, y1] = corners(v, m.draft.box);
    ctx.strokeStyle = COLOURS.added;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  }
  if (m.ruler?.sop === sop && state.tool === 'Length') {
    const [a, b] = [v.toScreen(...m.ruler.a), v.toScreen(...m.ruler.b)];
    const px = Math.hypot(m.ruler.b[0] - m.ruler.a[0], m.ruler.b[1] - m.ruler.a[1]);
    ctx.strokeStyle = RULER;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
    label(ctx, v.s.mpp ? length(px * v.s.mpp) : `${Math.round(px)} px`, b[0] + 6, b[1] + 6, RULER);
  }
  ctx.restore();
}

function grip(v, box, [x, y]) {
  const [x0, y0, x1, y1] = corners(v, box);
  const near = (a, b) => Math.abs(a - b) <= GRIP;
  const inX = x >= x0 - GRIP && x <= x1 + GRIP;
  const inY = y >= y0 - GRIP && y <= y1 + GRIP;
  const g = { l: near(x, x0) && inY, r: near(x, x1) && inY, t: near(y, y0) && inX, b: near(y, y1) && inX };
  if (g.l || g.r || g.t || g.b) return g;
  return x > x0 && x < x1 && y > y0 && y < y1 ? { move: true } : null;
}

function within(v, [a, b, c, d]) {
  const clamp = (x, hi) => Math.min(hi, Math.max(0, x));
  const [x0, x1] = [clamp(Math.min(a, c), v.s.width), clamp(Math.max(a, c), v.s.width)];
  const [y0, y1] = [clamp(Math.min(b, d), v.s.height), clamp(Math.max(b, d), v.s.height)];
  return [x0, y0, Math.max(x1, x0 + 1), Math.max(y1, y0 + 1)];
}

function follow(v, e, onMove, onUp) {
  const at = (ev) => { const r = v.canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  const start = at(e);
  const move = (ev) => { onMove(start, at(ev)); v.redraw(); };
  const up = (ev) => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    onUp(start, at(ev));
    v.redraw();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
  return true;
}

export function markDown(v, e) {
  const sop = v.s.sop_instance_uid;
  const box = (p, q) => within(v, [...v.toImage(...p), ...v.toImage(...q)]);
  if (m.adding) {
    return follow(v, e, (p, q) => { m.draft = { sop, box: box(p, q) }; }, (p, q) => {
      m.draft = null;
      if (Math.abs(q[0] - p[0]) >= MIN_PX && Math.abs(q[1] - p[1]) >= MIN_PX) m.drawn(sop, box(p, q));
    });
  }
  const item = m.items.find((i) => i.key === m.editing && i.sop_instance_uid === sop);
  const r = v.canvas.getBoundingClientRect();
  const g = item && grip(v, shown(item), [e.clientX - r.left, e.clientY - r.top]);
  if (g) {
    const from = [...shown(item)];
    return follow(v, e, (p, q) => {
      const [dx, dy] = [(q[0] - p[0]) / v.scale, (q[1] - p[1]) / v.scale];
      const [a, b, c, d] = from;
      const next = g.move ? [a + dx, b + dy, c + dx, d + dy] : [g.l ? a + dx : a, g.t ? b + dy : b, g.r ? c + dx : c, g.b ? d + dy : d];
      m.local = { key: item.key, box: within(v, next) };
    }, () => { if (m.local?.key === item.key) m.edited(item.key, m.local.box); });
  }
  if (state.tool === 'Length') {
    return follow(v, e, (p, q) => { m.ruler = { sop, a: v.toImage(...p), b: v.toImage(...q) }; }, () => {});
  }
  return false;
}
