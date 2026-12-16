'use strict';
// Scheduled listing on /listings2 at 390 px. Real server, real page, fake eBay.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_SCH_DATA_DIR;
const addCalls = function () {
  const f = path.join(DATA, 'fake-ebay-calls.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(function (c) { return c.call === 'AddItem'; }) : [];
};
const schedOf = function (c) { const m = String(c.body).match(/<ScheduleTime>([^<]*)<\/ScheduleTime>/); return m ? m[1] : null; };
// a Pacific wall-clock picker value N days ahead at 09:00 (what a person would type)
function pacificPicker(days) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date(Date.now() + days * 86400000)) + 'T09:00';
}
async function login(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + (process.env.XRT_SCH_PORT || '4199') });
  expect((await ctx.request.post('/api/login', { data: { pin: '1111' } })).ok()).toBeTruthy();
  return ctx;
}
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };
// the card's Schedule button opens the picker row
async function openSched(page, sku) {
  await card(page, sku).locator('button[data-act="schedtoggle"]').click();
  await expect(card(page, sku).locator('input[data-schedat="' + sku + '"]')).toBeVisible();
}
let errors;
async function open(browser) {
  const ctx = await login(browser);
  const page = await ctx.newPage();
  errors = [];
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  page.on('pageerror', function (e) { errors.push(String(e)); });
  await page.goto('/listings2');
  await expect(page.locator('.card').first()).toBeVisible();
  return page;
}
test.describe.configure({ mode: 'serial' });

test('390 px: picker and buttons render, fit the screen, no console errors', async ({ browser }) => {
  const page = await open(browser);
  const c = card(page, 3185);
  await expect(c.locator('button[data-act="schedtoggle"]')).toHaveText('Schedule');
  await expect(c.locator('input[data-schedat="3185"]')).toHaveCount(0);
  await openSched(page, 3185);
  await expect(c.locator('button[data-act="schedule"]')).toHaveText('Schedule on eBay');
  await expect(c).toContainText('Start on eBay at (Pacific time)');
  await expect(page.locator('#schedbtn')).toBeHidden();
  await c.locator('input.bulk').check();
  await card(page, 3186).locator('input.bulk').check();
  await expect(page.locator('#barbtn')).toHaveText('List selected (2)');
  await expect(page.locator('#schedbtn')).toHaveText('Schedule selected (2)');
  await expect(page.locator('#schedat')).toBeVisible();
  const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(w.sw).toBeLessThanOrEqual(w.cw);
  for (const sel of ['#barbtn', '#schedbtn', '#schedat', '[data-schedat="3185"]', '[data-act="schedule"][data-sku="3185"]']) {
    const b = await page.locator(sel).boundingBox();
    expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390);
  }
  const bb = await page.locator('#barbtn').boundingBox(), sb = await page.locator('#schedbtn').boundingBox();
  expect(Math.abs(bb.y - sb.y)).toBeLessThan(4);          // beside each other
  expect(errors).toEqual([]);
});

