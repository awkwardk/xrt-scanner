'use strict';
// /listings2 workflow controls at phone width: Approve (mark Ready) -> Select all Ready, Regenerate, Add photo, Back to listings.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_WF_DATA_DIR;
const PORT = process.env.XRT_WF_PORT || '4196';
const rec = function (sku) { return JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(sku), 'listing.json'), 'utf8')); };
const calls = function () { const f = path.join(DATA, 'fake-ebay-calls.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; };
const control = function (c) { fs.writeFileSync(path.join(DATA, 'fake-ebay-control.json'), JSON.stringify(c)); };
const REGEN = JSON.stringify({ title: 'Regenerated Latitude 5520 Laptop Used Working', condition_box: 'Used. Powers on.', description_html: '<p>A tested laptop.</p>', suggested_price: 150, avg_sold_price: 150 });
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };

async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  page.on('dialog', function (d) { dialogs.push(d.message()); d.dismiss(); });
  await page.goto(url || '/listings2');
  if (!url) await expect(page.locator('.card').first()).toBeVisible();
  return { ctx: ctx, page: page, errors: function () { return errors.slice(); }, dialogs: dialogs };
}

test('Approve (mark Ready): offered only to Kendall on a Needs attention card with no hard blocker; Cancel changes nothing; Yes moves it to Ready and Select all Ready takes it', async ({ browser }) => {
  // Reese: no Approve button anywhere
  const r = await open(browser, '2222');
  await expect(r.page.locator('[data-act="approve_ready"]')).toHaveCount(0);
  await r.ctx.close();
  const { ctx, page, errors, dialogs } = await open(browser, '1111');
  await expect(card(page, '3182')).toHaveAttribute('data-status', 'needs_attention');
  await expect(card(page, '3182').locator('[data-act="approve_ready"]')).toBeVisible();
  await expect(card(page, '3182').locator('[data-act="regen"]')).toBeVisible();
  await expect(card(page, '3181').locator('[data-act="approve_ready"]')).toHaveCount(0);          // hard blockers: no Approve
  await expect(card(page, '3181').locator('[data-act="list"]')).toBeDisabled();
  await expect(card(page, '3185').locator('[data-act="approve_ready"]')).toHaveCount(0);          // already Ready
  // Cancel: nothing changes
  await card(page, '3182').locator('[data-act="approve_ready"]').click();
  await expect(page.locator('#sheet h3')).toHaveText('Approve with these warnings?');
  await expect(page.locator('#sheet li').first()).toBeVisible();
  await page.locator('#cancel').click();
  await expect(card(page, '3182')).toHaveAttribute('data-status', 'needs_attention');
  expect((rec(3182).l2 || {}).stage || null).toBe(null);
  // the server cannot be reached: a message, nothing changed
  await page.route('**/api/listings2/3182/action', function (route) { route.abort(); });
  await card(page, '3182').locator('[data-act="approve_ready"]').click();
  await expect.poll(function () { return dialogs.length; }).toBeGreaterThan(0);
  expect(dialogs[dialogs.length - 1]).toMatch(/No answer from the app/);
  await page.unroute('**/api/listings2/3182/action');
  // Yes
  await card(page, '3182').locator('[data-act="approve_ready"]').click();
  await page.locator('#ok').click();
  await expect(card(page, '3182')).toHaveAttribute('data-status', 'ready');
  expect(rec(3182).l2.stage).toBe('approved');
  // Select all Ready now includes it, and List selected counts it (not pressed)
  await page.locator('#selall').click();
  await expect(card(page, '3182').locator('input.bulk')).toBeChecked();
  const n = await page.locator('.card[data-status="ready"]').count();
  await expect(page.locator('#barbtn')).toContainText('List selected (' + n + ')');
  expect(calls().filter(function (c) { return c.call === 'AddItem'; }).length).toBe(0);            // nothing was sent to eBay
  // the card that still has a hard blocker stays out
  await expect(card(page, '3181')).toHaveAttribute('data-status', 'needs_attention');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Regenerate: a note box, Cancel does nothing, Yes rewrites the card from the AI, a failure shows the error and changes nothing', async ({ browser }) => {
  control({ openrouter: { status: 200, content: REGEN } });
  const { ctx, page, errors } = await open(browser, '1111');
  const before = rec(3186).listing.title;
  await card(page, '3186').locator('[data-act="regen"]').click();
  await expect(page.locator('#sheet h3')).toHaveText('Regenerate');
  await expect(page.locator('#rgnote')).toBeVisible();
  await page.locator('#cancel').click();
  expect(rec(3186).listing.title).toBe(before);
  expect(calls().filter(function (c) { return c.call === 'OPENROUTER'; }).length).toBe(0);
  // failure
  control({ openrouter: { status: 500, message: 'down' } });
  await card(page, '3186').locator('[data-act="regen"]').click();
  await page.locator('#ok').click();
  await expect(page.locator('#sheet .err')).toBeVisible();
  await expect(page.locator('#ok')).toBeEnabled();
  expect(rec(3186).listing.title).toBe(before);
  await page.locator('#cancel').click();
  // success, with a note that has a dictation slip
  control({ openrouter: { status: 200, content: REGEN } });
  await card(page, '3186').locator('[data-act="regen"]').click();
  await page.locator('#rgnote').fill('it is untrusted, has the charger');
  await page.locator('#ok').click();
  await expect(page.locator('#sheet')).toBeEmpty();
  await expect(card(page, '3186')).toContainText('Regenerated Latitude 5520 Laptop');
  expect(rec(3186).listing.title).toBe('Regenerated Latitude 5520 Laptop Used Working');
  await expect(card(page, '3186')).toHaveAttribute('data-status', /needs_attention|ready/);
  const bodies = calls().filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n');
  expect(bodies).toContain('untested'); expect(bodies).not.toContain('untrusted, has');
  expect(bodies).toMatch(/lazy Susan/i);
  expect(errors().filter(function (e) { return !/status of 502/.test(e); })).toEqual([]);
  await ctx.close();
});

