'use strict';
// XRT throughput board (xrt-throughput.js, GET /throughput and GET /api/throughput): counts, Pacific days, funnel, stuck lists, access, read only.
// Fixtures live in a temp DATA_DIR (test/throughput-fixtures.js, hand counts in its header). Never real eBay, never the live app.
// Run: node --test test/throughput.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const T = require('../xrt-throughput');
const L = require('../xrt-listings2');
const ops = require('../xrt-seller-ops');
const access = require('../xrt-access');
const profit = require('../xrt-profit');
const FX = require('./throughput-fixtures');
const { startServer } = require('./listings2-server');

const NOW = Date.parse('2026-12-17T20:00:00Z');   // Thursday 12:00 Pacific; the week started Monday 2026-12-14
const TODAY = '2026-12-17';
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-tp-')); }
function fixed(o) { const d = tmp(); FX.seedAll(d, Object.assign({ today: TODAY, edge: true }, o || {})); return d; }
function build(d, now) { return T.build({ dataDir: d, now: now == null ? NOW : now }); }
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
const byDate = function (rows, key) { const o = {}; rows.forEach(function (r) { o[r[key || 'date']] = r; }); return o; };

test('Pacific days: 07:30Z on Dec 17 is still Dec 16, 08:30Z is Dec 17; weeks start Monday', function () {
  assert.equal(T.pacificYmd('2026-12-17T07:30:00Z'), '2026-12-16');
  assert.equal(T.pacificYmd('2026-12-17T08:30:00Z'), '2026-12-17');
  assert.equal(T.pacificYmd('2026-12-17T07:59:59Z'), '2026-12-16');
  assert.equal(T.pacificYmd('2026-12-17T08:00:00Z'), '2026-12-17');
  assert.equal(T.pacificYmd('2026-07-17T06:59:00Z'), '2026-07-16', 'summer time (UTC-7) moves the edge to 07:00Z');
  assert.equal(T.pacificYmd('2026-07-17T07:00:00Z'), '2026-07-17');
  assert.equal(T.pacificYmd('not a date'), '');
  // Monday start: Mon 12-14 starts its own week, Sun 12-13 belongs to the week before
  assert.equal(T.weekStart('2026-12-14'), '2026-12-14');
  assert.equal(T.weekStart('2026-12-17'), '2026-12-14');
  assert.equal(T.weekStart('2026-12-20'), '2026-12-14');
  assert.equal(T.weekStart('2026-12-13'), '2026-12-07');
  assert.equal(T.weekStart('2026-12-21'), '2026-12-21');
  assert.equal(T.ymdAdd('2026-12-31', 1), '2027-01-01');
  assert.equal(T.ymdAdd('2026-03-01', -1), '2026-02-28');
  assert.equal(T.ymdDiff('2026-12-10', '2026-12-17'), 7);
  ['2026-12-17T07:30:00Z', '2026-12-17T08:30:00Z', '2026-07-17T06:59:00Z', 'junk', ''].forEach(function (x) { assert.equal(T.pacificYmd(x), profit.pacificYmd(x), 'same answer as the profit helper for ' + x); });
});

test('the Pacific edge in the fixtures: 3185 (07:30Z) counts on Dec 16, 3186 (08:30Z) on Dec 17; a sale at 07:30Z is Dec 16; a processedAt of Sunday 23:59 is last week', function () {
  const r = build(fixed());
  const d = byDate(r.daily);
  assert.equal(d['2026-12-16'].processed, 2, '3185 (07:30Z on the 17th) and the hidden 3184');
  assert.equal(d['2026-12-17'].processed, 2, '3186 (08:30Z) and 3181');
  assert.equal(d['2026-12-13'].processed, 1, '3190: meta.processedAt 07:59Z Monday is Sunday night in Pacific, and it wins over meta.timestamp');
  assert.equal(d['2026-12-14'].listed, 1, '3190 published_at 08:00Z Monday is Monday in Pacific');
  assert.equal(r.weekly[6].weekStart, '2026-12-07'); assert.equal(r.weekly[7].weekStart, '2026-12-14');
  assert.equal(d['2026-12-16'].soldUnits, 4); assert.equal(d['2026-12-16'].soldLines, 3, 'the 07:30Z sale is Dec 16');
  assert.equal(d['2026-12-17'].soldUnits, 1, 'the 08:30Z sale is Dec 17');
});

test('daily and weekly processed, listed and sold match the hand count (units vs lines)', function () {
  const r = build(fixed());
  assert.equal(r.daily.length, 14); assert.equal(r.daily[13].date, TODAY); assert.equal(r.daily[0].date, '2026-12-04');
  const expect = { '2026-12-10': [1, 0, 0, 0], '2026-12-11': [1, 0, 1, 1], '2026-12-12': [1, 0, 0, 0], '2026-12-13': [1, 0, 0, 0], '2026-12-14': [0, 1, 0, 0], '2026-12-15': [2, 1, 0, 0], '2026-12-16': [2, 1, 4, 3], '2026-12-17': [2, 0, 1, 1] };
  r.daily.forEach(function (row) {
    const e = expect[row.date] || [0, 0, 0, 0];
    assert.deepEqual([row.processed, row.listed, row.soldUnits, row.soldLines], e, row.date);
  });
  assert.equal(r.weekly.length, 8);
  assert.deepEqual([r.weekly[7].processed, r.weekly[7].listed, r.weekly[7].soldUnits, r.weekly[7].soldLines, r.weekly[7].current], [6, 3, 5, 4, true], 'this week so far');
  assert.deepEqual([r.weekly[6].processed, r.weekly[6].listed, r.weekly[6].soldUnits, r.weekly[6].soldLines, r.weekly[6].current], [4, 0, 1, 1, false], 'last week');
  assert.ok(r.weekly.slice(0, 6).every(function (w) { return w.processed + w.listed + w.soldUnits === 0; }));
  // totals across the 14 days equal the hand count of records: 10 processed, 3 listed, 6 units on 5 lines
  assert.equal(r.daily.reduce(function (s, x) { return s + x.processed; }, 0), 10);
  assert.equal(r.daily.reduce(function (s, x) { return s + x.listed; }, 0), 3);
  assert.equal(r.daily.reduce(function (s, x) { return s + x.soldUnits; }, 0), 6);
  assert.equal(r.daily.reduce(function (s, x) { return s + x.soldLines; }, 0), 5);
  // 3181 has listed_at but no ebay_item_id: it is not a listing. 3099-B1 and 3100-B1 are counted nowhere.
  assert.equal(r.funnel.listed + r.funnel.hidden + r.funnel.processedNotListed, 10);
});

test('listed day is listed_at, else published_at, and only with an ebay_item_id', function () {
  const A = '2026-12-10T20:00:00Z', B = '2026-12-11T20:00:00Z', C = '2026-12-12T20:00:00Z';
  assert.equal(T.listedAtOf({ ebay_item_id: '1', listed_at: A, published_at: B }), A);
  assert.equal(T.listedAtOf({ ebay_item_id: '1', published_at: B }), B);
  assert.equal(T.listedAtOf({ listed_at: A }), '');
  assert.equal(T.processedAtOf({ meta: { processedAt: A, timestamp: B }, generatedAt: C }), A);
  assert.equal(T.processedAtOf({ meta: { timestamp: B }, generatedAt: C }), B);
  assert.equal(T.processedAtOf({ meta: {}, generatedAt: C }), C);
});

test('quota: listed this week against the one weekly target of 100 (14.3 a day, 100 over 7 days)', function () {
  const r = build(fixed());
  assert.equal(T.WEEK_QUOTA_BACKLOG, undefined, 'no 100 backlog quota any more'); assert.equal(T.DAILY_TARGET, 14.3); assert.equal(T.WEEK_QUOTA_STEADY, 100);
  assert.deepEqual(r.quota, { weekStart: '2026-12-14', listed: 3, steady: { target: 100, perDay: 14.3, left: 97, met: false } });
});

