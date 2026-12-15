'use strict';
// Revise listing text. Plans, checks, and records a text-only revise of live
// listings. No network and no disk here: server.js reads GetItem, sends the
// revise, and saves files. Only Title, ConditionDescription, and Description
// can ever be sent. Price, photos, condition id, shipping, and quantity are
// not in the request.

var condition = require('./xrt-condition');
var conditionFix = require('./xrt-condition-fix');

var TITLE_MAX = 80;
var COND_MAX = 1000;
var DESC_MAX = 500000;
var CONFIRM_WORD = 'REVISE';
var PACE_MS = 1500;
var READ_PACE_MS = 400;
var LOG_MAX = 5000;
var GROUPS = ['review', 'working', 'asis', 'sealed', 'other', 'manual'];
var GROUP_LABEL = {
  review: 'Review first',
  working: 'Working line',
  asis: 'As-is lead',
  sealed: 'Sealed / open box',
  other: 'Other text fixes',
  manual: 'Typed by hand'
};
var GROUP_HELP = {
  review: 'Live text says untested or power tested only, but an older listing said it worked. These start unchecked. Open each one and decide.',
  working: 'Writes the fixed Main function works sentence ("Tested: powers on and ...") to the condition description. Only for items whose saved test level is Main function works.',
  asis: 'Starts the condition description with "This item is being sold as-is." and the Condition section of the description.',
  sealed: 'New and open box listings: sealed wording, no untested wording.',
  other: 'Other wording the current rules would change.',
  manual: 'Text you typed or an approved hand fix.'
};
var PROTECTED_NOTE = 'Blocked. This SKU is never changed from this page.';

// Tonight's dry run of the live listings: [item number, SKU].
var SEED_DRY_RUN = [["800778010555", "1848"], ["800778017761", "1850"], ["800778022920", "1851"], ["800778029853", "1852"], ["800778033384", "1853"], ["800778034438", "1854"], ["800778039915", "1856"], ["800778044687", "1857"], ["800778058446", "1859"], ["800883692664", "2323-H2"], ["800883693349", "2324-H2"], ["801009504965", "2477-B4"], ["800883713913", "2254-E2"], ["801009514411", "1656g4"], ["800662182182", "2749-E4"], ["800663350314", "2763-D3"], ["800663352256", "2762-E3"], ["800663353712", "2761-E3"], ["800663355655", "2759-E3"], ["800663357002", "2757-E3"], ["800663358478", "2755-F2"], ["800668512600", "2766-D4"], ["800821741926", "2482-B4"], ["800821979227", "2122-D5"], ["800822973111", "1776"], ["800823562143", "2441-E1"], ["800827193611", "2111-C3"], ["800832242455", "2400-D1"], ["800838603841", "1340E3"], ["800838628904", "1761g2"], ["800838818838", "2494-D2"], ["800843184785", "2284-F3"], ["800843207769", "2291-C2"], ["800843249656", "2265-F3"], ["800724979836", "2889-H3"], ["800852264246", "1727e4"], ["800852299648", "2144-D1"], ["800852302774", "1650g4"], ["800852396813", "1760g2"], ["800853515864", "2495-D2"], ["800853541912", "2421-F3"], ["800983117683", "1721f5"], ["800853652334", "2328-H2"], ["800983144282", "2121-D5"], ["800983169905", "2119-D5"], ["800983200509", "1143-C3"], ["800983287929", "1397C2"], ["800983342972", "1514F3"], ["800855949964", "2335-I2"], ["800855974030", "2325-H2"], ["800986958518", "2168-G3"], ["800857411538", "2311-C3"], ["800857461806", "2312-C3"], ["800857508121", "1671-g4"], ["800857573005", "2164-G2"], ["800860923244", "1690f2"], ["800860943311", "1389F2"], ["800860966113", "1481-c2"], ["800861878044", "2499-B2"], ["800861888508", "1670g4"], ["800861898560", "2021-F1"], ["800861913878", "1661"], ["800861924321", "2536-B2"], ["800864963648", "2501-B2"], ["800864996556", "2484-B4"], ["800991928150", "3112-E3"], ["800869460127", "2338-I2"], ["800869531827", "2317-H2"], ["800869606241", "2308-C3"], ["800996036925", "3127-G2"], ["800996037423", "3126-C2"], ["800873358982", "2248-C1"], ["800873400477", "2167-G3"], ["800874431437", "1515F3"], ["800874435113", "1633"], ["800874447054", "e2"], ["800874474525", "1673g4"], ["801001014449", "3132-D3"], ["801002539435", "3137"], ["801002539689", "3135-C4"], ["800878657520", "2077-G1"], ["800878692916", "2116-D5"], ["801004300325", "3149-G4"], ["801004303190", "3146-D3"], ["800883691498", "2327-H2"], ["801017710723", "3155-F4"], ["801017710486", "3156-F4"], ["801017710254", "3157-F4"], ["801017710071", "3158-C2"], ["801017709551", "3160-C3"], ["800987525696", "3097-B1"], ["800991931553", "3109-E3"], ["800987525926", "3096-B1"], ["800987525453", "3098-B1"]];

