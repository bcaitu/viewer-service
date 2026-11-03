import { icon } from './icons.js';

const $ = (s) => document.querySelector(s);
let toastTimer;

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
}

export function header(context, ai) {
  const decided = ai.filter((i) => i.decision).length;
  $('#pcount').textContent = ai.length;
  modelLine(context.ai);
  $('#pbar').style.width = ai.length ? `${(100 * decided) / ai.length}%` : '0';
  $('.progress').classList.toggle('done', ai.length > 0 && decided === ai.length);
  $('#plabel').textContent = !ai.length ? '' : decided === ai.length ? `All ${ai.length} findings reviewed` : `${decided} of ${ai.length} reviewed`;
  $('#reviewer').textContent = `Reviewer: ${context.reviewer?.name ?? '—'}`;
  $('#notices').replaceChildren(...(context.ai?.warnings ?? []).map((w) => {
    const n = document.createElement('div');
    n.className = 'notice';
    n.innerHTML = icon('warn', 16);
    n.append(w);
    return n;
  }));
}

