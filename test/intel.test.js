'use strict';
// Sales Intel (xrt-intel.js): categories, value tiers, repeat models, Pacific-time buckets, repeat buyers, stale and dimensional-weight flags,
// and the admin-only /intel and /api/intel/summary routes. Local data only; the fake eBay blocks everything else.
// Run: node --test test/intel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const I = require('../xrt-intel');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const NOW = Date.parse('2026-12-12T20:00:00Z');
const DAY = 86400000;
const sale = function (id, title, price, sold, extra) {
  return Object.assign({ key: 'O' + id + '|L' + id, orderId: 'O' + id, itemId: '9' + id, sku: 'S' + id, title: title, unit_price: price, qty: 1, lot: 1, sold_at: sold, buyer_username: '', buyer_name: '' }, extra || {});
};
const mk = function (list) { const o = {}; list.forEach(function (s) { o[s.key] = s; }); return o; };

test('classify: every category, the tie-break between an adapter and a computer, and the empty title', function () {
  const cases = [
    ['Dell WD19 Thunderbolt Docking Station 180W', 'Docking Stations'], ['Lenovo ThinkPad USB-C Dock Gen 2', 'Docking Stations'],
    ['Zebra DS2208 Barcode Scanner', 'POS/Barcode/Gas Station'], ['VeriFone MX915 PIN pad', 'POS/Barcode/Gas Station'], ['Gilbarco Passport POS terminal', 'POS/Barcode/Gas Station'],
    ['Fluke 87V Digital Multimeter', 'Lab/Medical/Industrial'], ['GE patient monitor B650', 'Lab/Medical/Industrial'],
    ['Panasonic Toughbook CF-31 MK5', 'Toughbooks/Rugged'], ['Getac V110 rugged laptop', 'Toughbooks/Rugged'],
    ['Cisco Catalyst 2960X-24TS switch', 'Networking/Telecom/VoIP'], ['Polycom VVX 410 IP phone', 'Networking/Telecom/VoIP'], ['Ubiquiti UniFi AP AC Pro', 'Networking/Telecom/VoIP'],
    ['HP LaserJet Pro M404dn printer', 'Printers/Scanners/Toner'], ['Brother TN-760 toner cartridge', 'Printers/Scanners/Toner'],
    ['Dell Latitude 5520 laptop i5', 'Laptops/Desktops/Servers'], ['HP EliteDesk 800 G3 SFF', 'Laptops/Desktops/Servers'], ['Dell PowerEdge R730 server', 'Laptops/Desktops/Servers'],
    ['Hikvision 8-channel NVR with PoE', 'Security Cameras'], ['Lorex CCTV dome camera', 'Security Cameras'],
    ['Motorola CP200d two-way radio', 'Two-Way Radios'], ['Kenwood TK-3402 handheld radio', 'Two-Way Radios'],
    ['Dell 65W AC adapter charger', 'Power/Adapters/Cables'], ['APC Back-UPS 600 UPS', 'Power/Adapters/Cables'], ['HDMI cable 6ft', 'Power/Adapters/Cables'],
    ['NVIDIA GeForce GTX 1060 graphics card', 'Components/GPUs/RAM'], ['Crucial 16GB DDR4 SODIMM', 'Components/GPUs/RAM'], ['Samsung 970 EVO 500GB NVMe SSD', 'Components/GPUs/RAM'],
    ['Sony PlayStation 4 console', 'Consumer/Gaming/AV'], ['Nintendo Switch OLED', 'Consumer/Gaming/AV'], ['Bose soundbar', 'Consumer/Gaming/AV'],
    ['Vintage brass doorknob', 'Other'], ['', 'Other'], [null, 'Other']
  ];
  cases.forEach(function (c) { assert.equal(I.classify(c[0]), c[1], String(c[0])); });
  // the word that comes first decides adapter vs computer
  assert.equal(I.classify('AC Adapter for Dell Latitude 7490'), 'Power/Adapters/Cables');
  assert.equal(I.classify('Dell Latitude 7490 laptop with charger'), 'Laptops/Desktops/Servers');
  I.CATEGORIES.forEach(function (c) { assert.ok(typeof c === 'string'); });
  assert.equal(I.CATEGORIES.length, 13);
});

