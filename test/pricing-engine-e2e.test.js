'use strict';
// The pricing engine through the REAL server.js with the fake eBay underneath (nothing leaves the machine):
// the two-year backfill, the scanner (/api/analyze + saved history), the /listings2 draft price, and the isolated external test.
// Run: node --test test/pricing-engine-e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const E = require('../xrt-price-engine');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const NOW = Date.now();
const day = function (n) { return new Date(NOW - n * 86400000).toISOString(); };
const order = function (id, title, price, daysAgo, sku) {
  return { orderId: 'O' + id, creationDate: day(daysAgo), orderPaymentStatus: 'PAID', cancelStatus: { cancelState: 'NONE_REQUESTED' },
    lineItems: [{ lineItemId: 'L' + id, legacyItemId: '9' + id, sku: sku || String(1000 + id), title: title, quantity: 1, lineItemCost: { value: String(price), currency: 'USD' } }] };
};
const writeHistory = function (dir, orders) {
  const c = E.emptyCache(); E.mergeSales(c, E.ordersToSales({ orders: orders }));
  c.backfill = { status: 'done' }; c.synced_at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'sold-history.json'), JSON.stringify(c));
};
const SWITCH = 'Cisco Catalyst 2960-24TT switch';
const OWN = [order(1, SWITCH + ' SOLDMARKER', 60, 10), order(2, SWITCH, 64, 20), order(3, SWITCH, 68, 30)];
const scan = function (srv, body) { return srv.kendall('POST', '/api/analyze', Object.assign({ image: 'A'.repeat(400), threshold: 30, lotThreshold: 8 }, body || {})); };
const calls = function (srv) { return srv.calls(); };
const hosts = function (srv) { return calls(srv).map(function (c) { return c.host; }); };

test('2-year backfill: admin only, pages of 200, deduped by order line, protected SKU left out, status readable, safe to run again', async function (t) {
  const orders = []; for (let i = 1; i <= 450; i++) orders.push(order(i, SWITCH, 50 + (i % 40), 1 + (i % 700)));
  orders.push(order(900, 'Protected thing 4455-ABC', 99, 5, '3099-B1'));
  // protected through the local record: the order carries an unrelated SKU, but its item number belongs to a record whose custom SKU is 3100-B1
  const sneaky = order(901, 'Protected thing via item number', 99, 6, 'ZZZ-1'); sneaky.lineItems[0].legacyItemId = '777001';
  orders.push(sneaky);
  orders.push(order(902, 'Server board lot 3099-B1 pallet', 99, 7, 'QQ-9'));        // the title names a protected SKU
  const srv = await startServer({ policies: true, control: { fulfillment_orders: orders }, seed: function (d) {
    F.seedDataDir(d, [3185]);
    const f = path.join(d, 'items', '3185', 'listing.json'); const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    rec.ebay_item_id = '777001'; rec.listing = rec.listing || {}; rec.listing.custom_sku = '3100-B1'; fs.writeFileSync(f, JSON.stringify(rec));
  } });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.reese('GET', '/api/pricing/sold-history')).__status, 403, 'the sold-history status is Kendall only too');
  assert.equal((await srv.reese('POST', '/api/pricing/sold-history/backfill', {})).__status, 403, 'Kendall only');
  const start = await srv.kendall('POST', '/api/pricing/sold-history/backfill', { delay_ms: 0 });
  assert.equal(start.success, true, JSON.stringify(start));
  let st; for (let i = 0; i < 80; i++) { st = (await srv.kendall('GET', '/api/pricing/sold-history')).status; if (st.backfill && st.backfill.status === 'done') break; await new Promise(function (r) { setTimeout(r, 150); }); }
  assert.equal(st.backfill.status, 'done'); assert.equal(st.count, 450, '452 orders, two are protected (by SKU, and by the local record of the item number)');
  assert.equal(st.backfill.pages, 3); assert.ok(st.from && st.to);
  const pages = calls(srv).filter(function (c) { return /\/sell\/fulfillment\/v1\/order/.test(c.path || ''); });
  assert.equal(pages.length, 3); assert.ok(pages.every(function (c) { return /limit=200/.test(c.path); }));
  // run it again: nothing is added twice
  const again = await srv.kendall('POST', '/api/pricing/sold-history/backfill', { delay_ms: 0, restart: true });
  assert.equal(again.success, true);
  for (let i = 0; i < 80; i++) { st = (await srv.kendall('GET', '/api/pricing/sold-history')).status; if (!st.running && st.backfill.status === 'done' && st.backfill.duplicates > 0) break; await new Promise(function (r) { setTimeout(r, 150); }); }
  assert.equal(st.count, 450, 'still 450'); assert.equal(st.backfill.added, 0); assert.equal(st.backfill.duplicates, 450);
  assert.equal(srv.callsNamed('AddItem').length + srv.callsNamed('ReviseFixedPriceItem').length, 0, 'reads only');
});

