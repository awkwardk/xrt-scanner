'use strict';
// Scheduled listing on /listings2 (Trading API Item.ScheduleTime). Real server.js, fake eBay (test/fake-ebay.js). Nothing leaves the machine.
// Run: node --test test/listings2-schedule.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const inHours = function (h) { return new Date(Date.now() + h * 3600000).toISOString(); };
const addXml = function (srv) { return srv.callsNamed('AddItem').map(function (c) { return c.body; }); };
const sched = function (xml) { const m = String(xml).match(/<ScheduleTime>([^<]*)<\/ScheduleTime>/); return m ? m[1] : null; };

test('validateScheduleTime: valid, past, invalid, too far', function () {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.deepEqual(L.validateScheduleTime('2026-12-20T17:00:00Z', now), { ok: true, iso: '2026-12-20T17:00:00.000Z' });
  assert.equal(L.validateScheduleTime('2026-12-20T09:00:00-08:00', now).iso, '2026-12-20T17:00:00.000Z', 'normalized to GMT');
  assert.equal(L.validateScheduleTime('2026-12-16T11:00:00Z', now).ok, false, 'past');
  assert.equal(L.validateScheduleTime('2026-12-16T12:00:30Z', now).ok, false, 'less than a minute away');
  assert.equal(L.validateScheduleTime('2027-01-06T12:00:00Z', now).ok, true, 'exactly 21 days');
  assert.equal(L.validateScheduleTime('2027-01-06T12:00:01Z', now).ok, false, 'over 21 days');
  ['', 'tomorrow', '2026-13-45T10:00:00Z', '2026-12-20', 12345, {}, [], true, '2026-12-20T17:00:00'].forEach(function (v) {
    assert.equal(L.validateScheduleTime(v, now).ok, false, 'refused: ' + JSON.stringify(v));
  });
});

test('unscheduled publish is unchanged: no ScheduleTime, saved ACTIVE, and the XML is the scheduled XML minus the one tag', async function (t) {
  const a = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  const b = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  t.after(function () { a.stop(); b.stop(); });
  await a.liveOn(); await b.liveOn();
  const plain = await a.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(plain.success, true, JSON.stringify(plain));
  assert.equal(plain.scheduled, false);
  const x = addXml(a);
  assert.equal(x.length, 1);
  assert.ok(!/ScheduleTime/.test(x[0]), 'no ScheduleTime tag');
  const rec = a.record(3185);
  assert.equal(rec.ebay_offer_status, 'ACTIVE');
  assert.equal(rec.ebay_scheduled_time, undefined);

  const when = inHours(48);
  const s = await b.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: when, confirmed: true });
  assert.equal(s.success, true, JSON.stringify(s));
  const y = addXml(b);
  assert.equal(y.length, 1);
  assert.equal(sched(y[0]), when, 'ScheduleTime is the GMT time');
  assert.match(sched(y[0]), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(y[0].replace(/<ScheduleTime>[^<]*<\/ScheduleTime>/, ''), x[0], 'identical to the unscheduled request except for ScheduleTime');
  const r2 = b.record(3185);
  assert.equal(r2.ebay_offer_status, 'SCHEDULED');
  assert.equal(r2.ebay_scheduled_time, when);
  assert.ok(r2.ebay_item_id && r2.listed_at);
  const list = await b.kendall('GET', '/api/listings2');
  const card = list.items.find(function (i) { return i.sku == 3185; });
  assert.equal(card.status, 'listed');
  assert.equal(card.scheduled_for, when);
  assert.equal(list.counts.scheduled, 1);
  const again = await b.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: inHours(72), confirmed: true });
  assert.equal(again.success, false, 'already scheduled is refused');
  assert.match(again.error, /Already listed/);
  assert.equal(b.callsNamed('AddItem').length, 1);
});

test('a bad time is refused and nothing goes to eBay; no confirm means nothing is sent', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const bad = [inHours(-5), inHours(24 * 21 + 2), 'not a date', '', 'tomorrow', '2026-12-20T17:00:00', 123];
  for (const v of bad) {
    const r = await srv.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: v, confirmed: true });
    assert.equal(r.success, false, 'refused: ' + JSON.stringify(v));
    assert.equal(r.__status, 400);
    assert.match(r.error, /Nothing was sent to eBay/);
  }
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal(srv.record(3185).ebay_item_id, undefined, 'never listed right away');
  const noConfirm = await srv.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: inHours(24) });
  assert.equal(noConfirm.success, false);
  assert.equal(noConfirm.needs_confirm, true);
  assert.equal(noConfirm.__status, 409);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal(srv.record(3185).ebay_item_id, undefined);
});

