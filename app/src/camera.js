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

export function zoomNow(vp, factor, canvasPoint) {
  running.delete(vp);
  vp.setCamera(zoomTarget(vp, factor, canvasPoint));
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
