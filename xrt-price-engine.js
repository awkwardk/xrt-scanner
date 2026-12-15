'use strict';
// The shared, all-free pricing engine. The floor scanner and /listings2 both use it, so they show the same source labels and numbers.
//
//   Tier 1  XRT's own sold history (eBay Fulfillment API getOrders, existing sell.fulfillment scope), kept in a local cache.
//           Real transaction prices, accepted Best Offers included. Close matches first; shows the match count and date range.
//   Tier 2  A Product Research link (a person checks it) and an OFF-by-default external sold-comps test hook. The external result
//           lives in its own field (external_sold_test). It is never used for the price, and never goes into an AI prompt, unless
//           the separate flag SOLD_COMPS_API_USE_FOR_PRICE=1 is set (the AI-prompt rule has no flag at all).
//   Tier 3  Tightened Browse API active listings: exact condition ids, category, buying options, accessory/lot noise removed,
//           outlier-trimmed median. Always labelled "Active asks (low confidence)". A fallback and a ceiling, never a sale.
//
// Nothing here scrapes eBay pages. No network is done in this file except the optional external adapter: eBay calls are passed in.

var pricing = require('./xrt-pricing');
var polish = require('./xrt-listing-polish');

var DAY_MS = 24 * 60 * 60 * 1000;
var HISTORY_DAYS = 729;                 // getOrders can return orders up to two years old; stay just inside that
var PAGE_SIZE = 200;                    // getOrders and Browse search both allow limit up to 200
var SOURCE = {
  OWN: 'xrt_sold_history', ACTIVE: 'active_asks', EXTERNAL_FLAGGED: 'external_sold_flagged', ERROR: 'lookup_error', NONE: 'no_data'
};
var LABEL = {
  xrt_sold_history: 'XRT sold history', active_asks: 'Active asks (low confidence)', external_sold_flagged: 'External sold comps (flag on)',
  lookup_error: 'Lookup error', no_data: 'No sales or asks found'
};

function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
/** A model token is in a title as whole words (T480 is not in "T480s"; "2960-24TT" is in "2960 24TT"). */
function tokenInTitle(tok, title) {
  var t = ' ' + String(title == null ? '' : title).toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  var chars = String(tok).toLowerCase().replace(/[^a-z0-9]/g, '').split('');
  if (!chars.length) return false;
  return new RegExp(' ' + chars.join(' ?') + ' ').test(t);
}
/** The model number decides the match. The first identity token is the model; later ones (CPU names and the like) are not required. */
function matchesTokens(query, title) {
  if (!(query.tokens && query.tokens.length) || !tokenInTitle(query.tokens[0], title)) return false;
  return (query.extra || []).every(function (x) { return tokenInTitle(x, title); });       // the generation (G3 vs G4) is part of the model
}
function isAccessorySale(s, query) { return pricing.isAccessoryTitle ? pricing.isAccessoryTitle(s.title, query.tokens, { powerSupply: !!query.powerSupply }) : false; }
function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function median(xs) {
  xs = (xs || []).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
  if (!xs.length) return 0;
  var m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}
/** Median after dropping outliers (Tukey fences when there are 5+ values; the single lowest and highest when 4). */
function trimmedMedian(xs) {
  xs = (xs || []).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
  if (xs.length >= 5) {
    var q = function (p) { var i = (xs.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return xs[lo] + (xs[hi] - xs[lo]) * (i - lo); };
    var q1 = q(0.25), q3 = q(0.75), iqr = q3 - q1;
    var kept = xs.filter(function (x) { return x >= q1 - 1.5 * iqr && x <= q3 + 1.5 * iqr; });
    xs = kept.length >= 3 ? kept : xs;
  } else if (xs.length === 4) {
    xs = xs.slice(1, 3);
  }
  return { median: round2(median(xs)), low: xs.length ? round2(xs[0]) : 0, high: xs.length ? round2(xs[xs.length - 1]) : 0, count: xs.length };
}
function money(n) { return '$' + round2(n).toFixed(2); }
function dateOnly(t) { return t ? new Date(t).toISOString().slice(0, 10) : ''; }

// ───────────────────────── the query ─────────────────────────

/**
 * CPU names are not the product. "i5-1135G7", "i7-7700", "Ryzen 5 5600X" and "Xeon E5-2680" must never be what a sale is matched on
 * (the model is "Latitude 5520", "EliteDesk 800", "OptiPlex 7080", "ThinkPad T480"). They are cut out of the text before model tokens are made.
 */
function stripCpu(text) {
  return String(text == null ? '' : text)
    .replace(/\b(?:intel\s+)?(?:core\s+)?(?:ultra\s+)?i[3579][- ]?\d{3,5}[a-z]{0,2}\d?\b/ig, ' ')       // i5-1135G7, i7-7700, i5 6300U
    .replace(/\b(?:intel\s+)?core\s+(?:ultra\s+)?i[3579]\b/ig, ' ')                                         // Core i5
    .replace(/\bryzen\s*[3579](?:\s+(?:pro\s+)?\d{4}[a-z]{0,2}\d?)?\b/ig, ' ')                              // Ryzen 5 5600X
    .replace(/\b(?:xeon\s+)?(?:gold\s+|silver\s+|bronze\s+)?[ew][357]?-?\d{4}(?:\s?v\d)?\b(?=[^\w]|$)/ig, function (m) { return /xeon|^e[357]-?\d{4}|^w[357]?-?\d{4}/i.test(m) ? ' ' : m; })   // Xeon E5-2680 v4
    .replace(/\bxeon\b/ig, ' ')
    .replace(/\s+/g, ' ').trim();
}
var STOP = /^(the|and|for|with|new|used|lot|of|in|to|a|an|or|pro|tested|working|parts|repair|only|oem|genuine|sealed|open|box|grade)$/i;
/** What to look for, from whatever is known: { title, brand, model, keywords, conditionId, categoryId, lotSize }. */
function buildQuery(input) {
  input = input || {};
  var brand = String(input.brand || '').trim(), model = String(input.model || '').trim();
  var title = String(input.title || '').replace(/\blot of\s+\d+\b/ig, ' ').replace(/\s+/g, ' ').trim();
  var q = [brand, model].filter(Boolean).join(' ').trim();
  if (q.length < 3) q = String(input.keywords || '').trim() || title;
  q = q.replace(/\b(sealed|for parts or repair|for parts|for parts or not working|tested|grade\s+[abcd])\b/ig, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  var tokens = pricing.identityTokens({ listing: { title: stripCpu([title, model].filter(Boolean).join(' ')), item_specifics: { Model: stripCpu(model) } } });
  var cid = parseInt(input.conditionId, 10) || 0;
  var family = cid === 7000 ? 'parts' : (cid === 1000 || cid === 1500 || cid === 1750 ? 'new' : 'used');
  var lot = parseInt(input.lotSize, 10) || pricing.lotCount({ title: String(input.title || '') }) || 1;
  var words = q.toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3 && !STOP.test(w); });
  var gen = (stripCpu([title, model].join(' ')).match(/\bg([1-9]\d?)\b/i) || [])[0];
  var powerSupply = pricing.isPowerSupplyItem([title, model].join(' '));
  var brandNamesList = brandNames(input, [brand, model, title].join(' '));
  return { q: q, brandNames: brandNamesList, powerPref: input.powerPref === 'none' || input.powerPref === 'with' ? input.powerPref : '', tokens: tokens, extra: gen ? [gen.toLowerCase()] : [], words: words, family: family, conditionId: cid, categoryId: String(input.categoryId || '').replace(/\D/g, ''), lot: lot > 1 ? lot : 1,
    powerSupply: powerSupply, spec: powerSupply ? adapterSpecOf(input, title, model, brand) : null };
}

