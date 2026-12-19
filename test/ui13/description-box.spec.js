'use strict';
// The eBay description box on /listings2 cards at phone width (390 px), as Kendall (admin) and Reese (staff).
// Real server, real page, fake eBay. Seeded by test/desc-box-fixtures.js:
//   9301 draft, 9302 sent for Kendall's approval, 9303 listed on eBay, 3099 protected.
// Phone screenshots for the PR go to test-results/desc-box-shots.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_DB_DATA_DIR;
const PORT = process.env.XRT_DB_PORT || '4213';
const SHOTS = path.join(__dirname, '..', '..', 'test-results', 'desc-box-shots');
const LABEL = 'eBay description (what buyers will see)';
const rec = function (sku) { return JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(sku), 'listing.json'), 'utf8')); };
const card = function (page, sku) { return page.locator('.card[data-sku="' + sku + '"]'); };
// whitespace between block tags differs between ways of reading text, so compare with all whitespace taken out
const norm = function (s) { return String(s).replace(/\s+/g, ''); };

async function open(browser, pin) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  const r = await ctx.request.post('/api/login', { data: { pin: pin } });
  expect(r.ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', function (e) { errs.push(String(e)); });
  page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.goto('/listings2');
  await expect(page.locator('.card')).toHaveCount(4);
  return { ctx: ctx, page: page, errors: function () { return errs; } };
}
async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}
// The box's text must be the same text as the description Preview what eBay gets shows (payload.description_html,
// what buildPayload sends). Kendall's Preview sheet shows it; for Reese the Preview sheet shows no payload before
// approval, so the same payload is read from the preview call made as Kendall.
async function payloadDescription(browser, sku) {
  const admin = await browser.newContext({ baseURL: 'http://127.0.0.1:' + PORT });
  expect((await admin.request.post('/api/login', { data: { pin: '1111' } })).ok()).toBeTruthy();
  const r = await (await admin.request.post('/api/listings2/' + sku + '/preview', { data: {} })).json();
  await admin.close();
  expect(r.payload && r.payload.description_html).toBeTruthy();
  return r.payload.description_html;
}
async function boxMatchesPreview(browser, page, sku, viaSheet) {
  const c = card(page, sku);
  const boxText = norm(await c.locator('#desc_' + sku).textContent());
  expect(boxText.length).toBeGreaterThan(30);
  const html = await payloadDescription(browser, sku);
  const payloadText = norm(await page.evaluate(function (h) { const d = document.createElement('div'); d.innerHTML = h; return d.textContent; }, html));
  expect(boxText).toBe(payloadText);
  if (!viaSheet) return;
  await c.getByRole('button', { name: 'Preview what eBay gets' }).click();
  const pvDesc = page.locator('#sheet .desc');
  await expect(pvDesc).toBeVisible();
  expect(norm(await pvDesc.textContent())).toBe(boxText);
  await page.locator('#sheet #cancel').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
}

test.describe.configure({ mode: 'serial' });

