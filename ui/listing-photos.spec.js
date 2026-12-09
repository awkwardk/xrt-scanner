'use strict';
// Listing-page photo reorder and add-photos. The fixture SKU is 8801 only.
// It is created in the temp DATA_DIR and removed afterward. eBay is never called.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { auditFingerprint } = require('./seed-fixture');

const SKU = 8801;
const DATA_DIR = process.env.XRT_UI_DATA_DIR || process.env.DATA_DIR || path.join('/tmp', 'xrt-phone-ui');
const SHOTS = process.env.XRT_UI_SHOTS || '/opt/cursor/artifacts/listing-photo-reorder';
const ORDER = ['test_photo_1', 'photo_1', 'photo_2', 'photo_3', 'photo_4'];
const TIER = {
  rawLbs: 2,
  rawOz: 4,
  tier: 2,
  boxSize: '12x9x4',
  finalLbs: 3,
  finalOz: 0,
  shippingPolicyId: '272360974015'
};

test.use({ video: 'on', viewport: { width: 390, height: 844 } });

function itemDir() {
  return path.join(DATA_DIR, 'items', String(SKU));
}

async function jpegBytes(page, color, label) {
  const b64 = await page.evaluate(function (args) {
    var c = document.createElement('canvas');
    c.width = 160;
    c.height = 160;
    var g = c.getContext('2d');
    g.fillStyle = args.color;
    g.fillRect(0, 0, 160, 160);
    if (args.label) {
      g.fillStyle = '#111111';
      g.font = 'bold 72px sans-serif';
      g.fillText(args.label, 46, 104);
    }
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  }, { color: color, label: label || '' });
  return Buffer.from(b64, 'base64');
}

function writeListing(files) {
  const dir = itemDir();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  Object.keys(files).forEach(function (name) {
    fs.writeFileSync(path.join(dir, name), files[name]);
  });
  const record = {
    sku: SKU,
    quantity: 1,
    condition_id: 3000,
    condition_override: { id: 3000, by: 'intake' },
    ebay_item_id: '9998801111',
    ebay_listing_url: 'https://www.ebay.com/itm/9998801111',
    weightPhotoIndex: 6,
    testingPhotos: ['test_photo_1.jpg'],
    outputPhotos: ORDER.slice(),
    photoCount: 6,
    shipping_tier: TIER,
    no_scale_detected: false,
    meta: {
      grade: 'B',
      grade_explicit: true,
      shelf: 'A1',
      quantity: 1,
      photoCount: 6,
      condition_id: 3000,
      condition_source: 'override',
      weightPhotoIndex: 6,
      testingPhotos: ['test_photo_1.jpg'],
      shipping_tier: TIER
    },
    listing: {
      title: 'Testing Bench Photo Order',
      condition_id: 3000,
      condition_box: 'Used and tested.',
      description_html: '<p>Photo order fixture.</p>',
      suggested_price: 40,
      avg_sold_price: 45,
      price_low: 30,
      price_high: 55,
      accept_price: 36,
      decline_price: 27,
      is_lot: false,
      lot_quantity: 1,
      item_specifics: { Brand: 'Acme' },
      price_note: '',
      shipping_policy: 'Heavy Calculated',
      audit: { verdict: 'pass', reasons: ['Photo order fixture'], fingerprint: '' }
    }
  };
  record.listing.audit.fingerprint = auditFingerprint(record);
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(record, null, 2));
  return record;
}