// ───────────────────────── adapters: brand + watts + volts + amps ─────────────────────────

var BRANDS = ['dell', 'hp', 'hewlett', 'lenovo', 'apple', 'asus', 'acer', 'toshiba', 'samsung', 'microsoft', 'sony', 'lg', 'msi', 'razer', 'compaq', 'ibm', 'panasonic', 'fujitsu', 'gateway', 'cisco', 'netgear'];
/** 90W, 19.5V and 4.62A read from a title (or from item specifics text like "19.5 V"). Any missing value is 0. */
function parseAdapterSpec(text) {
  var t = String(text == null ? '' : text);
  var w = t.match(/\b(\d{1,3}(?:\.\d+)?)\s*(?:w|watts?)\b/i), v = t.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:v|volts?)\b/i), a = t.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:a|amps?|amperes?)\b/i);
  return { watts: w ? parseFloat(w[1]) : 0, volts: v ? parseFloat(v[1]) : 0, amps: a ? parseFloat(a[1]) : 0 };
}
/** The OUTPUT numbers from a description ("Output: 19.5V == 4.62A"). Input ranges and input amps ("100-240V", "1.5A") are never read. */
function parseOutputSpec(html) {
  // bounded work: at most 6000 characters, and a tag is at most 300 characters (no runaway pattern on junk)
  var text = String(html == null ? '' : html).slice(0, 6000).replace(/<[^<>]{0,300}>/g, '\n').replace(/&nbsp;/g, ' ');
  var out = { watts: 0, volts: 0, amps: 0 }, re = /\boutput\b[^\n]{0,80}/ig, m;
  while ((m = re.exec(text))) {                                   // every "Output ..." line fills what is still missing
    var seg = m[0].split(/\binput\b|[;|]/i)[0];                  // stops at "Input ..." on the same line
    var got = parseAdapterSpec(seg.replace(/\d+(?:\.\d+)?\s*[-\u2013]\s*\d+(?:\.\d+)?\s*(?:v|a|hz|w)\b/ig, ' '));
    out.watts = out.watts || got.watts; out.volts = out.volts || got.volts; out.amps = out.amps || got.amps;
  }
  return out;
}
// ───────────────────────── brand gate: an own sale counts only when the brand AND the model match ─────────────────────────
// Groups of names that mean the same maker (the first is the one shown). A sale of another maker's model is never a comp, even when a word in the notes matched.
var BRAND_GROUPS = [
  ['ubiquiti', 'unifi', 'ubnt', 'edgemax', 'edgeswitch', 'airmax'], ['hp', 'hewlett packard', 'hewlett', 'hpe', 'aruba'], ['dell', 'alienware'], ['lenovo', 'thinkpad', 'thinkcentre'],
  ['netgear', 'prosafe'], ['tp-link', 'tplink', 'tp link', 'omada'], ['cisco', 'meraki', 'linksys'], ['juniper'], ['apple', 'macbook'], ['bose'], ['jbl', 'harman kardon', 'harman'],
  ['sony'], ['logitech'], ['polk', 'polk audio'], ['klipsch'], ['yamaha'], ['denon'], ['onkyo'], ['samsung'], ['lg'], ['epson'], ['brother'], ['canon'], ['fujitsu', 'ricoh'],
  ['zebra', 'symbol', 'motorola'], ['honeywell', 'intermec'], ['xerox'], ['kyocera'], ['lexmark'], ['asus'], ['acer'], ['msi'], ['microsoft'], ['toshiba'], ['panasonic'],
  ['philips'], ['mitel'], ['polycom'], ['avaya'], ['plantronics', 'poly'], ['jabra'], ['sonos'], ['vizio'], ['sharp'], ['nec'], ['optoma'], ['benq'], ['viewsonic'],
  ['d-link', 'dlink'], ['belkin'], ['anker'], ['plugable'], ['startech', 'startech.com'], ['kensington'], ['targus'], ['wacom'], ['visioneer'], ['epson perfection']
];
var NO_BRAND_RE = /^(?:unbranded|generic|does not apply|n\/a|na|none|unknown|oem|see (?:photos|description))$/i;
function wordsIn(text, alias) {
  var t = ' ' + String(text == null ? '' : text).toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  return t.indexOf(' ' + String(alias).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ') >= 0;
}
function brandGroupOf(name) {
  for (var i = 0; i < BRAND_GROUPS.length; i++) for (var j = 0; j < BRAND_GROUPS[i].length; j++) if (wordsIn(name, BRAND_GROUPS[i][j])) return BRAND_GROUPS[i];
  return null;
}
/** The names (one maker) a sale title must carry, or null when the brand is not known. From the item's Brand first, else a known brand in its title. */
function brandNames(input, title) {
  var b = String(input && input.brand || '').trim();
  if (b && !NO_BRAND_RE.test(b)) {
    var g = brandGroupOf(b);
    if (g) return g.slice();
    var full = b.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(), first = full.split(' ')[0];
    // a two-word maker ("Hiranuma Sangyo", "Polk Audio") is also sold under its first word
    return [full].concat(full.indexOf(' ') > 0 && first.length >= 4 ? [first] : []).filter(Boolean);
  }
  var g2 = brandGroupOf(title);
  return g2 ? g2.slice() : null;
}
/** True when the sale's title carries the item's brand (or a name of the same maker). No known brand means no gate. */
function brandOk(query, saleTitle) {
  if (!query || !query.brandNames || !query.brandNames.length) return true;
  return query.brandNames.some(function (n) { return wordsIn(saleTitle, n); });
}
function brandOf(text) {
  var words = String(text || '').toLowerCase().split(/[^a-z]+/);
  for (var i = 0; i < words.length; i++) if (BRANDS.indexOf(words[i]) >= 0) return words[i] === 'hewlett' ? 'hp' : words[i];
  return '';
}
/** What the adapter being priced says about itself, from the record's specifics first, then its title. null unless brand and all three numbers are known. */
function adapterSpecOf(input, title, model, brand) {
  var fromText = parseAdapterSpec([title, model].join(' '));
  var w = num(input.watts) || fromText.watts, v = num(input.volts) || fromText.volts, a = num(input.amps) || fromText.amps;
  var b = brandOf(brand) || brandOf(title) || brandOf(model);
  return (b && w > 0 && v > 0 && a > 0) ? { brand: b, watts: w, volts: v, amps: a } : null;
}
function sameSpec(sale, spec) {
  var t = parseAdapterSpec(sale.title);
  var eq = function (x, y, tol) { return x > 0 && Math.abs(x - y) <= tol; };
  // all three, never watts alone. 4.62A and 4.6A are the same adapter; 19.5V and 19V are not.
  return brandOf(sale.title) === spec.brand && eq(t.watts, spec.watts, 0.5) && eq(t.volts, spec.volts, 0.05) && eq(t.amps, spec.amps, 0.03);
}

/**
 * One-click Seller Hub "Product Research" link, pre-filled with the keywords. It is a page a person opens; nothing is read from it.
 * (The URL shape is Seller Hub's own page, not an API; it is not covered by eBay's API docs.)
 */
function productResearchUrl(q, opts) {
  opts = opts || {};
  var end = opts.now || Date.now();
  var start = end - 365 * DAY_MS;
  return 'https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=' + encodeURIComponent(String(q || '').slice(0, 100))
    + '&dayRange=365&endDate=' + end + '&startDate=' + start + '&categoryId=0&offset=0&limit=50&tabName=SOLD&tz=America%2FLos_Angeles';
}

// ───────────────────────── Tier 1: the sold-history cache ─────────────────────────

function emptyCache() { return { version: 1, sales: {}, backfill: null, synced_at: null }; }
function saleKey(orderId, lineItemId) { return String(orderId) + '|' + String(lineItemId); }

/**
 * getOrders answer -> sale rows. The price is what the buyer actually agreed to pay for the item (lineItemCost, or
 * discountedLineItemCost when eBay discounted it) divided by the quantity: an accepted Best Offer is already in it.
 * `lookup(li)` may add what XRT knows locally (condition id, lot quantity); `skip(li)` drops protected SKUs.
 */
function ordersToSales(payload, lookup, skip) {
  var out = [];
  out.dropKeys = [];                                                       // order lines that are no longer a sale (cancelled or refunded later): removed from the cache
  ((payload && payload.orders) || []).forEach(function (order) {
    if (!order) return;
    var cancel = order.cancelStatus && order.cancelStatus.cancelState;
    var pay = String(order.orderPaymentStatus || '');
    var notSale = cancel === 'CANCELED' || cancel === 'CANCELLED' || (pay && !/^(PAID|PARTIALLY_REFUNDED)$/.test(pay));   // cancelled, unpaid, failed or fully refunded
    if (notSale) { (order.lineItems || []).forEach(function (li) { if (li) out.dropKeys.push(saleKey(order.orderId, li.lineItemId || li.legacyItemId)); }); return; }
    (order.lineItems || []).forEach(function (li) {
      if (!li) return;
      if (typeof skip === 'function' && skip(li)) return;
      var cost = (li.discountedLineItemCost && li.discountedLineItemCost.value) || (li.lineItemCost && li.lineItemCost.value);
      var qty = parseInt(li.quantity, 10) || 1;
      var total = num(cost);
      var adjusted = false;
      if (pay === 'PARTIALLY_REFUNDED') {
        // the price actually kept: take off what was refunded on this line; if the refund is not itemised the price is unknown, so it is not used
        var refunds = (li.refunds || []).reduce(function (a, r) { return a + num(r && r.amount && r.amount.value); }, 0);
        if (!(refunds > 0)) { out.dropKeys.push(saleKey(order.orderId, li.lineItemId || li.legacyItemId)); return; }
        total = total - refunds; adjusted = true;
      }
      if (!(total > 0)) return;
      var extra = (typeof lookup === 'function' ? lookup(li) : null) || {};
      var buy = buyerOf(order);
      var title = String(li.title || '');
      var lot = parseInt(extra.lotQuantity, 10) || pricing.lotCount({ title: title }) || 1;
      out.push({
        key: saleKey(order.orderId, li.lineItemId || li.legacyItemId), orderId: String(order.orderId || ''), itemId: String(li.legacyItemId || ''),
        sku: String(li.sku || ''), title: title, unit_price: round2(total / qty), qty: qty, lot: lot,
        sold_at: order.creationDate || '', condition_id: extra.conditionId ? parseInt(extra.conditionId, 10) : null,
        tokens: pricing.identityTokens({ listing: { title: title } }), adjusted: adjusted,
        buyer_username: buy.buyer_username, buyer_name: buy.buyer_name
      });
    });
  });
  return out;
}
/** The buyer's eBay user name and the ship-to name only (Fulfillment: order.buyer.username; shippingStep.shipTo.fullName, else buyer.buyerRegistrationAddress.fullName).
 *  No street address, phone or email is ever read. eBay may leave either blank (fullName is not returned for orders over 90 days old). */
function buyerOf(order) {
  var str = function (v) { return typeof v === 'string' ? v.trim().slice(0, 120) : ''; };
  var buyer = (order && order.buyer) || {};
  var fsi = (order && order.fulfillmentStartInstructions) || [];
  var shipTo = fsi[0] && fsi[0].shippingStep && fsi[0].shippingStep.shipTo;
  var name = str(shipTo && shipTo.fullName) || str(buyer.buyerRegistrationAddress && buyer.buyerRegistrationAddress.fullName);
  return { buyer_username: str(buyer.username), buyer_name: name };
}
/** Put sale rows into the cache. The same order line is never stored twice. Returns { added, duplicates, enriched }. */
function mergeSales(cache, sales) {
  cache.sales = cache.sales || {};
  var added = 0, dup = 0, enriched = 0;
  (sales && sales.dropKeys || []).forEach(function (k) { if (cache.sales[k]) { delete cache.sales[k]; } });
  (sales || []).forEach(function (s) {
    if (!s || !s.key) return;
    var old = cache.sales[s.key];
    if (old) {
      // a later partial refund corrects the stored price
      if (s.adjusted && old.unit_price !== s.unit_price) { s.buyer_username = s.buyer_username || old.buyer_username || ''; s.buyer_name = s.buyer_name || old.buyer_name || ''; cache.sales[s.key] = s; old = s; }
      // re-running the backfill fills in a buyer name the stored row lacks. Never counted as new, never overwrites a value already there.
      else {
        var filled = false;
        if (!old.buyer_username && s.buyer_username) { old.buyer_username = s.buyer_username; filled = true; }
        if (!old.buyer_name && s.buyer_name) { old.buyer_name = s.buyer_name; filled = true; }
        if (filled) enriched++;
      }
      dup++; return;
    }
    cache.sales[s.key] = s; added++;
  });
  var res = { added: added, duplicates: dup };
  if (enriched) res.enriched = enriched;                                   // only present when a stored row got a buyer name filled in
  return res;
}

/**
 * Paginated, idempotent pull of XRT's own orders into the cache.
 *   deps.fetchPage(pathAndQuery, cb(err, status, body))  GET against the Fulfillment API (the app's existing user token)
 *   deps.lookup / deps.skip                              see ordersToSales
 *   deps.save(cache)                                     called after every page, so a stopped job resumes where it left off
 * The window is fixed when the job starts (creationdate:[from..to]) so pages do not shift under it. Safe to run again: duplicates
 * are skipped by order line. `opts.resume` continues an unfinished job.
 */
function backfill(cache, deps, opts, done) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var limit = Math.min(PAGE_SIZE, opts.pageSize || PAGE_SIZE);
  var maxPages = opts.maxPages || 400;
  var bf = cache.backfill;
  var resume = opts.resume !== false && bf && bf.status === 'running' && bf.from && bf.to;
  if (!resume) {
    var days = Math.min(HISTORY_DAYS, opts.days || HISTORY_DAYS);
    bf = cache.backfill = { status: 'running', started_at: new Date(now).toISOString(), from: new Date(now - days * DAY_MS).toISOString(), to: new Date(now).toISOString(), offset: 0, pages: 0, added: 0, duplicates: 0, total: null, error: '' };
  }
  var pages = 0;
  (function next() {
    if (pages >= maxPages) { bf.status = 'running'; bf.error = 'stopped at the page limit; run again to continue'; deps.save && deps.save(cache); return done(null, bf); }
    var path = '/sell/fulfillment/v1/order?limit=' + limit + '&offset=' + bf.offset + '&filter=' + encodeURIComponent('creationdate:[' + bf.from + '..' + bf.to + ']');
    deps.fetchPage(path, function (err, status, body) {
      if (err || !(status >= 200 && status < 300) || !body) {
        bf.status = 'running'; bf.error = err ? String(err.message || err) : ('eBay answered HTTP ' + status);
        deps.save && deps.save(cache);
        return done(new Error(bf.error), bf);
      }
      var sales = ordersToSales(body, deps.lookup, deps.skip);
      var m = mergeSales(cache, sales);
      var got = (body.orders || []).length;
      bf.added += m.added; bf.duplicates += m.duplicates; bf.enriched = (bf.enriched || 0) + (m.enriched || 0); bf.pages++; pages++;
      if (typeof body.total === 'number') bf.total = body.total;
      bf.offset += got; bf.error = '';
      var finished = got === 0 || got < limit || (bf.total != null && bf.offset >= bf.total);
      if (finished) { bf.status = 'done'; bf.finished_at = new Date(now).toISOString(); cache.synced_at = new Date(now).toISOString(); }
      deps.save && deps.save(cache);
      if (finished) return done(null, bf);
      var delay = opts.delayMs == null ? 250 : opts.delayMs;
      delay ? setTimeout(next, delay) : setImmediate(next);
    });
  })();
}
/** Ongoing sync: only orders since the last sync (14 days of overlap, so later cancels and refunds are caught; the cache skips duplicates). */
function syncRecent(cache, deps, opts, done) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var since = cache.synced_at ? Math.max(Date.parse(cache.synced_at) - 14 * DAY_MS, now - HISTORY_DAYS * DAY_MS) : now - 30 * DAY_MS;
  var saved = cache.backfill;
  var tmp = { sales: cache.sales, backfill: null, synced_at: cache.synced_at };
  var realDeps = Object.assign({}, deps, { save: function () { deps.save && deps.save({ version: cache.version || 1, sales: tmp.sales, backfill: saved, synced_at: cache.synced_at }); } });
  var days = Math.max(1, Math.ceil((now - since) / DAY_MS));
  backfill(tmp, realDeps, { now: now, days: days, resume: false, delayMs: opts.delayMs == null ? 0 : opts.delayMs, pageSize: opts.pageSize }, function (err, bf) {
    cache.sales = tmp.sales;
    cache.backfill = saved;
    if (!err) cache.synced_at = tmp.synced_at;
    done(err, bf);
  });
}

