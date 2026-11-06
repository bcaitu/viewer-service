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

// the IASLC lymph node map
export const STATIONS = [
  ['1R', 'Low cervical, supraclavicular'], ['1L', 'Low cervical, supraclavicular'], ['2R', 'Upper paratracheal'], ['2L', 'Upper paratracheal'],
  ['3a', 'Prevascular'], ['3p', 'Retrotracheal'], ['4R', 'Lower paratracheal'], ['4L', 'Lower paratracheal'], ['5', 'Subaortic (AP window)'],
  ['6', 'Para-aortic'], ['7', 'Subcarinal'], ['8', 'Paraesophageal'], ['9', 'Pulmonary ligament'], ['10R', 'Hilar'], ['10L', 'Hilar'],
  ['11R', 'Interlobar'], ['11L', 'Interlobar'], ['12R', 'Lobar'], ['12L', 'Lobar'], ['13R', 'Segmental'], ['13L', 'Segmental'],
  ['14R', 'Subsegmental'], ['14L', 'Subsegmental'],
];
const STATION_NAME = Object.fromEntries(STATIONS);
// short-axis size above which a node counts as enlarged: subcarinal nodes are normally larger than the others
const CUTOFF_MM = { 7: 12 };
const CUTOFF_NOTE = 'Short-axis cut-off: 10 mm for mediastinal and hilar stations, 12 mm for subcarinal (station 7)';

export const stationOf = (i) => i.station ?? i.geometry?.pipeline?.station_code ?? null;
export const isMerged = (i) => !!i.geometry?.pipeline?.is_conglomerate && !i.adjusted_mask;

// the doctor's own measurement once they painted the lesion; the AI's until then
export function axesOf(i) {
  const m = i.adjusted_mask ?? (i.source !== 'ai' ? i.geometry : null);
  if (m?.short_axis_mm != null) return { short: m.short_axis_mm, long: m.long_axis_mm, yours: true };
  const g = i.geometry ?? {};
  const p = g.pipeline ?? {};
  return { short: p.short_axis_mm ?? g.short_axis_mm, long: p.long_axis_mm ?? g.long_axis_mm, yours: false, pipeline: p.short_axis_mm != null };
}

function nodeFacts(i) {
  const g = i.geometry ?? {};
  const station = stationOf(i);
  const ax = axesOf(i);
  const cutoff = CUTOFF_MM[station] ?? 10;
  const source = ax.yours ? 'measured on your segmentation, on its widest axial slice' : ax.pipeline ? 'measured by the AI pipeline' : 'measured by the viewer on the widest axial slice';
  // a blob of merged nodes has no single short axis: calling it enlarged would be wrong
  const short = isMerged(i)
    ? `${mm(ax.short)} · merged nodes, not one node's size — split first`
    : `${mm(ax.short)}${ax.yours ? ' (yours)' : ''}${ax.short >= cutoff ? ` · enlarged (≥ ${cutoff} mm)` : ''}`;
  // the station is shown, and changed, in its own menu under the facts
  return [
    ['Short axis', short, `${source}. ${CUTOFF_NOTE}${station ? ` Station ${station} · ${STATION_NAME[station] ?? ''}.` : ''}`],
    ['Long axis', `${mm(ax.long)}${ax.yours ? ' (yours)' : ''}`, source],
    ...(ax.yours ? [['AI axes', `${mm(i.geometry?.pipeline?.short_axis_mm ?? g.short_axis_mm)} × ${mm(i.geometry?.pipeline?.long_axis_mm ?? g.long_axis_mm)}`, 'short × long axis the AI reported']] : []),
    ['Volume', volumeOf(i.adjusted_mask ?? g), i.adjusted_mask ? 'of your segmentation' : ''],
  ];
}

const volumeOf = (m) => `${Number(m.volume_cm3).toPrecision(3)} cm³`;
const extentOf = (g) => `${(g.extent_mm ?? []).map(Math.round).join(' × ')} mm · ${g.slices === 1 ? '1 slice' : `${g.slices ?? '?'} slices`}`;

function lesionFacts(i) {
  const g = i.geometry ?? {};
  if (state.modality === 'CT') return nodeFacts(i);
  const ax = axesOf(i);
  const rows = [
    ['Diameter', ax.long ? `${Math.round(ax.long)} × ${Math.round(ax.short)} mm${ax.yours ? ' (yours)' : ''}` : '—',
      'longest diameter × the widest one across it, on the axial slice where the lesion is largest'],
    ['Volume', volumeOf(i.adjusted_mask ?? g), i.adjusted_mask ? 'of your segmentation' : ''],
    ['Extent', extentOf(g), AXES],
  ];
  return i.source === 'ai' ? [['Side', 'Not provided by the AI', 'needs the breast side from the MRI pipeline'], ...rows] : rows;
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
  if (i.kind === 'mask3d') return lesionFacts(i);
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
  if (i.kind === 'mask3d') return state.modality === 'CT' ? axesOf(i).short ?? 0 : (i.adjusted_mask ?? g).volume_cm3 ?? 0;
  const b = box3dOf(i) ?? i.adjusted_box ?? i.box ?? [0, 0, 0, 0];
  return b.length === 6 ? (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]) / 1000 : (b[2] - b[0]) * (b[3] - b[1]);
}

// one warning per problem: merged nodes already explain an axis too large for one node
export function flagsOf(i) {
  const flags = i.geometry?.flags ?? [];
  const merged = flags.some((f) => /merged into one/i.test(f));
  // once the doctor has redrawn the lesion, the AI's warnings about its own outline no longer apply
  return flags.filter((f) => !(merged && /too large/i.test(f)) && !(i.adjusted_mask && /merged|too large/i.test(f)));
}