function readListing() {
  return JSON.parse(fs.readFileSync(path.join(itemDir(), 'listing.json'), 'utf8'));
}

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function touchDrag(page, from, to, holdMs, pointerType) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  expect(a, 'drag source').toBeTruthy();
  expect(b, 'drag target').toBeTruthy();
  await page.evaluate(async function (args) {
    var startEl = document.elementFromPoint(args.x1, args.y1);
    var thumb = startEl && startEl.closest ? startEl.closest('.lp-thumb') : null;
    if (!thumb) throw new Error('no thumb at ' + args.x1 + ',' + args.y1);
    function ev(type, x, y) {
      thumb.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 7,
        pointerType: args.pointerType,
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        width: 24,
        height: 24,
        pressure: type === 'pointerup' ? 0 : 0.5
      }));
    }
    ev('pointerdown', args.x1, args.y1);
    if (args.holdMs) await new Promise(function (r) { setTimeout(r, args.holdMs); });
    ev('pointermove', args.x2, args.y2);
    await new Promise(function (r) { setTimeout(r, 40); });
    ev('pointerup', args.x2, args.y2);
  }, {
    x1: a.x + 14,
    y1: a.y + Math.min(a.height * 0.62, a.height - 18),
    x2: b.x + 14,
    y2: b.y + Math.min(b.height * 0.62, b.height - 8),
    holdMs: holdMs || 0,
    pointerType: pointerType || 'touch'
  });
}

async function stems(page) {
  return page.locator('#card_' + SKU + ' .lp-thumb').evaluateAll(function (els) {
    return els.map(function (el) { return el.getAttribute('data-stem'); });
  });
}

async function sampleColor(page, stem) {
  return page.evaluate(async function (args) {
    var img = new Image();
    var loaded = new Promise(function (resolve, reject) {
      img.onload = resolve;
      img.onerror = function () { reject(new Error('photo ' + args.stem)); };
    });
    img.src = '/api/photo/' + args.sku + '/' + args.stem + '?t=' + Date.now();
    await loaded;
    var c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    var g = c.getContext('2d');
    g.drawImage(img, 0, 0, 8, 8);
    var p = g.getImageData(1, 1, 1, 1).data;
    return { r: p[0], g: p[1], b: p[2] };
  }, { sku: SKU, stem: stem });
}

test.beforeEach(async function ({ page }) {
  const res = await page.request.post('/api/login', { data: { pin: process.env.XRT_ADMIN_PIN || '1111' } });
  expect(res.ok()).toBeTruthy();
  await page.goto('about:blank');
  const files = {
    'test_photo_1.jpg': await jpegBytes(page, '#43a047', 'T'),
    'photo_1.jpg': await jpegBytes(page, '#e53935', '1'),
    'photo_2.jpg': await jpegBytes(page, '#1e88e5', '2'),
    'photo_3.jpg': await jpegBytes(page, '#fb8c00', '3'),
    'photo_4.jpg': await jpegBytes(page, '#8e24aa', '4'),
    'photo_6.jpg': await jpegBytes(page, '#f9a825', 'S')
  };
  writeListing(files);
});

test.afterEach(function () {
  fs.rmSync(itemDir(), { recursive: true, force: true });
});

