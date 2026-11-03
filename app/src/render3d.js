import { cache, setVolumesForViewports, state, volumeLoader } from './engine.js';
import { SEG_VOLUME_ID, vol, whenLoaded } from './volume.js';
import { layers } from './layers.js';
import { animate } from './camera.js';

const FUSED_ID = 'FUSED_3D';
// [value, red, green, blue, opacity]: air and noise invisible, tissue faint like glass
const CT_LOOK = [[-200, 0, 0, 0, 0], [-50, 0.8, 0.55, 0.45, 0], [100, 0.85, 0.6, 0.5, 0.02], [250, 0.95, 0.9, 0.8, 0.06], [700, 1, 1, 0.95, 0.35]];
let ready = null;
let tissue = 1;

function quantile(data, q) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const s = [];
  for (let i = 0; i < data.length; i += step) s.push(data[i]);
  s.sort((a, b) => a - b);
  return q.map((x) => s[Math.floor(x * (s.length - 1))]);
}

async function build() {
  const scan = vol.volume;
  await whenLoaded(scan);
  const fused = Float32Array.from(scan.voxelManager.getCompleteScalarDataArray());
  let min = Infinity;
  for (let i = 0; i < fused.length; i++) if (fused[i] < min) min = fused[i];
  // lesions sit below air: blending a lesion edge into tissue then passes through invisible values, so no false shell appears
  const lesion = min - 1000;
  const seg = cache.getVolume(SEG_VOLUME_ID)?.voxelManager.getCompleteScalarDataArray();
  if (seg) for (let i = 0; i < fused.length; i++) if (seg[i]) fused[i] = lesion;
  const local = volumeLoader.createLocalVolume(FUSED_ID, {
    scalarData: fused, metadata: { ...scan.metadata, voiLut: [] }, dimensions: scan.dimensions,
    spacing: scan.spacing, origin: scan.origin, direction: scan.direction,
  });
  // a volume built from our own array is not sent to the GPU until every slice is marked changed
  local.invalidate();
  let tissue = CT_LOOK;
  if (state.modality !== 'CT') {
    const [lo, mid, hi] = quantile(scan.voxelManager.getCompleteScalarDataArray(), [0.75, 0.95, 0.998]);
    tissue = [[lo, 0.3, 0.3, 0.3, 0], [mid, 0.75, 0.75, 0.75, 0.02], [hi, 1, 1, 1, 0.3]];
  }
  return { lesion: [[lesion, 0.82, 0.49, 1, 0.9], [lesion + 400, 0.82, 0.49, 1, 0.9], [lesion + 600, 0, 0, 0, 0]], tissue };
}

function paint(look) {
  const actor = state.engine?.getViewport('VR3D')?.getDefaultActor()?.actor;
  if (!actor) return;
  const colour = actor.getProperty().getRGBTransferFunction(0);
  const opacity = actor.getProperty().getScalarOpacity(0);
  colour.removeAllPoints();
  opacity.removeAllPoints();
  const points = [...look.lesion.map((p) => [...p.slice(0, 4), layers.seg ? p[4] : 0]), ...look.tissue.map((p) => [...p.slice(0, 4), layers.scan ? p[4] * tissue : 0])];
  points.forEach(([x, r, g, b, o]) => { colour.addRGBPoint(x, r, g, b); opacity.addPoint(x, o); });
  state.engine.getViewport('VR3D').render();
}

export async function show3d() {
  ready ??= build().catch((e) => { ready = null; throw e; });
  const look = await ready;
  const vp = state.engine.getViewport('VR3D');
  if (!vp.getDefaultActor()) {
    await setVolumesForViewports(state.engine, [{ volumeId: FUSED_ID }], ['VR3D']);
    // a stock preset first sets sampling and shading; its colours are replaced just below
    vp.setProperties({ preset: 'CT-Bone' });
    cache.getVolume(FUSED_ID).invalidate();
    vp.resetCamera();
  }
  paint(look);
}

export function setTissue(scale) {
  tissue = scale;
  repaint3d();
}

export async function repaint3d() {
  if (ready && vol.with3d) paint(await ready);
}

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
