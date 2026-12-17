'use strict';
// XRT throughput board: how many items were processed, listed and sold each day and week. READ ONLY.
//
// Reads files that are already on disk and nothing else:
//   items/<sku>/listing.json   (fs.readFileSync only; never loadListings() or rebuildListings(), which rewrite listings.json)
//   sold-history.json          (sales already drop cancelled and refunded orders)
//   reese-hours.json           (hours Kendall typed on the Profit checks page)
// No eBay call, no orders sync, no write of any kind. Days and weeks are Pacific (America/Los_Angeles); a week starts Monday.
// The page and the JSON are admin only (xrt-access.js isAdminOnly). No buyer data is read into the output.

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var profit = require('./xrt-profit');
var listings2 = require('./xrt-listings2');
var packageRevise = require('./xrt-package-revise');

// Constants only, no settings. 70 is 10 a day for a 7 day week (profit.LIST_TARGET); 100 is the backlog quota.
var WEEK_QUOTA_BACKLOG = 100;
var DAILY_TARGET = profit.LIST_TARGET;
var WEEK_QUOTA_STEADY = DAILY_TARGET * 7;
var DAYS_SHOWN = 14;
var WEEKS_SHOWN = 8;
var STUCK_CAP = 200;                  // rows sent per stuck list; the true count is always sent too
var SOLD_NOT_COMPLETE = 'sold history not complete';

// ───────────────────────── Pacific days and weeks ─────────────────────────

function pad2(n) { return String(n).padStart(2, '0'); }
// Same arithmetic as ymdAdd in xrt-profit.js (that one is not exported, and this change may not edit xrt-profit.js).
function ymdAdd(ymd, days) {
  var y = +ymd.slice(0, 4), m = +ymd.slice(5, 7), d = +ymd.slice(8, 10);
  var next = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return next.getUTCFullYear() + '-' + pad2(next.getUTCMonth() + 1) + '-' + pad2(next.getUTCDate());
}
function ymdDiff(a, b) { // whole days from a to b
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
}
function weekStart(ymd) { // the Monday on or before this day
  var dow = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10))).getUTCDay(); // 0 = Sunday
  return ymdAdd(ymd, -((dow + 6) % 7));
}
// The Pacific calendar day of a saved time. A bare YYYY-MM-DD is that Pacific day itself (profit.pacificYmd would read it as UTC
// midnight, which is the evening before in Pacific). profit.pacificYmd is not changed. '' for anything that is not a real time.
function pacificYmd(iso) {
  var t = String(iso == null ? '' : iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return ymdAdd(t, 0) === t ? t : '';
  return profit.pacificYmd(t);
}

// ───────────────────────── reading (read only) ─────────────────────────

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
function readRecords(dataDir) {
  var out = [];
  var dir = path.join(dataDir, 'items');
  var names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.forEach(function (f) {
    var lp = path.join(dir, f, 'listing.json');
    var r = readJson(lp);
    if (r && typeof r === 'object') { if (r.sku == null || r.sku === '') r.sku = f; out.push(r); }
  });
  return out;
}
function isHidden(r) { return !!(r.hidden_from_page || r.listing_hidden || (r.listing && r.listing.hidden_from_page)); }
function protectedRecord(r, isProtected) {
  var l = r.listing || {};
  return [r.sku, l.custom_sku, l.sku].some(function (n) { return n != null && n !== '' && isProtected(String(n)); });
}
// The first saved time that is a real date. A present but unreadable value falls through to the next one.
function firstValid(list) {
  for (var i = 0; i < list.length; i++) { if (list[i] != null && list[i] !== '' && pacificYmd(list[i])) return list[i]; }
  return '';
}
function processedAtOf(r) {
  var m = r.meta || {};
  return firstValid([m.processedAt, m.timestamp, r.generatedAt]);
}
// Is this record a live listing, and since when?
//   not on eBay at all                       -> not listed
//   ebay_offer_status 'SCHEDULED', time ahead -> not listed yet (scheduled)
//   'SCHEDULED', time passed                  -> live, on the day of ebay_scheduled_time. The app never rewrites the status or listed_at
//                                                 when eBay starts the listing: it saves listed_at = the moment of SCHEDULING, so the
//                                                 scheduled time is the best saved time for the real go-live day.
//   anything else with an item number         -> live, on listed_at, else published_at (the first that is a real date)
function listingState(r, now) {
  if (!r.ebay_item_id) return { live: false, scheduled: false, at: '', scheduledFor: '' };
  if (String(r.ebay_offer_status || '').toUpperCase() === 'SCHEDULED') {
    var sched = firstValid([r.ebay_scheduled_time, r.l2 && r.l2.sent && r.l2.sent.scheduled_for]);
    var ms = sched ? Date.parse(sched) : NaN;
    if (!isNaN(ms) && ms <= now) return { live: true, scheduled: false, at: sched, scheduledFor: sched, flipAt: ms };
    return { live: false, scheduled: true, at: '', scheduledFor: sched, flipAt: isNaN(ms) ? null : ms };
  }
  return { live: true, scheduled: false, at: firstValid([r.listed_at, r.published_at]), scheduledFor: '' };
}
function listedAtOf(r, now) { return listingState(r, now == null ? Date.now() : now).at; }
function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }

// ───────────────────────── plain words, report text, chart data ─────────────────────────

// The same message as profit.WHO_NOTE, said plainly. The JSON still carries profit.WHO_NOTE as whoNote.
var WHO_NOTE_PLAIN = 'The app does not record who processed or listed an item, so every count here is everyone working, not Reese alone. To count Reese by himself, the app would have to save the name of whoever is signed in each time an item is processed or listed. Items from before that would still have no name.';

function reportText(r, ctx) {
  var d = function (n) { return Math.round(n * 10) / 10; };
  var lines = ['XRT daily report: ' + r.dayName + ' ' + r.date + ' (Pacific)'];
  var pd = r.processed - r.avg7Processed;
  lines.push('Processed (everyone): ' + r.processed + ' (7-day average ' + r.avg7Processed + ', ' + (pd > 0 ? d(pd) + ' above' : (pd < 0 ? d(-pd) + ' below' : 'same as')) + ' the average)');
  var short = r.listTarget - r.listed;
  lines.push('Listed: ' + r.listed + ' (target ' + r.listTarget + ' a day, ' + (short > 0 ? short + ' short' : (short < 0 ? (-short) + ' over' : 'on target')) + '; 7-day average ' + r.avg7Listed + ')');
  lines.push(ctx.soldComplete ? 'Sold: ' + r.soldUnits + ' ' + (r.soldUnits === 1 ? 'unit' : 'units') + ' on ' + r.soldLines + ' order ' + (r.soldLines === 1 ? 'line' : 'lines') : 'Sold: sold history not complete');
  lines.push(r.hours == null ? 'Hours: not entered' : 'Hours: ' + r.hours + (r.perHour == null ? ' (no items-per-hour with 0 hours)' : ', ' + r.perHour + ' items per hour'));
  lines.push('Still waiting from that day: ' + r.stillWaiting);
  lines.push('Stuck now: ' + ctx.stuckCount + (ctx.stuckCount === 1 ? ' item' : ' items') + ' processed and not listed' + (ctx.oldest == null ? '' : ', oldest ' + ctx.oldest + (ctx.oldest === 1 ? ' day' : ' days')));
  var pj = ctx.projection;
  lines.push('Pace this week: ' + pj.listedSoFar + ' listed so far, on track for about ' + Math.round(pj.projectedEnd) + ' by Sunday. For ' + pj.steady.target + ' that is ' + pj.steady.status + (pj.steady.status === 'met' ? '' : ' (need ' + pj.steady.perDayNeeded + ' a day)') + '; for ' + pj.backlog.target + ' it is ' + pj.backlog.status + (pj.backlog.status === 'met' ? '' : ' (need ' + pj.backlog.perDayNeeded + ' a day)') + '.');
  lines.push('Counts are everyone: the app does not record who processed an item.');
  return lines.join('\n');
}
// Chart data comes from the same rows as the tables, so a chart and its table can never disagree.
function chartOf(rows, labelKey, soldComplete, withTarget) {
  var out = { labels: rows.map(function (r) { return r[labelKey]; }), processed: rows.map(function (r) { return r.processed; }), listed: rows.map(function (r) { return r.listed; }),
    sold: soldComplete ? rows.map(function (r) { return r.soldUnits; }) : null };
  if (withTarget) out.target = DAILY_TARGET;
  return out;
}

