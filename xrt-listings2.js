'use strict';
/**
 * XRT /listings2: the rebuilt listing page (docs/LISTING_PAGE_SPEC.md, version 3).
 *
 * One module, one set of saved fields. The card, Save, Preview and Publish all call the
 * same functions here, so no part computes a number its own way:
 *   packedWeight / bandForPackedOz / pickBox   the ONE weight and box rule (spec 4.6)
 *   autoAcceptFor                              the ONE offer number, from the current price (4.4)
 *   reviewRecord                               everything the card and the endpoint show (4.2, 4.13)
 *   buildPayload / payloadToAddItemXml         what eBay gets, built only from saved data (4.8)
 *   handleRequest                              /listings2 and /api/listings2 routes
 *
 * Nothing here talks to eBay by itself. Sending goes through ctx.sender, which the server
 * supplies (a recording stub in tests, nothing at all unless live sending is switched on).
 * This module never edits the relist poster and never reads or writes /api/backup.
 */
const fs = require('fs');
const path = require('path');
const cond = require('./xrt-condition');
const ops = require('./xrt-seller-ops');
const access = require('./xrt-access');
const page = require('./xrt-listings2-page');

const CLOSING_LINE = "Please see pictures for condition and what's included. Only the items shown are included.";
const POLICY = require('./xrt-weight-rule').POLICY;
// Inside dimensions, inches. Same stock list the app already uses (server.js STOCK_BOXES).
const STOCK_BOXES = [
  [12, 8, 8], [12, 10, 8], [15, 12, 10], [16, 12, 12], [17, 11, 12], [16, 16, 16], [18, 18, 16],
  [20, 16, 15], [22, 13, 15], [26, 16, 15], [27, 15, 17], [24, 18, 18], [24, 20, 20], [24, 18, 24], [22, 22, 21.5]
];
const SECTION_ORDER = ['Overview', "What's Included", 'Condition', 'Testing Notes', 'Specifications'];
const STAGES = { NONE: null, RFK: 'ready_for_kendall', APPROVED: 'approved' };
const STATUS = { ATTENTION: 'needs_attention', RFK: 'ready_for_kendall', READY: 'ready', LISTED: 'listed' };
const CONDITIONS = [
  { id: 1000, label: 'New' },
  { id: 1500, label: 'New other / Open box' },
  { id: 3000, label: 'Used' },
  { id: 7000, label: 'For parts or not working' }
];

function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : (d === undefined ? 0 : d); }
function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function money(n) { return '$' + round2(num(n)).toFixed(2); }
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const lbOz = require('./xrt-weight-rule').lbOz;
const weightText = require('./xrt-weight-rule').weightText;

// ───────────────────────── weight and box (spec 4.6) ─────────────────────────

const rule = require('./xrt-weight-rule');
const packedWeight = rule.packedWeight;
const bandForPackedOz = rule.bandForPackedOz;

/** Box: L x W x H, height last. Only the height of a stock box is cut. +4 in each way (+2 under 6 lb). */
function pickBox(dims, scaleOz) {
  if (!dims || !(num(dims.l) > 0) || !(num(dims.w) > 0) || !(num(dims.h) > 0)) return null;
  var pad = num(scaleOz) < 96 ? 2 : 4;
  var needL = num(dims.l) + pad, needW = num(dims.w) + pad, needH = num(dims.h) + pad;
  var fit = STOCK_BOXES.filter(function (b) {
    var foot = (b[0] >= needL && b[1] >= needW) || (b[0] >= needW && b[1] >= needL);
    return foot && b[2] >= needH;
  }).sort(function (a, b) { return a[0] * a[1] * a[2] - b[0] * b[1] * b[2]; });
  if (!fit.length) return null;
  var b = fit[0];
  var cutH = Math.ceil(needH);
  return { l: b[0], w: b[1], h: Math.min(b[2], cutH), stock: b.join('x'), pad: pad, label: 'Item ' + dims.l + 'x' + dims.w + 'x' + dims.h + ' + ' + pad + ' in -> ' + b[0] + 'x' + b[1] + 'x' + Math.min(b[2], cutH) + ' (stock ' + b.join('x') + ')' };
}

function parseBox(text) {
  var m = String(text == null ? '' : text).match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
  if (!m) return null;
  return { l: num(m[1]), w: num(m[2]), h: num(m[3]) };
}
function boxText(b) { return b ? (b.l + ' x ' + b.w + ' x ' + b.h) : ''; }
function boxKey(b) { return b ? (b.l + 'x' + b.w + 'x' + b.h) : ''; }

function scaleOzOf(record) {
  var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
  if (tier && (num(tier.rawLbs) > 0 || num(tier.rawOz) > 0)) return num(tier.rawLbs) * 16 + num(tier.rawOz);
  if (num(record.entered_weight_lbs) > 0 || num(record.entered_weight_oz) > 0) return num(record.entered_weight_lbs) * 16 + num(record.entered_weight_oz);
  return null;
}

/**
 * The one package the card, Save, Preview and Publish all use.
 * Order: a hand-saved Actual Package wins. Then the scale weight run through packedWeight().
 * Then (older drafts with no scale reading) the weight already saved on the listing.
 */
function effectivePackage(record) {
  record = record || {};
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var mp = record.manual_package || null;
  var out = { weightSource: 'none', scaleOz: null, packedOz: null, paddingOz: null, rule: '', polymailer: false,
    boxSource: 'none', box: null, boxPickLabel: '', boxSetByYou: false, packedSetByYou: false };
  var mpOz = mp ? num(mp.lbs) * 16 + num(mp.oz) : 0;
  var scale = scaleOzOf(record);
  out.scaleOz = scale;
  if (mpOz > 0) {
    out.weightSource = 'actual_package'; out.packedOz = Math.round(mpOz * 10) / 10; out.packedSetByYou = true;
    out.rule = 'Packed weight set by you';
  } else if (scale != null) {
    var pw = packedWeight(scale);
    out.weightSource = 'scale'; out.packedOz = pw.packedOz; out.paddingOz = pw.paddingOz; out.rule = pw.rule; out.polymailer = pw.polymailer;
  } else {
    var unit = String(listing.listed_weight_unit || 'oz').toLowerCase();
    var lw = num(listing.listed_weight);
    if (lw > 0) {
      out.weightSource = 'saved'; out.packedOz = Math.round((unit.indexOf('lb') >= 0 ? lw * 16 : lw) * 10) / 10;
      out.rule = 'Saved listed weight (no scale reading saved)';
    }
  }
  // box
  var mpBox = mp && num(mp.length) > 0 && num(mp.width) > 0 && num(mp.height) > 0 ? { l: num(mp.length), w: num(mp.width), h: num(mp.height) } : null;
  if (mpBox && mpOz > 0) {
    out.box = mpBox; out.boxSource = 'you'; out.boxSetByYou = true;
  } else if (l2.box && l2.box.by) {
    out.box = { l: num(l2.box.l), w: num(l2.box.w), h: num(l2.box.h) }; out.boxSource = 'you'; out.boxSetByYou = true;
  } else {
    var dims = null;
    if (num(record.entered_length) > 0 && num(record.entered_width) > 0 && num(record.entered_height) > 0) {
      dims = { l: num(record.entered_length), w: num(record.entered_width), h: num(record.entered_height) };
    }
    var picked = dims && scale != null ? pickBox(dims, scale) : null;
    if (picked) { out.box = { l: picked.l, w: picked.w, h: picked.h }; out.boxSource = 'picked'; out.boxPickLabel = picked.label; }
    else {
      var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
      var texts = [listing.box_dimensions, tier && tier.boxSize, listing.package_dimensions, listing.selected_box];
      if (num(listing.package_length) > 0 && num(listing.package_width) > 0 && num(listing.package_height) > 0) {
        texts.unshift(listing.package_length + 'x' + listing.package_width + 'x' + listing.package_height);
      }
      for (var i = 0; i < texts.length; i++) {
        var pb = parseBox(texts[i]);
        if (pb) { out.box = pb; out.boxSource = 'saved'; out.boxPickLabel = listing.box_pick_label || ''; break; }
      }
    }
  }
  if (out.packedOz != null) {
    var band = bandForPackedOz(out.packedOz);
    out.band = band;
    out.packed = lbOz(out.packedOz);
  }
  return out;
}

function boxVolume(b) { return b ? b.l * b.w * b.h : 0; }
/** A hand-set box "far too big" for the weight: more than 3x the largest stock box that would fit the weight class. */
function handBoxTooBig(pkg) {
  if (!pkg.boxSetByYou || !pkg.box || pkg.packedOz == null) return false;
  var limitByBand = pkg.packedOz <= 96 ? 15 * 12 * 10 : (pkg.packedOz <= 320 ? 24 * 20 * 20 : 24 * 24 * 24);
  return boxVolume(pkg.box) > limitByBand * 1.5;
}

// ───────────────────────── offers (spec 4.4) ─────────────────────────

/**
 * The one offer number. Always current price x percent. Never read from a saved accept_price.
 * The per-item percent is the same record.best_offer_accept_pct the old page uses, so the two pages agree.
 */
function autoAcceptFor(record, settings) {
  record = record || {};
  var price = num((record.listing || {}).suggested_price);
  var q = ops.acceptPriceFor(record, settings || {});
  var s = ops.normalizeSettings(settings || {});
  if (!q) return { amount: null, pct: s.best_offer_accept_pct, source: 'settings', price: price };
  return { amount: round2(q.amount), pct: q.pct, source: q.source === 'item' ? 'item' : 'settings', price: price };
}

// ───────────────────────── pricing (spec 4.3) ─────────────────────────

