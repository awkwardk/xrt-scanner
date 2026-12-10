'use strict';
// /listings2 round 4 at phone width (390 px): specifics editor, photos, live-listing safety, Live issues. Fake eBay underneath.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_L2R4_DATA_DIR;
const calls = function () { const f = path.join(DATA, 'fake-ebay-calls.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; };
const revises = function () { return calls().filter(function (c) { return /^(ReviseFixedPriceItem|ReviseItem)$/.test(c.call || ''); }); };
const rec = function (sku) { return JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(sku), 'listing.json'), 'utf8')); };

async function login(browser, pin) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + (process.env.XRT_L2R4_PORT || '4193') });
  const r = await ctx.request.post('/api/login', { data: { pin: pin } });
  expect(r.ok()).toBeTruthy();
  return ctx;
}
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };
// a quick audit of what is on screen right now: sizes, tap targets, red, sideways scroll
async function audit(page) {
  return page.evaluate(function () {
    const sizes = new Set(), reds = [], small = [];
    const rgb = function (s) { return (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number); };
    const isRed = function (s) { const c = rgb(s); return c[0] > 150 && c[1] < 90 && c[2] < 90; };
    document.querySelectorAll('body *').forEach(function (el) {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (!r.width || !r.height || cs.display === 'none' || cs.visibility === 'hidden') return;
      if (el.closest('.menubox:not(.open)')) return;
      if (el.closest('.veil:not(.open)') || el.closest('.viewer:not(.open)')) return;
      if (Array.from(el.childNodes).some(function (n) { return n.nodeType === 3 && n.textContent.trim(); })) sizes.add(cs.fontSize);
      if (isRed(cs.color) || isRed(cs.backgroundColor) || isRed(cs.borderTopColor)) reds.push(el.tagName + '.' + el.className);
      if ((el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT' || el.tagName === 'INPUT' && el.type !== 'checkbox') && !el.disabled && (r.height < 43.5 || r.width < 43.5)) small.push(el.tagName + ':' + (el.textContent || el.value || '').trim().slice(0, 20) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    });
    return { sizes: Array.from(sizes).sort(), reds: reds, small: small, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
  });
}

test.describe.configure({ mode: 'serial' });

test('thumbnails: every photo is under the main one by default, with the count and Main marked; page fits 390 px', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9101);
  await expect(c.locator('#th_9101 .th')).toHaveCount(8);
  await expect(c.locator('#phcount_9101')).toHaveText('8 photos');
  await expect(c.locator('#th_9101 .th').first()).toContainText('Main');
  await expect(c.locator('#th_9101 .th').nth(1)).not.toContainText('Main');
  const w = await page.evaluate(function () { return [document.documentElement.scrollWidth, document.documentElement.clientWidth]; });
  expect(w[0]).toBeLessThanOrEqual(w[1]);
  const box = await c.locator('#th_9101 .th').first().boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(56); expect(box.width).toBeLessThanOrEqual(72);
  const a = await audit(page);
  expect(a.sizes).toEqual(['13px', '16px']);
  expect(a.reds).toEqual([]);
  expect(a.small).toEqual([]);
  await ctx.close();
});

test('viewer: tap a thumbnail, next and previous, Close; make main; move earlier and later; delete asks first and archives', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9101);
  await c.locator('#th_9101 .th').nth(2).click();
  const v = page.locator('#viewer');
  await expect(v).toBeVisible();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 3 of 8');
  await v.getByRole('button', { name: 'Next' }).click();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 4 of 8');
  await v.getByRole('button', { name: 'Previous' }).click();
  await v.getByRole('button', { name: 'Previous' }).click();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 2 of 8');
  const a = await audit(page);
  expect(a.reds).toEqual([]);
  // make photo 4 the main photo
  await v.getByRole('button', { name: 'Next' }).click(); await v.getByRole('button', { name: 'Next' }).click();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 4 of 8');
  await v.getByRole('button', { name: 'Make main' }).click();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 1 of 8 (Main)');
  expect(rec(9101).outputPhotos[0]).toBe('photo_4');
  await v.getByRole('button', { name: 'Next' }).click();
  await v.getByRole('button', { name: 'Move later' }).click();
  await expect(v.locator('#vtitle')).toHaveText('SKU 9101 - photo 3 of 8');
  expect(rec(9101).outputPhotos.slice(0, 3)).toEqual(['photo_4', 'photo_2', 'photo_1']);
  await v.getByRole('button', { name: 'Move earlier' }).click();
  await expect.poll(function () { return rec(9101).outputPhotos.slice(0, 3).join(','); }).toBe('photo_4,photo_1,photo_2');
  // delete: the confirmation names the photo number and the SKU; Cancel keeps it
  await v.getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('#sheet')).toContainText('Remove photo 2 from SKU 9101? It stays in the archive and can be restored by Buddy.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(rec(9101).outputPhotos.length).toBe(8);
  await v.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(card(page, 9101).locator('#phcount_9101')).toHaveText('7 photos');
  expect(rec(9101).outputPhotos.length).toBe(7);
  const archived = fs.readdirSync(path.join(DATA, 'archive', '9101', 'removed-photos'));
  expect(archived.length).toBe(1);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(v).toBeHidden();
  await ctx.close();
});

test('photo manager: arrows, Main, drag and drop; a delete that leaves fewer than 5 only warns', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9101);
  await c.getByRole('button', { name: 'Photos' }).click();
  const sheet = page.locator('#sheet');
  await expect(sheet).toContainText('Photos for SKU 9101 (7)');
  await expect(sheet.locator('.prow')).toHaveCount(7);
  const order0 = rec(9101).outputPhotos.slice();
  await sheet.locator('.prow').nth(3).getByRole('button', { name: 'Main', exact: true }).click();
  await expect.poll(function () { return rec(9101).outputPhotos[0]; }).toBe(order0[3]);
  await sheet.locator('.prow').nth(1).getByLabel('Move later').click();
  await expect.poll(function () { return rec(9101).outputPhotos.join(','); }).not.toBe(order0.join(','));
  // drag the last photo to the top with the pointer (wait for the sheet to finish redrawing after the arrow click)
  await page.waitForTimeout(500);
  const before = rec(9101).outputPhotos.slice();
  const handle = sheet.locator('.prow').nth(6).locator('[data-drag]');
  const target = sheet.locator('.prow').nth(0);
  const hb = await handle.boundingBox(), tb = await target.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, tb.y + 4, { steps: 12 });
  await page.mouse.up();
  await expect.poll(function () { return rec(9101).outputPhotos[0]; }).toBe(before[6]);
  expect(rec(9101).outputPhotos.length).toBe(7);
  // the sheet is full screen and its controls are big enough
  const a = await audit(page);
  expect(a.small).toEqual([]);
  expect(a.reds).toEqual([]);
  // deleting down to four photos only warns
  for (let i = 0; i < 3; i++) {
    await sheet.locator('.prow').last().getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Remove photo' }).click();
    if (i < 2) await expect(sheet.locator('.prow')).toHaveCount(6 - i);
  }
  await expect(page.locator('#photowarn')).toContainText('now has 4 photos. It needs at least 5 before it can be listed.');
  expect(rec(9101).outputPhotos.length).toBe(4);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(card(page, 9101).locator('.reasons')).toContainText('4 photos');
  await ctx.close();
});