test('Add photo: a picture is added to the card and the count updates; a file that is not a picture is refused with a message', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111');
  const count = function () { return page.evaluate(function () { return fetch('/api/listings2').then(function (r) { return r.json(); }).then(function (d) { return d.items.filter(function (x) { return x.sku == 3187; })[0].photos.length; }); }); };
  const before = await count();
  const jpg = await page.evaluate(function () { var c = document.createElement('canvas'); c.width = 60; c.height = 40; var g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 60, 40); g.fillStyle = '#fff'; g.fillRect(10, 10, 20, 15); return c.toDataURL('image/jpeg', 0.9).split(',')[1]; });
  await expect(card(page, '3187').locator('label.addtile')).toBeVisible();
  const input = card(page, '3187').locator('input[data-addphoto="3187"]');
  await input.setInputFiles({ name: 'extra.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg, 'base64') });
  await expect(page.locator('#phcount_3187')).toContainText('Added 1 photo');
  await expect(page.locator('#phcount_3187')).toContainText('eBay was not changed');
  expect(await count()).toBe(before + 1);
  expect(rec(3187).outputPhotos.length).toBe(before + 1);
  expect(calls().filter(function (c) { return /AddItem|ReviseFixedPriceItem/.test(c.call || ''); }).length).toBe(0);
  // not a picture
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('this is not a picture') });
  await expect(page.locator('#phcount_3187')).toContainText('could not be read');
  expect(await count()).toBe(before + 1);
  // server refuses (network gone): a message, nothing added
  await page.route('**/api/listings2/3187/photos', function (route) { route.abort(); });
  await input.setInputFiles({ name: 'again.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg, 'base64') });
  await expect(page.locator('#phcount_3187')).toContainText('No answer from the app');
  await page.unroute('**/api/listings2/3187/photos');
  expect(await count()).toBe(before + 1);
  expect(errors().filter(function (e) { return !/ERR_FAILED/.test(e); })).toEqual([]);
  await ctx.close();
});

test('Back to listings goes to /listings2, and the Tools menu offers Sales intel to Kendall only', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/settings');
  const back = page.locator('a', { hasText: 'Back to listings' }).first();
  await expect(back).toHaveAttribute('href', '/listings2');
  await back.click();
  await expect(page).toHaveURL(/\/listings2$/);
  await expect(page.locator('.card').first()).toBeVisible();
  await page.locator('#tools').click();
  await expect(page.locator('#toolsbox a[href="/intel"]')).toBeVisible();
  expect(errors()).toEqual([]);
  await ctx.close();
  const s = await open(browser, '2222');
  await s.page.locator('#tools').click();
  await expect(s.page.locator('#toolsbox a[href="/intel"]')).toHaveCount(0);
  await s.ctx.close();
});

test('Reese (allowed to list): a card Kendall approved with warnings is Ready for him too, Select all Ready takes it, and a card still on Needs attention stays out', async ({ browser }) => {
  const k = await open(browser, '1111');
  const set = await k.ctx.request.post('/api/listings2/settings', { data: { reese_can_list: true } });
  expect(set.ok()).toBeTruthy();
  const ap = await k.ctx.request.post('/api/listings2/3189/action', { data: { action: 'approve', confirmed: true } });
  expect((await ap.json()).success).toBe(true);
  await k.ctx.close();
  const { ctx, page, errors } = await open(browser, '2222');
  await expect(card(page, '3189')).toHaveAttribute('data-status', 'ready');
  await expect(card(page, '3189').locator('[data-act="list"]')).toBeEnabled();
  await expect(card(page, '3188')).toHaveAttribute('data-status', 'needs_attention');      // warnings, never approved
  await expect(page.locator('[data-act="approve_ready"]')).toHaveCount(0);
  await page.locator('#selall').click();
  await expect(card(page, '3189').locator('input.bulk')).toBeChecked();
  await expect(card(page, '3188').locator('input.bulk')).not.toBeChecked();
  expect(errors()).toEqual([]);
  await ctx.close();
  // put the switch back for the other tests
  const k2 = await open(browser, '1111');
  await k2.ctx.request.post('/api/listings2/settings', { data: { reese_can_list: false } });
  await k2.ctx.close();
});

