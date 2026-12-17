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
  assert.equal(T.pacificYmd, profit.pacificYmd, 'reuses the profit helper');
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
  assert.equal(T.listedAtOf({ ebay_item_id: '1', listed_at: 'A', published_at: 'B' }), 'A');
  assert.equal(T.listedAtOf({ ebay_item_id: '1', published_at: 'B' }), 'B');
  assert.equal(T.listedAtOf({ listed_at: 'A' }), '');
  assert.equal(T.processedAtOf({ meta: { processedAt: 'P', timestamp: 'T' }, generatedAt: 'G' }), 'P');
  assert.equal(T.processedAtOf({ meta: { timestamp: 'T' }, generatedAt: 'G' }), 'T');
  assert.equal(T.processedAtOf({ meta: {}, generatedAt: 'G' }), 'G');
});

test('quota: listed this week against 100 and 70 (constants), reusing the profit LIST_TARGET', function () {
  const r = build(fixed());
  assert.equal(T.WEEK_QUOTA_BACKLOG, 100); assert.equal(T.DAILY_TARGET, profit.LIST_TARGET); assert.equal(T.WEEK_QUOTA_STEADY, 70);
  assert.deepEqual(r.quota, { weekStart: '2026-12-14', listed: 3, backlog: { target: 100, left: 97, met: false }, steady: { target: 70, perDay: 10, left: 67, met: false } });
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
  r.stuck.items.forEach(function (x) { assert.deepEqual(Object.keys(x).sort(), ['daysWaiting', 'processedDay', 'sku', 'title']); assert.ok(x.title.length > 0); });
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
