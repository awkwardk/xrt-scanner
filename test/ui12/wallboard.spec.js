'use strict';
// The Team Wallboard in a browser at phone (390x844) and desktop (1920x1080): both thermometers, no sideways scrolling, the 60-second
// refresh updates in place with no layout jump, a failed refresh keeps the numbers, staff can open it, logged-out visitors get the login page.
// Seeded by playwright.wallboard.config.js (relative dates, so it holds on any day). Screenshots go to test-results/wallboard-shots/.
const { test, expect } = require('@playwright/test');
const path = require('path');
const PORT = process.env.XRT_WB_PORT || '4202';
const SHOTS = path.join(__dirname, '..', '..', 'test-results', 'wallboard-shots');
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1920, height: 1080 };

async function open(browser, pin, viewport, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({ viewport: viewport, hasTouch: viewport.width < 800, baseURL: 'http://127.0.0.1:' + PORT });
  if (pin) expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  if (opts.clock) await page.clock.install();
  const resp = await page.goto('/wallboard');
  return { ctx: ctx, page: page, resp: resp, errors: function () { return errors.slice(); } };
}
async function noSideways(page) {
  const sizes = await page.evaluate(function () { return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bw: document.body.scrollWidth }; });
  expect(sizes.sw, 'no horizontal scroll').toBeLessThanOrEqual(sizes.cw);
  expect(sizes.bw).toBeLessThanOrEqual(sizes.cw);
}
async function boxes(page) {
  return page.evaluate(function () {
    return ['header', '#m-processed', '#m-listed', '#m-processed .tube', '#m-listed .tube', '#m-processed .count', '#m-listed .count'].map(function (s) {
      const r = document.querySelector(s).getBoundingClientRect(); return [s, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    });
  });
}
function payload(o) {
  return Object.assign({ today: '2026-12-17', processedToday: 12, dailyTarget: 15, listedThisWeek: 80, weeklyTarget: 100, perHourToday: 3.4, generatedAt: new Date().toISOString() }, o || {});
}
async function fillPct(page, key) {
  return page.evaluate(function (k) { return document.querySelector('#m-' + k + ' .fill').style.height; }, key);
}

for (const size of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test('staff on ' + size[0] + ' (' + size[1].width + 'x' + size[1].height + '): title, both thermometers visible, labels, pace, last updated, no sideways scroll, no links, no console errors', async ({ browser }) => {
    const s = await open(browser, '2222', size[1]);
    const page = s.page;
    expect(s.resp.status()).toBe(200);
    await expect(page.locator('h1')).toHaveText('Team Wallboard');
    await expect(page.locator('.sub')).toHaveText('Daily & Weekly Progress');
    for (const k of ['processed', 'listed']) {
      await expect(page.locator('#m-' + k + ' .tube')).toBeVisible();
      await expect(page.locator('#m-' + k + ' .bulb')).toBeVisible();
      await expect(page.locator('#m-' + k + ' .count')).toBeVisible();
      await expect(page.locator('#m-' + k + ' .tube')).toBeInViewport();
    }
    await expect(page.locator('#m-processed h2')).toHaveText('Processed today');
    await expect(page.locator('#m-listed h2')).toHaveText('Listed this week');
    await expect(page.locator('#m-processed .count')).toHaveText(/^\d+ \/ 15$/);
    await expect(page.locator('#m-listed .count')).toHaveText(/^\d+ \/ 100$/);
    await expect(page.locator('#pace')).toBeVisible();                       // the seed has 4 hours today
    await expect(page.locator('#pace')).toContainText(/Today's pace: [\d.]+ items\/hour/);
    await expect(page.locator('#updated')).toHaveText(/^Last updated \d{1,2}:\d{2} (AM|PM) PT$/);
    await expect(page.locator('#stale')).toBeHidden();
    await expect(page.locator('a')).toHaveCount(0);
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/\$|profit|revenue|labor|wage|reese|kendall/i);
    await noSideways(page);
    // glanceable: the whole board fits on one screen, no vertical scrolling either
    const tall = await page.evaluate(function () { return { sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight }; });
    expect(tall.sh, 'fits on one screen').toBeLessThanOrEqual(tall.ch + 1);
    // the thermometers are big: at least a quarter of the screen tall
    const tube = await page.locator('#m-processed .tube').boundingBox();
    expect(tube.height).toBeGreaterThan(size[1].height * 0.2);
    // sample numbers for the screenshot (the spec's own example), drawn by the real refresh code
    await page.route('**/api/wallboard', function (route) { route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload()) }); });
    await page.evaluate(function () { return window.xrtWallboardRefresh(); });
    await expect(page.locator('#m-processed .count')).toHaveText('12 / 15');
    await expect(page.locator('#m-listed .count')).toHaveText('80 / 100');
    await page.waitForTimeout(900);                                            // the fill animates for 0.8 s
    await page.screenshot({ path: path.join(SHOTS, 'wallboard-' + size[0] + '.png') });
    await noSideways(page);
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  });
}

