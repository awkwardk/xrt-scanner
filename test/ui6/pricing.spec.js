'use strict';
// The floor scanner and the /listings2 price-source line, in a phone-sized browser. Fake eBay and fake OpenRouter underneath.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_PE_DATA_DIR;
const PORT = process.env.XRT_PE_PORT || '4195';
const control = function (c) { fs.writeFileSync(path.join(DATA, 'fake-ebay-control.json'), JSON.stringify(c)); };
const SW = 'Cisco Catalyst 2960-24TT switch';
const calls = function () { const f = path.join(DATA, 'fake-ebay-calls.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; };

async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  const r = await ctx.request.post('/api/login', { data: { pin: pin } });
  expect(r.ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  await page.goto(url);
  return { ctx: ctx, page: page, errors: function () { return errors.slice(); } };
}
// the scanner reads the camera; the test hands it a picture directly
const scanNow = function (page) { return page.evaluate(function () { analyze('A'.repeat(400)); }); };

test('scanner: price, source label and comp summary stay on screen until tapped; Product Research link is pre-filled; the last scan stays on the scanner screen', async ({ browser }) => {
  control({ openrouter: { status: 200, content: SW } });
  const { ctx, page, errors } = await open(browser, '1111', '/');
  await expect(page.locator('#scannerScreen')).toBeVisible();
  await scanNow(page);
  await expect(page.locator('#resultScreen')).toHaveClass(/active/);
  await expect(page.locator('#resultVerdict')).toHaveText('KEEP');
  await expect(page.locator('#resultPrice')).toHaveText('$64');
  await expect(page.locator('#resultSource')).toHaveText('XRT sold history');
  await expect(page.locator('#resultComp')).toContainText("3 of XRT's own sales");
  const link = page.locator('#resultLink');
  await expect(link).toBeVisible();
  expect(await link.getAttribute('href')).toContain('sh/research');
  expect(await link.getAttribute('href')).toContain('keywords=Cisco');
  await page.waitForTimeout(9000);                                   // longer than the old auto-dismiss
  await expect(page.locator('#resultScreen')).toHaveClass(/active/);
  await expect(page.locator('#resultPrice')).toHaveText('$64');
  await page.locator('#resultScreen').click({ position: { x: 20, y: 300 } });
  await expect(page.locator('#scannerScreen')).toHaveClass(/active/);
  await expect(page.locator('#lastScan')).toBeVisible();
  await expect(page.locator('#lastScan')).toContainText('KEEP');
  await expect(page.locator('#lastScan')).toContainText('$64');
  await expect(page.locator('#lastScan')).toContainText('XRT sold history');
  await expect(page.locator('#lastScan a')).toHaveAttribute('href', /sh\/research/);
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('scanner: a lookup error, an empty result and a network error are CHECK with an explicit label, never KEEP', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/');
  const result = async function () { await expect(page.locator('#resultScreen')).toHaveClass(/active/); return { v: await page.locator('#resultVerdict').textContent(), src: await page.locator('#resultSource').textContent(), price: await page.locator('#resultPrice').textContent() }; };
  const next = async function () { await page.locator('#resultScreen').click({ position: { x: 20, y: 300 } }); await expect(page.locator('#scannerScreen')).toHaveClass(/active/); await page.evaluate(function () { scanLocked = false; }); };
  // eBay refuses the active-listing search and XRT never sold this
  control({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_fail: 403 });
  await scanNow(page);
  let r = await result();
  expect(r).toEqual({ v: 'CHECK', src: 'Lookup error', price: '--' });
  await expect(page.locator('#resultComp')).toContainText('Check by hand');
  await next();
  // empty
  control({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_items: [] });
  await scanNow(page);
  r = await result();
  expect(r.v).toBe('CHECK'); expect(r.src).toBe('No sales or asks found'); expect(r.price).toBe('--');
  await next();
  // active asks only: labelled as asks, low confidence
  control({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_items: [{ title: 'Juniper EX4200-24T switch', price: { value: '70' }, conditionId: '3000' }, { title: 'Juniper EX4200-24T switch', price: { value: '90' }, conditionId: '3000' }] });
  await scanNow(page);
  r = await result();
  expect(r.src).toBe('Active asks (low confidence)'); expect(r.price).toBe('$80');
  expect(r.v).toBe('CHECK');                                              // asks are a ceiling, not proof of a sale
  await expect(page.locator('#resultComp')).toContainText('active asks (not sales)');
  await next();
  // the server cannot be reached: CHECK, and it says the scan was not saved
  await page.route('**/api/analyze', function (route) { route.abort(); });
  await scanNow(page);
  r = await result();
  expect(r.v).toBe('CHECK'); expect(r.src).toBe('Lookup error');
  await expect(page.locator('#resultComp')).toContainText('NOT saved');
  await page.unroute('**/api/analyze');
  expect(errors().filter(function (e) { return !/ERR_FAILED/.test(e); })).toEqual([]);
  await ctx.close();
});

test('scanner: the saved scan history lists every scan (price, source, verdict, Product Research), scrolls, and is still there after a reload', async ({ browser }) => {
  control({ openrouter: { status: 200, content: SW } });
  const { ctx, page, errors } = await open(browser, '1111', '/');
  // make enough scans for the list to scroll
  for (let i = 0; i < 14; i++) { const r = await ctx.request.post('/api/analyze', { data: { image: 'A'.repeat(400), threshold: 30, lotThreshold: 8 } }); expect((await r.json()).verdict).toBe('KEEP'); }
  await page.reload();
  await page.evaluate(function () { showHistory(); });
  await expect(page.locator('#historyScreen')).toHaveClass(/active/);
  await expect(page.locator('.history-item').first()).toBeVisible();
  expect(await page.locator('.history-item').count()).toBeGreaterThanOrEqual(15);
  const first = page.locator('.history-item').first();
  await expect(first).toContainText(SW);
  await expect(first).toContainText('$64');
  await expect(first).toContainText('XRT sold history');
  await expect(first.locator('.history-verdict')).toHaveText('KEEP');
  await expect(first.locator('a.history-link')).toHaveAttribute('href', /sh\/research/);
  const sc = await page.locator('#historyList').evaluate(function (el) { return { overflow: getComputedStyle(el).overflowY, scrollable: el.scrollHeight > el.clientHeight }; });
  expect(sc.overflow).toBe('auto'); expect(sc.scrollable).toBe(true);
  await page.locator('#historyList').evaluate(function (el) { el.scrollTop = el.scrollHeight; });
  await expect(page.locator('.history-item').last()).toBeInViewport();
  await page.evaluate(function () { hideHistory(); });
  await page.reload();
  await page.evaluate(function () { showHistory(); });
  expect(await page.locator('.history-item').count()).toBeGreaterThanOrEqual(15);       // saved on disk, not just in this page
  // the history screen shows the error scans too, as CHECK
  control({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_fail: 403 });
  await ctx.request.post('/api/analyze', { data: { image: 'A'.repeat(400), threshold: 30, lotThreshold: 8 } });
  await page.evaluate(function () { showHistory(); });
  await expect(page.locator('.history-item').first().locator('.history-verdict')).toHaveText('CHECK');
  await expect(page.locator('.history-item').first()).toContainText('Lookup error');
  expect(errors()).toEqual([]);
  expect(calls().some(function (c) { return c.host === 'www.ebay.com'; })).toBe(false);
  await ctx.close();
});

test('scanner: CHECK screen is tinted; an exception while drawing a good result does not replace it with a "not saved" result; a long history says how many are shown', async ({ browser }) => {
  control({ openrouter: { status: 200, content: SW } });
  const { ctx, page, errors } = await open(browser, '1111', '/');
  // draw failure on a good scan: back to the scanner, nothing claims "not saved"
  await page.evaluate(function () { var orig = showResult; window.showResult = function (d) { window.showResult = orig; throw new Error('draw failed'); }; });
  await scanNow(page);
  await expect(page.locator('#scannerScreen')).toHaveClass(/active/);
  await expect(page.locator('#resultScreen')).not.toHaveClass(/active/);
  await expect(page.locator('body')).not.toContainText('NOT saved');
  await page.evaluate(function () { isAnalyzing = false; scanLocked = false; });
  // CHECK has a tinted background (not black)
  control({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_fail: 403 });
  await scanNow(page);
  await expect(page.locator('#resultScreen')).toHaveClass(/check/);
  const bg = await page.locator('#resultScreen').evaluate(function (el) { return getComputedStyle(el).backgroundColor; });
  expect(bg).not.toBe('rgba(0, 0, 0, 0)'); expect(bg).not.toBe('rgb(0, 0, 0)');
  // more scans saved than shown
  await page.route('**/api/scan-history*', function (r) { r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, total: 1200, scans: [{ at: new Date().toISOString(), item_name: 'x', verdict: 'KEEP', price: 50, source_label: 'XRT sold history' }] }) }); });
  await page.evaluate(function () { showHistory(); });
  await expect(page.locator('#historyList')).toContainText('SAVED: 1200 scans (showing the newest 1)');
  await page.unroute('**/api/scan-history*');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('scanner history screen: empty, load error and export with nothing saved each say so (no crash, no console error)', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/');
  await page.route('**/api/scan-history*', function (r) { r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, total: 0, scans: [] }) }); });
  await page.evaluate(function () { showHistory(); });
  await expect(page.locator('#historyList .history-empty')).toHaveText('No scans saved yet');
  page.once('dialog', function (d) { expect(d.message()).toContain('No scans to export'); d.accept(); });
  await page.evaluate(function () { copyHistory(); }).catch(function () {});
  await page.unroute('**/api/scan-history*');
  await page.route('**/api/scan-history*', function (r) { r.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' }); });
  await page.evaluate(function () { showHistory(); });
  await expect(page.locator('#historyList .history-empty')).toContainText('Could not load the saved scans');
  await page.unroute('**/api/scan-history*');
  expect(errors().filter(function (e) { return !/status of 500/.test(e); })).toEqual([]);
  await ctx.close();
});