// ─────────────── Promoted report: one task per funding model (Dec 16) ───────────────
const promoFile = function () { const f = path.join(DATA, 'promoted-report.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
const promoPosts = function () { return calls().filter(function (c) { return c.method === 'POST' && c.path === '/sell/marketing/v1/ad_report_task'; }).map(function (c) { return JSON.parse(c.body); }); };

test('/promoted: loads clean with no report yet; Refresh makes two single-model tasks and shows the merged rows, the report time and the 7-day window', async ({ browser }) => {
  try { fs.rmSync(path.join(DATA, 'promoted-report.json')); } catch (e) { /* none yet */ }
  control({ promoted: {} });
  const { ctx, page, errors, dialogs } = await open(browser, '1111', '/promoted');
  await expect(page.locator('h1')).toHaveText('Promoted listings');
  await expect(page.locator('li').first()).toHaveText('No report yet.');
  const before = promoPosts().length;
  await page.locator('#promoBtn').click();
  await expect(page.locator('#promoWhen')).toBeVisible();                                   // page reloaded with the saved report
  await expect(page.locator('#promoWhen')).toContainText('Report from ');
  await expect(page.locator('#promoWindow')).toContainText('(7 days).');
  await expect(page.locator('li', { hasText: 'Monitor' })).toContainText('Ad fees $3.50 · sales $70.00');
  await expect(page.locator('li', { hasText: 'Mouse' })).toBeVisible();                     // only in the CPS report
  await expect(page.locator('li', { hasText: 'Keyboard' })).toBeVisible();                  // only in the CPC report
  await expect(page.locator('body')).not.toContainText('eBay did not start a report');
  const posts = promoPosts().slice(before);
  expect(posts.length).toBe(2);
  posts.forEach(function (b) { expect(b.fundingModels.length).toBe(1); });
  expect(errors()).toEqual([]); expect(dialogs).toEqual([]);
  await ctx.close();
});

test('/promoted: one half still pending shows "still preparing"; the next page load finishes it', async ({ browser }) => {
  control({ promoted: { status: { CPC: 'PENDING' } } });
  const { ctx, page, errors } = await open(browser, '1111', '/promoted');
  await page.locator('#promoBtn').click();
  await expect(page.locator('body')).toContainText('eBay is still preparing the report');
  expect(promoFile().pending).toBe(true);
  control({ promoted: { status: { CPC: 'SUCCESS' } } });
  await page.reload();
  await expect(page.locator('body')).not.toContainText('still preparing');
  await expect(page.locator('li', { hasText: 'Keyboard' })).toBeVisible();
  expect(promoFile().pending).toBe(false);
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('/promoted: CPC refused (403 / 35089) shows the CPS rows with a note; both refused shows eBay\'s reason next to the button and re-enables it', async ({ browser }) => {
  control({ promoted: { refuse: { CPC: { status: 403, errorId: 35089, message: 'You are currently not authorized to access the Promoted Listings Advanced program. Please contact support' } } } });
  const { ctx, page, errors, dialogs } = await open(browser, '1111', '/promoted');
  await page.locator('#promoBtn').click();
  await expect(page.locator('body')).toContainText('The Cost Per Click (CPC) half is missing.');
  await expect(page.locator('li', { hasText: 'Monitor' })).toBeVisible();
  await expect(page.locator('li', { hasText: 'Keyboard' })).toHaveCount(0);
  control({ promoted: { refuse: { CPS: { status: 400, errorId: 35121, message: 'The fundingModel is invalid.' }, CPC: { status: 400, errorId: 35124, message: 'Multiple funding models are not supported.' } } } });
  await page.locator('#promoBtn').click();
  await expect(page.locator('#promoMsg')).toContainText('eBay refused the CPS report (HTTP 400, error 35121): The fundingModel is invalid.');
  await expect(page.locator('#promoBtn')).toBeEnabled();
  await expect(page.locator('li', { hasText: 'Monitor' })).toBeVisible();                   // the older rows stay
  expect(errors()).toEqual([]); expect(dialogs).toEqual([]);
  await ctx.close();
});

test('/promoted: the server cannot be reached -> a plain message, button back on, no console error from our code', async ({ browser }) => {
  control({ promoted: {} });
  const { ctx, page, dialogs } = await open(browser, '1111', '/promoted');
  await page.route('**/api/promoted/refresh', function (route) { route.abort(); });
  await page.locator('#promoBtn').click();
  await expect(page.locator('#promoMsg')).toHaveText('Could not reach the server. Try again.');
  await expect(page.locator('#promoBtn')).toBeEnabled();
  expect(dialogs).toEqual([]);
  await ctx.close();
});