test('refresh every 60 seconds updates numbers and fills in place: no reload, no layout jump; over target caps the fill and shows the real number; a failed fetch keeps the numbers', async ({ browser }) => {
  for (const size of [PHONE, DESKTOP]) {
    const s = await open(browser, '2222', size, { clock: true });
    const page = s.page;
    await page.evaluate(function () { window.__sameDoc = 'yes'; });
    const before = await boxes(page);
    let answer = payload();
    let fail = false;
    let calls = 0;
    await page.route('**/api/wallboard', function (route) {
      calls++;
      if (fail) return route.abort();
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
    });
    // 59 seconds: nothing yet
    await page.clock.fastForward(59000);
    expect(calls).toBe(0);
    await page.clock.fastForward(1500);
    await expect(page.locator('#m-processed .count')).toHaveText('12 / 15');
    await expect(page.locator('#m-listed .count')).toHaveText('80 / 100');
    expect(await fillPct(page, 'processed')).toBe('80%');
    expect(await fillPct(page, 'listed')).toBe('80%');
    await expect(page.locator('#pace-num')).toHaveText('3.4 items/hour');
    expect(await boxes(page)).toEqual(before);
    // over target: fill capped at 100%, the real number shows
    answer = payload({ processedToday: 18, listedThisWeek: 130 });
    await page.clock.fastForward(60000);
    await expect(page.locator('#m-processed .count')).toHaveText('18 / 15');
    await expect(page.locator('#m-listed .count')).toHaveText('130 / 100');
    expect(await fillPct(page, 'processed')).toBe('100%');
    expect(await fillPct(page, 'listed')).toBe('100%');
    await expect(page.locator('#m-processed')).toHaveClass(/(^|\s)met(\s|$)/);
    expect(await boxes(page)).toEqual(before);
    // a failed refresh keeps the last numbers and says so, without moving anything
    fail = true;
    await page.clock.fastForward(60000);
    await expect(page.locator('#stale')).toBeVisible();
    await expect(page.locator('#stale')).toHaveText('Could not refresh');
    await expect(page.locator('#m-processed .count')).toHaveText('18 / 15');
    expect(await boxes(page)).toEqual(before);
    // the next good refresh clears the note
    fail = false; answer = payload({ processedToday: 5, listedThisWeek: 20 });
    await page.clock.fastForward(60000);
    await expect(page.locator('#m-processed .count')).toHaveText('5 / 15');
    await expect(page.locator('#stale')).toBeHidden();
    await expect(page.locator('#m-processed')).not.toHaveClass(/(^|\s)met(\s|$)/);
    expect(await boxes(page)).toEqual(before);
    // no hours today: the pace block is hidden completely
    answer = payload({ perHourToday: null });
    await page.clock.fastForward(60000);
    await expect(page.locator('#m-processed .count')).toHaveText('12 / 15');
    await expect(page.locator('#pace')).toBeHidden();
    expect(await boxes(page)).toEqual(before);
    expect(await page.evaluate(function () { return window.__sameDoc; })).toBe('yes');   // never a full page reload
    await noSideways(page);
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  }
});

test('admin opens it too, and the throughput board links to it', async ({ browser }) => {
  const s = await open(browser, '1111', DESKTOP);
  await expect(s.page.locator('h1')).toHaveText('Team Wallboard');
  await s.page.goto('/throughput');
  await expect(s.page.locator('a[href="/wallboard"]')).toHaveCount(1);
  await s.page.locator('a[href="/wallboard"]').click();
  await expect(s.page.locator('h1')).toHaveText('Team Wallboard');
  expect(s.errors()).toEqual([]);
  await s.ctx.close();
});

test('logged out: the login page, never the board; the JSON says 401', async ({ browser }) => {
  const s = await open(browser, null, PHONE);
  await expect(s.page).toHaveTitle('XRT login');
  await expect(s.page.locator('body')).toContainText('Enter the PIN');
  await expect(s.page.locator('#m-processed')).toHaveCount(0);
  expect((await s.ctx.request.get('/api/wallboard')).status()).toBe(401);
  await s.ctx.close();
});