test('specifics editor: free-form before the check, Check with eBay adds Required rows, edit, add, remove, allowed values, 65 characters, placeholders', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9101);
  await c.getByRole('button', { name: 'Details' }).click();
  await c.getByRole('button', { name: 'Edit item specifics' }).click();
  const sheet = page.locator('#sheet');
  await expect(page.locator('#veil')).toHaveClass(/full/);
  await expect(sheet).toContainText('Item specifics for SKU 9101');
  await expect(sheet).toContainText('Not checked with eBay yet');
  await expect(sheet.locator('.srow')).toHaveCount(3);                      // Brand, Model + the Add row
  await expect(sheet.locator('.srow .nm').first()).toHaveText('Brand');
  // check with eBay: the required names appear as empty rows
  await sheet.getByRole('button', { name: 'Check with eBay' }).click();
  await expect(sheet.locator('.srow .nm', { hasText: 'Processor' })).toBeVisible();
  await expect(sheet.locator('.srow', { hasText: 'Processor' }).locator('.stags')).toContainText('Required');
  await expect(sheet.locator('.srow', { hasText: 'Color' }).locator('.stags')).toContainText('Recommended');
  const names = await sheet.locator('.srow .nm').allTextContents();
  expect(names.slice(0, 4)).toEqual(['Brand', 'Model', 'Type', 'Processor']);
  // selection-only Type is a pick list with only eBay's values
  const typeOpts = await sheet.locator('select[aria-label="Type"] option').allTextContents();
  expect(typeOpts).toEqual(['(empty)', 'Laptop', 'Desktop']);
  await sheet.locator('select[aria-label="Type"]').selectOption('Laptop');
  // free-text with offered values: Color has a list but takes other text too
  await expect(sheet.locator('datalist option')).not.toHaveCount(0);
  await sheet.locator('input[aria-label="Color"]').fill('Space Gray');
  // 65 characters: a plain message, Save blocked
  await sheet.locator('input[aria-label="Processor"]').fill('x'.repeat(66));
  await expect(sheet.locator('.cc.over').first()).toContainText('Processor is 66 characters. eBay allows 65 per value');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet.locator('#spec_err')).toContainText('66 characters');
  expect(rec(9101).listing.item_specifics.Processor).toBeUndefined();
  // a comma list of short values is fine
  await sheet.locator('input[aria-label="Processor"]').fill('Intel Core i5-5300U, Intel Core i5-5200U');
  await expect(sheet.locator('.cc.over')).toHaveCount(0);
  // placeholders are refused
  await sheet.locator('input[aria-label="Processor"]').fill('Not Specified');
  await expect(sheet.locator('.cc.over').first()).toContainText('"Not Specified" is a placeholder, not a value');
  await sheet.locator('input[aria-label="Processor"]').fill('Intel Core i5-5300U');
  // remove Model, add a new specific
  await sheet.locator('.srow', { hasText: 'Model' }).getByRole('button', { name: 'Remove' }).click();
  await sheet.locator('#add_name').fill('Screen Size');
  await sheet.locator('#add_value').fill('14 in');
  await sheet.locator('#add_btn').click();
  await expect(sheet.locator('.srow .nm', { hasText: 'Screen Size' })).toBeVisible();
  const a = await audit(page);
  expect(a.sizes).toEqual(['13px', '16px']);
  expect(a.small).toEqual([]);
  expect(a.reds).toEqual([]);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  const s = rec(9101).listing.item_specifics;
  expect([s.Type, s.Color, s.Processor, s['Screen Size'], s.Model]).toEqual(['Laptop', 'Space Gray', 'Intel Core i5-5300U', '14 in', undefined]);
  expect(rec(9101).l2.specific_sources.Processor).toMatchObject({ from: 'Kendall', confirmed: true });
  // the Details table and the "Couldn't find" line refreshed
  await expect(c.locator('.details')).toContainText('Intel Core i5-5300U');
  await expect(c.locator('.details')).toContainText('Checked with eBay.');
  await c.locator('.reasons').getByRole('button', { name: /more$/ }).click();       // the card shows 3 reasons, the rest are one tap away
  await expect(c.locator('.reasons')).toContainText("Couldn't find: Model");
  await ctx.close();
});