test('funnel: processed not listed split by effectiveStatus, listed, sold, hidden counted separately', function () {
  const d = fixed();
  const r = build(d);
  // independent count straight from the saved records with listings2's own functions
  const recs = fs.readdirSync(path.join(d, 'items')).filter(function (n) { return !/B1$/.test(n); }).map(function (n) { return JSON.parse(fs.readFileSync(path.join(d, 'items', n, 'listing.json'), 'utf8')); });
  const visible = recs.filter(function (x) { return !x.hidden_from_page && !x.listing_hidden; });
  const idx = L.makeSiblingIndex(visible);
  const want = { needs_attention: 0, ready_for_kendall: 0, ready: 0, listed: 0 };
  visible.forEach(function (x) { want[L.effectiveStatus(x, L.attentionReasons(x, { pkg: L.effectivePackage(x), sibs: idx.forRecord(x), siblings: visible }))]++; });
  assert.deepEqual([r.funnel.needsAttention, r.funnel.readyForKendall, r.funnel.ready, r.funnel.listed], [want.needs_attention, want.ready_for_kendall, want.ready, want.listed]);
  assert.deepEqual([r.funnel.processedNotListed, r.funnel.needsAttention, r.funnel.readyForKendall, r.funnel.ready, r.funnel.listed, r.funnel.sold, r.funnel.hidden, r.funnel.unknown], [6, 4, 1, 1, 2, 6, 2, 0], 'the hand count');
  assert.equal(r.funnel.needsAttention + r.funnel.readyForKendall + r.funnel.ready, r.funnel.processedNotListed, 'the three states add up to not listed');
  // the same answer the /listings2 review gives, record by record
  visible.filter(function (x) { return !x.ebay_item_id; }).forEach(function (x) {
    const rv = L.reviewRecord(x, { settings: {}, siblings: visible, siblingIndex: idx });
    assert.equal(rv.status, L.effectiveStatus(x, L.attentionReasons(x, { pkg: L.effectivePackage(x), sibs: idx.forRecord(x), siblings: visible })), String(x.sku));
  });
});

test('stuck: an unlisted processed item shows with days waiting, oldest first; listed, hidden and protected items do not', function () {
  const r = build(fixed());
  assert.deepEqual(r.stuck.items.map(function (x) { return x.sku + ':' + x.daysWaiting; }), ['3183:7', '3189:6', '3188:5', '3185:1', '3181:0', '3186:0']);
  assert.equal(r.stuck.count, 6);
  const skus = r.stuck.items.map(function (x) { return x.sku; });
  ['3187', '3190', '3182', '3184', '3099-B1', '3100-B1'].forEach(function (s) { assert.ok(skus.indexOf(s) < 0, s + ' must not be listed as stuck'); });
  r.stuck.items.forEach(function (x) { assert.deepEqual(Object.keys(x).sort(), ['daysWaiting', 'processedDay', 'scheduled', 'scheduledFor', 'sku', 'title']); assert.ok(x.title.length > 0); });
});

test('"Kendall to set price" shows until Kendall types a price; listed, hidden and protected never show', function () {
  const d = fixed();
  let r = build(d);
  assert.deepEqual(r.kendallPrice.items.map(function (x) { return x.sku; }), ['3188'], '3189 has a typed price, so it is not held');
  r.kendallPrice.items.forEach(function (x) { assert.deepEqual(Object.keys(x).sort(), ['sku', 'title']); });
  // Kendall types a price on 3188 -> gone
  const p = path.join(d, 'items', '3188', 'listing.json'); const rec = JSON.parse(fs.readFileSync(p, 'utf8')); rec.listing.price_override = { price: 55 }; fs.writeFileSync(p, JSON.stringify(rec));
  r = build(d); assert.equal(r.kendallPrice.count, 0);
  // a zero or empty price is not a price
  rec.listing.price_override = { price: 0 }; fs.writeFileSync(p, JSON.stringify(rec));
  assert.deepEqual(build(d).kendallPrice.items.map(function (x) { return x.sku; }), ['3188']);
  // once listed, hidden or protected it is out
  rec.ebay_item_id = '123'; rec.listed_at = '2026-12-17T18:00:00Z'; fs.writeFileSync(p, JSON.stringify(rec)); assert.equal(build(d).kendallPrice.count, 0, 'listed');
  delete rec.ebay_item_id; rec.hidden_from_page = true; fs.writeFileSync(p, JSON.stringify(rec)); assert.equal(build(d).kendallPrice.count, 0, 'hidden');
  const prot = F_protectedKendall(d); assert.equal(build(d).kendallPrice.items.filter(function (x) { return x.sku === prot; }).length, 0, 'protected');
});
function F_protectedKendall(d) {
  const r = JSON.parse(fs.readFileSync(path.join(d, 'items', '3185', 'listing.json'), 'utf8')); r.sku = '3099-B1'; r.listing.price_needs_kendall = { text: 'x' };
  fs.mkdirSync(path.join(d, 'items', '3099-B1'), { recursive: true }); fs.writeFileSync(path.join(d, 'items', '3099-B1', 'listing.json'), JSON.stringify(r)); return '3099-B1';
}

test('protected SKUs (3099, 3099-B1, 3100, 3100-B1, or by custom SKU) are counted nowhere', function () {
  const d = fixed();
  ['3099', '3100', '3100-B1', 'ZZ'].forEach(function (s, i) {
    const r = JSON.parse(fs.readFileSync(path.join(d, 'items', '3185', 'listing.json'), 'utf8')); r.sku = s; if (s === 'ZZ') r.listing.custom_sku = '3100-B1';
    r.meta.timestamp = '2026-12-16T20:00:00Z'; r.listing.price_needs_kendall = { text: 'x' };
    fs.mkdirSync(path.join(d, 'items', s), { recursive: true }); fs.writeFileSync(path.join(d, 'items', s, 'listing.json'), JSON.stringify(r));
  });
  const r = build(d), base = build(fixed());
  assert.deepEqual(r.daily, base.daily); assert.deepEqual(r.funnel, base.funnel); assert.deepEqual(r.stuck, base.stuck); assert.deepEqual(r.kendallPrice, base.kendallPrice);
});

test('sold history not complete: the note shows and the sold numbers are blank, not low', function () {
  [{ backfill: { status: 'running', error: 'stopped at the page limit' } }, { backfill: null }].forEach(function (o) {
    const r = build(fixed(o));
    assert.equal(r.sold.complete, false); assert.equal(r.sold.note, 'sold history not complete');
    r.daily.forEach(function (x) { assert.equal(x.soldUnits, null); assert.equal(x.soldLines, null); });
    r.weekly.forEach(function (x) { assert.equal(x.soldUnits, null); });
    assert.equal(r.funnel.sold, null); assert.equal(r.trends.sold.thisWeek, null); assert.equal(r.trends.sold.direction, null);
    assert.equal(r.daily[13].processed, 2, 'processed and listed are still shown');
  });
  // no sold-history.json at all
  const d = fixed(); fs.unlinkSync(path.join(d, 'sold-history.json'));
  const r = build(d); assert.equal(r.sold.note, 'sold history not complete'); assert.equal(r.daily[12].soldUnits, null);
  // done: numbers and no note
  const ok = build(fixed()); assert.equal(ok.sold.complete, true); assert.equal(ok.sold.note, '');
});

test('Reese per day: processed over hours from reese-hours.json, labelled everyone with the profit WHO_NOTE', function () {
  const r = build(fixed());
  assert.equal(r.reese.scope, 'everyone'); assert.equal(r.reese.whoNote, profit.WHO_NOTE);
  const d = byDate(r.reese.days);
  assert.deepEqual([d['2026-12-16'].processed, d['2026-12-16'].hours, d['2026-12-16'].perHour], [2, 6, 0.33]);
  assert.deepEqual([d['2026-12-17'].processed, d['2026-12-17'].hours, d['2026-12-17'].perHour], [2, 4, 0.5]);
  assert.deepEqual([d['2026-12-15'].hours, d['2026-12-15'].perHour], [0, null], '0 hours is not divided by');
  assert.deepEqual([d['2026-12-14'].hours, d['2026-12-14'].perHour], [null, null], 'no hours entered');
});

test('trends: this week so far against the same days last week, and 7-day averages', function () {
  const r = build(fixed()).trends;
  assert.equal(r.daysSoFar, 4);
  assert.deepEqual([r.processed.thisWeek, r.processed.lastWeekSameDays, r.processed.lastWeekFull, r.processed.direction], [6, 1, 4, 'up']);
  assert.deepEqual([r.listed.thisWeek, r.listed.lastWeekSameDays, r.listed.direction], [3, 0, 'up']);
  assert.deepEqual([r.sold.thisWeek, r.sold.lastWeekSameDays, r.sold.lastWeekFull, r.sold.direction], [5, 0, 1, 'up']);
  assert.equal(r.processed.avg7, 1.3, 'Dec 11-17: 1+1+1+0+2+2+2 = 9 over 7 days'); assert.equal(r.processed.avgPrev7, 0.1);
  // down and same
  const d = fixed(); const mon = build(d, Date.parse('2026-12-15T20:00:00Z')).trends;           // Tuesday: this week Mon+Tue vs last Mon+Tue
  assert.equal(mon.daysSoFar, 2); assert.equal(mon.processed.direction, 'up'); assert.equal(mon.processed.thisWeek, 2); assert.equal(mon.processed.lastWeekSameDays, 0);
  const later = build(d, Date.parse('2026-12-21T20:00:00Z')).trends;                           // Monday the 21st: this Monday vs last Monday (12-14: 0 processed, 1 listed)
  assert.equal(later.daysSoFar, 1); assert.equal(later.processed.direction, 'same'); assert.equal(later.processed.thisWeek, 0); assert.equal(later.listed.direction, 'down');
});

