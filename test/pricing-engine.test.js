'use strict';
// The shared pricing engine (xrt-price-engine.js): own sold history, fallback order, tightened active asks, the isolated external test.
// Run: node --test test/pricing-engine.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const E = require('../xrt-price-engine');

const NOW = Date.parse('2026-12-11T12:00:00Z');
const day = function (n) { return new Date(NOW - n * 86400000).toISOString(); };
const order = function (id, title, price, daysAgo, extra) {
  return Object.assign({ orderId: 'O' + id, creationDate: day(daysAgo), orderPaymentStatus: 'PAID', cancelStatus: { cancelState: 'NONE_REQUESTED' },
    lineItems: [{ lineItemId: 'L' + id, legacyItemId: '9' + id, sku: String(1000 + id), title: title, quantity: 1, lineItemCost: { value: String(price), currency: 'USD' } }] }, extra || {});
};

test('ordersToSales: unit price actually paid (accepted Best Offer included), cancelled/refunded/protected dropped', function () {
  const orders = [
    order(1, 'Cisco Catalyst 2960-24TT switch', 80, 5),
    order(2, 'Cisco Catalyst 2960-24TT switch', 90, 6, { lineItems: [{ lineItemId: 'L2', legacyItemId: '92', sku: 'A', title: 'Cisco Catalyst 2960-24TT switch', quantity: 1, lineItemCost: { value: '100.00' }, discountedLineItemCost: { value: '72.00' } }] }),   // the accepted offer
    order(3, 'Cisco Catalyst 2960-24TT switch', 60, 7, { cancelStatus: { cancelState: 'CANCELED' } }),
    order(4, 'Cisco Catalyst 2960-24TT switch', 60, 8, { orderPaymentStatus: 'FULLY_REFUNDED' }),
    order(5, 'Dell WD19S dock', 100, 9, { lineItems: [{ lineItemId: 'L5', legacyItemId: '95', sku: '3099-B1', title: 'Dell WD19S dock', quantity: 2, lineItemCost: { value: '100.00' } }] }),
    order(6, 'Lot of 4 Dell WD19S docks', 200, 10, { lineItems: [{ lineItemId: 'L6', legacyItemId: '96', sku: '7', title: 'Lot of 4 Dell WD19S docks', quantity: 2, lineItemCost: { value: '400.00' } }] })
  ];
  const sales = E.ordersToSales({ orders: orders }, function (li) { return li.sku === 'A' ? { conditionId: 7000 } : null; }, function (li) { return li.sku === '3099-B1'; });
  assert.equal(sales.length, 3, 'cancelled, fully refunded and the protected SKU are not sales');
  const byItem = {}; sales.forEach(function (s) { byItem[s.itemId] = s; });
  assert.equal(byItem['91'].unit_price, 80);
  assert.equal(byItem['92'].unit_price, 72, 'the discounted (accepted-offer) price, not the list price');
  assert.equal(byItem['92'].condition_id, 7000, 'condition comes from the local record when XRT knows it');
  assert.equal(byItem['96'].unit_price, 200, '400 for 2 lots = 200 each');
  assert.equal(byItem['96'].lot, 4);
});

test('mergeSales: the same order line is never stored twice', function () {
  const cache = E.emptyCache();
  const s = E.ordersToSales({ orders: [order(1, 'Cisco Catalyst 2960-24TT', 80, 5), order(2, 'Cisco Catalyst 2960-24TT', 90, 6)] });
  assert.deepEqual(E.mergeSales(cache, s), { added: 2, duplicates: 0 });
  assert.deepEqual(E.mergeSales(cache, s), { added: 0, duplicates: 2 });
  assert.equal(Object.keys(cache.sales).length, 2);
});

function fakeFulfillment(total, opts) {
  opts = opts || {};
  const all = []; for (let i = 0; i < total; i++) all.push(order(i + 1, 'Cisco Catalyst 2960-24TT switch', 50 + (i % 40), 1 + (i % 700)));
  const calls = [];
  return {
    calls: calls,
    fetchPage: function (p, cb) {
      calls.push(p);
      const q = new URL('https://x' + p).searchParams;
      const limit = parseInt(q.get('limit'), 10), offset = parseInt(q.get('offset'), 10);
      if (opts.failAtOffset != null && offset >= opts.failAtOffset && !opts.failed) { opts.failed = true; return cb(null, 500, { errors: [{ message: 'x' }] }); }
      cb(null, 200, { total: all.length, orders: all.slice(offset, offset + limit) });
    }
  };
}

test('backfill: 450 orders in pages of 200 (3 pages), window fixed at the start and inside two years, limit never over 200', function (t, done) {
  const f = fakeFulfillment(450); const cache = E.emptyCache(); let saves = 0;
  E.backfill(cache, { fetchPage: f.fetchPage, save: function () { saves++; } }, { now: NOW, delayMs: 0 }, function (err, bf) {
    assert.equal(err, null);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every(function (p) { return /limit=200&/.test(p); }));
    assert.deepEqual(f.calls.map(function (p) { return /offset=(\d+)/.exec(p)[1]; }), ['0', '200', '400']);
    const filter = decodeURIComponent(/filter=([^&]+)/.exec(f.calls[0])[1]);
    const m = /creationdate:\[([^.]+\.\d+Z)\.\.([^\]]+)\]/.exec(filter);
    assert.ok(Date.parse(m[1]) >= NOW - 730 * 86400000, 'not beyond two years');
    assert.ok(f.calls.every(function (p) { return decodeURIComponent(/filter=([^&]+)/.exec(p)[1]) === filter; }), 'the same window on every page');
    assert.equal(bf.status, 'done'); assert.equal(bf.added, 450); assert.equal(saves, 3, 'saved after every page');
    assert.equal(Object.keys(cache.sales).length, 450);
    done();
  });
});

test('backfill is idempotent: running it again adds nothing; a failed page resumes where it stopped without re-reading earlier pages', function (t, done) {
  const opts = { failAtOffset: 200 };
  const f = fakeFulfillment(450, opts); const cache = E.emptyCache(); const deps = { fetchPage: f.fetchPage, save: function () {} };
  E.backfill(cache, deps, { now: NOW, delayMs: 0 }, function (err, bf) {
    assert.ok(err, 'the second page failed');
    assert.equal(bf.status, 'running'); assert.equal(bf.offset, 200); assert.equal(Object.keys(cache.sales).length, 200);
    const before = f.calls.length;
    E.backfill(cache, deps, { now: NOW + 1000, delayMs: 0 }, function (err2, bf2) {
      assert.equal(err2, null);
      assert.deepEqual(f.calls.slice(before).map(function (p) { return /offset=(\d+)/.exec(p)[1]; }), ['200', '400'], 'resumed at offset 200');
      assert.equal(bf2.status, 'done'); assert.equal(Object.keys(cache.sales).length, 450);
      const again = f.calls.length;
      E.backfill(cache, deps, { now: NOW + 2000, delayMs: 0 }, function (err3, bf3) {
        assert.equal(err3, null);
        assert.equal(bf3.added, 0); assert.equal(bf3.duplicates, 450, 'every line was already there');
        assert.equal(Object.keys(cache.sales).length, 450);
        assert.equal(f.calls.length - again, 3);
        done();
      });
    });
  });
});

test('syncRecent only asks for orders since the last sync', function (t, done) {
  const f = fakeFulfillment(5); const cache = E.emptyCache(); cache.synced_at = day(3);
  E.syncRecent(cache, { fetchPage: f.fetchPage, save: function () {} }, { now: NOW }, function (err) {
    assert.equal(err, null);
    const filter = decodeURIComponent(/filter=([^&]+)/.exec(f.calls[0])[1]);
    const from = Date.parse(/creationdate:\[([^.]+\.\d+Z)/.exec(filter)[1]);
    assert.ok(from >= NOW - 18 * 86400000 && from <= NOW - 16 * 86400000, 'about 17 days back (last sync plus 14 days of overlap), not two years: ' + new Date(from).toISOString());
    done();
  });
});

function cacheOf(rows) { const c = E.emptyCache(); E.mergeSales(c, E.ordersToSales({ orders: rows }, function (li) { return li.sku === 'P' ? { conditionId: 7000 } : li.sku === 'U' ? { conditionId: 3000 } : null; })); return c; }
test('findOwnSolds: close matches only, lot size and parts-vs-working never mixed, match count + date range reported', function () {
  const c = cacheOf([
    order(1, 'Cisco Catalyst 2960-24TT Switch', 80, 10, { lineItems: [{ lineItemId: 'a', legacyItemId: '1', sku: 'U', title: 'Cisco Catalyst 2960-24TT Switch', quantity: 1, lineItemCost: { value: '80' } }] }),
    order(2, 'Cisco Catalyst 2960-24TT Switch', 100, 400, { lineItems: [{ lineItemId: 'b', legacyItemId: '2', sku: 'U', title: 'Cisco Catalyst 2960-24TT Switch', quantity: 1, lineItemCost: { value: '100' } }] }),
    order(3, 'Cisco Catalyst 2960-24TT Switch for parts', 20, 20, { lineItems: [{ lineItemId: 'c', legacyItemId: '3', sku: 'P', title: 'Cisco Catalyst 2960-24TT Switch for parts', quantity: 1, lineItemCost: { value: '20' } }] }),
    order(4, 'Lot of 3 Cisco Catalyst 2960-24TT Switch', 210, 30, { lineItems: [{ lineItemId: 'd', legacyItemId: '4', sku: 'x', title: 'Lot of 3 Cisco Catalyst 2960-24TT Switch', quantity: 1, lineItemCost: { value: '210' } }] }),
    order(5, 'Dell Latitude 7490 laptop', 300, 12)
  ]);
  const used = E.findOwnSolds(c, E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 3000 }), { now: NOW });
  assert.equal(used.count, 2); assert.equal(used.median, 90); assert.equal(used.low, 80); assert.equal(used.high, 100);
  assert.equal(used.level, 'exact'); assert.equal(used.to, day(10).slice(0, 10)); assert.equal(used.from, day(400).slice(0, 10));
  const parts = E.findOwnSolds(c, E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 7000 }), { now: NOW });
  assert.equal(parts.count, 1); assert.equal(parts.median, 20);
  const lot3 = E.findOwnSolds(c, E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 3000, lotSize: 3 }), { now: NOW });
  assert.equal(lot3.count, 1); assert.equal(lot3.median, 210);
  const none = E.findOwnSolds(c, E.buildQuery({ title: 'Cisco Catalyst 3750 switch', conditionId: 3000 }), { now: NOW });
  assert.equal(none.count, 0);
  const noModel = E.findOwnSolds(c, E.buildQuery({ title: 'Dell laptop', conditionId: 3000 }), { now: NOW });
  assert.equal(noModel.count, 0, 'no model number: nothing counts as a close match');
});

