'use strict';
// Phone checks for the two processing gaps: Voice Intake blockers stay on
// screen at 390x844, and the classic New Item flow offers the same four
// eBay conditions as Voice Intake.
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

test.beforeEach(async function ({ page }) {
  const res = await page.request.post('/api/login', { data: { pin: process.env.XRT_ADMIN_PIN || '1111' } });
  expect(res.ok()).toBeTruthy();
});

test('voice intake shows blocking reasons with Create Listing', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  await expect(page.locator('#vBlockList')).toBeVisible();
  await expect(page.locator('#vBlockList')).toContainText('5 item photos');
  await expect(page.locator('#vBlockList')).toContainText('Weight');
  await expect(page.locator('#vBlockList')).toContainText('eBay condition');
  await inView(page, '#vBlockList');
  await inView(page, '#vSubmitBtn');
  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth);
  await shot(page, 'voice-blockers-390x844');

  await page.locator('#vPkgLb').fill('2');
  await expect(page.locator('#vBlockList')).toContainText('Box is too big');
  await expect(page.locator('#vBoxOkWrap')).toBeVisible();
  await inView(page, '#vBlockList');
  await inView(page, '#vSubmitBtn');
  await shot(page, 'voice-box-blocker-390x844');

  await page.locator('#vSubmitBtn').click();
  await expect(page.locator('#vTranscript')).toHaveClass(/v-missing/);
  await shot(page, 'voice-highlight-390x844');
});

test('classic New Item offers New, Open box, Used, and For parts', async function ({ page }) {
  await page.goto('/processor', { waitUntil: 'domcontentloaded' });
  await page.evaluate(function () { showScreen('gradeScreen'); });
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