/** Is a sale compatible with the item's condition? Returns { ok, hint }. Parts never mix with working; a blank own sale may be New (see blankOwnSaleMaybeNew). */
function conditionCheck(query, s) {
  var comp = { conditionId: s.condition_id, title: s.title, condition: '', ownHistory: true };
  var fam = pricing.compFamily(comp), ok, hint = '', blankNew = false;
  if (fam === 'unknown') {
    if (query.family === 'new') { ok = (query.conditionId === 1000 || query.conditionId === 1500) && pricing.blankOwnSaleMaybeNew(comp); blankNew = ok; }      // 1750 is priced as used by the grounded price, so it takes no blank sales as New
    else ok = query.family === 'used';          // a sale of unknown condition is used, or New when the title does not say otherwise (above)
  }
  else if (query.family === 'parts') ok = fam === 'parts';
  else if (query.family === 'new') ok = fam === 'new';
  else ok = fam === 'used';
  if (ok && fam === 'new' && !s.condition_id) hint = pricing.titleConditionHint(s.title);
  return { ok: ok, hint: hint, blankNew: blankNew };
}
/**
 * The sales that are this model, from the last two years. When the exact model has fewer than 3 sales and the item is a power supply with
 * a known brand, watts, volts and amps, sales of the same brand with all three of those numbers are added too ("matched by spec").
 */
