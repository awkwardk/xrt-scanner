'use strict';
// "Heavy" means over 20 lb PACKED, and a 15 to 20 lb packed item gets FedEx 6lbs-or-more from EVERY path that picks a
// shipping policy. One shared rule (xrt-weight-rule.js); this test walks every place that used to carry its own copy.
// Run: node --test test/weight-paths.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const rule = require('../xrt-weight-rule');
const L = require('../xrt-listings2');
const ops = require('../xrt-seller-ops');
const pkg = require('../xrt-package-revise');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const GA = rule.POLICY.GA.id, FEDEX = rule.POLICY.FEDEX.id, HEAVY = rule.POLICY.HEAVY.id;
const oz = function (lb, o) { return lb * 16 + (o || 0); };
const serverText = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
function fn(name) {
  const s = serverText.indexOf('function ' + name + '(');
  let d = 0, seen = false, e = -1;
  for (let i = s; i < serverText.length; i++) { const c = serverText[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  return serverText.slice(s, e);
}
// the real server functions, evaluated with the real shared rule in scope
const weightRule = rule;
const S = (function () {
  const log = console.log; console.log = function () {};
  const out = {};
  const code = [
    'var STOCK_BOXES=[{l:12,w:8,h:8},{l:15,w:12,h:10},{l:22,w:13,h:15},{l:24,w:18,h:18}];',
    'const STANDARD_GA_BOXES = STOCK_BOXES.map(function(b){ return [b.l, b.w, b.h] }); const STANDARD_FEDEX_BOXES = STANDARD_GA_BOXES;',
    fn('_sorted3'), fn('_fitsBox'), fn('_pickBox'), fn('_boxStr'), fn('calcShipping'), fn('shippingPolicyIdForOz'), fn('shippingPolicyName'),
    fn('calculateShippingTier'), fn('formatBoxTriple'), fn('parseBoxSpec'), fn('effectivePackage'), fn('effectiveShipping'),
    'out.tier = calculateShippingTier; out.id = shippingPolicyIdForOz; out.ship = calcShipping; out.pkg = effectivePackage; out.eff = effectiveShipping;'
  ].join('\n');
  eval(code);
  console.log = log;
  return out;
})();

// packed weights from 15 lb through 20 lb are FedEx; 20 lb 1 oz packed is Heavy
const FEDEX_PACKED = [oz(15), oz(17), oz(19, 8), oz(20)];
const HEAVY_PACKED = [oz(20, 1), oz(21), oz(30)];

test('the shared rule: 15 to 20 lb packed is FedEx, over 20 lb packed is Heavy', function () {
  FEDEX_PACKED.forEach(function (p) { assert.equal(rule.bandForPackedOz(p).id, FEDEX, p + ' oz'); });
  HEAVY_PACKED.forEach(function (p) { assert.equal(rule.bandForPackedOz(p).id, HEAVY, p + ' oz'); });
  assert.equal(rule.FEDEX_MAX_OZ, 320);
});
test('path 1: shippingPolicyIdForOz (also the relist poster\'s policy function)', function () {
  FEDEX_PACKED.forEach(function (p) { assert.equal(String(S.id(p)), FEDEX); });
  HEAVY_PACKED.forEach(function (p) { assert.equal(String(S.id(p)), HEAVY); });
});
test('path 2: intake tier (calculateShippingTier): a 13 lb and an 18 lb scale reading pack to 15 and 20 lb and get FedEx; 18 lb 1 oz packs to 21 lb and gets Heavy', function () {
  const t13 = S.tier(13, 0), t18 = S.tier(18, 0), t181 = S.tier(18, 1);
  assert.deepEqual([t13.finalLbs, String(t13.shippingPolicyId)], [15, FEDEX]);
  assert.deepEqual([t18.finalLbs, String(t18.shippingPolicyId)], [20, FEDEX]);
  assert.deepEqual([t181.finalLbs, String(t181.shippingPolicyId)], [21, HEAVY]);
});
test('path 3: the older estimator (calcShipping)', function () {
  assert.equal(S.ship(oz(13), null, {}).shipping_profile_id, FEDEX);       // 13 lb scale packs to 15 lb
  assert.equal(S.ship(oz(18), null, {}).shipping_profile_id, FEDEX);       // 18 lb packs to 20 lb
  assert.equal(S.ship(oz(18, 1), null, {}).shipping_profile_id, HEAVY);    // 18 lb 1 oz packs to 21 lb
});
test('path 4: the old card and old publish package (effectivePackage / effectiveShipping)', function () {
  const rec = function (lbs, o) { return { sku: 1, shipping_tier: { rawLbs: lbs, rawOz: o || 0, finalLbs: 1, finalOz: 0, shippingPolicyId: Number(HEAVY) }, listing: {} }; };
  assert.equal(S.eff(rec(13)).policyId, FEDEX);
  assert.equal(S.eff(rec(18)).policyId, FEDEX);
  assert.equal(S.eff(rec(18, 1)).policyId, HEAVY);
  // a saved package weight (an Actual Package, or a draft with only a packed weight) is judged as packed
  assert.equal(S.eff({ sku: 1, manual_package: { lbs: 17, oz: 0 }, listing: {} }).policyId, FEDEX);
  assert.equal(S.eff({ sku: 1, manual_package: { lbs: 20, oz: 1 }, listing: {} }).policyId, HEAVY);
  assert.equal(S.eff({ sku: 1, shipping_tier: { finalLbs: 16, finalOz: 0 }, listing: {} }).policyId, FEDEX);
});
test('path 5: /listings2', function () {
  const r = F.buildRecord(3193);
  r.shipping_tier = { rawLbs: 18, rawOz: 0 };
  assert.equal(L.reviewRecord(r, { siblings: [] }).shipping.policy_id, FEDEX);
  r.shipping_tier = { rawLbs: 18, rawOz: 1 };
  assert.equal(L.reviewRecord(r, { siblings: [] }).shipping.policy_id, HEAVY);
});
test('path 6: the Revise package page judges the weight on eBay (the packed weight)', function () {
  FEDEX_PACKED.forEach(function (p) {
    const row = pkg.planRow({ itemId: '1', sku: 'x', listingStatus: 'Active', weightLb: p / 16, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID });
    assert.equal(row.after.policyId, FEDEX);
    assert.equal(row.mismatch, true, 'a 15 to 20 lb package sitting on Heavy is a mismatch');
  });
  HEAVY_PACKED.forEach(function (p) {
    assert.equal(pkg.planRow({ itemId: '2', sku: 'y', listingStatus: 'Active', weightLb: p / 16, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID }).mismatch, false);
  });
});
test('path 7: the package audit flag "light on Heavy" now means 20 lb or less', function () {
  const flags = function (lb) {
    return ops.packageAuditRow({ itemId: '1' }, { weightLb: lb, length: 20, width: 16, height: 12, policyName: 'Heavy Calculated', policyId: HEAVY }, { hasCard: true, weightLb: lb }).flags;
  };
  assert.ok(flags(17).includes('light_on_heavy'));
  assert.ok(flags(20).includes('light_on_heavy'));
  assert.ok(!flags(21).includes('light_on_heavy'));
});

test('path 8: the relist poster posts a 15 to 20 lb package on FedEx, and over 20 lb on Heavy (real server, fake eBay)', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) {
    const mk = function (id, lbs, o) {
      return { id: id, status: 'approved', approved_at: '2026-12-09T00:00:00Z', original: { sku: 'P' + id, title: 'Dell docking station ' + id, price: 50, weight_lbs: lbs, weight_oz: o, photos: ['https://i.ebayimg.com/images/g/abc/s-l500.jpg'], category_id: 3709, condition_id: '3000', item_specifics: { Brand: 'Dell', Model: 'WD19', Type: 'Docking Station' }, description_html: '<p>x</p>', condition_box: 'Used.' }, improved: {} };
    };
    fs.writeFileSync(path.join(d, 'refresh-queue.json'), JSON.stringify({ daily_limit: 10, post_interval_minutes: 0, paused: true, posted_today: 0, queue: [mk('a', 17, 0), mk('b', 20, 0), mk('c', 20, 1)] }));
  } });
  t.after(function () { srv.stop(); });
  for (const id of ['a', 'b', 'c']) {
    const r = await srv.kendall('POST', '/api/refresh/post/' + id, {});
    assert.equal(r.success, true, id + ' ' + JSON.stringify(r));
  }
  const adds = srv.callsNamed('AddItem');
  assert.equal(adds.length, 3);
  const prof = function (b) { return (b.body.match(/<ShippingProfileID>(\d+)/) || [])[1]; };
  assert.deepEqual(adds.map(prof), [FEDEX, FEDEX, HEAVY]);
  assert.match(adds[0].body, /<WeightMajor unit="lbs">17<\/WeightMajor>/, 'the poster still sends the listed weight it always did');
  assert.equal(srv.blocked(), '');
});

test('path 9: the old publish (real server, fake eBay): a 13 lb and an 18 lb scale item go out on FedEx at their packed weights, 18 lb 1 oz on Heavy', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185, 3187, 3193]); } });
  t.after(function () { srv.stop(); });
  const cases = [[3185, 13, 0, 15, FEDEX], [3187, 18, 0, 20, FEDEX], [3193, 18, 1, 21, HEAVY]];
  for (const c of cases) {
    const rec = srv.record(c[0]); rec.shipping_tier = { rawLbs: c[1], rawOz: c[2] };
    fs.writeFileSync(path.join(srv.dataDir, 'items', String(c[0]), 'listing.json'), JSON.stringify(rec));
    const r = await srv.kendall('POST', '/api/send-to-ebay', { sku: c[0] });
    assert.equal(r.success, true, c[0] + ' ' + JSON.stringify(r));
  }
  const adds = srv.callsNamed('AddItem');
  cases.forEach(function (c, i) {
    assert.equal((adds[i].body.match(/<ShippingProfileID>(\d+)/) || [])[1], c[4], 'SKU ' + c[0]);
    assert.match(adds[i].body, new RegExp('<WeightMajor unit="lbs">' + c[3] + '</WeightMajor>'));
  });
});
