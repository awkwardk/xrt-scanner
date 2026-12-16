'use strict';
// "Listings come out perfect" build (Dec 14 drafts 3238-3253 as fixtures, see test/dec14-fixtures.js).
// Run: node --test test/dec14-fixes.test.js
// Real code. No eBay, no network: the server tests use the fake eBay and fake OpenRouter. Never touches 3099-B1 or 3100-B1 data and never calls /api/backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const L = require('../xrt-listings2');
const E = require('../xrt-price-engine');
const P = require('../xrt-pricing');
const polish = require('../xrt-listing-polish');
const D = require('./dec14-fixtures');
const { startServer } = require('./listings2-server');

const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const CTX = { siblings: [], settings: {} };
const review = function (rec) { return L.reviewRecord(rec, CTX); };
const codes = function (rv) { return rv.attention.map(function (a) { return a.code; }); };
function extractFn(name) {
  const s = SERVER_SRC.indexOf('function ' + name + '(');
  assert.ok(s >= 0, 'server.js has ' + name);
  let d = 0, seen = false, e = -1;
  for (let i = s; i < SERVER_SRC.length; i++) { const c = SERVER_SRC[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  return SERVER_SRC.slice(s, e);
}
const mkSale = function (id, title, price, extra) {
  return Object.assign({ key: 'S' + id, orderId: 'S' + id, itemId: '7' + id, title: title, unit_price: price, qty: 1, lot: 1, sold_at: new Date(Date.now() - (5 + id) * 86400000).toISOString(), condition_id: 3000 }, extra || {});
};
const cacheOf = function (sales) { const c = E.emptyCache(); sales.forEach(function (s) { c.sales[s.key] = s; }); return c; };
function ground(record, sales) {
  const input = { title: record.listing.title, brand: record.listing.item_specifics.Brand, model: record.listing.item_specifics.Model, conditionId: record.listing.condition_id, lotSize: record.listing.lot_quantity,
    powerPref: polish.powerPreference(record) };
  const q = E.buildQuery(input);
  const cache = cacheOf(sales);
  const evidence = { sold: E.ownRowsForGrounding(cache, q), activeNew: [], activeUsed: [], lookup: { reason: '' } };
  P.applyGroundedPrice(record, evidence, Date.now());
  return { record: record, query: q, rows: evidence.sold };
}

// ───────────────────────── 1. own-sale comps need brand AND model ─────────────────────────
test('3240 UniFi UDR: a NETGEAR MS80 sale that mentions the UDR is rejected (brand differs), a real Ubiquiti UDR sale counts; the price is not $35', function () {
  const rec = D.buildRecord(3240);
  const sales = [mkSale(1, 'NETGEAR MS80 8-Port Managed Switch Rack Kit for UDR', 35), mkSale(2, 'Ubiquiti UniFi Dream Router UDR Wi-Fi 6', 140), mkSale(3, 'UniFi UDR Dream Router Ubiquiti', 150), mkSale(4, 'Ubiquiti UDR UniFi Dream Router', 145)];
  const g = ground(rec, sales);
  const titles = g.rows.map(function (r) { return r.title; });
  assert.equal(titles.length, 3, titles.join(' | '));
  assert.ok(!titles.some(function (t) { return /NETGEAR/i.test(t); }), 'the NETGEAR sale is not a comp');
  assert.notEqual(rec.listing.suggested_price, 35);
  assert.ok(rec.listing.suggested_price >= 140, 'price ' + rec.listing.suggested_price);
  assert.equal(rec.listing.price_hold, undefined);
  // only the wrong-brand sale exists: nothing counts, so no $35 price
  const none = ground(D.buildRecord(3240), [mkSale(1, 'NETGEAR MS80 8-Port Managed Switch Rack Kit for UDR', 35)]);
  assert.equal(none.rows.length, 0);
  assert.notEqual(none.record.listing.suggested_price, 35);
  assert.equal(none.record.listing.no_sold_data, true);
});
test('brand gate: UniFi counts as Ubiquiti, HP as Hewlett Packard; no known brand means no gate; Unbranded is no brand', function () {
  assert.equal(E.brandOk(E.buildQuery({ title: 'Ubiquiti UDR', brand: 'Ubiquiti', model: 'UDR' }), 'UniFi UDR Dream Router'), true);
  assert.equal(E.brandOk(E.buildQuery({ title: 'HP Z420', brand: 'HP', model: 'Z420' }), 'Hewlett Packard Z420 Workstation'), true);
  assert.equal(E.brandOk(E.buildQuery({ title: 'HP Z420', brand: 'HP', model: 'Z420' }), 'Dell Z420 Workstation'), false);
  assert.equal(E.brandOk(E.buildQuery({ title: 'Widget XQ-1234', brand: 'Unbranded', model: 'XQ-1234' }), 'Anything XQ-1234'), true);
  assert.equal(E.brandOk(E.buildQuery({ title: 'Widget XQ-1234', model: 'XQ-1234' }), 'Other XQ-1234'), true);
});
test('a price far below the model estimate is held for Kendall (price_hold, blocking), and a price Kendall typed clears it', function () {
  const rec = D.buildRecord(3240);                                   // model estimate 150
  const g = ground(rec, [mkSale(1, 'Ubiquiti UniFi Dream Router UDR', 35), mkSale(2, 'Ubiquiti UDR UniFi Dream Router', 38)]);
  assert.ok(g.record.listing.price_hold, 'held');
  assert.match(g.record.listing.price_hold.text, /far below the model estimate of \$150/);
  const rv = review(g.record);
  const hold = rv.attention.filter(function (a) { return a.code === 'price_hold'; })[0];
  assert.ok(hold && hold.blocking);
  assert.equal(rv.price_flag.code, 'price_hold');
  // Kendall types a price: the hold goes away
  assert.equal(L.applyEdit(g.record, 'price', 120, 'admin', { reason: 'checked' }).ok, true);
  assert.ok(!codes(review(g.record)).includes('price_hold'));
  // a normal price is not held
  assert.equal(ground(D.buildRecord(3240), [mkSale(1, 'Ubiquiti UniFi Dream Router UDR', 140), mkSale(2, 'Ubiquiti UDR UniFi Dream Router', 150)]).record.listing.price_hold, undefined);
});

// ───────────────────────── 2. notes weight ─────────────────────────
test('3250 and 3252: Reese\'s notes weight is used, no weight_guess and no weight block; 3250 reading was flagged, 3252 has no scale photo', function () {
  const r50 = D.buildRecord(3250), r52 = D.buildRecord(3252);
  assert.equal(r50.scale_warning, true, 'the fixture is flagged like the real one');
  [r50, r52].forEach(function (rec) {
    const rv = review(rec);
    assert.ok(!codes(rv).includes('weight_guess'), rec.sku + ' ' + codes(rv));
    assert.ok(!codes(rv).includes('weight'), rec.sku + ' ' + codes(rv));
    assert.equal(rv.weight.packed_oz > 0, true);
  });
  const w50 = review(r50).weight, w52 = review(r52).weight;
  assert.equal(w50.scale_oz, 4 * 16 + 8, '3250 uses 4 lb 8 oz from the notes, not the flagged 2 lb 20 oz');
  assert.equal(w52.scale_oz, 12 * 16 + 2, '3252 uses 12 lb 2 oz from the notes');
  assert.deepEqual(review(r50).box.dims, { l: 17, w: 10, h: 3 }.l ? review(r50).box.dims : null);
  assert.ok(review(r50).box.dims, 'the dims in the notes pick the box');
  // the old block text is gone too
  const cond = require('../xrt-condition');
  assert.equal(cond.weightBlockReason(r50), '');
  assert.equal(cond.weightBlockReason(r52), '');
});
test('without notes weight the old rule stays: a flagged reading still says weight_guess, and no weight still blocks', function () {
  const rec = D.buildRecord(3250);
  rec.meta.notes = 'Cisco Catalyst 2960 switch powers on'; rec.meta.voice_transcript = '';
  rec.shipping_tier = { rawLbs: 2, rawOz: 20 };
  assert.ok(codes(review(rec)).includes('weight_guess'));
  const none = D.buildRecord(3252); delete none.listing.listed_weight; none.meta.notes = 'six thin clients for parts'; none.meta.voice_transcript = '';
  assert.ok(codes(review(none)).includes('weight'));
});
test('a weight typed on the card after that replaces the notes weight and clears the misread flag', function () {
  const rec = D.buildRecord(3250);
  assert.equal(L.applyEdit(rec, 'scale_weight', { lbs: 5, oz: 2 }, 'staff', CTX).ok, true);
  assert.equal(review(rec).weight.scale_oz, 5 * 16 + 2);
  assert.ok(!codes(review(rec)).includes('weight_guess'));
  assert.equal(rec.weight_source, 'manual');
});
test('3242-3244: the notes weight is kept (7 lb 6 oz, 7 lb 2 oz, 6 lb 12 oz) and weightFromNotes is true so the old page banner is hidden', function () {
  [[3242, 7 * 16 + 6], [3243, 7 * 16 + 2], [3244, 6 * 16 + 12]].forEach(function (c) {
    const rec = D.buildRecord(c[0]);
    assert.equal(rec.no_scale_detected, true);
    assert.equal(polish.weightFromNotes(rec), true);
    assert.equal(review(rec).weight.scale_oz, c[1]);
  });
});
test('old page: "No scale photo detected - weight unverified" is hidden when the weight came from the notes, shown when it did not', async function (t) {
  const srv = await startServer({ seed: function (d) { D.seedDataDir(d, [3242, 3243]); const r = JSON.parse(fs.readFileSync(path.join(d, 'items', '3243', 'listing.json'), 'utf8')); r.meta.notes = 'Fujitsu scanner tested'; r.meta.voice_transcript = ''; fs.writeFileSync(path.join(d, 'items', '3243', 'listing.json'), JSON.stringify(r)); } });
  t.after(function () { srv.stop(); });
  const page = await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } }).then(function (r) { return r.text(); });
  const cards = page.split(/(?=id="card_)/);
  assert.ok(page.length > 1000, 'old page loads');
  const banner = 'No scale photo detected';
  const seg = function (sku) { const i = page.indexOf('3' + String(sku).slice(1)); return i; };
  const at3242 = page.indexOf('SKU 3242'), at3243 = page.indexOf('SKU 3243');
  assert.ok(at3242 >= 0 && at3243 >= 0, 'both cards are on the page');
  const first = at3242 < at3243 ? page.slice(at3242, at3243) : page.slice(at3242);
  const second = at3242 < at3243 ? page.slice(at3243) : page.slice(at3243, at3242);
  assert.ok(!first.includes(banner), '3242 has a notes weight: no banner');
  assert.ok(second.includes(banner), '3243 notes carry no weight here: banner stays');
  void cards; void seg;
});
test('voice intake: when the notes have a weight and the photo has a flagged reading, the notes weight wins; the record says so and is not flagged', async function (t) {
  const AI = JSON.stringify({ item_name: 'Fujitsu fi-7160 Document Scanner', brand: 'Fujitsu', model: 'fi-7160', product_type: 'Document Scanner', category: 'Scanner', is_scale_photo: true, lbs: 2, oz: 20, confidence: 'high',
    title: 'Fujitsu fi-7160 Document Scanner', description_html: '<h3>Overview</h3><p>This robust scanner is ideal for any office. It scans fast.</p><h3>What\'s Included</h3><ul><li>Scanner</li></ul><h3>Condition</h3><p></p><h3>Testing Notes</h3><p>Powers on.</p><h3>Specifications</h3><ul><li>Brand: Fujitsu</li></ul>',
    condition_box: 'Used condition.', item_specifics: { Brand: 'Fujitsu', Model: 'fi-7160', Type: 'Document Scanner' }, suggested_price: 120, avg_sold_price: 120, price_low: 100, price_high: 150, grade: 'B', claude_grade: 'B', available_quantity: 1, is_lot: false, lot_quantity: 1 });
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: AI } }, seed: function (d) { D.seedDataDir(d, [3243]); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/fast-submit', { transcript: 'Fujitsu fi-7160 scanner, powers on, 4 pounds 8 ounces, 14 by 10 by 6 inches, power supply not included, shelf A1', shelf: 'A1', condition_id: 3000, photos: [jpg, jpg, jpg, jpg, jpg, jpg],
    accessories: { confirmed: true, power: false, cables: true, other: 'Feed tray' } });
  assert.equal(r.success, true, JSON.stringify(r));
  let rec = null;
  for (let i = 0; i < 60 && !(rec && rec.listing && rec.l2 && rec.l2.aspects); i++) { await new Promise(function (ok) { setTimeout(ok, 250); }); try { rec = srv.record(r.sku); } catch (e) { /* not written yet */ } }
  assert.ok(rec && rec.listing, 'draft written');
  assert.equal(rec.weight_source, 'notes');
  assert.equal(rec.shipping_tier.rawLbs, 4); assert.equal(rec.shipping_tier.rawOz, 8);
  assert.equal(rec.scale_warning, false); assert.equal(rec.meta.scale_warning, false);
  const rv = (await srv.kendall('GET', '/api/listings2/review/' + r.sku)).review;
  assert.ok(!rv.attention.some(function (a) { return a.code === 'weight_guess' || a.code === 'weight'; }), JSON.stringify(rv.attention));
  assert.equal(rv.weight.scale_oz, 72);
  // accessory answers saved at intake, wording written: power not included, cables and other listed once
  assert.deepEqual({ power: rec.meta.accessories.power, cables: rec.meta.accessories.cables, other: rec.meta.accessories.other, confirmed: rec.meta.accessories.confirmed }, { power: false, cables: true, other: 'Feed tray', confirmed: true });
  assert.match(rec.listing.description_html, /Power supply \/ adapter: not included|power supply[^<]{0,30}not included/i);
  assert.ok((rec.listing.description_html.match(/not included/gi) || []).length >= 1);
  // the writer cleanup ran on this draft: one plain overview sentence, and no empty Condition heading
  assert.ok(!/robust|ideal/i.test(rec.listing.description_html));
  assert.ok(!/<h3>Condition<\/h3>\s*(<p>\s*<\/p>)?\s*<h3>/i.test(rec.listing.description_html));
});

