'use strict';
// The throughput board in a phone-sized browser: every section, the sold-history note, empty data, staff and logged-out, no console errors.
// Seeded by playwright.throughput.config.js (relative dates, so it holds on any day). The tests that change files put them back.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const DATA = process.env.XRT_TP_DATA_DIR;
const PORT = process.env.XRT_TP_PORT || '4201';
const SOLD = path.join(DATA, 'sold-history.json');
const FX = require('../throughput-fixtures');
const profit = require('../../xrt-profit');
const PG = require('../../xrt-throughput-page');
const crypto = require('crypto');

async function open(browser, pin, url) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT });
  if (pin) expect((await ctx.request.post('/api/login', { data: { pin: pin } })).ok()).toBeTruthy();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  const resp = await page.goto(url);
  return { ctx: ctx, page: page, resp: resp, errors: function () { return errors.slice(); } };
}
const rowsOf = function (page, heading) { return page.locator('.card', { has: page.locator('h3', { hasText: heading }) }).locator('tr'); };

test('admin: every section shows its numbers on a phone, no console errors, no sideways scrolling of the page', async ({ browser }) => {
  const s = await open(browser, '1111', '/throughput');
  const page = s.page;
  await expect(page.locator('h1')).toHaveText('Throughput');
  await expect(page.locator('#view h3')).toHaveCount(11);          // plan, report, quota, charts, daily, weekly, funnel, stuck, held, Reese, trends
  await expect(rowsOf(page, 'Daily, last 14 days')).toHaveCount(15);          // header + 14 days
  await expect(rowsOf(page, 'Weekly, last 8 weeks')).toHaveCount(9);        // header + 8 weeks
  await expect(page.locator('#view')).toContainText('Listed this week vs quota');
  await expect(page.locator('#view')).toContainText('Weekly target (14.3 a day)'); await expect(page.locator('#view')).not.toContainText('Backlog quota');
  await expect(page.locator('#view')).toContainText('Funnel now');
  await expect(rowsOf(page, 'Funnel now')).toHaveCount(9);          // header + 8 stages (one is the scheduled sub-count)
  await expect(page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  await expect(page.locator('#view')).toContainText('Held: Kendall to set price (1)');
  await expect(rowsOf(page, 'Held: Kendall')).toHaveCount(2);
  await expect(page.locator('#view')).toContainText('counts are everyone');
  await expect(page.locator('#view')).toContainText('The app does not record who processed or listed an item');
  await expect(page.locator('#view')).toContainText('everyone working, not Reese alone');
  expect(await page.locator('#view').innerText()).not.toContain('smallest fix');
  await expect(page.locator('#view')).toContainText('Trends');
  await expect(page.locator('#soldNote')).toHaveCount(0);
  // today's row is first in the daily table and shows 2 processed
  const first = rowsOf(page, 'Daily, last 14 days').nth(1).locator('td');
  await expect(first.nth(1)).toHaveText('2');
  // nav has the admin-only link
  await expect(page.locator('a[href="/throughput"]').first()).toBeVisible();
  // the page itself does not scroll sideways (tables scroll inside their own box)
  const over = await page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; });
  expect(over).toBeLessThanOrEqual(1);
  // no buyer data on the page
  expect(await page.locator('body').innerText()).not.toMatch(/buyer|Buyer Secret/i);
  expect(s.errors()).toEqual([]);
  await s.ctx.close();
});