function modelSales(cache, query, now) {
  now = now || Date.now();
  var all = Object.keys((cache && cache.sales) || {}).map(function (k) { return cache.sales[k]; }).filter(function (s) {
    if (!s || typeof s !== 'object' || !(num(s.unit_price) > 0)) return false;
    var t = Date.parse(s.sold_at);
    return isFinite(t) && t >= now - (HISTORY_DAYS + 1) * DAY_MS && t <= now + DAY_MS;
  });
  // A mixed-model lot ("1 Thunderbolt WD19TBS & 3 WD19S") is not N of this model, so it never prices a single or scales per unit.
  all = all.filter(function (s) { return !pricing.isMixedLot(s.title); });
  var exact = all.filter(function (s) { return matchesTokens(query, s.title) && brandOk(query, s.title) && !isAccessorySale(s, query); });
  var out = exact.map(function (s) { return { s: s, bySpec: false }; });
  // "Fewer than 3 exact-model sales" counts only the sales this item can use (its condition), so exact sales of another condition cannot block the fallback.
  var usableExact = exact.filter(function (s) { return conditionCheck(query, s).ok; }).length;
  if (usableExact < 3 && query.powerSupply && query.spec) {
    var have = {}; exact.forEach(function (s) { have[s.key || s.title] = 1; });
    all.forEach(function (s) {
      if (have[s.key || s.title] || isAccessorySale(s, query) || !sameSpec(s, query.spec) || !conditionCheck(query, s).ok) return;
      out.push({ s: s, bySpec: true });
    });
  }
  // Accessories the item has: "no power supply" prefers sales whose title says so; "with" prefers those that do not (needs 2 or more to switch).
  if (query.powerPref) {
    var noP = out.filter(function (c) { return polish.titleSaysNoPower(c.s.title); });
    var pick = query.powerPref === 'none' ? noP : out.filter(function (c) { return noP.indexOf(c) < 0; });
    if (pick.length >= 2 && pick.length < out.length) out = pick;
  }
  return out;
}
/**
 * Every sale of this model in the last two years, shaped like the comps the grounded pricer reads (it applies its own lot and condition
 * rules; each row carries its lot size). Own sales are true prices paid, so shipping is not added.
 */
