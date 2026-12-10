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
const page = require('./xrt-listings2-page');

const CLOSING_LINE = "Please see pictures for condition and what's included. Only the items shown are included.";
const POLICY = {
  GA: { id: '272423749015', name: 'GA 6lbs or less' },
  FEDEX: { id: '272434338015', name: 'FedEx 6lbs or more' },
  HEAVY: { id: '272360974015', name: 'Heavy Calculated' }
};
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
function lbOz(totalOz) {
  var t = Math.round(num(totalOz) * 10) / 10;
  var lb = Math.floor(t / 16 + 1e-9);
  var oz = Math.round((t - lb * 16) * 10) / 10;
  return { lbs: lb, oz: oz };
}
function weightText(totalOz) {
  var w = lbOz(totalOz);
  return w.lbs + ' lb ' + w.oz + ' oz';
}

// ───────────────────────── weight and box (spec 4.6) ─────────────────────────

/** Packed weight from a scale weight (ounces). One rule, no second copy anywhere. */
function packedWeight(scaleOz) {
  scaleOz = num(scaleOz);
  var padOz, rule, packedOz, poly = false;
  if (scaleOz <= 10) {
    padOz = 4; rule = '10 oz or less (poly mailer): +4 oz'; packedOz = scaleOz + 4; poly = true;
  } else {
    if (scaleOz <= 96) { padOz = 16; rule = 'over 10 oz to 6 lb: +1 lb'; }
    else if (scaleOz <= 320) { padOz = 32; rule = 'over 6 lb to 20 lb: +2 lb'; }
    else { padOz = 48; rule = 'over 20 lb: +3 lb'; }
    packedOz = Math.ceil((scaleOz + padOz) / 16 - 1e-9) * 16;
  }
  return { scaleOz: scaleOz, paddingOz: padOz, packedOz: packedOz, rule: rule, polymailer: poly };
}

/** The shipping band comes from the FINAL packed weight, never from the scale weight. */
function bandForPackedOz(packedOz) {
  packedOz = num(packedOz);
  var p = packedOz > 320 ? POLICY.HEAVY : (packedOz > 96 ? POLICY.FEDEX : POLICY.GA);
  var why = packedOz > 320 ? 'over 20 lb' : (packedOz > 96 ? 'over 6 lb through 20 lb' : '6 lb or less');
  return { id: p.id, name: p.name, reason: 'Packed ' + weightText(packedOz) + ' is ' + why + ', so ' + p.name };
}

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