test('sold history not complete: the note shows and the sold cells are blank, not low numbers', async ({ browser }) => {
  const saved = fs.readFileSync(SOLD, 'utf8');
  try {
    const j = JSON.parse(saved); j.backfill = { status: 'running' }; fs.writeFileSync(SOLD, JSON.stringify(j));
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#soldNote')).toContainText('Sold history not complete');
    const first = s.page.locator('.card', { has: s.page.locator('h3', { hasText: 'Daily, last 14 days' }) }).locator('tr').nth(1).locator('td');
    await expect(first.nth(3)).toHaveText('\u2014');
    await expect(first.nth(4)).toHaveText('\u2014');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally { fs.writeFileSync(SOLD, saved); }
});
test('empty data shows zeros and empty notes, not an error', async ({ browser }) => {
  const items = path.join(DATA, 'items'), parked = path.join(DATA, 'items-parked'), saved = fs.readFileSync(SOLD, 'utf8');
  fs.renameSync(items, parked);
  try {
    fs.unlinkSync(SOLD);
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#view h3')).toHaveCount(11);
    await expect(s.page.locator('#view')).toContainText('Nothing is waiting.');
    await expect(s.page.locator('#view')).toContainText('Nothing is waiting for a price.');
    await expect(s.page.locator('#soldNote')).toContainText('Sold history not complete');
    await expect(s.page.locator('#view')).not.toContainText('Could not load');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally { fs.renameSync(parked, items); fs.writeFileSync(SOLD, saved); }
});

test('staff are refused on both routes and a logged-out visitor gets the login page', async ({ browser }) => {
  const staff = await open(browser, '2222', '/throughput');
  expect(staff.resp.status()).toBe(403);
  await expect(staff.page.locator('body')).not.toContainText('Daily, last 14 days');
  expect((await staff.ctx.request.get('/api/throughput')).status()).toBe(403);
  await staff.ctx.close();
  const out = await open(browser, null, '/throughput');
  await expect(out.page.locator('body')).toContainText('Enter the PIN');
  await expect(out.page.locator('body')).not.toContainText('Daily, last 14 days');
  expect((await out.ctx.request.get('/api/throughput')).status()).toBe(401);
  await out.ctx.close();
});

test('a scheduled listing shows "(scheduled for ...)" in the stuck list, is not counted as listed, and the page sees the change at once (cache)', async ({ browser }) => {
  const today = profit.pacificYmd(new Date().toISOString());
  const s0 = await open(browser, '1111', '/throughput');
  await expect(s0.page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  const listedBefore = await rowsOf(s0.page, 'Funnel now').filter({ hasText: /^Listed/ }).locator('td').nth(1).innerText();
  const quotaBefore = await s0.page.locator('.card', { has: s0.page.locator('h3', { hasText: 'Listed this week vs quota' }) }).locator('p.note').first().innerText();
  await s0.ctx.close();
  FX.seedScheduled(DATA, { today: today });
  try {
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#view')).toContainText('Stuck: processed, not listed (7)');
    await expect(s.page.locator('.sched')).toHaveCount(1);
    await expect(s.page.locator('.sched')).toContainText('(scheduled for ' + FX.ymdAdd(today, 3) + ')');
    const row = s.page.locator('tr', { has: s.page.locator('.sched') });
    await expect(row.locator('td').nth(0)).toHaveText('3191');
    await expect(rowsOf(s.page, 'Funnel now').filter({ hasText: /scheduled for later/ }).locator('td').nth(1)).toHaveText('1');
    expect(s.errors()).toEqual([]);
    await s.ctx.close();
  } finally {
    ['3191', '3192'].forEach(function (k) { fs.rmSync(path.join(DATA, 'items', k), { recursive: true, force: true }); });
  }
  const s2 = await open(browser, '1111', '/throughput');
  await expect(s2.page.locator('#view')).toContainText('Stuck: processed, not listed (6)');
  await expect(s2.page.locator('.sched')).toHaveCount(0);
  expect(await rowsOf(s2.page, 'Funnel now').filter({ hasText: /^Listed/ }).locator('td').nth(1).innerText()).toBe(listedBefore);
  expect(await s2.page.locator('.card', { has: s2.page.locator('h3', { hasText: 'Listed this week vs quota' }) }).locator('p.note').first().innerText()).toBe(quotaBefore);
  await s2.ctx.close();
});

test('sales with no sale date: the small note shows only when there are some', async ({ browser }) => {
  const saved = fs.readFileSync(SOLD, 'utf8');
  try {
    const s0 = await open(browser, '1111', '/throughput'); await expect(s0.page.locator('#view h3').first()).toBeVisible(); await expect(s0.page.locator('#soldUndated')).toHaveCount(0); await s0.ctx.close();
    const j = JSON.parse(saved); j.sales.NODATE = { key: 'NODATE', sku: 'A', qty: 2 }; j.sales.NODATE2 = { key: 'NODATE2', sku: 'A', qty: 1, sold_at: 'whenever' }; fs.writeFileSync(SOLD, JSON.stringify(j));
    const s = await open(browser, '1111', '/throughput');
    await expect(s.page.locator('#soldUndated')).toHaveText('2 sales have no sale date and are not in the daily or weekly counts.');
    expect(s.errors()).toEqual([]); await s.ctx.close();
  } finally { fs.writeFileSync(SOLD, saved); }
});

test('phone layout: dates stay on one line, the page does not scroll sideways, wide tables scroll inside their own box (390 px)', async ({ browser }) => {
  const s = await open(browser, '1111', '/throughput');
  await expect(s.page.locator('#view h3').first()).toBeVisible();
  // every date cell in the Day and Week columns is one line and not clipped
  const info = await s.page.evaluate(function () {
    const out = [];
    document.querySelectorAll('.card').forEach(function (card) {
      const h = card.querySelector('h3').textContent;
      if (!/^(Daily, last|Weekly|Reese)/.test(h)) return;
      card.querySelectorAll('tr').forEach(function (tr, i) {
        if (!i) return; const td = tr.querySelector('td'); const lh = parseFloat(getComputedStyle(td).lineHeight) || 18;
        out.push({ h: h.slice(0, 6), text: td.textContent, white: getComputedStyle(td.querySelector('.nw') || td).whiteSpace, lines: Math.round(td.querySelector('.nw') ? td.querySelector('.nw').getBoundingClientRect().height / lh : td.getBoundingClientRect().height / (lh + 16)) });
      });
    });
    return out;
  });
  expect(info.length).toBeGreaterThan(30);
  info.forEach(function (x) { expect(x.white, x.h + ' ' + x.text).toBe('nowrap'); expect(x.lines, x.h + ' ' + x.text).toBeLessThanOrEqual(1); });
  expect(await s.page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; })).toBeLessThanOrEqual(1);
  // the Trends table: all five columns present, readable, inside its own box
  const trends = s.page.locator('.card', { has: s.page.locator('h3', { hasText: 'Trends' }) });
  await expect(trends.locator('tr').first().locator('th')).toHaveCount(5);
  await expect(trends.locator('tr')).toHaveCount(4);
  await expect(trends).toContainText('Last week, whole');
  const box = await trends.locator('.wrap').evaluate(function (w) { return { sw: w.scrollWidth, cw: w.clientWidth }; });
  expect(box.sw).toBeLessThanOrEqual(box.cw + 1);                      // the trends table fits a phone without even needing its own scroll
  await s.ctx.close();
});


// ───────────────────────── extras round ─────────────────────────
const TODAY = profit.pacificYmd(new Date().toISOString());
const off = function (n) { return FX.ymdAdd(TODAY, n); };
function snap() {
  const out = {};
  (function walk(p) { fs.readdirSync(p, { withFileTypes: true }).forEach(function (e) { const f = path.join(p, e.name); if (e.isDirectory()) return walk(f); if (/outbound-blocked\.log$|fake-ebay-calls\.jsonl$/.test(f)) return; const st = fs.statSync(f); out[path.relative(DATA, f)] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') + ':' + st.mtimeMs; }); })(DATA);
  return out;
}
async function api(ctx) { return (await ctx.request.get('/api/throughput')).json(); }
async function openWith(browser, opts) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, hasTouch: true, baseURL: 'http://127.0.0.1:' + PORT }, opts || {}));
  expect((await ctx.request.post('/api/login', { data: { pin: '1111' } })).ok()).toBeTruthy();
  const page = await ctx.newPage(); const errors = [], requests = [];
  page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
  page.on('request', function (r) { requests.push(r.method() + ' ' + r.url()); });
  return { ctx: ctx, page: page, errors: errors, requests: requests };
}

test('bottleneck sentence sits at the top, matches the data, and its link jumps to the list', async ({ browser }) => {
  const s = await openWith(browser); const j = await api(s.ctx);
  await s.page.goto('/throughput');
  const call = s.page.locator('#view').locator('> *').first();
  await expect(call).toHaveAttribute('id', 'bottleneck');
  await expect(s.page.locator('#bottleneck .calltext')).toHaveText(j.bottleneck.text);
  await s.page.locator('#bottleneck summary').click(); await expect(s.page.locator('#bottleneck details')).toContainText('Rules, first match wins');
  await s.page.locator('#bottleneck a').click();
  await expect(s.page).toHaveURL(new RegExp('#' + j.bottleneck.anchor + '$')); await expect(s.page.locator('#' + j.bottleneck.anchor)).toBeInViewport();
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test('session planner: hours in, suggestion out, remembered in this browser only, and nothing is ever sent to the server', async ({ browser }) => {
  const before = snap();
  const s = await openWith(browser); const j = await api(s.ctx); const P = j.planner;
  await s.page.goto('/throughput');
  const out = s.page.locator('#planOut');
  await expect(out).toContainText('Pick the hours you plan to work today.');
  await s.page.locator('#plannedHours').fill('4');
  const want = PG.planSuggestion(P, 4); expect(want.process).toBe(2);                         // 0.4 items an hour (4 items over 10 hours) x 4 hours = 1.6, rounded
  for (const line of want.lines) await expect(out).toContainText(line);
  await expect(out).toContainText('Process about 2 items'); await expect(out).toContainText('List about ' + Math.ceil(P.need70PerDay));
  await s.page.getByRole('button', { name: '6 h' }).click(); await expect(s.page.locator('#plannedHours')).toHaveValue('6'); await expect(out).toContainText('Process about 2 items');   // 2.4 -> 2
  await s.page.getByRole('button', { name: '8 h' }).click(); await expect(out).toContainText('Process about 3 items');
  // waiting counts, the four groups in order, and top SKUs with days waiting
  const card = s.page.locator('#sec-planner');
  await expect(card.locator('.grphead')).toHaveText(['1. Oldest stuck first (6)', '2. Kendall to set price (1)', '3. Ready to list (1)', '4. Ready for Kendall (1)']);
  await expect(card).toContainText('3183'); await expect(card).toContainText('Needs attention');
  // remembered for today in this browser: localStorage, not the server
  expect(await s.page.evaluate(function () { return JSON.parse(localStorage.getItem('xrt.throughput.plannedHours')); })).toEqual({ date: j.today, hours: 8 });
  await s.page.reload(); await expect(s.page.locator('#plannedHours')).toHaveValue('8'); await expect(s.page.locator('#planOut')).toContainText('Process about 3 items');
  await s.page.getByRole('button', { name: 'Clear' }).click(); await expect(s.page.locator('#planOut')).toContainText('Pick the hours');
  expect(await s.page.evaluate(function () { return localStorage.getItem('xrt.throughput.plannedHours'); })).toBeNull();
  // or from the link
  await s.page.goto('/throughput?hours=2'); await expect(s.page.locator('#plannedHours')).toHaveValue('2'); await expect(s.page.locator('#planOut')).toContainText('Process about 1 items');
  // the only things this page ever asked for were GETs of itself and its numbers
  expect(s.requests.filter(function (r) { return !/^GET http:\/\/127\.0\.0\.1:\d+\/(throughput(\?hours=2)?|api\/throughput)$/.test(r); })).toEqual([]);
  expect(s.errors).toEqual([]); await s.ctx.close();
  expect(snap()).toEqual(before);
});

test('no hours entered yet: the planner says so and uses the daily target instead of guessing', async ({ browser }) => {
  const hoursFile = path.join(DATA, 'reese-hours.json'), saved = fs.readFileSync(hoursFile, 'utf8');
  try {
    fs.unlinkSync(hoursFile);
    const s = await openWith(browser); await s.page.goto('/throughput');
    await expect(s.page.locator('#sec-planner')).toContainText('No hours entered in the last 14 days');
    await s.page.locator('#plannedHours').fill('5');
    await expect(s.page.locator('#planOut')).toContainText('no items-per-hour yet and no estimate'); await expect(s.page.locator('#planOut')).toContainText('list 14.3 today');
    await expect(s.page.locator('#planOut')).not.toContainText('Process about');
    expect(s.errors).toEqual([]); await s.ctx.close();
  } finally { fs.writeFileSync(hoursFile, saved); }
});

test('daily report: yesterday by default, a day picker, the numbers, the 7-day comparison, Copy report puts the text on the clipboard, and the 7-day view', async ({ browser }) => {
  const s = await openWith(browser, { permissions: ['clipboard-read', 'clipboard-write'] }); const j = await api(s.ctx);
  await s.page.goto('/throughput');
  await expect(s.page.locator('#reportDay')).toHaveValue(off(-1));
  const body = s.page.locator('#reportBody'); const cellOf = function (label) { return body.locator('tr', { hasText: label }).locator('td').nth(1); };
  await expect(cellOf('Processed (everyone)')).toHaveText('2'); await expect(cellOf('Listed')).toHaveText('1'); await expect(cellOf('Sold (units)')).toHaveText('4'); await expect(cellOf('Sold (lines)')).toHaveText('3');
  await expect(cellOf('Hours')).toHaveText('6'); await expect(cellOf('Items per hour')).toHaveText('0.33'); await expect(cellOf('Still waiting from that day')).toHaveText('1');
  await expect(body).toContainText('Listed vs target (14.3 a day)'); await expect(cellOf('Listed vs target')).toHaveText('-13.3');
  const rep = j.reports.filter(function (r) { return r.date === off(-1); })[0];
  await expect(cellOf('Processed vs 7-day average')).toHaveText((rep.processed - rep.avg7Processed > 0 ? '+' : '') + (Math.round((rep.processed - rep.avg7Processed) * 10) / 10));
  await expect(s.page.locator('#reportText')).toHaveText(rep.text);
  await s.page.locator('#copyReport').click(); await expect(s.page.locator('#copyMsg')).toHaveText('Copied.');
  expect(await s.page.evaluate(function () { return navigator.clipboard.readText(); })).toBe(rep.text);
  expect(rep.text).toContain('Still waiting from that day: 1');
  // another day, and a day with no hours
  await s.page.locator('#reportDay').fill(off(-3)); await expect(body).toContainText(off(-3)); await expect(cellOf('Hours')).toHaveText('\u2014');
  await s.page.locator('#reportDay').fill(off(-30)); await expect(body).toContainText('Pick a day from');
  // the week view
  const week = s.page.locator('#sec-report .wrap').last(); await expect(week.locator('tr').first().locator('th')).toHaveCount(8); await expect(week.locator('tr')).toHaveCount(6);
  expect(s.errors).toEqual([]); expect(s.requests.every(function (r) { return r.startsWith('GET '); })).toBe(true); await s.ctx.close();
});

test('charts: 14 days and 8 weeks as inline SVG, values on tap, the 10-a-day line, the numbers equal the tables, and a blank sold chart when the history is not complete', async ({ browser }) => {
  const s = await openWith(browser); const j = await api(s.ctx); await s.page.goto('/throughput');
  const charts = s.page.locator('#sec-charts');
  await expect(charts.locator('svg')).toHaveCount(3); await expect(charts.locator('svg').first().locator('rect.bar')).toHaveCount(14);
  await expect(charts.locator('svg').nth(1).locator('line.target')).toHaveCount(1); await expect(charts.locator('svg').nth(1)).toContainText('target 14.3');
  const vals = await charts.locator('svg').nth(1).locator('rect.bar').evaluateAll(function (els) { return els.map(function (e) { return +e.getAttribute('data-v'); }); });
  expect(vals).toEqual(j.daily.map(function (r) { return r.listed; }));
  // the same numbers are in the text table
  const rows = await s.page.locator('#sec-daily tr').evaluateAll(function (trs) { return trs.slice(1).map(function (tr) { return +tr.children[2].textContent; }); });
  expect(rows.slice().reverse()).toEqual(vals);
  // tap a column: its number shows
  await charts.locator('svg').nth(1).locator('rect.tap').nth(12).click({ force: true });
  await expect(charts.locator('.readout').nth(1)).toHaveText(j.daily[12].date + ': ' + j.daily[12].listed);
  // weeks
  await charts.getByRole('button', { name: 'Last 8 weeks' }).click(); await expect(charts.locator('svg').first().locator('rect.bar')).toHaveCount(8); await expect(charts.locator('line.target')).toHaveCount(0);
  const wk = await charts.locator('svg').first().locator('rect.bar').evaluateAll(function (els) { return els.map(function (e) { return +e.getAttribute('data-v'); }); });
  expect(wk).toEqual(j.weekly.map(function (r) { return r.processed; }));
  expect(await s.page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; })).toBeLessThanOrEqual(1);
  expect(s.errors).toEqual([]); await s.ctx.close();
  // sold history not complete: the sold chart is blank and says so
  const saved = fs.readFileSync(SOLD, 'utf8');
  try {
    const x = JSON.parse(saved); x.backfill = { status: 'running' }; fs.writeFileSync(SOLD, JSON.stringify(x));
    const s2 = await openWith(browser); await s2.page.goto('/throughput');
    await expect(s2.page.locator('#sec-charts')).toContainText('Sold history not complete, so this chart is blank.'); await expect(s2.page.locator('#sec-charts svg')).toHaveCount(2);
    await expect(s2.page.locator('#reportBody tr', { hasText: 'Sold (units)' }).locator('td').nth(1)).toHaveText('\u2014'); await expect(s2.page.locator('#reportText')).toContainText('Sold: sold history not complete');
    expect(s2.errors).toEqual([]); await s2.ctx.close();
  } finally { fs.writeFileSync(SOLD, saved); }
});

test('pace to target, age buckets, median days to list and backlog change show the numbers from the data', async ({ browser }) => {
  const s = await openWith(browser); const j = await api(s.ctx); await s.page.goto('/throughput');
  const q = s.page.locator('#sec-quota'); const p = j.projection;
  await expect(q).toContainText('Pace to target'); await expect(q.locator('tr', { hasText: 'Days left (today included)' }).locator('td').nth(1)).toHaveText(String(p.daysLeft));
  await expect(q.locator('tr', { hasText: 'Pace a day so far' }).locator('td').nth(1)).toHaveText(p.pace == null ? 'no full day yet' : String(p.pace));
  await expect(q.locator('tr', { hasText: 'Projected by Sunday' }).locator('td').nth(1)).toHaveText(String(Math.round(p.projectedEnd)));
  await expect(q.locator('tr', { hasText: 'For 100' }).locator('.badge')).toHaveText(p.steady.status); await expect(q.locator('tr', { hasText: 'For 70' })).toHaveCount(0);
  await expect(q.locator('tr', { hasText: 'For 100' }).locator('td').nth(2)).toHaveText(String(p.steady.perDayNeeded));
  const st = s.page.locator('#sec-stuck'); await expect(st.locator('tr', { hasText: '15+ days' })).toBeVisible();
  const buckets = await st.locator('table').first().evaluate(function (t) { return Array.from(t.querySelectorAll('tr')).slice(1).map(function (r) { return +r.children[1].textContent; }); });
  expect(buckets).toEqual(j.ageBuckets.map(function (b) { return b.count; })); expect(buckets.reduce(function (a, b) { return a + b; }, 0)).toBe(j.stuck.count);
  await expect(s.page.locator('#sec-funnel')).toContainText('Median days from processed to listed: 1 (3 items listed in the last 30 days).');
  const wk = s.page.locator('#sec-weekly'); await expect(wk.locator('tr').first()).toContainText('Backlog change');
  const bl = await wk.locator('tr').evaluateAll(function (trs) { return trs.slice(1).map(function (tr) { return tr.children[3].textContent; }); });
  expect(bl).toEqual(j.weekly.slice().reverse().map(function (w) { return (w.backlogChange > 0 ? '+' : '') + w.backlogChange; }));
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test('CSV downloads are built in the browser from the same numbers, and hold nothing but those columns', async ({ browser }) => {
  const s = await openWith(browser, { acceptDownloads: true }); const j = await api(s.ctx); await s.page.goto('/throughput');
  const before = s.requests.length;
  const read = async function (card) { const [dl] = await Promise.all([s.page.waitForEvent('download'), s.page.locator(card + ' a.csv').click()]); const f = await dl.path(); return { name: dl.suggestedFilename(), text: fs.readFileSync(f, 'utf8') }; };
  const d = await read('#sec-daily'); expect(d.name).toBe('throughput-daily.csv');
  const dl = d.text.trim().split('\n'); expect(dl[0]).toBe('Day,Processed,Listed,Sold units,Sold lines'); expect(dl.length).toBe(15);
  expect(dl[14]).toBe([j.daily[13].date, j.daily[13].processed, j.daily[13].listed, j.daily[13].soldUnits, j.daily[13].soldLines].join(','));
  const w = await read('#sec-weekly'); expect(w.name).toBe('throughput-weekly.csv'); const wl = w.text.trim().split('\n'); expect(wl[0]).toBe('Week of,Processed,Listed,Backlog change,Sold units,Sold lines'); expect(wl.length).toBe(9);
  expect(d.text + w.text).not.toMatch(/buyer|username|name|address|@/i);
  expect(s.requests.slice(before).filter(function (r) { return !r.startsWith('GET blob:'); })).toEqual([]);          // building a file asks the server for nothing
  await s.ctx.close();
});

test('print view hides the menus and buttons; desktop width has no sideways scroll and no console errors', async ({ browser }) => {
  const s = await openWith(browser, { viewport: { width: 1280, height: 900 }, hasTouch: false }); await s.page.goto('/throughput'); await expect(s.page.locator('#view h3').first()).toBeVisible();
  expect(await s.page.evaluate(function () { return document.documentElement.scrollWidth - window.innerWidth; })).toBeLessThanOrEqual(1);
  await expect(s.page.locator('.nav')).toBeVisible(); await expect(s.page.locator('#sec-charts svg').first()).toBeVisible();
  await s.page.emulateMedia({ media: 'print' });
  await expect(s.page.locator('.nav')).toBeHidden(); await expect(s.page.locator('#copyReport')).toBeHidden(); await expect(s.page.locator('a.csv').first()).toBeHidden(); await expect(s.page.locator('#plannedHours')).toBeHidden();
  await expect(s.page.locator('#bottleneck .calltext')).toBeVisible(); await expect(s.page.locator('#sec-daily table')).toBeVisible();
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test('the whole page and every new view change no file in the data folder', async ({ browser }) => {
  const before = snap(); const s = await openWith(browser, { permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  await s.page.goto('/throughput'); await s.page.locator('#plannedHours').fill('3'); await s.page.locator('#copyReport').click(); await s.page.locator('#reportDay').fill(off(-2));
  await s.page.locator('#sec-charts').getByRole('button', { name: 'Last 8 weeks' }).click(); await Promise.all([s.page.waitForEvent('download'), s.page.locator('#sec-daily a.csv').click()]);
  await api(s.ctx); await s.ctx.close(); expect(snap()).toEqual(before);
});
