// 3D looks as [value, red, green, blue, opacity] points; CT in Hounsfield units, MRI from the scan's own percentiles (q)
const CT = [
  ['glass', 'See-through body (lesions)', () => [[-200, 0, 0, 0, 0], [-50, 0.8, 0.55, 0.45, 0], [100, 0.85, 0.6, 0.5, 0.02], [250, 0.95, 0.9, 0.8, 0.06], [700, 1, 1, 0.95, 0.35]]],
  ['bone', 'Bone', () => [[150, 0, 0, 0, 0], [250, 0.85, 0.7, 0.55, 0.1], [400, 0.95, 0.88, 0.75, 0.45], [1000, 1, 0.98, 0.92, 0.8]]],
  ['soft', 'Soft tissue', () => [[-150, 0, 0, 0, 0], [-50, 0.75, 0.45, 0.35, 0], [40, 0.85, 0.5, 0.4, 0.12], [120, 0.95, 0.65, 0.55, 0.3], [400, 1, 0.95, 0.9, 0.6]]],
  ['lung', 'Lung', () => [[-950, 0, 0, 0, 0], [-850, 0.55, 0.7, 0.9, 0.03], [-650, 0.65, 0.8, 0.95, 0.07], [-450, 0.7, 0.8, 0.95, 0.04], [-300, 0, 0, 0, 0]]],
  ['vessels', 'Vessels (contrast)', () => [[100, 0, 0, 0, 0], [160, 0.75, 0.15, 0.1, 0.15], [300, 1, 0.35, 0.25, 0.55], [500, 1, 0.9, 0.85, 0.6]]],
  ['skin', 'Skin surface', () => [[-600, 0, 0, 0, 0], [-350, 0.9, 0.72, 0.62, 0.6], [3000, 0.9, 0.72, 0.62, 0.6]]],
  ['mip', 'MIP (brightest along each ray)', (q) => [[-150, 0, 0, 0, 0], [350, 0.7, 0.7, 0.7, 1], [1300, 1, 1, 1, 1], [q.max, 1, 1, 1, 1]], true],
];
const MR = [
  ['glass', 'See-through body (lesions)', (q) => [[q.p75, 0.3, 0.3, 0.3, 0], [q.p95, 0.75, 0.75, 0.75, 0.02], [q.p998, 1, 1, 1, 0.3]]],
  ['bright', 'Bright tissue (enhancement)', (q) => [[q.p97, 0, 0, 0, 0], [q.p99, 0.9, 0.9, 0.85, 0.15], [q.p999, 1, 1, 1, 0.6]]],
  ['dense', 'Dense tissue', (q) => [[q.p60, 0, 0, 0, 0], [q.p75, 0.6, 0.6, 0.6, 0.05], [q.p95, 0.85, 0.85, 0.85, 0.2], [q.p999, 1, 1, 1, 0.5]]],
  ['skin', 'Skin surface', (q) => [[q.p70, 0, 0, 0, 0], [q.p75, 0.85, 0.75, 0.7, 0.6], [q.max, 0.85, 0.75, 0.7, 0.6]]],
  ['mip', 'MIP (brightest along each ray)', (q) => [[q.p60, 0, 0, 0, 0], [q.p999, 1, 1, 1, 1], [q.max, 1, 1, 1, 1]], true],
];

export const looksFor = (modality) => (modality === 'CT' ? CT : MR).map(([name, label, make, mip]) => ({ name, label, make, mip: !!mip }));

// picking a window for the slices also moves the 3D view to the look that shows the same tissue
export const LOOK_FOR_WINDOW = {
  'Soft tissue': 'soft', Mediastinum: 'soft', Liver: 'soft', Brain: 'soft', Lung: 'lung', Bone: 'bone',
  'Auto: bright (enhancement)': 'bright',
};