test('empty data shows zeros, not an error', function () {
  const d = tmp();
  const r = build(d);
  assert.equal(r.daily.length, 14); assert.equal(r.weekly.length, 8);
  assert.ok(r.daily.every(function (x) { return x.processed === 0 && x.listed === 0; }));
  assert.deepEqual([r.funnel.processedNotListed, r.funnel.listed, r.funnel.hidden, r.funnel.needsAttention], [0, 0, 0, 0]);
  assert.equal(r.stuck.count, 0); assert.equal(r.kendallPrice.count, 0); assert.equal(r.sold.note, 'sold history not complete');
  // junk files do not break it
  fs.mkdirSync(path.join(d, 'items', 'x'), { recursive: true }); fs.writeFileSync(path.join(d, 'items', 'x', 'listing.json'), '{not json');
  fs.writeFileSync(path.join(d, 'sold-history.json'), 'nope'); fs.writeFileSync(path.join(d, 'reese-hours.json'), '[]');
  assert.equal(build(d).stuck.count, 0);
  assert.equal(T.build({ dataDir: path.join(d, 'nowhere'), now: NOW }).daily.length, 14);
});

test('building the numbers writes nothing: every file keeps its hash and mtime, and no listings.json is made', function () {
  const d = fixed();
  fs.writeFileSync(path.join(d, 'listings.json'), '["keep me"]');
  const before = snapshot(d);
  build(d); build(d, Date.parse('2026-12-22T20:00:00Z'));
  assert.deepEqual(snapshot(d), before);
  const e = tmp(); build(e); assert.deepEqual(fs.readdirSync(e), [], 'an empty folder stays empty');
});