test('single Schedule: picker is read as Pacific, Cancel sends nothing, Yes sends GMT ScheduleTime and the card shows Pacific time', async ({ browser }) => {
  const page = await open(browser);
  const before = addCalls().length;
  const val = pacificPicker(3);
  await openSched(page, 3185);
  await card(page, 3185).locator('input[data-schedat="3185"]').fill(val);
  await card(page, 3185).locator('button[data-act="schedule"]').click();
  await expect(page.locator('#sheet')).toContainText('Schedule SKU 3185 on eBay for');
  await expect(page.locator('#sheet')).toContainText('9:00 AM P');
  await page.locator('#cancel').click();
  expect(addCalls().length).toBe(before);
  await expect(card(page, 3185).locator('button[data-act="schedule"]')).toBeVisible();
  await card(page, 3185).locator('button[data-act="schedule"]').click();
  await page.locator('#ok').click();
  await expect(card(page, 3185).locator('.status')).toContainText('Scheduled for', { timeout: 15000 });
  await expect(card(page, 3185).locator('.status')).toContainText('9:00 AM P');
  await expect(card(page, 3185).locator('.schednote')).toContainText('reschedule or cancel');
  await expect(card(page, 3185).locator('button[data-act="schedule"], button[data-act="schedtoggle"]')).toHaveCount(0);
  const calls = addCalls();
  expect(calls.length).toBe(before + 1);
  const gmt = schedOf(calls[calls.length - 1]);
  expect(gmt).toMatch(/Z$/);
  // 9:00 AM Pacific is 16:00 or 17:00 GMT
  expect(['16:00:00.000Z', '17:00:00.000Z']).toContain(gmt.slice(11));
  await expect(page.locator('#count')).toContainText('1 scheduled');
  await expect(page.locator('.chip[data-filter="scheduled"]')).toContainText('1');
  await page.locator('.chip[data-filter="scheduled"]').click();
  await expect(page.locator('.card')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a past, empty or over-21-day time is refused on the page and nothing is sent', async ({ browser }) => {
  const page = await open(browser);
  const before = addCalls().length;
  await openSched(page, 3186);
  const b = card(page, 3186).locator('button[data-act="schedule"]');
  await b.click();
  await expect(page.locator('#sheet')).toContainText('Pick a date and time first');
  await page.locator('#cancel').click();
  // ticking another card re-draws the cards; the typed time stays
  await card(page, 3186).locator('input[data-schedat="3186"]').fill(pacificPicker(7));
  await card(page, 3187).locator('input.bulk').check();
  await expect(card(page, 3186).locator('input[data-schedat="3186"]')).toHaveValue(pacificPicker(7));
  await card(page, 3187).locator('input.bulk').uncheck();
  await card(page, 3186).locator('input[data-schedat="3186"]').fill(pacificPicker(-2));
  await b.click();
  await expect(page.locator('#sheet')).toContainText('in the past');
  await page.locator('#cancel').click();
  await card(page, 3186).locator('input[data-schedat="3186"]').fill(pacificPicker(40));
  await b.click();
  await expect(page.locator('#sheet')).toContainText('21 days');
  await page.locator('#cancel').click();
  expect(addCalls().length).toBe(before);
  // the server refuses the same bad times by itself too (no page in the way)
  const r = await page.request.post('/api/listings2/3186/publish', { data: { scheduleTime: new Date(Date.now() - 3600000).toISOString(), confirmed: true } });
  expect((await r.json()).success).toBe(false);
  expect(addCalls().length).toBe(before);
  expect(errors).toEqual([]);
});

test('bulk: confirm shows the real N, Cancel sends zero, Yes sends one AddItem per SKU with the same time', async ({ browser }) => {
  const page = await open(browser);
  const before = addCalls().length;
  for (const s of [3186, 3187, 3190]) await card(page, s).locator('input.bulk').check();
  await expect(page.locator('#schedbtn')).toHaveText('Schedule selected (3)');
  await page.locator('#schedbtn').click();
  await expect(page.locator('#sheet')).toContainText('Pick a date and time first');
  await page.locator('#cancel').click();
  await page.locator('#schedat').fill(pacificPicker(5));
  await page.locator('#schedbtn').click();
  await expect(page.locator('#sheet')).toContainText('This will schedule 3 listings on eBay for');
  await page.locator('#cancel').click();
  expect(addCalls().length).toBe(before);
  await page.locator('#schedbtn').click();
  await page.locator('#ok').click();
  await expect(page.locator('#count')).toContainText('4 scheduled', { timeout: 30000 });
  const calls = addCalls().slice(before);
  expect(calls.length).toBe(3);
  const times = calls.map(schedOf);
  expect(new Set(times).size).toBe(1);
  expect(times[0]).toMatch(/Z$/);
  for (const s of [3186, 3187, 3190]) await expect(card(page, s).locator('.status')).toContainText('Scheduled for');
  expect(errors).toEqual([]);
});

test('List on eBay and List selected still send no ScheduleTime and save ACTIVE', async ({ browser }) => {
  const page = await open(browser);
  const before = addCalls().length;
  await card(page, 3901).locator('button[data-act="list"]').click();
  await page.locator('#ok').click();
  await expect(card(page, 3901).locator('.status')).toContainText('Listed.', { timeout: 15000 });
  await expect(card(page, 3901).locator('.status')).not.toContainText('Scheduled');
  await card(page, 3902).locator('input.bulk').check();
  await card(page, 3903).locator('input.bulk').check();
  await page.locator('#barbtn').click();
  await expect(page.locator('#sheet')).toContainText('List 2 items on eBay?');
  await page.locator('#ok').click();
  await expect(card(page, 3903).locator('.status')).toContainText('Listed.', { timeout: 30000 });
  const calls = addCalls().slice(before);
  expect(calls.length).toBe(3);
  calls.forEach(function (c) { expect(schedOf(c)).toBeNull(); });
  for (const s of [3901, 3902, 3903]) {
    const rec = JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(s), 'listing.json'), 'utf8'));
    expect(rec.ebay_offer_status).toBe('ACTIVE');
    expect(rec.ebay_scheduled_time).toBeUndefined();
  }
  expect(errors).toEqual([]);
});
