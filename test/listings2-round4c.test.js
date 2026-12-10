'use strict';
// Round 4c: old-page photo repair script, server-side confirms, return/payment profile line, settings save, auto-accept sync switch.
// Run: node --test test/listings2-round4c.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const L = require('../xrt-listings2');
const ops = require('../xrt-seller-ops');
const cond = require('../xrt-condition');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const flush = function () { return new Promise(function (r) { setTimeout(r, 20); }); };
function extractFn(html, name) {
  const at = html.indexOf('function ' + name + '(');
  assert.ok(at >= 0, name + ' is on the page');
  let depth = 0, i = html.indexOf('{', at);
  for (let j = i; j < html.length; j++) { if (html[j] === '{') depth++; else if (html[j] === '}') { depth--; if (depth === 0) return html.slice(at, j + 1); } }
  throw new Error('unbalanced');
}
function runPage(fnSrc, name, script) {
  const alerts = [], confirms = [], fetches = [];
  const sandbox = {
    alert: function (m) { alerts.push(m); }, prompt: function () { return '1111'; },
    confirm: function (m) { confirms.push(m); return script.confirmAnswer; },
    JSON: JSON, Promise: Promise,
    fetch: function (url, opts) {
      fetches.push({ url: url, body: JSON.parse(opts.body) });
      const answer = script.answers.shift();
      return Promise.resolve({ json: function () { return Promise.resolve(answer); } });
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  vm.runInContext(name + '()', sandbox);
  return { alerts: alerts, confirms: confirms, fetches: fetches };
}
const ROWS2 = { results: [{ sku: '1', itemId: '111', photosOnDisk: ['a', 'b'] }, { sku: '2', itemId: '222', photosOnDisk: ['a'] }, { sku: '3', itemId: '', photosOnDisk: ['a'] }] };

test('old listings page repairPhotos(): Yes shows the results (no "Could not repair photos"); Cancel and empty say "Nothing was sent."; errors show eBay/server words', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const html = await (await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } })).text();
  const fn = extractFn(html, 'repairPhotos');
  assert.ok(!/r\.json\(\);\}\)\.then\(function\(r\)\{return r\.json/.test(fn), 'no double parse');
  // Yes
  let page = runPage(fn, 'repairPhotos', { confirmAnswer: true, answers: [ROWS2, { results: [{ sku: '1', photosOnDisk: ['a', 'b'], uploaded: 2, revised: true }, { sku: '2', photosOnDisk: ['a'], uploaded: 1, revised: true }] }] });
  await flush();
  assert.equal(page.fetches.length, 2);
  assert.equal(page.fetches[0].body.apply, false); assert.equal(page.fetches[1].body.apply, true); assert.equal(page.fetches[1].body.confirmed, true);
  assert.match(page.confirms[0], /^This will change 2 live eBay listings/);
  assert.equal(page.alerts.length, 1);
  assert.match(page.alerts[0], /SKU 1: 2 on disk, uploaded 2, revised/);
  assert.ok(!page.alerts.some(function (a) { return /Could not repair photos/.test(a); }));
  // Cancel
  page = runPage(fn, 'repairPhotos', { confirmAnswer: false, answers: [ROWS2] });
  await flush();
  assert.equal(page.fetches.length, 1, 'only the dry run was sent');
  assert.deepEqual(page.alerts, ['Nothing was sent.']);
  // empty dry run
  page = runPage(fn, 'repairPhotos', { confirmAnswer: true, answers: [{ results: [] }] });
  await flush();
  assert.equal(page.confirms.length, 0);
  assert.match(page.alerts[0], /Nothing was sent\./); assert.ok(!/Could not/.test(page.alerts[0]));
  // wrong PIN
  page = runPage(fn, 'repairPhotos', { confirmAnswer: true, answers: [{ success: false, error: "Enter Kendall's PIN to repair photos." }] });
  await flush();
  assert.deepEqual(page.alerts, ["Enter Kendall's PIN to repair photos."]);
});

test('server side: fix sealed Approve all, /api/repair-photos and /api/photo-repair refuse with 409 (and a count) unless confirmed:true', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const rp = await srv.kendall('POST', '/api/repair-photos', { pin: '1111' });
  assert.equal(rp.__status, 409); assert.equal(rp.needs_confirm, true); assert.match(rp.header, /^This will change \d+ live eBay listings?$/);
  const rp2 = await srv.kendall('POST', '/api/repair-photos', { pin: '1111', apply: false });
  assert.equal(rp2.__status, 200, 'the dry run needs no confirm');
  const pr = await srv.kendall('POST', '/api/photo-repair', { pin: '1111', skus: ['3185'], apply: true });
  assert.equal(pr.__status, 409); assert.equal(pr.needs_confirm, true); assert.ok(typeof pr.count === 'number');
  const pr2 = await srv.kendall('POST', '/api/photo-repair', { pin: '1111', skus: ['3185'] });
  assert.notEqual(pr2.__status, 409, 'the dry run needs no confirm');
  assert.equal(srv.calls().filter(function (c) { return /^Revise/.test(c.call || ''); }).length, 0);
});

