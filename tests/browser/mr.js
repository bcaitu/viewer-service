// usage: node mr.js <viewer_url> <reload_url> <out_prefix>  -> MRI segment editor: brush, autosave, Done, a new lesion drawn on two slices and filled between, reload
const { chromium } = require('playwright');
const [url, reloadUrl, out] = process.argv.slice(2);
const local = (u) => u.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122');

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${m.type()}: ${m.text().slice(0, 200)}`));
  const counts = () => page.evaluate(async () => {
    const { readLabelmap } = await import(new URL('./src/labelmap.js', location.href));
    const d = readLabelmap(); const c = {};
    for (let i = 0; i < d.length; i++) if (d[i]) c[d[i]] = (c[d[i]] ?? 0) + 1;
    return JSON.stringify(c);
  });
  const bar = () => page.evaluate(() => {
    const b = document.getElementById('segbar');
    return !b || b.hidden ? 'closed' : `${b.querySelector('.sbname').textContent} | tool=${b.querySelector('.sbtool.on')?.dataset.tool ?? 'none'} | ${b.querySelector('.sbstatus').textContent}`;
  });
  const centre = () => page.evaluate(async () => {
    const { state } = await import(new URL('./src/engine.js', location.href));
    const vp = state.engine.getViewport('AXIAL');
    const r = vp.getCanvas().getBoundingClientRect();
    const [x, y] = vp.worldToCanvas(vp.getCamera().focalPoint);
    return [r.left + x, r.top + y, r.width];
  });
  const drag = async (pts) => { await page.mouse.move(...pts[0]); await page.mouse.down(); for (const p of pts.slice(1)) await page.mouse.move(...p, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(500); };
  const ring = (x, y, r) => Array.from({ length: 13 }, (_, n) => [x + r * Math.cos((n / 12) * 2 * Math.PI), y + r * Math.sin((n / 12) * 2 * Math.PI)]);

  await page.goto(local(url));
  await page.waitForFunction(() => window.__viewerReady || document.querySelector('#status.err'), null, { timeout: 180000 });
  await page.waitForTimeout(2500);
  console.log('open', await counts(), '|', await bar());
  await page.locator('.card').nth(0).getByRole('radio', { name: 'Correct' }).click();
  await page.waitForTimeout(800);
  const [x, y, w] = await centre();
  await drag([[x, y], [x + 15, y]]);
  console.log('painted', await counts(), '|', await bar());
  await page.waitForTimeout(2000);
  console.log('autosaved', await bar(), '| card', await page.locator('.card').nth(0).locator('.state').textContent());
  await page.locator('#segbar .sbdone').click();
  await page.waitForTimeout(800);
  console.log('done', await bar(), await counts());

  await page.locator('#add-lesion').click();
  await page.waitForTimeout(600);
  await page.keyboard.press('d');
  const p0 = [x - w * 0.22, y + 40];
  await drag(ring(...p0, 10));
  await page.mouse.move(...p0);
  for (let n = 0; n < 4; n++) { await page.mouse.wheel(0, 120); await page.waitForTimeout(200); }
  await drag(ring(...p0, 14));
  await page.locator('#segbar [data-act=ops]').click();
  await page.locator('#segbar [data-op=between]').click();
  await page.waitForTimeout(600);
  console.log('fill between preview:', (await page.locator('#segbar .sbpreview').innerText()).replace(/\n/g, ' '));
  await page.locator('#segbar [data-act=apply]').click();
  await page.waitForTimeout(2500);
  console.log('new lesion', await bar(), '| reader cards', await page.locator('.card.reader').count(), await counts());
  await page.screenshot({ path: `${out}-new.png` });
  await page.locator('#segbar .sbdone').click();
  await page.waitForTimeout(800);

  await page.goto(local(reloadUrl));
  await page.waitForFunction(() => window.__viewerReady, null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  console.log('reloaded', await counts(), '| F1', await page.locator('.card').nth(0).locator('.state').textContent(), '| reader', await page.locator('.card.reader').count());
  console.log('errors', JSON.stringify(errors, null, 1));
  await browser.close();
})();
