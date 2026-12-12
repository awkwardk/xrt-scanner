'use strict';
// Behavioral tests for /listings2 (docs/LISTING_PAGE_SPEC.md, sections 4 and 6).
// Run: node --test test/listings2.test.js
// Real code runs. eBay is a recording stub (XRT_LISTINGS2_STUB_EBAY=1), outbound HTTPS is blocked by ui/block-external.js.
// Never touches SKUs 3099-B1 or 3100-B1, never calls /api/backup, never sends anything to eBay.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'listings', 'expected-listings2.json'), 'utf8'));

const ALL = F.SKUS.map(function (s) { return F.buildRecord(s); });
const review = function (rec, extra) { return L.reviewRecord(rec, Object.assign({ siblings: ALL, settings: {} }, extra || {})); };
const codes = function (rv) { return rv.attention.map(function (a) { return a.code; }); };
const oz = function (lb, o) { return lb * 16 + (o || 0); };

// ───────── 1. the single weight and box rule (spec 4.6) ─────────
test('packed weight: one rule for 8 oz, 3 lb, 8 lb, 25 lb and the edges', function () {
  const cases = [
    [oz(0, 8), oz(0, 12), 'GA'], [oz(0, 10), oz(0, 14), 'GA'], [oz(0, 11), oz(2), 'GA'], [oz(3), oz(4), 'GA'],
    [oz(6), oz(7), 'FEDEX'], [oz(3, 8.9), oz(5), 'GA'], [oz(5), oz(6), 'GA'], [oz(8), oz(10), 'FEDEX'],
    [oz(18), oz(20), 'FEDEX'], [oz(20), oz(22), 'HEAVY'], [oz(20, 1), oz(24), 'HEAVY'], [oz(25), oz(28), 'HEAVY']
  ];
  cases.forEach(function (c) {
    const pw = L.packedWeight(c[0]);
    assert.equal(pw.packedOz, c[1], 'scale ' + c[0] + ' oz');
    assert.equal(L.bandForPackedOz(pw.packedOz).id, L.POLICY[c[2]].id, 'band for scale ' + c[0]);
  });
});
test('shipping band follows the packed weight, not the scale weight (item scaled 5 lb, packed 7 lb)', function () {
  const rec = F.buildRecord(3193);
  rec.shipping_tier = { rawLbs: 5, rawOz: 0 };
  assert.equal(review(rec).shipping.policy_id, L.POLICY.GA.id);        // 5 lb +1 lb = 6 lb, GA
  rec.manual_package = { lbs: 7, oz: 0, length: 16, width: 16, height: 8, by: 'Kendall' };
  const rv = review(rec);
  assert.equal(rv.weight.packed_text, '7 lb 0 oz');
  assert.equal(rv.shipping.policy_id, L.POLICY.FEDEX.id);              // Actual Package wins, band from 7 lb
  assert.match(rv.shipping.reason, /Packed 7 lb 0 oz/);
  assert.equal(rv.weight.padding_rule, 'Packed weight set by you');
  assert.equal(rv.weight.actual_package.by, 'Kendall');
});
test('Heavy Calculated is over 20 lb packed, not 15 lb', function () {
  assert.equal(L.bandForPackedOz(oz(20)).id, L.POLICY.FEDEX.id);
  assert.equal(L.bandForPackedOz(oz(20, 1)).id, L.POLICY.HEAVY.id);
  assert.equal(L.bandForPackedOz(oz(16)).id, L.POLICY.FEDEX.id);
});
test('box: height last, only the stock box height is cut, +4 in (+2 under 6 lb)', function () {
  const b = L.pickBox({ l: 11, w: 10, h: 2 }, oz(1));
  assert.deepEqual([b.l, b.w, b.h], [15, 12, 4]);                      // 2 in pad under 6 lb: needs 13x12x4 -> 15x12x10 cut to height 4
  const big = L.pickBox({ l: 11, w: 10, h: 2 }, oz(10));
  assert.deepEqual([big.l, big.w, big.h], [16, 16, 6]);                // same as fixture 3186: 11x10x2 + 4 in -> 16x16x6
});
test('a box set by hand is never changed and a far-too-big one raises a reason; a stock box the app picked does not', function () {
  const rec = F.buildRecord(3184);                                     // stock box saved by the app
  assert.ok(!codes(review(rec)).includes('box_big'));
  rec.l2 = { box: { l: 36, w: 36, h: 36, by: 'Kendall' } };
  const rv = review(rec);
  assert.equal(rv.box.set_by_you, true);
  assert.equal(rv.box.text, '36 x 36 x 36');
  assert.ok(codes(rv).includes('box_big'));
});