test('settings Save: unrelated settings save with NO eBay call and no confirm; an auto-accept change needs the Yes', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const before = srv.calls().length;
  const pv = await srv.kendall('POST', '/api/best-offer/preview', { supplies_per_order: 2.25 });
  assert.equal(pv.success, true); assert.equal(pv.needs_confirm, false);
  const ok = await srv.kendall('POST', '/api/settings', { supplies_per_order: 2.25, photo_keep_days: 20 });
  assert.equal(ok.success, true, JSON.stringify(ok));
  assert.equal(ok.settings.supplies_per_order, 2.25);
  assert.equal(srv.calls().length, before, 'no eBay call at all');
  const chg = await srv.kendall('POST', '/api/settings', { best_offer_accept_pct: 71 });
  assert.equal(chg.__status, 409); assert.equal(chg.needs_confirm, true);
  const pv2 = await srv.kendall('POST', '/api/best-offer/preview', { best_offer_accept_pct: 71 });
  assert.equal(pv2.needs_confirm === true || pv2.success === false, true, 'a changed auto-accept goes to the live count (or says eBay is not connected)');
  const on = await srv.kendall('POST', '/api/settings', { auto_sync: true });
  assert.equal(on.__status, 409, 'turning the automatic sync on needs the Yes too');
  const off = await srv.kendall('POST', '/api/settings', { auto_sync: false });
  assert.equal(off.success, true, 'leaving it off is a plain save');
});

test('Update on eBay: a shipping change whose return or payment profile differs from eBay shows its own old -> new line', function () {
  const rec = F.buildRecord(3185); rec.ebay_item_id = '110000001001';
  const cur = L.buildPayload(rec, { settings: {} });
  const other = cur.return_profile_id === cond.RETURN_PROFILE_NO_RETURNS ? cond.RETURN_PROFILE_30_DAY : cond.RETURN_PROFILE_NO_RETURNS;
  const base = Object.assign({}, cur, { shipping_policy_id: '272423749015', shipping_policy_name: 'GA', return_profile_id: other, payment_profile_id: 'PAY-OLD' });
  rec.l2 = { sent: { at: '2026-12-01T00:00:00Z', payload: base } };
  const lc = L.liveChanges(rec, { settings: {}, paymentPolicyId: 'PAY-NEW' });
  const fields = lc.changes.map(function (c) { return c.field; });
  assert.ok(fields.includes('shipping') && fields.includes('return_policy') && fields.includes('payment_policy'), fields.join());
  const lines = L.updateLines(rec, lc.changes).join('\n');
  assert.match(lines, new RegExp('Return policy ' + L.returnLabel(other).replace(/[()]/g, '\\$&') + ' -> ' + L.returnLabel(cur.return_profile_id).replace(/[()]/g, '\\$&')));
  assert.match(lines, /Payment policy PAY-OLD -> PAY-NEW/);
  // same profiles on eBay as the revise would send: no extra lines
  rec.l2.sent.payload = Object.assign({}, base, { return_profile_id: cur.return_profile_id, payment_profile_id: 'PAY-NEW' });
  const same = L.liveChanges(rec, { settings: {}, paymentPolicyId: 'PAY-NEW' }).changes.map(function (c) { return c.field; });
  assert.deepEqual(same, ['shipping']);
  // Compare with eBay reads them
  const xml = '<GetItemResponse><Ack>Success</Ack><Item><ItemID>1</ItemID><Title>x</Title><SellerProfiles><SellerShippingProfile><ShippingProfileID>272423749015</ShippingProfileID></SellerShippingProfile><SellerReturnProfile><ReturnProfileID>R1</ReturnProfileID></SellerReturnProfile><SellerPaymentProfile><PaymentProfileID>P1</PaymentProfileID></SellerPaymentProfile></SellerProfiles></Item></GetItemResponse>';
  const snap = L.snapshotFromGetItemXml(xml);
  assert.equal(snap.return_profile_id, 'R1'); assert.equal(snap.payment_profile_id, 'P1');
});

