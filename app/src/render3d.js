import { Enums, cache, setVolumesForViewports, state, volumeLoader } from './engine.js';
import { SEG_VOLUME_ID, vol, whenLoaded } from './volume.js';
import { layers } from './layers.js';
import { animate } from './camera.js';
import { looksFor } from './looks.js';

const FUSED_ID = 'FUSED_3D';
const PURPLE = [0.82, 0.49, 1];
let ready = null;
let tissue = 1;
let look = 'glass';

function quantiles(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const s = [];
  for (let i = 0; i < data.length; i += step) s.push(data[i]);
  s.sort((a, b) => a - b);
  const at = (x) => s[Math.floor(x * (s.length - 1))];
  return { p60: at(0.6), p70: at(0.7), p75: at(0.75), p95: at(0.95), p97: at(0.97), p99: at(0.99), p998: at(0.998), p999: at(0.999), max: s[s.length - 1] };
}

// one volume carries scan and lesions: lesion voxels get a value outside the scan's range, which the colour map paints purple
async function build() {
  const scan = vol.volume;
  await whenLoaded(scan);
  const source = scan.voxelManager.getCompleteScalarDataArray();
  const fused = Float32Array.from(source);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < fused.length; i++) { if (fused[i] < min) min = fused[i]; if (fused[i] > max) max = fused[i]; }
  const seg = cache.getVolume(SEG_VOLUME_ID)?.voxelManager.getCompleteScalarDataArray();
  const marked = [];
  if (seg) for (let i = 0; i < seg.length; i++) if (seg[i]) marked.push(i);
  const lesionIdx = Int32Array.from(marked);
  const local = volumeLoader.createLocalVolume(FUSED_ID, {
    scalarData: fused, metadata: { ...scan.metadata, voiLut: [] }, dimensions: scan.dimensions,
    spacing: scan.spacing, origin: scan.origin, direction: scan.direction,
  });
  return { fused, local, lesionIdx, original: Float32Array.from(lesionIdx, (i) => fused[i]), min, max, q: quantiles(source), mode: 'orig' };
}

// below air for ordinary looks, so blending a lesion edge into tissue passes through invisible values and leaves no false shell;
// above everything for MIP, which shows the brightest value along each ray; the scan's own values when the AI layer is hidden
function lesionValues(b, mode) {
  if (b.mode === mode) return;
  const value = mode === 'low' ? b.min - 1000 : b.max + 1000;
  for (let k = 0; k < b.lesionIdx.length; k++) b.fused[b.lesionIdx[k]] = mode === 'orig' ? b.original[k] : value;
  b.mode = mode;
  // a volume built from our own array reaches the GPU only after every slice is marked changed
  b.local.invalidate();
}

function paint(b) {
  const vp = state.engine?.getViewport('VR3D');
  const actor = vp?.getDefaultActor()?.actor;
  if (!actor) return;
  const def = looksFor(state.modality).find((l) => l.name === look) ?? looksFor(state.modality)[0];
  lesionValues(b, !layers.seg ? 'orig' : def.mip ? 'high' : 'low');
  const body = def.make({ ...b.q, max: b.max }).map((p) => [...p.slice(0, 4), layers.scan ? (def.mip ? p[4] : p[4] * tissue) : 0]);
  const top = Math.max(...body.map((p) => p[0]));
  const lesion = def.mip
    ? [[top + 1, ...PURPLE, 1], [b.max + 1000, ...PURPLE, 1]]
    : [[b.min - 1000, ...PURPLE, 0.9], [b.min - 600, ...PURPLE, 0.9], [b.min - 400, 0, 0, 0, 0]];
  const colour = actor.getProperty().getRGBTransferFunction(0);
  const opacity = actor.getProperty().getScalarOpacity(0);
  colour.removeAllPoints();
  opacity.removeAllPoints();
  [...(def.mip ? [] : lesion), ...body, ...(def.mip ? lesion : [])].forEach(([x, r, g, bl, o]) => { colour.addRGBPoint(x, r, g, bl); opacity.addPoint(x, o); });
  // the 3D viewport's own setBlendMode does nothing in this engine version; the mapper is what the renderer reads
  actor.getMapper().setBlendMode(def.mip ? Enums.BlendModes.MAXIMUM_INTENSITY_BLEND : Enums.BlendModes.COMPOSITE);
  vp.render();
  document.dispatchEvent(new CustomEvent('omni-look', { detail: { name: def.name, mip: def.mip } }));
}

export async function show3d() {
  ready ??= build().catch((e) => { ready = null; throw e; });
  const built = await ready;
  const vp = state.engine.getViewport('VR3D');
  if (!vp.getDefaultActor()) {
    await setVolumesForViewports(state.engine, [{ volumeId: FUSED_ID }], ['VR3D']);
    // a stock preset first sets sampling and shading; its colours are replaced in paint
    vp.setProperties({ preset: 'CT-Bone' });
    built.local.invalidate();
    vp.resetCamera();
  }
  paint(built);
}

export function setTissue(scale) {
  tissue = scale;
  repaint3d();
}

export function setLook(name) {
  look = name;
  repaint3d();
}

export async function repaint3d() {
  if (ready && vol.with3d) paint(await ready);
}

// a painted correction changes which voxels are lesion, so the fused volume takes the new set
document.addEventListener('omni-labelmap', async () => {
  if (!ready) return;
  const b = await ready;
  const mode = b.mode;
  lesionValues(b, 'orig');
  const seg = cache.getVolume(SEG_VOLUME_ID)?.voxelManager.getCompleteScalarDataArray() ?? [];
  const marked = [];
  for (let i = 0; i < seg.length; i++) if (seg[i]) marked.push(i);
  b.lesionIdx = Int32Array.from(marked);
  b.original = Float32Array.from(b.lesionIdx, (i) => b.fused[i]);
  b.mode = 'orig';
  if (mode !== 'orig') lesionValues(b, mode);
  b.local.invalidate();
  if (vol.with3d) paint(b);
});

export function focus3d(geometry) {
  const vp = state.engine?.getViewport('VR3D');
  if (!vol.with3d || !vp?.getDefaultActor() || !geometry?.focus_lps) return;
  const point = geometry.focus_lps;
  const cam = vp.getCamera();
  const span = Math.max(...(geometry.extent_mm ?? [20]));
  animate(vp, {
    focalPoint: point,
    position: cam.position.map((v, a) => v + point[a] - cam.focalPoint[a]),
    parallelScale: Math.max(25, span * 2.5),
  }, 380);
}