for (const who of [{ name: 'Kendall', pin: '1111', admin: true }, { name: 'Reese', pin: '2222', admin: false }]) {
  test(who.name + ': the description box shows the full description on every card without opening Details', async ({ browser }) => {
    const { ctx, page, errors } = await open(browser, who.pin);
    for (const sku of [9301, 9302, 9303, 3099]) {
      const c = card(page, sku);
      const box = c.locator('#descbox_' + sku);
      await expect(box).toBeVisible();
      await expect(c.locator('.details')).not.toHaveClass(/open/);              // Details stays closed
      await expect(box.locator('#desclab_' + sku)).toHaveText(LABEL);           // exact label
      // the whole saved description, not cut short
      const want = norm((rec(sku).listing.description_html || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'"));
      expect(norm(await box.locator('.desc').textContent())).toBe(want);
      // placed right after WHAT'S OFFERED and before the status line
      const order = await c.evaluate(function (el, s) {
        const kids = Array.from(el.children);
        const box = el.querySelector('#descbox_' + s);
        const offered = kids.filter(function (k) { return /WHAT'S OFFERED/.test(k.textContent); })[0];
        const status = el.querySelector('.status');
        return { afterOffered: kids.indexOf(box) === kids.indexOf(offered) + 1, beforeStatus: !!(box.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING) };
      }, sku);
      expect(order).toEqual({ afterOffered: true, beforeStatus: true });
    }
    // WHAT'S OFFERED and the Description section in Details are still there
    await expect(card(page, 9301)).toContainText("WHAT'S OFFERED");
    await card(page, 9301).getByRole('button', { name: 'Details' }).click();
    await expect(card(page, 9301).locator('.details h4', { hasText: 'Description' })).toBeVisible();
    await card(page, 9301).getByRole('button', { name: 'Details' }).click();

    // the box's text matches the description Preview what eBay gets shows
    await boxMatchesPreview(browser, page, 9301, who.admin);
    await boxMatchesPreview(browser, page, 9302, false);

    // Edit on the box: Kendall sees it on every card but the protected one; Reese never on the listed one
    await expect(card(page, 9301).locator('button[data-act="editdesc"]')).toHaveText('Edit');
    await expect(card(page, 9302).locator('button[data-act="editdesc"]')).toHaveCount(1);
    await expect(card(page, 9303).locator('button[data-act="editdesc"]')).toHaveCount(who.admin ? 1 : 0);
    await expect(card(page, 3099).locator('button[data-act="editdesc"]')).toHaveCount(0);
    if (!who.admin) await expect(card(page, 9303).locator('[data-edit]')).toHaveCount(0);

    // phone layout: no sideways scroll, two text sizes, 44 px tap targets on the box
    const probe = await page.evaluate(function () {
      const sizes = new Set(), small = [];
      document.querySelectorAll('.descbox, .descbox *').forEach(function (el) {
        const cs = getComputedStyle(el), r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        if (Array.from(el.childNodes).some(function (n) { return n.nodeType === 3 && n.textContent.trim(); })) sizes.add(cs.fontSize);
        if (el.tagName === 'BUTTON' && (r.height < 43.5 || r.width < 43.5)) small.push(el.textContent);
      });
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sizes: Array.from(sizes).sort(), small: small };
    });
    expect(probe.sw).toBeLessThanOrEqual(probe.cw);
    expect(probe.sizes.every(function (s) { return s === '13px' || s === '16px'; })).toBe(true);
    expect(probe.small).toEqual([]);

    await card(page, 9301).locator('#descbox_9301').scrollIntoViewIfNeeded();
    await shot(page, (who.admin ? 'kendall' : 'reese') + '-card-with-description');
    expect(errors()).toEqual([]);
    await ctx.close();
  });
}

test('Kendall: Edit opens the HTML with a live preview, Cancel changes nothing, Save updates the box at once', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111');
  const c = card(page, 9301);
  const before = rec(9301).listing.description_html;
  await c.locator('button[data-act="editdesc"]').click();
  const ta = page.locator('#deschtml');
  await expect(ta).toHaveValue(before);                                          // the HTML source, all of it
  await expect(page.locator('#sheet')).toContainText(LABEL);
  await expect(page.locator('#sheet')).toContainText('Nothing is sent to eBay.');
  expect(norm(await page.locator('#descpv').textContent())).toBe(norm(await c.locator('#desc_9301').textContent()));
  await shot(page, 'kendall-edit-sheet');

  // Cancel: nothing saved
  await ta.fill('<p>Not saved</p>');
  await page.locator('#cancel').click();
  expect(rec(9301).listing.description_html).toBe(before);
  await expect(c.locator('#desc_9301')).not.toContainText('Not saved');

  // live preview follows the text; Save writes it and the box shows it with no reload
  await c.locator('button[data-act="editdesc"]').click();
  const typed = '<h3>Overview</h3><p>Three tested Dell Latitude E7450 laptops, edited by Kendall.</p><ul><li>Three (3) laptops</li></ul>';
  await page.locator('#deschtml').fill(typed);
  await expect(page.locator('#descpv')).toContainText('edited by Kendall');
  await expect(page.locator('#descpv h3')).toHaveText('Overview');
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  await expect(c.locator('#desc_9301')).toContainText('Three tested Dell Latitude E7450 laptops, edited by Kendall.');
  expect(rec(9301).listing.description_html).toBe(typed);
  const h = rec(9301).listing.edit_history;
  expect(h[h.length - 1]).toMatchObject({ field: 'description_html', by: 'Kendall' });
  // the preview of what eBay gets now carries the edit too
  await boxMatchesPreview(browser, page, 9301, true);

  // empty is refused in the sheet; nothing is saved
  await c.locator('button[data-act="editdesc"]').click();
  await page.locator('#deschtml').fill('   ');
  await page.locator('#ok').click();
  await expect(page.locator('#descerr')).toHaveText('The description cannot be empty.');
  expect(rec(9301).listing.description_html).toBe(typed);

  // script and on...= are stripped on save; the rest stays
  await page.locator('#deschtml').fill('<p onclick="x()">Clean text.</p><script>window.__bad = 1</script>');
  await expect(page.locator('#descpv')).toContainText('Clean text.');
  await page.locator('#ok').click();
  await expect(c.locator('#desc_9301')).toHaveText('Clean text.');
  expect(rec(9301).listing.description_html).toBe('<p>Clean text.</p>');
  expect(await page.evaluate(function () { return window.__bad; })).toBeUndefined();

  // a server error shows inside the sheet and the sheet stays open
  await page.route('**/api/listings2/9301/edit', function (route) { route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'SKU 9301 is protected and is never changed from this page.' }) }); });
  await c.locator('button[data-act="editdesc"]').click();
  await page.locator('#deschtml').fill('<p>Will be refused</p>');
  await page.locator('#ok').click();
  await expect(page.locator('#descerr')).toHaveText('SKU 9301 is protected and is never changed from this page.');
  await expect(page.locator('#ok')).toHaveText('Save');
  await expect(page.locator('#ok')).toBeEnabled();
  await page.locator('#cancel').click();
  await page.unroute('**/api/listings2/9301/edit');

  // Kendall can change the app copy on a listed card; the sheet says eBay keeps the old one until Update on eBay
  await card(page, 9303).locator('button[data-act="editdesc"]').click();
  await expect(page.locator('#sheet')).toContainText('until you tap Update on eBay');
  await page.locator('#cancel').click();
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Reese: Edit saves a change and reopens a card sent for approval; no Edit on a listed item', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '2222');
  const c = card(page, 9302);
  await expect(c).toHaveAttribute('data-status', 'ready_for_kendall');
  await c.locator('button[data-act="editdesc"]').click();
  await expect(page.locator('#deschtml')).toHaveValue(rec(9302).listing.description_html);
  await shot(page, 'reese-edit-sheet');
  const typed = rec(9302).listing.description_html + '<p>Checked again by Reese.</p>';
  await page.locator('#deschtml').fill(typed);
  await expect(page.locator('#descpv')).toContainText('Checked again by Reese.');
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  await expect(c.locator('#desc_9302')).toContainText('Checked again by Reese.');
  expect(rec(9302).listing.description_html).toBe(typed);
  const h = rec(9302).listing.edit_history;
  expect(h[h.length - 1]).toMatchObject({ field: 'description_html', by: 'Reese' });
  await expect(c).not.toHaveAttribute('data-status', 'ready_for_kendall');       // reopened
  // listed and protected: readable, never editable
  await expect(card(page, 9303).locator('#descbox_9303 .desc')).toBeVisible();
  await expect(card(page, 9303).locator('button[data-act="editdesc"]')).toHaveCount(0);
  await expect(card(page, 3099).locator('button[data-act="editdesc"]')).toHaveCount(0);
  expect(errors()).toEqual([]);
  await ctx.close();
});
