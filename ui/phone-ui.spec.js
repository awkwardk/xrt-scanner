'use strict';
/**
 * Phone-screen checks. The list of buttons lives in phone-controls.json.
 * Add one object there for a new control; this file should not need a new test.
 *
 * The server is started by playwright.config.js with a temp DATA_DIR, the test
 * PINs (XRT_ADMIN_PIN / XRT_STAFF_PIN), and no eBay or model keys. ui/block-external.js
 * refuses any outbound HTTPS from that server.
 *
 * Missing listing photos: Check listing photos, Open the photo page, and
 * Put photos back on eBay are the photo-buttons fix now on main. They are not
 * marked knownFailure. Set knownFailure on a control only when that control is
 * already broken on main and a named fix is in progress (the runner calls test.fail).
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const manifest = require('./phone-controls.json');

const SHOTS = process.env.XRT_UI_SHOTS || '/opt/cursor/artifacts/phone-ui';

function pin(value) {
  return String(value == null ? '' : value).replace(/\$\{XRT_ADMIN_PIN\}/g, process.env.XRT_ADMIN_PIN || '1111');
}
function watch(page) {
  const errors = [];
  page.on('pageerror', function (err) { errors.push('pageerror: ' + err.message); });
  page.on('console', function (msg) {
    if (msg.type() !== 'error') return;
    const loc = (msg.location() && msg.location().url) || '';
    const text = msg.text() || '';
    if (/favicon\.ico/i.test(text) || /favicon\.ico/i.test(loc)) return;
    errors.push(text + (loc ? ' @ ' + loc : ''));
  });
  return function () { return errors.slice(); };
}
async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}
async function login(page) {
  const res = await page.request.post('/api/login', { data: { pin: process.env.XRT_ADMIN_PIN || '1111' } });
  expect(res.ok(), 'test admin PIN should sign in').toBeTruthy();
}
async function prepare(page, control) {
  const prep = control.prepare || {};
  const routes = prep.routes || (prep.route ? [prep.route] : []);
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    const method = String(route.method || 'GET').toUpperCase();
    await page.route(route.url, async function (rt) {
      if (rt.request().method() !== method) { await rt.continue(); return; }
      await rt.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(route.json || {}) });
    });
  }
}
async function applyResult(page, el, result) {
  result = result || {};
  const click = async function () {
    await el.scrollIntoViewIfNeeded();
    await el.click({ noWaitAfter: true, timeout: 8000 });
  };
  if (result.kind === 'dialog') {
    let message = '';
    page.once('dialog', async function (dialog) {
      message = dialog.message();
      await dialog.dismiss();
    });
    await click();
    expect(message).toContain(result.contains);
    return null;
  }
  if (result.kind === 'download') {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      click()
    ]);
    expect(download.suggestedFilename()).toContain(result.filename || '');
    return null;
  }
  let response = null;
  if (result.kind === 'count') {
    const before = await page.locator(result.selector).count();
    await click();
    await expect.poll(async function () {
      return page.locator(result.selector).count();
    }, { timeout: 2000, message: 'tapping the control did not change ' + result.selector }).toBe(before + result.delta);
    return null;
  }
  if (result.request) {
    const method = result.request.method || 'GET';
    const waited = Promise.all([
      page.waitForResponse(function (r) {
        return r.url().indexOf(result.request.url) >= 0 && r.request().method() === method;
      }),
      click()
    ]);
    const pair = await waited;
    response = pair[0];
    expect(response.status(), result.request.url).toBeLessThan(500);
  } else if (result.kind === 'navigation') {
    await Promise.all([
      page.waitForURL(function (url) { return String(url).indexOf(result.url) >= 0; }, { waitUntil: 'domcontentloaded' }),
      click()
    ]);
  } else {
    await click();
  }
  if (result.kind === 'text') {
    await expect(page.locator(result.selector).first()).toContainText(result.contains);
  } else if (result.kind === 'visible') {
    await expect(page.locator(result.selector).first()).toBeVisible();
  } else if (result.kind === 'navigation' && result.text) {
    await expect(page.locator('body')).toContainText(result.text);
  }
  if (result.json && response) {
    const body = await response.json();
    Object.keys(result.json).forEach(function (key) {
      expect(body[key]).toEqual(result.json[key]);
    });
  }
  return response;
}
async function tap(page, control, step) {
  if (step.check) await page.locator(step.check).check();
  if (step.fill) {
    for (let i = 0; i < step.fill.length; i++) {
      await page.locator(step.fill[i].selector).fill(pin(step.fill[i].value));
    }
  }
  const el = page.locator(step.selector).first();
  await expect(el, control.name + ' should be on screen').toBeVisible();
  const href = await el.getAttribute('href');
  if (href != null && (href.trim() === '#' || href.trim() === '')) {
    throw new Error(control.id + ' is a dead link (href="' + href + '")');
  }
  await applyResult(page, el, step.result);
}

test.beforeEach(async function ({ page }) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await login(page);
});

test('manifest lists every phone control', async function () {
  expect(manifest.viewport).toEqual({ width: 390, height: 844 });
  expect(manifest.pages.length).toBeGreaterThan(0);
  const ids = {};
  manifest.controls.forEach(function (control) {
    expect(control.id, 'control id').toBeTruthy();
    expect(ids[control.id], 'duplicate id ' + control.id).toBeFalsy();
    ids[control.id] = true;
    expect(control.page).toBeTruthy();
    expect(control.name).toBeTruthy();
    const steps = control.steps || [{ selector: control.selector, result: control.result, fill: control.fill }];
    expect(steps.length).toBeGreaterThan(0);
    steps.forEach(function (step) {
      if (!step.reload) expect(step.selector, control.id).toBeTruthy();
      expect(step.result && step.result.kind, control.id).toBeTruthy();
    });
  });
});

for (let i = 0; i < manifest.pages.length; i++) {
  const entry = manifest.pages[i];
  test('page ' + entry.name + ' renders and has no dead links', async function ({ page }) {
    const errors = watch(page);
    await page.goto(entry.path, { waitUntil: 'domcontentloaded' });
    for (let t = 0; t < entry.text.length; t++) {
      await expect(page.locator('body')).toContainText(entry.text[t]);
    }
    await page.evaluate(function () { window.scrollTo(0, 0); });
    const wide = await page.evaluate(function () {
      var doc = document.documentElement;
      var body = document.body;
      return {
        scrollWidth: Math.max(doc.scrollWidth, body ? body.scrollWidth : 0),
        clientWidth: doc.clientWidth
      };
    });
    expect(wide.scrollWidth, entry.name + ' scrolls sideways (' + wide.scrollWidth + 'px > ' + wide.clientWidth + 'px)').toBeLessThanOrEqual(wide.clientWidth);
    const slug = entry.path.replace(/^\//, '').replace(/[^\w]+/g, '-') || 'home';
    await shot(page, 'page-' + slug);
    if (entry.path === '/settings') {
      await page.locator('h2', { hasText: 'Missing listing photos' }).scrollIntoViewIfNeeded();
      await shot(page, 'page-settings-missing-photos');
    }
    const links = await page.locator('a[href]').evaluateAll(function (els) {
      return els.map(function (a) {
        return { href: a.getAttribute('href') || '', text: (a.textContent || '').trim().slice(0, 80) };
      });
    });
    const dead = links.filter(function (a) {
      const href = a.href.trim();
      return href === '' || href === '#' || href === '#!' || /^javascript:/i.test(href);
    });
    expect(dead, 'dead links on ' + entry.path).toEqual([]);
    const seen = {};
    for (let n = 0; n < links.length; n++) {
      const raw = links[n].href.trim();
      if (/^(https?:|mailto:|tel:)/i.test(raw)) continue;
      const pathOnly = raw.split('#')[0];
      if (!pathOnly || seen[pathOnly]) continue;
      seen[pathOnly] = links[n].text;
    }
    const paths = Object.keys(seen);
    for (let p = 0; p < paths.length; p++) {
      const href = paths[p];
      let status = 0;
      try {
        const res = await page.request.get(href, { maxRedirects: 0, timeout: 15000 });
        status = res.status();
      } catch (err) {
        const msg = String(err && err.message || err);
        if (/redirect/i.test(msg)) status = 302;
        else throw new Error(href + ' (' + seen[href] + ') ' + msg);
      }
      const alive = status < 400 || status === 401 || status === 403;
      expect(alive, href + ' (' + seen[href] + ') returned ' + status).toBeTruthy();
    }
    expect(errors(), 'console errors on ' + entry.path).toEqual([]);
  });
}

for (let c = 0; c < manifest.controls.length; c++) {
  const control = manifest.controls[c];
  test(control.id + ': ' + control.name, async function ({ page }) {
    if (control.knownFailure) test.fail(true, control.knownFailure);
    const errors = watch(page);
    // a bulk action asks "This will change N live eBay listings" first: the test says Yes and checks the first line
    const confirms = [];
    if (control.acceptConfirm) page.on('dialog', async function (dialog) { confirms.push(dialog.message()); await dialog.accept(); });
    await prepare(page, control);
    await page.goto(control.page, { waitUntil: 'domcontentloaded' });
    if (control.section) {
      await expect(page.locator('body')).toContainText(control.section);
    }
    const steps = control.steps || [{ selector: control.selector, result: control.result, fill: control.fill }];
    for (let s = 0; s < steps.length; s++) {
      const step = steps[s];
      if (step.reload) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        if (step.result.equals != null) await expect(page.locator(step.result.selector)).toHaveCount(step.result.equals);
        if (step.result.absent) await expect(page.locator('body')).not.toContainText(step.result.absent);
        if (step.result.contains) await expect(page.locator('body')).toContainText(step.result.contains);
        continue;
      }
      await tap(page, control, step);
    }
    if (control.acceptConfirm) { expect(confirms.length, control.name + ' asks before sending').toBeGreaterThan(0); expect(confirms[0].indexOf(control.acceptConfirm), control.name + ' confirm starts with the count').toBe(0); }
    if (control.shotScroll) await page.locator('h2', { hasText: control.shotScroll }).scrollIntoViewIfNeeded();
    if (control.shot) await shot(page, control.shot);
    expect(errors(), 'console errors after ' + control.name).toEqual([]);
  });
}

test('listings header buttons sit inside the phone width', async function ({ page }) {
  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  const width = page.viewportSize().width;
  const labels = ['Pricing rules', 'Fix sealed listings', 'Answer key', 'Refresh', 'Clear page'];
  for (let i = 0; i < labels.length; i++) {
    const el = page.locator('.actions').getByText(labels[i], { exact: true });
    await expect(el, labels[i]).toBeVisible();
    await el.evaluate(function (node) { node.scrollIntoView({ block: 'center', inline: 'nearest' }); });
    const box = await el.boundingBox();
    expect(box, labels[i]).toBeTruthy();
    expect(box.x, labels[i] + ' starts off the left edge').toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width, labels[i] + ' runs past ' + width + 'px').toBeLessThanOrEqual(width + 1);
    const scrollX = await page.evaluate(function () { return window.scrollX || document.documentElement.scrollLeft || 0; });
    expect(scrollX, labels[i] + ' needs a sideways scroll').toBe(0);
  }
});

test('listing cards show Used and For parts instead of Grade B', async function ({ page }) {
  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#condbadge_4242')).toHaveText('Used');
  await expect(page.locator('#condbadge_4243')).toHaveText('For parts');
  await expect(page.locator('#condlabel_4242')).toContainText('Used');
  await expect(page.locator('#condlabel_4243')).toContainText('For parts');
  await expect(page.locator('body')).not.toContainText('Grade B');
  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth);
  await page.locator('#card_4242').scrollIntoViewIfNeeded();
  await shot(page, 'listing-card-used-390x844');
  await page.locator('#card_4242').screenshot({ path: path.join(SHOTS, 'listing-card-used.png') });
  await page.locator('#card_4243').scrollIntoViewIfNeeded();
  await shot(page, 'listing-card-for-parts-390x844');
  await page.locator('#card_4243').screenshot({ path: path.join(SHOTS, 'listing-card-for-parts.png') });

  const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  await page.locator('#condsel_4243').selectOption('3000');
  await expect(page.locator('#condbadge_4243')).toHaveText('Used');
  await reloaded;
  await expect(page.locator('#condbadge_4243')).toHaveText('Used');
  await expect(page.locator('#condlabel_4243')).toContainText('Used');
  await expect(page.locator('#c_4243')).toHaveValue('Saved for-parts notes.');
  await expect(page.locator('body')).not.toContainText('Grade B');
});

test('audit check is visible and listing shows progress', async function ({ page }) {
  test.setTimeout(45000);
  const shots = process.env.XRT_UI_SHOTS || '/opt/cursor/artifacts/phone-ui';
  const artifacts = '/opt/cursor/artifacts';
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(artifacts, { recursive: true });
  const dialogs = [];
  page.on('dialog', async function (dialog) {
    dialogs.push(dialog.type() + ':' + dialog.message());
    await dialog.accept();
  });
  let mode = 'single';
  let releaseSingle;
  const singleHold = new Promise(function (resolve) { releaseSingle = resolve; });
  let releaseBatch;
  const batchHold = new Promise(function (resolve) { releaseBatch = resolve; });
  await page.route('**/api/send-to-ebay', async function (route) {
    const body = route.request().postDataJSON() || {};
    if (body.usageCheck) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      return;
    }
    if (mode === 'single') {
      await singleHold;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, item_id: '9001', listing_url: 'https://www.ebay.com/itm/9001' })
      });
      return;
    }
    if (mode === 'batch-hold') {
      await batchHold;
      mode = 'batch-go';
    }
    if (body.sku === 4243) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'eBay did not accept this listing.' })
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, item_id: '9002', listing_url: 'https://www.ebay.com/itm/9002' })
    });
  });

  await page.goto('/api/listings', { waitUntil: 'domcontentloaded' });
  // Fixture cards have no photos or weight, so the page blocks listing. Kendall's
  // real cards are past that gate. Drop it here so the test can show listing progress.
  await page.evaluate(function () {
    ['4242', '4243', '3178'].forEach(function (sku) {
      var hold = document.getElementById('listhold_' + sku);
      if (hold) hold.removeAttribute('data-list-block');
    });
  });
  const audit = page.locator('#audit_3178');
  await audit.scrollIntoViewIfNeeded();
  await expect(audit).toContainText('AUDIT FAIL');
  await expect(audit).toContainText('I checked this');
  await expect(audit).toHaveAttribute('data-needs-ack', '1');
  await page.screenshot({ path: path.join(shots, 'audit-fail-before.png') });
  await page.screenshot({ path: path.join(artifacts, 'audit-fail-before.png') });
  await audit.screenshot({ path: path.join(artifacts, 'audit-fail-before-card.png') });

  const listBtn = page.locator('#ebaybtn_4242');
  await listBtn.scrollIntoViewIfNeeded();
  await listBtn.click();
  await expect(listBtn).toBeDisabled();
  await expect(listBtn).toContainText('Listing');
  await expect(listBtn.locator('.xrt-spin')).toBeVisible();
  const singleState = page.locator('#liststate_4242');
  await expect(singleState).toBeVisible();
  await expect(singleState).toHaveAttribute('data-state', 'listing');
  await expect(singleState).toContainText('Listing');
  await page.screenshot({ path: path.join(artifacts, 'listing-single-progress.png') });
  await page.screenshot({ path: path.join(shots, 'listing-single-progress.png') });
  releaseSingle();
  await expect(page.locator('#ebaybtn_4242')).toContainText('Listed');
  await expect(singleState).toBeHidden();

  await page.locator('.bulkSel[value="4243"]').check();
  await page.locator('.bulkSel[value="3178"]').check();
  mode = 'batch-hold';
  await page.locator('#listSelectedBtn').click();
  await expect(page.locator('#listSelectedBtn')).toBeDisabled();
  await expect(page.locator('#listSelectedBtn')).toContainText('Listing');
  await expect(page.locator('#bulkProgress')).toHaveText('Listing 1 of 2');
  await expect(page.locator('#liststate_4243')).toContainText('Listing');
  await expect(page.locator('#ebaybtn_4243')).toBeDisabled();
  await expect(page.locator('#ebaybtn_4243 .xrt-spin')).toBeVisible();
  await page.locator('#bulkBar').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'listing-batch-progress.png') });
  await page.screenshot({ path: path.join(shots, 'listing-batch-progress.png') });
  await page.locator('#ebaybtn_4243').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'listing-item-progress.png') });

  releaseBatch();
  await expect(page.locator('#liststate_4243')).toContainText('eBay did not accept this listing.');
  await expect(page.locator('#ebaybtn_4243')).toHaveText('Retry');
  await expect(page.locator('#ebaybtn_4243')).toBeEnabled();
  await expect(page.locator('#liststate_3178')).toContainText('I checked this');
  await expect(page.locator('#bulkProgress')).toContainText('3178');
  await page.locator('#liststate_3178').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'listing-item-error.png') });
  await page.screenshot({ path: path.join(shots, 'listing-item-error.png') });
  await page.locator('#bulkProgress').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'listing-batch-error.png') });
  await page.screenshot({ path: path.join(shots, 'listing-batch-error.png') });

  const ackResponse = page.waitForResponse(function (response) {
    return response.url().indexOf('/api/listings/3178') >= 0 && response.request().method() === 'PATCH';
  });
  await page.locator('#ackbtn_3178').click();
  const ack = await (await ackResponse).json();
  expect(ack.success).toBe(true);
  expect(ack.needs_ack).toBe(false);
  expect(ack.audit_ack && ack.audit_ack.at).toBeTruthy();
  expect(ack.audit_ack.fingerprint).toBeTruthy();
  await expect(audit).toContainText('AUDIT CHECKED');
  await expect(audit).toContainText('Good to list');
  await expect(audit).toContainText('You checked this');
  await expect(audit).toHaveAttribute('data-needs-ack', '0');
  await expect(page.locator('#ackbtn_3178')).toHaveCount(0);
  await expect(page.locator('#liststate_3178')).toBeHidden();
  await expect(page.locator('#bulkProgress')).not.toContainText('3178');
  await expect(page.locator('#bulkProgress')).toContainText('4243');
  await page.locator('#bulkProgress').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'listing-batch-cleared.png') });
  await page.screenshot({ path: path.join(shots, 'listing-batch-cleared.png') });
  await audit.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifacts, 'audit-checked-after.png') });
  await page.screenshot({ path: path.join(shots, 'audit-checked-after.png') });
  await audit.screenshot({ path: path.join(artifacts, 'audit-checked-after-card.png') });

  const wide = await page.evaluate(function () {
    var doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
  });
  expect(wide.scrollWidth, 'phone width scrolls sideways').toBeLessThanOrEqual(wide.clientWidth);
  expect(dialogs.filter(function (line) { return line.indexOf('alert:') === 0; })).toEqual([]);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#audit_3178')).toContainText('AUDIT CHECKED');
  await expect(page.locator('#audit_3178')).toContainText('Good to list');
  await expect(page.locator('#ackbtn_3178')).toHaveCount(0);
  await expect(page.locator('#audit_3178')).toHaveAttribute('data-needs-ack', '0');
});

test('the test server made no outbound HTTPS calls', async function () {
  const file = process.env.XRT_UI_BLOCK_LOG || path.join('/tmp', 'xrt-phone-ui', 'outbound-blocked.log');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { text = ''; }
  expect(text.trim(), 'blocked hosts:\n' + text).toBe('');
});
