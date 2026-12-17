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

  all.forEach(function (r) {
    var processedDay = pacificYmd(processedAtOf(r));
    var ls = listingState(r, now);
    if (ls.flipAt != null) { if (ls.flipAt <= now) prevFlip = Math.max(prevFlip, ls.flipAt); else nextFlip = Math.min(nextFlip, ls.flipAt); }
    var listedDay = pacificYmd(ls.at);
    // Hidden items still count in the daily and weekly totals.
    bump(processedDay, 'processed');
    bump(listedDay, 'listed');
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
    if (!kendallPriced && l.price_needs_kendall) kendall.push({ sku: String(r.sku), title: title });
  });
  stuck.sort(function (a, b) {
    if (a.daysWaiting == null && b.daysWaiting == null) return String(a.sku) < String(b.sku) ? -1 : 1;
    if (a.daysWaiting == null) return 1;
    if (b.daysWaiting == null) return -1;
    return b.daysWaiting - a.daysWaiting || (String(a.sku) < String(b.sku) ? -1 : 1);
  });
  kendall.sort(function (a, b) { return String(a.sku) < String(b.sku) ? -1 : 1; });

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
    return { weekStart: m, current: m === thisMonday, processed: sumDays(list, 'processed'), listed: sumDays(list, 'listed'),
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
    scope: 'everyone', whoNote: profit.WHO_NOTE,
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
    reese: reese, trends: trends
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

// ───────────────────────── the page ─────────────────────────

var CLIENT = [
  'var D=null;',
  'function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=String(x);return e;}',
  'function cellv(v){return v==null?"\\u2014":v;}',
  'function table(head,rows,nowrapCols){var nw=nowrapCols||[0],w=el("div","wrap"),t=el("table"),h=el("tr");head.forEach(function(x,i){h.appendChild(el("th",nw.indexOf(i)>=0?"nw":null,x));});t.appendChild(h);',
  'rows.forEach(function(r){var tr=el("tr");r.forEach(function(x,i){var td=el("td",nw.indexOf(i)>=0?"nw":null);if(x&&x.nodeType)td.appendChild(x);else td.textContent=String(cellv(x));tr.appendChild(td);});t.appendChild(tr);});w.appendChild(t);return w;}',
  'function titled(title,scheduledFor){var d=el("div");d.appendChild(document.createTextNode(title));if(scheduledFor!=null){d.appendChild(document.createTextNode(" "));d.appendChild(el("span","sched","(scheduled"+(scheduledFor?" for "+scheduledFor:"")+")"));}return d;}',
  'function dated(date,small){var d=el("div");d.appendChild(el("span","nw",date));if(small)d.appendChild(el("div","note",small));return d;}',
  'function sec(title,note){var s=el("div","card");s.appendChild(el("h3",null,title));if(note)s.appendChild(el("p","note",note));return s;}',
  'function render(){var v=document.getElementById("view");v.textContent="";',
  ' if(!D.sold.complete){var b=el("div","warn",D.sold.note.charAt(0).toUpperCase()+D.sold.note.slice(1)+". Sold numbers are left blank until the backfill is done.");b.id="soldNote";v.appendChild(b);}',
  ' v.appendChild(el("p","note",D.note+" Today is "+D.today+" (Pacific). Weeks start Monday."));',
  ' if(D.sold.undatedNote){var u=el("div","note",D.sold.undatedNote);u.id="soldUndated";v.appendChild(u);}',
  ' var s1=sec("Daily, last 14 days","Units sold = sum of quantity. Lines = order lines.");',
  ' s1.appendChild(table(["Day","Processed","Listed","Sold (units)","Sold (lines)"],D.daily.slice().reverse().map(function(r){return [r.date,r.processed,r.listed,r.soldUnits,r.soldLines];})));v.appendChild(s1);',
  ' var s1b=sec("Weekly, last 8 weeks","Weeks start Monday. The first row is this week so far.");',
  ' s1b.appendChild(table(["Week of","Processed","Listed","Sold (units)","Sold (lines)"],D.weekly.slice().reverse().map(function(r){return [dated(r.weekStart,r.current?"this week":""),r.processed,r.listed,r.soldUnits,r.soldLines];})));v.appendChild(s1b);',
  ' var q=D.quota,s2=sec("Listed this week vs quota","Week of "+q.weekStart+". Listed so far: "+q.listed+". A listing scheduled for later is not counted until its time has passed.");',
  ' s2.appendChild(table(["Quota","Target","Left","Met?"],[["Backlog quota",q.backlog.target,q.backlog.left,q.backlog.met?"yes":"no"],["Steady ("+q.steady.perDay+" a day)",q.steady.target,q.steady.left,q.steady.met?"yes":"no"]],[]));v.appendChild(s2);',
  ' var f=D.funnel,s3=sec("Funnel now",f.note);',
  ' s3.appendChild(table(["Stage","Count"],[["Processed, not listed",f.processedNotListed],["Of those, scheduled for later",f.scheduled],["Needs attention",f.needsAttention],["Ready for Kendall",f.readyForKendall],["Ready",f.ready],["Listed",f.listed],["Sold (units in history)",f.sold],["Hidden",f.hidden]],[]));v.appendChild(s3);',
  ' var s4=sec("Stuck: processed, not listed ("+D.stuck.count+")","Oldest first. Days waiting counts from the day it was processed.");',
  ' if(!D.stuck.items.length)s4.appendChild(el("p","empty","Nothing is waiting."));',
  ' else{s4.appendChild(table(["SKU","Title","Days waiting"],D.stuck.items.map(function(r){return [r.sku,r.scheduled?titled(r.title,r.scheduledFor):r.title,r.daysWaiting];})));if(D.stuck.count>D.stuck.shown)s4.appendChild(el("p","note","Showing the oldest "+D.stuck.shown+" of "+D.stuck.count+"."));}',
  ' v.appendChild(s4);',
  ' var s4b=sec("Held: Kendall to set price ("+D.kendallPrice.count+")","Not listed, and no price typed yet.");',
  ' if(!D.kendallPrice.items.length)s4b.appendChild(el("p","empty","Nothing is waiting for a price."));',
  ' else{s4b.appendChild(table(["SKU","Title"],D.kendallPrice.items.map(function(r){return [r.sku,r.title];})));if(D.kendallPrice.count>D.kendallPrice.shown)s4b.appendChild(el("p","note","Showing "+D.kendallPrice.shown+" of "+D.kendallPrice.count+"."));}',
  ' v.appendChild(s4b);',
  ' var s5=sec("Reese per day (counts are everyone)",D.reese.whoNote);',
  ' s5.appendChild(table(["Day","Processed (everyone)","Hours","Items per hour"],D.reese.days.slice().reverse().map(function(r){return [r.date,r.processed,r.hours,r.perHour];})));v.appendChild(s5);',
  ' var T=D.trends,s6=sec("Trends",T.note);',
  ' var tr=[["Processed",T.processed],["Listed",T.listed],["Sold (units)",T.sold]];',
  ' s6.appendChild(table(["","This week","Last week, same days","Trend","7-day average"],tr.map(function(x){return [x[0],x[1].thisWeek,x[1].lastWeekSameDays,x[1].direction,x[1].avg7];})));',
  ' s6.appendChild(el("p","note","Last week, whole: processed "+cellv(T.processed.lastWeekFull)+", listed "+cellv(T.listed.lastWeekFull)+", sold "+cellv(T.sold.lastWeekFull)+"."));',
  ' s6.appendChild(el("p","note","Average a day in the 7 days before those: processed "+cellv(T.processed.avgPrev7)+", listed "+cellv(T.listed.avgPrev7)+", sold "+cellv(T.sold.avgPrev7)+"."));v.appendChild(s6);',
  '}',
  'fetch("/api/throughput",{credentials:"same-origin"}).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();}).then(function(d){D=d;render();}).catch(function(e){var v=document.getElementById("view");v.textContent="";v.appendChild(el("p","empty","Could not load the numbers ("+e.message+"). Reload the page."));});'
].join('\n');

function pageHtml(role) {
  var ops = require('./xrt-seller-ops');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Throughput</title>'
    + '<style>body{font-family:Arial,sans-serif;margin:0;background:#f4f4f4;color:#222}.page{max-width:1000px;margin:0 auto;padding:16px}'
    + '.wrap{overflow-x:auto;background:#fff;border-radius:8px;margin:8px 0}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}th{background:#eceff1}'
    + '.card{background:#fff;border-radius:8px;padding:10px 12px;margin:12px 0}.card h3{margin:0 0 6px}.card .wrap{margin:8px 0 0}.note{color:#666;font-size:13px;margin:4px 0}.nw{white-space:nowrap}.sched{color:#6a1b9a;font-weight:bold;font-size:13px}.empty{color:#555;padding:6px 0}'
    + '.warn{background:#fff3cd;border:1px solid #ffe08a;border-radius:8px;padding:10px 12px;font-weight:bold;margin:8px 0}</style></head><body><div class="page">'
    + '<p style="margin:0 0 10px;"><a href="/listings2">Back to listings</a></p>' + ops.toolsNav(role || 'admin')
    + '<h1>Throughput</h1><div id="view"><p class="empty">Loading...</p></div><script>' + CLIENT + '</script></div></body></html>';
}

module.exports = {
  build: build, compute: compute, clearCache: clearCache, signature: signature, pageHtml: pageHtml, CLIENT: CLIENT,
  listingState: listingState, dayOf: pacificYmd,
  weekStart: weekStart, ymdAdd: ymdAdd, ymdDiff: ymdDiff, pacificYmd: pacificYmd,
  processedAtOf: processedAtOf, listedAtOf: listedAtOf,
  WEEK_QUOTA_BACKLOG: WEEK_QUOTA_BACKLOG, WEEK_QUOTA_STEADY: WEEK_QUOTA_STEADY, DAILY_TARGET: DAILY_TARGET, SOLD_NOT_COMPLETE: SOLD_NOT_COMPLETE
};