test('summarizeActives: accessories and wrong lot sizes ignored, outliers trimmed, labelled as asks', function () {
  const body = { itemSummaries: [
    { title: 'Cisco Catalyst 2960-24TT switch', price: { value: '70' }, conditionId: '3000' },
    { title: 'Cisco Catalyst 2960-24TT switch', price: { value: '75' }, conditionId: '3000' },
    { title: 'Cisco Catalyst 2960-24TT switch tested', price: { value: '80' }, conditionId: '3000' },
    { title: 'Cisco Catalyst 2960-24TT switch w/ rack', price: { value: '85' }, conditionId: '3000' },
    { title: 'Cisco Catalyst 2960-24TT switch', price: { value: '999' }, conditionId: '3000' },
    { title: 'Mounting bracket for Cisco Catalyst 2960-24TT', price: { value: '9' }, conditionId: '3000' },
    { title: 'Lot of 4 Cisco Catalyst 2960-24TT switch', price: { value: '300' }, conditionId: '3000' }
  ] };
  const s = E.summarizeActives(body, E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 3000 }));
  assert.ok(s.ignored >= 2, 'bracket and lot ignored: ' + JSON.stringify(s));
  assert.ok(s.median >= 75 && s.median <= 82, 'the 999 outlier did not drag the median: ' + s.median);
  assert.deepEqual([E.trimmedMedian([10, 11, 12, 13, 500]).median, E.trimmedMedian([10, 11, 12, 500]).median, E.trimmedMedian([5]).median], [11.5, 11.5, 5]);
});

test('active asks request: exact condition ids (7000 for parts), category, buyingOptions only with a category, US items', function () {
  const parts = E.activeAsksPath(E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 7000 }));
  assert.match(decodeURIComponent(parts), /conditionIds:\{7000\}/);
  assert.ok(!/buyingOptions/.test(decodeURIComponent(parts)), 'buyingOptions is a leaf-category filter: not sent without a category');
  assert.ok(!/category_ids/.test(parts));
  const used = E.activeAsksPath(E.buildQuery({ title: 'Cisco Catalyst 2960-24TT switch', conditionId: 3000, categoryId: '11116' }));
  const d = decodeURIComponent(used);
  assert.match(d, /conditionIds:\{3000\|4000\|5000\|6000\}/); assert.match(d, /buyingOptions:\{FIXED_PRICE\|BEST_OFFER\}/); assert.match(d, /category_ids=11116/); assert.match(d, /itemLocationCountry:US/);
  assert.match(decodeURIComponent(E.activeAsksPath(E.buildQuery({ title: 'x switch 2960', conditionId: 1000 }))), /conditionIds:\{1000\|1500\|1750\}/);
  assert.ok(E.productResearchUrl('Cisco 2960-24TT', { now: NOW }).indexOf('keywords=Cisco%202960-24TT') > 0);
});

function run(input, deps) { return new Promise(function (resolve) { E.priceFor(input, Object.assign({ now: NOW }, deps), function (e, r) { resolve(r); }); }); }
const ASKS = { itemSummaries: [{ title: 'Cisco Catalyst 2960-24TT switch', price: { value: '70' }, conditionId: '3000' }, { title: 'Cisco Catalyst 2960-24TT switch', price: { value: '90' }, conditionId: '3000' }] };
const SOLD = cacheOf([order(1, 'Cisco Catalyst 2960-24TT Switch', 60, 10), order(2, 'Cisco Catalyst 2960-24TT Switch', 64, 20), order(3, 'Cisco Catalyst 2960-24TT Switch', 68, 30)]);
const IN = { title: 'Cisco Catalyst 2960-24TT switch', conditionId: 3000 };

test('Tier order: own sold history wins over asks; asks are the labelled fallback; error and empty are explicit, never a price', async function () {
  const asks = function (p, cb) { cb(null, 200, ASKS); };
  const own = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: asks, env: {} });
  assert.equal(own.source, 'xrt_sold_history'); assert.equal(own.price, 64); assert.equal(own.source_label, 'XRT sold history'); assert.equal(own.confidence, 'ok');
  assert.match(own.comp_summary, /3 of XRT's own sales/); assert.equal(own.own.count, 3); assert.ok(own.product_research_url.indexOf('/sh/research') > 0);
  const fallback = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: asks, env: {} });
  assert.equal(fallback.source, 'active_asks'); assert.equal(fallback.price, 80); assert.equal(fallback.source_label, 'Active asks (low confidence)'); assert.equal(fallback.confidence, 'low');
  const err = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function (p, cb) { cb(null, 403, {}); }, env: {} });
  assert.equal(err.source, 'lookup_error'); assert.equal(err.price, null); assert.match(err.comp_summary, /Check by hand/);
  const netErr = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function (p, cb) { cb(new Error('socket hang up')); }, env: {} });
  assert.equal(netErr.source, 'lookup_error'); assert.equal(netErr.price, null);
  const empty = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function (p, cb) { cb(null, 200, { itemSummaries: [] }); }, env: {} });
  assert.equal(empty.source, 'no_data'); assert.equal(empty.price, null);
  const slow = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function () { /* never answers */ }, activeTimeoutMs: 30, env: {} });
  assert.equal(slow.source, 'lookup_error'); assert.match(slow.comp_summary, /timed out/);
  const ownEvenIfBrowseDown = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: function (p, cb) { cb(null, 500, {}); }, env: {} });
  assert.equal(ownEvenIfBrowseDown.source, 'xrt_sold_history', 'own history needs no eBay call');
  assert.equal((await run({ title: '' }, { soldCache: function () { return SOLD; }, env: {} })).source, 'lookup_error');
});

test('scanVerdict: a price decides KEEP / LOT / RECYCLE; error, empty, timeout and no price are CHECK, never KEEP', function () {
  const v = function (price, source) { return E.scanVerdict({ price: price, source: source || 'xrt_sold_history' }, 30, 8); };
  assert.deepEqual([v(64), v(30), v(12), v(7.99), v(8)], ['KEEP', 'KEEP', 'LOT', 'RECYCLE', 'LOT']);
  assert.equal(v(null, 'lookup_error'), 'CHECK'); assert.equal(v(null, 'no_data'), 'CHECK'); assert.equal(v(0, 'xrt_sold_history'), 'CHECK');
  assert.equal(v(500, 'lookup_error'), 'CHECK', 'even a stray price with an error source is CHECK');
  assert.equal(E.scanVerdict(null, 30, 8), 'CHECK'); assert.equal(E.scanVerdict(undefined), 'CHECK');
});

test('external sold-comps test hook: OFF without both env vars; ON it is its own field and never changes the price or source', async function () {
  assert.equal(E.externalConfig({}), null); assert.equal(E.externalConfig({ SOLD_COMPS_API_URL: 'https://x/y' }), null); assert.equal(E.externalConfig({ SOLD_COMPS_API_KEY: 'k' }), null);
  const env = { SOLD_COMPS_API_URL: 'https://sold-comps.test/api/sold', SOLD_COMPS_API_KEY: 'secret-key-1' };
  const seen = [];
  const externalGet = function (url, headers, cb) { seen.push({ url: url, headers: headers }); cb(null, 200, { results: [{ sold_price: 40 }, { price: { value: '44' } }, { soldPrice: '60' }, { total: 0 }] }); };
  const off = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: {}, externalGet: externalGet });
  assert.equal(off.external_sold_test, undefined); assert.equal(seen.length, 0, 'never called while off');
  const on = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: env, externalGet: externalGet });
  assert.equal(seen.length, 1); assert.equal(seen[0].headers.Authorization, 'Bearer secret-key-1');
  assert.ok(!/ebay/i.test(JSON.stringify(Object.keys(seen[0].headers))), 'no eBay credential header');
  assert.equal(on.external_sold_test.count, 3); assert.equal(on.external_sold_test.median, 44); assert.equal(on.external_sold_test.error, '');
  assert.equal(on.price, 64, 'the price is still XRT own history'); assert.equal(on.source, 'xrt_sold_history');
  assert.ok(on.external_sold_test.at);
  // no own history and flag OFF: asks, not the external number
  const noOwn = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: env, externalGet: externalGet });
  assert.equal(noOwn.source, 'active_asks'); assert.equal(noOwn.price, 80); assert.equal(noOwn.external_sold_test.median, 44);
  // only the SEPARATE flag lets it set the price, and only when XRT has no sales
  const flagged = await run(IN, { soldCache: function () { return E.emptyCache(); }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: Object.assign({ SOLD_COMPS_API_USE_FOR_PRICE: '1' }, env), externalGet: externalGet });
  assert.equal(flagged.source, 'external_sold_flagged'); assert.equal(flagged.price, 44);
  const flaggedButOwn = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: Object.assign({ SOLD_COMPS_API_USE_FOR_PRICE: '1' }, env), externalGet: externalGet });
  assert.equal(flaggedButOwn.source, 'xrt_sold_history');
  // a failing external service is recorded in its own field and nothing else changes
  const down = await run(IN, { soldCache: function () { return SOLD; }, fetchActives: function (p, cb) { cb(null, 200, ASKS); }, env: env, externalGet: function (u, h, cb) { cb(null, 503, {}); } });
  assert.equal(down.external_sold_test.error, 'HTTP 503'); assert.equal(down.external_sold_test.median, null); assert.equal(down.price, 64); assert.deepEqual(down.errors, []);
});

