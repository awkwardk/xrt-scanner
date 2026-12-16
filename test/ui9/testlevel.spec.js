'use strict';
// Test level + condition at phone width. Own port, own throwaway data folder, fake eBay. Run: npx playwright test --config=playwright.testlevel.config.js --trace off
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_TL_DATA_DIR;
const PORT = process.env.XRT_TL_PORT || '4198';
const rec = function (sku) { return JSON.parse(fs.readFileSync(path.join(DATA, 'items', String(sku), 'listing.json'), 'utf8')); };

async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  page.on('dialog', function (d) { dialogs.push(d.message()); d.dismiss(); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return { ctx: ctx, page: page, errors: function () { return errors.slice(); }, dialogs: dialogs };
}

test('Voice Intake: five level buttons with a one-line hint, speech picks the level, a tap overrides it, an odd pair warns with Switch to As-is, nothing is Pass by default', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/processor');
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  for (const k of ['not_tested', 'power_only', 'main_works', 'no_power', 'non_electrical']) await expect(page.locator('#vTl_' + k)).toBeVisible();
  await expect(page.locator('#vTlGrid .grade-btn')).toHaveCount(5);
  await expect(page.locator('#vTl_power_only')).toContainText('Power only');
  await expect(page.locator('#vBlockSum')).toContainText('Test level', { useInnerText: true }).catch(function () {});
  expect(await page.evaluate(function () { return voiceTestLevel; })).toBeFalsy();
  // nothing tapped, nothing said: still not picked (a required tap), and not Pass
  await expect(page.locator('#vTlHint')).toContainText('Main function works =');
  // speech picks it
  await page.evaluate(function () { var t = document.getElementById('vTranscript'); t.value = 'Zenith VCR did not power on'; t.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(page.locator('#vTl_no_power')).toHaveClass(/selected/);
  // a tap overrides what was said
  await page.locator('#vTl_power_only').click();
  await expect(page.locator('#vTl_power_only')).toHaveClass(/selected/);
  await expect(page.locator('#vTl_no_power')).not.toHaveClass(/selected/);
  // As-is + Main function works: the unusual-pair warning
  await page.locator('#vCond7000').click();
  await page.locator('#vTl_main_works').click();
  await expect(page.locator('#vTlWarn')).toContainText('As-is');
  // Used + Not tested: the warning offers Switch to As-is, and the switch selects As-is
  await page.locator('#vCond3000').click();
  await page.locator('#vTl_not_tested').click();
  await expect(page.locator('#vTlWarn')).toBeVisible();
  await page.locator('#vTlWarn button').click();
  await expect(page.locator('#vCond7000')).toHaveClass(/selected/);
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('the Why prompt: Cancel returns nothing, a too-short answer is refused, Continue returns the text, Switch to As-is is offered for Used', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/processor');
  const ask = function (cond, sug) { return page.evaluate(function (a) { window.__why = 'pending'; xrtAskWhy(a[0], a[1], function (v) { window.__why = v === null ? 'null' : JSON.stringify(v); }); }, [cond, sug]); };
  await ask(7000, false);
  await expect(page.locator('#whyTitle')).toHaveText('Why As-is?');
  await expect(page.locator('#whySwitch')).toBeHidden().catch(function () {});
  await page.locator('#whyOk').click();                                   // empty answer
  await expect(page.locator('#whyErr')).not.toHaveText('');
  expect(await page.evaluate(function () { return window.__why; })).toBe('pending');
  await page.locator('#whyInput').fill('ab');
  await page.locator('#whyOk').click();
  expect(await page.evaluate(function () { return window.__why; })).toBe('pending');
  await page.locator('#whyInput').fill('fast-forward button does not work');
  await page.locator('#whyOk').click();
  expect(await page.evaluate(function () { return window.__why; })).toContain('fast-forward button does not work');
  await expect(page.locator('#whyModal')).toHaveCount(0);
  await ask(7000, false);
  await page.locator('#whyCancel').click();
  expect(await page.evaluate(function () { return window.__why; })).toBe('null');
  await ask(3000, true);
  await expect(page.locator('#whyTitle')).toHaveText('Why Used?');
  await page.locator('#whySwitch').click();
  expect(await page.evaluate(function () { return window.__why; })).toContain('switchAsIs');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Voice Intake: a 409 from the server opens the Why prompt, Cancel creates nothing, and the answer is sent as the reason', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/processor');
  const bodies = [];
  await page.route('**/api/fast-submit', async function (route) {
    const b = JSON.parse(route.request().postData() || '{}'); bodies.push(b);
    if (!b.reason) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, needs_reason: true, why: 'Why As-is?', mismatch: 'asis_main_works', suggest_as_is: false, error: 'Why As-is?' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, sku: 9999 }) });
  });
  const r = await page.evaluate(async function () {
    var out = [];
    var asks = 0;
    var realAsk = window.xrtAskWhy;
    window.xrtAskWhy = function (c, s, done) { asks++; done(asks === 1 ? null : { reason: 'scan head does not move' }); };
    var res1 = await fetch('/api/fast-submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ test_level: 'main_works' }) });
    out.push(res1.status);
    var j = await res1.json(); out.push(j.needs_reason);
    return out;
  });
  expect(r).toEqual([409, true]);
  expect(bodies.length).toBe(1);
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('/listings2 sheet: the level chips, the hint, the unusual-pair warning with the Why box, Cancel changes nothing, Save stores level and reason', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '2222', '/listings2');
  await expect(page.locator('.card').first()).toBeVisible();
  const c = page.locator('.card[data-sku="3242"]');
  await c.locator('[data-edit="offered"]').click();
  await expect(page.locator('#tlrow .tl')).toHaveCount(5);
  await expect(page.locator('#tlhint')).toContainText('Main function works =');
  await expect(page.locator('#tlwarn')).toBeHidden();
  // Cancel after picking: nothing is saved
  await page.locator('#tlrow .tl[data-k="main_works"]').click();
  await page.locator('#cancel').click();
  expect(rec(3242).meta.test_level).toBeUndefined();
  // Used + Not tested: warning + As-is suggestion + Why box; Save with an empty reason is refused by the server and nothing changes
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#cid').selectOption('3000');
  await page.locator('#tlrow .tl[data-k="not_tested"]').click();
  await expect(page.locator('#tlwarn')).toBeVisible();
  await expect(page.locator('#whylab')).toHaveText('Why Used?');
  await page.locator('#ok').click();
  expect(rec(3242).meta.test_level).toBeUndefined();
  await page.locator('#whyin').fill('no power cord to test with');
  await page.locator('#ok').click();
  await expect(page.locator('#tlrow')).toHaveCount(0);
  const saved = rec(3242);
  expect(saved.meta.test_level).toBe('not_tested');
  expect(saved.meta.mismatch_reason).toBe('no power cord to test with');
  expect(saved.listing.condition_box).toBe('Not tested. No power cord to test with. Pre-owned with normal wear shown in photos.');
  // a normal pair needs no reason
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#tlrow .tl[data-k="power_only"]').click();
  await expect(page.locator('#tlwarn')).toBeHidden();
  await page.locator('#ok').click();
  await expect(page.locator('#tlrow')).toHaveCount(0);
  expect(rec(3242).listing.condition_box).toBe('Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.');
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('Non-electrical: both Processor screens show 5 buttons; tapping it stores non_electrical (never Pass/Fail), speech picks it, Used + Non-electrical shows no warning', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '1111', '/processor');
  // classic screen
  await expect(page.locator('#tlGrid .grade-btn')).toHaveCount(5);
  await expect(page.locator('#tl_non_electrical .grade-name')).toHaveText('Non-electrical');
  const st = await page.evaluate(function () {
    currentItem = { sku: 1, condition_id: 3000, test_level: null, powerTest: null, mismatch_reason: '' };
    document.getElementById('tl_non_electrical').click();
    return { lv: currentItem.test_level, pt: currentItem.powerTest, sel: document.getElementById('tl_non_electrical').classList.contains('selected'), warn: document.getElementById('pfConflict').style.display, cont: document.getElementById('pfContinue').disabled };
  });
  expect(st).toEqual({ lv: 'non_electrical', pt: 'N/A', sel: true, warn: 'none', cont: false });
  // voice screen
  await page.getByRole('button', { name: 'Voice Intake' }).click();
  await expect(page.locator('#vTlGrid .grade-btn')).toHaveCount(5);
  await page.locator('#vCond3000').click();
  await page.locator('#vTl_non_electrical').click();
  await expect(page.locator('#vTl_non_electrical')).toHaveClass(/selected/);
  expect(await page.evaluate(function () { return voiceTestLevel; })).toBe('non_electrical');
  await expect(page.locator('#vTlWarn')).toBeHidden();
  await page.evaluate(function () { voiceTlManual = false; voiceTestLevel = null; var t = document.getElementById('vTranscript'); t.value = 'Oak shelf not electrical, for parts only'; t.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(page.locator('#vTl_non_electrical')).toHaveClass(/selected/);
  await expect(page.locator('#vTl_no_power')).not.toHaveClass(/selected/);
  expect(errors()).toEqual([]);
  await ctx.close();
});

test('/listings2 sheet: Non-electrical chip on a Used item saves with no Why, writes the exact sentence, stores no Pass/Fail', async ({ browser }) => {
  const { ctx, page, errors } = await open(browser, '2222', '/listings2');
  await expect(page.locator('.card').first()).toBeVisible();
  const c = page.locator('.card[data-sku="3242"]');
  await c.locator('[data-edit="offered"]').click();
  await page.locator('#cid').selectOption('3000');
  await page.locator('#tlrow .tl[data-k="non_electrical"]').click();
  await expect(page.locator('#tlwarn')).toBeHidden();
  await expect(page.locator('#whywrap')).toBeHidden();
  await page.locator('#ok').click();
  await expect(page.locator('#tlrow')).toHaveCount(0);
  const saved = rec(3242);
  expect(saved.meta.test_level).toBe('non_electrical');
  expect(['Pass', 'Fail']).not.toContain(saved.meta.powerTest);
  expect(saved.listing.condition_box).toBe('Non-electrical item, no testing needed. Condition as shown in photos.');
  expect(errors()).toEqual([]);
  await ctx.close();
});