var ACCESSORY_RE = /\b(power\s*(cord|cable|supply|adapter)|ac\s*(cord|adapter|cable)|cord only|fan|fans|case|cover|bracket|mount kit|rack ears?|screws?|battery door|remote only|manual|replacement\s+(part|fan)|for parts)\b/i;
function isAccessoryComp(comp, itemTitle) {
  var t = String((comp && comp.title) || '');
  if (!ACCESSORY_RE.test(t)) return false;
  // an "AC Power Cord For Cisco ..." listing is an accessory even though it names the switch
  var item = String(itemTitle || '');
  return !(/\bwith\b/i.test(t) && ACCESSORY_RE.test(item));
}
function median(a) {
  a = a.slice().sort(function (x, y) { return x - y; });
  if (!a.length) return null;
  var m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
/**
 * Price for a NEW draft (rules 2 to 5). The AI's own sold-price research sets the estimate.
 * Asking prices never lower it. Accessories never count. Sold data, when present, is only a check.
 *   input: { aiEstimate, isLot, lotQuantity, unitMedian, lotCompMedian, bundleDiscount,
 *            soldComps:[{title,total|price}], askingComps:[...], itemTitle }
 */
function draftPrice(input) {
  input = input || {};
  var est = num(input.aiEstimate);
  var n = Math.max(1, parseInt(input.lotQuantity, 10) || 1);
  var res = { price: null, label: '', check: null, ignoredComps: 0 };
  if (input.isLot && n > 1) {
    // the same constants the app uses today (server.js priceForLot): 5% under real lot sales, 10% bundle discount
    if (num(input.lotCompMedian) > 0) { res.price = round2(num(input.lotCompMedian) * 0.95); res.label = 'Estimate from real lot sales'; }
    else if (num(input.unitMedian) > 0) {
      var disc = input.bundleDiscount != null ? num(input.bundleDiscount) : 0.9;
      res.price = round2(num(input.unitMedian) * n * disc); res.label = 'Estimate: one unit x ' + n + ', with bundle discount';
    }
  }
  if (res.price == null && est > 0) { res.price = round2(est); res.label = 'Estimate from research.'; }
  var sold = (input.soldComps || []).filter(function (c) {
    if (isAccessoryComp(c, input.itemTitle)) { res.ignoredComps++; return false; }
    return true;
  }).map(function (c) { return num(c.total != null ? c.total : c.price); }).filter(function (v) { return v > 0; });
  (input.askingComps || []).forEach(function (c) { if (isAccessoryComp(c, input.itemTitle)) res.ignoredComps++; });
  if (sold.length) {
    var med = median(sold);
    res.label = 'Estimate. Checked against ' + sold.length + ' sold sale' + (sold.length === 1 ? '' : 's') + '.';
    if (res.price > 0 && med > 0 && Math.abs(res.price - med) / med > 0.3) {
      res.check = 'Estimate is ' + money(res.price) + ', sold sales suggest ' + money(med) + '.';
    }
  } else if (res.price != null) {
    res.label = 'Estimate from research. No sold sales found.';
  }
  return res;
}

function priceInfo(record) {
  var listing = (record && record.listing) || {};
  var hist = Array.isArray(listing.price_history) ? listing.price_history : [];
  var last = hist.length ? hist[hist.length - 1] : null;
  var byName = last && last.by ? String(last.by).toLowerCase() : '';
  var setBy = 'estimate';
  if (byName === 'kendall' || byName === 'operator') setBy = 'Kendall';
  else if (byName === 'reese') setBy = 'Reese';
  else if (listing.price_confidence === 'override') setBy = 'Kendall';
  var estimateFrom = null;
  if (listing.ai_snapshot && listing.ai_snapshot.suggested_price != null) estimateFrom = num(listing.ai_snapshot.suggested_price);
  else if (listing.ai_suggested_price != null) estimateFrom = num(listing.ai_suggested_price);
  var note = '';
  if (setBy === 'Kendall') note = 'Your price';
  else if (setBy === 'Reese') note = 'Price set by Reese';
  else {
    var basis = String(listing.price_basis || '');
    var soldN = Array.isArray(listing.sold_comps) ? listing.sold_comps.length : 0;
    note = soldN ? ('Estimate. Checked against ' + soldN + ' sold sale' + (soldN === 1 ? '' : 's') + '.') : 'Estimate from research. No sold sales found.';
    if (/ceiling/.test(basis)) note += ' Capped by asking prices on the old page. Re-check this price.';
  }
  var rule = listing.price_rule || null;
  var adjusted = '';
  if (setBy === 'estimate' && rule && rule.base != null && num(rule.ratio, 1) !== 1) {
    adjusted = 'Adjusted to ' + money(listing.suggested_price) + ' from ' + money(rule.base) + ' based on your past prices.';
  }
  return { price: num(listing.suggested_price), setBy: setBy, isEstimate: setBy === 'estimate', estimateFrom: estimateFrom, note: note, adjusted: adjusted,
    history: hist.slice(-10) };
}

// ───────────────────────── text rules (spec 4.5) ─────────────────────────

var WEIGHT_WORDS_RE = /\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?|oz|ounces?)\b|\b\d+\s*x\s*\d+\s*x\s*\d+\b|\b(?:ships?|shipping|shelf|box size)\b/i;