// ── round 6 bug-hunt fixes ──
test('findOwnSolds: whole-word model match, accessories ignored, unknown condition never used for parts/new, lot in the title is a lot', function () {
  const E2 = require('../xrt-price-engine');
  const day = function (n) { return new Date(Date.now() - n * 86400000).toISOString(); };
  const mk = function (id, title, price, extra) { return Object.assign({ key: id, title: title, unit_price: price, qty: 1, lot: 1, sold_at: day(5), condition_id: null }, extra || {}); };
  const cache = E2.emptyCache();
  [mk('a', 'Lenovo ThinkPad T480s i7 laptop', 400), mk('b', 'AC Adapter Charger for Lenovo ThinkPad T480', 20), mk('c', 'Lenovo ThinkPad T480 laptop 8GB', 300), mk('d', 'Dell Latitude E5470 working', 150)].forEach(function (s) { cache.sales[s.key] = s; });
  const q = E2.buildQuery({ title: 'Lenovo ThinkPad T480' });
  const r = E2.findOwnSolds(cache, q);
  assert.strictEqual(r.count, 1); assert.strictEqual(r.median, 300);
  // several tokens (model + CPU): the model token alone decides
  assert.strictEqual(E2.findOwnSolds(cache, E2.buildQuery({ title: 'Dell Latitude E5470 i5-6300U' })).count, 1);
  // a parts item is never priced from sales of unknown condition
  assert.strictEqual(E2.findOwnSolds(cache, E2.buildQuery({ title: 'Lenovo ThinkPad T480', conditionId: 7000 })).count, 0);
  // "Lot of 3" in a scanned title is a lot query, so single sales do not price it
  // Changed on purpose (round 8): a lot is no longer left unpriced when only other lot sizes sold. It is scaled per unit (300 x 3, minus 10%),
  // and it says so. It is never the single price.
  const lot3 = E2.findOwnSolds(cache, E2.buildQuery({ title: 'Lot of 3 Lenovo ThinkPad T480' }));
  assert.strictEqual(lot3.level, 'scaled'); assert.strictEqual(lot3.median, 810); assert.match(lot3.note, /^Scaled per unit: 1 sale of single units \(\$300\.00 each\) x 3, minus 10% lot discount\./);
});
test('syncRecent: a failed sync leaves the saved cache "done", so the next sync still runs', function () { return new Promise(function (done) {
  const E2 = require('../xrt-price-engine');
  const cache = E2.emptyCache(); cache.backfill = { status: 'done' }; cache.synced_at = new Date().toISOString();
  let last = null;
  E2.syncRecent(cache, { fetchPage: function (p, cb) { cb(new Error('boom')); }, save: function (c) { last = JSON.parse(JSON.stringify(c)); } }, { delayMs: 0 }, function (err) {
    assert.ok(err); assert.strictEqual(cache.backfill.status, 'done');
    assert.ok(!last || last.backfill.status === 'done');
    done();
  });
}); });
test('scanVerdict: active asks above the sell price are CHECK, not KEEP', function () {
  const E2 = require('../xrt-price-engine');
  assert.strictEqual(E2.scanVerdict({ price: 80, source: E2.SOURCE.ACTIVE }, 30, 8), 'CHECK');
  assert.strictEqual(E2.scanVerdict({ price: 80, source: E2.SOURCE.OWN }, 30, 8), 'KEEP');
  assert.strictEqual(E2.scanVerdict({ price: 5, source: E2.SOURCE.ACTIVE }, 30, 8), 'RECYCLE');
});

test('ordersToSales / mergeSales: partial refunds use the price kept, un-itemised partial refunds are not used, and an order cancelled or refunded after it was cached is removed', function () {
  const E2 = require('../xrt-price-engine');
  const mk = function (id, pay, cancel, extra) { return { orderId: id, creationDate: new Date().toISOString(), orderPaymentStatus: pay, cancelStatus: { cancelState: cancel || 'NONE_REQUESTED' }, lineItems: [Object.assign({ lineItemId: 'L' + id, legacyItemId: '1' + id, sku: 'S' + id, title: 'Cisco 2960 switch', quantity: 1, lineItemCost: { value: '100' } }, extra || {})] }; };
  const cache = E2.emptyCache();
  E2.mergeSales(cache, E2.ordersToSales({ orders: [mk('a', 'PAID'), mk('b', 'PAID'), mk('c', 'PAID')] }));
  assert.strictEqual(Object.keys(cache.sales).length, 3);
  // later: a is cancelled, b fully refunded, c partially refunded 30 (itemised), d partially refunded without detail
  const later = E2.ordersToSales({ orders: [mk('a', 'PAID', 'CANCELED'), mk('b', 'FULLY_REFUNDED'), mk('c', 'PARTIALLY_REFUNDED', null, { refunds: [{ amount: { value: '30' } }] }), mk('d', 'PARTIALLY_REFUNDED')] });
  assert.deepStrictEqual(later.map(function (x) { return x.unit_price; }), [70]);
  E2.mergeSales(cache, later);
  assert.deepStrictEqual(Object.keys(cache.sales).sort(), ['c|Lc'], 'a and b are gone');
  assert.strictEqual(cache.sales['c|Lc'].unit_price, 70, 'c now has the price kept after the refund');
});

test('findOwnSolds: a CPU name never outranks the product model (Latitude 5520, EliteDesk 800, OptiPlex 7080, PowerEdge R730); T480 vs T480s and accessories are still rejected', function () {
  const E2 = require('../xrt-price-engine');
  const d = function (n) { return new Date(Date.now() - n * 86400000).toISOString(); };
  const cacheOf = function (titles) { const c = E2.emptyCache(); titles.forEach(function (t, i) { c.sales['k' + i] = { key: 'k' + i, title: t[0], unit_price: t[1], qty: 1, lot: 1, sold_at: d(5 + i), condition_id: null }; }); return c; };
  const own = function (cache, title) { return E2.findOwnSolds(cache, E2.buildQuery({ title: title })); };
  // the CPU is not the match token
  assert.deepStrictEqual(E2.buildQuery({ title: 'Dell Latitude 5520 Laptop Intel Core i5-1135G7 8GB' }).tokens, ['latitude5520']);
  assert.deepStrictEqual(E2.buildQuery({ title: 'HP EliteDesk 800 G3 SFF i7-7700' }).tokens, ['elitedesk800']);
  assert.deepStrictEqual(E2.buildQuery({ title: 'Dell OptiPlex 7080 Ryzen 5 5600X' }).tokens, ['optiplex7080']);
  assert.deepStrictEqual(E2.buildQuery({ title: 'Dell PowerEdge R730 Xeon E5-2680 v4' }).tokens, ['r730']);
  assert.deepStrictEqual(E2.buildQuery({ title: 'Cisco Catalyst 2960X-24TS' }).tokens, ['2960x24ts'], 'a switch model that looks a little like a CPU is kept');
  assert.deepStrictEqual(E2.buildQuery({ title: 'Dell Latitude E5470 i5-6300U' }).tokens, ['e5470'], 'a Latitude E5470 is not a Xeon');
  // scanned title with a CPU matches the saved sale without it
  let r = own(cacheOf([['Dell Latitude 5520 Laptop i5', 310], ['Dell Latitude 5420 Laptop i5', 250]]), 'Dell Latitude 5520 Laptop Intel Core i5-1135G7 8GB');
  assert.strictEqual(r.count, 1); assert.strictEqual(r.median, 310);
  r = own(cacheOf([['HP EliteDesk 800 G3', 120], ['HP EliteDesk 800 G4 SFF', 180], ['HP EliteDesk 705 G3', 90]]), 'HP EliteDesk 800 G3 SFF i7-7700');
  assert.strictEqual(r.count, 1); assert.strictEqual(r.median, 120);
  // a saved sale that only shares the CPU is not a match
  assert.strictEqual(own(cacheOf([['Dell Inspiron 3593 i5-1135G7 laptop', 400]]), 'Dell Latitude 5520 Laptop Intel Core i5-1135G7 8GB').count, 0);
  // T480 vs T480s, and accessories, still rejected
  r = own(cacheOf([['Lenovo ThinkPad T480s i7 laptop', 400], ['AC Adapter Charger for Lenovo ThinkPad T480', 20], ['Lenovo ThinkPad T480 laptop 8GB i5', 300]]), 'Lenovo ThinkPad T480 i5-8350U');
  assert.strictEqual(r.count, 1); assert.strictEqual(r.median, 300);
});