// Approved hand fixes. Each one applies to the live text only when the text it
// replaces is still there.
var MANUAL_FIXES = [
  {
    itemId: '800883713913',
    sku: '2254-E2',
    label: 'Orion VCR: bring back the tested claim',
    titleAppend: ' Tested',
    // approved by hand for this one live listing; it does not depend on the test-level rule
    conditionAppend: 'Tested and confirmed to play VHS tapes.',
    replaceInDescription: [
      {
        from: 'The unit powers on. No further testing was conducted to confirm playback, recording, or other advanced functions.',
        to: 'The unit was tested and plays VHS tapes.'
      }
    ]
  }
];

var UNTESTED_RE = /\b(?:untested|not\s+(?:been\s+)?(?:fully\s+)?(?:powered\s+on|tested)|was\s+not\s+tested|no\s+(?:specific\s+)?(?:power|functional)[^.]{0,50}?testing\s+was\s+performed|could\s+not\s+be\s+verified|power[\s-]?tested\s+only|only\s+power[\s-]?tested)\b/i;

function str(v){ return v == null ? '' : String(v); }
function digits(v){ return str(v).replace(/\D/g, ''); }
function plain(s){
  var t = str(s);
  if(/&lt;\/?[a-z]/i.test(t)) t = t.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
  return t.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}
function clip(s, n){ s = str(s); return s.length > n ? s.slice(0, n) : s; }
function xmlEscape(s){
  return str(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function cdataSafe(s){ return str(s).replace(/]]>/g, ']]]]><![CDATA[>'); }

function isProtectedSku(sku){ return conditionFix.isProtectedSku(sku); }

function seedItems(){
  return SEED_DRY_RUN.map(function(p){ return { itemId: p[0], sku: p[1] }; });
}
function manualFixFor(itemId){
  var id = digits(itemId);
  for(var i = 0; i < MANUAL_FIXES.length; i++){ if(MANUAL_FIXES[i].itemId === id) return MANUAL_FIXES[i]; }
  return null;
}