function ownRowsForGrounding(cache, query, now) {
  if (!query || !query.tokens.length) return [];
  return modelSales(cache, query, now).map(function (c) {
    var s = c.s;
    return { title: s.title, itemId: s.itemId, soldDate: s.sold_at, price: s.unit_price, shipping: 0, freeShipping: true, condition: '', conditionId: s.condition_id || '', ownHistory: true,
      lot: saleLot(s), bySpec: c.bySpec };
  });
}
/** A sale's lot size: the one saved with it, or the one its title says when that is larger (older cached sales saved a multi-unit title as lot 1). */
function saleLot(s) { return Math.max(1, parseInt(s.lot, 10) || 1, pricing.lotCount({ title: s.title })); }
function lotLabel(n) { return n > 1 ? 'Lot of ' + n : 'single units'; }
/**
 * Close matches first. A sale matches when its title has the model, and the condition is compatible (parts vs working are never mixed;
 * a sale with no condition is used, unless its title says NOS / sealed / brand new / new open box, which makes it New).
 * Same lot size first. When there is none, sales of other lot sizes count, scaled per unit (price / their lot size), times the lot being
 * priced, with the usual 10% lot discount, and never above the best per-unit price times that lot. `level` is "exact" when every match has
 * a known condition, "close" otherwise, "scaled" for the per-unit case.
 */