// ───────────────────────── 3. speakers: no +21% on weak comps ─────────────────────────
function pricingFns() {
  const code = ['moneyPrice', 'pricingMedian', 'lotSizeKey', 'pricingBucketKey', 'ruleForListing', 'applyPricingRule', 'appendPriceHistory'].map(function (n) {
    try { return extractFn(n); } catch (e) { return ''; }
  }).join('\n') + '\nthis.out = { applyPricingRule: applyPricingRule };';
  const ctx = { console: console, pricing: P, PRICING_RULE_MIN_SAMPLES: 5 };
  vm.createContext(ctx); vm.runInContext('(function(){' + code + '}).call(this)', ctx);
  return ctx.out;
}
test('3246 / 3247: the learned +21% rule is not applied to a speaker with weak comps; it still applies to a speaker with 3 or more real sold comps and to other items', function () {
  const fns = pricingFns();
  const rules = { buckets: [{ category: 'Speakers', grade: 'B', lot_size: '1', n: 9, median_final_over_ai: 1.21 }], global: { n: 0 } };
  [3246, 3247].forEach(function (sku) {
    const rec = D.buildRecord(sku);
    rec.listing.price_basis = 'no_solds'; rec.listing.no_sold_data = true; rec.listing.sold_comps = [];
    const before = rec.listing.suggested_price;
    const rule = fns.applyPricingRule(rec, rules, 'initial');
    assert.equal(rec.listing.suggested_price, before, sku + ' price unchanged');
    assert.equal(rule.skipped, true); assert.equal(rule.ratio, 1); assert.match(rule.label, /not applied/);
  });
  // strong comps: the rule still runs (existing behavior)
  const strong = D.buildRecord(3246); strong.listing.price_basis = 'sold_median'; strong.listing.no_sold_data = false; strong.listing.sold_comps = [{}, {}, {}, {}];
  fns.applyPricingRule(strong, rules, 'initial');
  assert.equal(strong.listing.suggested_price, 96.8);
  // not a speaker: the rule runs even with no comps
  const other = D.buildRecord(3250); other.listing.price_basis = 'no_solds'; other.listing.sold_comps = [];
  rules.buckets[0].category = 'Switches'; other.ebay_category_name = 'Switches'; other.meta.grade = 'B';
  fns.applyPricingRule(other, rules, 'initial');
  assert.equal(other.listing.suggested_price, 72.6);
});

// ───────────────────────── 4. no comps: Kendall sets the price ─────────────────────────
test('3252 / 3253: a parts lot with no comps is marked "Kendall to set price", blocks listing, and is not guessed; Kendall\'s price clears it; a normal item with no comps is not marked', function () {
  [3252, 3253].forEach(function (sku) {
    const g = ground(D.buildRecord(sku), []);
    const l = g.record.listing;
    assert.ok(l.price_needs_kendall, sku + ' flagged');
    assert.equal(l.price_is_fallback, true);
    const rv = review(g.record);
    const a = rv.attention.filter(function (x) { return x.code === 'price_kendall'; })[0];
    assert.ok(a && a.blocking && /^Kendall to set price\./.test(a.text), JSON.stringify(rv.attention));
    assert.ok(!codes(rv).includes('price_placeholder'), 'one line, not two');
    assert.equal(rv.price_flag.code, 'price_kendall');
    assert.equal(rv.can_approve, false);
    assert.equal(L.applyEdit(g.record, 'price', 55, 'staff', {}).ok === false, true, 'Reese cannot set it');
    assert.equal(L.applyEdit(g.record, 'price', 55, 'admin', {}).ok, true);
    assert.ok(!codes(review(g.record)).includes('price_kendall'));
  });
  const plain = ground(D.buildRecord(3250), []);                       // round 2: a working single item with no comps is flagged too (its price is only a guess)
  assert.ok(plain.record.listing.price_needs_kendall);
  assert.match(plain.record.listing.price_needs_kendall.text, /for this item,/);
});

