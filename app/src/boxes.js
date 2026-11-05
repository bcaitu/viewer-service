import { RectangleROITool, annotation, csToolsEnums, csUtils, eventTarget } from './engine.js';
import { info } from './dicomweb.js';

export class FindingBoxTool extends RectangleROITool {
  static toolName = 'OmniFindingBox';
}

export const BOX_TOOL = FindingBoxTool.toolName;
const PREFIX = 'omni-';
export const COLOURS = {
  open: 'rgb(210, 124, 255)',
  accept: 'rgb(63, 185, 80)',
  reject: 'rgb(139, 151, 165)',
  adjust: 'rgb(240, 198, 116)',
  added: 'rgb(57, 197, 207)',
};

export const annotationUid = (key) => `${PREFIX}${key}`;
const keyOf = (uid) => (uid?.startsWith(PREFIX) ? uid.slice(PREFIX.length) : null);
export const where = (imageId) => { const i = info(imageId); return i && `${i.sop}:${i.frame}`; };

function toWorld(imageId, [x1, y1, x2, y2]) {
  const w = (x, y) => csUtils.imageToWorldCoords(imageId, [x, y]);
  return [w(x1, y1), w(x2, y1), w(x1, y2), w(x2, y2)];
}

function toBox(imageId, points) {
  const p = points.map((pt) => csUtils.worldToImageCoords(imageId, pt));
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function regionAt(i, x, y) {
  return (i?.regions ?? []).find((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) ?? i?.regions?.[0] ?? null;
}

export function boxMm(imageId, [x1, y1, x2, y2]) {
  const i = info(imageId) ?? {};
  const spacing = i.pixelSpacing?.length ? i.pixelSpacing : i.imagerSpacing;
  if (!spacing?.length) {
    const region = regionAt(i, (x1 + x2) / 2, (y1 + y2) / 2);
    return region && { width: (x2 - x1) * region.dx * 10, height: (y2 - y1) * region.dy * 10, plane: 'patient' };
  }
  // detector spacing is larger than the breast by the geometric magnification
  const magnification = i.pixelSpacing?.length ? 1 : i.magnification || 1;
  const [row, col] = spacing;
  return {
    width: ((x2 - x1) * col) / magnification,
    height: ((y2 - y1) * row) / magnification,
    plane: i.pixelSpacing?.length ? 'patient' : magnification === 1 ? 'detector' : 'breast, magnification corrected',
  };
}

function style(item, editing) {
  const colour = COLOURS[item.source === 'reader' ? 'added' : item.decision ?? 'open'];
  const keys = ['color', 'colorHighlighted', 'colorSelected', 'colorLocked', 'textBoxColor', 'textBoxColorHighlighted',
    'textBoxColorSelected', 'textBoxColorLocked', 'textBoxLinkLineColor'];
  return {
    ...Object.fromEntries(keys.map((k) => [k, colour])),
    lineWidth: editing ? '3' : '2',
    lineDash: item.decision === 'reject' ? '6,4' : '',
  };
}

export function drawFindings(viewport, items, editingKey) {
  const ids = viewport.getImageIds?.() ?? [];
  const byPlace = new Map(ids.map((id) => [where(id), id]));
  const { viewPlaneNormal, viewUp } = viewport.getCamera();
  for (const item of items) {
    const imageId = byPlace.get(`${item.sop_instance_uid}:${item.frame ?? 1}`);
    if (!imageId) continue;
    const uid = annotationUid(item.key);
    const box = item.adjusted_box || item.box;
    const editing = item.key === editingKey;
    let ann = annotation.state.getAnnotation(uid);
    if (!ann) {
      ann = {
        annotationUID: uid, highlighted: false, isLocked: true, isVisible: true, invalidated: true,
        metadata: {
          toolName: BOX_TOOL, viewPlaneNormal: [...viewPlaneNormal], viewUp: [...viewUp],
          FrameOfReferenceUID: viewport.getFrameOfReferenceUID?.(), referencedImageId: imageId,
        },
        data: { label: item.onImage, handles: { points: toWorld(imageId, box), activeHandleIndex: null, textBox: { hasMoved: false } }, cachedStats: {} },
      };
      annotation.state.addAnnotation(ann, viewport.element);
    } else if (!editing) {
      ann.data.handles.points = toWorld(imageId, box);
      ann.data.label = item.onImage;
      ann.invalidated = true;
    }
    annotation.locking.setAnnotationLocked(uid, !editing);
    annotation.config.style.setAnnotationStyles(uid, style(item, editing));
    annotation.visibility.setAnnotationVisibility(uid, item.visible !== false);
  }
  viewport.render();
}

export function removeStale(keys) {
  for (const ann of annotation.state.getAllAnnotations()) {
    const key = keyOf(ann.annotationUID);
    if (ann.metadata?.toolName === BOX_TOOL && key && !keys.has(key)) annotation.state.removeAnnotation(ann.annotationUID);
  }
}

export function onBoxEdited(callback) {
  const timers = new Map();
  const handler = (evt) => {
    const ann = evt.detail?.annotation;
    const key = keyOf(ann?.annotationUID);
    if (!key || ann.metadata?.toolName !== BOX_TOOL || ann.isLocked) return;
    clearTimeout(timers.get(key));
    // a drag sends many events; save once the hand stops
    timers.set(key, setTimeout(() => callback(key, toBox(ann.metadata.referencedImageId, ann.data.handles.points)), 700));
  };
  eventTarget.addEventListener(csToolsEnums.Events.ANNOTATION_MODIFIED, handler);
}

export function onBoxDrawn(callback) {
  eventTarget.addEventListener(csToolsEnums.Events.ANNOTATION_COMPLETED, (evt) => {
    const ann = evt.detail?.annotation;
    if (ann?.metadata?.toolName !== BOX_TOOL || keyOf(ann.annotationUID)) return;
    const imageId = ann.metadata.referencedImageId;
    const box = toBox(imageId, ann.data.handles.points);
    annotation.state.removeAnnotation(ann.annotationUID);
    callback(imageId, box);
  });
}
