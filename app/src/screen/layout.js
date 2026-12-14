import { state } from '../core/engine.js';
import { icon } from '../core/icons.js';

const KEY = 'omni-layout-2';
const GAP = 2;
const MIN = 0.12;
let presets = [];
let current = null;
let onApply = () => {};
let fitQueued = false;
const last = { with3d: null, without3d: null };
const grid = () => document.getElementById('grid');
const store = (fn) => { try { return fn(window.localStorage); } catch { return null; } };
const has3d = (def) => def.areas.flat().includes('VR3D');

function remember() {
  store((s) => s.setItem(`${KEY}:${state.layoutMode}`, JSON.stringify({ name: current.name, cols: current.cols, rows: current.rows })));
}

function fitSoon() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; state.fit?.(); });
}

function template() {
  const g = grid();
  g.style.gridTemplateColumns = current.cols.map((f) => `minmax(0, ${f}fr)`).join(' ');
  g.style.gridTemplateRows = current.rows.map((f) => `minmax(0, ${f}fr)`).join(' ');
}

function edges(fr, total) {
  const sum = fr.reduce((a, b) => a + b, 0);
  const free = total - GAP * (fr.length - 1);
  let at = 0;
  return [0, ...fr.map((f, i) => { at += (free * f) / sum + (i < fr.length - 1 ? GAP : 0); return at; })];
}

function placeBars() {
  const g = grid();
  const xs = edges(current.cols, g.clientWidth);
  const ys = edges(current.rows, g.clientHeight);
  g.querySelectorAll('.split').forEach((b) => {
    const i = Number(b.dataset.i);
    const span = b.dataset.dir === 'col'
      ? current.areas.map((r, k) => (r[i] !== r[i + 1] ? k : -1)).filter((k) => k >= 0)
      : current.areas[i].map((n, k) => (n !== current.areas[i + 1][k] ? k : -1)).filter((k) => k >= 0);
    const [from, to] = [Math.min(...span), Math.max(...span) + 1];
    if (b.dataset.dir === 'col') Object.assign(b.style, { left: `${xs[i + 1] - GAP / 2 - 4}px`, top: `${ys[from]}px`, height: `${ys[to] - ys[from]}px` });
    else Object.assign(b.style, { top: `${ys[i + 1] - GAP / 2 - 4}px`, left: `${xs[from]}px`, width: `${xs[to] - xs[from]}px` });
  });
}

function drag(e, bar) {
  e.preventDefault();
  e.stopPropagation();
  const col = bar.dataset.dir === 'col';
  const i = Number(bar.dataset.i);
  const fr = col ? current.cols : current.rows;
  const rect = grid().getBoundingClientRect();
  const sum = fr.reduce((a, b) => a + b, 0);
  const before = fr.slice(0, i).reduce((a, b) => a + b, 0);
  const pair = fr[i] + fr[i + 1];
  bar.classList.add('drag');
  document.body.classList.add(col ? 'resizing-col' : 'resizing-row');
  const move = (ev) => {
    const pos = ((col ? ev.clientX - rect.left : ev.clientY - rect.top) / (col ? rect.width : rect.height)) * sum;
    fr[i] = Math.min(pair * (1 - MIN), Math.max(pair * MIN, pos - before));
    fr[i + 1] = pair - fr[i];
    template();
    placeBars();
    fitSoon();
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    bar.classList.remove('drag');
    document.body.classList.remove('resizing-col', 'resizing-row');
    remember();
    fitSoon();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function bars() {
  const g = grid();
  g.querySelectorAll('.split').forEach((b) => b.remove());
  const add = (dir, i) => {
    const b = document.createElement('div');
    b.className = `split ${dir}`;
    Object.assign(b.dataset, { dir, i });
    b.title = 'Drag to resize · double-click to make equal';
    b.addEventListener('mousedown', (e) => drag(e, b));
    b.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const fr = dir === 'col' ? current.cols : current.rows;
      fr[i] = fr[i + 1] = (fr[i] + fr[i + 1]) / 2;
      template();
      placeBars();
      remember();
      fitSoon();
    });
    g.append(b);
  };
  current.cols.slice(1).forEach((_, i) => { if (current.areas.some((r) => r[i] !== r[i + 1])) add('col', i); });
  current.rows.slice(1).forEach((_, i) => { if (current.areas[i].some((n, k) => n !== current.areas[i + 1][k])) add('row', i); });
}

function use(preset, sizes) {
  const def = preset.make ? preset.make() : preset;
  const keep = (a, b) => (a?.length === b.length ? [...a] : [...b]);
  current = { ...preset, ...def, cols: keep(sizes?.cols, def.cols), rows: keep(sizes?.rows, def.rows) };
  last[has3d(current) ? 'with3d' : 'without3d'] = preset.name;
  const g = grid();
  g.classList.remove('maximized');
  const shown = new Set(current.areas.flat());
  g.querySelectorAll('.vp').forEach((p) => {
    const id = p.id.slice(3);
    p.classList.remove('max');
    p.hidden = !shown.has(id);
    p.style.gridArea = id;
  });
  g.style.gridTemplateAreas = current.areas.map((r) => `"${r.join(' ')}"`).join(' ');
  template();
  bars();
  requestAnimationFrame(() => requestAnimationFrame(() => { placeBars(); state.fit?.(); }));
  remember();
  document.querySelectorAll('#layouts .lay').forEach((b) => b.classList.toggle('on', b.dataset.name === current.name));
  const name = document.getElementById('layout-name');
  if (name) name.textContent = current.label;
  onApply(current);
}

