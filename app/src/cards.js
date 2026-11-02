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
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function button(cls, glyph, text, handler) {
  const b = node('button', cls);
  b.type = 'button';
  b.innerHTML = icon(glyph, 15);
  b.append(text);
  b.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
  return b;
}

// one answer out of two, like a radio group: a finding can never be accepted and rejected at once
function choice(current, on) {
  const group = node('div', 'choice');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Your decision');
  [['accept', 'check', 'Accept', on.accept], ['reject', 'close', 'Reject', on.reject]].forEach(([value, glyph, text, handler]) => {
    const b = button(`opt ${value}${current === value ? ' on' : ''}`, glyph, text, handler);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(current === value));
    group.append(b);
  });
  return group;
}

export function status(i, view) {
  if (view.saving) return ['saving', 'Saving…'];
  if (i.source !== 'ai') return ['added', 'Added by you'];
  if (view.rejecting && i.decision !== 'reject') return ['needed', 'Reason needed'];
  return {
    accept: ['accept', 'Accepted'], adjust: ['adjust', 'Accepted · box corrected'], reject: ['reject', 'Rejected'],
  }[i.decision] ?? ['open', 'To review'];
}

function facts(rows) {
  const dl = node('dl', 'facts');
  rows.forEach(([k, v, hint]) => {
    const dd = node('dd', '', v);
    if (hint) dd.title = hint;
    dl.append(node('dt', '', k), dd);
  });
  return dl;
}

function boxStep(i, view, on) {
  const step = node('div', 'step');
  if (view.editing) {
    step.append(node('span', 'stext editing', 'Drag the box corners on the image — saved as you go'), button('mini on', 'check', 'Done', on.done));
  } else if (i.source !== 'ai') {
    step.append(node('span', 'stext', 'Your box'), button('mini', 'adjust', 'Edit box', on.fixBox), button('mini quiet', 'trash', 'Remove', on.remove));
  } else if (i.decision === 'adjust') {
    step.append(node('span', 'stext', 'Box corrected'), button('mini', 'adjust', 'Edit', on.fixBox), button('mini quiet', 'rotate', 'Use AI box', on.useAiBox));
  } else {
    step.append(node('span', 'stext', 'AI box fits the lesion'), button('mini', 'adjust', 'Correct box', on.fixBox));
  }
  return step;
}

export function card(i, view, on) {
  const ai = i.source === 'ai';
  const picked = view.rejecting || i.decision === 'reject' ? 'reject' : ['accept', 'adjust'].includes(i.decision) ? 'accept' : null;
  const [tone, label] = status(i, view);
  const c = node('div', `card ${ai ? 'ai' : 'reader'} ${tone}${view.active ? ' active' : ''}`);
  c.dataset.key = i.key;
  const top = node('div', 'top');
  top.append(node('span', 'num', i.title), node('div', 'name', ai ? capital(i.label) : 'Lesion missed by the AI'), node('span', `state ${tone}`, label));
  c.append(top, facts(view.facts));

  if (ai) {
    c.append(node('div', 'ask', 'Your decision'), choice(picked, on));
    if (!picked) c.append(node('div', 'hintline', 'To correct the box, choose Accept first.'));
    if (picked === 'accept') c.append(boxStep(i, view, on));
    if (picked === 'reject') {
      const reason = node('select', i.reason ? '' : 'needed');
      reason.add(new Option('Why is the AI wrong? (required)', ''));
      REASONS[view.modality === 'CT' ? 'CT' : 'breast'].forEach(([v, t]) => reason.add(new Option(t, v)));
      reason.value = i.reason ?? '';
      reason.addEventListener('click', (e) => e.stopPropagation());
      reason.addEventListener('change', () => reason.value && on.reason(reason.value));
      c.append(reason);
      if (!i.reason) c.append(node('div', 'warnline', 'The rejection is saved once you choose a reason.'));
    }
  } else {
    c.append(boxStep(i, view, on));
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
  if (ai) {
    const foot = node('div', 'foot');
    if (i.confidence_hidden) foot.append(node('span', 'conf', 'AI confidence appears after your decision'));
    else if (i.confidence == null) foot.append(node('span', 'conf', 'AI confidence not provided by the model'));
    else {
      const pct = Math.round(i.confidence * 100);
      const conf = node('span', 'conf');
      conf.innerHTML = `AI confidence <span class="meter"><i style="width:${pct}%"></i></span> ${pct}%`;
      foot.append(conf);
    }
    if (i.decision || view.rejecting) foot.append(button('link', 'close', 'Clear decision', on.clear));
    c.append(foot);
  }
  c.addEventListener('click', on.select);
  return c;
}