// Applies an approved hand fix to the proposed text. Returns notes for the card.
function applyManualFix(after, fix){
  var notes = [];
  if(!fix) return notes;
  if(fix.titleAppend){
    var t = str(after.title);
    if(/\btested$/i.test(t)){ /* already says Tested */ }
    else if((t + fix.titleAppend).length <= TITLE_MAX) after.title = t + fix.titleAppend;
    else notes.push('"' + fix.titleAppend.trim() + '" does not fit in ' + TITLE_MAX + ' characters, so the title stays as it is.');
  }
  if(fix.conditionAppend){
    var cd = str(after.conditionDescription).replace(/\s+$/, '');
    if(cd.indexOf(fix.conditionAppend) < 0) after.conditionDescription = cd ? (/[.!?]$/.test(cd) ? cd : cd + '.') + ' ' + fix.conditionAppend : fix.conditionAppend;
  }
  (fix.replaceInDescription || []).forEach(function(r){
    var d = str(after.description);
    if(d.indexOf(r.to) >= 0 && d.indexOf(r.from) < 0) return;
    if(d.indexOf(r.from) >= 0){ after.description = d.replace(r.from, r.to); return; }
    notes.push('The live description no longer has the sentence "' + clip(r.from, 60) + '\u2026", so that part was not changed.');
  });
  return notes;
}

function recordFor(live, ctx){
  var meta = ctx && ctx.meta && typeof ctx.meta === 'object' ? JSON.parse(JSON.stringify(ctx.meta)) : {};
  if(ctx && ctx.notes && !meta.notes) meta.notes = ctx.notes;
  var rec = {
    sku: str(live.sku || (ctx && ctx.sku)),
    meta: meta,
    listing: {
      title: str(live.title),
      condition_box: str(live.conditionDescription),
      description_html: str(live.description),
      condition_id: parseInt(live.conditionId, 10) || 0
    }
  };
  if(ctx && ctx.prior) rec.prior_listing = { title: str(ctx.prior.title), description_html: str(ctx.prior.description_html) };
  return rec;
}

function changedFields(before, after){
  var c = {
    title: str(before.title) !== str(after.title),
    conditionDescription: str(before.conditionDescription) !== str(after.conditionDescription),
    description: str(before.description) !== str(after.description)
  };
  c.any = c.title || c.conditionDescription || c.description;
  return c;
}

function liveTextForCheck(live){
  var d = plain(live.description);
  var i = d.search(/\bSpecifications\b/);
  if(i > 0) d = d.slice(0, i);
  return plain(live.conditionDescription) + ' ' + d;
}

function groupFor(live, before, after, ctx){
  var cid = str(live.conditionId);
  var line = condition.WORKING_LINE;
  var vline = condition.VCR_WORKING_LINE;
  // the fixed Main function works sentence ("Tested: powers on and ...") is the working line now; the old lines still count when already there
  var TL = /Tested: powers on and /;
  var addedWorking = ((after.conditionDescription.indexOf(line) >= 0 || after.conditionDescription.indexOf(vline) >= 0 || TL.test(after.conditionDescription))
    && before.conditionDescription.indexOf(line) < 0 && before.conditionDescription.indexOf(vline) < 0 && !TL.test(before.conditionDescription));
  var lead = condition.AS_IS_LEAD;
  var addedLead = (after.conditionDescription.indexOf(lead) >= 0 && before.conditionDescription.indexOf(lead) < 0)
    || (after.description.indexOf(lead) >= 0 && before.description.indexOf(lead) < 0);
  if(ctx && ctx.manual) return 'manual';
  if(addedWorking && UNTESTED_RE.test(liveTextForCheck(live))) return 'review';
  if(cid === '1000' || cid === '1500') return 'sealed';
  if(addedWorking) return 'working';
  if(addedLead) return 'asis';
  return 'other';
}

