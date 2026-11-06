const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => 1 - (1 - t) ** 3;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const running = new WeakMap();

export function animate(vp, target, ms = 220) {
  if (vp.type === 'volume3d') {
    // every 3D frame is a full volume render, so on a weak graphics card the view jumps instead of gliding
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
      // a newer move on the same pane takes over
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

// zooming about a canvas point keeps the anatomy under the cursor where it is
export function zoomTarget(vp, factor, canvasPoint) {
  const cam = vp.getCamera();
  if (cam.parallelProjection === false) {
    // a perspective camera zooms by moving closer to what it looks at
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

// how far the image may be zoomed, relative to the size that fits the pane: never so far out or in that the scan is lost
export const ZOOM_LIMITS = [0.5, 25];
export const ZOOM_CONFIG = { minZoomScale: ZOOM_LIMITS[0], maxZoomScale: ZOOM_LIMITS[1] };

function fitScale(vp) {
  const data = vp.getImageData?.();
  if (!data?.dimensions) return null;
  const [w, h] = [data.dimensions[0] * data.spacing[0], data.dimensions[1] * data.spacing[1]];
  const aspect = vp.element.clientWidth / Math.max(1, vp.element.clientHeight);
  return w / h > aspect ? (w / aspect) * 0.5 : h * 0.5;
}

export function zoomNow(vp, factor, canvasPoint) {
  running.delete(vp);
  // one wheel event or pinch step changes the zoom by at most 12 %
  let f = Math.min(1.12, Math.max(1 / 1.12, factor));
  const fit = vp.type !== 'volume3d' && fitScale(vp);
  if (fit) {
    const now = vp.getCamera().parallelScale;
    const target = Math.min(fit / ZOOM_LIMITS[0], Math.max(fit / ZOOM_LIMITS[1], now / f));
    f = now / target;
    if (Math.abs(f - 1) < 1e-4) return;
  }
  vp.setCamera(zoomTarget(vp, f, canvasPoint));
  vp.render();
}

// the box fills about 40 % of the pane, measured from the fitted view so repeated clicks do not keep zooming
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
