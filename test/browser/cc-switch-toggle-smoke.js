const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('../../server');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-routing-switch-ui-'));
  const app = createServer({ runtime: 'web', dataDir: root, port: 0, sqliteEnabled: true,
    ccSwitchDbPath: path.join(root, 'missing.db'),
    cliPaths: { codexSessions: path.join(root, 'none'), codexConfig: path.join(root, 'none'), claudeProjects: path.join(root, 'none') } });
  let browser;
  try {
    await app.ready;
    browser = await chromium.launch({ headless: true,
      ...(process.env.TOKEN_WATCH_CHROMIUM_EXECUTABLE ? { executablePath: process.env.TOKEN_WATCH_CHROMIUM_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const base = `http://127.0.0.1:${app.port}`;
    await page.goto(base + '/#calls'); await page.waitForLoadState('networkidle');
    const toggle = page.getByRole('switch', { name: /CC Switch 监听/ });
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    await page.waitForFunction(() => document.querySelector('#ccSwitchRouteStatus').textContent.includes('监听已关闭'));
    assert.equal((await (await fetch(base + '/api/stations')).json()).settings.ccSwitchMonitoring, false);
    await page.reload(); await page.waitForLoadState('networkidle');
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await page.locator('#ccSwitchMonitoringState').innerText(), '已关闭');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.runtime-settings summary').click();
    assert.equal(await toggle.isVisible(), true);
    await toggle.check();
    await page.waitForFunction(() => document.querySelector('#ccSwitchMonitoringState').textContent === '已开启');
    assert.equal((await (await fetch(base + '/api/stations')).json()).settings.ccSwitchMonitoring, true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS: routing toggle saves, survives reload, updates status and works at 390px; zero page errors');
  } finally {
    if (browser) await browser.close();
    await app.close(); fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
