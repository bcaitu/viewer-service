import { setPressed } from '../core/engine.js';
import { authHeader, reopenWith } from '../core/session.js';
import { icon } from '../core/icons.js';
import { showTags } from './tags.js';
import { ageOf, longDate, setActive } from '../screen/panes.js';
import { layers, toggleLayer } from '../screen/layers.js';
import { scanDate } from '../slide/slide.js';
import { slideUrl } from '../slide/slidetiles.js';

const $ = (s) => document.querySelector(s);
const first = (d, tag) => d?.[tag]?.Value?.[0];
const person = (v) => (v && typeof v === 'object' ? v.Alphabetic : v) ?? '';
const date = longDate;

function header(d) {
  const facts = [
    ['Patient', person(first(d, '00100010')) || 'Anonymised'],
    ['Patient ID', first(d, '00100020')],
    ['Birth date', date(first(d, '00100030'))],
    ['Age', ageOf(first(d, '00101010'), first(d, '00100030'), first(d, '00080020'))],
    ['Sex', first(d, '00100040')],
    ['Study date', date(first(d, '00080020'))],
    ['Study', first(d, '00081030')],
    ['Accession', first(d, '00080050')],
    ['Institution', first(d, '00080080')],
    ['Scanner', [first(d, '00080070'), first(d, '00081090')].filter(Boolean).join(' ')],
  ];
  $('#study-sum').textContent = [facts[0][1], facts[4][1] && `Sex ${facts[4][1]}`, facts[3][1] && `${facts[3][1].replace(' years', ' y')}`,
    facts[5][1] && `Study ${facts[5][1]}`].filter(Boolean).join(' · ');
  showFacts(facts);
}

function showFacts(facts) {
  $('#study-facts').replaceChildren(...facts.flatMap(([k, v]) => [
    Object.assign(document.createElement('dt'), { textContent: k }),
    Object.assign(document.createElement('dd'), { textContent: v || '—' }),
  ]));
}

async function preview(box, series, instance) {
  const r = await fetch(`/dicom-web/studies/${series.studyUid}/series/${series.seriesUid}/instances/${instance.sop}/rendered?viewport=96,96`, {
    headers: { Accept: 'image/jpeg', ...authHeader() },
  }).catch(() => null);
  if (!r?.ok) return;
  const img = new Image();
  img.alt = '';
  img.src = URL.createObjectURL(await r.blob());
  box.replaceChildren(img);
}

function paintEye(b, on) {
  setPressed(b, on);
  b.innerHTML = icon(on ? 'ai' : 'eyeoff', 18);
  b.closest?.('.sitem')?.classList.toggle('off', !on);
}

document.addEventListener('omni-layer', (e) => {
  document.querySelectorAll(`.eye[data-layer="${e.detail.name}"]`).forEach((b) => paintEye(b, e.detail.on));
});

function opacityControl(set, start = 35, what = 'AI segmentation') {
  const row = document.createElement('label');
  row.className = 'srange';
  row.innerHTML = `<span>Opacity</span><input type="range" min="0" max="100" value="${start}" aria-label="${what} opacity"><b>${start} %</b>`;
  const input = row.querySelector('input');
  input.addEventListener('input', () => {
    row.querySelector('b').textContent = `${input.value} %`;
    set(Number(input.value) / 100);
  });
  return row;
}

function item({ title, sub, glyph, series, instances, layer, onPick, muted, control }) {
  const n = document.createElement('div');
  n.className = `sitem${muted ? ' muted' : ''}`;
  n.innerHTML = `<div class="srow"><div class="thumb">${icon(glyph, 20)}</div><div class="sinfo"><div class="sname"></div><div class="ssub"></div></div></div>`;
  if (control) n.append(control);
  if (instances.length) n.insertAdjacentHTML('beforeend', `<button class="tagbtn">${icon('chevron', 14)}<span>DICOM tags</span></button><div class="tags" hidden></div>`);
  n.querySelector('.sname').textContent = title;
  n.querySelector('.ssub').textContent = sub;
  if (glyph !== 'layers' && series) preview(n.querySelector('.thumb'), series, instances[Math.floor(instances.length / 2)]);
  if (layer) {
    const b = document.createElement('button');
    b.className = 'eye';
    b.dataset.layer = layer;
    b.setAttribute('aria-label', `Show or hide ${title}`);
    paintEye(b, layers[layer]);
    b.addEventListener('click', (e) => { e.stopPropagation(); toggleLayer(layer); });
    n.querySelector('.srow').append(b);
  }
  if (onPick) {
    n.querySelector('.srow').classList.add('pick');
    n.querySelector('.srow').addEventListener('click', onPick);
  }
  const tags = n.querySelector('.tags');
  n.querySelector('.tagbtn')?.addEventListener('click', () => {
    tags.hidden = !tags.hidden;
    n.classList.toggle('open', !tags.hidden);
    if (!tags.hidden && !tags.childElementCount) showTags(tags, instances);
  });
  return n;
}

