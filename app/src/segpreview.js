import { EDIT, PART, labelmapChanged, writeVoxels } from './labelmap.js';
import { grid, ijkOf } from './maskcodec.js';
import { editVoxels, setEditVoxels } from './maskedit.js';
import { editable, fillBetween, fillHoles, keepLargest, margin, removeSmall, smooth } from './segops.js';
import { split } from './segsplit.js';

// an operation is first shown on the image; it only becomes part of the lesion when the doctor applies it
const pv = { op: null, before: null, parts: null };
export const inPreview = () => pv.op;

const slicesOf = (voxels) => [...new Set([...voxels].map((i) => ijkOf(grid(), i)[2]))].sort((a, b) => a - b);

function ranges(nums) {
  const out = [];
  nums.forEach((n) => {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]);
  });
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}

const cm3 = (n) => (n * grid().sp.reduce((a, b) => a * b, 1)) / 1000;

export function preview(op, { range, mm, parts, slice }) {
  const v = editVoxels();
  if (!v.length) return { error: 'There is nothing to work on yet: paint the lesion first.' };
  const ok = editable(range);
  if (op === 'split') {
    const ps = split(v, parts);
    if (!ps) return { error: `No ${parts} separate parts were found: the lesion has no clear narrow places to split at.` };
    ps.slice(1).forEach((p, n) => writeVoxels(p, PART + 1 + n));
    labelmapChanged();
    Object.assign(pv, { op, before: v, parts: ps });
    return {
      title: `Split into ${ps.length} nodes`,
      text: `${ps.length < parts ? `Found ${ps.length} separate nodes, not ${parts}: the rest are joined too broadly to split automatically — use Cut for them. ` : ''}${ps.map((p) => `${cm3(p.length).toFixed(2)} cm³`).join(' · ')}. The largest stays this finding; each other colour becomes a new finding.`,
    };
  }
  const next = {
    between: () => fillBetween(v, ok), holes: () => fillHoles(v, ok), smooth: () => smooth(v, ok),
    grow: () => margin(v, mm, ok), shrink: () => margin(v, -mm, ok), largest: () => keepLargest(v), specks: () => removeSmall(v, 10),
  }[op]();
  setEditVoxels(next);
  Object.assign(pv, { op, before: v, parts: null });
  const diff = next.length - v.length;
  const change = diff === 0 ? 'no change' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)} voxels (${cm3(Math.abs(diff)).toFixed(2)} cm³)`;
  const titles = {
    between: 'Fill between slices', holes: 'Fill holes', smooth: 'Smooth edges', grow: `Grow ${mm} mm`, shrink: `Shrink ${mm} mm`,
    largest: 'Keep the largest piece', specks: 'Remove pieces under 10 voxels',
  };
  let text = change;
  if (op === 'between') {
    const painted = slicesOf(v);
    const filled = slicesOf(next).filter((k) => !painted.includes(k));
    text = filled.length
      ? `Key slices you outlined: ${ranges(painted.map(slice).sort((a, b) => a - b))}. Filled in between: ${ranges(filled.map(slice).sort((a, b) => a - b))}. ${change}.`
      : `Nothing to fill: outline the lesion on two slices with empty slices between them (outlined now: ${ranges(painted.map(slice).sort((a, b) => a - b))}).`;
  }
  return { title: titles[op], text };
}

export function cancelPreview() {
  if (!pv.op) return;
  if (pv.parts) pv.parts.slice(1).forEach((p) => writeVoxels(p, EDIT));
  if (pv.parts) labelmapChanged(); else setEditVoxels(pv.before);
  Object.assign(pv, { op: null, before: null, parts: null });
}

// the parts split off leave this lesion; the caller files each one as a new finding
export function applyPreview() {
  const extra = pv.parts ? pv.parts.slice(1) : [];
  extra.forEach((p) => writeVoxels(p, 0));
  if (extra.length) labelmapChanged();
  Object.assign(pv, { op: null, before: null, parts: null });
  return extra;
}