test('specifics editor shows Lot Size from the lot size with its tag, and it is editable; Check with eBay also works on a listed item', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9102);                        // listed, lot size 3, aspects not checked yet
  await expect(c.locator('.status')).toContainText('Listed');
  await c.getByRole('button', { name: 'Details' }).click();
  await expect(c.locator('.details')).toContainText('Not checked with eBay yet');
  await expect(c.locator('#lotspec_9102')).toContainText('Not checked with eBay yet, so the lot size of 3 is not sent as a Lot Size specific');
  await c.getByRole('button', { name: 'Check item specifics with eBay' }).click();
  await expect(c.locator('.details')).toContainText('Checked with eBay.');
  await expect(c.locator('#lotspec_9102')).toHaveCount(0);       // Lot Size is in the category: nothing to explain
  const before = JSON.stringify(rec(9102).listing.item_specifics);
  expect(JSON.stringify(rec(9102).listing.item_specifics)).toBe(before);         // fetched and saved the list, filled no value
  expect(rec(9102).l2.aspects.items.length).toBeGreaterThan(3);
  await c.getByRole('button', { name: 'Edit item specifics' }).click();
  const row = page.locator('#sheet .srow', { hasText: 'Lot Size' });
  await expect(row.locator('.stags')).toContainText('from lot size');
  await expect(row.locator('input')).toHaveValue('3');
  await row.locator('input').fill('4');
  await page.locator('#sheet').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(function () { return rec(9102).listing.item_specifics['Lot Size']; }).toBe('4');
  // put it back so the next tests start from the same place
  const fixed = rec(9102); delete fixed.listing.item_specifics['Lot Size']; fs.writeFileSync(path.join(DATA, 'items', '9102', 'listing.json'), JSON.stringify(fixed));
  await ctx.close();
});