// ── buyer username + ship-to name (Fulfillment: order.buyer.username, shippingStep.shipTo.fullName, buyer.buyerRegistrationAddress.fullName) ──
const orderWithBuyer = function (id, extra) {
  return Object.assign({ orderId: 'B' + id, creationDate: new Date(NOW - 5 * 86400000).toISOString(), orderPaymentStatus: 'PAID',
    lineItems: [{ lineItemId: 'LB' + id, legacyItemId: '7' + id, sku: 'S' + id, title: 'Cisco 2960 switch', quantity: 1, lineItemCost: { value: '50' } }] }, extra || {});
};
test('ordersToSales: buyer_username and buyer_name come from the documented fields; ship-to first, registration name second; blank when missing or redacted; no address, phone or email is kept', function () {
  const row = function (o) { return E.ordersToSales({ orders: [o] })[0]; };
  // ship-to name wins
  let r = row(orderWithBuyer(1, { buyer: { username: 'jane_doe', buyerRegistrationAddress: { fullName: 'Registered Name', email: 'a@b.c', primaryPhone: { phoneNumber: '5551234' }, contactAddress: { addressLine1: '1 Main St' } } },
    fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'Jane Q Doe', email: 'x@y.z', primaryPhone: { phoneNumber: '5559999' }, contactAddress: { addressLine1: '9 Elm St', city: 'Reno' } } } }] }));
  assert.strictEqual(r.buyer_username, 'jane_doe'); assert.strictEqual(r.buyer_name, 'Jane Q Doe');
  const flat = JSON.stringify(r);
  ['9 Elm', '1 Main', '5559999', '5551234', 'x@y.z', 'a@b.c', 'Reno'].forEach(function (leak) { assert.ok(flat.indexOf(leak) < 0, 'must not store ' + leak); });
  // no ship-to (e.g. fulfilled by eBay): the registration name
  r = row(orderWithBuyer(2, { buyer: { username: 'bob', buyerRegistrationAddress: { fullName: 'Bob Registered' } }, fulfillmentStartInstructions: [{ shippingStep: {} }] }));
  assert.strictEqual(r.buyer_name, 'Bob Registered');
  // ship-to name blank: falls back too
  r = row(orderWithBuyer(3, { buyer: { username: 'c', buyerRegistrationAddress: { fullName: 'Cy Reg' } }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: '  ' } } }] }));
  assert.strictEqual(r.buyer_name, 'Cy Reg');
  // omitted entirely, redacted (old orders have no fullName), or odd types: blank strings, no crash
  r = row(orderWithBuyer(4, {})); assert.strictEqual(r.buyer_username, ''); assert.strictEqual(r.buyer_name, '');
  r = row(orderWithBuyer(5, { buyer: { username: 'dee' }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { contactAddress: { city: 'Reno' } } } }] })); assert.strictEqual(r.buyer_username, 'dee'); assert.strictEqual(r.buyer_name, '');
  r = row(orderWithBuyer(6, { buyer: null, fulfillmentStartInstructions: [] })); assert.strictEqual(r.buyer_name, '');
  r = row(orderWithBuyer(7, { buyer: { username: 42, buyerRegistrationAddress: { fullName: { x: 1 } } }, fulfillmentStartInstructions: 'bad' })); assert.strictEqual(r.buyer_username, ''); assert.strictEqual(r.buyer_name, '');
});
test('mergeSales: a re-run fills in a missing buyer name on the stored row, is not counted as new, never overwrites, and never makes a second row', function () {
  const cache = E.emptyCache();
  const bare = E.ordersToSales({ orders: [orderWithBuyer(1), orderWithBuyer(2, { buyer: { username: 'keep_me' }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'Old Name' } } }] })] });
  assert.deepStrictEqual(E.mergeSales(cache, bare), { added: 2, duplicates: 0 });
  const again = E.ordersToSales({ orders: [
    orderWithBuyer(1, { buyer: { username: 'new_user' }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'New Name' } } }] }),
    orderWithBuyer(2, { buyer: { username: 'changed' }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'Different' } } }] })] });
  const m = E.mergeSales(cache, again);
  assert.deepStrictEqual(m, { added: 0, duplicates: 2, enriched: 1 });
  assert.strictEqual(Object.keys(cache.sales).length, 2);
  assert.strictEqual(cache.sales['B1|LB1'].buyer_username, 'new_user'); assert.strictEqual(cache.sales['B1|LB1'].buyer_name, 'New Name');
  assert.strictEqual(cache.sales['B2|LB2'].buyer_username, 'keep_me', 'a value already stored is never overwritten'); assert.strictEqual(cache.sales['B2|LB2'].buyer_name, 'Old Name');
  // a third run changes nothing
  assert.deepStrictEqual(E.mergeSales(cache, again), { added: 0, duplicates: 2 });
  // an old row that predates the fields (undefined) is filled too, and a later blank never erases
  cache.sales['B3|LB3'] = { key: 'B3|LB3', title: 't', unit_price: 5, sold_at: new Date().toISOString() };
  E.mergeSales(cache, E.ordersToSales({ orders: [orderWithBuyer(3, { buyer: { username: 'late' } })] }));
  assert.strictEqual(cache.sales['B3|LB3'].buyer_username, 'late');
  E.mergeSales(cache, E.ordersToSales({ orders: [orderWithBuyer(3)] }));
  assert.strictEqual(cache.sales['B3|LB3'].buyer_username, 'late');
});
test('backfill re-run enriches stored rows and reports how many (bf.enriched)', function () {
  const cache = E.emptyCache();
  const all = [orderWithBuyer(1), orderWithBuyer(2)];
  const withBuyer = all.map(function (o, i) { return Object.assign({}, o, { buyer: { username: 'u' + i }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'N' + i } } }] }); });
  const page = function (orders) { return function (p, cb) { cb(null, 200, { total: orders.length, offset: 0, limit: 200, orders: orders }); }; };
  return new Promise(function (resolve) {
    E.backfill(cache, { fetchPage: page(all), save: function () {} }, { now: NOW, delayMs: 0 }, function (err) {
      assert.ifError(err);
      E.backfill(cache, { fetchPage: page(withBuyer), save: function () {} }, { now: NOW, delayMs: 0, resume: false }, function (err2, bf) {
        assert.ifError(err2); assert.strictEqual(bf.added, 0); assert.strictEqual(bf.enriched, 2);
        assert.strictEqual(Object.keys(cache.sales).length, 2); assert.strictEqual(cache.sales['B2|LB2'].buyer_name, 'N1');
        resolve();
      });
    });
  });
});

// ───────────── round 8: lots scaled per unit, adapters, unknown condition, matching by spec ─────────────
const P8 = require('../xrt-pricing');
const mkSale = function (id, title, price, extra) {
  return Object.assign({ key: 'S' + id, orderId: 'S' + id, itemId: '6' + id, title: title, unit_price: price, qty: 1, lot: pricing8lot(title), sold_at: new Date(Date.now() - (5 + id) * 86400000).toISOString(), condition_id: null }, extra || {});
};
function pricing8lot(title) { const m = String(title).match(/\blot of (\d+)/i); return m ? parseInt(m[1], 10) : 1; }
const cache8 = function (sales) { const c = E.emptyCache(); sales.forEach(function (s) { c.sales[s.key] = s; }); return c; };
const own8 = function (cache, input) { return E.findOwnSolds(cache, E.buildQuery(input)); };
const ground8 = function (cache, input, extra) {
  const q = E.buildQuery(input);
  const l = Math.max(1, q.lot);
  return P8.groundPrice(Object.assign({ aiPrice: 0, conditionId: input.conditionId || 3000, isLot: l > 1, lotQty: l, solds: E.ownRowsForGrounding(cache, q), identityTokens: q.tokens, powerSupply: q.powerSupply, now: Date.now(),
    activeNew: [], activeUsed: [] }, extra || {}));
};

