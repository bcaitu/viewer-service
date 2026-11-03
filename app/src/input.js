import { activateTool, setPressed, setTool, state } from './engine.js';
import { animate, zoomNow, zoomTarget } from './camera.js';
import { paneOf, toggleMaximize, visible } from './panes.js';
import { toggleLayoutMenu } from './layout.js';

const button = (action) => document.querySelector(`button[data-action="${action}"]`);
const TOOL_KEYS = { w: 'WindowLevel', p: 'Pan', z: 'Zoom', m: 'Magnify', x: 'Crosshairs', l: 'Length', g: 'Angle' };
const ANSWER_KEYS = { a: 'accept', c: 'correct', r: 'reject', u: 'uncertain' };
let cfg = null;

const vpOf = (id) => (id && id !== 'VR3D' ? state.engine?.getViewport(id) : null);
const anyVp = (id) => (id ? state.engine?.getViewport(id) : null);
const allIds = () => state.engine.getViewports().map((v) => v.id).filter((id) => id !== 'VR3D' && visible(id));
const delta = (e) => { const d = e.deltaY || e.deltaX; return e.deltaMode === 1 ? d * 16 : d; };

// keys act on the pane under the mouse, toolbar buttons on the pane last clicked; with neither, on every pane
function targets(fromKeyboard) {
  const id = (fromKeyboard && state.hovered) || state.active;
  return vpOf(id) ? [id] : allIds();
}

function each(ids, fn) {
  ids.map(vpOf).filter(Boolean).forEach((vp) => { fn(vp); vp.render(); });
}

function voi(ids, fn) {
  // the CT and MRI planes share one window, as on a reading workstation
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

// invert and flip stay pressed while the pane in hand shows them, so a second click visibly undoes them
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
  text: (_, b) => setPressed(b, !document.body.classList.toggle('no-text')),
  '3d': (_, b) => cfg.toggle3d().then((on) => setPressed(b, on)),
  help: () => document.getElementById('help').showModal(),
  layout: () => toggleLayoutMenu(),
  fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()),
};

function zoomKey(key) {
  const id = state.hovered || state.active;
  const ids = anyVp(id) ? [id] : allIds();
  if (key === '0') { cfg.fit(ids); setTimeout(refreshView, 50); return; }
  const factor = key === '-' || key === '_' ? 0.8 : 1.25;
  ids.map(anyVp).filter(Boolean).forEach((vp) => animate(vp, zoomTarget(vp, factor)));
}

function onKey(e) {
  if (e.target.closest?.('input, textarea, select') || document.querySelector('dialog[open]')) return;
  const k = e.key;
  if (e.ctrlKey || e.metaKey) {
    // the image zooms instead of the browser page
    if (['+', '=', '-', '_', '0'].includes(k)) { e.preventDefault(); zoomKey(k); }
    return;
  }
  if (e.altKey) return;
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
    0: () => ACTIONS.fit(), t: () => button('text').click(), 3: () => cfg.volume && button('3d').click(),
    s: () => button('side').click(), v: () => toggleLayoutMenu(),
    '?': () => ACTIONS.help(),
    escape: () => {
      // one thing at a time: the open menu, a drawing in progress, an enlarged pane, and last the tool itself
      const max = document.querySelector('#grid .vp.max');
      if (!document.getElementById('layouts').hidden) toggleLayoutMenu(false);
      else if (cfg.escape?.()) return;
      else if (max) toggleMaximize(paneOf(max));
      else setTool('Pointer');
    },
  }[lower];
  if (key) { e.preventDefault(); key(); }
}

function onWheel(e) {
  const id = paneOf(e.target);
  const vp = anyVp(id);
  if (!vp) return;
  const d = delta(e);
  const single = vp.type === 'stack' && vp.getImageIds().length < 2;
  // the 3D view has no slices, so its wheel always zooms
  if (vp.type === 'volume3d' || e.ctrlKey || e.metaKey || (single && !e.shiftKey && !e.altKey)) {
    const r = vp.element.getBoundingClientRect();
    zoomNow(vp, Math.exp(-d * 0.0015), [e.clientX - r.left, e.clientY - r.top]);
  } else if (e.shiftKey) {
    voi([id], (w, c) => [Math.max(1, w * Math.exp(d * 0.0015)), c]);
  } else if (e.altKey) {
    voi([id], (w, c) => [w, c + d * w * 0.0008]);
  } else {
    return;
  }
  // stopped on the way down, so the engine's own wheel tool never sees it
  e.preventDefault();
  e.stopPropagation();
}

export function wireInput(config) {
  cfg = config;
  document.querySelectorAll('button[data-tool]').forEach((b) => b.addEventListener('click', () => activateTool(b.dataset.tool)));
  document.querySelectorAll('button[data-action]').forEach((b) => b.addEventListener('click', () => ACTIONS[b.dataset.action]?.(targets(false), b)));
  document.addEventListener('keydown', onKey);
  document.addEventListener('omni-active', refreshView);
  document.getElementById('grid').addEventListener('wheel', onWheel, { capture: true, passive: false });
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => state.fit?.(), 120); });
}