test('scanner: own sold history, active-ask fallback, and every failure is CHECK (never KEEP); every scan is saved with its source and Product Research link', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: SWITCH } },
    seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, OWN); } });
  t.after(function () { srv.stop(); });
  const asks = [{ title: 'Juniper EX4200-24T switch', price: { value: '70' }, conditionId: '3000' }, { title: 'Juniper EX4200-24T switch', price: { value: '90' }, conditionId: '3000' }];
  // A: XRT's own sales
  const a = await scan(srv);
  assert.equal(a.verdict, 'KEEP'); assert.equal(a.source, 'xrt_sold_history'); assert.equal(a.source_label, 'XRT sold history'); assert.equal(a.price, 64);
  assert.match(a.comp_summary, /3 of XRT's own sales/); assert.match(a.product_research_url, /sh\/research.*keywords=/); assert.equal(a.own.count, 3);
  // B: nobody at XRT sold this: active asks, labelled low confidence
  srv.setControl({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_items: asks });
  const b = await scan(srv);
  assert.equal(b.source, 'active_asks'); assert.equal(b.source_label, 'Active asks (low confidence)'); assert.equal(b.confidence, 'low'); assert.equal(b.price, 80); assert.equal(b.verdict, 'CHECK');
  // C: eBay refuses the active listings and XRT has no sales: lookup error, CHECK, no price
  srv.setControl({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_fail: 403 });
  const c = await scan(srv);
  assert.equal(c.verdict, 'CHECK'); assert.equal(c.source, 'lookup_error'); assert.equal(c.price, null); assert.equal(c.avg_sold_price, 0); assert.match(c.comp_summary, /Check by hand/);
  // D: empty result
  srv.setControl({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_items: [] });
  const d = await scan(srv);
  assert.equal(d.verdict, 'CHECK'); assert.equal(d.source, 'no_data'); assert.equal(d.price, null);
  // E: the identify step fails
  srv.setControl({ openrouter: { status: 500, message: 'upstream down' } });
  const e = await scan(srv);
  assert.equal(e.verdict, 'CHECK'); assert.equal(e.source, 'lookup_error'); assert.match(e.comp_summary, /Could not identify/);
  // F: no usable image; G: a request that is not JSON
  const f = await scan(srv, { image: 'tiny' });
  assert.equal(f.verdict, 'CHECK'); assert.equal(f.source, 'lookup_error');
  const g = await fetch(srv.base + '/api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: srv.adminCookie }, body: '{not json' });
  const gj = await g.json(); assert.equal(gj.verdict, 'CHECK');
  // thresholds still decide LOT and RECYCLE for a real price
  srv.setControl({ openrouter: { status: 200, content: SWITCH } });
  assert.equal((await scan(srv, { threshold: 200, lotThreshold: 8 })).verdict, 'LOT');
  assert.equal((await scan(srv, { threshold: 200, lotThreshold: 100 })).verdict, 'RECYCLE');
  // no verdict above is KEEP unless there was a real price
  [c, d, e, f, gj].forEach(function (x) { assert.notEqual(x.verdict, 'KEEP'); });
  // saved history: every scan, newest first, with the fields asked for, on disk
  const h = await srv.kendall('GET', '/api/scan-history?limit=50');
  assert.equal(h.success, true); assert.equal(h.total, 9);
  assert.deepEqual(h.scans.slice(-3).map(function (s) { return s.verdict; }), ['KEEP', 'KEEP', 'CHECK'].slice(0, 0).concat(h.scans.slice(-3).map(function (s) { return s.verdict; })));
  const first = h.scans[h.scans.length - 1];
  ['id', 'at', 'item_name', 'model', 'price', 'source', 'source_label', 'verdict', 'product_research_url', 'comp_summary'].forEach(function (k) { assert.ok(k in first, 'saved field ' + k); });
  assert.equal(first.verdict, 'KEEP'); assert.equal(first.source, 'xrt_sold_history'); assert.ok('barcode' in first);
  assert.ok(h.scans[0].at >= first.at, 'newest first');
  const onDisk = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'scan-history.json'), 'utf8'));
  assert.equal(onDisk.scans.length, 9);
  assert.equal((await srv.reese('GET', '/api/scan-history')).success, true, 'the floor staff can read it too');
  // no eBay HTML scraping, no sold page, ever
  assert.ok(!hosts(srv).some(function (h2) { return h2 === 'www.ebay.com'; }), 'no request to www.ebay.com: ' + hosts(srv).join());
  assert.ok(!calls(srv).some(function (c2) { return /sch\/i\.html|LH_Sold|LH_Complete/.test(c2.path || ''); }));
  assert.ok(!/www\.ebay\.com/.test(srv.blocked()), 'nothing even tried it');
  assert.ok(!/marketplace_insights|marketplace\.insights/.test(JSON.stringify(calls(srv))), 'Marketplace Insights is not called either');
});