test('lot scaling: WD19S Lot of 2 priced from a Lot of 5 at $300 is $60 a unit, scaled, with the 10% lot discount and a note that says so', function () {
  const cache = cache8([mkSale(1, 'Lot of 5 Dell WD19S USB-C Docking Station 180W', 300)]);
  const input = { title: 'Lot of 2 Dell WD19S Docking Stations', brand: 'Dell', model: 'WD19S', conditionId: 3000, lotSize: 2 };
  const o = own8(cache, input);
  assert.equal(o.level, 'scaled'); assert.equal(o.scaled.per_unit_low, 60); assert.equal(o.scaled.per_unit_high, 60);
  assert.equal(o.median, 108);                                                  // 60 x 2 x 0.9
  assert.match(o.note, /^Scaled per unit: 1 sale of Lot of 5 \(\$60\.00 each\) x 2, minus 10% lot discount\.$/);
  const g = ground8(cache, input);
  assert.equal(g.price_basis, 'unit_x_lot_scaled'); assert.equal(g.suggested_price, 108);
  assert.match(g.price_note, /Scaled per unit: 1 sale of Lot of 5 \(\$60\.00 each\) x 2, minus 10% lot discount = \$108\.00/);
  assert.equal(g.no_sold_data, false); assert.ok(g.price_high <= 120);
  // the same lot size sold: that is used, not the scaling
  const same = cache8([mkSale(1, 'Lot of 5 Dell WD19S Docking Station', 300), mkSale(2, 'Lot of 2 Dell WD19S Docking Station', 130), mkSale(3, 'Lot of 2 Dell WD19S Docking Stations', 150)]);
  const o2 = own8(same, input); assert.equal(o2.level, 'close'); assert.equal(o2.count, 2); assert.equal(o2.median, 140);
  assert.equal(ground8(same, input).price_basis, 'lot_comps');
  // single sales exist: they come before other lot sizes (the existing per-unit rule)
  const withSingles = cache8([mkSale(1, 'Lot of 5 Dell WD19S Docking Station', 300), mkSale(2, 'Dell WD19S Docking Station', 70)]);
  assert.equal(ground8(withSingles, input).price_basis, 'unit_x_lot');
});
test('lot scaling: LA90PM130 Lot of 12 from seven "Lot of 25 ... w/ Power Cords" sales: kept (not an accessory), scaled to about $4.50 each x 12', function () {
  const prices = [99.99, 104.99, 109.99, 112.49, 114.99, 117.49, 119.99];
  const cache = cache8(prices.map(function (p, i) { return mkSale(i + 1, 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', p); }));
  const input = { title: 'Lot of 12 Dell LA90PM130 90W AC Adapters', brand: 'Dell', model: 'LA90PM130', conditionId: 3000, lotSize: 12 };
  const q = E.buildQuery(input);
  assert.equal(q.powerSupply, true); assert.equal(q.lot, 12);
  const o = own8(cache, input);
  assert.equal(o.count, 7); assert.equal(o.level, 'scaled');
  assert.equal(o.scaled.per_unit_low, 4); assert.equal(o.scaled.per_unit_high, 4.8);
  assert.match(o.note, /^Scaled per unit: 7 sales of Lot of 25 \(\$4\.00-\$4\.80 each\) x 12, minus 10% lot discount\.$/);
  assert.ok(o.median > 45 && o.median < 50, 'median ' + o.median);
  const g = ground8(cache, input);
  assert.equal(g.price_basis, 'unit_x_lot_scaled'); assert.ok(g.suggested_price > 45 && g.suggested_price < 50);
  assert.match(g.price_note, /Scaled per unit: 7 sales of Lot of 25 \(\$4\.00-\$4\.80 each\) x 12/);
  assert.ok(g.suggested_price <= 4.8 * 12 + 0.01, 'never above the best per-unit price x 12');
  // the old rule would have thrown these away as accessories: confirm the flag is what keeps them
  assert.equal(P8.isAccessoryTitle('Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', q.tokens, { powerSupply: false }), true);
  assert.equal(P8.isAccessoryTitle('Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', q.tokens, { powerSupply: true }), false);
});
test('accessories: a real adapter listing is kept, true accessories are still rejected for docks, laptops and adapters', function () {
  const reject = function (input, titles) {
    const q = E.buildQuery(input);
    titles.forEach(function (t) { assert.equal(E.ownRowsForGrounding(cache8([mkSale(1, t, 50)]), q).length, 0, 'rejected: ' + t); });
  };
  const keep = function (input, titles) {
    const q = E.buildQuery(input);
    titles.forEach(function (t) { assert.equal(E.ownRowsForGrounding(cache8([mkSale(1, t, 50)]), q).length, 1, 'kept: ' + t); });
  };
  reject({ title: 'Dell WD19S Docking Station', model: 'WD19S' }, ['Cooling Fan for Dell WD19S', 'Dell WD19S Dock Cover', 'Mounting Bracket for Dell WD19S Docking Station']);
  reject({ title: 'Dell Latitude 5520 Laptop', model: 'Latitude 5520' }, ['Power Cord for Dell Latitude 5520', 'AC Adapter for Dell Latitude 5520']);
  reject({ title: 'Lenovo ThinkPad T480 Laptop', model: 'T480' }, ['AC Adapter for Lenovo T480', 'Charger for Lenovo ThinkPad T480']);
  reject({ title: 'Dell LA90PM130 90W AC Adapter', model: 'LA90PM130' }, ['Cooling Fan for Dell LA90PM130 Adapter', 'Mounting Bracket LA90PM130 Adapter', 'Power Cord only LA90PM130', 'Cover Case for Dell LA90PM130 90W adapter']);
  keep({ title: 'Dell LA90PM130 90W AC Adapter', model: 'LA90PM130' }, ['Dell 90W AC Adapter LA90PM130 w/ Power Cord', 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', 'Dell LA90PM130 90W Charger Power Supply']);
  keep({ title: 'Dell WD19S Docking Station', model: 'WD19S' }, ['Dell WD19S Docking Station with 180W Power Adapter']);
});
test('unknown condition: a blank-condition NOS / sealed / brand new title is New, a plain blank sale is used only, "unsealed" and "not sealed" are not New', function () {
  const nos = mkSale(1, 'Dell WD19S Docking Station NOS', 120), plain = mkSale(2, 'Dell WD19S Docking Station', 80);
  const cache = cache8([nos, plain]);
  const base = { title: 'Dell WD19S Docking Station', brand: 'Dell', model: 'WD19S' };
  // Changed on purpose (PR #70 review): eBay leaves the condition blank on New items, so a plain blank own sale is New-compatible too (it no
  // longer sits out for New / New Open Box). Explicit Used and For Parts sales still do.
  const asNew = own8(cache, Object.assign({ conditionId: 1000 }, base));
  assert.equal(asNew.count, 2); assert.equal(asNew.median, 100); assert.deepEqual(asNew.condition_from_title, ['NOS']); assert.equal(asNew.blank_as_new, 1);
  const asUsed = own8(cache, Object.assign({ conditionId: 3000 }, base));
  assert.equal(asUsed.count, 1); assert.equal(asUsed.median, 80); assert.deepEqual(asUsed.condition_from_title, []);
  ['New Old Stock', 'Factory Sealed', 'Sealed', 'Brand New', 'New Open Box', 'NOS'].forEach(function (w) {
    assert.equal(P8.compFamily({ title: 'Dell WD19S Docking Station ' + w }), 'new', w);
  });
  ['Unsealed', 'Not Sealed', 'unsealed box', 'no longer sealed'].forEach(function (w) { assert.equal(P8.compFamily({ title: 'Dell WD19S Docking Station ' + w }), 'unknown', w); });
  assert.equal(P8.compFamily({ title: 'Dell WD19S NOS', conditionId: 3000 }), 'used', 'a real condition id wins over the title');
  // grounded price for a New item says where the condition came from
  const g = ground8(cache, Object.assign({ conditionId: 1000 }, base), { sealed: true });
  assert.equal(g.suggested_price, 100); assert.match(g.price_note, /Condition from title \(NOS\)/); assert.match(g.price_note, /1 sale with no condition recorded counted as New/);   // changed on purpose: the plain blank sale ($80) now counts for New too
  assert.doesNotMatch(ground8(cache, Object.assign({ conditionId: 3000 }, base)).price_note, /Condition from title/);
});
test('adapter spec fallback: under 3 exact matches, same brand + watts + volts + amps matches ("matched by spec"); never watts alone; not when 3 exact matches exist', function () {
  const input = { title: 'Dell LA90PM130 90W 19.5V 4.62A AC Adapter', brand: 'Dell', model: 'LA90PM130', conditionId: 1000 };
  const q = E.buildQuery(input);
  assert.deepEqual(q.spec, { brand: 'dell', watts: 90, volts: 19.5, amps: 4.62 });
  const cache = cache8([
    mkSale(1, 'Dell 01XMKR 90W 19.5V 4.62A NOS AC Adapter', 28),
    mkSale(2, 'Dell 90W AC Adapter 19.5V 3.34A NOS', 40),                // amps differ
    mkSale(3, 'Dell 90W Adapter 20V 4.5A NOS', 41),                      // volts and amps differ
    mkSale(4, 'HP 90W 19.5V 4.62A NOS Adapter', 42),                     // other brand
    mkSale(5, 'Dell 90W Charger NOS', 43)                                // watts alone
  ]);
  const o = E.findOwnSolds(cache, q);
  assert.equal(o.count, 1); assert.equal(o.by_spec, 1); assert.equal(o.median, 28); assert.deepEqual(o.condition_from_title, ['NOS']);
  const rows = E.ownRowsForGrounding(cache, q);
  assert.equal(rows.length, 1); assert.equal(rows[0].bySpec, true);
  const g = ground8(cache, input, { sealed: true });
  assert.equal(g.suggested_price, 28); assert.match(g.price_note, /1 sale matched by spec/);
  // three exact-model sales: no spec widening
  const exact = cache8([mkSale(1, 'Dell LA90PM130 90W Adapter NOS', 30), mkSale(2, 'Dell LA90PM130 90W Adapter NOS', 32), mkSale(3, 'Dell LA90PM130 90W Adapter NOS', 34), mkSale(4, 'Dell 01XMKR 90W 19.5V 4.62A NOS', 20)]);
  const o2 = E.findOwnSolds(exact, q); assert.equal(o2.count, 3); assert.equal(o2.by_spec, 0);
  // no spec on the item: no widening at all
  const noSpec = E.buildQuery({ title: 'Dell LA90PM130 90W AC Adapter', brand: 'Dell', model: 'LA90PM130', conditionId: 1000 });
  assert.equal(noSpec.spec, null); assert.equal(E.findOwnSolds(cache, noSpec).count, 0);
  // not a power supply: no spec matching even with numbers in the title
  assert.equal(E.buildQuery({ title: 'Dell WD19S Docking Station 19.5V 4.62A 90W', brand: 'Dell', model: 'WD19S' }).spec, null);
  // item specifics (Wattage / Voltage / Amperage) are used when the title lacks them
  const q2 = E.buildQuery({ title: 'Dell LA90PM130 AC Adapter', brand: 'Dell', model: 'LA90PM130', watts: 90, volts: 19.5, amps: 4.62 });
  assert.deepEqual(q2.spec, { brand: 'dell', watts: 90, volts: 19.5, amps: 4.62 });
});
test('edge cases: lot size 0 or 1 is a single, singles are unchanged, empty or missing history is no data, junk sales never throw', function () {
  const cache = cache8([mkSale(1, 'Dell WD19S Docking Station', 70), mkSale(2, 'Dell WD19S Docking Station', 90), mkSale(3, 'Lot of 5 Dell WD19S Docking Station', 300)]);
  [0, 1, '', null, undefined].forEach(function (n) { assert.equal(E.buildQuery({ title: 'Dell WD19S Docking Station', model: 'WD19S', lotSize: n }).lot, 1); });
  const o = own8(cache, { title: 'Dell WD19S Docking Station', model: 'WD19S', lotSize: 1 });
  assert.equal(o.count, 2); assert.equal(o.median, 80); assert.equal(o.level, 'close');              // the Lot of 5 is not a single
  assert.equal(ground8(cache, { title: 'Dell WD19S Docking Station', model: 'WD19S' }).price_basis, 'sold_median');
  // only lots sold, a single is wanted: a single is never priced from a bulk lot (not by the engine, not by the grounded price)
  const lotsOnly = cache8([mkSale(1, 'Lot of 5 Dell WD19S Docking Station', 300)]);
  const s1 = own8(lotsOnly, { title: 'Dell WD19S Docking Station', model: 'WD19S', lotSize: 1 });
  assert.equal(s1.count, 0); assert.equal(s1.level, 'none');
  assert.equal(ground8(lotsOnly, { title: 'Dell WD19S Docking Station', model: 'WD19S' }).no_sold_data, true);
  // empty / missing history: nothing, and the price check keeps the no-data message
  [E.emptyCache(), null, undefined, { sales: null }].forEach(function (c) {
    const e = own8(c, { title: 'Dell WD19S Docking Station', model: 'WD19S', lotSize: 2 });
    assert.equal(e.count, 0); assert.equal(e.level, 'none');
    const gp = ground8(c || E.emptyCache(), { title: 'Dell WD19S Docking Station', model: 'WD19S', lotSize: 2 });
    assert.equal(gp.no_sold_data, true); assert.match(gp.price_note, /No sales found/);
  });
  const junk = { sales: { a: null, b: { title: 5 }, c: { title: 'Dell WD19S', sold_at: 'bad', unit_price: 5 }, d: { title: 'Dell WD19S', sold_at: new Date().toISOString(), unit_price: 'free', lot: 'x' } } };
  assert.doesNotThrow(function () { own8(junk, { title: 'Dell WD19S', model: 'WD19S', lotSize: 2 }); E.ownRowsForGrounding(junk, E.buildQuery({ title: 'Dell WD19S', model: 'WD19S' })); });
});
test('scaled price end to end: applyGroundedPrice on a Lot of 2 / Lot of 12 draft uses XRT sales and says why; a person\'s override is untouched', function () {
  const mkRec = function (title, model, lot, spec) { return { sku: '9', listing: { title: title, is_lot: true, lot_quantity: lot, condition_id: 3000, item_specifics: Object.assign({ Brand: 'Dell', Model: model }, spec || {}), suggested_price: 0 }, meta: {} }; };
  const wd = mkRec('Lot of 2 Dell WD19S Docking Stations', 'WD19S', 2);
  const cache = cache8([mkSale(1, 'Lot of 5 Dell WD19S USB-C Docking Station 180W', 300)]);
  P8.applyGroundedPrice(wd, { sold: E.ownRowsForGrounding(cache, E.buildQuery({ title: wd.listing.title, brand: 'Dell', model: 'WD19S', conditionId: 3000, lotSize: 2 })), activeNew: [], activeUsed: [] }, Date.now());
  assert.equal(wd.listing.suggested_price, 108); assert.equal(wd.listing.price_basis, 'unit_x_lot_scaled'); assert.equal(wd.listing.no_sold_data, false);
  assert.equal(wd.listing.price_is_fallback, false); assert.match(wd.listing.price_note, /Scaled per unit/);
  const ad = mkRec('Lot of 12 Dell LA90PM130 90W AC Adapters', 'LA90PM130', 12);
  const adCache = cache8([100, 105, 110].map(function (p, i) { return mkSale(i + 1, 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', p); }));
  P8.applyGroundedPrice(ad, { sold: E.ownRowsForGrounding(adCache, E.buildQuery({ title: ad.listing.title, brand: 'Dell', model: 'LA90PM130', conditionId: 3000, lotSize: 12 })), activeNew: [], activeUsed: [] }, Date.now());
  assert.ok(ad.listing.suggested_price > 40 && ad.listing.suggested_price < 55, String(ad.listing.suggested_price)); assert.equal(ad.listing.price_basis, 'unit_x_lot_scaled');
  const keep = mkRec('Lot of 2 Dell WD19S Docking Stations', 'WD19S', 2); keep.listing.price_override = { price: 150 };
  P8.applyGroundedPrice(keep, { sold: E.ownRowsForGrounding(cache, E.buildQuery({ title: keep.listing.title, model: 'WD19S', lotSize: 2 })), activeNew: [], activeUsed: [] }, Date.now());
  assert.equal(keep.listing.price_basis, 'override');
});

test('review fixes (round 8): adapter detection, cord-only and clone listings, condition words, spec numbers, singles vs lots, junk prices', function () {
  // a thin client, laptop or tablet that comes with a charger is not an adapter; an adapter listing is, whatever it says it is for
  ['Dell Wyse 5070 Thin Client w/ Power Adapter', 'Lenovo ThinkPad T480 w/ charger', 'Microsoft Surface Pro 7 with charger', 'Apple iPad 9th gen with charger', 'Dell WD19S Docking Station with 180W Power Adapter'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), false, t); });
  ['Dell 90W AC Adapter for Latitude Laptop', 'Laptop Charger 65W', 'Lot of 12 Dell LA90PM130 90W AC Adapters', 'Monitor Power Adapter', 'Printer Power Supply'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), true, t); });
  // the thin client keeps the strict rules: an adapter "for" it is an accessory
  assert.equal(P8.isAccessoryTitle('Dell Wyse 5070 AC Adapter for Wyse 5070', ['wyse5070'], { powerSupply: P8.isPowerSupplyItem('Dell Wyse 5070 Thin Client w/ Power Adapter') }), true);
  // a cord or cable sold alone, or a clone, is not a real adapter sale; the real listing with a cord is
  ['Power Cord for Dell 90W AC Adapter', 'Dell AC Adapter Power Cord Only', 'AC Adapter Charger Cable Only', 'Replacement for Dell 90W 19.5V 4.62A Charger', 'Compatible Dell 90W Charger LA90PM130', 'Generic 90W adapter LA90PM130'].forEach(function (t) {
    assert.equal(P8.isAccessoryTitle(t, ['la90pm130'], { powerSupply: true }), true, t); });
  ['Dell 90W AC Adapter w/ Power Cord LA90PM130', 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', 'Dell LA90PM130 90W Charger Power Supply'].forEach(function (t) {
    assert.equal(P8.isAccessoryTitle(t, ['la90pm130'], { powerSupply: true }), false, t); });
  // "sealed" / NOS words in titles that are not about the product's condition
  ['Sealed Lead Acid Battery APC RBC', 'Honeywell Sealed Unit', 'Dell XPS not factory sealed open box', 'Used NOS Lot', 'Nos Dell charger', 'Dell dock seal broken'].forEach(function (t) { assert.equal(P8.titleConditionHint(t), '', t); });
  assert.equal(P8.titleConditionHint('Dell 90W NOS'), 'NOS'); assert.equal(P8.titleConditionHint('Factory Sealed Dell dock'), 'FACTORY SEALED'); assert.equal(P8.titleConditionHint('Dell dock Brand New'), 'BRAND NEW');
  // input range voltage is ignored; 4.62A and 4.6A are the same adapter, 19.5V and 19V are not
  assert.deepEqual(E.buildQuery({ title: 'Dell LA90PM130 90W 19.5V 4.62A AC Adapter', brand: 'Dell', model: 'LA90PM130', watts: 90, volts: 19.5, amps: 4.62 }).spec, { brand: 'dell', watts: 90, volts: 19.5, amps: 4.62 });
  const q = E.buildQuery({ title: 'Dell LA90PM130 90W 19.5V 4.62A AC Adapter', brand: 'Dell', model: 'LA90PM130', conditionId: 1000 });
  const sp = cache8([mkSale(1, 'Dell 01XMKR 90W 19.5V 4.6A NOS', 28), mkSale(2, 'Dell 90W 19V 4.62A NOS', 29), mkSale(3, 'Replacement for Dell 90W 19.5V 4.62A NOS', 9)]);
  assert.equal(E.findOwnSolds(sp, q).count, 1); assert.equal(E.findOwnSolds(sp, q).median, 28);
  // a lot with single sales available uses the singles (same as the grounded price), and the range never has low above the price
  const mixed = cache8([mkSale(1, 'Dell WD19S Docking Station', 70), mkSale(2, 'Lot of 5 Dell WD19S Docking Station', 100)]);
  const m = own8(mixed, { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 });
  assert.equal(m.level, 'scaled'); assert.equal(m.scaled.sizes.join(), '1'); assert.equal(m.median, 126); assert.ok(m.low <= m.median && m.median <= m.high);
  assert.equal(ground8(mixed, { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 }).suggested_price, 126);
  // a sale with no usable price never makes NaN
  const bad = cache8([mkSale(1, 'Lot of 5 Dell WD19S Docking Station', 300), Object.assign(mkSale(2, 'Lot of 5 Dell WD19S Docking Station', 0), { unit_price: undefined })]);
  const b = own8(bad, { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 });
  assert.equal(b.count, 1); assert.ok(isFinite(b.median) && b.median === 108);
  // scaled comps are labelled as scaled in the card
  const g = ground8(cache8([mkSale(1, 'Lot of 5 Dell WD19S Docking Station', 300)]), { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 });
  assert.match(g.sold_comps[0].title, /^Scaled per unit from Lot of 5:/);
});

// ───────────── PR #70 review fixes: blank condition is New, spec fallback after the condition filter, cord / cable sales, bundled adapters, labels ─────────────
const fsX = require('fs'), pathX = require('path'), vmX = require('vm');
function priceInputFn() {            // priceInputFromRecord, taken from server.js as it is
  const src = fsX.readFileSync(pathX.join(__dirname, '..', 'server.js'), 'utf8');
  const s = src.indexOf('function priceInputFromRecord(');
  let d = 0, seen = false, e = -1;
  for (let i = s; i < src.length; i++) { const c = src[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  const ctx = { priceEngine: E, out: null }; vmX.createContext(ctx);
  vmX.runInContext(src.slice(s, e) + '\nout = priceInputFromRecord;', ctx);
  return ctx.out;
}
const real3233 = function (extra) {
  return { sku: 3233, ebay_category_id: '', listing: Object.assign({ title: 'Lot of 12 Dell LA90PM130 90W AC Adapters', is_lot: true, lot_quantity: 12, condition_id: 1500,
    item_specifics: { Brand: 'Dell', Model: 'LA90PM130', 'Max. Output Power': '90W', Voltage: '19.5 V' }, description_html: '<ul><li>Input: AC 100-240V 50-60Hz 1.5A</li><li>Output: 19.5V == 4.62A</li></ul>' }, extra || {}) };
};
test('SKU 3233 shape: New Open Box Lot of 12, Max. Output Power + Voltage specifics, amps from the description Output line -> full 90W / 19.5V / 4.62A, matches blank-condition Lot of 25 sales (scaled)', function () {
  const input = priceInputFromFn()(real3233());
  assert.equal(input.watts, 90); assert.equal(input.volts, 19.5); assert.equal(input.amps, 4.62);        // the input line (100-240V, 1.5A) is never read
  const q = E.buildQuery(input);
  assert.deepEqual(q.spec, { brand: 'dell', watts: 90, volts: 19.5, amps: 4.62 }); assert.equal(q.family, 'new'); assert.equal(q.lot, 12);
  const sales = [99.99, 104.99, 109.99, 112.49, 114.99, 117.49, 119.99].map(function (p, i) { return mkSale(i + 1, 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', p); });   // blank condition
  const o = E.findOwnSolds(cache8(sales), q);
  assert.equal(o.count, 7); assert.equal(o.level, 'scaled'); assert.equal(o.blank_as_new, 7);
  assert.match(o.note, /Scaled per unit: 7 sales of Lot of 25 \(\$4\.00-\$4\.80 each\) x 12/);
  const g = ground8(cache8(sales), Object.assign({}, input, { conditionId: 1500 }));
  assert.equal(g.price_basis, 'unit_x_lot_scaled'); assert.ok(g.suggested_price > 45 && g.suggested_price < 50); assert.match(g.price_note, /7 sales with no condition recorded counted as New/);
  // the spec also comes from the title when the record has nothing else, and a description without an Output line adds nothing
  const bare = priceInputFromFn()({ listing: { title: 'Lot of 12 Dell LA90PM130 90W 19.5V 4.62A AC Adapters', item_specifics: { Brand: 'Dell', Model: 'LA90PM130' }, description_html: '<p>Input 100-240V 1.5A</p>' } });
  assert.equal(bare.watts, 0); assert.equal(bare.volts, 0); assert.equal(E.buildQuery(bare).spec.amps, 4.62);
  assert.equal(priceInputFromFn()({ listing: { item_specifics: { Voltage: '100-240 V' } } }).volts, 0, 'an input range is not a voltage');
});
function priceInputFromFn() { return priceInputFn(); }
test('blank-condition own sales are New-compatible; explicit Used and For Parts are not; a blank "used" or "for parts" title is not New; used items still take blank sales', function () {
  const blank = mkSale(1, 'Dell WD19S Docking Station', 100);
  const used = mkSale(2, 'Dell WD19S Docking Station', 60, { condition_id: 3000 });
  const parts = mkSale(3, 'Dell WD19S Docking Station', 20, { condition_id: 7000 });
  const titleUsed = mkSale(4, 'Dell WD19S Docking Station Used', 55);
  const titleParts = mkSale(5, 'Dell WD19S Docking Station for parts or repair', 15);
  const asIs = mkSale(6, 'Dell WD19S Docking Station as-is', 25);
  const c = cache8([blank, used, parts, titleUsed, titleParts, asIs]);
  const base = { title: 'Dell WD19S Docking Station', brand: 'Dell', model: 'WD19S' };
  [1000, 1500].forEach(function (cid) {
    const n = own8(c, Object.assign({ conditionId: cid }, base));
    assert.equal(n.count, 1, 'condition ' + cid); assert.equal(n.median, 100); assert.equal(n.blank_as_new, 1);
    const g = ground8(c, Object.assign({ conditionId: cid }, base));
    assert.equal(g.suggested_price, 100, 'grounded ' + cid);
  });
  const u = own8(c, Object.assign({ conditionId: 3000 }, base));          // used: blank + title-used + as-is blank + explicit used; never parts
  assert.ok(u.count >= 2 && u.median > 0); assert.equal(u.blank_as_new, 0);
  const p = own8(c, Object.assign({ conditionId: 7000 }, base)); assert.equal(p.count, 2);      // explicit 7000 + title says for parts; no working sale mixed in
  // a New-or-NOS title hint still works next to blank sales
  const nos = cache8([mkSale(1, 'Dell WD19S Docking Station NOS', 120)]);
  assert.deepEqual(own8(nos, Object.assign({ conditionId: 1000 }, base)).condition_from_title, ['NOS']);
});
test('adapter spec fallback counts only exact sales the item can use: three Used exact sales do not block a New spec match', function () {
  const input = { title: 'Dell LA90PM130 90W 19.5V 4.62A AC Adapter', brand: 'Dell', model: 'LA90PM130', conditionId: 1000 };
  const q = E.buildQuery(input);
  const c = cache8([1, 2, 3].map(function (i) { return mkSale(i, 'Dell LA90PM130 90W AC Adapter', 30 + i, { condition_id: 3000 }); }).concat([mkSale(9, 'Dell 01XMKR 90W 19.5V 4.62A NOS AC Adapter', 28)]));
  const o = E.findOwnSolds(c, q);
  assert.equal(o.count, 1); assert.equal(o.by_spec, 1); assert.equal(o.median, 28); assert.deepEqual(o.condition_from_title, ['NOS']);
  const rows = E.ownRowsForGrounding(c, q); assert.ok(rows.some(function (r) { return r.bySpec; }), 'the grounded rows include the spec match');
  assert.equal(ground8(c, input, { sealed: true }).suggested_price, 28);
  // three exact sales it CAN use: no widening
  const usable = cache8([1, 2, 3].map(function (i) { return mkSale(i, 'Dell LA90PM130 90W AC Adapter NOS', 30 + i); }).concat([mkSale(9, 'Dell 01XMKR 90W 19.5V 4.62A NOS AC Adapter', 10)]));
  assert.equal(E.findOwnSolds(usable, q).by_spec, 0); assert.equal(E.findOwnSolds(usable, q).count, 3);
});
test('adapter accessories: a cord or cable sold on its own is rejected even when the title says Adapter or Charger; "with / w/ / + Power Cord" listings are kept', function () {
  const q = E.buildQuery({ title: 'Dell LA90PM130 90W AC Adapter', brand: 'Dell', model: 'LA90PM130' });
  ['Dell 90W AC Adapter Power Cable LA90PM130', 'Dell LA90PM130 AC Adapter DC Power Jack Cable', 'Dell 90W 19.5V 4.62A Charger Cable LA90PM130'].forEach(function (t) {
    assert.equal(E.ownRowsForGrounding(cache8([mkSale(1, t, 12)]), q).length, 0, 'rejected: ' + t); });
  ['Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', 'Dell 90W AC Adapter LA90PM130 with Power Cord', 'Dell LA90PM130 90W AC Adapter + Power Cord', 'Dell LA90PM130 AC Adapter Power Cord Included'].forEach(function (t) {
    assert.equal(E.ownRowsForGrounding(cache8([mkSale(1, t, 40)]), q).length, 1, 'kept: ' + t); });
});
test('a laptop or dock that INCLUDES an adapter is not an adapter, so charger sales cannot price it', function () {
  ['Dell Latitude 5520 Laptop 90W AC Adapter included', 'Dell WD19S Docking Station Power Adapter included', 'HP EliteDesk 800 G3 Desktop AC Adapter incl.', 'Dell 24 Monitor Power Adapter included'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), false, t); });
  ['Dell 90W AC Adapter', 'Dell 90W AC Adapter included', 'Lot of 12 Dell LA90PM130 90W AC Adapters'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), true, t); });
  const q = E.buildQuery({ title: 'Dell Latitude 5520 Laptop 90W AC Adapter included', model: 'Latitude 5520' });
  assert.equal(q.powerSupply, false);
  assert.equal(E.ownRowsForGrounding(cache8([mkSale(1, '90W AC Adapter Charger for Dell Latitude 5520', 25), mkSale(2, 'Dell Latitude 5520 Laptop i5', 300)]), q).length, 1);
});

test('PR #70 second review: longer cord phrases, "no cord", output spec isolation, used-looking blank sales, condition 1750, bounded parsing', function () {
  const ps = { powerSupply: true }, tok = ['la90pm130'];
  ['Dell 90W AC Adapter w/ Genuine Dell Power Cord', 'Dell 90W AC Adapter with Original Dell 3-Prong Power Cord', 'Dell 90W AC Adapter w/ 6ft 3-Prong AC Power Cord', 'Dell 90W AC Adapter w/ Mickey Mouse Style Power Cord',
    'Dell 90W AC Adapter w Power Cord', 'Dell 90W AC Adapter w/ Power Cord (Cable)', 'Dell 90W AC Adapter & Power Cord', 'Dell 90W AC Adapter and Cord', 'Dell 90W AC Adapter + Cord',
    'Dell 90W AC Adapter Cords Included', 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords'].forEach(function (t) { assert.equal(P8.isAccessoryTitle(t, tok, ps), false, 'kept: ' + t); });
  // the cord is only said to be missing: still the adapter
  ['Dell 90W AC Adapter No Power Cord', 'Dell 90W AC Adapter Power Cord Not Included', 'Dell 90W AC Adapter without cord', 'Dell 90W AC Adapter w/o Power Cord'].forEach(function (t) { assert.equal(P8.isAccessoryTitle(t, tok, ps), false, 'kept: ' + t); });
  ['Dell 90W AC Adapter Power Cable LA90PM130', 'Dell LA90PM130 AC Adapter DC Power Jack Cable', 'Dell 90W 19.5V 4.62A Charger Cable LA90PM130', 'Power Cord for Dell 90W AC Adapter', 'Dell AC Adapter Power Cord Only'].forEach(function (t) { assert.equal(P8.isAccessoryTitle(t, tok, ps), true, 'rejected: ' + t); });
  // the OUTPUT line only: input numbers on the same line are never read
  assert.deepEqual(E.parseOutputSpec('Output: 19.5V Input: 100-240V~1.5A'), { watts: 0, volts: 19.5, amps: 0 });
  assert.deepEqual(E.parseOutputSpec('Output: 19.5V 90W  Input: AC 120V 1.5A'), { watts: 90, volts: 19.5, amps: 0 });
  assert.deepEqual(E.parseOutputSpec('Output Voltage: 19.5V; Input Current 1.5A'), { watts: 0, volts: 19.5, amps: 0 });
  assert.deepEqual(E.parseOutputSpec('<li>Max. Output Power: 90W</li><li>Output: 19.5V == 4.62A</li>'), { watts: 90, volts: 19.5, amps: 4.62 });
  const t0 = Date.now(); E.parseOutputSpec('<'.repeat(200000)); E.parseOutputSpec('<a'.repeat(100000)); assert.ok(Date.now() - t0 < 2000, 'junk markup is cheap to parse');
  // a blank sale that reads like a used one does not price a New item
  ['Dell 90W Adapter Tested', 'Dell 90W Adapter untested', 'Dell 90W Adapter damaged', 'Dell 90W Adapter Grade B', 'Dell 90W Adapter pulled from working unit', 'Dell 90W Adapter defective'].forEach(function (t) {
    assert.equal(P8.blankOwnSaleMaybeNew({ ownHistory: true, title: t }), false, t); });
  assert.equal(P8.blankOwnSaleMaybeNew({ ownHistory: true, title: 'Dell 90W Adapter LA90PM130' }), true);
  assert.equal(P8.blankOwnSaleMaybeNew({ ownHistory: true, title: 'Dell 90W Adapter', conditionId: 3000 }), false);
  // New with defects (1750): the grounded price treats it as used, so a blank sale is not taken as New here either
  const c = cache8([mkSale(1, 'Dell WD19S Docking Station', 100)]);
  assert.equal(own8(c, { title: 'Dell WD19S Docking Station', model: 'WD19S', conditionId: 1750 }).count, 0);
  assert.equal(own8(c, { title: 'Dell WD19S Docking Station', model: 'WD19S', conditionId: 1500 }).count, 1);
});

// ───────────── PR #70 cleanup: unrecorded lots, mixed-model lots, bundled adapters without a device word ─────────────
test('SKU 3232 shape: a Lot of 2 WD19S (New) prices from the $63.75 single; the "Lot 4 ... 1 Thunderbolt WD19TBS & 3 WD19S" mixed lot (cached as lot 1) is not a WD19S', function () {
  const single = mkSale(1, 'Dell WD19S 180W USB-C Docking Station New Open Box', 63.75, { lot: 1 });
  const mixed = mkSale(2, 'Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S No AC Adapters', 89.99, { lot: 1, condition_id: null });
  assert.equal(mixed.lot, 1, 'saved with lot 1, as in the cache');
  const cache = cache8([single, mixed]);
  const input = { title: 'Lot of 2 Dell WD19S Docking Stations', brand: 'Dell', model: 'WD19S', conditionId: 1000, lotSize: 2 };
  const o = own8(cache, input);
  assert.equal(o.count, 1); assert.equal(o.level, 'scaled'); assert.equal(o.median, 114.75);          // 63.75 x 2 x 0.9
  assert.deepEqual(o.scaled.sizes, [1]);
  assert.equal(ground8(cache, input).suggested_price, 114.75); assert.equal(ground8(cache, input).price_basis, 'unit_x_lot');
  // the mixed lot is not one WD19S for a single-unit item either
  const one = own8(cache, { title: 'Dell WD19S Docking Station', brand: 'Dell', model: 'WD19S', conditionId: 1000 });
  assert.equal(one.count, 1); assert.equal(one.median, 63.75);
  assert.equal(E.ownRowsForGrounding(cache, E.buildQuery(input)).length, 1);
  assert.equal(P8.isMixedLot('Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S No AC Adapters'), true);
  // a plain Lot of 4 of one model is not mixed
  ['Lot of 4 Dell WD19S', 'Lot of 5 Dell WD19S 180W', 'Lot 4 Dell WD19S Docking Stations'].forEach(function (t) { assert.equal(P8.isMixedLot(t), false, t); });
});
test('lot counts the cache never recorded: "Lot N", "N pack", leading "10x" / "3x" / "x10" stored with lot 1 are lots; spec counts and dimensions are not', function () {
  const lots = { 'Lot 4 Dell Docking Stations WD19S': 4, 'Lot 9 Dell WD19S': 9, 'Lot 5 Dell WD19S': 5, '10x Dell 90W AC Adapters LA90PM130': 10, '3x Dell WD19S Docking Station': 3, 'x10 Dell 90W AC Adapter': 10,
    'Dell WD19S x10': 10, '4 pack Dell 90W Adapter': 4, 'Dell 90W Adapter 4-pack': 4, 'Set of 3 Dell WD19S': 3, 'Lot of 12 Dell LA90PM130': 12 };
  Object.keys(lots).forEach(function (t) { assert.equal(P8.compLot({ title: t, ownHistory: true, lot: 1 }), lots[t], t); assert.equal(P8.isLotComp({ title: t, ownHistory: true, lot: 1 }), true, t); });
  ['Dell Dock 2x USB-C 3x DisplayPort', '4x DDR4 8GB RAM', '10x Optical Zoom Camera', '3x2 inch label', '2x2 MIMO antenna', 'NVIDIA GTX 1060 PCIe x16', 'Dell Latitude 5520 Box 12 x 10 x 14', 'Box 12 x 10',
    'Dell WD19S Docking Station 180W', 'Lot 12345 widgets', 'Lot 5A bracket', 'Dell 4x4 Router', 'HP 2x USB 3.0 Hub', 'Dell Dock USB x4', 'Dell 90W 4.62A 19.5V adapter pack', 'Dell Mount 4 x 4 in'].forEach(function (t) {
    assert.equal(P8.compLot({ title: t, ownHistory: true, lot: 1 }), 1, t); assert.equal(P8.isLotComp({ title: t, ownHistory: true, lot: 1 }), false, t); });
  // a saved lot is never lowered by the title, and a saved lot 1 never hides a multi-unit title
  assert.equal(P8.compLot({ title: 'Dell WD19S', ownHistory: true, lot: 5 }), 5);
  // through the engine: cached lot 1 sales with multi-unit titles are scaled, not taken as singles
  const cache = cache8([mkSale(1, '3x Dell WD19S Docking Station', 210, { lot: 1 }), mkSale(2, 'Lot 5 Dell WD19S Docking Station', 300, { lot: 1 })]);
  const single = own8(cache, { title: 'Dell WD19S Docking Station', model: 'WD19S', conditionId: 3000 });
  assert.equal(single.count, 0, 'no single sale: lots do not price a single');
  const two = own8(cache, { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 });
  assert.equal(two.level, 'scaled'); assert.deepEqual(two.scaled.sizes, [5, 3]); assert.equal(two.count, 2); assert.equal(two.scaled.per_unit_low, 60); assert.equal(two.scaled.per_unit_high, 70);
  const rows = E.ownRowsForGrounding(cache, E.buildQuery({ title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', lotSize: 2 }));
  assert.deepEqual(rows.map(function (r) { return r.lot; }).sort(), [3, 5]);
  assert.equal(ground8(cache, { title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 }).price_basis, 'unit_x_lot_scaled');
  // queries that name a lot in a new way
  assert.equal(E.buildQuery({ title: 'Lot 4 Dell WD19S Docking Stations', model: 'WD19S' }).lot, 4);
  assert.equal(E.buildQuery({ title: '3x Dell WD19S Docking Station', model: 'WD19S' }).lot, 3);
});
test('an adapter that comes with a device is not an adapter, with or without a device word; real adapter listings still are', function () {
  const bundled = ['Dell Latitude 5520 i5 8GB 256GB AC Adapter Included', 'Dell Latitude 5520 AC Adapter included', 'HP EliteBook 840 G5 AC Adapter Included', 'Lenovo T480 Charger Included', 'Dell Latitude 5520 Laptop 90W AC Adapter included'];
  bundled.forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), false, t); });
  ['Dell 90W AC Adapter Power Cord Included', 'Lot of 12 Dell LA90PM130 90W AC Adapters w/ Power Cords', 'Dell 90W AC Adapter included', 'Dell 90W AC Adapter', 'Lot of 12 Dell LA90PM130 90W AC Adapters'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), true, t); });
  // the $25 charger sales cannot price these items
  bundled.forEach(function (t) {
    const model = (t.match(/Latitude 5520|EliteBook 840 G5|T480/) || [''])[0];
    const q = E.buildQuery({ title: t, model: model });
    assert.equal(q.powerSupply, false, t);
    const sales = cache8([mkSale(1, '90W AC Adapter Charger for ' + (model || 'Dell Latitude 5520'), 25), mkSale(2, 'Dell AC Adapter Charger for ' + (model || 'Dell Latitude 5520') + ' laptop', 25)]);
    assert.equal(E.ownRowsForGrounding(sales, q).length, 0, 'charger comps rejected for: ' + t);
  });
});