test('listing page touch-drag moves the testing photo to position 2 and the order survives reload', async function ({ page }) {
  const ebayCalls = [];
  page.on('request', function (req) {
    const url = req.url();
    if (/send-to-ebay|photo-repair|repair-photos|\/api\/backup|api\.ebay\.com/i.test(url)) ebayCalls.push(req.method() + ' ' + url);
  });
  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#card_' + SKU + ' .lp-add-photos')).toContainText('Take Photo');
  await expect(page.locator('#card_' + SKU + ' .lp-add-photos')).toContainText('Add Recent Photos');
  await expect(page.locator('#addrecent_' + SKU)).toBeVisible();
  await expect(page.locator('#card_' + SKU)).toContainText('live on eBay');
  await expect(page.locator('#card_' + SKU)).toContainText('does not change weight or shipping');

  const before = readListing();
  expect(before.outputPhotos).toEqual(ORDER);
  expect(before.outputPhotos).not.toContain('photo_6');

  await page.locator('#card_' + SKU + ' .lp-add-photos').evaluate(function (el) {
    el.scrollIntoView({ block: 'start' });
  });
  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth);
  await shot(page, 'add-photos-and-row-before-390x844');

  const row = page.locator('#card_' + SKU + ' .lp-photostrip');
  await row.scrollIntoViewIfNeeded();
  const thumbs = page.locator('#card_' + SKU + ' .lp-thumb');
  await expect(thumbs).toHaveCount(5);
  expect(await stems(page)).toEqual(ORDER);
  const scaleInRow = await page.locator('#card_' + SKU + ' .lp-thumb[data-stem="photo_6"]').count();
  expect(scaleInRow).toBe(0);
  await shot(page, 'photo-row-testing-first-390x844');

  let patches = 0;
  page.on('request', function (req) {
    if (req.method() === 'PATCH' && req.url().indexOf('/api/listings/' + SKU) >= 0) patches += 1;
  });
  await touchDrag(page, thumbs.nth(0), thumbs.nth(1), 0, 'touch');
  await page.waitForTimeout(400);
  expect(patches).toBe(0);
  expect(await stems(page)).toEqual(ORDER);

  const saved = page.waitForResponse(function (res) {
    return res.url().indexOf('/api/listings/' + SKU) >= 0 && res.request().method() === 'PATCH';
  });
  await touchDrag(page, thumbs.nth(0), thumbs.nth(1), 320, 'touch');
  const patch = await saved;
  expect(patch.status()).toBeLessThan(400);
  const body = await patch.json();
  expect(body.success).toBe(true);
  expect(body.ebay_updated).toBe(false);
  expect(body.photo_order).toEqual(['photo_1', 'test_photo_1', 'photo_2', 'photo_3', 'photo_4']);
  await expect(page.locator('#card_' + SKU + ' .lp-order-msg')).toHaveText('Order saved');
  await shot(page, 'photo-row-after-touch-drag-390x844');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#card_' + SKU + ' .lp-photostrip').scrollIntoViewIfNeeded();
  expect(await stems(page)).toEqual(['photo_1', 'test_photo_1', 'photo_2', 'photo_3', 'photo_4']);
  await expect(page.locator('#card_' + SKU + ' .lp-pos').nth(1)).toHaveText('2');
  const after = readListing();
  expect(after.outputPhotos).toEqual(['photo_1', 'test_photo_1', 'photo_2', 'photo_3', 'photo_4']);
  expect(after.outputPhotos).not.toContain('photo_6');
  expect(after.weightPhotoIndex).toBe(before.weightPhotoIndex);
  expect(after.shipping_tier).toEqual(before.shipping_tier);
  expect(after.meta.shipping_tier).toEqual(before.meta.shipping_tier);
  expect(after.ebay_item_id).toBe(before.ebay_item_id);
  expect(after.manual_package || null).toEqual(before.manual_package || null);
  await expect(page.locator('#wt_' + SKU)).toContainText('2 lbs 4 oz');
  await expect(page.locator('#card_' + SKU + ' .lp-add-photos')).toBeVisible();
  await page.locator('#card_' + SKU + ' .lp-add-photos').evaluate(function (el) {
    el.scrollIntoView({ block: 'start' });
  });
  await shot(page, 'add-photos-and-row-after-reload-390x844');
  expect(ebayCalls).toEqual([]);

  const reloaded = page.locator('#card_' + SKU + ' .lp-thumb');
  await page.locator('#card_' + SKU + ' .lp-photostrip').scrollIntoViewIfNeeded();
  const mouseSaved = page.waitForResponse(function (res) {
    return res.url().indexOf('/api/listings/' + SKU) >= 0 && res.request().method() === 'PATCH';
  });
  await touchDrag(page, reloaded.nth(0), reloaded.nth(1), 320, 'mouse');
  const mousePatch = await mouseSaved;
  expect((await mousePatch.json()).photo_order[0]).toBe('test_photo_1');
  await page.reload({ waitUntil: 'domcontentloaded' });
  expect(await stems(page)).toEqual(ORDER);
  const finalRec = readListing();
  expect(finalRec.shipping_tier).toEqual(before.shipping_tier);
  expect(finalRec.weightPhotoIndex).toBe(6);
  expect(finalRec.ebay_item_id).toBe('9998801111');
  expect(ebayCalls).toEqual([]);
});