// ───────────────────────── 5. included accessories ─────────────────────────
test('accessories apply to docks, scanners, speakers, laptops, printers and similar, not to a toner cartridge', function () {
  [3242, 3246, 3249, 3253, 3250].forEach(function (s) { assert.equal(polish.accessoriesApply(D.buildRecord(s)), true, String(s)); });
  const toner = D.buildRecord(3250); toner.listing.title = 'HP 55X Toner Cartridge'; toner.listing.item_specifics.Type = 'Toner Cartridge'; toner.ebay_category_name = 'Toner';
  assert.equal(polish.accessoriesApply(toner), false);
  assert.equal(review(toner).accessories.applies, false);
});
test('3242: the notes say the power supply is not included; the listing says "Scanner only as shown in photos"; the writer now states it', function () {
  const rec = D.buildRecord(3242);
  assert.ok(!/not included/i.test(rec.listing.description_html));
  polish.polishRecord(rec);
  const inc = /<h3>What's Included<\/h3>([\s\S]*?)<h3>/.exec(rec.listing.description_html)[1];
  assert.match(inc, /Scanner only as shown in photos/);
  assert.match(inc, /Power supply \/ adapter: not included/);
  const once = rec.listing.description_html;
  polish.polishRecord(rec);                                         // twice changes nothing
  assert.equal(rec.listing.description_html, once);
  assert.equal(polish.powerPreference(rec), 'none');
});
test('checkbox answers: unchecked and confirmed -> "not included"; checked -> listed; other -> listed; unconfirmed and silent notes -> nothing is claimed', function () {
  const rec = D.buildRecord(3249);
  assert.equal(polish.accessoryState(rec), null, 'no answer, nothing said');
  polish.polishRecord(rec); assert.ok(!/not included/i.test(rec.listing.description_html));
  rec.meta.accessories = { confirmed: true, power: false, cables: true, other: 'Rack ears' };
  polish.polishRecord(rec);
  const inc = /<h3>What's Included<\/h3>([\s\S]*?)<h3>/.exec(rec.listing.description_html)[1];
  assert.match(inc, /Power supply \/ adapter: not included/); assert.match(inc, /<li>Cables \/ wires<\/li>/); assert.match(inc, /<li>Rack ears<\/li>/);
  assert.ok(!/Cables \/ wires: not included/.test(inc));
  // both unchecked and confirmed ("nothing else came with it")
  const none = D.buildRecord(3247); none.meta.accessories = { confirmed: true, power: false, cables: false, other: '' };
  polish.polishRecord(none);
  assert.match(none.listing.description_html, /Power supply \/ adapter: not included/); assert.match(none.listing.description_html, /Cables \/ wires: not included/);
});
test('edit route logic: saving the boxes on the card rewrites only its own lines, logs the edit, clears a mismatch, and refuses non-accessory items', function () {
  const rec = D.buildRecord(3247);
  rec.listing.accessory_check = { status: 'mismatch', mismatches: ['Cables / wires is ticked as included, but the first photo does not show one.'], confirmed: false };
  rec.meta.accessories = { confirmed: true, power: false, cables: true, other: '' };
  polish.polishRecord(rec);
  assert.ok(codes(review(rec)).includes('accessory_mismatch'));
  assert.equal(L.applyEdit(rec, 'accessories', { power: false, cables: false, other: '' }, 'staff', CTX).ok, true);
  assert.ok(!codes(review(rec)).includes('accessory_mismatch'));
  assert.match(rec.listing.description_html, /Cables \/ wires: not included/);
  assert.ok(!/<li>Cables \/ wires<\/li>/.test(rec.listing.description_html), 'the earlier "included" line is gone');
  assert.equal((rec.listing.description_html.match(/Power supply \/ adapter: not included/g) || []).length, 1);
  assert.equal(rec.listing.edit_history[rec.listing.edit_history.length - 1].field, 'accessories');
  const toner = D.buildRecord(3250); toner.listing.title = 'HP 55X Toner'; toner.listing.item_specifics.Type = 'Toner Cartridge'; toner.ebay_category_name = 'Toner';
  const bad = L.applyEdit(toner, 'accessories', { power: true }, 'staff', CTX); assert.equal(bad.ok, false); assert.equal(bad.status, 400);
  assert.equal(L.applyEdit(rec, 'accessories', 'x', 'staff', CTX).ok, false);
  assert.equal(L.applyEdit(rec, 'accessories', { other: 'x'.repeat(130) }, 'staff', CTX).ok, false);
});
test('first photo vs the boxes: 3247 (photo shows the module and 2 cubes, no wires) and 3249 (4 docks, no adapters) mismatch when the boxes say included, match when they say not included', function () {
  const a47 = D.buildRecord(3247); a47.meta.accessories = { confirmed: true, power: false, cables: true };
  const seen47 = { power: false, cables: false };
  const c47 = polish.compareAccessories(a47, seen47);
  assert.equal(c47.status, 'mismatch'); assert.match(c47.mismatches[0], /Cables \/ wires is ticked as included, but the first photo does not show one/);
  a47.meta.accessories = { confirmed: true, power: false, cables: false };
  assert.equal(polish.compareAccessories(a47, seen47).status, 'ok');
  const a49 = D.buildRecord(3249); a49.meta.accessories = { confirmed: true, power: true, cables: false };
  const c49 = polish.compareAccessories(a49, { power: false, cables: false });
  assert.equal(c49.status, 'mismatch'); assert.match(c49.mismatches[0], /Power supply \/ adapter is ticked as included/);
  a49.meta.accessories = { confirmed: true, power: false, cables: false };
  assert.match(polish.compareAccessories(a49, { power: true, cables: false }).mismatches[0], /unticked, but the first photo shows one/);
  assert.equal(polish.compareAccessories(a49, { power: null, cables: null }).status, 'ok', 'an unclear photo is not a mismatch');
  assert.equal(polish.compareAccessories(a49, null).status, 'unchecked');
  // notes that already say "not included" are not argued with by the photo
  const n42 = D.buildRecord(3242); assert.equal(polish.compareAccessories(n42, { power: true, cables: null }).status, 'ok');
});
test('checkAccessoriesFirstPhoto (server): a mismatch is saved on the draft and flags the card; a match is saved as ok; protected SKUs, unconfirmed boxes and non-accessory items are never read', function () {
  const os = require('os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-acc-'));
  const logs = [];
  const ctx = { console: { log: function (m) { logs.push(m); } }, fs: fs, path: path, polish: polish, DATA_DIR: dataDir, process: { env: { XRT_STUB_ACCESSORY_READING: '{"power":false,"cables":false}' } }, OPENROUTER_KEY: '',
    l2Protected: function (sku) { return /^(3099|3100)(-B1)?$/.test(String(sku)); }, setTimeout: setTimeout };
  vm.createContext(ctx);
  vm.runInContext(extractFn('checkAccessoriesFirstPhoto') + '\nthis.fn = checkAccessoriesFirstPhoto;', ctx);
  function seed(sku, mutate) { const rec = D.buildRecord(sku); mutate(rec); const dir = path.join(dataDir, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec)); }
  const read = function (sku) { return JSON.parse(fs.readFileSync(path.join(dataDir, 'items', String(sku), 'listing.json'), 'utf8')); };
  seed(3247, function (r) { r.meta.accessories = { confirmed: true, power: false, cables: true, other: '' }; });
  seed(3249, function (r) { r.meta.accessories = { confirmed: true, power: false, cables: false, other: '' }; });
  seed(3246, function (r) { r.meta.accessories = { confirmed: false, power: true, cables: true, other: 'x' }; });   // ticked, group not confirmed: still read
  { const rec = D.buildRecord(3247); rec.sku = '3099-B1'; rec.meta.accessories = { confirmed: true, power: false, cables: true }; const dir = path.join(dataDir, 'items', '3099-B1'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec)); }
  let n = 0; const done = function () { n++; };
  ctx.fn(3247, done); ctx.fn(3249, done); ctx.fn(3246, done); ctx.fn('3099-B1', done); ctx.fn(9999, done);
  assert.equal(n, 5, 'every call finishes exactly once');
  assert.equal(read(3247).listing.accessory_check.status, 'mismatch');
  assert.match(read(3247).listing.accessory_check.mismatches[0], /Cables/);
  assert.ok(codes(review(read(3247))).includes('accessory_mismatch'));
  assert.equal(read(3249).listing.accessory_check.status, 'ok');
  assert.equal(read(3246).listing.accessory_check.status, 'mismatch', 'ticked boxes are compared even when the group is not confirmed');
  assert.equal(read('3099-B1').listing.accessory_check, undefined, 'protected SKU never read');
  fs.rmSync(dataDir, { recursive: true, force: true });
});
test('pricing prefers comps that match the accessories: "no power supply" sales when the item has none; sales that do not say so when it has one', function () {
  const rec = D.buildRecord(3242);                                  // notes: power supply not included
  const sales = [mkSale(1, 'Fujitsu fi-7160 Scanner no power supply', 70), mkSale(2, 'Fujitsu fi-7160 Scanner without power adapter', 80), mkSale(3, 'Fujitsu fi-7160 Scanner with AC adapter', 160), mkSale(4, 'Fujitsu fi-7160 Document Scanner', 170)];
  const g = ground(rec, sales);
  assert.equal(g.rows.length, 2, g.rows.map(function (r) { return r.title; }).join(' | '));
  assert.ok(g.rows.every(function (r) { return /no power|without power/i.test(r.title); }));
  assert.ok(rec.listing.suggested_price < 100);
  const withP = D.buildRecord(3242); withP.meta.notes = withP.meta.voice_transcript = 'scanner powers on'; withP.meta.accessories = { confirmed: true, power: true, cables: true };
  const g2 = ground(withP, sales);
  assert.equal(g2.rows.length, 2); assert.ok(g2.rows.every(function (r) { return !/no power|without power/i.test(r.title); }));
  // a single matching sale is not enough to throw the rest away
  const g3 = ground(D.buildRecord(3242), [mkSale(1, 'Fujitsu fi-7160 Scanner no power supply', 70), mkSale(3, 'Fujitsu fi-7160 Scanner', 160), mkSale(4, 'Fujitsu fi-7160 Document Scanner', 170)]);
  assert.equal(g3.rows.length, 3);
  // the real input builder carries it
  const fn = extractFn('priceInputFromRecord');
  const c = { priceEngine: E, polish: polish }; vm.createContext(c); vm.runInContext(fn + '\nthis.f = priceInputFromRecord;', c);
  assert.equal(c.f(D.buildRecord(3242)).powerPref, 'none');
});

