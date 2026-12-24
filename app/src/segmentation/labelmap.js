import { adaptersSEG, csToolsEnums, metaData, segmentation, volumeLoader } from '../core/engine.js';

export const SEG_VOLUME_ID = 'SEG_VOLUME';
export const SEG_ID = 'SEG';
export const EDIT = 200;
export const PART = 190;
const FIRST = 201;
const LAST = 254;
const AI_COLOUR = [210, 124, 255, 255];
export const SWATCHES = [
  ['Amber', [240, 198, 116]], ['Cyan', [57, 197, 207]], ['Pink', [255, 126, 182]], ['Orange', [255, 159, 67]],
  ['Blue', [77, 159, 255]], ['Violet', [180, 140, 255]], ['Teal', [46, 230, 168]], ['White', [245, 245, 245]],
];
const slots = new Map();
const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;

export const lm = { volume: null, base: null, viewports: [], aiValues: [] };

function fillFromSeg(result, vol, target) {
  const slices = result?.labelMapImages?.[0];
  if (!slices?.length) throw new Error('the AI segmentation has no slices');
  const [cols, rows] = lm.volume.dimensions;
  const sliceLen = cols * rows;
  const order = new Map(vol.volume.imageIds.map((id, k) => [id, k]));
  slices.forEach((img, i) => {
    const px = img?.voxelManager?.getScalarData?.() ?? img?.getPixelData?.();
    if (px && order.has(vol.ids[i])) target.set(px.length === sliceLen ? px : px.subarray(0, sliceLen), order.get(vol.ids[i]) * sliceLen);
  });
}

export async function createLabelmap(vol, scanVolumeId, segBuf, viewports) {
  lm.volume = await volumeLoader.createAndCacheDerivedLabelmapVolume(scanVolumeId, { volumeId: SEG_VOLUME_ID });
  lm.viewports = viewports;
  if (segBuf) {
    const target = lm.volume.voxelManager.getCompleteScalarDataArray();
    fillFromSeg(await adaptersSEG.Cornerstone3D.Segmentation.createFromDICOMSegBuffer(vol.ids, segBuf, { metadataProvider: metaData }), vol, target);
    lm.volume.voxelManager.setCompleteScalarDataArray(target);
  }
  lm.base = lm.volume.voxelManager.getCompleteScalarDataArray().slice();
  const present = new Set();
  for (let i = 0; i < lm.base.length; i++) if (lm.base[i]) present.add(lm.base[i]);
  lm.aiValues = [...present];
  await segmentation.addSegmentations([{ segmentationId: SEG_ID, representation: { type: LABELMAP, data: { volumeId: SEG_VOLUME_ID } } }]);
  for (const id of viewports) {
    await segmentation.addSegmentationRepresentations(id, [{ segmentationId: SEG_ID, type: LABELMAP }]);
    [1, ...lm.aiValues].forEach((v) => segmentation.config.color.setSegmentIndexColor(id, SEG_ID, v, AI_COLOUR));
    SWATCHES.forEach(([, rgb], n) => segmentation.config.color.setSegmentIndexColor(id, SEG_ID, PART + n, [...rgb, 255]));
    segmentation.activeSegmentation.setActiveSegmentation(id, SEG_ID);
  }
  segmentation.config.style.setStyle({ type: LABELMAP }, {
    renderFill: true, renderFillInactive: true, fillAlpha: 0.35, fillAlphaInactive: 0.35,
    renderOutline: true, renderOutlineInactive: true, outlineWidth: 2, outlineWidthInactive: 2,
  });
  return present.size > 0;
}

export const readLabelmap = () => lm.volume.voxelManager.getCompleteScalarDataArray();
export const valueAt = (index) => (lm.volume ? lm.volume.voxelManager.getAtIndex(index) : 0);
export const writeVoxels = (indices, value) => indices.forEach((i) => lm.volume.voxelManager.setAtIndex(i, value));

export function labelmapChanged() {
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(SEG_ID);
  document.dispatchEvent(new CustomEvent('omni-labelmap'));
}

export function valueFor(key) {
  if (!slots.has(key)) {
    const used = new Set(slots.values());
    let v = FIRST;
    while (used.has(v) && v < LAST) v += 1;
    slots.set(key, v);
  }
  return slots.get(key);
}

const colours = new Map();
const DIM = [140, 140, 150, 70];
let dimmed = false;

function paint(value, rgba) {
  lm.viewports.forEach((id) => segmentation.config.color.setSegmentIndexColor(id, SEG_ID, value, rgba));
}

export function setColour(value, rgb) {
  colours.set(value, [...rgb, 255]);
  paint(value, dimmed && value !== EDIT ? DIM : [...rgb, 255]);
}

export function dimOthers(on) {
  dimmed = on;
  [1, ...lm.aiValues, ...slots.values()].forEach((v) => { if (v !== EDIT) paint(v, on ? DIM : colours.get(v) ?? AI_COLOUR); });
}

export function lockAllBut(value) {
  const all = [...new Set([...lm.aiValues, EDIT, ...slots.values()])];
  all.forEach((v) => {
    segmentation.segmentIndex.setActiveSegmentIndex(SEG_ID, v);
    segmentation.segmentLocking.setSegmentIndexLocked(SEG_ID, v, value != null && v !== value);
  });
  segmentation.segmentIndex.setActiveSegmentIndex(SEG_ID, value ?? EDIT);
}

export const LABELMAP_TYPE = LABELMAP;

export const colourOfValue = (v) => (colours.get(v) ?? AI_COLOUR).slice(0, 3);
