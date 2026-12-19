'use strict';
// Team Wallboard (xrt-wallboard.js, GET /wallboard and GET /api/wallboard): the small payload, targets, privacy, access, read only.
// Fixtures are the throughput board's (test/throughput-fixtures.js) in a temp DATA_DIR. Never real eBay, never the live app.
// Run: node --test test/wallboard.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const W = require('../xrt-wallboard');
const T = require('../xrt-throughput');
const ops = require('../xrt-seller-ops');
const access = require('../xrt-access');
const profit = require('../xrt-profit');
const FX = require('./throughput-fixtures');
const { startServer } = require('./listings2-server');

const NOW = Date.parse('2026-12-17T20:00:00Z');   // Thursday 12:00 Pacific; the week started Monday 2026-12-14
const TODAY = '2026-12-17';
const FIELDS = ['today', 'processedToday', 'dailyTarget', 'listedThisWeek', 'weeklyTarget', 'perHourToday', 'generatedAt'];
const PRIVATE = /\$|profit|revenue|labor|wage/i;
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-wb-')); }
function fixed() { const d = tmp(); FX.seedAll(d, { today: TODAY, edge: true }); return d; }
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

test('payload: only the seven fields, today from the board, targets 15 a day and 100 a week as whole numbers', function () {
  const p = W.build({ dataDir: fixed(), now: NOW, cache: false });
  assert.deepEqual(Object.keys(p), FIELDS);
  assert.deepEqual(p, { today: TODAY, processedToday: 2, dailyTarget: 15, listedThisWeek: 3, weeklyTarget: 100, perHourToday: 0.5, generatedAt: '2026-12-17T20:00:00.000Z' });
  assert.ok(Number.isInteger(p.dailyTarget) && Number.isInteger(p.weeklyTarget), 'whole numbers, never 14.3');
  assert.equal(W.DAILY_TARGET, profit.LIST_TARGET); assert.equal(W.WEEKLY_TARGET, T.WEEK_QUOTA_STEADY);
  // the same numbers the board shows for today and this week
  const tp = T.build({ dataDir: fixed(), now: NOW, cache: false });
  assert.equal(p.processedToday, tp.daily.filter(function (r) { return r.date === TODAY; })[0].processed);
  assert.equal(p.listedThisWeek, tp.quota.listed);
});

test('payload: never the full throughput object, whatever the board adds', function () {
  const tp = T.build({ dataDir: fixed(), now: NOW, cache: false });
  const p = W.payloadFrom(tp);
  assert.deepEqual(Object.keys(p), FIELDS);
  ['daily', 'weekly', 'quota', 'funnel', 'stuck', 'kendallPrice', 'reese', 'sold', 'reports', 'charts', 'planner'].forEach(function (k) { assert.equal(p[k], undefined, k); });
  assert.ok(JSON.stringify(p).length < 300, 'small');
});

test('perHourToday: processed / hours for today only when hours are above 0, else null', function () {
  const d = fixed();
  assert.equal(W.build({ dataDir: d, now: NOW, cache: false }).perHourToday, 0.5, '2 processed over 4 hours');
  fs.unlinkSync(path.join(d, 'reese-hours.json'));
  assert.equal(W.build({ dataDir: d, now: NOW, cache: false }).perHourToday, null, 'no hours file');
  fs.writeFileSync(path.join(d, 'reese-hours.json'), JSON.stringify({ days: { [TODAY]: 0 } }));
  assert.equal(W.build({ dataDir: d, now: NOW, cache: false }).perHourToday, null, '0 hours today');
  fs.writeFileSync(path.join(d, 'reese-hours.json'), JSON.stringify({ days: { '2026-12-16': 6 } }));
  assert.equal(W.build({ dataDir: d, now: NOW, cache: false }).perHourToday, null, 'hours only for another day');
  fs.writeFileSync(path.join(d, 'reese-hours.json'), JSON.stringify({ days: { [TODAY]: 3 } }));
  assert.equal(W.build({ dataDir: d, now: NOW, cache: false }).perHourToday, 0.7, '2 over 3 rounded to a tenth');
});

test('empty data: zeros, not an error, and no pace', function () {
  const p = W.build({ dataDir: tmp(), now: NOW, cache: false });
  assert.deepEqual([p.processedToday, p.listedThisWeek, p.perHourToday, p.dailyTarget, p.weeklyTarget], [0, 0, null, 15, 100]);
  assert.deepEqual(W.payloadFrom(null).processedToday, 0);
});