function flash(id) {
  setActive(id);
  const pane = document.getElementById(`vp-${id}`);
  pane?.classList.remove('flash');
  requestAnimationFrame(() => pane?.classList.add('flash'));
}

export function startStudy({ series, volume, scanUid, segUid, segHome, segAway, panes, aiName, segOpacity }) {
  const images = series.filter((s) => s.modality !== 'SEG');
  header(images[0]?.instances[0]?.json ?? series[0]?.instances[0]?.json);
  const list = [];
  if (volume) {
    const ordered = [...series].sort((a, b) => (a.modality === 'SEG') - (b.modality === 'SEG') || (a.number ?? 0) - (b.number ?? 0) || a.seriesUid.localeCompare(b.seriesUid));
    for (const s of ordered) {
      const n = s.instances.length;
      if (s.seriesUid === segUid) {
        list.push(item({ title: 'AI segmentation', sub: s.description || 'DICOM SEG', glyph: 'layers', series: s, instances: s.instances, layer: 'seg', control: segOpacity && opacityControl(segOpacity) }));
      } else if (segHome && s.seriesUid === segAway) {
        list.push(item({ title: 'AI segmentation', sub: 'drawn on another series · click to open', glyph: 'layers', series: s, instances: s.instances, muted: true, onPick: () => reopenWith({ series: segHome }) }));
      } else if (s.seriesUid === scanUid) {
        list.push(item({ title: `${s.modality} · Series ${s.number ?? '—'}`, sub: `${s.description || 'Scan'} · ${n} images`, glyph: 'file', series: s, instances: s.instances, layer: 'scan' }));
      } else {
        const openable = ['CT', 'MR'].includes(s.modality);
        list.push(item({ title: `${s.modality} · Series ${s.number ?? '—'}`, sub: `${s.description || ''} · ${n} images · ${openable ? 'click to open' : 'not displayed'}`, glyph: 'file', series: s, instances: s.instances, muted: !openable, onPick: openable ? () => reopenWith({ series: s.seriesUid }) : undefined }));
      }
    }
  } else {
    if (aiName) list.push(item({ title: 'AI findings (boxes)', sub: aiName, glyph: 'layers', instances: [], layer: 'marks' }));
    panes.filter((p) => p.inst).forEach((p) => list.push(item({
      title: p.title, sub: `${p.series.modality} · ${p.inst.json?.['00280011']?.Value?.[0] ?? '?'} × ${p.inst.json?.['00280010']?.Value?.[0] ?? '?'} px`,
      glyph: 'file', series: p.series, instances: [p.inst], onPick: () => flash(p.id),
    })));
  }
  $('#files').replaceChildren(...list);
}

async function slideThumb(box, s) {
  const r = await fetch(`${slideUrl(s)}/overview?size=128`, { headers: authHeader() }).catch(() => null);
  if (!r?.ok) return;
  const img = new Image();
  img.alt = '';
  img.src = URL.createObjectURL(await r.blob());
  box.replaceChildren(img);
}

export function startSlideStudy(slides, aiName, heat) {
  const s = slides[0] ?? {};
  $('#study-sum').textContent = `Histopathology · ${slides.length} slide${slides.length === 1 ? '' : 's'}`;
  showFacts([
    ['Slides', String(slides.length)], ['Scanner', s.scanner], ['Scan magnification', s.magnification && `${s.magnification}×`],
    ['Resolution', s.mpp && `${s.mpp.toFixed(4)} µm per pixel`], ['Scanned', scanDate(s)],
  ]);
  const control = heat && opacityControl(heat.set, Math.round(heat.start * 100), 'AI heatmap');
  const list = aiName ? [item({ title: heat ? 'AI heatmap' : 'AI findings (boxes)', sub: aiName, glyph: 'layers', instances: [], layer: 'marks', control })] : [];
  slides.forEach((sl, n) => {
    const node = item({
      title: sl.name || `Slide ${n + 1}`, glyph: 'file', instances: [], onPick: () => flash(`SL${n}`),
      sub: `${sl.width.toLocaleString('en')} × ${sl.height.toLocaleString('en')} px${sl.magnification ? ` · ${sl.magnification}×` : ''}`,
    });
    slideThumb(node.querySelector('.thumb'), sl);
    list.push(node);
  });
  $('#files').replaceChildren(...list);
}
