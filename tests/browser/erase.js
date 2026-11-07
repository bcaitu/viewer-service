// usage: node check_erase.js <viewer_url> <out_prefix>  -> eraser on the selected lesion (data + screen), on another lesion (switches), in coronal, sphere and range brushes
const { chromium } = require('playwright');
const [url, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text().slice(0, 200)));
  await page.goto(url.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122'));
  await page.waitForFunction(() => window.__viewerReady, null, { timeout: 180000 });
  await page.waitForTimeout(2500);
  const m = (s) => new URL(`./src/${s}.js`, location.href).href;
  const counts = () => page.evaluate(async () => {
    const { readLabelmap } = await import(new URL('./src/labelmap.js', location.href));
    const d = readLabelmap(); const c = {};
    for (let i = 0; i < d.length; i++) if (d[i]) c[d[i]] = (c[d[i]] ?? 0) + 1;
    return JSON.stringify(c);
  });
  const bar = () => page.evaluate(() => `${document.querySelector('#segbar .sbname').textContent} | ${document.querySelector('#segbar .sbtool.on')?.dataset.tool} | ${document.querySelector('#segbar .sbstatus').textContent}`);
  const at = (n, pane = 'AXIAL', move = false) => page.evaluate(async ([n, pane, move]) => {
    const { state } = await import(new URL('./src/engine.js', location.href));
    const { api } = await import(new URL('./src/session.js', location.href));
    const { jumpTo } = await import(new URL('./src/volume.js', location.href));
    const it = (await api('/findings'))[n];
    if (move) { jumpTo(it.geometry.focus_lps); await new Promise((r) => setTimeout(r, 600)); }
    const vp = state.engine.getViewport(pane);
    const [x, y] = vp.worldToCanvas(it.geometry.focus_lps);
    const r = vp.getCanvas().getBoundingClientRect();
    return [r.left + x, r.top + y];
  }, [n, pane, move]);
  const stroke = async (p, dx, dy) => { await page.mouse.move(...p); await page.mouse.down(); await page.mouse.move(p[0] + dx, p[1] + dy, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(700); };

  const f1 = await at(0);
  console.log('open', await counts(), '|', await bar());
  await page.keyboard.press('e');
  await page.locator('#segbar .sbpresets button', { hasText: /^10$/ }).click();
  const clip = { x: f1[0] - 70, y: f1[1] - 70, width: 140, height: 140 };
  const before = await page.screenshot({ clip });
  await stroke([f1[0] - 25, f1[1]], 50, 0);
  const after = await page.screenshot({ clip });
  let diff = 0;
  for (let i = 0; i < Math.min(before.length, after.length); i++) if (before[i] !== after[i]) diff++;
  console.log('erase F1 axial', await counts(), '| screen bytes changed', diff, '|', await bar());
  await page.screenshot({ path: `${out}-erased.png`, clip: { x: clip.x - 100, y: clip.y - 100, width: 340, height: 340 } });

  const c1 = await at(0, 'CORONAL');
  await stroke([c1[0], c1[1] - 10], 0, 20);
  console.log('erase F1 coronal', await counts());

  const f2 = await at(1, 'AXIAL', true);
  await page.mouse.move(...f2);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(1800);
  console.log('eraser on F2 ->', await bar());
  await stroke([f2[0] - 3, f2[1]], 6, 0);
  console.log('erase F2', await counts(), '|', await bar());

  await page.keyboard.press('b');
  await page.locator('#segbar [data-opt=sphere]').check();
  const s0 = await counts();
  await page.mouse.move(f2[0] + 30, f2[1] + 30); await page.mouse.down(); await page.mouse.up(); await page.waitForTimeout(800);
  console.log('sphere dab', s0, '->', await counts());
  await page.locator('#segbar [data-opt=sphere]').uncheck();
  await page.locator('#segbar [data-r="0"]').fill('150'); await page.locator('#segbar [data-r="1"]').fill('3000');
  console.log('after uncheck sphere + fill', await counts(), '|', await bar());
  await page.locator('#segbar [data-opt=range]').check();
  console.log('after range check', await counts(), '|', await bar());
  await page.locator('#segbar [data-r="1"]').press('Tab');
  console.log('after tab', await counts(), '|', await bar());
  const r0 = await counts();
  const seg = () => page.evaluate(async () => { const { segmentation } = await import(new URL('./src/engine.js', location.href)); const s = segmentation.state.getSegmentation('SEG'); return `active=${segmentation.segmentIndex.getActiveSegmentIndex('SEG')} locked=${segmentation.segmentLocking.getLockedSegmentIndices('SEG')}`; });
  console.log('seg state', await seg());
  await page.mouse.move(f2[0] + 30, f2[1] - 30); await page.mouse.down(); await page.mouse.move(f2[0] + 70, f2[1] - 30, { steps: 10 });
  console.log('mid stroke', await counts());
  await page.mouse.up(); await page.waitForTimeout(60);
  console.log('just up', await counts());
  await page.waitForTimeout(700);
  const strat = await page.evaluate(async () => { const { state } = await import(new URL('./src/engine.js', location.href)); return state.toolGroup.getToolInstance('OmniBrush').configuration; });
  console.log('range stroke', r0, '->', await counts(), '| strategy', strat.activeStrategy, JSON.stringify(strat.threshold?.range));
  await page.waitForTimeout(1500);
  console.log('final', await bar());
  console.log('errors', JSON.stringify(errors));
  await browser.close();
})();