// ───────── 2. offers: auto-accept only, from the current price (spec 4.4) ─────────
test('auto-accept is current price x Settings percent; saved accept_price and decline_price are never read', function () {
  const rec = F.buildRecord(3183);
  assert.equal(rec.listing.accept_price, 106.4);                       // stale saved value stays in the data
  const rv = review(rec);
  assert.equal(rv.auto_accept.amount, 79.99);                          // 99.99 x 80%
  assert.equal(rv.auto_accept.text, 'Auto-accepts offers of $79.99 or more.');
  const p = L.buildPayload(rec, { settings: {} });
  assert.equal(p.best_offer.auto_accept_price, 79.99);
  assert.ok(!/decline|"accept_price"/i.test(JSON.stringify(p)), 'no decline and no saved accept in the eBay package');
  assert.ok(!/decline/i.test(JSON.stringify(rv.auto_accept)));
});
test('Settings percent and the per-item percent drive the amount; per-item saves a percent, not dollars', function () {
  const rec = F.buildRecord(3183);
  assert.equal(L.autoAcceptFor(rec, { best_offer_accept_pct: 70 }).amount, 69.99);
  rec.listing.suggested_price = 133;
  assert.equal(L.autoAcceptFor(rec, {}).amount, 106.4);
  rec.listing.suggested_price = 99.99;
  assert.equal(L.autoAcceptFor(rec, {}).amount, 79.99);                // 133 -> 99.99 recomputes, not 106.40
  const r = L.applyEdit(rec, 'accept_pct', 90, 'admin');
  assert.ok(r.ok);
  assert.equal(rec.best_offer_accept_pct, 90);                          // the same field the old page saves
  assert.equal(L.autoAcceptFor(rec, {}).amount, 89.99);
  rec.listing.suggested_price = 200;
  assert.equal(L.autoAcceptFor(rec, {}).amount, 180);                  // still follows later price edits
  assert.equal(JSON.stringify(rec).includes('"accept_amount"'), false);
  assert.equal(L.applyEdit(rec, 'accept_pct', 150, 'admin').ok, false);
  assert.equal(L.applyEdit(rec, 'accept_pct', 100, 'admin').ok, false, 'the old page also stops at 99');
});
test('3185 and 3190: the stale saved accept no longer shows', function () {
  assert.equal(review(F.buildRecord(3185)).auto_accept.amount, 59.99); // old page showed 13.67
  assert.equal(review(F.buildRecord(3190)).auto_accept.amount, 136.8); // old page showed 12.79
});

