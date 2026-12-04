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
  await expect(page.locator('#vBlockSum')).toHaveText('4 things missing');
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

test('classic New Item offers New, Open box, Used, and For parts', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.evaluate(function () { showScreen('gradeScreen'); });
  await expect(page.locator('#gradeScreen .topbar-brand')).toHaveText('Condition');
  await expect(page.locator('#ebay1000')).toContainText('1000');
  await expect(page.locator('#ebay1500')).toContainText('Open box');
  await expect(page.locator('#ebay1500')).toContainText('1500');
  await expect(page.locator('#ebay3000')).toContainText('3000');
  await expect(page.locator('#ebay7000')).toContainText('7000');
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
});
