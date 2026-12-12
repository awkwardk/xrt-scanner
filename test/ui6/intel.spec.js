'use strict';
// Sales Intel in a phone-sized browser: every tab, the range, search and sort controls, empty states, no console errors.
// Writes its own data files and puts the seeded ones back afterwards (the pricing spec runs after this file).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_PE_DATA_DIR;
const PORT = process.env.XRT_PE_PORT || '4195';
const SOLD = path.join(DATA, 'sold-history.json'), ACTIVE = path.join(DATA, 'active-listings.json');
let savedSold = null, savedActive = null;
const day = function (n) { return new Date(Date.now() - n * 86400000).toISOString(); };
const sale = function (id, title, price, daysAgo, extra) { return Object.assign({ key: 'I' + id + '|L' + id, orderId: 'I' + id, itemId: '5' + id, sku: 'K' + id, title: title, unit_price: price, qty: 1, lot: 1, sold_at: day(daysAgo), buyer_username: '', buyer_name: '' }, extra || {}); };

test.beforeAll(function () {
  savedSold = fs.existsSync(SOLD) ? fs.readFileSync(SOLD, 'utf8') : null; savedActive = fs.existsSync(ACTIVE) ? fs.readFileSync(ACTIVE, 'utf8') : null;
});
test.afterAll(function () {
  if (savedSold != null) fs.writeFileSync(SOLD, savedSold); else if (fs.existsSync(SOLD)) fs.unlinkSync(SOLD);
  if (savedActive != null) fs.writeFileSync(ACTIVE, savedActive); else if (fs.existsSync(ACTIVE)) fs.unlinkSync(ACTIVE);
});
const put = function (sales, items) {
  const o = {}; sales.forEach(function (s) { o[s.key] = s; });
  fs.writeFileSync(SOLD, JSON.stringify({ version: 1, sales: o, backfill: { status: 'done' }, synced_at: new Date().toISOString() }));
  fs.writeFileSync(ACTIVE, JSON.stringify({ at: new Date().toISOString(), items: items }));
};
async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  await page.goto(url);
  return { ctx: ctx, page: page, errors: function () { return errors.slice(); } };
}

test('Sales Intel: all four tabs show the numbers, the range / search / sort controls work, nothing fails in the console', async ({ browser }) => {
  put([
    sale(1, 'Dell WD19 docking station', 50, 5, { buyer_username: 'amy', buyer_name: 'Amy Example' }),
    sale(2, 'Dell WD19 docking station', 60, 40, { buyer_username: 'amy' }),
    sale(3, 'Dell WD19 docking station', 30, 200, { buyer_username: 'bob' }),
    sale(4, 'Cisco Catalyst 2960X switch', 90, 10, { buyer_username: 'amy' }),
    sale(5, 'Cisco Catalyst 2960X switch', 110, 20, { buyer_username: 'zed' }),
    sale(6, 'USB-C cable', 8, 3, { buyer_username: 'cy' })
  ], [
    { itemId: '1', sku: '3185', title: 'Slow switch', price: 80, startTime: day(95), originalPrice: 90, watchers: 1 },
    { itemId: '2', sku: '3186', title: 'Mid item', price: 40, startTime: day(40) },
    { itemId: '3', sku: '3099-B1', title: 'Protected thing', price: 5, startTime: day(300) }
  ]);
  const { ctx, page, errors } = await open(browser, '1111', '/intel');
  // tab 1
  await expect(page.locator('#view table').first()).toContainText('Docking Stations');
  await expect(page.locator('#view')).toContainText('6 sales');
  await expect(page.locator('#view')).toContainText('Lots vs singles');
  await expect(page.locator('#view')).toContainText('Order value');
  await page.locator('#view select').selectOption('d30');
  await expect(page.locator('#view')).toContainText('4 sales');                      // the 40 and 200 day old sales drop out
  await page.locator('#view select').selectOption('d90');
  await expect(page.locator('#view')).toContainText('5 sales');
  await page.locator('#view select').selectOption('all');
  // tab 2
  await page.locator('#t2').click();
  await expect(page.locator('#view .card')).toHaveCount(2);                          // WD19 docks and the Catalyst: both sold twice or more
  await page.locator('#view input[type=search]').fill('catalyst');
  await expect(page.locator('#view .card')).toHaveCount(1);
  await expect(page.locator('#view .card').first()).toContainText('Repeat buyers');
  await page.locator('#view input[type=search]').fill('nothing matches this');
  await expect(page.locator('#view')).toContainText('No match.');
  await page.locator('#view input[type=search]').fill('');
  await page.locator('#view select').selectOption('count');
  await expect(page.locator('#view .card').first()).toContainText('3 sales');         // sorted by sale count: the docks first
  await page.locator('#view select').selectOption('revenue');
  await expect(page.locator('#view .card').first()).toContainText('Catalyst');       // by revenue: the switches ($200 vs $140)
  // tab 3
  await page.locator('#t3').click();
  await expect(page.locator('#view .card')).toHaveCount(1);                           // only amy ordered twice or more
  await expect(page.locator('#view .card').first()).toContainText('amy');
  await expect(page.locator('#view .card').first()).toContainText('Amy Example');
  await expect(page.locator('#view .card').first()).toContainText('(PT)');
  await page.locator('#view input[type=search]').fill('zzz');
  await expect(page.locator('#view')).toContainText('No match.');
  // tab 4
  await page.locator('#t4').click();
  await expect(page.locator('#view')).toContainText('2 active listings');             // the protected listing is not counted
  await expect(page.locator('#view')).toContainText('Slow switch');
  await expect(page.locator('#view')).not.toContainText('Protected thing');
  await expect(page.locator('#view')).toContainText('Mid item');                      // the default is 30+ days: 95 and 40 days
  await page.locator('#view select').selectOption('60');
  await expect(page.locator('#view')).not.toContainText('Mid item');
  await expect(page.locator('#view')).toContainText('Slow switch');
  await page.locator('#view select').selectOption('90');
  await expect(page.locator('#view')).toContainText('Slow switch');
  await expect(page.locator('#view')).toContainText('No sold item matches a saved listing yet');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Sales Intel: with no sales and no listings every tab says so plainly', async ({ browser }) => {
  put([], []);
  const { ctx, page, errors } = await open(browser, '1111', '/intel');
  await expect(page.locator('#view')).toContainText('No sales in this range.');
  await page.locator('#t2').click(); await expect(page.locator('#view')).toContainText('No model has sold twice yet.');
  await page.locator('#t3').click(); await expect(page.locator('#view')).toContainText('No buyer names saved yet');
  await page.locator('#t4').click(); await expect(page.locator('#view')).toContainText('No active listings saved yet');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Sales Intel: a failed data request shows a message, and staff cannot open the page', async ({ browser }) => {
  put([], []);
  const { ctx, page, errors } = await open(browser, '1111', '/settings');
  await expect(page.locator('a[href="/intel"]')).toBeVisible();                       // the link from Settings / Tools
  await page.route('**/api/intel/summary', function (r) { r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }); });
  await page.goto('/intel');
  await expect(page.locator('#view')).toContainText('Could not load the numbers');
  expect(errors().filter(function (e) { return !/status of 500/.test(e); })).toEqual([]);
  await ctx.close();
  const s = await open(browser, '2222', '/settings');
  await expect(s.page.locator('a[href="/intel"]')).toHaveCount(0);
  const res = await s.ctx.request.get('/intel'); expect(res.status()).toBe(403);
  await s.ctx.close();
});
