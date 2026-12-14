import { layers } from '../screen/layers.js';

const CALM = ['normal', 'benign'];

export function percent(p) {
  if (p >= 0.995) return '>99%';
  if (p < 0.005) return '<1%';
  return `${Math.round(p * 100)}%`;
}

export const verdictText = (r) => {
  const result = String(r.result ?? 'no result');
  return typeof r.confidence === 'number' ? `${result} · ${percent(r.confidence)}` : result;
};

export const isCalm = (r) => CALM.includes(String(r.result ?? '').toLowerCase());

export function verdictBadges(rows, panes) {
  for (const p of panes) {
    const sop = p.inst?.sop;
    const row = sop && rows.find((r) => (r.sops ?? []).includes(sop));
    const head = p.pane?.querySelector('.vhead');
    if (!row || !head) continue;
    const badge = document.createElement('span');
    badge.className = `vclass ${isCalm(row) ? 'calm' : 'alert'}${row.disagreement ? ' differs' : ''}`;
    const breast = row.scope === 'breast';
    badge.textContent = breast ? `${row.label} · ${verdictText(row)}` : verdictText(row);
    const what = breast
      ? 'one result for the whole breast, from its CC and MLO read together; the same on both views'
      : 'one result for this image';
    badge.dataset.tip = `${row.label}: ${what}. A separate model from the boxes${row.disagreement ? `. Note: ${row.disagreement}` : ''}`;
    badge.hidden = !layers.marks;
    head.querySelector('.vlet')?.after(badge);
  }
  document.addEventListener('omni-layer', (e) => {
    if (e.detail.name === 'marks') document.querySelectorAll('.vclass').forEach((b) => { b.hidden = !e.detail.on; });
  });
}
