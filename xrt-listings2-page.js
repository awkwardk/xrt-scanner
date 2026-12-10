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
  '.menubox{position:absolute;right:0;top:48px;z-index:9;background:#fff;border:1px solid #b8bec6;border-radius:8px;min-width:200px;display:none;padding:4px}',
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
  '.status.ready,.status.listed{background:#e6f4ea;color:#14602b}',
  '.status.needs_attention{background:#fff1d6;color:#7a4a00}',
  '.status.ready_for_kendall{background:#e6f4ea;color:#14602b}',
  '.info{background:#eceef1;color:#3d444d;padding:8px 12px;font-size:13px}',
  '.reasons{background:#fff8e8;color:#5c3a00;padding:6px 12px 10px}',
  '.reasons li{margin:6px 0 0 18px}',
  '.reasons button{min-height:44px;margin:4px 6px 0 0;background:#fff;border-color:#d9b36a}',
  '.actions{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px}',
  '.actions button{flex:1 1 0;font-size:13px;padding:0 6px}',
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
  '.photos{display:none;padding:8px 12px;gap:6px;overflow-x:auto;border-top:1px solid #eceef1}',
  '.photos.open{display:flex}',
  '.thumb{flex:0 0 auto;width:96px}',
  '.thumb img{width:96px;height:72px;object-fit:cover;border-radius:6px;display:block}',
  '.thumb div{display:flex;gap:4px;margin-top:2px}',
  '.thumb button{min-width:44px;padding:0}',
  '.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #d9dce1;padding:8px 12px;display:none;z-index:6}',
  '.bar.on{display:block}',
  '.bar button{width:100%}',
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
  '.empty{padding:24px 12px;text-align:center;color:#5f6670}'
].join('');

