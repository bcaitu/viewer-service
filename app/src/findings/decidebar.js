const ORDER = ['accept', 'correct', 'reject', 'uncertain'];
let bar = null;
let hiddenFor = null;
let shownFor = null;

function busy() {
  const tool = document.body.dataset.segtool;
  const preview = document.querySelector('#segbar .sbpreview');
  return (tool && tool !== 'navigate') || (preview && !preview.hidden) || document.body.classList.contains('scan-only') || document.body.classList.contains('no-panel');
}

function place() {
  const g = document.getElementById('grid').getBoundingClientRect();
  const pad = parseFloat(document.getElementById('grid').style.paddingLeft) || 0;
  bar.style.left = `${Math.round(g.left + pad + (g.width - pad) / 2)}px`;
  bar.style.top = `${Math.round(g.bottom - 14)}px`;
}

function refresh() {
  const card = document.querySelector('#panel .card.active');
  const key = card?.dataset.key ?? null;
  if (key !== shownFor) { hiddenFor = null; shownFor = key; }
  const options = card ? ORDER.map((v) => card.querySelector(`.choice .opt.${v}`)).filter(Boolean) : [];
  if (!options.length || hiddenFor === key || busy()) { bar.hidden = true; return; }
  const num = card.querySelector('.num');
  const badge = Object.assign(document.createElement('span'), { className: 'dnum', textContent: num?.textContent ?? '' });
  if (num) { const s = getComputedStyle(num); Object.assign(badge.style, { background: s.backgroundColor, color: s.color }); }
  const name = Object.assign(document.createElement('span'), { className: 'dname', textContent: card.querySelector('.name')?.textContent ?? '' });
  const buttons = options.map((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `dopt ${o.className.replace('opt', '').trim()}`;
    b.innerHTML = o.innerHTML;
    b.title = o.title;
    b.addEventListener('click', () => { o.click(); requestAnimationFrame(refresh); });
    return b;
  });
  const shut = Object.assign(document.createElement('button'), { type: 'button', className: 'dclose', textContent: '×', title: 'Hide until another finding is selected' });
  shut.addEventListener('click', () => { hiddenFor = key; bar.hidden = true; });
  bar.replaceChildren(badge, name, ...buttons, shut);
  bar.hidden = false;
  place();
}

export function wireDecideBar() {
  bar = Object.assign(document.createElement('div'), { id: 'decidebar', hidden: true });
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Decision for the selected finding');
  document.body.append(bar);
  const soon = () => requestAnimationFrame(refresh);
  new MutationObserver(soon).observe(document.getElementById('panel'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  ['omni-segtool', 'omni-editing', 'omni-segpreview'].forEach((ev) => document.addEventListener(ev, soon));
  new MutationObserver(soon).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-segtool'] });
  window.addEventListener('resize', () => !bar.hidden && place());
}
