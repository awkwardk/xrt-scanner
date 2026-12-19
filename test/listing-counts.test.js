'use strict';
// Listing counts for the finance app (xrt-listing-counts.js, GET /api/ops/listing-counts): the payload, the token, read only.
// Fixtures are the throughput board's (test/throughput-fixtures.js) in a temp DATA_DIR. Never real eBay, never the live app.
// Run: node --test test/listing-counts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const LC = require('../xrt-listing-counts');
const T = require('../xrt-throughput');
const W = require('../xrt-wallboard');
const access = require('../xrt-access');
const FX = require('./throughput-fixtures');
const { startServer } = require('./listings2-server');

const NOW = Date.parse('2026-12-17T20:00:00Z');   // Thursday 12:00 Pacific; the week started Monday 2026-12-14
const TODAY = '2026-12-17';
const FIELDS = ['success', 'readOnly', 'today', 'weekStart', 'sunday', 'days', 'listedToday', 'processedToday',
  'listedThisWeek', 'processedThisWeek', 'dailyTarget', 'weeklyTarget', 'generatedAt'];
const PRIVATE = /\$|profit|revenue|labor|wage|price|fee|buyer|title|sku|reese|kendall|\b(3099|3100|31[89]\d)\b/i;
const REVENUE_TOKEN = 'test-only-revenue-token';
const BACKUP_TOKEN = 'test-only-token';   // the one test/listings2-server.js sets
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-lc-')); }
function fixed(extra) { const d = tmp(); FX.seedAll(d, { today: TODAY, edge: true }); if (extra) extra(d); return d; }
function snapshot(dir) {
  const out = {};
  (function walk(p) {
    fs.readdirSync(p, { withFileTypes: true }).forEach(function (e) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) return walk(f);
      if (/outbound-blocked\.log$|fake-ebay-calls\.jsonl$/.test(f)) return;
      const st = fs.statSync(f);
      out[path.relative(dir, f)] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') + ':' + st.mtimeMs + ':' + st.size;
    });
  })(dir);
  return out;
}
function sum(days, field, upTo) { return days.filter(function (d) { return d.date <= upTo; }).reduce(function (s, d) { return s + d[field]; }, 0); }

test('payload: Monday to Sunday of this week, hand-counted fixture, future days 0, targets 15 and 100', function () {
  const p = LC.build({ dataDir: fixed(), now: NOW, cache: false });
  assert.deepEqual(p, {
    success: true, readOnly: true, today: TODAY, weekStart: '2026-12-14', sunday: '2026-12-20',
    days: [
      { date: '2026-12-14', listed: 1, processed: 0 },
      { date: '2026-12-15', listed: 1, processed: 2 },
      { date: '2026-12-16', listed: 1, processed: 2 },
      { date: '2026-12-17', listed: 0, processed: 2 },
      { date: '2026-12-18', listed: 0, processed: 0 },
      { date: '2026-12-19', listed: 0, processed: 0 },
      { date: '2026-12-20', listed: 0, processed: 0 }
    ],
    listedToday: 0, processedToday: 2, listedThisWeek: 3, processedThisWeek: 6,
    dailyTarget: 15, weeklyTarget: 100, generatedAt: '2026-12-17T20:00:00.000Z'
  });
});

test('payload: only the listed fields, each day only date/listed/processed, and sums match', function () {
  const p = LC.build({ dataDir: fixed(), now: NOW, cache: false });
  assert.deepEqual(Object.keys(p), FIELDS);
  assert.deepEqual(LC.FIELDS, FIELDS);
  assert.equal(p.days.length, 7);
  p.days.forEach(function (d) { assert.deepEqual(Object.keys(d), ['date', 'listed', 'processed']); });
  assert.equal(p.listedThisWeek, sum(p.days, 'listed', p.today), 'listedThisWeek is the sum Monday to today');
  assert.equal(p.processedThisWeek, sum(p.days, 'processed', p.today), 'processedThisWeek is the sum Monday to today');
  assert.equal(T.ymdDiff(p.weekStart, p.sunday), 6); assert.equal(T.weekStart(p.today), p.weekStart);
  // the same numbers the throughput board and the wallboard show
  const tp = T.build({ dataDir: fixed(), now: NOW, cache: false });
  assert.equal(p.listedThisWeek, tp.quota.listed, 'same as quota.listed');
  assert.equal(p.listedThisWeek, W.build({ dataDir: fixed(), now: NOW, cache: false }).listedThisWeek, 'same as the wallboard "Listed this week"');
  assert.equal(p.weekStart, tp.quota.weekStart);
  assert.ok(!PRIVATE.test(JSON.stringify(p)), 'no SKUs, titles, money or names: ' + (JSON.stringify(p).match(PRIVATE) || [''])[0]);
  assert.ok(JSON.stringify(p).length < 800, 'small');
});

