import { state } from './engine.js';

const grid = () => document.getElementById('grid');

export function makePane(id, title, cls = '') {
  const pane = document.createElement('div');
  pane.className = 'vp';
  pane.id = `vp-${id}`;
  pane.innerHTML = `<div class="vhead ${cls}"><span class="vlet"></span><span class="vpos"></span></div><div class="vcanvas"></div>`;
  pane.querySelector('.vlet').textContent = title;
  ['tl', 'tr', 'bl', 'br'].forEach((c) => {
    const corner = document.createElement('div');
    corner.className = `corner ${c}`;
    pane.querySelector('.vcanvas').append(corner);
  });
  pane.addEventListener('dblclick', () => toggleMaximize(id));
  pane.addEventListener('mousedown', () => setActive(id), true);
  pane.addEventListener('mouseenter', () => { state.hovered = id; });
  pane.addEventListener('mouseleave', () => { if (state.hovered === id) state.hovered = null; });
  grid().append(pane);
  return pane;
}

export function setActive(id) {
  state.active = id;
  document.querySelectorAll('#grid .vp').forEach((p) => p.classList.toggle('active', p.id === `vp-${id}`));
}

export const paneOf = (node) => node?.closest?.('.vp')?.id?.slice(3) ?? null;

export function corner(id, which, lines) {
  const host = document.querySelector(`#vp-${id} .corner.${which}`);
  host?.replaceChildren(...lines.filter(Boolean).map((l) => {
    if (l instanceof Node) return l;
    const d = document.createElement('div');
    d.textContent = l;
    return d;
  }));
}

export function headText(id, text) {
  const n = document.querySelector(`#vp-${id} .vpos`);
  if (n) n.textContent = text;
}

export function scaleBar(vp) {
  const mmPerPx = (2 * vp.getCamera().parallelScale) / vp.element.clientHeight;
  const mm = [1, 2, 5, 10, 20, 50, 100, 200].filter((n) => n / mmPerPx <= 110).pop() ?? 1;
  const bar = document.createElement('span');
  bar.className = 'scale';
  bar.style.width = `${Math.round(mm / mmPerPx)}px`;
  const line = document.createElement('div');
  line.append(bar, `${mm} mm`);
  return line;
}

export function setLayout({ cols, rows, areas }) {
  const g = grid();
  g.classList.remove('maximized');
  g.querySelectorAll('.vp').forEach((v) => v.classList.remove('max'));
  g.style.gridTemplateColumns = cols;
  g.style.gridTemplateRows = rows;
  g.style.gridTemplateAreas = areas ?? 'none';
}

export function toggleMaximize(id) {
  const pane = document.getElementById(`vp-${id}`);
  if (!pane) return;
  const was = pane.classList.contains('max');
  grid().querySelectorAll('.vp').forEach((v) => v.classList.remove('max'));
  grid().classList.toggle('maximized', !was);
  pane.classList.toggle('max', !was);
  requestAnimationFrame(() => requestAnimationFrame(() => state.fit?.()));
}

export const visible = (id) => {
  const n = document.getElementById(`vp-${id}`);
  return !!n && n.offsetParent !== null && n.clientWidth > 0;
};
