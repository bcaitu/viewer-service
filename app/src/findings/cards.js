import { icon } from '../core/icons.js';
import { clinicalName, flagsOf } from './facts.js';
import { flagChip, volumeRow } from './cardextra.js';
import { colourFor } from '../segmentation/maskedit.js';

const REASONS = {
  breast: [
    ['normal-tissue', 'Normal tissue / background enhancement'], ['benign', 'Benign finding (cyst, fibroadenoma, lymph node…)'],
    ['artefact', 'Artefact'], ['duplicate', 'Same lesion as another finding'], ['wrong-location', 'Wrong location'],
    ['vessel', 'Vessel'], ['implant', 'Implant'], ['outside-breast', 'Outside the breast'], ['other', 'Other (write a comment)'],
  ],
  CT: [
    ['normal-tissue', 'Not a node: normal tissue or another structure'], ['vessel', 'Vessel'], ['benign', 'Benign node'],
    ['artefact', 'Artefact'], ['duplicate', 'Same node as another finding'], ['wrong-location', 'Wrong location'],
    ['other', 'Other (write a comment)'],
  ],
  SM: [
    ['normal-tissue', 'Normal tissue or stroma'], ['benign', 'Benign change'], ['inflammation', 'Inflammation / immune cells'],
    ['artefact', 'Artefact: fold, blur, pen mark, bubble, debris'], ['duplicate', 'Same region as another finding'],
    ['wrong-location', 'Wrong location'], ['other', 'Other (write a comment)'],
  ],
};
const ANSWERS = [
  ['accept', 'check', 'Accept', 'A', 'Real lesion, the AI marked it well'],
  ['correct', 'adjust', 'Correct', 'C', 'Real lesion, but the outline, size or position is wrong'],
  ['reject', 'close', 'Reject', 'R', 'Not a lesion'],
  ['uncertain', 'help', 'Uncertain', 'U', 'Cannot decide from these images'],
];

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

export function picked(i, view) {
  if (view.rejecting || i.decision === 'reject') return 'reject';
  if (view.correcting || i.decision === 'adjust') return 'correct';
  return { accept: 'accept', uncertain: 'uncertain' }[i.decision] ?? null;
}

const AFTER_CORRECTION = {
  accept: ['Accept AI original', 'The AI\'s original outline was right; your correction would no longer count'],
  correct: ['Corrected', 'Your corrected outline is saved and counts as your decision; click to edit it again'],
};

function choice(current, on, skip, corrected) {
  const group = node('div', 'choice');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Your decision');
  ANSWERS.filter(([value]) => !skip.includes(value)).forEach(([value, glyph, label, key, hint]) => {
    const [text, tip] = (corrected && AFTER_CORRECTION[value]) || [label, hint];
    const b = button(`opt ${value}${current === value ? ' on' : ''}`, glyph, text, on[value]);
    b.append(node('kbd', '', key));
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(current === value));
    b.title = `${tip}  (${key})`;
    group.append(b);
  });
  return group;
}

