let dictionary = null;

const names = () => {
  dictionary ??= fetch(new URL('./dictionary.json', import.meta.url)).then((r) => r.json()).catch(() => ({}));
  return dictionary;
};

const pretty = (tag) => `(${tag.slice(0, 4)},${tag.slice(4)})`;

function text(el) {
  if (!el) return '';
  if (el.BulkDataURI || el.InlineBinary) return '[binary data]';
  if (!el.Value) return '';
  const parts = el.Value.map((v) => (v && typeof v === 'object' ? v.Alphabetic ?? JSON.stringify(v) : String(v)));
  const joined = parts.join(' \\ ');
  return joined.length > 160 ? `${joined.slice(0, 160)}… (${parts.length} values)` : joined;
}

function row(tag, el, dict) {
  const name = dict[tag] ?? (parseInt(tag.slice(0, 4), 16) % 2 ? 'Private tag' : 'Unknown tag');
  if (el.vr === 'SQ') {
    const box = document.createElement('details');
    box.className = 'tag seq';
    box.innerHTML = '<summary><code></code><span class="tname"></span><span class="tval"></span></summary>';
    box.querySelector('code').textContent = pretty(tag);
    box.querySelector('.tname').textContent = name;
    box.querySelector('.tval').textContent = `${el.Value?.length ?? 0} item${el.Value?.length === 1 ? '' : 's'}`;
    (el.Value ?? []).forEach((item, n) => {
      const head = document.createElement('div');
      head.className = 'titem';
      head.textContent = `Item ${n + 1}`;
      box.append(head, ...rows(item, dict, ''));
    });
    return box;
  }
  const line = document.createElement('div');
  line.className = 'tag';
  line.innerHTML = '<code></code><span class="tname"></span><span class="tval"></span>';
  line.querySelector('code').textContent = pretty(tag);
  line.querySelector('.tname').textContent = name;
  line.querySelector('.tval').textContent = text(el);
  line.title = `${name} ${pretty(tag)} ${el.vr ?? ''}`;
  return line;
}

function rows(json, dict, query) {
  const q = query.trim().toLowerCase();
  return Object.keys(json).sort().filter((tag) => !q
    || tag.toLowerCase().includes(q.replace(/[(),]/g, ''))
    || (dict[tag] ?? '').toLowerCase().includes(q)
    || text(json[tag]).toLowerCase().includes(q)).map((tag) => row(tag, json[tag], dict));
}

export async function showTags(host, instances) {
  const dict = await names();
  host.innerHTML = `<div class="tbar"><input type="search" placeholder="Search tags, names or values"><span class="tnav" hidden>
    <button data-step="-1" aria-label="Previous image">‹</button><span class="tat"></span><button data-step="1" aria-label="Next image">›</button></span></div><div class="tlist"></div>`;
  const search = host.querySelector('input');
  let at = 0;
  const draw = () => {
    host.querySelector('.tat').textContent = `Image ${at + 1} / ${instances.length}`;
    const list = rows(instances[at].json, dict, search.value);
    host.querySelector('.tlist').replaceChildren(...(list.length ? list : [Object.assign(document.createElement('div'), { className: 'tnone', textContent: 'No tag matches' })]));
  };
  host.querySelector('.tnav').hidden = instances.length < 2;
  host.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    at = (at + Number(b.dataset.step) + instances.length) % instances.length;
    draw();
  }));
  search.addEventListener('input', draw);
  draw();
}
