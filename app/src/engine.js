// served same-origin on purpose: the DICOM loader spawns a Web Worker, which a browser refuses from another origin
import { adapters, cs, csTools, dicomLoader } from '../vendor/cornerstone.js';

export { cs, csTools, dicomLoader };
export const {
  Enums, RenderingEngine, cache, eventTarget, metaData, setVolumesForViewports, volumeLoader, utilities: csUtils,
} = cs;
export const {
  ToolGroupManager, addTool, annotation, segmentation, Enums: csToolsEnums,
  AngleTool, CrosshairsTool, LengthTool, MagnifyTool, PanTool, RectangleROITool, StackScrollTool, TrackballRotateTool,
  WindowLevelTool, ZoomTool,
} = csTools;
export const { adaptersSEG } = adapters;
export const { ViewportType, OrientationAxis } = Enums;
export const { MouseBindings } = csToolsEnums;

export const state = { engine: null, mode: null, modality: null, toolGroup: null, tools: [] };

export class UserError extends Error {}

const statusBox = () => document.getElementById('status');

export function say(text, isError = false) {
  const box = statusBox();
  document.getElementById('status-text').textContent = text;
  box.classList.toggle('err', isError);
  box.classList.toggle('hide', !text);
  if (isError) console.error(text);
}

export function setPressed(button, on) {
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', String(on));
}

export function activateTool(name) {
  const group = state.toolGroup;
  if (!group || !state.tools.includes(name)) return;
  state.tools.forEach((t) => { if (t !== name) group.setToolPassive(t); });
  group.setToolActive(name, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  document.querySelectorAll('button[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === name));
}

export function primaryTool() {
  return document.querySelector('button[data-tool].on')?.dataset.tool ?? 'WindowLevel';
}