test('the module only reads: no write calls, no loadListings or rebuildListings, no network', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-throughput.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/writeFile|appendFile|mkdir|rename|unlink|rmSync|copyFile|createWriteStream|\.save\(/.test(src), 'no write calls');
  assert.ok(!/loadListings|rebuildListings|saveListings/.test(src));
  assert.ok(!/https?\.request|require\('https?'\)|fetch\(\s*["']http|ebayCall|syncOrders/.test(src.replace(/fetch\("\/api\/throughput"[^;]*;/, '')), 'no network');
  assert.ok(!/buyer/i.test(src), 'no buyer fields are read');
});

test('access lists and nav: both paths are admin only, the Throughput link is for admin only', function () {
  ['/throughput', '/api/throughput'].forEach(function (p) {
    assert.equal(access.isAdminOnly('GET', p), true, p); assert.equal(access.isAdminOnly('GET', p + '?x=1'), true, p + ' with a query');
    assert.equal(access.isPublicPath('GET', p), false, p + ' is not public');
  });
  assert.equal(access.isAdminOnly('GET', '/intel'), true);
  assert.ok(ops.toolsNav('admin').indexOf('href="/throughput"') > 0 && ops.toolsNav('admin').indexOf('>Throughput<') > 0);
  assert.ok(ops.toolsNav('staff').indexOf('/throughput') < 0 && ops.toolsNav('').indexOf('/throughput') < 0);
});

test('page: it and its inline script parse, and it holds the toolsNav', function () {
  const html = T.pageHtml('admin');
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'one inline script');
  assert.doesNotThrow(function () { new Function(m[1]); }, 'the inline script parses');
  assert.ok(html.indexOf('/api/throughput') > 0 && html.indexOf('width=device-width') > 0 && html.indexOf('>Throughput<') > 0);
  assert.equal((html.match(/<script>/g) || []).length, 1);
  assert.ok(T.pageHtml('staff').indexOf('href="/throughput"') < 0, 'a non-admin page would not show the link');
});

test('server: staff get 403 on both routes, admin gets 200, logged out gets the login page, read only, no buyer data, no eBay calls, page loads', async function (t) {
  const today = T.pacificYmd(new Date().toISOString());
  const srv = await startServer({ seed: function (d) { FX.seedAll(d, { today: today, edge: false }); fs.writeFileSync(path.join(d, 'listings.json'), '["keep me"]'); } });
  t.after(function () { srv.stop(); });
  await new Promise(function (r) { setTimeout(r, 600); });
  const callsBefore = srv.calls().length, blockedBefore = srv.blocked();
  const before = snapshot(srv.dataDir);
  const raw = async function (url, headers) { const r = await fetch(srv.base + url, { headers: headers || {}, redirect: 'manual' }); return { status: r.status, text: await r.text() }; };

  // logged out: the login page (page route) and 401 (api route); never the numbers
  const outPage = await raw('/throughput'); assert.ok(outPage.text.indexOf('XRT login') > 0 && outPage.text.indexOf('Throughput') < 0, 'logged out sees the login page');
  const outApi = await raw('/api/throughput'); assert.equal(outApi.status, 401); assert.ok(outApi.text.indexOf('processed') < 0);
  // staff
  assert.equal((await raw('/throughput', { Cookie: srv.staffCookie })).status, 403);
  assert.equal((await raw('/api/throughput', { Cookie: srv.staffCookie })).status, 403);
  // admin
  const page = await raw('/throughput', { Cookie: srv.adminCookie }); assert.equal(page.status, 200); assert.ok(page.text.indexOf('<h1>Throughput</h1>') > 0);
  const api = await raw('/api/throughput', { Cookie: srv.adminCookie }); assert.equal(api.status, 200);
  const j = JSON.parse(api.text);
  assert.equal(j.today, today); assert.equal(j.daily.length, 14); assert.equal(j.weekly.length, 8);
  const d = byDate(j.daily);
  const off = function (n) { return FX.ymdAdd(today, n); };
  assert.equal(d[off(-1)].processed, 2); assert.equal(d[off(0)].processed, 2); assert.equal(d[off(-1)].soldUnits, 4, 'qty 2 + qty 1 + qty 1; the protected 3099-B1 sale is left out');
  assert.equal(j.sold.complete, true); assert.equal(j.stuck.count, 6); assert.deepEqual(j.kendallPrice.items.map(function (x) { return x.sku; }), ['3188']);
  assert.equal(j.funnel.hidden, 2);
  // the protected SKUs the real l2Protected refuses are not in any list
  assert.ok(!/"sku":"(3099|3100)/.test(api.text), 'no protected SKU row in any list'); assert.ok(j.stuck.items.concat(j.kendallPrice.items).every(function (x) { return !/^(3099|3100)/.test(x.sku); }));
  // no buyer data anywhere in the page or the JSON
  [page.text, api.text].forEach(function (txt) { assert.ok(!/buyer|Buyer Secret|username|shipTo|address/i.test(txt), 'no buyer data'); });
  assert.ok(page.text.indexOf('href="/throughput"') > 0, 'the admin page carries the tools nav with the Throughput link');
  // read only: nothing in DATA_DIR changed (the nav pages only read), no listings.json rewrite, no eBay or outbound call
  assert.deepEqual(snapshot(srv.dataDir), before, 'every file keeps its hash and mtime');
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'listings.json'), 'utf8'), '["keep me"]');
  assert.equal(srv.calls().length, callsBefore, 'no call to the fake eBay'); assert.equal(srv.blocked(), blockedBefore, 'loading the routes attempted no outbound call');
  // other verbs on the routes do nothing new
  const post = await fetch(srv.base + '/api/throughput', { method: 'POST', headers: { Cookie: srv.adminCookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.notEqual(post.status, 200);
  assert.deepEqual(snapshot(srv.dataDir), before);
});

test('bug-hunt edges: an undated unlisted item sorts last, a protected folder with no sku inside is still left out, odd quantities count as 1, a future date never gives negative days', function () {
  const d = fixed();
  const put = function (name, rec) { fs.mkdirSync(path.join(d, 'items', name), { recursive: true }); fs.writeFileSync(path.join(d, 'items', name, 'listing.json'), JSON.stringify(rec)); };
  const base = JSON.parse(fs.readFileSync(path.join(d, 'items', '3186', 'listing.json'), 'utf8'));
  const undated = JSON.parse(JSON.stringify(base)); undated.sku = '3999'; delete undated.meta.timestamp; delete undated.generatedAt; put('3999', undated);
  const noSkuProt = JSON.parse(JSON.stringify(base)); delete noSkuProt.sku; noSkuProt.meta.timestamp = '2026-12-16T20:00:00Z'; put('3100-B1', noSkuProt);
  const future = JSON.parse(JSON.stringify(base)); future.sku = '3998'; future.meta.timestamp = '2026-12-25T20:00:00Z'; put('3998', future);
  const r = build(d);
  const skus = r.stuck.items.map(function (x) { return x.sku; });
  assert.equal(skus[skus.length - 1], '3999', 'undated last'); assert.equal(r.stuck.items[skus.length - 1].daysWaiting, null);
  assert.ok(skus.indexOf('3100-B1') < 0, 'protected folder name with no sku inside');
  assert.equal(r.stuck.items.filter(function (x) { return x.sku === '3998'; })[0].daysWaiting, 0);
  assert.equal(r.funnel.undated, 1);
  // quantities: 0, missing and junk count as one unit
  const sh = JSON.parse(fs.readFileSync(path.join(d, 'sold-history.json'), 'utf8'));
  sh.sales.Q1 = { key: 'Q1', sku: 'A', qty: 0, sold_at: '2026-12-15T20:00:00Z' }; sh.sales.Q2 = { key: 'Q2', sku: 'A', sold_at: '2026-12-15T20:00:00Z' }; sh.sales.Q3 = { key: 'Q3', sku: 'A', qty: 'x', sold_at: '2026-12-15T20:00:00Z' };
  fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify(sh));
  const q = byDate(build(d).daily)['2026-12-15']; assert.deepEqual([q.soldUnits, q.soldLines], [3, 3]);
});


// ───────────────────────── fix round 1 ─────────────────────────
function withScheduled(o) { const d = tmp(); FX.seedAll(d, Object.assign({ today: TODAY, edge: true }, o || {})); FX.seedScheduled(d, { today: TODAY }); return d; }
function writeRec(d, name, rec) { fs.mkdirSync(path.join(d, 'items', name), { recursive: true }); fs.writeFileSync(path.join(d, 'items', name, 'listing.json'), JSON.stringify(rec)); }
function readRec(d, name) { return JSON.parse(fs.readFileSync(path.join(d, 'items', name, 'listing.json'), 'utf8')); }

test('fix 1: a listing scheduled for later is not listed: not in the daily or weekly listed, not in the quota, not in the funnel Listed; it stays in not listed, the status split and the stuck list, marked scheduled', function () {
  const base = build(fixed()), r = build(withScheduled());
  const d = byDate(r.daily);
  assert.equal(d['2026-12-17'].listed, 0, 'scheduled today for the 20th: not listed on the 17th (the day it was scheduled)');
  assert.equal(d['2026-12-20'], undefined);
  assert.equal(d['2026-12-14'].processed, 1, '3191 is processed on the 14th'); assert.equal(d['2026-12-11'].processed, 2, '3192 processed on the 11th');
  // the funnel: 3191 joins not listed and the status split; the scheduled count says how many of them are scheduled
  assert.equal(r.funnel.scheduled, 1); assert.equal(r.funnel.processedNotListed, base.funnel.processedNotListed + 1);
  assert.equal(r.funnel.needsAttention + r.funnel.readyForKendall + r.funnel.ready, r.funnel.processedNotListed, 'every not-listed item, scheduled or not, is in one status');
  assert.equal(r.funnel.listed, base.funnel.listed + 1, 'only 3192, whose time has passed, joins Listed');
  const row = r.stuck.items.filter(function (x) { return x.sku === '3191'; })[0];
  assert.ok(row, 'scheduled 3191 is in the stuck list'); assert.equal(row.scheduled, true); assert.equal(row.scheduledFor, '2026-12-20'); assert.equal(row.daysWaiting, 3);
  assert.equal(r.stuck.items.filter(function (x) { return x.scheduled; }).length, 1);
  assert.equal(r.stuck.items.filter(function (x) { return x.sku === '3192'; }).length, 0, 'a live one is not stuck');
});

test('fix 1: a scheduled listing whose time has passed is listed on the day it went live (ebay_scheduled_time), not the day it was scheduled', function () {
  const r = build(withScheduled()), d = byDate(r.daily);
  assert.equal(d['2026-12-15'].listed, 2, '3182 (hidden, listed) plus 3192 which went live on the 15th at 17:00Z');
  assert.equal(d['2026-12-11'].listed, 0, 'the day 3192 was scheduled is not its listed day');
  assert.equal(r.weekly[7].listed, 4); assert.equal(r.quota.listed, 4); assert.equal(r.quota.backlog, undefined); assert.equal(r.quota.steady.left, 96);
  // before it went live (the 15th, noon UTC) it was still scheduled and stuck
  const early = build(withScheduled(), Date.parse('2026-12-15T12:00:00Z'));
  assert.equal(early.stuck.items.filter(function (x) { return x.sku === '3192'; }).length, 1);
  assert.equal(byDate(early.daily)['2026-12-15'].listed, 1);
  // the status is no longer SCHEDULED (the app or a later sync changes it): the saved listed_at is the listed day, as for any listing
  const d2 = withScheduled(); const rec = readRec(d2, '3191'); rec.ebay_offer_status = 'ACTIVE'; writeRec(d2, '3191', rec);
  assert.equal(byDate(build(d2).daily)['2026-12-17'].listed, 1, 'ACTIVE with listed_at today counts today');
  // a scheduled record with no usable time stays scheduled (we cannot tell when, so it is never counted early)
  const d3 = withScheduled(); const r3 = readRec(d3, '3191'); delete r3.ebay_scheduled_time; r3.ebay_scheduled_time = 'junk'; writeRec(d3, '3191', r3);
  assert.equal(build(d3).stuck.items.filter(function (x) { return x.sku === '3191'; })[0].scheduledFor, '');
  assert.equal(byDate(build(d3).daily)['2026-12-17'].listed, 0);
});

test('fix 1: scheduled hidden items count in totals only once live; protected scheduled items are nowhere', function () {
  const d = withScheduled();
  const h = readRec(d, '3191'); h.hidden_from_page = true; writeRec(d, '3191', h);
  let r = build(d);
  assert.equal(r.funnel.scheduled, 0, 'hidden is its own count'); assert.equal(r.stuck.items.filter(function (x) { return x.sku === '3191'; }).length, 0);
  const p = readRec(d, '3192'); p.sku = '3099-B1'; writeRec(d, '3099-B1', p); fs.rmSync(path.join(d, 'items', '3192'), { recursive: true });
  assert.equal(byDate(build(d).daily)['2026-12-15'].listed, 1, 'the protected live scheduled one is not counted');
});

test('fix 2: an unreadable value falls through to the next real date (processed and listed)', function () {
  const d = tmp();
  const base = JSON.parse(JSON.stringify(readRecFromFixture()));
  const a = JSON.parse(JSON.stringify(base)); a.sku = '3991'; a.meta.processedAt = 'not a date'; a.meta.timestamp = '2026-12-16T20:00:00Z'; writeRec(d, '3991', a);
  const b = JSON.parse(JSON.stringify(base)); b.sku = '3992'; delete b.meta.timestamp; b.meta.processedAt = ''; b.generatedAt = '2026-12-15T20:00:00Z'; writeRec(d, '3992', b);
  const c = JSON.parse(JSON.stringify(base)); c.sku = '3993'; c.meta.timestamp = '2026-12-10T20:00:00Z'; c.ebay_item_id = '1'; c.listed_at = '31/12/2026 nonsense'; c.published_at = '2026-12-14T20:00:00Z'; writeRec(d, '3993', c);
  const r = build(d), day = byDate(r.daily);
  assert.equal(day['2026-12-16'].processed, 1, 'bad processedAt: the timestamp is used'); assert.equal(day['2026-12-15'].processed, 1, 'empty processedAt and no timestamp: generatedAt');
  assert.equal(day['2026-12-14'].listed, 1, 'bad listed_at: published_at is used'); assert.equal(r.funnel.undated, 0);
  assert.equal(r.stuck.items.filter(function (x) { return x.daysWaiting == null; }).length, 0, 'nothing became undated');
  // all bad: undated, not an error
  a.meta.timestamp = 'x'; delete a.generatedAt; writeRec(d, '3991', a); assert.equal(build(d).funnel.undated, 1);
});
function readRecFromFixture() { return require('./listings2-fixtures').buildRecord(3186); }

test('fix 3: a bare YYYY-MM-DD is that Pacific day (processed, listed, sold), and an impossible date is no date', function () {
  assert.equal(T.pacificYmd('2026-12-16'), '2026-12-16'); assert.equal(profit.pacificYmd('2026-12-16'), '2026-12-15', 'the profit helper reads it as UTC (left alone)');
  assert.equal(T.pacificYmd(' 2026-12-16 '), '2026-12-16'); assert.equal(T.pacificYmd('2026-02-31'), ''); assert.equal(T.pacificYmd('2026-13-01'), '');
  const d = tmp(); const base = readRecFromFixture();
  const a = JSON.parse(JSON.stringify(base)); a.sku = '3981'; a.meta.timestamp = '2026-12-16'; writeRec(d, '3981', a);
  const b = JSON.parse(JSON.stringify(base)); b.sku = '3982'; b.meta.timestamp = '2026-12-11'; b.ebay_item_id = '2'; b.listed_at = '2026-12-14'; writeRec(d, '3982', b);
  const s = { sales: { X1: { key: 'X1', sku: 'Z', qty: 2, sold_at: '2026-12-16' }, X2: { key: 'X2', sku: 'Z', qty: 1, sold_at: '2026-12-17T08:30:00Z' } }, backfill: { status: 'done' } };
  fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify(s));
  const day = byDate(build(d).daily);
  assert.equal(day['2026-12-16'].processed, 1); assert.equal(day['2026-12-15'].processed, 0);
  assert.equal(day['2026-12-14'].listed, 1); assert.equal(day['2026-12-13'].listed, 0);
  assert.deepEqual([day['2026-12-16'].soldUnits, day['2026-12-16'].soldLines, day['2026-12-17'].soldUnits], [2, 1, 1]);
});