// ───────────────────────── the numbers ─────────────────────────

function compute(opts) {
  opts = opts || {};
  var dataDir = opts.dataDir;
  var now = opts.now == null ? Date.now() : opts.now;
  var isProtected = opts.isProtected || function (sku) { return packageRevise.isProtectedSku(sku); };
  var today = pacificYmd(new Date(now).toISOString());
  var thisMonday = weekStart(today);
  var prevFlip = -Infinity, nextFlip = Infinity;   // the span of time in which this answer stays right (a scheduled listing going live changes it)

  var days = [];
  for (var i = DAYS_SHOWN - 1; i >= 0; i--) days.push(ymdAdd(today, -i));
  var weeks = [];
  for (var w = WEEKS_SHOWN - 1; w >= 0; w--) weeks.push(ymdAdd(thisMonday, -7 * w));
  var perDay = {};     // every day that has a count (not only the 14 shown), so weeks and averages come from the same numbers
  function bump(ymd, field, by) {
    if (!ymd) return;
    var row = perDay[ymd] || (perDay[ymd] = { processed: 0, listed: 0, soldUnits: 0, soldLines: 0 });
    row[field] += by == null ? 1 : by;
  }

  // 1. item folders
  var all = readRecords(dataDir).filter(function (r) { return !protectedRecord(r, isProtected); });
  var visible = all.filter(function (r) { return !isHidden(r); });
  var sibIndex = listings2.makeSiblingIndex(visible);   // the same index the /listings2 list builds
  var funnel = { processedNotListed: 0, scheduled: 0, needsAttention: 0, readyForKendall: 0, ready: 0, unknown: 0, listed: 0, hidden: 0 };
  var stuck = [];
  var kendall = [];
  var undated = 0;
  var floorRows = [];       // not listed, not hidden: what the planner and the bottleneck rule look at (status and Kendall flag kept here, not in the stuck rows)
  var listDays = [];        // days from processed to listed, for items listed in the last 30 days (hidden ones too: they still count in totals)
  var thirtyAgo = ymdAdd(today, -29);

  all.forEach(function (r) {
    var processedDay = pacificYmd(processedAtOf(r));
    var ls = listingState(r, now);
    if (ls.flipAt != null) { if (ls.flipAt <= now) prevFlip = Math.max(prevFlip, ls.flipAt); else nextFlip = Math.min(nextFlip, ls.flipAt); }
    var listedDay = pacificYmd(ls.at);
    // Hidden items still count in the daily and weekly totals.
    bump(processedDay, 'processed');
    bump(listedDay, 'listed');
    if (ls.live && listedDay && processedDay && listedDay >= thirtyAgo && listedDay <= today) listDays.push(Math.max(0, ymdDiff(processedDay, listedDay)));
    if (isHidden(r)) { funnel.hidden++; return; }
    var l = r.listing || {};
    var title = String(l.title || '');
    if (ls.live) { funnel.listed++; return; }
    // not listed (a listing scheduled for later is not live yet), not hidden: it is on the floor
    funnel.processedNotListed++;
    if (ls.scheduled) funnel.scheduled++;
    var rr = ls.scheduled ? Object.assign({}, r, { ebay_item_id: '' }) : r;   // judged as the not-yet-listed item it still is
    if (!processedDay) undated++;
    var status = 'unknown';
    try {
      var reasons = listings2.attentionReasons(rr, { pkg: listings2.effectivePackage(rr), sibs: sibIndex.forRecord(r), siblings: visible });
      status = listings2.effectiveStatus(rr, reasons);
      if (status === listings2.STATUS.ATTENTION) funnel.needsAttention++;
      else if (status === listings2.STATUS.RFK) funnel.readyForKendall++;
      else if (status === listings2.STATUS.READY) funnel.ready++;
      else funnel.unknown++;
    } catch (e) { funnel.unknown++; }
    stuck.push({ sku: String(r.sku), title: title, processedDay: processedDay || '', daysWaiting: processedDay ? Math.max(0, ymdDiff(processedDay, today)) : null,
      scheduled: ls.scheduled, scheduledFor: ls.scheduled ? (pacificYmd(ls.scheduledFor) || '') : '' });
    // "Kendall to set price": same rule as listings2 (price_kendall): the note is set and Kendall has not typed a price.
    var kendallPriced = !!(l.price_override && num(l.price_override.price) > 0);
    var kendallHeld = !kendallPriced && !!l.price_needs_kendall;
    if (kendallHeld) kendall.push({ sku: String(r.sku), title: title });
    floorRows.push({ sku: String(r.sku), title: title, days: processedDay ? Math.max(0, ymdDiff(processedDay, today)) : null, processedDay: processedDay || '', status: status, kendall: kendallHeld, scheduled: ls.scheduled });
  });
  stuck.sort(function (a, b) {
    if (a.daysWaiting == null && b.daysWaiting == null) return String(a.sku) < String(b.sku) ? -1 : 1;
    if (a.daysWaiting == null) return 1;
    if (b.daysWaiting == null) return -1;
    return b.daysWaiting - a.daysWaiting || (String(a.sku) < String(b.sku) ? -1 : 1);
  });
  kendall.sort(function (a, b) { return String(a.sku) < String(b.sku) ? -1 : 1; });
  floorRows.sort(function (a, b) {
    if (a.days == null && b.days == null) return String(a.sku) < String(b.sku) ? -1 : 1;
    if (a.days == null) return 1;
    if (b.days == null) return -1;
    return b.days - a.days || (String(a.sku) < String(b.sku) ? -1 : 1);
  });

  // 2. sold history: units (sum of qty) and order lines
  var sh = readJson(path.join(dataDir, 'sold-history.json'));
  var soldComplete = !!(sh && sh.sales && typeof sh.sales === 'object' && sh.backfill && sh.backfill.status === 'done');
  var soldUnitsTotal = 0, soldLinesTotal = 0, soldUndated = 0, soldUndatedUnits = 0;
  if (sh && sh.sales && typeof sh.sales === 'object') {
    Object.keys(sh.sales).forEach(function (k) {
      var s = sh.sales[k] || {};
      if (s.sku && isProtected(String(s.sku))) return;
      var day = pacificYmd(s.sold_at);
      var qty = parseInt(s.qty, 10);
      if (!(qty > 0)) qty = 1;
      soldUnitsTotal += qty; soldLinesTotal += 1;
      if (!day) { soldUndated += 1; soldUndatedUnits += qty; }
      bump(day, 'soldUnits', qty);
      bump(day, 'soldLines', 1);
    });
  }

  // 3. hours (Kendall's typed hours; never written here)
  var hours = profit.hoursMap(readJson(path.join(dataDir, 'reese-hours.json')) || { days: {} });

  function cell(day, field) { var row = perDay[day]; return row ? row[field] : 0; }
  function sold(v) { return soldComplete ? v : null; }
  function sumDays(list, field) { return list.reduce(function (s, d) { return s + cell(d, field); }, 0); }

  var dayRows = days.map(function (d) {
    return { date: d, processed: cell(d, 'processed'), listed: cell(d, 'listed'), soldUnits: sold(cell(d, 'soldUnits')), soldLines: sold(cell(d, 'soldLines')) };
  });
  var weekRows = weeks.map(function (m) {
    var list = []; for (var k = 0; k < 7; k++) list.push(ymdAdd(m, k));
    var wp = sumDays(list, 'processed'), wl = sumDays(list, 'listed');
    return { weekStart: m, current: m === thisMonday, processed: wp, listed: wl, backlogChange: wp - wl,
      soldUnits: sold(sumDays(list, 'soldUnits')), soldLines: sold(sumDays(list, 'soldLines')) };
  });

  // quota: listed this week (Monday to today) against 100 and 70
  var weekSoFar = []; for (var k2 = 0; k2 <= ymdDiff(thisMonday, today); k2++) weekSoFar.push(ymdAdd(thisMonday, k2));
  var listedThisWeek = sumDays(weekSoFar, 'listed');
  var quota = {
    weekStart: thisMonday, listed: listedThisWeek,
    backlog: { target: WEEK_QUOTA_BACKLOG, left: Math.max(0, WEEK_QUOTA_BACKLOG - listedThisWeek), met: listedThisWeek >= WEEK_QUOTA_BACKLOG },
    steady: { target: WEEK_QUOTA_STEADY, perDay: DAILY_TARGET, left: Math.max(0, WEEK_QUOTA_STEADY - listedThisWeek), met: listedThisWeek >= WEEK_QUOTA_STEADY }
  };

  // Reese per day: processed per day over hours. Counts are everyone because the app does not save who processed an item.
  var reese = {
    scope: 'everyone', whoNote: profit.WHO_NOTE, whoNotePlain: WHO_NOTE_PLAIN,
    days: days.map(function (d) {
      var p = cell(d, 'processed');
      var h = hours[d] == null ? null : hours[d];
      return { date: d, processed: p, hours: h, perHour: (h != null && h > 0) ? Math.round(p / h * 100) / 100 : null };
    })
  };

  // trends: this week so far against the same days of last week (a part week against a whole week would always read "down")
  var span = weekSoFar.length;
  var lastWeekSame = []; for (var k3 = 0; k3 < span; k3++) lastWeekSame.push(ymdAdd(ymdAdd(thisMonday, -7), k3));
  var last7 = []; for (var k4 = 6; k4 >= 0; k4--) last7.push(ymdAdd(today, -k4));
  var prev7 = []; for (var k5 = 13; k5 >= 7; k5--) prev7.push(ymdAdd(today, -k5));
  var lastWeekFull = []; for (var k6 = 0; k6 < 7; k6++) lastWeekFull.push(ymdAdd(ymdAdd(thisMonday, -7), k6));
  function direction(a, b) { return a > b ? 'up' : (a < b ? 'down' : 'same'); }
  function trend(field, isSold) {
    var thisW = sumDays(weekSoFar, field), lastW = sumDays(lastWeekSame, field);
    var avg = Math.round(sumDays(last7, field) / 7 * 10) / 10, avgPrev = Math.round(sumDays(prev7, field) / 7 * 10) / 10;
    if (isSold && !soldComplete) return { thisWeek: null, lastWeekSameDays: null, lastWeekFull: null, direction: null, avg7: null, avgPrev7: null };
    return { thisWeek: thisW, lastWeekSameDays: lastW, lastWeekFull: sumDays(lastWeekFull, field), direction: direction(thisW, lastW), avg7: avg, avgPrev7: avgPrev };
  }
  var trends = {
    daysSoFar: span, thisWeekStart: thisMonday,
    note: 'This week so far (Monday to today) is compared with the same days of last week.',
    processed: trend('processed'), listed: trend('listed'), sold: trend('soldUnits', true)
  };

  // ───── extras: projection, planner, bottleneck, age buckets, median, daily reports ─────
  function r1(n) { return Math.round(n * 10) / 10; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  var listedToday = cell(today, 'listed');
  var daysPassed = ymdDiff(thisMonday, today);               // whole days of this week before today: 0 on Monday, 6 on Sunday
  var daysLeft = 7 - daysPassed;                             // days left including today: 7 on Monday, 1 on Sunday
  var listedBefore = listedThisWeek - listedToday;
  var pace = daysPassed > 0 ? listedBefore / daysPassed : null;      // null on Monday: no full day yet, so no pace (no division by zero)
  var paceUsed = pace == null ? DAILY_TARGET : pace;
  var projected = listedBefore + Math.max(listedToday, paceUsed) + paceUsed * (daysLeft - 1);   // today is expected to reach at least the pace
  function targetRow(t) {
    var left = Math.max(0, t - listedThisWeek);
    var status = listedThisWeek >= t ? 'met' : (projected >= t ? 'on pace' : 'behind');
    return { target: t, left: left, perDayNeeded: r1(Math.ceil(left / daysLeft * 10) / 10), status: status };
  }
  var projection = {
    weekStart: thisMonday, daysPassed: daysPassed, daysLeft: daysLeft, listedSoFar: listedThisWeek, listedToday: listedToday,
    pace: pace == null ? null : r1(pace), paceBasis: pace == null ? 'target' : 'actual', paceUsed: r1(paceUsed),
    projectedEnd: r1(projected),
    note: pace == null ? 'No full day has passed this week, so the projection uses the daily target of ' + DAILY_TARGET + '.' : 'Pace is listed in the full days so far this week divided by those days. Today is expected to reach at least that pace.',
    steady: targetRow(WEEK_QUOTA_STEADY), backlog: targetRow(WEEK_QUOTA_BACKLOG)
  };

  var hoursDays = reese.days.filter(function (x) { return x.hours != null && x.hours > 0; });
  var hSum = hoursDays.reduce(function (a, x) { return a + x.hours; }, 0), hProcessed = hoursDays.reduce(function (a, x) { return a + x.processed; }, 0);
  var waiting = floorRows.filter(function (x) { return !x.scheduled; });     // a listing already scheduled needs nothing from anyone
  function top(list, n) { return list.slice(0, n).map(function (x) { return { sku: x.sku, title: x.title, daysWaiting: x.days }; }); }
  var byStatus = function (st) { return waiting.filter(function (x) { return x.status === st; }); };
  var oldestOf = function (list) { var m = null; list.forEach(function (x) { if (x.days != null && (m == null || x.days > m)) m = x.days; }); return m; };
  var gAttn = byStatus(listings2.STATUS.ATTENTION), gRfk = byStatus(listings2.STATUS.RFK), gReady = byStatus(listings2.STATUS.READY), gKendall = waiting.filter(function (x) { return x.kendall; });
  var planner = {
    daysLeft: daysLeft, dailyTarget: DAILY_TARGET, listedSoFar: listedThisWeek,
    need70PerDay: projection.steady.perDayNeeded, need100PerDay: projection.backlog.perDayNeeded,
    itemsPerHour: hSum > 0 ? Math.round(hProcessed / hSum * 100) / 100 : null, hoursDays: hoursDays.length, hoursTotal: Math.round(hSum * 100) / 100,
    hoursNote: hSum > 0 ? 'Items per hour is processed (everyone) over the hours entered, on the ' + plural(hoursDays.length, 'day', 'days') + ' with hours in the last 14 days.' : 'No hours entered in the last 14 days, so there is no items-per-hour yet. The daily targets are used instead.',
    note: 'An item can show in more than one group. Items already scheduled to list are left out.',
    counts: { needsAttention: gAttn.length, readyForKendall: gRfk.length, ready: gReady.length, kendallPrice: gKendall.length, waiting: waiting.length },
    groups: [
      { key: 'oldest', label: 'Oldest stuck first', count: waiting.length, top: top(waiting, 5) },
      { key: 'kendallPrice', label: 'Kendall to set price', count: gKendall.length, top: top(gKendall, 5) },
      { key: 'ready', label: 'Ready to list', count: gReady.length, top: top(gReady, 5) },
      { key: 'readyForKendall', label: 'Ready for Kendall', count: gRfk.length, top: top(gRfk, 5) }
    ]
  };

  // bottleneck: the first rule that fits, in this order
  var behind70 = projection.steady.status === 'behind';
  var bottleneck;
  var rule = 'Rules, first match wins: (1) nothing is waiting to list; (2) items are Ready to list but listing is behind pace for ' + WEEK_QUOTA_STEADY + '; (3) the biggest of Kendall to set price, Ready for Kendall and Needs attention (a tie goes in that order); (4) otherwise items Ready to list.';
  if (!waiting.length) {
    bottleneck = behind70
      ? { kind: 'process_more', anchor: 'sec-quota', text: 'Nothing is waiting to list, so processing is the slowdown: ' + listedThisWeek + ' listed this week, need ' + projection.steady.left + ' more for ' + WEEK_QUOTA_STEADY + '.' }
      : { kind: 'clear', anchor: 'sec-quota', text: 'Nothing is waiting to list, and listing is not behind pace for ' + WEEK_QUOTA_STEADY + '.' };
  } else if (gReady.length && behind70) {
    bottleneck = { kind: 'listing_behind', anchor: 'sec-stuck', text: 'Listing is behind pace: ' + listedThisWeek + ' listed this week, need ' + projection.steady.left + ' more for ' + WEEK_QUOTA_STEADY + ' (' + projection.steady.perDayNeeded + ' a day for the ' + plural(daysLeft, 'day', 'days') + ' left). ' + plural(gReady.length, 'item is', 'items are') + ' Ready to list.' };
  } else {
    var cands = [['kendallPrice', gKendall, 'sec-held'], ['readyForKendall', gRfk, 'sec-stuck'], ['needsAttention', gAttn, 'sec-stuck']].sort(function (a, b) { return b[1].length - a[1].length; });   // sort is stable: a tie keeps this order
    var best = cands[0], bo = oldestOf(best[1]), age = bo == null ? '' : ', oldest ' + plural(bo, 'day', 'days');
    if (!best[1].length) {
      bottleneck = { kind: 'ready', anchor: 'sec-stuck', text: plural(gReady.length, 'item is', 'items are') + ' Ready to list' + (oldestOf(gReady) == null ? '' : ', oldest ' + plural(oldestOf(gReady), 'day', 'days')) + '. Nothing else is holding them.' };
    } else if (best[0] === 'kendallPrice') {
      bottleneck = { kind: 'kendall_price', anchor: best[2], text: plural(best[1].length, 'item waits', 'items wait') + ' for Kendall to set price' + age + '.' };
    } else if (best[0] === 'readyForKendall') {
      bottleneck = { kind: 'ready_for_kendall', anchor: best[2], text: plural(best[1].length, 'item is', 'items are') + ' Ready for Kendall to approve' + age + '.' };
    } else {
      bottleneck = { kind: 'needs_attention', anchor: best[2], text: 'The biggest group waiting is Needs attention (' + best[1].length + ')' + age + '.' };
    }
  }
  bottleneck.rule = rule;

  var ageBuckets = [['0-2 days', 0, 2], ['3-7 days', 3, 7], ['8-14 days', 8, 14], ['15+ days', 15, Infinity]].map(function (b) {
    return { label: b[0], count: stuck.filter(function (x) { return x.daysWaiting != null && x.daysWaiting >= b[1] && x.daysWaiting <= b[2]; }).length };
  });
  ageBuckets.push({ label: 'No date', count: stuck.filter(function (x) { return x.daysWaiting == null; }).length });
  listDays.sort(function (a, b) { return a - b; });
  var median = null;
  if (listDays.length) { var mid = Math.floor(listDays.length / 2); median = listDays.length % 2 ? listDays[mid] : r1((listDays[mid - 1] + listDays[mid]) / 2); }

  // one report per shown day, with the plain text Kendall can copy
  var waitingByDay = {};
  stuck.forEach(function (x) { if (x.processedDay) waitingByDay[x.processedDay] = (waitingByDay[x.processedDay] || 0) + 1; });
  var reports = days.map(function (d, idx) {
    var before7 = []; for (var q = 7; q >= 1; q--) before7.push(ymdAdd(d, -q));
    var row = dayRows[idx], hr = reese.days[idx];
    var rep = {
      date: d, dayName: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay()],
      processed: row.processed, listed: row.listed, soldUnits: row.soldUnits, soldLines: row.soldLines, hours: hr.hours, perHour: hr.perHour,
      stillWaiting: waitingByDay[d] || 0,
      avg7Processed: r1(sumDays(before7, 'processed') / 7), avg7Listed: r1(sumDays(before7, 'listed') / 7), listTarget: DAILY_TARGET
    };
    rep.text = reportText(rep, { stuckCount: stuck.length, oldest: stuck.length ? stuck[0].daysWaiting : null, soldComplete: soldComplete, projection: projection });
    return rep;
  });

  var result = {
    generatedAt: new Date(now).toISOString(),
    today: today, timezone: 'America/Los_Angeles', weekStartsOn: 'Monday',
    note: 'Read only. Hidden items still count in the daily and weekly totals. SKUs 3099-B1 and 3100-B1 are left out everywhere.',
    sold: { complete: soldComplete, note: soldComplete ? '' : SOLD_NOT_COMPLETE, unitsInHistory: sold(soldUnitsTotal), linesInHistory: sold(soldLinesTotal),
      undated: sold(soldUndated), undatedUnits: sold(soldUndatedUnits),
      undatedNote: (soldComplete && soldUndated > 0) ? (soldUndated + (soldUndated === 1 ? ' sale has' : ' sales have') + ' no sale date and ' + (soldUndated === 1 ? 'is' : 'are') + ' not in the daily or weekly counts.') : '',
      unitsNote: 'Units sold is the sum of quantity. Order lines is the number of order lines.' },
    daily: dayRows, weekly: weekRows, quota: quota,
    funnel: Object.assign({}, funnel, { sold: sold(soldUnitsTotal), undated: undated,
      note: 'Hidden items are counted only in Hidden here. Listed and the three status counts leave them out. Sold is units in the sold history.' }),
    stuck: { count: stuck.length, shown: Math.min(stuck.length, STUCK_CAP), items: stuck.slice(0, STUCK_CAP) },
    kendallPrice: { count: kendall.length, shown: Math.min(kendall.length, STUCK_CAP), items: kendall.slice(0, STUCK_CAP) },
    reese: reese, trends: trends,
    projection: projection, planner: planner, bottleneck: bottleneck, ageBuckets: ageBuckets,
    medianDaysToList: { median: median, count: listDays.length, note: 'Days from the day processed to the day listed, for items listed in the last 30 days (hidden ones included).' },
    reports: reports,
    charts: { daily: chartOf(dayRows, 'date', soldComplete, true), weekly: chartOf(weekRows, 'weekStart', soldComplete, false) }
  };
  return { result: result, from: prevFlip, until: nextFlip };
}

