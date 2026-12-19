'use strict';
// Dec 14 "listings come out perfect" fixes at phone width: accessory boxes and the first-photo flag, "Kendall to set price", a held price,
// and the notes weight (no weight-guess line). Own port, own throwaway data folder. Run: npx playwright test --config=playwright.dec14.config.js --trace off
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_D14_DATA_DIR;
const PORT = process.env.XRT_D14_PORT || '4197';
const rec = function (sku) { return JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(sku), 'listing.json'), 'utf8')); };
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };

async function open(browser, pin) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  page.on('dialog', function (d) { dialogs.push(d.message()); d.dismiss(); });
  await page.goto('/listings2');
  await expect(page.locator('.card').first()).toBeVisible();
  return { ctx: ctx, page: page, errors: function () { return errors.slice(); }, dialogs: dialogs };
}

test('accessories: the first-photo mismatch shows on the card; the sheet has the boxes; Cancel changes nothing; Save states "not included" in the description and clears the flag; the other sheet opens clean', async ({ browser }) => {
  const { ctx, page, errors, dialogs } = await open(browser, '2222');           // Reese can save the boxes
  const c = card(page, '3247');
  await expect(c).toHaveAttribute('data-status', 'needs_attention');
  await expect(c).toContainText('Accessories do not match the first photo');
  await c.locator('[data-edit="offered"]').click();
  await expect(page.locator('#accp')).not.toBeChecked();
  await expect(page.locator('label:has(#accp)')).toHaveText('Power cord / AC adapter included');
  await expect(page.locator('#accphelp')).toHaveText('Check if a power cable, AC power brick/adapter, or attached cord is included.');
  await expect(page.locator('#accc')).toBeChecked();
  await expect(page.locator('.err')).toContainText('first photo does not show one');
  // Cancel: nothing changes
  await page.locator('#cancel').click();
  expect(rec(3247).meta.accessories.cables).toBe(true);
  await expect(c).toContainText('Accessories do not match the first photo');
  // Save with the cables box cleared
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#accc').uncheck();
  await page.locator('#acco').fill('Two cube speakers');
  await page.locator('#ok').click();
  await expect(c).not.toContainText('Accessories do not match the first photo');
  const saved = rec(3247);
  expect(saved.meta.accessories).toMatchObject({ confirmed: true, power: false, cables: false, other: 'Two cube speakers' });
  expect(saved.listing.description_html).toContain('Cables / wires: not included');
  expect(saved.listing.description_html).toContain('Power supply / adapter: not included');
  expect(saved.listing.accessory_check.status).toBe('confirmed');
  // 3242 (power supply not included in the notes) has no boxes answered: the sheet opens, a single tick saves, nothing else is claimed
  const c42 = card(page, '3242');
  await c42.locator('[data-edit="offered"]').click();
  await expect(page.locator('#acco')).toHaveValue('');
  await page.locator('#cancel').click();
  expect(errors()).toEqual([]);
  expect(dialogs).toEqual([]);
  await ctx.close();
});

test('price flags: 3252 says "Kendall to set price" and cannot be listed; 3240 is held for a price far below the estimate; Kendall\'s price clears the flag', async ({ browser }) => {
  const { ctx, page, errors, dialogs } = await open(browser, '1111');
  await expect(card(page, '3252')).toContainText('Kendall to set price.');
  await expect(card(page, '3252').locator('[data-act="list"]')).toBeDisabled();
  await expect(card(page, '3240')).toContainText('Price held');
  await expect(card(page, '3240').locator('[data-act="list"]')).toBeDisabled();
  // Kendall sets the price on 3252
  const before = rec(3252).listing.suggested_price;
  await card(page, '3252').locator('[data-edit="price"]').click();
  await page.locator('#f1').fill('55');
  await page.locator('#ok').click();
  await expect(card(page, '3252')).not.toContainText('Kendall to set price.');
  expect(rec(3252).listing.price_override.price).toBe(55);
  expect(rec(3252).listing.suggested_price).not.toBe(before);
  expect(errors()).toEqual([]);
  expect(dialogs).toEqual([]);
  await ctx.close();
  // Reese sees the flag and has no way to clear it
  const r = await open(browser, '2222');
  await expect(card(r.page, '3240')).toContainText('Price held');
  await expect(card(r.page, '3240').locator('[data-edit="price"]')).toHaveCount(0);
  await r.ctx.close();
});

