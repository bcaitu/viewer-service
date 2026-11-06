import { segmentation } from './engine.js';
import { EDIT, SEG_ID, lm } from './labelmap.js';
import { vol } from './volume.js';
import { grid, inside, indexOf, toIjk } from './maskcodec.js';

let pending = false;

// our own brush, not the engine's: paint only fills empty voxels (inside the intensity range when one is set), erase only clears the lesion in hand
export function dab(world, normal, { radius, sphere, range, erase }) {
  const g = grid();
  const c = toIjk(g, world);
  const along = [0, 1, 2].map((b) => Math.abs(normal[0] * g.d[3 * b] + normal[1] * g.d[3 * b + 1] + normal[2] * g.d[3 * b + 2]));
  const axis = along.indexOf(Math.max(...along));
  const flat = (a) => a === axis && !sphere;
  const lo = [0, 1, 2].map((a) => (flat(a) ? Math.round(c[a]) : Math.ceil(c[a] - radius / g.sp[a])));
  const hi = [0, 1, 2].map((a) => (flat(a) ? Math.round(c[a]) : Math.floor(c[a] + radius / g.sp[a])));
  const near = c.map(Math.round);
  const seg = lm.volume.voxelManager;
  const scan = vol.volume.voxelManager;
  for (let k = lo[2]; k <= hi[2]; k++) for (let j = lo[1]; j <= hi[1]; j++) for (let i = lo[0]; i <= hi[0]; i++) {
    if (!inside(g, i, j, k)) continue;
    const at = [i, j, k];
    const d2 = [0, 1, 2].reduce((sum, a) => sum + (flat(a) ? 0 : ((at[a] - c[a]) * g.sp[a]) ** 2), 0);
    // a brush smaller than a voxel still marks the voxel under the cursor
    if (d2 > radius * radius && !(i === near[0] && j === near[1] && (k === near[2] || flat(2)))) continue;
    const idx = indexOf(g, i, j, k);
    const v = seg.getAtIndex(idx);
    if (erase) {
      if (v === EDIT) seg.setAtIndex(idx, 0);
    } else if (v === 0 && (!range || (scan.getAtIndex(idx) >= range[0] && scan.getAtIndex(idx) <= range[1]))) {
      seg.setAtIndex(idx, EDIT);
    }
  }
}

// one repaint per frame while the mouse moves
export function redrawSoon() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(SEG_ID);
  });
}
