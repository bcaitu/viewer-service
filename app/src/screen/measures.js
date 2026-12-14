import { annotation, csTools, csToolsEnums, eventTarget, state } from '../core/engine.js';

const MEASURES = new Set(['Length', 'Angle']);
const LIMIT = 100;
const h = { undo: [], redo: [], known: new Map(), moving: new Map(), quiet: false, changed: () => {} };
let actor = null;
export const noteActor = (name) => { actor = name; };
export const lastActor = () => actor;

const isMeasure = (ann) => MEASURES.has(ann?.metadata?.toolName);
const snapshot = (ann) => structuredClone(ann);
const samePoints = (a, b) => JSON.stringify(a.data.handles.points) === JSON.stringify(b.data.handles.points);

function render() {
  const ids = (state.engine?.getViewports() ?? []).map((vp) => vp.id);
  if (ids.length) csTools.utilities.triggerAnnotationRenderForViewportIds(ids);
}

function elementFor(ann) {
  const vps = state.engine?.getViewports() ?? [];
  const same = vps.find((vp) => vp.getFrameOfReferenceUID?.() === ann.metadata.FrameOfReferenceUID);
  return (same ?? vps[0])?.element;
}

function record(step) {
  h.undo.push(step);
  if (h.undo.length > LIMIT) h.undo.shift();
  h.redo = [];
  actor = 'measure';
  h.changed();
}

function quietly(fn) {
  h.quiet = true;
  try { fn(); } finally { h.quiet = false; }
  render();
}

function put(snap) {
  const copy = snapshot(snap);
  copy.invalidated = true;
  annotation.state.addAnnotation(copy, elementFor(copy));
  h.known.set(copy.annotationUID, snapshot(copy));
}

function take(uid) {
  annotation.state.removeAnnotation(uid);
  h.known.delete(uid);
}

function shape(uid, snap) {
  const ann = annotation.state.getAnnotation(uid);
  if (!ann) return;
  ann.data = structuredClone(snap.data);
  ann.invalidated = true;
  h.known.set(uid, snapshot(ann));
}

const APPLY = {
  add: (s, back) => (back ? take(s.after.annotationUID) : put(s.after)),
  remove: (s, back) => (back ? put(s.before) : take(s.before.annotationUID)),
  move: (s, back) => shape(s.after.annotationUID, back ? s.before : s.after),
};

export function undoMeasure() {
  const step = h.undo.pop();
  if (!step) return false;
  quietly(() => APPLY[step.kind](step, true));
  h.redo.push(step);
  actor = 'measure';
  h.changed();
  return true;
}

export function redoMeasure() {
  const step = h.redo.pop();
  if (!step) return false;
  quietly(() => APPLY[step.kind](step, false));
  h.undo.push(step);
  actor = 'measure';
  h.changed();
  return true;
}

export function deleteMeasure() {
  const selected = annotation.selection.getAnnotationsSelected().map((uid) => annotation.state.getAnnotation(uid)).filter(isMeasure);
  const targets = selected.length ? selected : annotation.state.getAllAnnotations().filter((a) => isMeasure(a) && a.highlighted);
  if (!targets.length) return false;
  quietly(() => targets.forEach((ann) => {
    const before = snapshot(ann);
    take(ann.annotationUID);
    record({ kind: 'remove', before });
  }));
  return true;
}

export const measureHistory = () => ({ undo: h.undo.length > 0, redo: h.redo.length > 0 });

function finishMoves() {
  for (const [uid, before] of h.moving) {
    const ann = annotation.state.getAnnotation(uid);
    if (ann && !samePoints(ann, before)) {
      const after = snapshot(ann);
      h.known.set(uid, after);
      record({ kind: 'move', before, after });
    }
  }
  h.moving.clear();
}

export function wireMeasures(onChange) {
  h.changed = onChange;
  const { Events } = csToolsEnums;
  eventTarget.addEventListener(Events.ANNOTATION_COMPLETED, (e) => {
    const ann = e.detail.annotation;
    if (h.quiet || !isMeasure(ann)) return;
    const after = snapshot(ann);
    h.known.set(ann.annotationUID, after);
    record({ kind: 'add', after });
  });
  eventTarget.addEventListener(Events.ANNOTATION_MODIFIED, (e) => {
    const ann = e.detail.annotation;
    if (h.quiet || !isMeasure(ann) || h.moving.has(ann.annotationUID)) return;
    const before = h.known.get(ann.annotationUID);
    if (before) h.moving.set(ann.annotationUID, before);
  });
  eventTarget.addEventListener(Events.ANNOTATION_REMOVED, (e) => {
    if (!h.quiet) h.known.delete(e.detail.annotation?.annotationUID);
  });
  document.addEventListener('pointerup', () => { if (h.moving.size) setTimeout(finishMoves, 0); }, true);
}