// ───────── 3. pricing (spec 4.3) ─────────
test('new draft price is the AI estimate; accessory comps never set or lower it', function () {
  const fx = F.loadFixture(3185).listing;
  const p = L.draftPrice({ aiEstimate: 110, itemTitle: fx.title, soldComps: [], askingComps: fx.new_comps });
  assert.equal(p.price, 110);
  assert.ok(p.ignoredComps >= 1, 'the $17 "AC Power Cord" listings were ignored');
  assert.ok(fx.new_comps.every(function (c) { return L.isAccessoryComp(c, fx.title); }));
  assert.match(p.label, /Estimate from research\. No sold sales found\./);
});
test('sold data is a check, not a cap; lots use lot sales or unit x count', function () {
  const p = L.draftPrice({ aiEstimate: 100, itemTitle: 'Widget', soldComps: [{ title: 'Widget', total: 60 }, { title: 'Widget', total: 62 }, { title: 'Widget fan cover', total: 5 }] });
  assert.equal(p.price, 100);                                          // not lowered
  assert.match(p.check, /Estimate is \$100\.00, sold sales suggest \$61\.00\./);
  assert.match(p.label, /Checked against 2 sold sales/);
  assert.equal(L.draftPrice({ aiEstimate: 20, isLot: true, lotQuantity: 9, lotCompMedian: 250 }).price, 237.5);   // 5% under lot sales, as priceForLot does today
  assert.equal(L.draftPrice({ aiEstimate: 20, isLot: true, lotQuantity: 5, unitMedian: 30 }).price, 135);       // 30 x 5 less the 10% bundle discount
});
test('your price always wins and is labeled; an app price is labeled estimate', function () {
  assert.equal(review(F.buildRecord(3185)).price.set_by, 'Kendall');
  assert.equal(review(F.buildRecord(3185)).price.note, 'Your price');
  const est = review(F.buildRecord(3184));
  assert.equal(est.price.set_by, 'estimate');
  assert.equal(est.price.is_estimate, true);
  assert.match(est.price.note, /^Estimate from research\. No sold sales found\./);
  assert.ok(codes(est).includes('price_estimate'));
  assert.equal(est.price.amount, 275);                                 // saved price shown as saved
});

// ───────── 4. text (spec 4.5) ─────────
test('description lint follows the SKU 3183 style: five sections, closing line once and last', function () {
  const d = F.buildRecord(3183).listing.description_html;
  const probs = L.lintDescription(d);
  assert.deepEqual(probs, ['Description does not end with the standard closing line.']);   // 3183 saved copy lacks it (spec section 3)
  assert.deepEqual(L.lintDescription(d + '<p>' + L.CLOSING_LINE + '</p>'), []);
  assert.match(L.lintDescription(d + '<p>' + L.CLOSING_LINE + '</p><p>' + L.CLOSING_LINE + '</p>').join(' '), /more than once/);
});
test('3191 and 3192: Reese\'s raw note pasted twice is flagged; clean sentences clear it; the saved text is not rewritten by the app', function () {
  [3191, 3192].forEach(function (sku) {
    const rec = F.buildRecord(sku);
    const before = rec.listing.condition_box;
    const rv = review(rec);
    assert.ok(codes(rv).includes('cond_doubled'), sku + ' doubled');
    assert.ok(codes(rv).includes('cond_ship_words'), sku + ' box size in buyer text');
    assert.equal(rv.condition.text, before);                           // shown letter for letter, never rewritten
    assert.ok(L.applyEdit(rec, 'condition_box', 'Factory sealed, new old stock. Each box has light cosmetic damage and an X written on it.', 'admin').ok);
    const after = review(rec);
    assert.ok(!codes(after).includes('cond_doubled') && !codes(after).includes('cond_ship_words'));
  });
});
test('3188 condition text has no "per seller notes" wording', function () {
  assert.ok(!/per seller notes/i.test(review(F.buildRecord(3188)).condition.text));
});
test('title is shown exactly as saved: no "LOT OF n:" prefix, even for 3193 (quantity 3, not a lot)', function () {
  ALL.forEach(function (r) {
    const rv = review(r);
    assert.equal(rv.title, r.listing.title);
    assert.ok(!/^LOT OF \d+:/.test(rv.title));
  });
  const rv = review(F.buildRecord(3193));
  assert.equal(rv.title, 'Dell WD19S USB-C Docking Station with 180W Power Adapter 07GFHN New Open Box');
  assert.equal(rv.lot.quantity, 3);
  assert.equal(rv.lot.is_lot, false);
  assert.equal(rv.lot.lot_size, 1);
  assert.equal(rv.condition.label, 'New other / Open box');
  assert.ok(!codes(rv).some(function (c) { return /lot/.test(c); }));
});

