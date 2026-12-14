import { activateTool, setPressed, setTool, state } from '../core/engine.js';
import { animate, limitZoom, zoomNow, zoomTarget } from './camera.js';
import { paneOf, toggleMaximize, visible } from './panes.js';
import { toggleLayoutMenu } from './layout.js';
import { deleteMeasure, measureHistory, redoMeasure, undoMeasure, wireMeasures } from './measures.js';

const button = (action) => document.querySelector(`button[data-action="${action}"]`);
const TOOL_KEYS = { w: 'WindowLevel', p: 'Pan', z: 'Zoom', m: 'Magnify', x: 'Crosshairs', l: 'Length', g: 'Angle' };
const ANSWER_KEYS = { a: 'accept', c: 'correct', r: 'reject', u: 'uncertain' };
let cfg = null;

const vpOf = (id) => (id && id !== 'VR3D' ? state.engine?.getViewport(id) : null);
const anyVp = (id) => (id ? state.engine?.getViewport(id) : null);
const allIds = () => (state.engine?.getViewports() ?? []).map((v) => v.id).filter((id) => id !== 'VR3D' && visible(id));
const delta = (e) => { const d = e.deltaY || e.deltaX; return e.deltaMode === 1 ? d * 16 : d; };

function targets(fromKeyboard) {
  const id = (fromKeyboard && state.hovered) || state.active;
  return vpOf(id) ? [id] : allIds();
}

function each(ids, fn) {
  ids.map(vpOf).filter(Boolean).forEach((vp) => { fn(vp); vp.render(); });
}

function voi(ids, fn) {
  each(cfg.volume ? cfg.planes : ids, (vp) => {
    const r = vp.getProperties().voiRange;
    if (!r) return;
    const [w, c] = fn(r.upper - r.lower, (r.upper + r.lower) / 2);
    vp.setProperties({ voiRange: { lower: c - w / 2, upper: c + w / 2 } });
  });
}

function scroll(ids, step) {
  each(ids, (vp) => {
    if (vp.type === 'stack') {
      const n = vp.getImageIds().length;
      const to = step === 'first' ? 0 : step === 'last' ? n - 1 : vp.getCurrentImageIdIndex() + step;
      vp.setImageIdIndex(Math.max(0, Math.min(n - 1, to)));
    } else {
      const at = vp.getSliceIndex();
      const to = step === 'first' ? 0 : step === 'last' ? vp.getNumberOfSlices() - 1 : at + step;
      if (to !== at) vp.scroll(to - at);
    }
  });
}

export function refreshView() {
  const vps = targets(false).map(vpOf).filter(Boolean);
  if (!vps.length) return;
  setPressed(button('invert'), vps.every((vp) => vp.getProperties().invert));
  setPressed(button('flip'), vps.every((vp) => vp.getCamera().flipHorizontal));
}

const ACTIONS = {
  invert: (ids) => { each(ids, (vp) => vp.setProperties({ invert: !vp.getProperties().invert })); refreshView(); },
  flip: (ids) => { each(ids, (vp) => vp.flip({ flipHorizontal: true })); refreshView(); },
  rotate: (ids) => each(ids, (vp) => vp.setRotation((((vp.getViewPresentation().rotation ?? 0) + 90) % 360))),
  fit: () => { cfg.fit(); setTimeout(refreshView, 50); },
  ai: () => cfg.marks(),
  side: (_, b) => {
    setPressed(b, !document.body.classList.toggle('no-side'));
    setTimeout(() => state.fit?.(), 220);
  },
  panel: (_, b) => {
    setPressed(b, !document.body.classList.toggle('no-panel'));
    setTimeout(() => state.fit?.(), 220);
  },
  scanonly: (_, b) => {
    const on = !document.body.classList.contains('scan-only');
    document.body.classList.toggle('scan-only', on);
    setPressed(b, on);
    cfg.scanOnly(on);
    setTimeout(() => state.fit?.(), 220);
  },
  text: (_, b) => setPressed(b, !document.body.classList.toggle('no-text')),
  '3d': (_, b) => cfg.toggle3d().then((on) => setPressed(b, on)),
  help: () => document.getElementById('help').showModal(),
  layout: () => toggleLayoutMenu(),
  fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()),
  'measure-undo': () => undoMeasure(),
  'measure-redo': () => redoMeasure(),
  'measure-delete': () => deleteMeasure(),
};

function refreshMeasures() {
  const h = measureHistory();
  button('measure-undo').disabled = !h.undo;
  button('measure-redo').disabled = !h.redo;
}

function zoomKey(key) {
  const id = state.hovered || state.active;
  const ids = anyVp(id) ? [id] : allIds();
  if (key === '0') { cfg.fit(ids); setTimeout(refreshView, 50); return; }
  const factor = key === '-' || key === '_' ? 0.87 : 1.15;
  if (cfg.zoom) { cfg.zoom(factor); return; }
  ids.map(anyVp).filter(Boolean).forEach((vp) => animate(vp, zoomTarget(vp, limitZoom(vp, factor))));
}

