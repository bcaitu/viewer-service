import { state } from './engine.js';
import { info } from './dicomweb.js';
import { boxMm } from './boxes.js';
import { locate } from './flat.js';
import { slideOf } from './slide.js';

// model class names mapped to the words a radiologist uses; anything else is shown as the model's own label
const CLINICAL = {
  mass: 'Mass', calcification: 'Calcifications', calcifications: 'Calcifications', asymmetry: 'Asymmetry',
  'architectural distortion': 'Architectural distortion', tumor: 'Enhancing lesion', tumour: 'Enhancing lesion',
  lesion: 'Lesion', 'lymph node': 'Lymph node', node: 'Lymph node',
};
const SIDE = { R: 'Right', L: 'Left' };
const AXES = 'right–left × front–back × head–foot';
const mm = (v) => (v == null ? '—' : `${Math.round(v)} mm`);
const size3d = (f) => `${[0, 1, 2].map((a) => Math.round(f[a + 3] - f[a])).join(' × ')} mm`;

export const box3dOf = (i) => (i.kind === 'box3d' ? i.box : i.adjusted_box?.length === 6 ? i.adjusted_box : null);

export function clinicalName(i) {
  if (i.source !== 'ai') return 'Lesion missed by the AI';
  const raw = String(i.label ?? '').trim();
  // the radiology names do not apply to a slide: a pathology model's own class names are shown as they are
  const known = state.modality !== 'SM' && CLINICAL[raw.toLowerCase()];
  if (known) return known;
  const cls = /^class\s*(\d+)$/i.exec(raw);
  if (cls) return `Finding (model class ${cls[1]})`;
  return raw && raw.toLowerCase() !== 'finding' ? raw[0].toUpperCase() + raw.slice(1) : 'Finding (no class given)';
}

function nodeFacts(g) {
  const p = g.pipeline ?? {};
  const short = p.short_axis_mm ?? g.short_axis_mm;
  const long = p.long_axis_mm ?? g.long_axis_mm;
  const source = p.short_axis_mm != null ? 'measured by the AI pipeline' : 'measured by the viewer on the widest axial slice';
  return [
    ['Station', p.station_code ? `${p.station_code} · ${p.station_desc ?? ''}`.trim() : 'Not provided by the AI'],
    ['Short axis', `${mm(short)}${short >= 10 ? ' · enlarged (≥ 10 mm)' : ''}`, source],
    ['Long axis', mm(long), source],
    ['Volume', `${Number(g.volume_cm3).toPrecision(3)} cm³`],
  ];
}

const volumeOf = (m) => `${Number(m.volume_cm3).toPrecision(3)} cm³`;

function lesionFacts(i) {
  const g = i.geometry ?? {};
  if (i.source !== 'ai') {
    return [['Volume', volumeOf(g)], ['Extent', `${(g.extent_mm ?? []).map(Math.round).join(' × ')} mm · ${g.slices === 1 ? '1 slice' : `${g.slices ?? '?'} slices`}`, AXES]];
  }
  if (state.modality === 'CT') return nodeFacts(g);
  return [
    ['Side', 'Not provided by the AI', 'needs the breast side from the MRI pipeline'],
    ['Diameter', g.long_axis_mm ? `${Math.round(g.long_axis_mm)} × ${Math.round(g.short_axis_mm)} mm` : '—',
      'longest diameter × the widest one across it, on the axial slice where the lesion is largest'],
    ['Volume', `${Number(g.volume_cm3).toPrecision(3)} cm³`],
    ['Extent', `${(g.extent_mm ?? []).map(Math.round).join(' × ')} mm · ${g.slices ?? '?'} slices`, AXES],
  ];
}

function slideFacts(i) {
  const s = slideOf(i.sop_instance_uid);
  if (!s) return [['Location', 'Slide not in this study']];
  const [x1, y1, x2, y2] = i.adjusted_box || i.box;
  const [w, h] = [(x2 - x1) * (s.mpp ?? 0), (y2 - y1) * (s.mpp ?? 0)];
  const size = Math.max(w, h) >= 1000 ? `${(w / 1000).toFixed(2)} × ${(h / 1000).toFixed(2)} mm` : `${Math.round(w)} × ${Math.round(h)} µm`;
  return [
    ['Slide', s.name || 'Slide'],
    s.mpp ? ['Size', size, 'width × height of the box, from the scanner\'s pixel size']
      : ['Size', 'Unknown: the slide has no physical scale', `${Math.round(x2 - x1)} × ${Math.round(y2 - y1)} pixels`],
  ];
}

export function factsOf(i) {
  if (state.modality === 'SM') return slideFacts(i);
  if (i.kind === 'box3d') return [['Size', size3d(i.box), AXES]];
  if (i.kind === 'mask3d') return [...lesionFacts(i), ...(i.adjusted_mask ? [['Your volume', volumeOf(i.adjusted_mask), 'of the segmentation you painted']] : [])];
  const found = locate(i.sop_instance_uid, i.frame);
  if (!found) return [['Location', 'Image not in this study']];
  const box = i.adjusted_box || i.box;
  const size = boxMm(found.imageId, box);
  const view = /^([RL]) (CC|MLO)$/.exec(found.title);
  const frames = info(found.imageId)?.frames > 1 ? ` · frame ${i.frame}` : '';
  return [
    ['Location', `${view ? `${SIDE[view[1]]} breast · ${view[2]}` : found.title}${frames}`],
    size ? ['Size', `${size.width.toFixed(0)} × ${size.height.toFixed(0)} mm`, size.plane === 'patient' ? '' : `measured at the ${size.plane}`]
      : ['Size', 'Unknown: the image has no physical scale', `${Math.round(box[2] - box[0])} × ${Math.round(box[3] - box[1])} pixels`],
  ];
}

// the number used for "largest first": short axis for nodes, volume for 3-D lesions, area for boxes
export function sizeOf(i) {
  const g = i.geometry ?? {};
  if (i.kind === 'mask3d') return state.modality === 'CT' ? g.pipeline?.short_axis_mm ?? g.short_axis_mm ?? 0 : g.volume_cm3 ?? 0;
  const b = box3dOf(i) ?? i.adjusted_box ?? i.box ?? [0, 0, 0, 0];
  return b.length === 6 ? (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]) / 1000 : (b[2] - b[0]) * (b[3] - b[1]);
}

export const flagsOf = (i) => i.geometry?.flags ?? [];
