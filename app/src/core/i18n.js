import { RU, RU_PATTERNS, RU_PIECES } from '../i18n/ru.js';

const LANGS = { ru: { words: RU, patterns: RU_PATTERNS, pieces: RU_PIECES } };
const KEY = 'omni-lang';
const ATTRS = ['title', 'data-tip', 'aria-label', 'placeholder'];
const KEEP = '.tags, script, style, textarea, input, kbd, [data-keep-lang]';
const KEEP_LABELS = '.tags, script, style, [data-keep-lang]';

const store = (fn) => { try { return fn(window.localStorage); } catch { return null; } };

export const language = () => {
  const chosen = store((s) => s.getItem(KEY));
  const asked = new URLSearchParams(location.search).get('lang');
  const lang = chosen || asked || 'en';
  return LANGS[lang] ? lang : 'en';
};

export function setLanguage(lang) {
  store((s) => s.setItem(KEY, lang));
  location.reload();
}

let dict = null;
const cache = new Map();

function translate(text) {
  const core = text.replace(/\s+/g, ' ').trim();
  if (!core || !/[A-Za-z]/.test(core)) return null;
  if (cache.has(core)) return cache.get(core);
  let out = dict.words[core] ?? null;
  if (out == null) {
    for (const [re, to] of dict.patterns) {
      const m = core.match(re);
      if (m) { out = typeof to === 'function' ? to(m, (s) => translate(s) ?? s) : core.replace(re, to); break; }
    }
  }
  if (out == null && core.length > 3) {
    let s = core;
    for (const [from, to] of dict.pieces) if (s.includes(from)) s = s.split(from).join(to);
    if (s !== core) out = s;
  }
  cache.set(core, out);
  return out;
}

const tr = (s) => (dict ? translate(s) ?? s : s);
export const t = tr;

function textNode(n) {
  if (n.parentElement?.closest(KEEP)) return;
  const out = translate(n.textContent);
  if (out != null && out !== n.textContent.trim()) {
    const lead = n.textContent.match(/^\s*/)[0];
    const tail = n.textContent.match(/\s*$/)[0];
    n.textContent = lead + out + tail;
  }
}

function element(el) {
  if (el.closest(KEEP_LABELS)) return;
  ATTRS.forEach((a) => {
    const v = el.getAttribute(a);
    const out = v && translate(v);
    if (out != null && out !== v) el.setAttribute(a, out);
  });
}

function walk(root) {
  if (root.nodeType === Node.TEXT_NODE) { textNode(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  element(root);
  root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(',')).forEach(element);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) textNode(w.currentNode);
}

export function startLanguage() {
  const lang = language();
  document.documentElement.lang = lang;
  if (lang === 'en') return;
  dict = LANGS[lang];
  walk(document.body);
  new MutationObserver((changes) => changes.forEach((c) => {
    if (c.type === 'characterData') textNode(c.target);
    else if (c.type === 'attributes') element(c.target);
    else c.addedNodes.forEach(walk);
  })).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
