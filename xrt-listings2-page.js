'use strict';
/**
 * The /listings2 page: one HTML document, phone first (390 px).
 * Rules from docs/LISTING_PAGE_SPEC.md section 4.2:
 *  - two text sizes only (16 px text, 13 px small labels), every tap target at least 44 px
 *  - three status colors (green Ready/Listed, amber Needs attention, gray information). Blue is only the main button. No red.
 *  - no Copy buttons, no duplicate tool links, "Clear page" only inside the Tools menu behind a confirm
 *  - the title is shown letter for letter as saved
 * All numbers come from /api/listings2 (the review record). The page computes nothing itself.
 */

var CSS = [
  '*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}',
  'html{-webkit-text-size-adjust:100%}',
  'body{font:16px/1.35 -apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f2f3f5;color:#1d2125;overflow-x:hidden;overflow-wrap:anywhere}',
  '.small{font-size:13px;line-height:1.3}',
  'button,select,input,textarea{font:inherit;color:inherit}',
  'button{min-height:44px;min-width:44px;border:1px solid #b8bec6;background:#fff;border-radius:8px;padding:0 12px;cursor:pointer}',
  'a{color:#1a5fd0}',
  '.top{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #d9dce1;padding:8px 12px}',
  '.toprow{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px}',
  '.toprow b{font-weight:700}',
  '.livebanner{display:none;background:#fff1d6;color:#7a4a00;border-top:1px solid #e3c88d;border-bottom:1px solid #e3c88d;padding:8px 12px;align-items:center;justify-content:space-between;gap:8px;font-weight:700}',
  '.livebanner.on{display:flex}',
  '.livebanner button{min-height:44px;background:#fff;border-color:#d9b36a;flex:0 0 auto}',
  '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
  '.chip{min-height:44px;border-radius:22px;padding:0 12px}',
  '.chip.on{background:#1d2125;color:#fff;border-color:#1d2125}',
  '.menu{position:relative}',
  '.menubox{position:absolute;right:0;top:48px;z-index:9;background:#fff;border:1px solid #b8bec6;border-radius:8px;min-width:200px;display:none;padding:4px;max-height:calc(100vh - 72px);max-height:calc(100dvh - 72px);overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}',
  '.menubox hr{border:0;border-top:1px solid #d9dce1;margin:4px 0}',
  '.menubox.open{display:block}',
  '.menubox a,.menubox button{display:flex;align-items:center;min-height:44px;width:100%;padding:0 10px;border:0;background:none;text-align:left;text-decoration:none;color:#1d2125;border-radius:6px}',
  '.menubox a:active,.menubox button:active{background:#eceef1}',
  '.wrap{padding:10px 12px 90px;max-width:560px;margin:0 auto}',
  '.card{background:#fff;border:1px solid #d9dce1;border-radius:12px;margin-bottom:12px;overflow:hidden}',
  '.photo{position:relative;background:#e4e6ea;aspect-ratio:16/9;width:100%}',
  '.photo img{width:100%;height:100%;object-fit:cover;display:block}',
  '.photo .nophoto{display:flex;align-items:center;justify-content:center;height:100%;color:#5f6670}',
  '.sel{position:absolute;left:4px;top:4px;background:#fff;border-radius:8px;width:44px;height:44px;display:flex;align-items:center;justify-content:center}',
  '.sel input{width:24px;height:24px}',
  '.sec{padding:6px 12px;border-top:1px solid #eceef1}',
  '.prlink{display:inline-flex;align-items:center;min-height:44px;margin-left:6px}',
  '.sec:first-of-type{border-top:0}',
  '.row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}',
  '.row .grow{flex:1;min-width:0}',
  '.title{font-weight:700;display:inline}',
  '.titlewrap{display:block;padding:2px 0;cursor:pointer}',
  '.editlink{color:#1a5fd0;font-size:13px;margin-left:6px}',
  '.lab{color:#5f6670;font-size:13px}',
  '.val{font-weight:700}',
  '.edit{min-height:44px;min-width:60px;color:#1a5fd0;background:#fff;border-color:#c8d3e6}',
  '.status{display:flex;align-items:center;gap:8px;padding:8px 12px;font-weight:700}',
  '.statusrow{display:flex;align-items:center;gap:8px;padding-right:12px}',
  '.statusrow.needs_attention{background:#fff1d6}',
  '.statusrow.ready,.statusrow.ready_for_kendall{background:#e6f4ea}',
  '.statusrow .status{flex:1 1 auto;background:transparent!important}',
  '.statusrow button{flex:0 0 auto;font-size:13px;padding:0 10px}',
  '.status a{display:inline-flex;align-items:center;min-height:44px;min-width:44px}',
  '.status.ready,.status.listed{background:#e6f4ea;color:#14602b}',
  '.status.needs_attention{background:#fff1d6;color:#7a4a00}',
  '.status.ready_for_kendall{background:#e6f4ea;color:#14602b}',
  '.info{background:#eceef1;color:#3d444d;padding:8px 12px;font-size:13px}',
  '.reasons{background:#fff8e8;color:#5c3a00;padding:6px 12px 10px}',
  '.reasons li{margin:6px 0 0 18px}',
  '.reasons button{min-height:44px;margin:4px 6px 0 0;background:#fff;border-color:#d9b36a}',
  '.actions{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px}',
  '.actions button{flex:1 1 0;font-size:13px;padding:0 6px}',
  'button.approvebtn{background:#1f7a3a;color:#fff;border-color:#1f7a3a;font-weight:700}',
  'button.main{background:#1a5fd0;color:#fff;border-color:#1a5fd0;font-weight:700;font-size:16px;flex-basis:100%}',
  'button.main[disabled]{background:#9db5db;border-color:#9db5db}',
  '.note{padding:8px 12px;font-size:13px;color:#3d444d;background:#eceef1}',
  '.details{display:none;padding:10px 12px;border-top:1px solid #eceef1}',
  '.details.open{display:block}',
  '.details h4{font-size:16px;margin:10px 0 4px}',
  '.details table{width:100%;border-collapse:collapse}',
  '.details td{padding:3px 0;vertical-align:top;font-size:13px}',
  '.details td:first-child{color:#5f6670;width:38%;padding-right:8px}',
  '.desc{font-size:13px;overflow-wrap:anywhere}',
  '.desc h3{font-size:13px;margin:8px 0 2px}',
  '.desc ul{margin-left:18px}',
  '.descbox{padding:6px 12px 10px;border-top:1px solid #eceef1}',
  '.descbox .deschead{display:flex;align-items:center;justify-content:space-between;gap:8px}',
  '.descbox .desc{margin-top:4px;line-height:1.35}',
  '.descbox .desc *{font-size:inherit;max-width:100%}',
  '.descbox .desc p{margin:0 0 6px}',
  '.descbox .desc table{display:block;overflow-x:auto}',
  '.descedit .rich{height:55vh;min-height:360px;overflow-y:auto;-webkit-overflow-scrolling:touch;border:1px solid #b8bec6;border-radius:8px;padding:10px 12px;font-size:16px;line-height:1.45;background:#fff;outline:none;overflow-wrap:anywhere}',
  '.descedit .rich:focus{border-color:#1a5fd0}',
  '.descedit .rich *{font-size:inherit;max-width:100%}',
  '.descedit .rich h1,.descedit .rich h2,.descedit .rich h3,.descedit .rich h4,.descedit .rich h5,.descedit .rich h6{font-weight:700;margin:10px 0 4px}',
  '.descedit .rich p{margin:0 0 8px}',
  '.descedit .rich ul,.descedit .rich ol{margin:0 0 8px 22px}',
  '.descedit .rich table{border-collapse:collapse;display:block;overflow-x:auto}',
  '.descedit .rich td,.descedit .rich th{border:1px solid #d9dce1;padding:4px}',
  '.descedit #descnote{margin-top:6px}',
  '.photos{display:none;padding:8px 12px;gap:6px;overflow-x:auto;border-top:1px solid #eceef1}',
  '.photos.open{display:flex}',
  '.thumb{flex:0 0 auto;width:96px}',
  '.thumb img{width:96px;height:72px;object-fit:cover;border-radius:6px;display:block}',
  '.thumb div{display:flex;gap:4px;margin-top:2px}',
  '.thumb button{min-width:44px;padding:0}',
  '.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #d9dce1;padding:8px 12px;display:none;z-index:6}',
  '.bar.on{display:block}',
  '.bar button{width:100%}',
  '.bar button+button{margin-top:6px}',
  '.listrow{flex:1 0 100%;display:flex;gap:8px}',
  '.listrow button[data-act="list"]{flex:1 1 0}',
  '.listrow button[data-act="schedtoggle"]{flex:0 0 auto;min-width:96px}',
  '.barrow{display:flex;gap:6px}',
  '.barrow button{flex:1 1 0;min-width:0;margin-top:0!important;padding:0 6px}',
  '.schedwrap{display:none;margin-bottom:6px}',
  '.schedwrap label{display:block;font-size:13px;margin-bottom:2px}',
  '.schedwrap input,.schedrow input{width:100%;min-width:0;min-height:44px;border:1px solid #b8bec6;border-radius:8px;padding:6px 8px;box-sizing:border-box}',
  '.schedrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:0 12px 10px}',
  '.schedrow label{flex:1 0 100%;font-size:13px}',
  '.schedrow input{flex:1 1 150px}',
  '.schedrow button{flex:0 0 auto;min-width:96px}',
  '.schednote{font-size:13px;line-height:1.3;color:#4a148c;padding:0 12px 8px}',
  '#selall{min-height:44px;border-radius:22px;padding:0 14px;margin-top:6px}',
  '#selall.on{background:#1d2125;color:#fff;border-color:#1d2125}',
  '.sel.hide{left:auto;right:4px}',
  '.veil{position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;z-index:20;align-items:flex-end;justify-content:center}',
  '.veil.open{display:flex}',
  '.sheet{background:#fff;width:100%;max-width:560px;max-height:90vh;overflow:auto;border-radius:14px 14px 0 0;padding:14px 12px}',
  '.sheet h3{font-size:16px;margin-bottom:8px}',
  '.sheet label{display:block;margin:8px 0 2px}',
  '.sheet input,.sheet select,.sheet textarea{width:100%;min-height:44px;border:1px solid #b8bec6;border-radius:8px;padding:8px}',
  '.sheet textarea{min-height:120px}',
  '.sheet .two{display:flex;gap:8px}',
  '.sheet .btns{display:flex;gap:8px;margin-top:12px}',
  '.sheet .btns button{flex:1}',
  '.sheet pre{font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere;background:#eceef1;padding:8px;border-radius:8px}',
  '.sheet .err{background:#fff1d6;color:#7a4a00;padding:8px;border-radius:8px;margin-top:8px}',
  '.thumbs{display:flex;gap:6px;overflow-x:auto;padding:6px 12px 2px;border-top:1px solid #eceef1}',
  '.th{position:relative;flex:0 0 auto;width:64px;height:64px;min-width:64px;min-height:64px;padding:0;border-radius:6px;overflow:hidden;background:#e4e6ea}',
  '.addtile{flex:0 0 auto;width:64px;height:64px;min-width:64px;min-height:64px;box-sizing:border-box;border-radius:6px;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px dashed #8a929c;background:#f4f6f8;color:#1a5fd0;font-size:16px;line-height:16px;font-weight:700;cursor:pointer}',
  '.addtile span{font-size:13px;line-height:14px;text-align:center}',
  '.th img{width:100%;height:100%;object-fit:cover;display:block}',
  '.th b{position:absolute;left:0;right:0;bottom:0;background:rgba(29,33,37,.85);color:#fff;font-size:13px;line-height:16px;text-align:center}',
  '.thcount{padding:2px 12px 6px;color:#5f6670;font-size:13px}',
  '.veil.full{align-items:stretch}',
  '.veil.full .sheet{max-width:none;max-height:none;height:100%;border-radius:0}',
  '.srow{padding:8px 0;border-top:1px solid #eceef1}',
  '.srow .nm{font-weight:700}',
  '.stags span{display:inline-block;background:#eceef1;color:#3d444d;border-radius:10px;padding:0 8px;font-size:13px;margin:2px 4px 0 0}',
  '.srow .line{display:flex;gap:8px;align-items:center}',
  '.srow .line input,.srow .line select{flex:1;min-width:0}',
  '.srow .cc{font-size:13px;color:#5f6670}',
  '.srow .cc.over{color:#7a4a00;font-weight:700}',
  '.sticky{position:sticky;bottom:0;background:#fff;padding-top:8px}',
  '.prow{display:flex;align-items:center;gap:6px;padding:6px 0;border-top:1px solid #eceef1}',
  '.prow img{width:56px;height:56px;object-fit:cover;border-radius:6px;flex:0 0 auto}',
  '.prow .grow{flex:1;min-width:40px}',
  '.prow button{min-width:44px;padding:0 6px}',
  '.drag{display:inline-flex;touch-action:none;cursor:grab;user-select:none}',
  '.prow.dragging{background:#eaf1fc}',
  '.viewer{position:fixed;inset:0;background:#000;z-index:30;display:none;flex-direction:column}',
  '.viewer.open{display:flex}',
  '.viewer .vtitle{color:#fff;padding:8px 12px;font-size:13px}',
  '.viewer .vimg{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;touch-action:pan-y}',
  '.viewer .vimg img{max-width:100%;max-height:100%;object-fit:contain}',
  '.viewer .vbar{display:flex;flex-wrap:wrap;gap:6px;padding:8px;background:#1d2125}',
  '.viewer .vbar button{flex:1 1 30%;color:#fff;background:#2e343a;border-color:#4a525a;font-size:13px}',
  '.veil{z-index:40}',
  '.empty{padding:24px 12px;text-align:center;color:#5f6670}'
].join('');