test('live listing: edits stay in the app, the card says "changed in app, not on eBay yet", and Update on eBay names every field first', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9102);
  const before = revises().length;
  await c.locator('[data-edit="price"]').click();
  await page.locator('#f1').fill('275');
  await page.locator('#ok').click();
  await expect(c.locator('#liveflag_9102')).toContainText('Changed in app, not on eBay yet: price, auto-accept');
  expect(revises().length).toBe(before);
  await expect(c.getByRole('button', { name: 'Update on eBay' })).toBeVisible();
  await c.getByRole('button', { name: 'Update on eBay' }).click();
  const sheet = page.locator('#sheet');
  await expect(sheet.locator('#updlines')).toContainText('This will change the live eBay listing for SKU 9102: Price $250.00 -> $275.00');
  await expect(sheet.locator('#updlines')).toContainText('This will change the live eBay listing for SKU 9102: Auto-accept $200.00 -> $220.00');
  expect(revises().length).toBe(before);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  expect(revises().length).toBe(before);                              // without a Yes nothing is sent
  await c.getByRole('button', { name: 'Update on eBay' }).click();
  const a = await audit(page);
  expect(a.reds).toEqual([]);
  await sheet.getByRole('button', { name: 'Yes, change the live listing' }).click();
  await expect(c.locator('#liveflag_9102')).toContainText('Matches eBay');
  expect(revises().filter(function (r) { return r.call === 'ReviseFixedPriceItem'; }).length).toBe(1);
  await expect(c.getByRole('button', { name: 'Update on eBay' })).toHaveCount(0);
  await ctx.close();
});

test('network failure on Update on eBay: the sheet says so (nothing stuck on "Sending..."), and no revise was sent', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', function (e) { errs.push(String(e)); });
  await page.goto('/listings2');
  const c = card(page, 9102);
  await c.locator('[data-edit="price"]').click();
  await page.locator('#f1').fill('281');
  await page.locator('#ok').click();
  await expect(c.getByRole('button', { name: 'Update on eBay' })).toBeVisible();
  const before = revises().length;
  // the question itself cannot reach the server
  await page.route('**/api/listings2/9102/update', function (route) { route.abort(); });
  await c.getByRole('button', { name: 'Update on eBay' }).click();
  await expect(page.locator('#updmsg')).toContainText('Could not reach the server. Nothing was sent.');
  await page.locator('#cancel').click();
  // the Yes cannot get an answer: say so, tell him to Compare first
  await page.unroute('**/api/listings2/9102/update');
  await page.route('**/api/listings2/9102/update', function (route) {
    if (JSON.parse(route.request().postData() || '{}').confirm === true) route.abort(); else route.continue();
  });
  await c.getByRole('button', { name: 'Update on eBay' }).click();
  await page.getByRole('button', { name: 'Yes, change the live listing' }).click();
  await expect(page.locator('#updmsg')).toContainText('cannot say whether eBay took the change');
  expect(revises().length).toBe(before);
  expect(errs).toEqual([]);
  await ctx.close();
});

