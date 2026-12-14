export function ask({ title, text, choices }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'askbox';
    d.innerHTML = '<h3></h3><p></p><div class="askrow"></div>';
    d.querySelector('h3').textContent = title;
    d.querySelector('p').textContent = text;
    const done = (value) => { d.close(); d.remove(); resolve(value); };
    choices.forEach(({ label, value, kind }) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `askbtn ${kind ?? ''}`, textContent: label });
      b.addEventListener('click', () => done(value));
      d.querySelector('.askrow').append(b);
    });
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(choices.find((c) => c.kind === 'safe')?.value ?? null); });
    document.body.append(d);
    d.showModal();
    d.querySelector('.askbtn.safe')?.focus();
  });
}