var CLIENT = String(function () {
  var ROLE = window.__ROLE__;
  var state = { items: [], counts: {}, settings: {}, filter: 'all', open: {}, selected: {}, hideSel: {}, busy: {}, bulk: null, viewer: null, schedAt: {} };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function money(n) { return '$' + Number(n || 0).toFixed(2); }
  // ───── scheduling (Pacific pickers; the server gets and checks a UTC time) ─────
  var PT = 'America/Los_Angeles', SCHED_MAX_DAYS = 21;
  function ptParts(ms) {
    var f = new Intl.DateTimeFormat('en-US', { timeZone: PT, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    var o = {}; f.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
    if (o.hour === '24') o.hour = '00';
    return o;
  }
  function ptInputValue(ms) { var o = ptParts(ms); return o.year + '-' + o.month + '-' + o.day + 'T' + o.hour + ':' + o.minute; }
  function ptOffset(ms) { var o = ptParts(ms); return Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) - Math.floor(ms / 1000) * 1000; }
  // a picker value ("2026-12-20T09:00", read as Pacific wall time) to a UTC ISO string
  function pacificToIso(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v || '')); if (!m) return null;
    var wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), g = wall;
    for (var i = 0; i < 3; i++) g = wall - ptOffset(g);
    return new Date(g).toISOString();
  }
  function fmtPacific(iso) {
    try { return new Date(iso).toLocaleString('en-US', { timeZone: PT, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); } catch (e) { return String(iso); }
  }
  function schedBounds() { var n = Date.now(); return { min: ptInputValue(n), max: ptInputValue(n + SCHED_MAX_DAYS * 86400000) }; }
  // the same rules the server applies; the server still decides
  function checkSched(v) {
    if (!v) return { error: 'Pick a date and time first (Pacific).' };
    var iso = pacificToIso(v), ms = iso ? Date.parse(iso) : NaN;
    if (isNaN(ms)) return { error: 'That is not a valid date and time.' };
    if (ms <= Date.now() + 60000) return { error: 'That time is in the past. Pick a time in the future.' };
    if (ms > Date.now() + SCHED_MAX_DAYS * 86400000) return { error: 'eBay only lets a listing be scheduled up to ' + SCHED_MAX_DAYS + ' days ahead.' };
    return { iso: iso };
  }
  function api(method, url, body) {
    return fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (j) { j.__status = r.status; return j; }); });
  }
  function load() {
    return api('GET', '/api/listings2').then(function (d) {
      if (!d.success) { $('#list').innerHTML = '<div class="empty">' + esc(d.error || 'Could not load listings.') + '</div>'; return; }
      state.items = d.items; state.counts = d.counts; state.settings = d.settings; render();
    });
  }
  function find(sku) { return state.items.filter(function (i) { return String(i.sku) === String(sku); })[0]; }

  // A clear banner at the top while live sending is on. It stays on until Kendall turns it off.
  function paintBanner() {
    var b = document.getElementById('livebanner'); if (!b) return;
    var on = !!state.settings.live_send;
    b.classList.toggle('on', on);
    if (!on) return;
    document.getElementById('livetext').textContent = 'Live sending ON. List on eBay puts real listings on eBay. It stays on until you turn it off.';
    var off = document.getElementById('liveoff'); if (off) off.style.display = ROLE === 'admin' ? '' : 'none';
  }
  var liveoffBtn = document.getElementById('liveoff');
  if (liveoffBtn) liveoffBtn.onclick = function () { api('POST', '/api/listings2/settings', { live_send: false }).then(function () { load(); }); };

  function chips() {
    var c = state.counts, defs = [['all', 'All'], ['needs_attention', 'Needs attention'], ['ready_for_kendall', 'Ready for Kendall'], ['ready', 'Ready'], ['listed', 'Listed'], ['scheduled', 'Scheduled'], ['live_issues', 'Live issues']];
    $('#chips').innerHTML = defs.map(function (d) {
      return '<button class="chip' + (state.filter === d[0] ? ' on' : '') + '" data-filter="' + d[0] + '">' + d[1] + ' ' + (c[d[0]] || 0) + '</button>';
    }).join('');
    $('#count').textContent = 'Listings (' + (c.all || 0) + ')' + (c.scheduled ? ' - ' + c.scheduled + ' scheduled' : '');
  }

  function lotButtons(it, x) {
    if (!(x.button && x.button.kind === 'lot_choices')) return '';
    if (ROLE !== 'admin' && it.status === 'listed') return '';
    return (x.button.choices || []).map(function (n) { return '<button data-act="lot" data-sku="' + it.sku + '" data-n="' + n + '">Use ' + n + ' (lot size ' + it.lot.lot_size + ' -> ' + n + ')</button>'; }).join('');
  }
  function reasonsHtml(it) {
    var listed = it.status === 'listed';
    var r = listed ? (it.live_issues || []) : (it.attention || []);
    if (!r.length) return '';
    var shown = state.open[it.sku + ':more'] ? r : r.slice(0, 3);
    var canTouch = !(listed && ROLE !== 'admin');
    var li = shown.map(function (x) {
      var btn = '';
      var src = listed ? (it.attention || []).filter(function (a) { return a.code === x.code; })[0] : x;
      if (src && src.button && canTouch) {
        if (src.button.kind === 'lot_choices') btn = lotButtons(it, src);
        if (src.button.kind === 'add_closing') btn = '<button data-act="add_closing" data-sku="' + it.sku + '">Add the closing line</button>';
        if (src.button.kind === 'pending_change') btn = '<button data-act="use_change" data-sku="' + it.sku + '">Use the change</button><button data-act="keep_mine" data-sku="' + it.sku + '">Keep mine</button>';
      }
      return '<li>' + esc(x.text) + btn + '</li>';
    }).join('');
    var more = r.length > 3 && !state.open[it.sku + ':more'] ? '<button data-act="more" data-sku="' + it.sku + '">+' + (r.length - 3) + ' more</button>' : '';
    return '<div class="reasons" id="' + (listed ? 'liveissues_' : 'reasons_') + it.sku + '"><ul>' + li + '</ul>' + more + '</div>';
  }
  // what eBay has vs the app, for a listed card
  function liveFlagHtml(it) {
    var lv = it.live; if (!lv) return '';
    if (!lv.compared) return '<div class="info" id="liveflag_' + it.sku + '">' + esc(lv.compared_text) + '</div>';
    var when = lv.baseline === 'snapshot' ? ' eBay was read ' + esc((lv.snapshot_at || '').slice(0, 16).replace('T', ' ')) + ' UTC.' : ' Compared with the copy the app sent.';
    if (lv.differs) return '<div class="reasons" id="liveflag_' + it.sku + '"><b>' + esc(lv.flag) + '</b><div class="small">' + when + '</div></div>';
    return '<div class="info" id="liveflag_' + it.sku + '">Matches eBay.' + when + '</div>';
  }

  function sendErrorHtml(it) {
    var e = it.last_send_error;
    if (!e) return '';
    return '<div class="reasons" id="senderr_' + it.sku + '"><b>' + (e.kind === 'price' ? 'eBay did not take the new price' : 'eBay did not list it') + '</b><div>eBay said: ' + esc(e.message) + '</div><div class="small">Nothing on this listing was changed.</div></div>';
  }

  function statusHtml(it) {
    var t = it.status_label;
    if (it.status === 'needs_attention') t += ' (' + it.attention.length + ')';
    if (it.status === 'listed' && it.listed) t = 'Listed. <a href="' + esc(it.listed.url) + '" target="_blank" rel="noopener">eBay item ' + esc(it.listed.item_id) + '</a>';
    if (it.status === 'listed' && it.listed && it.scheduled_for) {
      var past = Date.parse(it.scheduled_for) <= Date.now();
      t = (past ? 'Scheduled start was ' : 'Scheduled for ') + esc(fmtPacific(it.scheduled_for)) + '. <a href="' + esc(it.listed.url) + '" target="_blank" rel="noopener">eBay item ' + esc(it.listed.item_id) + '</a>';
    }
    if (it.status === 'ready_for_kendall' && it.approval && it.approval.sent_by) t += ' (' + esc(it.approval.sent_by) + ')';
    var line = '<div class="status ' + it.status + '">' + (it.status === 'listed' ? t : esc(t).replace(/&amp;/g, '&')) + '</div>';
    // Approve (mark Ready) and Regenerate sit beside the status, so the card does not grow a row. Never on a listed card.
    var btns = '';
    if (it.status !== 'listed') {
      if (ROLE === 'admin' && it.status === 'needs_attention' && it.can_approve) btns += '<button class="approvebtn" data-act="approve_ready" data-sku="' + it.sku + '" aria-label="Approve and mark Ready">Approve</button>';
      if (it.can_regenerate) btns += '<button data-act="regen" data-sku="' + it.sku + '">Regenerate</button>';
    }
    if (it.status === 'listed' && it.scheduled_for) line += '<div class="schednote" id="schednote_' + it.sku + '">To reschedule or cancel this listing, use your scheduled items in My eBay. This page does not change a scheduled listing.</div>';
    return btns ? '<div class="statusrow ' + it.status + '">' + line + btns + '</div>' : line;
  }

  // Schedule on eBay: a Schedule button on an unlisted card that can be listed. It opens a Pacific picker (kept closed so the card stays short).
  function schedBtn(it, blocked) {
    if (blocked || it.protected) return '';                       // a card that cannot be listed cannot be scheduled
    return '<button data-act="schedtoggle" data-sku="' + it.sku + '" aria-expanded="' + (state.open[it.sku + ':sched'] ? 'true' : 'false') + '">Schedule</button>';
  }
  function schedRow(it) {
    if (!state.open[it.sku + ':sched'] || it.protected || it.status === 'listed') return '';
    var b = schedBounds();
    return '<div class="schedrow"><label for="schedat_' + it.sku + '">Start on eBay at (Pacific time)</label>'
      + '<input type="datetime-local" id="schedat_' + it.sku + '" data-schedat="' + it.sku + '" min="' + b.min + '" max="' + b.max + '" value="' + esc(state.schedAt[it.sku] || '') + '">'
      + '<button class="main" data-act="schedule" data-sku="' + it.sku + '">Schedule on eBay</button></div>';
  }
  function buttonsHtml(it) {
    var s = it.status, a = '';
    var l2 = state.settings;
    if (s === 'listed') {
      if (ROLE === 'admin' && it.live && it.live.differs) a += '<button class="main" data-act="update" data-sku="' + it.sku + '">Update on eBay</button>';
      a += '<button data-act="preview" data-sku="' + it.sku + '">Preview what was sent</button>';
      if (ROLE === 'admin') a += '<button data-act="compare" data-sku="' + it.sku + '">Compare with eBay</button>';
    } else {
      a += '<button data-act="preview" data-sku="' + it.sku + '">Preview what eBay gets</button>';
      var blocks = (it.attention || []).some(function (r) { return r.blocking; });
      if (ROLE === 'admin') {
        if (s === 'ready_for_kendall') a += '<button data-act="approve" data-sku="' + it.sku + '">Approve</button><button data-act="sendback" data-sku="' + it.sku + '">Send back</button>';
        a = '<div class="listrow"><button class="main" data-act="list" data-sku="' + it.sku + '"' + (blocks ? ' disabled' : '') + '>List on eBay</button>' + schedBtn(it, blocks) + '</div>' + a;
      } else if (l2.reese_can_list && s === 'ready') {
        a = '<div class="listrow"><button class="main" data-act="list" data-sku="' + it.sku + '">List on eBay</button>' + schedBtn(it, false) + '</div>' + a;
      } else if (s === 'ready_for_kendall') {
        a = '<button class="main" data-act="list" data-sku="' + it.sku + '" disabled>Waiting for Kendall\'s approval</button>' + a;
      } else {
        a = '<button class="main" data-act="rfk" data-sku="' + it.sku + '"' + (it.can_send_for_approval ? '' : ' disabled') + '>Ready for Kendall</button>' + a;
      }
    }
    a += '<button data-act="details" data-sku="' + it.sku + '">Details</button><button data-act="photos" data-sku="' + it.sku + '">Photos</button><button data-act="dots" data-sku="' + it.sku + '" aria-label="More">...</button>';
    return '<div class="actions">' + a + '</div>' + schedRow(it);
  }

  function detailsHtml(it) {
    var rows = function (pairs) { return '<table>' + pairs.filter(Boolean).map(function (p) { return '<tr><td>' + esc(p[0]) + '</td><td>' + p[1] + '</td></tr>'; }).join('') + '</table>'; };
    var w = it.weight;
    var h = '<h4>Price</h4>' + rows([
      ['Where it came from', esc(it.price.note)],
      it.price.adjusted_note ? ['Adjusted', esc(it.price.adjusted_note)] : null,
      it.price.estimate_from != null ? ['Estimate it started from', money(it.price.estimate_from)] : null,
      ['Auto-accept', esc(it.auto_accept.source_text) + ' (calculated)']
    ]);
    h += '<h4>Weight</h4>' + rows([
      ['Scale reading', w.scale_text ? esc(w.scale_text) : 'none saved'],
      ['Padding rule', esc(w.padding_rule || '')],
      ['Packed weight', esc(w.packed_text) + (w.source === 'actual_package' ? ' (set by you)' : '')],
      ['Shipping', it.shipping ? esc(it.shipping.reason) : ''],
      ['Box', esc(it.box.text) + (it.box.set_by_you ? ' (set by you)' : '')],
      it.box.pick_label ? ['Box pick', esc(it.box.pick_label)] : null
    ]);
    h += '<h4>Listing</h4>' + rows([
      ['Condition', esc(it.condition.label)],
      ['Test level', it.test_level && it.test_level.stored ? esc(it.test_level.label) : 'Not picked (old item)'],
      ['Lot size', String(it.lot.lot_size) + ' (quantity ' + it.lot.quantity + ')'],
      ['Shelf', esc(it.shelf)],
      ['Category', esc(it.category_id)]
    ]);
    var canEditSpec = !(it.status === 'listed' && ROLE !== 'admin');
    h += '<h4>Item specifics</h4><p class="small">' + (it.specifics_checked ? 'Checked with eBay. ' : 'Not checked with eBay yet. ') + (it.specifics_missing.length ? esc("Couldn't find: " + it.specifics_missing.join(', ')) : '') + '</p>';
    if (it.lot_size_specific && it.lot_size_specific.text) h += '<p class="small" id="lotspec_' + it.sku + '">' + esc(it.lot_size_specific.text) + '</p>';
    var shownSpecs = (it.specifics_rows || []).filter(function (r) { return r.value; });
    if (shownSpecs.length) h += rows(shownSpecs.map(function (r) { return [r.name, esc(r.value) + (r.tags.length ? ' <span class="lab">(' + esc(r.tags.join(', ')) + ')</span>' : '')]; }));
    if (canEditSpec) h += '<div class="actions"><button data-act="editspec" data-sku="' + it.sku + '">Edit item specifics</button><button data-act="specifics" data-sku="' + it.sku + '">Check item specifics with eBay</button></div>';
    h += '<h4>Description</h4><div class="desc">' + (it.description_html || '') + '</div>';
    if (it.description_problems && it.description_problems.length) h += '<p class="small">' + it.description_problems.map(esc).join(' ') + '</p>';
    h += '<h4>Condition text</h4><p class="small">' + esc(it.condition.text) + '</p>';
    if (it.comps.sold.length || it.comps.asking.length) {
      h += '<h4>Comparable listings (information only)</h4><p class="small">' + it.comps.sold.concat(it.comps.asking).slice(0, 8).map(function (c) { return esc(c.title) + ' ' + money(c.total != null ? c.total : c.price); }).join('<br>') + '</p>';
    }
    if (it.edit_history.length) h += '<h4>Who changed what</h4><p class="small">' + it.edit_history.slice(-8).map(function (e) { return esc((e.at || '').slice(0, 16).replace('T', ' ')) + ' ' + esc(e.by || '') + ': ' + esc(e.field); }).join('<br>') + '</p>';
    return h;
  }

  // The full eBay description, on every card, for both roles. The same description_html that Preview what eBay gets shows
  // (the payload sends it as is). Never cut short. Only script/iframe/object/embed tags and on...= attributes are left out
  // of what the page draws; the server takes those out on save as well.
  function cleanDesc(html) {
    var h = String(html == null ? '' : html), prev;
    do {
      prev = h;
      h = h.replace(/<(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<\/?(script|iframe|object|embed)\b[^>]*>/gi, '')
        .replace(/(<[a-z][^>]*?)\s+on[a-z0-9_:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '$1');
    } while (h !== prev);
    return h;
  }
  function descHasContent(html) {
    var h = String(html == null ? '' : html);
    if (/<img\b/i.test(h)) return true;
    return h.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').trim() !== '';
  }
  // Same rule as the card's other edit buttons, and never on a protected card.
  function canEditDesc(it) { return (it.status !== 'listed' || ROLE === 'admin') && !it.protected; }
  function descBoxHtml(it) {
    var d = it.description_html || '';
    return '<div class="descbox" id="descbox_' + it.sku + '"><div class="deschead"><div class="lab" id="desclab_' + it.sku + '">eBay description (what buyers will see)</div>'
      + (canEditDesc(it) ? '<button class="edit" data-act="editdesc" data-sku="' + it.sku + '">Edit</button>' : '') + '</div>'
      + (d ? '<div class="desc" id="desc_' + it.sku + '">' + cleanDesc(d) + '</div>' : '<div class="lab" id="desc_' + it.sku + '">No description saved yet.</div>')
      + '</div>';
  }
  // Browser-made editor markup back into the tags the writer uses: <h3>/<p>/<ul>/<li>, <b>, <br>, tables.
  // <div> lines become <p>, empty lines and stray <br>s between sections go, top-level text is put in <p>,
  // <span>/<font> are unwrapped (bold or italic styling kept as <b>/<i>), and only safe attributes are kept.
  var D_DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, TEMPLATE: 1, META: 1, LINK: 1, TITLE: 1, HEAD: 1, NOSCRIPT: 1 };
  var D_INLINE = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, SUB: 1, SUP: 1, SMALL: 1, CODE: 1, A: 1 };
  var D_BLOCK = { P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, UL: 1, OL: 1, TABLE: 1, BLOCKQUOTE: 1, PRE: 1, HR: 1 };
  var D_LINEBLOCK = { DIV: 1, SECTION: 1, ARTICLE: 1, HEADER: 1, FOOTER: 1, MAIN: 1, ASIDE: 1, NAV: 1, CENTER: 1, FIGURE: 1, FIGCAPTION: 1, ADDRESS: 1, DL: 1, DT: 1, DD: 1, LI: 1 };
  function normDesc(root) {
    var escT = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;'); };
    var escA = function (s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); };
    var at = function (n, name, ok) { var v = n.getAttribute(name); return v != null && v !== '' && (!ok || ok.test(v)) ? ' ' + name + '="' + escA(v) + '"' : ''; };
    var attrsOf = function (n) {
      var t = n.tagName;
      if (t === 'A') return at(n, 'href', /^(https?:|mailto:|#|\/)/i) + at(n, 'target') + at(n, 'rel');
      if (t === 'IMG') return at(n, 'src', /^(https?:|\/)/i) + at(n, 'alt') + at(n, 'width') + at(n, 'height');
      if (t === 'TD' || t === 'TH') return at(n, 'colspan') + at(n, 'rowspan') + at(n, 'align') + at(n, 'valign') + at(n, 'width');
      if (t === 'TABLE') return at(n, 'border') + at(n, 'cellpadding') + at(n, 'cellspacing') + at(n, 'width');
      return '';
    };
    var has = function (h) { return /<img\b/i.test(h) || h.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '') !== ''; };
    var trimBr = function (h) { return h.replace(/^(\s|<br>)+/, '').replace(/(\s|<br>)+$/, ''); };
    function inl(el) {
      var out = '', afterBlock = false;
      Array.prototype.forEach.call(el.childNodes, function (n) {
        var piece = '', isBlock = false;
        if (n.nodeType === 3) piece = escT(n.nodeValue);
        else if (n.nodeType === 1 && !D_DROP[n.tagName]) {
          var t = n.tagName;
          if (t === 'BR') piece = '<br>';
          else if (t === 'IMG') { var ia = attrsOf(n); piece = / src=/.test(ia) ? '<img' + ia + '>' : ''; }
          else if (t === 'A' && !attrsOf(n)) piece = inl(n);              // a link with no safe address keeps only its words
          else if (D_INLINE[t]) { var c = inl(n); if (has(c) || /<br>/.test(c)) piece = '<' + t.toLowerCase() + attrsOf(n) + '>' + c + '</' + t.toLowerCase() + '>'; }
          else if (D_BLOCK[t]) { piece = blk(n); isBlock = true; }
          else if (D_LINEBLOCK[t]) { var c3 = trimBr(inl(n)); if (has(c3)) { piece = (out && !/<br>$|<\/(p|h\d|ul|ol|table|blockquote|pre)>$|<hr>$/.test(out) ? '<br>' : '') + c3; isBlock = true; } }
          else {
            var c2 = inl(n), st = n.style || {};
            if (has(c2) && st.fontStyle === 'italic') c2 = '<i>' + c2 + '</i>';
            if (has(c2) && /^(bold|bolder|[6-9]00)$/.test(String(st.fontWeight))) c2 = '<b>' + c2 + '</b>';
            piece = c2;
          }
        }
        if (!piece) return;
        if (afterBlock && !isBlock && !/^<br>/.test(piece) && out && !/<\/(p|h\d|ul|ol|table|blockquote|pre)>$|<hr>$/.test(out)) out += '<br>';
        out += piece; afterBlock = isBlock;
      });
      return out;
    }
    function cells(row) {
      return Array.prototype.map.call(row.children, function (c) {
        if (c.tagName !== 'TD' && c.tagName !== 'TH') return '';
        var tg = c.tagName.toLowerCase(); return '<' + tg + attrsOf(c) + '>' + trimBr(inl(c)) + '</' + tg + '>';
      }).join('');
    }
    function rows(sec) {
      return Array.prototype.map.call(sec.children, function (r) { return r.tagName === 'TR' ? '<tr>' + cells(r) + '</tr>' : ''; }).join('');
    }
    function blk(n) {
      var t = n.tagName, tg = t.toLowerCase();
      if (t === 'HR') return '<hr>';
      if (/^H[1-6]$/.test(t) || t === 'P') { var c = trimBr(inl(n)); return has(c) ? '<' + tg + '>' + c + '</' + tg + '>' : ''; }
      if (t === 'PRE') { var cp = inl(n); return has(cp) ? '<pre>' + cp + '</pre>' : ''; }
      if (t === 'BLOCKQUOTE') { var q = top(n); return q ? '<blockquote>' + q + '</blockquote>' : ''; }
      if (t === 'UL' || t === 'OL') {
        var items = Array.prototype.map.call(n.childNodes, function (li) {
          if (li.nodeType === 3) return has(escT(li.nodeValue)) ? '<li>' + escT(li.nodeValue).trim() + '</li>' : '';
          if (li.nodeType !== 1 || D_DROP[li.tagName]) return '';
          if (li.tagName === 'UL' || li.tagName === 'OL') return blk(li);
          var c = trimBr(inl(li)); return has(c) ? '<li>' + c + '</li>' : '';
        }).join('');
        return items ? '<' + tg + '>' + items + '</' + tg + '>' : '';
      }
      if (t === 'TABLE') {
        var body = Array.prototype.map.call(n.children, function (s) {
          if (s.tagName === 'THEAD' || s.tagName === 'TBODY' || s.tagName === 'TFOOT') return '<' + s.tagName.toLowerCase() + '>' + rows(s) + '</' + s.tagName.toLowerCase() + '>';
          if (s.tagName === 'TR') return '<tr>' + cells(s) + '</tr>';
          if (s.tagName === 'CAPTION') return '<caption>' + trimBr(inl(s)) + '</caption>';
          return '';
        }).join('');
        return '<table' + attrsOf(n) + '>' + body + '</table>';
      }
      return '';
    }
    // the top level: blocks as they are, runs of loose text/inline become <p> (a blank line, <br><br>, starts a new one)
    function top(el) {
      var out = '', run = '';
      var flush = function () {
        run.split(/(?:<br>\s*){2,}/).forEach(function (p) { p = trimBr(p); if (has(p)) out += '<p>' + p + '</p>'; });
        run = '';
      };
      Array.prototype.forEach.call(el.childNodes, function (n) {
        if (n.nodeType === 1 && D_DROP[n.tagName]) return;
        if (n.nodeType === 1 && D_BLOCK[n.tagName]) { flush(); out += blk(n); return; }
        if (n.nodeType === 1 && D_LINEBLOCK[n.tagName]) {
          flush();
          var holdsBlocks = Array.prototype.some.call(n.children, function (k) { return D_BLOCK[k.tagName] || D_LINEBLOCK[k.tagName]; });
          if (holdsBlocks) { out += top(n); return; }
          var c = trimBr(inl(n)); if (has(c)) out += '<p>' + c + '</p>';
          return;
        }
        var wrap = document.createElement('span'); wrap.appendChild(n.cloneNode(true));
        run += inl(wrap);
      });
      flush();
      return out;
    }
    return top(root);
  }
  function parseInert(html) { return new DOMParser().parseFromString('<!doctype html><body>' + String(html || ''), 'text/html').body; }
  var D_TAGLIKE = /<\/?(h[1-6]|p|ul|ol|li|br|b|strong|i|em|u|table|thead|tbody|tr|td|th|div|span|a|img|hr|blockquote)\b[^>]*>/i;
  // Paste and drop never put tag text in the editor: HTML (or text that is HTML source) goes in cleaned, anything else as plain text.
  function insertCleaned(dt) {
    var html = dt && dt.getData ? dt.getData('text/html') : '', text = dt && dt.getData ? dt.getData('text/plain') : '';
    if (!html && D_TAGLIKE.test(text)) html = text;
    if (html) { var clean = normDesc(parseInert(cleanDesc(html))); if (clean) { document.execCommand('insertHTML', false, clean); return; } }
    if (text) document.execCommand('insertText', false, text);
  }
  function editDescription(sku) {
    var it = find(sku); if (!it || !canEditDesc(it)) return;
    var note = it.status === 'listed' ? 'Saving changes the app only. eBay keeps the old description until you tap Update on eBay.' : 'Saving changes the app only. Nothing is sent to eBay.';
    sheet('<div class="descedit"><h3 id="descedlab">eBay description (what buyers will see)</h3>'
      + '<div class="rich" id="descedit" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="descedlab" spellcheck="true"></div>'
      + '<div class="small" id="descnote">' + note + '</div>'
      + '<div class="err" id="descerr" style="display:none"></div>'
      + '<div class="btns sticky"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div></div>', true);
    var ed = $('#descedit'), err = $('#descerr'), ok = $('#ok');
    ed.innerHTML = cleanDesc(it.description_html || '');
    var startHtml = ed.innerHTML;
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e0) { /* older browsers make <div>; normDesc turns it into <p> */ }
    ed.addEventListener('paste', function (e) { e.preventDefault(); insertCleaned(e.clipboardData || window.clipboardData); });
    ed.addEventListener('drop', function (e) {
      e.preventDefault();
      if (document.caretRangeFromPoint) { var r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r) { var s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } }
      insertCleaned(e.dataTransfer);
    });
    var showErr = function (m) { err.textContent = m; err.style.display = 'block'; };
    $('#cancel').onclick = closeSheet;
    ok.onclick = function () {
      err.style.display = 'none';
      var out = normDesc(ed);
      if (!descHasContent(out)) { showErr('The description cannot be empty.'); return; }
      if (ed.innerHTML === startHtml) { closeSheet(); return; }           // nothing changed: the saved text stays exactly as it was
      ok.disabled = true; ok.textContent = 'Saving...';
      saveEdit(sku, { description_html: out }).then(function (d) {
        if (!d.success) { ok.disabled = false; ok.textContent = 'Save'; showErr(d.error || 'Could not save.'); return; }
        closeSheet(); load();
      }).catch(function () { ok.disabled = false; ok.textContent = 'Save'; showErr('Could not reach the app. Nothing was changed.'); });
    };
  }

  function thumbsHtml(it) {
    var n = (it.photos || []).length;
    var tile = it.status === 'listed' ? '' : '<label class="addtile">+<span>Add photo</span><input type="file" accept="image/*" multiple hidden data-addphoto="' + it.sku + '"></label>';
    if (!n && !tile) return '';
    return '<div class="thumbs" id="th_' + it.sku + '">' + (it.photos || []).map(function (p, i) {
      return '<button class="th" data-act="viewer" data-sku="' + it.sku + '" data-i="' + i + '" aria-label="Photo ' + (i + 1) + ' of ' + n + '"><img alt="" loading="lazy" src="/api/photo/' + esc(it.sku) + '/' + esc(p) + '">' + (i === 0 ? '<b>Main</b>' : '') + '</button>';
    }).join('') + tile + '</div><div class="thcount" id="phcount_' + it.sku + '">' + n + ' photo' + (n === 1 ? '' : 's') + '</div>';
  }
  function card(it) {
    var photo = it.photos && it.photos.length ? '<img alt="" loading="lazy" src="/api/photo/' + esc(it.sku) + '/' + esc(it.photos[0]) + '">' : '<div class="nophoto small">No photos yet</div>';
    var cb = it.status === 'listed' ? (ROLE === 'admin' && !it.protected ? '<label class="sel"><input type="checkbox" class="hidebox" data-sku="' + it.sku + '"' + (state.hideSel[it.sku] ? ' checked' : '') + ' aria-label="Select SKU ' + it.sku + ' to take off this page"></label>' : '')
      : (it.protected ? '' : '<label class="sel"><input type="checkbox" class="bulk" data-sku="' + it.sku + '"' + (state.selected[it.sku] ? ' checked' : '') + ' aria-label="Select SKU ' + it.sku + '"></label>');
    var w = it.weight, b = it.box;
    var weightLine = w.packed_text ? esc(w.packed_text) + (w.source === 'scale' ? ' <span class="lab">(scale ' + esc(w.scale_text) + ' + padding)</span>' : (w.source === 'actual_package' ? ' <span class="lab">(set by you)</span>' : ' <span class="lab">(saved weight)</span>')) : '<span class="lab">not saved</span>';
    var shipsLine = it.shipping ? esc(it.shipping.policy_name) + ' <span class="lab">(from packed weight)</span>' : '<span class="lab">needs a weight</span>';
    var cond = it.condition.chosen ? esc(it.condition.label) : 'Not chosen yet';
    var inc = it.included.length ? it.included.map(esc).join('; ') : 'nothing listed';
    var notInc = it.not_included.length ? it.not_included.map(esc).join('; ') : 'nothing listed';
    var priceNote = it.price.note ? ' <span class="lab">' + esc(it.price.note) + '</span>' : '';
    // where the price evidence came from: the same source labels as the floor scanner, the match count and date range, and a Product Research link
    var pe = it.pricing, prLink = pe && pe.product_research_url ? ' <a class="prlink" href="' + esc(pe.product_research_url) + '" target="_blank" rel="noopener">Product Research</a>' : '';
    var peLine = pe ? '<div class="small" id="pricing_' + it.sku + '"><span class="lab">PRICE SOURCE</span> <b>' + esc(pe.source_label) + '</b>' + (pe.own && pe.own.count ? ' (' + pe.own.count + (pe.own.level === 'scaled' ? (pe.own.scaled && pe.own.scaled.sizes && pe.own.scaled.sizes.length && pe.own.scaled.sizes.every(function (n) { return n === 1; }) ? ' of XRT\'s single-unit sales, scaled per unit, ' : ' of XRT\'s sales of other lot sizes, scaled per unit, ') : ' of XRT\'s sales, ') + (pe.own.by_spec ? pe.own.by_spec + ' matched by spec, ' : '') + esc(pe.own.from) + (pe.own.from === pe.own.to ? '' : ' to ' + esc(pe.own.to)) + ')' : '') + prLink
      + (pe.source === 'lookup_error' || pe.source === 'no_data' ? '<div class="err">' + esc(pe.comp_summary) + '</div>' : '')
      + (pe.external_sold_test ? '<div class="lab" id="exttest_' + it.sku + '">External test, not used for the price: ' + (pe.external_sold_test.error ? esc(pe.external_sold_test.error) : pe.external_sold_test.count + ' sales, median ' + money(pe.external_sold_test.median)) + '</div>' : '') + '</div>' : '';
    var accept = it.offer_left_off ? '<div id="offeroff_' + it.sku + '">' + esc(it.offer_left_off) + '</div><div class="lab">' + esc(it.auto_accept.source_text) + ' (not sent)</div>' : it.auto_accept.amount != null ? '<div>' + esc(it.auto_accept.text) + '</div><div class="lab">' + esc(it.auto_accept.source_text) + '</div>' : '<div class="lab">No auto-accept until there is a price.</div>';
    var editable = it.status !== 'listed' || ROLE === 'admin';
    var E = function (what) { return editable ? '<button class="edit" data-edit="' + what + '" data-sku="' + it.sku + '">edit</button>' : ''; };
    var priceEdit = ROLE === 'admin' ? E('price') : '';
    var acceptEdit = ROLE === 'admin' ? '<button class="edit" data-edit="accept" data-sku="' + it.sku + '">edit</button>' : '';
    return '<div class="card" data-sku="' + it.sku + '" data-status="' + it.status + '">'
      + '<div class="photo"' + (it.photos && it.photos.length ? ' data-act="viewer" data-sku="' + it.sku + '" data-i="0"' : '') + '>' + photo + cb + '</div>'
      + thumbsHtml(it)
      + '<div class="sec"><div class="lab">SKU ' + esc(it.sku) + '</div>' + (editable ? '<div class="titlewrap" data-edit="title" data-sku="' + it.sku + '" role="button" tabindex="0">' : '<div class="titlewrap">') + '<span class="title">' + esc(it.title) + '</span>' + (editable ? '<span class="editlink">edit</span>' : '') + '</div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><span class="lab">PRICE</span> <span class="val">' + money(it.price.amount) + '</span>' + priceNote + peLine + '</div><div>' + priceEdit + '</div></div>'
      + '<div class="row"><div class="grow">' + accept + '</div><div>' + acceptEdit + '</div></div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><div><span class="lab">WEIGHT</span> ' + weightLine + '</div>'
      + '<div><span class="lab">BOX</span> ' + (b.text ? esc(b.text) + (b.set_by_you ? ' <span class="lab">(set by you)</span>' : '') : '<span class="lab">not saved</span>') + '</div>'
      + '<div><span class="lab">SHIPS</span> ' + shipsLine + '</div></div><div>' + E('weight') + '</div></div></div>'
      + '<div class="sec"><div class="row"><div class="grow" id="cat_' + it.sku + '"><span class="lab">CATEGORY</span> ' + (it.category && it.category.id ? '<span class="val">' + esc(it.category.name || 'not named yet') + '</span> <span class="lab">(' + esc(it.category.id) + ')</span>' : '<span class="lab">not set</span>')
      + '<div class="small">' + (it.specifics_checked ? 'Item specifics checked with eBay.' : 'Item specifics not checked yet.') + '</div></div><div>' + (it.category && it.category.can_change ? E('category') : '') + '</div></div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><div class="lab">WHAT\'S OFFERED</div><div>Condition: ' + cond + '</div><div class="small">' + esc(it.condition.text) + '</div>'
      + '<div class="small">Included: ' + inc + '</div><div class="small">Not included: ' + notInc + '</div>'
      + '<div class="small">Lot size: ' + it.lot.lot_size + (it.lot.quantity > 1 ? ', quantity ' + it.lot.quantity : '') + '</div></div><div>' + E('offered') + '</div></div></div>'
      + descBoxHtml(it)
      + statusHtml(it) + liveFlagHtml(it) + sendErrorHtml(it) + reasonsHtml(it) + buttonsHtml(it)
      + '<div class="details' + (state.open[it.sku] ? ' open' : '') + '">' + detailsHtml(it) + '</div>'
      + '</div>';
  }

  // Only unlisted Ready cards are ever ticked by Select all: never Listed, never needs-attention/blocked, never a protected SKU.
  function readyEligible() { return state.items.filter(function (i) { return i.status === 'ready' && !i.protected && !i.listed; }); }
  // Only cards that are still on the page and still unlisted count (an item listed or hidden elsewhere drops out of the selection).
  function selectedSkus() { return Object.keys(state.selected).filter(function (k) { var it = find(k); return state.selected[k] && it && it.status !== 'listed'; }); }
  function canBulkList() { return ROLE === 'admin' || !!(state.settings && state.settings.reese_can_list); }
  function render() {
    chips();
    var f = state.filter;
    var list = state.items.filter(function (i) { return f === 'all' || (f === 'live_issues' ? (i.status === 'listed' && i.live_issues && i.live_issues.length > 0) : f === 'scheduled' ? !!i.scheduled_for : i.status === f); });
    $('#list').innerHTML = list.length ? list.map(card).join('') : '<div class="empty">Nothing here.</div>';
    var n = selectedSkus().length;
    var nh = Object.keys(state.hideSel).filter(function (k) { return state.hideSel[k]; }).length;
    $('#bar').classList.toggle('on', n > 0 || nh > 0 || !!state.bulk);
    var bb = $('#barbtn');
    bb.style.display = (n > 0 || state.bulk) ? '' : 'none';
    bb.textContent = state.bulk ? (state.bulk.verb === 'Schedule' ? 'Scheduling ' : 'Listing ') + state.bulk.done + ' of ' + state.bulk.total + '...' : 'List selected (' + n + ')';
    bb.disabled = !!state.bulk;
    var sb = $('#schedbtn'), sw2 = $('#schedwrap');
    if (sb) { sb.style.display = n > 0 && !state.bulk ? '' : 'none'; sb.textContent = 'Schedule selected (' + n + ')'; sb.disabled = !!state.bulk; }
    if (sw2) { sw2.style.display = n > 0 && !state.bulk ? 'block' : 'none'; var bd = schedBounds(), si = $('#schedat'); si.min = bd.min; si.max = bd.max; }
    var hb = $('#hidebtn'); hb.style.display = nh > 0 && !state.bulk ? '' : 'none'; hb.textContent = 'Take selected off this page (' + nh + ')';
    var sa = $('#selall'); var rdy = readyEligible();
    if (sa) { var allOn = rdy.length > 0 && rdy.every(function (it) { return state.selected[it.sku]; }); sa.classList.toggle('on', allOn); sa.textContent = allOn ? 'Clear selection' : 'Select all Ready (' + rdy.length + ')'; sa.disabled = !!state.bulk || (!allOn && rdy.length === 0); sa.style.display = canBulkList() ? '' : 'none'; }
    var hl = document.getElementById('hidelisted'); if (hl) { var nl = state.items.filter(function (i) { return i.status === 'listed' && !i.protected; }).length; hl.textContent = 'Hide all listed (' + nl + ')'; hl.disabled = nl === 0; }
    var rs = document.getElementById('reesestate'); if (rs) rs.textContent = state.settings.reese_can_list ? 'On' : 'Off';
    var ls = document.getElementById('livestate'); if (ls) ls.textContent = state.settings.live_send ? 'On' : 'Off';
    paintBanner();
  }

  // ───── sheets (one small window for each edit, preview, confirm) ─────
  function sheet(html, full) { $('#sheet').innerHTML = html; $('#veil').classList.toggle('full', !!full); $('#veil').classList.add('open'); }
  function closeSheet() { $('#veil').classList.remove('open'); $('#veil').classList.remove('full'); $('#sheet').innerHTML = ''; }
  function sheetError(msg) { var e = $('#sheet .err'); if (!e) { var d = document.createElement('div'); d.className = 'err'; $('#sheet').appendChild(d); e = d; } e.textContent = msg; }
  function afterSave(d) {
    if (!d.success) { sheetError(d.error || 'Could not save.'); return; }
    closeSheet(); load();
  }
  function isLocked(it) { return it.status === 'listed' && ROLE !== 'admin'; }
  function saveEdit(sku, fields) { return api('POST', '/api/listings2/' + sku + '/edit', { fields: fields }); }

  // ───── photos: viewer, manager, delete ─────
  function stemOf(it, i) { return it.photos[i]; }
  function openViewer(sku, i) {
    var it = find(sku); if (!it || !it.photos || !it.photos.length) return;
    i = Math.max(0, Math.min(it.photos.length - 1, i));
    state.viewer = { sku: sku, i: i };
    paintViewer();
  }
  function closeViewer() { state.viewer = null; var v = $('#viewer'); v.classList.remove('open'); v.innerHTML = ''; }
  function paintViewer() {
    var v = $('#viewer'), st = state.viewer; if (!st) return;
    var it = find(st.sku); if (!it) { closeViewer(); return; }
    if (!it.photos.length) { closeViewer(); return; }
    st.i = Math.max(0, Math.min(it.photos.length - 1, st.i));
    var n = it.photos.length, i = st.i, locked = isLocked(it);
    v.innerHTML = '<div class="vtitle" id="vtitle">SKU ' + esc(it.sku) + ' - photo ' + (i + 1) + ' of ' + n + (i === 0 ? ' (Main)' : '') + '</div>'
      + '<div class="vimg" id="vimg"><img alt="Photo ' + (i + 1) + '" src="/api/photo/' + esc(it.sku) + '/' + esc(stemOf(it, i)) + '"></div>'
      + '<div class="vbar"><button data-act="vprev"' + (i === 0 ? ' disabled' : '') + '>Previous</button><button data-act="vnext"' + (i === n - 1 ? ' disabled' : '') + '>Next</button><button data-act="vclose">Close</button>'
      + (locked ? '' : '<button data-act="vmain"' + (i === 0 ? ' disabled' : '') + '>Make main</button><button data-act="vearlier"' + (i === 0 ? ' disabled' : '') + '>Move earlier</button><button data-act="vlater"' + (i === n - 1 ? ' disabled' : '') + '>Move later</button><button data-act="vdelete">Delete</button>')
      + '</div>';
    v.classList.add('open');
    var img = $('#vimg'), x0 = null;
    img.ontouchstart = function (e) { x0 = e.touches[0].clientX; };
    img.ontouchend = function (e) { if (x0 == null) return; var dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) { st.i += dx < 0 ? 1 : -1; paintViewer(); } };
  }
  function reorderTo(sku, order) {
    return saveEdit(sku, { photo_order: order }).then(function (d) { if (!d.success) { alert(d.error); } return load(); });
  }
  function movePhoto(sku, from, to) {
    var it = find(sku); if (!it || to < 0 || to >= it.photos.length || from === to) return Promise.resolve();
    var order = it.photos.slice(); var x = order.splice(from, 1)[0]; order.splice(to, 0, x);
    return reorderTo(sku, order);
  }
  function deletePhoto(sku, i) {
    var it = find(sku); if (!it) return;
    confirmSheet('Remove photo ' + (i + 1) + '?', 'Remove photo ' + (i + 1) + ' from SKU ' + sku + '? It stays in the archive and can be restored by Buddy.', 'Remove photo', function () {
      saveEdit(sku, { photo_delete: it.photos[i] }).then(function (d) {
        if (!d.success) { alert(d.error); return load(); }
        var after = load();
        if (d.warnings && d.warnings.length) { after.then(function () { sheet('<h3>Photo removed</h3><div class="err" id="photowarn">' + d.warnings.map(esc).join('<br>') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }); }
        if (state.viewer && state.viewer.sku === sku) { state.viewer.i = Math.max(0, state.viewer.i - (state.viewer.i >= i ? 1 : 0)); after.then(paintViewer); }
        if (state.manager === sku) after.then(function () { if (!(d.warnings && d.warnings.length)) managePhotos(sku); });
      });
    });
  }
  function managePhotos(sku) {
    var it = find(sku); if (!it) return;
    state.manager = sku;
    var locked = isLocked(it);
    sheet('<h3>Photos for SKU ' + esc(sku) + ' (' + it.photos.length + ')</h3><div class="small">Drag a photo by its handle, or use the arrows. The first photo is the Main one.' + (it.status === 'listed' ? ' This listing is live: changes here stay in the app until you tap Update on eBay.' : '') + '</div><div id="plist">'
      + it.photos.map(function (p, i) {
        return '<div class="prow" data-stem="' + esc(p) + '" data-i="' + i + '"><span class="drag" data-drag="1" role="button" aria-label="Drag photo ' + (i + 1) + '"><button type="button" tabindex="-1">::</button></span>'
          + '<img alt="" src="/api/photo/' + esc(sku) + '/' + esc(p) + '"><div class="grow"><b>' + (i + 1) + '</b>' + (i === 0 ? '<br><span>Main</span>' : '') + '</div>'
          + (locked ? '' : '<button data-act="pm_main" data-sku="' + sku + '" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + '>Main</button><button data-act="pm_earlier" data-sku="' + sku + '" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="Move earlier">&lt;</button><button data-act="pm_later" data-sku="' + sku + '" data-i="' + i + '"' + (i === it.photos.length - 1 ? ' disabled' : '') + ' aria-label="Move later">&gt;</button><button data-act="pm_delete" data-sku="' + sku + '" data-i="' + i + '">Delete</button>')
          + '</div>';
      }).join('') + '</div><div class="btns"><button id="cancel">Close</button></div>', true);
    $('#cancel').onclick = function () { state.manager = null; closeSheet(); };
    if (locked) return;
    // drag and drop with pointer events (works with touch): hold a handle, move over another row, let go
    var list = $('#plist'), dragging = null;
    // The pointer listeners live on the window while a drag is on, because moving the row in the page loses any pointer capture.
    function move(e) {
      if (!dragging) return;
      var over = document.elementFromPoint(e.clientX, e.clientY); var row = over && over.closest ? over.closest('.prow') : null;
      if (row && row !== dragging && row.parentNode === list) {
        var r = row.getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) list.insertBefore(dragging, row); else list.insertBefore(dragging, row.nextSibling);
      }
    }
    function end() {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      dragging.classList.remove('dragging'); dragging = null;
      var order = Array.prototype.map.call(list.querySelectorAll('.prow'), function (r) { return r.dataset.stem; });
      if (order.join(',') !== it.photos.join(',')) reorderTo(sku, order).then(function () { managePhotos(sku); });
    }
    list.querySelectorAll('[data-drag]').forEach(function (h) {
      h.addEventListener('pointerdown', function (e) {
        dragging = h.closest('.prow'); dragging.classList.add('dragging');
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
        e.preventDefault();
      });
    });
  }

  // ───── item specifics editor ─────
  function editSpecifics(sku) {
    var it = find(sku); if (!it) return;
    var rows = (it.specifics_rows || []).map(function (r) { return { name: r.name, value: r.value || '', initial: r.value || '', derived: !!r.derived, placeholder: r.placeholder || '', tags: r.tags || [], allowed: r.allowed_values || [], sel: !!r.selection_only, removed: false, added: false }; });
    function parts(v) { v = String(v || '').trim(); return v.length <= 65 ? [v] : v.split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
    function problem(r) {
      var v = String(r.value || '').trim(); if (!v || r.removed) return '';
      var long = parts(v).filter(function (x) { return x.length > 65; })[0];
      if (long) return r.name + ' is ' + long.length + ' characters. eBay allows 65 per value. Shorten it, or list several values with commas (each up to 65).';
      if (/^(not specified|see description|unbranded|none|n\/a|unknown|tbd)$/i.test(v)) return '"' + v + '" is a placeholder, not a value. Leave it empty if you do not know it.';
      return '';
    }
    function paint() {
      var html = '<h3>Item specifics for SKU ' + esc(sku) + '</h3><div class="small" id="spec_intro">' + (it.specifics_checked ? 'Checked with eBay.' : 'Not checked with eBay yet. Tap Check with eBay to see the required names and choices.') + ' Required first, then recommended, then the rest.</div>'
        + '<div class="btns"><button id="spec_check" type="button">Check with eBay</button></div><div id="spec_rows">';
      rows.forEach(function (r, i) {
        if (r.removed) return;
        var tags = r.tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
        var input;
        if (r.sel && r.allowed.length) {
          var opts = ['<option value="">(empty)</option>'].concat(r.allowed.map(function (a) { return '<option value="' + esc(a) + '"' + (a === r.value ? ' selected' : '') + '>' + esc(a) + '</option>'; }));
          if (r.value && r.allowed.indexOf(r.value) < 0) opts.push('<option value="' + esc(r.value) + '" selected>' + esc(r.value) + ' (not on eBay\'s list)</option>');
          input = '<select data-sv="' + i + '" aria-label="' + esc(r.name) + '">' + opts.join('') + '</select>';
        } else {
          input = '<input data-sv="' + i + '" value="' + esc(r.value) + '" aria-label="' + esc(r.name) + '"' + (r.allowed.length ? ' list="dl_' + i + '"' : '') + '>' + (r.allowed.length ? '<datalist id="dl_' + i + '">' + r.allowed.slice(0, 200).map(function (a) { return '<option value="' + esc(a) + '">'; }).join('') + '</datalist>' : '');
        }
        var pr = problem(r);
        html += '<div class="srow" data-row="' + i + '"><div class="nm">' + esc(r.name) + '</div><div class="stags">' + tags + (r.placeholder ? '<span>had "' + esc(r.placeholder) + '" (never sent)</span>' : '') + '</div>'
          + '<div class="line">' + input + '<button type="button" data-sr="' + i + '">Remove</button></div><div class="cc' + (pr ? ' over' : '') + '" id="cc_' + i + '">' + (pr ? esc(pr) : String(r.value || '').length + ' characters') + '</div></div>';
      });
      html += '</div><h4>Add a specific</h4><div class="line srow"><input id="add_name" placeholder="Name (for example Color)" aria-label="New specific name"><input id="add_value" placeholder="Value" aria-label="New specific value"><button type="button" id="add_btn">Add</button></div>'
        + '<div class="sticky"><div class="err" id="spec_err" style="display:none"></div><div class="btns"><button id="cancel" type="button">Cancel</button><button class="main" id="spec_save" type="button">Save</button></div></div>';
      sheet(html, true);
      $('#cancel').onclick = closeSheet;
      $('#spec_check').onclick = function () {
        var b = $('#spec_check'); b.textContent = 'Checking...';
        api('POST', '/api/listings2/' + sku + '/specifics', {}).then(function (d) {
          if (!d.success) { b.textContent = 'Check with eBay'; showErr(d.ebay_reason || d.error); return; }
          load().then(function () { it = find(sku); var keep = rows.filter(function (r) { return r.added || r.value !== r.initial; });
            var fresh = (it.specifics_rows || []).map(function (r) { return { name: r.name, value: r.value || '', initial: r.value || '', derived: !!r.derived, placeholder: r.placeholder || '', tags: r.tags || [], allowed: r.allowed_values || [], sel: !!r.selection_only, removed: false, added: false }; });
            keep.forEach(function (k) { var f = fresh.filter(function (r) { return r.name.toLowerCase() === k.name.toLowerCase(); })[0]; if (f) { f.value = k.value; } else fresh.push(k); });
            rows = fresh; paint(); });
        });
      };
      function showErr(m) { var e = $('#spec_err'); e.style.display = ''; e.textContent = m; }
      document.querySelectorAll('[data-sv]').forEach(function (el) {
        var h = function () { var r = rows[parseInt(el.dataset.sv, 10)]; r.value = el.value; var pr = problem(r); var cc = $('#cc_' + el.dataset.sv); cc.textContent = pr || (String(r.value || '').length + ' characters'); cc.classList.toggle('over', !!pr); };
        el.oninput = h; el.onchange = h;
      });
      document.querySelectorAll('[data-sr]').forEach(function (el) {
        el.onclick = function () { var r = rows[parseInt(el.dataset.sr, 10)]; if (r.added) r.removed = true; else { r.value = ''; r.removed = true; r.cleared = true; } paint(); };
      });
      $('#add_btn').onclick = function () {
        var n = $('#add_name').value.trim(), v = $('#add_value').value.trim();
        if (!n) { showErr('Type the name of the specific.'); return; }
        var dup = rows.filter(function (r) { return r.name.toLowerCase() === n.toLowerCase() && !r.removed; })[0];
        if (dup) { dup.value = v; paint(); return; }
        rows.push({ name: n, value: v, initial: '', derived: false, placeholder: '', tags: ['set by you'], allowed: [], sel: false, removed: false, added: true }); paint();
      };
      $('#spec_save').onclick = function () {
        var bad = rows.map(problem).filter(Boolean)[0]; if (bad) { showErr(bad); return; }
        var f = {};
        rows.forEach(function (r) {
          if (r.removed) { if (!r.added && (r.initial || r.placeholder)) f[r.name] = ''; return; }
          var v = String(r.value || '').trim();
          if (r.derived && v === r.initial) return;                       // Lot Size straight from the lot size stays derived
          if (v !== r.initial) f[r.name] = v;
          else if (!v && r.placeholder) f[r.name] = '';                   // clear a stored placeholder
        });
        if (!Object.keys(f).length) { closeSheet(); return; }
        saveEdit(sku, { specifics: f }).then(function (d) { if (!d.success) { showErr(d.error || 'Could not save.'); return; } closeSheet(); load(); });
      };
    }
    paint();
  }

  // ───── Update on eBay (the one place a live listing changes) and Compare with eBay ─────
  function updateOnEbay(sku) {
    api('POST', '/api/listings2/' + sku + '/update', { confirm: false }).then(function (d) {
      if (!d.success) { sheet('<h3>Update on eBay</h3><div class="err" id="updmsg">' + esc(d.error || 'Nothing to update.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      sheet('<h3>Update on eBay?</h3><div id="updlines">' + d.lines.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</div><div class="small">One change request goes to eBay for exactly these fields. Nothing else is touched. If eBay refuses a field, you see eBay\'s words and nothing else changes.</div><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Yes, change the live listing</button></div>');
      $('#cancel').onclick = closeSheet;
      $('#ok').onclick = function () {
        $('#ok').disabled = true; $('#ok').textContent = 'Sending...';
        api('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: d.changes.map(function (c) { return c.field; }) }).then(function (r) {
          if (!r.success) { sheet('<h3>eBay did not take it</h3><div class="err" id="updmsg">' + esc(r.ebay_reason || r.error) + '</div><div class="small">Nothing else on the listing was changed.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; load(); return; }
          if (r.warning) { sheet('<h3>Sent</h3><div class="err" id="updmsg">' + esc(r.warning) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; } else closeSheet();
          load();
        }).catch(function () {
          sheet('<h3>No answer</h3><div class="err" id="updmsg">The app did not get an answer, so it cannot say whether eBay took the change. Tap Compare with eBay to check before trying again.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet;
        });
      };
    }).catch(function () {
      sheet('<h3>Update on eBay</h3><div class="err" id="updmsg">Could not reach the server. Nothing was sent.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet;
    });
  }
  function compareWithEbay(sku, btn) {
    if (btn) btn.textContent = 'Reading eBay...';
    api('POST', '/api/listings2/' + sku + '/compare', {}).then(function (d) {
      if (!d.success) { sheet('<h3>Compare with eBay</h3><div class="err" id="cmpmsg">' + esc(d.ebay_reason || d.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
      load();
    }).catch(function () {
      sheet('<h3>Compare with eBay</h3><div class="err" id="cmpmsg">Could not reach the server. Nothing was changed.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet;
    });
  }
  // On a listed item the one-tap buttons only change the app, but they still say so first.
  function liveConfirm(it, text, yes, go) {
    if (it.status !== 'listed') { go(); return; }
    confirmSheet('This item is live on eBay', text + ' This is not sent to eBay until you tap Update on eBay.', yes, go);
  }
  function edit(sku, what) {
    var it = find(sku); if (!it) return;
    var save = function (fields) { return api('POST', '/api/listings2/' + sku + '/edit', { fields: fields }).then(afterSave); };
    window.__save = save;
    if (what === 'title') {
      sheet('<h3>Title</h3><input id="f1" value="' + esc(it.title) + '"><div class="small" id="cnt"></div><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      var cnt = function () { $('#cnt').textContent = $('#f1').value.length + ' of 80 characters'; }; cnt(); $('#f1').oninput = cnt;
      $('#ok').onclick = function () { save({ title: $('#f1').value }); };
    } else if (what === 'price') {
      sheet('<h3>Price</h3><label for="f1">Price in dollars</label><input id="f1" inputmode="decimal" value="' + it.price.amount + '"><div class="small" id="live"></div><div class="small">' + esc(it.price.note) + '</div><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      var live = function () { var p = parseFloat($('#f1').value); $('#live').textContent = p > 0 ? ('Auto-accept would be ' + money(Math.round(p * it.auto_accept.percent) / 100) + ' (' + it.auto_accept.percent + '%)') : ''; }; live(); $('#f1').oninput = live;
      $('#ok').onclick = function () { save({ price: $('#f1').value }); };
    } else if (what === 'accept') {
      sheet('<h3>Auto-accept offers</h3><label for="f1">Auto-accept at __% of price</label><input id="f1" inputmode="decimal" value="' + it.auto_accept.percent + '"><div class="small" id="live"></div><div class="small">Leave empty to follow Settings (' + state.settings.accept_pct + '%).</div><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      var live2 = function () { var p = parseFloat($('#f1').value); $('#live').textContent = p > 0 ? ('That is ' + money(Math.round(it.price.amount * p) / 100) + ' on a ' + money(it.price.amount) + ' price') : ''; }; live2(); $('#f1').oninput = live2;
      $('#ok').onclick = function () { save({ accept_pct: $('#f1').value }); };
    } else if (what === 'category') {
      sheet('<h3>eBay category</h3><div class="small">Now: ' + esc((it.category && it.category.name) || 'not named') + ' (' + esc((it.category && it.category.id) || 'none') + ')</div><label for="f1">eBay category number</label><input id="f1" inputmode="numeric" value="' + esc((it.category && it.category.id) || '') + '"><div class="small">eBay checks that it is a real final category, then the item specifics for it are read again automatically.</div><div class="err" id="caterr" style="display:none"></div><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Check and save</button></div>');
      $('#ok').onclick = function () {
        var ok = $('#ok'); ok.disabled = true; ok.textContent = 'Checking with eBay...';
        api('POST', '/api/listings2/' + sku + '/category', { category_id: $('#f1').value }).then(function (d) {
          if (!d.success) { var e = $('#caterr'); e.textContent = d.error || 'Could not change the category.'; e.style.display = 'block'; ok.disabled = false; ok.textContent = 'Check and save'; return; }
          closeSheet(); load();
          if (d.checked === false) { setTimeout(function () { sheet('<h3>Category saved</h3><div class="err">eBay did not give the item specifics for this category: ' + esc(d.note || 'no answer') + '. Tap Check with eBay in Details to try again.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }, 50); }
        }).catch(function () { var e = $('#caterr'); e.textContent = 'Could not reach the server. Nothing was changed.'; e.style.display = 'block'; ok.disabled = false; ok.textContent = 'Check and save'; });
      };
    } else if (what === 'weight') {
      var sc = it.weight.scale_oz != null ? { l: Math.floor(it.weight.scale_oz / 16), o: Math.round((it.weight.scale_oz % 16) * 10) / 10 } : { l: '', o: '' };
      var admin = ROLE === 'admin';
      sheet('<h3>Weight and box</h3><label>Scale weight</label><div class="two"><input id="wl" inputmode="decimal" placeholder="lb" value="' + sc.l + '"><input id="wo" inputmode="decimal" placeholder="oz" value="' + sc.o + '"></div>'
        + '<div class="small">The app adds the padding and picks the shipping band.</div>'
        + '<label>Box (length x width x height, height last)</label><div class="two"><input id="bl" placeholder="L" value="' + (it.box.dims ? it.box.dims.l : '') + '"><input id="bw" placeholder="W" value="' + (it.box.dims ? it.box.dims.w : '') + '"><input id="bh" placeholder="H" value="' + (it.box.dims ? it.box.dims.h : '') + '"></div>'
        + (admin ? '<label>Actual package (packed weight set by you)</label><div class="two"><input id="al" inputmode="decimal" placeholder="lb"><input id="ao" inputmode="decimal" placeholder="oz"></div>' : '')
        + '<div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      $('#ok').onclick = function () {
        var f = {};
        if ($('#wl').value !== '' || $('#wo').value !== '') f.scale_weight = { lbs: $('#wl').value || 0, oz: $('#wo').value || 0 };
        if ($('#bl').value && $('#bw').value && $('#bh').value) f.box = { l: $('#bl').value, w: $('#bw').value, h: $('#bh').value };
        if (admin && ($('#al').value || $('#ao').value)) f.actual_package = { lbs: $('#al').value || 0, oz: $('#ao').value || 0, length: $('#bl').value, width: $('#bw').value, height: $('#bh').value };
        if (!Object.keys(f).length) { closeSheet(); return; }
        save(f);
      };
    } else if (what === 'offered') {
      var accTouched = false;
      var opts = [[1000, 'New'], [1500, 'New other / Open box'], [3000, 'Used'], [7000, 'For parts or not working']].map(function (o) { return '<option value="' + o[0] + '"' + (it.condition.id === o[0] && it.condition.chosen ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
      sheet('<h3>What\'s offered</h3><label for="cid">Condition</label><select id="cid">' + (it.condition.chosen ? '' : '<option value="" selected>Pick one</option>') + opts + '</select>'
        + testLevelBlock(it)
        + '<label for="ct">Condition text</label><textarea id="ct">' + esc(it.condition.text) + '</textarea>'
        + '<label for="inc">Included (one per line)</label><textarea id="inc">' + esc(it.included.join('\n')) + '</textarea>'
        + '<label for="ninc">Not included (one per line)</label><textarea id="ninc">' + esc(it.not_included.join('\n')) + '</textarea>'
        + accessoryBoxes(it)
        + '<label for="lot">Lot size</label><input id="lot" inputmode="numeric" value="' + it.lot.lot_size + '">'
        + '<label for="qty">Quantity</label><input id="qty" inputmode="numeric" value="' + it.lot.quantity + '">'
        + '<div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      ['accp', 'accc', 'acco'].forEach(function (id) { var e = $('#' + id); if (e) { e.onchange = e.oninput = function () { accTouched = true; }; } });
      var tlPick = it.test_level && it.test_level.stored ? it.test_level.key : '';
      var paintTl = function () {
        var cidv = parseInt($('#cid').value || it.condition.id, 10);
        document.querySelectorAll('#tlrow .tl').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-k') === tlPick); });
        $('#tlhint').textContent = it.test_level.hint;
        var mm = tlPick ? XRTTL.mismatchOf(cidv, tlPick) : null;
        var known = it.test_level.mismatch && it.test_level.mismatch.has_reason && tlPick === it.test_level.key && cidv === it.condition.id;
        var warn = $('#tlwarn'), wrap = $('#whywrap');
        if (mm) {
          warn.style.display = 'block';
          warn.innerHTML = esc('Unusual pair: ' + mm.cond + ' with ' + XRTTL.LEVEL_LABELS[tlPick] + '.') + (mm.suggestAsIs ? ' <button type="button" id="tlasis">Switch to As-is</button>' : '');
          var sw = $('#tlasis'); if (sw) sw.onclick = function () { $('#cid').value = '7000'; paintTl(); };
          wrap.style.display = known ? 'none' : 'block';
          $('#whylab').textContent = XRTTL.whyPrompt(cidv);
        } else { warn.style.display = 'none'; wrap.style.display = 'none'; }
      };
      document.querySelectorAll('#tlrow .tl').forEach(function (b) { b.onclick = function () { tlPick = b.getAttribute('data-k'); paintTl(); }; });
      $('#cid').onchange = paintTl;
      paintTl();
      // every changed field in this sheet; the boxes are included only when asked (touched, or the "Save these boxes" button)
      var collect = function (withBoxes) {
        var f = {};
        if ($('#cid').value) f.condition_id = $('#cid').value;
        if (tlPick && tlPick !== (it.test_level.stored ? it.test_level.key : '')) f.test_level = tlPick;
        if ($('#whywrap').style.display !== 'none' && $('#whyin').value.trim().length >= 3) f.test_reason = $('#whyin').value.trim();
        if ($('#ct').value !== it.condition.text) f.condition_box = $('#ct').value;
        if ($('#inc').value !== it.included.join('\n')) f.included = $('#inc').value;
        if ($('#ninc').value !== it.not_included.join('\n')) f.not_included = $('#ninc').value;
        if ($('#accp') && withBoxes) f.accessories = { power: $('#accp').checked, cables: $('#accc').checked, other: $('#acco').value };
        if (String($('#lot').value) !== String(it.lot.lot_size)) f.lot_size = $('#lot').value;
        if (String($('#qty').value) !== String(it.lot.quantity)) f.quantity = $('#qty').value;
        return f;
      };
      // "Save these boxes" saves the boxes AND whatever else was changed in this sheet, so nothing typed here is lost when the sheet closes
      if ($('#accsave')) $('#accsave').onclick = function () { save(collect(true)); };
      $('#ok').onclick = function () {
        var f = collect(accTouched);
        if (!Object.keys(f).length) { closeSheet(); return; }
        save(f);
      };
    }
    var c = $('#cancel'); if (c) c.onclick = closeSheet;
  }

  // The one-tap test level beside the condition: the same four buttons on every item.
  function testLevelBlock(it) {
    var t = it.test_level || { levels: [] };
    return '<label>Test level</label><div class="chips" id="tlrow">' + t.levels.map(function (l) { return '<button type="button" class="chip tl" data-k="' + l.key + '">' + esc(l.label) + '</button>'; }).join('') + '</div>'
      + (t.stored ? '' : '<div class="small">Not picked yet (old item). It counts as ' + esc(t.old_equivalent || 'Not tested') + ' until you pick one.</div>')
      + '<div class="small" id="tlhint"></div><div class="small" id="tlwarn" style="display:none"></div>'
      + '<div id="whywrap" style="display:none"><label for="whyin" id="whylab">Why?</label><input id="whyin" maxlength="200" placeholder="Short reason"></div>';
  }

  // The two included-accessory boxes and the free text. Only for docks, scanners, speakers, laptops, printers and similar (the server decides).
  function accessoryBoxes(it) {
    var a = it.accessories;
    if (!a || !a.applies) return '';
    var warn = a.check && a.check.status === 'mismatch' && !a.check.confirmed ? '<div class="err">' + a.check.mismatches.map(esc).join(' ') + ' The first photo shows everything included.</div>' : '';
    var note = a.confirmed ? '' : '<div class="small">Not confirmed yet. Saving here confirms both boxes: an unticked box is stated as not included.</div>';
    return '<label>Included accessories (the first photo shows everything included)</label>' + warn + note
      + '<label><input type="checkbox" id="accp"' + (a.power === true ? ' checked' : '') + '> Power cord / AC adapter included</label>'
      + '<div class="small" id="accphelp">Check if a power cable, AC power brick/adapter, or attached cord is included.</div>'
      + '<label><input type="checkbox" id="accc"' + (a.cables === true ? ' checked' : '') + '> Cables/wires included</label>'
      + '<label for="acco">Other accessories</label><input id="acco" maxlength="120" value="' + esc(a.other || '') + '">'
      + '<button type="button" id="accsave">Save these boxes</button><div class="small">Saving the other fields never confirms the boxes. Only this button, or changing a box, does.</div>';
  }

  function preview(sku) {
    api('POST', '/api/listings2/' + sku + '/preview', {}).then(function (d) {
      var it = find(sku);
      var p = d.payload || (it && it.sent_to_ebay && it.sent_to_ebay.payload);
      if (!p) { sheet('<h3>Preview what eBay gets</h3><div class="err">' + esc(d.error || 'Nothing to preview.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      var sent = !d.success && it && it.status === 'listed';
      var rows = [
        ['Title', p.title], ['Price', money(p.price)], ['Quantity', p.quantity], ['Lot size', p.lot_size],
        ['Condition', p.condition_id + ' - ' + p.condition_text], ['Category', ((it && it.category && it.category.name) ? it.category.name + ' (' + p.category_id + ')' : p.category_id)],
        ['Shipping policy', p.shipping_policy_name + ' (' + p.shipping_policy_id + ')'],
        ['Packed weight', p.package ? p.package.weight_lbs + ' lb ' + p.package.weight_oz + ' oz' : 'none'],
        ['Box', p.package ? p.package.length + ' x ' + p.package.width + ' x ' + p.package.height : 'none'],
        ['Auto-accept', p.best_offer.auto_accept_price != null ? money(p.best_offer.auto_accept_price) + ' or more' : 'none'],
        ['Specifics', Object.keys(p.specifics).map(function (k) { return k + ': ' + p.specifics[k]; }).join('; ')],
        ['Photos', p.photos.length + ' in this order: ' + p.photos.join(', ')]
      ];
      sheet('<h3>' + (sent ? 'What was sent to eBay' : 'What eBay gets') + '</h3><div class="small">' + (sent ? 'A copy of what was sent.' : 'Nothing is sent by this button.') + '</div>'
        + '<div id="pv">' + rows.map(function (r) { return '<p><span class="lab">' + esc(r[0]) + '</span><br>' + esc(r[1]) + '</p>'; }).join('') + '</div>'
        + '<h3>Description</h3><div class="desc">' + p.description_html + '</div><div class="btns"><button id="cancel">Close</button></div>');
      $('#cancel').onclick = closeSheet;
    });
  }

  function listOne(sku, scheduleIso) {
    // List now sends exactly what it always sent. Only a scheduled publish carries scheduleTime and confirmed.
    return api('POST', '/api/listings2/' + sku + '/publish', scheduleIso ? { scheduleTime: scheduleIso, confirmed: true } : {});
  }
  function confirmSheet(title, text, yes, cb) {
    sheet('<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">' + esc(yes) + '</button></div>');
    $('#cancel').onclick = closeSheet; $('#ok').onclick = function () { closeSheet(); cb(); };
  }

  // The Tools menu never runs off the bottom of the window: its height is what is left below it, and it scrolls inside.
  function sizeTools() {
    var tb = $('#toolsbox'); if (!tb || !tb.classList.contains('open')) return;
    tb.style.maxHeight = ''; var top = tb.getBoundingClientRect().top;
    tb.style.maxHeight = Math.max(120, window.innerHeight - top - 8) + 'px';
  }
  window.addEventListener('resize', sizeTools);
  // Add photo: each picture is re-encoded to a JPEG no wider than 1600 px, then sent to the app (it checks it is a real JPEG).
  function readJpeg(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onerror = function () { resolve(null); };
      fr.onload = function () {
        var img = new Image();
        img.onerror = function () { resolve(null); };
        img.onload = function () {
          var max = 1600, w = img.width, h = img.height;
          if (w > max || h > max) { if (w > h) { h = Math.round(h * max / w); w = max; } else { w = Math.round(w * max / h); h = max; } }
          var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
          var out = c.toDataURL('image/jpeg', 0.85), i = out.indexOf(',');
          resolve(i >= 0 ? out.slice(i + 1) : null);
        };
        img.src = String(fr.result || '');
      };
      fr.readAsDataURL(file);
    });
  }
  document.addEventListener('change', function (ev) {
    var inp = ev.target; if (!inp || !inp.dataset || !inp.dataset.addphoto) return;
    var sku = inp.dataset.addphoto, files = Array.prototype.slice.call(inp.files || []);
    var msg = function (text, bad) { var m = $('#phcount_' + sku); if (!m) return; m.style.color = bad ? '#b3261e' : '#1f7a3a'; m.style.fontWeight = '700'; m.textContent = text; };
    inp.value = '';
    if (!files.length) return;
    msg('Adding ' + files.length + ' photo' + (files.length === 1 ? '' : 's') + '...', false);
    Promise.all(files.map(readJpeg)).then(function (list) {
      var images = list.filter(Boolean);
      if (!images.length) { msg('Those pictures could not be read.', true); return; }
      return api('POST', '/api/listings2/' + sku + '/photos', { images: images }).then(function (d) {
        if (!d.success) { msg(d.error || 'Could not add the photo.', true); return; }
        return load().then(function () { msg('Added ' + d.added.length + ' photo' + (d.added.length === 1 ? '' : 's') + '. Now ' + d.photo_count + '. eBay was not changed.', false); });
      });
    }).catch(function () { msg('No answer from the app. Nothing was changed.', true); });
  });
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('button,a,input,[data-edit],[data-act]'); if (!t) { $('#toolsbox').classList.remove('open'); return; }
    if (t.id === 'tools') { var tb = $('#toolsbox'); tb.classList.toggle('open'); sizeTools(); return; }
    if (t.dataset.filter) { state.filter = t.dataset.filter; render(); return; }
    if (t.classList.contains('bulk')) { state.selected[t.dataset.sku] = t.checked; render(); return; }
    if (t.classList.contains('hidebox')) { state.hideSel[t.dataset.sku] = t.checked; render(); return; }
    if (t.id === 'selall') {
      var rdy2 = readyEligible(), allOn2 = rdy2.length > 0 && rdy2.every(function (it) { return state.selected[it.sku]; });
      if (allOn2) state.selected = {}; else rdy2.forEach(function (it) { state.selected[it.sku] = true; });
      render(); return;
    }
    if (t.id === 'tidydrafts') { $('#toolsbox').classList.remove('open'); tidyDrafts(); return; }
    if (t.id === 'hidelisted') { $('#toolsbox').classList.remove('open'); hideListed({ all_listed: true }); return; }
    var sku = t.dataset.sku;
    if (t.dataset.edit) { edit(sku, t.dataset.edit); return; }
    var act = t.dataset.act;
    if (!act) { if (t.id === 'clearpage') { $('#toolsbox').classList.remove('open'); confirmSheet('Clear page', 'This hides every listing from the page. Photos and records stay on disk.', 'Clear page', function () { api('POST', '/api/clear-listings', { confirm: 'CLEAR' }).then(load); }); } return; }
    if (act === 'details') { state.open[sku] = !state.open[sku]; render(); }
    else if (act === 'photos') managePhotos(sku);
    else if (act === 'viewer') openViewer(sku, parseInt(t.dataset.i, 10));
    else if (act === 'vclose') closeViewer();
    else if (act === 'vprev') { state.viewer.i--; paintViewer(); }
    else if (act === 'vnext') { state.viewer.i++; paintViewer(); }
    else if (act === 'vmain') { var vs = state.viewer; movePhoto(vs.sku, vs.i, 0).then(function () { vs.i = 0; paintViewer(); }); }
    else if (act === 'vearlier') { var ve = state.viewer; movePhoto(ve.sku, ve.i, ve.i - 1).then(function () { ve.i--; paintViewer(); }); }
    else if (act === 'vlater') { var vl = state.viewer; movePhoto(vl.sku, vl.i, vl.i + 1).then(function () { vl.i++; paintViewer(); }); }
    else if (act === 'vdelete') { deletePhoto(state.viewer.sku, state.viewer.i); }
    else if (act === 'pm_main') movePhoto(sku, parseInt(t.dataset.i, 10), 0).then(function () { managePhotos(sku); });
    else if (act === 'pm_earlier') movePhoto(sku, parseInt(t.dataset.i, 10), parseInt(t.dataset.i, 10) - 1).then(function () { managePhotos(sku); });
    else if (act === 'pm_later') movePhoto(sku, parseInt(t.dataset.i, 10), parseInt(t.dataset.i, 10) + 1).then(function () { managePhotos(sku); });
    else if (act === 'pm_delete') deletePhoto(sku, parseInt(t.dataset.i, 10));
    else if (act === 'editspec') editSpecifics(sku);
    else if (act === 'update') updateOnEbay(sku);
    else if (act === 'compare') compareWithEbay(sku, t);
    else if (act === 'more') { state.open[sku + ':more'] = true; render(); }
    else if (act === 'preview') preview(sku);
    else if (act === 'editdesc') editDescription(sku);
    else if (act === 'lot') { var itl = find(sku), nl = t.dataset.n; liveConfirm(itl, 'Lot size ' + itl.lot.lot_size + ' -> ' + nl + ' in the app.', 'Change the app', function () { api('POST', '/api/listings2/' + sku + '/edit', { fields: { lot_size: nl } }).then(function (d) { if (!d.success) alert(d.error); load(); }); }); }
    else if (act === 'add_closing') { var itc = find(sku); liveConfirm(itc, 'The standard closing line is added to the description in the app.', 'Change the app', function () { api('POST', '/api/listings2/' + sku + '/action', { action: 'add_closing_line', confirmed: true }).then(function (d) { if (!d.success) alert(d.error); load(); }); }); }
    else if (act === 'specifics') { t.textContent = 'Checking...'; api('POST', '/api/listings2/' + sku + '/specifics', {}).then(function (d) { if (!d.success) alert(d.error); load(); }); }
    else if (act === 'rfk') api('POST', '/api/listings2/' + sku + '/action', { action: 'ready_for_kendall' }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'approve') api('POST', '/api/listings2/' + sku + '/action', { action: act }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'approve_ready') {
      // Straight from Needs attention: the server lists the amber warnings first, and only a Yes sends confirmed:true.
      api('POST', '/api/listings2/' + sku + '/action', { action: 'approve' }).then(function (d) {
        if (d.success) { load(); return; }
        if (!d.needs_confirm) { alert(d.error || 'Could not approve.'); load(); return; }
        sheet('<h3>Approve with these warnings?</h3><ul>' + (d.warnings || []).map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul><p>It moves to Ready. Nothing is sent to eBay.</p><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Approve</button></div>');
        $('#cancel').onclick = closeSheet;
        $('#ok').onclick = function () {
          $('#ok').disabled = true;
          api('POST', '/api/listings2/' + sku + '/action', { action: 'approve', confirmed: true }).then(function (r) { if (!r.success) { sheetError(r.error || 'Could not approve.'); $('#ok').disabled = false; return; } closeSheet(); load(); })
            .catch(function () { sheetError('No answer from the app. Nothing was changed.'); $('#ok').disabled = false; });
        };
      }).catch(function () { alert('No answer from the app. Nothing was changed.'); });
    }
    else if (act === 'regen') {
      sheet('<h3>Regenerate</h3><p>Rewrites the title, condition text, description and price estimate from the photos and notes. Photos, weight, box, category and specifics stay. The card goes back to Needs attention. Nothing is sent to eBay.</p><label for="rgnote">What should it fix? (optional)</label><textarea id="rgnote" placeholder="e.g. it has a charger; the screen is cracked"></textarea><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Regenerate</button></div>');
      $('#cancel').onclick = closeSheet;
      $('#ok').onclick = function () {
        var ok = $('#ok'); ok.disabled = true; ok.textContent = 'Regenerating...';
        api('POST', '/api/listings2/' + sku + '/regenerate', { notes: $('#rgnote').value }).then(function (d) {
          if (!d.success) { sheetError(d.error || 'Could not regenerate.'); ok.disabled = false; ok.textContent = 'Regenerate'; return; }
          closeSheet(); load();
        }).catch(function () { sheetError('No answer from the app. Check the card before trying again.'); ok.disabled = false; ok.textContent = 'Regenerate'; });
      };
    }
    else if (act === 'use_change' || act === 'keep_mine') { var itu = find(sku); liveConfirm(itu, act === 'use_change' ? 'The rule\'s change replaces your text in the app.' : 'Your text stays as it is in the app.', act === 'use_change' ? 'Use the change' : 'Keep mine', function () { api('POST', '/api/listings2/' + sku + '/action', { action: act, confirmed: true }).then(function (d) { if (!d.success) alert(d.error); load(); }); }); }
    else if (act === 'sendback') {
      sheet('<h3>Send back</h3><label for="nt">Short note for Reese</label><textarea id="nt"></textarea><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Send back</button></div>');
      $('#cancel').onclick = closeSheet; $('#ok').onclick = function () { api('POST', '/api/listings2/' + sku + '/action', { action: 'send_back', note: $('#nt').value }).then(afterSave); };
    }
    else if (act === 'list') {
      var it = find(sku);
      if (state.busy[sku]) return;                                    // already sending: a second tap does nothing
      confirmSheet('List on eBay', 'List "' + it.title + '" at ' + money(it.price.amount) + '?', 'List on eBay', function () {
        if (state.busy[sku]) return;
        state.busy[sku] = true;
        var listBtns = document.querySelectorAll('[data-act="list"][data-sku="' + sku + '"]');
        listBtns.forEach(function (b) { b.disabled = true; b.textContent = 'Listing on eBay...'; });
        listOne(sku).then(function (d) {
          delete state.busy[sku];
          if (!d.success) { sheet('<h3>eBay did not take it</h3><div class="err">' + esc(d.ebay_reason || d.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
          return load();
        }).catch(function () {
          delete state.busy[sku];
          sheet('<h3>No answer</h3><div class="err">The app did not get an answer, so it cannot say whether the listing went to eBay. Check the Listed filter before trying again.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet;
          load();
        });
      });
    }
    else if (act === 'schedtoggle') { state.open[sku + ':sched'] = !state.open[sku + ':sched']; render(); }
    else if (act === 'schedule') {
      var its = find(sku), pk = document.getElementById('schedat_' + sku);
      if (state.busy[sku] || !its) return;
      var chs = checkSched(pk ? pk.value : state.schedAt[sku]);
      if (chs.error) { sheet('<h3>Schedule on eBay</h3><div class="err">' + esc(chs.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      confirmSheet('Schedule on eBay', 'Schedule SKU ' + sku + ' on eBay for ' + fmtPacific(chs.iso) + '?', 'Schedule', function () {
        if (state.busy[sku]) return;
        state.busy[sku] = true;
        document.querySelectorAll('[data-act="schedule"][data-sku="' + sku + '"],[data-act="list"][data-sku="' + sku + '"]').forEach(function (b) { b.disabled = true; if (b.dataset.act === 'schedule') b.textContent = 'Scheduling...'; });
        listOne(sku, chs.iso).then(function (d) {
          delete state.busy[sku];
          if (!d.success) { sheet('<h3>eBay did not schedule it</h3><div class="err">' + esc(d.ebay_reason || d.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
          else delete state.schedAt[sku];
          return load();
        }).catch(function () {
          delete state.busy[sku];
          sheet('<h3>No answer</h3><div class="err">The app did not get an answer, so it cannot say whether the listing was scheduled on eBay. Check the Scheduled filter before trying again.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet;
          load();
        });
      });
    }
    else if (act === 'dots') {
      sheet('<h3>SKU ' + esc(sku) + '</h3><div class="btns"><button id="hide">Take off this page</button></div><div class="btns"><button id="cancel">Close</button></div>');
      $('#cancel').onclick = closeSheet;
      $('#hide').onclick = function () { confirmSheet('Take off this page?', 'The photos and listing record stay on disk.', 'Take off page', function () { fetch('/api/listings/' + sku + '/hide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(load); }); };
    }
    else if (act === 'pleft' || act === 'pright') {
      var it3 = find(sku), i = parseInt(t.dataset.i, 10), j = act === 'pleft' ? i - 1 : i + 1;
      if (j < 0 || j >= it3.photos.length) return;
      var order = it3.photos.slice(); var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      api('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_order: order } }).then(function (d) { if (!d.success) alert(d.error); load(); });
    }
  });
  function runBulk(skus, scheduleIso) {
    if (state.bulk) return;
    var verb = scheduleIso ? 'Schedule' : 'List';
    var out = [];
    state.bulk = { done: 0, total: skus.length, verb: verb };
    skus.forEach(function (s) { state.busy[s] = true; });      // a card's own List button ignores taps while the run is going
    render();
    var step = function (i) {
      if (i >= skus.length) return Promise.resolve();
      state.bulk.done = i + 1; render();                                   // "Listing 3 of 17..."
      return listOne(skus[i], scheduleIso).then(function (d) { if (!d.success) out.push('SKU ' + skus[i] + ': ' + (d.ebay_reason || d.error)); }).catch(function () { out.push('SKU ' + skus[i] + ': no answer from the app, check the Listed filter before trying again'); }).then(function () { return step(i + 1); });
    };
    step(0).then(function () {
      state.bulk = null; state.selected = {}; state.busy = {};
      if (out.length) { sheet('<h3>Some were not ' + (scheduleIso ? 'scheduled' : 'listed') + '</h3><div class="err">' + out.map(esc).join('<br>') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
      return load();
    }).catch(function () { state.bulk = null; state.busy = {}; render(); });
  }
  $('#barbtn').onclick = function () {
    if (state.bulk) return;
    var skus = selectedSkus();
    if (!skus.length) return;
    confirmSheet('List selected', 'List ' + skus.length + ' item' + (skus.length === 1 ? '' : 's') + ' on eBay?', 'List selected', function () { runBulk(skus, null); });
  };
  $('#schedbtn').onclick = function () {
    if (state.bulk) return;
    var skus = selectedSkus();
    if (!skus.length) return;
    var chk = checkSched($('#schedat').value);
    if (chk.error) { sheet('<h3>Schedule selected</h3><div class="err">' + esc(chk.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
    confirmSheet('Schedule selected', 'This will schedule ' + skus.length + ' listing' + (skus.length === 1 ? '' : 's') + ' on eBay for ' + fmtPacific(chk.iso) + '.', 'Schedule ' + skus.length, function () { runBulk(skus, chk.iso); });
  };
  document.addEventListener('input', function (ev) { var i = ev.target; if (i && i.dataset && i.dataset.schedat) state.schedAt[i.dataset.schedat] = i.value; });
  document.addEventListener('change', function (ev) { var i = ev.target; if (i && i.dataset && i.dataset.schedat) state.schedAt[i.dataset.schedat] = i.value; });
  // Take LISTED cards off the page (local only: photos and records stay). The server counts the real list first.
  function hideListed(body) {
    api('POST', '/api/listings2/hide', Object.assign({ preview: true }, body)).then(function (d) {
      if (d.success && !d.needs_confirm) { sheet('<h3>Take off this page</h3><div class="small">' + esc(d.note || 'Nothing to hide.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      if (!d.needs_confirm) { sheet('<h3>Take off this page</h3><div class="err">' + esc(d.error || 'Could not do that.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      confirmSheet('Take off this page?', d.header + '. The photos and listing records stay on disk, and nothing on eBay changes. Items that are not listed stay on the page.', 'Take ' + d.count + ' off page', function () {
        api('POST', '/api/listings2/hide', Object.assign({ confirmed: true }, body)).then(function (r) {
          state.hideSel = {};
          if (r.success && r.hidden < d.count) { setTimeout(function () { sheet('<h3>Take off this page</h3><div class="small">' + r.hidden + ' of ' + d.count + ' were taken off. The rest changed while you were looking.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }, 50); }
          if (!r.success) { sheet('<h3>Take off this page</h3><div class="err">' + esc(r.error || 'Could not hide them.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
          load();
        }).catch(function () { sheet('<h3>No answer</h3><div class="err">The app did not get an answer. Nothing may have been hidden. Reload the page to see.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; });
      });
    }).catch(function () { sheet('<h3>Take off this page</h3><div class="err">Could not reach the server. Nothing was hidden.</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; });
  }
  // Tidy unlisted drafts (text and price flags only, never a listed item). The server counts the real list first.
  function tidyDrafts() {
    var close = '<div class="btns"><button id="cancel">Close</button></div>';
    var info = function (h) { sheet('<h3>Tidy drafts</h3>' + h + close); $('#cancel').onclick = closeSheet; };
    api('POST', '/api/listings2/tidy', { preview: true }).then(function (d) {
      if (d.success && !d.needs_confirm) { info('<div class="small">' + esc(d.note || 'Nothing to tidy.') + '</div>'); return; }
      if (!d.needs_confirm) { info('<div class="err">' + esc(d.error || 'Could not do that.') + '</div>'); return; }
      confirmSheet('Tidy drafts?', d.header + '. Nothing on eBay changes and no price is changed. Listed items and cards already sent for approval are left alone.', 'Tidy ' + d.count, function () {
        api('POST', '/api/listings2/tidy', { confirmed: true }).then(function (r) {
          if (!r.success) { info('<div class="err">' + esc(r.error || 'Could not tidy them.') + '</div>'); return; }
          load();
          if (r.tidied < r.count) setTimeout(function () { info('<div class="small">' + r.tidied + ' of ' + r.count + ' were tidied. The rest changed or were busy. Run Tidy drafts again.</div>'); }, 0);
        }).catch(function () { info('<div class="err">The app did not get an answer. Reload the page to see what changed.</div>'); });
      });
    }).catch(function () { info('<div class="err">Could not reach the server. Nothing was changed.</div>'); });
  }
  $('#hidebtn').onclick = function () {
    var skus = Object.keys(state.hideSel).filter(function (k) { return state.hideSel[k]; });
    if (skus.length) hideListed({ skus: skus });
  };
  $('#veil').addEventListener('click', function (e) { if (e.target.id === 'veil') closeSheet(); });
  if (ROLE === 'admin') {
    var lsw = document.getElementById('livesw');
    if (lsw) lsw.onclick = function () {
      $('#toolsbox').classList.remove('open');
      var turningOn = !state.settings.live_send;
      var go = function () { api('POST', '/api/listings2/settings', { live_send: turningOn }).then(function (d) { if (d.success) load(); }); };
      if (!turningOn) { go(); return; }
      confirmSheet('Turn on live sending?', 'List on eBay will put real listings on eBay from this page. Turn it off again any time.', 'Turn on', go);
    };
    var sw = document.getElementById('reesesw');
    if (sw) sw.onclick = function () { api('POST', '/api/listings2/settings', { reese_can_list: !state.settings.reese_can_list }).then(function (d) { if (d.success) { $('#toolsbox').classList.remove('open'); load(); } }); };
  }
  load();
}).replace(/^function\s*\(\)\s*\{/, '').replace(/\}\s*$/, '');

function tools(role) {
  var L = [['/orders', 'Orders'], ['/stale-stock', 'Stale stock'], ['/ship-check', 'Shipping check'], ['/markdown', 'Markdowns'], ['/profit-checks', 'Profit checks'], ['/payouts', 'Payouts'], ['/promoted', 'Promoted']];
  if (role === 'admin') L = L.concat([['/package-audit', 'Package audit'], ['/condition-fix', 'Fix sealed listings'], ['/revise-text', 'Revise listing text'], ['/revise-package', 'Revise package'], ['/intel', 'Sales intel'], ['/settings', 'Settings']]);
  L.push(['/api/listings', 'Old listings page']);
  var links = L.map(function (l) { return '<a href="' + l[0] + '">' + l[1] + '</a>'; }).join('');
  // Kendall's switches come first, so they are never below the fold on a small window
  var admin = role === 'admin'
    ? '<button id="livesw" type="button">Live sending to eBay: <span id="livestate"></span></button><button id="reesesw" type="button">Reese can list his own Ready items: <span id="reesestate"></span></button><button id="hidelisted" type="button">Hide all listed</button><button id="clearpage" type="button">Clear page</button><button id="tidydrafts" type="button">Tidy drafts</button><hr>'
    : '';
  return admin + links;
}

function renderPage(opts) {
  opts = opts || {};
  var role = opts.role === 'admin' ? 'admin' : 'staff';
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>XRT Listings</title><style>' + CSS + '</style></head><body>'
    + '<div id="livebanner" class="livebanner" role="status"><span id="livetext"></span><button id="liveoff" type="button">Turn off</button></div>'
    + '<div class="top"><div class="toprow"><b id="count">Listings</b><div class="menu"><button id="tools" type="button">Tools</button><div class="menubox" id="toolsbox">' + tools(role) + '</div></div></div>'
    + '<div class="chips" id="chips"></div><button id="selall" type="button" style="display:none">Select all Ready</button></div>'
    + '<div class="wrap"><div id="list"><div class="empty">Loading...</div></div></div>'
    + '<div class="bar" id="bar"><div class="schedwrap" id="schedwrap"><label for="schedat">Schedule start (Pacific time)</label><input type="datetime-local" id="schedat"></div><div class="barrow"><button class="main" id="barbtn" type="button">List selected (0)</button><button id="schedbtn" type="button" style="display:none">Schedule selected (0)</button></div><button id="hidebtn" type="button" style="display:none">Take selected off this page (0)</button></div>'
    + '<div class="viewer" id="viewer" role="dialog" aria-label="Photo viewer"></div>'
    + '<div class="veil" id="veil"><div class="sheet" id="sheet"></div></div>'
    + '<script>' + require('./xrt-test-level').clientScript() + '</script>'
    + '<script>window.__ROLE__=' + JSON.stringify(role) + ';(function(){' + CLIENT + '})();</script>'
    + '</body></html>';
}

module.exports = { renderPage: renderPage, CSS: CSS };
