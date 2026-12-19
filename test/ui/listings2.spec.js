'use strict';
// /listings2 at phone width (390 px). Real server, real page, stubbed eBay. Spec sections 4.2 and 6a/6c.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_L2_DATA_DIR;
const control = function (c) { fs.writeFileSync(path.join(DATA, 'fake-ebay-control.json'), JSON.stringify(c)); };

async function login(browser, pin) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + (process.env.XRT_L2_PORT || '4192') });
  const r = await ctx.request.post('/api/login', { data: { pin: pin } });
  expect(r.ok()).toBeTruthy();
  return ctx;
}
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };

test.describe.configure({ mode: 'serial' });

test('Kendall: card content, sizes, colors, no Copy, no duplicate buttons, no sideways scroll', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  await expect(page.locator('.card')).toHaveCount(13);
  await expect(page.locator('#count')).toHaveText('Listings (13)');

  // the page fits the screen, no sideways scrolling
  const widths = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(widths.sw).toBeLessThanOrEqual(widths.cw);

  // 3183: the four things you check are on the card, title letter for letter, no LOT OF prefix
  const c = card(page, 3183);
  await expect(c.locator('.title')).toHaveText('Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables');
  await expect(c).toContainText('$99.99');
  await expect(c).toContainText('Auto-accepts offers of $79.99 or more.');
  await expect(c).toContainText('80% of price, from Settings');
  await expect(c).toContainText('WEIGHT');
  await expect(c).toContainText('BOX');
  await expect(c).toContainText('12 x 10 x 14');
  await expect(c).toContainText('SHIPS');
  await expect(c).toContainText("WHAT'S OFFERED");
  await expect(c).toContainText('Five (5) Dell WD19TB docking stations');
  await expect(c.locator('.status')).toHaveText('Needs attention (1)');      // 3183's saved text has no closing line
  await expect(c.locator('.reasons')).toContainText('standard closing line');
  await expect(page.locator('body')).not.toContainText(/LOT OF \d+:/);
  await expect(page.locator('body')).not.toContainText(/decline/i);

  // 3193 shows exactly as the spec card: title as saved, New other / Open box, 5 lb 0 oz packed from 3 lb 8.9 oz scale
  const c93 = card(page, 3193);
  await expect(c93.locator('.title')).toHaveText('Dell WD19S USB-C Docking Station with 180W Power Adapter 07GFHN New Open Box');
  await expect(c93).toContainText('5 lb 0 oz');
  await expect(c93).toContainText('3 lb 8.9 oz');
  await expect(c93).toContainText('New other / Open box');
  await expect(c93).toContainText('Auto-accepts offers of $60.00 or more.');

  // no Copy buttons anywhere, no red anywhere
  await expect(page.getByRole('button', { name: /copy/i })).toHaveCount(0);
  const probe = await page.evaluate(() => {
    const sizes = new Set(), reds = [], small = [], dupes = [];
    const rgb = s => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
    const isRed = s => { const [r, g, b] = rgb(s); return r > 150 && g < 90 && b < 90; };
    document.querySelectorAll('body *').forEach(el => {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || cs.display === 'none' || cs.visibility === 'hidden') return;
      if (el.closest('.menubox:not(.open)')) return;
      const hasText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
      if (hasText) sizes.add(cs.fontSize);
      if (isRed(cs.color) || isRed(cs.backgroundColor) || isRed(cs.borderTopColor)) reds.push(el.tagName + '.' + el.className);
      if ((el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT') && (r.height < 43.5 || r.width < 43.5) && !el.closest('.menubox:not(.open)')) small.push(el.tagName + ':' + el.textContent.trim().slice(0, 20) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    });
    document.querySelectorAll('.card').forEach(cardEl => {
      const seen = {};
      cardEl.querySelectorAll('.actions button').forEach(b => { const k = b.textContent.trim(); seen[k] = (seen[k] || 0) + 1; });
      Object.keys(seen).forEach(k => { if (seen[k] > 1) dupes.push(cardEl.dataset.sku + ':' + k); });
    });
    return { sizes: Array.from(sizes).sort(), reds, small, dupes };
  });
  expect(probe.sizes).toEqual(['13px', '16px']);
  expect(probe.reds).toEqual([]);
  expect(probe.small).toEqual([]);
  expect(probe.dupes).toEqual([]);

  // three status colors only (green, amber, gray) and blue is only the main button
  const statusBgs = await page.evaluate(() => Array.from(new Set(Array.from(document.querySelectorAll('.status')).map(e => getComputedStyle(e).backgroundColor))));
  expect(statusBgs.length).toBeLessThanOrEqual(2);
  const blue = await page.evaluate(() => {
    const bad = [];
    document.querySelectorAll('body *').forEach(el => {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (!r.width || cs.display === 'none') return;
      const [rr, g, b] = (cs.backgroundColor.match(/\d+/g) || []).map(Number);
      if (b > 180 && rr < 60 && g > 70 && g < 130 && !el.classList.contains('main') && !el.closest('.menubox:not(.open)')) bad.push(el.tagName + '.' + el.className);
    });
    return bad;
  });
  expect(blue).toEqual([]);

  // a collapsed card is about one phone screen tall, not counting the full eBay description box.
  // Changed on purpose (Dec 19): the card now shows the whole description, never cut short, so its height
  // follows the description's length. The rest of the card keeps the old limit.
  const box = await card(page, 3183).boundingBox();
  const descBox = await card(page, 3183).locator('#descbox_3183').boundingBox();
  expect(descBox.height).toBeGreaterThan(0);
  expect(box.height - descBox.height).toBeLessThanOrEqual(844 * 1.5);
  await page.screenshot({ path: 'test-results/listings2/card-3183-390.png', fullPage: false });
  await ctx.close();
});

test('Kendall: Tools menu has every link once, Clear page only inside it behind a confirm', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  await expect(page.locator('#toolsbox')).not.toHaveClass(/open/);
  await expect(page.getByRole('button', { name: 'Clear page' })).toBeHidden();
  await page.locator('#tools').click();
  const hrefs = await page.locator('#toolsbox a').evaluateAll(as => as.map(a => a.getAttribute('href')));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  expect(hrefs).toEqual(expect.arrayContaining(['/orders', '/settings', '/revise-text', '/revise-package', '/condition-fix']));
  // no tool link anywhere else on the page
  expect(await page.locator('a[href="/orders"]').count()).toBe(1);
  await page.getByRole('button', { name: 'Clear page' }).click();
  await expect(page.locator('#sheet')).toContainText('Clear page');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.card')).toHaveCount(13);                  // cancelled: nothing cleared
  await ctx.close();
});

test('Kendall: price edit changes the auto-accept right away, no decline anywhere; preview shows what eBay gets and sends nothing', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3183);
  await c.locator('[data-edit="price"]').click();
  await page.locator('#f1').fill('133');
  await expect(page.locator('#live')).toContainText('$106.40');
  await page.locator('#ok').click();
  await expect(c).toContainText('$133.00');
  await expect(c).toContainText('Auto-accepts offers of $106.40 or more.');
  await c.locator('[data-edit="price"]').click();
  await page.locator('#f1').fill('99.99');
  await page.locator('#ok').click();
  await expect(c).toContainText('Auto-accepts offers of $79.99 or more.');
  await expect(c).not.toContainText('106.40');
  await expect(c).toContainText('Your price');
  await expect(page.locator('body')).not.toContainText(/decline/i);

  await c.getByRole('button', { name: 'Preview what eBay gets' }).click();
  const pv = page.locator('#pv');
  await expect(pv).toContainText('Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables');
  await expect(pv).toContainText('$99.99');
  await expect(pv).toContainText('$79.99 or more');
  await expect(pv).toContainText('FedEx 6lbs or more');
  await expect(page.locator('#sheet')).toContainText('Nothing is sent by this button.');
  await page.getByRole('button', { name: 'Close' }).click();
  await ctx.close();
});

