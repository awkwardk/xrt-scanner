'use strict';
// Team Wallboard (GET /wallboard, GET /api/wallboard). READ ONLY, for any signed-in employee (staff or admin PIN).
//
// The numbers come from the throughput board's build() (xrt-throughput.js): local files only, no eBay call, nothing written.
// This module keeps only a small payload from that answer: today's processed count and listed this week against their targets,
// items per hour today when hours were typed for today, and when the numbers were made. It never sends the full throughput object.
// No money, no names, no admin links: the page is meant to hang on a TV where anyone on the floor can see it.

var throughput = require('./xrt-throughput');
var profit = require('./xrt-profit');

var DAILY_TARGET = profit.LIST_TARGET;              // 15 a day, the same whole number as the Profit checks page
var WEEKLY_TARGET = throughput.WEEK_QUOTA_STEADY;   // 100 a week, the throughput board's weekly target
var REFRESH_MS = 60000;

function whole(n) { n = Number(n); return isFinite(n) && n > 0 ? Math.round(n) : 0; }

/** The wallboard payload from a throughput build() answer. Only these seven fields, nothing else from the board. */
function payloadFrom(tp) {
  tp = tp || {};
  var today = String(tp.today || '');
  var dayRow = (tp.daily || []).filter(function (r) { return r && r.date === today; })[0];
  var processedToday = whole(dayRow && dayRow.processed);
  var hoursRow = ((tp.reese && tp.reese.days) || []).filter(function (r) { return r && r.date === today; })[0];
  var hours = hoursRow && hoursRow.hours != null ? Number(hoursRow.hours) : null;
  var perHourToday = (hours != null && isFinite(hours) && hours > 0) ? Math.round(processedToday / hours * 10) / 10 : null;
  return {
    today: today,
    processedToday: processedToday,
    dailyTarget: DAILY_TARGET,
    listedThisWeek: whole(tp.quota && tp.quota.listed),
    weeklyTarget: WEEKLY_TARGET,
    perHourToday: perHourToday,
    generatedAt: String(tp.generatedAt || new Date().toISOString())
  };
}

/** Build the payload from the data folder (read only, same inputs and cache as the throughput board). */
function build(opts) {
  return payloadFrom(throughput.build(opts || {}));
}

// ───────────────────────── page ─────────────────────────
// view() runs on the server for the first paint and in the browser on every refresh, so both draw the same thing.

function view(p) {
  function pct(n, t) { if (!(t > 0)) return 0; var v = n / t * 100; return v > 100 ? 100 : (v < 0 ? 0 : Math.round(v * 10) / 10); }
  function clock(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(d) + ' PT'; }
    catch (e) { return ''; }
  }
  if (!p) return { processedText: '- / -', processedPct: 0, processedMet: false, listedText: '- / -', listedPct: 0, listedMet: false, paceText: null, updatedText: '' };
  return {
    processedText: p.processedToday + ' / ' + p.dailyTarget,
    processedPct: pct(p.processedToday, p.dailyTarget),
    processedMet: p.dailyTarget > 0 && p.processedToday >= p.dailyTarget,
    listedText: p.listedThisWeek + ' / ' + p.weeklyTarget,
    listedPct: pct(p.listedThisWeek, p.weeklyTarget),
    listedMet: p.weeklyTarget > 0 && p.listedThisWeek >= p.weeklyTarget,
    paceText: p.perHourToday == null ? null : (p.perHourToday + ' items/hour'),
    updatedText: clock(p.generatedAt) ? ('Last updated ' + clock(p.generatedAt)) : ''
  };
}

function clientMain() {
  var REFRESH = window.XRT_WALLBOARD_REFRESH_MS || 60000;
  function byId(id) { return document.getElementById(id); }
  function meter(key, text, pctVal, met) {
    var m = byId('m-' + key);
    m.querySelector('.fill').style.height = pctVal + '%';
    m.querySelector('.count').textContent = text;
    m.querySelector('.thermo').setAttribute('aria-valuenow', String(pctVal));
    if (met) m.classList.add('met'); else m.classList.remove('met');
  }
  function draw(p) {
    var v = view(p);
    meter('processed', v.processedText, v.processedPct, v.processedMet);
    meter('listed', v.listedText, v.listedPct, v.listedMet);
    var pace = byId('pace');
    if (v.paceText == null) pace.hidden = true;
    else { byId('pace-num').textContent = v.paceText; pace.hidden = false; }
    byId('updated').textContent = v.updatedText;
  }
  function refresh() {
    return fetch('/api/wallboard', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        if (!d || typeof d.processedToday !== 'number' || typeof d.listedThisWeek !== 'number') throw new Error('bad answer');
        draw(d); byId('stale').style.visibility = 'hidden';
      })
      .catch(function () { byId('stale').style.visibility = 'visible'; });
  }
  window.xrtWallboardRefresh = refresh;
  if (!window.XRT_WALLBOARD_HAS_DATA) refresh();
  setInterval(refresh, REFRESH);
}

var CLIENT = view.toString() + '\n(' + clientMain.toString() + ')();';