test('Update on eBay with a shipping change: refused (nothing sent) when the return profile on eBay is not known', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const rec = srv.record(3185); rec.ebay_item_id = '110000001185';
  const sent = L.buildPayload(rec, { settings: {} }); delete sent.return_profile_id; sent.shipping_policy_id = '272423749015'; sent.shipping_policy_name = 'GA';
  rec.l2 = { sent: { at: '2026-12-01T00:00:00Z', payload: sent } };
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3185', 'listing.json'), JSON.stringify(rec));
  const q = await srv.kendall('POST', '/api/listings2/3185/update', { confirm: false });
  assert.equal(q.__status, 409); assert.match(q.error, /return policy .* not known/);
  assert.equal(srv.calls().filter(function (c) { return /^Revise/.test(c.call || ''); }).length, 0);
});

test('e2e: shipping Update shows the return-policy line, then sends ONE revise with all three profiles and records only what it sent', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3183]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3183/publish', {})).success, true);
  const cmp = await srv.kendall('POST', '/api/listings2/3183/compare', {});
  assert.equal(cmp.success, true, JSON.stringify(cmp));
  const rec = srv.record(3183);
  const snap = rec.l2.ebay_snapshot;
  assert.ok(snap.return_profile_id && snap.payment_profile_id, 'Compare read the return and payment profile ids: ' + JSON.stringify(Object.keys(snap)));
  // eBay "now": a different shipping policy and a different return policy than the app would send
  snap.shipping_policy_id = '272423749015'; snap.shipping_policy_name = 'GA';
  snap.return_profile_id = 'EBAY-RETURN-NOW';
  snap.category_marker = 'keep-me';
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3183', 'listing.json'), JSON.stringify(rec));
  const q = await srv.kendall('POST', '/api/listings2/3183/update', { confirm: false });
  assert.equal(q.success, true, JSON.stringify(q));
  assert.ok(q.changes.some(function (c) { return c.field === 'return_policy'; }), q.lines.join('\n'));
  assert.ok(q.lines.some(function (l) { return /Return policy EBAY-RETURN-NOW -> /.test(l); }));
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0, 'the question sends nothing');
  const yes = await srv.kendall('POST', '/api/listings2/3183/update', { confirm: true, fields: q.changes.map(function (c) { return c.field; }) });
  assert.equal(yes.success, true, JSON.stringify(yes));
  const rx = srv.callsNamed('ReviseFixedPriceItem')[0].body;
  assert.match(rx, /<SellerShippingProfile>[\s\S]*<SellerReturnProfile><ReturnProfileID>\d+<\/ReturnProfileID><\/SellerReturnProfile><SellerPaymentProfile><PaymentProfileID>[^<]+<\/PaymentProfileID><\/SellerPaymentProfile>/);
  assert.equal(srv.record(3183).l2.ebay_snapshot.category_marker, 'keep-me', 'unsent fields keep their baseline');
});

test('3099-B1 and 3100-B1 are skipped by every bulk path: auto-accept sync and plan, markdown plan and confirm lines', function () {
  const items = [
    { itemId: '1', sku: '3099-B1', price: 100, categoryId: '10', startTime: '2026-10-01T00:00:00Z' },
    { itemId: '2', sku: '3100-B1', price: 100, categoryId: '10', startTime: '2026-10-01T00:00:00Z' },
    { itemId: '3', sku: '3185', price: 100, categoryId: '10', startTime: '2026-10-01T00:00:00Z' }
  ];
  assert.deepEqual(ops.bestOfferPlan(items, {}).map(function (i) { return i.itemId; }), ['3']);
  const sent = [];
  const client = { trading: function (name, xml, cb) { sent.push(xml); cb(null, 200, '<Ack>Success</Ack>'); } };
  let result;
  ops.runBestOfferSync(items, {}, client, function (e, r) { result = r; });
  assert.equal(sent.length, 1, 'only 3185 was revised');
  assert.ok(sent[0].indexOf('<ItemID>3</ItemID>') >= 0);
  assert.deepEqual(result.skipped.filter(function (r) { return r.kind === 'protected'; }).map(function (r) { return r.itemId; }), ['1', '2']);
  const plan = ops.markdownPlan(items, {}, Date.parse('2026-12-10T00:00:00Z'));
  const ids = [].concat.apply([], Object.keys(plan.groups).map(function (k) { return plan.groups[k].map(function (i) { return i.itemId; }); })).concat(plan.decide.map(function (i) { return i.itemId; }), plan.held.map(function (i) { return i.itemId; }));
  assert.ok(ids.length >= 1 && ids.indexOf('1') < 0 && ids.indexOf('2') < 0, ids.join());
});

test('the old publish path (createEbayListing) and the shared guard refuse protected SKUs', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /function createEbayListing\(sku, callback, scheduleTime\)\{\s*if\(l2Protected\(sku\)\)/);
  assert.match(src, /protectedItemSku\(record\.sku\)/);
  assert.match(src, /ops\.protectedItemSku\(it\.sku\)/);
});
