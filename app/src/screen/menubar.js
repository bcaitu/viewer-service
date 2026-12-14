import { icon } from '../core/icons.js';
import { applyWindow, vol, windowPresets } from '../images/volume.js';
import { chooseLayout, layoutList } from './layout.js';
import { language, setLanguage } from '../core/i18n.js';

const shown = (b) => b && getComputedStyle(b).display !== 'none' && !b.closest('[hidden]') && b.offsetParent !== null;
const btn = (sel) => document.querySelector(`#toolbar ${sel}`);
const fromToolbar = (sels) => sels.map(btn).filter(shown).map((b) => ({
  html: b.innerHTML, label: b.dataset.tip, key: b.dataset.key, on: b.classList.contains('on'), off: b.disabled, run: () => b.click(),
}));

const MENUS = {
  Tools: () => [
    ...fromToolbar(['[data-tool="Pointer"]', '[data-tool="WindowLevel"]', '[data-tool="Pan"]', '[data-tool="Zoom"]', '[data-tool="Magnify"]', '[data-tool="Crosshairs"]']), null,
    ...fromToolbar(['[data-tool="Length"]', '[data-tool="Angle"]', '[data-action="measure-undo"]', '[data-action="measure-redo"]', '[data-action="measure-delete"]']),
  ],
  View: () => [
    ...fromToolbar(['[data-action="invert"]', '[data-action="flip"]', '[data-action="rotate"]', '[data-action="fit"]']), null,
    ...fromToolbar(['[data-action="ai"]', '[data-action="text"]', '[data-action="3d"]']), null,
    ...fromToolbar(['[data-action="side"]', '[data-action="panel"]', '[data-action="scanonly"]', '[data-action="fullscreen"]']),
  ],
  Window: () => (document.body.classList.contains('volume') ? windowPresets().map((name, k) => ({
    html: icon('wl', 16), label: name, key: k ? String(k) : '', on: name === vol.windowName, run: () => applyWindow(name),
  })) : []),
  Layout: () => layoutList().map((l) => ({ html: icon('grid', 16), label: `${l.label}`, key: '', on: l.on, run: () => chooseLayout(l.name) })),
  Help: () => fromToolbar(['[data-action="help"]']),
  Language: () => [['en', 'English'], ['ru', 'Русский']].map(([code, name]) => ({
    html: '', label: name, key: '', on: language() === code, run: () => setLanguage(code),
  })),
};

let bar = null;
let openName = null;

function item(it) {
  if (!it) return Object.assign(document.createElement('div'), { className: 'msep' });
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `mitem${it.on ? ' on' : ''}`;
  b.disabled = !!it.off;
  b.innerHTML = `<span class="mico">${it.html}</span><span class="mlabel"></span><kbd></kbd>`;
  b.querySelector('.mlabel').textContent = it.label;
  b.querySelector('kbd').textContent = it.key ?? '';
  b.addEventListener('click', () => { close(); it.run(); });
  return b;
}

function close() {
  bar?.querySelectorAll('.mdrop').forEach((d) => d.remove());
  bar?.querySelectorAll('.mtop').forEach((t) => t.classList.remove('on'));
  openName = null;
}

function open(name, top) {
  close();
  const items = MENUS[name]().filter((it, k, all) => it || (k > 0 && k < all.length - 1 && all[k - 1]));
  if (!items.length) return;
  const drop = Object.assign(document.createElement('div'), { className: 'mdrop' });
  drop.setAttribute('role', 'menu');
  drop.append(...items.map(item));
  top.after(drop);
  drop.style.left = `${top.offsetLeft}px`;
  top.classList.add('on');
  openName = name;
}

export function wireMenubar() {
  bar = document.createElement('nav');
  bar.id = 'menubar';
  bar.setAttribute('aria-label', 'Menu');
  Object.keys(MENUS).forEach((name) => {
    const top = Object.assign(document.createElement('button'), { className: 'mtop', type: 'button', textContent: name });
    top.addEventListener('click', () => (openName === name ? close() : open(name, top)));
    top.addEventListener('mouseenter', () => { if (openName && openName !== name) open(name, top); });
    bar.append(top);
    top.hidden = !MENUS[name]().filter(Boolean).length;
  });
  document.getElementById('app').prepend(bar);
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#menubar')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}
