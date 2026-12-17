'use strict';
// The throughput board in a phone-sized browser: every section, the sold-history note, empty data, staff and logged-out, no console errors.
// Seeded by playwright.throughput.config.js (relative dates, so it holds on any day). The tests that change files put them back.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_TP_DATA_DIR;
const PORT = process.env.XRT_TP_PORT || '4201';
const SOLD = path.join(DATA, 'sold-history.json');
const FX = require('../throughput-fixtures');
const profit = require('../../xrt-profit');

async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  if (pin) expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  const resp = await page.goto(url);
  return { ctx: ctx, page: page, resp: resp, errors: function () { return errors.slice(); } };
}
const rowsOf = function (page, heading) { return page.locator('.card', { has: page.locator('h3', { hasText: heading }) }).locator('tr'); };

test('admin: every section shows its numbers on a phone, no console errors, no sideways scrolling of the page', async ({ browser }) => {
  const s = await open(browser, '1111', '/throughput');
  const page = s.page;
  await expect(page.locator('h1')).toHaveText('Throughput');
  await expect(page.locator('#view h3')).toHaveCount(8);
  await expect(rowsOf(page, 'Daily, last 14 days')).toHaveCount(15);          // header + 14 days
  await expect(rowsOf(page, 'Weekly, last 8 weeks')).toHaveCount(9);
  await expect(page.locator('#view')).toContainText('Listed this week vs quota');
  await expect(page.locator('#view')).toContainText('Backlog quota');
  await expect(page.locator('#view')).toContainText('Funnel now');
  await expect(rowsOf(page, 'Funnel now')).toHaveCount(9);          // header + 8 stages (one is the scheduled sub-count)
  await expect(page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  await expect(page.locator('#view')).toContainText('Held: Kendall to set price (1)');
  await expect(rowsOf(page, 'Held: Kendall')).toHaveCount(2);
  await expect(page.locator('#view')).toContainText('counts are everyone');
  await expect(page.locator('#view')).toContainText('The scanner does not save who processed or listed an item');
  await expect(page.locator('#view')).toContainText('Trends');
  await expect(page.locator('#soldNote')).toHaveCount(0);
  // today's row is first in the daily table and shows 2 processed
  const first = rowsOf(page, 'Daily, last 14 days').nth(1).locator('td');
  await expect(first.nth(1)).toHaveText('2');
  // nav has the admin-only link
  await expect(page.locator('a[href="/throughput"]').first()).toBeVisible();
  // the page itself does not scroll sideways (tables scroll inside their own box)
  const over = await page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; });
  expect(over).toBeLessThanOrEqual(1);
  // no buyer data on the page
  expect(await page.locator('body').innerText()).not.toMatch(/buyer|Buyer Secret/i);
  expect(s.errors()).toEqual([]);
  await s.ctx.close();
});