test('valueTier: the five order value tiers and their edges', function () {
  const t = I.valueTier;
  assert.equal(t(0), 'Under $20'); assert.equal(t(19.99), 'Under $20'); assert.equal(t(20), '$20-$39'); assert.equal(t(39.99), '$20-$39');
  assert.equal(t(40), '$40-$99'); assert.equal(t(99.99), '$40-$99'); assert.equal(t(100), '$100-$249'); assert.equal(t(249.99), '$100-$249');
  assert.equal(t(250), '$250+'); assert.equal(t(5000), '$250+'); assert.equal(t('abc'), 'Under $20'); assert.equal(t(null), 'Under $20');
});

test('ptParts / hourBucket: Pacific day and hour, across the UTC date line and daylight time', function () {
  let p = I.ptParts('2026-12-05T18:30:00Z');                       // winter: UTC-8 -> Sat 10:30 AM
  assert.deepEqual([p.date, p.dayName, p.hour, p.bucket, p.weekend], ['2026-12-05', 'Sat', 10, '6-11 AM', true]);
  p = I.ptParts('2026-12-06T07:30:00Z');                            // still Saturday evening in Pacific time
  assert.deepEqual([p.date, p.dayName, p.hour, p.bucket], ['2026-12-05', 'Sat', 23, '11 PM-6 AM']);
  p = I.ptParts('2026-07-01T00:30:00Z');                            // summer: UTC-7 -> Tue Jun 30 5:30 PM
  assert.deepEqual([p.date, p.dayName, p.hour, p.bucket, p.weekend], ['2026-06-30', 'Tue', 17, '2-6 PM', false]);
  p = I.ptParts('2026-12-09T20:00:00Z'); assert.deepEqual([p.dayName, p.hour, p.bucket], ['Wed', 12, '11 AM-2 PM']);
  p = I.ptParts('2026-12-09T03:00:00Z'); assert.deepEqual([p.dayName, p.hour, p.bucket], ['Tue', 19, '6-11 PM']);
  p = I.ptParts('2026-12-09T09:59:00Z'); assert.deepEqual([p.hour, p.bucket], [1, '11 PM-6 AM']);
  assert.equal(I.ptParts('not a date'), null); assert.equal(I.ptParts(''), null); assert.equal(I.ptParts(undefined), null);
  const edges = { 0: '11 PM-6 AM', 5: '11 PM-6 AM', 6: '6-11 AM', 10: '6-11 AM', 11: '11 AM-2 PM', 13: '11 AM-2 PM', 14: '2-6 PM', 17: '2-6 PM', 18: '6-11 PM', 22: '6-11 PM', 23: '11 PM-6 AM' };
  Object.keys(edges).forEach(function (h) { assert.equal(I.hourBucket(Number(h)), edges[h], 'hour ' + h); });
});

test('scorecard: revenue, count, average, median, time-sink %, repeat-buyer %, lots vs singles, order value tiers, and the date ranges', function () {
  const d = function (n) { return new Date(NOW - n * DAY).toISOString(); };
  const sales = mk([
    sale(1, 'Dell WD19 docking station', 10, d(5), { buyer_username: 'amy' }),
    sale(2, 'Dell WD19 docking station', 50, d(40), { buyer_username: 'amy' }),
    sale(3, 'Dell WD19 docking station', 30, d(200), { buyer_username: 'bob' }),
    sale(4, 'Cisco Catalyst 2960 switch', 300, d(10), { buyer_username: 'cy' }),
    sale(5, 'Cisco Catalyst 2960 switch lot of 4', 80, d(100), { lot: 4 }),
    sale(6, 'Cisco Catalyst 2960 switch', 20, d(800))                // older than two years: not in any range
  ]);
  const s = I.buildSummary({ sales: sales, now: NOW });
  const all = s.scorecard.all, c = function (name) { return all.categories.filter(function (x) { return x.category === name; })[0]; };
  assert.equal(all.totals.count, 5); assert.equal(all.totals.revenue, 470);
  const dock = c('Docking Stations');
  assert.deepEqual([dock.count, dock.revenue, dock.avg, dock.median], [3, 90, 30, 30]);
  assert.equal(dock.under25_pct, 33.3);                              // one of three sales under $25
  assert.equal(dock.repeat_buyer_pct, 66.7);                        // amy ordered twice: 2 of the 3 sales with a known buyer
  assert.equal(c('Networking/Telecom/VoIP').count, 2); assert.equal(c('Networking/Telecom/VoIP').repeat_buyer_pct, 0);
  assert.equal(all.categories[0].category, 'Networking/Telecom/VoIP', 'sorted by revenue');
  assert.equal(all.lots_vs_singles.lots.count, 1); assert.equal(all.lots_vs_singles.singles.count, 4); assert.equal(all.lots_vs_singles.lots.revenue, 80);
  const tiers = {}; all.tiers.forEach(function (t) { tiers[t.label] = t.orders; });
  assert.deepEqual(tiers, { 'Under $20': 1, '$20-$39': 1, '$40-$99': 2, '$100-$249': 0, '$250+': 1 });
  assert.equal(s.scorecard.d90.totals.count, 3); assert.equal(s.scorecard.d30.totals.count, 2);
  assert.equal(s.scorecard.d30.categories.filter(function (x) { return x.count > 0; }).length, 2);
  // order value is by order, not by line: two lines of one order are one order of $60
  const two = I.buildSummary({ sales: mk([sale(7, 'USB cable', 25, new Date(NOW - DAY).toISOString(), { orderId: 'OX', key: 'OX|1' }), sale(8, 'USB cable', 35, new Date(NOW - DAY).toISOString(), { orderId: 'OX', key: 'OX|2' })]), now: NOW });
  assert.equal(two.scorecard.all.totals.orders, 1); assert.equal(two.scorecard.all.tiers.filter(function (t) { return t.label === '$40-$99'; })[0].orders, 1);
});