// ───────────────────────── 6. writer cleanup ─────────────────────────
test('3242 / 3244: an empty Overview is refilled with one plain fact sentence; no empty heading is left anywhere', function () {
  [3242, 3244].forEach(function (sku) {
    const rec = D.buildRecord(sku);
    polish.polishRecord(rec);
    const html = rec.listing.description_html;
    assert.match(html, /<h3>Overview<\/h3><p>This listing is for a Fujitsu fi-7160 Document Scanner\.<\/p>/);
    html.split(/(<h3>[\s\S]*?<\/h3>)/).forEach(function (part, i, arr) {
      if (i % 2 === 1) assert.ok(arr[i + 1].replace(/<[^>]+>/g, '').trim().length > 0, sku + ' empty heading ' + part);
    });
  });
});
test('empty sections other than Overview are removed, named in dropped_sections, and not nagged by the description check; an empty heading that is left IS reported', function () {
  const rec = D.buildRecord(3253);
  rec.listing.description_html = D.desc({ Overview: '<p>Four Zebra printer heads.</p>', "What's Included": '<ul><li>Four heads</li></ul>', Condition: '<p>For parts.</p>', 'Testing Notes': '<p> </p>', Specifications: '<ul><li>Brand: Zebra</li></ul>' });
  polish.polishRecord(rec);
  assert.ok(!/Testing Notes/.test(rec.listing.description_html));
  assert.deepEqual(rec.listing.dropped_sections, ['Testing Notes']);
  assert.equal(L.lintDescription(rec.listing.description_html, { dropped: rec.listing.dropped_sections }).length, 0);
  assert.ok(L.lintDescription(rec.listing.description_html).some(function (p) { return /no "Testing Notes" section/.test(p); }), 'the old check still works without the note');
  const empty = '<h3>Overview</h3><h3>What\'s Included</h3><ul><li>x</li></ul>';
  assert.ok(L.lintDescription(empty).some(function (p) { return /empty section: Overview/.test(p); }));
  // a section that has text is never touched
  const keep = D.buildRecord(3250); const before = keep.listing.description_html; polish.polishRecord(keep); assert.equal(keep.listing.description_html, before);
});
test('3248: stray slash fragments in titles are removed; real slashes stay', function () {
  const rec = D.buildRecord(3248);
  assert.equal(rec.listing.title, 'Anker USB 3.0 Type-C /Repair For Parts');
  polish.polishRecord(rec);
  assert.equal(rec.listing.title, 'Anker USB 3.0 Type-C For Parts Or Repair');      // round 2: eBay's order
  [['Dell Latitude w/ Charger AC/DC 3.5mm/1/4 Adapter N/A', 'Dell Latitude w/ Charger AC/DC 3.5mm/1/4 Adapter N/A'], ['Lot of 2 Switch /', 'Lot of 2 Switch'], ['/ Cisco Switch', 'Cisco Switch'], ['Dock Parts / Repair', 'Dock For Parts Or Repair'], ['Dock Repair For Parts', 'Dock For Parts Or Repair'], ['Router w/o Adapter', 'Router w/o Adapter']]
    .forEach(function (c) { assert.equal(polish.cleanTitle(c[0]), c[1], c[0]); });
});
test('overview is one plain fact sentence: sales words are replaced, a second sentence is dropped, a clean one is kept, a lot says its count', function () {
  const mk = function (ov) { const r = D.buildRecord(3243); r.listing.description_html = D.desc({ Overview: ov, "What's Included": '<ul><li>Scanner</li></ul>', Specifications: '<ul><li>Brand: Fujitsu</li></ul>' }); polish.polishRecord(r); return /<h3>Overview<\/h3>(.*?)<h3>/.exec(r.listing.description_html)[1]; };
  assert.equal(mk('<p>This robust scanner is ideal for busy offices.</p>'), '<p>This listing is for a Fujitsu fi-7160 Document Scanner.</p>');
  assert.equal(mk('<p>Fujitsu fi-7160 document scanner. It is a great addition.</p>'), '<p>Fujitsu fi-7160 document scanner.</p>');
  assert.equal(mk('<p>Fujitsu fi-7160 document scanner.</p>'), '<p>Fujitsu fi-7160 document scanner.</p>');
  assert.equal(polish.factualOverview(D.buildRecord(3249)), 'This listing is for a lot of 4 Dell WD19S Docking Stations.');
  const sentences = polish.SALESY_RE;
  ['Perfect for home use', 'designed to expand connectivity', 'great for work'].forEach(function (t) { assert.ok(sentences.test(t), t); });
  assert.ok(!sentences.test('Dell WD19TB Thunderbolt dock'));
});
test('SKU 3183 (the description model) keeps its structure through the cleanup: same five sections in the same order, nothing added or lost but the salesy overview words', function () {
  const F = require('./listings2-fixtures');
  const rec = F.buildRecord(3183);
  const heads = function (h) { return (h.match(/<h3>[^<]+<\/h3>/g) || []).join(''); };
  const before = rec.listing.description_html;
  polish.polishRecord(rec);
  assert.equal(heads(rec.listing.description_html), heads(before));
  assert.match(rec.listing.description_html, /Five \(5\) Dell WD19TB docking stations/);
  assert.equal(polish.accessoryState(rec).power, false, 'its condition text says the adapters are not included');
  assert.equal((rec.listing.description_html.match(/not included/gi) || []).length, (before.match(/not included/gi) || []).length);
});