/** The one offer number. Always current price x percent. Never read from a saved accept_price. */
function autoAcceptFor(record, settings) {
  record = record || {};
  var price = num((record.listing || {}).suggested_price);
  var s = ops.normalizeSettings(settings || {});
  var itemPct = record.l2 && record.l2.accept_pct != null && record.l2.accept_pct !== '' ? num(record.l2.accept_pct) : null;
  var pct = itemPct != null && itemPct > 0 && itemPct <= 100 ? itemPct : s.best_offer_accept_pct;
  var source = itemPct != null && itemPct > 0 && itemPct <= 100 ? 'item' : 'settings';
  if (!(price > 0) || !(pct > 0)) return { amount: null, pct: pct, source: source, price: price };
  return { amount: round2(price * pct / 100), pct: pct, source: source, price: price };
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
    if (num(input.lotCompMedian) > 0) { res.price = round2(num(input.lotCompMedian)); res.label = 'Estimate from real lot sales'; }
    else if (num(input.unitMedian) > 0) {
      var disc = input.bundleDiscount != null ? num(input.bundleDiscount) : 0.85;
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
function specificsReport(record) {
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var spec = listing.item_specifics || {};
  var sources = l2.specific_sources || {};
  var required = Array.isArray(l2.required_specifics) ? l2.required_specifics : [];
  var recommended = Array.isArray(l2.recommended_specifics) ? l2.recommended_specifics : [];
  var items = [], missing = [], unconfirmed = [], placeholders = [];
  Object.keys(spec).forEach(function (k) {
    var v = String(spec[k] == null ? '' : spec[k]).trim();
    if (!v) return;
    if (PLACEHOLDER_RE.test(v)) { placeholders.push(k); if (missing.indexOf(k) < 0) missing.push(k); return; }
    var src = sources[k] || {};
    items.push({ name: k, value: v, from: src.from || 'saved', confirmed: src.confirmed !== false });
    if (src.confirmed === false) unconfirmed.push(k);
  });
  required.concat(recommended).forEach(function (k) {
    var v = String(spec[k] == null ? '' : spec[k]).trim();
    if (!v || PLACEHOLDER_RE.test(v)) { if (missing.indexOf(k) < 0) missing.push(k); }
  });
  return { items: items, missing: missing, unconfirmed: unconfirmed, placeholders: placeholders };
}
/** Clean specifics for the payload: only real values, matched to eBay's allowed list when it has one. */
function specificsForPayload(record) {
  var spec = (record.listing || {}).item_specifics || {};
  var allowed = (record.l2 && record.l2.allowed_values) || {};
  var out = {};
  Object.keys(spec).forEach(function (k) {
    var v = String(spec[k] == null ? '' : spec[k]).trim();
    if (!v || PLACEHOLDER_RE.test(v)) return;
    var list = allowed[k];
    if (Array.isArray(list) && list.length) {
      var hit = list.filter(function (a) { return String(a).toLowerCase() === v.toLowerCase(); })[0];
      if (hit) v = hit;
    }
    out[k] = v;
  });
  return out;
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
/**
 * The count-mismatch check, as a reason only. It flags when the note and the description disagree.
 * A weight guess alone does not flag a count that the note and the description agree on, unless it is
 * far off (a one-count rounding wobble in "weight fits about N" is not a real disagreement).
 */
function countMismatch(record, siblings) {
  var raw = null;
  try { raw = cond.lotCountMismatch(record, trustedSiblings(siblings)); } catch (e) { raw = null; }
  if (!raw) return null;
  var choice = (record.listing || {}).lot_count_choice;
  if (choice && Number(choice.count) > 0 && Number(choice.note || 0) === Number(raw.note || 0) && Number(choice.described || 0) === Number(raw.described || 0)) return null;
  if (raw.note > 0 && raw.described > 0 && raw.note === raw.described && raw.weight > 0) {
    if (Math.abs(raw.weight - raw.note) / raw.note <= 0.35) return null;
  }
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
  if (record.scale_warning || (record.meta && (record.meta.scale_warning || record.meta.weight_guessed))) {
    add('weight_guess', 'The scale reading may be a guess or wrong. Enter the weight again, or save the actual package weight.', true);
  }
  var photos = cond.listingPhotoCount(record);
  if (photos < 5) add('photos', 'This listing has ' + photos + ' photo' + (photos === 1 ? '' : 's') + '. Add at least 5. The scale photo does not count.', true);
  if (listing.price_is_fallback) add('price_placeholder', 'The price is a placeholder. Set the real price.', true);
  else if (!(num(listing.suggested_price) > 0)) add('price_zero', 'Set a price greater than 0.', true);

  // lot count
  var flag = null;
  flag = countMismatch(record, ctx.siblings);
  if (flag) {
    add('lot_count', flag.text + '. Which is right?', true, { kind: 'lot_choices', choices: flag.choices });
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
  if (l2.pending_change) add('pending_change', 'A rule wants to change the ' + l2.pending_change.field + '. Yours: "' + plainSentences(l2.pending_change.before).slice(0, 160) + '". Change: "' + plainSentences(l2.pending_change.after).slice(0, 160) + '".', true, { kind: 'pending_change' });

  // specifics
  var sr = specificsReport(record);
  if (sr.missing.length) add('spec_missing', "Couldn't find: " + sr.missing.join(', ') + '.', false);
  if (sr.unconfirmed.length) add('spec_unconfirmed', 'Unconfirmed: ' + sr.unconfirmed.join(', ') + '.', false);

  // box
  if (handBoxTooBig(pkg)) add('box_big', 'The box you set looks far too big for this weight.', false);
  if (l2.reopened) add('reopened', 'Edited after it was ' + (l2.reopened.from === STAGES.APPROVED ? 'approved' : 'sent') + '. It needs to be sent again.', false);
  if (l2.sent_back && l2.sent_back.note) add('sent_back', 'Sent back by Kendall: ' + l2.sent_back.note, false);
  return reasons;
}

function effectiveStatus(record, reasons) {
  if (record.ebay_item_id) return STATUS.LISTED;
  if (reasons.length) return STATUS.ATTENTION;
  var st = record.l2 && record.l2.stage;
  if (st === STAGES.RFK) return STATUS.RFK;
  return STATUS.READY;
}
var STATUS_LABEL = {
  needs_attention: 'Needs attention', ready_for_kendall: 'Ready for Kendall', ready: 'Ready', listed: 'Listed'
};

// ───────────────────────── the review record (spec 4.13) ─────────────────────────

function conditionLabel(id) {
  var hit = CONDITIONS.filter(function (c) { return c.id === Number(id); })[0];
  return hit ? hit.label : String(cond.conditionChoiceLabel(id) || '').replace(/\s*\(\d+\)\s*$/, '');
}

function reviewRecord(record, ctx) {
  ctx = ctx || {};
  record = record || {};
  var listing = record.listing || {};
  var l2 = record.l2 || {};
  var settings = ops.normalizeSettings(ctx.settings || {});
  var pkg = effectivePackage(record);
  var reasons = attentionReasons(record, { pkg: pkg, siblings: ctx.siblings });
  var status = effectiveStatus(record, reasons);
  var accept = autoAcceptFor(record, ctx.settings);
  var pi = priceInfo(record);
  var inc = includedLists(record);
  var condId = cond.savedConditionId(record) || num(listing.condition_id) || 3000;
  var tl = titleLotCount(listing.title);
  var flag = null;
  flag = countMismatch(record, ctx.siblings);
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
    auto_accept: {
      amount: accept.amount, percent: accept.pct, source: accept.source,
      text: accept.amount != null ? ('Auto-accepts offers of ' + money(accept.amount) + ' or more.') : '',
      source_text: accept.source === 'item' ? (accept.pct + '% of price, set for this item') : (accept.pct + '% of price, from Settings')
    },
    condition: { id: condId, label: conditionLabel(condId), text: listing.condition_box || '', chosen: !cond.conditionNeedsChoice(record) },
    description_html: listing.description_html || '',
    included: inc.included, not_included: inc.notIncluded,
    specifics: sr.items, specifics_missing: sr.missing,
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
    best_offer: { enabled: true, auto_accept_price: accept.amount },
    return_profile_id: cond.returnProfileIdFor(condId, String(listing.grade || (record.meta && record.meta.grade) || '').toUpperCase())
  };
}

function xmlEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
/** The Trading API request for a payload. Pure: the same payload always gives the same XML. */
function payloadToAddItemXml(p, policies, opts) {
  opts = opts || {};
  policies = policies || {};
  var specXml = Object.keys(p.specifics || {}).map(function (k) {
    return '<NameValueList><Name>' + xmlEsc(k) + '</Name><Value>' + xmlEsc(p.specifics[k]) + '</Value></NameValueList>';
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
function readL2Settings(dataDir) {
  var s = {};
  try { s = JSON.parse(fs.readFileSync(l2SettingsPath(dataDir), 'utf8')); } catch (e) { s = {}; }
  return { reese_can_list: s.reese_can_list === true };
}
function writeL2Settings(dataDir, s) {
  var clean = { reese_can_list: s.reese_can_list === true };
  fs.writeFileSync(l2SettingsPath(dataDir), JSON.stringify(clean, null, 2));
  return clean;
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
function applyEdit(record, field, value, role) {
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
      listing.suggested_price = p; listing.price_is_fallback = false; listing.price_confidence = 'override';
      listing.price_history = (Array.isArray(listing.price_history) ? listing.price_history : []).concat([{ at: new Date().toISOString(), from: from, to: p, by: 'kendall' }]);
      logEdit(record, 'suggested_price', from, p, role);
      // NOTE: accept_price / decline_price are not touched. Nothing reads them on /listings2.
      break;
    }
    case 'accept_pct': {
      if (value === '' || value == null) { delete record.l2.accept_pct; logEdit(record, 'accept_pct', record.l2.accept_pct, '(Settings)', role); break; }
      var pc = num(value, NaN);
      if (!(pc > 0 && pc <= 100)) return { ok: false, status: 400, error: 'Auto-accept percent must be between 1 and 100.' };
      from = record.l2.accept_pct; record.l2.accept_pct = pc; logEdit(record, 'accept_pct', from, pc, role); break;
    }
    case 'lot_size': {
      var n = parseInt(value, 10);
      if (!(n >= 1 && n <= 999)) return { ok: false, status: 400, error: 'Lot size must be a whole number, 1 or more.' };
      var before = lotSizeOf(record);
      var flag = null; try { flag = cond.lotCountMismatch(record, []); } catch (e) { flag = null; }
      listing.is_lot = n >= 2; listing.lot_quantity = n >= 2 ? n : 1;
      record.meta.is_lot = listing.is_lot; record.meta.lot_quantity = listing.lot_quantity;
      // recording the pick is what clears a count-mismatch reason. The title is NOT rewritten.
      var src = flag || { note: 0, described: 0, weight: 0 };
      listing.lot_count_choice = { count: n, note: src.note || 0, described: src.described || 0, weight: src.weight || 0, at: new Date().toISOString(), by: who(role) };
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
    if (rv.attention.length) return { ok: false, status: 409, error: 'Fix the items under Needs attention first.' };
    record.l2.stage = STAGES.RFK; record.l2.sent_by = who(role); record.l2.sent_at = now;
    delete record.l2.reopened; delete record.l2.sent_back;
    record.l2.history = (record.l2.history || []).concat([{ at: now, field: 'stage', from: '', to: 'ready for Kendall', by: who(role) }]);
    return { ok: true };
  }
  if (action === 'approve') {
    if (role !== 'admin') return { ok: false, status: 403, error: 'Only Kendall can approve.' };
    if (record.l2.stage !== STAGES.RFK) return { ok: false, status: 409, error: 'This item has not been sent for approval.' };
    if (rv.attention.length) return { ok: false, status: 409, error: 'This item needs attention first.' };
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

/**
 * Publish: check, build one package from saved data, send (or dry run), save a copy of what was sent.
 * The saved listing is NOT changed by publishing, except the eBay item number and the copy of what was sent.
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
  if (typeof ctx.sender !== 'function') {
    return done({ ok: false, status: 503, error: 'Live sending to eBay is switched off for /listings2. Preview works. Ask Buddy to turn it on after the checklist passes.', payload: payload });
  }
  ctx.sender(payload, record, function (err, result) {
    if (err) return done({ ok: false, status: 502, error: String(err.message || err), ebay_reason: String(err.message || err), payload: payload });
    var fresh = readRecord(dataDir, sku) || record;
    fresh.ebay_item_id = result.itemId;
    fresh.ebay_offer_status = result.status || 'ACTIVE';
    fresh.l2 = fresh.l2 || {};
    fresh.l2.sent = { at: new Date().toISOString(), by: who(role), payload: payload, ebay_item_id: result.itemId };
    fresh.l2.history = (fresh.l2.history || []).concat([{ at: fresh.l2.sent.at, field: 'listed', from: '', to: 'item ' + result.itemId, by: who(role) }]);
    writeRecord(dataDir, fresh);
    done({ ok: true, item_id: result.itemId, payload: payload });
  });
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

/**
 * Handles /listings2 and /api/listings2*. Returns true when it answered the request.
 * ctx: { dataDir, role, readSettings(), sender?, page() }
 */
function handleRequest(req, res, ctx) {
  var u = String(req.url || '').split('?')[0];
  var m;
  var dataDir = ctx.dataDir;
  var role = ctx.role === 'admin' ? 'admin' : 'staff';
  function c2() { return { settings: ctx.readSettings ? ctx.readSettings() : {}, siblings: readAll(dataDir), sender: ctx.sender }; }

  if (req.method === 'GET' && (u === '/listings2' || u === '/listings2/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page.renderPage({ role: role }));
    return true;
  }
  if (req.method === 'GET' && u === '/api/listings2') {
    var c = c2();
    var items = readAll(dataDir).map(function (r) { return reviewRecord(r, c); });
    var l2s = readL2Settings(dataDir);
    var settings = ops.normalizeSettings(c.settings);
    send(res, 200, { success: true, role: role, who: who(role), settings: { accept_pct: settings.best_offer_accept_pct, reese_can_list: l2s.reese_can_list }, counts: counts(items), items: items });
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
      send(res, 200, { success: true, settings: writeL2Settings(dataDir, cur) });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/send-price$/))) {
    // spec 4.4 rule 6: a price edit on a live listing reaches eBay only when Kendall taps this
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall can send price changes to eBay.' }); return true; }
    var spRec = readRecord(dataDir, m[1]);
    if (!spRec || !spRec.ebay_item_id) { send(res, 404, { success: false, error: 'That listing is not live on eBay.' }); return true; }
    if (typeof ctx.priceSender !== 'function') { send(res, 503, { success: false, error: 'Live sending to eBay is switched off for /listings2.' }); return true; }
    var spPayload = buildPayload(spRec, c2());
    ctx.priceSender(spPayload, spRec, function (err) {
      if (err) { send(res, 502, { success: false, error: String(err.message || err) }); return; }
      var fresh = readRecord(dataDir, m[1]);
      fresh.l2 = fresh.l2 || {};
      fresh.l2.sent = { at: new Date().toISOString(), by: who(role), payload: spPayload, ebay_item_id: fresh.ebay_item_id };
      writeRecord(dataDir, fresh);
      send(res, 200, { success: true });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/(edit|action|preview|publish)$/))) {
    var sku = m[1], kind = m[2];
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      var ctxNow = c2();
      if (kind === 'preview' || kind === 'publish') {
        // Preview and Publish go through the same function. Preview sends nothing.
        publish(dataDir, sku, role, { dryRun: kind === 'preview' || body.dry_run === true }, ctxNow, function (out) {
          if (!out.ok) { send(res, out.status || 400, { success: false, error: out.error, blocks: out.blocks, ebay_reason: out.ebay_reason, payload: out.payload }); return; }
          send(res, 200, { success: true, dry_run: !!out.dry_run, item_id: out.item_id, payload: out.payload });
        });
        return;
      }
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
        for (var j = 0; j < keys.length && result.ok; j++) result = applyEdit(working, keys[j], fields[keys[j]], role);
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
    return true;
  }
  return false;
}

module.exports = {
  CLOSING_LINE: CLOSING_LINE, POLICY: POLICY, STOCK_BOXES: STOCK_BOXES, STATUS: STATUS, STAGES: STAGES, CONDITIONS: CONDITIONS,
  packedWeight: packedWeight, bandForPackedOz: bandForPackedOz, pickBox: pickBox, effectivePackage: effectivePackage, parseBox: parseBox,
  trustedSiblings: trustedSiblings, countMismatch: countMismatch, auditIsCurrent: auditIsCurrent, autoAcceptFor: autoAcceptFor, draftPrice: draftPrice, isAccessoryComp: isAccessoryComp, priceInfo: priceInfo,
  lintDescription: lintDescription, includedLists: includedLists, specificsReport: specificsReport, specificsForPayload: specificsForPayload,
  attentionReasons: attentionReasons, effectiveStatus: effectiveStatus, reviewRecord: reviewRecord,
  buildPayload: buildPayload, payloadToAddItemXml: payloadToAddItemXml,
  applyEdit: applyEdit, applyAction: applyAction, proposeChange: proposeChange, canList: canList, publish: publish,
  readRecord: readRecord, writeRecord: writeRecord, readAll: readAll, readL2Settings: readL2Settings, writeL2Settings: writeL2Settings,
  handleRequest: handleRequest, weightText: weightText, lbOz: lbOz, money: money, esc: esc, handBoxTooBig: handBoxTooBig, titleLotCount: titleLotCount, lotSizeOf: lotSizeOf
};