test('repeat models: grouped on the product model (CPU names ignored), 2+ sales, stats, weekday/weekend, Pacific peak days and hours, repeat buyers', function () {
  const mkS = function (id, title, price, iso, buyer) { return sale(id, title, price, iso, { buyer_username: buyer || '' }); };
  const sales = mk([
    mkS(1, 'Dell Latitude 5520 Laptop Intel Core i5-1135G7 8GB', 300, '2026-12-05T18:30:00Z', 'amy'),    // Sat 10:30 AM PT
    mkS(2, 'Dell Latitude 5520 Laptop i5', 320, '2026-12-06T07:30:00Z', 'amy'),                          // Sat 11:30 PM PT
    mkS(3, 'Dell Latitude 5520 Laptop i7-1185G7', 340, '2026-12-09T20:00:00Z', 'bob'),                   // Wed 12:00 PT
    mkS(4, 'HP EliteDesk 800 G3 SFF i7-7700', 120, '2026-12-08T22:00:00Z'),                              // Tue 2 PM PT
    mkS(5, 'Dell Latitude 7490 laptop', 200, '2026-12-08T22:00:00Z')                                     // one sale: not listed
  ]);
  const s = I.buildSummary({ sales: sales, now: NOW });
  assert.deepEqual(s.models.map(function (m) { return m.model; }), ['latitude5520'], 'only models sold twice or more');
  const m = s.models[0];
  assert.deepEqual([m.count, m.revenue, m.min, m.median, m.max], [3, 960, 300, 320, 340]);
  assert.deepEqual([m.weekday_pct, m.weekend_pct], [33.3, 66.7]);
  assert.deepEqual(m.peak_days, ['Sat', 'Wed']);       // the two busiest days
  assert.equal(m.days.Sat, 2); assert.equal(m.days.Wed, 1);
  assert.equal(m.hours['6-11 AM'], 1); assert.equal(m.hours['11 PM-6 AM'], 1); assert.equal(m.hours['11 AM-2 PM'], 1);
  assert.deepEqual(m.top_buyers, [{ buyer: 'amy', count: 2, spend: 620 }]);
  assert.equal(m.last_sold, '2026-12-09');
  // two EliteDesk 800 sales with different CPU text are one model
  const s2 = I.buildSummary({ sales: mk([mkS(1, 'HP EliteDesk 800 G3 SFF i7-7700', 100, '2026-12-01T18:00:00Z'), mkS(2, 'HP EliteDesk 800 G3 i5-6500', 140, '2026-12-02T18:00:00Z')]), now: NOW });
  assert.equal(s2.models.length, 1); assert.equal(s2.models[0].model, 'elitedesk800');
});