test('Kendall: 3192 asks for the count, Use 3 fixes it; 3189 lot size is set from the card with no banner; 3185 is near a real price', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c2 = card(page, 3192);
  await expect(c2.locator('.status')).toContainText('Needs attention');
  await expect(c2.locator('.reasons')).toContainText('Note says 5, photos/description say 3');
  await expect(c2.getByRole('button', { name: 'Use 3' })).toBeVisible();
  await expect(c2.getByRole('button', { name: 'Use 5' })).toBeVisible();
  await expect(c2.getByRole('button', { name: 'List on eBay' })).toBeDisabled();
  await c2.getByRole('button', { name: 'Use 3' }).click();
  await expect(c2.locator('.reasons')).not.toContainText('Which is right?');
  await expect(c2).toContainText('Lot size: 3');
  await expect(c2.locator('.title')).toHaveText('Lot of 3 Dell WD19S 180W USB-C Docking Station Factory Sealed New Old Stock');

  const c9 = card(page, 3189);
  await expect(c9.locator('.reasons')).toContainText('Title says "Lot of 8" but lot size is 1');
  await c9.locator('[data-edit="offered"]').click();
  await page.locator('#lot').fill('8');
  await page.locator('#ok').click();
  await expect(c9).toContainText('Lot size: 8');
  await expect(c9.locator('.reasons')).not.toContainText('Lot of 8');

  const c5 = card(page, 3185);
  await expect(c5.locator('.val').first()).toHaveText('$74.99');      // the price line; the old $17.09 cap is not the price
  await expect(c5.locator('.sec').nth(1)).not.toContainText('$17.09');
  await ctx.close();
});

