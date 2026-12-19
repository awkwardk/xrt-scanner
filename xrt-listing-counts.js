'use strict';
// Listing counts for the finance app (GET /api/ops/listing-counts). READ ONLY.
//
// The numbers come from the throughput board's build() (xrt-throughput.js), the same call the Team Wallboard uses: local files only,
// no eBay call, nothing written. This module only cuts that answer down to this week's counts (Monday to Sunday, Pacific) and the two
// targets. No SKUs, no titles, no money, no names.
//   listed    = went live on eBay that Pacific day (a scheduled listing counts on its go-live day, not the day it was scheduled)
//   processed = the item record was made that day

var throughput = require('./xrt-throughput');
var profit = require('./xrt-profit');

var DAILY_TARGET = profit.LIST_TARGET;              // 15 a day, the same whole number as the wallboard and the Profit checks page
var WEEKLY_TARGET = throughput.WEEK_QUOTA_STEADY;   // 100 a week, the throughput board's weekly target
var FIELDS = ['success', 'readOnly', 'today', 'weekStart', 'sunday', 'days', 'listedToday', 'processedToday',
  'listedThisWeek', 'processedThisWeek', 'dailyTarget', 'weeklyTarget', 'generatedAt'];
var DAY_FIELDS = ['date', 'listed', 'processed'];

function whole(n) { n = Number(n); return isFinite(n) && n > 0 ? Math.round(n) : 0; }
function isYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && throughput.ymdAdd(String(s), 0) === String(s); }

/** The listing-counts answer from a throughput build() answer. Throws when the board answer has no usable day. */
function payloadFrom(tp) {
  if (!tp || !isYmd(tp.today)) throw new Error('throughput answer has no today');
  var today = String(tp.today);
  var monday = throughput.weekStart(today);
  var byDate = {};
  (Array.isArray(tp.daily) ? tp.daily : []).forEach(function (r) { if (r && isYmd(r.date)) byDate[r.date] = r; });
  var days = [];
  for (var i = 0; i < 7; i++) {
    var d = throughput.ymdAdd(monday, i);
    var row = d <= today ? byDate[d] : null;   // days after today are 0
    days.push({ date: d, listed: whole(row && row.listed), processed: whole(row && row.processed) });
  }
  var soFar = days.filter(function (x) { return x.date <= today; });
  var sum = function (f) { return soFar.reduce(function (s, x) { return s + x[f]; }, 0); };
  var todayRow = soFar[soFar.length - 1];
  return {
    success: true,
    readOnly: true,
    today: today,
    weekStart: monday,
    sunday: throughput.ymdAdd(monday, 6),
    days: days,
    listedToday: todayRow.listed,
    processedToday: todayRow.processed,
    listedThisWeek: sum('listed'),        // the same number as the wallboard "Listed this week" (throughput quota.listed)
    processedThisWeek: sum('processed'),
    dailyTarget: DAILY_TARGET,
    weeklyTarget: WEEKLY_TARGET,
    generatedAt: String(tp.generatedAt || new Date().toISOString())
  };
}

/** Build from the data folder (read only, same inputs and cache as the throughput board and the wallboard). */
function build(opts) {
  return payloadFrom(throughput.build(opts || {}));
}

module.exports = { payloadFrom: payloadFrom, build: build, FIELDS: FIELDS, DAY_FIELDS: DAY_FIELDS, DAILY_TARGET: DAILY_TARGET, WEEKLY_TARGET: WEEKLY_TARGET };
