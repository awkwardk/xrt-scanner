'use strict';
// Fixtures for the throughput board (xrt-throughput.js). Real saved records from test/fixtures/listings, with dates set by hand.
// seed(dataDir, { today, edge }): today is a Pacific YYYY-MM-DD; offsets below are days before it.
//   edge: true uses the exact UTC edge times (07:30Z and 08:30Z, 07:59Z and 08:00Z). Those only mean "last night / this morning" in
//         Pacific STANDARD time (December), so the fixed-date unit test uses it and the live-clock server tests do not.
//
// Hand count, with today = 2026-12-17 (Thursday, week of Monday 12-14), edge on:
//   record  processed          listed            state
//   3185    12-16 (07:30Z 12-17)  -               not listed, Ready for Kendall
//   3186    12-17 (08:30Z)        -               not listed, Ready
//   3183    12-10                 -               not listed, Needs attention
//   3187    12-15                 12-16 (listed_at)   listed
//   3190    12-13 (processedAt 07:59Z 12-14; its timestamp says 12-01 and is ignored)   12-14 (published_at 08:00Z)   listed
//   3184    12-16                 -               HIDDEN, not listed
//   3182    12-15                 12-15           HIDDEN, listed
//   3188    12-12 (generatedAt only)   -          not listed, Needs attention, Kendall to set price
//   3189    12-11                 -               not listed, Needs attention, price_needs_kendall but Kendall typed 40 (not held)
//   3181    12-17                 -               not listed (listed_at set but no ebay_item_id, so it is not a listing), Needs attention
//   3099-B1 12-16 / 3100-B1 12-16 listed 12-16     protected: counted nowhere
//   processed by day: 12-10:1  12-11:1  12-12:1  12-13:1  12-15:2  12-16:2  12-17:2     (10 records)
//   listed by day:    12-14:1  12-15:1  12-16:1
//   sold lines: 12-16 qty2, 12-16 qty1, 12-17T07:30Z qty1 (still 12-16), 12-17T08:30Z qty1 (12-17), 12-11 qty1, protected 3099-B1 (left out)
//   sold by day (units / lines): 12-11 1/1   12-16 4/3   12-17 1/1
const fs = require('fs');
const path = require('path');
const F = require('./listings2-fixtures');
const L = require('../xrt-listings2');

function ymdAdd(ymd, n) { const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + n * 86400000); return d.toISOString().slice(0, 10); }

function write(dataDir, rec, dirName) {
  const dir = path.join(dataDir, 'items', String(dirName || rec.sku));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec, null, 2));
}

function seed(dataDir, o) {
  o = o || {};
  const today = o.today;
  const edge = !!o.edge;
  const at = function (off, hhmm) { return ymdAdd(today, off) + 'T' + (hhmm || '20:00') + ':00Z'; };
  function rec(sku, fn) { const r = F.buildRecord(sku); fn(r); write(dataDir, r); return r; }

  rec(3185, function (r) { r.meta.timestamp = edge ? at(0, '07:30') : at(-1); r.l2 = { stage: L.STAGES.RFK }; });
  rec(3186, function (r) { r.meta.timestamp = edge ? at(0, '08:30') : at(0); });
  rec(3183, function (r) { r.meta.timestamp = at(-7); });
  rec(3187, function (r) { r.meta.timestamp = at(-2); r.ebay_item_id = '110000000187'; r.listed_at = at(-1); });
  rec(3190, function (r) { r.meta.processedAt = edge ? at(-3, '07:59') : at(-4); r.meta.timestamp = at(-16); r.ebay_item_id = '110000000190'; r.published_at = edge ? at(-3, '08:00') : at(-3); });
  rec(3184, function (r) { r.meta.timestamp = at(-1); r.hidden_from_page = true; });
  rec(3182, function (r) { r.meta.timestamp = at(-2); r.listing_hidden = true; r.ebay_item_id = '110000000182'; r.listed_at = at(-2); });
  rec(3188, function (r) { delete r.meta.timestamp; r.generatedAt = at(-5); r.listing.price_needs_kendall = { text: 'No sold comps were found, so no price is guessed.' }; });
  rec(3189, function (r) { r.meta.timestamp = at(-6); r.listing.price_needs_kendall = { text: 'No comps.' }; r.listing.price_override = { price: 40 }; });
  rec(3181, function (r) { r.meta.timestamp = at(0); r.listed_at = at(0); });
  // protected: counted nowhere
  const p1 = F.buildRecord(3185); p1.sku = '3099-B1'; p1.meta.timestamp = at(-1); write(dataDir, p1, '3099-B1');
  const p2 = F.buildRecord(3185); p2.sku = '3100-B1'; p2.meta.timestamp = at(-1); p2.ebay_item_id = '110000003100'; p2.listed_at = at(-1); write(dataDir, p2, '3100-B1');
}