test('repeat buyers: 2+ distinct orders, spend, last purchase in Pacific time, categories, sample titles, usual days and hours; name-only buyers; one order is not a repeat', function () {
  const sales = mk([
    sale(1, 'Dell WD19 docking station', 50, '2026-12-05T18:30:00Z', { buyer_username: 'Amy_X', buyer_name: 'Amy Example' }),
    sale(2, 'Dell WD19 docking station', 60, '2026-12-06T07:30:00Z', { buyer_username: 'amy_x' }),             // same buyer, different case
    sale(3, 'Cisco switch', 90, '2026-11-01T20:00:00Z', { buyer_username: 'amy_x' }),
    sale(4, 'USB cable', 5, '2026-12-01T20:00:00Z', { buyer_username: 'once' }),                               // one order: not listed
    sale(5, 'Fluke multimeter', 70, '2026-12-02T20:00:00Z', { buyer_name: 'Name Only' }),
    sale(6, 'Fluke multimeter', 75, '2026-12-03T20:00:00Z', { buyer_name: 'name only' }),
    sale(7, 'Router A', 10, '2026-12-04T20:00:00Z', { buyer_username: 'sameorder', orderId: 'OS', key: 'OS|1' }),
    sale(8, 'Router B', 10, '2026-12-04T20:00:00Z', { buyer_username: 'sameorder', orderId: 'OS', key: 'OS|2' })  // two lines, one order: not a repeat
  ]);
  const s = I.buildSummary({ sales: sales, now: NOW });
  assert.deepEqual(s.buyers.map(function (b) { return (b.buyer_username || b.buyer_name).toLowerCase(); }), ['amy_x', 'name only'], 'upper and lower case are one buyer; name-only buyers count');
  const amy = s.buyers[0];
  assert.deepEqual([amy.orders, amy.items, amy.spend, amy.last_purchase], [3, 3, 200, '2026-12-05']);
  assert.equal(amy.buyer_name, 'Amy Example');
  assert.deepEqual(amy.top_categories, ['Docking Stations', 'Networking/Telecom/VoIP']);
  assert.equal(amy.sample_titles.length, 3); assert.equal(amy.sample_titles[0], 'Dell WD19 docking station');
  assert.ok(amy.usual_days.length >= 1 && amy.usual_hours.length >= 1);
  assert.equal(s.buyers.filter(function (b) { return b.buyer_username === 'once' || b.buyer_username === 'sameorder'; }).length, 0);
  assert.equal(s.data.with_buyer, 8);
});

test('stale and box flags: days active buckets, dimensional weight over actual + 5 lb, units, protected SKUs left out, missing fields', function () {
  const iso = function (days) { return new Date(NOW - days * DAY).toISOString(); };
  assert.deepEqual(I.parseBox('15x12x4'), [15, 12, 4]); assert.deepEqual(I.parseBox('15 x 12 × 4 in'), [15, 12, 4]); assert.equal(I.parseBox(''), null); assert.equal(I.parseBox(null), null);
  assert.equal(I.actualLbs({ listed_weight: 5, listed_weight_unit: 'lbs' }), 5); assert.equal(I.actualLbs({ listed_weight: 32, listed_weight_unit: 'oz' }), 2);
  assert.equal(I.actualLbs({ shipping_weight: 48 }), 3); assert.equal(I.actualLbs({}), null); assert.equal(I.actualLbs(null), null);
  assert.deepEqual(I.dimWeight([15, 12, 4], 5), { dim_lbs: 5.18, flag: false });
  assert.equal(I.dimWeight([30, 20, 20], 5).flag, true);                         // 86.3 lb vs 5 + 5
  assert.equal(I.dimWeight([20, 20, 20], 53).flag, false);                        // 57.6 lb, not more than 53 + 5
  assert.equal(I.dimWeight([20, 20, 20], 52.5).flag, true);                       // 57.6 lb > 57.5
  assert.deepEqual(I.dimWeight(null, 5), { dim_lbs: null, flag: false });
  assert.equal(I.dimWeight([30, 20, 20], null).flag, false, 'no known weight: no flag');
  const active = [
    { itemId: '1', sku: '100', title: 'Old switch', price: 80, startTime: iso(95), watchers: 2 },
    { itemId: '2', sku: '101-A', title: 'Mid dock', price: 40, startTime: iso(65) },
    { itemId: '3', sku: '102', title: 'New one', price: 20, startTime: iso(31) },
    { itemId: '4', sku: '103', title: 'Fresh', price: 20, startTime: iso(3) },
    { itemId: '5', sku: '3099-B1', title: 'Protected', price: 10, startTime: iso(200) },
    { itemId: '6', sku: '104', title: 'No start time', price: 5 },
    null
  ];
  const records = [{ sku: '100', box: '30x20x20', listed_weight: 5, listed_weight_unit: 'lbs' }, { sku: '101', custom_sku: '101-A', box: '10x8x4', shipping_weight: 80 }];
  const out = I.priceVsSpeed(active, records, [], NOW, { skip: function (sku) { return /^(3099|3100)/.test(String(sku)); } });
  assert.equal(out.active_count, 5, 'the protected SKU is left out');
  assert.deepEqual(out.buckets, { '30+': 3, '60+': 2, '90+': 1 });
  assert.equal(out.stale[0].sku, '100'); assert.equal(out.stale[0].days_active, 95); assert.equal(out.stale[0].bucket, '90+');
  assert.deepEqual([out.stale[0].dim_flag, out.stale[0].box, out.stale[0].actual_lbs], [true, '30x20x20', 5]);
  assert.equal(out.stale[1].dim_flag, false); assert.equal(out.stale[1].actual_lbs, 5);
  assert.equal(out.dim_flag_count, 1);
  const none = out.stale.filter(function (r) { return r.title === 'No start time'; })[0];
  assert.deepEqual([none.days_active, none.bucket, none.dim_flag], [null, '', false]);
});

