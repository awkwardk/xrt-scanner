(function(){
  var $ = function(id){ return document.getElementById(id); };
  var state = { preview: null, job: null };
  var picks = {};
  var filter = 'all';
  var timer = null;

  function el(tag, attrs, text){
    var e = document.createElement(tag);
    if(attrs) Object.keys(attrs).forEach(function(k){ if(k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); });
    if(text != null) e.textContent = text;
    return e;
  }
  function say(text, bad){ var s = $('status'); if(!s) return; s.textContent = text || ''; s.className = bad ? 'bad' : 'muted'; }
  function api(method, url, body){
    var opts = { method: method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' };
    if(body) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function(r){ return r.json().then(function(j){ j.__status = r.status; return j; }); });
  }
  function wt(lb){
    var total = Math.round((parseFloat(lb) || 0) * 16);
    if(total < 0) total = 0;
    return Math.floor(total / 16) + ' lb ' + (total % 16) + ' oz';
  }
  function box(side){
    if(!side || !(side.length > 0 && side.width > 0 && side.height > 0)) return 'no box';
    return side.length + ' x ' + side.width + ' x ' + side.height;
  }
  function rows(){ return (state.preview && state.preview.rows) || []; }
  function selected(){
    return rows().filter(function(r){
      if(r.blocked) return false;
      var on = picks[r.itemId] != null ? !!picks[r.itemId] : !!r.checked;
      return on;
    });
  }
  function updateBar(){
    var n = selected().length;
    $('selCount').textContent = n + ' selected';
    var ready = n > 0 && $('who').value.trim() && $('typed').value.trim().toUpperCase() === (CFG.confirmWord || 'REVISE');
    $('reviseBtn').disabled = !ready;
    $('reviseBtn').textContent = n ? ('Revise ' + n + ' package' + (n === 1 ? '' : 's') + ' on eBay') : 'Revise selected listings';
  }
  function paintRow(r){
    var wrap = el('div', { 'class': 'row', 'data-row': r.itemId, 'data-mismatch': r.mismatch ? '1' : '0', 'data-blocked': r.blocked ? '1' : '0' });
    var lab = el('label', { 'class': 'pick' });
    var cb = el('input', { type: 'checkbox', 'data-item': r.itemId });
    if(r.blocked){ cb.disabled = true; cb.checked = false; }
    else cb.checked = picks[r.itemId] != null ? !!picks[r.itemId] : !!r.checked;
    cb.addEventListener('change', function(){ picks[r.itemId] = cb.checked; updateBar(); });
    lab.appendChild(cb);
    var t = el('span');
    t.appendChild(document.createTextNode('SKU ' + (r.sku || '')));
    t.appendChild(el('div', { 'class': 'sub' }, (r.title || '') + (r.listingDate ? (' · listed ' + r.listingDate) : '')));
    t.appendChild(el('div', { 'class': 'sub' }, 'Item ' + r.itemId));
    lab.appendChild(t);
    wrap.appendChild(lab);
    if(r.blocked) wrap.appendChild(el('div', { 'class': 'note bad' }, 'Blocked. This SKU is never changed from this page.'));
    if(r.checkWeight) wrap.appendChild(el('div', { 'class': 'note' }, 'Check weight'));
    (r.notes || []).forEach(function(n){ wrap.appendChild(el('div', { 'class': 'note' }, n)); });
    wrap.appendChild(el('div', { 'class': 'note' }, r.why || ''));
    var pair = el('div', { 'class': 'pair' });
    var now = el('div', { 'class': 'box' });
    now.appendChild(el('div', { 'class': 'lbl' }, 'Now'));
    now.appendChild(el('div', null, 'Weight ' + wt(r.before && r.before.weightLb)));
    now.appendChild(el('div', null, 'Box ' + box(r.before)));
    now.appendChild(el('div', null, 'Policy ' + ((r.before && r.before.policyName) || 'none')));
    var next = el('div', { 'class': 'box after' });
    next.appendChild(el('div', { 'class': 'lbl' }, 'After'));
    next.appendChild(el('div', null, 'Weight ' + wt(r.after && r.after.weightLb)));
    next.appendChild(el('div', null, 'Box ' + box(r.after)));
    next.appendChild(el('div', null, 'Policy ' + ((r.after && r.after.policyName) || '')));
    pair.appendChild(now);
    pair.appendChild(next);
    wrap.appendChild(pair);
    return wrap;
  }
  function paint(){
    var host = $('rows');
    while(host.firstChild) host.removeChild(host.firstChild);
    var list = rows().filter(function(r){ return filter === 'all' || r.mismatch || r.blocked; });
    if(!list.length){
      host.appendChild(el('p', { 'class': 'muted' }, state.preview && state.preview.status === 'ready' ? 'Nothing in this filter.' : 'No preview yet.'));
    }
    list.forEach(function(r){ host.appendChild(paintRow(r)); });
    var p = state.preview;
    if(p && p.status === 'reading') say('Reading listings: ' + (p.done || 0) + ' of ' + (p.total == null ? '…' : p.total));
    else if(p && p.status === 'stopped-518') say(p.error || "eBay's daily limit is used up. Try again after 12:00 AM Pacific.", true);
    else if(p && p.error) say(p.error, true);
    else if(p && p.status === 'ready'){
      var c = p.counts || {};
      var skip = p.skipSummary || {};
      var line = (c.total || 0) + ' listings. ' + (c.mismatch || 0) + ' policy does not match the weight. ' + (c.blocked || 0) + ' blocked.';
      if(c.checkWeight) line += ' ' + c.checkWeight + ' check weight, left out of Select all.';
      if(skip.total) line += ' ' + (skip.text || (skip.total + ' skipped.'));
      if(skip.auth) line += ' Reconnect eBay from the listings page, then preview again.';
      say(line, !!skip.auth);
    }
    if(p && $('calls')) $('calls').textContent = 'eBay calls used today: ' + (state.tradingCalls == null ? '…' : state.tradingCalls);
    paintJob();
    var selBtn = $('selectMismatch');
    if(selBtn) selBtn.textContent = allMismatchSelected() ? 'Clear mismatched' : 'Select all mismatched';
    updateBar();
  }
  function paintJob(){
    var job = state.job;
    var box = $('jobBox');
    if(!job){ box.hidden = true; return; }
    box.hidden = false;
    var c = job.counts || {};
    $('jobText').textContent = (job.message || job.status || '') + ' ' + (c.ok || 0) + ' revised, ' + (c.failed || 0) + ' not changed, ' + (c.pending || 0) + ' waiting.';
    var host = $('jobRows');
    while(host.firstChild) host.removeChild(host.firstChild);
    (job.rows || []).forEach(function(r){
      host.appendChild(el('div', { 'class': 'sub' }, 'SKU ' + r.sku + ' · ' + r.status + (r.error ? (' · ' + r.error) : '')));
    });
    $('resumeBtn').hidden = !job.canResume;
    $('stopBtn').hidden = job.status !== 'running';
  }
  function load(){
    return api('GET', '/api/package-revise/state').then(function(d){
      if(d.error && d.__status === 403){ say(d.error, true); return; }
      state.preview = d.preview || null;
      state.job = d.job || null;
      state.tradingCalls = d.tradingCalls;
      paint();
      var running = (state.preview && state.preview.status === 'reading') || (state.job && state.job.status === 'running');
      if(running && !timer) timer = setInterval(load, 2000);
      if(!running && timer){ clearInterval(timer); timer = null; }
    }).catch(function(){ say('Could not load the page.', true); });
  }
  function preview(body){
    say('Starting the preview…');
    api('POST', '/api/package-revise/preview', body).then(function(d){
      if(d.error){ say(d.error, true); return; }
      say('Reading listings. Nothing is revised yet.');
      load();
    }).catch(function(){ say('Could not start the preview.', true); });
  }
  $('previewAll').addEventListener('click', function(){ preview({ scope: 'all', reserve: parseInt($('reserve').value, 10) || 0 }); });
  $('previewNamed').addEventListener('click', function(){ preview({ scope: 'named', query: $('namedBox').value, reserve: parseInt($('reserve').value, 10) || 0 }); });
  $('filterMismatch').addEventListener('click', function(){ filter = 'mismatch'; paint(); });
  $('filterAll').addEventListener('click', function(){ filter = 'all'; paint(); });
  function selectableMismatch(){
    return rows().filter(function(r){ return r.mismatch && !r.blocked && !r.checkWeight; });
  }
  function allMismatchSelected(){
    var list = selectableMismatch();
    return list.length > 0 && list.every(function(r){ return !!picks[r.itemId]; });
  }
  $('selectMismatch').addEventListener('click', function(){
    var turnOn = !allMismatchSelected();
    rows().forEach(function(r){
      if(r.blocked || r.checkWeight || !r.mismatch) return;
      picks[r.itemId] = turnOn;
    });
    filter = 'mismatch';
    var btn = $('selectMismatch');
    if(btn) btn.textContent = turnOn ? 'Clear mismatched' : 'Select all mismatched';
    paint();
  });
  $('who').addEventListener('input', updateBar);
  $('typed').addEventListener('input', updateBar);
  $('reviseBtn').addEventListener('click', function(){
    var items = selected().map(function(r){ return { itemId: r.itemId }; });
    if(!items.length) return;
    if(!window.confirm('This will change ' + items.length + ' live eBay listing' + (items.length === 1 ? '' : 's') + '\n\n' + 'Revise ' + items.length + ' package' + (items.length === 1 ? '' : 's') + ' on eBay? Only weight, box, and shipping policy are sent.')) return;
    $('reviseBtn').disabled = true;
    api('POST', '/api/package-revise/apply', {
      confirm: $('typed').value.trim().toUpperCase(),
      name: $('who').value.trim(),
      reserve: parseInt($('reserve').value, 10) || 0,
      items: items
    }).then(function(d){
      if(d.error){ say(d.error, true); updateBar(); return; }
      say('Sending. You can leave this page.');
      load();
    }).catch(function(){ say('Could not start the revise.', true); updateBar(); });
  });
  $('resumeBtn').addEventListener('click', function(){
    api('POST', '/api/package-revise/resume', {}).then(function(d){ if(d.error) say(d.error, true); else say('Resumed.'); load(); });
  });
  $('stopBtn').addEventListener('click', function(){
    api('POST', '/api/package-revise/stop', {}).then(function(d){ say(d.error || 'It will stop after the current listing.', !!d.error); load(); });
  });
  load();
})();