function sale(id, sku, qty, soldAt, extra) {
  return Object.assign({ key: 'O' + id + '|L' + id, orderId: 'O' + id, itemId: '9' + id, sku: sku, title: 'Sold thing ' + id, unit_price: 25, qty: qty, lot: 1, sold_at: soldAt,
    buyer_username: 'buyer_secret_' + id, buyer_name: 'Buyer Secret ' + id }, extra || {});
}
function seedSales(dataDir, o) {
  o = o || {};
  const today = o.today, edge = !!o.edge;
  const at = function (off, hhmm) { return ymdAdd(today, off) + 'T' + (hhmm || '20:00') + ':00Z'; };
  const list = [
    sale(1, '3187', 2, at(-1, '18:00')), sale(2, '3190', 1, at(-1, '19:00')),
    sale(3, '3185', 1, edge ? at(0, '07:30') : at(-1, '21:00')), sale(4, '3186', 1, edge ? at(0, '08:30') : at(0)),
    sale(5, '3183', 1, at(-6)), sale(6, '3099-B1', 1, at(-1))
  ];
  const sales = {}; list.forEach(function (s) { sales[s.key] = s; });
  fs.writeFileSync(path.join(dataDir, 'sold-history.json'), JSON.stringify({ version: 1, sales: sales, backfill: o.backfill === undefined ? { status: 'done' } : o.backfill, synced_at: new Date().toISOString() }));
}
function seedHours(dataDir, o) {
  const today = o.today;
  const days = {};
  days[ymdAdd(today, -1)] = { hours: 6, at: '2026-12-16T22:00:00Z', by: 'kendall' };
  days[today] = 4;
  days[ymdAdd(today, -2)] = { hours: 0, by: 'kendall' };
  fs.writeFileSync(path.join(dataDir, 'reese-hours.json'), JSON.stringify({ days: days }));
}
// Scheduled listings (added on top of seed(), so the hand count above still holds for everything else):
//   3191  processed today-3; SCHEDULED for today+3 (a future day). listed_at / published_at = the moment of scheduling (today, 10:00Z). NOT listed.
//   3192  processed today-6; SCHEDULED for today-2 17:00Z, a time that has passed. listed_at / published_at = today-6 (the scheduling moment). LIVE on today-2.
// With today = 2026-12-17: 3191 is stuck (scheduled for 2026-12-20), processed 12-14; 3192 is listed on 12-15, processed 12-11.
function seedScheduled(dataDir, o) {
  const today = o.today;
  const at = function (off, hhmm) { return ymdAdd(today, off) + 'T' + (hhmm || '20:00') + ':00Z'; };
  function rec(sku, fn) { const r = F.buildRecord(sku); fn(r); write(dataDir, r); return r; }
  rec(3191, function (r) { r.meta.timestamp = at(-3); r.ebay_item_id = '110000000191'; r.ebay_offer_status = 'SCHEDULED'; r.ebay_scheduled_time = at(3, '17:00'); r.listed_at = at(0, '10:00'); r.published_at = at(0, '10:00'); });
  rec(3192, function (r) { r.meta.timestamp = at(-6); r.ebay_item_id = '110000000192'; r.ebay_offer_status = 'SCHEDULED'; r.ebay_scheduled_time = at(-2, '17:00'); r.listed_at = at(-6, '10:00'); r.published_at = at(-6, '10:00'); });
}
function seedAll(dataDir, o) { seed(dataDir, o); seedSales(dataDir, o); seedHours(dataDir, o); }

module.exports = { seedScheduled: seedScheduled, seed: seed, seedSales: seedSales, seedHours: seedHours, seedAll: seedAll, ymdAdd: ymdAdd };
