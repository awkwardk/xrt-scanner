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
const crypto = require('crypto');
const path = require('path');
const cond = require('./xrt-condition');
const testLevel = require('./xrt-test-level');
const ops = require('./xrt-seller-ops');
const access = require('./xrt-access');
const page = require('./xrt-listings2-page');
const polish = require('./xrt-listing-polish');
const pricingRules = require('./xrt-pricing');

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

/**
 * Box: L x W x H, height last. Only the height of a stock box is cut. +4 in each way (+2 under 6 lb).
 * The item is laid FLAT: every choice of which side is the height is tried (the footprint is the other two sides, either
 * way round) and the smallest finished package wins, so typing the longest side last no longer picks a huge box.
 * Same selection as the server's selectBestBox: smallest cut package, then smallest stock box; none that fits, or one
 * grossly oversized (a side 6 in too long, or 3x the padded volume), returns null so the saved box is used.
 */
function pickBox(dims, scaleOz) {
  if (!dims || !(num(dims.l) > 0) || !(num(dims.w) > 0) || !(num(dims.h) > 0)) return null;
  var pad = num(scaleOz) < 96 ? 2 : 4;
  var sides = [num(dims.l), num(dims.w), num(dims.h)];
  var best = null;
  [2, 1, 0].forEach(function (hi) {                       // the typed height first, so a tie keeps the typed order
    var needH = sides[hi] + pad;
    var foot = sides.filter(function (_, i) { return i !== hi; });
    var needL = foot[0] + pad, needW = foot[1] + pad;
    STOCK_BOXES.forEach(function (b) {
      var fits = ((b[0] >= needL && b[1] >= needW) || (b[0] >= needW && b[1] >= needL)) && b[2] + 1e-9 >= needH;
      if (!fits) return;
      var cutH = b[2] > needH + 0.05 ? Math.min(b[2], Math.ceil(needH - 1e-9)) : b[2];
      var vol = b[0] * b[1] * cutH, stockVol = b[0] * b[1] * b[2];
      if (!best || vol < best.vol || (vol === best.vol && stockVol < best.stockVol)) best = { b: b, cutH: cutH, vol: vol, stockVol: stockVol, hi: hi };
    });
  });
  if (!best) return null;
  var padded = sides.map(function (x) { return x + pad; }).sort(function (a, b) { return b - a; });
  var pk = [best.b[0], best.b[1], best.cutH].sort(function (a, b) { return b - a; });
  var tooBig = pk.some(function (x, i) { return x - padded[i] > 6; }) || best.vol > padded[0] * padded[1] * padded[2] * 3;
  if (tooBig) return null;
  var b = best.b;
  return { l: b[0], w: b[1], h: best.cutH, stock: b.join('x'), pad: pad, label: 'Item ' + dims.l + 'x' + dims.w + 'x' + dims.h + ' + ' + pad + ' in -> ' + b[0] + 'x' + b[1] + 'x' + best.cutH + ' (stock ' + b.join('x') + ')' };
}

function parseBox(text) {
  var m = String(text == null ? '' : text).match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
  if (!m) return null;
  return { l: num(m[1]), w: num(m[2]), h: num(m[3]) };
}
function boxText(b) { return b ? (b.l + ' x ' + b.w + ' x ' + b.h) : ''; }
function boxKey(b) { return b ? (b.l + 'x' + b.w + 'x' + b.h) : ''; }