// ───────────────────────── in-memory cache (never written to disk) ─────────────────────────
// One answer per data folder, kept while nothing it read has changed. The key is the item folder listing plus the inode, mtime and size of
// every listing.json, sold-history.json and reese-hours.json, and the Pacific day. It also holds only for the span of time before a scheduled
// listing next goes live. A rewrite by the app (temp file + rename) changes the inode, so it is seen even within one mtime tick.
var cache = {};
function signature(dataDir) {
  var h = crypto.createHash('sha1');
  var dir = path.join(dataDir, 'items');
  var names = [];
  try { names = fs.readdirSync(dir).sort(); } catch (e) { names = []; }
  names.forEach(function (n) {
    var st = null;
    try { st = fs.statSync(path.join(dir, n, 'listing.json')); } catch (e) { /* no listing.json in this folder */ }
    h.update(n + '|' + (st ? st.ino + ':' + st.mtimeMs + ':' + st.size : '-') + '\n');
  });
  ['sold-history.json', 'reese-hours.json'].forEach(function (n) {
    var st = null;
    try { st = fs.statSync(path.join(dataDir, n)); } catch (e) { /* missing */ }
    h.update(n + '|' + (st ? st.ino + ':' + st.mtimeMs + ':' + st.size : '-') + '\n');
  });
  return h.digest('hex');
}
function build(opts) {
  opts = opts || {};
  var now = opts.now == null ? Date.now() : opts.now;
  if (opts.cache === false || !opts.dataDir) return compute(opts).result;
  var today = pacificYmd(new Date(now).toISOString());
  var sig = signature(opts.dataDir);
  var hit = cache[opts.dataDir];
  if (hit && hit.sig === sig && hit.today === today && hit.isProtected === (opts.isProtected || null) && now >= hit.from && now < hit.until) {
    var copy = JSON.parse(hit.json);
    copy.generatedAt = new Date(now).toISOString();
    return copy;
  }
  var out = compute(opts);
  cache[opts.dataDir] = { sig: sig, today: today, isProtected: opts.isProtected || null, from: out.from, until: out.until, json: JSON.stringify(out.result) };
  return out.result;
}
function clearCache() { cache = {}; }

// the page and the browser script live in xrt-throughput-page.js (also read only)
var page = require('./xrt-throughput-page');
var CLIENT = page.CLIENT, pageHtml = page.pageHtml;

module.exports = {
  build: build, compute: compute, reportText: reportText, page: page, clearCache: clearCache, signature: signature, pageHtml: pageHtml, CLIENT: CLIENT,
  listingState: listingState, dayOf: pacificYmd,
  weekStart: weekStart, ymdAdd: ymdAdd, ymdDiff: ymdDiff, pacificYmd: pacificYmd,
  processedAtOf: processedAtOf, listedAtOf: listedAtOf,
  WEEK_QUOTA_BACKLOG: WEEK_QUOTA_BACKLOG, WEEK_QUOTA_STEADY: WEEK_QUOTA_STEADY, DAILY_TARGET: DAILY_TARGET, SOLD_NOT_COMPLETE: SOLD_NOT_COMPLETE
};
