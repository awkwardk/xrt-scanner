'use strict';
// Promoted report fix (Dec 16): one report task per funding model. Real server.js, fake eBay only (test/fake-ebay.js).
// Run: node --test test/promoted-report.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./listings2-server');

const MARKETING_TOKEN = { access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'https://api.ebay.com/oauth/api_scope/sell.marketing', seller_ops_scopes: true };
async function boot(control) {
  const s = await startServer({ control: control || {} });
  fs.writeFileSync(path.join(s.dataDir, 'ebay-tokens.json'), JSON.stringify(MARKETING_TOKEN));
  s.file = function () { try { return JSON.parse(fs.readFileSync(path.join(s.dataDir, 'promoted-report.json'), 'utf8')); } catch (e) { return null; } };
  s.write = function (o) { fs.writeFileSync(path.join(s.dataDir, 'promoted-report.json'), JSON.stringify(o)); };
  s.posts = function () { return s.calls().filter(function (c) { return c.method === 'POST' && c.path === '/sell/marketing/v1/ad_report_task'; }).map(function (c) { return JSON.parse(c.body); }); };
  s.page = async function () { const r = await fetch(s.base + '/promoted', { headers: { Cookie: s.adminCookie } }); return { status: r.status, html: await r.text() }; };
  s.refresh = function () { return s.kendall('POST', '/api/promoted/refresh', {}); };
  return s;
}
const text = function (html) { return html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' '); };

test('Refresh against an eBay that refuses two funding models: two single-model tasks, merged rows on the page', async () => {
  const s = await boot({});
  try {
    const r = await s.refresh();
    assert.equal(r.success, true, JSON.stringify(r));
    const posts = s.posts();
    assert.equal(posts.length, 2);
    posts.forEach(function (b) { assert.equal(b.fundingModels.length, 1); assert.ok(Date.parse(b.dateTo) < Date.now() - 4 * 60 * 1000); });
    assert.deepEqual(posts.map(function (b) { return b.fundingModels[0]; }), ['COST_PER_SALE', 'COST_PER_CLICK']);
    const saved = s.file();
    assert.equal(saved.pending, false);
    assert.equal(saved.tasks.CPS.status, 'done'); assert.equal(saved.tasks.CPC.status, 'done');
    assert.ok(saved.tasks.CPS.taskId && saved.tasks.CPC.taskId);
    assert.equal(saved.suggestions.length, 3);
    const pg = await s.page();
    assert.equal(pg.status, 200);
    const t = text(pg.html);
    assert.match(t, /Report from /); assert.match(t, /\(7 days\)/);
    assert.match(t, /Monitor[\s\S]*Ad fees \$3\.50 · sales \$70\.00/);
    assert.match(t, /Mouse/); assert.match(t, /Keyboard/);
    assert.ok(!/did not start a report/.test(t));
    assert.ok(/\[PROMOTED\] create CPS HTTP 202 task CPS-1/.test(s.log()) && /\[PROMOTED\] create CPC HTTP 202 task CPC-2/.test(s.log()));
    assert.ok(!/fake-access-token/.test(s.log()));
  } finally { s.stop(); }
});

test('gzipped report files from both tasks are unpacked', async () => {
  const s = await boot({ promoted: { gzip: true } });
  try {
    const r = await s.refresh();
    assert.equal(r.success, true);
    assert.equal(s.file().suggestions.length, 3);
  } finally { s.stop(); }
});

test('one task PENDING: the page says eBay is still preparing; a later page load finishes it without asking again', async () => {
  const s = await boot({ promoted: { status: { CPC: 'PENDING' } } });
  try {
    const r = await s.refresh();
    assert.equal(r.success, true); assert.equal(r.pending, true);
    let saved = s.file();
    assert.equal(saved.pending, true); assert.equal(saved.tasks.CPS.status, 'done'); assert.equal(saved.tasks.CPC.status, 'pending');
    let pg = await s.page();
    assert.match(text(pg.html), /eBay is still preparing the report/);
    assert.equal(s.posts().length, 2, 'the page poll created nothing');
    s.setControl({ promoted: { status: { CPC: 'SUCCESS' } } });
    pg = await s.page();
    assert.ok(!/still preparing/.test(text(pg.html)));
    assert.match(text(pg.html), /Keyboard/);
    saved = s.file();
    assert.equal(saved.pending, false); assert.equal(saved.suggestions.length, 3);
    assert.equal(s.posts().length, 2);
    // a Refresh now starts fresh tasks
    const r2 = await s.refresh();
    assert.equal(r2.success, true); assert.equal(s.posts().length, 4);
  } finally { s.stop(); }
});

