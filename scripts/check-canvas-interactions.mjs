// npm run build, then node scripts/check-canvas-interactions.mjs
// Use a local Playwright install and CANVAS_CHROME as in check-canvas-performance.mjs.
// No server or credentials are needed. Requests are fulfilled entirely in the browser fixture.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(process.env.CANVAS_PLAYWRIGHT_MODULE || import.meta.url);
const { chromium } = require('playwright-core');
const dist = path.resolve(process.env.CANVAS_CLIENT_DIST || 'client/dist');
const origin = 'http://localhost';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CANVAS_CHROME ? { executablePath: process.env.CANVAS_CHROME } : {}),
});

async function verify(width, height) {
  const phone = width < 768;
  const page = await browser.newPage({ viewport: {width, height}, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const project = {id:'demo', title:'交互测试', nodes:[], edges:[], view:{ x:0, y:0, zoom:1 }, updatedAt:Date.now()};
  const workspace = {version:2, activeId:project.id, projects:[project]};
  let generations = 0;
  await page.addInitScript(() => localStorage.setItem('token', 'offline-fixture'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === '/api/auth/me') return route.fulfill({json:{id:1, username:'测试', role:'user', hasActiveApiKey:true, balance:20, tier:{allowedFeatures:['*']}}});
    if (p === '/api/canvas/workspace') return route.fulfill({json:{revision:1, workspace}});
    if (p.endsWith('/models')) return route.fulfill({json:[{
      id:'seedance_v2.5-301010', name:'HM-Seedance 2.5', available:true, rates:{'720p':1}, allowedSeconds:[5,10,15],
    }]});
    if (p.includes('quote')) return route.fulfill({json:{cost:1}});
    if (p.endsWith('/generate')) generations++;
    if (p.startsWith('/api/')) return route.fulfill({json:[]});
    const file = path.resolve(dist, '.'+p);
    if (p === '/app/canvas') return route.fulfill({path:path.join(dist,'index.html')});
    if (!file.startsWith(dist + path.sep) || !existsSync(file)) return route.abort();
    return route.fulfill({path:file});
  });

  const button = name => page.getByRole('button',{name,exact:true});
  // DOM click() would bypass the overlay. Hit the same pixel a real pointer would use.
  async function centerClick(locator) {
    await locator.waitFor({state:'visible'});
    const pos = await locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      return { x, y, width:box.width, hit:el.contains(document.elementFromPoint(x,y)) };
    });
    assert.ok(pos.hit && pos.width >= 32, width + 'px covered or collapsed ' + locator + ' ' + JSON.stringify(pos));
    if (phone) await page.touchscreen.tap(pos.x,pos.y);
    else await page.mouse.click(pos.x,pos.y);
  }

  try {
    await page.goto(origin + '/app/canvas');
    await page.locator('.start-video').click();
    await page.locator('#canvas-prompt').fill('镜头缓慢向前推进');
    if (!phone) await button('素材列表').click();
    await page.locator('.studio-generate:enabled').waitFor();
    await centerClick(button('生成参数'));
    await page.locator('.studio-parameter-popover:visible').waitFor();
    await page.keyboard.press('Escape');
    await centerClick(button('生成模型'));
    await page.getByRole('listbox').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(generations,0);
    console.log(width + '×' + height + ' OK');
  } finally {
    await page.context().close();
  }
}

try {
  for (const [w,h] of [[320,568],[390,844],[768,600],[820,640],[900,651],[1024,768],[1117,768],[1440,900]]) {
    await verify(w,h);
  }
} finally {
  await browser.close();
}
