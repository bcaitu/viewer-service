// usage: node check_slide.js <viewer_url> <out_prefix>  -> slide view: tiles, zoom, finding jump, decisions, box edit, add, ruler
const { chromium } = require('playwright');
const [url, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  const tiles = {};
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${m.type()}: ${m.text().slice(0, 240)}`));
  page.on('response', (r) => { if (r.url().includes('/slides/')) { const k = `${r.url().includes('/tiles/') ? 'tile' : r.url().includes('overview') ? 'overview' : 'list'} ${r.status()}`; tiles[k] = (tiles[k] ?? 0) + 1; } });
  const t0 = Date.now();
  await page.goto(url.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122'));
  await page.waitForFunction(() => window.__viewerReady || document.querySelector('#status.err'), null, { timeout: 60000 });
  console.log('ready after', ((Date.now() - t0) / 1000).toFixed(1), 's', await page.evaluate(() => document.querySelector('#status.err') ? document.getElementById('status-text').textContent : 'ok'));
  await page.waitForTimeout(2500);
  const corners = () => page.evaluate(() => [...document.querySelectorAll('#vp-SL0 .corner')].map((c) => `${c.className.split(' ')[1]}: ${c.innerText.replace(/\n/g, ' | ')}`).filter((s) => !s.endsWith(': ')));
  const cards = () => page.evaluate(() => [...document.querySelectorAll('.card')].map((c) => `${c.querySelector('.num').textContent} ${c.querySelector('.state').textContent} | ${c.querySelector('.facts').innerText.replace(/\n/g, ' ')}`));
  console.log('pane', await page.locator('#vp-SL0 .vlet').textContent(), '|', await page.locator('#vp-SL0 .vpos').textContent());
  console.log('mag buttons', JSON.stringify(await page.locator('#vp-SL0 .mags button').allTextContents()));
  console.log('corners', JSON.stringify(await corners()));
  console.log('study', await page.locator('#study-sum').textContent(), JSON.stringify(await page.locator('#study-facts').innerText()));
  console.log('cards', JSON.stringify(await cards(), null, 1));
  console.log('toolbar visible', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('#toolbar button')].filter((b) => b.offsetParent).map((b) => b.dataset.tool || b.dataset.action))));
  await page.screenshot({ path: `${out}-open.png` });

  await page.locator('.card').nth(0).click();
  await page.waitForTimeout(2500);
  console.log('after jump to F1', JSON.stringify(await corners()));
  await page.screenshot({ path: `${out}-f1.png` });
  await page.locator('#vp-SL0 .mags button', { hasText: /^40×$/ }).click();
  await page.waitForTimeout(2500);
  console.log('40x', JSON.stringify(await corners()), 'pressed', await page.locator('#vp-SL0 .mags button.on').textContent().catch(() => 'none'));
  await page.locator('#vp-SL0 .vcanvas').screenshot({ path: `${out}-40x.png` });

  await page.locator('.card').nth(0).getByRole('radio', { name: 'Accept' }).click();
  await page.waitForTimeout(800);
  await page.locator('.card').nth(1).click();
  await page.waitForTimeout(1500);
  await page.locator('.card').nth(1).getByRole('radio', { name: 'Correct' }).click();
  await page.waitForTimeout(1200);
  const box = await page.locator('#vp-SL0 .slidecanvas').boundingBox();
  const scale = Math.min(1, box.width / (3500 * 3), box.height / (3000 * 3));
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const right = cx + (3500 * scale) / 2;
  await page.mouse.move(right, cy);
  await page.mouse.down();
  await page.mouse.move(right + 60, cy, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await page.locator('#vp-SL0 .vcanvas').screenshot({ path: `${out}-edit.png` });
  await page.locator('.card').nth(1).getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(800);

  await page.locator('#add-lesion').click();
  await page.mouse.move(cx - 300, cy - 200);
  await page.mouse.down();
  await page.mouse.move(cx - 200, cy - 120, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  console.log('cards after accept / correct / add', JSON.stringify(await cards(), null, 1));

  await page.keyboard.press('l');
  await page.mouse.move(cx, cy + 100);
  await page.mouse.down();
  await page.mouse.move(cx + 200, cy + 100, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  await page.locator('#vp-SL0 .vcanvas').screenshot({ path: `${out}-ruler.png` });
  await page.keyboard.press('Escape');

  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(500);
  console.log('after wheel out', JSON.stringify(await corners()));
  await page.keyboard.press('0');
  await page.waitForTimeout(1500);
  console.log('after fit', JSON.stringify(await corners()));
  await page.screenshot({ path: `${out}-final.png` });
  const decided = await page.evaluate(async () => {
    const r = await fetch('/api/v1/viewer/findings', { headers: { Authorization: `Bearer ${sessionStorage.getItem('omni-viewer-token')}` } });
    return (await r.json()).map((i) => `${i.key} ${i.decision} ${JSON.stringify(i.adjusted_box || (i.source === 'reader' ? i.box : null))} logged=${JSON.stringify(i.logged)}`);
  });
  console.log('saved', JSON.stringify(decided, null, 1));
  console.log('slide requests', JSON.stringify(tiles));
  console.log('errors', JSON.stringify(errors.slice(0, 12), null, 1));
  await browser.close();
})();
