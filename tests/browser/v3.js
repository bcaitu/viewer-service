// usage: node check_v3.js <viewer_url> <reload_url> <out_prefix> -> radiologist round 2 on CT
const { chromium } = require('playwright');
const [url, reloadUrl, out] = process.argv.slice(2);
const local = (u) => u.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122');
const W = parseInt(process.env.W || '1600', 10);
const H = parseInt(process.env.H || '900', 10);

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${m.type()}: ${m.text().slice(0, 200)}`));
  page.on('dialog', (d) => { console.log('  dialog:', d.message().slice(0, 80)); d.accept(); });
  const mod = (name) => `new URL('./src/${name}.js', location.href)`;
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const counts = () => ev(async () => {
    const { readLabelmap } = await import(new URL('./src/labelmap.js', location.href));
    const d = readLabelmap(); const c = {};
    for (let i = 0; i < d.length; i++) if (d[i]) c[d[i]] = (c[d[i]] ?? 0) + 1;
    return JSON.stringify(c);
  });
  const bar = () => ev(() => {
    const b = document.getElementById('segbar');
    if (!b || b.hidden) return 'closed';
    return `${b.querySelector('.sbname').textContent} | tool=${b.querySelector('.sbtool.on')?.dataset.tool ?? 'none'} | ${b.querySelector('.sbstatus').textContent} | done="${b.querySelector('.sbdone').textContent.trim()}"`;
  });
  const cam = () => ev(async () => {
    const { state } = await import(new URL('./src/engine.js', location.href));
    const vp = state.engine.getViewport('AXIAL');
    return { scale: +vp.getCamera().parallelScale.toFixed(1), slice: vp.getSliceIndex(), head: document.querySelector('#vp-AXIAL .vpos').textContent, br: document.querySelector('#vp-AXIAL .corner.br').innerText.replace(/\n/g, ' | ') };
  });
  const card0 = () => ev(() => { const c = document.querySelectorAll('.card')[0]; return `${c.querySelector('.state').textContent} | ${c.querySelector('.facts').innerText.replace(/\n/g, ' ')} | flags: ${[...c.querySelectorAll('.flag')].map((f) => f.innerText.replace(/\n/g, ' ')).join(' / ')}`; });
  const axesLines = () => ev(() => [...document.querySelectorAll('#vp-AXIAL svg.axes text')].map((t) => t.textContent).join(', ') || 'none');

  await page.goto(local(url));
  await page.waitForFunction(() => window.__viewerReady || document.querySelector('#status.err'), null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  console.log('open:', JSON.stringify(await cam()), '| window menu', await page.locator('#preset').inputValue());
  console.log('study:', await page.locator('#study-sum').textContent(), '|', (await page.locator('#study-facts').innerText()).replace(/\n/g, ' '));
  console.log('bar:', await bar());
  console.log('F1:', await card0());
  console.log('axes on centre slice:', await axesLines());
  console.log('notices:', (await page.locator('#notices').innerText()).replace(/\n/g, ' '));
  await page.screenshot({ path: `${out}-open.png` });

  const box = await page.locator('#vp-AXIAL .vcanvas').boundingBox();
  const mid = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...mid);
  const s0 = (await cam()).slice;
  await page.mouse.wheel(0, 100); await page.waitForTimeout(150);
  await page.mouse.wheel(0, 100); await page.waitForTimeout(150);
  await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
  console.log('3 wheel notches: slice', s0, '->', (await cam()).slice);
  await page.keyboard.down('Control');
  for (let n = 0; n < 60; n++) await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  const zin = await cam();
  await page.keyboard.down('Control');
  for (let n = 0; n < 120; n++) await page.mouse.wheel(0, 120);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  console.log('zoom in 60 notches -> scale', zin.scale, '| out 120 notches -> scale', (await cam()).scale);
  await page.keyboard.press('0');
  await page.keyboard.press('2'); await page.waitForTimeout(400);
  console.log('key 2:', await page.locator('#preset').inputValue(), '|', (await cam()).br);
  await page.keyboard.press('1'); await page.waitForTimeout(400);

  await page.locator('.card').nth(0).locator('.vrow button', { hasText: 'Largest slice' }).click();
  await page.waitForTimeout(800);
  console.log('largest slice:', (await cam()).head, '| axes drawn:', await axesLines());
  await page.screenshot({ path: `${out}-axes.png` });

  await page.locator('.card').nth(0).locator('.flag button', { hasText: 'Split' }).click();
  await page.waitForTimeout(3000);
  console.log('split preview:', await bar(), '|', (await page.locator('#segbar .sbpreview').innerText()).replace(/\n/g, ' '), '|', await counts());
  await page.screenshot({ path: `${out}-split.png` });
  await page.locator('#segbar [data-act=apply]').click();
  await page.waitForTimeout(5000);
  console.log('split applied:', await bar(), '| cards', await page.locator('.card').count(), '| reader', await page.locator('.card.reader').count(), '|', await counts());
  console.log('F1 after split:', await card0());

  await page.keyboard.press('b');
  const f = await ev(async () => {
    const { state } = await import(new URL('./src/engine.js', location.href));
    const { lesionVoxels } = await import(new URL('./src/maskedit.js', location.href));
    const { centreOf } = await import(new URL('./src/measure.js', location.href));
    const { api } = await import(new URL('./src/session.js', location.href));
    const it = (await api('/findings'))[0];
    const c = centreOf(lesionVoxels(it));
    const vp = state.engine.getViewport('AXIAL');
    const [x, y] = vp.worldToCanvas(c); const r = vp.getCanvas().getBoundingClientRect();
    return [r.left + x, r.top + y];
  });
  await page.mouse.move(f[0] + 10, f[1]); await page.mouse.down(); await page.mouse.move(f[0] + 30, f[1], { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(400);
  console.log('painted:', await bar());
  await page.waitForTimeout(1800);
  console.log('autosaved:', await bar());
  console.log('geometry:', JSON.stringify(await ev(() => ({ bar: document.getElementById('segbar').getBoundingClientRect(), grid: document.getElementById('grid').getBoundingClientRect(), pad: document.getElementById('grid').style.paddingTop, sy: window.scrollY, app: document.getElementById('app').scrollTop, main: document.querySelector('main').scrollTop }))));
  await page.screenshot({ path: `${out}-beforeops.png` });
  await page.locator('#segbar [data-act=ops]').click();
  await page.locator('#segbar [data-n=margin]').fill('2');
  await page.locator('#segbar [data-op=grow]').click();
  await page.waitForTimeout(600);
  console.log('grow 2 mm preview:', (await page.locator('#segbar .sbpreview').innerText()).replace(/\n/g, ' '));
  await page.locator('#segbar [data-act=cancel]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}-bar.png` });
  await page.locator('#segbar .sbdone').click();
  await page.waitForTimeout(1200);
  console.log('done:', await bar(), '| F1', await card0());

  await page.locator('.card').nth(0).locator('.station select').selectOption('4R');
  await page.waitForTimeout(1500);
  console.log('station 4R:', await card0());

  await page.goto(local(reloadUrl));
  await page.waitForFunction(() => window.__viewerReady, null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  console.log('reloaded F1:', await card0(), '| reader cards', await page.locator('.card.reader').count());
  await page.screenshot({ path: `${out}-reload.png` });
  console.log('errors', JSON.stringify(errors, null, 1));
  await browser.close();
})();
