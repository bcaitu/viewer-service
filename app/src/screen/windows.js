import { state } from '../core/engine.js';
import { icon } from '../core/icons.js';
import { applyWindow, vol, windowPresets, windowRange } from '../images/volume.js';

const THUMB = 150;
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
let gallery = null;
let button = null;

function shrink(canvas) {
  const k = Math.min(1, THUMB / canvas.width);
  const t = document.createElement('canvas');
  t.width = Math.round(canvas.width * k);
  t.height = Math.round(canvas.height * k);
  t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.82);
}

async function pictures(names) {
  const vp = state.engine?.getViewport('AXIAL');
  const canvas = vp?.getCanvas();
  if (!canvas?.width) return new Map();
  const cover = Object.assign(document.createElement('img'), { src: canvas.toDataURL(), className: 'wcover' });
  vp.element.append(cover);
  const saved = vp.getProperties().voiRange;
  const out = new Map();
  vol.previewing = true;
  try {
    for (const name of names) {
      const range = await windowRange(name);
      if (!range) continue;
      vp.setProperties({ voiRange: range });
      vp.render();
      await frame();
      out.set(name, { src: shrink(canvas), range });
    }
  } finally {
    vp.setProperties({ voiRange: saved });
    vp.render();
    await frame();
    vol.previewing = false;
    cover.remove();
  }
  return out;
}

const wl = ({ lower, upper }) => `W ${Math.round(upper - lower)} · L ${Math.round((upper + lower) / 2)}`;

async function open() {
  const names = windowPresets();
  gallery.innerHTML = '<div class="whead"><b>Window</b><span>How bright and how contrasted the image looks. Keys 1 to 6.</span></div><div class="wgrid"><span class="wwait">Preparing previews…</span></div>';
  gallery.hidden = false;
  button.classList.add('on');
  const shots = await pictures(names);
  const grid = gallery.querySelector('.wgrid');
  grid.replaceChildren(...names.filter((n) => shots.has(n)).map((name) => {
    const k = names.indexOf(name);
    const tile = document.createElement('button');
    tile.className = `wtile${name === vol.windowName ? ' on' : ''}`;
    tile.innerHTML = `<img alt=""><b></b><span>${wl(shots.get(name).range)}</span>${k ? `<kbd>${k}</kbd>` : ''}`;
    tile.querySelector('img').src = shots.get(name).src;
    tile.querySelector('b').textContent = name;
    tile.addEventListener('click', () => { applyWindow(name); close(); });
    return tile;
  }));
}

function close() {
  if (!gallery) return;
  gallery.hidden = true;
  button.classList.remove('on');
}

export function wireWindows() {
  const host = document.querySelector('.wsel');
  if (!host || button) return;
  button = document.createElement('button');
  button.className = 'tbtext wbtn';
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'true');
  button.innerHTML = `<span class="wname"></span>${icon('chevdown', 14)}`;
  gallery = Object.assign(document.createElement('div'), { id: 'windows', hidden: true });
  gallery.setAttribute('role', 'menu');
  host.append(button, gallery);
  const show = (e) => { button.querySelector('.wname').textContent = e?.detail?.name ?? vol.windowName ?? 'Custom'; };
  show();
  document.addEventListener('omni-window', show);
  button.addEventListener('click', (e) => { e.preventDefault(); if (gallery.hidden) open(); else close(); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.wsel')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}