test('Kendall: weight edit follows the single rule (8 oz, 3 lb, 8 lb, 25 lb) and shows the band reason', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3193);
  const cases = [[0, 8, '0 lb 12 oz', 'GA 6lbs or less'], [3, 0, '4 lb 0 oz', 'GA 6lbs or less'], [8, 0, '10 lb 0 oz', 'FedEx 6lbs or more'], [25, 0, '28 lb 0 oz', 'Heavy Calculated']];
  for (const [lb, oz, packed, band] of cases) {
    await c.locator('[data-edit="weight"]').click();
    await page.locator('#wl').fill(String(lb));
    await page.locator('#wo').fill(String(oz));
    await page.locator('#ok').click();
    await expect(c).toContainText(packed);
    await expect(c).toContainText(band);
  }
  await ctx.close();
});

test('Reese: Ready for Kendall, cannot list, cannot edit price; Kendall approves from the filter', async ({ browser }) => {
  const reese = await login(browser, '2222');
  const rp = await reese.newPage();
  await rp.goto('/listings2');
  const c = card(rp, 3186);
  await expect(c.locator('[data-edit="price"]')).toHaveCount(0);       // only Kendall changes prices
  await expect(c.locator('[data-edit="accept"]')).toHaveCount(0);
  await expect(c.getByRole('button', { name: 'List on eBay' })).toHaveCount(0);
  await expect(rp.locator('#tools')).toBeVisible();
  await rp.locator('#tools').click();
  await expect(rp.getByRole('button', { name: 'Clear page' })).toHaveCount(0);   // admin only
  await rp.locator('#tools').click();
  await c.getByRole('button', { name: 'Ready for Kendall' }).click();
  await expect(c.locator('.status')).toContainText('Ready for Kendall');
  await expect(c.locator('.status')).toContainText('Reese');
  await expect(c.getByRole('button', { name: /Waiting for Kendall/ })).toBeDisabled();

  const kendall = await login(browser, '1111');
  const kp = await kendall.newPage();
  await kp.goto('/listings2');
  await kp.getByRole('button', { name: /^Ready for Kendall 1$/ }).click();
  const kc = card(kp, 3186);
  await expect(kc).toBeVisible();
  await expect(kp.locator('.card')).toHaveCount(1);
  await kc.getByRole('button', { name: 'Approve' }).click();
  await expect(kp.locator('.card')).toHaveCount(0);                    // no longer under Ready for Kendall
  await kp.getByRole('button', { name: /^Ready \d+$/ }).click();
  await expect(card(kp, 3186).locator('.status')).toHaveText('Ready');
  await reese.close(); await kendall.close();
});

