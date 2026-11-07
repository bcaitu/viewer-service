// usage: node check_app.js <viewer_url> <out_prefix> [card_to_click]  -> our own viewer on :8121
const { chromium } = require('playwright');
const [url, out, click = '1'] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`${m.type()}: ${m.text().slice(0, 240)}`));
  const t0 = Date.now();
  await page.goto(url.replace(/^https?:\/\/[^/]+/, process.env.BASE || 'http://127.0.0.1:8122'));
  await page.waitForFunction(() => window.__viewerReady || document.querySelector('#status.err'), null, { timeout: 180000 });
  console.log('ready after', ((Date.now() - t0) / 1000).toFixed(1), 's; address bar has token:', page.url().includes('token='));
  await page.waitForTimeout(5000);
  const state = () => page.evaluate(() => ({
    status: document.querySelector('#status.err') ? document.getElementById('status-text').textContent : null,
    panes: [...document.querySelectorAll('#grid .vp')].filter((p) => p.offsetParent).map((p) => `${p.querySelector('.vlet').textContent} [${p.querySelector('.vpos').textContent}]${p.classList.contains('empty') ? ' EMPTY' : ''}`),
    cards: [...document.querySelectorAll('.card')].map((c) => `${c.querySelector('.num').textContent} ${c.querySelector('.state').textContent} | ${c.querySelector('.facts').innerText.replace(/\n/g, ' ')}`),
    aiButton: document.querySelector('button[data-action=ai]').getAttribute('aria-pressed'),
    head: document.querySelector('.phead').innerText.replace(/\n/g, ' / '),
    error: document.getElementById('error').hidden ? '' : document.getElementById('error').textContent,
  }));
  console.log(JSON.stringify(await state(), null, 1));
  await page.screenshot({ path: `${out}-open.png` });
  const cards = page.locator('.card');
  if (await cards.count()) {
    await cards.nth(Number(click)).click();
    await page.waitForTimeout(2500);
    console.log('after click', JSON.stringify((await state()).panes));
    await page.screenshot({ path: `${out}-click.png` });
  }
  console.log('errors', JSON.stringify(errors.slice(0, 12), null, 1));
  await browser.close();
})();
