'use strict';
/**
 * Revise package page at phone width (390x844). The state API is mocked, so
 * this does not call eBay. Two checks use the real test server: staff cannot
 * open the page, and apply refuses without the confirm word.
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const SHOTS = process.env.XRT_UI_SHOTS || '/opt/cursor/artifacts/phone-ui';

async function login(page, pinValue) {
  const res = await page.request.post('/api/login', { data: { pin: pinValue || process.env.XRT_ADMIN_PIN || '1111' } });
  expect(res.ok(), 'test PIN should sign in').toBeTruthy();
}
async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
}
function row(over) {
  const base = {
    itemId: '800000000001', sku: '0735', title: 'Small switch', listingDate: '2026-12-06',
    blocked: false, mismatch: true, checked: true, group: 'mismatch',
    why: '2 lb 0 oz is 6 lb or less, so GA 6lbs or less (272423749015), not Heavy Calculated',
    before: { weightLb: 2, length: 12, width: 10, height: 8, policyName: 'Heavy Calculated', policyId: '272360974015' },
    after: { weightLb: 2, length: 12, width: 10, height: 8, policyName: 'GA 6lbs or less', policyId: '272423749015' },
    changed: { weight: false, dims: false, policy: true, any: true },
    notes: []
  };
  return Object.assign(base, over || {});
}
function mockState() {
  return {
    protectedNote: 'Blocked. SKUs 3099-B1 and 3100-B1 are never changed from this page.',
    tradingCalls: 12,
    preview: {
      id: 'pk1', status: 'ready', scope: 'all', total: 6, done: 6, builtAt: new Date().toISOString(),
      counts: { total: 6, mismatch: 4, match: 1, blocked: 1, checkWeight: 1 },
      skipSummary: { total: 2, auth: 1, inactive: 1, text: '2 skipped: 1 auth error, 1 not active.' },
      skipped: [],
      rows: [
        row({ checked: false }),
        row({ itemId: '800000000002', sku: '2574-C3', title: 'Mid router', listingDate: '2026-11-02', checked: false, checkWeight: true, why: '7 lb 0 oz is over 6 lb through 15 lb, so FedEx 6lbs or more', before: { weightLb: 7, length: 22, width: 13, height: 8, policyName: 'GA 6lbs or less', policyId: '272423749015' }, after: { weightLb: 7, length: 22, width: 13, height: 8, policyName: 'FedEx 6lbs or more', policyId: '272434338015' }, notes: ['Check weight. eBay shows 7 lb on Ground Advantage and this card has no scale weight, so Select all leaves it unchecked.'] }),
        row({ itemId: '800000000003', sku: '2144-D1', title: 'Flat panel', listingDate: '2026-10-01', checked: false, why: '14 lb 0 oz is over 6 lb through 15 lb, so FedEx 6lbs or more, not Heavy Calculated', before: { weightLb: 14, length: 24, width: 20, height: 12, policyName: 'Heavy Calculated', policyId: '272360974015' }, after: { weightLb: 14, length: 24, width: 20, height: 12, policyName: 'FedEx 6lbs or more', policyId: '272434338015' } }),
        row({ itemId: '800000000004', sku: '3181', title: 'Heavy amp', listingDate: '2026-09-01', mismatch: false, checked: false, group: 'match', why: '21 lb 0 oz is over 15 lb, so Heavy Calculated', before: { weightLb: 21, length: 24, width: 18, height: 18, policyName: 'Heavy Calculated', policyId: '272360974015' }, after: { weightLb: 21, length: 24, width: 18, height: 18, policyName: 'Heavy Calculated', policyId: '272360974015' }, changed: { weight: false, dims: false, policy: false, any: false } }),
        row({ itemId: '800000000005', sku: '3099-B1', title: 'Leave this toner', mismatch: false, blocked: true, checked: false, group: 'blocked', why: '2 lb 0 oz is 6 lb or less, so GA 6lbs or less' }),
        row({ itemId: '800000000006', sku: '3100-B1', title: 'Leave this one too', mismatch: false, blocked: true, checked: false, group: 'blocked', why: '2 lb 0 oz is 6 lb or less, so GA 6lbs or less' })
      ]
    },
    job: null
  };
}
async function mock(page, state, captured) {
  await page.route('**/api/package-revise/**', async function (route) {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname.endsWith('/state')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
      return;
    }
    if (method === 'POST') {
      captured.push({ path: url.pathname, body: JSON.parse(route.request().postData() || '{}') });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(url.pathname.endsWith('/apply') ? { ok: true, queued: 3, jobId: 'pk1' } : { started: true, total: 5, toRead: 5 })
      });
      return;
    }
    await route.continue();
  });
}
async function noOverflow(page) {
  const wide = await page.evaluate(function () { return document.documentElement.scrollWidth - document.documentElement.clientWidth; });
  expect(wide, 'page should not scroll sideways').toBeLessThanOrEqual(0);
}

test('staff cannot open the package revise page or its API', async function ({ page }) {
  await login(page, process.env.XRT_STAFF_PIN || '2222');
  const res = await page.request.get('/revise-package');
  expect(res.status()).toBe(403);
  const api = await page.request.get('/api/package-revise/state');
  expect(api.status()).toBe(403);
  const post = await page.request.post('/api/package-revise/apply', { data: { confirm: 'REVISE', name: 'x', items: [{ itemId: '1' }] } });
  expect(post.status()).toBe(403);
});

test('apply refuses without the confirm word, a name, or a preview row', async function ({ page }) {
  await login(page);
  const a = await page.request.post('/api/package-revise/apply', { data: { items: [{ itemId: '800000000001' }] } });
  expect(a.status()).toBe(400);
  expect((await a.json()).error).toMatch(/REVISE/);
  const b = await page.request.post('/api/package-revise/apply', { data: { confirm: 'REVISE', items: [{ itemId: '800000000001' }] } });
  expect(b.status()).toBe(400);
  expect((await b.json()).error).toMatch(/name/i);
  const c = await page.request.post('/api/package-revise/apply', { data: { confirm: 'REVISE', name: 'Kendall', items: [{ itemId: '800000000001' }] } });
  expect(c.status()).toBe(400);
  expect((await c.json()).error).toMatch(/not in the preview/i);
});

test('mismatched policies, select all, and the confirm gate at 390x844', async function ({ page }) {
  await login(page);
  const sent = [];
  await mock(page, mockState(), sent);
  await page.goto('/revise-package');
  await expect(page.getByRole('heading', { name: 'Revise package' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '2. Mismatched policy' })).toBeVisible();
  await expect(page.locator('#status')).toContainText('2 skipped: 1 auth error, 1 not active.');
  await expect(page.locator('#selCount')).toHaveText('0 selected');
  await expect(page.locator('input[data-item="800000000001"]')).not.toBeChecked();
  await expect(page.locator('input[data-item="800000000005"]')).toBeDisabled();
  await expect(page.locator('input[data-item="800000000006"]')).toBeDisabled();
  await page.locator('#selectMismatch').click();
  await expect(page.locator('#selCount')).toHaveText('2 selected');
  await expect(page.locator('input[data-item="800000000002"]')).not.toBeChecked();
  await expect(page.locator('#selectMismatch')).toHaveText('Clear mismatched');
  await page.locator('input[data-item="800000000001"]').uncheck();
  await expect(page.locator('#selCount')).toHaveText('1 selected');
  await page.locator('#selectMismatch').click();
  await expect(page.locator('#selCount')).toHaveText('2 selected');
  const pad = await page.locator('.wrap').evaluate(function (el) { return parseInt(getComputedStyle(el).paddingBottom, 10); });
  expect(pad).toBeGreaterThan(400);
  await page.getByRole('heading', { name: '2. Mismatched policy' }).scrollIntoViewIfNeeded();
  const covered = await page.evaluate(function () {
    var heads = Array.prototype.slice.call(document.querySelectorAll('h2'));
    var h = heads.filter(function (el) { return el.textContent.indexOf('Mismatched') >= 0; })[0];
    var bar = document.querySelector('.bar').getBoundingClientRect();
    var box = h.getBoundingClientRect();
    return box.bottom > bar.top && box.top < bar.bottom;
  });
  expect(covered).toBe(false);
  await noOverflow(page);
  await shot(page, 'revise-package-390x844');
});

test('apply sends the checked listings and does not send title, price, or photos', async function ({ page }) {
  await login(page);
  const sent = [];
  await mock(page, mockState(), sent);
  await page.goto('/revise-package');
  await page.locator('#selectMismatch').click();
  await page.fill('#who', 'Kendall');
  await page.fill('#typed', 'REVISE');
  page.once('dialog', function (d) { d.accept(); });
  await page.locator('#reviseBtn').click();
  await expect.poll(function () { return sent.filter(function (s) { return s.path.endsWith('/apply'); }).length; }).toBe(1);
  const body = sent.filter(function (s) { return s.path.endsWith('/apply'); })[0].body;
  expect(body.confirm).toBe('REVISE');
  expect(body.name).toBe('Kendall');
  expect(body.items.map(function (i) { return i.itemId; }).sort()).toEqual(['800000000001', '800000000003']);
  const text = JSON.stringify(body);
  expect(/title|price|photo|picture|description|quantity|condition/i.test(text)).toBe(false);
  await noOverflow(page);
});