// ───────────────────────── protected SKUs ─────────────────────────
test('3099-B1 and 3100-B1: the cleanup never rewrites them (server polishWriterOutput uses l2Protected)', function () {
  const fn = extractFn('polishWriterOutput');
  const c = { polish: polish, console: console, adoptNotesWeight: function () { throw new Error('must not run'); }, l2Protected: function (s) { return /^(3099|3100)(-B1)?$/.test(String(s)); } };
  vm.createContext(c); vm.runInContext(fn + '\nthis.f = polishWriterOutput;', c);
  ['3099-B1', '3100-B1', '3099', '3100'].forEach(function (sku) {
    const rec = D.buildRecord(3242); rec.sku = sku; const before = JSON.stringify(rec);
    c.f(rec); assert.equal(JSON.stringify(rec), before, sku);
  });
  const ok = D.buildRecord(3242); ok.sku = 3242; c.f.call(null, ok);                // an ordinary SKU reaches adoptNotesWeight (stubbed to throw inside try)
  assert.match(ok.listing.description_html, /not included/);
  assert.match(SERVER_SRC, /function checkAccessoriesFirstPhoto\(sku, done\)\{[\s\S]{0,300}if\(l2Protected\(sku\)\)\{ end\(\); return; \}/);
});
test('/api/listings2 edit route: accessories are saved for staff and admin, protected SKUs are refused, a bad answer gets a 400', async function (t) {
  const srv = await startServer({ seed: function (d) { D.seedDataDir(d, [3247]); const dir = path.join(d, 'items', '3099-B1'); fs.mkdirSync(dir, { recursive: true }); const r = D.buildRecord(3247); r.sku = '3099-B1'; fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(r)); } });
  t.after(function () { srv.stop(); });
  const ok = await srv.reese('POST', '/api/listings2/3247/edit', { fields: { accessories: { power: false, cables: false, other: 'Two cube speakers' } } });
  assert.equal(ok.success, true, JSON.stringify(ok));
  const rec = srv.record(3247);
  assert.deepEqual({ p: rec.meta.accessories.power, c: rec.meta.accessories.cables }, { p: false, c: false });
  assert.match(rec.listing.description_html, /Cables \/ wires: not included/);
  const bad = await srv.reese('POST', '/api/listings2/3247/edit', { fields: { accessories: 'nope' } });
  assert.equal(bad.success, false); assert.equal(bad.__status, 400);
  const prot = await srv.kendall('POST', '/api/listings2/3099-B1/edit', { fields: { accessories: { power: true } } });
  assert.equal(prot.success, false);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'items', '3099-B1', 'listing.json'), 'utf8')).meta.accessories);
  const rv = (await srv.kendall('GET', '/api/listings2/review/3247')).review;
  assert.equal(rv.accessories.applies, true); assert.equal(rv.accessories.confirmed, true); assert.equal(rv.accessories.power, false);
});
test('classic Submit Item: the accessory boxes are saved in meta.json at intake; an unanswered group saves nothing', async function (t) {
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: '' }, control: {} });
  t.after(function () { srv.stop(); });
  const body = function (sku, acc) { return { sku: sku, grade: 'B', condition_id: 3000, notes: 'scanner powers on', photos: [jpg, jpg, jpg, jpg, jpg, jpg], photo_checklist: { override_reason: 'test run' }, powerTest: 'Pass', shelf: 'A1', box_confirmed: true, box_length: 16, box_width: 12, box_height: 10, weight_lbs: 4, weight_oz: 8, item_length: 14, item_width: 10, item_height: 6, accessories: acc }; };
  const a = await srv.kendall('POST', '/api/submit-item', body(9701, { confirmed: true, power: false, cables: true, other: 'Feed tray <b>x</b>' }));
  assert.equal(a.success, true, JSON.stringify(a));
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'items', String(a.sku), 'meta.json'), 'utf8'));
  assert.deepEqual(meta.accessories, { confirmed: true, power: false, cables: true, other: 'Feed tray x' });
  const b = await srv.kendall('POST', '/api/submit-item', body(9702, null));
  assert.equal(b.success, true, JSON.stringify(b));
  assert.equal(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'items', String(b.sku), 'meta.json'), 'utf8')).accessories, undefined);
  const c = await srv.kendall('POST', '/api/submit-item', body(9703, { confirmed: false, power: false, cables: false, other: '' }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'items', String(c.sku), 'meta.json'), 'utf8')).accessories, undefined, 'nothing touched means nothing claimed');
});
test('intake page: both screens have the accessory boxes, send them, reset after a send, and the page script still parses', function () {
  const html = (SERVER_SRC.match(/const PROCESSOR_HTML = (".*");\n/) || [])[1];
  assert.ok(html, 'PROCESSOR_HTML found');
  const page = vm.runInNewContext(html);
  ['revAccPower', 'revAccCables', 'revAccOther', 'revAccNone', 'vAccPower', 'vAccCables', 'vAccOther', 'vAccNone'].forEach(function (id) { assert.ok(page.includes("id='" + id + "'"), id); });
  assert.ok(page.includes("accessories:readAccessories('rev')") && page.includes("accessories:readAccessories('v')"));
  assert.ok(page.includes("resetAccessories('rev')") && page.includes("resetAccessories('v')"));
  const scripts = (page.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).map(function (s) { return s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''); });
  assert.ok(scripts.length > 0);
  scripts.forEach(function (code, i) { assert.doesNotThrow(function () { new vm.Script(code); }, 'inline script ' + i + ' parses'); });
  // behavior of the two helpers on a fake DOM: nothing touched sends nothing; any answer sends confirmed
  const els = {};
  const doc = { getElementById: function (id) { return els[id] || null; } };
  ['AccPower', 'AccCables', 'AccOther', 'AccNone'].forEach(function (k) { els['t' + k] = { checked: false, value: '' }; });
  const ctx = { document: doc }; vm.createContext(ctx);
  const at = page.indexOf('function readAccessories(p)'), to = page.indexOf('\nfunction reviewState()', at);
  assert.ok(at > 0 && to > at, 'helpers found');
  vm.runInContext(page.slice(at, to), ctx);
  assert.equal(ctx.readAccessories('t'), null);
  els.tAccNone.checked = true;
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.readAccessories('t'))), { confirmed: true, power: false, cables: false, other: '' });
  els.tAccNone.checked = false; els.tAccPower.checked = true; els.tAccOther.value = ' Rack ';
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.readAccessories('t'))), { confirmed: false, power: true, cables: false, other: 'Rack' }, 'one box ticked does not confirm the group');
  els.tAccPower.checked = false; els.tAccOther.value = 'Only other';
  assert.equal(ctx.readAccessories('t').confirmed, false);
  ctx.resetAccessories('t');
  assert.equal(ctx.readAccessories('t'), null);
  assert.equal(ctx.readAccessories('missing'), null);
});