test('Refresh while a fresh task is still pending does not create more tasks', async () => {
  const s = await boot({ promoted: { status: { CPS: 'PENDING', CPC: 'PENDING' } } });
  try {
    assert.equal((await s.refresh()).success, true);
    assert.equal((await s.refresh()).success, true);
    assert.equal((await s.refresh()).pending, true);
    assert.equal(s.posts().length, 2);
  } finally { s.stop(); }
});

test('two Refresh clicks at the same moment create one pair of tasks', async () => {
  const s = await boot({ promoted: { delay_ms: 400 } });
  try {
    const both = await Promise.all([s.refresh(), s.refresh()]);
    assert.equal(both[0].success, true); assert.equal(both[1].success, true);
    assert.equal(s.posts().length, 2);
    assert.equal(s.file().suggestions.length, 3);
  } finally { s.stop(); }
});

test('CPC refused with 403 / 35089: CPS rows show with a note about the missing CPC half, and the refusal is logged', async () => {
  const s = await boot({ promoted: { refuse: { CPC: { status: 403, errorId: 35089, message: 'You are currently not authorized to access the Promoted Listings Advanced program. Please contact support' } } } });
  try {
    const r = await s.refresh();
    assert.equal(r.success, true, JSON.stringify(r));
    assert.match(r.note, /Cost Per Click \(CPC\) half is missing/);
    const t = text((await s.page()).html);
    assert.match(t, /Cost Per Click \(CPC\) half is missing/); assert.match(t, /error 35089/); assert.match(t, /Monitor/); assert.match(t, /Mouse/);
    assert.ok(!/Keyboard/.test(t));
    assert.ok(s.log().indexOf('[PROMOTED] create CPC HTTP 403 error 35089 You are currently not authorized') >= 0);
    assert.ok(!/sell\.marketing/.test((await s.page()).html), '35089 is not a missing-permission case');
  } finally { s.stop(); }
});

test('both creates refused: Refresh says why in plain words with the HTTP status and error id; old rows stay', async () => {
  const s = await boot({ promoted: { refuse: { CPS: { status: 400, errorId: 35121, message: 'The fundingModel is invalid.' }, CPC: { status: 400, errorId: 35124, message: 'Multiple funding models are not supported.' } } } });
  try {
    s.write({ at: '2026-12-01T00:00:00.000Z', reportAt: '2026-12-01T00:00:00.000Z', dateFrom: '2026-11-24T00:00:00.000Z', dateTo: '2026-12-01T00:00:00.000Z', pending: false, taskId: '', suggestions: [{ itemId: '5', title: 'Old lamp', ad_fees: 1, attributed_sales: 4, text: 'Check the rate in Seller Hub.', apply: false }], note: '' });
    const r = await s.refresh();
    assert.equal(r.success, false);
    assert.match(r.error, /eBay refused the CPS report \(HTTP 400, error 35121\): The fundingModel is invalid\./);
    assert.match(r.error, /error 35124/);
    assert.notEqual(r.error, 'eBay did not start a report.');
    assert.ok(s.log().indexOf('[PROMOTED] create CPS HTTP 400 error 35121 The fundingModel is invalid.') >= 0);
    assert.ok(s.log().indexOf('[PROMOTED] create CPC HTTP 400 error 35124 Multiple funding models are not supported.') >= 0);
    const t = text((await s.page()).html);
    assert.match(t, /Old lamp/); assert.match(t, /eBay refused the CPS report/);
    assert.equal(s.file().reportAt, '2026-12-01T00:00:00.000Z');
  } finally { s.stop(); }
});