function onKey(e) {
  if (e.target.closest?.('input:not([type=range]):not([type=checkbox]), textarea, select') || document.querySelector('dialog[open]')) return;
  if (cfg.segKey?.(e)) { e.preventDefault(); return; }
  const k = e.key;
  if (e.ctrlKey || e.metaKey) {
    const lowerKey = k.toLowerCase();
    if (lowerKey === 'z' || lowerKey === 'y') { e.preventDefault(); (lowerKey === 'y' || e.shiftKey ? redoMeasure : undoMeasure)(); return; }
    if (['+', '=', '-', '_', '0'].includes(k)) { e.preventDefault(); zoomKey(k); }
    return;
  }
  if (e.altKey) return;
  if (e.code === 'Digit3' && e.shiftKey) { if (cfg.volume) button('3d').click(); return; }
  if (/^[1-9]$/.test(k) && cfg.window) { e.preventDefault(); cfg.window(Number(k)); return; }
  const lower = k.toLowerCase();
  if (TOOL_KEYS[lower]) { activateTool(TOOL_KEYS[lower]); return; }
  if (ANSWER_KEYS[lower] && !e.shiftKey) { e.preventDefault(); cfg.answer(ANSWER_KEYS[lower]); return; }
  const key = {
    n: () => cfg.step(e.shiftKey ? -1 : 1), arrowright: () => cfg.step(1), arrowleft: () => cfg.step(-1),
    arrowup: () => scroll(targets(true), -1), arrowdown: () => scroll(targets(true), 1),
    pageup: () => scroll(targets(true), -10), pagedown: () => scroll(targets(true), 10),
    home: () => scroll(targets(true), 'first'), end: () => scroll(targets(true), 'last'),
    ' ': () => { const id = state.hovered || state.active; if (id) toggleMaximize(id); },
    i: () => ACTIONS.invert(targets(true)), f: () => ACTIONS.flip(targets(true)), r: () => ACTIONS.rotate(targets(true)),
    h: () => button('ai').click(),
    0: () => ACTIONS.fit(), t: () => button('text').click(), 3: () => cfg.volume && !cfg.window && button('3d').click(),
    s: () => button(e.shiftKey ? 'scanonly' : 'side').click(), d: () => button('panel').click(), v: () => toggleLayoutMenu(),
    '?': () => ACTIONS.help(),
    delete: () => deleteMeasure(), backspace: () => deleteMeasure(),
    escape: () => {
      const max = document.querySelector('#grid .vp.max');
      if (!document.getElementById('layouts').hidden) toggleLayoutMenu(false);
      else if (cfg.escape?.()) return;
      else if (document.body.classList.contains('scan-only')) button('scanonly').click();
      else if (max) toggleMaximize(paneOf(max));
      else setTool('Pointer');
    },
  }[lower];
  if (key) { e.preventDefault(); key(); }
}

export function isTrackpad(e) {
  if (e.deltaMode !== 0) return false;
  if (e.wheelDeltaY) return e.deltaX !== 0 || Math.abs(e.wheelDeltaY) % 120 !== 0 || e.wheelDeltaY === -3 * e.deltaY;
  return e.deltaX !== 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 40;
}

function pan(vp, dx, dy) {
  const middle = [vp.element.clientWidth / 2, vp.element.clientHeight / 2];
  const a = vp.canvasToWorld(middle);
  const b = vp.canvasToWorld([middle[0] + dx, middle[1] + dy]);
  const { focalPoint, position } = vp.getCamera();
  vp.setCamera({ focalPoint: focalPoint.map((v, i) => v + b[i] - a[i]), position: position.map((v, i) => v + b[i] - a[i]) });
  vp.render();
}

const swipe = { id: null, sum: 0 };
const SWIPE_PX_PER_SLICE = 40;

function onWheel(e) {
  const id = paneOf(e.target);
  const vp = anyVp(id);
  if (!vp) return;
  if (cfg.segWheel?.(e)) { e.preventDefault(); e.stopPropagation(); return; }
  const pad = isTrackpad(e);
  const d = delta(e);
  const stacked = vp.type === 'orthographic' || (vp.type === 'stack' && vp.getImageIds().length > 1);
  const r = vp.element.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) {
    zoomNow(vp, Math.exp(-d * (pad ? 0.006 : 0.0012)), [e.clientX - r.left, e.clientY - r.top]);
  } else if (pad && !e.shiftKey && !e.altKey) {
    if (stacked && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      if (swipe.id !== id) Object.assign(swipe, { id, sum: 0 });
      swipe.sum += e.deltaY;
      if (Math.abs(swipe.sum) >= SWIPE_PX_PER_SLICE) { scroll([id], Math.sign(swipe.sum)); swipe.sum = 0; }
    } else {
      pan(vp, e.deltaX, e.deltaY);
    }
  } else if (vp.type === 'volume3d' || (!stacked && !e.shiftKey && !e.altKey)) {
    zoomNow(vp, Math.exp(-d * 0.0012), [e.clientX - r.left, e.clientY - r.top]);
  } else if (e.shiftKey) {
    voi([id], (w, c) => [Math.max(1, w * Math.exp(d * 0.0015)), c]);
  } else if (e.altKey) {
    voi([id], (w, c) => [w, c + d * w * 0.0008]);
  } else {
    if (d) scroll([id], Math.sign(d));
  }
  e.preventDefault();
  e.stopPropagation();
}

export function wireInput(config) {
  cfg = config;
  wireMeasures(refreshMeasures);
  document.querySelectorAll('button[data-tool]').forEach((b) => b.addEventListener('click', () => activateTool(b.dataset.tool)));
  document.querySelectorAll('button[data-action]').forEach((b) => b.addEventListener('click', () => ACTIONS[b.dataset.action]?.(targets(false), b)));
  document.addEventListener('keydown', onKey);
  document.addEventListener('omni-active', refreshView);
  document.getElementById('grid').addEventListener('wheel', onWheel, { capture: true, passive: false });
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => state.fit?.(), 120); });
}