// One listing: the live text in, a row out (or null when the rules change nothing sendable).
// ctx: { sku, meta, notes, prior: { title, description_html } }
function planRow(live, ctx){
  ctx = ctx || {};
  live = live || {};
  var itemId = digits(live.itemId || ctx.itemId);
  var sku = str(live.sku || ctx.sku);
  var before = { title: str(live.title), conditionDescription: str(live.conditionDescription), description: str(live.description) };
  var rec = recordFor(live, ctx);
  condition.applyRecord(rec);
  var after = { title: str(rec.listing.title), conditionDescription: str(rec.listing.condition_box), description: str(rec.listing.description_html) };
  var notes = [];
  var fix = ctx.noManual ? null : manualFixFor(itemId);
  if(fix) notes = notes.concat(applyManualFix(after, fix));
  if(after.title.length > TITLE_MAX){
    notes.push('The new title would be ' + after.title.length + ' characters. eBay allows ' + TITLE_MAX + ', so the title is left as it is.');
    after.title = before.title;
  }
  if(!after.title) after.title = before.title;
  var sendCondition = str(live.conditionId) !== '1000';
  if(!sendCondition){
    if(after.conditionDescription !== before.conditionDescription) notes.push('New listings keep no condition note on eBay, so the condition description is not sent.');
    after.conditionDescription = before.conditionDescription;
  }
  if(!after.conditionDescription && before.conditionDescription) after.conditionDescription = before.conditionDescription;
  var changed = changedFields(before, after);
  if(!changed.any && !ctx.forceRow) return null;
  if(changed.title && (live.quantitySold || 0) > 0) notes.push('This listing has sold before. eBay may refuse a title change.');
  var group = groupFor(live, before, after, { manual: !!fix || !changed.any });
  var blocked = isProtectedSku(sku) || isProtectedSku(ctx.sku);
  var delta = conditionFix.sentenceDelta(before.description, after.description);
  return {
    itemId: itemId,
    sku: sku,
    title: before.title,
    conditionId: str(live.conditionId),
    conditionName: str(live.conditionDisplayName),
    group: blocked ? 'blocked' : group,
    label: fix ? fix.label : '',
    evidence: condition.workingEvidence ? condition.workingEvidence(rec) : '',
    blocked: blocked,
    checked: !blocked && group !== 'review',
    sendCondition: sendCondition,
    before: before,
    after: after,
    changed: changed,
    descriptionRemoved: (delta.removed || []).slice(0, 8),
    descriptionAdded: (delta.added || []).slice(0, 8),
    notes: notes
  };
}

function buildPlan(items, contextFor){
  var rows = [];
  var skipped = [];
  (items || []).forEach(function(live){
    if(!live || live.error){
      skipped.push({ itemId: digits(live && live.itemId), sku: str(live && live.sku), reason: (live && live.error) || 'Could not read this listing.' });
      return;
    }
    var status = str(live.listingStatus);
    if(status && status !== 'Active'){
      skipped.push({ itemId: digits(live.itemId), sku: str(live.sku), reason: 'Not active (' + status + ').' });
      return;
    }
    var row = planRow(live, contextFor ? (contextFor(live) || {}) : {});
    if(row) rows.push(row);
  });
  return { rows: rows, skipped: skipped, counts: countGroups(rows) };
}

function countGroups(rows){
  var out = { total: 0, blocked: 0 };
  GROUPS.forEach(function(g){ out[g] = 0; });
  (rows || []).forEach(function(r){
    out.total += 1;
    if(r.group === 'blocked') out.blocked += 1;
    else if(out[r.group] != null) out[r.group] += 1;
  });
  return out;
}

// What the browser may send for one chosen listing.
function validateFields(fields, row){
  fields = fields || {};
  var keys = Object.keys(fields);
  var allowed = { title: 1, conditionDescription: 1, description: 1 };
  for(var i = 0; i < keys.length; i++){
    if(!allowed[keys[i]]) return 'Only the title, condition description, and description can be revised.';
  }
  if(!keys.length) return 'Nothing to change.';
  if(fields.title !== undefined){
    var t = str(fields.title).trim();
    if(!t) return 'The title cannot be empty.';
    if(t.length > TITLE_MAX) return 'The title is ' + t.length + ' characters. eBay allows ' + TITLE_MAX + '.';
    if(/[\r\n]/.test(t)) return 'The title must be one line.';
  }
  if(fields.conditionDescription !== undefined){
    var c = str(fields.conditionDescription).trim();
    if(!c) return 'The condition description cannot be empty.';
    if(c.length > COND_MAX) return 'The condition description is ' + c.length + ' characters. eBay allows ' + COND_MAX + '.';
    if(row && str(row.conditionId) === '1000') return 'New listings keep no condition description on eBay.';
  }
  if(fields.description !== undefined){
    var d = str(fields.description).trim();
    if(!d) return 'The description cannot be empty.';
    if(d.length > DESC_MAX) return 'The description is too long.';
  }
  return '';
}

