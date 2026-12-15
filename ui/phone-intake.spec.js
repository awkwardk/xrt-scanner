'use strict';
// Phone checks for the processing screens: Voice Intake blockers stay on
// screen at 390x844 without covering the condition, weight, and box fields,
// and the classic New Item flow offers the same four eBay conditions.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const SHOTS = process.env.XRT_UI_SHOTS || '/opt/cursor/artifacts/phone-ui';

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function inView(page, selector) {
  const box = await page.locator(selector).boundingBox();
  expect(box, selector + ' should be on screen').toBeTruthy();
  expect(box.y, selector + ' starts on screen').toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, selector + ' ends on screen').toBeLessThanOrEqual(844);
  return box;
}

async function aboveBar(page, selector) {
  const box = await page.locator(selector).boundingBox();
  const bar = await page.locator('#vSticky').boundingBox();
  expect(box, selector + ' should be on screen').toBeTruthy();
  expect(bar, 'blockers bar').toBeTruthy();
  expect(box.y, selector + ' starts on screen').toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, selector + ' stays above the blockers bar').toBeLessThanOrEqual(bar.y + 1);
  expect(box.x + box.width, selector + ' stays inside the phone').toBeLessThanOrEqual(390 + 1);
  return box;
}

test.beforeEach(async function ({ page }) {
  const res = await page.request.post('/api/login', { data: { pin: process.env.XRT_ADMIN_PIN || '1111' } });
  expect(res.ok()).toBeTruthy();
});

test('voice intake shows blocking reasons with Create Listing', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  await expect(page.locator('#vBlockSum')).toBeVisible();
  await expect(page.locator('#vBlockSum')).toHaveText('5 things missing');   // changed on purpose: Test level is a required one-tap now
  await expect(page.locator('.v-block-rows')).toBeHidden();
  await inView(page, '#vBlockList');
  await inView(page, '#vSubmitBtn');
  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth);
  await shot(page, 'voice-blockers-390x844');

  await page.locator('#vBlockSum').click();
  await expect(page.locator('.v-block-rows')).toBeVisible();
  const labels = await page.locator('#vBlockList .v-block').allTextContents();
  expect(labels.map(function (text) { return text.trim(); })).toEqual([
    '5 item photos (has 0)',
    'eBay condition',
    'Test level',
    'Weight',
    'Description'
  ]);
  await page.locator('#vBlockSum').click();
  await expect(page.locator('.v-block-rows')).toBeHidden();

  await page.evaluate(function () {
    var scroller = document.querySelector('#voiceScreen .scroll-content');
    var el = document.getElementById('vCondGrid');
    var sr = scroller.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    scroller.scrollTop += er.top - sr.top - 8;
  });
  await aboveBar(page, '#vCond1000');
  await aboveBar(page, '#vCond1500');
  await aboveBar(page, '#vCond3000');
  await aboveBar(page, '#vCond7000');
  await aboveBar(page, '#vPkgLb');
  await aboveBar(page, '#vPkgOz');
  await aboveBar(page, '#vPkgL');
  await aboveBar(page, '#vPkgW');
  await aboveBar(page, '#vPkgH');
  await shot(page, 'voice-fields-390x844');

  await page.locator('#vCond1500').click();
  await expect(page.locator('#vCond1500')).toHaveClass(/selected/);
  await expect(page.locator('#vBlockSum')).toHaveText('4 things missing');
  await page.locator('#vTl_not_tested').click();
  await expect(page.locator('#vTl_not_tested')).toHaveClass(/selected/);
  await expect(page.locator('#vBlockSum')).toHaveText('3 things missing');

  await page.locator('#vPkgLb').fill('2');
  await expect(page.locator('#vBlockSum')).toHaveText('3 things missing');
  await page.locator('#vBlockSum').click();
  await expect(page.locator('#vBlockList')).toContainText('Box is too big');
  const afterWeight = await page.locator('#vBlockList .v-block').allTextContents();
  expect(afterWeight.map(function (text) { return text.trim(); })).toEqual([
    '5 item photos (has 0)',
    'Box is too big',
    'Description'
  ]);
  await expect(page.locator('#vBoxOkWrap')).toBeVisible();
  await inView(page, '#vBlockList');
  await inView(page, '#vSubmitBtn');
  await shot(page, 'voice-box-blocker-390x844');

  await page.locator('#vBlockList .v-block', { hasText: 'Box is too big' }).click();
  await expect(page.locator('#vPkgL')).toHaveClass(/v-missing/);
  await aboveBar(page, '#vPkgL');
  await shot(page, 'voice-highlight-390x844');

  await page.locator('#vSubmitBtn').click();
  await expect(page.locator('#vCamOpenBtn')).toHaveClass(/v-missing/);
  await aboveBar(page, '#vCamOpenBtn');
  await expect(page.locator('#vTranscript')).not.toHaveClass(/v-missing/);
  await shot(page, 'voice-first-gap-390x844');
});

