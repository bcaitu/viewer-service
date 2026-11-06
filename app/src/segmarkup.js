import { icon } from './icons.js';
import { SWATCHES } from './labelmap.js';

// the tools of Slicer's Segment Editor that a reviewer needs, with Slicer's own names
export const TOOLS = [
  ['navigate', 'pointer', 'Navigate', 'Esc', 'Look and scroll; the lesion does not change'],
  ['paint', 'brush', 'Paint', 'B', 'Add to the lesion with a round brush'],
  ['erase', 'eraser', 'Erase', 'E', 'Remove from the lesion with a round brush'],
  ['draw', 'pen', 'Draw', 'D', 'Drag an outline on a slice: its inside is added'],
  ['cut', 'scissors', 'Cut', 'K', 'Drag an outline on a slice: its inside is removed'],
];
export const OPS = [
  ['between', 'Fill between slices', 'Outline the lesion on some slices, then fill the empty slices between them'],
  ['holes', 'Fill holes', 'Fill gaps enclosed by the lesion on each slice'],
  ['smooth', 'Smooth edges', 'Round off jagged edges on each slice'],
  ['grow', 'Grow 1 mm', 'Add a 1 mm margin all around'],
  ['shrink', 'Shrink 1 mm', 'Take 1 mm off all around'],
  ['largest', 'Keep largest piece', 'Drop every piece not connected to the largest one'],
  ['specks', 'Remove specks', 'Drop pieces smaller than 10 voxels'],
];
export const SIZES = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50];

export const markup = () => `<div class="sbtop"><span class="grip" title="Drag to move the tools">${icon('grid', 14)}</span>
    <button class="swatch" title="Colour of this lesion"></button><div class="swatches" hidden></div>
    <div class="sbname"></div><div class="sbtools"></div>
    <button class="sbbtn" data-act="undo" title="Undo (Ctrl+Z)">${icon('undo', 16)}</button>
    <button class="sbbtn" data-act="redo" title="Redo (Ctrl+Y)">${icon('redo', 16)}</button>
    <div class="sbmenu"><button class="sbbtn" data-act="ops" title="Slicer operations on the whole lesion">Operations ${icon('chevdown', 14)}</button><div class="sbops" hidden></div></div>
    <button class="sbbtn" data-act="close" title="Close the tools (Esc)">${icon('close', 16)}</button></div>
    <div class="sbopts"><div class="sbbrush"><span class="sblab">Brush Ø</span>
      <span class="sbsize"><button class="sbbtn" data-act="smaller" title="Smaller ([ or Shift+wheel)">−</button><input type="number" step="0.5" min="0.5" max="50" aria-label="Brush diameter in millimetres"><span>mm</span>
      <button class="sbbtn" data-act="bigger" title="Bigger (] or Shift+wheel)">+</button><input type="range" min="0.5" max="50" step="0.5" aria-label="Brush diameter"></span>
      <span class="sbpresets"></span><span class="sbvox"></span>
      <label class="sbcheck" title="Paint a ball through neighbouring slices instead of a disc on one slice"><input type="checkbox" data-opt="sphere">${icon('sphere', 14)} Sphere</label></div>
      <div class="sbdraw">Drag an outline on any plane; it fills when you let go</div>
      <label class="sbcheck sbrange" title="Paint, Draw and the operations only fill voxels whose intensity is inside this range (Slicer: editable intensity range)"><input type="checkbox" data-opt="range"> Intensity
        <input type="number" data-r="0" value="-100" aria-label="Lowest intensity"> – <input type="number" data-r="1" value="300" aria-label="Highest intensity"></label>
      <span class="sbstatus" aria-live="polite"></span></div>`;

function add(host, cls, text, tip, onClick) {
  const n = document.createElement('button');
  n.className = cls;
  n.innerHTML = text;
  if (tip) n.title = tip;
  if (onClick) n.addEventListener('click', onClick);
  host.append(n);
  return n;
}

export function fillControls(el, on) {
  const $ = (s) => el.querySelector(s);
  TOOLS.forEach(([tool, glyph, text, key, tip]) => { add($('.sbtools'), 'sbtool', `${icon(glyph, 16)}<span>${text}</span>`, `${tip} (${key})`, () => on.tool(tool)).dataset.tool = tool; });
  [2, 5, 10, 20].forEach((d) => add($('.sbpresets'), 'sbbtn chip', `${d}`, `${d} mm`, () => on.size(d)));
  OPS.forEach(([op, text, tip]) => add($('.sbops'), 'sbbtn op', text, tip, () => on.op(op)));
  [['revert', 'Revert to the AI segmentation'], ['delete', 'Delete this lesion']].forEach(([act, text]) => { add($('.sbops'), 'sbbtn op quiet', text).dataset.act = act; });
  SWATCHES.forEach(([name, rgb], n) => { add($('.swatches'), '', '', name, () => on.colour(n)).style.background = `rgb(${rgb.join(',')})`; });
}
