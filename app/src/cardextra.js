import { icon } from './icons.js';
import { STATIONS, stationOf } from './facts.js';

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function button(cls, glyph, text, tip, handler) {
  const b = node('button', cls);
  b.type = 'button';
  b.innerHTML = icon(glyph, 14);
  b.append(text);
  if (tip) b.title = tip;
  b.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
  return b;
}

// a merged-nodes warning carries its fix: split the finding, in the segment editor, with a preview first
export function flagChip(i, text, on) {
  const chip = node('div', 'flag');
  chip.innerHTML = icon('warn', 13);
  chip.append(node('span', '', text));
  const parts = i.geometry?.pipeline?.sub_node_count;
  if (i.source === 'ai' && /merged/i.test(text) && parts > 1) {
    chip.append(button('mini fix', 'scissors', `Split into ${parts}`, 'Preview the split in the segment editor; each part becomes its own finding', () => on.split(parts)));
  }
  return chip;
}

// CT and MRI lesions: where to look, and for CT nodes the station the doctor agrees with
export function volumeRow(i, modality, on) {
  const row = node('div', 'vrow');
  row.append(
    button('mini', 'target', 'Centre', 'Show the middle of the lesion in every plane', on.centre),
    button('mini', 'layers', 'Largest slice', 'Show the axial slice where the lesion is widest — the axes are measured there', on.largest),
  );
  if (modality === 'CT') {
    const label = node('label', 'station');
    label.append('Station ');
    const sel = node('select');
    sel.setAttribute('aria-label', 'IASLC station');
    sel.add(new Option('—', ''));
    STATIONS.forEach(([code, desc]) => sel.add(new Option(`${code} · ${desc}`, code)));
    sel.value = stationOf(i) ?? '';
    sel.addEventListener('click', (e) => e.stopPropagation());
    sel.addEventListener('change', () => on.station(sel.value || null));
    label.append(sel);
    const ai = i.geometry?.pipeline?.station_code;
    if (i.station && ai && i.station !== ai) label.append(node('span', 'was', `AI: ${ai}`));
    row.append(label);
  }
  return row;
}