test('/listings2 card: a failed lookup and an empty lookup say so in red and are never shown as a price source', async ({ browser }) => {
  const f = path.join(DATA, 'items', '3185', 'listing.json');
  const orig = fs.readFileSync(f, 'utf8');
  try {
    for (const k of [['lookup_error', 'Lookup error', 'Price lookup failed (eBay answered HTTP 403). Check by hand with Product Research.'], ['no_data', 'No sales or asks found', 'No sales of this in XRT history and no matching active listings. Check by hand with Product Research.']]) {
      const rec = JSON.parse(orig); Object.assign(rec.listing.pricing_engine, { source: k[0], source_label: k[1], comp_summary: k[2], price: 0, own: { count: 0 } }); delete rec.listing.pricing_engine.external_sold_test;
      fs.writeFileSync(f, JSON.stringify(rec));
      const { ctx, page, errors } = await open(browser, '1111', '/listings2');
      const line = page.locator('#pricing_3185');
      await expect(line).toContainText(k[1]);
      await expect(line.locator('.err')).toContainText('Check by hand');
      await expect(line.locator('a.prlink')).toHaveAttribute('href', /sh\/research/);
      await expect(page.locator('#exttest_3185')).toHaveCount(0);
      expect(errors()).toEqual([]);
      await ctx.close();
    }
  } finally { fs.writeFileSync(f, orig); }
});