test('Kendall: List on eBay (fake eBay under the real sender) shows Listed with the link; Preview on a listed item shows what was sent', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3187);
  await c.getByRole('button', { name: 'List on eBay' }).first().click();
  await page.locator('#ok').click();
  await expect(c.locator('.status')).toContainText('Listed');
  await expect(c.locator('.status a')).toHaveAttribute('href', /ebay\.com\/itm\/1100000010/);
  await page.reload();
  await expect(card(page, 3187).locator('.status')).toContainText('Listed');
  await card(page, 3187).getByRole('button', { name: 'Preview what was sent' }).click();
  await expect(page.locator('#sheet')).toContainText('What was sent to eBay');
  await expect(page.locator('#pv')).toContainText('Cisco Catalyst WS-C2960CX-8PC-L 8-Port Gigabit PoE+ Managed Switch');
  await ctx.close();
});

test('Kendall: the closing-line reason has a button; tapping it clears the reason', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3183);
  await c.getByRole('button', { name: 'Add the closing line' }).click();
  await expect(c.locator('.status')).toHaveText('Ready');
  await ctx.close();
});

test('Kendall: live sending switch (turning on asks first); eBay\'s reason shows on the card and nothing else changes; then it lists', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const openTools = async () => { if (!(await page.locator('#toolsbox').evaluate(e => e.classList.contains('open')))) await page.locator('#tools').click(); };
  const closeTools = async () => { if (await page.locator('#toolsbox').evaluate(e => e.classList.contains('open'))) await page.locator('#tools').click(); };
  await openTools();
  await expect(page.locator('#livestate')).toHaveText('On');
  await page.locator('#livesw').click();                                  // turning off needs no question
  await openTools();
  await expect(page.locator('#livestate')).toHaveText('Off');
  await closeTools();
  const c = card(page, 3190);
  await expect(c.locator('.status')).toHaveText('Ready');
  await c.getByRole('button', { name: 'List on eBay' }).click();
  await page.locator('#ok').click();
  await expect(page.locator('#sheet')).toContainText('switched off');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(c.locator('.status')).toHaveText('Ready');
  // turn it on: a question first
  await openTools();
  await page.locator('#livesw').click();
  await expect(page.locator('#sheet')).toContainText('Turn on live sending?');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await openTools();
  await expect(page.locator('#livestate')).toHaveText('Off');
  await page.locator('#livesw').click();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await openTools();
  await expect(page.locator('#livestate')).toHaveText('On');
  await closeTools();
  // eBay says no
  control({ add: 'reject', add_error: { code: '21916883', short: 'Invalid condition.', long: 'Invalid condition id 3000 for the selected primary category.' } });
  await c.getByRole('button', { name: 'List on eBay' }).click();
  await page.locator('#ok').click();
  await expect(page.locator('#sheet')).toContainText('Invalid condition id 3000');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(c.locator('#senderr_3190')).toContainText('Invalid condition id 3000 for the selected primary category');
  await expect(c.locator('#senderr_3190')).toContainText('Nothing on this listing was changed.');
  await expect(c.locator('.status')).toHaveText('Ready');
  await page.reload();
  await expect(card(page, 3190).locator('#senderr_3190')).toBeVisible();     // still there after a reload
  // eBay says yes
  control({});
  await card(page, 3190).getByRole('button', { name: 'List on eBay' }).first().click();
  await page.locator('#ok').click();
  await expect(card(page, 3190).locator('.status')).toContainText('Listed');
  await expect(card(page, 3190).locator('#senderr_3190')).toHaveCount(0);
  await ctx.close();
});

