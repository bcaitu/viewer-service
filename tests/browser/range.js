const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(process.argv[2].replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122'));
  await page.waitForFunction(() => window.__viewerReady, null, { timeout: 180000 });
  await page.waitForTimeout(2000);
  const added = () => page.evaluate(async () => {
    const { readLabelmap, EDIT } = await import(new URL('./src/segmentation/labelmap.js', location.href));
    const { vol } = await import(new URL('./src/images/volume.js', location.href));
    const d = readLabelmap(); const scan = vol.volume.voxelManager; let n = 0; let lo = Infinity; let hi = -Infinity;
    for (let i = 0; i < d.length; i++) if (d[i] === EDIT) { n++; const v = scan.getAtIndex(i); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return { n, lo, hi };
  });
  const p = await page.evaluate(async () => {
    const { state } = await import(new URL('./src/core/engine.js', location.href));
    const { api } = await import(new URL('./src/core/session.js', location.href));
    const it = (await api('/findings'))[0]; const vp = state.engine.getViewport('AXIAL');
    const [x, y] = vp.worldToCanvas(it.geometry.focus_lps); const r = vp.getCanvas().getBoundingClientRect();
    return [r.left + x, r.top + y];
  });
  const stroke = async () => { await page.mouse.move(p[0] - 60, p[1] - 40); await page.mouse.down(); await page.mouse.move(p[0] + 60, p[1] - 40, { steps: 15 }); await page.mouse.up(); await page.waitForTimeout(500); };
  await page.keyboard.press('b');
  await page.locator('#segbar .sbpresets button', { hasText: /^10$/ }).click();
  const base = await added();
  await stroke();
  const free = await added();
  await page.keyboard.press('Control+z'); await page.waitForTimeout(300);
  await page.locator('#segbar .sdmore summary').click();
  await page.locator('#segbar [data-r="0"]').fill('-50'); await page.locator('#segbar [data-r="1"]').fill('100');
  await page.locator('#segbar [data-opt=range]').check();
  await page.locator('#segbar [data-r="1"]').dispatchEvent('change');
  await stroke();
  const ranged = await added();
  console.log('lesion', JSON.stringify(base), '| stroke no range', JSON.stringify(free), '| stroke with -50..100', JSON.stringify(ranged), '| errors', JSON.stringify(errors));
  await browser.close();
})();