test('/listings2: a draft shows its price source, the XRT sales count and date range, a Product Research link, and the external test beside (not in) the price', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/listings2');
  const c = page.locator('.card[data-sku="3185"]');
  await expect(c).toBeVisible();
  const line = c.locator('#pricing_3185');
  await expect(line).toContainText('XRT sold history');
  await expect(line).toContainText("3 of XRT's sales, 2026-11-01 to 2026-11-21");
  await expect(line.locator('a.prlink')).toHaveAttribute('href', /sh\/research.*keywords=Cisco/);
  await expect(c.locator('#exttest_3185')).toContainText('not used for the price');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Settings sold history button: success, error then continue, empty; staff do not see it', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/settings');
  const day = function (n) { return new Date(Date.now() - n * 86400000).toISOString(); };
  const ord = function (i, price) { return { orderId: 'N' + i, creationDate: day(2 + i), orderPaymentStatus: 'PAID', lineItems: [{ lineItemId: 'M' + i, legacyItemId: '8' + i, sku: String(3000 + i), title: 'HP ProCurve 2510-24 switch', quantity: 1, lineItemCost: { value: String(price) } }] }; };
  // empty: eBay has no orders in the window. Nothing is added, nothing breaks, the 3 saved sales stay.
  control({ openrouter: { status: 200, content: SW }, fulfillment_orders: [] });
  await page.locator('#shBackfill').click();
  await expect(page.locator('#shStatus')).toContainText('Up to date', { timeout: 15000 });
  await expect(page.locator('#shStatus')).toContainText('3 sales saved');
  // error: eBay fails on the first page. The page says it stopped part way and offers to continue; nothing is lost.
  control({ openrouter: { status: 200, content: SW }, fulfillment_orders: [ord(1, 40), ord(2, 44)], fulfillment_fail_at_offset: 0 });
  await page.locator('#shBackfill').click();
  await expect(page.locator('#shStatus')).toContainText('Stopped part way', { timeout: 15000 });
  await expect(page.locator('#shBackfill')).toHaveText('Continue reading');
  await expect(page.locator('#shBackfill')).toBeEnabled();
  // success: eBay is back; continue, the two new sales are saved and the status says up to date
  control({ openrouter: { status: 200, content: SW }, fulfillment_orders: [ord(1, 40), ord(2, 44)], fulfillment_fail_at_offset: 0, fulfillment_failed_once: true });
  await page.locator('#shBackfill').click();
  await expect(page.locator('#shStatus')).toContainText('5 sales saved', { timeout: 15000 });
  await expect(page.locator('#shStatus')).toContainText('Up to date');
  await expect(page.locator('#shBackfill')).toHaveText('Read the last 2 years of XRT sales');
  // the server cannot be reached: the message says nothing was changed and the button comes back
  await page.route('**/api/pricing/sold-history/backfill', function (r) { r.abort(); });
  await page.locator('#shBackfill').click();
  await expect(page.locator('#shStatus')).toContainText('Nothing was changed');
  await expect(page.locator('#shBackfill')).toBeEnabled();
  expect(errors().filter(function (e) { return !/ERR_FAILED/.test(e); })).toEqual([]);
  await ctx.close();
  // staff: no panel, and the status route refuses them
  const s = await open(browser, '2222', '/settings');
  await expect(s.page.locator('#shBackfill')).toHaveCount(0);
  expect((await s.ctx.request.get('/api/pricing/sold-history')).status()).toBe(403);
  expect(s.errors()).toEqual([]);
  await s.ctx.close();
});