// Only fields that differ from the live text are sent.
function fieldsToSend(before, after, sendCondition){
  var out = {};
  if(after.title !== undefined && str(after.title) !== str(before.title)) out.title = str(after.title).trim();
  if(sendCondition !== false && after.conditionDescription !== undefined && str(after.conditionDescription) !== str(before.conditionDescription)) out.conditionDescription = str(after.conditionDescription).trim();
  if(after.description !== undefined && str(after.description) !== str(before.description)) out.description = str(after.description);
  return out;
}

function reviseXml(itemId, fields){
  var id = digits(itemId);
  fields = fields || {};
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEscape(id) + '</ItemID>'
    + (fields.title !== undefined ? '<Title>' + xmlEscape(clip(fields.title, TITLE_MAX)) + '</Title>' : '')
    + (fields.description !== undefined ? '<Description><![CDATA[' + cdataSafe(fields.description) + ']]></Description>' : '')
    + (fields.conditionDescription !== undefined ? '<ConditionDescription>' + xmlEscape(fields.conditionDescription) + '</ConditionDescription>' : '')
    + '</Item></ReviseFixedPriceItemRequest>';
}

function ackOf(xml){ var m = str(xml).match(/<Ack>([^<]*)<\/Ack>/); return m ? m[1] : ''; }
function errorOf(xml){
  var t = str(xml);
  var m = t.match(/<LongMessage>([^<]*)<\/LongMessage>/) || t.match(/<ShortMessage>([^<]*)<\/ShortMessage>/);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
}
function outcomeOf(err, status, xml){
  var ack = ackOf(xml);
  var ok = !err && (ack === 'Success' || ack === 'Warning');
  return { ok: ok, error: ok ? '' : (errorOf(xml) || (err && err.message) || ('HTTP ' + status)) };
}

// ---- job state ----

function newJob(opts){
  opts = opts || {};
  return {
    id: 'tr' + (opts.now || Date.now()).toString(36),
    createdAt: new Date(opts.now || Date.now()).toISOString(),
    by: str(opts.by),
    verify: !!opts.verify,
    reserve: Math.max(0, parseInt(opts.reserve, 10) || 0),
    status: 'queued',
    resetAt: '',
    message: '',
    rows: (opts.rows || []).map(function(r){
      return {
        itemId: r.itemId, sku: r.sku, title: r.title || '',
        fields: r.fields, before: r.before, edited: !!r.edited, group: r.group || '',
        status: 'pending', error: '', at: '', verified: null
      };
    })
  };
}
function pendingRows(job){ return ((job && job.rows) || []).filter(function(r){ return r.status === 'pending'; }); }
function jobCounts(job){
  var out = { total: 0, ok: 0, failed: 0, pending: 0 };
  ((job && job.rows) || []).forEach(function(r){
    out.total += 1;
    if(r.status === 'ok') out.ok += 1;
    else if(r.status === 'failed') out.failed += 1;
    else out.pending += 1;
  });
  return out;
}
function stopForLimit(job, resetAt, text){
  job.status = 'stopped-518';
  job.resetAt = str(resetAt);
  job.message = text || '';
  return job;
}
function canResume(job, now){
  if(!job) return { ok: false, error: 'There is nothing to resume.' };
  if(job.status === 'running') return { ok: false, error: 'It is still running.' };
  if(!pendingRows(job).length) return { ok: false, error: 'Nothing is left to send.' };
  if(job.status === 'stopped-518' && job.resetAt){
    var at = Date.parse(job.resetAt);
    var t = now instanceof Date ? now.getTime() : (now == null ? Date.now() : Number(now));
    if(isFinite(at) && t < at) return { ok: false, error: "eBay's daily limit resets at " + job.resetAt + '. Resume after that.' };
  }
  return { ok: true };
}

