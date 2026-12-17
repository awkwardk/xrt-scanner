'use strict';
// The throughput board in a phone-sized browser: every section, the sold-history note, empty data, staff and logged-out, no console errors.
// Seeded by playwright.throughput.config.js (relative dates, so it holds on any day). The tests that change files put them back.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_TP_DATA_DIR;
const PORT = process.env.XRT_TP_PORT || '4201';
const SOLD = path.join(DATA, 'sold-history.json');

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
  await expect(rowsOf(page, 'Funnel now')).toHaveCount(8);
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
