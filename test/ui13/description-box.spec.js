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

// Scroll so the box heading and its Edit button sit fully in view just below the sticky header, and check that they do.
async function showBoxHeading(page, sku) {
  const pos = await page.evaluate(function (s) {
    const head = document.querySelector('#descbox_' + s + ' .deschead');
    const topBar = document.querySelector('.top').getBoundingClientRect().bottom;
    window.scrollBy(0, head.getBoundingClientRect().top - topBar - 12);
    const r = head.getBoundingClientRect(), btn = head.querySelector('button');
    const b = btn ? btn.getBoundingClientRect() : r;
    return { topBar: document.querySelector('.top').getBoundingClientRect().bottom, top: Math.min(r.top, b.top), bottom: Math.max(r.bottom, b.bottom), vh: window.innerHeight };
  }, sku);
  expect(pos.top).toBeGreaterThanOrEqual(pos.topBar);
  expect(pos.bottom).toBeLessThanOrEqual(pos.vh);
}
// The editor shows formatted text only: no tag text anywhere, real headings and bullets, big readable text.
async function checkEditor(page) {
  const ed = page.locator('#descedit');
  await expect(ed).toBeVisible();
  await expect(ed).toHaveAttribute('contenteditable', 'true');
  const v = await ed.evaluate(function (el) {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return { text: el.innerText, h: r.height, vh: window.innerHeight, font: parseFloat(cs.fontSize), family: cs.fontFamily, overflowY: cs.overflowY,
      headings: el.querySelectorAll('h1,h2,h3,h4,h5,h6').length, items: el.querySelectorAll('li').length, sheet: document.querySelector('#sheet').innerText };
  });
  ['<h3', '<p', '<ul', '<li', '</'].forEach(function (tag) { expect(v.text).not.toContain(tag); });
  expect(v.sheet).not.toMatch(/HTML/);
  expect(v.headings).toBeGreaterThan(0);
  expect(v.items).toBeGreaterThan(0);
  expect(v.h).toBeGreaterThanOrEqual(Math.min(360, v.vh * 0.5));
  expect(v.font).toBeGreaterThanOrEqual(15);
  expect(v.family).not.toMatch(/mono|courier|consolas|menlo/i);
  expect(v.overflowY).toBe('auto');
  for (const id of ['#cancel', '#ok']) {                                         // Cancel and Save stay on screen
    const b = await page.locator('#sheet ' + id).boundingBox();
    expect(b.y + b.height).toBeLessThanOrEqual(v.vh);
  }
  return v;
}
// Put the caret at the end of the editor's last paragraph (or a given selector) and type.
async function typeAtEnd(page, sel, text) {
  await page.locator('#descedit').click();
  await page.evaluate(function (q) {
    const ed = document.querySelector('#descedit'), els = ed.querySelectorAll(q), el = els[els.length - 1];
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); ed.focus();
  }, sel);
  await page.keyboard.type(text);
}
const nb = function (h) { return String(h).replace(/&nbsp;|\u00a0/g, ' '); };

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

    // (a) the card scrolled so the box heading and Edit sit fully below the sticky header
    await showBoxHeading(page, who.admin ? 9301 : 9302);
    await shot(page, (who.admin ? 'kendall' : 'reese') + '-a-card-description-heading');
    expect(errors()).toEqual([]);
    await ctx.close();
  });
}