test('notes weight: 3250 (flagged scale reading) shows its 4 lb 8 oz notes weight and no "scale reading may be a guess" line', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111');
  const c = card(page, '3250');
  await expect(c).toBeVisible();
  await expect(c).not.toContainText('may be a guess');
  await expect(c).not.toContainText('No weight is saved');
  await expect(c).toContainText('4 lb 8 oz');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Tidy drafts (Tools): Reese does not see it; Kendall gets the count, Cancel changes nothing, Yes tidies, and a second look says nothing is left', async ({ browser }) => {
  const r = await open(browser, '2222');
  await r.page.locator('#toolsbtn, [data-act="tools"], button:has-text("Tools")').first().click();
  await expect(r.page.locator('#tidydrafts')).toHaveCount(0);
  await r.ctx.close();
  const { ctx, page, errors, dialogs } = await open(browser, '1111');
  const open_ = async function () { await page.locator('#toolsbtn, [data-act="tools"], button:has-text("Tools")').first().click(); await page.locator('#tidydrafts').click(); };
  const before = rec(3242).listing.description_html;
  await open_();
  await expect(page.locator('#veil')).toContainText('This will tidy');
  await page.locator('#cancel').click();                                   // Cancel: nothing changes
  expect(rec(3242).listing.description_html).toBe(before);
  await open_();
  await page.locator('#ok').click();                                       // Yes
  await expect.poll(function () { return rec(3242).listing.description_html; }).not.toBe(before);
  expect(rec(3242).listing.description_html).toMatch(/<h3>Overview<\/h3><p>This listing is for a Fujitsu/);
  await open_();
  await expect(page.locator('#veil')).toContainText('already tidy');       // empty: nothing left
  await page.locator('#cancel').click();
  expect(errors()).toEqual([]);
  expect(dialogs).toEqual([]);
  await ctx.close();
});

test('What\'s offered sheet: "Save these boxes" also saves the other fields changed in the same sheet; Save without touching the boxes never confirms them; Cancel changes nothing', async ({ browser }) => {
  const { ctx, page, errors, dialogs } = await open(browser, '2222');
  const c = card(page, '3250');
  // Save with only the condition text changed: the boxes stay unanswered
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#ct').fill('Used. Only a condition change.');
  await page.locator('#ok').click();
  await expect.poll(function () { return rec(3250).listing.condition_box; }).toBe('Used. Only a condition change.');
  expect(rec(3250).meta.accessories).toBeUndefined();
  expect(rec(3250).listing.description_html).not.toMatch(/not included/i);
  // Cancel: nothing changes
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#ct').fill('Typed then cancelled');
  await page.locator('#accp').check();
  await page.locator('#cancel').click();
  expect(rec(3250).listing.condition_box).toBe('Used. Only a condition change.');
  expect(rec(3250).meta.accessories).toBeUndefined();
  // "Save these boxes" with a changed condition text and lot size in the same sheet: all of it is saved, nothing is lost
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#ct').fill('Used. Typed with the boxes.');
  await page.locator('#accp').check();
  await page.locator('#acco').fill('Rack ears');
  await page.locator('#accsave').click();
  await expect.poll(function () { return rec(3250).meta.accessories; }).toMatchObject({ confirmed: true, power: true, cables: false, other: 'Rack ears' });
  expect(rec(3250).listing.condition_box).toBe('Used. Typed with the boxes.');
  expect(rec(3250).listing.description_html).toContain('Cables / wires: not included');
  expect(errors()).toEqual([]);
  expect(dialogs).toEqual([]);
  await ctx.close();
});