function logEntry(job, row, result, now){
  return {
    at: new Date(now || Date.now()).toISOString(),
    by: str(job.by),
    role: 'admin',
    jobId: job.id,
    sku: str(row.sku),
    itemId: str(row.itemId),
    call: 'ReviseFixedPriceItem',
    ok: !!result.ok,
    error: str(result.error),
    sent: Object.keys(row.fields || {}),
    edited: !!row.edited,
    before: { title: str(row.before && row.before.title), conditionDescription: str(row.before && row.before.conditionDescription), description: str(row.before && row.before.description) },
    after: { title: row.fields.title !== undefined ? row.fields.title : null, conditionDescription: row.fields.conditionDescription !== undefined ? row.fields.conditionDescription : null, description: row.fields.description !== undefined ? row.fields.description : null }
  };
}
function trimLog(log){
  if(!Array.isArray(log)) return [];
  return log.length > LOG_MAX ? log.slice(log.length - LOG_MAX) : log;
}

// ---- keeping the app's own records in step ----

function applyToListingRecord(rec, fields, by, at){
  if(!rec) return rec;
  rec.listing = rec.listing || {};
  if(fields.title !== undefined) rec.listing.title = fields.title;
  if(fields.conditionDescription !== undefined) rec.listing.condition_box = fields.conditionDescription;
  if(fields.description !== undefined) rec.listing.description_html = fields.description;
  rec.text_revised = { at: at, by: by, fields: Object.keys(fields) };
  return rec;
}
function applyToQueueEntry(entry, fields, by, at){
  if(!entry) return entry;
  entry.improved = entry.improved || {};
  if(fields.title !== undefined) entry.improved.title = fields.title;
  if(fields.conditionDescription !== undefined) entry.improved.condition_box = fields.conditionDescription;
  if(fields.description !== undefined) entry.improved.description_html = fields.description;
  entry.text_revised = { at: at, by: by, fields: Object.keys(fields) };
  return entry;
}
function applyToActiveList(list, itemId, title){
  var changed = false;
  ((list && list.items) || []).forEach(function(row){
    if(String(row.itemId) === String(itemId) && title !== undefined && row.title !== title){ row.title = title; changed = true; }
  });
  return changed;
}

// GetItem agrees with what was sent.
function confirmLive(live, fields){
  if(!live || live.error) return { ok: false, error: (live && live.error) || 'Could not read the listing back.' };
  var bad = [];
  if(fields.title !== undefined && str(live.title).trim() !== str(fields.title).trim()) bad.push('title');
  if(fields.conditionDescription !== undefined && str(live.conditionDescription).trim() !== str(fields.conditionDescription).trim()) bad.push('condition description');
  if(fields.description !== undefined && plain(live.description) !== plain(fields.description)) bad.push('description');
  return { ok: !bad.length, error: bad.length ? ('eBay still shows the old ' + bad.join(' and ') + '.') : '' };
}


