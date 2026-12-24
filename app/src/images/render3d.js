import { Enums, cache, setVolumesForViewports, state, volumeLoader } from '../core/engine.js';
import { SEG_VOLUME_ID, fitViewport, vol, whenLoaded } from './volume.js';
import { layers } from '../screen/layers.js';
import { animate } from '../screen/camera.js';
import { looksFor } from './looks.js';
import { colourOfValue } from '../segmentation/labelmap.js';

const FUSED_ID = 'FUSED_3D';
const STEP = 200;
const HALF = 20;
let ready = null;
let tissue = 1;
let look = 'glass';
let focus = null;

function quantiles(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const s = [];
  for (let i = 0; i < data.length; i += step) s.push(data[i]);
  s.sort((a, b) => a - b);
  const at = (x) => s[Math.floor(x * (s.length - 1))];
  return { p60: at(0.6), p70: at(0.7), p75: at(0.75), p95: at(0.95), p97: at(0.97), p99: at(0.99), p998: at(0.998), p999: at(0.999), max: s[s.length - 1] };
}

function lesionsOf() {
  const seg = cache.getVolume(SEG_VOLUME_ID)?.voxelManager.getCompleteScalarDataArray() ?? [];
  const marked = [];
  const values = new Map();
  for (let i = 0; i < seg.length; i++) if (seg[i]) { marked.push(i); if (!values.has(seg[i])) values.set(seg[i], values.size); }
  const lesionIdx = Int32Array.from(marked);
  return { lesionIdx, band: Uint8Array.from(lesionIdx, (i) => values.get(seg[i])), values: [...values.keys()] };
}

async function build() {
  const scan = vol.volume;
  await whenLoaded(scan);
  const source = scan.voxelManager.getCompleteScalarDataArray();
  const fused = Float32Array.from(source);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < fused.length; i++) { if (fused[i] < min) min = fused[i]; if (fused[i] > max) max = fused[i]; }
  const { lesionIdx, band, values } = lesionsOf();
  const local = volumeLoader.createLocalVolume(FUSED_ID, {
    scalarData: fused, metadata: { ...scan.metadata, voiLut: [] }, dimensions: scan.dimensions,
    spacing: scan.spacing, origin: scan.origin, direction: scan.direction,
  });
  return { fused, local, lesionIdx, band, values, original: Float32Array.from(lesionIdx, (i) => fused[i]), min, max, q: quantiles(source), mode: 'orig' };
}

const centre = (b, mode, n) => (mode === 'low' ? b.min - 1000 - STEP * n : b.max + 1000 + STEP * n);

function lesionValues(b, mode) {
  if (b.mode === mode) return;
  for (let k = 0; k < b.lesionIdx.length; k++) b.fused[b.lesionIdx[k]] = mode === 'orig' ? b.original[k] : centre(b, mode, b.band[k]);
  b.mode = mode;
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
  const mode = def.mip ? 'high' : 'low';
  const lesion = b.values.flatMap((value, n) => {
    const rgb = colourOfValue(value).map((x) => x / 255);
    const c = centre(b, mode, n);
    const alpha = focus?.value == null || value === focus.value ? (def.mip ? 1 : 0.9) : 0.12;
    return [[c - HALF - 20, ...rgb, 0], [c - HALF, ...rgb, alpha], [c + HALF, ...rgb, alpha], [c + HALF + 20, ...rgb, 0]];
  });
  lesion.push(def.mip ? [top + 1, 0, 0, 0, 0] : [b.min - 400, 0, 0, 0, 0]);
  const colour = actor.getProperty().getRGBTransferFunction(0);
  const opacity = actor.getProperty().getScalarOpacity(0);
  colour.removeAllPoints();
  opacity.removeAllPoints();
  [...(def.mip ? [] : lesion), ...body, ...(def.mip ? lesion : [])].forEach(([x, r, g, bl, o]) => { colour.addRGBPoint(x, r, g, bl); opacity.addPoint(x, o); });
  actor.getMapper().setBlendMode(def.mip ? Enums.BlendModes.MAXIMUM_INTENSITY_BLEND : Enums.BlendModes.COMPOSITE);
  actor.getProperty().setInterpolationTypeToNearest();
  vp.render();
  document.dispatchEvent(new CustomEvent('omni-look', { detail: { name: def.name, mip: def.mip } }));
}

export async function show3d() {
  ready ??= build().catch((e) => { ready = null; throw e; });
  const built = await ready;
  const vp = state.engine.getViewport('VR3D');
  if (!vp.getDefaultActor()) {
    await setVolumesForViewports(state.engine, [{ volumeId: FUSED_ID }], ['VR3D']);
    vp.setProperties({ preset: 'CT-Bone' });
    built.local.invalidate();
    vp.resetCamera();
    fitViewport(vp);
  }
  paint(built);
  if (focus) aim(focus.geometry);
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

document.addEventListener('omni-labelmap', async () => {
  if (!ready) return;
  const b = await ready;
  const mode = b.mode;
  lesionValues(b, 'orig');
  Object.assign(b, lesionsOf());
  b.original = Float32Array.from(b.lesionIdx, (i) => b.fused[i]);
  b.mode = 'orig';
  if (mode !== 'orig') lesionValues(b, mode);
  b.local.invalidate();
  if (vol.with3d) paint(b);
});

export function focus3d(geometry, value = null) {
  focus = geometry?.focus_lps ? { geometry, value } : null;
  if (ready && vol.with3d) ready.then(paint).catch(() => {});
  aim(geometry);
}

function spanOf(geometry) {
  if (geometry.extent_mm) return Math.max(...geometry.extent_mm);
  const box = geometry.box_lps;
  return box?.lo && box?.hi ? Math.max(...box.hi.map((v, a) => Math.abs(v - box.lo[a]))) : 20;
}

function aim(geometry) {
  const vp = state.engine?.getViewport('VR3D');
  if (!vol.with3d || !vp?.getDefaultActor() || !geometry?.focus_lps) return;
  const point = geometry.focus_lps;
  const cam = vp.getCamera();
  const span = spanOf(geometry);
  animate(vp, {
    focalPoint: point,
    position: cam.position.map((v, a) => v + point[a] - cam.focalPoint[a]),
    parallelScale: Math.max(60, span * 4),
  }, 380);
}