test('view: fill capped at 100% but the real number shows when over target; no NaN', function () {
  const base = { today: TODAY, dailyTarget: 15, weeklyTarget: 100, perHourToday: null, generatedAt: '2026-12-17T20:05:00.000Z' };
  const v = W.view(Object.assign({}, base, { processedToday: 12, listedThisWeek: 80 }));
  assert.deepEqual([v.processedText, v.processedPct, v.processedMet, v.listedText, v.listedPct, v.listedMet, v.paceText], ['12 / 15', 80, false, '80 / 100', 80, false, null]);
  assert.equal(v.updatedText, 'Last updated 12:05 PM PT');
  const over = W.view(Object.assign({}, base, { processedToday: 18, listedThisWeek: 130, perHourToday: 3.5 }));
  assert.deepEqual([over.processedText, over.processedPct, over.processedMet, over.listedText, over.listedPct, over.listedMet, over.paceText], ['18 / 15', 100, true, '130 / 100', 100, true, '3.5 items/hour']);
  const zero = W.view(Object.assign({}, base, { processedToday: 0, listedThisWeek: 0, dailyTarget: 0, weeklyTarget: 0 }));
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(zero)));
  assert.equal(W.view(null).processedPct, 0);
});

test('page: title, subtitle, both thermometers, pace shown only with hours, one inline script that parses and only GETs /api/wallboard', function () {
  const p = W.build({ dataDir: fixed(), now: NOW, cache: false });
  const html = W.pageHtml(p);
  assert.ok(html.indexOf('<title>Team Wallboard</title>') > 0 && html.indexOf('<h1>Team Wallboard</h1>') > 0 && html.indexOf('Daily &amp; Weekly Progress') > 0);
  assert.ok(html.indexOf('id="m-processed"') > 0 && html.indexOf('Processed today') > 0 && html.indexOf('2 / 15') > 0);
  assert.ok(html.indexOf('id="m-listed"') > 0 && html.indexOf('Listed this week') > 0 && html.indexOf('3 / 100') > 0);
  assert.ok(/<p class="pace" id="pace">/.test(html) && html.indexOf('0.5 items/hour') > 0);
  assert.ok(/<p class="pace" id="pace" hidden>/.test(W.pageHtml(Object.assign({}, p, { perHourToday: null }))), 'no hours: the pace block is hidden');
  assert.ok(html.indexOf('Last updated 12:00 PM PT') > 0 && html.indexOf('Could not refresh') > 0);
  const scripts = html.match(/<script[^>]*>[\s\S]*?<\/script>/g);
  assert.equal(scripts.length, 1); assert.ok(!/<script[^>]+src=/i.test(html) && !/<link[^>]+href=/i.test(html), 'no outside scripts or styles');
  assert.doesNotThrow(function () { new Function(scripts[0].replace(/^<script[^>]*>|<\/script>$/g, '')); });
  const fetches = W.CLIENT.match(/fetch\('[^']*'/g); assert.deepEqual(fetches, ["fetch('/api/wallboard'"]);
  assert.ok(!/method:\s*'(POST|PUT|PATCH|DELETE)'/i.test(W.CLIENT) && /setInterval\(refresh, REFRESH\)/.test(W.CLIENT) && /60000/.test(W.CLIENT), 'refresh every 60 seconds, GET only');
  assert.ok(!/location\.reload/.test(W.CLIENT), 'no full page reload');
  assert.ok(/<form/i.test(html) === false && /<button/i.test(html) === false, 'nothing to press');
  assert.ok(W.pageHtml(null).indexOf('XRT_WALLBOARD_HAS_DATA=false') > 0, 'no numbers yet: the browser asks right away');
});

test('privacy: no "$" and none of profit, revenue, labor, wage in the page or the JSON; no person named; no links', function () {
  const d = fixed();
  const p = W.build({ dataDir: d, now: NOW, cache: false });
  [W.pageHtml(p), W.pageHtml(null), W.pageHtml(Object.assign({}, p, { perHourToday: null })), JSON.stringify(p)].forEach(function (txt) {
    assert.ok(!PRIVATE.test(txt), 'nothing about money: ' + (txt.match(PRIVATE) || [''])[0]);
    assert.ok(!/reese|kendall/i.test(txt), 'no person named');
    assert.ok(!/href=/i.test(txt), 'no links (no admin links)');
    assert.ok(!/sold|buyer|price|fee/i.test(txt), 'no sold values or buyer data');
  });
});

test('the module only reads: no writes, no network, no eBay', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-wallboard.js'), 'utf8');
  assert.ok(!/writeFile|appendFile|renameSync|unlink|mkdir|rmSync|createWriteStream/.test(src), 'no file writes');
  assert.ok(!/require\('https?'\)|ebayCall|syncOrders|XMLHttpRequest/.test(src), 'no network on the server side');
  const d = fixed(); const before = snapshot(d);
  W.build({ dataDir: d, now: NOW }); W.pageHtml(W.build({ dataDir: d, now: NOW }));
  assert.deepEqual(snapshot(d), before, 'every file keeps its hash and mtime');
});

