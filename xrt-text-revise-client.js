(function(){
  var $ = function(id){ return document.getElementById(id); };
  var state = { preview: null, job: null, staged: {}, calls: null };
  var edits = {};
  var picks = {};
  var timer = null;

  function el(tag, attrs, text){
    var e = document.createElement(tag);
    if(attrs) Object.keys(attrs).forEach(function(k){ if(k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); });
    if(text != null) e.textContent = text;
    return e;
  }
  function say(text, bad){ var s = $('status'); s.textContent = text; s.className = bad ? 'bad' : 'muted'; }
  function api(method, url, body){
    var opts = { method: method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' };
    if(body) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function(r){ return r.json().then(function(j){ j.__status = r.status; return j; }); });
  }
  function block(label, value, cls){
    var d = el('div');
    d.appendChild(el('div', { 'class': 'lbl' }, label));
    d.appendChild(el('div', { 'class': 'box' + (cls ? ' ' + cls : '') }, value || '(empty)'));
    return d;
  }
  function allRows(){
    var rows = [];
    if(state.preview && state.preview.rows) rows = rows.concat(state.preview.rows);
    Object.keys(state.staged || {}).forEach(function(id){
      var r = state.staged[id];
      if(!rows.some(function(x){ return x.itemId === r.itemId; })) rows.push(r);
    });
    return rows;
  }
  function renderRow(r){
    var wrap = el('div', { 'class': 'row', 'data-row': r.itemId });
    var lab = el('label', { 'class': 'pick' });
    var cb = el('input', { type: 'checkbox', 'data-item': r.itemId });
    if(r.blocked){ cb.disabled = true; cb.checked = false; }
    else { cb.checked = picks[r.itemId] != null ? !!picks[r.itemId] : !!r.checked; }
    cb.addEventListener('change', function(){ picks[r.itemId] = cb.checked; updateBar(); });
    lab.appendChild(cb);
    var t = el('span');
    t.appendChild(document.createTextNode('SKU ' + r.sku));
    t.appendChild(el('div', { 'class': 'sub' }, r.title));
    var what = [];
    if(r.changed.title) what.push('title');
    if(r.changed.conditionDescription) what.push('condition description');
    if(r.changed.description) what.push('description');
    t.appendChild(el('div', { 'class': 'sub' }, 'Item ' + r.itemId + ' \u00b7 changes: ' + (what.join(', ') || 'nothing yet')));
    lab.appendChild(t);
    wrap.appendChild(lab);
    (r.notes || []).forEach(function(n){ wrap.appendChild(el('div', { 'class': 'note' }, n)); });
    if(r.blocked) wrap.appendChild(el('div', { 'class': 'note bad' }, CFG.protectedNote || 'Blocked. This SKU is never changed from this page.'));
    var det = el('details');
    det.appendChild(el('summary', null, 'Show before and after'));
    if(r.changed.title){ det.appendChild(block('Title now', r.before.title)); det.appendChild(block('Title after', r.after.title, 'after')); }
    if(r.changed.conditionDescription){ det.appendChild(block('Condition description now', r.before.conditionDescription)); det.appendChild(block('Condition description after', r.after.conditionDescription, 'after')); }
    if(r.changed.description){
      (r.descriptionRemoved || []).forEach(function(s){ det.appendChild(block('Description: remove', s)); });
      (r.descriptionAdded || []).forEach(function(s){ det.appendChild(block('Description: add', s, 'after')); });
      if(!(r.descriptionRemoved || []).length && !(r.descriptionAdded || []).length) det.appendChild(el('div', { 'class': 'note' }, 'The description wording is the same. Only the HTML around it changes.'));
    }
    if(!r.blocked){
      var ed = el('button', { type: 'button', 'class': 'btn light mini' }, 'Edit text');
      ed.addEventListener('click', function(){ openEdit(r, det, ed); });
      det.appendChild(ed);
    }
    wrap.appendChild(det);
    return wrap;
  }
  function openEdit(r, host, btn){
    btn.disabled = true;
    api('GET', '/api/text-revise/row?itemId=' + encodeURIComponent(r.itemId)).then(function(d){
      var row = d.row || r;
      var cur = edits[r.itemId] || {};
      var form = el('div');
      form.appendChild(el('div', { 'class': 'lbl' }, 'Title after'));
      var ti = el('input', { type: 'text', maxlength: String(CFG.titleMax) }); ti.value = cur.title != null ? cur.title : row.after.title;
      form.appendChild(ti);
      var ci = null;
      if(row.sendCondition){
        form.appendChild(el('div', { 'class': 'lbl' }, 'Condition description after'));
        ci = el('textarea'); ci.value = cur.conditionDescription != null ? cur.conditionDescription : row.after.conditionDescription;
        form.appendChild(ci);
      }
      form.appendChild(el('div', { 'class': 'lbl' }, 'Description after (HTML)'));
      var di = el('textarea'); di.style.minHeight = '160px'; di.value = cur.description != null ? cur.description : row.after.description;
      form.appendChild(di);
      var keep = el('button', { type: 'button', 'class': 'btn alt mini' }, 'Use my text');
      keep.addEventListener('click', function(){
        var e = {};
        if(ti.value !== row.after.title) e.title = ti.value;
        if(ci && ci.value !== row.after.conditionDescription) e.conditionDescription = ci.value;
        if(di.value !== row.after.description) e.description = di.value;
        edits[r.itemId] = e;
        say('Your text for SKU ' + r.sku + ' will be sent if the listing is checked.');
      });
      form.appendChild(keep);
      host.appendChild(form);
    }).catch(function(){ say('Could not load the full text.', true); btn.disabled = false; });
  }
  function renderGroups(){
    var host = $('groups');
    host.textContent = '';
    var rows = allRows();
    CFG.groups.concat(['blocked']).forEach(function(g){
      var list = rows.filter(function(r){ return r.group === g; });
      if(!list.length) return;
      var card = el('div', { 'class': 'card', 'data-group': g });
      card.appendChild(el('h2', null, (g === 'blocked' ? 'Blocked' : CFG.labels[g]) + ' (' + list.length + ')'));
      card.appendChild(el('p', { 'class': 'muted', style: 'margin:0' }, g === 'blocked' ? 'These can never be revised from this page.' : CFG.help[g]));
      if(g !== 'blocked'){
        var all = el('button', { type: 'button', 'class': 'btn light mini', 'data-all': g }, 'Select all');
        var none = el('button', { type: 'button', 'class': 'btn light mini', 'data-none': g }, 'Select none');
        all.addEventListener('click', function(){ list.forEach(function(r){ picks[r.itemId] = true; }); renderGroups(); });
        none.addEventListener('click', function(){ list.forEach(function(r){ picks[r.itemId] = false; }); renderGroups(); });
        card.appendChild(all); card.appendChild(none);
      }
      list.forEach(function(r){ card.appendChild(renderRow(r)); });
      host.appendChild(card);
    });
    updateBar();
  }
  function selectedIds(){
    var ids = [];
    document.querySelectorAll('input[data-item]').forEach(function(cb){ if(cb.checked && !cb.disabled) ids.push(cb.getAttribute('data-item')); });
    var sid = $('singleForm').getAttribute('data-item');
    if(sid && !$('singleForm').hidden && $('singlePick').checked && ids.indexOf(sid) < 0) ids.push(sid);
    return ids;
  }
  function updateBar(){
    var n = selectedIds().length;
    $('selCount').textContent = n + ' selected';
    var running = state.job && state.job.status === 'running';
    var ok = n > 0 && $('typed').value.trim().toUpperCase() === CFG.confirmWord && !running;
    $('reviseBtn').disabled = !ok;
    $('reviseBtn').textContent = n ? ('Revise ' + n + ' listing' + (n === 1 ? '' : 's') + ' on eBay') : 'Revise selected listings';
  }
  function renderJob(){
    var j = state.job;
    $('jobBox').hidden = !j;
    if(!j) return;
    var c = j.counts || { total: 0, ok: 0, failed: 0, pending: 0 };
    var text = 'Job ' + j.id + ': ' + c.ok + ' sent, ' + c.failed + ' not changed, ' + c.pending + ' left. Status: ' + j.status + '.';
    if(j.status === 'stopped-518') text += " eBay's daily limit was reached. It resets at " + (j.resetAtLocal || j.resetAt) + '. The ' + c.pending + ' left are saved. Tap Resume after that.';
    else if(j.message) text += ' ' + j.message;
    $('jobText').textContent = text;
    var rows = $('jobRows'); rows.textContent = '';
    (j.rows || []).forEach(function(r){
      var label = r.status === 'ok' ? 'sent' : (r.status === 'failed' ? ('not changed. ' + r.error) : 'waiting');
      var extra = r.verified === true ? ' (confirmed on eBay)' : (r.verified === false ? ' (eBay did not show it yet)' : '');
      var line = el('div', { 'class': 'row ' + (r.status === 'ok' ? 'good' : (r.status === 'failed' ? 'bad' : '')) }, 'SKU ' + r.sku + ': ' + label + extra);
      rows.appendChild(line);
    });
    $('resumeBtn').hidden = !j.canResume;
    $('stopBtn').hidden = j.status !== 'running';
  }
  function renderStatus(){
    var p = state.preview;
    if(state.calls != null) $('calls').textContent = 'eBay calls this server has made today: ' + state.calls + '.';
    if(!p){ say('No preview yet.'); return; }
    var built = p.builtAt ? new Date(p.builtAt).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }) + ' PT' : '';
    var parts = [];
    if(p.status === 'reading') parts.push('Reading listings from eBay: ' + p.done + ' of ' + p.total + '...');
    else if(p.status === 'stopped-518') parts.push("eBay's daily limit was reached after " + p.done + ' of ' + p.total + ' listings. Showing what was read. Try again after 12:00 AM Pacific.');
    else if(p.status === 'error') parts.push(p.error || 'The preview did not finish.');
    else parts.push('Preview ready (' + p.done + ' read' + (p.cached ? ', ' + p.cached + ' reused from the last 6 hours' : '') + ').');
    if(p.counts) parts.push(p.counts.total + ' listings would change: ' + CFG.groups.filter(function(g){ return p.counts[g]; }).map(function(g){ return CFG.labels[g] + ' ' + p.counts[g]; }).join(', ') + '.');
    if(built) parts.push('Built ' + built + '.');
    say(parts.join(' '), p.status === 'error' || p.status === 'stopped-518');
  }
  function load(){
    return api('GET', '/api/text-revise/state').then(function(d){
      if(d.error && d.__status >= 400){ say(d.error, true); return; }
      state.preview = d.preview || null; state.job = d.job || null; state.staged = d.staged || {}; state.calls = d.tradingCalls;
      CFG.protectedNote = d.protectedNote;
      renderStatus(); renderGroups(); renderJob();
      var busy = (state.preview && state.preview.status === 'reading') || (state.job && state.job.status === 'running');
      clearTimeout(timer);
      if(busy) timer = setTimeout(load, 2500);
    }).catch(function(){ say('Could not reach the app. Try again.', true); });
  }
  function previewButtons(disabled){ ['previewSeed', 'previewAll', 'previewNamed'].forEach(function(id){ $(id).disabled = disabled; }); }
  function startPreview(body){
    say('Starting...');
    previewButtons(true);
    api('POST', '/api/text-revise/preview', body).then(function(d){
      previewButtons(false);
      if(d.error){ say(d.error, true); return; }
      load();
    }).catch(function(){ say('Could not start the preview.', true); previewButtons(false); });
  }
  $('previewSeed').onclick = function(){ startPreview({ scope: 'seed' }); };
  $('previewAll').onclick = function(){
    if(!window.confirm('Read every active listing from eBay? This uses one eBay call per listing and changes nothing.')) return;
    startPreview({ scope: 'all' });
  };
  $('previewNamed').onclick = function(){
    var v = $('namedBox').value.trim();
    if(!v){ say('Type at least one SKU or item number.', true); return; }
    startPreview({ scope: 'named', query: v });
  };
  function loadSingle(q){
    if(!q){ say('Type a SKU or item number.', true); return; }
    say('Loading ' + q + ' from eBay...');
    api('POST', '/api/text-revise/single', { query: q }).then(function(d){
      if(d.error){ say(d.error, true); return; }
      var r = d.row;
      state.staged[r.itemId] = r;
      var f = $('singleForm');
      f.hidden = false; f.setAttribute('data-item', r.itemId);
      $('singleHead').textContent = 'SKU ' + r.sku + ' \u00b7 item ' + r.itemId + ' \u00b7 ' + (r.conditionName || r.conditionId) + (r.blocked ? ' \u00b7 BLOCKED' : '');
      var n = $('singleNotes'); n.textContent = '';
      (r.notes || []).forEach(function(t){ n.appendChild(el('div', { 'class': 'note' }, t)); });
      if(r.blocked) n.appendChild(el('div', { 'class': 'note bad' }, CFG.protectedNote || 'Blocked.'));
      $('singleTitle').value = r.after.title; $('singleCond').value = r.after.conditionDescription; $('singleDesc').value = r.after.description;
      $('singleCond').disabled = !r.sendCondition;
      $('singleTitleCount').textContent = String($('singleTitle').value.length);
      $('singlePick').checked = !r.blocked; $('singlePick').disabled = !!r.blocked;
      say('Loaded SKU ' + r.sku + '. Check the text, type ' + CFG.confirmWord + ' below, and send.');
      updateBar();
    }).catch(function(){ say('Could not load that listing.', true); });
  }
  $('singleLoad').onclick = function(){ loadSingle($('singleQuery').value.trim()); };
  $('singleOrion').onclick = function(){ $('singleQuery').value = '800883713913'; loadSingle('800883713913'); };
  $('singleTitle').addEventListener('input', function(){ $('singleTitleCount').textContent = String($('singleTitle').value.length); });
  $('singlePick').addEventListener('change', updateBar);
  $('typed').addEventListener('input', updateBar);
  try { $('who').value = localStorage.getItem('xrtReviseName') || ''; } catch(e){}

  $('reviseBtn').onclick = function(){
    var ids = selectedIds();
    if(!ids.length) return;
    var who = $('who').value.trim();
    if(!who){ say('Type your name first so the log shows who did it.', true); return; }
    try { localStorage.setItem('xrtReviseName', who); } catch(e){}
    var sid = $('singleForm').getAttribute('data-item');
    var items = ids.map(function(id){
      var o = { itemId: id };
      var e = edits[id] || {};
      Object.keys(e).forEach(function(k){ o[k] = e[k]; });
      if(id === sid && !$('singleForm').hidden){
        var r = state.staged[id];
        if(r){
          if($('singleTitle').value !== r.after.title) o.title = $('singleTitle').value;
          if(!$('singleCond').disabled && $('singleCond').value !== r.after.conditionDescription) o.conditionDescription = $('singleCond').value;
          if($('singleDesc').value !== r.after.description) o.description = $('singleDesc').value;
        }
      }
      return o;
    });
    if(!window.confirm('This will change ' + items.length + ' live eBay listing' + (items.length === 1 ? '' : 's') + '\n\n' + 'Send ' + items.length + ' listing' + (items.length === 1 ? '' : 's') + ' to eBay? Only the title, condition description, and description change.')) return;
    $('reviseBtn').disabled = true;
    say('Sending...');
    api('POST', '/api/text-revise/apply', { confirm: $('typed').value.trim().toUpperCase(), name: who, items: items, verify: $('verify').checked, reserve: parseInt($('reserve').value, 10) || 0 }).then(function(d){
      if(d.error){ say(d.error, true); updateBar(); return; }
      $('typed').value = '';
      say('Started. ' + (d.queued || items.length) + ' queued. The calls are paced about 1.5 seconds apart.');
      load();
    }).catch(function(){ say('Could not start. Nothing was sent.', true); updateBar(); });
  };
  $('resumeBtn').onclick = function(){
    api('POST', '/api/text-revise/resume', {}).then(function(d){ if(d.error) say(d.error, true); else say('Resumed.'); load(); });
  };
  $('stopBtn').onclick = function(){
    api('POST', '/api/text-revise/stop', {}).then(function(d){ say(d.error || 'It will stop after the current listing.', !!d.error); load(); });
  };
  $('showLog').onclick = function(){
    api('GET', '/api/text-revise/log?limit=40').then(function(d){
      var box = $('logBox'); box.textContent = '';
      var list = d.entries || [];
      if(!list.length){ box.textContent = 'No revisions logged yet.'; return; }
      list.forEach(function(e){
        var row = el('div', { 'class': 'row' });
        row.appendChild(el('div', { 'class': e.ok ? 'good' : 'bad' }, new Date(e.at).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }) + ' PT \u00b7 SKU ' + e.sku + ' \u00b7 ' + (e.ok ? 'sent' : 'not changed') + ' \u00b7 by ' + e.by));
        if(e.error) row.appendChild(el('div', { 'class': 'muted' }, e.error));
        row.appendChild(el('div', { 'class': 'muted' }, 'Sent: ' + (e.sent || []).join(', ')));
        if(e.before && e.after){
          if(e.after.title != null) row.appendChild(el('div', { 'class': 'muted' }, 'Title: ' + e.before.title + ' \u2192 ' + e.after.title));
          if(e.after.conditionDescription != null) row.appendChild(el('div', { 'class': 'muted' }, 'Condition: ' + e.before.conditionDescription + ' \u2192 ' + e.after.conditionDescription));
        }
        box.appendChild(row);
      });
    });
  };
  load();
})();
