'use strict';
var packageRevise = require('./xrt-package-revise');   // the one protected-SKU check (3099/3099-B1/3100/3100-B1)
// Seller tools: best-offer auto-accept, stale stock, orders, markdown drafts,
// payouts, promoted-listing suggestions, and a read-only multi-quantity
// shipping check. No network here — callers pass in a client.
// The shipping check only reads GetMyeBaySelling, GetItem, and GetItemShipping.
// Snapshot restore is the disk exception: it reads one pre-clear tar and writes
// only the SKU folders named by the caller. It does not overwrite photo files
// that are already on disk. Nothing here revises a live listing by itself.
var tradingUsage = require('./xrt-trading-usage');
var weightRule = require('./xrt-weight-rule');

var MARKDOWN_PERCENTS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80];

function defaultSettings(opts){
  opts = opts || {};
  var floorDollar = parseFloat(opts.min_threshold);
  if(!(floorDollar > 0)) floorDollar = 30;
  return {
    best_offer_accept_pct: 80,
    floor_pct: 40,
    min_threshold: floorDollar,
    markdown_tiers: [
      { start_day: 7, end_day: 13, percent_off: 25, action: 'markdown' },
      { start_day: 14, end_day: 20, percent_off: 35, action: 'markdown' },
      { start_day: 21, end_day: 34, percent_off: 45, action: 'markdown' },
      { start_day: 35, end_day: null, percent_off: null, action: 'decide' }
    ],
    item_overrides: {},
    unsupported_categories: [],
    photo_keep_days: 30,
    snapshot_keep_days: 14,
    supplies_per_order: 1.5,
    auto_sync: false
  };
}
function keepDays(n, fallback){
  var x = parseInt(n, 10);
  if(!(x >= 1) || x > 3650) return fallback;
  return x;
}

function clampPct(n, fallback){
  var x = parseFloat(n);
  if(!(x > 0) || x > 99) return fallback;
  return Math.round(x * 10) / 10;
}

function normalizeSettings(raw, opts){
  var base = defaultSettings(opts);
  raw = raw || {};
  base.best_offer_accept_pct = clampPct(raw.best_offer_accept_pct, 80);
  base.floor_pct = clampPct(raw.floor_pct, 40);
  var min = parseFloat(raw.min_threshold);
  base.min_threshold = (min > 0) ? Math.round(min * 100) / 100 : base.min_threshold;
  var tiers = Array.isArray(raw.markdown_tiers) ? raw.markdown_tiers : base.markdown_tiers;
  var clean = [];
  tiers.forEach(function(tier){
    var start = parseInt(tier && tier.start_day, 10);
    if(!(start >= 0)) return;
    var endRaw = tier.end_day;
    var end = (endRaw === null || endRaw === '' || typeof endRaw === 'undefined') ? null : parseInt(endRaw, 10);
    if(end !== null && !(end >= start)) return;
    var action = String(tier.action || '') === 'decide' || tier.percent_off === null || tier.percent_off === '' ? 'decide' : 'markdown';
    var pct = action === 'decide' ? null : clampPct(tier.percent_off, null);
    if(action === 'markdown' && pct == null) return;
    clean.push({ start_day: start, end_day: end, percent_off: pct, action: action });
  });
  if(!clean.length) clean = defaultSettings(opts).markdown_tiers;
  clean.sort(function(a, b){ return a.start_day - b.start_day; });
  base.markdown_tiers = clean;
  base.item_overrides = {};
  var overs = raw.item_overrides || {};
  Object.keys(overs).forEach(function(id){
    var key = String(id).replace(/\D/g, '');
    var pct = clampPct(overs[id], null);
    if(key && pct != null) base.item_overrides[key] = pct;
  });
  base.unsupported_categories = [];
  (raw.unsupported_categories || []).forEach(function(id){
    var key = String(id).replace(/\D/g, '');
    if(key && base.unsupported_categories.indexOf(key) < 0) base.unsupported_categories.push(key);
  });
  base.photo_keep_days = keepDays(raw.photo_keep_days, 30);
  base.snapshot_keep_days = keepDays(raw.snapshot_keep_days, 14);
  var supplies = parseFloat(raw.supplies_per_order);
  base.supplies_per_order = (isFinite(supplies) && supplies >= 0 && supplies <= 100) ? Math.round(supplies * 100) / 100 : 1.5;
  base.auto_sync = raw.auto_sync === true || raw.auto_sync === 'true' || raw.auto_sync === 'on';
  return base;
}