function findOwnSolds(cache, query, opts) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var out = { count: 0, median: 0, low: 0, high: 0, from: '', to: '', level: 'none', rows: [], by_spec: 0, blank_as_new: 0, condition_from_title: [], note: '' };
  if (!query || !query.tokens.length) return out;                      // no model number: nothing is a close match
  var fromTitle = {};
  var cands = modelSales(cache, query, now).filter(function (c) {
    var chk = conditionCheck(query, c.s);
    if (chk.ok && chk.hint) c.hint = chk.hint;
    if (chk.ok && chk.blankNew) c.blankNew = true;
    return chk.ok;
  });
  var target = query.lot || 1;
  var lotOf = saleLot;
  var same = cands.filter(function (c) { return lotOf(c.s) === target; });
  var scaled = false, use = same;
  if (!same.length && target > 1) {
    // Another lot size: single sales first (the same rule the grounded price uses), else lots of other sizes scaled per unit.
    var others = cands.filter(function (c) { return lotOf(c.s) !== target; });
    var singles = others.filter(function (c) { return lotOf(c.s) === 1; });
    use = singles.length ? singles : others; scaled = use.length > 0;
  }
  if (!use.length) return out;
  use.forEach(function (c) { if (c.hint) fromTitle[c.hint] = 1; });
  var rows = use.map(function (c) { return c.s; });
  var known = rows.filter(function (s) { return s.condition_id; }).length;
  rows.sort(function (a, b) { return String(b.sold_at).localeCompare(String(a.sold_at)); });
  out.count = rows.length;
  out.from = dateOnly(Date.parse(rows[rows.length - 1].sold_at));
  out.to = dateOnly(Date.parse(rows[0].sold_at));
  out.by_spec = use.filter(function (c) { return c.bySpec; }).length;
  out.blank_as_new = use.filter(function (c) { return c.blankNew; }).length;
  out.condition_from_title = Object.keys(fromTitle);
  if (!scaled) {
    var prices = rows.map(function (s) { return s.unit_price; });
    out.median = round2(median(prices)); out.low = round2(Math.min.apply(null, prices)); out.high = round2(Math.max.apply(null, prices));
    out.level = known === rows.length ? 'exact' : 'close';
  } else {
    var per = rows.map(function (s) { return s.unit_price / lotOf(s); });
    var best = Math.max.apply(null, per), lo = Math.min.apply(null, per);
    var disc = 0.9;
    out.median = round2(Math.min(median(per) * target * disc, best * target));
    out.low = Math.min(out.median, round2(lo * target)); out.high = round2(best * target);
    out.level = 'scaled';
    var sizes = {}; rows.forEach(function (s) { sizes[lotOf(s)] = 1; });
    out.scaled = { n: rows.length, sizes: Object.keys(sizes).map(Number).sort(function (a, b) { return b - a; }), per_unit_low: round2(lo), per_unit_high: round2(best), target: target };
    out.note = 'Scaled per unit: ' + rows.length + ' sale' + (rows.length === 1 ? '' : 's') + ' of ' + out.scaled.sizes.map(lotLabel).join(' and ') + ' ($' + lo.toFixed(2) + (lo === best ? '' : '-$' + best.toFixed(2)) + ' each) x ' + target + ', minus 10% lot discount.';
  }
  out.rows = rows.slice(0, 8).map(function (s) { return { title: s.title, price: s.unit_price, lot: lotOf(s), sold_at: s.sold_at, itemId: s.itemId, condition_id: s.condition_id }; });
  return out;
}

// ───────────────────────── Tier 3: tightened Browse active asks ─────────────────────────

/**
 * Browse item_summary/search, tightened (filters per eBay's Browse API reference): the item's exact condition ids, the category when known
 * (category_ids), buyingOptions (only with a category id: eBay says that filter is defined at leaf-category level), United States items.
 * Without the buyingOptions filter Browse returns fixed-price listings only.
 */