test('classic New Item offers New, Open box, Used, and For parts / As-is', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.evaluate(function () { showScreen('gradeScreen'); });
  await expect(page.locator('#gradeScreen .topbar-brand')).toHaveText('Condition');
  await expect(page.locator('#ebay1000')).toContainText('1000');
  await expect(page.locator('#ebay1500')).toContainText('Open box');
  await expect(page.locator('#ebay1500')).toContainText('1500');
  await expect(page.locator('#ebay3000')).toContainText('3000');
  await expect(page.locator('#ebay7000')).toContainText('For parts / As-is');
  await expect(page.locator('#ebay7000')).toContainText('Not working or sold as-is. No returns. (7000)');
  await expect(page.locator('#gradeScreen .section-sub')).toContainText('For parts / As-is has no returns.');
  await expect(page.locator('#gradeC')).toHaveCount(0);
  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth);
  await shot(page, 'classic-conditions-390x844');
  await page.locator('#ebay1500').click();
  await expect(page.locator('#ebay1500')).toHaveClass(/selected/);
  const chosen = await page.evaluate(function () {
    return { id: currentItem.condition_id, grade: currentItem.grade, label: currentItem.condition_label };
  });
  expect(chosen).toEqual({ id: 1500, grade: 'A', label: 'Open box (1500)' });
  await shot(page, 'classic-open-box-390x844');
  await page.locator('#ebay7000').click();
  await expect(page.locator('#ebay7000')).toHaveClass(/selected/);
  const parts = await page.evaluate(function () {
    return { id: currentItem.condition_id, grade: currentItem.grade, label: currentItem.condition_label };
  });
  expect(parts).toEqual({ id: 7000, grade: 'D', label: 'For parts / As-is (7000)' });
});

async function touchDrag(page, from, to, holdMs, afterMoveMs) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  expect(a, 'drag source').toBeTruthy();
  expect(b, 'drag target').toBeTruthy();
  await page.evaluate(async function (args) {
    var startEl = document.elementFromPoint(args.x1, args.y1);
    var thumb = startEl && startEl.closest ? startEl.closest('.v-thumb') : null;
    if (!thumb) throw new Error('no thumb at ' + args.x1 + ',' + args.y1);
    function ev(type, x, y) {
      thumb.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 7,
        pointerType: 'touch',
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
    if (args.afterMoveMs) await new Promise(function (r) { setTimeout(r, args.afterMoveMs); });
    ev('pointerup', args.x2, args.y2);
  }, {
    x1: a.x + 14,
    y1: a.y + Math.min(a.height * 0.62, a.height - 18),
    x2: b.x + 14,
    y2: b.y + Math.min(b.height * 0.62, b.height - 8),
    holdMs: holdMs || 0,
    afterMoveMs: afterMoveMs || 0
  });
}

function moved(arr, from, to) {
  const next = arr.slice();
  const it = next.splice(from, 1)[0];
  next.splice(to, 0, it);
  return next;
}

async function seedVoicePhotos(page, count) {
  return page.evaluate(function (n) {
    function jpeg(label, color) {
      var c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      var g = c.getContext('2d');
      g.fillStyle = color;
      g.fillRect(0, 0, 64, 64);
      g.fillStyle = '#111111';
      g.font = 'bold 28px sans-serif';
      g.fillText(String(label), 22, 42);
      return c.toDataURL('image/jpeg', 0.85).split(',')[1];
    }
    var colors = ['#e53935', '#1e88e5', '#43a047', '#fb8c00', '#8e24aa', '#00897b'];
    voicePhotos = [];
    for (var i = 0; i < n; i++) voicePhotos.push(jpeg(i + 1, colors[i]));
    renderVoiceThumbs();
    return voicePhotos.slice();
  }, count);
}