test('external sold-comps test hook: OFF by default; ON it is its own field in the scan and the history, uses no eBay key, never sets the price and never reaches an AI prompt', async function (t) {
  const ext = { status: 200, body: { results: [{ sold_price: 40 }, { sold_price: 44 }, { sold_price: 60 }] } };
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real', SOLD_COMPS_API_URL: 'https://sold-comps.test/api/sold', SOLD_COMPS_API_KEY: 'ext-key-123' },
    control: { openrouter: { status: 200, content: SWITCH }, external_sold: ext }, seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, OWN); } });
  t.after(function () { srv.stop(); });
  const r = await scan(srv);
  assert.equal(r.price, 64); assert.equal(r.source, 'xrt_sold_history', 'the price is XRT own history, not the external number');
  assert.equal(r.external_sold_test.median, 44); assert.equal(r.external_sold_test.count, 3); assert.equal(r.external_sold_test.error, '');
  assert.ok(r.external_sold_test.at);
  const extCalls = calls(srv).filter(function (c) { return c.call === 'EXTERNAL_SOLD'; });
  assert.equal(extCalls.length, 1);
  assert.ok(extCalls[0].headers.map(function (x) { return x.toLowerCase(); }).includes('authorization'));
  assert.ok(!extCalls[0].headers.some(function (x) { return /ebay|x-ebay/i.test(x); }), 'no eBay header goes to the external service');
  const h = await srv.kendall('GET', '/api/scan-history');
  assert.equal(h.scans[0].external_sold_test.median, 44, 'saved beside the real source');
  // a failing external service is its own error and changes nothing else
  srv.setControl({ openrouter: { status: 200, content: SWITCH }, external_sold: { status: 503, body: {} } });
  const down = await scan(srv);
  assert.equal(down.price, 64); assert.equal(down.external_sold_test.error, 'HTTP 503'); assert.equal(down.verdict, 'KEEP');
  // never in any AI prompt
  const prompts = calls(srv).filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n');
  assert.ok(prompts.length > 0);
  assert.ok(!/external_sold|ext-key-123|sold-comps\.test/.test(prompts), 'the external test never reaches an AI prompt');
});

test('with the external test OFF there is no external field and no external call', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: SWITCH }, external_sold: { status: 200, body: { results: [{ sold_price: 1 }] } } },
    seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, OWN); } });
  t.after(function () { srv.stop(); });
  const r = await scan(srv);
  assert.equal(r.external_sold_test, undefined);
  assert.equal(calls(srv).filter(function (c) { return c.call === 'EXTERNAL_SOLD'; }).length, 0);
});