// ───────── 5. lot size (spec 4.12) ─────────
test('3189: lot size can be set directly, no banner needed; title and lot size mismatch is one reason', function () {
  const rec = F.buildRecord(3189);
  const rv = review(rec);
  assert.equal(rv.lot.lot_size, 1);
  const lotReasons = rv.attention.filter(function (a) { return /^lot_/.test(a.code); });
  assert.equal(lotReasons.length, 1);
  assert.match(lotReasons[0].text, /Title says "Lot of 8" but lot size is 1/);
  assert.equal(lotReasons[0].blocking, false);                         // never a block
  assert.ok(L.applyEdit(rec, 'lot_size', 8, 'admin').ok);
  const after = review(rec);
  assert.equal(after.lot.lot_size, 8);
  assert.equal(rec.listing.is_lot, true);
  assert.equal(rec.listing.title, F.loadFixture(3189).listing.title);  // title untouched
  assert.ok(!codes(after).includes('lot_title'));
  assert.ok(L.applyEdit(rec, 'lot_size', 1, 'admin').ok);              // and back: sets is_lot false
  assert.equal(rec.listing.is_lot, false);
});
test('3192: note says 5, real count 3: reason appears, listing waits, operator picks, nothing changes on its own', function () {
  const rec = F.buildRecord(3192);
  const before = JSON.stringify(rec);
  const rv = review(rec);
  const r = rv.attention.filter(function (a) { return a.code === 'lot_count'; })[0];
  assert.ok(r, 'count reason');
  assert.equal(r.blocking, true);
  assert.deepEqual(r.button.choices, [3, 5]);
  assert.match(r.text, /Note says 5, photos\/description say 3/);
  assert.equal(JSON.stringify(rec), before, 'reading the card changes nothing');
  assert.equal(L.canList(rec, 'admin', { reese_can_list: false }, { siblings: ALL, settings: {} }).ok, false);
  assert.ok(L.applyEdit(rec, 'lot_size', 3, 'admin').ok);
  const after = review(rec);
  assert.ok(!codes(after).includes('lot_count'));
  assert.equal(after.lot.lot_size, 3);
  assert.equal(after.title, 'Lot of 3 Dell WD19S 180W USB-C Docking Station Factory Sealed New Old Stock');
});
test('3191: a sealed lot of 5 where note and description agree gets no false count flag', function () {
  assert.ok(!codes(review(F.buildRecord(3191))).includes('lot_count'));
});
test('3190: lot of 9 is priced as a lot, not a single phone', function () {
  const rv = review(F.buildRecord(3190));
  assert.equal(rv.lot.lot_size, 9);
  assert.ok(rv.price.amount > F.loadFixture(3190).listing.unit_median_price);
  assert.ok(!codes(rv).includes('lot_price'));
  const rec = F.buildRecord(3190);
  rec.listing.suggested_price = 15.99;                                 // the single-phone price the old cap produced
  assert.ok(codes(review(rec)).includes('lot_price'));
});