test('a missing sell.marketing permission still asks Kendall to reconnect', async () => {
  const s = await boot({ promoted: { refuse: { CPS: { status: 403, errorId: 1100, message: 'Insufficient permissions to fulfill the request.' } } } });
  try {
    fs.writeFileSync(path.join(s.dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'x', refresh_token: 'y', expires_at: Date.now() + 86400000, scope: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment' }));
    const r = await s.refresh();
    assert.equal(r.success, false);
    assert.match(r.error, /sell\.marketing/); assert.match(r.error, /\/ebay-auth\?return=%2Fpromoted/);
    assert.equal(s.posts().length, 1, 'stopped after the first refusal');
    assert.match((await s.page()).html, /Reconnect eBay/);
  } finally { s.stop(); }
});

test('old saved promoted-report.json files (single taskId, or none) still load and work', async () => {
  const s = await boot({});
  try {
    const legacyDone = { at: '2026-12-03T20:00:00.000Z', reportAt: '2026-12-03T20:00:00.000Z', dateFrom: '2026-11-26T20:00:00.000Z', dateTo: '2026-12-03T20:00:00.000Z', pending: false, previous: false, failed: false, numbersMissing: false, taskId: 'T-OLD', suggestions: [{ itemId: '9', title: 'Legacy row', ad_fees: 2, attributed_sales: 9, text: 'Check the rate in Seller Hub.', apply: false }], note: '' };
    s.write(legacyDone);
    let pg = await s.page();
    assert.equal(pg.status, 200); assert.match(text(pg.html), /Legacy row/);
    assert.equal(s.calls().length, 0, 'a finished old report is not polled');
    // an old report that is still pending: polled, finished, rows replaced by the merged ones
    s.write(Object.assign({}, legacyDone, { at: new Date().toISOString(), pending: true, taskId: 'CPS-OLD1' }));
    pg = await s.page();
    assert.equal(pg.status, 200);
    assert.equal(s.posts().length, 0);
    const saved = s.file();
    assert.equal(saved.pending, false); assert.ok(saved.suggestions.length >= 2);
    // an old pending report older than two hours is replaced on Refresh
    s.write(Object.assign({}, legacyDone, { at: new Date(Date.now() - 3 * 3600000).toISOString(), pending: true, taskId: 'CPS-OLD2' }));
    s.setControl({ promoted: { status: { CPS: 'PENDING', CPC: 'PENDING' } } });
    const r = await s.refresh();
    assert.equal(r.success, true); assert.equal(s.posts().length, 2);
    assert.ok(s.file().tasks.CPS.taskId && s.file().tasks.CPC.taskId);
    // an empty / missing file
    fs.rmSync(path.join(s.dataDir, 'promoted-report.json'));
    pg = await s.page();
    assert.equal(pg.status, 200); assert.match(text(pg.html), /No report yet/);
  } finally { s.stop(); }
});

test('a task older than two hours is replaced on Refresh, but only that half', async () => {
  const s = await boot({ promoted: { status: { CPS: 'PENDING', CPC: 'PENDING' } } });
  try {
    const old = new Date(Date.now() - 3 * 3600000).toISOString(), fresh = new Date(Date.now() - 10 * 60000).toISOString();
    s.write({ at: old, pending: true, taskId: 'CPS-OLD', tasks: { CPS: { taskId: 'CPS-OLD', status: 'pending', created: old }, CPC: { taskId: 'CPC-FRESH', status: 'pending', created: fresh } }, suggestions: [] });
    const r = await s.refresh();
    assert.equal(r.success, true);
    assert.equal(s.posts().length, 1); assert.equal(s.posts()[0].fundingModels[0], 'COST_PER_SALE');
    const saved = s.file();
    assert.equal(saved.tasks.CPC.taskId, 'CPC-FRESH'); assert.notEqual(saved.tasks.CPS.taskId, 'CPS-OLD');
  } finally { s.stop(); }
});

test('a report task eBay no longer knows (404) is not left pending forever', async () => {
  const s = await boot({ promoted: { task_http: { CPC: 404 } } });
  try {
    s.write({ at: new Date().toISOString(), pending: true, taskId: 'CPS-1', tasks: { CPS: { taskId: 'CPS-1', status: 'pending', created: new Date().toISOString() }, CPC: { taskId: 'CPC-1', status: 'pending', created: new Date().toISOString() } }, suggestions: [] });
    const t = text((await s.page()).html);
    assert.ok(!/still preparing/.test(t));
    assert.match(t, /HTTP 404/); assert.match(t, /Monitor/);
    assert.equal(s.file().pending, false);
  } finally { s.stop(); }
});

test('the promoted page needs a login and only ever calls the report endpoints (no ad or campaign changes)', async () => {
  const s = await boot({});
  try {
    const anon = await fetch(s.base + '/promoted');
    assert.ok(!/Promoted listings|Monitor/.test(await anon.text()), 'no report content without a login');
    assert.equal((await fetch(s.base + '/api/promoted/refresh', { method: 'POST' })).status, 401);
    await s.refresh();
    const marketingCalls = s.calls().filter(function (c) { return /\/sell\/marketing\//.test(c.path); });
    assert.ok(marketingCalls.length > 0);
    marketingCalls.forEach(function (c) {
      assert.ok(/\/ad_report/.test(c.path), 'only report paths: ' + c.path);
      assert.ok(c.method === 'GET' || c.method === 'POST', c.method);
      assert.ok(!/campaign|ad_group|bid|\bad\b/.test(c.path.replace('ad_report', '')), c.path);
    });
  } finally { s.stop(); }
});

test('a page poll and a Refresh at the same moment do not create extra tasks or lose the saved tasks', async () => {
  const s = await boot({ promoted: { status: { CPS: 'PENDING', CPC: 'PENDING' }, delay_ms: 400 } });
  try {
    const now = new Date().toISOString();
    s.write({ at: now, pending: true, taskId: 'CPS-1', tasks: { CPS: { taskId: 'CPS-1', status: 'pending', created: now }, CPC: { taskId: 'CPC-1', status: 'pending', created: now } }, suggestions: [] });
    const pageP = s.page();
    await new Promise(function (r) { setTimeout(r, 100); });
    const refreshP = s.refresh();
    const both = await Promise.all([pageP, refreshP]);
    assert.equal(both[0].status, 200); assert.equal(both[1].success, true); assert.equal(both[1].pending, true);
    assert.equal(s.posts().length, 0, 'fresh pending tasks are never replaced');
    const saved = s.file();
    assert.equal(saved.tasks.CPS.taskId, 'CPS-1'); assert.equal(saved.tasks.CPC.taskId, 'CPC-1'); assert.equal(saved.pending, true);
  } finally { s.stop(); }
});

// ---- CPC dimensions (Dec 16 evening): listing_id + ad_group_id + campaign_id for CPC, never ad_group_id for CPS ----
const CPC_AG = 'listing_id\tlisting_title\tad_group_id\tcampaign_id\tcpc_impressions\tcpc_clicks\tcpc_attributed_sales\tcpc_ad_fees_listingsite_currency\tcpc_ad_fees_payout_currency\tcpc_sale_amount_listingsite_currency\tcpc_sale_amount_payout_currency\n'
  + '1001\tMonitor\tag1\tc2\t100\t6\t1\t1.00\t1.00\t25.00\t25.00\n'
  + '1001\tMonitor\tag2\tc2\t60\t3\t0\t0.50\t0.50\t0.00\t0.00\n'
  + '1001\tMonitor\tag3\tc3\t40\t1\t0\t0.50\t0.50\t0.00\t0.00\n'
  + '1003\tKeyboard\tag9\tc2\t80\t4\t0\t1.25\t1.25\t0.00\t0.00\n';
const CPS_SPLIT = 'listing_id\tlisting_title\tcampaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n1001\tMonitor\tc1\t60\t3\t1.00\t1\t20.00\n1001\tMonitor\tc9\t40\t2\t0.50\t0\t0.00\n1002\tMouse\tc1\t50\t2\t0.50\t1\t10.00\n';

test('Refresh: the CPC task is created with listing_id, ad_group_id and campaign_id (no 35119); CPS has no ad_group_id (no 35123); page shows no refusal', async () => {
  const s = await boot({});
  try {
    const r = await s.refresh();
    assert.equal(r.success, true, JSON.stringify(r));
    const posts = s.posts();
    assert.equal(posts.length, 2);
    const cps = posts.find(function (b) { return b.fundingModels[0] === 'COST_PER_SALE'; });
    const cpc = posts.find(function (b) { return b.fundingModels[0] === 'COST_PER_CLICK'; });
    assert.deepEqual(cpc.dimensions, [{ dimensionKey: 'listing_id', annotationKeys: ['listing_title'] }, { dimensionKey: 'ad_group_id' }, { dimensionKey: 'campaign_id' }]);
    assert.deepEqual(cps.dimensions, [{ dimensionKey: 'listing_id', annotationKeys: ['listing_title'] }, { dimensionKey: 'campaign_id' }]);
    assert.ok(cpc.metricKeys.every(function (m) { return m.indexOf('cpc_') === 0; })); assert.ok(cps.metricKeys.every(function (m) { return m.indexOf('cpc_') !== 0; }));
    const saved = s.file();
    assert.equal(saved.tasks.CPC.status, 'done'); assert.equal(saved.tasks.CPS.status, 'done');
    const t = text((await s.page()).html);
    assert.ok(!/refused|35119|35123|did not start|half is missing|still preparing/.test(t), t);
    assert.ok(!/35119|35123/.test(s.log()));
  } finally { s.stop(); }
});

test('CPC file with one listing in three ad groups and two campaigns: one row, summed; CPS split across campaigns added once; CPC-only listing kept; gzip too', async () => {
  for (const gzip of [false, true]) {
    const s = await boot({ promoted: { gzip: gzip, reports: { CPS: CPS_SPLIT, CPC: CPC_AG } } });
    try {
      const r = await s.refresh();
      assert.equal(r.success, true, JSON.stringify(r));
      const rows = s.file().suggestions;
      assert.equal(rows.length, 3);
      assert.equal(rows.filter(function (x) { return x.itemId === '1001'; }).length, 1);
      const m = rows.find(function (x) { return x.itemId === '1001'; });
      assert.equal(m.title, 'Monitor');
      assert.equal(m.ad_fees, 3.5);              // CPC 2.00 (listing-site only, payout not added) + CPS 1.50
      assert.equal(m.attributed_sales, 45);      // CPC 25 + CPS 20
      assert.equal(m.clicks, 15); assert.equal(m.impressions, 300);
      assert.equal(rows.find(function (x) { return x.itemId === '1002'; }).ad_fees, 0.5);
      assert.equal(rows.find(function (x) { return x.itemId === '1003'; }).ad_fees, 1.25);
      const t = text((await s.page()).html);
      assert.match(t, /Monitor[\s\S]*Ad fees \$3\.50 · sales \$45\.00/);
      assert.equal((t.match(/Monitor/g) || []).length, 1);
    } finally { s.stop(); }
  }
});

test('a CPC task pending from before: polled, finished and rolled up with no new task; a CPC half refused with 35119 is asked for again with the new dimensions', async () => {
  const s = await boot({ promoted: { status: { CPS: 'PENDING' }, reports: { CPS: CPS_SPLIT, CPC: CPC_AG } } });
  try {
    await s.refresh();
    assert.equal(s.file().tasks.CPC.status, 'done'); assert.equal(s.file().tasks.CPS.status, 'pending');
    assert.equal(s.posts().length, 2);
    s.setControl({ promoted: { status: { CPS: 'SUCCESS' }, reports: { CPS: CPS_SPLIT, CPC: CPC_AG } } });
    await s.page();                      // the page poll finishes it
    let rows = s.file().suggestions;
    assert.equal(s.posts().length, 2, 'the page poll created nothing');
    assert.equal(rows.length, 3); assert.equal(rows.find(function (x) { return x.itemId === '1001'; }).ad_fees, 3.5);
    // an older saved file: CPC refused with 35119, CPS still pending
    const now = new Date().toISOString();
    s.write({ at: now, pending: true, taskId: 'CPS-9', tasks: { CPS: { taskId: 'CPS-9', status: 'pending', created: now }, CPC: { status: 'refused', created: now, note: 'eBay refused the CPC report (HTTP 400, error 35119): The minimum set of dimensionKey is not provided.' } }, suggestions: [] });
    const r = await s.refresh();
    assert.equal(r.success, true, JSON.stringify(r));
    const posts = s.posts();
    assert.equal(posts.length, 3); assert.equal(posts[2].fundingModels[0], 'COST_PER_CLICK'); assert.equal(posts[2].dimensions.length, 3);
    const saved = s.file();
    assert.equal(saved.tasks.CPC.status, 'done'); assert.ok(!/35119/.test(saved.note || ''));
    rows = saved.suggestions;
    assert.equal(rows.find(function (x) { return x.itemId === '1001'; }).ad_fees, 3.5, 'summed once, not twice');
  } finally { s.stop(); }
});