function scaleOzOf(record) {
  // Reese's notes weight is a real scale reading. It is used when the photo reading is flagged as a misread, is missing, or the intake saved it as the notes weight.
  if (polish.weightFromNotes(record)) {
    var nm = polish.notesMeasure(record);
    if (nm.has && nm.totalOz > 0) return nm.totalOz;
  }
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
    } else if (polish.weightFromNotes(record)) {
      var nmd = polish.notesMeasure(record);
      if (nmd.dims) dims = nmd.dims;                           // the dims in the notes are real readings too
    }
    var picked = dims && scale != null ? pickBox(dims, scale) : null;
    // A box already saved on the draft (the intake's own pick) that is no bigger than this pick stays: same dimensions, same box.
    var savedBox = null;
    if (picked) {
      var tierS = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
      var savedTexts = [listing.box_dimensions, tierS && tierS.boxSize, listing.package_dimensions, listing.selected_box];
      if (num(listing.package_length) > 0 && num(listing.package_width) > 0 && num(listing.package_height) > 0) savedTexts.unshift(listing.package_length + 'x' + listing.package_width + 'x' + listing.package_height);
      for (var si = 0; si < savedTexts.length && !savedBox; si++) savedBox = parseBox(savedTexts[si]);
      if (savedBox && savedBox.l * savedBox.w * savedBox.h > picked.l * picked.w * picked.h) savedBox = null;
      // a saved box that is SMALLER than the pick is kept only if the padded item still fits it (any way round); a stale small box is not
      if (savedBox && dims) {
        var padS = num(scale) < 96 ? 2 : 4;
        var needS = [num(dims.l) + padS, num(dims.w) + padS, num(dims.h) + padS].sort(function (a, b) { return b - a; });
        var haveS = [savedBox.l, savedBox.w, savedBox.h].sort(function (a, b) { return b - a; });
        if (haveS.some(function (x, i) { return x + 1e-9 < needS[i]; })) savedBox = null;
      }
    }
    if (picked && !savedBox) { out.box = { l: picked.l, w: picked.w, h: picked.h }; out.boxSource = 'picked'; out.boxPickLabel = picked.label; }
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
function lintDescription(html, opts) {
  var problems = [];
  var dropped = (opts && opts.dropped) || [];
  var h = String(html || '');
  var heads = [];
  h.replace(/<h3>\s*([^<]+?)\s*<\/h3>/gi, function (_m, t) { heads.push(t.trim()); return ''; });
  var at = -1, ordered = true;
  SECTION_ORDER.forEach(function (s) {
    var i = heads.indexOf(s);
    if (i < 0 && dropped.indexOf(s) >= 0) return;               // the writer cleanup removed an empty section on purpose
    if (i < 0) { problems.push('Description has no "' + s + '" section.'); return; }
    if (i < at) ordered = false;
    at = i;
  });
  if (!ordered) problems.push('Description sections are not in the usual order.');
  var emptyHeads = [];
  h.split(/(<h3>[\s\S]*?<\/h3>)/i).forEach(function (part, idx, arr) {
    if (idx % 2 === 1 && !String(arr[idx + 1] || '').replace(/<[^>]+>/g, ' ').replace(CLOSING_LINE, '').replace(/&nbsp;/gi, ' ').trim()) emptyHeads.push(part.replace(/<[^>]+>/g, '').trim());
  });
  if (emptyHeads.length) problems.push('Description has an empty section: ' + emptyHeads.join(', ') + '.');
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
/**
 * One list item, the way every Included / Not included line is shown and saved: tags and extra spaces gone, a leading
 * bullet gone, and no punctuation left hanging on the end (. , ; : ! and repeats of them). Punctuation INSIDE the text is
 * not touched, so "3.5 mm cable" and "AC adapter w/ cord" stay as they are. The description's own <li> text is never
 * rewritten by this; it only cleans what is shown and saved in the lists.
 */
function normalizeListItem(s) {
  var t = String(s == null ? '' : s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[\-•–\*]+\s+/, '');
  t = t.replace(/([,;:!])\1+/g, '$1').replace(/\.{2,}/g, '.');           // repeated punctuation inside
  t = t.replace(/[\s.,;:!]+$/, '');                                       // anything left hanging on the end
  return t.trim();
}
function normalizeList(list) {
  var seen = {};
  return (Array.isArray(list) ? list : String(list == null ? '' : list).split('\n')).map(normalizeListItem).filter(function (x) {
    if (!x) return false;
    var k = x.toLowerCase(); if (seen[k]) return false; seen[k] = 1; return true;
  });
}
/** Included / Not included lists. Saved lists win. Otherwise read them from the description. Always normalized. */
function includedLists(record) {
  var l2 = record.l2 || {};
  var listing = record.listing || {};
  if (Array.isArray(l2.included)) return { included: normalizeList(l2.included), notIncluded: normalizeList(l2.not_included), from: 'saved' };
  var inc = [];
  var h = String(listing.description_html || '');
  var m = h.match(/<h3>\s*What's Included\s*<\/h3>\s*<ul>([\s\S]*?)<\/ul>/i);
  if (m) m[1].replace(/<li>([\s\S]*?)<\/li>/gi, function (_x, t) { inc.push(t); return ''; });
  var notInc = [];
  var cb = plainSentences(listing.condition_box);
  var nm = cb.match(/([^.]*\b(?:not included|are not included|is not included|not shown)\b[^.]*\.)/i);
  if (nm) notInc.push(nm[1].trim());
  return { included: normalizeList(inc), notIncluded: normalizeList(notInc), from: 'description' };
}
function includedFromDescription(html) {
  var m = String(html || '').match(/<h3>\s*What's Included\s*<\/h3>\s*<ul>([\s\S]*?)<\/ul>/i);
  var out = [];
  if (m) m[1].replace(/<li>([\s\S]*?)<\/li>/gi, function (_x, t) { out.push(t); return ''; });
  return out;
}
/** The description with its "What's Included" list replaced by these items (nothing else touched). null when there is no such list. */
function descriptionWithIncluded(html, items) {
  var h = String(html || '');
  var re = /(<h3>\s*What's Included\s*<\/h3>\s*<ul>)([\s\S]*?)(<\/ul>)/i;
  if (!re.test(h)) return null;
  return h.replace(re, function (_m, open, _body, close) {
    return open + items.map(function (x) { return '<li>' + esc(x).replace(/&quot;/g, '"') + '</li>'; }).join('') + close;
  });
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
    if ((a.required || a.recommended) && !hasValue(spec, a.name) && !(a.name.toLowerCase() === 'lot size' && lotSizeSpecific(record).status === 'sent')) {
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
    if (cond.isCountryOfMakeName(k) && !cond.countryVerified(record, k, v)) return;   // never a guess
    out[k] = matchAllowed(v, allowedFor(record, k));
  });
  var lot = lotSizeSpecific(record);
  if (lot.status === 'sent') out[lotAspectOf(record).name] = lot.value;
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
  var ownSku = function (v) { return polish.isOwnSku(v, record.sku, listing.custom_sku); };
  var identMap = { brand: ident.brand, model: ownSku(ident.model) ? '' : ident.model, mpn: ownSku(ident.mpn || ident.part_number) ? '' : (ident.mpn || ident.part_number), type: ident.type };
  var title = ' ' + String(listing.title || '').toLowerCase() + ' ';
  aspectList(record).forEach(function (a) {
    if (!(a.required || a.recommended) || hasValue(spec, a.name)) return;
    var key = a.name.toLowerCase();
    var val = '', from = '';
    var real = function (v) { return v && !PLACEHOLDER_RE.test(String(v).trim()); };
    if (real(specLines[key]) && !((key === 'model' || key === 'mpn') && ownSku(specLines[key]))) { val = specLines[key]; from = 'description'; }
    else if (real(identMap[key])) { val = String(identMap[key]).trim(); from = 'identified item'; }
    else if (a.values && a.values.length) {
      var inTitle = a.values.filter(function (v) { return v && new RegExp('(^|[^a-z0-9])' + String(v).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)').test(title); });
      if (inTitle.length === 1) { val = inTitle[0]; from = 'title'; }
    }
    // No separate manufacturer part number found: the model number is the MPN (never a blank, so MPN alone does not hold a card back).
    if (!val && key === 'mpn') {
      var modelKey = Object.keys(spec).filter(function (k) { return k.toLowerCase() === 'model'; })[0];
      var modelVal = (modelKey && hasValue(spec, modelKey) ? String(spec[modelKey]) : '') || String(ident.model || '');
      if (real(modelVal) && !ownSku(modelVal)) { val = modelVal.trim(); from = 'model number'; }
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

// ───────────────────────── Lot Size and the specifics editor ─────────────────────────

function lotAspectOf(record) {
  return aspectList(record).filter(function (a) { return a.name.toLowerCase() === 'lot size'; })[0] || null;
}
/**
 * Does the saved lot size reach eBay? Only as a fact: the category's own "Lot Size" aspect, filled with the lot size on the
 * record. Never guessed. status: not_lot | typed | sent | no_aspect | unchecked | not_allowed.
 */
function lotSizeSpecific(record) {
  var n = lotSizeOf(record);
  var spec = (record.listing || {}).item_specifics || {};
  if (n < 2) return { status: 'not_lot', value: '', text: '' };
  var asp = lotAspectOf(record);
  var checked = !!(record.l2 && record.l2.aspects && record.l2.aspects.fetched_at);
  if (hasValue(spec, 'Lot Size')) return { status: 'typed', value: spec[Object.keys(spec).filter(function (k) { return k.toLowerCase() === 'lot size'; })[0]], text: '' };
  if (!checked) return { status: 'unchecked', value: '', text: 'Not checked with eBay yet, so the lot size of ' + n + ' is not sent as a Lot Size specific. Use Check item specifics with eBay.' };
  if (!asp) return { status: 'no_aspect', value: '', text: 'This category has no Lot Size field on eBay, so the lot size of ' + n + ' is only in the title.' };
  if (asp.selectionOnly && asp.values.length && !asp.values.some(function (v) { return String(v) === String(n); })) {
    return { status: 'not_allowed', value: '', text: "eBay's Lot Size choices for this category do not include " + n + ", so it is not sent." };
  }
  return { status: 'sent', value: matchAllowed(String(n), asp.values), text: '' };
}
/** Every row the specifics editor shows, in order: required, recommended, then everything else on the record. */
function specificsRows(record) {
  var listing = record.listing || {};
  var spec = listing.item_specifics || {};
  var sources = (record.l2 && record.l2.specific_sources) || {};
  var asp = aspectList(record);
  var rows = [], used = {};
  function srcTags(k, v) {
    var src = sources[k] || sources[Object.keys(sources).filter(function (x) { return x.toLowerCase() === k.toLowerCase(); })[0]] || {};
    var tags = [];
    if (!v) return tags;
    if (src.from === 'Kendall' || src.from === 'Reese') tags.push('set by you');
    else if (src.from) tags.push('from eBay check');
    if (src.confirmed === false) tags.push('unconfirmed');
    return tags;
  }
  function row(name, a) {
    var key = Object.keys(spec).filter(function (k) { return k.toLowerCase() === name.toLowerCase(); })[0];
    var v = key == null ? '' : String(spec[key] == null ? '' : spec[key]).trim();
    var isPh = PLACEHOLDER_RE.test(v);
    used[name.toLowerCase()] = 1;
    var tags = [];
    if (a && a.required) tags.push('Required'); else if (a && a.recommended) tags.push('Recommended');
    tags = tags.concat(srcTags(key || name, v && !isPh ? v : ''));
    var derived = false;
    if ((!v || isPh) && name.toLowerCase() === 'lot size') {
      var lss = lotSizeSpecific(record);
      if (lss.status === 'sent') { v = lss.value; derived = true; tags.push('from lot size'); }
    }
    return { name: key || name, value: isPh ? '' : v, placeholder: isPh ? v : '', tags: tags, required: !!(a && a.required), recommended: !!(a && a.recommended),
      allowed_values: a && a.values ? a.values.slice(0, 400) : [], selection_only: !!(a && a.selectionOnly), derived: derived, known: !!a };
  }
  asp.filter(function (a) { return a.required; }).forEach(function (a) { rows.push(row(a.name, a)); });
  asp.filter(function (a) { return !a.required && a.recommended; }).forEach(function (a) { rows.push(row(a.name, a)); });
  Object.keys(spec).forEach(function (k) { if (!used[k.toLowerCase()]) { var a = asp.filter(function (x) { return x.name.toLowerCase() === k.toLowerCase(); })[0]; rows.push(row(k, a || null)); } });
  // Lot Size shows up even when it is only optional on eBay, because it is a fact on the record
  var lot = lotSizeSpecific(record);
  if (lot.status === 'sent' && !used['lot size']) rows.push(row('Lot Size', lotAspectOf(record)));
  return rows;
}
/**
 * Check a specifics edit as a whole before anything is saved. value: { name: 'value' }; an empty value removes the specific.
 * Refuses placeholders, values over 65 characters (a comma list of parts up to 65 each is fine), values that are not eBay's
 * choices for a selection-only aspect, and "Does Not Apply" where eBay does not accept it. Returns { ok, set } or { ok:false, error }.
 */
function validateSpecificsEdit(record, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, status: 400, error: 'Send the specifics as name and value.' };
  var asp = aspectList(record);
  var set = {};
  var keys = Object.keys(value);
  for (var i = 0; i < keys.length; i++) {
    var name = String(keys[i]).replace(/\s+/g, ' ').trim();
    var v = String(value[keys[i]] == null ? '' : value[keys[i]]).replace(/\s+/g, ' ').trim();
    if (!name) return { ok: false, status: 400, error: 'A specific needs a name.' };
    if (name.length > 65) return { ok: false, status: 400, error: 'The name "' + name.slice(0, 30) + '..." is ' + name.length + ' characters. eBay allows 65.' };
    var a = asp.filter(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })[0];
    if (a) name = a.name;
    if (v === '') { set[name] = ''; continue; }
    if (PLACEHOLDER_RE.test(v)) return { ok: false, status: 400, error: '"' + v + '" is a placeholder, not a value. Leave ' + name + ' empty if you do not know it.' };
    if (/^does not apply$/i.test(v)) {
      var okDna = a && (a.values.some(function (x) { return /^does not apply$/i.test(x); }) || !a.selectionOnly);
      if (!okDna) return { ok: false, status: 400, error: '"Does Not Apply" is only allowed where eBay accepts it for ' + name + '. Use Check item specifics with eBay first, or leave it empty.' };
      v = 'Does Not Apply';
    }
    var parts = specValueParts(v);
    var longPart = parts.filter(function (x) { return x.length > 65; })[0];
    if (longPart) return { ok: false, status: 400, error: name + ' has a value of ' + longPart.length + ' characters. eBay allows 65 per value. Shorten it, or list several values with commas (each up to 65).' };
    if (a && a.selectionOnly && a.values.length) {
      var bad = parts.filter(function (x) { return !a.values.some(function (av) { return String(av).toLowerCase() === x.toLowerCase(); }); })[0];
      if (bad) return { ok: false, status: 400, error: '"' + bad + '" is not one of eBay\'s choices for ' + name + '. Pick one from the list.' };
      v = parts.map(function (x) { return matchAllowed(x, a.values); }).join(', ');
    } else if (a && a.values.length && parts.length === 1) {
      v = matchAllowed(v, a.values);
    }
    set[name] = v;
  }
  return { ok: true, set: set };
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
// Docks, chargers and power supplies in the lot (not "cable", "kit" or "accessories": those words are in almost every description).
// A mention that is denied ("no charger", "without power supply") does not count.
var KIT_WORDS = /\b(dock(ing)?(\s+station)?s?|chargers?|power\s+suppl(y|ies)|power\s+adapters?|ac\s+adapters?|dc\s+adapters?)\b/ig;
function hasKit(text) {
  var t = String(text || ''), m;
  KIT_WORDS.lastIndex = 0;
  while ((m = KIT_WORDS.exec(t))) {
    var before = t.slice(Math.max(0, m.index - 14), m.index).toLowerCase();
    if (!/\b(no|without|not|missing|lacks?|w\/o)\s+(an?\s+|the\s+|any\s+)?(\w+\s+)?$/.test(before)) return true;
  }
  return false;
}
function kitText(record) {
  var l = (record && record.listing) || {}, m = (record && record.meta) || {};
  return [l.title, l.description_html, l.condition_box, m.notes, m.voice_transcript, l.notes].filter(Boolean).join(' ');
}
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
  // A weight-only guess means little when the lot includes docks, chargers or power supplies: their weight is not the weight of N units.
  if (!raw.blocking && hasKit(kitText(record))) return null;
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
  if ((record.scale_warning || (record.meta && (record.meta.scale_warning || record.meta.weight_guessed))) && !polish.weightFromNotes(record)) {
    add('weight_guess', 'The scale reading may be a guess or wrong. Enter the weight again, or save the actual package weight.', true);
  }
  var photos = cond.listingPhotoCount(record);
  if (photos < 5) add('photos', 'This listing has ' + photos + ' photo' + (photos === 1 ? '' : 's') + '. Add at least 5. The scale photo does not count.', true);
  if (listing.price_is_fallback && !listing.price_needs_kendall) add('price_placeholder', 'The price is a placeholder. Set the real price.', true);
  else if (!(num(listing.suggested_price) > 0)) add('price_zero', 'Set a price greater than 0.', true);

  // lot count
  var flag = countMismatch(record, ctx.sibs || siblingsFor(record, ctx));
  if (flag) {
    // blocks only when your note and the description name two different counts (3192); a weight-only guess just asks
    add('lot_count', flag.text + '. Which is right?', flag.blocking, { kind: 'lot_choices', choices: flag.choices });
  }
  // title and description words that must match the condition
  var cidNow = cond.savedConditionId(record) || num(listing.condition_id) || 0;
  if (cidNow === 7000 && !/\bfor parts\b/i.test(listing.title || '')) add('title_condition', 'Condition is For parts or not working, but the title does not say "For Parts".', false);
  if (cidNow === 1500 && !/\bnew open box\b/i.test(listing.title || '')) add('title_condition', 'Condition is Open box, but the title does not say "New Open Box".', false);
  if (cidNow === 1500 && /\bsealed\b/i.test((listing.title || '') + ' ' + (listing.description_html || '') + ' ' + (listing.condition_box || ''))) add('sealed_open_box', 'Condition is Open box, but the text says "sealed". Remove that word.', false);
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
  // A price Kendall typed is his answer. Until then: a price far below the model's estimate is held, and an item with no comps gets no guess.
  var kendallPriced = !!(listing.price_override && num(listing.price_override.price) > 0);
  if (!kendallPriced && listing.price_hold) add('price_hold', 'Price held: ' + String(listing.price_hold.text || 'the price is far below the model estimate. Kendall to check it.'), true);
  if (!kendallPriced && listing.price_needs_kendall) add('price_kendall', 'Kendall to set price. ' + String(listing.price_needs_kendall.text || 'No sold comps were found, so no price is guessed.'), true);
  polish.accessoryConflicts(record).forEach(function (t) { add('accessory_conflict', t + ' Fix the box or the notes.', false); });
  var accCheck = listing.accessory_check;
  if (accCheck && accCheck.status === 'mismatch' && !accCheck.confirmed && Array.isArray(accCheck.mismatches) && accCheck.mismatches.length) {
    add('accessory_mismatch', 'Accessories do not match the first photo. ' + accCheck.mismatches.join(' ') + ' Fix the boxes, or save them as they are.', false);
  }
  if (listing.is_lot && ls > 1 && num((listing.unit_median_price)) > 0 && num(listing.suggested_price) > 0 && num(listing.suggested_price) <= num(listing.unit_median_price)) {
    add('lot_price', 'The price is at or below one unit (' + money(listing.unit_median_price) + '), but this is a lot of ' + ls + '.', false);
  }

  // text
  if (String(listing.title || '').length > 80) add('title_len', 'The title is ' + String(listing.title).length + ' characters. eBay allows 80. Shorten it.', true);
  if (textHasShippingWords(listing.condition_box)) add('cond_ship_words', 'The condition text mentions a weight, box size or shipping. Take it out.', false);
  if (conditionTextDoubled(listing.condition_box)) add('cond_doubled', 'The condition text repeats itself.', false);
  var lint = lintDescription(listing.description_html, { dropped: listing.dropped_sections });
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
  // eBay refuses a listing that lacks a required specific, and the publish gate stops with "Missing required specifics". Say so on the card now, in plain words.
  if (!record.ebay_item_id && sr.missingRequired.length) reasons.unshift({ code: 'spec_required_missing', blocking: false, button: null, text: 'eBay requires ' + sr.missingRequired.join(', ') + ' for this category and it is empty, so this cannot be listed yet. Fill it in, or enter Does Not Apply where eBay accepts it. It is never filled in for you.'}); // first, so the card's first three lines always show it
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
var PRICE_CODES = ['price_estimate', 'audit', 'sold_check', 'lot_price', 'price_hold', 'price_kendall'];
function nonPriceReasons(reasons) { return reasons.filter(function (r) { return PRICE_CODES.indexOf(r.code) < 0; }); }
function blockingReasons(reasons) { return (reasons || []).filter(function (r) { return r.blocking; }); }
// Reasons nobody can wave through: a rule's pending text change has to be answered first.
var MUST_RESOLVE = ['pending_change'];
function mustResolve(reasons) { return (reasons || []).filter(function (r) { return MUST_RESOLVE.indexOf(r.code) >= 0; }); }
function effectiveStatus(record, reasons) {
  if (record.ebay_item_id) return STATUS.LISTED;
  var st = record.l2 && record.l2.stage;
  // Kendall approved it and nothing blocks listing: the amber warnings he saw are accepted, so the card is Ready.
  if (st === STAGES.APPROVED && !blockingReasons(reasons).length && !mustResolve(reasons).length) return STATUS.READY;
  if (nonPriceReasons(reasons).length) return STATUS.ATTENTION;
  if (st === STAGES.RFK) return STATUS.RFK;
  if (st === STAGES.APPROVED) return STATUS.READY;
  return reasons.length ? STATUS.ATTENTION : STATUS.READY;
}
var STATUS_LABEL = {
  needs_attention: 'Needs attention', ready_for_kendall: 'Ready for Kendall', ready: 'Ready', listed: 'Listed'
};

// ───────────────────────── the review record (spec 4.13) ─────────────────────────

/** The test level shown beside the condition buttons: stored key (or '' for an old record), its label, the one-line hint, and the unusual-pair check. */
function testLevelInfo(record, condId) {
  var stored = testLevel.hasStoredLevel(record);
  var key = testLevel.levelOf(record);
  var mm = stored ? testLevel.mismatchOf(condId, key) : null;
  var m = (record && record.meta) || {};
  return {
    key: stored ? key : '', label: stored ? testLevel.LEVEL_LABELS[key] : '', stored: stored,
    old_equivalent: stored ? '' : testLevel.LEVEL_LABELS[key],
    hint: testLevel.hintLine(cond.recordHintText(record)),
    mismatch: mm ? { code: mm.code, cond: mm.cond, suggest_as_is: !!mm.suggestAsIs, why: testLevel.whyPrompt(condId), has_reason: !!(m.mismatch_reason || testLevel.flawFromNotes(cond.sellerNotesBlob(record))) } : null,
    levels: testLevel.LEVELS.map(function (k) { return { key: k, label: testLevel.LEVEL_LABELS[k] }; })
  };
}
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
/** For a listed item: what eBay has vs the app, and how we know. Null for items that are not listed. */
function liveSummary(record, ctx) {
  if (!record.ebay_item_id) return null;
  var lc2 = liveChanges(record, ctx);
  var snap = record.l2 && record.l2.ebay_snapshot;
  return { baseline: lc2.baseline, baseline_at: lc2.baseline_at, snapshot_at: snap ? snap.at : null,
    compared: !!lc2.baseline, compared_text: lc2.baseline ? '' : 'Not compared with eBay yet',
    baseline_text: lc2.baseline === 'sent' ? 'Compared with the copy of what the app sent' : lc2.baseline === 'snapshot' ? 'Compared with eBay as read at the time shown' : '',
    changes: lc2.changes, differs: lc2.changes.length > 0, lines: updateLines(record, lc2.changes),
    flag: lc2.changes.length ? 'Changed in app, not on eBay yet: ' + lc2.changes.map(function (c) { return c.label.toLowerCase().replace(/^item /, ''); }).join(', ') : '' };
}
/** Problems on a LISTED item, for the "Live issues" chip. The page shows these as they are. */
function liveIssues(record, reasons, sr, ctx) {
  if (!record.ebay_item_id) return [];
  var out = [];
  function add(code, text) { if (!out.some(function (o) { return o.code === code; })) out.push({ code: code, text: text }); }
  reasons.forEach(function (r) { if (r.code === 'lot_title' || r.code === 'lot_count') add(r.code, r.text); });
  if (sr.missingRequired.length) add('spec_required_missing', 'Required specifics missing: ' + sr.missingRequired.join(', ') + '.');
  reasons.forEach(function (r) { if (r.code === 'spec_long') add('spec_long', r.text); });
  var lcs = liveChanges(record, ctx);
  if (lcs.changes.length) {
    add('changed_in_app', 'Changed in app, not on eBay yet: ' + lcs.changes.map(function (c) { return c.label.toLowerCase().replace(/^item /, ''); }).join(', ') + '.');
    var pc = lcs.changes.filter(function (c) { return c.field === 'price'; })[0];
    if (pc) add('price_differs', 'Price differs from eBay: ' + pc.old + ' on eBay, ' + pc.new + ' in the app.');
  }
  var pcount = cond.listingPhotoCount(record);
  if (pcount < 5) add('photos_few', 'Only ' + pcount + ' photo' + (pcount === 1 ? '' : 's') + '. eBay listings need at least 5.');
  var le = ctx && ctx.lastErrors && ctx.lastErrors[String(record.sku)];
  if (le) add('send_error', 'eBay refused the last change: ' + String(le.message).slice(0, 160));
  return out;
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
    test_level: testLevelInfo(record, condId),
    description_html: listing.description_html || '',
    included: inc.included, not_included: inc.notIncluded,
    specifics: sr.items, specifics_missing: sr.missing, specifics_missing_required: sr.missingRequired,
    specifics_checked: sr.checked, specifics_aspects: sr.aspects.map(function (a) { return { name: a.name, required: a.required, recommended: a.recommended, allowed_values: a.values.length }; }),
    last_send_error: (ctx.lastErrors && ctx.lastErrors[String(record.sku)]) || null,
    specifics_rows: specificsRows(record), lot_size_specific: lotSizeSpecific(record),
    live: liveSummary(record, ctx), live_issues: liveIssues(record, reasons, sr, ctx),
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
    accessories: (function () {
      if (!polish.accessoriesApply(record)) return { applies: false };
      var st = polish.accessoryState(record) || {};
      var chk = listing.accessory_check || null;
      return { applies: true, confirmed: !!st.confirmed, power: st.power, cables: st.cables, other: st.other || '', from: st.from || {},
        check: chk ? { status: chk.status, mismatches: chk.mismatches || [], confirmed: !!chk.confirmed } : null };
    })(),
    price_flag: listing.price_override && num(listing.price_override.price) > 0 ? null : (listing.price_hold ? { code: 'price_hold', text: listing.price_hold.text } : (listing.price_needs_kendall ? { code: 'price_kendall', text: listing.price_needs_kendall.text } : null)),
    status: status, status_label: STATUS_LABEL[status], stage: l2.stage || null,
    can_send_for_approval: !record.ebay_item_id && nonPriceReasons(reasons).length === 0 && l2.stage !== STAGES.RFK,
    can_approve: status === STATUS.ATTENTION && !record.ebay_item_id && l2.stage !== STAGES.APPROVED && blockingReasons(reasons).length === 0 && mustResolve(reasons).length === 0,
    can_regenerate: !record.ebay_item_id,
    attention: reasons,
    approval: { stage: l2.stage || null, sent_by: l2.sent_by || null, sent_at: l2.sent_at || null, approved_by: l2.approved_by || null, approved_at: l2.approved_at || null,
      sent_back: l2.sent_back || null },
    listed: record.ebay_item_id ? { item_id: record.ebay_item_id, url: 'https://www.ebay.com/itm/' + record.ebay_item_id, status: record.ebay_offer_status || 'ACTIVE' } : null,
    scheduled_for: record.ebay_item_id && record.ebay_offer_status === 'SCHEDULED' && record.ebay_scheduled_time ? record.ebay_scheduled_time : null,
    sent_to_ebay: l2.sent ? { at: l2.sent.at, payload: l2.sent.payload } : null,
    price_changed_since_sent: !!(record.ebay_item_id && l2.sent && l2.sent.payload && round2(l2.sent.payload.price) !== round2(num(listing.suggested_price))),
    edit_history: (Array.isArray(listing.edit_history) ? listing.edit_history : []).slice(-30).concat(Array.isArray(l2.history) ? l2.history : []),
    description_problems: lintDescription(listing.description_html, { dropped: listing.dropped_sections }),
    pricing: listing.pricing_engine ? { source: listing.pricing_engine.source, source_label: listing.pricing_engine.source_label, confidence: listing.pricing_engine.confidence,
      comp_summary: listing.pricing_engine.comp_summary, own: listing.pricing_engine.own || null, active: listing.pricing_engine.active || null,
      product_research_url: listing.pricing_engine.product_research_url || '', at: listing.pricing_engine.at || '', errors: listing.pricing_engine.errors || [],
      external_sold_test: listing.pricing_engine.external_sold_test || null } : null,
    price_basis: listing.price_basis || '', price_note: listing.price_note || '', comps: { sold: listing.sold_comps || [], asking: listing.new_comps || [] },
    category_id: listing.category_id || null, grade: listing.grade || '', shelf: listing.custom_sku || '',
    protected: !!(ctx.isProtected && ctx.isProtected(record.sku)),
    category: { id: String(record.ebay_category_id || listing.category_id || ''), name: record.ebay_category_name || (record.meta && record.meta.category_name) || '', source: (l2.category && l2.category.source) || '', can_change: !record.ebay_item_id }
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

// ───────────────────────── live listings: what eBay has vs what the app has ─────────────────────────
//
// The rule of this page: nothing changes a live eBay listing without a confirmation that names the SKU, the field and the old
// and new values. An edit on a listed item only changes the app's record. What differs from eBay is worked out here, from one
// of two sources: the copy of what /listings2 sent (l2.sent.payload) or a read-only snapshot from eBay (l2.ebay_snapshot,
// "Compare with eBay"). Whichever is newer is the baseline. With neither, nothing is claimed about eBay.

function hashText(t) { return crypto.createHash('sha1').update(String(t == null ? '' : t).replace(/\s+/g, ' ').trim()).digest('hex'); }
function shortText(t) {
  t = String(t == null ? '' : t).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 80) + '... (' + t.length + ' characters)' : t;
}
function lc(o) { var out = {}; Object.keys(o || {}).forEach(function (k) { out[k.toLowerCase()] = { name: k, value: String(o[k] == null ? '' : o[k]).replace(/\s+/g, ' ').trim() }; }); return out; }
function baselineOf(record) {
  var l2 = record.l2 || {};
  var sent = l2.sent && l2.sent.payload ? { kind: 'sent', at: l2.sent.at, p: l2.sent.payment_profile_id && !l2.sent.payload.payment_profile_id ? Object.assign({}, l2.sent.payload, { payment_profile_id: l2.sent.payment_profile_id }) : l2.sent.payload } : null;
  var snap = l2.ebay_snapshot ? { kind: 'snapshot', at: l2.ebay_snapshot.at, p: l2.ebay_snapshot } : null;
  if (sent && snap) return Date.parse(snap.at) >= Date.parse(sent.at) ? snap : sent;
  return sent || snap || null;
}
function moneyOrNone(n) { return n == null ? '(none)' : money(n); }
/** What differs between the baseline and the current package, one entry per field, with plain words for each. */
function liveChanges(record, ctx) {
  var base = baselineOf(record);
  if (!base) return { baseline: null, baseline_at: null, changes: [] };
  var b = base.p, cur = buildPayload(record, ctx || {});
  var ch = [];
  function add(field, label, oldV, newV, lines) { ch.push({ field: field, label: label, old: oldV, new: newV, lines: lines || [label + ' ' + oldV + ' -> ' + newV] }); }
  if (b.title !== undefined && b.title !== cur.title) add('title', 'Title', shortText(b.title), shortText(cur.title));
  if (b.price !== undefined && round2(b.price) !== round2(cur.price)) add('price', 'Price', money(b.price), money(cur.price));
  var bo = b.best_offer;
  if (bo && bo.auto_accept_price !== undefined) {
    var oldA = bo.auto_accept_price == null ? null : round2(bo.auto_accept_price), newA = cur.best_offer.auto_accept_price == null ? null : round2(cur.best_offer.auto_accept_price);
    if (oldA !== newA) add('accept', 'Auto-accept', moneyOrNone(oldA), moneyOrNone(newA));
  }
  if (b.quantity !== undefined && b.quantity != null && Number(b.quantity) !== Number(cur.quantity)) add('quantity', 'Quantity', String(b.quantity), String(cur.quantity));
  if (b.condition_id !== undefined && b.condition_id != null && Number(b.condition_id) !== Number(cur.condition_id)) add('condition', 'Condition', conditionLabel(b.condition_id), conditionLabel(cur.condition_id));
  if (b.condition_text !== undefined && String(b.condition_text).trim() !== String(cur.condition_text).trim()) add('condition_text', 'Condition text', shortText(b.condition_text), shortText(cur.condition_text));
  var bHash = b.description_hash || (b.description_html !== undefined ? hashText(b.description_html) : null);
  if (bHash && bHash !== hashText(cur.description_html)) add('description', 'Description', b.description_html !== undefined ? shortText(b.description_html) : '(as on eBay)', shortText(cur.description_html));
  if (b.specifics !== undefined) {
    var o = lc(b.specifics), n = lc(cur.specifics), lines = [];
    Object.keys(n).forEach(function (k) { if (!o[k]) lines.push(n[k].name + ' ' + (k === 'lot size' ? '1' : '(none)') + ' -> ' + n[k].value); else if (o[k].value.toLowerCase() !== n[k].value.toLowerCase()) lines.push(n[k].name + ' ' + o[k].value + ' -> ' + n[k].value); });
    Object.keys(o).forEach(function (k) { if (!n[k]) lines.push(o[k].name + ' ' + o[k].value + ' -> (removed)'); });
    if (lines.length) add('specifics', 'Item specifics (' + lines.length + ')', lines.length + ' differ', lines.length + ' differ', lines);
  }
  if (Array.isArray(b.photos)) {
    if (JSON.stringify(b.photos) !== JSON.stringify(cur.photos)) {
      var sameSet = b.photos.length === cur.photos.length && b.photos.every(function (x) { return cur.photos.indexOf(x) >= 0; });
      add('photos', 'Photos', b.photos.length + ' photos', cur.photos.length + ' photos', [sameSet ? 'Photos: same ' + cur.photos.length + ', new order (main photo ' + (cur.photos[0] || '-') + ')' : 'Photos ' + b.photos.length + ' -> ' + cur.photos.length]);
    }
  } else if (b.photos_count != null && Number(b.photos_count) !== cur.photos.length) add('photos', 'Photos', b.photos_count + ' photos', cur.photos.length + ' photos');
  var bp = b.package, cp = cur.package;
  if (bp && cp) {
    var wOld = lbOz(bp.packed_oz != null ? bp.packed_oz : (num(bp.weight_lbs) * 16 + num(bp.weight_oz)));
    var oldW = wOld.lbs + ' lb ' + wOld.oz + ' oz', newW = cp.weight_lbs + ' lb ' + cp.weight_oz + ' oz';
    var oldBox = bp.length ? bp.length + ' x ' + bp.width + ' x ' + bp.height : '(none)', newBox = cp.length ? cp.length + ' x ' + cp.width + ' x ' + cp.height : '(none)';
    var pl = [];
    if (oldW !== newW) pl.push('Packed weight ' + oldW + ' -> ' + newW);
    if (oldBox !== newBox) pl.push('Box ' + oldBox + ' -> ' + newBox);
    if (pl.length) add('package', 'Weight and box', oldW + ', ' + oldBox, newW + ', ' + newBox, pl);
  }
  if (b.shipping_policy_id && cur.shipping_policy_id && String(b.shipping_policy_id) !== String(cur.shipping_policy_id)) add('shipping', 'Shipping policy', b.shipping_policy_name || b.shipping_policy_id, cur.shipping_policy_name || cur.shipping_policy_id);
  // A shipping change is sent with the return and payment profiles too (eBay replaces the whole block). If what the revise
  // would send differs from what the listing has on eBay now, that is its own line, so the Yes covers it.
  if (ch.some(function (c) { return c.field === 'shipping'; })) {
    if (b.return_profile_id && cur.return_profile_id && String(b.return_profile_id) !== String(cur.return_profile_id)) add('return_policy', 'Return policy', returnLabel(b.return_profile_id), returnLabel(cur.return_profile_id));
    var payNow = ctx && ctx.paymentPolicyId;
    if (b.payment_profile_id && payNow && String(b.payment_profile_id) !== String(payNow)) add('payment_policy', 'Payment policy', String(b.payment_profile_id), String(payNow));
  }
  return { baseline: base.kind, baseline_at: base.at, changes: ch };
}
function returnLabel(id) { id = String(id); return id === cond.RETURN_PROFILE_NO_RETURNS ? 'No returns (As Is)' : id === cond.RETURN_PROFILE_30_DAY ? 'Free 30 day returns' : id; }
/** The return profile the listing has on eBay must be known before a shipping revise (it is sent with it). */
function profilesUnknown(base) {
  if (!base || !base.p || !base.p.return_profile_id) return 'return';
  if (!base.p.payment_profile_id) return 'payment';
  return null;
}
/**
 * After Update on eBay: the new baseline is the OLD baseline with only the fields that revise actually sent replaced by their
 * sent values. Everything else keeps what we knew about eBay, so a real difference in an unsent field is never hidden.
 * `sentView` is the payload as sent (Best Offer left off when eBay refused it).
 */
function applySentFields(base, sentView, fields) {
  var b = JSON.parse(JSON.stringify(base.p)), c = JSON.parse(JSON.stringify(sentView));
  var snap = base.kind === 'snapshot';
  var has = function (f) { return fields.indexOf(f) >= 0; };
  if (has('title')) b.title = c.title;
  if (has('price')) b.price = c.price;
  if (has('accept')) b.best_offer = c.best_offer;
  if (has('quantity')) b.quantity = c.quantity;
  if (has('condition')) b.condition_id = c.condition_id;
  if (has('condition') || has('condition_text')) b.condition_text = c.condition_text;
  if (has('description')) { if (snap) { b.description_hash = hashText(c.description_html); } else { b.description_html = c.description_html; delete b.description_hash; } }
  if (has('specifics')) b.specifics = c.specifics;
  if (has('photos')) { if (snap) b.photos_count = (c.photos || []).length; else b.photos = c.photos; }
  if (has('package')) { b.package = c.package ? Object.assign({}, c.package, { packed_oz: num(c.package.weight_lbs) * 16 + num(c.package.weight_oz) }) : c.package; }
  if (has('shipping')) { b.shipping_policy_id = c.shipping_policy_id; b.shipping_policy_name = c.shipping_policy_name; b.return_profile_id = c.return_profile_id; if (c.payment_profile_id) b.payment_profile_id = c.payment_profile_id; }
  return b;
}
/** The confirmation lines, worded exactly as the sheet shows them. */
function updateLines(record, changes) {
  var out = [];
  changes.forEach(function (c) { c.lines.forEach(function (l) { out.push('This will change the live eBay listing for SKU ' + record.sku + ': ' + l); }); });
  return out;
}
/**
 * ONE ReviseFixedPriceItem body for exactly the changed fields (field keys from liveChanges). Nothing else is in it.
 * Never an auto-decline. Specifics are sent as the whole list, because eBay replaces the list. Photos need pictureUrls.
 */
/** A plain refusal (or null) for a revise that cannot be built safely. A shipping change needs shipping, return and payment ids. */
function reviseRefusal(fields, p, opts) {
  opts = opts || {};
  if (fields.indexOf('shipping') < 0) return null;
  if (!p.shipping_policy_id) return 'Not sent. This listing has no shipping policy id, and a shipping change needs it.';
  if (!p.return_profile_id) return 'Not sent. This listing has no return policy id, and changing shipping without it could remove the return policy on eBay.';
  if (!opts.paymentPolicyId) return 'Not sent. The payment policy id is not known, and changing shipping without it could remove the payment policy on eBay.';
  return null;
}
function reviseItemXml(itemId, fields, p, opts) {
  opts = opts || {};
  var has = function (f) { return fields.indexOf(f) >= 0; };
  var x = '';
  if (has('title')) x += '<Title>' + xmlEsc(p.title) + '</Title>';
  if (has('description')) x += '<Description><![CDATA[' + String(p.description_html).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]></Description>';
  if (has('price')) x += '<StartPrice currencyID="USD">' + moneyText2(p.price) + '</StartPrice>';
  if (has('accept') || has('price')) {
    x += '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>';
    if (has('accept') && p.best_offer && num(p.best_offer.auto_accept_price) > 0 && !opts.leaveOfferOff) x += '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + moneyText2(p.best_offer.auto_accept_price) + '</BestOfferAutoAcceptPrice></ListingDetails>';
  }
  if (has('condition')) x += '<ConditionID>' + p.condition_id + '</ConditionID>';
  if (has('condition') || has('condition_text')) x += '<ConditionDescription>' + xmlEsc(p.condition_text) + '</ConditionDescription>';
  if (has('quantity')) x += '<Quantity>' + p.quantity + '</Quantity>';
  if (has('specifics')) {
    x += '<ItemSpecifics>' + Object.keys(p.specifics || {}).map(function (k) {
      return '<NameValueList><Name>' + xmlEsc(k) + '</Name>' + specValueParts(p.specifics[k]).map(function (v) { return '<Value>' + xmlEsc(v) + '</Value>'; }).join('') + '</NameValueList>';
    }).join('') + '</ItemSpecifics>';
  }
  if (has('photos') && opts.pictureUrls && opts.pictureUrls.length) x += '<PictureDetails>' + opts.pictureUrls.map(function (u) { return '<PictureURL>' + xmlEsc(u) + '</PictureURL>'; }).join('') + '</PictureDetails>';
  if (has('package') && p.package) {
    var pk = p.package;
    x += '<ShippingPackageDetails><WeightMajor unit="lbs">' + pk.weight_lbs + '</WeightMajor><WeightMinor unit="oz">' + pk.weight_oz + '</WeightMinor>'
      + (pk.length && pk.width && pk.height ? '<PackageDepth unit="inches">' + pk.height + '</PackageDepth><PackageLength unit="inches">' + pk.length + '</PackageLength><PackageWidth unit="inches">' + pk.width + '</PackageWidth>' : '')
      + '<ShippingIrregular>false</ShippingIrregular></ShippingPackageDetails>';
  }
  if (has('shipping')) {
    var refuse = reviseRefusal(fields, p, opts);
    if (refuse) throw new Error(refuse);
    // eBay replaces the whole SellerProfiles block, so all three go together (same as AddItem and the package revise).
    x += '<SellerProfiles><SellerShippingProfile><ShippingProfileID>' + xmlEsc(p.shipping_policy_id) + '</ShippingProfileID></SellerShippingProfile>'
      + '<SellerReturnProfile><ReturnProfileID>' + xmlEsc(p.return_profile_id) + '</ReturnProfileID></SellerReturnProfile>'
      + '<SellerPaymentProfile><PaymentProfileID>' + xmlEsc(opts.paymentPolicyId) + '</PaymentProfileID></SellerPaymentProfile></SellerProfiles>';
  }
  return '<?xml version="1.0" encoding="utf-8"?><ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item><ItemID>' + xmlEsc(itemId) + '</ItemID>' + x + '</Item></ReviseFixedPriceItemRequest>';
}
/** A read-only snapshot from a GetItem answer, in the same shape as a sent payload where eBay lets us see it. */
function snapshotFromGetItemXml(xml) {
  xml = String(xml || '');
  var tag = function (src, t) { var m = src.match(new RegExp('<' + t + '(?: [^>]*)?>([\\s\\S]*?)</' + t + '>')); return m ? m[1] : null; };
  var un = function (t) { return String(t == null ? '' : t).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'); };
  var item = tag(xml, 'Item') || xml;
  var snap = { at: new Date().toISOString(), source: 'GetItem' };
  var t = tag(item, 'Title'); if (t != null) snap.title = un(t);
  var sp = tag(tag(item, 'SellingStatus') || '', 'CurrentPrice') || tag(item, 'StartPrice'); if (sp != null) snap.price = round2(num(sp));
  var q = tag(item, 'Quantity'); if (q != null) snap.quantity = parseInt(q, 10);
  var cid = tag(item, 'ConditionID'); if (cid != null) snap.condition_id = parseInt(cid, 10);
  var cd = tag(item, 'ConditionDescription'); snap.condition_text = cd == null ? '' : un(cd);
  var d = tag(item, 'Description'); if (d != null) snap.description_hash = hashText(un(d));
  var specs = {};
  (item.match(/<NameValueList>[\s\S]*?<\/NameValueList>/g) || []).forEach(function (nv) {
    var name = tag(nv, 'Name'); var vals = (nv.match(/<Value>([\s\S]*?)<\/Value>/g) || []).map(function (v) { return un(v.replace(/<\/?Value>/g, '')); });
    if (name) specs[un(name)] = vals.join(', ');
  });
  snap.specifics = specs;
  snap.photos_count = (item.match(/<PictureURL>/g) || []).length;
  var pk = tag(item, 'ShippingPackageDetails');
  if (pk) {
    var wm = num(tag(pk, 'WeightMajor')), wn = num(tag(pk, 'WeightMinor'));
    snap.package = { weight_lbs: wm, weight_oz: wn, packed_oz: wm * 16 + wn, length: num(tag(pk, 'PackageLength')) || null, width: num(tag(pk, 'PackageWidth')) || null, height: num(tag(pk, 'PackageDepth')) || null };
  }
  var prof = tag(item, 'SellerShippingProfile'); var pid = prof ? tag(prof, 'ShippingProfileID') : null;
  if (pid) { snap.shipping_policy_id = pid; snap.shipping_policy_name = pid === POLICY.GA.id ? POLICY.GA.name : pid === POLICY.FEDEX.id ? POLICY.FEDEX.name : pid === POLICY.HEAVY.id ? POLICY.HEAVY.name : pid; }
  var rprof = tag(item, 'SellerReturnProfile'); var rid = rprof ? tag(rprof, 'ReturnProfileID') : null; if (rid) snap.return_profile_id = rid;
  var pprof = tag(item, 'SellerPaymentProfile'); var payid = pprof ? tag(pprof, 'PaymentProfileID') : null; if (payid) snap.payment_profile_id = payid;
  var acc = tag(item, 'BestOfferAutoAcceptPrice');
  snap.best_offer = { enabled: tag(item, 'BestOfferEnabled') === 'true', auto_accept_price: acc != null ? round2(num(acc)) : null };
  return snap;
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
/** Write a file atomically: a temp file in the same folder, then a rename, so a crash never leaves half a file. */
function writeFileAtomic(file, text) {
  var tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
/**
 * Two switches, both Kendall-only. Reese listing his own Ready items is OFF by default. Live sending to eBay is ON by default
 * and stays on until Kendall turns it off (a saved "off" stays off). There is no timer.
 */
function readL2Settings(dataDir, now) {
  var s = {};
  try { s = JSON.parse(fs.readFileSync(l2SettingsPath(dataDir), 'utf8')); } catch (e) { s = {}; }
  var live = s.live_send !== false;
  return { reese_can_list: s.reese_can_list === true, live_send: live, live_send_on_at: live && s.live_send_on_at ? s.live_send_on_at : null, live_send_expires_at: null };
}
function writeL2Settings(dataDir, s, now) {
  now = now || Date.now();
  var clean = { reese_can_list: s.reese_can_list === true, live_send: s.live_send !== false, live_send_on_at: s.live_send !== false ? (s.live_send_on_at || new Date(now).toISOString()) : null };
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

// ───────────────────────── tidy existing drafts ─────────────────────────

/** Fields a person changed by hand (edit history): the tidy never rewrites those. */
function editedByPerson(record, field) {
  return ((record.listing && record.listing.edit_history) || []).some(function (h) { return h && h.field === field && h.by && h.by !== 'System'; });
}
/**
 * The writer cleanup for a draft that already exists: title slashes and order, empty headings, a plain overview, accessory wording, and the price flags
 * (held price, Kendall to set price) read from what is already saved (no lookup, no AI, no price change). Never a listed item, never a protected SKU,
 * never a card that is already sent for approval or approved, never a title or description a person edited, never a price Kendall typed.
 * Returns the list of what changed ([] = nothing to do), or null when the draft is not eligible.
 */
function flagKey(f) { return f ? String(f.text || '') : ''; }
function tidyDraft(record, ctx) {
  record = record || {};
  var listing = record.listing;
  if (!listing || record.ebay_item_id) return null;
  if (ctx && typeof ctx.isProtected === 'function' && ctx.isProtected(record.sku)) return null;
  var st = record.l2 && record.l2.stage;
  if (st === STAGES.RFK || st === STAGES.APPROVED) return null;
  if (listing.price_override && num(listing.price_override.price) > 0) return null;        // a price Kendall typed: the draft is his
  var changes = [];
  var before = { title: listing.title, desc: listing.description_html, hold: flagKey(listing.price_hold), kendall: flagKey(listing.price_needs_kendall) };
  var textRec = { sku: record.sku, meta: record.meta, listing: JSON.parse(JSON.stringify({ title: listing.title, description_html: listing.description_html, item_specifics: listing.item_specifics, is_lot: listing.is_lot, lot_quantity: listing.lot_quantity, condition_box: listing.condition_box, condition_id: listing.condition_id, custom_sku: listing.custom_sku })),
    ebay_category_name: record.ebay_category_name, visionData: record.visionData };
  textRec.listing.description_html = editedByPerson(record, 'description_html') ? '' : listing.description_html;
  if (textRec.listing.description_html || !editedByPerson(record, 'title')) {
    var titleOk = !editedByPerson(record, 'title');
    polish.polishRecord(textRec);
    if (titleOk && textRec.listing.title !== listing.title) { listing.title = textRec.listing.title; changes.push('title'); }
    if (textRec.listing.description_html && textRec.listing.description_html !== listing.description_html) { listing.description_html = textRec.listing.description_html; changes.push('description'); }
    if (textRec.listing.dropped_sections) listing.dropped_sections = textRec.listing.dropped_sections; else delete listing.dropped_sections;
    // the item's own SKU (the sticker number) is never its Model or MPN
    if (listing.item_specifics) {
      var skuGone = polish.dropSkuIdentifiers(listing.item_specifics, record.sku, listing.custom_sku);
      if (skuGone.length) changes.push('item specifics');
    }
  }
  // The stored first-photo check is what the card shows. An unconfirmed check with a stored photo reading is recomputed with today's rules, so a
  // mismatch that no longer holds (cable attached or listed) goes away and a real one stays. Confirmed checks and the accessory answers are never touched.
  var chk = listing.accessory_check;
  if (chk && !chk.confirmed && chk.status !== 'confirmed' && chk.seen && typeof chk.seen === 'object' && polish.accessoriesApply(record)) {
    var cmp = polish.compareAccessories(record, chk.seen);
    if (cmp.status !== 'unchecked' && (cmp.status !== chk.status || JSON.stringify(cmp.mismatches) !== JSON.stringify(chk.mismatches || []))) {
      chk.status = cmp.status; chk.mismatches = cmp.mismatches;
      changes.push('accessory check');
    }
  }
  var kendallPriced = listing.price_override && num(listing.price_override.price) > 0;
  var basis = String(listing.price_basis || '');
  if (!kendallPriced && (listing.no_sold_data === true || basis === 'no_solds' || basis === 'sold_median' || basis === 'lot_comps' || basis === 'unit_x_lot' || basis === 'unit_x_lot_scaled')) {
    var cid = cond.savedConditionId(record) || num(listing.condition_id) || 0;
    pricingRules.setPriceFlags(record, { no_sold_data: listing.no_sold_data === true || basis === 'no_solds', suggested_price: num(listing.suggested_price), price_basis: basis, model_estimate: num(listing.model_estimate) },
      { parts: cid === 7000 || !!listing.parts_repair, isLot: !!(listing.is_lot && num(listing.lot_quantity) > 1), priorEstimate: 0 });
    if (flagKey(listing.price_hold) !== before.hold) changes.push('price hold');
    if (flagKey(listing.price_needs_kendall) !== before.kendall) changes.push('price for Kendall');
  }
  if (changes.length) logEdit(record, 'tidy', changes.join(', '), '(tidied)', 'system');
  return changes;
}

// ───────────────────────── edits (who may change what) ─────────────────────────

/** Takes out the "<label>: not included" / ticked-accessory lines the accessory boxes wrote, so a changed answer replaces them. */
function stripAccessoryLines(html, prior) {
  var h = String(html == null ? '' : html);
  (prior || []).forEach(function (line) { h = h.replace(new RegExp('<li>\\s*' + String(line).replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&').replace(/&/g, '(?:&|&amp;)') + '\\s*</li>', 'gi'), ''); });
  polish.ACC_KEYS.forEach(function (a) {
    h = h.replace(new RegExp('<li>\\s*' + a.label.replace(/[\/]/g, '\\/') + '(?:: not included)?\\s*</li>', 'gi'), '');
  });
  return h;
}

// A typed description is saved as typed, except that <script>, <iframe>, <object> and <embed> tags and on...= event
// attributes are taken out. Normal description markup (<h3>, <p>, <ul>, <li>, <b>, <br> ...) is left exactly as it is.
function cleanDescriptionHtml(html) {
  var h = String(html == null ? '' : html), prev;
  do {
    prev = h;
    h = h.replace(/<(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<\/?(script|iframe|object|embed)\b[^>]*>/gi, '')
      .replace(/(<[a-z][^>]*?)\s+on[a-z0-9_:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '$1');
  } while (h !== prev);
  return h;
}
// Empty means nothing a buyer would see: no words once the tags are gone, and no picture.
function descriptionHasContent(html) {
  var h = String(html == null ? '' : html);
  if (/<img\b/i.test(h)) return true;
  return h.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').trim() !== '';
}

var STAFF_FIELDS = ['title', 'condition_box', 'condition_id', 'test_level', 'test_reason', 'description_html', 'lot_size', 'quantity', 'scale_weight', 'box', 'photo_order', 'photo_delete', 'included', 'not_included', 'specifics', 'accessories'];
var ADMIN_ONLY_FIELDS = ['price', 'accept_pct', 'actual_package', 'clear_box', 'clear_actual_package'];

function who(role) { return role === 'admin' ? 'Kendall' : role === 'system' ? 'System' : 'Reese'; }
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
      var dh = cleanDescriptionHtml(value);
      if (!descriptionHasContent(dh)) return { ok: false, status: 400, error: 'The description cannot be empty.' };
      from = listing.description_html; listing.description_html = dh; logEdit(record, 'description_html', from, '(updated)', role); break;
    }
    case 'condition_id': {
      var cid = cond.kendallConditionId(value);
      if (!cid || !CONDITIONS.some(function (c) { return c.id === cid; })) return { ok: false, status: 400, error: 'Pick one of: New, New other / Open box, Used, For parts or not working.' };
      from = listing.condition_id;
      listing.condition_id = cid; record.condition_id = cid; record.meta.condition_id = cid;
      record.condition_override = { id: cid, by: who(role).toLowerCase() };
      record.meta.condition_source = 'override';
      logEdit(record, 'condition_id', from, cid, role);
      // the title follows the condition words: 7000 says For Parts, 1500 says New Open Box (word-boundary trim to 80)
      if ((cid === 7000 || cid === 1500) && listing.title) {
        var retitled = cond.titleForCondition(listing.title, cid, 80);
        if (retitled !== listing.title) { var oldT = listing.title; listing.title = retitled; logEdit(record, 'title', oldT, retitled, role); }
      }
      break;
    }
    case 'test_level': {
      var lv = testLevel.normalizeLevel(value);
      if (!lv) return { ok: false, status: 400, error: 'Pick a test level: Not tested, Power only, Main function works, No power, or Non-electrical.' };
      from = testLevel.levelOf(record);
      record.meta.test_level = lv;
      record.meta.powerTest = testLevel.legacyPowerTest(lv) || 'N/A'; // Non-electrical is never stored as Pass or Fail
      record.meta.parts_spoken = !!(lv === 'no_power' || String(record.meta.grade || '').toUpperCase() === 'D');
      delete record.meta.mismatch_reason;
      logEdit(record, 'test_level', testLevel.LEVEL_LABELS[from] || from, testLevel.LEVEL_LABELS[lv], role);
      break;
    }
    case 'test_reason': {
      var why = String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 300);
      if (why.length < 3) return { ok: false, status: 400, error: 'Type a short reason.' };
      record.meta.mismatch_reason = why;
      // the answer goes into the notes, like anything else Reese says
      if (String(record.meta.notes || '').indexOf(why) < 0) record.meta.notes = [record.meta.notes, why].filter(Boolean).join('. ');
      logEdit(record, 'test_reason', '', why, role);
      break;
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
    case 'accessories': {
      // Included accessories: the two boxes (true = included) and the free text. Saved answers become the confirmed answers; the first-photo
      // mismatch is answered by whoever saved them, and the wording lines in What's Included follow the boxes.
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, status: 400, error: 'Send the accessory boxes as power, cables and other.' };
      if (!polish.accessoriesApply(record)) return { ok: false, status: 400, error: 'Accessory boxes are only for docks, scanners, speakers, laptops, printers and similar items.' };
      var oldAcc = record.meta.accessories || null;
      var other = String(value.other == null ? '' : value.other).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (other.length > 120) return { ok: false, status: 400, error: 'Other accessories is ' + other.length + ' characters. Keep it to 120.' };
      var nextAcc = { confirmed: true, power: value.power === true || value.power === 'true', cables: value.cables === true || value.cables === 'true', other: other, by: who(role), at: new Date().toISOString() };
      record.meta.accessories = nextAcc;
      // lines this feature added before are taken out so the new answer is the only one in What's Included
      listing.description_html = stripAccessoryLines(listing.description_html, listing.accessory_lines);
      var addedLines = polish.applyAccessoryWording(record);
      listing.accessory_check = { status: 'confirmed', confirmed: true, mismatches: [], by: who(role), at: nextAcc.at };
      logEdit(record, 'accessories', oldAcc ? JSON.stringify({ power: !!oldAcc.power, cables: !!oldAcc.cables, other: oldAcc.other || '' }) : '', JSON.stringify({ power: nextAcc.power, cables: nextAcc.cables, other: nextAcc.other }), role);
      if (addedLines.length) listing.accessory_lines = addedLines; else delete listing.accessory_lines;
      break;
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
      // a weight typed here is the answer: it replaces the notes weight and clears the misread flag ("Enter the weight again")
      record.weight_source = 'manual'; record.meta.weight_source = 'manual'; record.scale_warning = false; record.meta.scale_warning = false; record.meta.weight_guessed = false;
      record.no_scale_detected = false; record.meta.no_scale_detected = false;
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
      var arr = normalizeList(value);
      var key = field === 'included' ? 'included' : 'not_included';
      if (!Array.isArray(record.l2.included)) { var cur = includedLists(record); record.l2.included = cur.included; record.l2.not_included = cur.notIncluded; }
      from = (record.l2[key] || []).join('; '); record.l2[key] = arr; logEdit(record, key, from, arr.join('; '), role);
      if (key === 'included') {
        // the list on the card must reach eBay, but the description is never rewritten silently: a before/after to accept
        var wanted = descriptionWithIncluded(listing.description_html, arr);
        var haveList = includedFromDescription(listing.description_html);
        if (wanted != null && JSON.stringify(normalizeList(haveList)) !== JSON.stringify(arr)) proposeChange(record, 'description_html', wanted);
        else if (record.l2.pending_change && record.l2.pending_change.field === 'description_html' && wanted != null) delete record.l2.pending_change;
      }
      break;
    }
    case 'specifics': {
      var res = validateSpecificsEdit(record, value);
      if (!res.ok) return res;
      listing.item_specifics = listing.item_specifics || {};
      record.l2.specific_sources = record.l2.specific_sources || {};
      var before = JSON.stringify(listing.item_specifics);
      Object.keys(res.set).forEach(function (k) {
        var v = res.set[k];
        Object.keys(listing.item_specifics).forEach(function (ek) { if (ek.toLowerCase() === k.toLowerCase() && ek !== k) { delete listing.item_specifics[ek]; delete record.l2.specific_sources[ek]; } });
        if (v === '') { delete listing.item_specifics[k]; delete record.l2.specific_sources[k]; return; }
        listing.item_specifics[k] = v; record.l2.specific_sources[k] = { from: who(role), confirmed: true, at: new Date().toISOString() };
      });
      logEdit(record, 'specifics', before === '{}' ? '' : '(some)', Object.keys(res.set).join(', '), role); break;
    }
    case 'photo_delete': {
      var stem = String(value == null ? '' : value).replace(/\.jpg$/i, '');
      if (!/^[A-Za-z0-9_-]+$/.test(stem)) return { ok: false, status: 400, error: 'That is not a photo on this listing.' };
      var haveStems = photoStems(record);
      var at2 = haveStems.indexOf(stem);
      if (at2 < 0) return { ok: false, status: 400, error: 'That is not a photo on this listing.' };
      var left = haveStems.length - 1;
      record.outputPhotos = haveStems.filter(function (x) { return x !== stem; });
      record.l2.photos_removed = (record.l2.photos_removed || []).concat([{ stem: stem, was_position: at2 + 1, at: new Date().toISOString(), by: who(role) }]);
      logEdit(record, 'photo_delete', 'photo ' + (at2 + 1) + ' (' + stem + ')', '(removed)', role);
      reopen(record, role);
      return { ok: true, archive: [stem], warnings: left < 5 ? ['This listing now has ' + left + ' photo' + (left === 1 ? '' : 's') + '. It needs at least 5 before it can be listed.'] : [] };
    }
  }
  reopen(record, role);
  return { ok: true };
}

// ───────────────────────── actions: Reese flow, publish ─────────────────────────

/**
 * Append photos to a draft (the /listings2 Add Photo). Each image must be a real JPEG (the page re-encodes every upload to JPEG) under 8 MB;
 * at most 12 at a time and 40 photo files per listing. Same naming as the old page: photo_N.jpg, never the scale photo's slot.
 * Changes the draft's files and its outputPhotos list only. Never calls eBay. The caller saves the record.
 */
var MAX_PHOTO_BYTES = 8 * 1024 * 1024;
function addPhotoFiles(dataDir, record, images) {
  var raws = Array.isArray(images) ? images : (images ? [images] : []);
  if (!raws.length) return { ok: false, status: 400, error: 'No photo was sent.' };
  if (raws.length > 12) return { ok: false, status: 400, error: 'Add up to 12 photos at a time.' };
  var bufs = [];
  for (var i = 0; i < raws.length; i++) {
    var raw = String(raws[i] == null ? '' : raws[i]);
    var comma = raw.indexOf(',');
    var b64 = comma >= 0 ? raw.slice(comma + 1) : raw;
    var buf = null;
    try { buf = Buffer.from(b64, 'base64'); } catch (e) { buf = null; }
    if (!buf || buf.length < 100) return { ok: false, status: 400, error: 'Photo ' + (i + 1) + ' could not be read.' };
    if (buf.length > MAX_PHOTO_BYTES) return { ok: false, status: 413, error: 'Photo ' + (i + 1) + ' is too big (8 MB is the most).' };
    if (!(buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF)) return { ok: false, status: 400, error: 'Photo ' + (i + 1) + ' is not a JPEG picture.' };
    bufs.push(buf);
  }
  var dir = path.join(dataDir, 'items', String(record.sku));
  if (!fs.existsSync(dir)) return { ok: false, status: 404, error: 'This listing has no photo folder.' };
  var weightIdx = parseInt(record.weightPhotoIndex || (record.meta && record.meta.weightPhotoIndex) || 0, 10) || 0;
  var weightStem = weightIdx ? ('photo_' + weightIdx) : '';
  if (!Array.isArray(record.outputPhotos)) record.outputPhotos = [];
  var stems = [], written = [];
  for (var b = 0; b < bufs.length; b++) {
    var n = 1, stem = '';
    while (n < 40) {
      stem = 'photo_' + n;
      if (stem !== weightStem && !fs.existsSync(path.join(dir, stem + '.jpg')) && stems.indexOf(stem) < 0 && record.outputPhotos.map(function (x) { return String(x).replace(/\.jpg$/i, ''); }).indexOf(stem) < 0) break;
      n++;
    }
    if (n >= 40) break;
    try { fs.writeFileSync(path.join(dir, stem + '.jpg'), bufs[b]); } catch (e2) { continue; }
    written.push(stem); stems.push(stem);
  }
  if (!stems.length) return { ok: false, status: 500, error: 'The photos could not be saved.' };
  stems.forEach(function (st) { if (record.outputPhotos.map(function (x) { return String(x).replace(/\.jpg$/i, ''); }).indexOf(st) < 0) record.outputPhotos.push(st); });
  record.photoCount = record.outputPhotos.length;
  record.meta = record.meta || {};
  record.meta.photoCount = record.outputPhotos.length;
  return { ok: true, stems: stems };
}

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
    if (record.ebay_item_id) return { ok: false, status: 409, error: 'This item is already listed.' };
    if (record.l2.stage === STAGES.APPROVED) return { ok: false, status: 409, error: 'This item is already approved.' };
    var hard = blockingReasons(rv.attention);
    if (hard.length) return { ok: false, status: 409, error: 'Fix this first: ' + hard.map(function (b) { return b.text; }).join(' ') };
    if (mustResolve(rv.attention).length) return { ok: false, status: 409, error: 'Answer the rule change on this card first (use it or keep yours).' };
    var fromStage = record.l2.stage === STAGES.RFK ? 'ready for Kendall' : 'needs attention';
    var accepted = rv.attention.filter(function (r) { return !r.blocking; });
    // Approving straight from Needs attention accepts the amber warnings, so it asks first (the page shows the list and a Yes / Cancel).
    var needAsk = record.l2.stage === STAGES.RFK ? nonPriceReasons(accepted).length > 0 : accepted.length > 0;      // a card Reese sent only ever carries price notes silently
    if (needAsk && !(body && body.confirmed === true)) {
      return { ok: false, status: 409, needs_confirm: true, warnings: accepted.map(function (r) { return r.text; }), error: 'Approve with these warnings?' };
    }
    record.l2.stage = STAGES.APPROVED; record.l2.approved_by = 'Kendall'; record.l2.approved_at = now; delete record.l2.reopened; delete record.l2.sent_back;
    record.l2.approved_warnings = accepted.map(function (r) { return r.code; });
    record.l2.history = (record.l2.history || []).concat([{ at: now, field: 'stage', from: fromStage, to: 'ready' + (accepted.length ? ' (warnings accepted: ' + accepted.map(function (r) { return r.code; }).join(', ') + ')' : ''), by: 'Kendall' }]);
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
    // Ready means clean, or approved by Kendall with the warnings he saw (no hard blocker, checked above). Both may be listed by Reese.
    if (rv.status === STATUS.READY) return { ok: true };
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

/** eBay lets a listing start up to 3 weeks (21 days) ahead (eBay help, "Listing durations and timings"). */
var SCHEDULE_MAX_DAYS = 21;
/**
 * Scheduled start (Trading API Item.ScheduleTime: a future time, in GMT). Returns { ok:true, iso } (normalized to UTC, e.g.
 * 2026-12-20T17:00:00.000Z) or { ok:false, error }. Anything that is not a clear future time within 21 days is refused. There is
 * no fallback: the caller must never list right away when this fails.
 */
function validateScheduleTime(value, nowMs) {
  nowMs = nowMs == null ? Date.now() : nowMs;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) {
    return { ok: false, error: 'The schedule time is not a valid date and time. Nothing was sent to eBay.' };
  }
  var ms = Date.parse(value.trim());
  if (isNaN(ms)) return { ok: false, error: 'The schedule time is not a valid date and time. Nothing was sent to eBay.' };
  if (ms <= nowMs + 60000) return { ok: false, error: 'The schedule time is in the past (or less than a minute away). Pick a time in the future. Nothing was sent to eBay.' };
  if (ms > nowMs + SCHEDULE_MAX_DAYS * 86400000) return { ok: false, error: 'eBay only lets a listing be scheduled up to ' + SCHEDULE_MAX_DAYS + ' days ahead. Pick an earlier time. Nothing was sent to eBay.' };
  return { ok: true, iso: new Date(ms).toISOString() };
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
  // A scheduled publish (opts.scheduleTime given, even if empty) is checked first, and a bad time is refused outright.
  // It never falls back to listing now.
  var scheduled = null;
  if (opts.scheduleTime != null && !opts.dryRun) {
    var sv = validateScheduleTime(opts.scheduleTime, opts.now);
    if (!sv.ok) return done({ ok: false, status: 400, error: sv.error });
    scheduled = sv.iso;
  }
  var record = readRecord(dataDir, sku);
  if (!record) return done({ ok: false, status: 404, error: 'Listing not found for SKU ' + sku });
  if (scheduled && ctx && typeof ctx.isProtected === 'function' && ctx.isProtected(sku)) {
    return done({ ok: false, status: 403, error: 'SKU ' + sku + ' is protected and is never listed or scheduled from this page.' });
  }
  var l2s = readL2Settings(dataDir);
  var gate = canList(record, role, l2s, ctx);
  if (!gate.ok) return done({ ok: false, status: role === 'admin' ? 409 : 403, error: gate.error, blocks: gate.blocks || [] });
  var payload = buildPayload(record, ctx);
  if (opts.dryRun) return done({ ok: true, dry_run: true, payload: payload });
  if (!l2s.live_send) {
    return done({ ok: false, status: 403, error: 'Live sending to eBay is switched off for /listings2. Preview works. Kendall turns it on in Tools.', payload: payload });
  }
  if (typeof ctx.sender !== 'function') return done({ ok: false, status: 503, error: 'No eBay sender is connected.', payload: payload });
  // Scheduling changes a live eBay listing, so the server wants confirmed:true, like the other eBay paths here.
  if (scheduled && opts.confirmed !== true) {
    return done({ ok: false, status: 409, needs_confirm: true, error: 'Confirm first. Nothing was sent to eBay.', payload: payload });
  }
  var release = typeof ctx.lock === 'function' ? ctx.lock(sku) : function () {};
  if (!release) return done({ ok: false, status: 409, error: 'SKU ' + sku + ' is being listed right now. Wait for it to finish.', payload: payload });
  var finished = false;
  function finish(out) { if (finished) return; finished = true; release(); done(out); }
  try {
    // the last look before sending: the record on disk, not the copy from the start of the request
    var fresh = readRecord(dataDir, sku) || record;
    if (fresh.ebay_item_id) return finish({ ok: false, status: 409, error: 'Already listed on eBay (item ' + fresh.ebay_item_id + ').', payload: payload });
    payload = buildPayload(fresh, ctx);
    var afterSend = function (err, result) {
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
        rec.ebay_offer_status = scheduled ? 'SCHEDULED' : (result.status || 'ACTIVE');
        if (scheduled) rec.ebay_scheduled_time = scheduled;      // the same two fields the old publish saves
        rec.listed_at = at;
        rec.published_at = at;
        rec.published_price = round2(num(payload.price));
        rec.l2 = rec.l2 || {};
        var sentPayload = result.offerLeftOff ? withOfferLeftOff(payload) : payload;
        rec.l2.sent = { at: at, by: who(role), payload: sentPayload, ebay_item_id: result.itemId };
        if (scheduled) rec.l2.sent.scheduled_for = scheduled;
        if (result.paymentProfileId) rec.l2.sent.payment_profile_id = String(result.paymentProfileId);   // the payment policy that actually went out
        rec.l2.history = (rec.l2.history || []).concat([{ at: at, field: 'listed', from: '', to: (scheduled ? 'scheduled for ' + scheduled + ', item ' : 'item ') + result.itemId, by: who(role) }]);
        writeRecord(dataDir, rec);
        clearError(dataDir, sku);
        if (typeof ctx.onListed === 'function') { try { ctx.onListed(rec); } catch (e) { /* learning rebuild must never undo a listing */ } }
        finish({ ok: true, item_id: result.itemId, payload: sentPayload, offer_left_off: !!result.offerLeftOff, scheduled: !!scheduled, schedule_time: scheduled });
      } catch (e) { finish({ ok: false, status: 500, error: 'Listed on eBay (item ' + (result && result.itemId) + ') but saving failed: ' + e.message }); }
    };
    // unscheduled: the call is exactly what it was (three arguments)
    if (scheduled) ctx.sender(payload, fresh, afterSend, { scheduleTime: scheduled }); else ctx.sender(payload, fresh, afterSend);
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

/**
 * A removed photo is moved, never erased: items/<sku>/<stem>.jpg -> archive/<sku>/removed-photos/<stem>-<time>.jpg, the same
 * place the old page's X button uses. Only that SKU's own folder is touched; a stem or SKU with anything but letters, digits,
 * dash and underscore is refused, and the resolved paths must stay inside the data folder.
 */
function archivePhotoFile(dataDir, sku, stem) {
  sku = String(sku); stem = String(stem).replace(/\.jpg$/i, '');
  if (!/^[0-9A-Za-z_-]+$/.test(sku) || !/^[0-9A-Za-z_-]+$/.test(stem)) return { ok: false, error: 'Refused: not a photo of this listing.' };
  var from = path.resolve(dataDir, 'items', sku, stem + '.jpg');
  var itemRoot = path.resolve(dataDir, 'items', sku) + path.sep;
  if (from.indexOf(itemRoot) !== 0) return { ok: false, error: 'Refused: not a photo of this listing.' };
  if (!fs.existsSync(from)) return { ok: true, moved: false };
  var dir = path.resolve(dataDir, 'archive', sku, 'removed-photos');
  fs.mkdirSync(dir, { recursive: true });
  var to = path.join(dir, stem + '-' + Date.now() + '.jpg');
  fs.renameSync(from, to);
  return { ok: true, moved: true, to: to };
}

// ───────────────────────── HTTP ─────────────────────────

function readBody(req, cb, limit) {
  var chunks = [], size = 0, max = limit || 2e6;
  req.on('data', function (c) { chunks.push(c); size += c.length; if (size > max) { req.destroy(); } });
  req.on('end', function () {
    try { cb(null, chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { cb(e); }
  });
}
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }

function counts(items) {
  var c = { all: items.length, needs_attention: 0, ready_for_kendall: 0, ready: 0, listed: 0, live_issues: 0, scheduled: 0 };
  items.forEach(function (i) { c[i.status]++; if (i.scheduled_for) c.scheduled++; if (i.status === 'listed' && i.live_issues && i.live_issues.length) c.live_issues++; });
  return c;
}

/** The categories' specifics from eBay, saved on the record (l2.aspects), then blanks filled from facts only. */
function checkSpecifics(record, items, role, opts) {
  record.l2 = record.l2 || {};
  var catId = String(record.ebay_category_id || (record.listing || {}).category_id || '');
  record.l2.aspects = { fetched_at: new Date().toISOString(), category_id: catId, items: items };
  var reqNames = items.filter(function (a) { return a.required; }).map(function (a) { return a.name; });
  if (reqNames.length) record.ebay_required_specifics = reqNames;      // the same field the old publish saves
  var before = JSON.stringify((record.listing || {}).item_specifics || {});
  if (opts && opts.fill === false) return [];                 // a listed item: fetch and save the list, change no value
  var filled = fillSpecificsFromFacts(record);
  if (filled.length) { logEdit(record, 'specifics', before === '{}' ? '' : '(some)', filled.join(', '), role); reopen(record, role); }
  return filled;
}

/** Save a chosen eBay category on the draft. The saved aspect list belongs to the OLD category, so it is cleared and re-read. */
function setCategory(record, id, name, by, source) {
  record.listing = record.listing || {}; record.meta = record.meta || {}; record.l2 = record.l2 || {};
  var from = String(record.ebay_category_id || record.listing.category_id || '');
  record.ebay_category_id = /^\d+$/.test(String(id)) ? parseInt(id, 10) : id;
  record.ebay_category_name = name || '';
  record.listing.category_id = record.ebay_category_id; record.listing.primary_category_id = record.ebay_category_id;
  record.meta.category_name = name || '';
  record.l2.category = { id: String(id), name: name || '', source: source || 'app', by: by || '', at: new Date().toISOString() };
  if (source === 'set by you') record.category_confirmed = true;       // same flag the old page sets for a person's choice
  if (from && from !== String(id)) { delete record.l2.aspects; delete record.ebay_required_specifics; }
  record.l2.history = (record.l2.history || []).concat([{ at: new Date().toISOString(), field: 'category', from: from, to: String(id) + (name ? ' ' + name : ''), by: by || 'System' }]);
}
/**
 * When a draft is created (and again whenever its category changes): make sure it has a category and run eBay's specifics check,
 * so specifics_checked is already true and Lot Size is filled where the category supports it before anyone taps List.
 * Never touches a listed item or a protected SKU. ctx: { isProtected(sku), resolveCategory(record, cb(err, {id,name})), fetchAspects(id, cb) }.
 * Never throws; cb(null, { category, checked, note }).
 */
function autoCheckDraft(dataDir, sku, ctx, cb) {
  cb = cb || function () {};
  ctx = ctx || {};
  var rec = readRecord(dataDir, sku);
  if (!rec) return cb(null, { skipped: 'no record' });
  if (rec.ebay_item_id) return cb(null, { skipped: 'listed' });
  if (typeof ctx.isProtected === 'function' && ctx.isProtected(sku)) return cb(null, { skipped: 'protected' });
  function check(r) {
    var id = r.ebay_category_id || (r.listing && r.listing.category_id);
    if (!id || typeof ctx.fetchAspects !== 'function') return cb(null, { category: id || null, checked: false, note: id ? 'no eBay connection' : 'no category' });
    ctx.fetchAspects(id, function (err, items) {
      var fresh = readRecord(dataDir, sku) || r;
      if (fresh.ebay_item_id) return cb(null, { skipped: 'listed' });
      if (err || !Array.isArray(items)) return cb(null, { category: id, checked: false, note: String((err && err.message) || 'eBay did not return specifics') });
      checkSpecifics(fresh, items, 'system', { fill: true });      // the automatic check is logged as System, not as a person
      writeRecord(dataDir, fresh);
      cb(null, { category: id, checked: true });
    });
  }
  var have = rec.ebay_category_id || (rec.listing && rec.listing.category_id);
  if (have && String(have) !== '0' && !/^\(?\s*set\s*\)?$/i.test(String(have))) return check(rec);
  if (typeof ctx.resolveCategory !== 'function') return cb(null, { category: null, checked: false, note: 'no category' });
  ctx.resolveCategory(rec, function (err, cat) {
    if (err || !cat || !cat.id) return cb(null, { category: null, checked: false, note: String((err && err.message) || 'no category found') });
    var fresh = readRecord(dataDir, sku) || rec;
    setCategory(fresh, cat.id, cat.name, 'System', 'eBay suggestion');
    writeRecord(dataDir, fresh);
    check(fresh);
  });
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
    return { paymentPolicyId: typeof ctx.paymentPolicyId === 'function' ? ctx.paymentPolicyId() : null, settings: ctx.readSettings ? ctx.readSettings() : {}, siblings: all, siblingIndex: makeSiblingIndex(all), lastErrors: readErrors(dataDir),
      sender: ctx.sender, lock: ctx.lock, onListed: ctx.onListed, isProtected: ctx.isProtected };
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
  if (req.method === 'POST' && u === '/api/listings2/hide') {
    // Take LISTED cards off the page. Local only: the photos and saved records stay on disk, unlisted (Ready) items are never touched,
    // and a protected SKU is left alone. The server counts the real list and says how many; nothing is hidden without confirmed:true.
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall takes cards off the page.' }); return true; }
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      var listedNow = readAll(dataDir).filter(function (r) { return !!r.ebay_item_id; });
      var want = Array.isArray(body.skus) ? body.skus.map(String) : null;
      var pool = want ? listedNow.filter(function (r) { return want.indexOf(String(r.sku)) >= 0; }) : (body.all_listed === true ? listedNow : []);
      var targets = pool.filter(function (r) { return !(typeof ctx.isProtected === 'function' && ctx.isProtected(r.sku)); });
      var skipped = pool.length - targets.length;
      if (!targets.length) { send(res, 200, { success: true, hidden: 0, count: 0, skipped: skipped, note: 'No listed cards to hide.' }); return; }
      var header = 'This will hide ' + targets.length + ' listed card' + (targets.length === 1 ? '' : 's') + ' from this page';
      if (body.preview === true) { send(res, 200, { success: true, needs_confirm: true, count: targets.length, header: header }); return; }   // the question only: nothing is hidden
      if (body.confirmed !== true) { send(res, 409, { success: false, needs_confirm: true, count: targets.length, header: header, error: header + '. Confirm first. Nothing was hidden.' }); return; }
      var at = new Date().toISOString(), n = 0;
      targets.forEach(function (r) {
        var fresh = readRecord(dataDir, r.sku);
        if (!fresh || !fresh.ebay_item_id) return;                       // changed since the count: never hide an unlisted item
        fresh.hidden_from_page = true; fresh.hidden_at = at;
        writeRecord(dataDir, fresh); n++;
      });
      if (typeof ctx.afterHide === 'function') { try { ctx.afterHide(); } catch (e) { /* the old page's cache only */ } }
      send(res, 200, { success: true, hidden: n, count: targets.length, skipped: skipped });
    });
    return true;
  }
  if (req.method === 'POST' && u === '/api/listings2/tidy') {
    // Tidy the saved text of UNLISTED drafts (see tidyDraft). Local only: nothing on eBay changes and no price changes. The server counts the real list;
    // nothing is rewritten without confirmed:true.
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall can tidy drafts.' }); return true; }
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      var plan = [];
      readAll(dataDir).forEach(function (r) {
        var copy = JSON.parse(JSON.stringify(r));
        var ch = tidyDraft(copy, ctx);
        if (ch && ch.length) plan.push({ sku: r.sku, changes: ch });
      });
      if (!plan.length) { send(res, 200, { success: true, tidied: 0, count: 0, note: 'Every unlisted draft is already tidy.' }); return; }
      var header = 'This will tidy ' + plan.length + ' unlisted draft' + (plan.length === 1 ? '' : 's') + ' (text and price flags only)';
      if (body.preview === true) { send(res, 200, { success: true, needs_confirm: true, count: plan.length, header: header, plan: plan }); return; }
      if (body.confirmed !== true) { send(res, 409, { success: false, needs_confirm: true, count: plan.length, header: header, error: header + '. Confirm first. Nothing was changed.' }); return; }
      var n = 0, skippedBusy = 0, at = 0;
      // One draft at a time, each read-tidy-write inside the SAME per-SKU write queue the edit routes use (ctx.withLock), so an edit saved at the same
      // moment is queued ahead or behind and never overwritten. A SKU whose eBay send is in flight (ctx.lock) is skipped.
      function next() {
        if (at >= plan.length) { send(res, 200, { success: true, tidied: n, count: plan.length, busy: skippedBusy }); return; }
        var p = plan[at++];
        var gate = new (require('events'))();
        var work = function () {
          var release = typeof ctx.lock === 'function' ? ctx.lock(p.sku) : function () {};
          try {
            if (!release) { skippedBusy++; return; }
            var fresh = readRecord(dataDir, p.sku);                          // read inside the queue: the record as it is now
            if (!fresh || fresh.ebay_item_id) return;                        // changed since the count: never touch a listed item
            var ch = tidyDraft(fresh, ctx);
            if (ch && ch.length) { writeRecord(dataDir, fresh); n++; }
          } catch (e) { /* one bad draft never stops the rest */ }
          finally { if (release) release(); gate.emit('finish'); setImmediate(next); }
        };
        if (typeof ctx.withLock === 'function') ctx.withLock(p.sku, gate, work); else work();
      }
      next();
    });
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
        if (turnOn && !cur.live_send) cur.live_send_on_at = new Date().toISOString();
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
        // Send price changes price (and auto-accept) only: record just those fields, so nothing else is claimed about eBay.
        var spBase = baselineOf(fresh);
        var spMerged = spBase ? applySentFields(spBase, spSent, ['price', 'accept']) : { price: spSent.price, best_offer: spSent.best_offer };
        if (spBase && spBase.kind === 'snapshot') { spMerged.at = at; spMerged.source = 'GetItem+price'; fresh.l2.ebay_snapshot = spMerged; }
        else fresh.l2.sent = { at: at, by: who(role), payload: spMerged, ebay_item_id: fresh.ebay_item_id };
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
    // "Check item specifics with eBay": fetch required + recommended names and allowed values for the category and save them.
    // On a draft, blanks are then filled from facts on the record only. On a LISTED item nothing is filled: it only fetches,
    // saves the aspect list and reports what is missing.
    var skuS = m[1];
    locked(skuS, function () {
      var recS = readRecord(dataDir, skuS);
      if (!recS) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + skuS }); return; }
      if (typeof ctx.isProtected === 'function' && ctx.isProtected(skuS)) { send(res, 403, { success: false, error: 'SKU ' + skuS + ' is protected and is never changed from this page.' }); return; }
      if (recS.ebay_item_id && role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall works on a listed item.' }); return; }
      if (typeof ctx.fetchAspects !== 'function') { send(res, 503, { success: false, error: 'No eBay connection to read specifics from.' }); return; }
      var catId = recS.ebay_category_id || (recS.listing && recS.listing.category_id);
      function readAspects() {
        ctx.fetchAspects(recS.ebay_category_id || (recS.listing && recS.listing.category_id), function (err, items) {
          if (err || !Array.isArray(items)) { send(res, 502, { success: false, error: String((err && err.message) || 'eBay did not return the specifics for this category.') }); return; }
          var filled = checkSpecifics(recS, items, role, { fill: !recS.ebay_item_id });
          writeRecord(dataDir, recS);
          send(res, 200, { success: true, filled: filled, listed: !!recS.ebay_item_id, review: reviewRecord(recS, c2()) });
        });
      }
      if (catId && String(catId) !== '0') { readAspects(); return; }
      // no category yet on a draft: find one (the best fit, not just eBay's first hit), then read its specifics
      if (recS.ebay_item_id || typeof ctx.resolveCategory !== 'function') { send(res, 409, { success: false, error: 'This item has no category yet.' }); return; }
      ctx.resolveCategory(recS, function (cErr, cat) {
        if (cErr || !cat || !cat.id) { send(res, 409, { success: false, error: 'This item has no category yet, and eBay did not suggest one: ' + String((cErr && cErr.message) || 'no match') }); return; }
        setCategory(recS, cat.id, cat.name, who(role), 'eBay suggestion');
        readAspects();
      });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/category$/))) {
    // Change the eBay category of a DRAFT before it is listed. The new category is checked with eBay (a real leaf) and its
    // item specifics are re-read automatically. A listed item's category is not changed from this page.
    var skuK = m[1];
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      locked(skuK, function () {
        var recK = readRecord(dataDir, skuK);
        if (!recK) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + skuK }); return; }
        if (typeof ctx.isProtected === 'function' && ctx.isProtected(skuK)) { send(res, 403, { success: false, error: 'SKU ' + skuK + ' is protected and is never changed from this page.' }); return; }
        if (recK.ebay_item_id) { send(res, 409, { success: false, error: 'This item is listed on eBay. Its category is not changed from this page.' }); return; }
        var newId = String(body.category_id == null ? '' : body.category_id).replace(/\D/g, '');
        if (!newId) { send(res, 400, { success: false, error: 'Type the eBay category number.' }); return; }
        if (typeof ctx.validateCategory !== 'function') { send(res, 503, { success: false, error: 'No eBay connection to check the category with.' }); return; }
        ctx.validateCategory(newId, function (vErr, cat) {
          if (vErr || !cat || !cat.id) { send(res, 400, { success: false, error: String((vErr && vErr.message) || 'eBay does not know that category.') }); return; }
          var fresh = readRecord(dataDir, skuK) || recK;
          if (fresh.ebay_item_id) { send(res, 409, { success: false, error: 'This item was listed while you were changing it.' }); return; }
          setCategory(fresh, cat.id, cat.name, who(role), 'set by you');
          reopen(fresh, role);
          writeRecord(dataDir, fresh);
          autoCheckDraft(dataDir, skuK, ctx, function (e2, out) {
            var after = readRecord(dataDir, skuK) || fresh;
            send(res, 200, { success: true, checked: !!(out && out.checked), note: (out && out.note) || '', review: reviewRecord(after, c2()) });
          });
        });
      });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/compare$/))) {
    // "Compare with eBay": a READ (GetItem). Allowed with live sending off. Saves what eBay has as the baseline for this item.
    var skuC = m[1];
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall compares a listed item with eBay.' }); return true; }
    locked(skuC, function () {
      var recC = readRecord(dataDir, skuC);
      if (!recC || !recC.ebay_item_id) { send(res, 404, { success: false, error: 'That listing is not live on eBay.' }); return; }
      if (typeof ctx.fetchLiveItem !== 'function') { send(res, 503, { success: false, error: 'No eBay connection to read the listing from.' }); return; }
      ctx.fetchLiveItem(recC, function (err, body) {
        if (err) { send(res, 502, { success: false, error: String(err.message || err), ebay_reason: String(err.message || err) }); return; }
        var snap = snapshotFromGetItemXml(body);
        recC.l2 = recC.l2 || {};
        recC.l2.ebay_snapshot = snap;
        recC.l2.history = (recC.l2.history || []).concat([{ at: snap.at, field: 'compared with eBay', from: '', to: 'read from eBay', by: who(role) }]);
        writeRecord(dataDir, recC);
        send(res, 200, { success: true, review: reviewRecord(recC, c2()) });
      });
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/update$/))) {
    // "Update on eBay": ONE revise for exactly the fields that differ, and only after a Yes that carries the same list.
    var skuU = m[1];
    if (role !== 'admin') { send(res, 403, { success: false, error: 'Only Kendall changes a live listing.' }); return true; }
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      var recU = readRecord(dataDir, skuU);
      if (!recU || !recU.ebay_item_id) { send(res, 404, { success: false, error: 'That listing is not live on eBay.' }); return; }
      var ctxU = c2();
      var lcU = liveChanges(recU, ctxU);
      if (!lcU.baseline) { send(res, 409, { success: false, error: 'Not compared with eBay yet. Tap Compare with eBay first, so the app knows what is live.' }); return; }
      if (!lcU.changes.length) { send(res, 409, { success: false, error: 'Nothing differs from the eBay listing.' }); return; }
      var lines = updateLines(recU, lcU.changes);
      var unknownProfile = lcU.changes.some(function (c) { return c.field === 'shipping'; }) ? profilesUnknown(baselineOf(recU)) : null;
      if (unknownProfile) {
        send(res, 409, { success: false, error: 'Not sent. The ' + unknownProfile + ' policy this listing has on eBay is not known yet. Compare with eBay again, then try Update on eBay.' }); return;
      }
      if (body.confirm !== true) { send(res, 200, { success: true, sent: false, lines: lines, changes: lcU.changes }); return; }   // the question, nothing sent
      var wantFields = lcU.changes.map(function (c) { return c.field; }).sort().join(',');
      var gotFields = (Array.isArray(body.fields) ? body.fields.slice() : []).sort().join(',');
      if (wantFields !== gotFields) { send(res, 409, { success: false, error: 'The changes moved since you looked. Open Update on eBay again.', lines: lines }); return; }
      if (!readL2Settings(dataDir).live_send) { send(res, 403, { success: false, error: 'Live sending to eBay is switched off for /listings2. Kendall turns it on in Tools.' }); return; }
      if (typeof ctx.updateSender !== 'function') { send(res, 503, { success: false, error: 'No eBay sender is connected.' }); return; }
      var relU = typeof ctx.lock === 'function' ? ctx.lock(skuU) : function () {};
      if (!relU) { send(res, 409, { success: false, error: 'SKU ' + skuU + ' is being sent right now. Wait for it to finish.' }); return; }
      var payloadU = buildPayload(recU, ctxU);
      if (ctxU.paymentPolicyId) payloadU.payment_profile_id = ctxU.paymentPolicyId;
      var fieldsU = lcU.changes.map(function (c) { return c.field; });
      try {
        ctx.updateSender(payloadU, recU, fieldsU, function (e2, info) {
          relU();
          if (e2) { setError(dataDir, skuU, String(e2.message || e2), 'update'); send(res, 502, { success: false, error: String(e2.message || e2), ebay_reason: String(e2.message || e2) }); return; }
          var fresh = readRecord(dataDir, skuU) || recU;
          var at = new Date().toISOString();
          fresh.l2 = fresh.l2 || {};
          var sentU = info && info.offerLeftOff ? withOfferLeftOff(payloadU) : payloadU;
          // Only the fields this revise sent move into the baseline. Everything else keeps what we knew, so a later real difference shows.
          var baseU = baselineOf(fresh) || baselineOf(recU);
          var mergedU = applySentFields(baseU, sentU, fieldsU);
          if (baseU.kind === 'snapshot') { mergedU.at = at; mergedU.source = 'GetItem+update'; fresh.l2.ebay_snapshot = mergedU; }
          else { fresh.l2.sent = { at: at, by: who(role), payload: mergedU, ebay_item_id: fresh.ebay_item_id }; if (fresh.l2.ebay_snapshot) delete fresh.l2.ebay_snapshot; }
          if (fieldsU.indexOf('price') >= 0) fresh.published_price = round2(num(payloadU.price));
          fresh.l2.history = (fresh.l2.history || []).concat([{ at: at, field: 'updated on eBay', from: '', to: lines.map(function (l) { return l.replace(/^This will change the live eBay listing for SKU \S+: /, ''); }).join('; ').slice(0, 300), by: who(role) }]);
          writeRecord(dataDir, fresh);
          clearError(dataDir, skuU);
          send(res, 200, { success: true, sent: true, warning: (info && info.warning) || '', offer_left_off: !!(info && info.offerLeftOff), review: reviewRecord(fresh, c2()) });
        });
      } catch (e3) { relU(); send(res, 500, { success: false, error: String(e3.message || e3) }); }
    });
    return true;
  }
  if (req.method === 'POST' && (m = u.match(/^\/api\/listings2\/([0-9A-Za-z_-]+)\/(edit|action|preview|publish|regenerate|photos)$/))) {
    var sku = m[1], kind = m[2];
    readBody(req, function (err, body) {
      if (err) { send(res, 400, { success: false, error: 'Bad request' }); return; }
      if (kind === 'preview' || kind === 'publish') {
        // Preview and Publish go through the same function. Preview sends nothing.
        publish(dataDir, sku, role, { dryRun: kind === 'preview' || body.dry_run === true, scheduleTime: body.scheduleTime, confirmed: body.confirmed === true }, c2(), function (out) {
          if (!out.ok) { send(res, out.status || 400, { success: false, error: out.error, needs_confirm: out.needs_confirm, blocks: out.blocks, ebay_reason: out.ebay_reason, payload: out.payload }); return; }
          send(res, 200, { success: true, dry_run: !!out.dry_run, item_id: out.item_id, payload: out.payload, offer_left_off: !!out.offer_left_off, scheduled: !!out.scheduled, schedule_time: out.schedule_time || null });
        });
        return;
      }
      locked(sku, function () {
        var ctxNow = c2();
        var record = readRecord(dataDir, sku);
        if (!record) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + sku }); return; }
        var result;
        // A listed item is Kendall's alone. Reese cannot change it at all; Kendall's edits change the app record only
        // until he taps Update on eBay (which names every field and asks first).
        if (record.ebay_item_id && role !== 'admin') { send(res, 403, { success: false, error: 'This item is listed on eBay. Only Kendall changes a listed item.' }); return; }
        // The same protected-SKU check Update on eBay uses (ctx.isProtected is the server's l2Protected). Nothing is changed.
        if (typeof ctx.isProtected === 'function' && ctx.isProtected(sku)) { send(res, 403, { success: false, error: 'SKU ' + sku + ' is protected and is never changed from this page.' }); return; }
        if (kind === 'regenerate') {
          // Rewrites the title, condition text, description and price estimate from the photos and notes (+ the optional fix note).
          // Photos, weight, box, category, specifics and the SKU stay. The draft is sent back to Needs attention. eBay is never called.
          if (typeof ctx.regenerate !== 'function') { send(res, 503, { success: false, error: 'Regenerate is not connected.' }); return; }
          var fixNote = String(body.notes == null ? '' : body.notes).slice(0, 1000);
          var answered = false;
          ctx.regenerate(sku, fixNote, function (out) {
            if (answered) return; answered = true;
            if (!out || out.success === false) { send(res, 502, { success: false, error: String((out && out.error) || 'Could not regenerate this listing.') }); return; }
            var fresh = readRecord(dataDir, sku);
            if (!fresh) { send(res, 404, { success: false, error: 'Listing not found for SKU ' + sku }); return; }
            fresh.l2 = fresh.l2 || {};
            fresh.l2.history = (fresh.l2.history || []).concat([{ at: new Date().toISOString(), field: 'regenerated', from: '', to: fixNote ? 'with note: ' + fixNote.slice(0, 120) : 'no note', by: who(role) }]);
            reopen(fresh, role);
            writeRecord(dataDir, fresh);
            send(res, 200, { success: true, review: reviewRecord(fresh, ctxNow) });
          });
          return;
        }
        if (kind === 'photos') {
          var added = addPhotoFiles(dataDir, record, body.images);
          if (!added.ok) { send(res, added.status || 400, { success: false, error: added.error }); return; }
          reopen(record, role);
          record.l2.history = (record.l2.history || []).concat([{ at: new Date().toISOString(), field: 'photos', from: '', to: 'added ' + added.stems.length + ' (' + added.stems.join(', ') + ')', by: who(role) }]);
          writeRecord(dataDir, record);
          send(res, 200, { success: true, added: added.stems, photo_count: record.outputPhotos.length, review: reviewRecord(record, ctxNow) });
          return;
        }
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
          var toArchive = [], warns = [];
          for (var j = 0; j < keys.length && result.ok; j++) {
            result = applyEdit(working, keys[j], fields[keys[j]], role, { answerKey: ctx.answerKey, reason: body.reason });
            if (result.ok && result.archive) toArchive = toArchive.concat(result.archive);
            if (result.ok && result.warnings) warns = warns.concat(result.warnings);
          }
          if (!result.ok) { send(res, result.status || 400, { success: false, error: result.error }); return; }
          // Test level + condition: an unusual pair needs Reese's reason. The condition text then follows the pair (fixed sentences),
          // unless the same save typed the condition text by hand.
          var condMoved = (cond.savedConditionId(record) || num(record.listing && record.listing.condition_id) || 0) !== (cond.savedConditionId(working) || num(working.listing.condition_id) || 0);
          if (keys.indexOf('test_level') >= 0 || keys.indexOf('test_reason') >= 0 || condMoved) {
            var lvChanged = testLevel.hasStoredLevel(working);
            if (lvChanged) {
              var cidNow2 = cond.savedConditionId(working) || num(working.listing.condition_id) || 3000;
              var mm = testLevel.mismatchOf(cidNow2, testLevel.levelOf(working));
              var haveWhy = !!(working.meta.mismatch_reason || testLevel.flawFromNotes(cond.sellerNotesBlob(working)));
              if (mm && !haveWhy) {
                send(res, 409, { success: false, needs_reason: true, why: testLevel.whyPrompt(cidNow2), mismatch: mm.code, suggest_as_is: !!mm.suggestAsIs, error: testLevel.whyPrompt(cidNow2) + ' Type a short reason, then save again.' });
                return;
              }
              if (keys.indexOf('condition_box') < 0) cond.finalizeTestLevel(working, '', { replace: true });
            }
          }
          writeRecord(dataDir, working);
          toArchive.forEach(function (stem) { try { archivePhotoFile(dataDir, working.sku, stem); } catch (e4) { /* the record is saved; the file stays where it is */ } });
          send(res, 200, { success: true, warnings: warns, review: reviewRecord(working, ctxNow) });
          return;
        }
        if (record.ebay_item_id && ['add_closing_line', 'use_change', 'keep_mine'].indexOf(body.action) >= 0 && body.confirmed !== true) {
          send(res, 409, { success: false, needs_confirm: true, error: 'This item is listed. Confirm the change first. It only changes the app, not eBay, until you tap Update on eBay.' }); return;
        }
        result = applyAction(record, body.action, body, role, ctxNow);
        if (!result.ok) { send(res, result.status || 400, { success: false, error: result.error, needs_confirm: result.needs_confirm || undefined, warnings: result.warnings || undefined }); return; }
        writeRecord(dataDir, record);
        send(res, 200, { success: true, review: reviewRecord(record, ctxNow) });
      });
    }, kind === 'photos' ? 48e6 : undefined);
    return true;
  }
  return false;
}

