'use strict';
/**
 * Revise listing text page at phone width (390x844). The state API is mocked in
 * the browser for the layout and button checks. Two checks use the real test
 * server: staff cannot open the page, and the apply route refuses without the
 * confirm word. The test server has no eBay connection and blocks outbound HTTPS.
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
    itemId: '800000000001', sku: '3137', title: 'Sony STR-DA1000ES Receiver Tested', conditionId: '3000', conditionName: 'Used',
    group: 'working', label: '', blocked: false, checked: true, sendCondition: true,
    before: { title: 'Sony STR-DA1000ES Receiver Tested', conditionDescription: 'In good cosmetic condition. Powers on.', description: '' },
    after: { title: 'Sony STR-DA1000ES Receiver Tested', conditionDescription: 'In good cosmetic condition. Powers on. Tested and working.', description: '' },
    changed: { title: false, conditionDescription: true, description: false, any: true },
    descriptionRemoved: [], descriptionAdded: [], notes: []
  };
  return Object.assign(base, over);
}
function mockState(extra) {
  const rows = [
    row({}),
    row({ itemId: '800000000002', sku: '2324-H2', title: 'Avaya IP406 Office V2 PBX', group: 'review', checked: false, notes: [] }),
    row({ itemId: '800000000003', sku: '3155-F4', title: 'Quixant QXc-63 Embedded Computer', group: 'asis', before: { title: 'Quixant', conditionDescription: 'Used. Untested, sold as-is.', description: '' }, after: { title: 'Quixant', conditionDescription: 'This item is being sold as-is. Used. Untested, sold as-is.', description: '' } }),
    row({ itemId: '800000000004', sku: '3097-B1', title: 'HP LaserJet 55X Toner New Old Stock', group: 'sealed', conditionId: '1000', sendCondition: false, changed: { title: true, conditionDescription: false, description: true, any: true }, after: { title: 'HP LaserJet 55X Toner New Old Stock Sealed', conditionDescription: '', description: '' }, descriptionAdded: ['Factory sealed.'], notes: ['New listings keep no condition note on eBay, so the condition description is not sent.'] }),
    row({ itemId: '800000000005', sku: '2254-E2', title: 'Orion VR0211C VHS VCR', group: 'manual', label: 'Orion VCR: bring back the tested claim', changed: { title: true, conditionDescription: true, description: true, any: true }, descriptionRemoved: ['No further testing was conducted to confirm playback.'], descriptionAdded: ['The unit was tested and plays VHS tapes.'] }),
    row({ itemId: '800000000006', sku: '3099-B1', title: 'HP toner', group: 'blocked', blocked: true, checked: false })
  ];
  return Object.assign({
    protectedNote: 'Blocked. This SKU is never changed from this page.',
    tradingCalls: 12,
    preview: { id: 'pv1', status: 'ready', scope: 'seed', total: 94, done: 94, cached: 0, builtAt: new Date().toISOString(), counts: { total: 6, blocked: 1, review: 1, working: 1, asis: 1, sealed: 1, other: 0, manual: 1 }, skipped: [], rows: rows },
    job: null, staged: {}
  }, extra || {});
}
async function mock(page, state, captured) {
  await page.route('**/api/text-revise/**', async function (route) {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname.endsWith('/state')) { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) }); return; }
    if (url.pathname.endsWith('/row')) {
      const id = url.searchParams.get('itemId');
      const r = state.preview.rows.filter(function (x) { return x.itemId === id; })[0];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ row: r }) });
      return;
    }
    if (url.pathname.endsWith('/log')) { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ entries: [{ at: new Date().toISOString(), by: 'Kendall (admin)', sku: '3137', ok: true, sent: ['conditionDescription'], before: { title: 'a', conditionDescription: 'b' }, after: { title: null, conditionDescription: 'c' } }] }) }); return; }
    if (method === 'POST') {
      captured.push({ path: url.pathname, body: JSON.parse(route.request().postData() || '{}') });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(url.pathname.endsWith('/apply') ? { ok: true, queued: 3, jobId: 'tr1' } : { started: true, total: 94, toRead: 94 }) });
      return;
    }
    await route.continue();
  });
}
async function noOverflow(page) {
  const wide = await page.evaluate(function () { return document.documentElement.scrollWidth - document.documentElement.clientWidth; });
  expect(wide, 'page should not scroll sideways').toBeLessThanOrEqual(0);
}

test('staff cannot open the revise page or its API', async function ({ page }) {
  await login(page, process.env.XRT_STAFF_PIN || '2222');
  const res = await page.request.get('/revise-text');
  expect(res.status()).toBe(403);
  const api = await page.request.get('/api/text-revise/state');
  expect(api.status()).toBe(403);
  const post = await page.request.post('/api/text-revise/apply', { data: { confirm: 'REVISE', name: 'x', items: [{ itemId: '1' }] } });
  expect(post.status()).toBe(403);
});

test('the apply route refuses without the confirm word, a name, or a preview row', async function ({ page }) {
  await login(page);
  const a = await page.request.post('/api/text-revise/apply', { data: { items: [{ itemId: '800000000001' }] } });
  expect(a.status()).toBe(400);
  expect((await a.json()).error).toMatch(/REVISE/);
  const b = await page.request.post('/api/text-revise/apply', { data: { confirm: 'REVISE', items: [{ itemId: '800000000001' }] } });
  expect(b.status()).toBe(400);
  expect((await b.json()).error).toMatch(/name/i);
  const c = await page.request.post('/api/text-revise/apply', { data: { confirm: 'REVISE', name: 'Kendall', items: [{ itemId: '800000000001' }] } });
  expect(c.status()).toBe(400);
  expect((await c.json()).error).toMatch(/not in the preview/i);
});

test('the real preview button says eBay is not connected and revises nothing', async function ({ page }) {
  await login(page);
  const res = await page.request.post('/api/text-revise/preview', { data: { scope: 'seed' } });
  expect(res.ok()).toBeTruthy();
  expect((await res.json()).error).toMatch(/eBay is not connected/);
});

test('groups, defaults, and the confirm gate at 390x844', async function ({ page }) {
  await login(page);
  const sent = [];
  await mock(page, mockState(), sent);
  await page.goto('/revise-text');
  await expect(page.getByRole('heading', { name: 'Revise listing text' })).toBeVisible();
  for (const name of ['Review first (1)', 'Working line (1)', 'As-is lead (1)', 'Sealed / open box (1)', 'Typed by hand (1)', 'Blocked (1)']) {
    await expect(page.getByRole('heading', { name: name })).toBeVisible();
  }
  const review = page.locator('input[data-item="800000000002"]');
  await expect(review).not.toBeChecked();
  await expect(page.locator('input[data-item="800000000001"]')).toBeChecked();
  await expect(page.locator('input[data-item="800000000003"]')).toBeChecked();
  await expect(page.locator('input[data-item="800000000006"]')).toBeDisabled();
  await expect(page.locator('#selCount')).toHaveText('4 selected');
  const btn = page.locator('#reviseBtn');
  await expect(btn).toBeDisabled();
  await page.fill('#who', 'Kendall');
  await page.fill('#typed', 'revise');
  await expect(btn).toBeEnabled();
  await expect(btn).toHaveText('Revise 4 listings on eBay');
  await page.fill('#typed', 'nope');
  await expect(btn).toBeDisabled();
  await review.check();
  await expect(page.locator('#selCount')).toHaveText('5 selected');
  await page.locator('[data-none="working"]').click();
  await expect(page.locator('#selCount')).toHaveText('4 selected');
  await noOverflow(page);
  await shot(page, 'revise-text-390x844');
});

test('apply sends only the checked listings and the confirm word, nothing about price or photos', async function ({ page }) {
  await login(page);
  const sent = [];
  await mock(page, mockState(), sent);
  await page.goto('/revise-text');
  await page.fill('#who', 'Kendall');
  await page.fill('#typed', 'REVISE');
  page.once('dialog', function (d) { d.accept(); });
  await page.locator('#reviseBtn').click();
  await expect.poll(function () { return sent.filter(function (s) { return s.path.endsWith('/apply'); }).length; }).toBe(1);
  const body = sent.filter(function (s) { return s.path.endsWith('/apply'); })[0].body;
  expect(body.confirm).toBe('REVISE');
  expect(body.name).toBe('Kendall');
  expect(body.items.map(function (i) { return i.itemId; }).sort()).toEqual(['800000000001', '800000000003', '800000000004', '800000000005']);
  const text = JSON.stringify(body);
  expect(/price|photo|picture|shipping|quantity|conditionId/i.test(text)).toBe(false);
});

test('a hand edit travels with the apply request', async function ({ page }) {
  await login(page);
  const sent = [];
  await mock(page, mockState(), sent);
  await page.goto('/revise-text');
  const card = page.locator('[data-row="800000000001"]');
  await card.locator('summary').click();
  await card.getByRole('button', { name: 'Edit text' }).click();
  const area = card.locator('textarea').first();
  await area.fill('In good cosmetic condition. Powers on. Tested and working. Hand edit.');
  await card.getByRole('button', { name: 'Use my text' }).click();
  await page.fill('#who', 'Kendall');
  await page.fill('#typed', 'REVISE');
  page.once('dialog', function (d) { d.accept(); });
  await page.locator('#reviseBtn').click();
  await expect.poll(function () { return sent.filter(function (s) { return s.path.endsWith('/apply'); }).length; }).toBe(1);
  const body = sent.filter(function (s) { return s.path.endsWith('/apply'); })[0].body;
  const one = body.items.filter(function (i) { return i.itemId === '800000000001'; })[0];
  expect(one.conditionDescription).toBe('In good cosmetic condition. Powers on. Tested and working. Hand edit.');
});

test('a job stopped by eBay 518 shows what is left and a Resume button', async function ({ page }) {
  await login(page);
  const sent = [];
  const state = mockState({ job: { id: 'tr1', status: 'stopped-518', resetAt: '2026-12-08T08:00:00.000Z', resetAtLocal: '12/8/2026, 12:00:00 AM PT', canResume: true, counts: { total: 3, ok: 1, failed: 0, pending: 2 }, rows: [
    { itemId: '800000000001', sku: '3137', status: 'ok', error: '', verified: null },
    { itemId: '800000000003', sku: '3155-F4', status: 'pending', error: '' },
    { itemId: '800000000004', sku: '3097-B1', status: 'pending', error: '' }
  ] } });
  await mock(page, state, sent);
  await page.goto('/revise-text');
  await expect(page.locator('#jobText')).toContainText("eBay's daily limit was reached");
  await expect(page.locator('#jobText')).toContainText('2 left');
  await expect(page.locator('#resumeBtn')).toBeVisible();
  await page.locator('#resumeBtn').click();
  await expect.poll(function () { return sent.filter(function (s) { return s.path.endsWith('/resume'); }).length; }).toBe(1);
  await noOverflow(page);
  await shot(page, 'revise-text-518-390x844');
});

test('single-listing edit loads the Orion and sends one listing', async function ({ page }) {
  await login(page);
  const sent = [];
  const orion = row({ itemId: '800883713913', sku: '2254-E2', title: 'Orion VR0211C VHS VCR', group: 'manual',
    before: { title: 'Orion VR0211C VHS VCR', conditionDescription: 'Good cosmetic condition.', description: '<p>Testing</p>' },
    after: { title: 'Orion VR0211C VHS VCR Tested', conditionDescription: 'Good cosmetic condition. Tested and confirmed to play VHS tapes.', description: '<p>The unit was tested and plays VHS tapes.</p>' } });
  await mock(page, mockState({ preview: null }), sent);
  await page.route('**/api/text-revise/single', async function (route) {
    sent.push({ path: '/single', body: JSON.parse(route.request().postData() || '{}') });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ row: orion }) });
  });
  await page.goto('/revise-text');
  await page.getByRole('button', { name: 'Load the Orion 2254-E2' }).click();
  await expect(page.locator('#singleTitle')).toHaveValue('Orion VR0211C VHS VCR Tested');
  await expect(page.locator('#singleHead')).toContainText('2254-E2');
  await page.fill('#who', 'Kendall');
  await page.fill('#typed', 'REVISE');
  page.once('dialog', function (d) { d.accept(); });
  await page.locator('#reviseBtn').click();
  await expect.poll(function () { return sent.filter(function (s) { return s.path.endsWith('/apply'); }).length; }).toBe(1);
  const body = sent.filter(function (s) { return s.path.endsWith('/apply'); })[0].body;
  expect(body.items).toEqual([{ itemId: '800883713913' }]);
  await noOverflow(page);
  await shot(page, 'revise-text-single-390x844');
});
