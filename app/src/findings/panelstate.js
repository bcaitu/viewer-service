import { sizeOf } from './facts.js';

const MARK = { accept: ' ✓', reject: ' ✗', adjust: ' ✓', uncertain: ' ?', added: '' };
export const FILTERS = {
  all: () => true,
  open: (i) => !i.decision,
  accepted: (i) => ['accept', 'adjust', 'added'].includes(i.decision),
  rejected: (i) => i.decision === 'reject',
};
export const p = {
  items: [], context: null, active: null, editing: null, saving: null, rejecting: new Set(), correcting: new Set(),
  adding: null, volume: false, filter: 'all', sort: 'ai', marks: true,
  opened: performance.now(), focusAt: performance.now(), lastAt: performance.now(),
};
export const $ = (s) => document.querySelector(s);

export function titled() {
  let ai = 0;
  let reader = 0;
  const list = p.items.map((i) => {
    const title = i.source === 'ai' ? `F${++ai}` : `R${++reader}`;
    const conf = i.confidence != null ? ` ${(i.confidence * 100).toFixed(0)}%` : '';
    const visible = (p.marks && FILTERS[p.filter](i)) || p.editing === i.key;
    return { ...i, title, onImage: `${title}${MARK[i.decision] ?? ''}${conf}`, visible };
  });
  return p.sort === 'size' ? [...list].sort((a, b) => sizeOf(b) - sizeOf(a)) : list;
}

export function clearPending(i) {
  p.rejecting.delete(i.key);
  p.correcting.delete(i.key);
}