test('listing page Add Recent Photos appends in capture order and does not update eBay', async function ({ page }) {
  const ebayCalls = [];
  page.on('request', function (req) {
    const url = req.url();
    if (/send-to-ebay|photo-repair|repair-photos|\/api\/backup|api\.ebay\.com/i.test(url)) ebayCalls.push(req.method() + ' ' + url);
  });
  await page.goto('about:blank');
  const blue = path.join(DATA_DIR, 'add-blue.jpg');
  const yellow = path.join(DATA_DIR, 'add-yellow.jpg');
  fs.writeFileSync(blue, await jpegBytes(page, '#0000ff', ''));
  fs.writeFileSync(yellow, await jpegBytes(page, '#ffe600', ''));
  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#addrecent_' + SKU)).toBeVisible();
  const before = readListing();
  const nav = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  await page.locator('#addrecent_' + SKU).setInputFiles([blue, yellow]);
  await nav;
  const after = readListing();
  expect(after.outputPhotos.slice(0, 5)).toEqual(ORDER);
  expect(after.outputPhotos.length).toBe(7);
  const added = after.outputPhotos.slice(5);
  expect(added).not.toContain('photo_6');
  const first = await sampleColor(page, added[0]);
  const second = await sampleColor(page, added[1]);
  expect(first.b, 'first added photo should be the blue one').toBeGreaterThan(first.r + 40);
  expect(second.r, 'second added photo should be the yellow one').toBeGreaterThan(180);
  expect(second.g).toBeGreaterThan(160);
  expect(second.b).toBeLessThan(120);
  expect(after.weightPhotoIndex).toBe(before.weightPhotoIndex);
  expect(after.shipping_tier).toEqual(before.shipping_tier);
  expect(after.ebay_item_id).toBe(before.ebay_item_id);
  expect(fs.existsSync(path.join(itemDir(), 'photo_6.jpg'))).toBe(true);
  await page.locator('#card_' + SKU + ' .lp-add-photos').evaluate(function (el) {
    el.scrollIntoView({ block: 'start' });
  });
  await shot(page, 'add-recent-photos-appended-390x844');
  expect(ebayCalls).toEqual([]);
  fs.rmSync(blue, { force: true });
  fs.rmSync(yellow, { force: true });
});

test('voice Add Recent Photos keeps the order the files were given', async function ({ page }) {
  await page.goto('about:blank');
  const red = path.join(DATA_DIR, 'voice-red.jpg');
  const blue = path.join(DATA_DIR, 'voice-blue.jpg');
  fs.writeFileSync(red, await jpegBytes(page, '#e53935', '1'));
  fs.writeFileSync(blue, await jpegBytes(page, '#1e88e5', '2'));
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  await page.locator('#vPhotoInput').setInputFiles([red, blue]);
  await expect(page.locator('#vThumbs .v-thumb')).toHaveCount(2);
  await expect.poll(async function () {
    return page.locator('#vThumbs .v-thumb img').evaluateAll(function (imgs) {
      return imgs.length === 2 && imgs.every(function (img) { return img.naturalWidth > 0; });
    });
  }).toBe(true);
  const colors = await page.locator('#vThumbs .v-thumb img').evaluateAll(function (imgs) {
    return imgs.map(function (img) {
      var c = document.createElement('canvas');
      c.width = 8;
      c.height = 8;
      var g = c.getContext('2d');
      g.drawImage(img, 0, 0, 8, 8);
      var p = g.getImageData(1, 1, 1, 1).data;
      return { r: p[0], g: p[1], b: p[2] };
    });
  });
  expect(colors[0].r).toBeGreaterThan(colors[0].b + 40);
  expect(colors[1].b).toBeGreaterThan(colors[1].r + 40);
  fs.rmSync(red, { force: true });
  fs.rmSync(blue, { force: true });
});