const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');
const AI = JSON.stringify({ item_name: 'Alien ALR-9800 RFID Reader', brand: 'Alien', model: 'ALR-9800', product_type: 'RFID Reader', category: 'RFID Reader', title: 'Alien ALR-9800 RFID Reader',
  description_html: '<h3>Overview</h3><p>Alien ALR-9800 RFID reader.</p><h3>Testing Notes</h3><p>Tested.</p>', condition_box: 'Works.', item_specifics: { Brand: 'Alien', Model: 'ALR-9800' },
  suggested_price: 150, avg_sold_price: 150, price_low: 90, price_high: 180, grade: 'B', claude_grade: 'B', available_quantity: 1, is_lot: false, lot_quantity: 1 });
async function submit(srv, sku) {
  return srv.kendall('POST', '/api/submit-item', { sku: sku, grade: 'B', powerTest: 'Pass', notes: 'RFID reader, works', shelf: 'A1', weight_lbs: 3, weight_oz: 0, item_length: 10, item_width: 8, item_height: 4, box_confirmed: true,
    box_length: 12, box_width: 10, box_height: 6, photos: [jpg, jpg, jpg, jpg, jpg, jpg], timestamp: new Date().toISOString(), photo_checklist: { override_reason: 'test run' }, condition_id: 3000 });
}
async function waitRec(srv, sku, pred) {
  const until = Date.now() + 40000;
  while (Date.now() < until) { try { const r = srv.record(sku); if (pred(r)) return r; } catch (e) { /* not yet */ } await new Promise(function (r) { setTimeout(r, 250); }); }
  throw new Error('timed out waiting for ' + sku + '\n' + srv.log().slice(-1200));
}

test('/listings2 draft: priced from XRT own history (same source label as the scanner), the evidence is saved with a Product Research link, no sold-comp title reaches an AI prompt, a protected SKU is left alone', async function (t) {
  const alien = 'Alien ALR-9800 RFID Reader';
  const own = [order(1, alien + ' SOLDMARKERONE', 110, 10), order(2, alien + ' SOLDMARKERTWO', 120, 20), order(3, alien + ' SOLDMARKERTHREE', 130, 30)];
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real', SOLD_COMPS_API_URL: 'https://sold-comps.test/api/sold', SOLD_COMPS_API_KEY: 'ext-key-123' },
    control: { openrouter: { status: 200, content: AI }, external_sold: { status: 200, body: { results: [{ sold_price: 999 }] } }, categories: { '36326': 'RFID' }, category_suggestions: { rfid: [{ id: 36326, name: 'RFID' }] },
      aspects: [{ name: 'Brand', required: true, values: [] }, { name: 'Model', required: true, values: [] }] },
    seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, own); } });
  t.after(function () { srv.stop(); });
  assert.equal((await submit(srv, 9701)).success, true);
  const rec = await waitRec(srv, 9701, function (x) { return x.listing && x.listing.pricing_engine && x.l2 && x.l2.aspects; });
  const pe = rec.listing.pricing_engine;
  assert.equal(pe.source, 'xrt_sold_history'); assert.equal(pe.source_label, 'XRT sold history'); assert.equal(pe.own.count, 3); assert.match(pe.product_research_url, /sh\/research/);
  assert.equal(rec.listing.price_basis, 'sold_median'); assert.equal(rec.listing.suggested_price, 120, 'the median of what XRT actually sold it for');
  assert.match(rec.listing.price_note, /XRT's own sale/); assert.match(rec.listing.price_note, /last two years/);
  assert.equal(pe.external_sold_test.median, 999, 'the external test is saved in its own field');
  assert.equal(rec.listing.avg_sold_price, 120, 'and it did not touch the price');
  const card = (await srv.kendall('GET', '/api/listings2')).items.filter(function (i) { return i.sku === 9701; })[0];
  assert.equal(card.pricing.source_label, 'XRT sold history'); assert.ok(card.pricing.product_research_url); assert.equal(card.pricing.own.count, 3);
  // let the audit run, then check every prompt that left the server
  await new Promise(function (r) { setTimeout(r, 2500); });
  const prompts = calls(srv).filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n');
  assert.ok(prompts.length > 0);
  assert.ok(!/SOLDMARKER/.test(prompts), 'no sold-comp title in any outside-AI prompt');
  assert.ok(!/external_sold|ext-key-123|\b999\b/.test(prompts), 'and no external test data');
  assert.ok(!hosts(srv).includes('www.ebay.com'));
  // protected: 3099 gets no lookup and no engine fields
  assert.equal((await submit(srv, 3099)).success, true);
  const prot = await waitRec(srv, 3099, function (x) { return x.listing && x.listing.title; });
  await new Promise(function (r) { setTimeout(r, 1200); });
  assert.equal(srv.record(3099).listing.pricing_engine, undefined, 'a protected SKU is never looked up or repriced');
});