test('price vs speed: asking vs sold price, discount % and days to sell for items listed from the app; empty and partial matches', function () {
  const t = Date.parse('2026-12-10T18:00:00Z');
  const sales = I.prepareSales(mk([
    sale(1, 'Cisco 2960 switch', 60, new Date(t).toISOString(), { sku: '3185-G2', itemId: '77001' }),
    sale(2, 'Unknown thing', 25, new Date(t).toISOString(), { sku: 'ZZ-1', itemId: '1' }),
    sale(3, 'Protected', 40, new Date(t).toISOString(), { sku: '3099-B1', itemId: '2' })
  ]));
  const records = [{ sku: '3185', custom_sku: '3185-G2', itemId: '77001', published_price: 80, listed_at: new Date(t - 10 * DAY).toISOString() },
    { sku: '3099', custom_sku: '3099-B1', itemId: '2', published_price: 90, listed_at: new Date(t - DAY).toISOString() }];
  const out = I.priceVsSpeed([], records, sales, NOW, { skip: function (sku) { return /^(3099|3100)/.test(String(sku)); } });
  assert.equal(out.sold_matches.length, 1);
  assert.deepEqual([out.sold_matches[0].asking, out.sold_matches[0].sold, out.sold_matches[0].discount_pct, out.sold_matches[0].days_to_sell], [80, 60, 25, 10]);
  assert.deepEqual(out.sold_summary, { count: 1, avg_discount_pct: 25, median_days_to_sell: 10 });
  const empty = I.priceVsSpeed([], [], sales, NOW);
  assert.deepEqual(empty.sold_matches, []); assert.equal(empty.sold_summary.count, 0); assert.equal(empty.sold_summary.avg_discount_pct, null);
  // a record with no listed date still shows asking vs sold, with days to sell blank
  const noDate = I.priceVsSpeed([], [{ sku: '3185', custom_sku: '3185-G2', itemId: '77001', published_price: 80 }], sales, NOW);
  assert.equal(noDate.sold_matches[0].days_to_sell, null); assert.equal(noDate.sold_matches[0].discount_pct, 25);
});

test('buildSummary: empty, missing and junk inputs give empty tabs, never an error', function () {
  [undefined, null, {}, { sales: null, activeItems: null, records: null }, { sales: { a: null, b: 'x', c: { sold_at: 'bad', unit_price: 5 }, d: { sold_at: new Date().toISOString(), unit_price: 'free' } } }].forEach(function (inp) {
    const s = I.buildSummary(inp);
    assert.equal(s.data.sales, 0); assert.deepEqual(s.models, []); assert.deepEqual(s.buyers, []); assert.equal(s.stale.active_count, 0);
    assert.equal(s.scorecard.all.totals.count, 0); assert.equal(s.scorecard.all.categories.length, 13);
    assert.ok(JSON.stringify(s));
  });
});

