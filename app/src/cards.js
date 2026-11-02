import { icon } from './icons.js';

// the bridge accepts exactly these codes; the wording differs because CT findings are lymph nodes
const REASONS = {
  breast: [
    ['normal-tissue', 'Normal tissue / background'], ['vessel', 'Vessel'], ['lymph-node', 'Lymph node'],
    ['benign', 'Benign finding (cyst, fibroadenoma…)'], ['artefact', 'Artefact'], ['implant', 'Implant'],
    ['outside-breast', 'Outside the breast'], ['duplicate', 'Same lesion as another finding'], ['other', 'Other (write a comment)'],
  ],
  CT: [
    ['normal-tissue', 'Not a node: normal tissue or another structure'], ['vessel', 'Vessel'], ['artefact', 'Artefact'],
    ['duplicate', 'Same node as another finding'], ['other', 'Other (write a comment)'],
  ],
};
const STATE = { accept: 'Accepted', reject: 'Rejected', adjust: 'Adjusted', added: 'Added by you' };
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function act(cls, iconName, text, on, handler) {
  const b = node('button', `act ${cls}${on ? ' on' : ''}`);
  b.innerHTML = icon(iconName, 16);
  b.append(text);
  b.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
  return b;
}

function confidence(i) {
  const row = node('div', 'conf');
  if (i.confidence_hidden) row.textContent = 'AI confidence appears after your decision';
  else if (i.confidence == null) row.textContent = 'AI confidence not provided by the model';
  else {
    const pct = Math.round(i.confidence * 100);
    row.append('AI confidence', node('span', 'meter'), `${pct}%`);
    row.querySelector('.meter').innerHTML = `<i style="width:${pct}%"></i>`;
  }
  return row;
}

export function card(i, view, on) {
  const ai = i.source === 'ai';
  const c = node('div', `card ${ai ? 'ai' : 'reader'} ${i.decision ?? 'open'}${view.active ? ' active' : ''}`);
  c.dataset.key = i.key;
  const top = node('div', 'top');
  const what = node('div', 'what');
  what.append(node('div', 'name', ai ? capital(i.label) : 'Missed by the AI'), node('div', 'meta where', view.where), node('div', 'meta size', view.size));
  const chip = view.saving ? ['saving', 'Saving…'] : [i.decision ?? 'open', STATE[i.decision] ?? 'To review'];
  top.append(node('span', 'num', i.title), what, node('span', `state ${chip[0]}`, chip[1]));
  c.append(top);

  const row = node('div', 'actions');
  if (ai) {
    row.append(act('accept', 'check', 'Accept', i.decision === 'accept', on.accept));
    row.append(act('reject', 'close', 'Reject', i.decision === 'reject' || view.rejecting, on.reject));
  }
  if (i.kind !== 'mask3d') {
    row.append(view.editing ? act('adjust on', 'check', 'Done', false, on.done) : act('adjust', 'adjust', 'Adjust', i.decision === 'adjust', on.adjust));
  }
  if (!ai) row.append(act('quiet', 'trash', 'Remove', false, on.remove));
  c.append(row);

  if (view.editing) c.append(node('div', 'hint', 'Drag the corners of the box on the image. Changes are saved as you go.'));
  if (ai && (view.rejecting || i.decision === 'reject')) {
    const reason = node('select', i.reason ? '' : 'needed');
    reason.add(new Option('Reason for rejecting (required)', ''));
    REASONS[view.modality === 'CT' ? 'CT' : 'breast'].forEach(([v, t]) => reason.add(new Option(t, v)));
    reason.value = i.reason ?? '';
    reason.addEventListener('click', (e) => e.stopPropagation());
    reason.addEventListener('change', () => reason.value && on.reason(reason.value));
    c.append(reason);
  }
  if (i.decision) {
    const note = node('textarea');
    note.rows = 1;
    note.maxLength = 2000;
    note.placeholder = 'Comment (optional)';
    note.value = i.comment ?? '';
    note.addEventListener('click', (e) => e.stopPropagation());
    note.addEventListener('blur', () => note.value !== (i.comment ?? '') && on.comment(note.value));
    c.append(note);
  }
  if (ai) c.append(confidence(i));
  c.addEventListener('click', on.select);
  return c;
}