test('bulk: one AddItem per SKU, the same time, each saved SCHEDULED', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185, 3186, 3187]); }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const when = inHours(100);
  for (const sku of [3185, 3186, 3187]) {
    const r = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', { scheduleTime: when, confirmed: true });
    assert.equal(r.success, true, JSON.stringify(r));
  }
  const x = addXml(srv);
  assert.equal(x.length, 3);
  x.forEach(function (xml) { assert.equal(sched(xml), when); });
  [3185, 3186, 3187].forEach(function (sku) { assert.equal(srv.record(sku).ebay_offer_status, 'SCHEDULED'); assert.equal(srv.record(sku).ebay_scheduled_time, when); });
  assert.equal((await srv.kendall('GET', '/api/listings2')).counts.scheduled, 3);
});

test('protected SKUs, live_send off, and Reese rules', async function (t) {
  const srv = await startServer({ seed: function (d) {
    F.seedDataDir(d, [3185, 3186]);
    ['3099-B1', '3100-B1'].forEach(function (p) {
      const rec = JSON.parse(fs.readFileSync(path.join(d, 'items', '3185', 'listing.json'), 'utf8'));
      rec.sku = p; if (rec.meta) rec.meta.sku = p; if (rec.listing) rec.listing.custom_sku = p;
      fs.mkdirSync(path.join(d, 'items', p), { recursive: true });
      fs.writeFileSync(path.join(d, 'items', p, 'listing.json'), JSON.stringify(rec));
    });
  }, policies: true, liveOff: true });
  t.after(function () { srv.stop(); });
  const when = inHours(30);
  // live_send off: nothing is sent
  let r = await srv.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: when, confirmed: true });
  assert.equal(r.success, false); assert.match(r.error, /switched off/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  await srv.liveOn();
  for (const p of ['3099-B1', '3100-B1']) {
    r = await srv.kendall('POST', '/api/listings2/' + p + '/publish', { scheduleTime: when, confirmed: true });
    assert.equal(r.success, false, p + ' refused'); assert.equal(r.__status, 403); assert.match(r.error, /protected/);
    r = await srv.kendall('POST', '/api/listings2/' + p + '/publish', { scheduleTime: when });
    assert.equal(r.success, false); assert.equal(r.__status, 403, 'protected even without the confirm');
  }
  assert.equal(srv.callsNamed('AddItem').length, 0);
  // Reese cannot schedule while Kendall has not allowed her to list; with the switch on, only Ready items
  r = await srv.reese('POST', '/api/listings2/3185/publish', { scheduleTime: when, confirmed: true });
  assert.equal(r.success, false); assert.equal(r.__status, 403);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { reese_can_list: true })).success, true);
  r = await srv.reese('POST', '/api/listings2/3185/publish', { scheduleTime: when, confirmed: true });
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(srv.callsNamed('AddItem').length, 1);
  assert.equal(sched(addXml(srv)[0]), when);
  // a needs-attention item is refused for Reese
  const list = await srv.kendall('GET', '/api/listings2');
  const na = list.items.find(function (i) { return i.status === 'needs_attention' && !i.protected; });
  if (na) {
    r = await srv.reese('POST', '/api/listings2/' + na.sku + '/publish', { scheduleTime: when, confirmed: true });
    assert.equal(r.success, false);
    assert.equal(srv.callsNamed('AddItem').length, 1);
  }
});

test('an eBay refusal of a scheduled add saves nothing as scheduled', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true, control: { add: 'reject' } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const r = await srv.kendall('POST', '/api/listings2/3185/publish', { scheduleTime: inHours(24), confirmed: true });
  assert.equal(r.success, false);
  const rec = srv.record(3185);
  assert.equal(rec.ebay_item_id, undefined);
  assert.equal(rec.ebay_offer_status, undefined);
  assert.equal(rec.ebay_scheduled_time, undefined);
});
