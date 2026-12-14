import { icon } from '../core/icons.js';
import { colourFor } from './maskedit.js';

export const TOOLS = [
  ['paint', 'brush', 'Paint', 'B', 'Add to the lesion with a round brush'],
  ['erase', 'eraser', 'Erase', 'E', 'Remove from the lesion with a round brush'],
  ['draw', 'pen', 'Add area', 'D', 'Drag a closed line on a slice: everything inside is added'],
  ['cut', 'scissors', 'Cut area', 'K', 'Drag a closed line on a slice: everything inside is removed'],
];
export const SIZES = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50];

const fix = (op, glyph, title, text, extra = '') =>
  `<div class="opgroup"><span class="opicon">${icon(glyph, 18)}</span><b>${title}</b><span class="optext">${text}${extra}</span>
    <button class="sbbtn" data-op="${op}">Preview</button></div>`;

const OPS = `<div class="ophead">Quick fixes <span>each one shows a preview first</span></div>
  ${fix('holes', 'target', 'Fill holes', 'Close gaps inside the lesion on each slice.')}
  ${fix('smooth', 'adjust', 'Smooth edges', 'Round off jagged borders.')}
  <div class="opgroup"><span class="opicon">${icon('expand', 18)}</span><b>Grow or shrink</b>
    <span class="optext">The whole lesion by <input type="number" data-n="margin" value="1" min="0.5" max="10" step="0.5" aria-label="Margin in millimetres"> mm</span>
    <span class="opbtns"><button class="sbbtn" data-op="grow">Grow</button><button class="sbbtn" data-op="shrink">Shrink</button></span></div>
  <div class="opgroup"><span class="opicon">${icon('trash', 18)}</span><b>Stray pieces</b><span class="optext">Pieces not touching the rest of the lesion.</span>
    <span class="opbtns"><button class="sbbtn" data-op="largest">Keep largest</button><button class="sbbtn" data-op="specks">Remove tiny</button></span></div>
  <div class="ophead">Guided</div>
  ${fix('between', 'layers', 'Fill between slices', 'Outline the lesion on 2 or 3 slices with Add area, then fill the slices between them.')}
  <div class="opgroup opsplit"><span class="opicon">${icon('scissors', 18)}</span><b>Split merged nodes</b>
    <span class="optext">How many nodes do you see? <input type="number" data-n="parts" value="2" min="2" max="12" step="1" aria-label="Number of nodes"> Each becomes its own finding.</span>
    <button class="sbbtn" data-op="split">Preview</button></div>`;

export const markup = () => `<div class="sdhead"><span class="sdbadge"></span><span class="sbtitle">Correcting</span><span class="sbname"></span></div>
  <div class="sbtools" role="radiogroup" aria-label="Segment tools"></div>
  <div class="sbopts">
    <div class="sbbrush"><span class="sblab">Brush</span>
      <span class="sbsize"><button class="sbbtn" data-act="smaller" title="Smaller ([ or Shift+wheel)">−</button><input type="number" step="0.5" min="0.5" max="50" aria-label="Brush diameter in millimetres"><span>mm</span>
      <button class="sbbtn" data-act="bigger" title="Bigger (] or Shift+wheel)">+</button></span>
      <input type="range" class="sbslide" min="0.5" max="50" step="0.5" aria-label="Brush diameter">
      <span class="sbpresets"></span><span class="sbvox"></span>
      <label class="sbcheck" title="Paint a ball through the neighbouring slices instead of a disc on one slice"><input type="checkbox" data-opt="sphere">${icon('sphere', 14)} Through slices</label></div>
    <div class="sbdraw">Drag a closed line around the area. It is filled on that slice when you let go.</div>
    <div class="sbidle">Pick a tool above. Other lesions stay locked.</div>
  </div>
  <div class="sdrow"><button class="sbbtn sdundo" data-act="undo" title="Undo the last change (Ctrl+Z)">${icon('undo', 16)} Undo <kbd>Ctrl Z</kbd></button>
    <button class="sbbtn sdundo" data-act="redo" title="Redo (Ctrl+Y)">${icon('redo', 16)} Redo <kbd>Ctrl Y</kbd></button></div>
  <div class="sbmenu"><button class="sbbtn sdfixes" data-act="ops" aria-haspopup="true" title="Fill holes, smooth, grow, split and more">${icon('adjust', 15)} Quick fixes ${icon('chevron', 13)}</button>
    <div class="sbops" hidden>${OPS}</div></div>
  <details class="sdmore"><summary>More options</summary>
    <label class="sbcheck" title="Show the segmentation as an outline, so the image under it stays visible"><input type="checkbox" data-opt="outline"> Outline only</label>
    <div class="sbrange" title="Paint, Add area and the fixes then fill only voxels whose value is inside this range">
      <label class="sbcheck"><input type="checkbox" data-opt="range"> Only values from</label>
      <span><input type="number" data-r="0" aria-label="Lowest value"> to <input type="number" data-r="1" aria-label="Highest value"> <span class="sbunit"></span></span>
      <button class="sbbtn link" data-act="usewindow">use the current window</button></div>
  </details>
  <span class="sbstatus" aria-live="polite"></span>
  <button class="sbdone" data-act="done" title="Finish correcting this lesion (Esc)">${icon('check', 16)}<span>Done</span></button>
  <div class="sdnav">Wheel: next slice<br>Ctrl + wheel: zoom<br>Middle drag: move image</div>
  <div class="sbpreview" hidden><b class="pvtitle"></b><span class="pvtext"></span>
    <button class="sbbtn apply" data-act="apply">${icon('check', 14)} Apply</button><button class="sbbtn" data-act="cancel">Cancel</button></div>`;

function add(host, cls, html, tip, onClick) {
  const n = document.createElement('button');
  n.className = cls;
  n.innerHTML = html;
  if (tip) n.title = tip;
  if (onClick) n.addEventListener('click', onClick);
  host.append(n);
  return n;
}

export function fillControls(el, on) {
  const $ = (s) => el.querySelector(s);
  TOOLS.forEach(([tool, glyph, text, key, tip]) => {
    const n = add($('.sbtools'), 'sbtool', `${icon(glyph, 20)}<span>${text}</span><kbd>${key}</kbd>`, `${tip} (${key})`, () => on.tool(tool));
    n.dataset.tool = tool;
    n.setAttribute('role', 'radio');
  });
  [2, 5, 10, 20].forEach((d) => add($('.sbpresets'), 'sbbtn chip', `${d}`, `${d} mm`, () => on.size(d)));
  el.querySelectorAll('[data-op]').forEach((n) => n.addEventListener('click', () => on.op(n.dataset.op)));
}

export function showName(el, label, key) {
  const [tag, ...rest] = label.split(' · ');
  const badge = el.querySelector('.sdbadge');
  badge.textContent = rest.length ? tag : '+';
  badge.style.background = `rgb(${colourFor(key).join(',')})`;
  el.querySelector('.sbname').textContent = rest.length ? rest.join(' · ') : label;
}

document.addEventListener('omni-editing', (e) => {
  let s = document.getElementById('segfocus');
  if (!s) { s = document.createElement('style'); s.id = 'segfocus'; document.head.append(s); }
  const key = e.detail && CSS.escape(e.detail);
  s.textContent = key ? `#panel .card:not([data-key="${key}"]) { opacity: .4; }
    #panel .card[data-key="${key}"] { border-color: #c49a2c; box-shadow: 0 0 0 3px rgba(240, 198, 116, .2); }` : '';
});