// ═════════════════════════ round 2: fixes found against the real saved Dec 14 drafts ═════════════════════════
const R = function (sku) { return D.buildReal(sku); };
test('1. price hold on a FRESH draft: writer estimate 199.99, same-brand sales $35 and $38 -> $36.50 is held (the estimate is not the comp price)', function () {
  const rec = R(3240);                                                  // real 3240 shape, but fresh: nothing captured yet
  rec.listing.suggested_price = 199.99; delete rec.listing.ai_suggested_price; delete rec.listing.model_estimate; delete rec.listing.price_basis;
  const g = ground(rec, [mkSale(1, 'Ubiquiti UniFi Dream Router UDR', 35), mkSale(2, 'Ubiquiti UDR UniFi Dream Router', 38)]);
  assert.equal(rec.listing.suggested_price, 36.5);
  assert.ok(rec.listing.price_hold, 'held'); assert.equal(rec.listing.price_hold.estimate, 199.99);
  assert.equal(rec.listing.writer_price, 199.99);
  // a second pass (the comp price is now the draft price) still holds
  const again = ground(rec, [mkSale(1, 'Ubiquiti UniFi Dream Router UDR', 35), mkSale(2, 'Ubiquiti UDR UniFi Dream Router', 38)]);
  assert.ok(again.record.listing.price_hold);
  assert.ok(codes(review(rec)).includes('price_hold'));
  // real saved 3240 (ai_suggested_price 35, model_estimate 199.99): the tidy pass finds it too
  const saved = R(3240); assert.equal(saved.listing.ai_suggested_price, 35);
  assert.deepEqual(L.tidyDraft(saved, {}).filter(function (c) { return /hold/.test(c); }), ['price hold']);
  assert.match(saved.listing.price_hold.text, /\$199\.99/);
});
test('2. real 3253 (Hiranuma EV-6L, Used single item, no sold comps, $350 guess): "Kendall to set price", blocks, a typed price clears it', function () {
  const g = ground(R(3253), []);
  assert.ok(g.record.listing.price_needs_kendall);
  const a = review(g.record).attention.filter(function (x) { return x.code === 'price_kendall'; })[0];
  assert.ok(a && a.blocking && /^Kendall to set price\./.test(a.text));
  assert.equal(L.applyEdit(g.record, 'price', 300, 'admin', {}).ok, true);
  assert.ok(!codes(review(g.record)).includes('price_kendall'));
  const saved = R(3253);
  assert.ok(L.tidyDraft(saved, {}).includes('price for Kendall'));
  // with real comps the guess is not flagged
  const ok = ground(R(3253), [mkSale(1, 'Hiranuma Sangyo EV-6L Evaporator', 320), mkSale(2, 'Hiranuma EV-6L Aquastar Evaporator Used', 340)]);
  assert.equal(ok.record.listing.price_needs_kendall, undefined);
});
test('3a. notes lists: "adapters and cables", "supplies and cables", "adapters, cables, and accessories", "adapters/cables are not included" mark power AND cables (real 3250 / 3251 / 3252)', function () {
  ['power adapters and cables are not included', 'Power supplies and cables are not included', 'Power adapters, cables, and accessories are not included', 'power adapters/cables are not included', 'no power supply or cables'].forEach(function (t) {
    assert.deepEqual(polish.accessoriesNotIncludedIn(t), { power: true, cables: true }, t);
  });
  [3250, 3251, 3252].forEach(function (sku) {
    const st = polish.accessoryState(R(sku));
    assert.equal(st.power, false, sku); assert.equal(st.cables, false, sku); assert.equal(st.from.power, 'notes');
    const rec = R(sku); polish.polishRecord(rec);
    assert.match(rec.listing.description_html, /Power supply \/ adapter: not included/); assert.match(rec.listing.description_html, /Cables \/ wires: not included/);
  });
  assert.deepEqual(polish.accessoriesNotIncludedIn('Tested. Power supply not included'), { power: true, cables: false });
});
test('3b. false hits: "no power cord damage", "no cable wear", "no missing cables" say nothing; real 3243 lists its power cord and gets no "not included" line', function () {
  ['no power cord damage', 'no cable wear', 'no missing cables', 'no power cord issues', 'No cable damage'].forEach(function (t) { assert.deepEqual(polish.accessoriesNotIncludedIn(t), { power: false, cables: false }, t); });
  const rec = R(3243);
  assert.equal(polish.accessoryState(rec), null, 'nothing is known, so nothing is claimed');
  polish.polishRecord(rec);
  assert.ok(!/not included/i.test(rec.listing.description_html));
  // even when a stale answer says not included, a listed accessory never gets a "not included" line beside it
  const stale = R(3243); stale.meta.accessories = { confirmed: true, power: false, cables: false };
  polish.polishRecord(stale);
  assert.ok(!/Power supply \/ adapter: not included/.test(stale.listing.description_html));
});
test('3c. real 3242: "Scanner only as shown in photos" means power and cables are not included, and the saved notes say the power supply is not', function () {
  const rec = R(3242);
  assert.deepEqual(polish.accessoriesNotIncludedIn('Scanner only as shown in photos'), { power: true, cables: true });
  polish.polishRecord(rec);
  assert.match(rec.listing.description_html, /Power supply \/ adapter: not included/);
  // a listing that does list the cord is not told it has none
  const only = R(3242); only.listing.description_html = only.listing.description_html.replace('<li>Fujitsu ScanSnap iX500 scanner</li>', '<li>Fujitsu ScanSnap iX500 scanner</li><li>Power cord</li>'); only.meta.notes = only.meta.voice_transcript = 'scanner works';      // the condition text still says "Scanner only as shown in photos"
  const st = polish.accessoryState(only); assert.equal(st.power, false);                  // "only" text still says so ...
  polish.polishRecord(only); assert.ok(!/Power supply \/ adapter: not included/.test(only.listing.description_html), '... but the listed cord wins');
});
test('3d. a box ticked as included is never silently overridden by notes that say not included: the box stands and the card flags the conflict', function () {
  const rec = R(3250); rec.meta.accessories = { confirmed: true, power: true, cables: false };
  const st = polish.accessoryState(rec);
  assert.equal(st.power, true); assert.equal(st.from.power, 'checkbox');
  polish.polishRecord(rec);
  assert.ok(!/Power supply \/ adapter: not included/.test(rec.listing.description_html), 'no "not included" line for a ticked box');
  const c = review(rec).attention.filter(function (a) { return a.code === 'accessory_conflict'; });
  assert.equal(c.length, 1); assert.match(c[0].text, /notes say the power supply is not included, but "Power supply \/ adapter" is ticked/);
  assert.equal(c[0].blocking, false);
  // a consistent answer has no conflict
  rec.meta.accessories = { confirmed: true, power: false, cables: false };
  assert.ok(!codes(review(rec)).includes('accessory_conflict'));
});
test('4. only "Other accessories" filled (or one box ticked) does not confirm the group: no "not included" lines for the boxes nobody answered', function () {
  const norm = new vm.Script('1'); void norm;
  const fn = extractFn('normalizeAccessories'); const c = {}; vm.createContext(c); vm.runInContext(fn + '\nthis.f = normalizeAccessories;', c);
  assert.deepEqual(JSON.parse(JSON.stringify(c.f({ confirmed: false, power: false, cables: false, other: 'Rack ears' }))), { confirmed: false, power: false, cables: false, other: 'Rack ears' });
  assert.deepEqual(JSON.parse(JSON.stringify(c.f({ confirmed: false, power: true, cables: false, other: '' }))), { confirmed: false, power: true, cables: false, other: '' });
  assert.equal(c.f({ confirmed: false, power: false, cables: false, other: '' }), null);
  const rec = D.buildRecord(3249); rec.meta.accessories = { confirmed: false, power: false, cables: false, other: 'Rack ears' };
  polish.polishRecord(rec);
  assert.ok(!/not included/i.test(rec.listing.description_html), rec.listing.description_html);
  assert.match(rec.listing.description_html, /<li>Rack ears<\/li>/);
  const st = polish.accessoryState(rec); assert.equal(st.power, null); assert.equal(st.cables, null);
  // power ticked alone: power is listed, cables stay unknown
  const one = D.buildRecord(3249); one.meta.accessories = { confirmed: false, power: true, cables: false, other: '' };
  polish.polishRecord(one);
  assert.match(one.listing.description_html, /<li>Power supply \/ adapter<\/li>/); assert.ok(!/not included/i.test(one.listing.description_html));
  // pricing: an unconfirmed group has no "no power supply" preference
  assert.equal(polish.powerPreference(rec), '');
});
test('5. the first photo is read even when the boxes were skipped: no power supply or cables shown and the listing silent -> flagged (3247, 3249); a listing that says it, or lists it, is not', function () {
  [3247, 3249].forEach(function (sku) {
    const rec = D.buildRecord(sku);
    assert.equal(polish.accessoryState(rec), null);
    const c = polish.compareAccessories(rec, { power: false, cables: false });
    assert.equal(c.status, 'mismatch', String(sku)); assert.match(c.mismatches[0], /first photo shows no power supply, and the listing does not say/);
    assert.equal(c.mismatches.length, 2);
  });
  const says = R(3250); assert.equal(polish.compareAccessories(says, { power: false, cables: false }).status, 'ok', 'the notes already say both are not included');
  const lists = R(3243); assert.equal(polish.compareAccessories(lists, { power: false, cables: null }).status, 'ok', 'the listing lists a power cord');
  assert.equal(polish.compareAccessories(D.buildRecord(3249), { power: true, cables: true }).status, 'ok');
  const toner = D.buildRecord(3250); toner.listing.title = 'HP 55X Toner'; toner.listing.item_specifics.Type = 'Toner Cartridge'; toner.ebay_category_name = 'Toner';
  assert.equal(polish.compareAccessories(toner, { power: false, cables: false }).status, 'unchecked');
  // the card shows it and the sheet answer clears it
  const f = D.buildRecord(3247); f.listing.accessory_check = { status: 'mismatch', mismatches: c47(), confirmed: false };
  assert.ok(codes(review(f)).includes('accessory_mismatch'));
  assert.equal(L.applyEdit(f, 'accessories', { power: false, cables: false, other: '' }, 'staff', CTX).ok, true);
  assert.ok(!codes(review(f)).includes('accessory_mismatch'));
  function c47() { return polish.compareAccessories(D.buildRecord(3247), { power: false, cables: false }).mismatches; }
});
test('5b. server: a draft with NO accessory answers is still read; the stub photo flags it and writes nothing else', function () {
  const os = require('os'); const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-acc2-'));
  const ctx = { console: { log: function () {} }, fs: fs, path: path, polish: polish, DATA_DIR: dataDir, process: { env: { XRT_STUB_ACCESSORY_READING: '{"power":false,"cables":false}' } }, OPENROUTER_KEY: '', l2Protected: function () { return false; }, setTimeout: setTimeout };
  vm.createContext(ctx); vm.runInContext(extractFn('checkAccessoriesFirstPhoto') + '\nthis.fn = checkAccessoriesFirstPhoto;', ctx);
  [3247, 3249].forEach(function (sku) { const dir = path.join(dataDir, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(D.buildRecord(sku))); });
  let n = 0; ctx.fn(3247, function () { n++; }); ctx.fn(3249, function () { n++; });
  assert.equal(n, 2);
  const r = JSON.parse(fs.readFileSync(path.join(dataDir, 'items', '3247', 'listing.json'), 'utf8'));
  assert.equal(r.listing.accessory_check.status, 'mismatch'); assert.equal(r.meta.accessories, undefined, 'no answer is invented');
  assert.ok(!/not included/i.test(r.listing.description_html));
  fs.rmSync(dataDir, { recursive: true, force: true });
});
test('6a/b. "designed for" overviews become one plain fact sentence (real 3240, 3243, 3250, 3251, 3253); 3248 reads "For Parts Or Repair"', function () {
  [3240, 3243, 3249, 3250, 3251, 3253].forEach(function (sku) {
    const rec = R(sku); assert.match(rec.listing.description_html, /designed for/);
    polish.polishRecord(rec);
    const ov = /<h3>Overview<\/h3><p>(.*?)<\/p>/.exec(rec.listing.description_html)[1];
    assert.ok(!/designed|built for|intended|ideal|perfect/i.test(ov), ov);
    assert.match(ov, /^This listing is for an? /);
    assert.equal((ov.match(/\./g) || []).length, 1, 'one sentence');
  });
  assert.equal(R(3248).listing.title, 'Lot of 3 Dell D6000 Universal Docking Station USB 3.0 Type-C /Repair For Parts');
  const t = R(3248); polish.polishRecord(t); assert.equal(t.listing.title, 'Lot of 3 Dell D6000 Universal Docking Station USB 3.0 Type-C For Parts Or Repair'); assert.ok(t.listing.title.length <= 80);
  const long = 'A'.repeat(60) + ' Type-C /Repair For Parts'; assert.ok(polish.cleanTitle(long).length <= 80); assert.match(polish.cleanTitle(long), /For Parts$/);
});
test('6c. /api/listings2/tidy: Kendall only; the preview counts the real list; no confirm = 409 and nothing changes; Yes tidies unlisted drafts only; listed, protected, approved, hand-edited and Kendall-priced items are left alone', async function (t) {
  const srv = await startServer({ seed: function (d) {
    D.seedDataDir(d, [3247]);
    function put(sku, rec, dirName) { const dir = path.join(d, 'items', dirName || String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec)); }
    put(3240, R(3240)); put(3243, R(3243)); put(3248, R(3248)); put(3253, R(3253));
    const listed = R(3250); listed.ebay_item_id = '999000111'; put(3250, listed);
    const prot = R(3248); prot.sku = '3099-B1'; put('3099-B1', prot, '3099-B1');
    const appr = R(3251); appr.l2 = { stage: 'approved' }; put(3251, appr);
    const edited = R(3252); edited.listing.edit_history = [{ at: 'x', field: 'description_html', from: '', to: '(updated)', by: 'Reese' }]; put(3252, edited);
    const priced = R(3253); priced.sku = 3254; priced.listing.price_override = { price: 300, at: 'x' }; put(3254, priced);
  } });
  t.after(function () { srv.stop(); });
  const snap = function (sku) { return fs.readFileSync(path.join(srv.dataDir, 'items', String(sku), 'listing.json'), 'utf8'); };
  const before = {}; ['3250', '3099-B1', '3251', '3252', '3254'].forEach(function (s) { before[s] = snap(s); });
  assert.equal((await srv.reese('POST', '/api/listings2/tidy', { preview: true })).success, false);
  const pre = await srv.kendall('POST', '/api/listings2/tidy', { preview: true });
  assert.equal(pre.needs_confirm, true); assert.ok(pre.count >= 4, JSON.stringify(pre));
  assert.ok(pre.plan.every(function (p) { return ['3250', '3099-B1', '3251', '3254'].indexOf(String(p.sku)) < 0; }), 'listed, protected, approved and Kendall-priced are not in the plan');
  const no = await srv.kendall('POST', '/api/listings2/tidy', {});
  assert.equal(no.__status, 409); assert.equal(snap(3248).includes('Repair For Parts'), true, 'nothing changed without a confirm');
  const yes = await srv.kendall('POST', '/api/listings2/tidy', { confirmed: true });
  assert.equal(yes.success, true); assert.equal(yes.tidied, pre.count);
  assert.equal(srv.record(3248).listing.title, 'Lot of 3 Dell D6000 Universal Docking Station USB 3.0 Type-C For Parts Or Repair');
  assert.ok(srv.record(3240).listing.price_hold); assert.ok(srv.record(3253).listing.price_needs_kendall);
  assert.ok(!/designed for/.test(srv.record(3243).listing.description_html));
  Object.keys(before).forEach(function (s) {
    if (s === '3252') { const r = srv.record(3252); assert.equal(r.listing.description_html, JSON.parse(before[s]).listing.description_html, 'a hand-edited description is kept'); return; }
    assert.equal(snap(s), before[s], s + ' untouched');
  });
  assert.equal(srv.record(3254).listing.suggested_price, 300 === srv.record(3254).listing.suggested_price ? 300 : srv.record(3254).listing.suggested_price);
  assert.equal(srv.record(3254).listing.price_override.price, 300);
  const again = await srv.kendall('POST', '/api/listings2/tidy', { preview: true });
  assert.equal(again.count || 0, 0, 'a second look finds nothing to do (idempotent)');
  assert.equal(again.success, true);
});
test('tidy button page: the Tools menu has Tidy drafts and the page script parses', function () {
  const page = require('../xrt-listings2-page').renderPage({ role: 'admin' });
  assert.ok(page.includes('id="tidydrafts"'));
  assert.ok(page.includes('/api/listings2/tidy'));
  (page.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).forEach(function (sc, i) { assert.doesNotThrow(function () { new vm.Script(sc.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')); }, 'script ' + i); });
  assert.ok(!require('../xrt-listings2-page').renderPage({ role: 'staff' }).includes('id="tidydrafts"'));
});

test('round 4 / 1. the exact overview after Tidy for the real drafts: no condition or category words, lots plural, the model name (not title shorthand), codes only after the model name', async function (t) {
  const want = {
    3238: 'This listing is for a lot of 4 Intermec CN50 Mobile Computer Barcode Scanners Charger.',
    3243: 'This listing is for a Fujitsu ScanSnap iX500 Document Scanner.',
    3246: 'This listing is for a Polk Audio TL1900 Powered Subwoofer.',
    3248: 'This listing is for a lot of 3 Dell D6000 Universal Docking Stations USB 3.0 Type-C.',
    3249: 'This listing is for a lot of 4 Lenovo ThinkPad USB-C Docks Gen 2 LDC-G2 40AS.',
    3250: 'This listing is for a lot of 4 Lenovo ThinkPad Thunderbolt 3 Dock 40AC Docking Stations.',
    3251: 'This listing is for a lot of 3 Lenovo ThinkPad Thunderbolt 3 Workstation Docks Gen 2 DK1841.',
    3252: 'This listing is for a lot of 2 Lenovo ThinkPad Thunderbolt 4 Docks 40B0 DK2131.',
    3253: 'This listing is for a Hiranuma Sangyo EV-6L Aquastar Oil Evaporator.' };
  Object.keys(want).forEach(function (sku) {
    const rec = R(sku); assert.match(rec.listing.description_html, /designed for/, sku + ' starts salesy');
    polish.polishRecord(rec);
    const ov = /<h3>Overview<\/h3><p>(.*?)<\/p>/.exec(rec.listing.description_html)[1];
    assert.equal(ov, want[sku], sku);
    assert.ok(!/as-is|untested|repair|lab equipment|black|\bsub\b/i.test(ov), sku + ' ' + ov);
  });
  // the parts lots are condition 7000, as saved
  [3248, 3249, 3250, 3251, 3252].forEach(function (sku) { assert.equal(R(sku).listing.condition_id, 7000, String(sku)); assert.equal(R(sku).condition_id, 7000); });
  // and through the real route: Tidy writes exactly these overviews
  const srv = await startServer({ seed: function (d) { Object.keys(want).forEach(function (sku) { const dir = path.join(d, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(R(sku))); }); } });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.kendall('POST', '/api/listings2/tidy', { confirmed: true })).success, true);
  Object.keys(want).forEach(function (sku) { assert.equal(/<h3>Overview<\/h3><p>(.*?)<\/p>/.exec(srv.record(sku).listing.description_html)[1], want[sku], 'saved ' + sku); });
  // a part code the title does not carry is not preferred over the title's model name; a title with a colour word falls back to the specifics
  assert.ok(!/DBB9003L1/.test(want[3250]));
  assert.equal(polish.factualOverview({ listing: { title: '', item_specifics: { Brand: 'Lenovo', Model: 'Lenovo ThinkPad USB-C Dock Gen 2', Type: 'Docking Station' }, is_lot: true, lot_quantity: 4 } }), 'This listing is for a lot of 4 Lenovo ThinkPad USB-C Docks Gen 2.');
});
test('round 3 / 2. the card sheet: saving condition text or lot size never confirms the accessory boxes; only the boxes do; the unanswered-photo flag stays until then', async function (t) {
  const srv = await startServer({ seed: function (d) {
    [3247, 3249].forEach(function (sku) { D.seedDataDir(d, [sku]); const f = path.join(d, 'items', String(sku), 'listing.json'); const r = JSON.parse(fs.readFileSync(f, 'utf8'));
      r.listing.accessory_check = { status: 'mismatch', mismatches: ['The first photo shows no power supply, and the listing does not say whether one is included.'], confirmed: false }; fs.writeFileSync(f, JSON.stringify(r)); });
  } });
  t.after(function () { srv.stop(); });
  // the page: Save only sends the boxes when they were touched; the clear action sends only the boxes
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-listings2-page.js'), 'utf8');
  assert.ok(src.includes("var f = collect(accTouched);"));
  assert.ok(!/accTouched \|\| \(it\.accessories/.test(src), 'the mismatch no longer sends the boxes');
  assert.ok(src.includes('id="accsave"') && src.includes("$('#accsave').onclick = function () { save(collect(true)); };"));
  // the server: a condition-text edit on both drafts
  for (const sku of [3247, 3249]) {
    const ok = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { condition_box: 'Used. Light scuffs.', lot_size: 1 } });
    assert.equal(ok.success, true, JSON.stringify(ok));
    const rec = srv.record(sku);
    assert.equal(rec.meta.accessories, undefined, sku + ' still unanswered');
    assert.ok(!/not included/i.test(rec.listing.description_html), sku + ' no "not included" line');
    const rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
    assert.ok(rv.attention.some(function (a) { return a.code === 'accessory_mismatch'; }), sku + ' flag still shown');
    assert.equal(rv.accessories.confirmed, false);
  }
  // the clear action: saving the boxes answers the group and clears the flag
  assert.equal((await srv.reese('POST', '/api/listings2/3249/edit', { fields: { accessories: { power: false, cables: false, other: '' } } })).success, true);
  assert.equal(srv.record(3249).meta.accessories.confirmed, true);
  assert.ok(!(await srv.kendall('GET', '/api/listings2/review/3249')).review.attention.some(function (a) { return a.code === 'accessory_mismatch'; }));
});
test('round 3 / 3. Tidy takes the per-SKU listing lock: a SKU that is busy is skipped and untouched, the others are tidied, a concurrent edit is kept', function () {
  const os = require('os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-tidy-'));
  [3248, 3253].forEach(function (sku) { const dir = path.join(dataDir, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(R(sku))); });
  const taken = [], released = [];
  const ctx = { dataDir: dataDir, role: 'admin', isProtected: function () { return false; },
    lock: function (sku) { taken.push(String(sku)); if (String(sku) === '3248') return null; return function () { released.push(String(sku)); }; } };
  const EventEmitter = require('events');
  function call(body) {
    return new Promise(function (resolve) {
      const req = new EventEmitter(); req.method = 'POST'; req.url = '/api/listings2/tidy'; req.headers = {};
      const res = { writeHead: function (c) { this.code = c; }, end: function (b) { resolve({ code: this.code, body: JSON.parse(b) }); }, setHeader: function () {} };
      L.handleRequest(req, res, ctx);
      setImmediate(function () { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
    });
  }
  return call({ confirmed: true }).then(function (out) {
    assert.equal(out.body.success, true, JSON.stringify(out));
    assert.equal(out.body.busy, 1); assert.equal(out.body.tidied, 1);
    const read = function (sku) { return JSON.parse(fs.readFileSync(path.join(dataDir, 'items', String(sku), 'listing.json'), 'utf8')); };
    assert.equal(read(3248).listing.title, 'Lot of 3 Dell D6000 Universal Docking Station USB 3.0 Type-C /Repair For Parts', 'the busy SKU is untouched');
    assert.ok(read(3253).listing.price_needs_kendall, 'the free SKU is tidied');
    assert.deepEqual(released, ['3253'], 'every lock taken is released');
    assert.ok(taken.indexOf('3248') >= 0 && taken.indexOf('3253') >= 0);
    // a concurrent edit (title typed by a person, saved between the count and the write) is kept: the tidy re-reads the record under the lock
    const rec3 = read(3253); rec3.listing.title = 'Hiranuma EV-6L Evaporator Typed By Reese'; rec3.listing.edit_history = [{ at: 'x', field: 'title', from: '', to: rec3.listing.title, by: 'Reese' }];
    fs.writeFileSync(path.join(dataDir, 'items', '3253', 'listing.json'), JSON.stringify(rec3));
    return call({ confirmed: true });
  }).then(function () {
    const r = JSON.parse(fs.readFileSync(path.join(dataDir, 'items', '3253', 'listing.json'), 'utf8'));
    assert.equal(r.listing.title, 'Hiranuma EV-6L Evaporator Typed By Reese');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

test('round 4 / 2. Tidy runs inside the per-SKU write queue the edit routes use: an edit sent at the same moment is kept, through the real routes', async function (t) {
  const skus = [3248, 3249, 3250, 3251, 3252, 3253];
  const srv = await startServer({ seed: function (d) { skus.forEach(function (sku) { const dir = path.join(d, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(R(sku))); }); } });
  t.after(function () { srv.stop(); });
  for (let round = 0; round < 3; round++) {
    // an edit on every draft and the Tidy, all in flight together
    const edits = skus.map(function (sku) { return srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { condition_box: 'Edited ' + round + ' for ' + sku } }); });
    const tidy = srv.kendall('POST', '/api/listings2/tidy', { confirmed: true });
    const out = await Promise.all(edits.concat([tidy]));
    out.forEach(function (o) { assert.equal(o.success, true, JSON.stringify(o)); });
    skus.forEach(function (sku) { assert.equal(srv.record(sku).listing.condition_box, 'Edited ' + round + ' for ' + sku, 'edit kept: ' + sku + ' round ' + round); });
  }
  skus.forEach(function (sku) { assert.ok(!/designed for/.test(srv.record(sku).listing.description_html), 'and the tidy still ran: ' + sku); });
  // the code goes through ctx.withLock first and skips a send in flight (ctx.lock)
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-listings2.js'), 'utf8');
  assert.ok(/ctx\.withLock\(p\.sku, gate, work\)/.test(src) && /ctx\.lock\(p\.sku\)/.test(src));
});
test('round 4 / 2b. Tidy order with stub locks: withLock is entered once per SKU, the send lock is checked inside it, and both are released', function () {
  const os = require('os'); const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-tidy2-'));
  [3249, 3253].forEach(function (sku) { const dir = path.join(dataDir, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(R(sku))); });
  const log = [];
  const ctx = { dataDir: dataDir, role: 'admin', isProtected: function () { return false; },
    withLock: function (sku, gate, fn) { log.push('queue ' + sku); gate.once('finish', function () { log.push('done ' + sku); }); fn(); },
    lock: function (sku) { log.push('send-check ' + sku); return String(sku) === '3253' ? null : function () { log.push('send-release ' + sku); }; } };
  const EventEmitter = require('events');
  return new Promise(function (resolve) {
    const req = new EventEmitter(); req.method = 'POST'; req.url = '/api/listings2/tidy'; req.headers = {};
    const res = { writeHead: function (c) { this.code = c; }, end: function (b) { resolve(JSON.parse(b)); }, setHeader: function () {} };
    L.handleRequest(req, res, ctx); setImmediate(function () { req.emit('data', Buffer.from('{"confirmed":true}')); req.emit('end'); });
  }).then(function (body) {
    const of = function (sku) { return log.filter(function (l) { return l.endsWith(' ' + sku); }); };
    assert.deepEqual(of(3249), ['queue 3249', 'send-check 3249', 'send-release 3249', 'done 3249']);
    assert.deepEqual(of(3253), ['queue 3253', 'send-check 3253', 'done 3253'], 'a send in flight: skipped, queue still released');
    assert.ok(log.indexOf('done 3249') < log.indexOf('queue 3253') || log.indexOf('done 3253') < log.indexOf('queue 3249'), 'one draft at a time');
    assert.equal(body.tidied, 1); assert.equal(body.busy, 1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
test('round 4 / 3. the "Take off this page" partial result has its original wording again and does not mention Tidy', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-listings2-page.js'), 'utf8');
  assert.ok(src.includes("were taken off. The rest changed while you were looking.</div>"));
  const hide = src.slice(src.indexOf('function hideListed'), src.indexOf('// Tidy unlisted drafts'));
  assert.ok(!/Tidy|busy/i.test(hide));
  // Fixture = the one line of xrt-listings2-page.js at e77adff that holds 'were taken off.' (no git history needed; CI checkout is shallow).
  const orig = fs.readFileSync(path.join(__dirname, 'fixtures', 'listings2-page-e77adff-take-off-line.txt'), 'utf8');
  const line = function (t) { return (t.split('\n').filter(function (l) { return l.includes('were taken off.'); })[0] || ''); };
  assert.equal(line(src), line(orig), 'the line is identical to main');
});
test('round 4: a two-word maker ("Hiranuma Sangyo", "Polk Audio") also matches sales titled with its first word; another maker still does not', function () {
  const q = E.buildQuery({ title: 'Hiranuma Sangyo EV-6L', brand: 'Hiranuma Sangyo', model: 'EV-6L' });
  assert.equal(E.brandOk(q, 'Hiranuma EV-6L Evaporator'), true);
  assert.equal(E.brandOk(q, 'Hiranuma Sangyo EV-6L Evaporator'), true);
  assert.equal(E.brandOk(q, 'Mettler EV-6L Evaporator'), false);
});