test('lot / adapter review round 2: adapter words and part numbers are not item words, an adapter count does not make a lot mixed, CPU / GPU / RAM trailing counts are specs, a lot phrase beats a pack mention', function () {
  ['Dell LA90PM130 AC Adapter Included', 'Dell LA90PM130 90W AC Adapter Included', 'HP 65W Smart AC Adapter Included', 'Lenovo 65W USB-C AC Adapter Included', 'Apple 61W USB-C Power Adapter Included',
    'Dell Slim 65W AC Power Adapter Included', 'Dell Genuine 90W Slim AC Adapter Included', 'Dell 130W Barrel AC Adapter Included w/ cord', 'Genuine Dell 90W AC Adapter Included',
    'Dell Original Charger LA65NM130 Included', 'Dell AC Adapter 90W PA-10 Included', 'Lot of 10 Dell AC Adapters Included'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), true, t); });
  ['Dell Latitude 5520 i5 8GB 256GB AC Adapter Included', 'Dell Latitude 5520 AC Adapter included', 'HP EliteBook 840 G5 AC Adapter Included', 'Lenovo T480 Charger Included', 'Dell Latitude 7490 90W AC Adapter Included'].forEach(function (t) { assert.equal(P8.isPowerSupplyItem(t), false, t); });
  ['Lot 4 Dell WD19S Docking Station 4 DA180PM111 Adapters', 'Lot of 3 Dell WD19S 180W DA180PM111', 'Lot of 4 Dell WD19S 4 power cords'].forEach(function (t) { assert.equal(P8.isMixedLot(t), false, t); });
  ['Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S No AC Adapters', '2 Dell WD19S 2 Dell WD19DC'].forEach(function (t) { assert.equal(P8.isMixedLot(t), true, t); });
  ['Intel Xeon E5-2680 v4 x2', 'HP Z440 Xeon E5-1650 v3 x6', 'GTX 1080 Ti x16', 'Dell Latitude 7490 8GB 256GB x2', '8GB DDR4 RAM x2'].forEach(function (t) { assert.equal(P8.lotCount({ title: t }), 0, t); });
  assert.equal(P8.lotCount({ title: 'Lot of 2 Dell WD19S 4 pack cables' }), 2); assert.equal(P8.lotCount({ title: '4 pack of Dell Chargers' }), 4);
  assert.equal(P8.lotCount({ title: 'Dell WD19S x10' }), 10); assert.equal(P8.lotCount({ title: 'Latitude 5520 x10' }), 10);
  // junk and long titles are cheap and never throw
  const t0 = Date.now(); ['Dell '.repeat(5000), '1 a '.repeat(5000), '5 '.repeat(20000) + ' x', ' '.repeat(50000) + 'a x', null, undefined, 42].forEach(function (t) { P8.lotCount({ title: t }); P8.isMixedLot(t); P8.isPowerSupplyItem(t); });
  assert.ok(Date.now() - t0 < 3000);
});