var CLIENT = String(function () {
  var ROLE = window.__ROLE__;
  var state = { items: [], counts: {}, settings: {}, filter: 'all', open: {}, photos: {}, selected: {} };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function money(n) { return '$' + Number(n || 0).toFixed(2); }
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

  // A clear banner at the top while live sending is on. It turns itself off after two hours (the server enforces that).
  function paintBanner() {
    var b = document.getElementById('livebanner'); if (!b) return;
    var on = !!state.settings.live_send;
    b.classList.toggle('on', on);
    if (!on) return;
    var left = state.settings.live_send_expires_at ? Math.max(0, Math.round((Date.parse(state.settings.live_send_expires_at) - Date.now()) / 60000)) : 0;
    var t = state.settings.live_send_expires_at ? new Date(state.settings.live_send_expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    document.getElementById('livetext').textContent = 'Live sending ON. List on eBay puts real listings on eBay. It turns off by itself at ' + t + ' (' + left + ' min).';
    var off = document.getElementById('liveoff'); if (off) off.style.display = ROLE === 'admin' ? '' : 'none';
  }
  setInterval(function () { if (state.settings.live_send && Date.parse(state.settings.live_send_expires_at) <= Date.now()) load(); else paintBanner(); }, 30000);
  var liveoffBtn = document.getElementById('liveoff');
  if (liveoffBtn) liveoffBtn.onclick = function () { api('POST', '/api/listings2/settings', { live_send: false }).then(function () { load(); }); };

  function chips() {
    var c = state.counts, defs = [['all', 'All'], ['needs_attention', 'Needs attention'], ['ready_for_kendall', 'Ready for Kendall'], ['ready', 'Ready'], ['listed', 'Listed']];
    $('#chips').innerHTML = defs.map(function (d) {
      return '<button class="chip' + (state.filter === d[0] ? ' on' : '') + '" data-filter="' + d[0] + '">' + d[1] + ' ' + (c[d[0]] || 0) + '</button>';
    }).join('');
    $('#count').textContent = 'Listings (' + (c.all || 0) + ')';
  }

  function reasonsHtml(it) {
    var r = it.attention || [];
    if (!r.length) return '';
    var shown = state.open[it.sku + ':more'] ? r : r.slice(0, 3);
    var li = shown.map(function (x) {
      var btn = '';
      if (x.button && x.button.kind === 'lot_choices') btn = (x.button.choices || []).map(function (n) { return '<button data-act="lot" data-sku="' + it.sku + '" data-n="' + n + '">Use ' + n + '</button>'; }).join('');
      if (x.button && x.button.kind === 'add_closing') btn = '<button data-act="add_closing" data-sku="' + it.sku + '">Add the closing line</button>';
      if (x.button && x.button.kind === 'pending_change') btn = '<button data-act="use_change" data-sku="' + it.sku + '">Use the change</button><button data-act="keep_mine" data-sku="' + it.sku + '">Keep mine</button>';
      return '<li>' + esc(x.text) + btn + '</li>';
    }).join('');
    var more = r.length > 3 && !state.open[it.sku + ':more'] ? '<button data-act="more" data-sku="' + it.sku + '">+' + (r.length - 3) + ' more</button>' : '';
    return '<div class="reasons"><ul>' + li + '</ul>' + more + '</div>';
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
    if (it.status === 'ready_for_kendall' && it.approval && it.approval.sent_by) t += ' (' + esc(it.approval.sent_by) + ')';
    return '<div class="status ' + it.status + '">' + (it.status === 'listed' ? t : esc(t).replace(/&amp;/g, '&')) + '</div>';
  }

  function buttonsHtml(it) {
    var s = it.status, a = '';
    var l2 = state.settings;
    if (s === 'listed') {
      a += '<button data-act="preview" data-sku="' + it.sku + '">Preview what was sent</button>';
      if (ROLE === 'admin' && it.price_changed_since_sent) a += '<button class="main" data-act="sendprice" data-sku="' + it.sku + '">Send new price and offers to eBay?</button>';
    } else {
      a += '<button data-act="preview" data-sku="' + it.sku + '">Preview what eBay gets</button>';
      var blocks = (it.attention || []).some(function (r) { return r.blocking; });
      if (ROLE === 'admin') {
        if (s === 'ready_for_kendall') a += '<button data-act="approve" data-sku="' + it.sku + '">Approve</button><button data-act="sendback" data-sku="' + it.sku + '">Send back</button>';
        a = '<button class="main" data-act="list" data-sku="' + it.sku + '"' + (blocks ? ' disabled' : '') + '>List on eBay</button>' + a;
      } else if (l2.reese_can_list && s === 'ready') {
        a = '<button class="main" data-act="list" data-sku="' + it.sku + '">List on eBay</button>' + a;
      } else if (s === 'ready_for_kendall') {
        a = '<button class="main" data-act="list" data-sku="' + it.sku + '" disabled>Waiting for Kendall\'s approval</button>' + a;
      } else {
        a = '<button class="main" data-act="rfk" data-sku="' + it.sku + '"' + (it.can_send_for_approval ? '' : ' disabled') + '>Ready for Kendall</button>' + a;
      }
    }
    a += '<button data-act="details" data-sku="' + it.sku + '">Details</button><button data-act="photos" data-sku="' + it.sku + '">Photos</button><button data-act="dots" data-sku="' + it.sku + '" aria-label="More">...</button>';
    return '<div class="actions">' + a + '</div>';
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
      ['Lot size', String(it.lot.lot_size) + ' (quantity ' + it.lot.quantity + ')'],
      ['Shelf', esc(it.shelf)],
      ['Category', esc(it.category_id)]
    ]);
    h += '<h4>Item specifics</h4><p class="small">' + (it.specifics_checked ? 'Checked with eBay. ' : 'Not checked with eBay yet. ') + (it.specifics_missing.length ? esc("Couldn't find: " + it.specifics_missing.join(', ')) : '') + '</p>' + (it.status === 'listed' ? '' : '<button data-act="specifics" data-sku="' + it.sku + '">Check item specifics with eBay</button>');
    if (it.specifics.length) h += '' + rows(it.specifics.map(function (s) { return [s.name, esc(s.value) + (s.confirmed ? '' : ' (unconfirmed)')]; }));
    h += '<h4>Description</h4><div class="desc">' + (it.description_html || '') + '</div>';
    if (it.description_problems && it.description_problems.length) h += '<p class="small">' + it.description_problems.map(esc).join(' ') + '</p>';
    h += '<h4>Condition text</h4><p class="small">' + esc(it.condition.text) + '</p>';
    if (it.comps.sold.length || it.comps.asking.length) {
      h += '<h4>Comparable listings (information only)</h4><p class="small">' + it.comps.sold.concat(it.comps.asking).slice(0, 8).map(function (c) { return esc(c.title) + ' ' + money(c.total != null ? c.total : c.price); }).join('<br>') + '</p>';
    }
    if (it.edit_history.length) h += '<h4>Who changed what</h4><p class="small">' + it.edit_history.slice(-8).map(function (e) { return esc((e.at || '').slice(0, 16).replace('T', ' ')) + ' ' + esc(e.by || '') + ': ' + esc(e.field); }).join('<br>') + '</p>';
    return h;
  }

  function card(it) {
    var photo = it.photos && it.photos.length ? '<img alt="" loading="lazy" src="/api/photo/' + esc(it.sku) + '/' + esc(it.photos[0]) + '">' : '<div class="nophoto small">No photos yet</div>';
    var cb = it.status === 'listed' ? '' : '<label class="sel"><input type="checkbox" class="bulk" data-sku="' + it.sku + '"' + (state.selected[it.sku] ? ' checked' : '') + ' aria-label="Select SKU ' + it.sku + '"></label>';
    var w = it.weight, b = it.box;
    var weightLine = w.packed_text ? esc(w.packed_text) + (w.source === 'scale' ? ' <span class="lab">(scale ' + esc(w.scale_text) + ' + padding)</span>' : (w.source === 'actual_package' ? ' <span class="lab">(set by you)</span>' : ' <span class="lab">(saved weight)</span>')) : '<span class="lab">not saved</span>';
    var shipsLine = it.shipping ? esc(it.shipping.policy_name) + ' <span class="lab">(from packed weight)</span>' : '<span class="lab">needs a weight</span>';
    var cond = it.condition.chosen ? esc(it.condition.label) : 'Not chosen yet';
    var inc = it.included.length ? it.included.map(esc).join(', ') : 'nothing listed';
    var notInc = it.not_included.length ? it.not_included.map(esc).join(', ') : 'nothing listed';
    var priceNote = it.price.note ? ' <span class="lab">' + esc(it.price.note) + '</span>' : '';
    var accept = it.offer_left_off ? '<div id="offeroff_' + it.sku + '">' + esc(it.offer_left_off) + '</div><div class="lab">' + esc(it.auto_accept.source_text) + ' (not sent)</div>' : it.auto_accept.amount != null ? '<div>' + esc(it.auto_accept.text) + '</div><div class="lab">' + esc(it.auto_accept.source_text) + '</div>' : '<div class="lab">No auto-accept until there is a price.</div>';
    var editable = it.status !== 'listed' || ROLE === 'admin';
    var E = function (what) { return editable ? '<button class="edit" data-edit="' + what + '" data-sku="' + it.sku + '">edit</button>' : ''; };
    var priceEdit = ROLE === 'admin' ? E('price') : '';
    var acceptEdit = ROLE === 'admin' ? '<button class="edit" data-edit="accept" data-sku="' + it.sku + '">edit</button>' : '';
    return '<div class="card" data-sku="' + it.sku + '" data-status="' + it.status + '">'
      + '<div class="photo">' + photo + cb + '</div>'
      + '<div class="sec"><div class="lab">SKU ' + esc(it.sku) + '</div>' + (editable ? '<div class="titlewrap" data-edit="title" data-sku="' + it.sku + '" role="button" tabindex="0">' : '<div class="titlewrap">') + '<span class="title">' + esc(it.title) + '</span>' + (editable ? '<span class="editlink">edit</span>' : '') + '</div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><span class="lab">PRICE</span> <span class="val">' + money(it.price.amount) + '</span>' + priceNote + '</div><div>' + priceEdit + '</div></div>'
      + '<div class="row"><div class="grow">' + accept + '</div><div>' + acceptEdit + '</div></div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><div><span class="lab">WEIGHT</span> ' + weightLine + '</div>'
      + '<div><span class="lab">BOX</span> ' + (b.text ? esc(b.text) + (b.set_by_you ? ' <span class="lab">(set by you)</span>' : '') : '<span class="lab">not saved</span>') + '</div>'
      + '<div><span class="lab">SHIPS</span> ' + shipsLine + '</div></div><div>' + E('weight') + '</div></div></div>'
      + '<div class="sec"><div class="row"><div class="grow"><div class="lab">WHAT\'S OFFERED</div><div>Condition: ' + cond + '</div><div class="small">' + esc(it.condition.text) + '</div>'
      + '<div class="small">Included: ' + inc + '</div><div class="small">Not included: ' + notInc + '</div>'
      + '<div class="small">Lot size: ' + it.lot.lot_size + (it.lot.quantity > 1 ? ', quantity ' + it.lot.quantity : '') + '</div></div><div>' + E('offered') + '</div></div></div>'
      + statusHtml(it) + sendErrorHtml(it) + reasonsHtml(it) + buttonsHtml(it)
      + '<div class="photos' + (state.photos[it.sku] ? ' open' : '') + '" id="ph_' + it.sku + '">' + (it.photos || []).map(function (p, i) {
        return '<div class="thumb"><img alt="" loading="lazy" src="/api/photo/' + esc(it.sku) + '/' + esc(p) + '"><div><button data-act="pleft" data-sku="' + it.sku + '" data-i="' + i + '" aria-label="Move earlier">&lt;</button><button data-act="pright" data-sku="' + it.sku + '" data-i="' + i + '" aria-label="Move later">&gt;</button></div></div>';
      }).join('') + '</div>'
      + '<div class="details' + (state.open[it.sku] ? ' open' : '') + '">' + detailsHtml(it) + '</div>'
      + '</div>';
  }

  function render() {
    chips();
    var f = state.filter;
    var list = state.items.filter(function (i) { return f === 'all' || i.status === f; });
    $('#list').innerHTML = list.length ? list.map(card).join('') : '<div class="empty">Nothing here.</div>';
    var n = Object.keys(state.selected).filter(function (k) { return state.selected[k]; }).length;
    $('#bar').classList.toggle('on', n > 0);
    $('#barbtn').textContent = 'List selected (' + n + ')';
    var rs = document.getElementById('reesestate'); if (rs) rs.textContent = state.settings.reese_can_list ? 'On' : 'Off';
    var ls = document.getElementById('livestate'); if (ls) ls.textContent = state.settings.live_send ? 'On' : 'Off';
    paintBanner();
  }

  // ───── sheets (one small window for each edit, preview, confirm) ─────
  function sheet(html) { $('#sheet').innerHTML = html; $('#veil').classList.add('open'); }
  function closeSheet() { $('#veil').classList.remove('open'); $('#sheet').innerHTML = ''; }
  function sheetError(msg) { var e = $('#sheet .err'); if (!e) { var d = document.createElement('div'); d.className = 'err'; $('#sheet').appendChild(d); e = d; } e.textContent = msg; }
  function afterSave(d) {
    if (!d.success) { sheetError(d.error || 'Could not save.'); return; }
    closeSheet(); load();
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
      var opts = [[1000, 'New'], [1500, 'New other / Open box'], [3000, 'Used'], [7000, 'For parts or not working']].map(function (o) { return '<option value="' + o[0] + '"' + (it.condition.id === o[0] && it.condition.chosen ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
      sheet('<h3>What\'s offered</h3><label for="cid">Condition</label><select id="cid">' + (it.condition.chosen ? '' : '<option value="" selected>Pick one</option>') + opts + '</select>'
        + '<label for="ct">Condition text</label><textarea id="ct">' + esc(it.condition.text) + '</textarea>'
        + '<label for="inc">Included (one per line)</label><textarea id="inc">' + esc(it.included.join('\n')) + '</textarea>'
        + '<label for="ninc">Not included (one per line)</label><textarea id="ninc">' + esc(it.not_included.join('\n')) + '</textarea>'
        + '<label for="lot">Lot size</label><input id="lot" inputmode="numeric" value="' + it.lot.lot_size + '">'
        + '<label for="qty">Quantity</label><input id="qty" inputmode="numeric" value="' + it.lot.quantity + '">'
        + '<div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Save</button></div>');
      $('#ok').onclick = function () {
        var f = {};
        if ($('#cid').value) f.condition_id = $('#cid').value;
        if ($('#ct').value !== it.condition.text) f.condition_box = $('#ct').value;
        if ($('#inc').value !== it.included.join('\n')) f.included = $('#inc').value;
        if ($('#ninc').value !== it.not_included.join('\n')) f.not_included = $('#ninc').value;
        if (String($('#lot').value) !== String(it.lot.lot_size)) f.lot_size = $('#lot').value;
        if (String($('#qty').value) !== String(it.lot.quantity)) f.quantity = $('#qty').value;
        if (!Object.keys(f).length) { closeSheet(); return; }
        save(f);
      };
    }
    var c = $('#cancel'); if (c) c.onclick = closeSheet;
  }

  function preview(sku) {
    api('POST', '/api/listings2/' + sku + '/preview', {}).then(function (d) {
      var it = find(sku);
      var p = d.payload || (it && it.sent_to_ebay && it.sent_to_ebay.payload);
      if (!p) { sheet('<h3>Preview what eBay gets</h3><div class="err">' + esc(d.error || 'Nothing to preview.') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; return; }
      var sent = !d.success && it && it.status === 'listed';
      var rows = [
        ['Title', p.title], ['Price', money(p.price)], ['Quantity', p.quantity], ['Lot size', p.lot_size],
        ['Condition', p.condition_id + ' - ' + p.condition_text], ['Category', p.category_id],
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

  function listOne(sku) {
    return api('POST', '/api/listings2/' + sku + '/publish', {});
  }
  function confirmSheet(title, text, yes, cb) {
    sheet('<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">' + esc(yes) + '</button></div>');
    $('#cancel').onclick = closeSheet; $('#ok').onclick = function () { closeSheet(); cb(); };
  }

  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('button,a,input,[data-edit]'); if (!t) { $('#toolsbox').classList.remove('open'); return; }
    if (t.id === 'tools') { $('#toolsbox').classList.toggle('open'); return; }
    if (t.dataset.filter) { state.filter = t.dataset.filter; render(); return; }
    if (t.classList.contains('bulk')) { state.selected[t.dataset.sku] = t.checked; render(); return; }
    var sku = t.dataset.sku;
    if (t.dataset.edit) { edit(sku, t.dataset.edit); return; }
    var act = t.dataset.act;
    if (!act) { if (t.id === 'clearpage') { $('#toolsbox').classList.remove('open'); confirmSheet('Clear page', 'This hides every listing from the page. Photos and records stay on disk.', 'Clear page', function () { api('POST', '/api/clear-listings', { confirm: 'CLEAR' }).then(load); }); } return; }
    if (act === 'details') { state.open[sku] = !state.open[sku]; render(); }
    else if (act === 'photos') { state.photos[sku] = !state.photos[sku]; render(); }
    else if (act === 'more') { state.open[sku + ':more'] = true; render(); }
    else if (act === 'preview') preview(sku);
    else if (act === 'lot') api('POST', '/api/listings2/' + sku + '/edit', { fields: { lot_size: t.dataset.n } }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'add_closing') api('POST', '/api/listings2/' + sku + '/action', { action: 'add_closing_line' }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'specifics') { t.textContent = 'Checking...'; api('POST', '/api/listings2/' + sku + '/specifics', {}).then(function (d) { if (!d.success) alert(d.error); load(); }); }
    else if (act === 'rfk') api('POST', '/api/listings2/' + sku + '/action', { action: 'ready_for_kendall' }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'approve' || act === 'use_change' || act === 'keep_mine') api('POST', '/api/listings2/' + sku + '/action', { action: act }).then(function (d) { if (!d.success) alert(d.error); load(); });
    else if (act === 'sendback') {
      sheet('<h3>Send back</h3><label for="nt">Short note for Reese</label><textarea id="nt"></textarea><div class="btns"><button id="cancel">Cancel</button><button class="main" id="ok">Send back</button></div>');
      $('#cancel').onclick = closeSheet; $('#ok').onclick = function () { api('POST', '/api/listings2/' + sku + '/action', { action: 'send_back', note: $('#nt').value }).then(afterSave); };
    }
    else if (act === 'list') {
      var it = find(sku);
      confirmSheet('List on eBay', 'List "' + it.title + '" at ' + money(it.price.amount) + '?', 'List on eBay', function () {
        listOne(sku).then(function (d) { if (!d.success) { sheet('<h3>eBay did not take it</h3><div class="err">' + esc(d.ebay_reason || d.error) + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; } load(); });
      });
    }
    else if (act === 'sendprice') {
      var it2 = find(sku);
      confirmSheet('Send new price and offers to eBay?', 'New price ' + money(it2.price.amount) + ', auto-accept ' + money(it2.auto_accept.amount) + '.', 'Send', function () {
        api('POST', '/api/listings2/' + sku + '/send-price', {}).then(function (d) { if (!d.success) alert(d.error); load(); });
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
  $('#barbtn').onclick = function () {
    var skus = Object.keys(state.selected).filter(function (k) { return state.selected[k]; });
    confirmSheet('List selected', 'List ' + skus.length + ' item' + (skus.length === 1 ? '' : 's') + ' on eBay?', 'List selected', function () {
      var out = [];
      skus.reduce(function (p, s) { return p.then(function () { return listOne(s).then(function (d) { if (!d.success) out.push('SKU ' + s + ': ' + (d.ebay_reason || d.error)); }); }); }, Promise.resolve()).then(function () {
        state.selected = {};
        if (out.length) { sheet('<h3>Some were not listed</h3><div class="err">' + out.map(esc).join('<br>') + '</div><div class="btns"><button id="cancel">Close</button></div>'); $('#cancel').onclick = closeSheet; }
        load();
      });
    });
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
  if (role === 'admin') L = L.concat([['/package-audit', 'Package audit'], ['/condition-fix', 'Fix sealed listings'], ['/revise-text', 'Revise listing text'], ['/revise-package', 'Revise package'], ['/settings', 'Settings']]);
  L.push(['/api/listings', 'Old listings page']);
  var h = L.map(function (l) { return '<a href="' + l[0] + '">' + l[1] + '</a>'; }).join('');
  if (role === 'admin') h += '<button id="livesw" type="button">Live sending to eBay: <span id="livestate"></span></button><button id="reesesw" type="button">Reese can list his own Ready items: <span id="reesestate"></span></button><button id="clearpage" type="button">Clear page</button>';
  return h;
}

function renderPage(opts) {
  opts = opts || {};
  var role = opts.role === 'admin' ? 'admin' : 'staff';
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>XRT Listings</title><style>' + CSS + '</style></head><body>'
    + '<div id="livebanner" class="livebanner" role="status"><span id="livetext"></span><button id="liveoff" type="button">Turn off</button></div>'
    + '<div class="top"><div class="toprow"><b id="count">Listings</b><div class="menu"><button id="tools" type="button">Tools</button><div class="menubox" id="toolsbox">' + tools(role) + '</div></div></div>'
    + '<div class="chips" id="chips"></div></div>'
    + '<div class="wrap"><div id="list"><div class="empty">Loading...</div></div></div>'
    + '<div class="bar" id="bar"><button class="main" id="barbtn" type="button">List selected (0)</button></div>'
    + '<div class="veil" id="veil"><div class="sheet" id="sheet"></div></div>'
    + '<script>window.__ROLE__=' + JSON.stringify(role) + ';(function(){' + CLIENT + '})();</script>'
    + '</body></html>';
}

module.exports = { renderPage: renderPage, CSS: CSS };