test('voice intake touch-drag reorders photos and that order is submitted', async function ({ page }) {
  let submitted = null;
  await page.route('**/api/fast-submit', async function (route) {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, sku: 5150, photos_saved: (submitted.photos || []).length })
    });
  });
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  const original = await seedVoicePhotos(page, 6);
  const main = page.locator('#vThumbs .v-thumb');
  await expect(main).toHaveCount(6);
  await touchDrag(page, main.nth(0), main.nth(2), 0, 350);
  const afterSlide = await page.evaluate(function () { return voicePhotos.slice(); });
  expect(afterSlide).toEqual(original);

  await touchDrag(page, main.nth(0), main.nth(5), 320, 30);
  const dragged = moved(original, 0, 5);
  await expect.poll(async function () {
    return page.evaluate(function () { return voicePhotos.slice(); });
  }).toEqual(dragged);
  const nums = await page.locator('#vThumbs .v-thumb-num').allTextContents();
  expect(nums).toEqual(['1', '2', '3', '4', '5', '6']);
  await page.locator('#vThumbs').scrollIntoViewIfNeeded();
  await shot(page, 'voice-photo-row-390x844');

  await page.evaluate(function () {
    document.getElementById('vCamOverlay').style.display = 'flex';
    renderVoiceCamThumbs();
  });
  const cam = page.locator('#vCamThumbs .v-thumb');
  await expect(cam).toHaveCount(6);
  await touchDrag(page, cam.nth(0), cam.nth(2), 320, 30);
  const twice = moved(dragged, 0, 2);
  await expect.poll(async function () {
    return page.evaluate(function () { return voicePhotos.slice(); });
  }).toEqual(twice);
  await page.evaluate(function () { closeVoiceCamera(); });

  await page.locator('#vTranscript').fill('Dell monitor with a stand');
  await page.locator('#vCond3000').click();
  await page.locator('#vTl_power_only').click();
  await page.locator('#vPkgLb').fill('2');
  await page.locator('#vPkgL').fill('8');
  await page.locator('#vPkgW').fill('6');
  await page.locator('#vPkgH').fill('4');
  await page.locator('#vSubmitBtn').click();
  await expect.poll(function () { return submitted && submitted.photos; }).toEqual(twice);
  expect(submitted.photos[0]).toBe(twice[0]);
  expect(submitted.photos[submitted.photos.length - 1]).toBe(twice[twice.length - 1]);
  expect(submitted.photos).not.toEqual(original);
  expect(submitted.condition_id).toBe(3000);
});

test('voice intake photo delete undo restores the draft and a delete without undo stays gone', async function ({ page }) {
  const hits = [];
  page.on('request', function (req) { hits.push(req.method() + ' ' + req.url()); });
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  const original = await seedVoicePhotos(page, 3);
  hits.length = 0;
  const deletes = page.locator('#vThumbs .v-thumb-del');
  await expect(deletes).toHaveCount(3);
  const delBox = await deletes.nth(1).boundingBox();
  expect(delBox.width).toBeGreaterThanOrEqual(36);
  expect(delBox.height).toBeGreaterThanOrEqual(36);
  await deletes.nth(1).tap();
  await expect(page.locator('#vThumbs .v-thumb')).toHaveCount(2);
  await expect(page.locator('#vUndoBar')).toHaveClass(/show/);
  await expect(page.locator('#vUndoBar')).toContainText('Photo deleted');
  await shot(page, 'voice-photo-undo-390x844');
  await page.locator('#vUndoBar button', { hasText: 'Undo delete' }).tap();
  await expect(page.locator('#vUndoBar')).not.toHaveClass(/show/);
  const restored = await page.evaluate(function () { return voicePhotos.slice(); });
  expect(restored).toEqual(original);

  await page.locator('#vThumbs .v-thumb-del').nth(0).tap();
  await expect(page.locator('#vThumbs .v-thumb')).toHaveCount(2);
  await expect(page.locator('#vUndoBar')).toHaveClass(/show/);
  await expect(page.locator('#vUndoBar')).not.toHaveClass(/show/, { timeout: 5000 });
  const kept = await page.evaluate(function () { return voicePhotos.slice(); });
  expect(kept).toEqual(original.slice(1));
  expect(hits.filter(function (line) { return /\/api\/backup|archive/i.test(line); })).toEqual([]);
  expect(hits.filter(function (line) { return line.indexOf('POST') === 0; })).toEqual([]);
});

test('voice intake 7000 button says For parts / As-is', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  await page.evaluate(function () {
    var scroller = document.querySelector('#voiceScreen .scroll-content');
    var el = document.getElementById('vCondGrid');
    var sr = scroller.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    scroller.scrollTop += er.top - sr.top - 8;
  });
  await expect(page.locator('#vCond7000')).toContainText('For parts / As-is');
  await expect(page.locator('#vCond7000')).toContainText('Not working or sold as-is. No returns. (7000)');
  await expect(page.locator('#vCond1000')).toContainText('New');
  await expect(page.locator('#vCond1500')).toContainText('Open box');
  await expect(page.locator('#vCond3000')).toContainText('Used');
  await aboveBar(page, '#vCond7000');
  await shot(page, 'voice-conditions-390x844');
  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#condbadge_4243')).toHaveText('For parts');
  await expect(page.locator('#condsel_4243 option[value="7000"]')).toHaveText('For parts or not working (7000)');
});