/** Plain checks of a description against the 3183 style. Returns a list of problems in plain words. */
function lintDescription(html) {
  var problems = [];
  var h = String(html || '');
  var heads = [];
  h.replace(/<h3>\s*([^<]+?)\s*<\/h3>/gi, function (_m, t) { heads.push(t.trim()); return ''; });
  var at = -1, ordered = true;
  SECTION_ORDER.forEach(function (s) {
    var i = heads.indexOf(s);
    if (i < 0) { problems.push('Description has no "' + s + '" section.'); return; }
    if (i < at) ordered = false;
    at = i;
  });
  if (!ordered) problems.push('Description sections are not in the usual order.');
  var closings = h.split(CLOSING_LINE).length - 1;
  if (closings === 0) problems.push('Description does not end with the standard closing line.');
  else if (closings > 1) problems.push('The closing line appears more than once.');
  else if (h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(-CLOSING_LINE.length) !== CLOSING_LINE) problems.push('The closing line is not last.');
  return problems;
}
function textHasShippingWords(text) { return WEIGHT_WORDS_RE.test(String(text || '').replace(/<[^>]+>/g, ' ')); }
function plainSentences(text) { return String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
function conditionTextDoubled(text) {
  var t = plainSentences(text);
  var parts = t.split(/(?<=[.!?])\s+/).filter(Boolean);
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var k = parts[i].toLowerCase();
    if (k.length > 25 && seen[k]) return true;
    seen[k] = 1;
  }
  return false;
}
/** Included / Not included lists. Saved lists win. Otherwise read them from the description. */
function includedLists(record) {
  var l2 = record.l2 || {};
  var listing = record.listing || {};
  if (Array.isArray(l2.included)) return { included: l2.included, notIncluded: Array.isArray(l2.not_included) ? l2.not_included : [], from: 'saved' };
  var inc = [];
  var h = String(listing.description_html || '');
  var m = h.match(/<h3>\s*What's Included\s*<\/h3>\s*<ul>([\s\S]*?)<\/ul>/i);
  if (m) m[1].replace(/<li>([\s\S]*?)<\/li>/gi, function (_x, t) { inc.push(plainSentences(t)); return ''; });
  var notInc = [];
  var cb = plainSentences(listing.condition_box);
  var nm = cb.match(/([^.]*\b(?:not included|are not included|is not included|not shown)\b[^.]*\.)/i);
  if (nm) notInc.push(nm[1].trim());
  return { included: inc, notIncluded: notInc, from: 'description' };
}

// ───────────────────────── lot size (spec 4.12) ─────────────────────────

function titleLotCount(title) {
  var m = String(title || '').match(/\blot\s+of\s+(\d+)\b/i);
  if (m) return { n: parseInt(m[1], 10), hasNumber: true };
  if (/\blot\s+of\b/i.test(String(title || ''))) return { n: 0, hasNumber: false };
  return null;
}
function lotSizeOf(record) {
  var l = (record && record.listing) || {};
  var n = parseInt(l.lot_quantity, 10) || 1;
  return l.is_lot && n > 1 ? n : 1;
}

// ───────────────────────── specifics (spec 4.7) ─────────────────────────

/**
 * Plain placeholders that must never go to eBay. "Does Not Apply" is the only wording allowed
 * for fields eBay accepts it for.
 */
var PLACEHOLDER_RE = /^(not specified|see description|unbranded|none|n\/a|unknown|tbd)$/i;

/** The category's specifics: required names come from the record's own ebay_required_specifics (what the old
 *  publish already saves), recommended names and allowed values from the last "check with eBay" (l2.aspects). */
function aspectList(record) {
  var l2 = record.l2 || {};
  var byName = {}, order = [];
  function put(name, patch) {
    var k = String(name).toLowerCase();
    if (!byName[k]) { byName[k] = { name: String(name), required: false, recommended: false, values: [], selectionOnly: false }; order.push(k); }
    Object.keys(patch).forEach(function (f) { if (f === 'values') { if (patch.values && patch.values.length) byName[k].values = patch.values; } else if (patch[f]) byName[k][f] = patch[f]; });
  }
  (Array.isArray(record.ebay_required_specifics) ? record.ebay_required_specifics : []).forEach(function (n) { put(n, { required: true }); });
  var fetched = l2.aspects && Array.isArray(l2.aspects.items) ? l2.aspects.items : [];
  fetched.forEach(function (a) { put(a.name, { required: !!a.required, recommended: !!a.recommended, values: a.values || [], selectionOnly: !!a.selectionOnly }); });
  return order.map(function (k) { return byName[k]; });
}
function allowedFor(record, name) {
  var hit = aspectList(record).filter(function (a) { return a.name.toLowerCase() === String(name).toLowerCase(); })[0];
  return hit && hit.values && hit.values.length ? hit.values : null;
}
function hasValue(spec, name) {
  var key = Object.keys(spec).filter(function (k) { return k.toLowerCase() === String(name).toLowerCase(); })[0];
  var v = key == null ? '' : String(spec[key] == null ? '' : spec[key]).trim();
  return !!v && !PLACEHOLDER_RE.test(v);
}
function specificsReport(record) {
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var spec = listing.item_specifics || {};
  var sources = l2.specific_sources || {};
  var items = [], missing = [], missingRequired = [], unconfirmed = [], placeholders = [];
  Object.keys(spec).forEach(function (k) {
    var v = String(spec[k] == null ? '' : spec[k]).trim();
    if (!v) return;
    if (PLACEHOLDER_RE.test(v)) { placeholders.push(k); if (missing.indexOf(k) < 0) missing.push(k); return; }
    var src = sources[k] || {};
    items.push({ name: k, value: v, from: src.from || 'saved', confirmed: src.confirmed !== false });
    if (src.confirmed === false) unconfirmed.push(k);
  });
  aspectList(record).forEach(function (a) {
    if ((a.required || a.recommended) && !hasValue(spec, a.name)) {
      if (missing.indexOf(a.name) < 0) missing.push(a.name);
      if (a.required) missingRequired.push(a.name);
    }
  });
  placeholders.forEach(function (k) { if (aspectList(record).some(function (a) { return a.name.toLowerCase() === k.toLowerCase() && a.required; }) && missingRequired.indexOf(k) < 0) missingRequired.push(k); });
  return { items: items, missing: missing, missingRequired: missingRequired, unconfirmed: unconfirmed, placeholders: placeholders, checked: !!(l2.aspects && l2.aspects.fetched_at), aspects: aspectList(record) };
}
function matchAllowed(value, list) {
  if (!Array.isArray(list) || !list.length) return value;
  var hit = list.filter(function (a) { return String(a).toLowerCase() === String(value).toLowerCase(); })[0];
  return hit || value;
}
/** eBay takes a value of up to 65 characters; a longer list is sent as several values, split on its commas (as the old publish does). */
function specValueParts(v) {
  v = String(v == null ? '' : v).trim();
  if (v.length <= 65) return [v];
  return v.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
}
/** Clean specifics for the payload: only real values, matched to eBay's allowed list when it has one. */
function specificsForPayload(record) {
  var spec = (record.listing || {}).item_specifics || {};
  var out = {};
  Object.keys(spec).forEach(function (k) {
    var v = String(spec[k] == null ? '' : spec[k]).trim();
    if (!v || PLACEHOLDER_RE.test(v)) return;
    out[k] = matchAllowed(v, allowedFor(record, k));
  });
  return out;
}
/**
 * Fill empty specifics from FACTS already on the record, never from a guess:
 *  (a) a "Name: value" line in the description's Specifications list,
 *  (b) the identified item (meta.identified_item) the intake saved,
 *  (c) an allowed value that appears word-for-word in the title.
 * Only blanks are filled. Anything typed by you or Reese is never overwritten. Returns what was filled.
 */
function fillSpecificsFromFacts(record) {
  var listing = record.listing = record.listing || {};
  var spec = listing.item_specifics = listing.item_specifics || {};
  record.l2 = record.l2 || {};
  var sources = record.l2.specific_sources = record.l2.specific_sources || {};
  var filled = [];
  var desc = String(listing.description_html || '');
  var specLines = {};
  desc.replace(/<li>\s*([^:<]{2,40}):\s*([^<]+?)\s*<\/li>/gi, function (_m, k, v) { specLines[k.trim().toLowerCase()] = v.replace(/\.$/, '').trim(); return ''; });
  var ident = (record.meta && record.meta.identified_item) || {};
  var identMap = { brand: ident.brand, model: ident.model, mpn: ident.mpn || ident.part_number, type: ident.type };
  var title = ' ' + String(listing.title || '').toLowerCase() + ' ';
  aspectList(record).forEach(function (a) {
    if (!(a.required || a.recommended) || hasValue(spec, a.name)) return;
    var key = a.name.toLowerCase();
    var val = '', from = '';
    var real = function (v) { return v && !PLACEHOLDER_RE.test(String(v).trim()); };
    if (real(specLines[key])) { val = specLines[key]; from = 'description'; }
    else if (real(identMap[key])) { val = String(identMap[key]).trim(); from = 'identified item'; }
    else if (a.values && a.values.length) {
      var inTitle = a.values.filter(function (v) { return v && new RegExp('(^|[^a-z0-9])' + String(v).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)').test(title); });
      if (inTitle.length === 1) { val = inTitle[0]; from = 'title'; }
    }
    if (!val || PLACEHOLDER_RE.test(val)) return;
    if (a.values && a.values.length) {
      var m = a.values.filter(function (v) { return String(v).toLowerCase() === val.toLowerCase(); })[0];
      if (m) val = m; else if (a.selectionOnly) return;   // eBay only takes its own list here, and this fact is not on it
    }
    if (String(val).length > 65) return;
    // remove an empty or placeholder entry that had a different spelling of the same name
    Object.keys(spec).forEach(function (k) { if (k.toLowerCase() === key) delete spec[k]; });
    spec[a.name] = val; sources[a.name] = { from: from, confirmed: true, at: new Date().toISOString() };
    filled.push(a.name);
  });
  return filled;
}

// ───────────────────────── status and attention reasons (spec 4.2) ─────────────────────────

/**
 * Sibling drafts used for the "weight fits about N" lot-count signal. A sibling whose own count is
 * in dispute (its note and its description disagree) cannot be trusted as a unit-weight reference,
 * so it is left out. Otherwise one wrong lot size makes a false count flag on its twin (3191 vs 3192).
 */
function trustedSiblings(list) {
  return (list || []).filter(function (s) {
    try { return !cond.lotCountMismatch(s, []); } catch (e) { return true; }
  });
}
function siblingWeightLbs(r) {
  var tier = r.shipping_tier || (r.meta && r.meta.shipping_tier) || null;
  if (tier && (num(tier.rawLbs) > 0 || num(tier.rawOz) > 0)) return num(tier.rawLbs) + num(tier.rawOz) / 16;
  var mp = r.manual_package;
  if (mp && (num(mp.lbs) > 0 || num(mp.oz) > 0)) return num(mp.lbs) + num(mp.oz) / 16;
  var m = r.meta || {};
  return num(m.scale_lbs) + num(m.scale_oz) / 16;
}
/**
 * One pass over every record, so 1000 cards do not each rescan 1000 siblings. The unit-weight reference for a
 * record is the same-model sibling with the biggest lot (ties: the later one), so only the top two of each
 * model group can ever matter (the second covers the record being its own group's top). Same answers as
 * scanning every sibling, with work that stays linear in the number of records.
 */
function makeSiblingIndex(all) {
  var trusted = trustedSiblings(all);
  var groups = {};
  trusted.forEach(function (rec, i) {
    if (!(siblingWeightLbs(rec) > 0)) return;
    var l = rec.listing || {};
    var n = l.is_lot && parseInt(l.lot_quantity, 10) > 1 ? parseInt(l.lot_quantity, 10) : 1;
    cond.modelTokensOf(rec).forEach(function (t) { (groups[t] = groups[t] || []).push({ rec: rec, n: n, i: i }); });
  });
  Object.keys(groups).forEach(function (t) {
    groups[t].sort(function (x, y) { return y.n - x.n || y.i - x.i; });
    groups[t] = groups[t].slice(0, 2);
  });
  return {
    size: trusted.length,
    forRecord: function (rec) {
      var seen = {}, out = [];
      cond.modelTokensOf(rec).forEach(function (t) {
        (groups[t] || []).forEach(function (g) { if (!seen[g.i]) { seen[g.i] = 1; out.push(g); } });
      });
      return out.sort(function (x, y) { return x.i - y.i; }).map(function (g) { return g.rec; });
    }
  };
}
function siblingsFor(record, ctx) {
  ctx = ctx || {};
  if (ctx.siblingIndex) return ctx.siblingIndex.forRecord(record);
  return trustedSiblings(ctx.siblings);
}
/**
 * The count-mismatch check, as a reason. It never blocks listing, with one exception (spec 6b, SKU 3192):
 * when your note and the description name two different counts, the listing waits for your pick, because
 * one of the two texts is wrong and a buyer would read it. A weight-only disagreement ("weight fits about N")
 * is only a reason. A weight guess alone does not flag a count that the note and the description agree on,
 * unless it is far off.
 */
function countMismatch(record, trustedSibs) {
  var raw = null;
  try { raw = cond.lotCountMismatch(record, trustedSibs || []); } catch (e) { raw = null; }
  if (!raw) return null;
  var choice = (record.listing || {}).lot_count_choice;
  if (choice && Number(choice.count) > 0 && Number(choice.note || 0) === Number(raw.note || 0) && Number(choice.described || 0) === Number(raw.described || 0)) return null;
  if (raw.note > 0 && raw.described > 0 && raw.note === raw.described && raw.weight > 0) {
    if (Math.abs(raw.weight - raw.note) / raw.note <= 0.35) return null;
  }
  raw.blocking = raw.note > 0 && raw.described > 0 && raw.note !== raw.described;
  return raw;
}
/** Same fingerprint the old audit used. An audit of an older version of the listing is not shown. */
function auditFingerprint(record) {
  var listing = record.listing || {}, meta = record.meta || {}, spec = listing.item_specifics || {};
  var specStr = Object.keys(spec).sort().map(function (k) { return k + '=' + spec[k]; }).join('|');
  var desc = String(listing.description_html || '');
  return [listing.suggested_price, listing.title, desc.length + ':' + desc.slice(0, 240), meta.grade, record.quantity || meta.quantity || listing.quantity,
    listing.is_lot ? 1 : 0, listing.lot_quantity, record.ebay_category_id || listing.category_id, specStr, listing.price_note || ''].join('||');
}
function auditIsCurrent(record) {
  var a = (record.listing || {}).audit;
  return !!(a && a.fingerprint && a.fingerprint === auditFingerprint(record));
}

function photoStems(record) {
  var s = Array.isArray(record.outputPhotos) ? record.outputPhotos.filter(Boolean) : [];
  return s;
}

/**
 * Every reason a card needs you, in plain words. blocking=true means Publish stops.
 * Nothing else earns an amber line.
 */
function attentionReasons(record, ctx) {
  ctx = ctx || {};
  record = record || {};
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var reasons = [];
  function add(code, text, blocking, button) { reasons.push({ code: code, text: text, blocking: !!blocking, button: button || null }); }
  var pkg = ctx.pkg || effectivePackage(record);
  var pi = priceInfo(record);

  // things that block listing today
  if (cond.conditionNeedsChoice(record)) add('condition', 'Pick an eBay condition. It was not chosen yet.', true);
  if (pkg.packedOz == null) add('weight', 'No weight is saved. Enter the scale weight or save the actual package weight.', true);
  if (!pkg.box) add('box', 'No box size is saved. Set the box.', true);
  if (!String(record.ebay_category_id || listing.category_id || '').trim()) add('category', 'No eBay category is saved. Set the category before listing.', true);
  if (record.scale_warning || (record.meta && (record.meta.scale_warning || record.meta.weight_guessed))) {
    add('weight_guess', 'The scale reading may be a guess or wrong. Enter the weight again, or save the actual package weight.', true);
  }
  var photos = cond.listingPhotoCount(record);
  if (photos < 5) add('photos', 'This listing has ' + photos + ' photo' + (photos === 1 ? '' : 's') + '. Add at least 5. The scale photo does not count.', true);
  if (listing.price_is_fallback) add('price_placeholder', 'The price is a placeholder. Set the real price.', true);
  else if (!(num(listing.suggested_price) > 0)) add('price_zero', 'Set a price greater than 0.', true);

  // lot count
  var flag = countMismatch(record, ctx.sibs || siblingsFor(record, ctx));
  if (flag) {
    // blocks only when your note and the description name two different counts (3192); a weight-only guess just asks
    add('lot_count', flag.text + '. Which is right?', flag.blocking, { kind: 'lot_choices', choices: flag.choices });
  }
  var tl = titleLotCount(listing.title);
  var ls = lotSizeOf(record);
  if (!flag && tl) {
    if (tl.hasNumber && tl.n !== ls) add('lot_title', 'Title says "Lot of ' + tl.n + '" but lot size is ' + ls + '. Fix the title or set the lot size.', false, { kind: 'lot_choices', choices: [tl.n] });
    else if (!tl.hasNumber) add('lot_title', 'Title says "Lot of" with no number. Fix the title or set the lot size.', false);
  } else if (!flag && !tl && ls > 1) {
    add('lot_title', 'Lot size is ' + ls + ' but the title does not say "Lot of ' + ls + '". Fix the title or the lot size.', false);
  }

  // price
  if (pi.isEstimate && num(listing.suggested_price) > 0) add('price_estimate', 'The price is an estimate. ' + (listing.sold_comps && listing.sold_comps.length ? '' : 'No sold sales were found.'), false);
  var lotReasonShown = reasons.some(function (r) { return r.code === 'lot_count' || r.code === 'lot_title'; });
  if (listing.audit && listing.audit.verdict && listing.audit.verdict !== 'pass' && Array.isArray(listing.audit.reasons) && listing.audit.reasons.length && auditIsCurrent(record)) {
    var auditText = String(listing.audit.reasons[0]);
    // an audit line about the lot count would only repeat the one lot reason already on the card
    if (!(lotReasonShown && /\blot\b/i.test(auditText))) add('audit', 'Price check: ' + auditText, false);
  }
  if (l2.sold_check) add('sold_check', String(l2.sold_check), false);
  if (listing.is_lot && ls > 1 && num((listing.unit_median_price)) > 0 && num(listing.suggested_price) > 0 && num(listing.suggested_price) <= num(listing.unit_median_price)) {
    add('lot_price', 'The price is at or below one unit (' + money(listing.unit_median_price) + '), but this is a lot of ' + ls + '.', false);
  }

  // text
  if (String(listing.title || '').length > 80) add('title_len', 'The title is ' + String(listing.title).length + ' characters. eBay allows 80. Shorten it.', true);
  if (textHasShippingWords(listing.condition_box)) add('cond_ship_words', 'The condition text mentions a weight, box size or shipping. Take it out.', false);
  if (conditionTextDoubled(listing.condition_box)) add('cond_doubled', 'The condition text repeats itself.', false);
  var lint = lintDescription(listing.description_html);
  if (lint.length) {
    var onlyClosing = lint.length === 1 && /closing line/.test(lint[0]) && !/more than once|not last/.test(lint[0]);
    add('desc_lint', lint.join(' '), false, onlyClosing ? { kind: 'add_closing' } : null);
  }
  if (l2.pending_change) add('pending_change', 'A rule wants to change the ' + l2.pending_change.field + '. Yours: "' + plainSentences(l2.pending_change.before).slice(0, 160) + '". Change: "' + plainSentences(l2.pending_change.after).slice(0, 160) + '".', true, { kind: 'pending_change' });

  // specifics
  var sr = specificsReport(record);
  var payloadSpecs = specificsForPayload(record);
  var longSpecs = Object.keys(payloadSpecs).filter(function (k) { return k.length > 65 || specValueParts(payloadSpecs[k]).some(function (v) { return v.length > 65; }); });
  if (longSpecs.length) add('spec_long', 'These specifics are over 65 characters, which eBay refuses: ' + longSpecs.join(', ') + '.', true);
  if (sr.missing.length) add('spec_missing', "Couldn't find: " + sr.missing.join(', ') + '.', false);
  if (sr.unconfirmed.length) add('spec_unconfirmed', 'Unconfirmed: ' + sr.unconfirmed.join(', ') + '.', false);

  // box
  if (handBoxTooBig(pkg)) add('box_big', 'The box you set looks far too big for this weight.', false);
  if (l2.reopened) add('reopened', 'Edited after it was ' + (l2.reopened.from === STAGES.APPROVED ? 'approved' : 'sent') + '. It needs to be sent again.', false);
  if (l2.sent_back && l2.sent_back.note) add('sent_back', 'Sent back by Kendall: ' + l2.sent_back.note, false);
  return reasons;
}

// Reasons only Kendall can clear, because only Kendall sets prices. They do not stop Reese sending an item for
// approval, and they do not stop Kendall approving it (he sees the reason on the card and decides).
var PRICE_CODES = ['price_estimate', 'audit', 'sold_check', 'lot_price'];
function nonPriceReasons(reasons) { return reasons.filter(function (r) { return PRICE_CODES.indexOf(r.code) < 0; }); }
function effectiveStatus(record, reasons) {
  if (record.ebay_item_id) return STATUS.LISTED;
  var st = record.l2 && record.l2.stage;
  if (nonPriceReasons(reasons).length) return STATUS.ATTENTION;
  if (st === STAGES.RFK) return STATUS.RFK;
  if (st === STAGES.APPROVED) return STATUS.READY;
  return reasons.length ? STATUS.ATTENTION : STATUS.READY;
}
var STATUS_LABEL = {
  needs_attention: 'Needs attention', ready_for_kendall: 'Ready for Kendall', ready: 'Ready', listed: 'Listed'
};

// ───────────────────────── the review record (spec 4.13) ─────────────────────────

function conditionLabel(id) {
  var hit = CONDITIONS.filter(function (c) { return c.id === Number(id); })[0];
  return hit ? hit.label : String(cond.conditionChoiceLabel(id) || '').replace(/\s*\(\d+\)\s*$/, '');
}

/** The plain card line when the auto-accept is not (or was not) sent. '' when it is sent as normal. */
function offerLeftOffText(record, ctx) {
  var sent = record.l2 && record.l2.sent && record.l2.sent.payload;
  var line = 'Auto-accept was left off. eBay does not allow it in this category, so offers are open but nothing is accepted automatically.';
  if (sent && sent.best_offer && sent.best_offer.left_off) return line;
  if (!record.ebay_item_id && offerFor(record, autoAcceptFor(record, ctx && ctx.settings), ctx).left_off) return line.replace('was left off', 'will be left off');
  return '';
}
function reviewRecord(record, ctx) {
  ctx = ctx || {};
  record = record || {};
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var settings = ops.normalizeSettings(ctx.settings || {});
  var pkg = effectivePackage(record);
  var sibs = siblingsFor(record, ctx);
  var reasons = attentionReasons(record, { pkg: pkg, sibs: sibs, siblings: ctx.siblings });
  var status = effectiveStatus(record, reasons);
  var accept = autoAcceptFor(record, ctx.settings);
  var pi = priceInfo(record);
  var inc = includedLists(record);
  var condId = cond.savedConditionId(record) || num(listing.condition_id) || 3000;
  var tl = titleLotCount(listing.title);
  var flag = countMismatch(record, sibs);
  var sr = specificsReport(record);
  var mp = record.manual_package || null;
  var attn = reasons.filter(function (r) { return r.code !== 'price_estimate' || true; });
  return {
    sku: record.sku,
    title: listing.title || '',
    title_length: String(listing.title || '').length,
    custom_sku: listing.custom_sku || '',
    price: {
      amount: round2(num(listing.suggested_price)), set_by: pi.setBy, is_estimate: pi.isEstimate, note: pi.note,
      adjusted_note: pi.adjusted, estimate_from: pi.estimateFrom, history: pi.history
    },
    offer_left_off: offerLeftOffText(record, ctx),
    auto_accept: {
      amount: accept.amount, percent: accept.pct, source: accept.source,
      text: accept.amount != null ? ('Auto-accepts offers of ' + money(accept.amount) + ' or more.') : '',
      source_text: accept.source === 'item' ? (accept.pct + '% of price, set for this item') : (accept.pct + '% of price, from Settings')
    },
    condition: { id: condId, label: conditionLabel(condId), text: listing.condition_box || '', chosen: !cond.conditionNeedsChoice(record) },
    description_html: listing.description_html || '',
    included: inc.included, not_included: inc.notIncluded,
    specifics: sr.items, specifics_missing: sr.missing, specifics_missing_required: sr.missingRequired,
    specifics_checked: sr.checked, specifics_aspects: sr.aspects.map(function (a) { return { name: a.name, required: a.required, recommended: a.recommended, allowed_values: a.values.length }; }),
    last_send_error: (ctx.lastErrors && ctx.lastErrors[String(record.sku)]) || null,
    photos: photoStems(record), photo_count: cond.listingPhotoCount(record),
    weight: {
      scale_oz: pkg.scaleOz, scale_text: pkg.scaleOz != null ? weightText(pkg.scaleOz) : '',
      padding_oz: pkg.paddingOz, padding_rule: pkg.rule,
      packed_oz: pkg.packedOz, packed_text: pkg.packedOz != null ? weightText(pkg.packedOz) : '',
      packed_lbs: pkg.packed ? pkg.packed.lbs : null, packed_oz_part: pkg.packed ? pkg.packed.oz : null,
      source: pkg.weightSource, polymailer: pkg.polymailer,
      actual_package: mp && (num(mp.lbs) > 0 || num(mp.oz) > 0) ? {
        lbs: num(mp.lbs), oz: num(mp.oz), length: num(mp.length), width: num(mp.width), height: num(mp.height), by: mp.by || '', at: mp.at || ''
      } : null
    },
    box: { dims: pkg.box, text: boxText(pkg.box), source: pkg.boxSource, set_by_you: pkg.boxSetByYou, pick_label: pkg.boxPickLabel },
    shipping: pkg.band ? { policy_id: pkg.band.id, policy_name: pkg.band.name, reason: pkg.band.reason } : null,
    lot: {
      is_lot: !!listing.is_lot, lot_size: lotSizeOf(record), quantity: parseInt(listing.quantity || record.quantity, 10) || 1,
      title_says: tl ? tl.n : null,
      count_mismatch: flag ? { note: flag.note, described: flag.described, weight: flag.weight, choices: flag.choices, text: flag.text } : null
    },
    status: status, status_label: STATUS_LABEL[status], stage: l2.stage || null,
    can_send_for_approval: !record.ebay_item_id && nonPriceReasons(reasons).length === 0 && l2.stage !== STAGES.RFK,
    attention: reasons,
    approval: { stage: l2.stage || null, sent_by: l2.sent_by || null, sent_at: l2.sent_at || null, approved_by: l2.approved_by || null, approved_at: l2.approved_at || null,
      sent_back: l2.sent_back || null },
    listed: record.ebay_item_id ? { item_id: record.ebay_item_id, url: 'https://www.ebay.com/itm/' + record.ebay_item_id, status: record.ebay_offer_status || 'ACTIVE' } : null,
    sent_to_ebay: l2.sent ? { at: l2.sent.at, payload: l2.sent.payload } : null,
    price_changed_since_sent: !!(record.ebay_item_id && l2.sent && l2.sent.payload && round2(l2.sent.payload.price) !== round2(num(listing.suggested_price))),
    edit_history: (Array.isArray(listing.edit_history) ? listing.edit_history : []).slice(-30).concat(Array.isArray(l2.history) ? l2.history : []),
    description_problems: lintDescription(listing.description_html),
    price_basis: listing.price_basis || '', price_note: listing.price_note || '', comps: { sold: listing.sold_comps || [], asking: listing.new_comps || [] },
    category_id: listing.category_id || null, grade: listing.grade || '', shelf: listing.custom_sku || ''
  };
}

// ───────────────────────── the eBay package (spec 4.8) ─────────────────────────

/**
 * ONE package, built only from the saved listing. Nothing is rewritten, truncated, defaulted or
 * guessed. No accept_price / decline_price is read. No auto-decline is ever sent.
 */
/** The offer part of the package. A category eBay has already refused auto-accept for (settings.unsupported_categories,
 *  the same list the old publish keeps) goes out with Best Offer on and no auto-accept amount. */
function offerFor(record, accept, ctx) {
  var cat = String(record.ebay_category_id || (record.listing || {}).category_id || '');
  var st = ops.normalizeSettings((ctx && ctx.settings) || {});
  if (cat && st.unsupported_categories.indexOf(cat) >= 0) return { enabled: true, auto_accept_price: null, left_off: true, would_be: accept.amount };
  return { enabled: true, auto_accept_price: accept.amount };
}
function buildPayload(record, ctx) {
  ctx = ctx || {};
  var listing = record.listing || {};
  var pkg = effectivePackage(record);
  var accept = autoAcceptFor(record, ctx.settings);
  var condId = cond.savedConditionId(record) || num(listing.condition_id) || 3000;
  var packed = pkg.packedOz != null ? lbOz(pkg.packedOz) : null;
  return {
    sku: record.sku,
    custom_sku: listing.custom_sku || String(record.sku),
    title: listing.title || '',
    price: round2(num(listing.suggested_price)),
    quantity: parseInt(listing.quantity || record.quantity, 10) || 1,
    lot_size: lotSizeOf(record),
    condition_id: condId,
    condition_text: listing.condition_box || '',
    description_html: listing.description_html || '',
    specifics: specificsForPayload(record),
    photos: photoStems(record).slice(),
    category_id: String(record.ebay_category_id || listing.category_id || ''),
    shipping_policy_id: pkg.band ? pkg.band.id : '',
    shipping_policy_name: pkg.band ? pkg.band.name : '',
    package: packed ? { weight_lbs: packed.lbs, weight_oz: packed.oz, packed_oz: pkg.packedOz, length: pkg.box ? pkg.box.l : null, width: pkg.box ? pkg.box.w : null, height: pkg.box ? pkg.box.h : null } : null,
    best_offer: offerFor(record, accept, ctx),
    return_profile_id: cond.returnProfileIdFor(condId, String(listing.grade || (record.meta && record.meta.grade) || '').toUpperCase())
  };
}

function xmlEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
/** The Trading API request for a payload. Pure: the same payload always gives the same XML. */
function payloadToAddItemXml(p, policies, opts) {
  opts = opts || {};
  policies = policies || {};
  var specXml = Object.keys(p.specifics || {}).map(function (k) {
    return '<NameValueList><Name>' + xmlEsc(k) + '</Name>' + specValueParts(p.specifics[k]).map(function (v) { return '<Value>' + xmlEsc(v) + '</Value>'; }).join('') + '</NameValueList>';
  }).join('');
  var picXml = (opts.pictureUrls && opts.pictureUrls.length)
    ? '<PictureDetails>' + opts.pictureUrls.map(function (u) { return '<PictureURL>' + xmlEsc(u) + '</PictureURL>'; }).join('') + '</PictureDetails>' : '';
  var pk = p.package;
  var pkgXml = pk ? ('<ShippingPackageDetails><WeightMajor unit="lbs">' + pk.weight_lbs + '</WeightMajor><WeightMinor unit="oz">' + pk.weight_oz + '</WeightMinor>'
    + (pk.length && pk.width && pk.height ? '<PackageDepth unit="inches">' + pk.height + '</PackageDepth><PackageLength unit="inches">' + pk.length + '</PackageLength><PackageWidth unit="inches">' + pk.width + '</PackageWidth>' : '')
    + '<ShippingIrregular>false</ShippingIrregular></ShippingPackageDetails>') : '';
  var best = '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>'
    + (p.best_offer && p.best_offer.auto_accept_price > 0 ? '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + Number(p.best_offer.auto_accept_price).toFixed(2) + '</BestOfferAutoAcceptPrice></ListingDetails>' : '');
  var profiles = '<SellerProfiles><SellerShippingProfile><ShippingProfileID>' + xmlEsc(p.shipping_policy_id) + '</ShippingProfileID></SellerShippingProfile>'
    + '<SellerReturnProfile><ReturnProfileID>' + xmlEsc(p.return_profile_id) + '</ReturnProfileID></SellerReturnProfile>'
    + (policies.payment_id ? '<SellerPaymentProfile><PaymentProfileID>' + xmlEsc(policies.payment_id) + '</PaymentProfileID></SellerPaymentProfile>' : '') + '</SellerProfiles>';
  return '<?xml version="1.0" encoding="utf-8"?><AddItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<Title>' + xmlEsc(p.title) + '</Title>'
    + '<Description><![CDATA[' + String(p.description_html).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]></Description>'
    + '<PrimaryCategory><CategoryID>' + xmlEsc(p.category_id) + '</CategoryID></PrimaryCategory>'
    + '<StartPrice currencyID="USD">' + Number(p.price).toFixed(2) + '</StartPrice>'
    + best
    + '<ConditionID>' + p.condition_id + '</ConditionID>'
    + '<ConditionDescription>' + xmlEsc(p.condition_text) + '</ConditionDescription>'
    + '<Country>US</Country><Currency>USD</Currency><DispatchTimeMax>1</DispatchTimeMax><ListingDuration>GTC</ListingDuration><ListingType>FixedPriceItem</ListingType>'
    + (opts.scheduleTime ? '<ScheduleTime>' + xmlEsc(opts.scheduleTime) + '</ScheduleTime>' : '')
    + '<Location>Clovis, CA</Location><PostalCode>93612</PostalCode>'
    + '<Quantity>' + p.quantity + '</Quantity><SKU>' + xmlEsc(p.custom_sku) + '</SKU>'
    + (specXml ? '<ItemSpecifics>' + specXml + '</ItemSpecifics>' : '')
    + picXml + pkgXml + profiles
    + '</Item></AddItemRequest>';
}

// ───────────────────────── storage ─────────────────────────

function itemsDir(dataDir) { return path.join(dataDir, 'items'); }
function recordPath(dataDir, sku) { return path.join(itemsDir(dataDir), String(sku), 'listing.json'); }
function readRecord(dataDir, sku) {
  var p = recordPath(dataDir, sku);
  if (!/^[0-9A-Za-z_-]+$/.test(String(sku))) return null;
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}
function writeRecord(dataDir, record) {
  var p = recordPath(dataDir, record.sku);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  var tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
  fs.renameSync(tmp, p);
}
function readAll(dataDir) {
  var out = [];
  try {
    fs.readdirSync(itemsDir(dataDir)).forEach(function (f) {
      var r = readRecord(dataDir, f);
      if (r && !r.hidden_from_page && !r.listing_hidden && !(r.listing && r.listing.hidden_from_page)) out.push(r);
    });
  } catch (e) { /* no items yet */ }
  out.sort(function (a, b) { return (b.sku || 0) - (a.sku || 0); });
  return out;
}
function l2SettingsPath(dataDir) { return path.join(dataDir, 'listings2-settings.json'); }
var LIVE_SEND_MAX_MS = 2 * 60 * 60 * 1000;   // live sending turns itself off after two hours
/** Write a file atomically: a temp file in the same folder, then a rename, so a crash never leaves half a file. */
function writeFileAtomic(file, text) {
  var tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
/**
 * Two switches, both off by default and both Kendall-only: Reese listing his own Ready items, and live sending to eBay.
 * Live sending carries the time it was turned on and expires after two hours; reading the settings past that time
 * turns it off and saves that, so an old "on" can never be picked up later.
 */
function readL2Settings(dataDir, now) {
  now = now || Date.now();
  var s = {};
  try { s = JSON.parse(fs.readFileSync(l2SettingsPath(dataDir), 'utf8')); } catch (e) { s = {}; }
  var onAt = Date.parse(s.live_send_on_at || '');
  var live = s.live_send === true && isFinite(onAt) && (now - onAt) < LIVE_SEND_MAX_MS && onAt <= now + 60000;
  if (s.live_send === true && !live) {
    try { writeFileAtomic(l2SettingsPath(dataDir), JSON.stringify({ reese_can_list: s.reese_can_list === true, live_send: false, live_send_on_at: null, live_send_expired_at: new Date(now).toISOString() }, null, 2)); } catch (e) { /* ignore */ }
  }
  return { reese_can_list: s.reese_can_list === true, live_send: live,
    live_send_on_at: live ? new Date(onAt).toISOString() : null, live_send_expires_at: live ? new Date(onAt + LIVE_SEND_MAX_MS).toISOString() : null };
}
function writeL2Settings(dataDir, s, now) {
  now = now || Date.now();
  var clean = { reese_can_list: s.reese_can_list === true, live_send: s.live_send === true, live_send_on_at: s.live_send === true ? (s.live_send_on_at || new Date(now).toISOString()) : null };
  writeFileAtomic(l2SettingsPath(dataDir), JSON.stringify(clean, null, 2));
  return readL2Settings(dataDir, now);
}
// eBay's last rejection per SKU lives beside the listing, never inside it, so a failed send changes nothing on the record.
function errorsPath(dataDir) { return path.join(dataDir, 'listings2-send-errors.json'); }
function readErrors(dataDir) {
  try { return JSON.parse(fs.readFileSync(errorsPath(dataDir), 'utf8')) || {}; } catch (e) { return {}; }
}
function setError(dataDir, sku, message, kind) {
  var all = readErrors(dataDir);
  all[String(sku)] = { at: new Date().toISOString(), message: String(message || '').slice(0, 1500), kind: kind || 'list' };
  try { writeFileAtomic(errorsPath(dataDir), JSON.stringify(all, null, 2)); } catch (e) { /* ignore */ }
}
function clearError(dataDir, sku) {
  var all = readErrors(dataDir);
  if (!all[String(sku)]) return;
  delete all[String(sku)];
  try { writeFileAtomic(errorsPath(dataDir), JSON.stringify(all, null, 2)); } catch (e) { /* ignore */ }
}

// ───────────────────────── edits (who may change what) ─────────────────────────

var STAFF_FIELDS = ['title', 'condition_box', 'condition_id', 'description_html', 'lot_size', 'quantity', 'scale_weight', 'box', 'photo_order', 'included', 'not_included', 'specifics'];
var ADMIN_ONLY_FIELDS = ['price', 'accept_pct', 'actual_package', 'clear_box', 'clear_actual_package'];

function who(role) { return role === 'admin' ? 'Kendall' : 'Reese'; }
function logEdit(record, field, from, to, role) {
  var listing = (record.listing = record.listing || {});
  listing.edit_history = Array.isArray(listing.edit_history) ? listing.edit_history : [];
  listing.edit_history.push({ at: new Date().toISOString(), field: field, from: from == null ? '' : from, to: to == null ? '' : to, by: who(role) });
}
function reopen(record, role) {
  record.l2 = record.l2 || {};
  var st = record.l2.stage;
  if (st === STAGES.RFK || st === STAGES.APPROVED) {
    record.l2.reopened = { from: st, by: who(role), at: new Date().toISOString() };
    record.l2.stage = null;
    record.l2.history = (record.l2.history || []).concat([{ at: record.l2.reopened.at, field: 'stage', from: st, to: 'needs attention (edited)', by: who(role) }]);
  }
  delete record.l2.sent_back;
}

/**
 * Apply one edit to a saved record. Returns { ok, error }. Writes only the fields the edit names
 * (plus the older fields the old page reads, so the two pages never disagree). It never reprices,
 * rewrites text, or touches accept_price / decline_price.
 */
function applyEdit(record, field, value, role, ctx) {
  record.l2 = record.l2 || {};
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  var listing = record.listing;
  if (ADMIN_ONLY_FIELDS.indexOf(field) >= 0 && role !== 'admin') return { ok: false, status: 403, error: 'Only Kendall can change ' + (field === 'price' ? 'prices' : field === 'accept_pct' ? 'offers' : 'the actual package') + '.' };
  if (ADMIN_ONLY_FIELDS.indexOf(field) < 0 && STAFF_FIELDS.indexOf(field) < 0) return { ok: false, status: 400, error: 'Unknown field: ' + field };
  if (record.ebay_item_id && field !== 'price' && field !== 'accept_pct') {
    // a live listing's saved text and package are not edited here (revise tools do that)
  }
  var from;
  switch (field) {
    case 'title': {
      var t = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
      if (!t) return { ok: false, status: 400, error: 'The title cannot be empty.' };
      from = listing.title; listing.title = t; logEdit(record, 'title', from, t, role); break;
    }
    case 'condition_box': {
      from = listing.condition_box; listing.condition_box = String(value == null ? '' : value).trim(); logEdit(record, 'condition_box', from, listing.condition_box, role); break;
    }
    case 'description_html': {
      from = listing.description_html; listing.description_html = String(value == null ? '' : value); logEdit(record, 'description_html', from, '(updated)', role); break;
    }
    case 'condition_id': {
      var cid = cond.kendallConditionId(value);
      if (!cid || !CONDITIONS.some(function (c) { return c.id === cid; })) return { ok: false, status: 400, error: 'Pick one of: New, New other / Open box, Used, For parts or not working.' };
      from = listing.condition_id;
      listing.condition_id = cid; record.condition_id = cid; record.meta.condition_id = cid;
      record.condition_override = { id: cid, by: who(role).toLowerCase() };
      record.meta.condition_source = 'override';
      logEdit(record, 'condition_id', from, cid, role); break;
    }
    case 'price': {
      var p = num(value, NaN);
      if (!(p > 0)) return { ok: false, status: 400, error: 'Type a price greater than 0.' };
      p = round2(p);
      from = listing.suggested_price;
      var reason = String((ctx && ctx.reason) || '').trim().slice(0, 200);
      var at = new Date().toISOString();
      listing.suggested_price = p; listing.price_is_fallback = false; listing.price_confidence = 'override';
      // the same three writes the old page makes on a price edit: price history, price_override, answer-key row
      if (num(from, NaN) !== p) {
        listing.price_history = (Array.isArray(listing.price_history) ? listing.price_history : []).concat([{ at: at, from: from == null ? null : num(from), to: p, by: who(role).toLowerCase() }]);
        if (reason) listing.price_history[listing.price_history.length - 1].reason = reason;
        if (ctx && typeof ctx.answerKey === 'function') {
          try { ctx.answerKey(access.answerKeyRow(record, { final_price: p, who: who(role).toLowerCase(), reason: reason, when: at })); } catch (e) { /* the answer key must never block an edit */ }
        }
      }
      listing.price_override = { price: p, reason: reason, at: at };
      logEdit(record, 'suggested_price', from, p, role);
      // NOTE: accept_price / decline_price are not touched. Nothing reads them on /listings2.
      break;
    }
    case 'accept_pct': {
      // the same record.best_offer_accept_pct the old page saves, so both pages show the same offer
      if (value === '' || value == null) { from = record.best_offer_accept_pct; delete record.best_offer_accept_pct; logEdit(record, 'accept_pct', from, '(Settings)', role); break; }
      var pc = num(value, NaN);
      if (!(pc >= 1 && pc <= 99)) return { ok: false, status: 400, error: 'Auto-accept percent must be from 1 to 99.' };
      from = record.best_offer_accept_pct; record.best_offer_accept_pct = pc; logEdit(record, 'accept_pct', from, pc, role); break;
    }
    case 'lot_size': {
      var n = parseInt(value, 10);
      if (!(n >= 1 && n <= 999)) return { ok: false, status: 400, error: 'Lot size must be a whole number, 1 or more.' };
      var before = lotSizeOf(record);
      listing.is_lot = n >= 2; listing.lot_quantity = n >= 2 ? n : 1;
      record.meta.is_lot = listing.is_lot; record.meta.lot_quantity = listing.lot_quantity;
      // recording the pick (with the note and description counts it was made against) is what clears a count reason.
      // The title is NOT rewritten.
      listing.lot_count_choice = { count: n, note: cond.noteLotCount(record) || 0, described: cond.describedLotCount(record) || 0, weight: 0, at: new Date().toISOString(), by: who(role) };
      logEdit(record, 'lot_size', before, n, role); break;
    }
    case 'quantity': {
      var q = parseInt(value, 10);
      if (!(q >= 1 && q <= 9999)) return { ok: false, status: 400, error: 'Quantity must be a whole number, 1 or more.' };
      from = listing.quantity; listing.quantity = q; record.quantity = q; record.meta.quantity = q; logEdit(record, 'quantity', from, q, role); break;
    }
    case 'scale_weight': {
      var lbs = num(value && value.lbs), oz = num(value && value.oz);
      if (!(lbs >= 0) || !(oz >= 0) || !(lbs * 16 + oz > 0)) return { ok: false, status: 400, error: 'Enter the scale weight in pounds and ounces.' };
      var raw = lbs * 16 + oz;
      var pw = packedWeight(raw);
      var pl = lbOz(pw.packedOz);
      var band = bandForPackedOz(pw.packedOz);
      from = scaleOzOf(record);
      record.shipping_tier = { rawLbs: lbs, rawOz: oz, finalLbs: pl.lbs, finalOz: pl.oz, boxSize: (record.shipping_tier && record.shipping_tier.boxSize) || listing.box_dimensions || '', shippingPolicyId: band.id, tier: pw.polymailer ? 1 : 3 };
      record.meta.shipping_tier = record.shipping_tier;
      // the older fields the old page reads
      listing.shipping_policy = band.name; listing.shipping_profile_id = band.id;
      listing.listed_weight = pw.polymailer ? pl.oz + pl.lbs * 16 : pl.lbs; listing.listed_weight_unit = pw.polymailer ? 'oz' : 'lbs';
      record.l2.scale_weight_by = who(role);
      logEdit(record, 'scale_weight', from == null ? '' : weightText(from), weightText(raw), role);
      break;
    }
    case 'box': {
      var b = typeof value === 'string' ? parseBox(value) : { l: num(value && value.l), w: num(value && value.w), h: num(value && value.h) };
      if (!b || !(b.l > 0 && b.w > 0 && b.h > 0)) return { ok: false, status: 400, error: 'Enter the box as length x width x height.' };
      from = boxKey(effectivePackage(record).box);
      record.l2.box = { l: b.l, w: b.w, h: b.h, by: who(role), at: new Date().toISOString() };
      listing.box_dimensions = boxKey(b); listing.package_length = b.l; listing.package_width = b.w; listing.package_height = b.h; listing.package_dimensions = boxKey(b);
      logEdit(record, 'box', from, boxKey(b), role); break;
    }
    case 'clear_box': { delete record.l2.box; logEdit(record, 'box', 'set by you', '(app picks)', role); break; }
    case 'actual_package': {
      var alb = num(value && value.lbs), aoz = num(value && value.oz);
      if (!(alb * 16 + aoz > 0)) return { ok: false, status: 400, error: 'Enter the actual package weight.' };
      var ab = { l: num(value.length), w: num(value.width), h: num(value.height) };
      record.manual_package = { lbs: alb, oz: aoz, length: ab.l || 0, width: ab.w || 0, height: ab.h || 0, by: 'Kendall', at: new Date().toISOString() };
      logEdit(record, 'actual_package', '', weightText(alb * 16 + aoz), role); break;
    }
    case 'clear_actual_package': { delete record.manual_package; logEdit(record, 'actual_package', 'set by you', '(cleared)', role); break; }
    case 'photo_order': {
      if (!Array.isArray(value) || !value.length) return { ok: false, status: 400, error: 'Send the photos in the order you want.' };
      var have = photoStems(record);
      var ok = value.length === have.length && value.every(function (v) { return have.indexOf(v) >= 0; });
      if (!ok) return { ok: false, status: 400, error: 'That order does not match the photos on this listing.' };
      record.outputPhotos = value.slice(); logEdit(record, 'photo_order', '', value.join(','), role); break;
    }
    case 'included': case 'not_included': {
      var arr = (Array.isArray(value) ? value : String(value || '').split('\n')).map(function (x) { return String(x).trim(); }).filter(Boolean);
      var key = field === 'included' ? 'included' : 'not_included';
      if (!Array.isArray(record.l2.included)) { var cur = includedLists(record); record.l2.included = cur.included; record.l2.not_included = cur.notIncluded; }
      from = (record.l2[key] || []).join('; '); record.l2[key] = arr; logEdit(record, key, from, arr.join('; '), role); break;
    }
    case 'specifics': {
      if (!value || typeof value !== 'object') return { ok: false, status: 400, error: 'Send the specifics as name and value.' };
      listing.item_specifics = listing.item_specifics || {};
      record.l2.specific_sources = record.l2.specific_sources || {};
      Object.keys(value).forEach(function (k) {
        var v = String(value[k] == null ? '' : value[k]).trim();
        if (!v) { delete listing.item_specifics[k]; delete record.l2.specific_sources[k]; return; }
        listing.item_specifics[k] = v; record.l2.specific_sources[k] = { from: who(role), confirmed: true };
      });
      logEdit(record, 'specifics', '', Object.keys(value).join(', '), role); break;
    }
  }
  reopen(record, role);
  return { ok: true };
}

// ───────────────────────── actions: Reese flow, publish ─────────────────────────

function applyAction(record, action, body, role, ctx) {
  record.l2 = record.l2 || {};
  var now = new Date().toISOString();
  var rv = reviewRecord(record, ctx);
  if (action === 'ready_for_kendall') {
    if (record.ebay_item_id) return { ok: false, status: 409, error: 'This item is already listed.' };
    // Reese cannot set prices, so an estimate-price reason does not stop him sending it. Anything else does.
    if (nonPriceReasons(rv.attention).length) return { ok: false, status: 409, error: 'Fix the items under Needs attention first.' };
    record.l2.stage = STAGES.RFK; record.l2.sent_by = who(role); record.l2.sent_at = now;
    delete record.l2.reopened; delete record.l2.sent_back;
    record.l2.history = (record.l2.history || []).concat([{ at: now, field: 'stage', from: '', to: 'ready for Kendall', by: who(role) }]);
    return { ok: true };
  }
  if (action === 'approve') {
    if (role !== 'admin') return { ok: false, status: 403, error: 'Only Kendall can approve.' };
    if (record.l2.stage !== STAGES.RFK) return { ok: false, status: 409, error: 'This item has not been sent for approval.' };
    if (nonPriceReasons(rv.attention).length) return { ok: false, status: 409, error: 'This item needs attention first.' };
    record.l2.stage = STAGES.APPROVED; record.l2.approved_by = 'Kendall'; record.l2.approved_at = now; delete record.l2.reopened;
    record.l2.history = (record.l2.history || []).concat([{ at: now, field: 'stage', from: 'ready for Kendall', to: 'ready', by: 'Kendall' }]);
    return { ok: true };
  }
  if (action === 'send_back') {
    if (role !== 'admin') return { ok: false, status: 403, error: 'Only Kendall can send an item back.' };
    var note = String((body && body.note) || '').trim();
    if (!note) return { ok: false, status: 400, error: 'Add a short note so Reese knows what to fix.' };
    record.l2.stage = null; record.l2.sent_back = { note: note, by: 'Kendall', at: now };
    record.l2.history = (record.l2.history || []).concat([{ at: now, field: 'stage', from: 'ready for Kendall', to: 'sent back: ' + note, by: 'Kendall' }]);
    return { ok: true };
  }
  if (action === 'add_closing_line') {
    // the tap is the operator's yes: the standard closing line goes on the end, once, and nothing else changes
    var d = String((record.listing || {}).description_html || '');
    if (d.indexOf(CLOSING_LINE) >= 0) return { ok: false, status: 409, error: 'The closing line is already there.' };
    record.listing.description_html = d.replace(/\s+$/, '') + '<p>' + CLOSING_LINE + '</p>';
    logEdit(record, 'description_html', '(no closing line)', '(closing line added)', role);
    reopen(record, role);
    return { ok: true };
  }
  if (action === 'use_change' || action === 'keep_mine') {
    var pc = record.l2.pending_change;
    if (!pc) return { ok: false, status: 409, error: 'There is no change waiting.' };
    if (action === 'use_change') {
      record.listing[pc.field] = pc.after; logEdit(record, pc.field, pc.before, pc.after, role);
    }
    delete record.l2.pending_change; reopen(record, role);
    return { ok: true };
  }
  return { ok: false, status: 400, error: 'Unknown action: ' + action };
}

/**
 * A rule (for example a text rule at draft or Regenerate time) never edits a saved field. It proposes a
 * before/after. Nothing is saved until the operator taps "Use the change" or "Keep mine".
 */
function proposeChange(record, field, after) {
  record.l2 = record.l2 || {};
  var before = (record.listing || {})[field];
  if (String(before) === String(after)) return false;
  record.l2.pending_change = { field: field, before: before, after: after, at: new Date().toISOString() };
  return true;
}

/** Who may press List, and why not. Enforced on the server, not only on the page. */
function canList(record, role, l2settings, ctx) {
  if (record.ebay_item_id) return { ok: false, error: 'Already listed on eBay (item ' + record.ebay_item_id + ').' };
  var rv = reviewRecord(record, ctx);
  var blocks = rv.attention.filter(function (r) { return r.blocking; });
  if (blocks.length) return { ok: false, error: 'Cannot list yet: ' + blocks.map(function (b) { return b.text; }).join(' '), blocks: blocks };
  if (role === 'admin') return { ok: true };
  if (l2settings.reese_can_list) {
    if (rv.status === STATUS.READY && !rv.attention.length) return { ok: true };
    return { ok: false, error: 'Fix the items under Needs attention first.' };
  }
  return { ok: false, error: "Waiting for Kendall's approval." };
}

function moneyText2(n) { return round2(num(n)).toFixed(2); }
/** What was really sent, when the sender had to leave the auto-accept off (eBay said this category does not allow it). */
function withOfferLeftOff(payload) {
  var c = JSON.parse(JSON.stringify(payload));
  c.best_offer = { enabled: true, auto_accept_price: null, left_off: true, would_be: payload.best_offer && payload.best_offer.auto_accept_price != null ? payload.best_offer.auto_accept_price : (payload.best_offer && payload.best_offer.would_be) };
  return c;
}

/**
 * Publish: check, build one package from saved data, send (or dry run), save a copy of what was sent.
 * Sending needs, in order: the live switch on, nobody else sending this SKU, and the SKU still not listed
 * when we are about to send (re-read from disk). On success it writes the same fields the old publish writes
 * (ebay_item_id, ebay_listing_url, listed_at, published_at, published_price) plus the saved copy of what was sent.
 * On failure it saves eBay's reason beside the listing and changes nothing on the listing itself.
 */
function publish(dataDir, sku, role, opts, ctx, done) {
  opts = opts || {};
  var record = readRecord(dataDir, sku);
  if (!record) return done({ ok: false, status: 404, error: 'Listing not found for SKU ' + sku });
  var l2s = readL2Settings(dataDir);
  var gate = canList(record, role, l2s, ctx);
  if (!gate.ok) return done({ ok: false, status: role === 'admin' ? 409 : 403, error: gate.error, blocks: gate.blocks || [] });
  var payload = buildPayload(record, ctx);
  if (opts.dryRun) return done({ ok: true, dry_run: true, payload: payload });
  if (!l2s.live_send) {
    return done({ ok: false, status: 403, error: 'Live sending to eBay is switched off for /listings2. Preview works. Kendall turns it on in Tools.', payload: payload });
  }
  if (typeof ctx.sender !== 'function') return done({ ok: false, status: 503, error: 'No eBay sender is connected.', payload: payload });
  var release = typeof ctx.lock === 'function' ? ctx.lock(sku) : function () {};
  if (!release) return done({ ok: false, status: 409, error: 'SKU ' + sku + ' is being listed right now. Wait for it to finish.', payload: payload });
  var finished = false;
  function finish(out) { if (finished) return; finished = true; release(); done(out); }
  try {
    // the last look before sending: the record on disk, not the copy from the start of the request
    var fresh = readRecord(dataDir, sku) || record;
    if (fresh.ebay_item_id) return finish({ ok: false, status: 409, error: 'Already listed on eBay (item ' + fresh.ebay_item_id + ').', payload: payload });
    payload = buildPayload(fresh, ctx);
    ctx.sender(payload, fresh, function (err, result) {
      try {
        if (err || !result || !result.itemId) {
          var why = String((err && err.message) || err || 'eBay did not return an item number.');
          setError(dataDir, sku, why, 'list');
          return finish({ ok: false, status: 502, error: why, ebay_reason: why, payload: payload });
        }
        var rec = readRecord(dataDir, sku) || fresh;
        var at = new Date().toISOString();
        rec.ebay_item_id = result.itemId;
        rec.ebay_listing_url = 'https://www.ebay.com/itm/' + result.itemId;
        rec.ebay_offer_status = result.status || 'ACTIVE';
        rec.listed_at = at;
        rec.published_at = at;
        rec.published_price = round2(num(payload.price));
        rec.l2 = rec.l2 || {};
        var sentPayload = result.offerLeftOff ? withOfferLeftOff(payload) : payload;
        rec.l2.sent = { at: at, by: who(role), payload: sentPayload, ebay_item_id: result.itemId };
        rec.l2.history = (rec.l2.history || []).concat([{ at: at, field: 'listed', from: '', to: 'item ' + result.itemId, by: who(role) }]);
        writeRecord(dataDir, rec);
        clearError(dataDir, sku);
        if (typeof ctx.onListed === 'function') { try { ctx.onListed(rec); } catch (e) { /* learning rebuild must never undo a listing */ } }
        finish({ ok: true, item_id: result.itemId, payload: sentPayload, offer_left_off: !!result.offerLeftOff });
      } catch (e) { finish({ ok: false, status: 500, error: 'Listed on eBay (item ' + (result && result.itemId) + ') but saving failed: ' + e.message }); }
    });
  } catch (e) { finish({ ok: false, status: 500, error: String(e.message || e) }); }
}

/**
 * ReviseFixedPriceItem body for "Send new price and offers to eBay?": the price and the auto-accept only.
 * Never an auto-decline (no MinimumBestOfferPrice, no BestOfferDeclinePrice).
 */
function revisePriceXml(itemId, price, autoAccept) {
  return '<?xml version="1.0" encoding="utf-8"?><ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEsc(itemId) + '</ItemID>'
    + '<StartPrice currencyID="USD">' + moneyText2(price) + '</StartPrice>'
    + '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>'
    + (num(autoAccept) > 0 ? '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + moneyText2(autoAccept) + '</BestOfferAutoAcceptPrice></ListingDetails>' : '')
    + '</Item></ReviseFixedPriceItemRequest>';
}

// ───────────────────────── HTTP ─────────────────────────

function readBody(req, cb) {
  var chunks = [];
  req.on('data', function (c) { chunks.push(c); if (Buffer.concat(chunks).length > 2e6) { req.destroy(); } });
  req.on('end', function () {
    try { cb(null, chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { cb(e); }
  });
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }

function counts(items) {
  var c = { all: items.length, needs_attention: 0, ready_for_kendall: 0, ready: 0, listed: 0 };
  items.forEach(function (i) { c[i.status]++; });
  return c;
}

/** The categories' specifics from eBay, saved on the record (l2.aspects), then blanks filled from facts only. */
function checkSpecifics(record, items, role) {
  record.l2 = record.l2 || {};
  var catId = String(record.ebay_category_id || (record.listing || {}).category_id || '');
  record.l2.aspects = { fetched_at: new Date().toISOString(), category_id: catId, items: items };
  var reqNames = items.filter(function (a) { return a.required; }).map(function (a) { return a.name; });
  if (reqNames.length) record.ebay_required_specifics = reqNames;      // the same field the old publish saves
  var before = JSON.stringify((record.listing || {}).item_specifics || {});
  var filled = fillSpecificsFromFacts(record);
  if (filled.length) { logEdit(record, 'specifics', before === '{}' ? '' : '(some)', filled.join(', '), role); reopen(record, role); }
  return filled;
}

/**
 * Handles /listings2 and /api/listings2*. Returns true when it answered the request.
 * ctx: { dataDir, role, readSettings(), sender(payload, record, cb), priceSender(payload, record, cb),
 *        lock(sku) -> release|null, withLock(sku, res, fn), onListed(record), answerKey(row),
 *        fetchAspects(categoryId, cb(err, items)) }
 */
function handleRequest(req, res, ctx) {
  var u = String(req.url || '').split('?')[0];
  var m;
  var dataDir = ctx.dataDir;
  var role = ctx.role === 'admin' ? 'admin' : 'staff';
  function c2(all) {
    all = all || readAll(dataDir);
    return { settings: ctx.readSettings ? ctx.readSettings() : {}, siblings: all, siblingIndex: makeSiblingIndex(all), lastErrors: readErrors(dataDir),
      sender: ctx.sender, lock: ctx.lock, onListed: ctx.onListed };
  }
  function locked(sku, fn) { if (typeof ctx.withLock === 'function') ctx.withLock(sku, res, fn); else fn(); }

  if (req.method === 'GET' && (u === '/listings2' || u === '/listings2/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page.renderPage({ role: role }));
    return true;
  }
  if (req.method === 'GET' && u === '/api/listings2') {
    var all = readAll(dataDir);
    var c = c2(all);
    var items = all.map(function (r) { return reviewRecord(r, c); });
    var l2s = readL2Settings(dataDir);
    var settings = ops.normalizeSettings(c.settings);
    send(res, 200, { success: true, role: role, who: who(role), settings: { accept_pct: settings.best_offer_accept_pct, reese_can_list: l2s.reese_can_list, live_send: l2s.live_send, live_send_expires_at: l2s.live_send_expires_at }, counts: counts(items), items: items });
    return true;
  }
  if (req.method === 'GET' && (m = u.match(/^\/api\/listings2\/review\/([0-9A-Za-z_-]+)$/))) {
    var rec = readRecord(dataDir, m[1]);
    if (!rec) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + m[1] }); return true; }
    send(res, 200, { success: true, review: reviewRecord(rec, c2()) });
    return true;
  }
  if (req.method === 'POST' && u === '/api/listings2/settings') {
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall can change Settings.' }); return true; }
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      var cur = readL2Settings(dataDir);
      if (body.reese_can_list !== undefined) cur.reese_can_list = body.reese_can_list === true;
      if (body.live_send !== undefined) {
        var turnOn = body.live_send === true;
        if (turnOn && !cur.live_send) cur.live_send_on_at = new Date().toISOString();       // a fresh two hours
        cur.live_send = turnOn;
      }
      send(res, 200, { success: true, settings: writeL2Settings(dataDir, cur) });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/send-price$/))) {
    // spec 4.4 rule 6: a price edit on a live listing reaches eBay only when Kendall taps this. It is the only trigger.
    var spSku = m[1];
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall can send price changes to eBay.' }); return true; }
    var spRec = readRecord(dataDir, spSku);
    if (!spRec || !spRec.ebay_item_id) { send(res, 404, { success: false, error: 'That listing is not live on eBay.' }); return true; }
    if (!readL2Settings(dataDir).live_send) { send(res, 403, { success: false, error: 'Live sending to eBay is switched off for /listings2. Kendall turns it on in Tools.' }); return true; }
    if (typeof ctx.priceSender !== 'function') { send(res, 503, { success: false, error: 'No eBay sender is connected.' }); return true; }
    var spRelease = typeof ctx.lock === 'function' ? ctx.lock(spSku) : function () {};
    if (!spRelease) { send(res, 409, { success: false, error: 'SKU ' + spSku + ' is being sent right now. Wait for it to finish.' }); return true; }
    var spPayload = buildPayload(spRec, c2());
    try {
      ctx.priceSender(spPayload, spRec, function (err, info) {
        spRelease();
        if (err) { setError(dataDir, spSku, String(err.message || err), 'price'); send(res, 502, { success: false, error: String(err.message || err), ebay_reason: String(err.message || err) }); return; }
        var fresh = readRecord(dataDir, spSku) || spRec;
        var at = new Date().toISOString();
        fresh.l2 = fresh.l2 || {};
        var spSent = info && info.offerLeftOff ? withOfferLeftOff(spPayload) : spPayload;
        fresh.l2.sent = { at: at, by: who(role), payload: spSent, ebay_item_id: fresh.ebay_item_id };
        fresh.published_price = round2(num(spPayload.price));
        fresh.l2.history = (fresh.l2.history || []).concat([{ at: at, field: 'sent price and offers', from: '', to: moneyText2(spPayload.price) + (spSent.best_offer.auto_accept_price != null ? ' / auto-accept ' + moneyText2(spSent.best_offer.auto_accept_price) : ' / auto-accept left off'), by: who(role) }]);
        writeRecord(dataDir, fresh);
        clearError(dataDir, spSku);
        send(res, 200, { success: true, warning: (info && info.warning) || '', offer_left_off: !!(info && info.offerLeftOff), review: reviewRecord(fresh, c2()) });
      });
    } catch (e) { spRelease(); send(res, 500, { success: false, error: String(e.message || e) }); }
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/specifics$/))) {
    // "Check item specifics with eBay": fetch required + recommended names and allowed values for the category,
    // then fill blanks from facts on the record only. Nothing is guessed.
    var skuS = m[1];
    locked(skuS, function () {
      var recS = readRecord(dataDir, skuS);
      if (!recS) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + skuS }); return; }
      if (recS.ebay_item_id) { send(res, 409, { success: false, error: 'This item is already listed.' }); return; }
      if (typeof ctx.fetchAspects !== 'function') { send(res, 503, { success: false, error: 'No eBay connection to read specifics from.' }); return; }
      var catId = recS.ebay_category_id || (recS.listing && recS.listing.category_id);
      if (!catId) { send(res, 409, { success: false, error: 'This item has no category yet.' }); return; }
      ctx.fetchAspects(catId, function (err, items) {
        if (err || !Array.isArray(items)) { send(res, 502, { success: false, error: String((err && err.message) || 'eBay did not return the specifics for this category.') }); return; }
        var filled = checkSpecifics(recS, items, role);
        writeRecord(dataDir, recS);
        send(res, 200, { success: true, filled: filled, review: reviewRecord(recS, c2()) });
      });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/(edit|action|preview|publish)$/))) {
    var sku = m[1], kind = m[2];
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      if (kind === 'preview' || kind === 'publish') {
        // Preview and Publish go through the same function. Preview sends nothing.
        publish(dataDir, sku, role, { dryRun: kind === 'preview' || body.dry_run === true }, c2(), function (out) {
          if (!out.ok) { send(res, out.status || 400, { success: false, error: out.error, blocks: out.blocks, ebay_reason: out.ebay_reason, payload: out.payload }); return; }
          send(res, 200, { success: true, dry_run: !!out.dry_run, item_id: out.item_id, payload: out.payload, offer_left_off: !!out.offer_left_off });
        });
        return;
      }
      locked(sku, function () {
        var ctxNow = c2();
        var record = readRecord(dataDir, sku);
        if (!record) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + sku }); return; }
        var result;
        if (kind === 'edit') {
          var fields = body.fields && typeof body.fields === 'object' ? body.fields : (body.field ? (function () { var o = {}; o[body.field] = body.value; return o; })() : null);
          if (!fields) { send(res, 400, { success: false, error: 'Nothing to change.' }); return; }
          var keys = Object.keys(fields);
          // check every field first so a refused edit changes nothing at all
          for (var i = 0; i < keys.length; i++) {
            if (ADMIN_ONLY_FIELDS.indexOf(keys[i]) >= 0 && role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall can change ' + (keys[i] === 'price' ? 'prices' : keys[i] === 'accept_pct' ? 'offers' : 'the actual package') + '.' }); return; }
          }
          var working = JSON.parse(JSON.stringify(record));
          result = { ok: true };
          for (var j = 0; j < keys.length && result.ok; j++) result = applyEdit(working, keys[j], fields[keys[j]], role, { answerKey: ctx.answerKey, reason: body.reason });
          if (!result.ok) { send(res, result.status || 400, { success: false, error: result.error }); return; }
          writeRecord(dataDir, working);
          send(res, 200, { success: true, review: reviewRecord(working, ctxNow) });
          return;
        }
        result = applyAction(record, body.action, body, role, ctxNow);
        if (!result.ok) { send(res, result.status || 400, { success: false, error: result.error }); return; }
        writeRecord(dataDir, record);
        send(res, 200, { success: true, review: reviewRecord(record, ctxNow) });
      });
    });
    return true;
  }
  return false;
}

