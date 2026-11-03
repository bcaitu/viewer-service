import { UserError, dicomLoader } from './engine.js';
import { authHeader } from './session.js';

const ROOT = '/dicom-web';
const VIEW_CODES = { 'SCT:399162004': 'CC', 'SCT:399368009': 'MLO', 'SRT:R-10242': 'CC', 'SRT:R-10226': 'MLO' };
const infoById = new Map();

const first = (d, tag) => d?.[tag]?.Value?.[0];
const all = (d, tag) => d?.[tag]?.Value ?? [];
const num = (v) => (v == null || v === '' ? null : Number(v));

async function get(path, accept = 'application/dicom+json') {
  const r = await fetch(`${ROOT}${path}`, { headers: { Accept: accept, ...authHeader() } });
  if (r.status === 401 || r.status === 403) throw new UserError('this viewer link has expired or belongs to another study; open the study again from OmniMammo');
  if (!r.ok) throw new UserError(`the image server answered ${r.status}`);
  return r;
}

function view(d) {
  const code = first(d, '00540220');
  const coded = code && VIEW_CODES[`${first(code, '00080102')}:${first(code, '00080100')}`];
  const side = first(d, '00200062') || first(d, '00200060');
  const position = first(d, '00185101') || coded;
  return side && position ? `${side}${position}` : null;
}

function describe(d) {
  return {
    sop: first(d, '00080018'),
    number: num(first(d, '00200013')),
    frames: num(first(d, '00280008')) || 1,
    view: view(d),
    side: first(d, '00200062') || first(d, '00200060') || null,
    pixelSpacing: all(d, '00280030').map(Number),
    imagerSpacing: all(d, '00181164').map(Number),
    magnification: num(first(d, '00181114')),
    // ultrasound keeps its scale per region of the image; unit code 3 is centimetres
    regions: all(d, '00186011').map((r) => ({
      x0: num(first(r, '00186018')), y0: num(first(r, '0018601A')), x1: num(first(r, '0018601C')), y1: num(first(r, '0018601E')),
      ux: num(first(r, '00186024')), uy: num(first(r, '00186026')), dx: num(first(r, '0018602C')), dy: num(first(r, '0018602E')),
    })).filter((r) => r.ux === 3 && r.uy === 3 && r.dx > 0 && r.dy > 0),
    referencedSeries: first(first(d, '00081115'), '0020000E') ?? null,
    json: d,
  };
}

export async function loadStudy(studyUids) {
  const series = [];
  for (const studyUid of studyUids) {
    for (const s of await (await get(`/studies/${studyUid}/series`)).json()) {
      const seriesUid = first(s, '0020000E');
      const metadata = await (await get(`/studies/${studyUid}/series/${seriesUid}/metadata`)).json();
      const instances = metadata.map(describe).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
      series.push({
        studyUid, seriesUid, instances,
        modality: first(s, '00080060'),
        number: num(first(s, '00200011')),
        description: first(s, '0008103E') ?? '',
      });
    }
  }
  return series;
}

export function imageIds(series, instance) {
  return Array.from({ length: instance.frames }, (_, f) => {
    const id = `wadors:${location.origin}${ROOT}/studies/${series.studyUid}/series/${series.seriesUid}/instances/${instance.sop}/frames/${f + 1}`;
    dicomLoader.wadors.metaDataManager.add(id, instance.json);
    infoById.set(id, { ...instance, frame: f + 1, series });
    return id;
  });
}

export const info = (imageId) => infoById.get(imageId);

export async function fetchInstance(series, instance) {
  const r = await get(`/studies/${series.studyUid}/series/${series.seriesUid}/instances/${instance.sop}`,
    'multipart/related; type="application/dicom"; transfer-syntax=*');
  const bytes = new Uint8Array(await r.arrayBuffer());
  const boundary = /boundary="?([^";]+)"?/i.exec(r.headers.get('Content-Type') ?? '')?.[1];
  if (!boundary) return bytes.buffer;
  // latin1 keeps one character per byte, so text offsets are byte offsets
  const text = new TextDecoder('latin1').decode(bytes);
  const start = text.indexOf('\r\n\r\n', text.indexOf(`--${boundary}`)) + 4;
  const end = text.indexOf(`\r\n--${boundary}`, start);
  return bytes.slice(start, end).buffer;
}