export function status(i, view) {
  if (view.saving) return ['saving', 'Saving…'];
  if (i.source !== 'ai') return ['added', 'Added by you'];
  if (view.rejecting && i.decision !== 'reject') return ['needed', 'Reason needed'];
  if (view.correcting && i.decision !== 'adjust') return ['adjust', 'Correcting…'];
  return {
    accept: ['accept', 'Accepted'], adjust: ['adjust', 'Corrected'], reject: ['reject', 'Rejected'], uncertain: ['uncertain', 'Uncertain'],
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

function maskStep(i, view, on) {
  const step = node('div', 'step');
  if (view.seg) {
    step.append(node('span', 'stext editing', 'Correct it with the tools on the left of the images, then press Done there.'));
  } else if (i.source !== 'ai') {
    step.append(node('span', 'stext', 'Your painted lesion'), button('mini', 'brush', 'Edit', on.editBox), button('mini quiet', 'trash', 'Remove', on.remove));
  } else if (i.decision === 'adjust') {
    step.append(node('span', 'stext', 'Your corrected outline is saved'), button('mini', 'brush', 'Edit', on.editBox));
  } else {
    step.append(node('span', 'stext', 'Correct the outline in the segment editor'), button('mini', 'brush', 'Edit outline', on.editBox));
  }
  return step;
}

function boxStep(i, view, on) {
  if (i.kind === 'mask3d') return maskStep(i, view, on);
  const step = node('div', 'step');
  const what = 'Drag the box corners on the image';
  if (view.editing) {
    step.append(node('span', 'stext editing', `${what} — saved as you go`), button('mini on', 'check', 'Done', on.done));
  } else if (i.source !== 'ai') {
    step.append(node('span', 'stext', 'Your box'), button('mini', 'adjust', 'Edit box', on.editBox), button('mini quiet', 'trash', 'Remove', on.remove));
  } else if (i.decision === 'adjust') {
    step.append(node('span', 'stext', 'Your corrected box is saved'), button('mini', 'adjust', 'Edit', on.editBox));
  } else {
    step.append(node('span', 'stext', 'No change saved yet'), button('mini', 'adjust', 'Edit box', on.editBox));
  }
  return step;
}

export function newLesionCard(view) {
  const c = node('div', 'card reader adjust active');
  const top = node('div', 'top');
  top.append(node('span', 'num', 'New'), node('div', 'name', 'Lesion missed by the AI'), node('span', 'state adjust', 'Painting…'));
  const [kind, text] = view.segStatus;
  const step = node('div', 'step');
  step.append(node('span', `stext seg ${kind}`, text || 'Paint it on any plane with the tools on the image'));
  c.append(top, step);
  return c;
}

export function card(i, view, on) {
  const ai = i.source === 'ai';
  const answer = picked(i, view);
  const [tone, label] = status(i, view);
  const c = node('div', `card ${ai ? 'ai' : 'reader'} ${tone}${view.active ? ' active' : ''}`);
  c.dataset.key = i.key;
  const top = node('div', 'top');
  const name = node('div', 'name', clinicalName(i));
  if (ai && i.label) name.title = `Model label: ${i.label}`;
  const num = node('span', 'num', i.title);
  if (i.kind === 'mask3d') Object.assign(num.style, { background: `rgb(${colourFor(i.key).join(',')})`, color: '#0b0e13' });
  top.append(num, name, node('span', `state ${tone}`, label));
  c.append(top);
  const flags = flagsOf(i);
  if (flags.length) {
    const list = node('div', 'flags');
    flags.forEach((f) => list.append(flagChip(i, f, on)));
    c.append(list);
  }
  c.append(facts(view.facts));
  if (i.kind === 'mask3d') c.append(volumeRow(i, view.modality, on));

  if (ai) {
    c.append(node('div', 'ask', 'Your decision'), choice(answer, on, i.kind === 'heatmap' ? ['correct'] : [], i.kind === 'mask3d' && i.decision === 'adjust'));
    if (answer === 'correct' || (i.kind === 'mask3d' && view.seg)) c.append(boxStep(i, view, on));
    if (answer === 'reject') {
      const reason = node('select', i.reason ? 'reason' : 'reason needed');
      reason.add(new Option('Why is it not a lesion? (required)', ''));
      (REASONS[view.modality] ?? REASONS.breast).forEach(([v, t]) => reason.add(new Option(t, v)));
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
    note.addEventListener('keydown', (e) => e.stopPropagation());
    note.addEventListener('blur', () => note.value !== (i.comment ?? '') && on.comment(note.value));
    c.append(note);
  }
  if (ai) {
    const foot = node('div', 'foot');
    if (i.confidence_hidden) foot.append(node('span', 'conf', 'AI confidence appears after your decision'));
    else if (i.confidence != null) {
      const pct = Math.round(i.confidence * 100);
      const conf = node('span', 'conf');
      conf.innerHTML = `AI confidence <span class="meter"><i style="width:${pct}%"></i></span> ${pct}%`;
      foot.append(conf);
    }
    if (i.kind === 'mask3d' && i.decision === 'adjust' && !view.seg) foot.append(button('link', 'undo', 'Revert to the AI outline', on.revert));
    if (i.decision || view.rejecting || view.correcting) foot.append(button('link', 'close', 'Clear decision', on.clear));
    c.append(foot);
  }
  c.addEventListener('click', on.select);
  return c;
}