module.exports = {
  CLOSING_LINE: CLOSING_LINE, POLICY: POLICY, STOCK_BOXES: STOCK_BOXES, STATUS: STATUS, STAGES: STAGES, CONDITIONS: CONDITIONS,
  packedWeight: packedWeight, bandForPackedOz: bandForPackedOz, pickBox: pickBox, effectivePackage: effectivePackage, parseBox: parseBox,
  makeSiblingIndex: makeSiblingIndex, fillSpecificsFromFacts: fillSpecificsFromFacts, aspectList: aspectList, checkSpecifics: checkSpecifics,
  PRICE_CODES: PRICE_CODES, trustedSiblings: trustedSiblings, countMismatch: countMismatch, auditIsCurrent: auditIsCurrent,
  autoAcceptFor: autoAcceptFor, draftPrice: draftPrice, isAccessoryComp: isAccessoryComp, priceInfo: priceInfo,
  lintDescription: lintDescription, includedLists: includedLists, specificsReport: specificsReport, specificsForPayload: specificsForPayload,
  attentionReasons: attentionReasons, effectiveStatus: effectiveStatus, reviewRecord: reviewRecord,
  buildPayload: buildPayload, payloadToAddItemXml: payloadToAddItemXml, revisePriceXml: revisePriceXml, withOfferLeftOff: withOfferLeftOff,
  applyEdit: applyEdit, applyAction: applyAction, proposeChange: proposeChange, canList: canList, publish: publish,
  readRecord: readRecord, writeRecord: writeRecord, readAll: readAll, readL2Settings: readL2Settings, writeL2Settings: writeL2Settings, writeFileAtomic: writeFileAtomic, LIVE_SEND_MAX_MS: LIVE_SEND_MAX_MS,
  readErrors: readErrors, handleRequest: handleRequest, weightText: weightText, lbOz: lbOz, money: money, esc: esc, handBoxTooBig: handBoxTooBig, titleLotCount: titleLotCount, lotSizeOf: lotSizeOf
};