test('sold history not complete: the note shows and the sold cells are blank, not low numbers', async ({ browser }) => {
  const saved = fs.readFileSync(SOLD, 'utf8');
  try {
    const j = JSON.parse(saved); j.backfill = { status: 'running' }; fs.writeFileSync(SOLD, JSON.stringify(j));
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#soldNote')).toContainText('Sold history not complete');
    const first = s.page.locator('.card', { has: s.page.locator('h3', { hasText: 'Daily, last 14 days' }) }).locator('tr').nth(1).locator('td');
    await expect(first.nth(3)).toHaveText('\u2014');
    await expect(first.nth(4)).toHaveText('\u2014');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally { fs.writeFileSync(SOLD, saved); }
});
test('empty data shows zeros and empty notes, not an error', async ({ browser }) => {
  const items = path.join(DATA, 'items'), parked = path.join(DATA, 'items-parked'), saved = fs.readFileSync(SOLD, 'utf8');
  fs.renameSync(items, parked);
  try {
    fs.unlinkSync(SOLD);
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#view h3')).toHaveCount(8);
    await expect(s.page.locator('#view')).toContainText('Nothing is waiting.');
    await expect(s.page.locator('#view')).toContainText('Nothing is waiting for a price.');
    await expect(s.page.locator('#soldNote')).toContainText('Sold history not complete');
    await expect(s.page.locator('#view')).not.toContainText('Could not load');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally { fs.renameSync(parked, items); fs.writeFileSync(SOLD, saved); }
});

test('staff are refused on both routes and a logged-out visitor gets the login page', async ({ browser }) => {
  const staff = await open(browser, '2222', '/throughput');
  expect(staff.resp.status()).toBe(403);
  await expect(staff.page.locator('body')).not.toContainText('Daily, last 14 days');
  expect((await staff.ctx.request.get('/api/throughput')).status()).toBe(403);
  await staff.ctx.close();
  const out = await open(browser, null, '/throughput');
  await expect(out.page.locator('body')).toContainText('Enter the PIN');
  await expect(out.page.locator('body')).not.toContainText('Daily, last 14 days');
  expect((await out.ctx.request.get('/api/throughput')).status()).toBe(401);
  await out.ctx.close();
});

test('a scheduled listing shows "(scheduled for ...)" in the stuck list, is not counted as listed, and the page sees the change at once (cache)', async ({ browser }) => {
  const today = profit.pacificYmd(new Date().toISOString());
  const s0 = await open(browser, '1111', '/throughput');
  await expect(s0.page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  const listedBefore = await rowsOf(s0.page, 'Funnel now').filter({ hasText: /^Listed/ }).locator('td').nth(1).innerText();
  const quotaBefore = await s0.page.locator('.card', { has: s0.page.locator('h3', { hasText: 'Listed this week vs quota' }) }).locator('p.note').first().innerText();
  await s0.ctx.close();
  FX.seedScheduled(DATA, { today: today });
  try {
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#view')).toContainText('Stuck: processed, not listed (7)');
    await expect(s.page.locator('.sched')).toHaveCount(1);
    await expect(s.page.locator('.sched')).toContainText('(scheduled for ' + FX.ymdAdd(today, 3) + ')');
    const row = s.page.locator('tr', { has: s.page.locator('.sched') });
    await expect(row.locator('td').nth(0)).toHaveText('3191');
    await expect(rowsOf(s.page, 'Funnel now').filter({ hasText: /scheduled for later/ }).locator('td').nth(1)).toHaveText('1');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally {
    ['3191', '3192'].forEach(function (k) { fs.rmSync(path.join(DATA, 'items', k), { recursive: true, force: true }); });
  }
  const s2 = await open(browser, '1111', '/throughput');
  await expect(s2.page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  await expect(s2.page.locator('.sched')).toHaveCount(0);
  expect(await rowsOf(s2.page, 'Funnel now').filter({ hasText: /^Listed/ }).locator('td').nth(1).innerText()).toBe(listedBefore);
  expect(await s2.page.locator('.card', { has: s2.page.locator('h3', { hasText: 'Listed this week vs quota' }) }).locator('p.note').first().innerText()).toBe(quotaBefore);
  await s2.ctx.close();
});

test('sales with no sale date: the small note shows only when there are some', async ({ browser }) => {
  const saved = fs.readFileSync(SOLD, 'utf8');
  try {
    const s0 = await open(browser, '1111', '/throughput'); await expect(s0.page.locator('#view h3').first()).toBeVisible(); await expect(s0.page.locator('#soldUndated')).toHaveCount(0); await s0.ctx.close();
    const j = JSON.parse(saved); j.sales.NODATE = { key: 'NODATE', sku: 'A', qty: 2 }; j.sales.NODATE2 = { key: 'NODATE2', sku: 'A', qty: 1, sold_at: 'whenever' }; fs.writeFileSync(SOLD, JSON.stringify(j));
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#soldUndated')).toHaveText('2 sales have no sale date and are not in the daily or weekly counts.');
    expect(s.errors()).toEqual([]); await s.ctx.close();
  } finally { fs.writeFileSync(SOLD, saved); }
});

test('phone layout: dates stay on one line, the page does not scroll sideways, wide tables scroll inside their own box (390 px)', async ({ browser }) => {
  const s = await open(browser, '1111', '/throughput');
  await expect(s.page.locator('#view h3').first()).toBeVisible();
  // every date cell in the Day and Week columns is one line and not clipped
  const info = await s.page.evaluate(function () {
    const out = [];
    document.querySelectorAll('.card').forEach(function (card) {
      const h = card.querySelector('h3').textContent;
      if (!/^(Daily|Weekly|Reese)/.test(h)) return;
      card.querySelectorAll('tr').forEach(function (tr, i) {
        if (!i) return; const td = tr.querySelector('td'); const lh = parseFloat(getComputedStyle(td).lineHeight) || 18;
        out.push({ h: h.slice(0, 6), text: td.textContent, white: getComputedStyle(td.querySelector('.nw') || td).whiteSpace, lines: Math.round(td.querySelector('.nw') ? td.querySelector('.nw').getBoundingClientRect().height / lh : td.getBoundingClientRect().height / (lh + 16)) });
      });
    });
    return out;
  });
  expect(info.length).toBeGreaterThan(30);
  info.forEach(function (x) { expect(x.white, x.h + ' ' + x.text).toBe('nowrap'); expect(x.lines, x.h + ' ' + x.text).toBeLessThanOrEqual(1); });
  expect(await s.page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; })).toBeLessThanOrEqual(1);
  // the Trends table: all five columns present, readable, inside its own box
  const trends = s.page.locator('.card', { has: s.page.locator('h3', { hasText: 'Trends' }) });
  await expect(trends.locator('tr').first().locator('th')).toHaveCount(5);
  await expect(trends.locator('tr')).toHaveCount(4);
  await expect(trends).toContainText('Last week, whole');
  const box = await trends.locator('.wrap').evaluate(function (w) { return { sw: w.scrollWidth, cw: w.clientWidth }; });
  expect(box.sw).toBeLessThanOrEqual(box.cw + 1);                      // the trends table fits a phone without even needing its own scroll
  await s.ctx.close();
});
