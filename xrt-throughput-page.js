'use strict';
// The throughput board page: the HTML shell, the browser script, and the small pure helpers the script uses (chart SVG, CSV, plan math).
// READ ONLY and pure: no file access, no network, no writes. The browser script only GETs /api/throughput. What Kendall types (planned
// hours) stays in this browser (localStorage or the link you opened) and is never sent anywhere. The helpers are real functions, tested in
// Node, and handed to the browser with Function.prototype.toString(), so the page runs exactly the code the tests run.

// ───────────────────────── pure helpers (each one is self-contained: it is copied into the page as text) ─────────────────────────

/** One bar chart as an SVG string. spec: { labels, values (null = no bar), title, color, target, showValues }. Only numbers and date labels go in. */
function barChartSvg(spec) {
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  var labels = spec.labels || [], values = spec.values || [], n = labels.length;
  var W = 360, H = 176, L = 30, R = 8, T = 16, B = 34, pw = W - L - R, ph = H - T - B;
  var max = 1;
  values.forEach(function (v) { if (v != null && v > max) max = v; });
  if (spec.target != null && spec.target > max) max = spec.target;
  var step = n ? pw / n : pw, bw = Math.max(2, step * 0.68);
  var out = ['<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="' + esc(spec.title + ': ' + values.map(function (v, i) { return labels[i] + ' ' + (v == null ? 'none' : v); }).join(', ')) + '" xmlns="http://www.w3.org/2000/svg" style="display:block;max-width:560px">'];
  out.push('<line x1="' + L + '" y1="' + (T + ph) + '" x2="' + (W - R) + '" y2="' + (T + ph) + '" stroke="#90a4ae"/>');
  out.push('<text x="' + (L - 4) + '" y="' + (T + 4) + '" font-size="10" text-anchor="end" fill="#607d8b">' + Math.round(max * 10) / 10 + '</text><text x="' + (L - 4) + '" y="' + (T + ph) + '" font-size="10" text-anchor="end" fill="#607d8b">0</text>');
  for (var i = 0; i < n; i++) {
    var v = values[i], x = L + i * step + (step - bw) / 2;
    if (v != null) {
      var h = v > 0 ? Math.max(1, v / max * ph) : 0, y = T + ph - h;
      out.push('<rect class="bar" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + esc(spec.color || '#1565c0') + '" data-label="' + esc(labels[i]) + '" data-v="' + v + '"><title>' + esc(labels[i]) + ': ' + v + '</title></rect>');
      // a wide, invisible tap area over the whole column, so a short or empty bar is still easy to tap on a phone
      out.push('<rect class="tap" x="' + (L + i * step).toFixed(1) + '" y="' + T + '" width="' + step.toFixed(1) + '" height="' + ph + '" fill="transparent" data-label="' + esc(labels[i]) + '" data-v="' + v + '"/>');
      if (spec.showValues) out.push('<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (y - 3).toFixed(1) + '" font-size="10" text-anchor="middle" fill="#37474f">' + v + '</text>');
    }
    if (n <= 8 || i % 2 === (n - 1) % 2) out.push('<text x="' + (L + i * step + step / 2).toFixed(1) + '" y="' + (H - 18) + '" font-size="9" text-anchor="middle" fill="#607d8b">' + esc(String(labels[i]).slice(5)) + '</text>');
  }
  if (spec.target != null) {
    var ty = T + ph - spec.target / max * ph;
    out.push('<line class="target" x1="' + L + '" y1="' + ty.toFixed(1) + '" x2="' + (W - R) + '" y2="' + ty.toFixed(1) + '" stroke="#c62828" stroke-dasharray="5 3"/><text x="' + (W - R) + '" y="' + (ty - 3).toFixed(1) + '" font-size="10" text-anchor="end" fill="#c62828">target ' + spec.target + '</text>');
  }
  out.push('</svg>');
  return out.join('');
}

/** Rows to CSV text. null and undefined become empty. A field with a comma, quote or line break is quoted. */
function toCsv(headers, rows) {
  function f(x) { if (x == null) return ''; var t = String(x); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }
  return [headers].concat(rows).map(function (r) { return r.map(f).join(','); }).join('\n') + '\n';
}

/** What to aim for in a session of `hours` hours. planner is the planner block of /api/throughput. Never divides by zero or guesses without hours. */
function planSuggestion(planner, hours) {
  var h = parseFloat(hours);
  if (!isFinite(h) || h <= 0) return { hours: 0, process: null, list70: null, list100: null, lines: ['Pick the hours you plan to work today.'] };
  h = Math.min(h, 16);
  var list70 = Math.ceil(planner.need70PerDay), list100 = Math.ceil(planner.need100PerDay);
  var lines = [];
  var process = null;
  if (planner.itemsPerHour != null && planner.itemsPerHour > 0) {
    process = Math.round(h * planner.itemsPerHour);
    lines.push('Process about ' + process + ' items (' + planner.itemsPerHour + ' an hour lately, everyone, over ' + h + ' hours).');
  } else {
    lines.push('No hours have been entered lately, so there is no items-per-hour yet and no estimate of how many to process. Use the daily target: list ' + planner.dailyTarget + ' today.');
  }
  lines.push(list70 > 0 ? 'List about ' + list70 + ' to stay on pace for 70 this week (' + planner.daysLeft + (planner.daysLeft === 1 ? ' day' : ' days') + ' left, today included).' : 'This week is already at 70 listed. The daily target is ' + planner.dailyTarget + '.');
  if (list100 > 0) lines.push('For 100 this week: about ' + list100 + ' a day.');
  return { hours: h, process: process, list70: list70, list100: list100, lines: lines };
}

// ───────────────────────── the browser script ─────────────────────────
// Plain DOM code. Text from the data goes in with textContent; the only innerHTML is the chart SVG made from numbers and date labels.

function clientMain() {
  var D = null;
  var STORE = 'xrt.throughput.plannedHours';
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = String(x); return e; }
  function cellv(v) { return v == null ? '\u2014' : v; }
  function table(head, rows, nowrapCols) {
    var nw = nowrapCols || [0], w = el('div', 'wrap'), t = el('table'), h = el('tr');
    head.forEach(function (x, i) { h.appendChild(el('th', nw.indexOf(i) >= 0 ? 'nw' : null, x)); });
    t.appendChild(h);
    rows.forEach(function (r) {
      var tr = el('tr');
      r.forEach(function (x, i) { var td = el('td', nw.indexOf(i) >= 0 ? 'nw' : null); if (x && x.nodeType) td.appendChild(x); else td.textContent = String(cellv(x)); tr.appendChild(td); });
      t.appendChild(tr);
    });
    w.appendChild(t);
    return w;
  }
  function titled(title, scheduledFor) {
    var d = el('div'); d.appendChild(document.createTextNode(title));
    if (scheduledFor != null) { d.appendChild(document.createTextNode(' ')); d.appendChild(el('span', 'sched', '(scheduled' + (scheduledFor ? ' for ' + scheduledFor : '') + ')')); }
    return d;
  }
  function dated(date, small) { var d = el('div'); d.appendChild(el('span', 'nw', date)); if (small) d.appendChild(el('div', 'note', small)); return d; }
  function sec(title, note, id) { var s = el('div', 'card'); if (id) s.id = id; s.appendChild(el('h3', null, title)); if (note) s.appendChild(el('p', 'note', note)); return s; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function badge(status) { return el('span', 'badge ' + String(status).replace(/\s+/g, '-'), status); }
  function csvLink(name, headers, rows) {
    var a = el('a', 'csv no-print', 'Download CSV');
    a.setAttribute('download', name);
    try { a.href = URL.createObjectURL(new Blob([toCsv(headers, rows)], { type: 'text/csv' })); } catch (e) { a.removeAttribute('href'); }
    return a;
  }
  function chartBox(spec, soldBlank) {
    var box = el('div', 'chart');
    box.appendChild(el('h4', null, spec.title));
    if (soldBlank) { box.appendChild(el('p', 'note', 'Sold history not complete, so this chart is blank.')); return box; }
    var holder = el('div'); holder.innerHTML = barChartSvg(spec); box.appendChild(holder);
    var read = el('p', 'note readout', 'Tap a bar to see its number.'); box.appendChild(read);
    holder.addEventListener('click', function (ev) { var t = ev.target; if (t && t.getAttribute && t.getAttribute('data-label')) read.textContent = t.getAttribute('data-label') + ': ' + t.getAttribute('data-v'); });
    return box;
  }

  // planned hours live only in this browser: localStorage for today, or ?hours= in the link you opened
  function loadHours() {
    var q = /[?&]hours=([0-9.]+)/.exec(location.search); if (q) return q[1];
    try { var o = JSON.parse(localStorage.getItem(STORE) || 'null'); if (o && o.date === D.today && o.hours > 0) return String(o.hours); } catch (e) { /* storage may be blocked */ }
    return '';
  }
  function saveHours(v) { try { if (v > 0) localStorage.setItem(STORE, JSON.stringify({ date: D.today, hours: v })); else localStorage.removeItem(STORE); } catch (e) { /* blocked: the plan simply is not remembered */ } }

  function plannerCard() {
    var P = D.planner, s = sec("Plan today's session", 'Stays in this browser only. Nothing you type here is saved on the server.', 'sec-planner');
    var row = el('div', 'row no-print');
    var lab = el('label', null, 'Hours planned today '); var inp = el('input'); inp.type = 'number'; inp.min = '0'; inp.max = '16'; inp.step = '0.5'; inp.id = 'plannedHours'; inp.inputMode = 'decimal'; inp.value = loadHours();
    lab.appendChild(inp); row.appendChild(lab);
    [2, 4, 6, 8].forEach(function (h) { var b = el('button', 'chip', h + ' h'); b.type = 'button'; b.onclick = function () { inp.value = h; update(); }; row.appendChild(b); });
    var clr = el('button', 'chip', 'Clear'); clr.type = 'button'; clr.onclick = function () { inp.value = ''; update(); }; row.appendChild(clr);
    s.appendChild(row);
    var out = el('div', null); out.id = 'planOut'; s.appendChild(out);
    s.appendChild(el('p', 'note', P.hoursNote));
    var counts = P.counts;
    s.appendChild(table(['Waiting now', 'Count'], [['Needs attention', counts.needsAttention], ['Kendall to set price', counts.kendallPrice], ['Ready (to list)', counts.ready], ['Ready for Kendall', counts.readyForKendall]], []));
    s.appendChild(el('h4', null, 'Suggested order'));
    P.groups.forEach(function (g, i) {
      var box = el('div', 'grp'); box.appendChild(el('p', 'grphead', (i + 1) + '. ' + g.label + ' (' + g.count + ')'));
      if (!g.top.length) box.appendChild(el('p', 'note', 'None.'));
      else box.appendChild(table(['SKU', 'Title', 'Days'], g.top.map(function (t) { return [t.sku, t.title, t.daysWaiting]; })));
      s.appendChild(box);
    });
    s.appendChild(el('p', 'note', P.note));
    function update() {
      var v = parseFloat(inp.value); saveHours(isFinite(v) ? v : 0);
      var g = planSuggestion(P, inp.value); out.textContent = '';
      g.lines.forEach(function (t, i) { out.appendChild(el('p', i === 0 && g.hours > 0 ? 'plan strong' : 'plan', t)); });
    }
    inp.oninput = update; update();
    return s;
  }

  function reportCard() {
    var s = sec('Daily report', 'Pick a day. Copy report puts the text on your clipboard so you can paste it into chat. Nothing is sent anywhere.', 'sec-report');
    var row = el('div', 'row no-print'); var lab = el('label', null, 'Day '); var inp = el('input'); inp.type = 'date'; inp.id = 'reportDay';
    inp.min = D.reports[0].date; inp.max = D.today; inp.value = D.reports[D.reports.length - 2].date; lab.appendChild(inp); row.appendChild(lab); s.appendChild(row);
    var body = el('div'); body.id = 'reportBody'; s.appendChild(body);
    function find(d) { for (var i = 0; i < D.reports.length; i++) if (D.reports[i].date === d) return D.reports[i]; return null; }
    function show() {
      body.textContent = ''; var r = find(inp.value);
      if (!r) { body.appendChild(el('p', 'empty', 'Pick a day from ' + inp.min + ' to ' + inp.max + '.')); return; }
      var pd = Math.round((r.processed - r.avg7Processed) * 10) / 10, ld = r.listed - r.listTarget;
      body.appendChild(table(['', r.dayName + ' ' + r.date], [
        ['Processed (everyone)', r.processed], ['Listed', r.listed], ['Sold (units)', r.soldUnits], ['Sold (lines)', r.soldLines], ['Hours', r.hours], ['Items per hour', r.perHour],
        ['Still waiting from that day', r.stillWaiting],
        ['Processed vs 7-day average (' + r.avg7Processed + ')', (pd > 0 ? '+' : '') + pd], ['Listed vs target (' + r.listTarget + ' a day)', (ld > 0 ? '+' : '') + ld]
      ], [0]));
      var btn = el('button', 'btn no-print', 'Copy report'); btn.type = 'button'; btn.id = 'copyReport';
      var msg = el('span', 'note', ''); msg.id = 'copyMsg'; msg.style.marginLeft = '8px';
      var pre = el('pre', 'copytext', r.text); pre.id = 'reportText';
      btn.onclick = function () {
        function fallback() { try { var ta = document.createElement('textarea'); ta.value = r.text; document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); document.body.removeChild(ta); msg.textContent = ok ? 'Copied.' : 'Could not copy. Select the text below and copy it.'; } catch (e) { msg.textContent = 'Could not copy. Select the text below and copy it.'; } }
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(r.text).then(function () { msg.textContent = 'Copied.'; }, fallback); else fallback();
      };
      body.appendChild(btn); body.appendChild(msg); body.appendChild(pre);
    }
    inp.onchange = show; inp.oninput = show; show();
    s.appendChild(el('h4', null, 'The last 7 days'));
    var last7 = D.reports.slice(-7);
    s.appendChild(table([''].concat(last7.map(function (r) { return r.dayName + ' ' + r.date.slice(5); })), [
      ['Processed'].concat(last7.map(function (r) { return r.processed; })), ['Listed'].concat(last7.map(function (r) { return r.listed; })),
      ['Sold (units)'].concat(last7.map(function (r) { return r.soldUnits; })), ['Hours'].concat(last7.map(function (r) { return r.hours; })), ['Per hour'].concat(last7.map(function (r) { return r.perHour; }))
    ], last7.map(function (r, i) { return i + 1; }).concat([0])));
    return s;
  }

  function quotaCard() {
    var q = D.quota, p = D.projection;
    var s = sec('Listed this week vs quota', 'Week of ' + q.weekStart + '. Listed so far: ' + q.listed + '. A listing scheduled for later is not counted until its time has passed.', 'sec-quota');
    s.appendChild(table(['Quota', 'Target', 'Left', 'Met?'], [['Backlog quota', q.backlog.target, q.backlog.left, q.backlog.met ? 'yes' : 'no'], ['Steady (' + q.steady.perDay + ' a day)', q.steady.target, q.steady.left, q.steady.met ? 'yes' : 'no']], []));
    s.appendChild(el('h4', null, 'Pace to target'));
    s.appendChild(table(['This week', ''], [
      ['Days left (today included)', p.daysLeft], ['Listed so far', p.listedSoFar],
      ['Pace a day so far', p.pace == null ? 'no full day yet' : p.pace], ['Projected by Sunday', Math.round(p.projectedEnd)]
    ], []));
    var rows = [['70', p.steady], ['100', p.backlog]].map(function (x) { return ['For ' + x[0], x[1].left, x[1].perDayNeeded, badge(x[1].status)]; });
    s.appendChild(table(['Target', 'Left', 'Need a day', 'Status'], rows, []));
    s.appendChild(el('p', 'note', p.note));
    return s;
  }

  function chartsCard() {
    var s = sec('Charts', 'Tap a bar for its number. The tables below have the same numbers.', 'sec-charts');
    var tabs = el('div', 'row no-print'); var bd = el('button', 'chip on', 'Last 14 days'), bw = el('button', 'chip', 'Last 8 weeks'); bd.type = 'button'; bw.type = 'button'; tabs.appendChild(bd); tabs.appendChild(bw); s.appendChild(tabs);
    var holder = el('div'); s.appendChild(holder);
    function draw(kind) {
      holder.textContent = ''; var c = D.charts[kind], per = kind === 'daily' ? 'day' : 'week', n = kind === 'daily';
      holder.appendChild(chartBox({ labels: c.labels, values: c.processed, title: 'Processed per ' + per + ' (everyone)', color: '#1565c0', showValues: !n }, false));
      holder.appendChild(chartBox({ labels: c.labels, values: c.listed, title: 'Listed per ' + per, color: '#2e7d32', target: n ? c.target : null, showValues: !n }, false));
      holder.appendChild(chartBox({ labels: c.labels, values: c.sold || [], title: 'Sold (units) per ' + per, color: '#6a1b9a', showValues: !n }, !c.sold));
      bd.className = n ? 'chip on' : 'chip'; bw.className = n ? 'chip' : 'chip on';
    }
    bd.onclick = function () { draw('daily'); }; bw.onclick = function () { draw('weekly'); }; draw('daily');
    return s;
  }

  function render() {
    var v = document.getElementById('view'); v.textContent = '';
    if (!D.sold.complete) { var b = el('div', 'warn', D.sold.note.charAt(0).toUpperCase() + D.sold.note.slice(1) + '. Sold numbers are left blank until the backfill is done.'); b.id = 'soldNote'; v.appendChild(b); }
    // the bottleneck sentence, at the top
    var bn = D.bottleneck, call = el('div', 'callout'); call.id = 'bottleneck';
    call.appendChild(el('p', 'calltext', bn.text));
    var a = el('a', 'no-print', 'Go to the list'); a.href = '#' + bn.anchor; call.appendChild(a);
    var why = el('details', 'no-print'); why.appendChild(el('summary', null, 'Why this?')); why.appendChild(el('p', 'note', bn.rule)); call.appendChild(why);
    v.appendChild(call);
    v.appendChild(el('p', 'note', D.note + ' Today is ' + D.today + ' (Pacific). Weeks start Monday.'));
    if (D.sold.undatedNote) { var u = el('div', 'note', D.sold.undatedNote); u.id = 'soldUndated'; v.appendChild(u); }
    v.appendChild(plannerCard());
    v.appendChild(reportCard());
    v.appendChild(quotaCard());
    v.appendChild(chartsCard());

    var s1 = sec('Daily, last 14 days', 'Units sold = sum of quantity. Lines = order lines.', 'sec-daily');
    s1.appendChild(table(['Day', 'Processed', 'Listed', 'Sold (units)', 'Sold (lines)'], D.daily.slice().reverse().map(function (r) { return [r.date, r.processed, r.listed, r.soldUnits, r.soldLines]; })));
    s1.appendChild(csvLink('throughput-daily.csv', ['Day', 'Processed', 'Listed', 'Sold units', 'Sold lines'], D.daily.map(function (r) { return [r.date, r.processed, r.listed, r.soldUnits, r.soldLines]; })));
    v.appendChild(s1);
    var s1b = sec('Weekly, last 8 weeks', 'Weeks start Monday. The first row is this week so far. Backlog change is processed minus listed: above 0 the waiting pile grew.', 'sec-weekly');
    s1b.appendChild(table(['Week of', 'Processed', 'Listed', 'Backlog change', 'Sold (units)', 'Sold (lines)'], D.weekly.slice().reverse().map(function (r) { return [dated(r.weekStart, r.current ? 'this week' : ''), r.processed, r.listed, (r.backlogChange > 0 ? '+' : '') + r.backlogChange, r.soldUnits, r.soldLines]; })));
    s1b.appendChild(csvLink('throughput-weekly.csv', ['Week of', 'Processed', 'Listed', 'Backlog change', 'Sold units', 'Sold lines'], D.weekly.map(function (r) { return [r.weekStart, r.processed, r.listed, r.backlogChange, r.soldUnits, r.soldLines]; })));
    v.appendChild(s1b);

    var f = D.funnel, s3 = sec('Funnel now', f.note, 'sec-funnel');
    s3.appendChild(table(['Stage', 'Count'], [['Processed, not listed', f.processedNotListed], ['Of those, scheduled for later', f.scheduled], ['Needs attention', f.needsAttention], ['Ready for Kendall', f.readyForKendall], ['Ready', f.ready], ['Listed', f.listed], ['Sold (units in history)', f.sold], ['Hidden', f.hidden]], []));
    var m = D.medianDaysToList;
    s3.appendChild(el('p', 'note', m.median == null ? 'Median days from processed to listed: no items were listed in the last 30 days.' : 'Median days from processed to listed: ' + m.median + ' (' + plural(m.count, 'item', 'items') + ' listed in the last 30 days).'));
    v.appendChild(s3);

    var s4 = sec('Stuck: processed, not listed (' + D.stuck.count + ')', 'Oldest first. Days waiting counts from the day it was processed.', 'sec-stuck');
    s4.appendChild(table(['How long', 'Items'], D.ageBuckets.map(function (x) { return [x.label, x.count]; }), []));
    if (!D.stuck.items.length) s4.appendChild(el('p', 'empty', 'Nothing is waiting.'));
    else { s4.appendChild(table(['SKU', 'Title', 'Days waiting'], D.stuck.items.map(function (r) { return [r.sku, r.scheduled ? titled(r.title, r.scheduledFor) : r.title, r.daysWaiting]; }))); if (D.stuck.count > D.stuck.shown) s4.appendChild(el('p', 'note', 'Showing the oldest ' + D.stuck.shown + ' of ' + D.stuck.count + '.')); }
    v.appendChild(s4);
    var s4b = sec('Held: Kendall to set price (' + D.kendallPrice.count + ')', 'Not listed, and no price typed yet.', 'sec-held');
    if (!D.kendallPrice.items.length) s4b.appendChild(el('p', 'empty', 'Nothing is waiting for a price.'));
    else { s4b.appendChild(table(['SKU', 'Title'], D.kendallPrice.items.map(function (r) { return [r.sku, r.title]; }))); if (D.kendallPrice.count > D.kendallPrice.shown) s4b.appendChild(el('p', 'note', 'Showing ' + D.kendallPrice.shown + ' of ' + D.kendallPrice.count + '.')); }
    v.appendChild(s4b);

    var s5 = sec('Reese per day (counts are everyone)', D.reese.whoNotePlain, 'sec-reese');
    s5.appendChild(table(['Day', 'Processed (everyone)', 'Hours', 'Items per hour'], D.reese.days.slice().reverse().map(function (r) { return [r.date, r.processed, r.hours, r.perHour]; })));
    v.appendChild(s5);
    var T = D.trends, s6 = sec('Trends', T.note, 'sec-trends');
    var tr = [['Processed', T.processed], ['Listed', T.listed], ['Sold (units)', T.sold]];
    s6.appendChild(table(['', 'This week', 'Last week, same days', 'Trend', '7-day average'], tr.map(function (x) { return [x[0], x[1].thisWeek, x[1].lastWeekSameDays, x[1].direction, x[1].avg7]; })));
    s6.appendChild(el('p', 'note', 'Last week, whole: processed ' + cellv(T.processed.lastWeekFull) + ', listed ' + cellv(T.listed.lastWeekFull) + ', sold ' + cellv(T.sold.lastWeekFull) + '.'));
    s6.appendChild(el('p', 'note', 'Average a day in the 7 days before those: processed ' + cellv(T.processed.avgPrev7) + ', listed ' + cellv(T.listed.avgPrev7) + ', sold ' + cellv(T.sold.avgPrev7) + '.'));
    v.appendChild(s6);
  }
  fetch('/api/throughput', { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (d) { D = d; render(); }).catch(function (e) { var v = document.getElementById('view'); v.textContent = ''; v.appendChild(el('p', 'empty', 'Could not load the numbers (' + e.message + '). Reload the page.')); });
}

var HELPERS = [barChartSvg, toCsv, planSuggestion];
var CLIENT = HELPERS.map(function (f) { return f.toString(); }).join('\n') + '\n(' + clientMain.toString() + ')();';

var STYLE = '*{box-sizing:border-box}body{font-family:Arial,sans-serif;margin:0;background:#f4f4f4;color:#222}.page{max-width:1000px;margin:0 auto;padding:16px}'
  + '.wrap{overflow-x:auto;background:#fff;border-radius:8px;margin:8px 0}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}th{background:#eceff1}'
  + '.card{background:#fff;border-radius:8px;padding:10px 12px;margin:12px 0}.card h3{margin:0 0 6px}.card h4{margin:12px 0 4px}.card .wrap{margin:8px 0 0}.note{color:#666;font-size:13px;margin:4px 0}.empty{color:#555;padding:6px 0}'
  + '.nw{white-space:nowrap}.sched{color:#6a1b9a;font-weight:bold;font-size:13px}.warn{background:#fff3cd;border:1px solid #ffe08a;border-radius:8px;padding:10px 12px;font-weight:bold;margin:8px 0}'
  + '.callout{background:#e3f2fd;border:1px solid #90caf9;border-radius:8px;padding:10px 12px;margin:8px 0}.calltext{font-size:17px;font-weight:bold;margin:0 0 6px}.callout details{margin-top:6px}.callout summary{cursor:pointer;font-size:13px;color:#455a64}'
  + '.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0}input{padding:10px;font-size:16px;border:1px solid #b0bec5;border-radius:6px;max-width:150px}'
  + '.chip,.btn{padding:10px 14px;border:none;border-radius:6px;background:#455a64;color:#fff;font-size:15px;font-weight:bold;cursor:pointer}.chip.on{background:#1565c0}.btn{background:#1565c0;margin:8px 0}'
  + '.plan{margin:6px 0;font-size:15px}.plan.strong{font-size:17px;font-weight:bold}.grp{margin:8px 0}.grphead{margin:6px 0 0;font-weight:bold}.chart{margin:10px 0}.chart h4{margin:6px 0 2px}.readout{min-height:18px}'
  + '.copytext{white-space:pre-wrap;background:#f4f4f4;border-radius:6px;padding:10px;font-size:13px;margin:8px 0}.csv{display:inline-block;margin-top:8px;font-size:14px}'
  + '.badge{display:inline-block;padding:3px 8px;border-radius:10px;font-size:13px;font-weight:bold;color:#fff;background:#757575;white-space:nowrap}.badge.on-pace,.badge.met{background:#2e7d32}.badge.behind{background:#c62828}'
  + '@media print{body{background:#fff}.no-print,.nav{display:none!important}.wrap{overflow:visible}.card{break-inside:avoid;border:1px solid #ccc}.callout{border:1px solid #999;background:#fff}a{color:#000}}';

function pageHtml(role) {
  var ops = require('./xrt-seller-ops');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Throughput</title>'
    + '<style>' + STYLE + '</style></head><body><div class="page">'
    + '<div class="nav no-print"><p style="margin:0 0 10px;"><a href="/listings2">Back to listings</a></p>' + ops.toolsNav(role || 'admin') + '</div>'
    + '<h1>Throughput</h1><div id="view"><p class="empty">Loading...</p></div><script>' + CLIENT + '</script></div></body></html>';
}

module.exports = { barChartSvg: barChartSvg, toCsv: toCsv, planSuggestion: planSuggestion, CLIENT: CLIENT, pageHtml: pageHtml, STYLE: STYLE };