var CONDITIONS = { parts: [7000], new: [1000, 1500, 1750], used: [3000, 4000, 5000, 6000] };
function activeAsksPath(query) {
  var filters = ['conditionIds:{' + CONDITIONS[query.family || 'used'].join('|') + '}', 'itemLocationCountry:US'];
  if (query.categoryId) filters.push('buyingOptions:{FIXED_PRICE|BEST_OFFER}');
  var p = '/buy/browse/v1/item_summary/search?q=' + encodeURIComponent(query.q) + '&limit=50&filter=' + encodeURIComponent(filters.join(','));
  if (query.categoryId) p += '&category_ids=' + encodeURIComponent(query.categoryId);
  return p;
}
/** Active listings -> a trimmed median of what is left after accessories, wrong lot sizes and far-below noise are dropped. */
function summarizeActives(body, query) {
  var rows = pricing.parseBrowseActives(body);
  var reviewed = pricing.reviewActiveList(rows, query.family === 'new' ? 'new' : 'used', { conditionId: query.conditionId, identityTokens: query.tokens, isLot: query.lot > 1, lotQty: query.lot, powerSupply: !!query.powerSupply }, 0);
  var kept = reviewed.filter(function (r) { return r.kept && r.total > 0; });
  var totals = kept.map(function (r) { return r.total; });
  var tm = trimmedMedian(totals);
  return { all_rows: rows, count: rows.length, kept: kept.length, ignored: reviewed.length - kept.length, median: tm.median, low: tm.low, high: tm.high, used_count: tm.count,
    rows: kept.slice(0, 8).map(function (r) { return { title: String(r.comp.title || '').slice(0, 120), total: r.total, itemId: r.comp.itemId, url: r.comp.url }; }) };
}

// ───────────────────────── Tier 2: the external sold-comps test hook ─────────────────────────

/** OFF unless BOTH SOLD_COMPS_API_URL and SOLD_COMPS_API_KEY are set. No eBay key is ever sent to it. */
function externalConfig(env) {
  env = env || process.env;
  var url = String(env.SOLD_COMPS_API_URL || '').trim(), key = String(env.SOLD_COMPS_API_KEY || '').trim();
  if (!url || !key) return null;
  return { url: url, key: key, usedForPrice: String(env.SOLD_COMPS_API_USE_FOR_PRICE || '') === '1' };
}
function pickPrice(r) {
  if (r == null) return 0;
  var v = r.sold_price != null ? r.sold_price : r.soldPrice != null ? r.soldPrice : r.price != null ? r.price : r.total != null ? r.total : r.value;
  if (v && typeof v === 'object') v = v.value != null ? v.value : v.amount;
  return num(v);
}
/** Parse whatever list the vendor returns ({results|items|sold|data|listings: [...]} or a bare array) into prices. */
function parseExternal(body) {
  var list = Array.isArray(body) ? body : (body && (body.results || body.items || body.sold || body.data || body.listings)) || [];
  if (!Array.isArray(list)) list = [];
  return list.map(pickPrice).filter(function (n) { return n > 0; });
}
/** deps.get(url, headers, cb(err, status, body)). Returns the isolated external_sold_test object, or null when the hook is off. */
function externalSoldTest(query, cfg, deps, now, cb) {
  if (!cfg) return cb(null, null);
  var sep = cfg.url.indexOf('?') >= 0 ? '&' : '?';
  var url = cfg.url + sep + 'q=' + encodeURIComponent(query.q) + '&limit=50';
  var stamp = new Date(now || Date.now()).toISOString();
  var finished = false;
  var timer = setTimeout(function () { if (!finished) { finished = true; cb(null, { median: null, low: null, high: null, count: 0, at: stamp, error: 'timed out' }); } }, 8000);
  deps.get(url, { Authorization: 'Bearer ' + cfg.key, 'X-API-Key': cfg.key, Accept: 'application/json' }, function (err, status, body) {
    if (finished) return;
    finished = true; clearTimeout(timer);
    if (err || !(status >= 200 && status < 300)) return cb(null, { median: null, low: null, high: null, count: 0, at: stamp, error: err ? String(err.message || err) : ('HTTP ' + status) });
    var prices = parseExternal(body);
    var tm = trimmedMedian(prices);
    cb(null, { median: prices.length ? tm.median : null, low: prices.length ? round2(Math.min.apply(null, prices)) : null, high: prices.length ? round2(Math.max.apply(null, prices)) : null, count: prices.length, at: stamp, error: '' });
  });
}

// ───────────────────────── the engine ─────────────────────────

/**
 * input: { title, brand, model, keywords, conditionId, categoryId, lotSize }
 * deps:  { soldCache: () => cache, fetchActives: (path, cb(err, status, body)), externalGet, env, now }
 * Fallback order: XRT own solds -> (external ONLY when its separate flag is on) -> active asks -> an explicit error or "no data" state.
 * `price` is null whenever nothing trustworthy was found: callers must show a manual-check state, never a default verdict.
 */