test('scheduled listings count on their go-live day; one scheduled for later this week stays 0 until then', function () {
  const p = LC.build({ dataDir: fixed(function (d) { FX.seedScheduled(d, { today: TODAY }); }), now: NOW, cache: false });
  const day = function (ymd) { return p.days.filter(function (x) { return x.date === ymd; })[0]; };
  assert.equal(day('2026-12-15').listed, 2, '3192 went live 12-15 (scheduled on 12-11)');
  assert.equal(day('2026-12-20').listed, 0, '3191 is scheduled for Sunday 12-20: not live yet');
  assert.equal(day('2026-12-14').processed, 1, '3191 processed Monday');
  assert.equal(p.listedThisWeek, 4); assert.equal(p.listedThisWeek, sum(p.days, 'listed', TODAY));
});

test('Monday and Sunday edges, and a 14-day board with a missing day', function () {
  const mon = LC.payloadFrom({ today: '2026-12-14', generatedAt: 'x', daily: [{ date: '2026-12-14', listed: 4, processed: 5 }, { date: '2026-12-13', listed: 9, processed: 9 }] });
  assert.deepEqual([mon.weekStart, mon.sunday, mon.listedThisWeek, mon.processedThisWeek, mon.listedToday], ['2026-12-14', '2026-12-20', 4, 5, 4], 'last Sunday is not this week');
  const sun = LC.payloadFrom({ today: '2026-12-20', generatedAt: 'x', daily: [{ date: '2026-12-14', listed: 1, processed: 1 }, { date: '2026-12-20', listed: 2, processed: 3 }] });
  assert.deepEqual(sun.days.map(function (d) { return d.listed; }), [1, 0, 0, 0, 0, 0, 2], 'missing days are 0');
  assert.deepEqual([sun.weekStart, sun.listedThisWeek, sun.processedThisWeek, sun.listedToday, sun.processedToday], ['2026-12-14', 3, 4, 2, 3]);
  const future = LC.payloadFrom({ today: '2026-12-16', daily: [{ date: '2026-12-18', listed: 7, processed: 7 }] });
  assert.equal(future.days[4].listed, 0, 'a day after today is 0 even if the board had a row');
});

test('empty data: zeros, not an error; a broken board answer throws (the route answers success:false)', function () {
  const p = LC.build({ dataDir: tmp(), now: NOW, cache: false });
  assert.deepEqual([p.success, p.listedThisWeek, p.processedThisWeek, p.listedToday, p.dailyTarget, p.weeklyTarget], [true, 0, 0, 0, 15, 100]);
  assert.throws(function () { LC.payloadFrom(null); });
  assert.throws(function () { LC.payloadFrom({ today: 'not a day', daily: [] }); });
});

test('the module only reads: no writes, no network, no eBay', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-listing-counts.js'), 'utf8');
  assert.ok(!/writeFile|appendFile|renameSync|unlink|mkdir|rmSync|createWriteStream/.test(src), 'no file writes');
  assert.ok(!/require\('https?'\)|ebayCall|syncOrders|XMLHttpRequest|fetch\(/.test(src), 'no network');
  const d = fixed(); const before = snapshot(d);
  LC.build({ dataDir: d, now: NOW }); LC.build({ dataDir: d, now: NOW });
  assert.deepEqual(snapshot(d), before, 'every file keeps its hash and mtime');
});

test('access list: public (token call, not the PIN login), not admin-only', function () {
  assert.equal(access.isPublicPath('GET', '/api/ops/listing-counts'), true);
  assert.equal(access.isPublicPath('GET', '/api/ops/listing-counts?x=1'), true);
  assert.equal(access.isAdminOnly('GET', '/api/ops/listing-counts'), false);
});