test('Reese: an estimate-priced item can be sent for approval with the estimate reason showing', async ({ browser }) => {
  const kendall = await login(browser, '1111');
  const kp = await kendall.newPage();
  await kp.goto('/listings2');
  await expect(card(kp, 3184).locator('.reasons')).toContainText('The price is an estimate');
  await kendall.close();
  const reese = await login(browser, '2222');
  const rp = await reese.newPage();
  await rp.goto('/listings2');
  const c = card(rp, 3184);
  await expect(c.locator('.status')).toContainText('Needs attention (1)');
  await expect(c.getByRole('button', { name: 'Ready for Kendall' })).toBeEnabled();
  await c.getByRole('button', { name: 'Ready for Kendall' }).click();
  await expect(c.locator('.status')).toContainText('Ready for Kendall');
  await expect(c.locator('.reasons')).toContainText('The price is an estimate');
  await expect(c.locator('[data-edit="price"]')).toHaveCount(0);
  await reese.close();
});

test('Kendall: Check item specifics with eBay fills only from facts and shows what it could not find', async ({ browser }) => {
  control({ aspects: [
    { name: 'Brand', required: true, values: [] }, { name: 'Processor', required: true, values: [] },
    { name: 'Type', recommended: true, values: ['Typewriter', 'Printer'], selectionOnly: true }
  ] });
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3188);
  await c.getByRole('button', { name: 'Details' }).click();
  await expect(c.locator('.details')).toContainText('Not checked with eBay yet.');
  await c.getByRole('button', { name: 'Check item specifics with eBay' }).click();
  await expect(c.locator('.reasons')).toContainText("Couldn't find: Processor.");
  await c.getByRole('button', { name: 'Details' }).click();
  await expect(c.locator('.details')).toContainText('Checked with eBay.');
  await expect(c.locator('.details')).toContainText('Type');
  await expect(c.locator('.details')).toContainText('Typewriter');          // the one allowed value in the title
  await expect(page.locator('body')).not.toContainText('Not Specified');
  control({});
  await ctx.close();
});

test('Kendall: a clear "Live sending ON" banner shows while the switch is on, stays on until turned off, and goes away when it is off', async ({ browser }) => {
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const banner = page.locator('#livebanner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Live sending ON');
  await expect(banner).toContainText('stays on until you turn it off');   // changed on purpose (round 5): no two-hour timer
  const box = await banner.boundingBox();
  const top = await page.locator('.top').boundingBox();
  expect(box.y).toBeLessThan(top.y + 1);                                   // above the title bar and filters, first thing on the page
  await banner.getByRole('button', { name: 'Turn off' }).click();
  await expect(banner).toBeHidden();
  await page.reload();
  await expect(page.locator('#livebanner')).toBeHidden();
  // turn it back on from Tools (asks first): the banner returns
  await page.locator('#tools').click();
  await page.locator('#livesw').click();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.locator('#livebanner')).toBeVisible();
  await ctx.close();
});

test('Kendall: when eBay refuses auto-accept in a category, the card says the offer was left off', async ({ browser }) => {
  control({ unsupported_offer: true });
  const ctx = await login(browser, '1111');
  const page = await ctx.newPage();
  await page.goto('/listings2');
  const c = card(page, 3186);
  await c.getByRole('button', { name: 'List on eBay' }).first().click();
  await page.locator('#ok').click();
  await expect(c.locator('.status')).toContainText('Listed');
  await expect(c.locator('#offeroff_3186')).toContainText('Auto-accept was left off');
  await expect(c.locator('#offeroff_3186')).toContainText('does not allow it in this category');
  await expect(c).not.toContainText('Auto-accepts offers of');
  control({});
  await ctx.close();
});