// Sends ONE waiting row, then calls done(delayMs). done(null) means the job
// stopped or finished. deps: halted(), send(row, cb), asLimit(err, body),
// readBack(row, cb), updateRecords(row, by), log(entry), save(), limitText.
function step(job, deps, done){
  var iso = function(){ return new Date().toISOString(); };
  if(!job || job.status !== 'running'){ done(null); return; }
  if(job.stopRequested){
    job.status = 'stopped-manual';
    job.message = 'Stopped. Tap Resume to send the rest.';
    job.stopRequested = false;
    deps.save();
    done(null);
    return;
  }
  var pending = pendingRows(job);
  if(!pending.length){
    job.status = jobCounts(job).failed ? 'done-with-errors' : 'done';
    deps.save();
    done(null);
    return;
  }
  var row = pending[0];
  if(isProtectedSku(row.sku)){
    row.status = 'failed';
    row.error = PROTECTED_NOTE;
    row.at = iso();
    deps.log(logEntry(job, row, { ok: false, error: PROTECTED_NOTE }));
    deps.save();
    done(0);
    return;
  }
  var halted = deps.halted();
  if(halted){
    stopForLimit(job, halted.resetAt, deps.limitText);
    deps.save();
    done(null);
    return;
  }
  deps.send(row, function(err, status, body){
    if(err && err.noToken){
      job.status = 'stopped-errors';
      job.message = 'eBay is not connected. Reconnect, then tap Resume.';
      deps.save();
      done(null);
      return;
    }
    var limit = deps.asLimit(err, body);
    if(limit){
      stopForLimit(job, limit.resetAt, deps.limitText);
      deps.log(logEntry(job, row, { ok: false, error: 'Stopped by eBay daily limit (518). Not changed.' }));
      deps.save();
      done(null);
      return;
    }
    var out = outcomeOf(err, status, body);
    row.at = iso();
    row.status = out.ok ? 'ok' : 'failed';
    row.error = out.error;
    var entry = logEntry(job, row, out);
    if(out.ok) entry.records = deps.updateRecords(row, job.by);
    deps.log(entry);
    var recent = job.rows.filter(function(r){ return r.status !== 'pending'; }).slice(-3);
    var threeBad = recent.length === 3 && recent.every(function(r){ return r.status === 'failed'; });
    function finish(){
      if(threeBad){
        job.status = 'stopped-errors';
        job.message = 'Three in a row were not accepted. Check the messages, then tap Resume.';
        deps.save();
        done(null);
        return;
      }
      deps.save();
      done(PACE_MS);
    }
    if(out.ok && job.verify){
      deps.readBack(row, function(rErr, live){
        if(rErr) row.verified = null;
        else {
          var check = confirmLive(live, row.fields);
          row.verified = check.ok;
          if(!check.ok) row.error = check.error;
        }
        finish();
      });
      return;
    }
    finish();
  });
}

function pageHtml(){
  return require('./xrt-text-revise-page').html({
    groups: GROUPS, labels: GROUP_LABEL, help: GROUP_HELP, confirmWord: CONFIRM_WORD, titleMax: TITLE_MAX, condMax: COND_MAX
  });
}

module.exports = {
  TITLE_MAX: TITLE_MAX,
  COND_MAX: COND_MAX,
  CONFIRM_WORD: CONFIRM_WORD,
  PACE_MS: PACE_MS,
  READ_PACE_MS: READ_PACE_MS,
  GROUPS: GROUPS,
  GROUP_LABEL: GROUP_LABEL,
  GROUP_HELP: GROUP_HELP,
  PROTECTED_NOTE: PROTECTED_NOTE,
  MANUAL_FIXES: MANUAL_FIXES,
  UNTESTED_RE: UNTESTED_RE,
  isProtectedSku: isProtectedSku,
  seedItems: seedItems,
  manualFixFor: manualFixFor,
  planRow: planRow,
  buildPlan: buildPlan,
  countGroups: countGroups,
  validateFields: validateFields,
  fieldsToSend: fieldsToSend,
  reviseXml: reviseXml,
  outcomeOf: outcomeOf,
  newJob: newJob,
  pendingRows: pendingRows,
  jobCounts: jobCounts,
  stopForLimit: stopForLimit,
  canResume: canResume,
  logEntry: logEntry,
  trimLog: trimLog,
  applyToListingRecord: applyToListingRecord,
  applyToQueueEntry: applyToQueueEntry,
  applyToActiveList: applyToActiveList,
  confirmLive: confirmLive,
  step: step,
  pageHtml: pageHtml
};