test('fix 4: sales with no usable sold_at are counted in sold.undated and the page says so', function () {
  const d = fixed(); const sh = JSON.parse(fs.readFileSync(path.join(d, 'sold-history.json'), 'utf8'));
  sh.sales.U1 = { key: 'U1', sku: 'A', qty: 3 }; sh.sales.U2 = { key: 'U2', sku: 'A', qty: 1, sold_at: 'sometime' }; sh.sales.U3 = { key: 'U3', sku: '3100-B1', qty: 1 };
  fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify(sh));
  const r = build(d), base = build(fixed());
  assert.equal(r.sold.undated, 2, 'the protected one is not counted'); assert.equal(r.sold.undatedUnits, 4);
  assert.equal(r.sold.undatedNote, '2 sales have no sale date and are not in the daily or weekly counts.');
  assert.deepEqual(r.daily, base.daily, 'they are in no day'); assert.deepEqual(r.weekly, base.weekly);
  assert.equal(r.sold.unitsInHistory, base.sold.unitsInHistory + 4);
  assert.equal(base.sold.undated, 0); assert.equal(base.sold.undatedNote, '');
  assert.equal(build(tmp()).sold.undated, null, 'history not complete: no numbers');
  assert.ok(T.CLIENT.indexOf('D.sold.undatedNote') > 0 && T.CLIENT.indexOf('soldUndated') > 0);
});

test('fix 5: the cache gives the same answer, reads no listing file on a hit, and sees every kind of change', function () {
  const d = withScheduled(); T.clearCache();
  const fresh = T.build({ dataDir: d, now: NOW, cache: false });
  const first = T.build({ dataDir: d, now: NOW }), reads = [];
  const orig = fs.readFileSync; fs.readFileSync = function (f) { reads.push(String(f)); return orig.apply(fs, arguments); };
  let second; try { second = T.build({ dataDir: d, now: NOW }); } finally { fs.readFileSync = orig; }
  assert.deepEqual(first, fresh); assert.deepEqual(second, fresh, 'cached and uncached are deep-equal');
  assert.equal(reads.filter(function (f) { return /listing\.json|sold-history|reese-hours/.test(f); }).length, 0, 'a hit reads no data file');
  assert.notStrictEqual(second, first, 'a copy, so a caller cannot change the cache');
  second.daily[0].processed = 999; assert.equal(T.build({ dataDir: d, now: NOW }).daily[0].processed, fresh.daily[0].processed);
  assert.equal(T.build({ dataDir: d, now: NOW + 5000 }).generatedAt, new Date(NOW + 5000).toISOString(), 'generatedAt is always the time of the request');
  const stat = function () { return fs.statSync(path.join(d, 'items', '3186', 'listing.json')); };
  const bump = function () { const st = stat(); fs.utimesSync(path.join(d, 'items', '3186', 'listing.json'), st.atime, new Date(st.mtimeMs + 5000)); };
  // 1 a record edited, even to the same size, with a new mtime
  let rec = readRec(d, '3186'); rec.meta.timestamp = '2026-12-12T20:00:00Z'; writeRec(d, '3186', rec); bump();
  let r = T.build({ dataDir: d, now: NOW }); assert.equal(byDate(r.daily)['2026-12-12'].processed, 2); assert.deepEqual(r, T.build({ dataDir: d, now: NOW, cache: false }));
  // 2 an edit that keeps the same size AND mtime but is a rewrite (new file renamed in, like writeRecord): the inode changes
  const lp = path.join(d, 'items', '3186', 'listing.json'), st0 = fs.statSync(lp), text = fs.readFileSync(lp, 'utf8').replace('2026-12-12T20', '2026-12-13T20');
  assert.equal(text.length, fs.readFileSync(lp, 'utf8').length); fs.writeFileSync(lp + '.tmp', text); fs.utimesSync(lp + '.tmp', st0.atime, st0.mtime); fs.renameSync(lp + '.tmp', lp);
  r = T.build({ dataDir: d, now: NOW }); assert.equal(byDate(r.daily)['2026-12-13'].processed, 2, 'a same-size, same-mtime rewrite is still seen');
  // 3 an item added and an item removed
  const clone = JSON.parse(JSON.stringify(readRec(d, '3186'))); clone.sku = '3977'; clone.meta.timestamp = '2026-12-16T20:00:00Z'; writeRec(d, '3977', clone);
  r = T.build({ dataDir: d, now: NOW }); assert.equal(r.stuck.items.filter(function (x) { return x.sku === '3977'; }).length, 1);
  fs.rmSync(path.join(d, 'items', '3977'), { recursive: true }); r = T.build({ dataDir: d, now: NOW }); assert.equal(r.stuck.items.filter(function (x) { return x.sku === '3977'; }).length, 0);
  // 4 sold history and hours
  const sh = JSON.parse(fs.readFileSync(path.join(d, 'sold-history.json'), 'utf8')); sh.backfill = { status: 'running' }; fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify(sh));
  assert.equal(T.build({ dataDir: d, now: NOW }).sold.complete, false);
  fs.writeFileSync(path.join(d, 'reese-hours.json'), JSON.stringify({ days: { '2026-12-17': 2 } }));
  assert.equal(byDate(T.build({ dataDir: d, now: NOW }).reese.days)['2026-12-17'].hours, 2);
  // 5 a new Pacific day, and a scheduled listing reaching its time
  const nextDay = T.build({ dataDir: d, now: Date.parse('2026-12-18T20:00:00Z') }); assert.equal(nextDay.today, '2026-12-18');
  const before = T.build({ dataDir: d, now: Date.parse('2026-12-20T16:59:00Z') }), after = T.build({ dataDir: d, now: Date.parse('2026-12-20T17:01:00Z') });
  assert.equal(before.stuck.items.filter(function (x) { return x.sku === '3191'; }).length, 1); assert.equal(after.stuck.items.filter(function (x) { return x.sku === '3191'; }).length, 0);
  assert.equal(byDate(after.daily)['2026-12-20'].listed, 1, 'went live on the 20th');
  T.build({ dataDir: d, now: Date.parse('2026-12-20T16:59:00Z') });
  assert.equal(T.build({ dataDir: d, now: Date.parse('2026-12-20T17:01:00Z') }).funnel.scheduled, 0, 'the cache did not hold the answer across the go-live time');
  // 6 the cache is only memory: nothing was written
  const snap = snapshot(d); T.build({ dataDir: d, now: NOW }); T.build({ dataDir: d, now: NOW }); assert.deepEqual(snapshot(d), snap);
});

test('fix 5: two data folders do not share a cached answer', function () {
  T.clearCache(); const a = fixed(), b = tmp();
  assert.equal(T.build({ dataDir: a, now: NOW }).funnel.hidden, 2); assert.equal(T.build({ dataDir: b, now: NOW }).funnel.hidden, 0); assert.equal(T.build({ dataDir: a, now: NOW }).funnel.hidden, 2);
});