test('Settings has the XRT sold history panel (admin), reads the status and starts nothing by itself', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/settings');
  await expect(page.locator('#shStatus')).toContainText(/\d+ sales saved/);
  await expect(page.locator('#shStatus')).toContainText('Up to date');
  await expect(page.locator('#shBackfill')).toBeVisible();
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('/listings2 card: scaling from single-unit sales is worded differently from scaling from other lot sizes', async ({ browser }) => {
  const f = path.join(DATA, 'items', '3185', 'listing.json');
  const orig = fs.readFileSync(f, 'utf8');
  try {
    for (const k of [[[1], /of XRT's single-unit sales, scaled per unit/], [[25], /of XRT's sales of other lot sizes, scaled per unit/], [[25, 1], /of XRT's sales of other lot sizes, scaled per unit/]]) {
      const rec = JSON.parse(orig);
      rec.listing.pricing_engine = Object.assign({}, rec.listing.pricing_engine, { source: 'xrt_sold_history', source_label: 'XRT sold history',
        own: { count: 4, level: 'scaled', from: '2026-11-01', to: '2026-11-21', median: 48, low: 40, high: 57, scaled: { n: 4, sizes: k[0], per_unit_low: 4, per_unit_high: 4.8, target: 12 } } });
      fs.writeFileSync(f, JSON.stringify(rec));
      const { ctx, page, errors } = await open(browser, '1111', '/listings2');
      await expect(page.locator('#pricing_3185')).toContainText('XRT sold history');
      expect(await page.locator('#pricing_3185').textContent()).toMatch(k[1]);
      expect(errors()).toEqual([]);
      await ctx.close();
    }
  } finally { fs.writeFileSync(f, orig); }
});