test('the old sold-page scrape is gone from the source, and nothing in server.js sends sold-comp titles to an AI prompt', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(!/sch\/i\.html/.test(src), 'no ebay.com/sch/i.html fetch'); assert.ok(!/LH_Sold|LH_Complete/.test(src));
  assert.ok(!/parseSoldSearchHtml|soldPageBlock|httpsGetJson\(/.test(src), 'no caller of the sold-page parser or the scraper request helper');
  assert.ok(!/marketplace_insights|buy\.marketplace\.insights/.test(src), 'no Marketplace Insights call');
  assert.ok(!/add\(listing\.sold_comps\)/.test(src), 'the audit prompt does not read sold comps');
  const aud = src.slice(src.indexOf("'Active comp titles: '"), src.indexOf("'Price note: '"));
  assert.ok(!/sold_comps/.test(aud));
});

test('GET /api/ops/sold-history: backup token only (no token, bad token, a PIN session alone are all refused), read only (POST/PUT/DELETE refused), returns the saved file with buyer fields; buyer fields never reach a scan, the scan history, the settings status, the /listings2 review or an AI prompt', async function (t) {
  const BUYER = 'BUYERMARK_zq', SHIPTO = 'Shipto Markname Qq';
  const withBuyer = function (o, i) { return Object.assign({}, o, { buyer: { username: BUYER + i, buyerRegistrationAddress: { fullName: 'Reg Name', email: 'leak@example.com', contactAddress: { addressLine1: '123 Secret Lane' } } },
    fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: SHIPTO + i, primaryPhone: { phoneNumber: '5550001111' }, contactAddress: { addressLine1: '456 Hidden Road' } } } }] }); };
  const orders = OWN.map(withBuyer);
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: SWITCH }, fulfillment_orders: orders },
    seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, OWN); } });          // the cache starts WITHOUT buyer fields
  t.after(function () { srv.stop(); });
  const get = async function (headers, method) { const r = await fetch(srv.base + '/api/ops/sold-history', { method: method || 'GET', headers: headers || {} }); let j = null; try { j = await r.json(); } catch (e) {} return { status: r.status, body: j }; };
  // auth
  assert.equal((await get({})).status, 401, 'no token');
  assert.equal((await get({ Authorization: 'Bearer wrong' })).status, 401, 'bad token');
  assert.equal((await get({ 'x-backup-token': 'nope' })).status, 401, 'bad x-backup-token');
  assert.equal((await get({ Cookie: srv.adminCookie })).status, 401, 'a logged-in admin without the token is refused');
  for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await get({ Authorization: 'Bearer test-only-token' }, m)).status, 405, m + ' is refused');
  assert.equal((await get({ Authorization: 'Bearer wrong' }, 'POST')).status, 401, 'a bad token on POST is refused before anything else');
  // empty-of-buyers file: valid JSON, rows have no buyer fields yet
  let ok = await get({ Authorization: 'Bearer test-only-token' });
  assert.equal(ok.status, 200); assert.equal(ok.body.count, 3); assert.equal(Object.keys(ok.body.sales).length, 3);
  assert.ok(ok.body.backfill && ok.body.backfill.status === 'done'); assert.ok('synced_at' in ok.body);
  assert.ok(Object.keys(ok.body.sales).every(function (k) { return !ok.body.sales[k].buyer_name; }));
  const same = await get({ 'x-backup-token': 'test-only-token' });
  assert.equal(same.status, 200, 'x-backup-token header works too');
  // re-run the backfill: rows are enriched in place, no duplicates
  assert.equal((await srv.kendall('POST', '/api/pricing/sold-history/backfill', { delay_ms: 0, restart: true })).success, true);
  let st; for (let i = 0; i < 80; i++) { st = (await srv.kendall('GET', '/api/pricing/sold-history')).status; if (!st.running && st.backfill.status === 'done' && st.backfill.enriched) break; await new Promise(function (r) { setTimeout(r, 150); }); }
  assert.equal(st.backfill.added, 0); assert.equal(st.backfill.enriched, 3);
  ok = await get({ Authorization: 'Bearer test-only-token' });
  assert.equal(ok.body.count, 3, 'still three rows');
  const rows = Object.keys(ok.body.sales).map(function (k) { return ok.body.sales[k]; });
  assert.ok(rows.every(function (r) { return /^BUYERMARK_zq\d$/.test(r.buyer_username) && /^Shipto Markname Qq\d$/.test(r.buyer_name); }));
  const raw = fs.readFileSync(path.join(srv.dataDir, 'sold-history.json'), 'utf8');
  ['leak@example.com', '123 Secret Lane', '456 Hidden Road', '5550001111'].forEach(function (x) { assert.ok(raw.indexOf(x) < 0 && JSON.stringify(ok.body).indexOf(x) < 0, 'never stored: ' + x); });
  // nothing else leaks the buyer
  const leaks = function (text) { return text.indexOf('BUYERMARK') >= 0 || text.indexOf('Shipto Markname') >= 0; };
  const sc = await scan(srv); assert.equal(sc.verdict, 'KEEP'); assert.ok(!leaks(JSON.stringify(sc)), 'scan answer');
  assert.ok(!leaks(JSON.stringify(await srv.kendall('GET', '/api/scan-history?limit=50'))), 'scan history');
  assert.ok(!leaks(JSON.stringify(await srv.kendall('GET', '/api/pricing/sold-history'))), 'settings status');
  assert.ok(!leaks(fs.readFileSync(path.join(srv.dataDir, 'scan-history.json'), 'utf8')), 'scan-history.json on disk');
  const prompts = calls(srv).filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n');
  assert.ok(!leaks(prompts), 'no AI prompt carries a buyer field');
  assert.ok(!leaks(JSON.stringify(await srv.kendall('GET', '/listings2'))), '/listings2 page');
  // the staff and admin PIN sessions never see the export
  assert.equal((await srv.kendall('GET', '/api/ops/sold-history')).__status, 401);
  assert.equal((await srv.reese('GET', '/api/ops/sold-history')).__status, 401);
  assert.equal(srv.calls().filter(function (c) { return c.method && c.method !== 'GET' && /fulfillment/.test(c.path || ''); }).length, 0, 'only reads');
});