var STYLE = '*{box-sizing:border-box}html,body{margin:0;padding:0}'
  + 'body{background:#0d1117;color:#f0f3f6;font-family:Arial,Helvetica,sans-serif;min-height:100vh}'
  + '.board{max-width:1800px;margin:0 auto;padding:clamp(12px,2vw,32px);display:flex;flex-direction:column;min-height:100vh}'
  + 'header{text-align:center;margin:0 0 clamp(10px,2vh,28px)}'
  + 'h1{margin:0;font-size:clamp(26px,min(4.5vw,7vh),80px);line-height:1.05;letter-spacing:.5px}'
  + '.sub{margin:4px 0 0;font-size:clamp(15px,min(2.2vw,3.5vh),40px);color:#9fb0c0}'
  + '.meters{display:grid;grid-template-columns:1fr 1fr;gap:clamp(10px,4vw,80px);align-items:start}'
  + '.meter{display:flex;flex-direction:column;align-items:center;min-width:0}'
  + '.meter h2{margin:0 0 clamp(8px,1.5vh,20px);font-size:clamp(18px,min(3vw,4.5vh),52px);text-align:center;line-height:1.1}'
  + '.thermo{position:relative;display:flex;flex-direction:column;align-items:center;--w:clamp(40px,min(5vw,8vh),100px)}'
  + '.tube{position:relative;width:var(--w);height:clamp(150px,36vh,520px);background:#1f2a36;border:4px solid #3a4b5e;border-bottom:none;border-radius:calc(var(--w)/2) calc(var(--w)/2) 0 0;overflow:hidden}'
  + '.fill{position:absolute;left:0;right:0;bottom:0;height:0;background:#ff6b4a;transition:height .8s ease}'
  + '.tube::after{content:"";position:absolute;left:0;right:0;top:0;bottom:0;background:repeating-linear-gradient(to top,transparent 0,transparent calc(10% - 2px),rgba(255,255,255,.18) calc(10% - 2px),rgba(255,255,255,.18) 10%)}'
  + '.bulb{width:calc(var(--w)*1.5);height:calc(var(--w)*1.5);margin-top:-6px;border-radius:50%;background:#ff6b4a;border:4px solid #3a4b5e}'
  + '.met .fill,.met .bulb{background:#3ddc84}'
  + '.count{width:100%;text-align:center;margin-top:clamp(8px,1.5vh,20px);font-size:clamp(32px,min(6.5vw,10vh),120px);font-weight:bold;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}'
  + '.pace{margin:clamp(14px,3vh,40px) 0 0;text-align:center;font-size:clamp(20px,min(3.4vw,5vh),60px);font-weight:bold}'
  + '.pace .lbl{color:#9fb0c0;font-weight:normal}'
  + '.pace[hidden]{display:none}'
  + 'footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 16px;margin-top:auto;padding-top:clamp(12px,2vh,28px);font-size:clamp(13px,1.3vw,22px);color:#8b9bab}'
  + '#stale{visibility:hidden;color:#ffb74d}';

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

function meterHtml(key, title, text, pctVal, met, max) {
  return '<section class="meter' + (met ? ' met' : '') + '" id="m-' + key + '">'
    + '<h2>' + esc(title) + '</h2>'
    + '<div class="thermo" role="meter" aria-label="' + esc(title) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + esc(pctVal) + '">'
    + '<div class="tube"><div class="fill" style="height:' + esc(pctVal) + '%"></div></div><div class="bulb"></div></div>'
    + '<div class="count">' + esc(text) + '</div>'
    + '</section>';
}

/** The whole page. payload may be null (the numbers could not be read); the browser then asks /api/wallboard right away. */
function pageHtml(payload) {
  var v = view(payload || null);
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Team Wallboard</title><style>' + STYLE + '</style></head><body><div class="board">'
    + '<header><h1>Team Wallboard</h1><p class="sub">Daily &amp; Weekly Progress</p></header>'
    + '<main class="meters">'
    + meterHtml('processed', 'Processed today', v.processedText, v.processedPct, v.processedMet)
    + meterHtml('listed', 'Listed this week', v.listedText, v.listedPct, v.listedMet)
    + '</main>'
    + '<p class="pace" id="pace"' + (v.paceText == null ? ' hidden' : '') + '><span class="lbl">Today&#39;s pace:</span> <span id="pace-num">' + esc(v.paceText || '') + '</span></p>'
    + '<footer><span id="updated">' + esc(v.updatedText) + '</span><span id="stale">Could not refresh</span></footer>'
    + '<script>window.XRT_WALLBOARD_HAS_DATA=' + (payload ? 'true' : 'false') + ';' + CLIENT + '</script>'
    + '</div></body></html>';
}

module.exports = {
  build: build, payloadFrom: payloadFrom, view: view, pageHtml: pageHtml, CLIENT: CLIENT, STYLE: STYLE,
  DAILY_TARGET: DAILY_TARGET, WEEKLY_TARGET: WEEKLY_TARGET, REFRESH_MS: REFRESH_MS,
  FIELDS: ['today', 'processedToday', 'dailyTarget', 'listedThisWeek', 'weeklyTarget', 'perHourToday', 'generatedAt']
};
