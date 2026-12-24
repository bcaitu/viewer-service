const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => 1 - (1 - t) ** 3;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const running = new WeakMap();

export function animate(vp, target, ms = 220) {
  if (vp.type === 'volume3d') {
    running.delete(vp);
    vp.setCamera(target);
    vp.render();
    return Promise.resolve();
  }
  const from = vp.getCamera();
  const t0 = performance.now();
  const token = {};
  running.set(vp, token);
  return new Promise((resolve) => {
    const tick = (now) => {
      if (running.get(vp) !== token) { resolve(); return; }
      const t = Math.min(1, (now - t0) / ms);
      const e = ease(t);
      const cam = {};
      if (target.parallelScale != null) cam.parallelScale = lerp(from.parallelScale, target.parallelScale, e);
      if (target.focalPoint) cam.focalPoint = from.focalPoint.map((v, a) => lerp(v, target.focalPoint[a], e));
      if (target.position) cam.position = from.position.map((v, a) => lerp(v, target.position[a], e));
      vp.setCamera(cam);
      vp.render();
      if (t < 1) requestAnimationFrame(tick); else resolve();
    };
    requestAnimationFrame(tick);
  });
}

export function zoomTarget(vp, factor, canvasPoint) {
  const cam = vp.getCamera();
  if (cam.parallelProjection === false) {
    return { position: cam.position.map((v, a) => cam.focalPoint[a] + (v - cam.focalPoint[a]) / factor) };
  }
  const point = canvasPoint ?? [vp.element.clientWidth / 2, vp.element.clientHeight / 2];
  const world = vp.canvasToWorld(point);
  const focalPoint = world.map((v, a) => v + (cam.focalPoint[a] - v) / factor);
  return {
    parallelScale: cam.parallelScale / factor,
    focalPoint,
    position: cam.position.map((v, a) => v + focalPoint[a] - cam.focalPoint[a]),
  };
}

export const ZOOM_LIMITS = [0.5, 25];
export const ZOOM_CONFIG = { minZoomScale: ZOOM_LIMITS[0], maxZoomScale: ZOOM_LIMITS[1] };
export const FLAT_ZOOM_CONFIG = { minZoomScale: 1, maxZoomScale: ZOOM_LIMITS[1] };
export const ZOOM_3D_CONFIG = { minZoomScale: 0.8, maxZoomScale: 4 };
const minZoom = (vp) => (vp.type === 'stack' ? FLAT_ZOOM_CONFIG.minZoomScale : vp.type === 'volume3d' ? ZOOM_3D_CONFIG.minZoomScale : ZOOM_LIMITS[0]);
const maxZoom = (vp) => (vp.type === 'volume3d' ? ZOOM_3D_CONFIG.maxZoomScale : ZOOM_LIMITS[1]);

function fitScale(vp) {
  const data = vp.getImageData?.();
  if (!data?.dimensions) return null;
  const [w, h] = [data.dimensions[0] * data.spacing[0], data.dimensions[1] * data.spacing[1]];
  const aspect = vp.element.clientWidth / Math.max(1, vp.element.clientHeight);
  return w / h > aspect ? (w / aspect) * 0.5 : h * 0.5;
}

export function limitZoom(vp, factor) {
  const fit = fitScale(vp);
  if (!fit || vp.getCamera().parallelProjection === false) return factor;
  const now = vp.getCamera().parallelScale;
  return now / Math.min(fit / minZoom(vp), Math.max(fit / maxZoom(vp), now / factor));
}

export function zoomNow(vp, factor, canvasPoint) {
  running.delete(vp);
  const f = limitZoom(vp, Math.min(1.12, Math.max(1 / 1.12, factor)));
  if (Math.abs(f - 1) < 1e-4) return;
  vp.setCamera(zoomTarget(vp, f, canvasPoint));
  vp.render();
}

export function frameTarget(vp, corners, fitScale) {
  const now = vp.getCamera();
  const right = cross(now.viewUp, now.viewPlaneNormal);
  const extent = (v) => Math.max(...corners.map((c) => dot(c, v))) - Math.min(...corners.map((c) => dot(c, v)));
  const visibleH = 2 * fitScale;
  const visibleW = visibleH * (vp.element.clientWidth / vp.element.clientHeight);
  const factor = Math.max(1, Math.min(10, 0.42 * visibleW / extent(right), 0.42 * visibleH / extent(now.viewUp)));
  const centre = [0, 1, 2].map((a) => corners.reduce((s, c) => s + c[a], 0) / corners.length);
  return {
    parallelScale: fitScale / factor,
    focalPoint: centre,
    position: now.position.map((v, a) => v + centre[a] - now.focalPoint[a]),
  };
}
