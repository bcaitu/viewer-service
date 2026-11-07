// usage: node check_review.js <viewer_url> <reload_url> <out_prefix>  -> unified decision flow on mammography
const { chromium } = require('playwright');
const [url, reloadUrl, out] = process.argv.slice(2);
const local = (u) => u.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122');

const cards = (page) => page.evaluate(() => [...document.querySelectorAll('.card')].map((c) => {
  const picked = [...c.querySelectorAll('.opt')].filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.textContent);
  return `${c.querySelector('.num').textContent} [${c.querySelector('.state').textContent}] picked=${JSON.stringify(picked)} | ${c.querySelector('.facts').innerText.replace(/\n/g, ' ')} | ${c.querySelector('.step .stext')?.textContent ?? ''}`;
}));

const corner = (page, key) => page.evaluate(async (k) => {
  const { cs, csTools } = await import('/viewer/vendor/cornerstone.js');
  const ann = csTools.annotation.state.getAnnotation(`omni-${k}`);
  const vp = cs.getRenderingEngine('engine').getViewports().find((v) => v.getCurrentImageId() === ann.metadata.referencedImageId);
  const [x, y] = vp.worldToCanvas(ann.data.handles.points[3]);
  const r = vp.element.getBoundingClientRect();
  return { x: r.left + x, y: r.top + y };
}, key);

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${m.type()}: ${m.text().slice(0, 240)}`));
  await page.goto(local(url));
  await page.waitForFunction(() => window.__viewerReady || document.querySelector('#status.err'), null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  console.log('study', await page.locator('#study-facts').innerText().then((t) => t.replace(/\n/g, ' ')));
  console.log('files', JSON.stringify(await page.locator('.sitem .sname').allTextContents()));
  await page.locator('.sitem').nth(1).locator('.tagbtn').click();
  await page.waitForTimeout(800);
  await page.locator('.tbar input').fill('laterality');
  await page.waitForTimeout(300);
  console.log('tags for laterality', JSON.stringify(await page.locator('.tlist .tag').allInnerTexts()));
  console.log('open', JSON.stringify(await cards(page), null, 1));
  await page.screenshot({ path: `${out}-open.png` });

  const f = (n) => page.locator('.card').nth(n);
  await f(0).getByRole('radio', { name: 'Accept' }).click();
  await page.waitForTimeout(700);
  await f(0).getByRole('radio', { name: 'Reject' }).click();
  await page.waitForTimeout(300);
  console.log('accept then reject pending', JSON.stringify((await cards(page))[0]));
  await f(0).getByRole('radio', { name: 'Accept' }).click();
  await page.waitForTimeout(700);
  console.log('back to accept', JSON.stringify((await cards(page))[0]));
  await f(1).getByRole('radio', { name: 'Reject' }).click();
  await f(1).locator('select').selectOption('vessel');
  await page.waitForTimeout(800);
  console.log('F2 rejected', JSON.stringify((await cards(page))[1]));

  const key = await f(0).getAttribute('data-key');
  await f(0).getByRole('radio', { name: 'Correct' }).click();
  await page.waitForTimeout(900);
  const c = await corner(page, key);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 30, c.y + 25, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(2000);
  await f(0).getByRole('button', { name: 'Done' }).click();
  await page.waitForTimeout(500);
  console.log('box corrected', JSON.stringify((await cards(page))[0]));
  await page.screenshot({ path: `${out}-decided.png` });

  await f(1).getByRole('button', { name: 'Clear decision' }).click();
  await page.waitForTimeout(800);
  console.log('F2 cleared', JSON.stringify((await cards(page))[1]));

  await page.getByRole('button', { name: 'Mark a lesion the AI missed' }).click();
  const target = await page.locator('#vp-IMG2 .vcanvas').boundingBox();
  await page.mouse.move(target.x + target.width * 0.45, target.y + target.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width * 0.55, target.y + target.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  console.log('added', JSON.stringify((await cards(page))[2]));
  await page.locator('.card.reader').getByRole('button', { name: 'Remove' }).click();
  await page.waitForTimeout(800);
  console.log('after remove', (await cards(page)).length, 'cards');

  const again = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await again.goto(local(reloadUrl));
  await again.waitForFunction(() => window.__viewerReady, null, { timeout: 180000 });
  await again.waitForTimeout(2500);
  console.log('after reload', JSON.stringify(await cards(again), null, 1));
  console.log('errors', JSON.stringify(errors.slice(0, 12), null, 1));
  await browser.close();
})();