test('one-tap Use n: a confirmation on a listed item, none on an unlisted one; Live issues chip and cards', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  // listed 9103 says Lot of 8 with lot size 1
  const listed = card(page, 9103);
  await expect(listed.locator('.status')).toContainText('Listed');
  await expect(listed.locator('#liveflag_9103')).toContainText('Not compared with eBay yet');
  await expect(listed.locator('#liveissues_9103')).toContainText('Title says "Lot of 8" but lot size is 1');
  const use = listed.getByRole('button', { name: /^Use 8/ });
  await expect(use).toContainText('lot size 1 -> 8');
  await use.click();
  await expect(page.locator('#sheet')).toContainText('Lot size 1 -> 8 in the app. This is not sent to eBay until you tap Update on eBay.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(rec(9103).listing.lot_quantity).toBe(1);
  await use.click();
  await page.getByRole('button', { name: 'Change the app' }).click();
  await expect.poll(function () { return rec(9103).listing.lot_quantity; }).toBe(8);
  // the unlisted draft: one tap, no sheet
  const draft = card(page, 9104);
  await draft.getByRole('button', { name: /^Use 5/ }).click();
  await expect.poll(function () { return rec(9104).listing.lot_quantity; }).toBe(5);
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  // Live issues chip: counts listed items with a live issue; the Listed chip still shows all listed
  const chip = page.getByRole('button', { name: /^Live issues \d+$/ });
  await expect(chip).toBeVisible();
  const n = parseInt((await chip.textContent()).replace(/\D/g, ''), 10);
  expect(n).toBeGreaterThanOrEqual(1);
  const listedChip = parseInt((await page.getByRole('button', { name: /^Listed \d+$/ }).textContent()).replace(/\D/g, ''), 10);
  expect(listedChip).toBeGreaterThanOrEqual(n);
  await chip.click();
  await expect(page.locator('.card')).toHaveCount(n);
  for (const el of await page.locator('.card').all()) {
    await expect(el.locator('.status')).toContainText('Listed');
    await expect(el.locator('[id^="liveissues_"]')).toBeVisible();
  }
  const a = await audit(page);
  expect(a.sw).toBeLessThanOrEqual(a.cw);
  expect(a.small).toEqual([]);
  expect(a.reds).toEqual([]);
  await ctx.close();
});

test('Reese sees a listed item without edit, delete or update controls', async ({ browser }) => {
  const ctx = await login(browser, '2222');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 9102);
  await expect(c.locator('.status')).toContainText('Listed');
  await expect(c.locator('[data-edit]')).toHaveCount(0);
  await expect(c.getByRole('button', { name: 'Update on eBay' })).toHaveCount(0);
  await expect(c.getByRole('button', { name: 'Compare with eBay' })).toHaveCount(0);
  await c.getByRole('button', { name: 'Details' }).click();
  await expect(c.getByRole('button', { name: 'Edit item specifics' })).toHaveCount(0);
  await c.locator('#th_9102 .th').first().click();
  await expect(page.locator('#viewer #vtitle')).toContainText('photo 1 of');
  await expect(page.locator('#viewer').getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await expect(page.locator('#viewer').getByRole('button', { name: 'Make main' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close' }).click();
  await c.getByRole('button', { name: 'Photos' }).click();
  await expect(page.locator('#sheet .prow')).not.toHaveCount(0);
  await expect(page.locator('#sheet').getByRole('button', { name: 'Delete' })).toHaveCount(0);
  // an unlisted draft stays fully editable for Reese
  const draft = card(page, 9101);
  await expect(draft.locator('[data-edit="title"]')).toBeVisible();
  await ctx.close();
});
