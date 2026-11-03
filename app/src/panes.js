import { state } from './engine.js';
import { icon } from './icons.js';

const grid = () => document.getElementById('grid');

export function makePane(id, title, cls = '') {
  const pane = document.createElement('div');
  pane.className = 'vp';
  pane.id = `vp-${id}`;
  pane.innerHTML = `<div class="vhead ${cls}"><span class="vlet"></span><input type="range" class="slice" min="0" value="0" step="1" hidden aria-label="Slice"><span class="vpos"></span></div><div class="vcanvas"></div>`;
  pane.querySelector('.vlet').textContent = title;
  const max = document.createElement('button');
  max.className = 'vmax';
  max.type = 'button';
  max.innerHTML = icon('expand', 15);
  max.dataset.tip = 'Enlarge this pane';
  max.dataset.key = 'Space';
  max.addEventListener('mousedown', (e) => e.stopPropagation());
  max.addEventListener('click', (e) => { e.stopPropagation(); toggleMaximize(id); });
  pane.querySelector('.vhead').append(max);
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
  document.dispatchEvent(new CustomEvent('omni-active', { detail: { id } }));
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

// unit: millimetres per world unit, 1 when the image carries its pixel size
export function scaleBar(vp, unit = 1) {
  const mmPerPx = (unit * 2 * vp.getCamera().parallelScale) / vp.element.clientHeight;
  const mm = [1, 2, 5, 10, 20, 50, 100, 200].filter((n) => n / mmPerPx <= 110).pop() ?? 1;
  const bar = document.createElement('span');
  bar.className = 'scale';
  bar.style.width = `${Math.round(mm / mmPerPx)}px`;
  const line = document.createElement('div');
  line.append(bar, `${mm} mm`);
  return line;
}

// a slice or frame slider in the pane header; returns the function that brings it up to date
export function bindSlider(id, get, set) {
  const s = document.querySelector(`#vp-${id} input.slice`);
  s.addEventListener('input', () => set(Number(s.value)));
  ['mousedown', 'dblclick'].forEach((t) => s.addEventListener(t, (e) => e.stopPropagation()));
  return () => {
    const [at, n] = get();
    s.hidden = !(n > 1);
    s.max = String(Math.max(0, n - 1));
    if (document.activeElement !== s) s.value = String(at);
  };
}

export function toggleMaximize(id) {
  const pane = document.getElementById(`vp-${id}`);
  if (!pane) return;
  const was = pane.classList.contains('max');
  grid().querySelectorAll('.vp').forEach((v) => v.classList.remove('max'));
  grid().classList.toggle('maximized', !was);
  pane.classList.toggle('max', !was);
  grid().querySelectorAll('.vmax').forEach((b) => {
    const big = b.closest('.vp').classList.contains('max');
    b.innerHTML = icon(big ? 'shrink' : 'expand', 15);
    b.dataset.tip = big ? 'Back to the layout' : 'Enlarge this pane';
  });
  requestAnimationFrame(() => requestAnimationFrame(() => { state.fit?.(); window.dispatchEvent(new Event('resize')); }));
}

export const visible = (id) => {
  const n = document.getElementById(`vp-${id}`);
  return !!n && n.offsetParent !== null && n.clientWidth > 0;
};
