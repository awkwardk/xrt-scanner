'use strict';
// Revise package on live listings: weight, box dimensions, and shipping policy
// only. No network and no disk here. The policy always comes from the package
// weight, using the one packed-weight band rule shared with /listings2 (xrt-weight-rule.js):
//   <=  96 oz (6 lb)  -> GA 6lbs or less     (272423749015)
//   <= 320 oz (20 lb) -> FedEx 6lbs or more  (272434338015)
//   >  320 oz         -> Heavy Calculated    (272360974015)
// The weight judged here is the package weight on eBay, which is the packed weight.

var conditionFix = require('./xrt-condition-fix');
var weightRule = require('./xrt-weight-rule');

var CONFIRM_WORD = 'REVISE';
var PACE_MS = 1500;
var READ_PACE_MS = 400;
var LOG_MAX = 5000;
var PROTECTED_NOTE = 'Blocked. SKUs 3099-B1 and 3100-B1 are never changed from this page.';
var GA_ID = weightRule.POLICY.GA.id;
var FEDEX_ID = weightRule.POLICY.FEDEX.id;
var HEAVY_ID = weightRule.POLICY.HEAVY.id;

function str(v){ return v == null ? '' : String(v); }
function digits(v){ return str(v).replace(/\D/g, ''); }
function xmlEscape(s){
  return str(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function num(v){
  var n = parseFloat(v);
  return isFinite(n) ? n : 0;
}
function roundIn(n){
  return Math.round(num(n) * 100) / 100;
}
function splitLb(lb){
  var total = Math.round(num(lb) * 16);
  if(total < 0) total = 0;
  return { lb: Math.floor(total / 16), oz: total % 16 };
}
function weightText(lb){
  var parts = splitLb(lb);
  return parts.lb + ' lb ' + parts.oz + ' oz';
}
function boxText(l, w, h){
  if(!(num(l) > 0 && num(w) > 0 && num(h) > 0)) return '';
  return roundIn(l) + 'x' + roundIn(w) + 'x' + roundIn(h);
}

function isProtectedSku(sku){
  var names = [str(sku), str(sku).split('-')[0]];
  if(names.indexOf('3099-B1') >= 0 || names.indexOf('3100-B1') >= 0) return true;
  if(names.indexOf('3099') >= 0 || names.indexOf('3100') >= 0) return true;
  return conditionFix.isProtectedSku(sku);
}

// The shared packed-weight band rule. totalOz is the packed weight the band uses.
function policyForOz(totalOz){
  var b = weightRule.bandForPackedOz(num(totalOz));
  return { id: b.id, name: b.name, band: b.band };
}
function policyKind(nameOrId){
  var s = str(nameOrId).toLowerCase().replace(/\s+/g, ' ');
  if(s === HEAVY_ID || s.indexOf('heavy') >= 0) return 'heavy';
  if(s === FEDEX_ID || s.indexOf('fedex') >= 0) return 'fedex';
  if(s === GA_ID || /\bga\b/.test(s) || s.indexOf('ground advantage') >= 0 || s.indexOf('6lbs or less') >= 0) return 'ga';
  return '';
}
function samePolicy(a, b){
  var left = policyKind(a);
  var right = policyKind(b);
  return !!left && left === right;
}
function policyWhy(weightLb, choice, fromName){
  choice = choice || {};
  var text = weightText(weightLb) + ' is ' + choice.band + ', so ' + choice.name + ' (' + choice.id + ')';
  var current = str(fromName);
  if(current && !samePolicy(current, choice.name)) text += ', not ' + current;
  return text;
}
function isSevenOnGaWithoutScale(weightLb, policyName, app){
  var parts = splitLb(weightLb);
  var noScale = !(num(app && app.scaleLbs) > 0 || num(app && app.scaleOz) > 0);
  return policyKind(policyName) === 'ga' && parts.lb === 7 && parts.oz === 0 && noScale;
}
function isHardExpiredMessage(text){
  return /hard expired|auth token is hard expired|>932</i.test(String(text || ''));
}
var AUTH_SKIP_REASON = 'Auth error. eBay says the sign-in token is hard expired for this listing. Reconnect eBay from the listings page. The connected badge only checks the saved expiry, so it can still say connected. Then run this preview again.';

function tagBlock(xml, name){
  var m = str(xml).match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1] : '';
}
function tag(xml, name){
  var m = str(xml).match(new RegExp('<' + name + '\\b[^>]*>([^<]*)</' + name + '>'));
  return m ? m[1] : '';
}

// GetItem body -> the package fields this page reads. Nothing else is kept.
function parseLiveXml(xml){
  var text = str(xml);
  var ack = tag(text, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    return { error: tag(text, 'LongMessage') || tag(text, 'ShortMessage') || 'eBay did not return this listing' };
  }
  var pkg = tagBlock(text, 'ShippingPackageDetails');
  var major = num(tag(pkg, 'WeightMajor'));
  var minor = num(tag(pkg, 'WeightMinor'));
  var ship = tagBlock(text, 'SellerShippingProfile');
  var ret = tagBlock(text, 'SellerReturnProfile');
  var pay = tagBlock(text, 'SellerPaymentProfile');
  var policyId = tag(ship, 'ShippingProfileID');
  var policyName = tag(ship, 'ShippingProfileName');
  return {
    itemId: digits(tag(text, 'ItemID')),
    sku: tag(text, 'SKU'),
    title: tag(text, 'Title'),
    listingStatus: tag(text, 'ListingStatus'),
    weightLb: major + minor / 16,
    length: num(tag(pkg, 'PackageLength')),
    width: num(tag(pkg, 'PackageWidth')),
    height: num(tag(pkg, 'PackageDepth')),
    policyId: policyId,
    policyName: policyName,
    returnPolicyId: tag(ret, 'ReturnProfileID'),
    paymentPolicyId: tag(pay, 'PaymentProfileID'),
    startTime: tag(text, 'StartTime')
  };
}

// Current vs new. New weight and box stay as they are on eBay. The new policy
// is the weight band of that packed weight. A mismatched policy is the one
// the select-all action fixes.
function planRow(live, app){
  live = live || {};
  app = app || {};
  var itemId = digits(live.itemId);
  var sku = str(live.sku || app.sku);
  var weightLb = num(live.weightLb);
  var choice = policyForOz(Math.round(weightLb * 16));
  var currentName = str(live.policyName || live.policyId);
  var mismatch = weightLb > 0 && !samePolicy(currentName, choice.name);
  var blocked = isProtectedSku(sku);
  var checkWeight = !blocked && isSevenOnGaWithoutScale(weightLb, currentName, app);
  var before = {
    weightLb: weightLb,
    length: num(live.length),
    width: num(live.width),
    height: num(live.height),
    policyId: str(live.policyId),
    policyName: str(live.policyName)
  };
  var after = {
    weightLb: weightLb,
    length: before.length,
    width: before.width,
    height: before.height,
    policyId: choice.id,
    policyName: choice.name
  };
  var changed = {
    weight: false,
    dims: false,
    policy: weightLb > 0 && !samePolicy(currentName, choice.name)
  };
  changed.any = changed.policy;
  var why = weightLb > 0 ? policyWhy(weightLb, choice, currentName) : 'No weight on this listing, so the policy is not changed.';
  var notes = [];
  if(!weightLb) notes.push('No weight on eBay. This row cannot be revised until the package has a weight.');
  if(checkWeight) notes.push('Check weight. eBay shows 7 lb on Ground Advantage and this card has no scale weight, so Select all leaves it unchecked.');
  if(app.hasCard && num(app.weightLb) > 0 && Math.abs(num(app.weightLb) - weightLb) > 0.05){
    notes.push('The app card weight is ' + weightText(app.weightLb) + '. This page keeps the eBay weight and only corrects the policy.');
  }
  if((num(app.scaleLbs) > 0 || num(app.scaleOz) > 0)){
    var scaleChoice = policyForOz(weightRule.packedWeight((num(app.scaleLbs) * 16) + num(app.scaleOz)).packedOz);
    if(!samePolicy(scaleChoice.name, choice.name)){
      notes.push('The scale weight was ' + weightText(num(app.scaleLbs) + num(app.scaleOz) / 16) + ', which is ' + scaleChoice.band + ' (' + scaleChoice.name + '). The policy below follows the weight on eBay.');
    }
  }
  return {
    itemId: itemId,
    sku: sku,
    title: str(live.title),
    listingDate: str(live.startTime).slice(0, 10),
    listingStatus: str(live.listingStatus),
    blocked: blocked,
    mismatch: mismatch && !blocked,
    checkWeight: checkWeight,
    checked: false,
    group: blocked ? 'blocked' : (mismatch ? 'mismatch' : 'match'),
    why: why,
    before: before,
    after: after,
    changed: changed,
    returnPolicyId: str(live.returnPolicyId),
    paymentPolicyId: str(live.paymentPolicyId),
    notes: notes
  };
}

function buildPlan(lives, appFor){
  var rows = [];
  var skipped = [];
  (lives || []).forEach(function(live){
    if(live && live.error && isProtectedSku(live.sku)){
      var held = planRow(live, {});
      held.blocked = true;
      held.checked = false;
      held.mismatch = false;
      held.checkWeight = false;
      held.group = 'blocked';
      held.notes = [PROTECTED_NOTE, str(live.error)].filter(Boolean);
      rows.push(held);
      return;
    }
    if(!live || live.error){
      skipped.push({ itemId: digits(live && live.itemId), sku: str(live && live.sku), reason: (live && live.error) || 'Could not read this listing.' });
      return;
    }
    var status = str(live.listingStatus);
    if(status && status !== 'Active'){
      skipped.push({ itemId: digits(live.itemId), sku: str(live.sku), reason: 'Not active (' + status + ').' });
      return;
    }
    var app = {};
    try { app = appFor ? (appFor(live) || {}) : {}; } catch(e){ app = {}; }
    rows.push(planRow(live, app));
  });
  return { rows: rows, skipped: skipped, counts: countRows(rows) };
}
function countRows(rows){
  var out = { total: 0, mismatch: 0, match: 0, blocked: 0, checkWeight: 0 };
  (rows || []).forEach(function(row){
    out.total += 1;
    if(row.checkWeight) out.checkWeight += 1;
    if(row.blocked) out.blocked += 1;
    else if(row.mismatch) out.mismatch += 1;
    else out.match += 1;
  });
  return out;
}
function includeInSelectAll(row){
  return !!(row && row.mismatch && !row.blocked && !row.checkWeight);
}
function summarizeSkips(skipped){
  var out = { total: 0, auth: 0, inactive: 0, other: 0, text: '' };
  (skipped || []).forEach(function(row){
    out.total += 1;
    var reason = str(row && row.reason).toLowerCase();
    if(/auth error|hard expired|auth token|reconnect ebay/.test(reason)) out.auth += 1;
    else if(/not active/.test(reason)) out.inactive += 1;
    else out.other += 1;
  });
  if(!out.total) return out;
  var parts = [];
  if(out.auth) parts.push(out.auth + ' auth error' + (out.auth === 1 ? '' : 's'));
  if(out.inactive) parts.push(out.inactive + ' not active');
  if(out.other) parts.push(out.other + ' other');
  out.text = out.total + ' skipped: ' + parts.join(', ') + '.';
  return out;
}

function validateSend(row){
  if(!row) return 'That listing is not in the preview.';
  if(row.blocked || isProtectedSku(row.sku)) return PROTECTED_NOTE;
  if(!(num(row.after && row.after.weightLb) > 0)) return 'No weight, so nothing is sent.';
  if(!row.changed || !row.changed.policy) return 'The policy already matches the weight.';
  if(!row.after.policyId) return 'No shipping policy for that weight.';
  return '';
}

// ReviseFixedPriceItem with the package and the shipping profile only.
// Return and payment profiles are repeated so a shipping change does not clear them.
function reviseXml(row){
  row = row || {};
  var after = row.after || {};
  var parts = splitLb(after.weightLb);
  var pkg = '<ShippingPackageDetails>'
    + '<WeightMajor unit="lbs">' + parts.lb + '</WeightMajor>'
    + '<WeightMinor unit="oz">' + parts.oz + '</WeightMinor>';
  if(num(after.length) > 0 && num(after.width) > 0 && num(after.height) > 0){
    pkg += '<PackageDepth unit="inches">' + xmlEscape(roundIn(after.height)) + '</PackageDepth>'
      + '<PackageLength unit="inches">' + xmlEscape(roundIn(after.length)) + '</PackageLength>'
      + '<PackageWidth unit="inches">' + xmlEscape(roundIn(after.width)) + '</PackageWidth>';
  }
  pkg += '</ShippingPackageDetails>';
  var profiles = '<SellerProfiles>'
    + '<SellerShippingProfile><ShippingProfileID>' + xmlEscape(after.policyId) + '</ShippingProfileID></SellerShippingProfile>'
    + (row.returnPolicyId ? '<SellerReturnProfile><ReturnProfileID>' + xmlEscape(row.returnPolicyId) + '</ReturnProfileID></SellerReturnProfile>' : '')
    + (row.paymentPolicyId ? '<SellerPaymentProfile><PaymentProfileID>' + xmlEscape(row.paymentPolicyId) + '</PaymentProfileID></SellerPaymentProfile>' : '')
    + '</SellerProfiles>';
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEscape(digits(row.itemId)) + '</ItemID>'
    + pkg
    + profiles
    + '</Item></ReviseFixedPriceItemRequest>';
}

function ackOf(xml){ var m = str(xml).match(/<Ack>([^<]*)<\/Ack>/); return m ? m[1] : ''; }
function errorOf(xml){
  var m = str(xml).match(/<LongMessage>([^<]*)<\/LongMessage>/) || str(xml).match(/<ShortMessage>([^<]*)<\/ShortMessage>/);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
}
function outcomeOf(err, status, xml){
  var ack = ackOf(xml);
  var ok = !err && (ack === 'Success' || ack === 'Warning');
  return { ok: ok, error: ok ? '' : (errorOf(xml) || (err && err.message) || ('HTTP ' + status)) };
}

function newJob(opts){
  opts = opts || {};
  return {
    id: 'pk' + (opts.now || Date.now()).toString(36),
    createdAt: new Date(opts.now || Date.now()).toISOString(),
    by: str(opts.by),
    status: 'queued',
    resetAt: '',
    message: '',
    rows: (opts.rows || []).map(function(r){
      return {
        itemId: r.itemId, sku: r.sku, title: r.title || '',
        before: r.before, after: r.after, why: r.why || '',
        returnPolicyId: r.returnPolicyId || '', paymentPolicyId: r.paymentPolicyId || '',
        status: 'pending', error: '', at: ''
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
    why: str(row.why),
    policyId: row.after && row.after.policyId,
    policyName: row.after && row.after.policyName,
    before: row.before || null,
    after: row.after || null
  };
}
function trimLog(log){
  if(!Array.isArray(log)) return [];
  return log.length > LOG_MAX ? log.slice(log.length - LOG_MAX) : log;
}

function applyToListingRecord(rec, row, by, at){
  if(!rec || !row || !row.after) return rec;
  rec.listing = rec.listing || {};
  var after = row.after;
  var parts = splitLb(after.weightLb);
  rec.listing.shipping_policy = after.policyName;
  rec.listing.shipping_profile_id = after.policyId;
  rec.listing.shipping_policy_id = after.policyId;
  rec.listing.listed_weight = parts.lb;
  rec.listing.listed_weight_unit = 'lbs';
  if(num(after.length) > 0 && num(after.width) > 0 && num(after.height) > 0){
    var box = boxText(after.length, after.width, after.height);
    rec.listing.box_dimensions = box;
    rec.listing.package_dimensions = box;
  }
  if(rec.shipping_tier) rec.shipping_tier.shippingPolicyId = Number(after.policyId);
  rec.package_revised = { at: at, by: by, policyId: after.policyId, why: row.why || '' };
  return rec;
}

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
    console.log('[PACKAGE] SKU ' + row.sku + ' shipping policy ' + (row.after && row.after.policyName) + ' (' + (row.after && row.after.policyId) + ') because ' + row.why);
    var recent = job.rows.filter(function(r){ return r.status !== 'pending'; }).slice(-3);
    var threeBad = recent.length === 3 && recent.every(function(r){ return r.status === 'failed'; });
    if(threeBad){
      job.status = 'stopped-errors';
      job.message = 'Three in a row were not accepted. Check the messages, then tap Resume.';
      deps.save();
      done(null);
      return;
    }
    deps.save();
    done(PACE_MS);
  });
}

function pageHtml(){
  return require('./xrt-package-revise-page').html({ confirmWord: CONFIRM_WORD });
}

module.exports = {
  CONFIRM_WORD: CONFIRM_WORD,
  PACE_MS: PACE_MS,
  READ_PACE_MS: READ_PACE_MS,
  PROTECTED_NOTE: PROTECTED_NOTE,
  GA_ID: GA_ID,
  FEDEX_ID: FEDEX_ID,
  HEAVY_ID: HEAVY_ID,
  isProtectedSku: isProtectedSku,
  policyForOz: policyForOz,
  policyKind: policyKind,
  samePolicy: samePolicy,
  policyWhy: policyWhy,
  isSevenOnGaWithoutScale: isSevenOnGaWithoutScale,
  isHardExpiredMessage: isHardExpiredMessage,
  AUTH_SKIP_REASON: AUTH_SKIP_REASON,
  includeInSelectAll: includeInSelectAll,
  summarizeSkips: summarizeSkips,
  parseLiveXml: parseLiveXml,
  planRow: planRow,
  buildPlan: buildPlan,
  countRows: countRows,
  validateSend: validateSend,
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
  weightText: weightText,
  boxText: boxText,
  step: step,
  pageHtml: pageHtml
};