function moneyRound(n){
  return Math.round(Number(n) * 100) / 100;
}
function percentOf(price, pct){
  var cents = Math.round(Number(price) * 100);
  return Math.round(cents * Number(pct) / 100) / 100;
}
function moneyText(n){
  return (Math.round(Number(n) * 100) / 100).toFixed(2);
}
function xmlEscape(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function htmlEscape(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The first line of every confirm that can change more than one live eBay listing. N comes from the real list. */
function liveCountHeader(n){ n = Number(n) || 0; return 'This will change ' + n + ' live eBay listing' + (n === 1 ? '' : 's'); }
/** Which active listings the auto-accept run would actually send a revise for (not an unsupported category, and a price to work from). */
/** Which part of a settings save touches live listings: the auto-accept percent or an item override changed, or the automatic sync is being turned on. */
function liveSettingsChange(oldS, newS){
  oldS = normalizeSettings(oldS); newS = normalizeSettings(newS);
  return {
    offer: oldS.best_offer_accept_pct !== newS.best_offer_accept_pct || JSON.stringify(oldS.item_overrides) !== JSON.stringify(newS.item_overrides),
    syncOn: !oldS.auto_sync && newS.auto_sync
  };
}
function bestOfferPlan(items, settings){
  settings = normalizeSettings(settings);
  var unsupported = settings.unsupported_categories || [];
  return (items || []).filter(function(item){
    if(packageRevise.isProtectedSku(item.sku)) return false;
    var cat = String(item.categoryId || '');
    if(cat && unsupported.indexOf(cat) >= 0) return false;
    return !!acceptPriceFor({ itemId: item.itemId, price: item.price, best_offer_accept_pct: item.best_offer_accept_pct, listing: { suggested_price: item.price } }, settings);
  });
}
function acceptPriceFor(record, settings){
  settings = normalizeSettings(settings);
  record = record || {};
  var listing = record.listing || {};
  var bin = Number(listing.suggested_price || record.price || record.currentPrice || 0);
  var itemId = String(record.ebay_item_id || record.itemId || '').replace(/\D/g, '');
  var pct = settings.best_offer_accept_pct;
  var source = 'global';
  if(record.best_offer_accept_pct != null && record.best_offer_accept_pct !== ''){
    pct = Number(record.best_offer_accept_pct);
    source = 'item';
  } else if(itemId && settings.item_overrides[itemId] != null){
    pct = Number(settings.item_overrides[itemId]);
    source = 'item';
  }
  if(!(bin > 0) || !(pct > 0)) return null;
  return { amount: percentOf(bin, pct), pct: pct, source: source, bin: moneyRound(bin) };
}

function bestOfferXml(amount){
  var bits = '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>';
  if(!(amount > 0)) return bits;
  return bits + '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + moneyText(amount) + '</BestOfferAutoAcceptPrice></ListingDetails>';
}

function reviseCallName(){
  // ReviseItem accepts Best Offer on fixed-price listings. ReviseFixedPriceItem
  // can acknowledge the call and leave Best Offer untouched.
  return 'ReviseItem';
}

function reviseAutoAcceptXml(itemId, amount, listingType){
  var call = reviseCallName(listingType);
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + call + 'Request xmlns="urn:ebay:apis:eBLBaseComponents"><Item><ItemID>'
    + xmlEscape(itemId) + '</ItemID>' + bestOfferXml(amount) + '</Item></' + call + 'Request>';
}

function revisePriceXml(itemId, bin, amount, listingType, skipOffer){
  var call = reviseCallName(listingType);
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + call + 'Request xmlns="urn:ebay:apis:eBLBaseComponents"><Item><ItemID>'
    + xmlEscape(itemId) + '</ItemID><StartPrice currencyID="USD">' + moneyText(bin) + '</StartPrice>'
    + (skipOffer ? '' : bestOfferXml(amount)) + '</Item></' + call + 'Request>';
}

function bestOfferUnsupported(body){
  var text = String(body || '').toLowerCase();
  return /best offer|auto-accept|auto accept|not allowed for this category|21916690|21916626/.test(text);
}
function tradingOk(body){
  var ack = (String(body || '').match(/<Ack>([^<]*)<\/Ack>/) || [])[1] || '';
  return ack === 'Success' || ack === 'Warning';
}

function ageDays(start, now){
  var t = Date.parse(start || '');
  if(isNaN(t)) return 0;
  var days = Math.floor(((now || Date.now()) - t) / 86400000);
  return days > 0 ? days : 0;
}
function tierForAge(days, tiers){
  var found = null;
  (tiers || []).forEach(function(tier){
    if(days < tier.start_day) return;
    if(tier.end_day != null && days > tier.end_day) return;
    if(!found || tier.start_day >= found.start_day) found = tier;
  });
  return found;
}
function tierLabel(tier){
  if(!tier) return 'New';
  var span = tier.end_day == null ? (tier.start_day + '+ days') : (tier.start_day + '-' + tier.end_day + ' days');
  if(tier.action === 'decide') return span + ' — decide list';
  return span + ' — ' + tier.percent_off + '% off';
}

function staleRows(items, settings, now){
  settings = normalizeSettings(settings);
  return (items || []).map(function(item){
    var days = ageDays(item.startTime, now);
    var tier = tierForAge(days, settings.markdown_tiers);
    return {
      itemId: item.itemId || '',
      sku: item.sku || '',
      title: item.title || '',
      age_days: days,
      bucket: tierLabel(tier),
      action: tier ? tier.action : 'none',
      watchers: parseInt(item.watchers, 10) || 0,
      price: moneyRound(item.price || 0),
      quantity: parseInt(item.quantity, 10) || 0
    };
  }).sort(function(a, b){ return b.age_days - a.age_days; });
}

function csvCell(value){
  var s = String(value == null ? '' : value);
  if(/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function staleCsv(rows){
  var head = ['item_id', 'sku', 'title', 'age_days', 'bucket', 'watchers', 'price', 'quantity', 'action'];
  var lines = [head.join(',')];
  (rows || []).forEach(function(row){
    lines.push([row.itemId, row.sku, row.title, row.age_days, row.bucket, row.watchers, moneyText(row.price), row.quantity, row.action].map(csvCell).join(','));
  });
  return lines.join('\n') + '\n';
}

function snapMarkdownPercent(pct){
  var n = Number(pct);
  var best = MARKDOWN_PERCENTS[0];
  var dist = Math.abs(n - best);
  MARKDOWN_PERCENTS.forEach(function(p){
    var d = Math.abs(n - p);
    if(d < dist || (d === dist && p < best)){ best = p; dist = d; }
  });
  return best;
}

function markdownQuote(current, original, percentOff, settings){
  settings = normalizeSettings(settings);
  var ebayPct = snapMarkdownPercent(percentOff);
  var cur = moneyRound(current);
  var orig = moneyRound(original > 0 ? original : current);
  var floor = Math.max(settings.min_threshold, percentOf(orig, settings.floor_pct));
  floor = moneyRound(floor);
  if(!(cur > floor)) return { include: false, reason: 'already at the floor', floor: floor, ebay_percent: ebayPct };
  var sale = percentOf(cur, 100 - ebayPct);
  if(sale < floor) return { include: false, reason: ebayPct + '% off would go under the floor ($' + moneyText(floor) + ')', floor: floor, ebay_percent: ebayPct, price: sale };
  return { include: true, price: sale, floor: floor, ebay_percent: ebayPct, requested_percent: Number(percentOff) };
}

function markdownPlan(items, settings, now){
  settings = normalizeSettings(settings);
  var groups = {};
  var decide = [];
  var held = [];
  (items || []).forEach(function(item){
    if(packageRevise.isProtectedSku(item.sku)) return;
    var days = ageDays(item.startTime, now);
    var tier = tierForAge(days, settings.markdown_tiers);
    if(!tier) return;
    if(tier.action === 'decide' || tier.percent_off == null){ decide.push(item); return; }
    var quote = markdownQuote(item.price, item.originalPrice || item.price, tier.percent_off, settings);
    if(!quote.include){ held.push({ itemId: item.itemId, title: item.title, reason: quote.reason }); return; }
    var key = String(quote.ebay_percent);
    if(!groups[key]) groups[key] = [];
    groups[key].push({ itemId: String(item.itemId), title: item.title || '', price: item.price, salePrice: quote.price, percent: quote.ebay_percent });
  });
  return { groups: groups, decide: decide, held: held };
}

function draftBodies(plan, now){
  var start = new Date((now || Date.now()) + 2 * 86400000);
  var end = new Date(start.getTime() + 7 * 86400000);
  var bodies = [];
  Object.keys(plan.groups || {}).forEach(function(pct){
    var rows = plan.groups[pct];
    for(var i = 0; i < rows.length; i += 200){
      var slice = rows.slice(i, i + 200);
      bodies.push({
        name: 'XRT ' + pct + '% off ' + start.toISOString().slice(0, 10),
        description: 'Draft only. Kendall approves before this goes live.',
        marketplaceId: 'EBAY_US',
        promotionStatus: 'DRAFT',
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        autoSelectFutureInventory: false,
        selectedInventoryDiscounts: [{
          ruleOrder: 1,
          discountBenefit: { percentageOffItem: String(pct) },
          inventoryCriterion: {
            inventoryCriterionType: 'INVENTORY_BY_VALUE',
            listingIds: slice.map(function(row){ return String(row.itemId); })
          }
        }]
      });
    }
  });
  return bodies;
}

function liveMarkdownBody(draftBody, now){
  var body = JSON.parse(JSON.stringify(draftBody || {}));
  body.promotionStatus = 'SCHEDULED';
  var start = Date.parse(body.startDate || '');
  var t = now || Date.now();
  if(!(start > t + 60000)) body.startDate = new Date(t + 60 * 60 * 1000).toISOString();
  return body;
}

function promotionIdFromLocation(loc){
  var m = String(loc || '').match(/item_price_markdown\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

function moneyValue(node){
  if(node == null) return 0;
  if(typeof node === 'number') return node;
  if(typeof node === 'string') return parseFloat(node) || 0;
  if(typeof node.value !== 'undefined') return parseFloat(node.value) || 0;
  return 0;
}

function weekBounds(anchor){
  var instant;
  if(typeof anchor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(anchor)){
    // A date from the week picker is a Pacific calendar day, not UTC midnight.
    instant = new Date(anchor + 'T20:00:00.000Z');
  } else {
    instant = anchor ? new Date(anchor) : new Date();
  }
  if(isNaN(instant.getTime())) instant = new Date();
  var fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' });
  var parts = {};
  fmt.formatToParts(instant).forEach(function(p){ parts[p.type] = p.value; });
  var map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  var wd = map[parts.weekday] || 0;
  var utcGuess = Date.UTC(+parts.year, +parts.month - 1, +parts.day);
  // Settlement week is Monday through Sunday, labeled by the Sunday it ends on.
  var back = wd === 0 ? 6 : (wd - 1);
  var monday = new Date(utcGuess - back * 86400000);
  function ymd(d){
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  var sunday = new Date(monday.getTime() + 6 * 86400000);
  var end = new Date(sunday.getTime() + 86400000);
  return { label: ymd(sunday), startYmd: ymd(monday), endYmd: ymd(end), timeZone: 'America/Los_Angeles' };
}
function pacificDay(iso){
  var t = Date.parse(iso || '');
  if(isNaN(t)) return '';
  var fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
  var parts = {};
  fmt.formatToParts(new Date(t)).forEach(function(p){ parts[p.type] = p.value; });
  return parts.year + '-' + parts.month + '-' + parts.day;
}
function inPacificWeek(iso, bounds){
  var day = pacificDay(iso);
  return !!day && day >= bounds.startYmd && day < bounds.endYmd;
}
function financesWindow(bounds){
  var from = new Date(bounds.startYmd + 'T00:00:00.000Z');
  from.setUTCDate(from.getUTCDate() - 1);
  var to = new Date(bounds.endYmd + 'T00:00:00.000Z');
  to.setUTCDate(to.getUTCDate() + 2);
  return { from: from.toISOString(), to: to.toISOString() };
}
function financesHost(environment){
  return environment === 'sandbox' ? 'apiz.sandbox.ebay.com' : 'apiz.ebay.com';
}

function summarizeWeek(payouts, transactions){
  var out = {
    payouts: 0, payout_count: 0, sales: 0, fees: 0, refunds: 0, labels: 0, ad_fees: 0, non_sale: 0,
    verify: 'Verify these numbers against Seller Hub for the first few weeks.'
  };
  function addPayoutFee(node){
    (node && (node.fees || node.marketplaceFees) || []).forEach(function(f){
      var kind = String(f.feeType || '') + ' ' + String(f.feeMemo || '');
      if(/PAYOUT/i.test(kind)) out.non_sale += Math.abs(moneyValue(f.amount));
    });
  }
  (payouts || []).forEach(function(p){
    if(p.payoutStatus && p.payoutStatus !== 'SUCCEEDED') return;
    out.payouts += moneyValue(p.amount);
    out.payout_count++;
    addPayoutFee(p);
  });
  (transactions || []).forEach(function(t){
    var type = String(t.transactionType || '');
    var amt = Math.abs(moneyValue(t.amount));
    if(type === 'SALE'){
      out.sales += moneyValue(t.totalFeeBasisAmount || t.amount);
      var lineFees = [];
      (t.orderLineItems || []).forEach(function(li){ (li.marketplaceFees || []).forEach(function(f){ lineFees.push(f); }); });
      if(lineFees.length){
        lineFees.forEach(function(f){
          var fv = Math.abs(moneyValue(f.amount));
          if(f.feeType === 'AD_FEE') out.ad_fees += fv;
          else out.fees += fv;
        });
      } else {
        out.fees += Math.abs(moneyValue(t.totalFeeAmount));
      }
    } else if(type === 'REFUND'){
      out.refunds += amt;
    } else if(type === 'SHIPPING_LABEL'){
      out.labels += amt;
    } else if(type === 'NON_SALE_CHARGE' || /PAYOUT/i.test(String(t.feeType || '')) || /express payout|instant payout/i.test(String(t.transactionMemo || ''))){
      var ad = t.feeType === 'AD_FEE';
      (t.fees || t.marketplaceFees || []).forEach(function(f){ if(f.feeType === 'AD_FEE') ad = true; });
      if(ad && type === 'NON_SALE_CHARGE') out.ad_fees += amt;
      else out.non_sale += amt;
    }
  });
  ['payouts', 'sales', 'fees', 'refunds', 'labels', 'ad_fees', 'non_sale'].forEach(function(k){ out[k] = moneyRound(out[k]); });
  return out;
}

function ordersFromFulfillment(payload){
  var out = [];
  ((payload && payload.orders) || []).forEach(function(order){
    (order.lineItems || []).forEach(function(li){
      var start = (order.fulfillmentStartInstructions || [])[0] || {};
      var ship = (li.lineItemFulfillmentInstructions && li.lineItemFulfillmentInstructions.shipByDate) || start.shipByDate || '';
      out.push({
        orderId: order.orderId || '',
        title: li.title || '',
        sku: li.sku || '',
        itemId: li.legacyItemId || '',
        qty: li.quantity || 1,
        price: moneyRound(moneyValue(li.lineItemCost || (order.pricingSummary && order.pricingSummary.total))),
        shipBy: ship,
        soldAt: order.creationDate || ''
      });
    });
  });
  return out;
}
function mergeOrders(existing, incoming){
  var map = {};
  (existing || []).concat(incoming || []).forEach(function(row){
    if(!row || !row.orderId) return;
    var key = row.orderId + '|' + (row.itemId || row.sku || row.title);
    map[key] = row;
  });
  return Object.keys(map).map(function(k){ return map[k]; }).sort(function(a, b){
    return Date.parse(b.soldAt || 0) - Date.parse(a.soldAt || 0);
  });
}
function ordersSince(orders, since){
  var t = Date.parse(since || '');
  if(isNaN(t)) return (orders || []).slice();
  return (orders || []).filter(function(row){ return Date.parse(row.soldAt || '') >= t; });
}

// eBay's Marketing API v1 createReportTask: "Multiple value support for the fundingModels array has been
// deprecated" and a two-value array is refused with HTTP 400 error 35124. So one report is asked for per
// funding model, each with only the metrics that belong to it. LISTING_PERFORMANCE_REPORT does not include
// the ad rate. listing_title is an annotation on listing_id, not a metric.
// eBay's "Promoted Listings reporting" page (Listing Performance report, priority strategy) requires the
// dimensions listing_id, ad_group_id and campaign_id for COST_PER_CLICK (error 35119 without them), and refuses
// ad_group_id for COST_PER_SALE (error 35123). So the dimensions belong to the funding model too. A CPC file has
// one row per listing x ad group x campaign; pullPromoted rolls those up to one row per listing.
var PROMOTED_MODELS = [
  { key: 'CPS', funding: 'COST_PER_SALE', label: 'Cost Per Sale (CPS)',
    dimensions: [
      { dimensionKey: 'listing_id', annotationKeys: ['listing_title'] },
      { dimensionKey: 'campaign_id' }
    ],
    metrics: ['impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount', 'ctr', 'avg_cost_per_sale'] },
  { key: 'CPC', funding: 'COST_PER_CLICK', label: 'Cost Per Click (CPC)',
    dimensions: [
      { dimensionKey: 'listing_id', annotationKeys: ['listing_title'] },
      { dimensionKey: 'ad_group_id' },
      { dimensionKey: 'campaign_id' }
    ],
    metrics: ['cpc_impressions', 'cpc_clicks', 'cpc_ctr', 'cpc_attributed_sales',
      'cpc_ad_fees_listingsite_currency', 'cpc_ad_fees_payout_currency',
      'cpc_sale_amount_listingsite_currency', 'cpc_sale_amount_payout_currency'] }
];
function promotedModel(key){
  for(var i = 0; i < PROMOTED_MODELS.length; i++){ if(PROMOTED_MODELS[i].key === key) return PROMOTED_MODELS[i]; }
  return PROMOTED_MODELS[0];
}
// dateTo is a few minutes before now so eBay can never see it as a future date (error 35103).
var PROMOTED_END_LAG_MS = 5 * 60 * 1000;
function reportTaskBody(now, modelKey){
  var model = promotedModel(modelKey || 'CPS');
  var end = new Date((now == null ? Date.now() : now) - PROMOTED_END_LAG_MS);
  var start = new Date(end.getTime() - 7 * 86400000);
  return {
    reportType: 'LISTING_PERFORMANCE_REPORT',
    marketplaceId: 'EBAY_US',
    dateFrom: start.toISOString(),
    dateTo: end.toISOString(),
    fundingModels: [model.funding],
    dimensions: JSON.parse(JSON.stringify(model.dimensions)),
    metricKeys: model.metrics.slice(),
    reportFormat: 'TSV_GZIP'
  };
}
function promotedLog(msg){
  console.log('[PROMOTED] ' + msg);
}
function decodeReportBody(body){
  var buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body == null ? '' : body), 'utf8');
  if(buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b){
    try { buf = require('zlib').gunzipSync(buf); } catch(e){ return ''; }
  }
  return buf.toString('utf8');
}
function promotedTaskFresh(saved, now){
  if(!saved || !saved.pending || !saved.taskId || saved.failed) return false;
  var at = Date.parse(saved.at || '');
  if(isNaN(at)) return false;
  var age = (now || Date.now()) - at;
  return age >= 0 && age <= 2 * 60 * 60 * 1000;
}
function unquoteField(raw){
  var s = String(raw == null ? '' : raw).trim();
  if(s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  if(s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"'){
    s = s.slice(1, -1).replace(/""/g, '"');
  }
  return s.trim();
}
function headerKey(raw){
  return unquoteField(raw).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
function reportAmount(raw){
  if(raw == null) return null;
  var s = unquoteField(raw);
  if(!s || s === '--' || /^n\/?a$/i.test(s)) return null;
  var neg = /^\(.*\)$/.test(s);
  s = s.replace(/[()]/g, '').replace(/[$£€¥]/g, '').replace(/,/g, '').replace(/[a-zA-Z]/g, '').trim();
  if(!s || s === '-' || s === '.' || s === '-.' || s === '+') return null;
  var n = parseFloat(s);
  if(!isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}
function sumReportAmounts(row, names){
  var any = false;
  var sum = 0;
  names.forEach(function(name){
    if(!row || row[name] == null || row[name] === '') return;
    var n = reportAmount(row[name]);
    if(n == null) return;
    any = true;
    sum += n;
  });
  return any ? sum : null;
}
function firstReportAmount(row, names){
  for(var i = 0; i < names.length; i++){
    if(!row || row[names[i]] == null || row[names[i]] === '') continue;
    var n = reportAmount(row[names[i]]);
    if(n != null) return n;
  }
  return null;
}
function addReportAmounts(a, b){
  if(a == null && b == null) return null;
  return (a == null ? 0 : a) + (b == null ? 0 : b);
}
function parseReportTsv(text){
  var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(function(line){ return line.trim(); });
  var rows = [];
  if(lines.length < 1){ rows.headers = []; return rows; }
  var heads = lines[0].split('\t').map(headerKey);
  if(lines.length < 2){ rows.headers = heads; return rows; }
  function pick(row, names){
    for(var i = 0; i < names.length; i++){
      if(row[names[i]] != null && row[names[i]] !== '') return row[names[i]];
    }
    return '';
  }
  lines.slice(1).forEach(function(line){
    var cols = line.split('\t');
    var row = {};
    heads.forEach(function(h, i){ if(h) row[h] = unquoteField(cols[i] || ''); });
    var rateRaw = pick(row, ['ad_rate']);
    var rate = rateRaw === '' ? null : reportAmount(rateRaw);
    var parsed = {
      itemId: pick(row, ['listing_id', 'item_id', 'listingid']),
      title: pick(row, ['listing_title', 'title', 'campaign_name']),
      // The listing-site and payout-currency columns are the same money in two currencies, so only the first one
      // present is counted (adding both double counts). A CPS column and a CPC column are different money: added.
      ad_fees: addReportAmounts(firstReportAmount(row, ['cpc_ad_fees_listingsite_currency', 'cpc_ad_fees_payout_currency']), firstReportAmount(row, ['ad_fees', 'ad_fee', 'spend'])),
      attributed_sales: addReportAmounts(firstReportAmount(row, ['cpc_sale_amount_listingsite_currency', 'cpc_sale_amount_payout_currency']), firstReportAmount(row, ['sale_amount', 'attributed_sales'])),
      clicks: sumReportAmounts(row, ['cpc_clicks', 'clicks']),
      impressions: sumReportAmounts(row, ['cpc_impressions', 'impressions']),
      ad_rate: rate
    };
    if(parsed.itemId || parsed.title) rows.push(parsed);
  });
  rows.headers = heads;
  return rows;
}
function amountOrNull(value){
  if(value == null || value === '') return null;
  if(typeof value === 'number') return isFinite(value) ? value : null;
  return reportAmount(value);
}
function knownRate(row){
  if(!row || row.ad_rate == null || row.ad_rate === '') return { known: false, rate: null };
  var n = typeof row.ad_rate === 'number' ? row.ad_rate : reportAmount(row.ad_rate);
  if(n == null || !isFinite(n)) return { known: false, rate: null };
  return { known: true, rate: Math.abs(n) };
}
var PROMOTED_NUMBERS_MISSING = 'The numbers did not come through from eBay';
function suggestAdChanges(rows){
  var list = rows || [];
  var anyMoney = false;
  list.forEach(function(row){
    var fee = amountOrNull(row && row.ad_fees);
    var sales = amountOrNull(row && row.attributed_sales);
    if((fee != null && fee !== 0) || (sales != null && sales !== 0)) anyMoney = true;
  });
  var blank = list.length > 0 && !anyMoney;
  return list.map(function(row){
    row = row || {};
    var fee = amountOrNull(row.ad_fees);
    var sale = amountOrNull(row.attributed_sales);
    var spend = Math.abs(fee == null ? 0 : fee);
    var sales = Math.abs(sale == null ? 0 : sale);
    var rateInfo = knownRate(row);
    var rate = rateInfo.known ? rateInfo.rate : null;
    var next = null;
    var text = 'Check the rate in Seller Hub.';
    if(blank){
      text = PROMOTED_NUMBERS_MISSING;
    } else if(!rateInfo.known){
      if(sales <= 0 && spend >= 5){
        text = 'This promoted item spent $' + moneyText(spend) + ' and has not sold. Consider pausing it in Seller Hub. Check the rate in Seller Hub.';
      } else if(sales > 0 && spend / sales >= 0.3){
        text = 'Ad fees are high next to the sales they brought. Check the rate in Seller Hub.';
      } else if(sales > 0 && spend / sales < 0.1){
        text = 'This one is paying for itself. Check the rate in Seller Hub.';
      }
    } else {
      next = rate;
      text = 'No change suggested. Leave the rate as it is in Seller Hub.';
      if(sales <= 0 && spend >= 5){
        next = 0;
        text = 'This promoted item spent $' + moneyText(spend) + ' and has not sold. Consider pausing it in Seller Hub.';
      } else if(sales > 0 && spend / sales >= 0.3){
        next = rate > 2 ? Math.round((rate - 2) * 10) / 10 : rate;
        text = 'Ad fees are high next to the sales they brought. A rate to try yourself in Seller Hub: ' + next + '%.';
      } else if(sales > 0 && spend / sales < 0.1){
        text = 'This one is paying for itself. No change suggested.';
      }
    }
    return {
      itemId: row.itemId || '',
      title: row.title || '',
      ad_fees: moneyRound(spend),
      attributed_sales: moneyRound(sales),
      clicks: parseInt(row.clicks, 10) || 0,
      impressions: parseInt(row.impressions, 10) || 0,
      current_rate: rate,
      suggested_rate: next,
      text: text,
      apply: false
    };
  });
}
function pacificParts(iso){
  var d = new Date(iso || '');
  if(isNaN(d.getTime())) return null;
  var bag = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true
  }).formatToParts(d).forEach(function(part){
    if(part.type !== 'literal') bag[part.type] = part.value;
  });
  return bag;
}
function promotedReportWhen(iso){
  var p = pacificParts(iso);
  if(!p) return '';
  return p.month + ' ' + p.day + ', ' + p.year + ', ' + p.hour + ':' + p.minute + ' ' + p.dayPeriod + ' PT';
}
function promotedReportDay(iso){
  var p = pacificParts(iso);
  if(!p) return '';
  return p.month + ' ' + p.day + ', ' + p.year;
}

function needsReconnect(status, body){
  var text = typeof body === 'string' ? body : JSON.stringify(body || '');
  return status === 403 && /scope|access denied|insufficient|unauthorized/.test(text.toLowerCase());
}
function reconnectReturnPath(raw, feature){
  var pages = { payouts: '/payouts', markdown: '/markdown', promoted: '/promoted', traffic: '/promoted' };
  var s = String(raw || pages[feature] || '/api/listings');
  if(s.charAt(0) !== '/' || s.charAt(1) === '/' || s.indexOf('://') >= 0 || s.indexOf('..') >= 0) s = pages[feature] || '/api/listings';
  return s.split('#')[0];
}
function reconnectHref(returnPath, feature){
  return '/ebay-auth?return=' + encodeURIComponent(reconnectReturnPath(returnPath, feature));
}
function reconnectLink(tokenMeta, feature, returnPath){
  var need = { payouts: 'sell.finances', markdown: 'sell.marketing', promoted: 'sell.marketing', traffic: 'sell.analytics.readonly' };
  var key = need[feature];
  if(!key) return null;
  var scope = String((tokenMeta && tokenMeta.scope) || '');
  var fresh = !!(tokenMeta && tokenMeta.seller_ops_scopes);
  if(scope.indexOf(key) >= 0) return null;
  if(fresh && !scope) return null;
  return {
    key: key,
    href: reconnectHref(returnPath, feature),
    why: 'This needs the eBay permission ' + key + '.'
  };
}
function reconnectNote(tokenMeta, feature, returnPath){
  var link = reconnectLink(tokenMeta, feature, returnPath);
  if(!link) return '';
  return link.why + ' <a href="' + link.href + '">Reconnect eBay</a>';
}
function reconnectPlain(tokenMeta, feature, returnPath){
  var link = reconnectLink(tokenMeta, feature, returnPath);
  if(!link) return '';
  return link.why + ' Reconnect eBay: ' + link.href;
}
function missingScopeNames(scope, requested){
  var have = String(scope || '').trim();
  if(!have) return [];
  var missing = [];
  (requested || []).forEach(function(url){
    var full = String(url || '');
    if(!full || have.indexOf(full) >= 0) return;
    var name = full.split('/').pop() || full;
    if(missing.indexOf(name) < 0) missing.push(name);
  });
  return missing;
}
function listingsReconnectBar(status, requested){
  status = status || {};
  if(!status.connected) return '';
  var missing = missingScopeNames(status.scope, requested);
  if(!missing.length) return '';
  var href = reconnectHref('/api/listings');
  var why = 'eBay is connected, but this login is missing ' + missing.join(', ') + '. Reconnect so those tools can read.';
  return '<div style="background:#fff8e1;border:1px solid #f9a825;color:#6d4c00;padding:10px 16px;border-radius:6px;margin-bottom:18px;font-size:13px;font-weight:bold;">'
    + htmlEscape(why) + ' <a href="' + href + '" style="color:#0064d2;">Reconnect eBay</a></div>';
}

function tag(xml, name){
  var m = String(xml || '').match(new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
}
function xmlLocalText(xml, name){
  var re = new RegExp('<(?:[A-Za-z0-9_]+:)?' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?' + name + '>', 'i');
  var m = String(xml || '').match(re);
  if(!m) return '';
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
function tradingCallFacts(xml){
  var text = String(xml || '');
  return {
    ack: xmlLocalText(text, 'Ack'),
    shortMessage: xmlLocalText(text, 'ShortMessage'),
    longMessage: xmlLocalText(text, 'LongMessage'),
    errorCode: xmlLocalText(text, 'ErrorCode'),
    fullUrl: xmlLocalText(text, 'FullURL'),
    pictureUrl: xmlLocalText(text, 'PictureURL'),
    snippet: text.replace(/\s+/g, ' ').trim().slice(0, 240)
  };
}
function pictureErrorText(facts){
  facts = facts || {};
  var bits = [];
  if(facts.ack) bits.push('Ack ' + facts.ack);
  if(facts.errorCode) bits.push('ErrorCode ' + facts.errorCode);
  if(facts.shortMessage) bits.push(facts.shortMessage);
  if(facts.longMessage && facts.longMessage !== facts.shortMessage) bits.push(facts.longMessage);
  if(!bits.length) bits.push('eBay did not return a hosted picture URL');
  if(facts.snippet) bits.push(facts.snippet);
  return bits.join(' — ');
}
function hostedPictureFromXml(status, xml){
  var facts = tradingCallFacts(xml);
  var full = facts.fullUrl || facts.pictureUrl;
  var hosted = /ebayimg\.com/i.test(full);
  var ok = (facts.ack === 'Success' || facts.ack === 'Warning') && hosted;
  return {
    ok: ok,
    url: ok ? full : '',
    ack: facts.ack,
    shortMessage: facts.shortMessage,
    longMessage: facts.longMessage,
    errorCode: facts.errorCode,
    snippet: facts.snippet,
    status: status || 0,
    error: ok ? '' : pictureErrorText(facts)
  };
}
function revisePicturesOutcome(status, xml){
  var facts = tradingCallFacts(xml);
  var ok = facts.ack === 'Success' || facts.ack === 'Warning';
  return {
    ok: ok,
    ack: facts.ack,
    shortMessage: facts.shortMessage,
    longMessage: facts.longMessage,
    errorCode: facts.errorCode,
    error: ok ? '' : pictureErrorText(facts),
    status: status || 0
  };
}
function pictureRepairAfterUploads(uploads){
  uploads = uploads || [];
  var bad = uploads.filter(function(row){ return !row || row.ok !== true || !row.url; });
  if(!uploads.length || bad.length){
    return { revise: false, urls: [], error: (bad[0] && bad[0].error) || 'Photo upload did not return an eBay URL' };
  }
  return { revise: true, urls: uploads.map(function(row){ return row.url; }), error: '' };
}
function photoRepairStatusText(result){
  result = result || {};
  if(result.usageLimit) return tradingUsage.LIMIT_TEXT;
  var rows = result.results || [];
  var replaced = rows.filter(function(row){ return row && row.revised === true; });
  var failed = rows.some(function(row){ return row && (row.error || (row.revised !== true && !row.skip)); });
  if(result.success === true && !failed && replaced.length > 0){
    return 'Finished. Pictures replaced on ' + replaced.length + ' listing' + (replaced.length === 1 ? '' : 's') + '.';
  }
  if(rows.length) return 'Photos were not changed.';
  return result.error || 'Photos were not changed.';
}
function activeListRequest(page){
  return '<?xml version="1.0" encoding="utf-8"?><GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ActiveList><Include>true</Include><Pagination><EntriesPerPage>100</EntriesPerPage><PageNumber>'
    + (page || 1) + '</PageNumber></Pagination></ActiveList></GetMyeBaySellingRequest>';
}
function classifyRevise(body){
  var text = String(body || '');
  var shortMsg = tag(text, 'ShortMessage') || tag(text, 'LongMessage') || '';
  var low = (text + ' ' + shortMsg).toLowerCase();
  if(/part of a sale|markdown sale|promotional sale|price cannot be updated|cannot be updated since it is a part of a sale|21916664|21916799/.test(low)){
    return { kind: 'sale', reason: 'In a markdown sale. Auto-accept will be set after the sale ends.' };
  }
  if(bestOfferUnsupported(text)){
    return { kind: 'category', reason: 'category does not support auto-accept' };
  }
  if(!tradingOk(text)){
    return { kind: 'other', reason: shortMsg ? String(shortMsg).replace(/\s+/g, ' ').slice(0, 180) : 'eBay did not accept the change' };
  }
  return { kind: 'ok', reason: '' };
}
function offerRunLine(result){
  result = result || {};
  var reasons = {};
  (result.skipped || []).forEach(function(row){
    var key = row.reason || 'unknown';
    reasons[key] = (reasons[key] || 0) + 1;
  });
  var parts = Object.keys(reasons).map(function(key){ return reasons[key] + ' ' + key; });
  var tail = parts.length ? ' (' + parts.join('; ') + ')' : '';
  return '[OFFER] auto-accept: updated ' + (result.updated || 0) + ', skipped ' + ((result.skipped || []).length) + tail;
}
function offerStartLine(total){
  return '[OFFER] auto-accept run started: ' + total + ' active listings';
}
function offerProgressLine(done, total){
  return '[OFFER] auto-accept progress: ' + done + ' of ' + total;
}
function beginOfferRun(){
  return {
    state: 'starting',
    started_at: new Date().toISOString(),
    finished_at: '',
    total: 0,
    done: 0,
    updated: 0,
    skipped: 0,
    skipped_by_reason: {},
    failed: [],
    waiting: [],
    error: ''
  };
}
function advanceOfferRun(run, row){
  run.done += 1;
  if(row && row.ok){
    run.updated += 1;
  } else if(row){
    run.skipped += 1;
    var reason = row.reason || 'unknown';
    run.skipped_by_reason[reason] = (run.skipped_by_reason[reason] || 0) + 1;
    if(row.kind === 'sale'){
      run.waiting.push({ itemId: String(row.itemId || ''), retryAfter: row.retryAfter || '', reason: reason });
    } else if(row.kind !== 'category' && run.failed.length < 8){
      run.failed.push({ itemId: String(row.itemId || ''), message: String(reason).slice(0, 180) });
    }
  }
  return run.done > 0 && run.done % 25 === 0;
}
function finishOfferRun(run, result, state){
  run.state = state || 'finished';
  run.finished_at = new Date().toISOString();
  if(result){
    run.updated = result.updated || 0;
    run.skipped = (result.skipped || []).length;
    run.done = run.total || (run.updated + run.skipped);
    run.skipped_by_reason = {};
    run.failed = [];
    run.waiting = [];
    (result.skipped || []).forEach(function(row){
      var reason = row.reason || 'unknown';
      run.skipped_by_reason[reason] = (run.skipped_by_reason[reason] || 0) + 1;
      if(row.kind === 'sale') run.waiting.push({ itemId: String(row.itemId || ''), retryAfter: row.retryAfter || '', reason: reason });
      else if(row.kind !== 'category' && run.failed.length < 8) run.failed.push({ itemId: String(row.itemId || ''), message: String(reason).slice(0, 180) });
    });
  }
  return run;
}
function publicOfferStatus(run){
  run = run || {};
  return {
    state: run.state || 'idle',
    started_at: run.started_at || '',
    finished_at: run.finished_at || '',
    total: run.total || 0,
    done: run.done || 0,
    updated: run.updated || 0,
    skipped: run.skipped || 0,
    skipped_by_reason: run.skipped_by_reason || {},
    failed: (run.failed || []).slice(0, 8).map(function(row){
      return { itemId: String(row.itemId || ''), message: String(row.message || '').slice(0, 180) };
    }),
    waiting: (run.waiting || []).slice(0, 50).map(function(row){
      return { itemId: String(row.itemId || ''), retryAfter: row.retryAfter || '', reason: row.reason || '' };
    }),
    waiting_count: (run.waiting || []).length,
    error: run.error || ''
  };
}
function storeSaleEnd(promotions, now){
  var latest = 0;
  var t = now || Date.now();
  (promotions || []).forEach(function(promo){
    var status = String(promo.promotionStatus || promo.status || 'RUNNING').toUpperCase();
    if(status !== 'RUNNING' && status !== 'SCHEDULED') return;
    var end = Date.parse(promo.endDate || promo.end_date || '');
    if(end > t) latest = Math.max(latest, end);
  });
  return latest ? new Date(latest).toISOString() : '';
}
function attachSaleRetry(skipped, saleEnd, now){
  var fallback = new Date((now || Date.now()) + 6 * 60 * 60 * 1000).toISOString();
  var when = saleEnd || fallback;
  (skipped || []).forEach(function(row){
    if(row.kind !== 'sale') return;
    row.retryAfter = when;
    row.reason = saleEnd
      ? ('In a markdown sale until ' + String(saleEnd).slice(0, 10) + '. Auto-accept will be set after the sale ends.')
      : 'In a markdown sale. Auto-accept will be set after the sale ends.';
  });
  return when;
}
function offerRunHtml(run){
  if(!run || !run.at) return '<p>No auto-accept update has finished yet.</p>';
  var reasons = {};
  (run.skipped || []).forEach(function(row){
    var key = row.reason || 'skipped';
    reasons[key] = (reasons[key] || 0) + 1;
  });
  var items = Object.keys(reasons).map(function(key){
    return '<li>' + reasons[key] + ' — ' + htmlEscape(key) + '</li>';
  }).join('');
  var again = run.retryAfter ? '<p>Listings in the markdown sale will be tried again after ' + htmlEscape(String(run.retryAfter).replace('T', ' ').slice(0, 16)) + ' UTC.</p>' : '';
  return '<h2>Last auto-accept update</h2><p>' + htmlEscape(run.at) + '<br>Updated ' + (run.updated || 0) + ', skipped ' + ((run.skipped || []).length) + '.</p><ul>' + (items || '<li>None skipped.</li>') + '</ul>' + again;
}
function parseActiveXml(xml){
  var text = String(xml || '');
  var ack = tag(text, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning') return { ok: false, error: tag(text, 'ShortMessage') || 'eBay could not list active items', items: [], page: 1, pages: 1 };
  var pages = parseInt(tag(text, 'TotalNumberOfPages'), 10) || 1;
  var page = parseInt(tag(text, 'PageNumber'), 10) || 1;
  var items = [];
  var blocks = text.match(/<Item>[\s\S]*?<\/Item>/g) || [];
  blocks.forEach(function(block){
    var itemId = tag(block, 'ItemID');
    if(!itemId) return;
    var qty = tag(block, 'QuantityAvailable') || tag(block, 'Quantity') || '0';
    var row = {
      itemId: itemId,
      title: tag(block, 'Title'),
      sku: tag(block, 'SKU'),
      price: parseFloat(tag(block, 'CurrentPrice') || tag(block, 'StartPrice')) || 0,
      quantity: parseInt(qty, 10) || 0,
      watchers: parseInt(tag(block, 'WatchCount'), 10) || 0,
      startTime: tag(block, 'StartTime'),
      categoryId: tag(block, 'CategoryID'),
      listingType: tag(block, 'ListingType') || 'FixedPriceItem'
    };
    if(/<PictureDetails[\s/>]|<PictureURL>|<GalleryURL>/i.test(block)){
      row.pictures = classifyEbayPictures(block);
      // Only trust the selling list when it actually gave a picture URL. An empty
      // PictureDetails block is read with GetItem instead.
      row.picturesKnown = row.pictures.count > 0;
    }
    items.push(row);
  });
  return { ok: true, items: items, page: page, pages: pages };
}

function runBestOfferSync(items, settings, client, cb, onProgress){
  settings = normalizeSettings(settings);
  var unsupported = settings.unsupported_categories.slice();
  var i = 0, updated = 0, skipped = [];
  function report(row){
    if(typeof onProgress !== 'function') return;
    try { onProgress({ total: items.length, done: updated + skipped.length, updated: updated, skipped: skipped.length, last: row || null }); }
    catch(e){}
  }
  function next(){
    if(i >= items.length){
      cb(null, { updated: updated, skipped: skipped, unsupported: unsupported });
      return;
    }
    var item = items[i++];
    var cat = String(item.categoryId || '');
    if(packageRevise.isProtectedSku(item.sku)){
      var prot = { itemId: item.itemId, kind: 'protected', reason: '3099-B1 and 3100-B1 are left alone' };
      skipped.push(prot);
      report(prot);
      next();
      return;
    }
    if(cat && unsupported.indexOf(cat) >= 0){
      var known = { itemId: item.itemId, kind: 'category', reason: 'category does not support auto-accept' };
      skipped.push(known);
      report(known);
      next();
      return;
    }
    var quote = acceptPriceFor({
      itemId: item.itemId,
      price: item.price,
      best_offer_accept_pct: item.best_offer_accept_pct,
      listing: { suggested_price: item.price }
    }, settings);
    if(!quote){
      var missing = { itemId: item.itemId, kind: 'other', reason: 'no price' };
      skipped.push(missing);
      report(missing);
      next();
      return;
    }
    var xml = reviseAutoAcceptXml(item.itemId, quote.amount, item.listingType);
    client.trading(reviseCallName(item.listingType), xml, function(err, status, body){
      var limit = tradingUsage.asLimit(err, body);
      if(limit){
        skipped.push({ itemId: item.itemId, kind: 'limit', reason: tradingUsage.LIMIT_TEXT });
        while(i < items.length){
          var left = items[i++];
          skipped.push({ itemId: left.itemId, kind: 'limit', reason: 'not tried', notTried: true });
        }
        cb(null, { updated: updated, skipped: skipped, unsupported: unsupported, usageLimit: true, error: tradingUsage.LIMIT_TEXT });
        return;
      }
      var row;
      if(err){
        row = { itemId: item.itemId, kind: 'other', reason: err.message || 'network' };
        skipped.push(row);
        report(row);
        next();
        return;
      }
      var verdict = classifyRevise(body);
      if(verdict.kind === 'category'){
        if(cat && unsupported.indexOf(cat) < 0) unsupported.push(cat);
        row = { itemId: item.itemId, kind: 'category', reason: verdict.reason };
        skipped.push(row);
        report(row);
        next();
        return;
      }
      if(verdict.kind !== 'ok'){
        row = { itemId: item.itemId, kind: verdict.kind, reason: verdict.reason };
        skipped.push(row);
        report(row);
        next();
        return;
      }
      updated++;
      report({ itemId: item.itemId, ok: true });
      next();
    });
  }
  next();
}

function pullActiveListings(client, cb){
  var acc = [];
  function page(n){
    client.trading('GetMyeBaySelling', activeListRequest(n), function(err, status, xml){
      if(err){ cb(err); return; }
      var parsed = parseActiveXml(xml);
      if(!parsed.ok){ cb(new Error(parsed.error || 'Could not read active listings')); return; }
      acc = acc.concat(parsed.items);
      if(n < parsed.pages && n < 20) page(n + 1);
      else cb(null, acc);
    });
  }
  page(1);
}

function syncAutoAccept(client, settings, cb){
  pullActiveListings(client, function(err, items){
    if(err){ cb(err); return; }
    runBestOfferSync(items, settings, client, function(e2, result){
      if(result) result.items = items;
      cb(e2, result);
    });
  });
}

function createMarkdownDrafts(client, items, settings, now, cb){
  var plan = markdownPlan(items, settings, now);
  var bodies = draftBodies(plan, now);
  var made = [];
  var i = 0;
  function next(){
    if(i >= bodies.length){ cb(null, { plan: plan, drafts: made, reconnect: false }); return; }
    var body = bodies[i++];
    if(body.promotionStatus !== 'DRAFT'){ cb(new Error('Markdowns are created as drafts')); return; }
    client.rest({ host: 'api.ebay.com', method: 'POST', path: '/sell/marketing/v1/item_price_markdown', body: body }, function(err, status, json, headers){
      if(needsReconnect(status, json)){ cb(null, { plan: plan, drafts: made, reconnect: true }); return; }
      var loc = headers && (headers.location || headers.Location);
      made.push({ id: promotionIdFromLocation(loc) || (json && json.promotionId) || '', status: 'DRAFT', body: body, http: status });
      next();
    });
  }
  next();
}

function approveMarkdown(client, draft, now, cb){
  if(!draft || !draft.id){ cb(new Error('No draft to approve')); return; }
  var body = liveMarkdownBody(draft.body, now);
  client.rest({
    host: 'api.ebay.com',
    method: 'PUT',
    path: '/sell/marketing/v1/item_price_markdown/' + encodeURIComponent(draft.id),
    body: body
  }, function(err, status, json){
    if(needsReconnect(status, json)){ cb(null, { reconnect: true }); return; }
    cb(err, { status: status, body: body, live: status >= 200 && status < 300 });
  });
}

function pullOrders(client, cb){
  var since = new Date(Date.now() - 14 * 86400000).toISOString();
  var path = '/sell/fulfillment/v1/order?limit=50&filter=' + encodeURIComponent('creationdate:[' + since + '..]');
  client.rest({ host: 'api.ebay.com', method: 'GET', path: path }, function(err, status, body){
    if(err){ cb(err); return; }
    if(needsReconnect(status, body)){ cb(null, { reconnect: true, orders: [] }); return; }
    cb(null, { reconnect: false, orders: ordersFromFulfillment(body), status: status });
  });
}

function pullPayoutWeek(client, anchor, environment, cb){
  var bounds = weekBounds(anchor);
  var window = financesWindow(bounds);
  var host = financesHost(environment);
  var payoutPath = '/sell/finances/v1/payout?limit=200&filter=' + encodeURIComponent('payoutDate:[' + window.from + '..' + window.to + ']');
  var txPath = '/sell/finances/v1/transaction?limit=200&filter=' + encodeURIComponent('transactionDate:[' + window.from + '..' + window.to + ']');
  client.rest({ host: host, method: 'GET', path: payoutPath }, function(e1, s1, b1){
    if(e1){ cb(e1); return; }
    client.rest({ host: host, method: 'GET', path: txPath }, function(e2, s2, b2){
      if(e2){ cb(e2); return; }
      if(needsReconnect(s1, b1) || needsReconnect(s2, b2)){ cb(null, { reconnect: true, bounds: bounds }); return; }
      var payouts = ((b1 && b1.payouts) || []).filter(function(p){ return inPacificWeek(p.payoutDate, bounds); });
      var txs = ((b2 && b2.transactions) || []).filter(function(t){ return inPacificWeek(t.transactionDate, bounds); });
      cb(null, { reconnect: false, bounds: bounds, summary: summarizeWeek(payouts, txs) });
    });
  });
}

// ---- Promoted report: one task per funding model (CPS and CPC) --------------------------------------
var PROMOTED_STALE_MS = 2 * 60 * 60 * 1000;
function promotedTaskStale(task, saved, now){
  var at = Date.parse((task && task.created) || (saved && saved.at) || '');
  if(isNaN(at)) return true;
  var age = (now == null ? Date.now() : now) - at;
  return age < 0 || age > PROMOTED_STALE_MS;
}
// True when the saved file has a report request that still needs checking (old one-task files too).
function promotedHasPending(saved){
  if(!saved || !saved.pending || saved.failed) return false;
  if(saved.tasks && typeof saved.tasks === 'object'){
    return Object.keys(saved.tasks).some(function(k){ var t = saved.tasks[k]; return !!(t && t.status === 'pending' && t.taskId); });
  }
  return !!saved.taskId;
}
function ebayErrorInfo(status, json){
  var first = json && typeof json === 'object' && json.errors && json.errors[0];
  var message = first ? (first.message || first.longMessage || '') : (typeof json === 'string' ? json : '');
  return {
    status: status,
    errorId: first && first.errorId != null ? String(first.errorId) : '',
    message: String(message || '').replace(/\s+/g, ' ').trim().slice(0, 240)
  };
}
// 35089 means "not authorized for Promoted Listings Advanced". It is a 403 but not a missing sell.marketing scope.
function promotedProgramRefusal(info){
  return !!info && info.errorId === '35089';
}
function promotedRefusalText(label, info){
  var bits = 'HTTP ' + info.status + (info.errorId ? ', error ' + info.errorId : '');
  return 'eBay refused the ' + label + ' report (' + bits + ')' + (info.message ? ': ' + info.message : '.');
}
function promotedPublicTasks(tasks, keepRows){
  var out = {};
  Object.keys(tasks).forEach(function(k){
    var t = tasks[k];
    var c = { taskId: t.taskId || '', status: t.status, created: t.created || '', dateFrom: t.dateFrom || '', dateTo: t.dateTo || '', note: t.note || '' };
    if(keepRows && t.status === 'done') c.rows = t.rows || [];
    out[k] = c;
  });
  return out;
}
function mergeReportRows(sets){
  var map = {};
  var order = [];
  function add(a, b){ return addReportAmounts(amountOrNull(a), amountOrNull(b)); }
  (sets || []).forEach(function(rows){
    (rows || []).forEach(function(row){
      if(!row || (!row.itemId && !row.title)) return;
      var key = row.itemId ? ('id:' + row.itemId) : ('title:' + row.title);
      var m = map[key];
      if(!m){
        m = map[key] = { itemId: row.itemId || '', title: row.title || '', ad_fees: null, attributed_sales: null, clicks: null, impressions: null, ad_rate: null };
        order.push(key);
      }
      if(!m.title && row.title) m.title = row.title;
      m.ad_fees = add(m.ad_fees, row.ad_fees);
      m.attributed_sales = add(m.attributed_sales, row.attributed_sales);
      m.clicks = add(m.clicks, row.clicks);
      m.impressions = add(m.impressions, row.impressions);
      if(m.ad_rate == null && row.ad_rate != null) m.ad_rate = row.ad_rate;
    });
  });
  return order.map(function(k){ return map[k]; });
}

function pullPromoted(client, saved, now, opts, cb){
  if(typeof opts === 'function'){ cb = opts; opts = {}; }
  opts = opts || {};
  now = now == null ? Date.now() : now;
  var canCreate = opts.create !== false;
  var answered = false;
  function finish(err, result){
    if(answered) return;
    answered = true;
    cb(err, result);
  }
  var startedLog = false;
  function markStart(){
    if(startedLog) return;
    startedLog = true;
    promotedLog('refresh start');
  }
  var tasks = {};
  var lastErr = null;
  var progress = false;
  if(saved && saved.pending && !saved.failed){
    if(saved.tasks && typeof saved.tasks === 'object'){
      Object.keys(saved.tasks).forEach(function(k){
        var t = saved.tasks[k];
        if(t && typeof t === 'object') tasks[k] = JSON.parse(JSON.stringify(t));
      });
    } else if(saved.taskId){
      // Saved before the two-report change: one task that asked for both funding models.
      tasks.ALL = { taskId: saved.taskId, status: 'pending', created: saved.at || '' };
    }
  }
  function labelOf(key){ return key === 'ALL' ? 'promoted' : promotedModel(key).key; }
  function reconnectResult(){ return { reconnect: true, suggestions: [], pending: false, started: false }; }
  function transient(status){ return status === 429 || status >= 500; }

  function download(key, href, next){
    var t = tasks[key];
    var path = href;
    try {
      if(/^https?:\/\//i.test(href)){
        var u = new URL(href);
        if(!/ebay\.com$/i.test(u.hostname) && !/\.ebay\.com$/i.test(u.hostname)){
          promotedLog('error unexpected report link');
          t.status = 'failed'; t.note = 'eBay gave an unexpected link for the ' + labelOf(key) + ' report.'; progress = true;
          next(false); return;
        }
        path = u.pathname + u.search;
      }
    } catch(e){
      t.status = 'failed'; t.note = 'eBay gave an unreadable link for the ' + labelOf(key) + ' report.'; progress = true;
      next(false); return;
    }
    client.rest({ host: 'api.ebay.com', method: 'GET', path: path, raw: true, headers: { 'Accept': 'text/tab-separated-values, application/octet-stream, */*' } }, function(err, status, body){
      if(err){ promotedLog('error ' + (err.message || err)); lastErr = err; next(false); return; }
      if(status >= 400){
        var info = ebayErrorInfo(status, body);
        promotedLog('download ' + labelOf(key) + ' HTTP ' + status + ' error ' + (info.errorId || 'none') + ' ' + info.message);
        if(transient(status)){ next(false); return; }
        t.status = 'failed'; t.note = promotedRefusalText(labelOf(key), info); progress = true;
        next(false); return;
      }
      var text = decodeReportBody(body && typeof body === 'object' && !Buffer.isBuffer(body) ? '' : body);
      if(!String(text).trim()){
        promotedLog('error empty report file for ' + labelOf(key));
        t.status = 'failed'; t.note = 'eBay sent an empty ' + labelOf(key) + ' report file.'; progress = true;
        next(false); return;
      }
      var parsed = parseReportTsv(text);
      promotedLog('rows ' + parsed.length + ' headers ' + (parsed.headers || []).join(','));
      // One row per listing: a CPC file has a row for every ad group and campaign the listing is in.
      t.rows = mergeReportRows([parsed]);
      t.status = 'done'; t.note = ''; progress = true;
      next(false);
    });
  }
  // next(true) means the sell.marketing permission is missing: stop and ask for a reconnect.
  function pollTask(key, next){
    markStart();
    var t = tasks[key];
    client.rest({ host: 'api.ebay.com', method: 'GET', path: '/sell/marketing/v1/ad_report_task/' + encodeURIComponent(t.taskId) }, function(err, status, json){
      if(err){ promotedLog('error ' + (err.message || err)); lastErr = err; next(false); return; }
      var info = ebayErrorInfo(status, json);
      if(needsReconnect(status, json) && !promotedProgramRefusal(info)){ next(true); return; }
      if(status >= 400){
        promotedLog('task ' + t.taskId + ' HTTP ' + status + ' error ' + (info.errorId || 'none') + ' ' + info.message);
        if(transient(status)){ next(false); return; }
        t.status = 'failed'; t.note = promotedRefusalText(labelOf(key), info); progress = true;
        next(false); return;
      }
      var state = String((json && (json.reportTaskStatus || json.status)) || '').toUpperCase();
      promotedLog('task ' + t.taskId + ' status ' + (state || 'none'));
      if(state === 'FAILED' || state === 'ERROR' || state === 'EXPIRED'){
        promotedLog('error report status ' + state);
        t.status = 'failed'; t.note = 'eBay could not finish the ' + labelOf(key) + ' report.'; progress = true;
        next(false); return;
      }
      if(state && state !== 'SUCCESS' && state !== 'COMPLETED'){ next(false); return; }
      var href = (json && (json.reportHref || json.report_href)) || '';
      if(!href){ next(false); return; }
      download(key, href, next);
    });
  }
  function needsNew(model){
    var t = tasks[model.key];
    if(!t) return true;
    if(t.status === 'failed' || t.status === 'refused') return true;
    return t.status === 'pending' && promotedTaskStale(t, saved, now);
  }
  function createTask(model, next){
    markStart();
    var body = reportTaskBody(now, model.key);
    client.rest({ host: 'api.ebay.com', method: 'POST', path: '/sell/marketing/v1/ad_report_task', body: body }, function(err, status, json, headers){
      if(err){
        promotedLog('error ' + (err.message || err));
        lastErr = err;
        tasks[model.key] = { status: 'refused', created: new Date(now).toISOString(), note: 'Could not reach eBay to ask for the ' + model.key + ' report.' };
        next(false); return;
      }
      var info = ebayErrorInfo(status, json);
      if(needsReconnect(status, json) && !promotedProgramRefusal(info)){ next(true); return; }
      var loc = headers && (headers.location || headers.Location);
      var taskId = (json && typeof json === 'object' && (json.reportTaskId || json.report_task_id)) || ((String(loc || '').match(/ad_report_task\/([^/?#]+)/) || [])[1] || '');
      if(status >= 200 && status < 300 && taskId){
        taskId = decodeURIComponent(taskId);
        promotedLog('create ' + model.key + ' HTTP ' + status + ' task ' + taskId);
        tasks[model.key] = { taskId: taskId, status: 'pending', created: new Date(now).toISOString(), dateFrom: body.dateFrom, dateTo: body.dateTo, note: '' };
        progress = true;
        pollTask(model.key, next);
        return;
      }
      var plain;
      if(status >= 200 && status < 300){
        promotedLog('create ' + model.key + ' HTTP ' + status + ' error none eBay did not give a report task id');
        promotedLog('error eBay did not start a report');
        plain = 'eBay did not start a report.';
      } else {
        promotedLog('create ' + model.key + ' HTTP ' + status + ' error ' + (info.errorId || 'none') + ' ' + (info.message || 'no message'));
        plain = promotedRefusalText(model.key, info);
      }
      tasks[model.key] = { status: 'refused', created: new Date(now).toISOString(), note: plain };
      next(false);
    });
  }

  function finalize(){
    if(!progress && lastErr){ finish(lastErr); return; }
    var keys = Object.keys(tasks).sort();
    var anyPending = keys.some(function(k){ return tasks[k].status === 'pending'; });
    var done = keys.filter(function(k){ return tasks[k].status === 'done'; });
    var broken = keys.filter(function(k){ return tasks[k].status === 'failed' || tasks[k].status === 'refused'; });
    var firstId = '';
    keys.forEach(function(k){ if(!firstId && tasks[k].status === 'pending' && tasks[k].taskId) firstId = tasks[k].taskId; });
    if(!firstId) keys.forEach(function(k){ if(!firstId && tasks[k].taskId) firstId = tasks[k].taskId; });
    var dates = { dateFrom: '', dateTo: '' };
    keys.forEach(function(k){ if(!dates.dateFrom && tasks[k].dateFrom){ dates.dateFrom = tasks[k].dateFrom; dates.dateTo = tasks[k].dateTo; } });
    var anyStarted = keys.some(function(k){ return !!tasks[k].taskId; });
    var missingNote = broken.map(function(k){
      var label = k === 'ALL' ? 'promoted' : promotedModel(k).label;
      return 'The ' + label + ' half is missing. ' + tasks[k].note;
    });
    var result = { pending: anyPending, failed: false, started: anyStarted, taskId: firstId, dateFrom: dates.dateFrom, dateTo: dates.dateTo, apply: false, suggestions: [] };
    if(anyPending){
      result.tasks = promotedPublicTasks(tasks, true);
      result.note = broken.map(function(k){ return tasks[k].note; }).join(' ');
      if(!canCreate && keys.some(function(k){ return tasks[k].status === 'pending' && promotedTaskStale(tasks[k], saved, now); })){
        result.note = (result.note ? result.note + ' ' : '') + 'eBay has not finished this report after 2 hours. Tap Refresh to ask again.';
      }
      finish(null, result);
      return;
    }
    result.tasks = promotedPublicTasks(tasks, false);
    if(done.length){
      var merged = mergeReportRows(done.map(function(k){ return tasks[k].rows || []; }));
      result.suggestions = suggestAdChanges(merged);
      var blank = result.suggestions.length > 0 && result.suggestions.every(function(row){ return row.text === PROMOTED_NUMBERS_MISSING; });
      result.numbersMissing = blank;
      result.note = missingNote.length ? missingNote.join(' ') : (blank ? PROMOTED_NUMBERS_MISSING : '');
      finish(null, result);
      return;
    }
    // Nothing came through.
    var notes = [];
    broken.forEach(function(k){ if(notes.indexOf(tasks[k].note) < 0) notes.push(tasks[k].note); });
    var failedAfterStart = broken.some(function(k){ return !!tasks[k].taskId; });
    result.failed = failedAfterStart;
    result.note = notes.join(' ') + (failedAfterStart ? ' Tap Refresh to ask again.' : '');
    if(!notes.length) result.note = 'eBay did not start a report.';
    finish(null, result);
  }
  function afterPoll(){
    if(!canCreate){ finalize(); return; }
    var all = tasks.ALL;
    var oldCovers = !!all && (all.status === 'done' || (all.status === 'pending' && !promotedTaskStale(all, saved, now)));
    if(all && !oldCovers) delete tasks.ALL;
    var needs = oldCovers ? [] : PROMOTED_MODELS.filter(needsNew);
    (function createNext(i){
      if(i >= needs.length){ finalize(); return; }
      createTask(needs[i], function(reconnect){
        if(reconnect){ finish(null, reconnectResult()); return; }
        createNext(i + 1);
      });
    })(0);
  }
  var toPoll = Object.keys(tasks).filter(function(k){ return tasks[k].status === 'pending' && tasks[k].taskId; });
  if(!toPoll.length && !canCreate){
    finish(null, {
      pending: false,
      failed: !!(saved && saved.failed),
      started: false,
      taskId: (saved && saved.taskId) || '',
      suggestions: (saved && saved.suggestions) || [],
      note: (saved && saved.note) || ''
    });
    return;
  }
  (function pollNext(i){
    if(i >= toPoll.length){ afterPoll(); return; }
    pollTask(toPoll[i], function(reconnect){
      if(reconnect){ finish(null, reconnectResult()); return; }
      pollNext(i + 1);
    });
  })(0);
}

function toolsNav(role){
  function link(href, label){
    return '<a href="' + href + '" style="display:inline-block;padding:10px 12px;background:#455a64;color:#fff;border-radius:6px;text-decoration:none;font-size:14px;font-weight:bold;">' + label + '</a>';
  }
  return '<div style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px;">'
    + link('/orders', 'Orders')
    + link('/stale-stock', 'Stale stock')
    + link('/ship-check', 'Shipping check')
    + link('/markdown', 'Markdowns')
    + link('/profit-checks', 'Profit checks')
    + link('/payouts', 'Payouts')
    + link('/promoted', 'Promoted')
    + link('/wallboard', 'Wallboard')
    + (role === 'admin' ? link('/intel', 'Sales intel') : '')
    + (role === 'admin' ? link('/throughput', 'Throughput') : '')
    + (role === 'admin' ? link('/package-audit', 'Package audit') : '')
    + (role === 'admin' ? link('/condition-fix', 'Fix sealed listings') : '')
    + (role === 'admin' ? link('/revise-text', 'Revise listing text') : '')
    + (role === 'admin' ? link('/revise-package', 'Revise package') : '')
    + (role === 'admin' ? link('/settings', 'Settings') : '')
    + '</div>';
}
function pageShell(title, role, inner){
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + htmlEscape(title) + '</title></head><body style="font-family:Arial,sans-serif;margin:0;background:#f4f4f4;color:#222;">'
    + '<div style="max-width:980px;margin:0 auto;padding:16px;">'
    + '<p style="margin:0 0 10px;"><a href="/listings2">Back to listings</a></p>'
    + toolsNav(role) + inner + '</div></body></html>';
}
function noteBox(text){
  if(!text) return '';
  var raw = String(text);
  var link = raw.match(/^(.*)<a href="(\/ebay-auth\?return=[A-Za-z0-9%._~-]*)">Reconnect eBay<\/a>(.*)$/);
  var body = htmlEscape(raw);
  if(link && link[2].indexOf('%2F%2F') < 0){
    body = htmlEscape(link[1]) + '<a href="' + link[2] + '">Reconnect eBay</a>' + htmlEscape(link[3]);
  }
  return '<p style="background:#fff8e1;border:1px solid #f9a825;padding:12px 14px;border-radius:8px;">' + body + '</p>';
}

function soldHistoryPanelHtml(){
  var button = 'display:block;width:100%;max-width:420px;box-sizing:border-box;margin:8px 0;padding:14px 16px;font-size:17px;font-weight:bold;color:#fff;border:none;border-radius:8px;background:#1565c0;';
  return '<h2>XRT sold history</h2><div id="soldHistory">'
    + '<p>The price check uses XRT\'s own sales first (the last two years, read from your eBay orders). This only reads orders. It changes nothing on eBay.</p>'
    + '<p id="shStatus" style="font-weight:bold;">Checking...</p>'
    + '<button type="button" id="shBackfill" style="' + button + '">Read the last 2 years of XRT sales</button>'
    + '<script>(function(){'
    + 'var st=document.getElementById("shStatus"),bt=document.getElementById("shBackfill"),timer=null;'
    + 'function show(s){var b=s.backfill||{};st.textContent=s.count+" sales saved"+(s.from?(", "+String(s.from).slice(0,10)+" to "+String(s.to).slice(0,10)):"")+(s.running?". Reading now...":(b.status==="done"?". Up to date.":(b.status==="running"?". Stopped part way"+(b.error?(": "+b.error):"")+". Tap the button to continue.":". Not read yet.")));bt.disabled=!!s.running;bt.textContent=s.running?"Reading...":(b.status==="running"?"Continue reading":"Read the last 2 years of XRT sales");}'
    + 'function poll(){fetch("/api/pricing/sold-history").then(function(r){return r.json();}).then(function(d){show(d.status);if(d.status.running){clearTimeout(timer);timer=setTimeout(poll,2000);}}).catch(function(){st.textContent="Could not read the status. Reload the page.";});}'
    + 'bt.onclick=function(){bt.disabled=true;fetch("/api/pricing/sold-history/backfill",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(!d.success){st.textContent=d.error||"Could not start.";bt.disabled=false;return;}poll();}).catch(function(){st.textContent="Could not reach the server. Nothing was changed.";bt.disabled=false;});};'
    + 'poll();})();</script></div>';
}
function settingsPageHtml(settings, role, run){
  var s = normalizeSettings(settings);
  var tiers = s.markdown_tiers.map(function(tier, i){
    return '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;">'
      + '<input name="start" value="' + tier.start_day + '" style="width:70px;padding:8px;">'
      + '<input name="end" value="' + (tier.end_day == null ? '' : tier.end_day) + '" placeholder="open" style="width:70px;padding:8px;">'
      + '<input name="pct" value="' + (tier.percent_off == null ? '' : tier.percent_off) + '" placeholder="decide" style="width:80px;padding:8px;">'
      + '<button type="button" data-remove="' + i + '" style="padding:8px 12px;">Remove</button></div>';
  }).join('');
  var overs = Object.keys(s.item_overrides).map(function(id){ return id + ' ' + s.item_overrides[id]; }).join('\n');
  var form = role !== 'admin'
    ? '<p><strong>Only Kendall can change these numbers.</strong> You can still open Orders, Stale stock, Shipping check, Markdowns, Profit checks, Payouts, and Promoted.</p>'
    : '<form id="settingsForm">'
      + '<p><label>Auto-accept offers at or above this percent of the Buy It Now price<br><input name="best_offer_accept_pct" value="' + s.best_offer_accept_pct + '" style="padding:10px;width:120px;font-size:16px;"> %</label></p>'
      + '<p>Offers below that still come in, so you can counter. This app does not set an auto-decline price. If Best Offer is off on a Seller Hub listing, saving turns Best Offer on and sets the auto-accept price.</p>'
      + '<p><label>Per-item overrides, one per line: item number, then percent<br><textarea name="overrides" rows="4" style="width:100%;box-sizing:border-box;padding:8px;font-size:16px;">' + htmlEscape(overs) + '</textarea></label></p>'
      + '<p><label>Do not markdown below this percent of the original price<br><input name="floor_pct" value="' + s.floor_pct + '" style="padding:10px;width:120px;font-size:16px;"> %</label></p>'
      + '<p><label>And never below this dollar amount<br>$ <input name="min_threshold" value="' + s.min_threshold + '" style="padding:10px;width:120px;font-size:16px;"></label></p>'
      + '<p><label>Keep local photos this many days after eBay is hosting them<br><input name="photo_keep_days" value="' + s.photo_keep_days + '" style="padding:10px;width:120px;font-size:16px;"> days</label></p>'
      + '<p><label>Delete pre-clear snapshots older than this many days. The newest snapshot is always kept.<br><input name="snapshot_keep_days" value="' + s.snapshot_keep_days + '" style="padding:10px;width:120px;font-size:16px;"> days</label></p>'
      + '<p><label>Supplies estimate per order. The weekly supplies sheet is not connected, so Profit checks labels this as estimated.<br>$ <input name="supplies_per_order" value="' + s.supplies_per_order + '" style="padding:10px;width:120px;font-size:16px;"></label></p>'
      + '<h2>Markdown tiers</h2><p>Day it starts, day it ends (blank means “and older”), percent off. Leave the percent blank for “decide list” (no automatic sale).</p><div id="tiers">' + tiers + '</div>'
      + '<p><button type="button" id="addTier" style="padding:10px 14px;">Add a tier</button></p>'
      + '<p><label style="font-size:16px;"><input type="checkbox" name="auto_sync"' + (s.auto_sync ? ' checked' : '') + ' style="width:20px;height:20px;vertical-align:middle;"> Automatic auto-accept sync (every 6 hours). Off by default. When off, the app makes no automatic calls to eBay for this.</label></p>'
      + '<p><button type="submit" style="padding:12px 18px;background:#1565c0;color:#fff;border:none;border-radius:6px;font-weight:bold;font-size:16px;">Save settings</button></p>'
      + '<p id="settingsMsg" style="font-weight:bold;"></p></form>'
      + '<script>'
      + 'document.getElementById("addTier").onclick=function(){var d=document.createElement("div");d.style.cssText="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;";d.innerHTML="<input name=\\"start\\" style=\\"width:70px;padding:8px;\\"><input name=\\"end\\" placeholder=\\"open\\" style=\\"width:70px;padding:8px;\\"><input name=\\"pct\\" placeholder=\\"decide\\" style=\\"width:80px;padding:8px;\\"><button type=\\"button\\" data-remove=\\"new\\" style=\\"padding:8px 12px;\\">Remove</button>";document.getElementById("tiers").appendChild(d);};'
      + 'document.getElementById("tiers").onclick=function(ev){var btn=ev.target;while(btn&&btn!==this&&(!btn.getAttribute||btn.getAttribute("data-remove")==null))btn=btn.parentNode;if(!btn||btn===this)return;var row=btn.parentNode;if(row&&row.parentNode)row.parentNode.removeChild(row);};'
      + 'document.getElementById("settingsForm").onsubmit=function(ev){ev.preventDefault();var f=ev.target;var tiers=[];var rows=document.getElementById("tiers").children;for(var i=0;i<rows.length;i++){var ins=rows[i].querySelectorAll("input");if(!ins.length)continue;var pct=ins[2].value.trim();tiers.push({start_day:ins[0].value,end_day:ins[1].value,percent_off:pct===""?null:pct,action:pct===""?"decide":"markdown"});}var overs={};f.overrides.value.split(/\\n/).forEach(function(line){var b=line.trim().split(/\\s+/);if(b[0]&&b[1])overs[b[0]]=b[1];});var body={best_offer_accept_pct:f.best_offer_accept_pct.value,floor_pct:f.floor_pct.value,min_threshold:f.min_threshold.value,photo_keep_days:f.photo_keep_days.value,snapshot_keep_days:f.snapshot_keep_days.value,supplies_per_order:f.supplies_per_order.value,auto_sync:f.auto_sync.checked,markdown_tiers:tiers,item_overrides:overs};var m0=document.getElementById("settingsMsg");m0.style.color="#555";m0.textContent="Counting the live listings this changes...";fetch("/api/best-offer/preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(pv){var m=document.getElementById("settingsMsg");if(!pv.success){m.style.color="#c62828";m.textContent=pv.error||"Could not count the live listings. Nothing was saved or sent.";return;}if(pv.needs_confirm){if(!confirm(pv.header+"\\n\\n"+pv.why+" Save the settings?")){m.style.color="#555";m.textContent="Nothing was saved or sent.";return;}body.confirmed=true;}return fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){m.style.color=d.success?"#1b5e20":"#c62828";m.textContent=d.success?("Saved."+(pv.offer?" Active listings are being updated.":"")+(pv.syncOn?" Automatic sync starts at the next scheduled run.":"")):(d.error||"Could not save");});}).catch(function(){document.getElementById("settingsMsg").textContent="Network error";});};'
      + '</script>';
  var summary = '<ul><li>Auto-accept: ' + s.best_offer_accept_pct + '% of the current price</li><li>Floor: ' + s.floor_pct + '% of the original price, and at least $' + moneyText(s.min_threshold) + '</li><li>Supplies estimate: $' + moneyText(s.supplies_per_order) + ' per order</li><li>Local photos stay ' + s.photo_keep_days + ' days after eBay hosts them</li><li>Pre-clear snapshots stay ' + s.snapshot_keep_days + ' days, and the newest one stays</li>'
    + s.markdown_tiers.map(function(tier){ return '<li>' + htmlEscape(tierLabel(tier)) + '</li>'; }).join('') + '</ul>';
  return pageShell('Settings', role, '<h1>Settings</h1>' + offerRunHtml(run) + summary + (role === 'admin' ? soldHistoryPanelHtml() : '') + form
    + '<h2>Missing listing photos</h2><p>This looks at active listings and flags ones with no eBay-hosted pictures, including old private photo links eBay cannot open. The check only reads. Putting photos back on a listing needs Kendall\'s PIN and changes the pictures only. <a href="/photo-check">Open the photo page</a>.</p>'
    + photoRepairPanelHtml()
    + '<p>15% offers to watchers stay in Seller Hub. This app does not send those.</p>');
}

function stalePageHtml(rows, role, refreshedAt){
  var body = rows.map(function(row){
    return '<tr><td>' + htmlEscape(row.itemId) + '</td><td>' + htmlEscape(row.sku) + '</td><td>' + htmlEscape(row.title) + '</td><td>' + row.age_days + '</td><td>' + htmlEscape(row.bucket) + '</td><td>' + row.watchers + '</td><td>$' + moneyText(row.price) + '</td><td>' + row.quantity + '</td></tr>';
  }).join('');
  return pageShell('Stale stock', role, '<h1>Stale stock</h1><p>' + (rows.length ? rows.length + ' active items.' : 'No active items cached yet.') + ' '
    + (refreshedAt ? 'Updated ' + htmlEscape(refreshedAt) + '. ' : '')
    + '<a href="/stale-stock?refresh=1">Refresh from eBay</a> · <a href="/stale-stock.csv">Download CSV</a></p>'
    + '<div style="overflow-x:auto;background:#fff;border-radius:8px;"><table style="border-collapse:collapse;width:100%;font-size:14px;"><tr><th>Item</th><th>SKU</th><th>Title</th><th>Age</th><th>Bucket</th><th>Watchers</th><th>Price</th><th>Qty</th></tr>'
    + body + '</table></div>');
}
function ordersPageHtml(orders, role){
  var rows = (orders || []).map(function(row){
    return '<tr><td>' + htmlEscape(row.title) + '</td><td>' + htmlEscape(row.sku) + '</td><td>$' + moneyText(row.price) + '</td><td>' + htmlEscape(row.shipBy ? String(row.shipBy).replace('T', ' ').slice(0, 16) : '—') + '</td><td>' + htmlEscape(row.orderId) + '</td></tr>';
  }).join('');
  return pageShell('Orders to pack', role, '<h1>Orders to pack</h1><p>What sold, the price, and the ship-by date. <a href="/orders?refresh=1">Check eBay now</a></p>'
    + '<div style="overflow-x:auto;background:#fff;border-radius:8px;"><table style="border-collapse:collapse;width:100%;font-size:14px;"><tr><th>Item</th><th>SKU</th><th>Price</th><th>Ship by</th><th>Order</th></tr>'
    + (rows || '<tr><td colspan="5">Nothing new.</td></tr>') + '</table></div>');
}
function markdownPageHtml(state, role, note){
  state = state || { drafts: [] };
  var drafts = (state.drafts || []).map(function(d){
    var ids = (((d.body || {}).selectedInventoryDiscounts || [])[0] || {}).inventoryCriterion || {};
    var n = (ids.listingIds || []).length;
    var pct = ((((d.body || {}).selectedInventoryDiscounts || [])[0] || {}).discountBenefit || {}).percentageOffItem || '';
    var live = d.live ? 'Live (scheduled)' : 'Draft — not on eBay yet';
    var button = (role === 'admin' && !d.live)
      ? '<div style="margin-top:8px;"><label>Kendall\'s PIN <input id="pin_' + htmlEscape(d.id) + '" type="password" inputmode="numeric" style="padding:8px;"></label> <button type="button" onclick="approveMarkdown(\'' + htmlEscape(d.id) + '\')" style="padding:8px 12px;">Make this sale live</button> <span id="msg_' + htmlEscape(d.id) + '"></span></div>'
      : '';
    return '<li style="margin-bottom:12px;"><strong>' + pct + '% off</strong> · ' + n + ' items · ' + live + button + '</li>';
  }).join('');
  var build = role === 'admin' ? '<p><button type="button" onclick="buildDrafts()" style="padding:12px 16px;font-weight:bold;">Build this week\'s drafts</button> <span id="buildMsg"></span></p>' : '';
  var script = '<script>function buildDrafts(){fetch("/api/markdown/build",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(d.success){location.reload();}else{document.getElementById("buildMsg").textContent=d.error||"Could not build";}});}function approveMarkdown(id){var pin=(document.getElementById("pin_"+id)||{}).value||"";var m=document.getElementById("msg_"+id);fetch("/api/markdown/preview?id="+encodeURIComponent(id)).then(function(r){return r.json();}).then(function(pv){if(!pv.success){if(m)m.textContent=pv.error||"Could not read the draft";return;}if(!confirm((pv.header||"")+"\\n\\n"+pv.lines.join("\\n")+"\\n\\nMake this sale live and change these prices on eBay?")){if(m)m.textContent="Nothing was sent.";return;}return fetch("/api/markdown/approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:id,pin:pin,confirmed:true})}).then(function(r){return r.json();}).then(function(d){if(d.success){location.reload();}else{if(m)m.textContent=d.error||"Not approved";}});}).catch(function(){if(m)m.textContent="Could not reach the server. Check the sale before trying again.";});}</script>';
  return pageShell('Markdowns', role, '<h1>Markdowns</h1>' + noteBox(note)
    + '<p>Each weekly sale is saved as a draft. It does not go on eBay until Kendall enters his PIN. Items in the “decide list” tier are left out. Watcher offers are not sent from here.</p>'
    + build + '<ul>' + (drafts || '<li>No draft yet.</li>') + '</ul>' + script);
}
function payoutsPageHtml(result, role, note){
  var s = (result && result.summary) || {};
  var label = (result && result.bounds && result.bounds.label) || '';
  function row(name, value){ return '<tr><td style="padding:8px 12px;">' + name + '</td><td style="padding:8px 12px;">$' + moneyText(value || 0) + '</td></tr>'; }
  return pageShell('Payouts', role, '<h1>Payouts</h1>' + noteBox(note)
    + '<p>Week ending ' + htmlEscape(label) + ' (Monday through Sunday, Pacific time, including the Sunday evening payout).</p>'
    + '<form method="GET" action="/payouts"><label>Any day in the week <input name="week" type="date" style="padding:8px;"></label> <button style="padding:8px 12px;">Show</button></form>'
    + '<p style="background:#fff8e1;padding:10px 12px;border-radius:8px;">' + htmlEscape(s.verify || 'Verify these numbers against Seller Hub for the first few weeks.') + '</p>'
    + '<table style="background:#fff;border-collapse:collapse;width:100%;max-width:480px;">'
    + row('Payouts that succeeded', s.payouts) + row('Sales', s.sales) + row('Fees', s.fees) + row('Refunds', s.refunds)
    + row('Shipping labels', s.labels) + row('Ad fees', s.ad_fees) + row('Other non-sale charges', s.non_sale) + '</table>');
}
function promotedPageHtml(state, role, note){
  state = state || {};
  var whenIso = state.reportAt || (!state.pending ? state.at : '') || '';
  var when = promotedReportWhen(whenIso);
  var fromDay = promotedReportDay(state.dateFrom);
  var toDay = promotedReportDay(state.dateTo);
  var rows = (state.suggestions || []).map(function(row){
    return '<li style="margin-bottom:10px;"><strong>' + htmlEscape(row.title || row.itemId) + '</strong><br>' + htmlEscape(row.text)
      + '<br>Ad fees $' + moneyText(row.ad_fees) + ' · sales $' + moneyText(row.attributed_sales) + ' · not applied</li>';
  }).join('');
  var missing = state.numbersMissing || (state.note && String(state.note).indexOf(PROMOTED_NUMBERS_MISSING) >= 0);
  var refresh = '<p><button type="button" id="promoBtn" onclick="refreshPromoted()" style="padding:12px 16px;">Refresh the report</button> <span id="promoMsg"></span></p>'
    + (state.note && String(state.note).indexOf(PROMOTED_NUMBERS_MISSING) < 0 ? ('<p>' + htmlEscape(state.note) + '</p>') : '')
    + '<script>function refreshPromoted(){var btn=document.getElementById("promoBtn");var msg=document.getElementById("promoMsg");if(btn)btn.disabled=true;if(msg)msg.textContent="Asking eBay for the report...";fetch("/api/promoted/refresh",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){location.reload();return;}if(msg)msg.textContent=(d&&(d.error||d.note))||"eBay did not start a report.";if(btn)btn.disabled=false;}).catch(function(){if(msg)msg.textContent="Could not reach the server. Try again.";if(btn)btn.disabled=false;});}</script>';
  return pageShell('Promoted listings', role, '<h1>Promoted listings</h1>' + noteBox(note)
    + '<p>Suggestions only. Nothing here changes an ad rate. Kendall changes rates in Seller Hub if he agrees.</p>'
    + (when ? ('<p id="promoWhen" style="overflow-wrap:anywhere;">Report from ' + htmlEscape(when) + '</p>') : '')
    + (fromDay && toDay ? ('<p id="promoWindow" style="overflow-wrap:anywhere;">' + htmlEscape(fromDay) + ' through ' + htmlEscape(toDay) + ' (7 days).</p>') : '')
    + (state.pending ? '<p>eBay is still preparing the report. Check again in a few minutes.</p>' : '')
    + (state.previous && rows ? '<p>These rows are the previous report.</p>' : '')
    + (missing ? ('<p id="promoNumbers">' + htmlEscape(PROMOTED_NUMBERS_MISSING) + '</p>') : '')
    + refresh + '<ul>' + (rows || '<li>No report yet.</li>') + '</ul>');
}

function activeFixture(items){
  var blocks = (items || []).map(function(item){
    return '<Item><ItemID>' + xmlEscape(item.itemId) + '</ItemID><Title>' + xmlEscape(item.title) + '</Title><SKU>' + xmlEscape(item.sku || '') + '</SKU><ListingType>'
      + xmlEscape(item.listingType || 'FixedPriceItem') + '</ListingType><QuantityAvailable>' + (item.quantity || 1) + '</QuantityAvailable><WatchCount>'
      + (item.watchers || 0) + '</WatchCount><StartTime>' + xmlEscape(item.startTime) + '</StartTime><SellingStatus><CurrentPrice currencyID="USD">'
      + moneyText(item.price) + '</CurrentPrice></SellingStatus><PrimaryCategory><CategoryID>' + xmlEscape(item.categoryId || '') + '</CategoryID></PrimaryCategory></Item>';
  }).join('');
  return '<?xml version="1.0" encoding="utf-8"?><GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>' + blocks + '</ActiveList></GetMyeBaySellingResponse>';
}

function rehearse(now){
  now = now || Date.parse('2026-11-26T18:00:00.000Z');
  var settings = defaultSettings({ min_threshold: 30 });
  var items = [
    { itemId: '1001', title: 'Monitor', sku: '10', price: 100, quantity: 1, watchers: 2, startTime: new Date(now - 10 * 86400000).toISOString(), categoryId: '177', listingType: 'FixedPriceItem', originalPrice: 100 },
    { itemId: '1002', title: 'Old switch', sku: '11', price: 80, quantity: 1, watchers: 0, startTime: new Date(now - 40 * 86400000).toISOString(), categoryId: '182091', listingType: 'FixedPriceItem', originalPrice: 80 },
    { itemId: '1003', title: 'Laptop', sku: '12', price: 200, quantity: 1, watchers: 4, startTime: new Date(now - 16 * 86400000).toISOString(), categoryId: '177', listingType: 'FixedPriceItem', originalPrice: 200 }
  ];
  var calls = [];
  var client = {
    trading: function(name, xml, cb){
      calls.push({ kind: 'trading', name: name, xml: xml });
      if(name === 'GetMyeBaySelling'){ cb(null, 200, activeFixture(items)); return; }
      if(/1002/.test(xml) && /BestOfferAutoAcceptPrice/.test(xml)){
        cb(null, 200, '<Ack>Failure</Ack><Errors><ShortMessage>Best Offer is not available for this category</ShortMessage></Errors>');
        return;
      }
      cb(null, 200, '<Ack>Success</Ack>');
    },
    rest: function(spec, cb){
      calls.push({ kind: 'rest', method: spec.method, path: spec.path, body: spec.body, host: spec.host });
      if(String(spec.path).indexOf('negotiation') >= 0){ cb(null, 500, { error: 'negotiation was called' }); return; }
      if(spec.method === 'POST' && spec.path.indexOf('item_price_markdown') >= 0){
        cb(null, 201, {}, { location: 'https://api.ebay.com/sell/marketing/v1/item_price_markdown/PROMO1' });
        return;
      }
      if(spec.method === 'PUT'){ cb(null, 204, {}); return; }
      if(spec.path.indexOf('/payout') >= 0){
        cb(null, 200, { payouts: [{ payoutId: 'p1', payoutStatus: 'SUCCEEDED', payoutDate: new Date(now).toISOString(), amount: { value: '120.50', currency: 'USD' } }] });
        return;
      }
      if(spec.path.indexOf('/transaction') >= 0){
        cb(null, 200, { transactions: [
          { transactionType: 'SALE', transactionDate: new Date(now).toISOString(), amount: { value: '100.00' }, totalFeeBasisAmount: { value: '100.00' }, totalFeeAmount: { value: '13.00' } },
          { transactionType: 'REFUND', transactionDate: new Date(now).toISOString(), amount: { value: '20.00' } },
          { transactionType: 'SHIPPING_LABEL', transactionDate: new Date(now).toISOString(), amount: { value: '8.50' } },
          { transactionType: 'NON_SALE_CHARGE', transactionDate: new Date(now).toISOString(), feeType: 'AD_FEE', amount: { value: '3.25' } },
          { transactionType: 'NON_SALE_CHARGE', transactionDate: new Date(now).toISOString(), amount: { value: '1.10' } }
        ] });
        return;
      }
      if(spec.path.indexOf('/order') >= 0){
        cb(null, 200, { orders: [{ orderId: '1-2-3', creationDate: new Date(now).toISOString(), lineItems: [{ title: 'Monitor', sku: '10', legacyItemId: '1001', quantity: 1, lineItemCost: { value: '100.00' }, lineItemFulfillmentInstructions: { shipByDate: '2026-11-28T00:00:00.000Z' } }] }] });
        return;
      }
      if(spec.method === 'POST' && spec.path.indexOf('ad_report_task') >= 0){
        cb(null, 202, { reportTaskId: 'TASK1' }, { location: 'https://api.ebay.com/sell/marketing/v1/ad_report_task/TASK1' });
        return;
      }
      if(spec.method === 'GET' && spec.path.indexOf('ad_report_task/') >= 0){
        cb(null, 200, { reportTaskStatus: 'SUCCESS', reportHref: 'https://api.ebay.com/sell/marketing/v1/ad_report/TASK1' });
        return;
      }
      if(spec.path.indexOf('ad_report/') >= 0){
        cb(null, 200, 'listing_id\ttitle\tad_fees\tsale_amount\tclicks\timpressions\tad_rate\n1001\tMonitor\t12\t20\t4\t100\t10\n');
        return;
      }
      cb(null, 200, {});
    }
  };
  var out = { calls: calls, problems: [] };
  syncAutoAccept(client, settings, function(err, offer){
    out.offer = offer;
    if(err) out.problems.push(err.message);
    createMarkdownDrafts(client, offer.items, settings, now, function(e2, drafts){
      out.drafts = drafts;
      if(e2) out.problems.push(e2.message);
      var draft = drafts && drafts.drafts && drafts.drafts[0];
      approveMarkdown(client, draft, now, function(e3, approved){
        out.approved = approved;
        if(e3) out.problems.push(e3.message);
        pullPayoutWeek(client, now, 'production', function(e4, pay){
          out.payout = pay;
          if(e4) out.problems.push(e4.message);
          pullOrders(client, function(e5, orders){
            out.orders = orders;
            if(e5) out.problems.push(e5.message);
            pullPromoted(client, null, now, function(e6, promoted){
              out.promoted = promoted;
              if(e6) out.problems.push(e6.message);
              calls.forEach(function(call){
                if(call.xml && call.xml.indexOf('MinimumBestOfferPrice') >= 0) out.problems.push('auto-decline was sent');
                if(call.path && call.path.indexOf('negotiation') >= 0) out.problems.push('negotiation api was called');
                if(call.body && call.body.promotionStatus === 'SCHEDULED' && call.method === 'POST') out.problems.push('a sale was created already live');
              });
              if(promoted && promoted.suggestions){
                promoted.suggestions.forEach(function(s){ if(s.apply !== false) out.problems.push('an ad suggestion would apply itself'); });
              }
              out.done = true;
            });
          });
        });
      });
    });
  });
  return out;
}

var DIM_DIVISOR = 139;
var USPS_DIM_CU_IN = 1728;
var SHIP_GAP_LB = 1;
var SHIP_GAP_DOLLARS = 2;
var DEFAULT_SHIP_ZIP = '10001';
var SHIP_FIX_TEXT = 'Use a flat rate plus a charge for each extra item, or relist them as one lot in the real combined box, or limit each buyer to one. This check does not change the listing.';

module.exports = {
  MARKDOWN_PERCENTS: MARKDOWN_PERCENTS,
  defaultSettings: defaultSettings,
  normalizeSettings: normalizeSettings,
  acceptPriceFor: acceptPriceFor,
  bestOfferXml: bestOfferXml,
  reviseAutoAcceptXml: reviseAutoAcceptXml,
  revisePriceXml: revisePriceXml,
  bestOfferUnsupported: bestOfferUnsupported,
  staleRows: staleRows,
  staleCsv: staleCsv,
  snapMarkdownPercent: snapMarkdownPercent,
  markdownQuote: markdownQuote,
  markdownPlan: markdownPlan,
  draftBodies: draftBodies,
  liveMarkdownBody: liveMarkdownBody,
  summarizeWeek: summarizeWeek,
  weekBounds: weekBounds,
  inPacificWeek: inPacificWeek,
  classifyRevise: classifyRevise,
  offerRunLine: offerRunLine,
  offerStartLine: offerStartLine,
  offerProgressLine: offerProgressLine,
  beginOfferRun: beginOfferRun,
  advanceOfferRun: advanceOfferRun,
  finishOfferRun: finishOfferRun,
  publicOfferStatus: publicOfferStatus,
  offerRunHtml: offerRunHtml,
  storeSaleEnd: storeSaleEnd,
  attachSaleRetry: attachSaleRetry,
  financesHost: financesHost,
  ordersFromFulfillment: ordersFromFulfillment,
  mergeOrders: mergeOrders,
  ordersSince: ordersSince,
  reportTaskBody: reportTaskBody,
  PROMOTED_MODELS: PROMOTED_MODELS,
  mergeReportRows: mergeReportRows,
  promotedHasPending: promotedHasPending,
  promotedTaskStale: promotedTaskStale,
  ebayErrorInfo: ebayErrorInfo,
  decodeReportBody: decodeReportBody,
  promotedTaskFresh: promotedTaskFresh,
  parseReportTsv: parseReportTsv,
  suggestAdChanges: suggestAdChanges,
  reconnectNote: reconnectNote,
  reconnectPlain: reconnectPlain,
  listingsReconnectBar: listingsReconnectBar,
  missingScopeNames: missingScopeNames,
  parseActiveXml: parseActiveXml,
  pullActiveListings: pullActiveListings,
  runBestOfferSync: runBestOfferSync,
  liveCountHeader: liveCountHeader,
  bestOfferPlan: bestOfferPlan,
  liveSettingsChange: liveSettingsChange,
  syncAutoAccept: syncAutoAccept,
  createMarkdownDrafts: createMarkdownDrafts,
  approveMarkdown: approveMarkdown,
  pullOrders: pullOrders,
  pullPayoutWeek: pullPayoutWeek,
  pullPromoted: pullPromoted,
  settingsPageHtml: settingsPageHtml,
  stalePageHtml: stalePageHtml,
  ordersPageHtml: ordersPageHtml,
  markdownPageHtml: markdownPageHtml,
  payoutsPageHtml: payoutsPageHtml,
  promotedPageHtml: promotedPageHtml,
  toolsNav: toolsNav,
  pageShell: pageShell,
  rehearse: rehearse,
  photoRepairSkuList: photoRepairSkuList,
  pictureRepairExcluded: pictureRepairExcluded,
  photoFlagReason: photoFlagReason,
  photoCheckItemXml: photoCheckItemXml,
  parsePhotoItemXml: parsePhotoItemXml,
  pullPhotoCheck: pullPhotoCheck,
  selectPhotoScope: selectPhotoScope,
  photoReadOutcome: photoReadOutcome,
  claimPhotoScan: claimPhotoScan,
  photoJobView: photoJobView,
  notTriedRows: notTriedRows,
  runPhotoRepairBatch: runPhotoRepairBatch,
  photoRepairCount: photoRepairCount,
  planPictureRepair: planPictureRepair,
  hostedPictureFromXml: hostedPictureFromXml,
  revisePicturesOutcome: revisePicturesOutcome,
  pictureRepairAfterUploads: pictureRepairAfterUploads,
  photoRepairStatusText: photoRepairStatusText,
  describePhotoFlags: describePhotoFlags,
  photoRepairPanelHtml: photoRepairPanelHtml,
  photoCheckPageHtml: photoCheckPageHtml,
  revisePicturesXml: revisePicturesXml,
  ebayHostedPhotoCount: ebayHostedPhotoCount,
  classifyEbayPictures: classifyEbayPictures,
  zipStored: zipStored,
  snapshotItemFile: snapshotItemFile,
  snapshotSkuReport: snapshotSkuReport,
  inspectSnapshot: inspectSnapshot,
  restoreSnapshot: restoreSnapshot,
  planPhotoCleanup: planPhotoCleanup,
  planSnapshotCleanup: planSnapshotCleanup,
  directoryUsage: directoryUsage,
  cleanupLogLine: cleanupLogLine,
  cleanHostedPhotos: cleanHostedPhotos,
  notePhotosCleaned: notePhotosCleaned,
  DIM_DIVISOR: DIM_DIVISOR,
  USPS_DIM_CU_IN: USPS_DIM_CU_IN,
  SHIP_GAP_LB: SHIP_GAP_LB,
  SHIP_GAP_DOLLARS: SHIP_GAP_DOLLARS,
  DEFAULT_SHIP_ZIP: DEFAULT_SHIP_ZIP,
  shipCostForPounds: shipCostForPounds,
  shipCheckZip: shipCheckZip,
  packBoxes: packBoxes,
  billableFor: billableFor,
  carrierFor: carrierFor,
  domesticShipMode: domesticShipMode,
  shipCheckQuantities: shipCheckQuantities,
  packageFromRecord: packageFromRecord,
  parseShipGetItem: parseShipGetItem,
  parseItemShippingCost: parseItemShippingCost,
  evaluateShipListing: evaluateShipListing,
  shipGetItemXml: shipGetItemXml,
  shipGetRateXml: shipGetRateXml,
  pullShipCheck: pullShipCheck,
  shipCheckPageHtml: shipCheckPageHtml,
  policyWeightLimitLb: policyWeightLimitLb,
  packageAuditRow: packageAuditRow,
  packageAuditCsv: packageAuditCsv,
  packageAuditReport: packageAuditReport,
  pullPackageAudit: pullPackageAudit,
  packageAuditPageHtml: packageAuditPageHtml,
  packageAuditJobStart: packageAuditJobStart,
  packageAuditJobProgress: packageAuditJobProgress,
  packageAuditJobFinish: packageAuditJobFinish,
  packageAuditJobView: packageAuditJobView
};

function pictureRepairExcluded(sku, rec){
  var names = [String(sku || ''), String(rec && rec.sku || ''), String(rec && rec.listing && rec.listing.custom_sku || '')];
  return names.some(function(n){ return n && packageRevise.isProtectedSku(n); });   // the shared check: 3099, 3099-B1, 3100, 3100-B1
}
function photoRepairSkuList(records, now){
  var ids = [];
  var seen = {};
  var cutoff = (now || Date.now()) - 3 * 24 * 60 * 60 * 1000;
  (records || []).forEach(function(rec){
    var sku = String(rec && rec.sku || '').split('-')[0];
    if(pictureRepairExcluded(sku, rec)) return;
    if(!sku || seen[sku] || !rec.ebay_item_id) return;
    if(rec.sale && (rec.sale.sold_price != null || parseInt(rec.sale.quantity_sold, 10) > 0)) return;
    var when = Date.parse(rec.listed_at || rec.published_at || (rec.meta && rec.meta.timestamp) || '');
    if(when >= cutoff){ ids.push(sku); seen[sku] = true; }
  });
  return ids;
}
function revisePicturesXml(itemId, urls){
  var pics = (urls || []).map(function(url){ return '<PictureURL>' + xmlEscape(url) + '</PictureURL>'; }).join('');
  return '<?xml version="1.0" encoding="utf-8"?><ReviseItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><Item><ItemID>'
    + xmlEscape(itemId) + '</ItemID><PictureDetails>' + pics + '</PictureDetails></Item></ReviseItemRequest>';
}
function ebayHostedPhotoCount(xml){
  return classifyEbayPictures(xml).hosted;
}
function decodeXmlText(value){
  return String(value || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}
function pictureUrlKind(url){
  var u = String(url || '');
  if(/ebayimg\.com|ebaystatic\.com/i.test(u)) return 'ebay-hosted';
  if(/\/api\/photo\//i.test(u)) return 'private-app-url';
  return 'other';
}
function classifyEbayPictures(xml){
  var text = String(xml || '');
  var block = (text.match(/<PictureDetails[\s\S]*?<\/PictureDetails>/) || [''])[0];
  var tags = block.match(/<PictureURL>([\s\S]*?)<\/PictureURL>/g) || [];
  var urls = tags.map(function(t){ return decodeXmlText(t.replace(/<\/?PictureURL>/g, '')); }).filter(Boolean);
  var galleryMatch = block.match(/<GalleryURL>([\s\S]*?)<\/GalleryURL>/);
  var gallery = galleryMatch ? decodeXmlText(galleryMatch[1]) : '';
  var source = 'picture-url';
  // GetMyeBaySelling's active list only carries GalleryURL. It is the listing's gallery
  // photo, so when there is no PictureURL it tells us whether buyers see a photo.
  if(!urls.length && gallery){
    urls = [gallery];
    source = 'gallery-url';
  }
  var hosted = urls.filter(function(url){ return pictureUrlKind(url) === 'ebay-hosted'; });
  var ours = urls.filter(function(url){ return pictureUrlKind(url) === 'private-app-url'; });
  var kind = 'none';
  if(hosted.length) kind = 'ebay-hosted';
  else if(ours.length) kind = 'private-app-url';
  else if(urls.length) kind = 'other';
  return { kind: kind, count: urls.length, hosted: hosted.length, urls: urls.slice(0, 6), source: urls.length ? source : '', galleryUrl: gallery };
}
function photoFlagReason(pictures){
  pictures = pictures || { count: 0, hosted: 0, urls: [] };
  if(!pictures.count) return 'no pictures';
  var foreign = (pictures.urls || []).filter(function(url){ return pictureUrlKind(url) !== 'ebay-hosted'; });
  if(foreign.length || pictures.hosted < pictures.count) return 'picture URL is not hosted on eBay';
  return '';
}
function photoCheckItemXml(itemId){
  var id = String(itemId || '').replace(/\D/g, '');
  return '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
    + xmlEscape(id) + '</ItemID><IncludeItemSpecifics>false</IncludeItemSpecifics>'
    + '<OutputSelector>Item.ItemID</OutputSelector><OutputSelector>Item.SKU</OutputSelector><OutputSelector>Item.Title</OutputSelector>'
    + '<OutputSelector>Item.ListingStatus</OutputSelector><OutputSelector>Item.SellingStatus.ListingStatus</OutputSelector>'
    + '<OutputSelector>Item.SellingStatus.QuantitySold</OutputSelector><OutputSelector>Item.PictureDetails.PictureURL</OutputSelector></GetItemRequest>';
}
function parsePhotoItemXml(xml){
  var text = String(xml || '');
  var ack = tag(text, 'Ack');
  var selling = (text.match(/<SellingStatus[\s\S]*?<\/SellingStatus>/) || [''])[0];
  return {
    ok: !ack || ack === 'Success' || ack === 'Warning',
    error: (ack && ack !== 'Success' && ack !== 'Warning') ? (tag(text, 'ShortMessage') || 'eBay did not return this item') : '',
    itemId: tag(text, 'ItemID'),
    sku: tag(text, 'SKU'),
    title: tag(text, 'Title'),
    listingStatus: tag(selling, 'ListingStatus') || tag(text, 'ListingStatus'),
    quantitySold: parseInt(tag(selling, 'QuantitySold') || tag(text, 'QuantitySold'), 10) || 0,
    pictures: classifyEbayPictures(text)
  };
}
function skuKeyList(sku){
  var s = String(sku || '').trim();
  if(!s) return [];
  return [s.toLowerCase(), s.split('-')[0].toLowerCase()];
}
// A typed SKU matches the eBay SKU, its number before the dash, or the eBay item id.
function namedPhotoMatch(item, want){
  var keys = skuKeyList(item && item.sku);
  var id = String((item && item.itemId) || '').replace(/\D/g, '');
  if(id) keys.push(id);
  for(var n = 0; n < keys.length; n++){ if(want[keys[n]]) return true; }
  return false;
}
function missingNamedPhotoSkus(items, named){
  var out = [];
  (named || []).forEach(function(sku){
    var want = {};
    skuKeyList(sku).forEach(function(key){ if(key) want[key] = true; });
    var found = (items || []).some(function(item){ return namedPhotoMatch(item, want); });
    if(!found) out.push(String(sku));
  });
  return out;
}
function selectPhotoScope(items, opts, now){
  items = items || [];
  opts = opts || {};
  if(opts.all) return items.slice();
  var hasDays = opts.days != null && opts.days !== '' && Number(opts.days) > 0;
  var named = opts.skus || [];
  if(!hasDays && !named.length) return items.slice();
  var days = hasDays ? Number(opts.days) : 14;
  var cutoff = (now || Date.now()) - days * 24 * 60 * 60 * 1000;
  var want = {};
  named.forEach(function(sku){
    skuKeyList(sku).forEach(function(key){ if(key) want[key] = true; });
  });
  return items.filter(function(item){
    if(namedPhotoMatch(item, want)) return true;
    if(!hasDays) return false;
    var start = Date.parse((item && item.startTime) || '');
    return !!(start && start >= cutoff);
  });
}
function uncheckedPhotoRow(item, notTried){
  return {
    itemId: String((item && item.itemId) || ''),
    sku: (item && item.sku) || '',
    title: (item && item.title) || '',
    reason: 'could not check',
    couldNotCheck: true,
    pictures: 'unread',
    notTried: !!notTried
  };
}
function photoReadOutcome(err, xml){
  var limit = tradingUsage.asLimit(err, xml);
  if(limit) return { couldNotCheck: true, usageLimit: true, reason: 'could not check' };
  if(err) return { couldNotCheck: true, reason: 'could not check' };
  var text = String(xml || '').trim();
  if(!text || !/<Item[\s>]/i.test(text)) return { couldNotCheck: true, reason: 'could not check' };
  var parsed = parsePhotoItemXml(text);
  if(!parsed.ok) return { couldNotCheck: true, reason: 'could not check' };
  return { couldNotCheck: false, parsed: parsed };
}
function pullPhotoCheck(client, cb, opts){
  opts = opts || {};
  pullActiveListings(client, function(err, items){
    if(err){
      if(tradingUsage.isUsageLimit(err)){
        cb(null, { readOnly: true, wrote: false, dryRun: true, checked: 0, flagged: [], unchecked: [], error: tradingUsage.LIMIT_TEXT, usageLimit: true });
        return;
      }
      cb(err);
      return;
    }
    var chosen = selectPhotoScope(items, opts, opts.now || Date.now());
    var flagged = [];
    var unchecked = [];
    missingNamedPhotoSkus(items, opts.skus || []).forEach(function(sku){
      unchecked.push({ itemId: '', sku: sku, title: '', reason: 'could not check', couldNotCheck: true, pictures: 'unread', notTried: false, note: 'Not found among active eBay listings.' });
    });
    function progress(done){
      if(typeof opts.onProgress !== 'function') return;
      try {
        opts.onProgress({ done: done, total: chosen.length, flagged: flagged.slice(), unchecked: unchecked.slice() });
      } catch(e){}
    }
    function finish(stopped){
      cb(null, {
        readOnly: true,
        wrote: false,
        dryRun: true,
        checked: chosen.length,
        flagged: flagged,
        unchecked: unchecked,
        error: stopped ? tradingUsage.LIMIT_TEXT : '',
        usageLimit: !!stopped
      });
    }
    function begin(block){
      if(block){
        chosen.forEach(function(item){ unchecked.push(uncheckedPhotoRow(item, true)); });
        progress(0);
        cb(null, { readOnly: true, wrote: false, dryRun: true, checked: 0, flagged: [], unchecked: unchecked, error: block, stopped: true });
        return;
      }
      var i = 0;
      function next(){
        if(i >= chosen.length){ finish(false); return; }
        var item = chosen[i++];
        var done = i;
        console.log('[PHOTO] check ' + done + '/' + chosen.length + ' ' + (item.sku || item.itemId || ''));
        if(item.picturesKnown){
          var knownReason = photoFlagReason(item.pictures);
          if(knownReason){
            flagged.push({
              itemId: String(item.itemId || ''),
              sku: item.sku || '',
              title: item.title || '',
              reason: knownReason,
              pictures: item.pictures.kind,
              count: item.pictures.count,
              pictureSource: item.pictures.source || ''
            });
          }
          progress(done);
          next();
          return;
        }
        client.trading('GetItem', photoCheckItemXml(item.itemId), function(e2, status, xml){
          var outcome = photoReadOutcome(e2, xml);
          if(outcome.couldNotCheck){
            unchecked.push(uncheckedPhotoRow(item, false));
            progress(done);
            if(outcome.usageLimit){
              while(i < chosen.length) unchecked.push(uncheckedPhotoRow(chosen[i++], true));
              progress(chosen.length);
              finish(true);
              return;
            }
            next();
            return;
          }
          var parsed = outcome.parsed;
          var reason = photoFlagReason(parsed.pictures);
          if(reason){
            flagged.push({
              itemId: parsed.itemId || String(item.itemId || ''),
              sku: parsed.sku || item.sku || '',
              title: parsed.title || item.title || '',
              reason: reason,
              pictures: parsed.pictures.kind,
              count: parsed.pictures.count,
              pictureSource: 'getitem'
            });
          }
          progress(done);
          next();
        });
      }
      progress(0);
      next();
    }
    var need = chosen.filter(function(item){ return !item.picturesKnown; }).length;
    if(need > 0 && typeof opts.room === 'function'){
      opts.room(need, function(block){ begin(block || ''); });
      return;
    }
    begin('');
  });
}
function claimPhotoScan(state, id){
  if(state && (state.status === 'running' || state.status === 'starting')){
    return { started: false, job: state };
  }
  return {
    started: true,
    job: {
      id: String(id || ('photo-' + Date.now())),
      status: 'running',
      done: 0,
      total: 0,
      checked: 0,
      flagged: [],
      unchecked: [],
      error: '',
      usageLimit: false,
      readOnly: true,
      wrote: false,
      dryRun: true
    }
  };
}
function photoJobView(job){
  job = job || {};
  var done = job.done || 0;
  var total = job.total || 0;
  return {
    jobId: job.id || '',
    status: job.status || 'idle',
    done: done,
    total: total,
    progress: done + '/' + total,
    readOnly: true,
    wrote: false,
    dryRun: true,
    checked: job.checked || 0,
    flagged: job.flagged || [],
    unchecked: job.unchecked || [],
    error: job.error || '',
    usageLimit: !!job.usageLimit
  };
}
function notTriedRows(rows){
  return (rows || []).map(function(row){
    var sku = typeof row === 'string' ? row : (row && row.sku);
    return {
      sku: String(sku || ''),
      itemId: (row && row.itemId) || '',
      revised: false,
      uploaded: 0,
      notTried: true,
      skip: 'not tried',
      changes: 'none'
    };
  });
}
function runPhotoRepairBatch(plan, io, cb){
  plan = plan || [];
  io = io || {};
  var results = [];
  var i = 0;
  function finish(usageLimit){
    cb(null, { results: results, usageLimit: !!usageLimit, error: usageLimit ? tradingUsage.LIMIT_TEXT : '' });
  }
  function stop(){
    while(i < plan.length) results.push(notTriedRows([plan[i++]])[0]);
    finish(true);
  }
  function next(){
    if(i >= plan.length){ finish(false); return; }
    var row = plan[i++];
    if(!row || !row.wouldRevisePictures){
      results.push({
        sku: String((row && row.sku) || ''),
        itemId: (row && row.itemId) || '',
        revised: false,
        uploaded: 0,
        skip: (row && row.skip) || 'not changed',
        changes: 'none'
      });
      next();
      return;
    }
    var stems = (typeof io.stems === 'function' ? io.stems(row.sku) : []) || [];
    var uploads = [];
    var p = 0;
    function uploadNext(){
      if(!stems.length){
        uploads.push({ ok: false, url: '', error: 'No photo files on disk for this SKU.' });
        finishSku();
        return;
      }
      if(p >= stems.length){ finishSku(); return; }
      var stem = stems[p++];
      io.upload(row.sku, stem, function(upErr, url){
        if(tradingUsage.asLimit(upErr)){
          results.push({ sku: String(row.sku || ''), itemId: row.itemId || '', revised: false, uploaded: uploads.length, error: tradingUsage.LIMIT_TEXT, usageLimit: true, changes: 'none' });
          stop();
          return;
        }
        var hosted = url && /ebayimg\.com/i.test(String(url)) && String(url).indexOf('/api/photo/') < 0;
        if(upErr || !hosted){
          uploads.push({ ok: false, url: '', error: (upErr && upErr.message) || 'Photo upload did not return an eBay URL' });
          finishSku();
          return;
        }
        uploads.push({ ok: true, url: url, error: '' });
        uploadNext();
      });
    }
    function finishSku(){
      var decision = pictureRepairAfterUploads(uploads);
      if(!decision.revise){
        results.push({ sku: String(row.sku || ''), itemId: row.itemId || '', revised: false, uploaded: 0, error: decision.error, changes: 'none' });
        next();
        return;
      }
      io.revise(row.itemId, decision.urls, function(revErr, status, body){
        if(tradingUsage.asLimit(revErr, body)){
          results.push({ sku: String(row.sku || ''), itemId: row.itemId || '', revised: false, uploaded: decision.urls.length, error: tradingUsage.LIMIT_TEXT, usageLimit: true, changes: 'none' });
          stop();
          return;
        }
        var outcome = revErr ? { ok: false, error: revErr.message } : revisePicturesOutcome(status, body);
        results.push({
          sku: String(row.sku || ''),
          itemId: row.itemId || '',
          uploaded: decision.urls.length,
          revised: !!outcome.ok,
          changes: 'pictures only',
          error: outcome.ok ? '' : (outcome.error || 'Pictures were not replaced')
        });
        next();
      });
    }
    uploadNext();
  }
  next();
}
function photoRepairCount(rows){
  return (rows || []).filter(function(row){
    return !!(row && row.wouldRevisePictures && row.sku && !row.couldNotCheck && row.reason !== 'could not check');
  }).length;
}
function livePictureKind(row){
  var p = row && row.pictures;
  if(!p) return '';
  if(typeof p === 'string') return p;
  return String(p.kind || '');
}
function planPictureRepair(rows){
  return (rows || []).map(function(row){
    row = row || {};
    var skip = '';
    var unread = !!(row.couldNotCheck || row.reason === 'could not check' || row.pictures === 'unread' || (row.pictures && row.pictures.kind === 'unread'));
    if(pictureRepairExcluded(row.sku, row.record || row)) skip = '3099-B1 and 3100-B1 are left alone.';
    else if(unread) skip = 'Could not check this listing.';
    else if(row.sold || /completed|ended/i.test(String(row.listingStatus || ''))) skip = 'Sold or ended listings are not changed.';
    else if(livePictureKind(row) === 'ebay-hosted') skip = 'eBay already shows photos on this listing.';
    else if(!(row.photosOnDisk > 0)) skip = 'No photo files on disk for this SKU.';
    else if(!row.itemId) skip = 'No eBay item id is stored, so the live listing was not changed.';
    return {
      sku: String(row.sku || ''),
      itemId: row.itemId || '',
      title: row.title || '',
      photosOnDisk: row.photosOnDisk || 0,
      skip: skip,
      wouldRevisePictures: !skip,
      changes: skip ? 'none' : 'pictures only',
      pictures: row.pictures || null,
      couldNotCheck: unread
    };
  });
}
function describePhotoFlags(flagged, lookup){
  return (flagged || []).map(function(row){
    row = row || {};
    var extra = (typeof lookup === 'function' ? lookup(row) : null) || {};
    var planned = planPictureRepair([{
      sku: row.sku,
      record: extra.record || null,
      itemId: extra.itemId || row.itemId || '',
      title: row.title || '',
      listingStatus: extra.sold ? 'Completed' : (extra.listingStatus || 'Active'),
      sold: !!extra.sold,
      photosOnDisk: extra.photosOnDisk || 0,
      couldNotCheck: !!(row.couldNotCheck || row.reason === 'could not check' || row.pictures === 'unread'),
      pictures: (row.pictures && typeof row.pictures === 'object') ? row.pictures : (row.pictures ? { kind: String(row.pictures) } : null),
      reason: row.reason || ''
    }])[0];
    return {
      sku: planned.sku,
      itemId: planned.itemId,
      title: row.title || planned.title || '',
      reason: row.reason || '',
      ebayPictures: row.count || 0,
      photosOnDisk: planned.photosOnDisk,
      skip: planned.skip,
      wouldRevisePictures: planned.wouldRevisePictures,
      changes: planned.changes,
      couldNotCheck: !!planned.couldNotCheck
    };
  });
}
function photoRepairClientScript(){
  return [
    'function photoLine(row){',
    'var photos=row.photosOnDisk||0;',
    'if(row.couldNotCheck||row.reason==="could not check")return "SKU "+(row.sku||"?")+" — could not check."+(row.note?(" "+row.note):"");',
    'var change=row.wouldRevisePictures?("Would replace pictures only ("+photos+" photos on disk)."):(row.skip||"Left unchanged.");',
    'return "SKU "+(row.sku||"?")+" — "+photos+" photos on disk. "+(row.reason||"")+". "+change;',
    '}',
    'function showPhotoCheck(d){',
    'var btn=document.getElementById("photoCheckBtn");',
    'var msg=document.getElementById("photoCheckMsg");',
    'var list=document.getElementById("photoCheckList");',
    'd=d||{};',
    'if(d.jobId&&(d.status==="running"||d.status==="starting")){',
    'if(btn)btn.disabled=true;',
    'if(msg)msg.textContent="Checking "+(d.done||0)+" of "+(d.total||0)+".";',
    'setTimeout(function(){fetch("/api/photo-check?job="+encodeURIComponent(d.jobId)).then(function(r){return r.json();}).then(showPhotoCheck).catch(function(){if(btn)btn.disabled=false;if(msg)msg.textContent="Could not reach the server. Try again.";});},1200);',
    'return;',
    '}',
    'if(btn)btn.disabled=false;',
    'if(list)list.innerHTML="";',
    'if(d.error&&!d.usageLimit&&!(d.flagged&&d.flagged.length)&&!(d.unchecked&&d.unchecked.length)){if(msg)msg.textContent=d.error;return;}',
    'var rows=d.flagged||[];',
    'var missed=d.unchecked||[];',
    'var fix=[];',
    'rows.forEach(function(row){',
    'if(row.wouldRevisePictures&&row.sku&&!row.couldNotCheck&&row.reason!=="could not check")fix.push(String(row.sku));',
    '});',
    'if(d.usageLimit){if(msg)msg.textContent="eBay\'s daily limit is used up. Try again after 12:00 AM Pacific.";}',
    'else if(d.error&&!fix.length){if(msg)msg.textContent=d.error;}',
    'else if(!rows.length&&!missed.length){if(msg)msg.textContent=(d.checked||0)+" listings checked. None need photos.";}',
    'else if(!fix.length&&missed.length){if(msg)msg.textContent=missed.length+" listing"+(missed.length===1?"":"s")+" could not be checked.";}',
    'else if(msg){msg.textContent=fix.length+" listing"+(fix.length===1?"":"s")+" need photos."+(missed.length?(" "+missed.length+" could not be checked."):"");}',
    'function add(text){if(!list)return;var li=document.createElement("li");li.style.margin="0 0 10px";li.textContent=text;list.appendChild(li);}',
    'rows.forEach(function(row){add(photoLine(row));});',
    'missed.forEach(function(row){add(photoLine(row));});',
    'var box=document.getElementById("photoRepairBox");',
    'var rb=document.getElementById("photoRepairBtn");',
    'if(fix.length&&box&&rb){box.style.display="block";rb.textContent="Put photos back on eBay ("+fix.length+" listing"+(fix.length===1?"":"s")+")";rb.onclick=function(){repairPhotos(fix);};}',
    'else if(box){box.style.display="none";}',
    '}',
    'document.getElementById("photoCheckBtn").onclick=function(){',
    'var btn=document.getElementById("photoCheckBtn");',
    'var msg=document.getElementById("photoCheckMsg");',
    'var all=document.getElementById("photoCheckAll");',
    'var extraEl=document.getElementById("photoExtraSkus");',
    'var extra=extraEl?(extraEl.value||"").trim():"";',
    'if(all&&all.checked){',
    'if(!confirm("This checks every active listing. It uses a lot of eBay\'s daily allowance. Continue?"))return;',
    '}',
    'btn.disabled=true;if(msg)msg.textContent="Checking listings...";',
    'var req;',
    'if(all&&all.checked){req=fetch("/api/photo-check?all=1"+(extra?("&skus="+encodeURIComponent(extra)):""));}',
    'else if(extra){req=fetch("/api/photo-check?skus="+encodeURIComponent(extra));}',
    'else{req=fetch("/api/photo-check");}',
    'req.then(function(r){return r.json();}).then(showPhotoCheck).catch(function(){btn.disabled=false;if(msg)msg.textContent="Could not reach the server. Try again.";});',
    '};',
    'function repairPhotos(skus){',
    'var pin=(document.getElementById("photoPin")||{}).value||"";',
    'var msg=document.getElementById("photoCheckMsg");',
    'var btn=document.getElementById("photoRepairBtn");',
    'if(!pin){msg.textContent="Enter Kendall\'s PIN.";return;}',
    'if(!confirm("This will change "+skus.length+" live eBay listing"+(skus.length===1?"":"s")+"\\n\\nPhotos are put back on each listing. Price and title are not changed. Continue?")){msg.textContent="Nothing was sent.";return;}',
    'btn.disabled=true;msg.textContent="Putting photos on eBay...";',
    'fetch("/api/photo-repair",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pin:pin,skus:skus,apply:true,confirmed:true})}).then(function(r){return r.json();}).then(function(d){',
    'btn.disabled=false;d=d||{};',
    'var rows=d.results||[];',
    'var replaced=rows.filter(function(row){return row&&row.revised===true;});',
    'var failed=rows.some(function(row){return row&&!row.notTried&&(row.error||(row.revised!==true&&!row.skip));});',
    'if(d.usageLimit){msg.textContent="eBay\'s daily limit is used up. Try again after 12:00 AM Pacific.";}',
    'else if(d.stopped&&d.error){msg.textContent=d.error;}',
    'else if(d.success===true&&!failed&&replaced.length){msg.textContent="Finished. Pictures replaced on "+replaced.length+" listing"+(replaced.length===1?"":"s")+".";}',
    'else{msg.textContent=rows.length?"Photos were not changed.":((d&&d.error)||"Photos were not changed.");}',
    'var out=document.getElementById("photoRepairList");out.innerHTML="";',
    'rows.forEach(function(row){',
    'var li=document.createElement("li");li.style.margin="0 0 8px";',
    'var line=row.notTried?"not tried":(row.error||row.skip||(row.revised?("pictures replaced ("+(row.uploaded||0)+" uploaded)"):"not changed"));',
    'li.textContent="SKU "+(row.sku||"?")+": "+line;',
    'out.appendChild(li);',
    '});',
    '}).catch(function(){btn.disabled=false;msg.textContent="Could not reach the server. Try again.";});',
    '};'
  ].join('');
}
function photoRepairPanelHtml(){
  var button = 'display:block;width:100%;max-width:420px;box-sizing:border-box;margin:8px 0;padding:14px 16px;font-size:17px;font-weight:bold;color:#fff;border:none;border-radius:8px;';
  return '<div id="photoRepair">'
    + '<button type="button" id="photoCheckBtn" style="' + button + 'background:#1565c0;">Check listing photos</button>'
    + '<label style="display:block;margin:8px 0;font-size:16px;max-width:420px;"><input id="photoCheckAll" type="checkbox" style="width:18px;height:18px;vertical-align:middle;"> Check all listings</label>'
    + '<label for="photoExtraSkus" style="display:block;margin:8px 0;font-size:16px;max-width:420px;">Also these SKUs</label>'
    + '<input id="photoExtraSkus" type="text" inputmode="text" autocomplete="off" placeholder="3125-C2" style="display:block;width:100%;max-width:420px;box-sizing:border-box;padding:12px;font-size:16px;margin:0 0 8px;">'
    + '<p id="photoCheckMsg" style="font-weight:bold;"></p>'
    + '<ul id="photoCheckList" style="padding-left:18px;"></ul>'
    + '<div id="photoRepairBox" style="display:none;">'
    + '<label for="photoPin" style="display:block;margin-top:8px;">Kendall\'s PIN</label>'
    + '<input id="photoPin" type="password" inputmode="numeric" autocomplete="off" style="padding:12px;font-size:16px;width:100%;max-width:220px;box-sizing:border-box;">'
    + '<button type="button" id="photoRepairBtn" style="' + button + 'background:#2e7d32;">Put photos back on eBay</button>'
    + '<ul id="photoRepairList" style="padding-left:18px;"></ul>'
    + '</div><script>' + photoRepairClientScript() + '</script></div>';
}
function photoCheckPageHtml(result, role){
  result = result || {};
  return pageShell('Missing photos', role, '<h1>Missing photos</h1>'
    + '<p>This checks listings from the last 14 days. It only reads. A listing is shown when it has no eBay pictures. If a listing could not be checked, it is not counted. Putting photos back needs Kendall\'s PIN and changes the pictures only.</p>'
    + (result.error ? noteBox(result.error) : '')
    + photoRepairPanelHtml());
}
function crc32(buf){
  if(!crc32.table){
    var table = [];
    for(var n = 0; n < 256; n++){
      var c = n;
      for(var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    crc32.table = table;
  }
  var crc = 0xffffffff;
  for(var i = 0; i < buf.length; i++) crc = crc32.table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function zipStored(files){
  var parts = [];
  var central = [];
  var offset = 0;
  (files || []).forEach(function(file){
    var name = Buffer.from(String(file.name || 'photo.jpg'));
    var data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data || '');
    var sum = crc32(data);
    var local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    parts.push(local, data);
    var cen = Buffer.alloc(46 + name.length);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(sum, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    name.copy(cen, 46);
    central.push(cen);
    offset += local.length + data.length;
  });
  var centralBuf = Buffer.concat(central);
  var end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat([centralBuf, end]));
}

var SNAPSHOT_BANNED = {
  'ebay-tokens.json': 1,
  'orders.json': 1,
  'seller-settings.json': 1,
  'settings.json': 1,
  'listings.json': 1,
  'sku_counter.json': 1
};
function snapshotItemFile(member){
  var n = String(member || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if(!n || n.charAt(0) === '/' || n.indexOf('\0') >= 0 || n.indexOf('..') >= 0) return null;
  var parts = n.split('/');
  if(parts.length !== 3 || parts[0] !== 'items') return null;
  if(!/^\d+$/.test(parts[1])) return null;
  var file = parts[2];
  if(!file || !/^[A-Za-z0-9._-]+$/.test(file)) return null;
  var lower = file.toLowerCase();
  if(SNAPSHOT_BANNED[lower] || /token|secret|credential|password/.test(lower)) return null;
  return { sku: parts[1], file: file };
}
function snapshotSkuReport(filesBySku){
  filesBySku = filesBySku || {};
  return Object.keys(filesBySku).filter(function(sku){ return /^\d+$/.test(sku); }).sort(function(a, b){
    return parseInt(a, 10) - parseInt(b, 10);
  }).map(function(sku){
    var files = filesBySku[sku] || {};
    var names = Object.keys(files);
    var photos = names.filter(function(name){ return /\.jpe?g$/i.test(name); }).sort();
    var itemId = '';
    if(typeof files['listing.json'] === 'string'){
      try { itemId = String(JSON.parse(files['listing.json']).ebay_item_id || ''); } catch(e){ itemId = ''; }
    }
    return { sku: sku, inSnapshot: names.length > 0, photoCount: photos.length, photos: photos, itemId: itemId };
  });
}
function snapshotMembers(tarPath){
  var child = require('child_process');
  var out = child.execFileSync('tar', ['-tzf', tarPath], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  var chosen = [];
  String(out).split(/\r?\n/).forEach(function(member){
    if(!member || /\/$/.test(member)) return;
    var hit = snapshotItemFile(member);
    if(hit) chosen.push({ member: member, sku: hit.sku, file: hit.file });
  });
  return chosen;
}
function inspectSnapshot(tarPath){
  var child = require('child_process');
  var chosen = snapshotMembers(tarPath);
  var bySku = {};
  chosen.forEach(function(hit){
    if(!bySku[hit.sku]) bySku[hit.sku] = {};
    if(hit.file === 'listing.json'){
      bySku[hit.sku]['listing.json'] = child.execFileSync('tar', ['-xOzf', tarPath, '--', hit.member], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    } else {
      bySku[hit.sku][hit.file] = true;
    }
  });
  return { members: chosen, skus: snapshotSkuReport(bySku) };
}
function restoreSnapshot(tarPath, itemsDir, skus){
  var fs = require('fs');
  var path = require('path');
  var child = require('child_process');
  var info = inspectSnapshot(tarPath);
  var allow = {};
  (skus || []).forEach(function(sku){
    var n = String(sku || '').replace(/\D/g, '');
    if(n) allow[n] = true;
  });
  var restored = [];
  var skipped = [];
  if(!Object.keys(allow).length){
    return { restored: restored, skipped: skipped, skus: info.skus, hidden: false, note: 'Name the SKUs to restore.' };
  }
  var members = info.members.filter(function(hit){ return allow[hit.sku]; });
  if(!members.length) return { restored: restored, skipped: skipped, skus: info.skus, hidden: false };
  var tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-snap-'));
  try {
    child.execFileSync('tar', ['-xzf', tarPath, '-C', tmp, '--'].concat(members.map(function(hit){ return hit.member; })), { maxBuffer: 32 * 1024 * 1024 });
    var tmpRoot = path.resolve(tmp);
    var itemsRoot = path.resolve(itemsDir);
    var wroteListing = {};
    members.forEach(function(hit){
      var src = path.resolve(tmpRoot, String(hit.member).replace(/^\.\//, ''));
      if(src.indexOf(tmpRoot + path.sep) !== 0) return;
      var srcStat;
      try { srcStat = fs.lstatSync(src); } catch(e){ return; }
      if(!srcStat.isFile()) return;
      var destDir = path.resolve(itemsRoot, hit.sku);
      if(destDir.indexOf(itemsRoot + path.sep) !== 0) return;
      var dest = path.resolve(destDir, hit.file);
      if(dest.indexOf(destDir + path.sep) !== 0) return;
      if(/\.(jpe?g)$/i.test(hit.file) && fs.existsSync(dest)){
        skipped.push(hit.sku + '/' + hit.file);
        return;
      }
      fs.mkdirSync(destDir, { recursive: true });
      if(hit.file === 'listing.json' && fs.existsSync(dest)){
        skipped.push(hit.sku + '/listing.json');
        return;
      }
      fs.copyFileSync(src, dest);
      if(hit.file === 'listing.json') wroteListing[hit.sku] = true;
      if(restored.indexOf(hit.sku) < 0) restored.push(hit.sku);
    });
    Object.keys(wroteListing).forEach(function(sku){
      var lp = path.join(itemsRoot, sku, 'listing.json');
      if(!fs.existsSync(lp)) return;
      var rec;
      try { rec = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ return; }
      rec.hidden_from_page = true;
      rec.hidden_at = new Date().toISOString();
      fs.writeFileSync(lp, JSON.stringify(rec, null, 2));
    });
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch(e){}
  }
  return { restored: restored, skipped: skipped, skus: info.skus, hidden: true };
}

function planPhotoCleanup(record, pictures, now, retentionDays){
  var days = keepDays(retentionDays, 30);
  var itemId = String(record && record.ebay_item_id || '').replace(/\D/g, '');
  if(!itemId) return { remove: false, ask: false, itemId: '', reason: 'no item id' };
  var when = Date.parse(record && (record.listed_at || record.published_at) || '');
  if(!(when > 0)) return { remove: false, ask: false, itemId: itemId, reason: 'not published' };
  var ageDays = ((now || Date.now()) - when) / 86400000;
  if(!(ageDays >= days)) return { remove: false, ask: false, itemId: itemId, reason: 'published less than ' + days + ' days ago' };
  if(!pictures) return { remove: false, ask: true, itemId: itemId, reason: 'check eBay' };
  if(pictures.kind === 'ebay-hosted' && pictures.hosted > 0) return { remove: true, ask: false, itemId: itemId, reason: 'eBay is hosting the pictures' };
  return { remove: false, ask: false, itemId: itemId, reason: 'eBay pictures are not hosted' };
}
function planSnapshotCleanup(files, now, retentionDays){
  var days = keepDays(retentionDays, 14);
  var preclear = (files || []).filter(function(file){ return /^pre-clear-\d+\.tar\.gz$/.test(String(file && file.name || '')); });
  preclear.sort(function(a, b){ return Date.parse(b.time) - Date.parse(a.time); });
  var remove = [];
  preclear.forEach(function(file, i){
    if(i === 0) return;
    var age = (now || Date.now()) - Date.parse(file.time);
    if(age > days * 86400000) remove.push(file.name);
  });
  return { keep: preclear.length ? preclear[0].name : '', remove: remove };
}
function directoryUsage(root){
  var fs = require('fs');
  var path = require('path');
  var bytes = 0, items = 0, photos = 0;
  function walk(dir, top){
    var names;
    try { names = fs.readdirSync(dir); } catch(e){ return; }
    names.forEach(function(name){
      if(!name || name === '.' || name === '..' || name.indexOf('..') >= 0) return;
      var full = path.join(dir, name);
      var st;
      try { st = fs.lstatSync(full); } catch(e){ return; }
      if(st.isSymbolicLink()) return;
      if(st.isDirectory()){
        if(top) items++;
        walk(full, false);
      } else if(st.isFile()){
        bytes += st.size;
        if(/\.jpe?g$/i.test(name)) photos++;
      }
    });
  }
  walk(root, true);
  return { bytes: bytes, items: items, photos: photos };
}
function cleanupLogLine(photoItems, bytes, snapshots){
  var mb = Math.round((Number(bytes) || 0) / (1024 * 1024) * 10) / 10;
  return '[CLEANUP] photos removed for ' + (photoItems || 0) + ' items, freed ' + mb + ' MB; snapshots removed ' + (snapshots || 0);
}
function cleanHostedPhotos(dir, apply){
  var fs = require('fs');
  var path = require('path');
  var files = [];
  var names;
  try { names = fs.readdirSync(dir); } catch(e){ names = []; }
  names.forEach(function(name){
    if(!/^[A-Za-z0-9._-]+\.jpe?g$/i.test(name)) return;
    var full = path.join(dir, name);
    var st;
    try { st = fs.lstatSync(full); } catch(e){ return; }
    if(!st.isFile()) return;
    files.push({ name: name, path: full, size: st.size });
  });
  var bytes = files.reduce(function(sum, file){ return sum + file.size; }, 0);
  if(!apply) return { removed: 0, bytes: bytes, files: files.map(function(file){ return file.name; }) };
  var removed = 0, freed = 0;
  files.forEach(function(file){
    fs.unlinkSync(file.path);
    removed++;
    freed += file.size;
  });
  return { removed: removed, bytes: freed, files: files.map(function(file){ return file.name; }) };
}
function notePhotosCleaned(record, count, bytes, when){
  var copy = {};
  var key;
  record = record || {};
  for(key in record){ if(Object.prototype.hasOwnProperty.call(record, key)) copy[key] = record[key]; }
  copy.photos_cleaned_at = when || new Date().toISOString();
  copy.photos_cleaned_count = count;
  copy.photos_cleaned_bytes = bytes;
  return copy;
}

// Multi-quantity shipping check.
// eBay calculated shipping multiplies the listing weight by the quantity and
// keeps the one-item box (KB 1758 / 764). A real combined box is larger, so
// dimensional weight can exceed what the buyer is charged.
// FedEx and UPS apply divisor 139 on every box. USPS applies it only when the
// volume is over 1,728 cubic inches. Billable weight is the greater of the
// actual weight and that dimensional weight, rounded up to the next pound.
function shipCostForPounds(lbs){
  var cost = 8 + Math.max(0, Number(lbs) || 0) * 0.8;
  return Math.round(cost * 100) / 100;
}
function shipCheckZip(value){
  var z = String(value == null ? '' : value).replace(/\D/g, '');
  if(z.length >= 9) return z.slice(0, 5);
  if(z.length === 5) return z;
  return DEFAULT_SHIP_ZIP;
}
function shipRound(n){
  return Math.round(Number(n) * 100) / 100;
}
function ceilLb(n){
  if(!(n > 0)) return 0;
  return Math.ceil(Math.round(Number(n) * 1000) / 1000);
}
function lbText(n){
  if(n == null || n === '' || isNaN(Number(n))) return '—';
  var x = Number(n);
  if(Math.abs(x - Math.round(x)) < 0.05) return String(Math.round(x));
  return x.toFixed(1);
}
function xmlBlock(xml, name){
  var m = String(xml || '').match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1] : '';
}
function xmlBlocks(xml, name){
  var re = new RegExp('<' + name + '\\b[^>]*>[\\s\\S]*?</' + name + '>', 'g');
  return String(xml || '').match(re) || [];
}
function policyNameForId(id){
  id = String(id || '').replace(/\D/g, '');
  if(id === weightRule.POLICY.FEDEX.id) return weightRule.POLICY.FEDEX.name;
  if(id === weightRule.POLICY.HEAVY.id) return weightRule.POLICY.HEAVY.name;
  if(id === weightRule.POLICY.GA.id) return weightRule.POLICY.GA.name;
  return '';
}
function packBoxes(length, width, height, count){
  var n = parseInt(count, 10) || 1;
  if(n < 1) n = 1;
  var dims = [Number(length) || 0, Number(width) || 0, Number(height) || 0].sort(function(a, b){ return b - a; });
  var best = null;
  function consider(l, w, h, slots){
    if(!(l > 0) || !(w > 0) || !(h > 0)) return;
    var sides = [l, w, h].sort(function(a, b){ return b - a; });
    var volume = sides[0] * sides[1] * sides[2];
    var longest = sides[0];
    var waste = slots - n;
    var better = !best
      || volume < best.volume - 1e-6
      || (Math.abs(volume - best.volume) < 1e-6 && longest < best.longest - 1e-6)
      || (Math.abs(volume - best.volume) < 1e-6 && Math.abs(longest - best.longest) < 1e-6 && waste < best.waste);
    if(!better) return;
    best = {
      length: shipRound(sides[0]),
      width: shipRound(sides[1]),
      height: shipRound(sides[2]),
      volume: shipRound(volume),
      longest: longest,
      waste: waste
    };
  }
  if(n > 200){
    consider(dims[0], dims[1], dims[2] * n, n);
    return best;
  }
  var a, b;
  for(a = 1; a <= n; a++){
    for(b = 1; a * b <= n; b++){
      var c = Math.ceil(n / (a * b));
      if(a * b * c < n) continue;
      var counts = [a, b, c];
      [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]].forEach(function(p){
        consider(dims[0] * counts[p[0]], dims[1] * counts[p[1]], dims[2] * counts[p[2]], a * b * c);
      });
    }
  }
  return best || { length: 0, width: 0, height: 0, volume: 0, longest: 0, waste: 0 };
}
function billableFor(actualLb, length, width, height, carrier){
  var volume = (Number(length) || 0) * (Number(width) || 0) * (Number(height) || 0);
  var dim = volume > 0 ? volume / DIM_DIVISOR : 0;
  var applies = carrier === 'usps' ? volume > USPS_DIM_CU_IN : volume > 0;
  var raw = Math.max(Number(actualLb) || 0, applies ? dim : 0);
  return {
    actual_lb: shipRound(actualLb),
    dim_lb: shipRound(dim),
    dim_applies: !!applies,
    volume: shipRound(volume),
    billable_lb: ceilLb(raw)
  };
}
function carrierFor(item){
  item = item || {};
  var id = String(item.policyId || '').replace(/\D/g, '');
  var blob = [item.policyName, item.service, item.shippingService, policyNameForId(id)].join(' ').toLowerCase();
  if(id === weightRule.POLICY.FEDEX.id || id === weightRule.POLICY.HEAVY.id || /fedex|ups/.test(blob)) return 'parcel';
  if(id === weightRule.POLICY.GA.id || /\bga\b|ground advantage|usps|postal|priority mail|first class|6lbs or less/.test(blob)) return 'usps';
  return 'parcel';
}
function domesticShipMode(item){
  item = item || {};
  var t = String(item.shippingType || '');
  if(/FlatDomesticCalculated/i.test(t)) return 'flat';
  if(/Calculated/i.test(t)) return 'calculated';
  if(/Flat/i.test(t)) return 'flat';
  if(/Freight|Pickup|LocalPickup/i.test(t)) return 'freight';
  if(/^Free$/i.test(t) || /FreeShipping/i.test(t)) return 'free';
  var policy = String(item.policyName || policyNameForId(item.policyId) || '');
  if(/fedex|calculated|ground advantage|\bga\b|6lbs or less/i.test(policy)) return 'calculated';
  if(item.flatCost != null && item.additionalCost != null) return 'flat';
  return 'calculated';
}
function shipCheckQuantities(quantity){
  var qty = parseInt(quantity, 10) || 0;
  var list = [];
  [2, 3, qty].forEach(function(n){
    if(n >= 2 && n <= qty && list.indexOf(n) < 0) list.push(n);
  });
  return list;
}
function packageFromRecord(rec){
  rec = rec || {};
  var listing = rec.listing || {};
  var tier = rec.shipping_tier || {};
  var mp = rec.manual_package || {};
  var lbs = parseFloat(mp.lbs) || 0;
  var oz = parseFloat(mp.oz) || 0;
  var weightLb = 0;
  var length = parseFloat(mp.length) || 0;
  var width = parseFloat(mp.width) || 0;
  var height = parseFloat(mp.height) || 0;
  if(lbs > 0 || oz > 0) weightLb = lbs + oz / 16;
  if(!(weightLb > 0) && ((parseFloat(tier.finalLbs) || 0) > 0 || (parseFloat(tier.finalOz) || 0) > 0)){
    weightLb = (parseFloat(tier.finalLbs) || 0) + (parseFloat(tier.finalOz) || 0) / 16;
  }
  if(!(weightLb > 0)){
    var w = parseFloat(listing.listed_weight) || 0;
    var unit = String(listing.listed_weight_unit || 'oz').toLowerCase();
    if(w > 0) weightLb = unit.indexOf('lb') >= 0 ? w : w / 16;
  }
  if(!(length > 0 && width > 0 && height > 0)){
    var box = listing.box_dimensions || listing.selected_box || tier.boxSize || '';
    var parts = String(box).split(/x/i).map(function(s){ return parseFloat(s); });
    if(parts.length === 3 && parts[0] > 0 && parts[1] > 0 && parts[2] > 0){
      length = parts[0]; width = parts[1]; height = parts[2];
    }
  }
  return {
    weightLb: weightLb > 0 ? weightLb : 0,
    length: length > 0 ? length : 0,
    width: width > 0 ? width : 0,
    height: height > 0 ? height : 0,
    policyName: listing.shipping_policy || '',
    policyId: String(listing.shipping_profile_id || tier.shippingPolicyId || '')
  };
}
function weightLbFromBlock(blockXml){
  if(!blockXml) return 0;
  var major = tag(blockXml, 'WeightMajor');
  var minor = tag(blockXml, 'WeightMinor');
  if(major === '' && minor === '') return 0;
  return (parseFloat(major) || 0) + (parseFloat(minor) || 0) / 16;
}
function parseShipGetItem(xml){
  var text = String(xml || '');
  var ack = tag(text, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    return { error: tag(text, 'ShortMessage') || 'eBay did not return this listing' };
  }
  var pkg = xmlBlock(text, 'ShippingPackageDetails');
  var rate = xmlBlock(text, 'CalculatedShippingRate');
  var weightLb = weightLbFromBlock(pkg);
  if(!(weightLb > 0)) weightLb = weightLbFromBlock(rate);
  var details = xmlBlock(text, 'ShippingDetails');
  var options = xmlBlocks(details || text, 'ShippingServiceOptions');
  var chosen = null;
  options.forEach(function(opt){
    var pri = parseInt(tag(opt, 'ShippingServicePriority'), 10);
    if(!pri) pri = 99;
    if(!chosen || pri < chosen.pri) chosen = { pri: pri, xml: opt };
  });
  var optXml = chosen ? chosen.xml : '';
  var flatRaw = tag(optXml, 'ShippingServiceCost');
  var addRaw = tag(optXml, 'ShippingServiceAdditionalCost');
  var profile = xmlBlock(text, 'SellerShippingProfile');
  var policyId = tag(profile, 'ShippingProfileID');
  var policyName = tag(profile, 'ShippingProfileName') || policyNameForId(policyId);
  return {
    itemId: tag(text, 'ItemID'),
    title: tag(text, 'Title'),
    sku: tag(text, 'SKU'),
    weightLb: weightLb > 0 ? weightLb : 0,
    length: parseFloat(tag(pkg, 'PackageLength')) || 0,
    width: parseFloat(tag(pkg, 'PackageWidth')) || 0,
    height: parseFloat(tag(pkg, 'PackageDepth')) || 0,
    packageType: tag(pkg, 'ShippingPackage'),
    shippingType: tag(details, 'ShippingType') || tag(text, 'ShippingType'),
    policyId: policyId,
    policyName: policyName,
    service: tag(optXml, 'ShippingService'),
    flatCost: flatRaw === '' ? null : (parseFloat(flatRaw) || 0),
    additionalCost: addRaw === '' ? null : (parseFloat(addRaw) || 0)
  };
}
function parseItemShippingCost(xml){
  var text = String(xml || '');
  var ack = tag(text, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning') return null;
  var options = xmlBlocks(text, 'ShippingServiceOptions');
  var best = null;
  options.forEach(function(opt){
    var raw = tag(opt, 'ShippingServiceCost');
    if(raw === '') return;
    var cost = parseFloat(raw);
    if(!(cost >= 0) || isNaN(cost)) return;
    var pri = parseInt(tag(opt, 'ShippingServicePriority'), 10) || 99;
    if(!best || pri < best.pri) best = { cost: Math.round(cost * 100) / 100, pri: pri };
  });
  return best ? best.cost : null;
}
function shipFixText(rows){
  var flagged = (rows || []).filter(function(r){ return r.flag; });
  if(!flagged.length) return '';
  var smallest = flagged[0].qty;
  flagged.forEach(function(r){ if(r.qty < smallest) smallest = r.qty; });
  var lead = smallest <= 2
    ? 'Even two of these cost more to ship than the buyer is charged. '
    : ('A buyer who takes ' + smallest + ' or more costs more to ship than they are charged. ');
  return lead + SHIP_FIX_TEXT;
}
function evaluateShipQuantity(item, qty, mode, carrier, chargedDollars){
  var actual = item.weightLb * qty;
  var charged = billableFor(actual, item.length, item.width, item.height, carrier);
  var packed = packBoxes(item.length, item.width, item.height, qty);
  var real = billableFor(actual, packed.length, packed.width, packed.height, carrier);
  var gapLb = real.billable_lb - charged.billable_lb;
  var row = {
    qty: qty,
    box: { length: packed.length, width: packed.width, height: packed.height, volume: packed.volume },
    charged_lb: charged.billable_lb,
    real_lb: real.billable_lb,
    gap_lb: gapLb,
    dim_applies: real.dim_applies,
    charged_dim_lb: charged.dim_lb,
    real_dim_lb: real.dim_lb,
    compare: 'lb',
    charged_dollars: null,
    real_dollars: null,
    gap_dollars: null,
    rough: false,
    flag: false
  };
  if(mode === 'flat'){
    var chargedMoney = chargedDollars != null ? chargedDollars : null;
    if(chargedMoney == null && item.flatCost != null && item.additionalCost != null){
      chargedMoney = Math.round((Number(item.flatCost) + Number(item.additionalCost) * (qty - 1)) * 100) / 100;
    }
    if(chargedMoney == null){
      row.missing_rate = true;
      row.flag = false;
      return row;
    }
    var realMoney = shipCostForPounds(real.billable_lb);
    row.compare = 'dollars';
    row.rough = true;
    row.charged_dollars = Math.round(chargedMoney * 100) / 100;
    row.real_dollars = realMoney;
    row.gap_dollars = Math.round((realMoney - row.charged_dollars) * 100) / 100;
    row.flag = row.gap_dollars > SHIP_GAP_DOLLARS;
    return row;
  }
  if(chargedDollars != null && chargedDollars >= 0){
    var extra = Math.round((shipCostForPounds(real.billable_lb) - shipCostForPounds(charged.billable_lb)) * 100) / 100;
    row.compare = 'dollars';
    row.rough = true;
    row.charged_dollars = Math.round(chargedDollars * 100) / 100;
    row.real_dollars = Math.round((row.charged_dollars + extra) * 100) / 100;
    row.gap_dollars = extra;
  }
  row.flag = gapLb > SHIP_GAP_LB;
  return row;
}
function evaluateShipListing(item, opts){
  item = item || {};
  opts = opts || {};
  var quotes = opts.quotes || {};
  var qty = parseInt(item.quantity, 10) || 0;
  var base = {
    itemId: String(item.itemId || ''),
    sku: String(item.sku || ''),
    title: String(item.title || ''),
    quantity: qty,
    status: 'ok',
    flagged: false,
    carrier: '',
    shipping_type: String(item.shippingType || ''),
    policy_name: String(item.policyName || policyNameForId(item.policyId) || ''),
    service: String(item.service || ''),
    unit: {
      lb: item.weightLb > 0 ? Math.round(item.weightLb * 1000) / 1000 : null,
      length: item.length > 0 ? item.length : null,
      width: item.width > 0 ? item.width : null,
      height: item.height > 0 ? item.height : null
    },
    rows: [],
    suggestion: '',
    note: ''
  };
  if(!(qty > 1)){
    base.note = 'Quantity is 1, so one box is the whole order.';
    return base;
  }
  var missing = [];
  if(!(item.weightLb > 0)) missing.push('weight');
  if(!(item.length > 0 && item.width > 0 && item.height > 0)) missing.push('dimensions');
  if(missing.length){
    base.status = 'cant_check';
    base.missing = missing;
    base.note = "Can't check: no " + missing.join(' or ') + ' on this listing.';
    if(item.storedNote) base.note = item.storedNote + ' ' + base.note;
    base.suggestion = 'Add the weight and the box size, then run this check again. This check does not change the listing.';
    return base;
  }
  var mode = domesticShipMode(item);
  var carrier = carrierFor(item);
  base.carrier = carrier;
  base.mode = mode;
  var notes = [];
  if(item.storedNote) notes.push(item.storedNote);
  if(!item.shippingType && !item.policyName && !item.policyId && item.flatCost == null){
    notes.push('Shipping type was not on the listing, so this uses the calculated-shipping comparison.');
  }
  if(mode === 'freight'){
    base.status = 'cant_check';
    base.note = "Can't check: freight or local pickup is not a parcel box.";
    return base;
  }
  if(mode === 'free'){
    base.note = 'The buyer is not charged shipping, so this is not an under-charged rate.';
    if(notes.length) base.note = notes.join(' ') + ' ' + base.note;
    return base;
  }
  var rows = shipCheckQuantities(qty).map(function(q){
    return evaluateShipQuantity(item, q, mode, carrier, quotes[q] != null ? quotes[q] : null);
  });
  base.rows = rows;
  var full = null;
  rows.forEach(function(r){ if(r.qty === qty) full = r; });
  if(mode === 'flat' && (!full || full.missing_rate)){
    base.status = 'cant_check';
    base.note = "Can't check: no flat rate or per-extra-item amount, and eBay did not return a shipping price.";
    base.suggestion = 'Add the shipping amounts, then run this check again. This check does not change the listing.';
    return base;
  }
  var flagged = rows.some(function(r){ return r.flag; });
  base.flagged = flagged;
  base.status = flagged ? 'flag' : 'ok';
  base.suggestion = shipFixText(rows);
  if(mode === 'flat') notes.push('The real-package dollar amount is a rough estimate ($8 plus $0.80 a pound), not a carrier quote.');
  else if(rows.some(function(r){ return r.charged_dollars != null; })) notes.push('The eBay price is what a buyer in ZIP ' + shipCheckZip(opts.zip) + ' would be charged. Each extra billable pound is priced at $0.80 on top of that. That $0.80 is the in-app estimate, not a carrier quote.');
  else notes.push('eBay did not return a shipping price, so this row compares pounds. Calculated shipping bills weight times quantity in the one-item box.');
  base.note = notes.join(' ');
  return base;
}
function shipGetItemXml(itemId){
  var id = String(itemId || '').replace(/\D/g, '');
  return '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
    + id + '</ItemID><DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>false</IncludeItemSpecifics></GetItemRequest>';
}
function shipGetRateXml(itemId, qty, zip){
  var id = String(itemId || '').replace(/\D/g, '');
  var q = parseInt(qty, 10) || 1;
  if(q < 1) q = 1;
  return '<?xml version="1.0" encoding="utf-8"?><GetItemShippingRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
    + id + '</ItemID><QuantitySold>' + q + '</QuantitySold><DestinationPostalCode>'
    + shipCheckZip(zip) + '</DestinationPostalCode><DestinationCountryCode>US</DestinationCountryCode></GetItemShippingRequest>';
}
function recordForShipItem(records, item){
  if(!records) return null;
  if(item.itemId && records[String(item.itemId)]) return records[String(item.itemId)];
  var sku = String(item.sku || '').split('-')[0];
  if(item.sku && records['sku:' + item.sku]) return records['sku:' + item.sku];
  if(sku && records['sku:' + sku]) return records['sku:' + sku];
  return null;
}
function fillShipItem(parsed, record, listItem){
  listItem = listItem || {};
  var local = packageFromRecord(record);
  var item = parsed && !parsed.error ? parsed : {
    itemId: '', title: '', sku: '', weightLb: 0, length: 0, width: 0, height: 0,
    shippingType: '', policyId: '', policyName: '', service: '', flatCost: null, additionalCost: null
  };
  item.itemId = item.itemId || listItem.itemId || '';
  item.title = item.title || listItem.title || '';
  item.sku = item.sku || listItem.sku || '';
  item.quantity = parseInt(listItem.quantity, 10) || parseInt(item.quantity, 10) || 0;
  var filled = false;
  if(!(item.weightLb > 0) && local.weightLb > 0){ item.weightLb = local.weightLb; filled = true; }
  if(!(item.length > 0 && item.width > 0 && item.height > 0) && local.length > 0 && local.width > 0 && local.height > 0){
    item.length = local.length; item.width = local.width; item.height = local.height; filled = true;
  }
  if(!item.policyName && local.policyName) item.policyName = local.policyName;
  if(!item.policyId && local.policyId) item.policyId = local.policyId;
  if(!parsed || parsed.error){
    item.storedNote = 'eBay did not return this listing. Weight and box size are from the copy stored in this app.';
  } else if(filled){
    item.storedNote = 'Part of the weight or box size is from the copy stored in this app, because eBay left it blank.';
  }
  return item;
}
function shipTrading(client, name, xml, cb){
  if(name !== 'GetMyeBaySelling' && name !== 'GetItem' && name !== 'GetItemShipping'){
    cb(new Error('This check only reads'));
    return;
  }
  if(/<(?:Revise\w*|EndItem|AddItem|RelistItem)Request\b/i.test(String(xml || ''))){
    cb(new Error('This check only reads'));
    return;
  }
  client.trading(name, xml, cb);
}
function shipLater(fn, ms){
  if(ms > 0) setTimeout(fn, ms);
  else fn();
}
function shipGapOf(row){
  if(!row) return 0;
  if(row.compare === 'dollars' && row.gap_dollars != null) return row.gap_dollars;
  return row.gap_lb || 0;
}
function shipCheckReport(items, meta){
  meta = meta || {};
  var flagged = 0, cant = 0, ok = 0;
  (items || []).forEach(function(it){
    if(it.status === 'cant_check') cant++;
    else if(it.flagged) flagged++;
    else ok++;
  });
  items.sort(function(a, b){
    function rank(it){ return it.flagged ? 0 : (it.status === 'cant_check' ? 1 : 2); }
    var d = rank(a) - rank(b);
    if(d) return d;
    return shipGapOf((b.rows || [])[b.rows.length - 1]) - shipGapOf((a.rows || [])[a.rows.length - 1]);
  });
  return {
    readOnly: true,
    wrote: false,
    zip: meta.zip || DEFAULT_SHIP_ZIP,
    checked_at: new Date().toISOString(),
    threshold_lb: SHIP_GAP_LB,
    threshold_dollars: SHIP_GAP_DOLLARS,
    divisor: DIM_DIVISOR,
    usps_cubic_inches: USPS_DIM_CU_IN,
    skipped_single: meta.skippedSingle || 0,
    counts: { flagged: flagged, ok: ok, cant_check: cant },
    items: items,
    note: 'Read only. No listing or shipping policy was changed.',
    limits: [
      'Quantity 1 is counted and not flagged. One box is the whole order.',
      'A listing with no weight or no box size is marked can\'t check.',
      'Dimensional weight uses divisor 139. FedEx and UPS always apply it. USPS applies it only over 1,728 cubic inches.',
      'Calculated shipping compares billable pounds, because eBay multiplies weight by quantity and keeps the one-item box. A ZIP price from GetItemShipping is shown when eBay returns one.',
      'Flat shipping compares the buyer total with the in-app estimate ($8 plus $0.80 a pound). That estimate is rough.',
      'Free shipping and freight are not flagged as a dimensional-weight loss.',
      'Suggestions are text only. Nothing here changes a listing or a shipping policy.'
    ]
  };
}
function pullShipCheck(client, opts, cb){
  opts = opts || {};
  var zip = shipCheckZip(opts.zip);
  var pause = opts.pauseMs != null ? Number(opts.pauseMs) : 150;
  var records = opts.records || {};
  var safe = { trading: function(name, xml, done){ shipTrading(client, name, xml, done); } };
  pullActiveListings(safe, function(err, items){
    if(err){ cb(err); return; }
    items = items || [];
    var multi = items.filter(function(it){ return (parseInt(it.quantity, 10) || 0) > 1; });
    var skipped = items.length - multi.length;
    var out = [];
    var i = 0;
    function next(){
      if(i >= multi.length){
        cb(null, shipCheckReport(out, { zip: zip, skippedSingle: skipped }));
        return;
      }
      var listItem = multi[i++];
      shipTrading(client, 'GetItem', shipGetItemXml(listItem.itemId), function(e2, status, xml){
        var parsed = (!e2 && xml) ? parseShipGetItem(xml) : null;
        if(parsed && parsed.error) parsed = null;
        var item = fillShipItem(parsed, recordForShipItem(records, listItem), listItem);
        var mode = domesticShipMode(item);
        var missing = !(item.weightLb > 0) || !(item.length > 0 && item.width > 0 && item.height > 0);
        if(missing || mode === 'freight' || mode === 'free'){
          out.push(evaluateShipListing(item, { quotes: {}, zip: zip }));
          shipLater(next, pause);
          return;
        }
        var qtys = shipCheckQuantities(item.quantity);
        var quotes = {};
        var q = 0;
        function nextQuote(){
          if(q >= qtys.length){
            out.push(evaluateShipListing(item, { quotes: quotes, zip: zip }));
            shipLater(next, pause);
            return;
          }
          var qty = qtys[q++];
          var haveFlat = item.flatCost != null && item.additionalCost != null;
          if(mode === 'flat' && haveFlat){ nextQuote(); return; }
          shipTrading(client, 'GetItemShipping', shipGetRateXml(listItem.itemId, qty, zip), function(e3, st, body){
            var dollars = (!e3 && body) ? parseItemShippingCost(body) : null;
            if(dollars != null) quotes[qty] = dollars;
            shipLater(nextQuote, pause);
          });
        }
        nextQuote();
      });
    }
    next();
  });
}
function shipAmountHtml(row, which){
  if(!row) return '—';
  var lb = row[which + '_lb'];
  var money = row[which + '_dollars'];
  if(row.compare === 'dollars' && money != null){
    return '$' + moneyText(money) + ' <span style="color:#555;">(' + lbText(lb) + ' lb)</span>';
  }
  if(lb == null) return '—';
  return lbText(lb) + ' lb';
}
function shipGapHtml(row){
  if(!row) return '—';
  if(row.compare === 'dollars' && row.gap_dollars != null){
    return '$' + moneyText(row.gap_dollars) + ' <span style="color:#555;">(' + lbText(row.gap_lb) + ' lb)</span>';
  }
  return lbText(row.gap_lb) + ' lb';
}
function shipFullRow(item){
  var rows = item.rows || [];
  var found = null;
  rows.forEach(function(r){ if(r.qty === item.quantity) found = r; });
  return found || rows[rows.length - 1] || null;
}
function shipCheckPageHtml(result, role){
  result = result || {};
  var items = result.items || [];
  var flaggedN = items.filter(function(it){ return it.flagged; }).length;
  var blindN = items.filter(function(it){ return it.status === 'cant_check'; }).length;
  var zip = result.zip || DEFAULT_SHIP_ZIP;
  var intro = '<h1>Shipping check</h1>'
    + '<p>Read only. This does not change a listing or a shipping policy. For a multi-quantity purchase, eBay calculated shipping multiplies the weight by the quantity and keeps the one-item box. This check stacks those boxes into the smallest combined box and compares the billable weight with what the buyer is charged.</p>'
    + '<p>FedEx and UPS always use dimensional weight (length × width × height ÷ 139). USPS uses it only when the box is over 1,728 cubic inches. Billable weight is the higher of the scale weight and the dimensional weight, rounded up to the next pound. A listing is flagged when that is more than 1 pound above what eBay charges, or more than $2 on a flat rate.</p>'
    + '<p>For example, five 2 lb items in 12×8×6 boxes are charged as 10 lb in one 12×8×6 box. Stacked, they are 30×12×8 inches. That is 2,880 cubic inches, about the same as a 12×16×15 box, and it bills at 21 lb.</p>'
    + '<p>Checked at ZIP ' + htmlEscape(zip) + ', a far zone from Clovis. <a href="/ship-check?refresh=1&amp;zip=' + htmlEscape(zip) + '">Check eBay now</a>. To try another ZIP, open <span style="font-family:monospace;">/ship-check?refresh=1&amp;zip=02101</span>.'
    + (result.checked_at ? ' Updated ' + htmlEscape(String(result.checked_at).replace('T', ' ').slice(0, 16)) + ' UTC.' : ' No check has been saved yet.')
    + '</p>';
  if(result.error) intro += noteBox(result.error);
  var summary = '<p>' + (flaggedN ? (flaggedN + ' listing' + (flaggedN === 1 ? '' : 's') + ' would lose money on a multi-quantity order.') : 'No multi-quantity listing is over the gap.')
    + ' ' + items.length + ' multi-quantity listing' + (items.length === 1 ? '' : 's') + ' reviewed'
    + (result.skipped_single != null ? ', and ' + result.skipped_single + ' single-quantity listings left out' : '')
    + (blindN ? '. ' + blindN + ' could not be checked.' : '.')
    + '</p>';
  var body = items.map(function(item){
    var row = shipFullRow(item);
    var bg = item.flagged ? '#ffebee' : (item.status === 'cant_check' ? '#fff8e1' : '#fff');
    var status = item.flagged ? 'Loses money' : (item.status === 'cant_check' ? "Can't check" : 'OK');
    var mids = (item.rows || []).filter(function(r){ return r.qty !== item.quantity; }).map(function(r){
      var charged = r.compare === 'dollars' && r.charged_dollars != null ? ('$' + moneyText(r.charged_dollars)) : (lbText(r.charged_lb) + ' lb');
      var real = r.compare === 'dollars' && r.real_dollars != null ? ('$' + moneyText(r.real_dollars)) : (lbText(r.real_lb) + ' lb');
      return 'Qty ' + r.qty + ': charged ' + charged + ', real ' + real + (r.flag ? ' (over)' : '');
    }).join('<br>');
    var box = row && row.box ? (row.box.length + '×' + row.box.width + '×' + row.box.height + ' in') : '';
    var chargedCell = item.status === 'cant_check' ? '—' : shipAmountHtml(row, 'charged');
    var realCell = item.status === 'cant_check' ? '—' : (shipAmountHtml(row, 'real') + (box ? '<br><span style="color:#555;">Box ' + htmlEscape(box) + '</span>' : ''));
    var gapCell = item.status === 'cant_check' ? "Can't check" : shipGapHtml(row);
    var fix = item.suggestion || (item.flagged ? '' : (item.status === 'ok' ? 'Within the threshold.' : ''));
    return '<tr style="background:' + bg + ';vertical-align:top;">'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + htmlEscape(item.title || 'Item ' + item.itemId) + '<br><span style="color:#555;">' + htmlEscape(item.itemId) + (item.sku ? ' · SKU ' + htmlEscape(item.sku) : '') + '</span></td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + (item.quantity || '—') + (mids ? '<br><span style="color:#555;font-size:12px;">' + mids + '</span>' : '') + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + chargedCell + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + realCell + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + gapCell + '<br><span style="color:#555;font-size:12px;">' + htmlEscape(status) + '</span></td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + htmlEscape(fix) + (item.note ? '<br><span style="color:#555;font-size:12px;">' + htmlEscape(item.note) + '</span>' : '') + '</td>'
      + '</tr>';
  }).join('');
  var table = '<div style="overflow-x:auto;background:#fff;border-radius:8px;"><table style="border-collapse:collapse;width:100%;font-size:14px;">'
    + '<tr><th style="text-align:left;padding:8px;">Item</th><th style="text-align:left;padding:8px;">Qty</th><th style="text-align:left;padding:8px;">Charged</th><th style="text-align:left;padding:8px;">Real billable</th><th style="text-align:left;padding:8px;">Gap</th><th style="text-align:left;padding:8px;">What to do</th></tr>'
    + (body || '<tr><td colspan="6" style="padding:8px;">No multi-quantity listings in the last check.</td></tr>')
    + '</table></div>';
  return pageShell('Shipping check', role, intro + summary + table);
}
function policyWeightLimitLb(name){
  var m = String(name || '').match(/(\d+(?:\.\d+)?)\s*lbs?\s+or\s+less/i);
  return m ? parseFloat(m[1]) : 0;
}
function auditPolicyKind(name){
  var s = String(name || '').toLowerCase();
  if(s.indexOf('heavy') >= 0) return 'heavy';
  if(s.indexOf('fedex') >= 0) return 'fedex';
  if(/\bga\b/.test(s) || s.indexOf('ground advantage') >= 0 || s.indexOf('6lbs or less') >= 0 || s.indexOf('6 lbs or less') >= 0) return 'ga';
  return '';
}
function auditHasCard(app){
  if(!app || typeof app !== 'object') return false;
  if(app.hasCard === false) return false;
  if(app.hasCard === true) return true;
  if(app.sku) return true;
  if(app.box) return true;
  if((parseFloat(app.weightLb) || 0) > 0) return true;
  if((parseFloat(app.length) || 0) > 0) return true;
  return false;
}
function auditDefaultBox(weightLb){
  var oz = Math.round((parseFloat(weightLb) || 0) * 16);
  if(oz <= 15) return '12x8x8';
  if(oz <= weightRule.GA_MAX_OZ) return '15x12x10';
  if(oz <= weightRule.FEDEX_MAX_OZ) return '22x13x15';
  return '24x18x18';
}
function auditSameBox(length, width, height, spec){
  var want = String(spec || '').split(/x/i).map(function(s){ return Math.round((parseFloat(s) || 0) * 10) / 10; }).sort(function(a, b){ return a - b; });
  if(want.length !== 3 || !(want[0] > 0)) return false;
  var got = [length, width, height].map(function(n){ return Math.round((parseFloat(n) || 0) * 10) / 10; }).sort(function(a, b){ return a - b; });
  return got[0] === want[0] && got[1] === want[1] && got[2] === want[2];
}
function auditDimDivisor(policyName){
  var kind = auditPolicyKind(policyName);
  if(kind === 'fedex' || kind === 'heavy') return 139;
  return 166;
}
function splitAuditLb(lb){
  if(!(lb > 0)) return { lb: 0, oz: 0 };
  var total = Math.round(lb * 16);
  return { lb: Math.floor(total / 16), oz: total % 16 };
}
function packageAuditRow(listItem, parsed, app){
  listItem = listItem || {};
  app = app || {};
  var ebay = (parsed && !parsed.error) ? parsed : {};
  var failed = !parsed || parsed.error;
  var weightLb = ebay.weightLb > 0 ? ebay.weightLb : 0;
  var parts = splitAuditLb(weightLb);
  var length = ebay.length > 0 ? ebay.length : 0;
  var width = ebay.width > 0 ? ebay.width : 0;
  var height = ebay.height > 0 ? ebay.height : 0;
  var policy = ebay.policyName || app.policyName || '';
  var flags = [];
  if(!(weightLb > 0)) flags.push('weight_missing');
  if(!(length > 0 && width > 0 && height > 0)) flags.push('dims_missing');
  var limit = policyWeightLimitLb(policy);
  if(weightLb > 0 && limit > 0 && weightLb > limit + 0.02) flags.push('over_policy');
  var kind = auditPolicyKind(policy);
  // the weight on eBay is the packed weight; Heavy Calculated is over 20 lb packed
  if(weightLb > 0 && weightLb <= weightRule.FEDEX_MAX_OZ / 16 + 0.02 && kind === 'heavy') flags.push('light_on_heavy');
  if(weightLb > 0 && weightLb <= 6.02 && kind === 'fedex') flags.push('light_on_fedex');
  if(weightLb > 6.02 && kind === 'ga') flags.push('ga_over');
  var vol = (length > 0 && width > 0 && height > 0) ? length * width * height : 0;
  var divisor = auditDimDivisor(policy);
  var dimLb = vol > 0 ? vol / divisor : 0;
  var dimApplies = kind === 'fedex' || kind === 'heavy' ? vol > 0 : vol > 1728;
  if(weightLb > 0 && dimApplies && dimLb > weightLb * 2) flags.push('dim_weight');
  if(weightLb > 0 && length > 0 && width > 0 && height > 0 && auditSameBox(length, width, height, auditDefaultBox(weightLb))) flags.push('default_box');
  var hasCard = auditHasCard(app);
  var appLb = parseFloat(app.weightLb) || 0;
  var differs = false;
  if(hasCard){
    if(weightLb > 0 || appLb > 0){
      if(Math.abs(weightLb - appLb) > 0.05) differs = true;
    }
    if(length > 0 || (parseFloat(app.length) || 0) > 0){
      if(Math.abs(length - (parseFloat(app.length) || 0)) > 0.2) differs = true;
      if(Math.abs(width - (parseFloat(app.width) || 0)) > 0.2) differs = true;
      if(Math.abs(height - (parseFloat(app.height) || 0)) > 0.2) differs = true;
    }
  }
  if(differs) flags.push('differs');
  return {
    sku: String(listItem.sku || ebay.sku || app.sku || ''),
    itemId: String(listItem.itemId || ebay.itemId || ''),
    title: String(listItem.title || ebay.title || ''),
    price: listItem.price != null ? listItem.price : (ebay.price || 0),
    qty: parseInt(listItem.quantity, 10) || 0,
    startTime: listItem.startTime || '',
    listingDate: String(listItem.startTime || '').slice(0, 10),
    weightLb: parts.lb,
    weightOz: parts.oz,
    weightDecimal: weightLb,
    length: length, width: width, height: height,
    packageType: ebay.packageType || '',
    policyName: policy,
    appBox: app.box || '',
    appWeightLb: app.weightLbs != null ? app.weightLbs : '',
    appWeightOz: app.weightOz != null ? app.weightOz : '',
    appOverrideLb: app.overrideLbs || 0,
    appOverrideOz: app.overrideOz || 0,
    appOverrideBox: app.overrideBox || '',
    appScaleLb: app.scaleLbs || 0,
    appScaleOz: app.scaleOz || 0,
    hasCard: hasCard,
    dimLb: Math.round(dimLb * 10) / 10,
    dimDivisor: divisor,
    boxNext: app.boxNext || 'measure it',
    flags: flags,
    flagged: flags.length > 0,
    error: failed ? (parsed && parsed.error ? parsed.error : 'eBay did not return this listing') : ''
  };
}
function csvAuditCell(value){
  var s = String(value == null ? '' : value);
  if(/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function packageAuditCsv(report){
  report = report || {};
  var header = ['sku','item_id','title','listing_date','price','qty','weight_lb','weight_oz','length','width','height','package_type','policy_name','app_box','app_weight_lb','app_weight_oz','app_override_lb','app_override_oz','app_override_box','app_scale_lb','app_scale_oz','ebay_differs','dim_weight','dim_lb','dim_divisor','weight_missing','over_policy','ga_over','light_on_heavy','light_on_fedex','default_box','dims_missing','box_next','error'];
  var lines = [header.join(',')];
  (report.items || []).forEach(function(row){
    var flags = row.flags || [];
    function has(name){ return flags.indexOf(name) >= 0 ? 'yes' : ''; }
    lines.push([
      row.sku, row.itemId, row.title, row.listingDate || '', row.price, row.qty, row.weightLb, row.weightOz,
      row.length, row.width, row.height, row.packageType, row.policyName,
      row.appBox, row.appWeightLb, row.appWeightOz, row.appOverrideLb, row.appOverrideOz, row.appOverrideBox,
      row.appScaleLb, row.appScaleOz,
      has('differs'), has('dim_weight'), row.dimLb, row.dimDivisor, has('weight_missing'), has('over_policy'),
      has('ga_over'), has('light_on_heavy'), has('light_on_fedex'), has('default_box'), has('dims_missing'),
      row.boxNext || 'measure it',
      row.error || report.error || ''
    ].map(csvAuditCell).join(','));
  });
  if(!(report.items || []).length && report.error){
    lines.push(csvAuditCell(report.error));
  }
  return lines.join('\n') + '\n';
}
function packageAuditReport(items){
  items = items || [];
  var flagged = 0;
  items.forEach(function(row){ if(row.flagged) flagged++; });
  return {
    readOnly: true,
    wrote: false,
    count: items.length,
    flagged: flagged,
    items: items,
    note: 'Read only. No listing was changed.'
  };
}
function pullPackageAudit(client, opts, cb){
  opts = opts || {};
  var pause = opts.pauseMs != null ? Number(opts.pauseMs) : 250;
  var records = opts.records || {};
  var appFor = typeof opts.appPackage === 'function' ? opts.appPackage : function(){ return {}; };
  var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function(){};
  var safe = { trading: function(name, xml, done){ shipTrading(client, name, xml, done); } };
  pullActiveListings(safe, function(err, items){
    if(err){ cb(err); return; }
    items = items || [];
    try { onProgress({ done: 0, total: items.length }); } catch(e){}
    var out = [];
    var i = 0;
    function next(){
      if(i >= items.length){ cb(null, packageAuditReport(out)); return; }
      var listItem = items[i++];
      shipTrading(client, 'GetItem', shipGetItemXml(listItem.itemId), function(e2, status, xml){
        var parsed = (!e2 && xml) ? parseShipGetItem(xml) : { error: e2 ? e2.message : 'eBay did not return this listing' };
        if(parsed && parsed.error){ /* keep the error on the row */ }
        var record = recordForShipItem(records, listItem);
        var app = {};
        try { app = appFor(record, listItem) || {}; } catch(appErr){ app = {}; }
        out.push(packageAuditRow(listItem, parsed, app));
        try { onProgress({ done: out.length, total: items.length }); } catch(e3){}
        shipLater(next, pause);
      });
    }
    next();
  });
}
function packageAuditJobStart(job, now){
  job = job || {};
  if(job.running){
    return {
      job: job,
      body: { readOnly: true, wrote: false, started: false, status: 'running', id: job.id, done: job.done || 0, total: job.total == null ? null : job.total }
    };
  }
  var id = String(now || Date.now());
  var next = { running: true, id: id, done: 0, total: null, startedAt: new Date(now || Date.now()).toISOString(), result: job.result || null };
  return {
    job: next,
    body: { readOnly: true, wrote: false, started: true, status: 'running', id: id, done: 0, total: null }
  };
}
function packageAuditJobProgress(job, done, total){
  if(!job || !job.running) return job;
  job.done = done;
  job.total = total;
  return job;
}
function packageAuditJobFinish(job, report, now){
  job = job || {};
  report = report || {};
  var failed = !!(report.error && !(report.items && report.items.length));
  if(failed && job.result && job.result.items && job.result.items.length){
    job.result.status = 'finished';
    job.result.readOnly = true;
    job.result.wrote = false;
    job.result.lastError = report.error;
    return { running: false, result: job.result };
  }
  report.readOnly = true;
  report.wrote = false;
  report.status = 'finished';
  report.id = job.id || report.id || null;
  report.startedAt = job.startedAt || report.startedAt || null;
  report.finishedAt = new Date(now || Date.now()).toISOString();
  return { running: false, result: report };
}
function packageAuditJobView(job){
  job = job || {};
  if(job.running){
    return { readOnly: true, wrote: false, status: 'running', id: job.id, done: job.done || 0, total: job.total == null ? null : job.total };
  }
  if(job.result && (job.result.finishedAt || job.result.status === 'finished')){
    job.result.status = 'finished';
    job.result.readOnly = true;
    job.result.wrote = false;
    return job.result;
  }
  return { readOnly: true, wrote: false, status: 'idle', items: [], count: 0, flagged: 0, finishedAt: null, note: 'No audit has finished yet.' };
}
function packageAuditFlagText(flags){
  var labels = {
    differs: 'differs from the app card',
    dim_weight: 'dimensional weight',
    weight_missing: 'weight missing',
    over_policy: 'over the policy limit',
    ga_over: 'GA listing over 6 lb',
    light_on_heavy: '20 lb or less on Heavy Calculated',
    light_on_fedex: '6 lb or less on FedEx',
    default_box: 'box is the weight-band default (never measured)',
    dims_missing: 'dimensions missing'
  };
  return (flags || []).map(function(flag){ return labels[flag] || flag; }).join('; ');
}
function packageAuditTableHtml(view){
  var items = (view && view.items) || [];
  var flagged = items.filter(function(row){ return row.flagged; });
  if(!flagged.length) return '';
  var rows = flagged.slice(0, 200).map(function(row){
    var box = (row.length > 0 && row.width > 0 && row.height > 0) ? (row.length + 'x' + row.width + 'x' + row.height) : '';
    return '<tr style="vertical-align:top;">'
      + '<td style="padding:8px;border-top:1px solid #eee;word-break:break-word;">' + htmlEscape(row.sku || '') + '<br><span style="color:#555;">' + htmlEscape(row.itemId || '') + '</span></td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + htmlEscape(row.listingDate || '') + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + htmlEscape(String(row.weightLb || 0)) + ' lb ' + htmlEscape(String(row.weightOz || 0)) + ' oz</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;">' + htmlEscape(box) + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;word-break:break-word;">' + htmlEscape(row.policyName || '') + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;word-break:break-word;">' + htmlEscape(packageAuditFlagText(row.flags)) + '</td>'
      + '<td style="padding:8px;border-top:1px solid #eee;word-break:break-word;">' + htmlEscape(row.boxNext || 'measure it') + '</td>'
      + '</tr>';
  }).join('');
  return '<div style="overflow-x:auto;background:#fff;border-radius:8px;margin:0 0 12px;"><table style="border-collapse:collapse;width:100%;font-size:14px;">'
    + '<tr><th style="text-align:left;padding:8px;">SKU</th><th style="text-align:left;padding:8px;">Listed</th><th style="text-align:left;padding:8px;">Weight</th><th style="text-align:left;padding:8px;">Box</th><th style="text-align:left;padding:8px;">Policy</th><th style="text-align:left;padding:8px;">Flags</th><th style="text-align:left;padding:8px;">Next box</th></tr>'
    + rows + '</table></div>'
    + (flagged.length > 200 ? '<p>Showing 200 of ' + flagged.length + ' flagged listings. Download CSV for the rest.</p>' : '');
}
function packageAuditPageHtml(role, view){
  view = view || {};
  var statusText = 'No audit has finished yet.';
  if(view.status === 'running'){
    statusText = 'Reading listings: ' + (view.done || 0) + ' of ' + (view.total == null ? '…' : view.total);
  } else if(view.finishedAt){
    statusText = 'Finished ' + String(view.finishedAt).replace('T', ' ').slice(0, 19) + ' UTC. ' + (view.count || 0) + ' listings, ' + (view.flagged || 0) + ' flagged.';
  } else if(view.error){
    statusText = String(view.error);
  }
  var intro = '<h1>Package audit</h1>'
    + '<p style="overflow-wrap:anywhere;">Read only. This does not change a listing, a price, or a shipping policy. It reads every active listing in the background and compares the box and weight on eBay with the box and weight this app would send. You can leave this page. The last finished result is kept on disk.</p>'
    + '<p style="overflow-wrap:anywhere;">A listing is marked differs only when this app has a card for it. Dimensional weight uses 139 for FedEx and Heavy Calculated, and 166 for Ground Advantage (GA, and only when the box is over 1,728 cubic inches). Light items on Heavy or FedEx, a GA listing over 6 lb, and a box that is still the weight-band default are flagged. The next box is measure it, unless the card has an item size, in which case it is recomputed with the current box rule.</p>'
    + packageAuditTableHtml(view)
    + '<p><button id="auditStart" type="button" style="padding:12px 16px;background:#2e7d32;color:#fff;border:none;border-radius:6px;font-weight:bold;font-size:16px;">Start audit</button></p>'
    + '<p id="auditStatus" style="overflow-wrap:anywhere;">' + htmlEscape(statusText) + '</p>'
    + '<p><a href="/package-audit.csv" style="display:inline-block;padding:12px 16px;background:#1565c0;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold;">Download CSV</a></p>'
    + '<p style="overflow-wrap:anywhere;">Download CSV is the last finished result. A script with the backup token starts a run with GET /api/ops/package-audit?start=1 and reads it with GET /api/ops/package-audit. Add format=csv for the spreadsheet once it has finished.</p>'
    + '<script>(function(){'
    + 'function paint(d){var el=document.getElementById("auditStatus");if(!el||!d)return;'
    + 'if(d.status==="running"){el.textContent="Reading listings: "+(d.done||0)+" of "+(d.total==null?"…":d.total);return;}'
    + 'if(d.finishedAt){el.textContent="Finished "+String(d.finishedAt).replace("T"," ").slice(0,19)+" UTC. "+(d.count||0)+" listings, "+(d.flagged||0)+" flagged.";return;}'
    + 'el.textContent=d.error||"No audit has finished yet.";}'
    + 'function poll(){fetch("/api/package-audit").then(function(r){return r.json();}).then(paint).catch(function(){});}'
    + 'var btn=document.getElementById("auditStart");if(btn)btn.addEventListener("click",function(){btn.disabled=true;fetch("/api/package-audit",{method:"POST"}).then(function(r){return r.json();}).then(function(d){paint(d);btn.disabled=false;}).catch(function(){btn.disabled=false;});});'
    + 'poll();setInterval(poll,3000);'
    + '})();</script>';
  return pageShell('Package audit', role, intro);
}
