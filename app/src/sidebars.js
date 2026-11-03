// the study panel and the findings panel are resized by dragging their inner edge; widths are remembered per browser
const KEY = 'omni-panels';
const LIMITS = { side: [170, 420, 228], panel: [280, 560, 340] };
const store = (fn) => { try { return fn(window.localStorage); } catch { return null; } };
let queued = false;

function refit() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; window.dispatchEvent(new Event('resize')); });
}

export function wireSidebars() {
  const main = document.querySelector('main');
  const widths = store((s) => JSON.parse(s.getItem(KEY) ?? '{}')) ?? {};
  const set = (which, px) => {
    const [lo, hi] = LIMITS[which];
    widths[which] = Math.round(Math.min(hi, Math.max(lo, px)));
    main.style.setProperty(which === 'side' ? '--side-w' : '--panel-w', `${widths[which]}px`);
  };
  const save = () => store((s) => s.setItem(KEY, JSON.stringify(widths)));
  Object.keys(LIMITS).forEach((k) => { if (widths[k]) set(k, widths[k]); });
  [['side', '#side'], ['panel', '#panel']].forEach(([which, selector]) => {
    const host = document.querySelector(selector);
    const edge = document.createElement('div');
    edge.className = `pedge ${which}`;
    edge.title = 'Drag to resize · double-click for the default width';
    host.append(edge);
    edge.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const start = e.clientX;
      const from = host.getBoundingClientRect().width;
      document.body.classList.add('resizing-col');
      main.style.transition = 'none';
      const move = (ev) => { set(which, which === 'side' ? from + ev.clientX - start : from - (ev.clientX - start)); refit(); };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        document.body.classList.remove('resizing-col');
        main.style.transition = '';
        save();
        refit();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    edge.addEventListener('dblclick', () => { set(which, LIMITS[which][2]); save(); refit(); });
  });
}