module.exports = {
  tidyDraft: tidyDraft,
  CLOSING_LINE: CLOSING_LINE, POLICY: POLICY, STOCK_BOXES: STOCK_BOXES, STATUS: STATUS, STAGES: STAGES, CONDITIONS: CONDITIONS,
  packedWeight: packedWeight, bandForPackedOz: bandForPackedOz, pickBox: pickBox, effectivePackage: effectivePackage, parseBox: parseBox,
  makeSiblingIndex: makeSiblingIndex, fillSpecificsFromFacts: fillSpecificsFromFacts, aspectList: aspectList, checkSpecifics: checkSpecifics,
  PRICE_CODES: PRICE_CODES, normalizeListItem: normalizeListItem, normalizeList: normalizeList, descriptionWithIncluded: descriptionWithIncluded, specificsRows: specificsRows, lotSizeSpecific: lotSizeSpecific, validateSpecificsEdit: validateSpecificsEdit, liveChanges: liveChanges, returnLabel: returnLabel, applySentFields: applySentFields, baselineOf: baselineOf, updateLines: updateLines, reviseItemXml: reviseItemXml, reviseRefusal: reviseRefusal, snapshotFromGetItemXml: snapshotFromGetItemXml, hashText: hashText, shortText: shortText, trustedSiblings: trustedSiblings, countMismatch: countMismatch, auditIsCurrent: auditIsCurrent,
  PLACEHOLDER_RE: PLACEHOLDER_RE, autoAcceptFor: autoAcceptFor, draftPrice: draftPrice, isAccessoryComp: isAccessoryComp, priceInfo: priceInfo,
  lintDescription: lintDescription, includedLists: includedLists, specificsReport: specificsReport, specificsForPayload: specificsForPayload,
  attentionReasons: attentionReasons, effectiveStatus: effectiveStatus, reviewRecord: reviewRecord,
  buildPayload: buildPayload, payloadToAddItemXml: payloadToAddItemXml, revisePriceXml: revisePriceXml, withOfferLeftOff: withOfferLeftOff,
  applyEdit: applyEdit, cleanDescriptionHtml: cleanDescriptionHtml, descriptionHasContent: descriptionHasContent, applyAction: applyAction, addPhotoFiles: addPhotoFiles, blockingReasons: blockingReasons, proposeChange: proposeChange, canList: canList, publish: publish, validateScheduleTime: validateScheduleTime,
  readRecord: readRecord, writeRecord: writeRecord, readAll: readAll, readL2Settings: readL2Settings, writeL2Settings: writeL2Settings, writeFileAtomic: writeFileAtomic,
  autoCheckDraft: autoCheckDraft, setCategory: setCategory, readErrors: readErrors, archivePhotoFile: archivePhotoFile, handleRequest: handleRequest, weightText: weightText, lbOz: lbOz, money: money, esc: esc, handBoxTooBig: handBoxTooBig, titleLotCount: titleLotCount, lotSizeOf: lotSizeOf
};