test('fix 6: the page keeps dates on one line (nowrap) and narrow tables scroll inside their own box', function () {
  const html = T.pageHtml('admin');
  assert.ok(/\.nw\{white-space:nowrap\}/.test(html) && /\.wrap\{overflow-x:auto/.test(html));
  assert.ok(T.CLIENT.indexOf("nw.indexOf(i) >= 0 ? 'nw'") > 0, 'the first column of every table is a nowrap cell');
});

test('bug hunt: staff and logged-out visitors never get the numbers on any path variant or method (slash, case, encoding, dot segments, query, HEAD, POST)', async function (t) {
  const http = require('http');
  const srv = await startServer({ seed: function (d) { FX.seedAll(d, { today: TODAY, edge: false }); } });
  t.after(function () { srv.stop(); });
  const get = function (method, url, cookie) {
    return new Promise(function (resolve) {
      const q = http.request({ host: '127.0.0.1', port: srv.port, path: url, method: method, headers: cookie ? { Cookie: cookie } : {} }, function (res) {
        let b = ''; res.on('data', function (c) { b += c; }); res.on('end', function () { resolve({ status: res.statusCode, body: b }); });
      });
      q.on('error', function () { resolve({ status: 0, body: '' }); }); q.end();
    });
  };
  const urls = ['/throughput', '/throughput/', '/Throughput', '/THROUGHPUT', '/throughput?x=1', '//throughput', '/%74hroughput', '/throughput%2f', '/./throughput', '/foo/../throughput',
    '/api/throughput', '/api/throughput/', '/API/throughput', '/api/%74hroughput', '/api//throughput', '/api/throughput?a=b', '/api/throughput;x'];
  for (const method of ['GET', 'HEAD', 'POST']) {
    for (const u of urls) {
      for (const who of [srv.staffCookie, '']) {
        const r = await get(method, u, who);
        assert.ok(!/"daily"|Daily, last 14 days|<h1>Throughput<\/h1>/.test(r.body), method + ' ' + u + ' leaked the board (' + (who ? 'staff' : 'logged out') + ', status ' + r.status + ')');
        if (who && /^\/(api\/)?throughput(\?.*)?$/.test(u)) assert.equal(r.status, 403, method + ' ' + u);
      }
    }
  }
});

test('bug hunt: summer time (UTC-7) edges, for processed, listed and sold', function () {
  const d = tmp(); const base = readRecFromFixture();
  const a = JSON.parse(JSON.stringify(base)); a.sku = '3961'; a.meta.timestamp = '2026-07-17T06:59:00Z'; writeRec(d, '3961', a);        // 23:59 on the 16th
  const b = JSON.parse(JSON.stringify(base)); b.sku = '3962'; b.meta.timestamp = '2026-07-17T07:00:00Z'; b.ebay_item_id = '9'; b.listed_at = '2026-07-17T07:00:00Z'; writeRec(d, '3962', b);
  fs.writeFileSync(path.join(d, 'sold-history.json'), JSON.stringify({ sales: { S: { key: 'S', sku: 'Q', qty: 1, sold_at: '2026-07-17T06:59:59Z' } }, backfill: { status: 'done' } }));
  const day = byDate(T.build({ dataDir: d, now: Date.parse('2026-07-17T20:00:00Z'), cache: false }).daily);
  assert.equal(day['2026-07-16'].processed, 1); assert.equal(day['2026-07-17'].processed, 1); assert.equal(day['2026-07-17'].listed, 1); assert.equal(day['2026-07-16'].listed, 0); assert.equal(day['2026-07-16'].soldUnits, 1);
});

// ───────────────────────── extras round ─────────────────────────
const PG = require('../xrt-throughput-page');
const MON = Date.parse('2026-12-14T20:00:00Z'), THU = NOW, SUN = Date.parse('2026-12-20T20:00:00Z');
const base3186 = function () { return JSON.parse(JSON.stringify(readRecFromFixture())); };
// a folder holding exactly these records: [sku, function(record)]
function dirWith(list, o) {
  const d = tmp();
  list.forEach(function (e) { const r = require('./listings2-fixtures').buildRecord(e[0]); r.sku = String(e[2] || e[0]); r.meta.timestamp = '2026-12-16T20:00:00Z'; e[1](r); writeRec(d, r.sku, r); });
  // n clones listed on Monday 12-14, to move the week's listed count
  for (let i = 0; i < ((o && o.listedMonday) || 0); i++) { const r = base3186(); r.sku = String(7000 + i); r.meta.timestamp = '2026-12-13T20:00:00Z'; r.ebay_item_id = '9' + i; r.listed_at = '2026-12-14T20:00:00Z'; writeRec(d, r.sku, r); }
  return d;
}
const none = function () { };
const finiteDeep = function (o, where) { Object.keys(o || {}).forEach(function (k) { const v = o[k]; if (typeof v === 'number') assert.ok(isFinite(v), where + '.' + k + ' is ' + v); else if (v && typeof v === 'object') finiteDeep(v, where + '.' + k); }); };

test('planner: days left in the week (today included), items per hour from days with hours, no hours means no guess', function () {
  const mon = build(fixed(), MON).planner, thu = build(fixed()).planner, sun = build(fixed(), SUN).planner;
  assert.deepEqual([mon.daysLeft, thu.daysLeft, sun.daysLeft], [7, 4, 1]);
  assert.equal(thu.itemsPerHour, 0.4, 'processed 2 on 12-16 (6 h) and 2 on 12-17 (4 h): 4 over 10 hours; the 0-hour day is left out'); assert.equal(thu.hoursDays, 2); assert.equal(thu.hoursTotal, 10);
  assert.equal(thu.need70PerDay, 24.3, '97 still to list over 4 days = 24.25, rounded up to a tenth'); assert.equal(thu.need100PerDay, undefined, 'no second target');
  assert.equal(sun.need70PerDay, 97); assert.equal(mon.need70PerDay, 14.2, '99 over 7 days, rounded up to a tenth');
  const noHours = build(tmp()).planner; assert.equal(noHours.itemsPerHour, null); assert.equal(noHours.hoursDays, 0); assert.ok(/No hours entered/.test(noHours.hoursNote));
  // suggestion math (the same function the page runs)
  let g = PG.planSuggestion(thu, '4'); assert.deepEqual([g.hours, g.process, g.list70, g.list100], [4, 2, 25, undefined]); assert.ok(/Process about 2 items/.test(g.lines[0]) && /List about 25/.test(g.lines[1]) && /pace for 100 this week/.test(g.lines[1]));
  g = PG.planSuggestion(thu, 8); assert.equal(g.process, 3);
  g = PG.planSuggestion(noHours, 6); assert.equal(g.process, null); assert.ok(/no items-per-hour yet and no estimate/.test(g.lines[0]) && /list 14.3 today/.test(g.lines[0]), 'daily target, no guess');
  ['', 'abc', '0', '-3', null, undefined].forEach(function (x) { const z = PG.planSuggestion(thu, x); assert.equal(z.hours, 0); assert.equal(z.process, null); assert.ok(/Pick the hours/.test(z.lines[0])); });
  assert.equal(PG.planSuggestion(thu, 99).hours, 16, 'capped at 16 hours');
  const met = build(dirWith([[3186, none]], { listedMonday: 100 })).planner; g = PG.planSuggestion(met, 4); assert.equal(met.need70PerDay, 0); assert.ok(/already at 100 listed/.test(g.lines.join(' ')));
});

test('planner groups: oldest stuck, Kendall to set price, Ready, Ready for Kendall, with counts and top SKUs by days waiting; scheduled, hidden and protected are left out', function () {
  const r = build(withScheduled()).planner, grp = {}; r.groups.forEach(function (x) { grp[x.key] = x; });
  assert.deepEqual(r.groups.map(function (x) { return x.key; }), ['oldest', 'kendallPrice', 'ready', 'readyForKendall']);
  assert.deepEqual(grp.oldest.top.map(function (x) { return x.sku + ':' + x.daysWaiting; }), ['3183:7', '3189:6', '3188:5', '3185:1', '3181:0'], 'top 5, oldest first, the scheduled 3191 is not in it');
  assert.equal(grp.oldest.count, 6); assert.deepEqual(grp.kendallPrice.top.map(function (x) { return x.sku; }), ['3188']);
  assert.deepEqual(grp.ready.top.map(function (x) { return x.sku; }), ['3186']); assert.deepEqual(grp.readyForKendall.top.map(function (x) { return x.sku; }), ['3185']);
  assert.deepEqual(r.counts, { needsAttention: 4, readyForKendall: 1, ready: 1, kendallPrice: 1, waiting: 6 });
  const all = JSON.stringify(r.groups); ['3184', '3182', '3099', '3100', '3191'].forEach(function (s) { assert.ok(all.indexOf('"' + s + '"') < 0, s + ' is not a planner item'); });
});

test('pace to target: Monday (no full day), midweek and Sunday, never a divide by zero, and the status words', function () {
  const mon = build(fixed(), MON).projection;
  assert.deepEqual([mon.daysPassed, mon.daysLeft, mon.listedSoFar, mon.listedToday, mon.pace, mon.paceBasis, mon.paceUsed], [0, 7, 1, 1, null, 'target', 14.3]);
  assert.equal(mon.projectedEnd, 100.1, 'the daily target of 14.3 is used when no full day has passed (7 x 14.3)'); assert.equal(mon.steady.status, 'on pace'); assert.equal(mon.backlog, undefined); assert.ok(/No full day has passed/.test(mon.note));
  const thu = build(fixed()).projection;
  assert.deepEqual([thu.daysPassed, thu.daysLeft, thu.listedSoFar, thu.pace, thu.paceBasis, thu.projectedEnd], [3, 4, 3, 1, 'actual', 7]);
  assert.deepEqual([thu.steady.target, thu.steady.left, thu.steady.perDayNeeded, thu.steady.status], [100, 97, 24.3, 'behind']); assert.equal(thu.backlog, undefined);
  const sun = build(fixed(), SUN).projection;
  assert.deepEqual([sun.daysPassed, sun.daysLeft, sun.pace, sun.projectedEnd, sun.steady.perDayNeeded], [6, 1, 0.5, 3.5, 97]);
  // met, and on pace by actual pace
  assert.equal(build(dirWith([[3186, none]], { listedMonday: 100 })).projection.steady.status, 'met');
  assert.equal(build(dirWith([[3186, none]], { listedMonday: 100 })).projection.steady.perDayNeeded, 0);
  const brisk = build(dirWith([[3186, none]], { listedMonday: 30 }), Date.parse('2026-12-15T20:00:00Z')).projection;     // Tue: 30 in 1 full day -> 30 a day
  assert.equal(brisk.pace, 30); assert.equal(brisk.steady.status, 'on pace');
  // empty data on every weekday: all finite, no NaN or Infinity anywhere in the answer
  for (let k = 0; k < 7; k++) { const r = build(tmp(), Date.parse('2026-12-14T20:00:00Z') + k * 86400000); finiteDeep(r, 'day' + k); }
  finiteDeep(build(fixed(), MON), 'mon'); finiteDeep(build(fixed(), SUN), 'sun');
});

test('daily report: the numbers for a chosen day, the comparison, and the copy text', function () {
  const r = build(fixed()), rep = byDate(r.reports, 'date')['2026-12-16'];
  assert.equal(r.reports.length, 14); assert.equal(r.reports[13].date, TODAY);
  assert.deepEqual([rep.dayName, rep.processed, rep.listed, rep.soldUnits, rep.soldLines, rep.hours, rep.perHour, rep.stillWaiting, rep.avg7Processed, rep.avg7Listed, rep.listTarget], ['Wed', 2, 1, 4, 3, 6, 0.33, 1, 0.9, 0.3, 14.3]);
  assert.equal(rep.text, [
    'XRT daily report: Wed 2026-12-16 (Pacific)',
    'Processed (everyone): 2 (7-day average 0.9, 1.1 above the average)',
    'Listed: 1 (target 14.3 a day, 13.3 short; 7-day average 0.3)',
    'Sold: 4 units on 3 order lines',
    'Hours: 6, 0.33 items per hour',
    'Still waiting from that day: 1',
    'Stuck now: 6 items processed and not listed, oldest 7 days',
    'Pace this week: 3 listed so far, on track for about 7 by Sunday. For 100 that is behind (need 24.3 a day).',
    'Counts are everyone: the app does not record who processed an item.'].join('\n'));
  const none14 = byDate(r.reports, 'date')['2026-12-14'];
  assert.equal(none14.hours, null); assert.equal(none14.perHour, null); assert.ok(/Hours: not entered/.test(none14.text));
  assert.ok(/0 hours/.test(byDate(r.reports, 'date')['2026-12-15'].text), 'a 0-hour day does not divide'); assert.ok(/Hours: 0 \(no items-per-hour with 0 hours\)/.test(byDate(r.reports, 'date')['2026-12-15'].text));
  const inc = build(fixed({ backfill: { status: 'running' } })); assert.ok(/Sold: sold history not complete/.test(inc.reports[12].text)); assert.equal(inc.reports[12].soldUnits, null);
  assert.ok(!/buyer|username/i.test(JSON.stringify(r.reports)));
  // today and a day with nothing: text still reads
  assert.ok(/Processed \(everyone\): 0 \(7-day average/.test(build(tmp()).reports[0].text));
});

test('charts: the chart data is the table data, and the SVG draws exactly those numbers (target line on the daily listed chart)', function () {
  const r = build(fixed());
  assert.deepEqual(r.charts.daily.labels, r.daily.map(function (x) { return x.date; })); assert.deepEqual(r.charts.daily.processed, r.daily.map(function (x) { return x.processed; }));
  assert.deepEqual(r.charts.daily.listed, r.daily.map(function (x) { return x.listed; })); assert.deepEqual(r.charts.daily.sold, r.daily.map(function (x) { return x.soldUnits; })); assert.equal(r.charts.daily.target, 14.3);
  assert.deepEqual(r.charts.weekly.labels, r.weekly.map(function (x) { return x.weekStart; })); assert.deepEqual(r.charts.weekly.listed, r.weekly.map(function (x) { return x.listed; })); assert.equal(r.charts.weekly.target, undefined);
  const svg = PG.barChartSvg({ labels: r.charts.daily.labels, values: r.charts.daily.listed, title: 'Listed', target: 14.3 });
  const bars = [...svg.matchAll(/<rect class="bar"[^>]*data-label="([^"]+)" data-v="([^"]+)"/g)];
  assert.equal(bars.length, 14); assert.deepEqual(bars.map(function (m) { return +m[2]; }), r.daily.map(function (x) { return x.listed; })); assert.deepEqual(bars.map(function (m) { return m[1]; }), r.charts.daily.labels);
  assert.ok(svg.indexOf('class="target"') > 0 && /target 14\.3/.test(svg), 'the 14.3 a day line'); assert.ok(/<title>2026-12-16: 1<\/title>/.test(svg), 'hover value');
  // bar heights are in proportion to the numbers
  const hs = [...svg.matchAll(/<rect class="bar"[^>]*height="([\d.]+)"[^>]*data-v="(\d+)"/g)].map(function (m) { return [+m[1], +m[2]]; });
  hs.filter(function (x) { return x[1] > 0; }).forEach(function (x) { assert.ok(Math.abs(x[0] / x[1] - hs.filter(function (y) { return y[1] > 0; })[0][0] / hs.filter(function (y) { return y[1] > 0; })[0][1]) < 0.7, 'same scale'); });
  const wk = PG.barChartSvg({ labels: r.charts.weekly.labels, values: r.charts.weekly.processed, title: 'P', showValues: true }); assert.equal([...wk.matchAll(/class="bar"/g)].length, 8); assert.equal(wk.indexOf('class="target"'), -1);
  // sold history not complete: no sold series at all, and nulls draw no bar
  assert.equal(build(fixed({ backfill: null })).charts.daily.sold, null); assert.equal(build(fixed({ backfill: null })).charts.weekly.sold, null);
  assert.equal([...PG.barChartSvg({ labels: ['a-b-c', 'd-e-f'], values: [null, 3], title: 't' }).matchAll(/class="bar"/g)].length, 1);
  // nothing but zeros and an empty list do not break the drawing
  assert.ok(/<svg/.test(PG.barChartSvg({ labels: [], values: [], title: 'x' }))); assert.ok(!/NaN|Infinity/.test(PG.barChartSvg({ labels: ['2026-12-01', '2026-12-02'], values: [0, 0], title: 'x', target: 10 })));
  assert.ok(!/NaN|Infinity/.test(PG.barChartSvg(JSON.parse(JSON.stringify({ labels: r.charts.weekly.labels, values: r.charts.weekly.sold, title: 's' })))));
  // markup in a label cannot get out
  assert.ok(PG.barChartSvg({ labels: ['2026-12-<script>'], values: [1], title: '"><x>' }).indexOf('<script>') < 0);
});

test('bottleneck: the sentence, the rule that picked it, and the link', function () {
  const kindOf = function (d, now) { return build(d, now).bottleneck; };
  // rule 1: nothing waiting
  let b = kindOf(tmp()); assert.equal(b.kind, 'process_more'); assert.equal(b.anchor, 'sec-quota'); assert.ok(/processing is the slowdown: 0 listed this week, need 100 more for 100/.test(b.text));
  b = kindOf(dirWith([], { listedMonday: 100 })); assert.equal(b.kind, 'clear'); assert.ok(/listing is not behind pace/.test(b.text));
  // rule 2: Ready items waiting and listing behind pace (the main fixture)
  b = kindOf(fixed()); assert.equal(b.kind, 'listing_behind'); assert.equal(b.anchor, 'sec-stuck');
  assert.equal(b.text, 'Listing is behind pace: 3 listed this week, need 97 more for 100 (24.3 a day for the 4 days left). 1 item is Ready to list.');
  // rule 3: the biggest of Kendall price, Ready for Kendall, Needs attention; a tie goes Kendall price, Ready for Kendall, Needs attention
  const rfk = function (r) { r.l2 = { stage: L.STAGES.RFK }; };
  const held = function (r) { r.l2 = { stage: L.STAGES.RFK }; delete r.listing.price_override; r.listing.price_needs_kendall = { text: 'x' }; };
  b = kindOf(dirWith([[3185, held], [3186, function (r) { rfk(r); }, '3601']])); assert.equal(b.kind, 'ready_for_kendall', 'Kendall price 1 (3185), Ready for Kendall 2 (3185 and 3601): the bigger group wins');
  b = kindOf(dirWith([[3185, rfk]])); assert.equal(b.kind, 'ready_for_kendall'); assert.equal(b.anchor, 'sec-stuck'); assert.equal(b.text, '1 item is Ready for Kendall to approve, oldest 1 day.');
  b = kindOf(dirWith([[3185, rfk], [3183, none], [3181, none], [3188, none]])); assert.equal(b.kind, 'needs_attention'); assert.equal(b.text, 'The biggest group waiting is Needs attention (3), oldest 1 day.');
  b = kindOf(dirWith([[3185, held]])); assert.equal(b.kind, 'kendall_price', 'one held item is 1 in Kendall price and 1 in Ready for Kendall: a tie goes to Kendall price'); assert.equal(b.anchor, 'sec-held'); assert.equal(b.text, '1 item waits for Kendall to set price, oldest 1 day.');
  // rule 4: only Ready items, and listing is not behind
  b = kindOf(dirWith([[3186, none]], { listedMonday: 100 })); assert.equal(b.kind, 'ready'); assert.ok(/1 item is Ready to list, oldest 1 day\. Nothing else is holding them\./.test(b.text));
  // Ready items but on pace is NOT rule 2; Ready items and behind pace is
  assert.equal(kindOf(dirWith([[3186, none]])).kind, 'listing_behind');
  // every answer explains itself and a scheduled item is not "waiting"
  [fixed(), tmp(), dirWith([[3185, held]])].forEach(function (d) { assert.ok(/Rules, first match wins/.test(build(d).bottleneck.rule)); });
  assert.equal(build(dirWith([[3191, function (r) { r.ebay_item_id = '1'; r.ebay_offer_status = 'SCHEDULED'; r.ebay_scheduled_time = '2026-12-20T17:00:00Z'; }]])).bottleneck.kind, 'process_more', 'only a scheduled item: nothing is waiting on anyone');
});

test('age buckets and the median days from processed to listed', function () {
  const o = function (days) { return function (r) { r.meta.timestamp = FX.ymdAdd(TODAY, -days) + 'T20:00:00Z'; }; };
  const d = dirWith([[3181, o(2), '3701'], [3182, o(3), '3702'], [3183, o(7), '3703'], [3184, o(8), '3704'], [3185, o(14), '3705'], [3186, o(15), '3706'], [3187, function (r) { delete r.meta.timestamp; delete r.generatedAt; }, '3707']]);
  assert.deepEqual(build(d).ageBuckets.map(function (x) { return x.label + '=' + x.count; }), ['0-2 days=1', '3-7 days=2', '8-14 days=2', '15+ days=1', 'No date=1'], 'both edges of each bucket');
  assert.deepEqual(build(fixed()).ageBuckets.map(function (x) { return x.count; }), [3, 3, 0, 0, 0]);
  assert.deepEqual(build(tmp()).ageBuckets.map(function (x) { return x.count; }), [0, 0, 0, 0, 0]);
  // median: odd, even, none, and an item listed 31 days ago is out of the window
  assert.deepEqual([build(fixed()).medianDaysToList.median, build(fixed()).medianDaysToList.count], [1, 3], '0, 1, 1 (the hidden listed one counts)');
  const live = function (proc, listed, sku) { return [3186, function (r) { r.meta.timestamp = FX.ymdAdd(TODAY, -proc) + 'T20:00:00Z'; r.ebay_item_id = '1' + sku; r.listed_at = FX.ymdAdd(TODAY, -listed) + 'T20:00:00Z'; }, sku]; };
  assert.equal(build(dirWith([live(5, 4, '3801'), live(5, 3, '3802')])).medianDaysToList.median, 1.5, 'even count: the middle two averaged (1 and 2)');
  assert.equal(build(dirWith([live(9, 5, '3803'), live(6, 5, '3804'), live(2, 1, '3805')])).medianDaysToList.median, 1, 'gaps 4, 1, 1: the middle one');
  assert.equal(build(dirWith([live(40, 31, '3806')])).medianDaysToList.median, null); assert.equal(build(dirWith([live(40, 31, '3806')])).medianDaysToList.count, 0);
  assert.equal(build(tmp()).medianDaysToList.median, null);
  assert.equal(build(dirWith([live(1, 3, '3807')])).medianDaysToList.median, 0, 'listed before processed shows as 0, never negative');
});

test('weekly backlog change is processed minus listed', function () {
  const w = build(fixed()).weekly; assert.deepEqual([w[7].backlogChange, w[6].backlogChange, w[0].backlogChange], [3, 4, 0]);
  assert.ok(w.every(function (x) { return x.backlogChange === x.processed - x.listed; }));
});

test('Reese note in plain words for Kendall; the profit WHO_NOTE is still in the JSON', function () {
  const r = build(fixed());
  assert.equal(r.reese.whoNote, profit.WHO_NOTE); assert.ok(r.reese.whoNotePlain.length > 80);
  assert.ok(!/smallest fix/i.test(r.reese.whoNotePlain) && !/untagged/i.test(r.reese.whoNotePlain), 'no jargon');
  assert.ok(/does not record who processed or listed an item/.test(r.reese.whoNotePlain) && /everyone working, not Reese alone/.test(r.reese.whoNotePlain));
  assert.ok(T.CLIENT.indexOf('D.reese.whoNotePlain') > 0 && T.CLIENT.indexOf('smallest fix') < 0);
});

test('CSV: quoting, blanks for no number, and nothing but the table columns', function () {
  assert.equal(PG.toCsv(['Day', 'Sold units'], [['2026-12-16', 4], ['2026-12-15', null]]), 'Day,Sold units\n2026-12-16,4\n2026-12-15,\n');
  assert.equal(PG.toCsv(['a'], [['x,y'], ['say "hi"'], ['two\nlines']]), 'a\n"x,y"\n"say ""hi"""\n"two\nlines"\n');
  const r = build(fixed());
  const daily = PG.toCsv(['Day', 'Processed', 'Listed', 'Sold units', 'Sold lines'], r.daily.map(function (x) { return [x.date, x.processed, x.listed, x.soldUnits, x.soldLines]; }));
  assert.equal(daily.split('\n').length, 16); assert.ok(daily.indexOf('2026-12-16,2,1,4,3\n') > 0); assert.ok(!/buyer|username|name/i.test(daily));
  assert.ok(T.CLIENT.indexOf("'throughput-daily.csv'") > 0 && T.CLIENT.indexOf("'throughput-weekly.csv'") > 0);
});

test('page: one inline script, no outside scripts, styles or fonts, no forms, only GET /api/throughput, print styles, parses', function () {
  const html = T.pageHtml('admin');
  assert.equal((html.match(/<script/g) || []).length, 1); assert.ok(!/<script[^>]*\ssrc=|<link\s|<iframe|<form|<img|<object|<embed/i.test(html)); assert.ok(!/url\(|@import/i.test(PG.STYLE), 'no outside fonts or images in the styles');
  const urls = (html.match(/https?:\/\/[^\s"'<>)]+/g) || []).filter(function (u) { return u !== 'http://www.w3.org/2000/svg'; }); assert.deepEqual(urls, [], 'no outside address anywhere');
  assert.ok(!/XMLHttpRequest|sendBeacon|method:\s*['"](POST|PUT|DELETE|PATCH)/i.test(html), 'no write requests'); assert.equal((T.CLIENT.match(/fetch\(/g) || []).length, 1);
  assert.ok(/fetch\('\/api\/throughput'/.test(T.CLIENT)); assert.ok(/@media print/.test(html) && /\.no-print/.test(html));
  assert.doesNotThrow(function () { new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]); });
  ['localStorage', 'plannedHours', 'createObjectURL', 'clipboard'].forEach(function (w) { assert.ok(T.CLIENT.indexOf(w) > 0, w); });
  // both files are read only
  ['xrt-throughput.js', 'xrt-throughput-page.js'].forEach(function (f) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/writeFile|appendFile|mkdir|rename|unlink|rmSync|copyFile|createWriteStream|loadListings|rebuildListings|saveListings|https?\.request|require\('https?'\)/.test(src), f + ' only reads');
  });
});

test('server: every new section loads for admin, nothing is written by the page, the API or any new field, staff and logged-out still get nothing', async function (t) {
  const today = T.pacificYmd(new Date().toISOString());
  const srv = await startServer({ seed: function (d) { FX.seedAll(d, { today: today, edge: false }); FX.seedScheduled(d, { today: today }); } });
  t.after(function () { srv.stop(); });
  await new Promise(function (r) { setTimeout(r, 600); });
  const before = snapshot(srv.dataDir), calls = srv.calls().length, blocked = srv.blocked();
  const j = await srv.kendall('GET', '/api/throughput'); assert.equal(j.__status, 200);
  ['projection', 'planner', 'bottleneck', 'ageBuckets', 'medianDaysToList', 'reports', 'charts'].forEach(function (k) { assert.ok(j[k] !== undefined, k); });
  assert.equal(j.reports.length, 14); assert.equal(j.charts.daily.labels.length, 14);
  assert.ok(!/buyer|username|Buyer Secret|shipTo/i.test(JSON.stringify(j)));
  const page = await fetch(srv.base + '/throughput', { headers: { Cookie: srv.adminCookie } }); assert.equal(page.status, 200); await page.text();
  assert.equal((await srv.reese('GET', '/api/throughput')).__status, 403); assert.equal((await fetch(srv.base + '/api/throughput')).status, 401);
  assert.equal((await fetch(srv.base + '/throughput', { headers: { Cookie: srv.staffCookie } })).status, 403);
  assert.deepEqual(snapshot(srv.dataDir), before, 'every file keeps its hash and mtime'); assert.equal(srv.calls().length, calls); assert.equal(srv.blocked(), blocked);
});