test('Kendall: Edit opens formatted text with no tags, Cancel and an unchanged Save change nothing, an edit keeps the markup', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111');
  const c = card(page, 9301);
  const before = rec(9301).listing.description_html;
  const histBefore = (rec(9301).listing.edit_history || []).length;
  await c.locator('button[data-act="editdesc"]').click();
  const v = await checkEditor(page);
  expect(norm(v.text)).toBe(norm(await c.locator('#desc_9301').textContent()));  // the same words as the card's box
  await expect(page.locator('#sheet')).toContainText(LABEL);
  await expect(page.locator('#sheet')).toContainText('Saving changes the app only. Nothing is sent to eBay.');
  await expect(page.locator('#deschtml')).toHaveCount(0);                        // no tag textarea any more
  // (b) the Edit sheet with formatted text
  await shot(page, 'kendall-b-edit-sheet');

  // Cancel: nothing saved
  await typeAtEnd(page, 'p', ' Not saved');
  await page.locator('#cancel').click();
  expect(rec(9301).listing.description_html).toBe(before);
  await expect(c.locator('#desc_9301')).not.toContainText('Not saved');

  // Save with no change keeps the saved text exactly (no save, no history line)
  await c.locator('button[data-act="editdesc"]').click();
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  expect(rec(9301).listing.description_html).toBe(before);
  expect((rec(9301).listing.edit_history || []).length).toBe(histBefore);

  // type at the end of the last paragraph and add a new paragraph with Enter: every other tag is kept as it was
  await c.locator('button[data-act="editdesc"]').click();
  await typeAtEnd(page, 'p', ' Edited by Kendall.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('A new paragraph from Kendall.');
  await expect(page.locator('#descedit')).toContainText('A new paragraph from Kendall.');
  expect((await page.locator('#descedit').innerText())).not.toContain('<');
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  await expect(c.locator('#desc_9301')).toContainText('A new paragraph from Kendall.');
  const saved = rec(9301).listing.description_html;
  const lastP = before.lastIndexOf('<p>');
  expect(saved.slice(0, lastP)).toBe(before.slice(0, lastP));                  // headings, paragraphs and lists untouched
  expect(nb(saved.slice(lastP))).toBe(nb(before.slice(lastP).replace(/<\/p>$/, ' Edited by Kendall.</p>')) + '<p>A new paragraph from Kendall.</p>');
  expect(saved).toMatch(/<h3>Overview<\/h3><p>/);
  expect(saved).toMatch(/<ul><li>[^<]+<\/li><li>/);
  expect(saved).not.toMatch(/<div|<span|style=/);
  const h = rec(9301).listing.edit_history;
  expect(h[h.length - 1]).toMatchObject({ field: 'description_html', by: 'Kendall' });
  // (c) the card after the save
  await showBoxHeading(page, 9301);
  await shot(page, 'kendall-c-card-after-save');
  await boxMatchesPreview(browser, page, 9301, true);

  // pasted HTML source goes in as formatted text with the unsafe parts gone, never as tag text
  await c.locator('button[data-act="editdesc"]').click();
  await typeAtEnd(page, 'p', '');
  await page.evaluate(function () {
    const dt = new DataTransfer();
    dt.setData('text/plain', '<h3>Pasted heading</h3><p onclick="x()">Pasted paragraph.</p><script>window.__bad = 1</script><ul><li>Pasted bullet</li></ul>');
    document.querySelector('#descedit').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#descedit h3', { hasText: 'Pasted heading' })).toHaveCount(1);
  await expect(page.locator('#descedit li', { hasText: 'Pasted bullet' })).toHaveCount(1);
  expect(await page.locator('#descedit').innerText()).not.toMatch(/<\/?(h3|p|ul|li|script)/);
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  const pasted = rec(9301).listing.description_html;
  expect(pasted).toContain('<h3>Pasted heading</h3>');
  expect(pasted).toContain('<li>Pasted bullet</li>');
  expect(pasted).toContain('Pasted paragraph.');
  expect(pasted).not.toMatch(/script|onclick/i);
  expect(await page.evaluate(function () { return window.__bad; })).toBeUndefined();

  // empty is refused in the sheet; nothing is saved
  await c.locator('button[data-act="editdesc"]').click();
  await page.locator('#descedit').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.locator('#ok').click();
  await expect(page.locator('#descerr')).toHaveText('The description cannot be empty.');
  expect(rec(9301).listing.description_html).toBe(pasted);
  await page.locator('#cancel').click();

  // a server error shows inside the sheet and the sheet stays open
  await page.route('**/api/listings2/9301/edit', function (route) { route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'SKU 9301 is protected and is never changed from this page.' }) }); });
  await c.locator('button[data-act="editdesc"]').click();
  await typeAtEnd(page, 'p', ' Will be refused');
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

test('Reese: Edit shows formatted text, saves a change and reopens a card sent for approval; no Edit on a listed item', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '2222');
  const c = card(page, 9302);
  await expect(c).toHaveAttribute('data-status', 'ready_for_kendall');
  const before = rec(9302).listing.description_html;
  await c.locator('button[data-act="editdesc"]').click();
  await checkEditor(page);
  await shot(page, 'reese-b-edit-sheet');
  await typeAtEnd(page, 'li', ' (checked by Reese)');
  await page.locator('#ok').click();
  await expect(page.locator('#veil')).not.toHaveClass(/open/);
  await expect(c.locator('#desc_9302')).toContainText('(checked by Reese)');
  const saved = rec(9302).listing.description_html;
  const lastLi = before.lastIndexOf('</li>');
  expect(nb(saved)).toBe(nb(before.slice(0, lastLi) + ' (checked by Reese)' + before.slice(lastLi)));
  const h = rec(9302).listing.edit_history;
  expect(h[h.length - 1]).toMatchObject({ field: 'description_html', by: 'Reese' });
  await expect(c).not.toHaveAttribute('data-status', 'ready_for_kendall');       // reopened
  await showBoxHeading(page, 9302);
  await shot(page, 'reese-c-card-after-save');
  // listed and protected: readable, never editable
  await expect(card(page, 9303).locator('#descbox_9303 .desc')).toBeVisible();
  await expect(card(page, 9303).locator('button[data-act="editdesc"]')).toHaveCount(0);
  await expect(card(page, 3099).locator('button[data-act="editdesc"]')).toHaveCount(0);
  expect(errors()).toEqual([]);
  await ctx.close();
});