test('server: token gate like revenue-mtd, GET only, no login redirect, no session needed, no-store, nothing written, no eBay call', async function (t) {
  const today = T.pacificYmd(new Date().toISOString());
  const srv = await startServer({ env: { XRT_REVENUE_TOKEN: REVENUE_TOKEN }, seed: function (d) { FX.seedAll(d, { today: today, edge: false }); fs.writeFileSync(path.join(d, 'listings.json'), '["keep me"]'); } });
  t.after(function () { srv.stop(); });
  await new Promise(function (r) { setTimeout(r, 600); });
  const callsBefore = srv.calls().length, blockedBefore = srv.blocked();
  const before = snapshot(srv.dataDir);
  const raw = async function (headers, method, url) {
    const r = await fetch(srv.base + (url || '/api/ops/listing-counts'), { method: method || 'GET', headers: headers || {}, redirect: 'manual' });
    return { status: r.status, text: await r.text(), type: r.headers.get('content-type') || '', cache: r.headers.get('cache-control') || '', location: r.headers.get('location') };
  };

  const none = await raw();
  assert.equal(none.status, 401, 'no token'); assert.equal(none.location, null, 'not redirected to the login page');
  assert.ok(none.text.indexOf('listedThisWeek') < 0 && none.text.indexOf('XRT login') < 0);
  const wrong = await raw({ Authorization: 'Bearer nope' });
  assert.equal(wrong.status, 401, 'wrong token'); assert.equal(wrong.location, null); assert.ok(wrong.text.indexOf('listedThisWeek') < 0);
  // a staff or admin cookie alone opens nothing: the token is the key
  assert.equal((await raw({ Cookie: srv.adminCookie })).status, 401, 'admin session without a token');
  assert.equal((await raw({ Cookie: srv.staffCookie })).status, 401, 'staff session without a token');

  for (const h of [{ Authorization: 'Bearer ' + REVENUE_TOKEN }, { Authorization: REVENUE_TOKEN }, { Authorization: 'Bearer ' + BACKUP_TOKEN }, { 'X-Backup-Token': BACKUP_TOKEN }]) {
    const ok = await raw(h);
    assert.equal(ok.status, 200, JSON.stringify(h)); assert.equal(ok.location, null);
    assert.ok(/application\/json/.test(ok.type)); assert.equal(ok.cache, 'no-store');
    const j = JSON.parse(ok.text);
    assert.deepEqual(Object.keys(j), FIELDS);
    assert.deepEqual([j.success, j.readOnly, j.today, j.weekStart, j.dailyTarget, j.weeklyTarget], [true, true, today, T.weekStart(today), 15, 100]);
    assert.equal(j.listedThisWeek, sum(j.days, 'listed', j.today));
    assert.equal(j.days.filter(function (d) { return d.date === today; })[0].processed, 2, 'today has the 2 processed from the fixture');
    assert.ok(!PRIVATE.test(ok.text), 'no SKUs, titles, money or names: ' + (ok.text.match(PRIVATE) || [''])[0]);
  }
  // query strings do not change the gate
  assert.equal((await raw({}, 'GET', '/api/ops/listing-counts?token=' + REVENUE_TOKEN)).status, 401);

  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const w = await raw({ Authorization: 'Bearer ' + REVENUE_TOKEN, 'Content-Type': 'application/json' }, m);
    assert.equal(w.status, 405, m);
    assert.deepEqual(JSON.parse(w.text), { readOnly: true, wrote: false, error: 'This report only reads.' });
  }
  assert.equal((await raw({ 'Content-Type': 'application/json' }, 'POST')).status, 401, 'POST without a token is still 401');

  // read only
  assert.deepEqual(snapshot(srv.dataDir), before, 'every file keeps its hash and mtime');
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'listings.json'), 'utf8'), '["keep me"]');
  assert.equal(srv.calls().length, callsBefore, 'no call to the fake eBay'); assert.equal(srv.blocked(), blockedBefore, 'no outbound call');
});

test('server: 503 when XRT_REVENUE_TOKEN is unset, the backup token still opens it', async function (t) {
  const srv = await startServer({ env: { XRT_REVENUE_TOKEN: '' } });
  t.after(function () { srv.stop(); });
  const get = async function (h) { const r = await fetch(srv.base + '/api/ops/listing-counts', { headers: h || {}, redirect: 'manual' }); return { status: r.status, body: await r.json() }; };
  const closed = await get({ Authorization: 'Bearer ' + REVENUE_TOKEN });
  assert.equal(closed.status, 503); assert.ok(/XRT_REVENUE_TOKEN/.test(closed.body.error));
  const backup = await get({ Authorization: 'Bearer ' + BACKUP_TOKEN });
  assert.equal(backup.status, 200); assert.equal(backup.body.success, true); assert.equal(backup.body.listedThisWeek, 0, 'empty data folder');
});