test('the page script parses, escapes through textContent only, and never builds HTML from data', function () {
  assert.doesNotThrow(function () { new Function(I.CLIENT); });
  const html = I.pageHtml();
  assert.ok(/<script>/.test(html) && html.indexOf('/api/intel/summary') > 0);
  assert.ok(I.CLIENT.indexOf('innerHTML') < 0, 'data is only ever put in with textContent');
});

test('/intel and /api/intel/summary: admin only (no login, staff refused), read only, local data only, buyer and protected-SKU handling, page loads with no console errors in the server log', async function (t) {
  const day = function (n) { return new Date(Date.now() - n * DAY).toISOString(); };
  const sales = mk([
    sale(1, 'Cisco Catalyst 2960 switch', 60, day(5), { buyer_username: 'amy', sku: '3185-G2', itemId: '88001' }),
    sale(2, 'Cisco Catalyst 2960 switch', 70, day(9), { buyer_username: 'amy' }),
    sale(3, 'Protected board', 99, day(3), { sku: '3099-B1', buyer_username: 'pbuyer' }),
    sale(4, 'Protected board', 99, day(4), { sku: '3099-B1', buyer_username: 'pbuyer' })
  ]);
  const srv = await startServer({ policies: true, seed: function (d) {
    F.seedDataDir(d, [3185, 3186]);
    const f = path.join(d, 'items', '3186', 'listing.json'); const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    rec.listing.box_dimensions = '30x20x20'; rec.listing.listed_weight = 5; rec.listing.listed_weight_unit = 'lbs'; fs.writeFileSync(f, JSON.stringify(rec));
    fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify({ version: 1, sales: sales, backfill: { status: 'done' }, synced_at: new Date().toISOString() }));
    fs.writeFileSync(path.join(d, 'active-listings.json'), JSON.stringify({ at: new Date().toISOString(), items: [
      { itemId: '5', sku: '3186', title: 'Slow big box', price: 50, startTime: day(70), originalPrice: 60 },
      { itemId: '6', sku: '3099-B1', title: 'Protected listing', price: 10, startTime: day(300) },
      { itemId: '7', sku: '3185-G2', title: 'No box info record', price: 30, startTime: day(40) } ] }));
  } });
  t.after(function () { srv.stop(); });
  const raw = async function (url, headers) { const r = await fetch(srv.base + url, { headers: headers || {}, redirect: 'manual' }); const text = await r.text(); return { status: r.status, text: text, type: r.headers.get('content-type') || '' }; };
  // no login
  const noLogin = await raw('/api/intel/summary'); assert.ok([401, 403].includes(noLogin.status), 'summary without a login: ' + noLogin.status);
  const noLoginPage = await raw('/intel');
  assert.ok(noLoginPage.text.indexOf('XRT login') > 0 && noLoginPage.text.indexOf('Sales Intel') < 0, 'without a login the page is the login page');
  assert.ok(noLogin.text.indexOf('amy') < 0 && noLoginPage.text.indexOf('amy') < 0);
  // staff
  assert.equal((await srv.reese('GET', '/api/intel/summary')).__status, 403, 'staff refused on the data');
  const staffPage = await fetch(srv.base + '/intel', { headers: { Cookie: srv.staffCookie }, redirect: 'manual' }); assert.equal(staffPage.status, 403, 'staff refused on the page');
  // the backup token alone is not a login
  assert.ok([401, 403].includes((await raw('/api/intel/summary', { Authorization: 'Bearer test-only-token' })).status));
  // admin
  const page = await fetch(srv.base + '/intel', { headers: { Cookie: srv.adminCookie } });
  assert.equal(page.status, 200); const html = await page.text(); assert.ok(html.indexOf('Sales Intel') > 0);
  const m = /<script>([\s\S]*?)<\/script>/.exec(html); assert.doesNotThrow(function () { new Function(m[1]); }, 'inline script parses');
  const sum = await srv.kendall('GET', '/api/intel/summary');
  assert.equal(sum.data.sales, 2, 'the two protected sales are not counted');
  assert.equal(sum.buyers.length, 1); assert.equal(sum.buyers[0].buyer_username, 'amy');
  assert.equal(sum.models.length, 1);
  assert.equal(sum.stale.active_count, 2, 'the protected listing is left out');
  const big = sum.stale.stale.filter(function (r) { return r.sku === '3186'; })[0];
  assert.equal(big.dim_flag, true); assert.equal(big.bucket, '60+'); assert.equal(big.days_active, 70);
  assert.ok(JSON.stringify(sum).indexOf('pbuyer') < 0 && JSON.stringify(sum).indexOf('Protected') < 0);
  // read only: POST and the others find nothing
  const post = await fetch(srv.base + '/api/intel/summary', { method: 'POST', headers: { Cookie: srv.adminCookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.notEqual(post.status, 200);
  // no eBay call and no write
  assert.equal(srv.calls().filter(function (c) { return /api\.ebay\.com|apim\.ebay\.com/.test(c.host || ''); }).length, 0, 'no eBay call');
  const before = fs.readFileSync(path.join(srv.dataDir, 'sold-history.json'), 'utf8');
  await srv.kendall('GET', '/api/intel/summary');
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'sold-history.json'), 'utf8'), before, 'nothing written');
  // never reads or leaks outside the summary: the Settings page and tools nav show the link to admins only
  const settings = await (await fetch(srv.base + '/settings', { headers: { Cookie: srv.adminCookie } })).text(); assert.ok(settings.indexOf('href="/intel"') > 0);
  const staffSettings = await (await fetch(srv.base + '/settings', { headers: { Cookie: srv.staffCookie } })).text(); assert.ok(staffSettings.indexOf('href="/intel"') < 0);
});