// ───────── 6. specifics (spec 4.7) ─────────
test('specifics: placeholders are never sent; missing ones show as "Couldn\'t find"', function () {
  const rec = F.buildRecord(3189);
  const sr = L.specificsReport(rec);
  assert.ok(sr.placeholders.length >= 1);
  const p = L.buildPayload(rec, {});
  Object.keys(p.specifics).forEach(function (k) { assert.ok(!/^(not specified|see description|unbranded|none)$/i.test(p.specifics[k]), k); });
  const rv = review(rec);
  assert.match(rv.attention.filter(function (a) { return a.code === 'spec_missing'; })[0].text, /^Couldn't find: /);
  const r3 = F.buildRecord(3183); r3.l2 = { aspects: { fetched_at: 'now', items: [{ name: 'Type', recommended: true, values: ['docking station'] }] } };
  assert.equal(L.buildPayload(r3, {}).specifics.Type, 'docking station');   // matched to eBay's allowed wording
});

// ───────── 7. fixtures: saved expected results (spec 6b) ─────────
test('fixtures 3181-3193 match the saved expected results', function () {
  F.SKUS.forEach(function (sku) {
    const rv = review(F.buildRecord(sku));
    const e = EXPECTED[sku];
    assert.equal(rv.title, e.title, sku + ' title');
    assert.equal(rv.price.amount, e.price, sku + ' price');
    assert.equal(rv.auto_accept.amount, e.auto_accept, sku + ' auto-accept');
    assert.equal(rv.condition.text, e.condition_text, sku + ' condition text');
    assert.equal(rv.weight.packed_text || 'none', e.packed_weight, sku + ' packed weight');
    assert.equal(rv.shipping ? rv.shipping.policy_name : 'none', e.band, sku + ' band');
    assert.equal(rv.status_label + (rv.attention.length ? ' (' + rv.attention.length + ')' : ''), e.status, sku + ' status');
    assert.deepEqual(codes(rv), e.reasons, sku + ' reasons');
  });
});
test('3183 hand-checked: title, price, accept, packed weight', function () {
  const rv = review(F.buildRecord(3183));
  assert.equal(rv.title, 'Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables');
  assert.equal(rv.price.amount, 99.99);
  assert.equal(rv.auto_accept.amount, 79.99);
  assert.deepEqual(rv.included, ['Five (5) Dell WD19TB docking stations', 'Five (5) attached Thunderbolt cables']);
  assert.equal(rv.lot.lot_size, 5);
});
test('3193 hand-checked against the spec card: scale 3 lb 8.9 oz packs to 5 lb 0 oz, GA', function () {
  const rv = review(F.buildRecord(3193));
  assert.equal(rv.weight.scale_text, '3 lb 8.9 oz');
  assert.equal(rv.weight.packed_text, '5 lb 0 oz');
  assert.equal(rv.shipping.policy_name, 'GA 6lbs or less');
  assert.equal(rv.price.amount, 75);
  assert.equal(rv.auto_accept.amount, 60);                              // spec card: "$60.00 +"
});
test('3181 has no weight or box saved, so it blocks with plain words; 3184 stays at the AI estimate', function () {
  const rv = review(F.buildRecord(3181));
  assert.ok(codes(rv).includes('weight') && codes(rv).includes('box'));
  assert.equal(review(F.buildRecord(3184)).price.amount, 275);
  assert.ok(!codes(review(F.buildRecord(3184))).includes('box_big'));
});
test('reading cards never changes a saved record', function () {
  const before = JSON.stringify(ALL);
  ALL.forEach(function (r) { review(r); L.buildPayload(r, {}); });
  assert.equal(JSON.stringify(ALL), before);
});

// ───────── 8. a rule proposes, the operator decides (spec 4.8) ─────────
test('a rule that wants a change shows before/after and saves nothing until "Use the change"; the title is never cut automatically', function () {
  const rec = F.buildRecord(3183);
  const longTitle = 'Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables and Extra Words To Run Past Eighty Characters';
  assert.ok(longTitle.length > 80);
  assert.ok(L.proposeChange(rec, 'title', longTitle));
  const rv = review(rec);
  assert.equal(rec.listing.title, 'Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables', 'nothing saved yet');
  assert.ok(rv.attention.some(function (a) { return a.code === 'pending_change' && a.blocking && /Yours: "Lot of 5 Dell WD19TB/.test(a.text); }));
  assert.equal(L.canList(rec, 'admin', {}, { siblings: ALL, settings: {} }).ok, false);
  assert.ok(L.applyAction(rec, 'keep_mine', {}, 'admin', {}).ok);
  assert.equal(rec.listing.title.length <= 80, true);
  L.proposeChange(rec, 'condition_box', 'Used. Tested and working.');
  assert.ok(L.applyAction(rec, 'use_change', {}, 'admin', {}).ok);
  assert.equal(rec.listing.condition_box, 'Used. Tested and working.');
  // a title over 80 characters blocks and is never cut
  rec.listing.title = longTitle;
  assert.ok(review(rec).attention.some(function (a) { return a.code === 'title_len' && a.blocking; }));
  assert.equal(L.buildPayload(rec, {}).title, longTitle);
});

// ───────── 9. round 2 ─────────
test('count mismatch: a weight-only guess is a reason that never blocks; note vs description blocks only in the 3192 case', function () {
  // 3192-style: note says 5, description says 3 -> blocks until the operator picks
  const r92 = review(F.buildRecord(3192)).attention.filter(function (a) { return a.code === 'lot_count'; })[0];
  assert.equal(r92.blocking, true);
  // weight-only: note and description agree on 5, the weight says 9 units -> a reason, not a block
  const rec = F.buildRecord(3191);
  const heavy = F.buildRecord(3193);
  // Changed on purpose (round 7): a lot with docks, chargers or power supplies no longer raises a weight-only count warning (the kit weighs more
  // than N bare units). This test keeps checking the weight-only warning for a lot with none of those words, so they are taken out of the text.
  const noKit = function (t) { return String(t || '').replace(/dock(ing)?(\s+station)?s?|chargers?|power\s+suppl(y|ies)|adapters?|power\s+cords?|accessor(y|ies)|kits?|cables?/ig, 'unit'); };
  ['title', 'description_html', 'condition_box'].forEach(function (k) { rec.listing[k] = noKit(rec.listing[k]); });
  rec.meta = rec.meta || {}; rec.meta.notes = noKit(rec.meta.notes); rec.meta.voice_transcript = noKit(rec.meta.voice_transcript);
  heavy.listing.title = 'Dell WD19S unit'; heavy.shipping_tier = { rawLbs: 2, rawOz: 0 };      // one unit weighs 2 lb
  rec.shipping_tier = { rawLbs: 18, rawOz: 0 };                                                       // 18 lb / 2 lb = 9, but the note and description say 5
  const sibs = [rec, heavy];
  const rv = L.reviewRecord(rec, { siblings: sibs, settings: {} });
  const w = rv.attention.filter(function (a) { return a.code === 'lot_count'; })[0];
  assert.ok(w, 'the weight disagreement is shown');
  assert.equal(w.blocking, false, 'and does not block');
  assert.equal(L.canList(rec, 'admin', {}, { siblings: sibs, settings: {} }).ok, true);
  // picking a count clears it
  assert.ok(L.applyEdit(rec, 'lot_size', 5, 'admin').ok);
  assert.ok(!L.reviewRecord(rec, { siblings: sibs, settings: {} }).attention.some(function (a) { return a.code === 'lot_count'; }));
});
test('the sibling index gives the same answers as scanning every sibling, and 1000 cards stay fast', function () {
  // a deterministic mixed set: many models, some lots, some twins
  const recs = [];
  const models = ['WD19S', 'WS-C2960CX', 'UMA150T', 'S500', 'SD700'];
  for (let i = 0; i < 1000; i++) {
    const base = F.buildRecord(3181 + (i % 13));
    base.sku = 100000 + i;
    base.listing = JSON.parse(JSON.stringify(base.listing));
    const model = models[i % models.length] + (i % 7 === 0 ? '' : String(1000 + (i % 250)));
    base.listing.title = (i % 5 === 0 ? 'Lot of ' + (2 + i % 6) + ' ' : '') + 'Brand ' + model + ' unit number ' + i;
    base.listing.item_specifics = { Model: model };
    base.listing.is_lot = i % 5 === 0; base.listing.lot_quantity = i % 5 === 0 ? 2 + (i % 6) : 1;
    base.shipping_tier = { rawLbs: 1 + (i % 9), rawOz: i % 16 };
    recs.push(base);
  }
  const idx = L.makeSiblingIndex(recs);
  const trusted = L.trustedSiblings(recs);
  let same = 0;
  recs.forEach(function (r) {
    const a = L.countMismatch(r, idx.forRecord(r));
    const b = L.countMismatch(r, trusted);
    assert.deepEqual(a && [a.note, a.described, a.weight, a.blocking], b && [b.note, b.described, b.weight, b.blocking], 'record ' + r.sku);
    same++;
  });
  assert.equal(same, 1000);
  const t0 = process.hrtime.bigint();
  recs.forEach(function (r) { L.reviewRecord(r, { siblingIndex: idx, settings: {} }); });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 4000, '1000 cards took ' + ms.toFixed(0) + ' ms');
  // the same 1000 where EVERY record is the same model (the worst case for a sibling scan)
  const twins = recs.map(function (r, i) { const c = JSON.parse(JSON.stringify(r)); c.listing.item_specifics = { Model: 'WD19S1234' }; c.listing.title = 'Dell WD19S1234 dock ' + i; return c; });
  const tIdx = L.makeSiblingIndex(twins);
  const t1 = process.hrtime.bigint();
  twins.forEach(function (r) { L.reviewRecord(r, { siblingIndex: tIdx, settings: {} }); });
  const ms2 = Number(process.hrtime.bigint() - t1) / 1e6;
  assert.ok(ms2 < 4000, '1000 same-model cards took ' + ms2.toFixed(0) + ' ms');
  console.log('# 1000 cards: ' + ms.toFixed(0) + ' ms mixed, ' + ms2.toFixed(0) + ' ms all one model');
});
test('one shared weight rule: the Revise package page and /listings2 judge the same packed weights the same way', function () {
  const pkg = require('../xrt-package-revise');
  const rule = require('../xrt-weight-rule');
  [[0, 'GA'], [96, 'GA'], [97, 'FEDEX'], [240, 'FEDEX'], [320, 'FEDEX'], [321, 'HEAVY'], [400, 'HEAVY']].forEach(function (c) {
    const row = pkg.planRow({ itemId: '1', sku: 'x', listingStatus: 'Active', weightLb: c[0] / 16, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID });
    if (c[0] === 0) return;
    assert.equal(row.after.policyId, L.POLICY[c[1]].id, c[0] + ' oz');
    assert.equal(row.after.policyId, rule.bandForPackedOz(c[0]).id);
    assert.equal(row.after.policyId, L.bandForPackedOz(c[0]).id);
  });
  // 15.1 lb is FedEx now (Heavy is over 20 lb), and a 6 lb scale weight (packed 7 lb) agrees with the 7 lb on eBay
  assert.equal(pkg.planRow({ itemId: '2', sku: 'y', listingStatus: 'Active', weightLb: 15.1, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID }).after.policyId, pkg.FEDEX_ID);
  assert.equal(rule.packedWeight(96).packedOz, 112);
});
test('the revise request carries price and auto-accept only, and never a decline', function () {
  const xml = L.revisePriceXml('110000001001', 400, 360);
  assert.match(xml, /<ReviseFixedPriceItemRequest/);
  assert.match(xml, /<StartPrice currencyID="USD">400\.00<\/StartPrice>/);
  assert.match(xml, /<BestOfferAutoAcceptPrice currencyID="USD">360\.00<\/BestOfferAutoAcceptPrice>/);
  assert.ok(!/decline|MinimumBestOffer|<Title>|<Description>|ShippingProfile/i.test(xml));
});
test('draftPrice uses the same lot constants the app uses today', function () {
  assert.equal(L.draftPrice({ aiEstimate: 20, isLot: true, lotQuantity: 5, unitMedian: 30 }).price, 135);
  assert.equal(L.draftPrice({ aiEstimate: 20, isLot: true, lotQuantity: 5, lotCompMedian: 200 }).price, 190);
});
test('specifics over 65 characters are split on their commas, as the old publish does; one part over 65 blocks', function () {
  const rec = F.buildRecord(3183);                                                                  // Ports is 67 characters
  assert.ok(rec.listing.item_specifics.Ports.length > 65);
  const rv = review(rec);
  assert.ok(!codes(rv).includes('spec_long'));
  const xml = L.payloadToAddItemXml(L.buildPayload(rec, {}), {}, {});
  assert.match(xml, /<Name>Ports<\/Name><Value>DisplayPort<\/Value><Value>Ethernet \(RJ-45\)<\/Value>/);
  rec.listing.item_specifics.Ports = 'x'.repeat(70);
  assert.ok(review(rec).attention.some(function (a) { return a.code === 'spec_long' && a.blocking; }));
});

// ───────── 10. round 3: live switch safety, offers left off ─────────
// changed on purpose (round 5): live sending used to turn itself off after two hours and default OFF. It now defaults ON and stays on until Kendall turns it off.
test('live sending defaults ON, has no timer, a saved off stays off, and settings are written atomically', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-l2-s-'));
  const t0 = Date.now();
  assert.equal(L.readL2Settings(dir, t0).live_send, true, 'on by default');
  assert.equal(L.readL2Settings(dir, t0).live_send_expires_at, null, 'no expiry');
  assert.equal(L.LIVE_SEND_MAX_MS, undefined, 'the two-hour limit is gone');
  const on = L.writeL2Settings(dir, { live_send: true, live_send_on_at: new Date(t0).toISOString() }, t0);
  assert.equal(on.live_send, true);
  assert.equal(L.readL2Settings(dir, t0 + 30 * 3600 * 1000).live_send, true, 'still on a day later');
  const off = L.writeL2Settings(dir, { live_send: false }, t0);
  assert.equal(off.live_send, false);
  assert.equal(L.readL2Settings(dir, t0 + 60 * 1000).live_send, false, 'a saved off stays off');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'listings2-settings.json'), 'utf8')).live_send, false);
  // atomic: no temp files are left behind, and the file is always whole JSON
  for (let i = 0; i < 20; i++) L.writeL2Settings(dir, { reese_can_list: i % 2 === 0, live_send: false });
  assert.deepEqual(fs.readdirSync(dir).filter(function (f) { return /tmp/.test(f); }), []);
  assert.doesNotThrow(function () { JSON.parse(fs.readFileSync(path.join(dir, 'listings2-settings.json'), 'utf8')); });
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'xrt-listings2.js'), 'utf8'), /fs\.renameSync\(tmp, file\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('a category that does not allow auto-accept goes out with Best Offer on and no auto-accept amount, and the card says so', function () {
  const rec = F.buildRecord(3185);
  const settings = { unsupported_categories: [String(rec.listing.category_id)] };
  const p = L.buildPayload(rec, { settings: settings });
  assert.equal(p.best_offer.enabled, true);
  assert.equal(p.best_offer.auto_accept_price, null);
  assert.equal(p.best_offer.left_off, true);
  assert.equal(p.best_offer.would_be, 59.99);
  const xml = L.payloadToAddItemXml(p, {}, {});
  assert.match(xml, /<BestOfferEnabled>true<\/BestOfferEnabled>/);
  assert.ok(!/BestOfferAutoAcceptPrice/.test(xml));
  const rv = L.reviewRecord(rec, { siblings: [], settings: settings });
  assert.match(rv.offer_left_off, /will be left off.*does not allow it in this category/);
  assert.equal(L.reviewRecord(rec, { siblings: [], settings: {} }).offer_left_off, '');
  const sent = L.withOfferLeftOff(L.buildPayload(rec, { settings: {} }));
  assert.equal(sent.best_offer.auto_accept_price, null);
  assert.equal(sent.best_offer.would_be, 59.99);
  assert.ok(!/BestOfferAutoAcceptPrice/.test(L.revisePriceXml('1', 400, null)));
});
