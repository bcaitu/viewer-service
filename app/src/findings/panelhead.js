import { icon } from '../core/icons.js';
import { isCalm, verdictText } from './verdicts.js';

const $ = (s) => document.querySelector(s);
let toastTimer;
let fragmentAt = -1;

export function toast(text) {
  const t = $('#toast');
  t.innerHTML = icon('check', 15);
  t.append(text);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

export function showError(text) {
  $('#error').hidden = !text;
  $('#error').textContent = text;
}

function modelLine(ai) {
  const box = $('#pmodel');
  box.replaceChildren();
  if (!ai) { box.textContent = 'No AI result for this study yet'; return; }
  const version = String(ai.version ?? '').trim();
  const known = version && !['unknown', 'none', 'null'].includes(version.toLowerCase());
  box.append(`${ai.model ?? 'Unnamed model'} · ${known ? `version ${version}` : 'version not recorded'}`);
  box.title = Object.entries(ai.details ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (!known) {
    const warn = document.createElement('div');
    warn.className = 'modelwarn';
    warn.textContent = 'Decisions on this study cannot be traced to an exact model version.';
    box.append(warn);
  }
  box.after(verdicts(ai.classification ?? []));
}

function verdicts(rows) {
  const list = document.createElement('div');
  list.className = 'verdicts';
  list.id = 'pverdicts';
  $('#pverdicts')?.remove();
  if (!rows.length) return list;
  const head = document.createElement('div');
  head.className = 'verdicthead';
  head.textContent = 'Classification (separate model from the boxes)';
  list.append(head);
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = `verdict ${isCalm(r) ? 'calm' : 'alert'}`;
    const name = document.createElement('span');
    name.textContent = r.label;
    const value = document.createElement('b');
    value.textContent = verdictText(r);
    row.append(name, value);
    list.append(row);
    if (r.disagreement) {
      const warn = document.createElement('div');
      warn.className = 'verdictwarn';
      warn.innerHTML = icon('warn', 13);
      warn.append(`${r.label}: ${r.disagreement}`);
      list.append(warn);
    }
  }
  return list;
}

function speckNotice(w, specks) {
  const n = document.createElement('div');
  n.className = 'notice';
  n.innerHTML = icon('warn', 16);
  const list = specks?.() ?? [];
  const body = document.createElement('div');
  const mm3 = list.reduce((s, f) => s + f.mm3, 0);
  body.textContent = list.length
    ? `${list.length} tiny fragments of the AI segmentation (each under 30 voxels, ${Math.round(mm3)} mm³ together) are not listed as findings. They are shown in purple but are not reviewed and do not change any finding's size or volume.`
    : w;
  n.append(body);
  if (list.length) {
    const show = document.createElement('button');
    show.className = 'mini';
    const label = () => { show.textContent = fragmentAt < 0 ? 'Show the fragments one by one' : `Fragment ${fragmentAt + 1} of ${list.length} · show next`; };
    label();
    show.addEventListener('click', (e) => { e.stopPropagation(); fragmentAt = (fragmentAt + 1) % list.length; list[fragmentAt].show(); label(); });
    body.append(document.createElement('br'), show);
  }
  return n;
}

export function header(context, ai, specks) {
  const decided = ai.filter((i) => i.decision).length;
  $('#pcount').textContent = ai.length;
  modelLine(context.ai);
  $('#pbar').style.width = ai.length ? `${(100 * decided) / ai.length}%` : '0';
  $('.progress').classList.toggle('done', ai.length > 0 && decided === ai.length);
  $('#plabel').textContent = !ai.length ? '' : decided === ai.length ? `All ${ai.length} findings reviewed` : `${decided} of ${ai.length} reviewed`;
  $('#reviewer').textContent = `Reviewer: ${context.reviewer?.name ?? '—'}`;
  const correctable = !ai.length || ai.some((i) => i.kind !== 'heatmap');
  $('.keys').textContent = `A accept · ${correctable ? 'C correct · ' : ''}R reject · U uncertain`;
  $('#notices').replaceChildren(...(context.ai?.warnings ?? []).map((w) => {
    if (/specks smaller than/.test(w)) return speckNotice(w, specks);
    const n = document.createElement('div');
    n.className = 'notice';
    n.innerHTML = icon('warn', 16);
    n.append(w);
    return n;
  }));
}

