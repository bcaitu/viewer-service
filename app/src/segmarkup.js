import { icon } from './icons.js';

// the Segment Editor tools of 3D Slicer that a reviewer needs, under Slicer's own names; clicking the active one puts it down
export const TOOLS = [
  ['paint', 'brush', 'Paint', 'B', 'Add to the lesion with a round brush'],
  ['erase', 'eraser', 'Erase', 'E', 'Remove from the lesion with a round brush'],
  ['draw', 'pen', 'Draw', 'D', 'Drag an outline on a slice: its inside is added'],
  ['cut', 'scissors', 'Cut', 'K', 'Drag an outline on a slice: its inside is removed'],
];
export const SIZES = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50];

const OPS = `<div class="opgroup"><b>Fill between slices</b><span>Outline the lesion on a few slices, then fill the empty slices between them.</span><button class="sbbtn" data-op="between">Preview</button></div>
  <div class="opgroup"><b>Fill holes</b><span>Fill gaps enclosed by the lesion on each slice.</span><button class="sbbtn" data-op="holes">Preview</button></div>
  <div class="opgroup"><b>Smooth edges</b><span>Round off jagged edges on each slice.</span><button class="sbbtn" data-op="smooth">Preview</button></div>
  <div class="opgroup"><b>Margin</b><span>Grow or shrink the whole lesion by
    <input type="number" data-n="margin" value="1" min="0.5" max="10" step="0.5" aria-label="Margin in millimetres"> mm.</span>
    <button class="sbbtn" data-op="grow">Grow</button><button class="sbbtn" data-op="shrink">Shrink</button></div>
  <div class="opgroup"><b>Islands</b><span>Pieces not touching the rest of the lesion.</span>
    <button class="sbbtn" data-op="largest">Keep largest</button><button class="sbbtn" data-op="specks">Remove under 10 voxels</button></div>
  <div class="opgroup opsplit"><b>Split merged nodes</b><span>Cut the lesion into
    <input type="number" data-n="parts" value="2" min="2" max="12" step="1" aria-label="Number of nodes"> nodes where it is thinnest; each becomes its own finding.</span>
    <button class="sbbtn" data-op="split">Preview</button></div>`;

export const markup = () => `<div class="sbtop">
    <span class="sbtitle">${icon('brush', 15)} Edit segmentation</span><span class="sbname"></span>
    <div class="sbtools" role="radiogroup" aria-label="Segment tools"></div>
    <button class="sbbtn" data-act="undo" title="Undo (Ctrl+Z)">${icon('undo', 16)}</button>
    <button class="sbbtn" data-act="redo" title="Redo (Ctrl+Y)">${icon('redo', 16)}</button>
    <div class="sbmenu"><button class="sbbtn" data-act="ops" aria-haspopup="true" title="Operations on the whole lesion">Operations ${icon('chevdown', 14)}</button>
      <div class="sbops" hidden>${OPS}</div></div>
    <label class="sbcheck" title="Show the segmentation as an outline, so the image under it stays visible"><input type="checkbox" data-opt="outline"> Outline only</label>
    <span class="sbstatus" aria-live="polite"></span>
    <button class="sbdone" data-act="done" title="Finish editing this lesion (Esc)">${icon('check', 16)}<span>Done</span></button></div>
  <div class="sbopts">
    <div class="sbbrush"><span class="sblab">Brush diameter</span>
      <span class="sbsize"><button class="sbbtn" data-act="smaller" title="Smaller ([ or Shift+wheel)">−</button><input type="number" step="0.5" min="0.5" max="50" aria-label="Brush diameter in millimetres"><span>mm</span>
      <button class="sbbtn" data-act="bigger" title="Bigger (] or Shift+wheel)">+</button><input type="range" min="0.5" max="50" step="0.5" aria-label="Brush diameter"></span>
      <span class="sbpresets"></span><span class="sbvox"></span>
      <label class="sbcheck" title="Paint a ball through the neighbouring slices instead of a disc on one slice"><input type="checkbox" data-opt="sphere">${icon('sphere', 14)} 3D ball</label></div>
    <div class="sbdraw">Drag an outline around the area on any plane; it is filled on that slice when you let go.</div>
    <div class="sbrange" title="Paint, Draw and the operations then fill only voxels whose value is inside this range — for example only soft tissue, never air or contrast">
      <label class="sbcheck"><input type="checkbox" data-opt="range"> Limit to values from</label>
      <input type="number" data-r="0" aria-label="Lowest value"> to <input type="number" data-r="1" aria-label="Highest value"> <span class="sbunit"></span>
      <button class="sbbtn link" data-act="usewindow">use the current window</button></div>
    <div class="sbidle">Pick a tool: <b>Paint</b> (B), <b>Erase</b> (E), <b>Draw</b> (D) or <b>Cut</b> (K). Other lesions stay locked. Changes save by themselves.</div>
  </div>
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
    const n = add($('.sbtools'), 'sbtool', `${icon(glyph, 16)}<span>${text}</span><kbd>${key}</kbd>`, `${tip} (${key})`, () => on.tool(tool));
    n.dataset.tool = tool;
    n.setAttribute('role', 'radio');
  });
  [2, 5, 10, 20].forEach((d) => add($('.sbpresets'), 'sbbtn chip', `${d}`, `${d} mm`, () => on.size(d)));
  el.querySelectorAll('[data-op]').forEach((n) => n.addEventListener('click', () => on.op(n.dataset.op)));
}
