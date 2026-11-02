// one switch per layer, shared by the toolbar and the study panel so the two never disagree
export const layers = { scan: true, seg: true, marks: true };
const apply = {};

export function registerLayer(name, fn) {
  apply[name] = fn;
}

export function setLayer(name, on) {
  layers[name] = on;
  apply[name]?.(on);
  document.dispatchEvent(new CustomEvent('omni-layer', { detail: { name, on } }));
  return on;
}

export const toggleLayer = (name) => setLayer(name, !layers[name]);