test('access lists and nav: not public, not admin-only; the Wallboard link is in the tools nav for staff and admin and on the throughput board', function () {
  ['/wallboard', '/api/wallboard'].forEach(function (p) {
    assert.equal(access.isPublicPath('GET', p), false, p + ' not public');
    assert.equal(access.isAdminOnly('GET', p), false, p + ' not admin-only');
  });
  ['staff', 'admin'].forEach(function (role) { assert.ok(ops.toolsNav(role).indexOf('href="/wallboard"') > 0 && ops.toolsNav(role).indexOf('>Wallboard<') > 0, role); });
  assert.ok(T.pageHtml('admin').indexOf('href="/wallboard"') > 0, 'the throughput board links to it');
});

test('server: logged out gets the login page and 401, staff and admin get the board, the JSON is the small payload, nothing written, no eBay call', async function (t) {
  const today = T.pacificYmd(new Date().toISOString());
  const srv = await startServer({ seed: function (d) { FX.seedAll(d, { today: today, edge: false }); fs.writeFileSync(path.join(d, 'listings.json'), '["keep me"]'); } });
  t.after(function () { srv.stop(); });
  await new Promise(function (r) { setTimeout(r, 600); });
  const callsBefore = srv.calls().length, blockedBefore = srv.blocked();
  const before = snapshot(srv.dataDir);
  const raw = async function (url, headers, method) { const r = await fetch(srv.base + url, { method: method || 'GET', headers: headers || {}, redirect: 'manual' }); return { status: r.status, text: await r.text(), type: r.headers.get('content-type') || '' }; };

  // logged out: the login page in place of the board, 401 on the JSON; never the numbers
  for (const u of ['/wallboard', '/wallboard/', '/wallboard?x=1', '/WALLBOARD']) {
    const out = await raw(u);
    assert.ok(out.text.indexOf('Team Wallboard') < 0 && out.text.indexOf('processedToday') < 0, u + ' never shows the board logged out');
  }
  const outPage = await raw('/wallboard'); assert.ok(outPage.text.indexOf('XRT login') > 0, 'logged out sees the login page');
  const outApi = await raw('/api/wallboard'); assert.equal(outApi.status, 401); assert.ok(outApi.text.indexOf('processedToday') < 0);
  const badCookie = await raw('/api/wallboard', { Cookie: 'xrt_session=forged.value' }); assert.equal(badCookie.status, 401);

  for (const who of [['staff', srv.staffCookie], ['admin', srv.adminCookie]]) {
    const page = await raw('/wallboard', { Cookie: who[1] });
    assert.equal(page.status, 200, who[0] + ' page'); assert.ok(/text\/html/.test(page.type));
    assert.ok(page.text.indexOf('<h1>Team Wallboard</h1>') > 0 && page.text.indexOf('Daily &amp; Weekly Progress') > 0);
    assert.ok(page.text.indexOf('2 / 15') > 0 && page.text.indexOf(' / 100') > 0, who[0] + ' sees today and this week');
    const api = await raw('/api/wallboard', { Cookie: who[1] });
    assert.equal(api.status, 200, who[0] + ' api'); assert.ok(/application\/json/.test(api.type));
    const j = JSON.parse(api.text);
    assert.deepEqual(Object.keys(j), FIELDS);
    assert.deepEqual([j.today, j.processedToday, j.dailyTarget, j.weeklyTarget, j.perHourToday], [today, 2, 15, 100, 0.5]);
    [page.text, api.text].forEach(function (txt) { assert.ok(!PRIVATE.test(txt), 'no money words for ' + who[0]); assert.ok(!/reese|kendall|href=/i.test(txt)); });
  }
  // staff can still not open the full board
  assert.equal((await raw('/api/throughput', { Cookie: srv.staffCookie })).status, 403);
  // other verbs do nothing new
  assert.notEqual((await raw('/api/wallboard', { Cookie: srv.adminCookie, 'Content-Type': 'application/json' }, 'POST')).status, 200);
  // read only
  assert.deepEqual(snapshot(srv.dataDir), before, 'every file keeps its hash and mtime');
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'listings.json'), 'utf8'), '["keep me"]');
  assert.equal(srv.calls().length, callsBefore, 'no call to the fake eBay'); assert.equal(srv.blocked(), blockedBefore, 'no outbound call');
});