const shots = new Map();
const TAG = { AXIAL: 'A', CORONAL: 'C', SAGITTAL: 'S', VR3D: '3D' };

function snapshots() {
  (state.engine?.getViewports() ?? []).forEach((vp) => {
    const c = vp.getCanvas?.();
    if (!c?.width || !c.height || vp.element.closest('.vp')?.hidden) return;
    const k = Math.min(1, 220 / c.width);
    const t = Object.assign(document.createElement('canvas'), { width: Math.round(c.width * k), height: Math.round(c.height * k) });
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    shots.set(vp.id, t.toDataURL('image/jpeg', 0.8));
  });
}

function preview(def) {
  const box = document.createElement('div');
  box.className = 'lmini';
  box.style.gridTemplateColumns = def.cols.map((f) => `${f}fr`).join(' ');
  box.style.gridTemplateRows = def.rows.map((f) => `${f}fr`).join(' ');
  box.style.gridTemplateAreas = def.areas.map((r) => `"${r.join(' ')}"`).join(' ');
  [...new Set(def.areas.flat())].filter((n) => n !== '.').forEach((id) => {
    const cell = document.createElement('span');
    cell.style.gridArea = id;
    const name = def.short?.[id] ?? document.querySelector(`#vp-${id} .vlet`)?.textContent ?? id;
    cell.title = name;
    if (shots.has(id)) {
      cell.className = 'shot';
      cell.style.backgroundImage = `url(${shots.get(id)})`;
      cell.append(Object.assign(document.createElement('i'), { textContent: TAG[id] ?? name }));
    } else {
      cell.className = id === 'VR3D' ? 'is3d' : '';
      cell.innerHTML = id === 'VR3D' ? icon('cube', 22) : '';
      cell.append(Object.assign(document.createElement('i'), { textContent: TAG[id] ?? name }));
    }
    box.append(cell);
  });
  return box;
}

function choice(p) {
  const b = document.createElement('button');
  b.className = 'lay';
  b.dataset.name = p.name;
  b.setAttribute('role', 'menuitemradio');
  b.append(preview(p.make ? p.make() : p), Object.assign(document.createElement('span'), { className: 'lname', textContent: p.label }));
  b.addEventListener('click', () => { use(p, null); toggleLayoutMenu(false); });
  return b;
}

function menu() {
  const host = document.getElementById('layouts');
  const head = document.createElement('div');
  head.className = 'lhead';
  head.innerHTML = '<b>Pane layout</b><span>Pick how the images are arranged on the screen.</span>';
  const groups = [...new Set(presets.map((p) => p.group))].flatMap((g) => {
    const title = Object.assign(document.createElement('div'), { className: 'lgroup', textContent: g });
    const list = Object.assign(document.createElement('div'), { className: 'lgrid' });
    list.append(...presets.filter((p) => p.group === g).map(choice));
    return [title, list];
  });
  const foot = document.createElement('div');
  foot.className = 'lfoot';
  foot.innerHTML = '<span>To resize, drag the line between two panes. Double-click the line to make both sides equal.</span>';
  const equal = Object.assign(document.createElement('button'), { className: 'lbtn', type: 'button', textContent: 'Equal sizes' });
  equal.addEventListener('click', () => { use(presets.find((p) => p.name === current.name), null); toggleLayoutMenu(false); });
  foot.append(equal);
  host.replaceChildren(head, ...groups, foot);
}

export function toggleLayoutMenu(force) {
  const host = document.getElementById('layouts');
  const open = force ?? host.hidden;
  if (open) { snapshots(); menu(); }
  host.hidden = !open;
  document.querySelector('button[data-action="layout"]')?.classList.toggle('on', open);
  if (open) document.querySelectorAll('#layouts .lay').forEach((b) => {
    b.classList.toggle('on', b.dataset.name === current?.name);
    b.setAttribute('aria-checked', String(b.dataset.name === current?.name));
  });
}

export function setPresets(list, { mode, apply }) {
  presets = list;
  onApply = apply;
  state.layoutMode = mode;
  const saved = store((s) => JSON.parse(s.getItem(`${KEY}:${mode}`) ?? 'null'));
  const base = presets.find((p) => p.name === saved?.name) ?? presets[0];
  use(base, saved?.name === base.name ? saved : null);
  window.addEventListener('resize', () => requestAnimationFrame(placeBars));
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#layouts, button[data-action="layout"]')) toggleLayoutMenu(false);
  });
}

export function toggle3dLayout() {
  const want = !has3d(current);
  const name = want ? last.with3d ?? presets.find(has3dPreset)?.name : last.without3d ?? presets[0].name;
  const preset = presets.find((p) => p.name === name);
  if (preset) use(preset, null);
  return has3d(current);
}

const has3dPreset = (p) => has3d(p.make ? p.make() : p);
export const refreshBars = () => requestAnimationFrame(placeBars);

export const layoutList = () => presets.map((p) => ({ name: p.name, label: p.label, group: p.group, on: p.name === current?.name }));
export function chooseLayout(name) {
  const p = presets.find((x) => x.name === name);
  if (p) use(p, null);
}

export function showPane(id) {
  if (!document.getElementById(`vp-${id}`)?.hidden) return false;
  state.active = id;
  const panes = (p) => (p.make ? p.make() : p).areas.flat();
  const holds = (p) => panes(p).includes(id);
  const onScreen = new Set(current ? panes(current) : []);
  const same = presets.filter((p) => p.group === current?.group && holds(p));
  const target = same.find((p) => !panes(p).some((x) => onScreen.has(x))) ?? same[0] ?? presets.find(holds);
  if (!target) return false;
  use(target, null);
  return true;
}
