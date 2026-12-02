'use strict';
// Seller tools: best-offer auto-accept, stale stock, orders, markdown drafts,
// payouts, and promoted-listing suggestions. No network here.
// Snapshot restore is the disk exception: it reads one pre-clear tar and writes
// only items/3096-3106. Nothing in this file turns a draft into a live sale.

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
    snapshot_keep_days: 14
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

function reportTaskBody(now){
  var end = new Date(now || Date.now());
  var start = new Date(end.getTime() - 7 * 86400000);
  return {
    reportType: 'LISTING_PERFORMANCE_REPORT',
    marketplaceId: 'EBAY_US',
    dateFrom: start.toISOString(),
    dateTo: end.toISOString(),
    dimensions: [{ dimensionKey: 'listing_id' }, { dimensionKey: 'campaign_id' }],
    metricKeys: ['impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount']
  };
}
function parseReportTsv(text){
  var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(function(line){ return line.trim(); });
  if(lines.length < 2) return [];
  var heads = lines[0].split('\t').map(function(h){ return h.trim().toLowerCase().replace(/\s+/g, '_'); });
  function pick(row, names){
    for(var i = 0; i < names.length; i++){ if(row[names[i]] != null && row[names[i]] !== '') return row[names[i]]; }
    return '';
  }
  return lines.slice(1).map(function(line){
    var cols = line.split('\t');
    var row = {};
    heads.forEach(function(h, i){ row[h] = cols[i] || ''; });
    return {
      itemId: pick(row, ['listing_id', 'item_id', 'listingid']),
      title: pick(row, ['listing_title', 'title', 'campaign_name']),
      ad_fees: pick(row, ['ad_fees', 'spend', 'ad_fee']) || 0,
      attributed_sales: pick(row, ['sale_amount', 'sales', 'attributed_sales']) || 0,
      clicks: pick(row, ['clicks']) || 0,
      impressions: pick(row, ['impressions']) || 0,
      ad_rate: pick(row, ['ad_rate', 'avg_cost_per_sale']) || 0
    };
  }).filter(function(row){ return row.itemId || row.title; });
}
function suggestAdChanges(rows){
  return (rows || []).map(function(row){
    var spend = Math.abs(moneyValue(row.ad_fees));
    var sales = Math.abs(moneyValue(row.attributed_sales));
    var rate = Math.abs(parseFloat(row.ad_rate) || 0);
    var next = rate;
    var text = 'No change suggested. Leave the rate as it is in Seller Hub.';
    if(sales <= 0 && spend >= 5){
      next = 0;
      text = 'This promoted item spent $' + moneyText(spend) + ' and has not sold. Consider pausing it in Seller Hub.';
    } else if(sales > 0 && spend / sales >= 0.3){
      next = rate > 2 ? Math.round((rate - 2) * 10) / 10 : rate;
      text = 'Ad fees are high next to the sales they brought. A rate to try yourself in Seller Hub: ' + next + '%.';
    } else if(sales > 0 && spend / sales < 0.1){
      text = 'This one is paying for itself. No change suggested.';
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

function needsReconnect(status, body){
  var text = typeof body === 'string' ? body : JSON.stringify(body || '');
  return status === 403 && /scope|access denied|insufficient|unauthorized/.test(text.toLowerCase());
}
function reconnectNote(tokenMeta, feature){
  var need = { payouts: 'sell.finances', markdown: 'sell.marketing', promoted: 'sell.marketing', traffic: 'sell.analytics.readonly' };
  var key = need[feature];
  if(!key) return '';
  var scope = String((tokenMeta && tokenMeta.scope) || '');
  var fresh = !!(tokenMeta && tokenMeta.seller_ops_scopes);
  if(scope.indexOf(key) >= 0) return '';
  if(fresh && !scope) return '';
  return 'Reconnect eBay to enable this. On the listings page, tap Reconnect once and approve eBay, then come back.';
}

function tag(xml, name){
  var m = String(xml || '').match(new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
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
    items.push({
      itemId: itemId,
      title: tag(block, 'Title'),
      sku: tag(block, 'SKU'),
      price: parseFloat(tag(block, 'CurrentPrice') || tag(block, 'StartPrice')) || 0,
      quantity: parseInt(qty, 10) || 0,
      watchers: parseInt(tag(block, 'WatchCount'), 10) || 0,
      startTime: tag(block, 'StartTime'),
      categoryId: tag(block, 'CategoryID'),
      listingType: tag(block, 'ListingType') || 'FixedPriceItem'
    });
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

function pullPromoted(client, saved, now, cb){
  function download(href, taskId){
    var path = href;
    try {
      if(/^https?:\/\//i.test(href)){
        var u = new URL(href);
        if(!/ebay\.com$/i.test(u.hostname) && !/\.ebay\.com$/i.test(u.hostname)){ cb(new Error('Unexpected report link')); return; }
        path = u.pathname + u.search;
      }
    } catch(e){ cb(e); return; }
    client.rest({ host: 'api.ebay.com', method: 'GET', path: path, raw: true }, function(err, status, body){
      if(err){ cb(err); return; }
      var text = typeof body === 'string' ? body : '';
      var suggestions = suggestAdChanges(parseReportTsv(text));
      cb(null, { pending: false, taskId: taskId, suggestions: suggestions, apply: false });
    });
  }
  function readTask(taskId){
    client.rest({ host: 'api.ebay.com', method: 'GET', path: '/sell/marketing/v1/ad_report_task/' + encodeURIComponent(taskId) }, function(err, status, json){
      if(err){ cb(err); return; }
      if(needsReconnect(status, json)){ cb(null, { reconnect: true, suggestions: [] }); return; }
      var state = String((json && (json.reportTaskStatus || json.status)) || '').toUpperCase();
      if(state && state !== 'SUCCESS' && state !== 'COMPLETED'){ cb(null, { pending: true, taskId: taskId, suggestions: [] }); return; }
      var href = (json && (json.reportHref || json.report_href)) || '';
      if(!href){ cb(null, { pending: false, taskId: taskId, suggestions: [], note: 'eBay finished the report without a file yet.' }); return; }
      download(href, taskId);
    });
  }
  if(saved && saved.taskId && saved.pending){ readTask(saved.taskId); return; }
  client.rest({ host: 'api.ebay.com', method: 'POST', path: '/sell/marketing/v1/ad_report_task', body: reportTaskBody(now) }, function(err, status, json, headers){
    if(err){ cb(err); return; }
    if(needsReconnect(status, json)){ cb(null, { reconnect: true, suggestions: [] }); return; }
    var loc = headers && (headers.location || headers.Location);
    var taskId = (json && (json.reportTaskId || json.report_task_id)) || ((String(loc || '').match(/ad_report_task\/([^/?#]+)/) || [])[1] || '');
    if(!taskId){ cb(null, { pending: false, suggestions: [], note: 'eBay did not start a report.' }); return; }
    readTask(decodeURIComponent(taskId));
  });
}

function toolsNav(role){
  function link(href, label){
    return '<a href="' + href + '" style="display:inline-block;padding:10px 12px;background:#455a64;color:#fff;border-radius:6px;text-decoration:none;font-size:14px;font-weight:bold;">' + label + '</a>';
  }
  return '<div style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px;">'
    + link('/orders', 'Orders')
    + link('/stale-stock', 'Stale stock')
    + link('/markdown', 'Markdowns')
    + link('/payouts', 'Payouts')
    + link('/promoted', 'Promoted')
    + (role === 'admin' ? link('/condition-fix', 'Fix sealed listings') : '')
    + (role === 'admin' ? link('/settings', 'Settings') : '')
    + '</div>';
}
function pageShell(title, role, inner){
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + htmlEscape(title) + '</title></head><body style="font-family:Arial,sans-serif;margin:0;background:#f4f4f4;color:#222;">'
    + '<div style="max-width:980px;margin:0 auto;padding:16px;">'
    + '<p style="margin:0 0 10px;"><a href="/api/listings">Back to listings</a></p>'
    + toolsNav(role) + inner + '</div></body></html>';
}
function noteBox(text){
  if(!text) return '';
  return '<p style="background:#fff8e1;border:1px solid #f9a825;padding:12px 14px;border-radius:8px;">' + htmlEscape(text) + '</p>';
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
    ? '<p><strong>Only Kendall can change these numbers.</strong> You can still open Orders, Stale stock, Markdowns, Payouts, and Promoted.</p>'
    : '<form id="settingsForm">'
      + '<p><label>Auto-accept offers at or above this percent of the Buy It Now price<br><input name="best_offer_accept_pct" value="' + s.best_offer_accept_pct + '" style="padding:10px;width:120px;font-size:16px;"> %</label></p>'
      + '<p>Offers below that still come in, so you can counter. This app does not set an auto-decline price. If Best Offer is off on a Seller Hub listing, saving turns Best Offer on and sets the auto-accept price.</p>'
      + '<p><label>Per-item overrides, one per line: item number, then percent<br><textarea name="overrides" rows="4" style="width:100%;padding:8px;font-size:16px;">' + htmlEscape(overs) + '</textarea></label></p>'
      + '<p><label>Do not markdown below this percent of the original price<br><input name="floor_pct" value="' + s.floor_pct + '" style="padding:10px;width:120px;font-size:16px;"> %</label></p>'
      + '<p><label>And never below this dollar amount<br>$ <input name="min_threshold" value="' + s.min_threshold + '" style="padding:10px;width:120px;font-size:16px;"></label></p>'
      + '<p><label>Keep local photos this many days after eBay is hosting them<br><input name="photo_keep_days" value="' + s.photo_keep_days + '" style="padding:10px;width:120px;font-size:16px;"> days</label></p>'
      + '<p><label>Delete pre-clear snapshots older than this many days. The newest snapshot is always kept.<br><input name="snapshot_keep_days" value="' + s.snapshot_keep_days + '" style="padding:10px;width:120px;font-size:16px;"> days</label></p>'
      + '<h2>Markdown tiers</h2><p>Day it starts, day it ends (blank means “and older”), percent off. Leave the percent blank for “decide list” (no automatic sale).</p><div id="tiers">' + tiers + '</div>'
      + '<p><button type="button" id="addTier" style="padding:10px 14px;">Add a tier</button></p>'
      + '<p><button type="submit" style="padding:12px 18px;background:#1565c0;color:#fff;border:none;border-radius:6px;font-weight:bold;font-size:16px;">Save settings</button></p>'
      + '<p id="settingsMsg" style="font-weight:bold;"></p></form>'
      + '<script>'
      + 'document.getElementById("addTier").onclick=function(){var d=document.createElement("div");d.style.cssText="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;";d.innerHTML="<input name=\\"start\\" style=\\"width:70px;padding:8px;\\"><input name=\\"end\\" placeholder=\\"open\\" style=\\"width:70px;padding:8px;\\"><input name=\\"pct\\" placeholder=\\"decide\\" style=\\"width:80px;padding:8px;\\">";document.getElementById("tiers").appendChild(d);};'
      + 'document.getElementById("settingsForm").onsubmit=function(ev){ev.preventDefault();var f=ev.target;var tiers=[];var rows=document.getElementById("tiers").children;for(var i=0;i<rows.length;i++){var ins=rows[i].querySelectorAll("input");if(!ins.length)continue;var pct=ins[2].value.trim();tiers.push({start_day:ins[0].value,end_day:ins[1].value,percent_off:pct===""?null:pct,action:pct===""?"decide":"markdown"});}var overs={};f.overrides.value.split(/\\n/).forEach(function(line){var b=line.trim().split(/\\s+/);if(b[0]&&b[1])overs[b[0]]=b[1];});var body={best_offer_accept_pct:f.best_offer_accept_pct.value,floor_pct:f.floor_pct.value,min_threshold:f.min_threshold.value,photo_keep_days:f.photo_keep_days.value,snapshot_keep_days:f.snapshot_keep_days.value,markdown_tiers:tiers,item_overrides:overs};fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){var m=document.getElementById("settingsMsg");m.style.color=d.success?"#1b5e20":"#c62828";m.textContent=d.success?"Saved. Active listings are being updated.":(d.error||"Could not save");}).catch(function(){document.getElementById("settingsMsg").textContent="Network error";});};'
      + '</script>';
  var summary = '<ul><li>Auto-accept: ' + s.best_offer_accept_pct + '% of the current price</li><li>Floor: ' + s.floor_pct + '% of the original price, and at least $' + moneyText(s.min_threshold) + '</li><li>Local photos stay ' + s.photo_keep_days + ' days after eBay hosts them</li><li>Pre-clear snapshots stay ' + s.snapshot_keep_days + ' days, and the newest one stays</li>'
    + s.markdown_tiers.map(function(tier){ return '<li>' + htmlEscape(tierLabel(tier)) + '</li>'; }).join('') + '</ul>';
  return pageShell('Settings', role, '<h1>Settings</h1>' + offerRunHtml(run) + summary + form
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
  var script = '<script>function buildDrafts(){fetch("/api/markdown/build",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(d.success){location.reload();}else{document.getElementById("buildMsg").textContent=d.error||"Could not build";}});}function approveMarkdown(id){var pin=(document.getElementById("pin_"+id)||{}).value||"";fetch("/api/markdown/approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:id,pin:pin})}).then(function(r){return r.json();}).then(function(d){if(d.success){location.reload();}else{var m=document.getElementById("msg_"+id);if(m)m.textContent=d.error||"Not approved";}});}</script>';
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
  var rows = (state.suggestions || []).map(function(row){
    return '<li style="margin-bottom:10px;"><strong>' + htmlEscape(row.title || row.itemId) + '</strong><br>' + htmlEscape(row.text)
      + '<br>Ad fees $' + moneyText(row.ad_fees) + ' · sales $' + moneyText(row.attributed_sales) + ' · not applied</li>';
  }).join('');
  var refresh = '<p><button type="button" onclick="refreshPromoted()" style="padding:12px 16px;">Refresh the report</button> <span id="promoMsg"></span></p><script>function refreshPromoted(){fetch("/api/promoted/refresh",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(d.success){location.reload();}else{document.getElementById("promoMsg").textContent=d.error||"Could not refresh";}});}</script>';
  return pageShell('Promoted listings', role, '<h1>Promoted listings</h1>' + noteBox(note)
    + '<p>Suggestions only. Nothing here changes an ad rate. Kendall changes rates in Seller Hub if he agrees.</p>'
    + (state.pending ? '<p>eBay is still preparing the report. Check again in a few minutes.</p>' : '')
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
  parseReportTsv: parseReportTsv,
  suggestAdChanges: suggestAdChanges,
  reconnectNote: reconnectNote,
  parseActiveXml: parseActiveXml,
  pullActiveListings: pullActiveListings,
  runBestOfferSync: runBestOfferSync,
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
  rehearse: rehearse,
  photoRepairSkuList: photoRepairSkuList,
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
  notePhotosCleaned: notePhotosCleaned
};

function photoRepairSkuList(records, now){
  var ids = [];
  var seen = {};
  var s;
  for(s = 3096; s <= 3106; s++){ ids.push(String(s)); seen[String(s)] = true; }
  var cutoff = (now || Date.now()) - 3 * 24 * 60 * 60 * 1000;
  (records || []).forEach(function(rec){
    var sku = String(rec && rec.sku || '');
    if(!sku || seen[sku] || !rec.ebay_item_id) return;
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
function classifyEbayPictures(xml){
  var text = String(xml || '');
  var block = (text.match(/<PictureDetails[\s\S]*?<\/PictureDetails>/) || [''])[0];
  var tags = block.match(/<PictureURL>([^<]*)<\/PictureURL>/g) || [];
  var urls = tags.map(function(tag){ return tag.replace(/<\/?PictureURL>/g, ''); });
  var hosted = urls.filter(function(url){ return /ebayimg\.com|ebaystatic\.com/i.test(url); });
  var ours = urls.filter(function(url){ return /\/api\/photo\//i.test(url); });
  var kind = 'none';
  if(hosted.length) kind = 'ebay-hosted';
  else if(ours.length) kind = 'private-app-url';
  else if(urls.length) kind = 'other';
  return { kind: kind, count: urls.length, hosted: hosted.length, urls: urls.slice(0, 6) };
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
  var skuNum = parseInt(parts[1], 10);
  if(String(skuNum) !== parts[1] || skuNum < 3096 || skuNum > 3106) return null;
  var file = parts[2];
  if(!file || !/^[A-Za-z0-9._-]+$/.test(file)) return null;
  var lower = file.toLowerCase();
  if(SNAPSHOT_BANNED[lower] || /token|secret|credential|password/.test(lower)) return null;
  return { sku: parts[1], file: file };
}
function snapshotSkuReport(filesBySku){
  filesBySku = filesBySku || {};
  var rows = [];
  var s;
  for(s = 3096; s <= 3106; s++){
    var sku = String(s);
    var files = filesBySku[sku] || {};
    var names = Object.keys(files);
    var photos = names.filter(function(name){ return /\.jpe?g$/i.test(name); }).sort();
    var itemId = '';
    if(typeof files['listing.json'] === 'string'){
      try { itemId = String(JSON.parse(files['listing.json']).ebay_item_id || ''); } catch(e){ itemId = ''; }
    }
    rows.push({ sku: sku, inSnapshot: names.length > 0, photoCount: photos.length, photos: photos, itemId: itemId });
  }
  return rows;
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
function restoreSnapshot(tarPath, itemsDir){
  var fs = require('fs');
  var path = require('path');
  var child = require('child_process');
  var info = inspectSnapshot(tarPath);
  var restored = [];
  if(!info.members.length) return { restored: restored, skus: info.skus, hidden: true };
  var tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-snap-'));
  try {
    child.execFileSync('tar', ['-xzf', tarPath, '-C', tmp, '--'].concat(info.members.map(function(hit){ return hit.member; })), { maxBuffer: 32 * 1024 * 1024 });
    var tmpRoot = path.resolve(tmp);
    var itemsRoot = path.resolve(itemsDir);
    info.members.forEach(function(hit){
      var src = path.resolve(tmpRoot, String(hit.member).replace(/^\.\//, ''));
      if(src.indexOf(tmpRoot + path.sep) !== 0) return;
      var srcStat;
      try { srcStat = fs.lstatSync(src); } catch(e){ return; }
      if(!srcStat.isFile()) return;
      var destDir = path.resolve(itemsRoot, hit.sku);
      if(destDir.indexOf(itemsRoot + path.sep) !== 0) return;
      var dest = path.resolve(destDir, hit.file);
      if(dest.indexOf(destDir + path.sep) !== 0) return;
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(src, dest);
      if(restored.indexOf(hit.sku) < 0) restored.push(hit.sku);
    });
    restored.forEach(function(sku){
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
  return { restored: restored, skus: info.skus, hidden: true };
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