function priceFor(input, deps, cb) {
  deps = deps || {};
  var now = deps.now || Date.now();
  var query = buildQuery(input);
  var errors = [];
  var res = {
    query: query.q, family: query.family, lot: query.lot, price: null, source: SOURCE.NONE, source_label: LABEL.no_data, confidence: 'none',
    comp_summary: '', own: null, active: null, product_research_url: productResearchUrl(query.q, { now: now }), errors: errors, at: new Date(now).toISOString()
  };
  if (!query.q) { res.source = SOURCE.ERROR; res.source_label = LABEL.lookup_error; res.errors.push('nothing to search for'); res.comp_summary = 'Nothing to look up. Check by hand.'; return cb(null, res); }
  var cache = null;
  try { cache = deps.soldCache ? deps.soldCache() : null; } catch (e) { errors.push('sold history unreadable: ' + e.message); }
  res.own = findOwnSolds(cache, query, { now: now });
  var extCfg = externalConfig(deps.env);
  externalSoldTest(query, extCfg, { get: deps.externalGet }, now, function (e1, ext) {
    if (ext) res.external_sold_test = ext;                       // its own field; nothing below reads it unless the flag is on
    var finish = function (activeErr, activeBody) {
      if (activeErr) errors.push('active listings: ' + activeErr);
      else if (activeBody) { res.active = summarizeActives(activeBody, query); res.active_rows = res.active.all_rows; delete res.active.all_rows; }
      var own = res.own, act = res.active;
      if (own && own.count > 0) {
        res.price = own.median; res.source = SOURCE.OWN; res.source_label = LABEL.xrt_sold_history; res.confidence = own.count >= 3 ? 'ok' : 'low';
        res.comp_summary = own.level === 'scaled'
          ? own.note + ' ' + own.from + (own.from === own.to ? '' : ' to ' + own.to) + ', price ' + money(own.median) + '.'
          : own.count + ' of XRT\'s own sales (' + own.level + ' match), ' + own.from + (own.from === own.to ? '' : ' to ' + own.to) + ', $' + own.low.toFixed(2) + ' to $' + own.high.toFixed(2) + ', median ' + money(own.median) + '.';
        if (own.blank_as_new) res.comp_summary += ' ' + own.blank_as_new + ' sale' + (own.blank_as_new === 1 ? '' : 's') + ' with no condition recorded counted as New (eBay leaves it blank on New items).';
        if (own.by_spec) res.comp_summary += ' ' + own.by_spec + ' matched by spec (brand, watts, volts, amps).';
        if (own.condition_from_title && own.condition_from_title.length) res.comp_summary += ' Condition from title (' + own.condition_from_title.join(', ') + ').';
      } else if (extCfg && extCfg.usedForPrice && ext && ext.median > 0 && !ext.error) {
        res.price = ext.median; res.source = SOURCE.EXTERNAL_FLAGGED; res.source_label = LABEL.external_sold_flagged; res.confidence = 'low';
        res.comp_summary = 'External test source: ' + ext.count + ' sales, median ' + money(ext.median) + '. XRT has no sales of this yet.';
      } else if (act && act.used_count > 0 && act.median > 0) {
        res.price = act.median; res.source = SOURCE.ACTIVE; res.source_label = LABEL.active_asks; res.confidence = 'low';
        res.comp_summary = 'No XRT sales of this yet. ' + act.used_count + ' active asks (not sales), trimmed median ' + money(act.median) + ', ' + money(act.low) + ' to ' + money(act.high) + (act.ignored ? '; ' + act.ignored + ' ignored as accessories or wrong lot size.' : '.');
      } else if (errors.length) {
        res.source = SOURCE.ERROR; res.source_label = LABEL.lookup_error; res.confidence = 'none';
        res.comp_summary = 'Price lookup failed (' + errors.join('; ') + '). Check by hand with Product Research.';
      } else {
        res.source = SOURCE.NONE; res.source_label = LABEL.no_data; res.confidence = 'none';
        res.comp_summary = 'No sales of this in XRT history and no matching active listings. Check by hand with Product Research.';
      }
      cb(null, res);
    };
    if (!deps.fetchActives || deps.skipActive) return finish(deps.skipActive ? '' : 'no eBay connection', null);
    var timedOut = false;
    var t = setTimeout(function () { timedOut = true; finish('timed out', null); }, deps.activeTimeoutMs || 9000);
    deps.fetchActives(activeAsksPath(query), function (err, status, body) {
      if (timedOut) return;
      clearTimeout(t);
      if (err) return finish(String(err.message || err), null);
      if (!(status >= 200 && status < 300)) return finish('eBay answered HTTP ' + status, null);
      finish('', body || {});
    });
  });
}

/** The scanner's verdict. A price decides KEEP / LOT / RECYCLE; no trustworthy price is CHECK (a person looks), never KEEP. */
function scanVerdict(result, sellThreshold, lotThreshold) {
  var sell = num(sellThreshold) || 30, lot = num(lotThreshold) || 8;
  if (!result || !(result.price > 0) || result.source === SOURCE.ERROR || result.source === SOURCE.NONE) return 'CHECK';
  if (result.price >= sell) return result.source === SOURCE.ACTIVE ? 'CHECK' : 'KEEP';      // asks are a ceiling, never proof of a sale
  if (result.price < lot) return 'RECYCLE';
  return 'LOT';
}

module.exports = {
  brandOk: brandOk, brandNames: brandNames,
  stripCpu: stripCpu, SOURCE: SOURCE, LABEL: LABEL, HISTORY_DAYS: HISTORY_DAYS, PAGE_SIZE: PAGE_SIZE,
  buildQuery: buildQuery, parseAdapterSpec: parseAdapterSpec, parseOutputSpec: parseOutputSpec, productResearchUrl: productResearchUrl, emptyCache: emptyCache, saleKey: saleKey,
  buyerOf: buyerOf, ordersToSales: ordersToSales, mergeSales: mergeSales, backfill: backfill, syncRecent: syncRecent, findOwnSolds: findOwnSolds,
  activeAsksPath: activeAsksPath, ownRowsForGrounding: ownRowsForGrounding, summarizeActives: summarizeActives, trimmedMedian: trimmedMedian,
  externalConfig: externalConfig, parseExternal: parseExternal, externalSoldTest: externalSoldTest,
  priceFor: priceFor, scanVerdict: scanVerdict
};