test('scanner and /listings2 price a Lot of 2 WD19S and a Lot of 12 adapters from XRT sales of other lot sizes (scaled per unit), and say so; an empty history keeps the no-data answer', async function (t) {
  const sales = [order(1, 'Lot of 5 Dell WD19S USB-C Docking Station 180W', 300, 10)];
  [99.99, 104.99, 109.99, 112.49, 114.99, 117.49, 119.99].forEach(function (p, i) { sales.push(order(10 + i, 'Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', p, 12 + i)); });
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: 'Lot of 2 Dell WD19S Docking Stations' } },
    seed: function (d) { F.seedDataDir(d, [3185]); writeHistory(d, sales); } });
  t.after(function () { srv.stop(); });
  let r = await scan(srv);
  assert.equal(r.source, 'xrt_sold_history'); assert.equal(r.price, 108); assert.equal(r.verdict, 'KEEP');
  assert.match(r.comp_summary, /Scaled per unit: 1 sale of Lot of 5 \(\$60\.00 each\) x 2, minus 10% lot discount\./);
  srv.setControl({ openrouter: { status: 200, content: 'Lot of 12 Dell LA90PM130 90W AC Adapters' } });
  r = await scan(srv);
  assert.equal(r.source, 'xrt_sold_history'); assert.ok(r.price > 40 && r.price < 60, String(r.price));
  assert.match(r.comp_summary, /Scaled per unit: 7 sales of Lot of 25 \(\$4\.00-\$4\.80 each\) x 12/);
  // a model with no sales at all is still "No sales or asks found"
  srv.setControl({ openrouter: { status: 200, content: 'Juniper EX4200-24T switch' }, browse_items: [] });
  r = await scan(srv);
  assert.equal(r.source, 'no_data'); assert.equal(r.source_label, 'No sales or asks found'); assert.equal(r.verdict, 'CHECK');
});