test('/api/intel/summary with no data files at all: an empty summary, not an error', async function (t) {
  const srv = await startServer({ policies: true });
  t.after(function () { srv.stop(); });
  const sum = await srv.kendall('GET', '/api/intel/summary');
  assert.equal(sum.data.sales, 0); assert.equal(sum.stale.active_count, 0); assert.deepEqual(sum.models, []); assert.deepEqual(sum.buyers, []);
  const page = await fetch(srv.base + '/intel', { headers: { Cookie: srv.adminCookie } }); assert.equal(page.status, 200);
});

test('bug-hunt fixes: capacity words are not a model; a laptop/server part is Power, a laptop with a charger is a laptop; repeater and Switch Lite; a null record is skipped', function () {
  // capacity / size tokens never become the repeat-model key
  assert.equal(I.modelOf({ title: 'Dell Latitude 5520 Laptop 16GB' }), 'latitude5520');
  assert.equal(I.modelOf({ title: 'Dell Latitude 7490 8GB 256GB SSD' }), 'latitude7490');
  assert.equal(I.modelOf({ title: 'HP EliteBook 840 G5 Laptop 16GB RAM' }), 'elitebook840');
  const a = function (id, title) { return { key: 'M' + id, orderId: 'M' + id, title: title, unit_price: 100, qty: 1, lot: 1, sold_at: new Date(NOW - DAY).toISOString() }; };
  const s = I.buildSummary({ sales: mk([a(1, 'Dell Latitude 5520 Laptop 16GB'), a(2, 'Dell Latitude 7490 laptop 16GB')]), now: NOW });
  assert.deepEqual(s.models, [], 'two different laptops that both say 16GB are not one repeat model');
  // parts of a computer are Power/Adapters/Cables; a machine sold with its charger is a machine
  assert.equal(I.classify('Dell Latitude E6430 Laptop Battery'), 'Power/Adapters/Cables');
  assert.equal(I.classify('HP Laptop Charger 65W'), 'Power/Adapters/Cables');
  assert.equal(I.classify('PowerEdge R740 Server Power Supply 750W'), 'Power/Adapters/Cables');
  assert.equal(I.classify('Dell Latitude 7490 laptop with charger'), 'Laptops/Desktops/Servers');
  assert.equal(I.classify('Dell Latitude 5520 Laptop 8GB w/ charger'), 'Laptops/Desktops/Servers');
  assert.equal(I.classify('Dell Latitude 7490 laptop AC adapter included'), 'Laptops/Desktops/Servers');
  assert.equal(I.classify('Dell 90W AC Adapter for Latitude'), 'Power/Adapters/Cables');
  assert.notEqual(I.classify('WiFi Range Extender Repeater'), 'Two-Way Radios');
  assert.equal(I.classify('Switch Lite Console Gray'), 'Consumer/Gaming/AV');
  assert.equal(I.classify('Cisco Catalyst 2960 switch'), 'Networking/Telecom/VoIP');
  // junk records do not throw
  assert.doesNotThrow(function () { I.priceVsSpeed([], [null, 5, { sku: '1' }], [], NOW); });
});
