// served same-origin on purpose: the DICOM loader spawns a Web Worker, which a browser refuses from another origin
import { adapters, cs, csTools, dicomLoader } from '../vendor/cornerstone.js';

export { cs, csTools, dicomLoader };
export const {
  Enums, RenderingEngine, cache, eventTarget, metaData, setVolumesForViewports, volumeLoader, utilities: csUtils,
} = cs;
export const {
  ToolGroupManager, addTool, annotation, segmentation, Enums: csToolsEnums,
  AngleTool, BrushTool, CrosshairsTool, LengthTool, MagnifyTool, PanTool, RectangleROITool, StackScrollTool, TrackballRotateTool,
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

// 'Pointer' is the plain mouse: the left button changes nothing on the image
export function setTool(name) {
  const group = state.toolGroup;
  if (name !== 'Pointer' && !state.tools.includes(name)) return;
  // slides have no engine tool group: their own canvas reads state.tool
  state.tools.forEach((t) => group?.setToolPassive(t));
  if (group && name !== 'Pointer') group.setToolActive(name, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  state.tool = name;
  document.dispatchEvent(new CustomEvent('omni-tool', { detail: name }));
  document.querySelectorAll('button[data-tool]').forEach((b) => {
    b.classList.toggle('on', b.dataset.tool === name);
    b.setAttribute('aria-pressed', String(b.dataset.tool === name));
  });
}

// a second click on the tool in use puts it down again
export const activateTool = (name) => setTool(state.tool === name ? 'Pointer' : name);

export const primaryTool = () => state.tool ?? 'Pointer';
