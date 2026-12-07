'use strict';
// Weekly profit checks. Math and page only — no disk, no eBay writes.
// pullSources issues GET requests against the seller account already connected
// in the app (fulfillment orders, finances transactions, post-order returns).
// It does not revise, end, reprice, or change an ad or a shipping policy.

var ops = require('./xrt-seller-ops');

var ACCOUNT = 'xtremeco-recytech';
var WAGE = 25;
var LIST_TARGET = 10;
var SUPPLIES_DEFAULT = 1.5;
var WHO_NOTE = 'The scanner does not save who processed or listed an item. These counts are everyone, not Reese alone. The smallest fix is to save the signed-in name (Reese or Kendall) on the item when it is processed and when it is published. Older items would stay untagged.';

var SNAD_REASONS = {
  NOT_AS_DESCRIBED: 1,
  DIFFERENT_FROM_LISTING: 1,
  DEFECTIVE_ITEM: 1,
  MISSING_PARTS: 1,
  ARRIVED_DAMAGED: 1,
  FAKE_OR_COUNTERFEIT: 1,
  ORDERED_DIFFERENT_ITEM: 1,
  EXPIRED_ITEM: 1
};
var REASON_PLAIN = {
  NOT_AS_DESCRIBED: 'Not as described',
  DIFFERENT_FROM_LISTING: 'Does not match the listing',
  DEFECTIVE_ITEM: 'Does not work or is defective',
  MISSING_PARTS: 'Missing parts or accessories',
  ARRIVED_DAMAGED: 'Arrived damaged',
  FAKE_OR_COUNTERFEIT: 'Does not seem authentic',
  ORDERED_DIFFERENT_ITEM: 'Wrong item sent',
  EXPIRED_ITEM: 'Expired',
  ORDERED_ACCIDENTALLY: 'Ordered by mistake',
  ORDERED_WRONG_ITEM: 'Ordered the wrong item',
  FOUND_BETTER_PRICE: 'Found a better price',
  NO_LONGER_NEED_ITEM: 'No longer needed',
  WRONG_SIZE: 'Wrong size',
  RETURNING_GIFT: 'Returning a gift',
  ARRIVED_LATE: 'Arrived late',
  OTHER: 'Other'
};

function moneyRound(n){
  return Math.round(Number(n) * 100) / 100;
}
function moneyText(n){
  return (Math.round(Number(n) * 100) / 100).toFixed(2);
}
function htmlEscape(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function decodeXmlEntities(s){
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-fA-F]+);/g, function(_, hex){
      var code = parseInt(hex, 16);
      return (code > 0 && code < 0x110000) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, function(_, num){
      var code = parseInt(num, 10);
      return (code > 0 && code < 0x110000) ? String.fromCodePoint(code) : _;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
function hasMoney(node){
  if(node == null || node === '') return false;
  if(typeof node === 'number') return isFinite(node);
  if(typeof node === 'string') return node.trim() !== '' && isFinite(parseFloat(node));
  return node.value != null && node.value !== '' && isFinite(parseFloat(node.value));
}
function moneyValue(node){
  if(!hasMoney(node)) return 0;
  if(typeof node === 'number') return node;
  if(typeof node === 'string') return parseFloat(node) || 0;
  return parseFloat(node.value) || 0;
}
function pad2(n){ return String(n).padStart(2, '0'); }
function pacificParts(ms){
  var fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  var parts = {};
  fmt.formatToParts(new Date(ms)).forEach(function(p){ parts[p.type] = p.value; });
  return {
    year: +parts.year, month: +parts.month, day: +parts.day,
    hour: +parts.hour, minute: +parts.minute, second: +parts.second
  };
}
function pacificOffsetMs(utcMs){
  var p = pacificParts(utcMs);
  var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - utcMs;
}
function pacificMidnight(year, month, day){
  var rough = Date.UTC(year, month - 1, day, 12, 0, 0);
  var off = pacificOffsetMs(rough);
  var utc = Date.UTC(year, month - 1, day, 0, 0, 0) - off;
  var off2 = pacificOffsetMs(utc);
  if(off2 !== off) utc = Date.UTC(year, month - 1, day, 0, 0, 0) - off2;
  return utc;
}
function pacificYmd(iso){
  var t = Date.parse(iso || '');
  if(isNaN(t)) return '';
  var p = pacificParts(t);
  return p.year + '-' + pad2(p.month) + '-' + pad2(p.day);
}
function ymdAdd(ymd, days){
  var y = +ymd.slice(0, 4), m = +ymd.slice(5, 7), d = +ymd.slice(8, 10);
  var next = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return next.getUTCFullYear() + '-' + pad2(next.getUTCMonth() + 1) + '-' + pad2(next.getUTCDate());
}
function eachYmd(start, end){
  var days = [];
  var ymd = start;
  var guard = 0;
  while(ymd && ymd <= end && guard++ < 100){
    days.push(ymd);
    ymd = ymdAdd(ymd, 1);
  }
  return days;
}
function inWindow(iso, from, to){
  var t = Date.parse(iso || '');
  if(isNaN(t)) return false;
  return t >= Date.parse(from) && t <= Date.parse(to);
}
function wholeDays(start, end){
  var a = Date.parse(start || '');
  var b = Date.parse(end || '');
  if(isNaN(a) || isNaN(b)) return null;
  return Math.floor((b - a) / 86400000);
}

function profitPeriod(query, now){
  now = now || Date.now();
  query = query || {};
  if(String(query.month || '') === 'prev' || String(query.month || '') === 'last'){
    var p = pacificParts(now);
    var year = p.year;
    var month = p.month - 1;
    if(month < 1){ month = 12; year -= 1; }
    var fromMs = pacificMidnight(year, month, 1);
    var toMs = pacificMidnight(p.month === 1 ? p.year : year, p.month === 1 ? 1 : p.month, 1) - 1;
    var label = 'Last calendar month';
    return {
      days: null,
      month: 'prev',
      label: label,
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString()
    };
  }
  var days = parseInt(query.days, 10);
  if(!(days >= 1)) days = 7;
  if(days > 92) days = 92;
  var to = new Date(now);
  var from = new Date(now - days * 86400000);
  var label = days === 7 ? 'Last 7 days' : (days === 30 ? 'Last 30 days' : ('Last ' + days + ' days'));
  return { days: days, month: '', label: label, from: from.toISOString(), to: to.toISOString() };
}

// This Pacific calendar month so far, like eBay's Seller Hub overview.
function monthToDatePeriod(now){
  now = now || Date.now();
  var p = pacificParts(now);
  var fromMs = pacificMidnight(p.year, p.month, 1);
  return {
    days: null,
    month: 'current',
    label: 'This month so far',
    ym: p.year + '-' + pad2(p.month),
    from: new Date(fromMs).toISOString(),
    to: new Date(now).toISOString()
  };
}
// Total eBay revenue for the period: item sales plus the shipping buyers paid,
// the same two parts as eBay's overview. Cancelled orders are left out. An
// order whose sale or shipping eBay did not return is counted in unknownOrders,
// never guessed.
function revenueMonthToDate(orders, period, now){
  var sales = 0;
  var shipping = 0;
  var counted = 0;
  var unknown = 0;
  var cancelled = 0;
  (orders || []).forEach(function(raw){
    var cs = raw && raw.cancelStatus && raw.cancelStatus.cancelState;
    if(String(cs || '').toUpperCase() === 'CANCELED'){ cancelled++; return; }
    var o = normalizeOrder(raw);
    if(!o.saleKnown || !o.buyerShippingKnown || o.buyerShipping == null){ unknown++; return; }
    sales += o.sale;
    shipping += o.buyerShipping;
    counted++;
  });
  sales = moneyRound(sales);
  shipping = moneyRound(shipping);
  return {
    month: period.ym,
    from: period.from,
    through: period.to,
    asOf: new Date(now || Date.now()).toISOString(),
    orders: counted,
    unknownOrders: unknown,
    cancelledOrders: cancelled,
    sales: sales,
    buyerShipping: shipping,
    revenue: moneyRound(sales + shipping)
  };
}
// Orders only (one read-only GET per page); no fees, labels or returns.
function pullOrdersForPeriod(client, period, cb){
  var orderPath = '/sell/fulfillment/v1/order?limit=200&filter=' + encodeURIComponent('creationdate:[' + period.from + '..' + period.to + ']');
  pullGetPages(client, { host: 'api.ebay.com', path: orderPath, listKey: 'orders', maxPages: 12 }, cb);
}

function suppliesAmount(raw){
  if(raw == null || raw === '') return SUPPLIES_DEFAULT;
  var n = parseFloat(raw);
  if(!isFinite(n) || n < 0 || n > 100) return SUPPLIES_DEFAULT;
  return moneyRound(n);
}
function suppliesNote(amount){
  return 'Supplies are estimated at $' + moneyText(amount) + ' per order (Settings). The weekly supplies sheet is not connected, so this is not a measured total. Multi-quantity orders still use one estimated amount.';
}

function hoursEntry(body){
  body = body || {};
  var date = String(body.date || '').trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Enter the day as a date.' };
  var hours = parseFloat(body.hours);
  if(!isFinite(hours) || hours < 0 || hours > 24) return { ok: false, error: 'Hours must be from 0 to 24.' };
  return { ok: true, date: date, hours: Math.round(hours * 100) / 100 };
}
function hoursMap(store){
  var out = {};
  var days = (store && store.days) || {};
  Object.keys(days).forEach(function(date){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    var raw = days[date];
    var h = (raw && typeof raw === 'object') ? raw.hours : raw;
    h = parseFloat(h);
    if(!isFinite(h) || h < 0 || h > 24) return;
    out[date] = Math.round(h * 100) / 100;
  });
  return out;
}
function applyHours(store, entry, now){
  store = store && typeof store === 'object' ? store : {};
  var days = store.days && typeof store.days === 'object' ? store.days : {};
  var next = {};
  Object.keys(days).forEach(function(k){ next[k] = days[k]; });
  next[entry.date] = { hours: entry.hours, at: new Date(now || Date.now()).toISOString(), by: 'kendall' };
  return { days: next };
}

function listingFromRecord(rec){
  rec = rec || {};
  var meta = rec.meta || {};
  var sale = rec.sale || {};
  var who = rec.processed_by || rec.listed_by || meta.processed_by || meta.listed_by || '';
  var sold = sale.sold_price;
  var soldPrice = (sold == null || sold === '') ? null : (isFinite(parseFloat(sold)) ? moneyRound(sold) : null);
  return {
    itemId: String(rec.ebay_item_id || '').replace(/\D/g, ''),
    sku: String(rec.sku || meta.sku || '').split('-')[0],
    title: (rec.listing && rec.listing.title) || '',
    category: String(rec.ebay_category_name || meta.category_name || '').trim(),
    categoryId: String(rec.ebay_category_id || ''),
    processedAt: meta.timestamp || rec.generatedAt || '',
    listedAt: rec.listed_at || rec.published_at || '',
    soldAt: sale.sold_at || '',
    soldPrice: soldPrice,
    who: who ? String(who).trim() : ''
  };
}

function isAdFee(type){
  var t = String(type || '').toUpperCase();
  return t === 'AD_FEE' || t === 'PREMIUM_AD_FEES' || t.indexOf('PROMOTED') >= 0;
}
function orderIdsOf(tx){
  var ids = [];
  if(tx && tx.orderId) ids.push(String(tx.orderId));
  ((tx && tx.references) || []).forEach(function(ref){
    if(String(ref.referenceType || '') === 'ORDER_ID' && ref.referenceId) ids.push(String(ref.referenceId));
  });
  var seen = {};
  return ids.filter(function(id){
    if(!id || seen[id]) return false;
    seen[id] = true;
    return true;
  });
}
function moneyOrNull(node){
  if(!hasMoney(node)) return null;
  return moneyRound(moneyValue(node));
}
function moneyClose(a, b){
  return Math.abs(Number(a) - Number(b)) <= 0.02;
}
function buyerShippingOf(order, saleTx){
  var summary = (order && order.pricingSummary) || {};
  var lines = (order && order.lineItems) || [];
  var delivery = moneyOrNull(summary.deliveryCost);
  var deliveryDiscount = moneyOrNull(summary.deliveryDiscount);
  if(deliveryDiscount != null) deliveryDiscount = Math.abs(deliveryDiscount);
  var priceSubtotal = moneyOrNull(summary.priceSubtotal);
  var priceDiscount = moneyOrNull(summary.priceDiscount);
  if(priceDiscount != null) priceDiscount = Math.abs(priceDiscount);
  var tax = moneyOrNull(summary.tax);
  var adjustment = moneyOrNull(summary.adjustment);
  var fee = moneyOrNull(summary.fee);
  var importCharges = moneyOrNull(summary.importCharges);
  var total = moneyOrNull(summary.total);
  var lineShip = 0;
  var lineShipCount = 0;
  var lineShipMissing = false;
  var lineDiscount = 0;
  var lineDiscountSeen = false;
  var lineSale = 0;
  var lineSaleKnown = lines.length > 0;
  var discountedSum = 0;
  var discountedCount = 0;
  lines.forEach(function(li){
    if(!hasMoney(li.lineItemCost)) lineSaleKnown = false;
    else lineSale += moneyValue(li.lineItemCost);
    if(hasMoney(li.discountedLineItemCost)){
      discountedCount++;
      discountedSum += moneyValue(li.discountedLineItemCost);
    }
    var dc = li.deliveryCost || {};
    if(hasMoney(dc.shippingCost)){
      lineShipCount++;
      lineShip += moneyValue(dc.shippingCost);
      if(hasMoney(dc.handlingCost)) lineShip += moneyValue(dc.handlingCost);
    } else if(lines.length){
      lineShipMissing = true;
    }
    if(hasMoney(dc.discountAmount)){
      lineDiscountSeen = true;
      lineDiscount += Math.abs(moneyValue(dc.discountAmount));
    }
  });
  if(delivery == null && lineShipCount && !lineShipMissing) delivery = moneyRound(lineShip);
  var discount = deliveryDiscount != null ? deliveryDiscount : (lineDiscountSeen ? moneyRound(lineDiscount) : 0);
  var ships = [];
  if(delivery != null){
    ships.push({ amount: moneyRound(delivery), rule: 'the shipping total eBay stated' });
    if(discount > 0) ships.push({ amount: moneyRound(Math.max(0, delivery - discount)), rule: 'the shipping total minus the discount' });
  }
  var itemNets = [];
  if(priceSubtotal != null) itemNets.push(moneyRound(priceSubtotal - (priceDiscount || 0)));
  if(priceSubtotal != null && priceDiscount) itemNets.push(moneyRound(priceSubtotal));
  if(lines.length && discountedCount === lines.length) itemNets.push(moneyRound(discountedSum));
  if(lineSaleKnown) itemNets.push(moneyRound(lineSale - (priceDiscount || 0)));
  if(lineSaleKnown && priceDiscount) itemNets.push(moneyRound(lineSale));
  var seenNet = {};
  itemNets = itemNets.filter(function(n){
    var key = moneyText(n);
    if(seenNet[key]) return false;
    seenNet[key] = true;
    return true;
  });
  function extras(includeImport){
    var n = 0;
    if(tax != null) n += tax;
    if(adjustment != null) n += adjustment;
    if(fee != null) n += fee;
    if(includeImport && importCharges != null) n += importCharges;
    return moneyRound(n);
  }
  var feeBasis = (saleTx && hasMoney(saleTx.totalFeeBasisAmount)) ? moneyRound(Math.abs(moneyValue(saleTx.totalFeeBasisAmount))) : null;
  if(!ships.length){
    return { known: false, amount: null, note: 'eBay did not include what the buyer paid for shipping on this order', rule: '' };
  }
  if(total == null || !itemNets.length){
    if(discount > 0){
      return {
        known: false,
        amount: null,
        note: 'eBay showed shipping $' + moneyText(delivery) + ' and a shipping discount $' + moneyText(discount) + ', but the order total was not available to see what the buyer paid.',
        rule: ''
      };
    }
    return { known: true, amount: ships[0].amount, note: '', rule: ships[0].rule };
  }
  function matchesFor(includeImport){
    var found = [];
    itemNets.forEach(function(itemNet){
      ships.forEach(function(ship){
        var predicted = moneyRound(itemNet + ship.amount + extras(includeImport));
        if(moneyClose(predicted, total)) found.push({ amount: ship.amount, rule: ship.rule, itemNet: itemNet, predicted: predicted });
      });
    });
    var unique = [];
    found.forEach(function(hit){
      if(!unique.some(function(row){ return moneyClose(row.amount, hit.amount); })) unique.push(hit);
    });
    return unique;
  }
  var unique = matchesFor(false);
  if(!unique.length && importCharges != null) unique = matchesFor(true);
  if(unique.length === 1) return { known: true, amount: unique[0].amount, note: '', rule: unique[0].rule };
  if(unique.length > 1 && feeBasis != null){
    var basisHits = unique.filter(function(hit){ return moneyClose(hit.itemNet + hit.amount, feeBasis); });
    if(basisHits.length === 1) return { known: true, amount: basisHits[0].amount, note: '', rule: basisHits[0].rule };
  }
  if(unique.length > 1){
    return {
      known: false,
      amount: null,
      note: 'More than one shipping amount matches the order total of $' + moneyText(total) + ' (' + unique.map(function(hit){ return '$' + moneyText(hit.amount); }).join(' or ') + ').',
      rule: ''
    };
  }
  var sampleItem = itemNets[0];
  var sampleExtra = extras(false);
  var tried = ships.map(function(ship){
    return ship.rule + ' ($' + moneyText(ship.amount) + ') would make the order $' + moneyText(sampleItem + ship.amount + sampleExtra);
  }).join('; ');
  return {
    known: false,
    amount: null,
    note: 'eBay showed items $' + moneyText(sampleItem) + ', shipping $' + moneyText(delivery) + (discount ? (', a shipping discount $' + moneyText(discount)) : '') + ', and an order total $' + moneyText(total) + '. ' + tried + '. Neither matches the order total.',
    rule: ''
  };
}
function listingStartFromLine(li){
  if(!li) return '';
  var details = li.listingDetails || li.ListingDetails || {};
  var props = li.properties || {};
  var item = li.item || {};
  var candidates = [
    li.listingStartTime, li.listingStartDate, li.startTime,
    details.startTime, details.StartTime,
    props.listingStartDate, props.startTime,
    item.startTime, item.listingStartTime
  ];
  var i;
  for(i = 0; i < candidates.length; i++){
    if(candidates[i] && !isNaN(Date.parse(candidates[i]))) return String(candidates[i]);
  }
  return '';
}
function normalizeOrder(order, saleTx){
  var lines = ((order && order.lineItems) || []).map(function(li){
    var saleKnown = hasMoney(li.lineItemCost);
    var qtyKnown = li.quantity != null && li.quantity !== '' && isFinite(parseInt(li.quantity, 10));
    return {
      lineItemId: String(li.lineItemId || ''),
      itemId: String(li.legacyItemId || '').replace(/\D/g, ''),
      sku: String(li.sku || '').split('-')[0],
      title: li.title || '',
      orderStart: listingStartFromLine(li),
      qty: qtyKnown ? (parseInt(li.quantity, 10) || 0) : null,
      qtyKnown: qtyKnown,
      sale: saleKnown ? moneyRound(moneyValue(li.lineItemCost)) : null,
      saleKnown: saleKnown
    };
  });
  var qtyKnown = lines.length > 0 && lines.every(function(l){ return l.qtyKnown; });
  var qty = qtyKnown ? lines.reduce(function(s, l){ return s + l.qty; }, 0) : null;
  var saleKnown = lines.length > 0 && lines.every(function(l){ return l.saleKnown; });
  var sale = saleKnown ? moneyRound(lines.reduce(function(s, l){ return s + l.sale; }, 0)) : null;
  var ship = buyerShippingOf(order, saleTx);
  return {
    orderId: String((order && order.orderId) || ''),
    soldAt: (order && order.creationDate) || '',
    lines: lines,
    qty: qty,
    qtyKnown: qtyKnown,
    multi: qtyKnown ? qty > 1 : null,
    sale: sale,
    saleKnown: saleKnown,
    buyerShipping: ship.amount,
    buyerShippingKnown: ship.known,
    buyerShippingNote: ship.note || ''
  };
}
function signedLabel(tx){
  if(!hasMoney(tx && tx.amount)) return null;
  var abs = Math.abs(moneyValue(tx.amount));
  var entry = String((tx && tx.bookingEntry) || '').toUpperCase();
  var memo = String((tx && tx.transactionMemo) || '');
  if(entry === 'CREDIT' || /refund/i.test(memo)) return -abs;
  if(entry === 'DEBIT' || /purchase/i.test(memo)) return abs;
  return null;
}
function labelForOrder(orderId, transactions){
  var cost = 0;
  var found = 0;
  var unclear = 0;
  var seen = {};
  (transactions || []).forEach(function(tx, i){
    if(String(tx.transactionType || '') !== 'SHIPPING_LABEL') return;
    if(orderIdsOf(tx).indexOf(String(orderId)) < 0) return;
    var key = String(tx.transactionId || (i + ':' + tx.transactionDate));
    if(seen[key]) return;
    seen[key] = true;
    var signed = signedLabel(tx);
    if(signed == null){ unclear++; return; }
    found++;
    cost += signed;
  });
  if(!found && !unclear){
    return { known: false, amount: null, note: 'no eBay shipping-label charge was found for this order' };
  }
  if(unclear){
    return { known: false, amount: null, note: 'eBay listed a shipping label but did not say whether it was a charge or a refund' };
  }
  return { known: true, amount: moneyRound(cost), note: '' };
}
function shippingGain(buyerPaid, buyerKnown, labelCost, labelKnown){
  if(!buyerKnown || !labelKnown || buyerPaid == null || labelCost == null){
    return { gain: null, outcome: 'not available' };
  }
  var gain = moneyRound(Number(buyerPaid) - Number(labelCost));
  var outcome = gain > 0 ? 'gain' : (gain < 0 ? 'loss' : 'even');
  return { gain: gain, outcome: outcome };
}
function splitFees(tx){
  var fees = 0;
  var ads = 0;
  var any = false;
  function take(list){
    (list || []).forEach(function(fee){
      any = true;
      var v = Math.abs(moneyValue(fee.amount));
      if(isAdFee(fee.feeType)) ads += v;
      else fees += v;
    });
  }
  (tx.orderLineItems || []).forEach(function(li){ take(li.marketplaceFees); });
  take(tx.marketplaceFees);
  take(tx.fees);
  if(any) return { feesKnown: true, adsKnown: true, fees: moneyRound(fees), ads: moneyRound(ads), adsNote: '' };
  if(hasMoney(tx.totalFeeAmount)){
    return {
      feesKnown: true, adsKnown: false,
      fees: moneyRound(Math.abs(moneyValue(tx.totalFeeAmount))), ads: null,
      adsNote: 'eBay did not split ad fees from other fees on this sale'
    };
  }
  return {
    feesKnown: false, adsKnown: false, fees: null, ads: null,
    adsNote: 'eBay did not include fees on this sale'
  };
}
function feesForOrder(orderId, transactions){
  var fees = 0;
  var ads = 0;
  var feesFound = false;
  var adsFound = false;
  var adsBlocked = false;
  var adsNote = '';
  var saleFound = false;
  (transactions || []).forEach(function(tx){
    if(String(tx.transactionType || '') !== 'SALE') return;
    if(orderIdsOf(tx).indexOf(String(orderId)) < 0) return;
    saleFound = true;
    var split = splitFees(tx);
    if(split.feesKnown){ feesFound = true; fees += split.fees; }
    if(split.adsKnown){ adsFound = true; ads += split.ads; }
    else { adsBlocked = true; adsNote = split.adsNote; }
  });
  if(!saleFound){
    var missing = 'eBay finances did not include a sale transaction for this order yet';
    return { feesKnown: false, adsKnown: false, fees: null, ads: null, feesNote: missing, adsNote: missing };
  }
  return {
    feesKnown: feesFound,
    adsKnown: adsFound && !adsBlocked,
    fees: feesFound ? moneyRound(fees) : null,
    ads: (adsFound && !adsBlocked) ? moneyRound(ads) : null,
    feesNote: feesFound ? '' : 'eBay did not include fees on this sale',
    adsNote: (adsFound && !adsBlocked) ? '' : (adsNote || 'eBay did not include ad fees on this sale')
  };
}
function netForSale(parts){
  parts = parts || {};
  var missing = [];
  if(!parts.saleKnown || parts.sale == null) missing.push('the sale price');
  if(!parts.buyerShippingKnown || parts.buyerShipping == null) missing.push('shipping the buyer paid');
  if(!parts.feesKnown || parts.fees == null) missing.push('eBay fees');
  if(!parts.adsKnown || parts.adFees == null) missing.push('ad fees');
  if(!parts.labelKnown || parts.label == null) missing.push('the shipping label');
  if(parts.supplies == null) missing.push('supplies');
  if(missing.length) return { net: null, estimated: false, missing: missing };
  var net = moneyRound(parts.sale + parts.buyerShipping - parts.fees - parts.adFees - parts.label - parts.supplies);
  return { net: net, estimated: !!parts.suppliesEstimated, missing: [] };
}

function attachListings(orders, listings){
  var byItem = {};
  var bySku = {};
  (listings || []).forEach(function(row){
    if(row.itemId) byItem[row.itemId] = row;
    if(row.sku) bySku[row.sku] = row;
  });
  orders.forEach(function(order){
    order.lines.forEach(function(line){
      var rec = (line.itemId && byItem[line.itemId]) || (line.sku && bySku[line.sku]) || null;
      line.category = rec && rec.category ? decodeXmlEntities(rec.category) : '';
      line.categorySource = rec && rec.category ? (rec.categorySource || 'scanner') : '';
      line.categoryNote = line.category ? '' : ((rec && rec.categoryNote) || 'eBay did not return a category for this item');
      line.listedAt = rec && rec.listedAt ? rec.listedAt : '';
      line.processedAt = rec && rec.processedAt ? rec.processedAt : '';
      line.ebayStart = rec && rec.ebayStart ? rec.ebayStart : '';
      line.orderId = order.orderId;
      line.listing = rec;
    });
    var names = [];
    order.lines.forEach(function(line){
      var name = line.category || '';
      if(names.indexOf(name) < 0) names.push(name);
    });
    order.category = names.length === 1 ? names[0] : '';
    order.mixed = names.length > 1;
  });
  return orders;
}

function shippingSection(orders, transactions, period){
  var rows = [];
  var matched = {};
  orders.forEach(function(order){
    var label = labelForOrder(order.orderId, transactions);
    var gain = shippingGain(order.buyerShipping, order.buyerShippingKnown, label.amount, label.known);
    if(label.known) matched[order.orderId] = true;
    rows.push({
      orderId: order.orderId,
      title: (order.lines[0] && order.lines[0].title) || '',
      qty: order.qty,
      qtyKnown: order.qtyKnown,
      multi: order.multi,
      buyerPaid: order.buyerShippingKnown ? order.buyerShipping : null,
      buyerPaidNote: order.buyerShippingNote || '',
      labelCost: label.known ? label.amount : null,
      labelNote: label.note || '',
      gain: gain.gain,
      outcome: gain.outcome
    });
  });
  var known = rows.filter(function(row){ return row.gain != null; });
  var total = known.length ? moneyRound(known.reduce(function(s, row){ return s + row.gain; }, 0)) : null;
  var unmatched = [];
  var noOrderId = { count: 0, amount: 0 };
  var seen = {};
  var inWindowIds = {};
  orders.forEach(function(order){ if(order.orderId) inWindowIds[order.orderId] = true; });
  (transactions || []).forEach(function(tx, i){
    if(String(tx.transactionType || '') !== 'SHIPPING_LABEL') return;
    if(!inWindow(tx.transactionDate, period.from, period.to)) return;
    var ids = orderIdsOf(tx);
    var key = String(tx.transactionId || i);
    if(seen[key]) return;
    seen[key] = true;
    var signed = signedLabel(tx);
    var amount = signed == null ? null : moneyRound(Math.abs(signed));
    if(!ids.length){
      noOrderId.count++;
      if(amount != null) noOrderId.amount = moneyRound(noOrderId.amount + amount);
      return;
    }
    if(!ids.some(function(id){ return inWindowIds[id]; })) return;
    if(ids.some(function(id){ return matched[id]; })) return;
    unmatched.push({
      orderId: ids[0],
      amount: amount,
      direction: signed == null ? '' : (signed < 0 ? 'refund' : 'charge'),
      note: signed == null ? 'eBay did not say whether this label was a charge or a refund' : 'this label names an order in this period but could not be matched to it'
    });
  });
  return {
    orders: rows,
    multi: rows.filter(function(row){ return row.multi === true; }),
    totalGain: total,
    totalNote: known.length === rows.length
      ? ''
      : ('Total uses the ' + known.length + ' order' + (known.length === 1 ? '' : 's') + ' where both numbers came back. ' + (rows.length - known.length) + ' left out.'),
    knownCount: known.length,
    unknownCount: rows.length - known.length,
    unmatchedLabels: unmatched.slice(0, 15),
    unmatchedCount: unmatched.length,
    noOrderId: noOrderId.count ? { count: noOrderId.count, amount: noOrderId.amount } : null
  };
}

function lineUnits(line){
  if(line && line.qtyKnown && line.qty != null) return line.qty;
  return null;
}
function splitNet(lines, net){
  var known = (lines || []).filter(function(line){ return line.saleKnown && line.sale > 0; });
  var total = known.reduce(function(s, line){ return s + line.sale; }, 0);
  if(!(total > 0)){
    var only = (lines && lines[0]) || {};
    var units = null;
    var unitsKnown = true;
    (lines || []).forEach(function(line){
      var u = lineUnits(line);
      if(u == null) unitsKnown = false;
      else units = (units || 0) + u;
    });
    return [{ category: only.category || '', categoryNote: only.category ? '' : (only.categoryNote || 'eBay did not return a category for this item'), orderId: only.orderId || '', units: unitsKnown ? (units || 0) : null, net: net }];
  }
  var parts = known.map(function(line){
    return {
      category: line.category || '',
      categoryNote: line.category ? '' : (line.categoryNote || 'eBay did not return a category for this item'),
      orderId: line.orderId || '',
      units: lineUnits(line),
      sale: line.sale,
      net: Math.floor(net * line.sale / total * 100) / 100
    };
  });
  var used = parts.reduce(function(s, part){ return s + part.net; }, 0);
  var dust = moneyRound(net - used);
  var best = 0;
  parts.forEach(function(part, i){ if(part.sale > parts[best].sale) best = i; });
  parts[best].net = moneyRound(parts[best].net + dust);
  return parts;
}
function netSection(orders, transactions, supplies){
  var rows = orders.map(function(order){
    var fees = feesForOrder(order.orderId, transactions);
    var label = labelForOrder(order.orderId, transactions);
    var calc = netForSale({
      sale: order.sale,
      saleKnown: order.saleKnown,
      buyerShipping: order.buyerShipping,
      buyerShippingKnown: order.buyerShippingKnown,
      fees: fees.fees,
      feesKnown: fees.feesKnown,
      adFees: fees.ads,
      adsKnown: fees.adsKnown,
      label: label.amount,
      labelKnown: label.known,
      supplies: supplies,
      suppliesEstimated: true
    });
    return {
      orderId: order.orderId,
      title: (order.lines[0] && order.lines[0].title) || '',
      qty: order.qty,
      multi: order.multi,
      category: order.mixed ? '' : (order.category || ''),
      mixed: !!order.mixed,
      categoryNote: order.mixed ? 'this order has more than one category' : ((order.lines[0] && order.lines[0].categoryNote) || ''),
      sale: order.saleKnown ? order.sale : null,
      buyerShipping: order.buyerShippingKnown ? order.buyerShipping : null,
      buyerShippingNote: order.buyerShippingNote || '',
      fees: fees.feesKnown ? fees.fees : null,
      feesNote: fees.feesNote || '',
      adFees: fees.adsKnown ? fees.ads : null,
      adFeesNote: fees.adsNote || '',
      label: label.known ? label.amount : null,
      labelNote: label.note || '',
      supplies: supplies,
      suppliesEstimated: true,
      net: calc.net,
      netEstimated: calc.estimated && calc.net != null,
      missing: calc.missing,
      lines: order.lines
    };
  });
  var groups = {};
  var complete = 0;
  rows.forEach(function(row){
    if(row.net == null) return;
    complete++;
    splitNet(row.lines, row.net).forEach(function(part){
      var key = part.category || 'not available';
      if(!groups[key]) groups[key] = { category: part.category || '', note: part.category ? '' : (part.categoryNote || 'eBay did not return a category for this item'), net: 0, orderIds: {}, units: 0, unitsKnown: true };
      groups[key].net = moneyRound(groups[key].net + part.net);
      if(part.orderId) groups[key].orderIds[part.orderId] = true;
      if(part.units == null) groups[key].unitsKnown = false;
      else groups[key].units += part.units;
    });
  });
  var byCategory = Object.keys(groups).map(function(key){
    var g = groups[key];
    return { category: g.category, note: g.note, net: g.net, orders: Object.keys(g.orderIds).length, units: g.unitsKnown ? g.units : null };
  });
  byCategory.sort(function(a, b){ return b.net - a.net; });
  var total = complete ? moneyRound(rows.reduce(function(s, row){ return s + (row.net == null ? 0 : row.net); }, 0)) : null;
  return {
    orders: rows.map(function(row){
      var copy = {};
      Object.keys(row).forEach(function(k){ if(k !== 'lines') copy[k] = row[k]; });
      return copy;
    }),
    byCategory: byCategory,
    total: total,
    totalEstimated: total != null,
    completeCount: complete,
    incompleteCount: rows.length - complete,
    coverage: coverageOf(rows),
    suppliesPerOrder: supplies,
    suppliesNote: suppliesNote(supplies)
  };
}
function coverageOf(rows){
  var completeOrders = 0;
  var completeUnits = 0;
  var unitsKnown = true;
  var namedOrders = 0;
  var namedUnits = 0;
  var blankOrders = 0;
  var blankUnits = 0;
  var mixedOrders = 0;
  (rows || []).forEach(function(row){
    if(row.net == null) return;
    completeOrders++;
    var named = 0;
    var blank = 0;
    var namedU = 0;
    var blankU = 0;
    var rowKnown = true;
    (row.lines || []).forEach(function(line){
      var units = lineUnits(line);
      if(units == null){ unitsKnown = false; rowKnown = false; return; }
      if(line.category){ named++; namedU += units; }
      else { blank++; blankU += units; }
    });
    if(rowKnown) completeUnits += namedU + blankU;
    if(named && !blank) namedOrders++;
    else if(!named) blankOrders++;
    else mixedOrders++;
    namedUnits += namedU;
    blankUnits += blankU;
  });
  function phrase(n, word){ return n + ' ' + word + (n === 1 ? '' : 's'); }
  var note = phrase(completeOrders, 'order') + (unitsKnown ? (' and ' + phrase(completeUnits, 'unit')) : '') + ' with a keep-number. '
    + phrase(namedOrders, 'order') + ' (' + namedUnits + ' units) have a category. '
    + phrase(blankOrders, 'order') + ' (' + blankUnits + ' units) do not. '
    + (mixedOrders ? (phrase(mixedOrders, 'order') + ' include both. ') : '')
    + (namedOrders + blankOrders + mixedOrders) + ' orders add up to ' + completeOrders + '. '
    + (unitsKnown ? ((namedUnits + blankUnits) + ' units add up to ' + completeUnits + '.') : 'Some quantities were missing, so the unit total is not complete.');
  return {
    orders: completeOrders,
    units: unitsKnown ? completeUnits : null,
    categorizedOrders: namedOrders,
    categorizedUnits: namedUnits,
    uncategorizedOrders: blankOrders,
    uncategorizedUnits: blankUnits,
    mixedOrders: mixedOrders,
    note: note
  };
}

function adAmount(tx){
  var fromLines = 0;
  var any = false;
  function take(list){
    (list || []).forEach(function(fee){
      if(!isAdFee(fee.feeType)) return;
      any = true;
      fromLines += Math.abs(moneyValue(fee.amount));
    });
  }
  (tx.orderLineItems || []).forEach(function(li){ take(li.marketplaceFees); });
  take(tx.marketplaceFees);
  take(tx.fees);
  if(any) return moneyRound(fromLines);
  if(isAdFee(tx.feeType)) return moneyRound(Math.abs(moneyValue(tx.amount)));
  return null;
}
function promotedSection(orders, transactions, listings, promoted, period){
  var byItem = {};
  (listings || []).forEach(function(row){ if(row.itemId) byItem[row.itemId] = row; });
  var orderByLine = {};
  var orderById = {};
  (orders || []).forEach(function(order){
    orderById[order.orderId] = order;
    order.lines.forEach(function(line){ if(line.lineItemId) orderByLine[line.lineItemId] = line; });
  });
  var total = 0;
  var any = false;
  var groups = {};
  function add(category, note, amount, orderId, units){
    any = true;
    total = moneyRound(total + amount);
    var key = category || 'not available';
    if(!groups[key]) groups[key] = { category: category || '', note: note || '', adFees: 0, orderIds: {}, units: 0, unitsKnown: true };
    groups[key].adFees = moneyRound(groups[key].adFees + amount);
    if(orderId) groups[key].orderIds[orderId] = true;
    if(units == null) groups[key].unitsKnown = false;
    else groups[key].units += units;
  }
  (transactions || []).forEach(function(tx){
    if(!inWindow(tx.transactionDate, period.from, period.to)) return;
    var type = String(tx.transactionType || '');
    if(type !== 'SALE' && type !== 'NON_SALE_CHARGE') return;
    var amount = adAmount(tx);
    if(amount == null) return;
    if(type === 'NON_SALE_CHARGE'){
      var itemRef = ((tx.references || []).filter(function(ref){ return String(ref.referenceType) === 'ITEM_ID'; })[0] || {}).referenceId || '';
      var rec = itemRef && byItem[String(itemRef).replace(/\D/g, '')];
      add(rec && rec.category, rec && rec.category ? '' : 'eBay did not return a category for this ad charge', amount, '', null);
      return;
    }
    var placed = false;
    (tx.orderLineItems || []).forEach(function(li){
      var lineAds = 0;
      var saw = false;
      (li.marketplaceFees || []).forEach(function(fee){
        if(!isAdFee(fee.feeType)) return;
        saw = true;
        lineAds += Math.abs(moneyValue(fee.amount));
      });
      if(!saw) return;
      placed = true;
      var line = orderByLine[String(li.lineItemId || '')];
      add(line && line.category, line && line.category ? '' : 'eBay did not return a category for this ad fee', moneyRound(lineAds), line && line.orderId, line && line.qtyKnown ? line.qty : null);
    });
    if(!placed){
      var order = orderById[orderIdsOf(tx)[0] || ''];
      if(order && !order.mixed && order.category) add(order.category, '', amount, order.orderId, order.qtyKnown ? order.qty : null);
      else add('', 'eBay did not split this ad fee by item', amount, order && order.orderId, order && order.qtyKnown ? order.qty : null);
    }
  });
  var suggestions = (promoted && promoted.suggestions) || [];
  var salesGroups = {};
  var rateGroups = {};
  var attributed = null;
  suggestions.forEach(function(row){
    var sales = Math.abs(parseFloat(row.attributed_sales) || 0);
    var rec = byItem[String(row.itemId || '').replace(/\D/g, '')];
    var cat = rec && rec.category ? rec.category : '';
    if(!salesGroups[cat]) salesGroups[cat] = { category: cat, note: cat ? '' : 'this listing is not in the scanner, so the category is unknown', sales: 0, adFees: 0 };
    salesGroups[cat].sales = moneyRound(salesGroups[cat].sales + sales);
    salesGroups[cat].adFees = moneyRound(salesGroups[cat].adFees + Math.abs(parseFloat(row.ad_fees) || 0));
    var rate = String(row.current_rate == null ? '' : row.current_rate);
    if(!rateGroups[rate]) rateGroups[rate] = { rate: row.current_rate, sales: 0, adFees: 0, count: 0 };
    rateGroups[rate].sales = moneyRound(rateGroups[rate].sales + sales);
    rateGroups[rate].adFees = moneyRound(rateGroups[rate].adFees + Math.abs(parseFloat(row.ad_fees) || 0));
    rateGroups[rate].count += 1;
    attributed = moneyRound((attributed || 0) + sales);
  });
  var reportNote = suggestions.length
    ? ('Attributed sales are from the last promoted report' + (promoted.at ? (' downloaded ' + String(promoted.at).replace('T', ' ').slice(0, 16) + ' UTC') : '') + '. That report is the 7 days before it was requested, which may not be this period. The ad-fee total above is the charges eBay posted in this period. Nothing here changes an ad rate.')
    : 'Attributed sales are not available. The promoted report has not been downloaded. Open Promoted and tap Refresh the report. This page does not change an ad rate.';
  return {
    adFees: any ? total : (transactions ? 0 : null),
    adFeesKnown: !!transactions,
    byCategory: Object.keys(groups).map(function(k){
      var g = groups[k];
      return { category: g.category, note: g.note, adFees: g.adFees, orders: Object.keys(g.orderIds || {}).length, units: g.unitsKnown ? g.units : null };
    }).sort(function(a, b){ return b.adFees - a.adFees; }),
    attributedSales: suggestions.length ? attributed : null,
    attributedByCategory: suggestions.length ? Object.keys(salesGroups).map(function(k){ return salesGroups[k]; }) : [],
    byRate: suggestions.length ? Object.keys(rateGroups).map(function(k){ return rateGroups[k]; }) : [],
    reportAt: (promoted && promoted.at) || '',
    note: reportNote
  };
}

function laborMath(input){
  input = input || {};
  var wage = input.wage > 0 ? input.wage : WAGE;
  var days = input.days || [];
  var hours = input.hours || {};
  var listed = input.listedByDay || {};
  var processed = input.processedByDay || {};
  var rows = days.map(function(date){
    var h = hours[date];
    var known = h != null && isFinite(h);
    var listN = listed[date] || 0;
    var procN = processed[date] || 0;
    var labor = known ? moneyRound(h * wage) : null;
    var perListing = (known && listN > 0) ? moneyRound(labor / listN) : null;
    var perHour = (known && h > 0) ? moneyRound(procN / h * 100) / 100 : null;
    var perListingNote = !known ? 'hours were not entered for this day' : (listN > 0 ? '' : 'nothing was listed this day');
    var perHourNote = !known ? 'hours were not entered for this day' : (h > 0 ? '' : 'hours are 0, so items per hour is not available');
    return {
      date: date,
      hours: known ? h : null,
      hoursNote: known ? '' : 'hours were not entered for this day',
      processed: procN,
      listed: listN,
      target: LIST_TARGET,
      shortBy: listN >= LIST_TARGET ? 0 : (LIST_TARGET - listN),
      labor: labor,
      perListing: perListing,
      perListingNote: perListingNote,
      perHour: perHour,
      perHourNote: perHourNote
    };
  });
  var missing = rows.filter(function(row){ return row.hours == null; }).map(function(row){ return row.date; });
  var entered = rows.filter(function(row){ return row.hours != null; });
  var hourSum = moneyRound(entered.reduce(function(s, row){ return s + row.hours; }, 0));
  var listedSum = rows.reduce(function(s, row){ return s + row.listed; }, 0);
  var processedSum = rows.reduce(function(s, row){ return s + row.processed; }, 0);
  var complete = missing.length === 0;
  var labor = complete ? moneyRound(hourSum * wage) : null;
  return {
    wage: wage,
    target: LIST_TARGET,
    days: rows,
    hoursEntered: hourSum,
    hoursComplete: complete,
    missingDays: missing,
    labor: labor,
    laborNote: complete ? '' : 'Period labor is not available until every day in the window has hours. Enter 0 for a day off. Entered days add up to $' + moneyText(hourSum * wage) + '.',
    enteredLabor: moneyRound(hourSum * wage),
    listed: listedSum,
    processed: processedSum,
    perListing: (complete && listedSum > 0) ? moneyRound(labor / listedSum) : null,
    perListingNote: !complete ? 'hours are missing for at least one day' : (listedSum > 0 ? '' : 'nothing was listed in this period'),
    perHour: (complete && hourSum > 0) ? Math.round(processedSum / hourSum * 100) / 100 : null,
    perHourNote: !complete ? 'hours are missing for at least one day' : (hourSum > 0 ? '' : 'hours add up to 0, so items per hour is not available')
  };
}

function reeseSection(listings, hours, period){
  var tagged = (listings || []).filter(function(row){ return row.who; });
  var reeseTagged = tagged.filter(function(row){ return /reese/i.test(row.who); });
  var use = reeseTagged.length ? reeseTagged : (listings || []);
  var whoKnown = reeseTagged.length > 0;
  var days = eachYmd(pacificYmd(period.from), pacificYmd(period.to));
  var listedByDay = {};
  var processedByDay = {};
  days.forEach(function(day){ listedByDay[day] = 0; processedByDay[day] = 0; });
  var soldCount = 0;
  var soldValue = 0;
  var soldKnown = true;
  use.forEach(function(row){
    var pDay = pacificYmd(row.processedAt);
    var lDay = pacificYmd(row.listedAt);
    if(pDay && processedByDay[pDay] != null && inWindow(row.processedAt, period.from, period.to)) processedByDay[pDay]++;
    if(lDay && listedByDay[lDay] != null && inWindow(row.listedAt, period.from, period.to)){
      listedByDay[lDay]++;
      if(row.soldPrice != null){
        soldCount++;
        soldValue = moneyRound(soldValue + row.soldPrice);
      }
    }
  });
  var labor = laborMath({ days: days, hours: hours || {}, listedByDay: listedByDay, processedByDay: processedByDay, wage: WAGE });
  return {
    wage: WAGE,
    target: LIST_TARGET,
    whoKnown: whoKnown,
    whoNote: whoKnown ? 'Counts use items tagged Reese.' : WHO_NOTE,
    scope: whoKnown ? 'reese' : 'everyone',
    processed: labor.processed,
    listed: labor.listed,
    soldCount: soldCount,
    soldValue: soldKnown ? soldValue : null,
    soldNote: 'Sold dollars are the saved sale price on items listed in this period. Items with no saved sale are counted as not sold yet.',
    days: labor.days,
    hoursComplete: labor.hoursComplete,
    missingDays: labor.missingDays,
    labor: labor.labor,
    laborNote: labor.laborNote,
    enteredLabor: labor.enteredLabor,
    perListing: labor.perListing,
    perListingNote: labor.perListingNote,
    perHour: labor.perHour,
    perHourNote: labor.perHourNote
  };
}

function agingBuckets(items, now){
  var over60 = { count: 0, value: 0, valueComplete: true, missingPrice: 0, zeroQty: 0 };
  var over90 = { count: 0, value: 0, valueComplete: true, missingPrice: 0, zeroQty: 0 };
  var unknownAge = 0;
  (items || []).forEach(function(item){
    var days = wholeDays(item.startTime, new Date(now || Date.now()).toISOString());
    if(days == null){ unknownAge++; return; }
    var priceKnown = item.price != null && item.price !== '' && isFinite(parseFloat(item.price));
    var qty = parseInt(item.quantity, 10);
    var qtyKnown = isFinite(qty);
    var value = (priceKnown && qtyKnown) ? moneyRound(parseFloat(item.price) * qty) : null;
    function add(bucket){
      bucket.count++;
      if(!qtyKnown || qty === 0) bucket.zeroQty++;
      if(value == null){ bucket.valueComplete = false; bucket.missingPrice++; }
      else bucket.value = moneyRound(bucket.value + value);
    }
    if(days > 60) add(over60);
    if(days > 90) add(over90);
  });
  return {
    over60: over60,
    over90: over90,
    unknownAge: unknownAge,
    note: 'Older than 90 days is also included in older than 60 days. Value is the current price times the quantity still available. The same age rules as Stale stock are used.'
  };
}

function sameDay(a, b){
  if(!a || !b) return false;
  if(a === b) return true;
  var ta = Date.parse(a);
  var tb = Date.parse(b);
  if(isNaN(ta) || isNaN(tb)) return false;
  return Math.abs(ta - tb) < 2 * 60 * 60 * 1000 || pacificYmd(a) === pacificYmd(b);
}
function startForLine(line){
  if(line && line.ebayStart) return { at: line.ebayStart, source: 'ebay', note: '' };
  if(line && line.orderStart) return { at: line.orderStart, source: 'order', note: '' };
  var processed = (line && line.processedAt) || (line && line.listing && line.listing.processedAt) || '';
  if(line && line.listedAt && processed && sameDay(line.listedAt, processed)){
    return { at: line.listedAt, source: 'processing', note: 'the scanner date is when the item was processed, not when the eBay listing started' };
  }
  if(line && line.listedAt) return { at: line.listedAt, source: 'scanner', note: '' };
  return { at: '', source: 'missing', note: 'eBay did not return a listing start date for this item' };
}
function timeToSell(orders){
  var groups = {};
  var totalOrders = (orders || []).length;
  var withOrders = 0;
  var withUnits = 0;
  var missOrders = 0;
  var missUnits = 0;
  var partialOrders = 0;
  var unitsKnown = true;
  (orders || []).forEach(function(order){
    var datedLines = 0;
    var missingLines = 0;
    var datedUnits = 0;
    var missingUnits = 0;
    (order.lines || []).forEach(function(line){
      var units = lineUnits(line);
      if(units == null) unitsKnown = false;
      var u = units == null ? 0 : units;
      var start = startForLine(line);
      var days = start.at ? wholeDays(start.at, order.soldAt) : null;
      var use = !!(start.at && days != null && days >= 0 && !(days === 0 && start.source === 'processing'));
      if(!use){
        missingLines++;
        missingUnits += u;
        return;
      }
      datedLines++;
      datedUnits += u;
      var key = line.category || 'not available';
      if(!groups[key]) groups[key] = { category: line.category || '', note: line.category ? '' : (line.categoryNote || 'eBay did not return a category for this item'), orderIds: {}, units: 0, days: 0, listings: 0 };
      groups[key].orderIds[order.orderId] = true;
      groups[key].units += u;
      groups[key].days += days;
      groups[key].listings++;
    });
    if(!order.lines || !order.lines.length){
      missingLines++;
    }
    if(datedLines && !missingLines) withOrders++;
    else if(!datedLines) missOrders++;
    else partialOrders++;
    withUnits += datedUnits;
    missUnits += missingUnits;
  });
  var byCategory = Object.keys(groups).map(function(key){
    var g = groups[key];
    return {
      category: g.category,
      note: g.note,
      orders: Object.keys(g.orderIds).length,
      units: g.units,
      count: g.listings,
      averageDays: g.listings ? Math.round(g.days / g.listings * 10) / 10 : null
    };
  }).sort(function(a, b){ return b.averageDays - a.averageDays; });
  var totalUnits = withUnits + missUnits;
  function phrase(n, word){ return n + ' ' + word + (n === 1 ? '' : 's'); }
  var missingNote = phrase(totalOrders, 'order') + (unitsKnown ? (' and ' + phrase(totalUnits, 'unit')) : '') + '. '
    + phrase(withOrders, 'order') + ' (' + withUnits + ' units) have an eBay listing start, or a scanner date that is not a same-day processing date. '
    + phrase(missOrders, 'order') + ' (' + missUnits + ' units) do not. '
    + (partialOrders ? (phrase(partialOrders, 'order') + ' are only partly dated. ') : '')
    + (withOrders + missOrders + partialOrders) + ' orders add up to ' + totalOrders + '. '
    + (unitsKnown ? ((withUnits + missUnits) + ' units add up to ' + totalUnits + '.') : 'Some quantities were missing, so the unit total is not complete.');
  return {
    byCategory: byCategory,
    counted: withOrders,
    missingListingDate: missOrders,
    totalOrders: totalOrders,
    totalUnits: unitsKnown ? totalUnits : null,
    withDate: { orders: withOrders, units: withUnits },
    missingDate: { orders: missOrders, units: missUnits },
    partial: { orders: partialOrders },
    missingNote: missingNote
  };
}

function plainReason(code){
  var key = String(code || '').toUpperCase();
  if(REASON_PLAIN[key]) return REASON_PLAIN[key];
  if(!key) return 'Reason not included';
  return key.toLowerCase().replace(/_/g, ' ');
}
function isSnad(reason, reasonType){
  var type = String(reasonType || '').toUpperCase();
  if(type === 'SNAD' || type === 'NOT_AS_DESCRIBED') return true;
  return !!SNAD_REASONS[String(reason || '').toUpperCase()];
}
function returnMembers(payload){
  if(!payload) return [];
  if(Array.isArray(payload)) return payload;
  if(Array.isArray(payload.members)) return payload.members;
  if(Array.isArray(payload.returns)) return payload.returns;
  return [];
}
function returnsSection(payload, listings, period, status){
  status = status || {};
  if(status.ok === false){
    return {
      available: false,
      note: status.error || 'Return reasons are not available.',
      count: null,
      notAsDescribed: null,
      byReason: [],
      byCategory: [],
      refundDollars: status.refundDollars == null ? null : status.refundDollars,
      refundNote: 'Refund dollars are money eBay moved back in this period. They are not the same as a return request, and they do not include the buyer\'s reason.'
    };
  }
  var byItem = {};
  (listings || []).forEach(function(row){ if(row.itemId) byItem[row.itemId] = row; });
  var reasons = {};
  var cats = {};
  var count = 0;
  var nad = 0;
  returnMembers(payload).forEach(function(member){
    var info = member.creationInfo || {};
    var when = (info.creationDate && (info.creationDate.value || info.creationDate)) || member.creationDate || '';
    if(typeof when === 'object') when = when.value || '';
    if(period && when && !inWindow(when, period.from, period.to)) return;
    count++;
    var reason = String(info.reason || '');
    var snad = isSnad(reason, info.reasonType);
    if(snad) nad++;
    var plain = plainReason(reason);
    if(!reasons[reason || plain]) reasons[reason || plain] = { reason: reason, plain: plain, count: 0, notAsDescribed: 0 };
    reasons[reason || plain].count++;
    if(snad) reasons[reason || plain].notAsDescribed++;
    var item = info.item || {};
    var itemId = String(item.itemId || '').replace(/\D/g, '');
    var rec = itemId && byItem[itemId];
    var cat = rec && rec.category ? rec.category : '';
    var units = item.returnQuantity != null && item.returnQuantity !== '' && isFinite(parseInt(item.returnQuantity, 10)) ? parseInt(item.returnQuantity, 10) : null;
    var key = cat || 'not available';
    if(!cats[key]) cats[key] = { category: cat, note: cat ? '' : 'eBay did not return a category for this return', count: 0, units: 0, unitsKnown: true, notAsDescribed: 0 };
    cats[key].count++;
    if(units == null) cats[key].unitsKnown = false;
    else cats[key].units += units;
    if(snad) cats[key].notAsDescribed++;
  });
  return {
    available: true,
    note: '',
    count: count,
    notAsDescribed: nad,
    byReason: Object.keys(reasons).map(function(k){ return reasons[k]; }).sort(function(a, b){ return b.count - a.count; }),
    byCategory: Object.keys(cats).map(function(k){
      var row = cats[k];
      return { category: row.category, note: row.note, count: row.count, orders: row.count, units: row.unitsKnown ? row.units : null, notAsDescribed: row.notAsDescribed };
    }).sort(function(a, b){ return b.count - a.count; }),
    refundDollars: status.refundDollars == null ? null : status.refundDollars,
    refundNote: 'Refund dollars are money eBay moved back in this period. They are not the same as a return request, and they do not include the buyer\'s reason.'
  };
}
function refundDollars(transactions, period){
  var sum = 0;
  var any = false;
  (transactions || []).forEach(function(tx){
    if(String(tx.transactionType || '') !== 'REFUND') return;
    if(!inWindow(tx.transactionDate, period.from, period.to)) return;
    any = true;
    sum += Math.abs(moneyValue(tx.amount));
  });
  return any || transactions ? moneyRound(sum) : null;
}

function ebayFailText(status, body){
  var msg = '';
  if(body && body.errors && body.errors[0]) msg = body.errors[0].message || body.errors[0].longMessage || '';
  if(!msg && body && typeof body.error === 'string') msg = body.error;
  msg = String(msg || '').replace(/\s+/g, ' ').slice(0, 160);
  if(status === 401) return 'eBay did not accept the login (HTTP 401). Reconnect eBay from the listings page.';
  if(status === 403) return 'eBay refused this read (HTTP 403). The connected login may be missing permission. No new permission was requested.';
  return 'eBay returned HTTP ' + (status || '?') + (msg ? (': ' + msg) : '');
}

function saleTransaction(orderId, transactions){
  var found = null;
  (transactions || []).forEach(function(tx){
    if(String(tx.transactionType || '') !== 'SALE') return;
    if(orderIdsOf(tx).indexOf(String(orderId || '')) < 0) return;
    found = tx;
  });
  return found;
}
function mergeItemFacts(listings, facts){
  var out = (listings || []).map(function(row){
    var copy = {};
    Object.keys(row || {}).forEach(function(key){ copy[key] = row[key]; });
    return copy;
  });
  var byItem = {};
  out.forEach(function(row){ if(row.itemId) byItem[row.itemId] = row; });
  (facts || []).forEach(function(fact){
    var id = String(fact && fact.itemId || '').replace(/\D/g, '');
    if(!id) return;
    var row = byItem[id];
    if(!row){
      row = { itemId: id, sku: '', category: '', listedAt: '', processedAt: '', ebayStart: '', categorySource: '' };
      byItem[id] = row;
      out.push(row);
    }
    if(!row.category && fact.category){
      row.category = decodeXmlEntities(fact.category);
      row.categorySource = 'ebay';
    }
    if(fact.startTime && !row.ebayStart) row.ebayStart = fact.startTime;
    if(fact.categoryId && !row.categoryId) row.categoryId = String(fact.categoryId);
    if(!row.category && fact.error) row.categoryNote = fact.error;
  });
  return out;
}
function xmlTag(xml, name){
  var m = String(xml || '').match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
}
function itemFactRequest(itemId){
  var id = String(itemId || '').replace(/\D/g, '');
  return '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
    + id + '</ItemID><IncludeItemSpecifics>false</IncludeItemSpecifics>'
    + '<OutputSelector>Item.ItemID</OutputSelector>'
    + '<OutputSelector>Item.ListingDetails.StartTime</OutputSelector>'
    + '<OutputSelector>Item.PrimaryCategory.CategoryID</OutputSelector>'
    + '<OutputSelector>Item.PrimaryCategory.CategoryName</OutputSelector></GetItemRequest>';
}
function parseItemFacts(xml){
  var text = String(xml || '');
  var ack = xmlTag(text, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    return { ok: false, error: decodeXmlEntities(xmlTag(text, 'ShortMessage') || xmlTag(text, 'LongMessage') || 'eBay did not return this item') };
  }
  var primary = xmlTag(text, 'PrimaryCategory');
  var category = decodeXmlEntities(xmlTag(primary, 'CategoryName'));
  var categoryId = xmlTag(primary, 'CategoryID');
  var details = xmlTag(text, 'ListingDetails');
  var startTime = xmlTag(details, 'StartTime') || xmlTag(text, 'StartTime');
  if(!category && !startTime) return { ok: false, error: 'eBay did not include a category or a listing start date' };
  return { ok: true, category: category, categoryId: categoryId, startTime: startTime };
}
function itemIdsToRead(orders, listings, returnsPayload, promoted, knownFacts){
  var need = {};
  function consider(id){
    id = String(id || '').replace(/\D/g, '');
    if(id) need[id] = true;
  }
  (orders || []).forEach(function(order){
    (order.lineItems || order.lines || []).forEach(function(li){ consider(li.legacyItemId || li.itemId); });
  });
  returnMembers(returnsPayload).forEach(function(member){
    var item = (member.creationInfo && member.creationInfo.item) || {};
    consider(item.itemId);
  });
  ((promoted && promoted.suggestions) || []).forEach(function(row){ consider(row.itemId); });
  var known = {};
  (knownFacts || []).forEach(function(fact){
    if(fact && fact.itemId && fact.category && fact.startTime) known[String(fact.itemId).replace(/\D/g, '')] = true;
  });
  (listings || []).forEach(function(row){
    if(row.itemId && row.category && row.ebayStart) known[row.itemId] = true;
  });
  return Object.keys(need).filter(function(id){ return !known[id]; });
}
function pullItemFacts(client, ids, opts, cb){
  if(typeof opts === 'function'){ cb = opts; opts = {}; }
  opts = opts || {};
  var pause = opts.pauseMs != null ? opts.pauseMs : 80;
  var max = opts.max || 200;
  var list = (ids || []).slice(0, max);
  var facts = [];
  var i = 0;
  function next(){
    if(i >= list.length){
      cb(null, { facts: facts, truncated: (ids || []).length > max, read: facts.length });
      return;
    }
    var id = list[i++];
    client.trading('GetItem', itemFactRequest(id), function(err, status, xml){
      var parsed = (!err && xml) ? parseItemFacts(xml) : { ok: false, error: (err && err.message) || 'eBay did not return this item' };
      if(parsed.ok) facts.push({ itemId: id, category: parsed.category, categoryId: parsed.categoryId, startTime: parsed.startTime, source: 'ebay' });
      else facts.push({ itemId: id, category: '', categoryId: '', startTime: '', error: parsed.error || 'eBay did not return this item', source: 'ebay' });
      if(pause && i < list.length) setTimeout(next, pause);
      else next();
    });
  }
  if(!list.length){ cb(null, { facts: [], truncated: false, read: 0 }); return; }
  next();
}
function buildProfitReport(input){
  input = input || {};
  var now = input.now || Date.now();
  var period = input.period || profitPeriod(input.query || {}, now);
  var supplies = suppliesAmount(input.suppliesPerOrder);
  var activeStarts = (input.activeItems || []).map(function(item){
    return { itemId: String(item && item.itemId || '').replace(/\D/g, ''), startTime: item && item.startTime || '' };
  }).filter(function(row){ return row.itemId && row.startTime; });
  var listings = mergeItemFacts(input.listings || [], (input.itemFacts || []).concat(activeStarts));
  var transactions = (input.pulled && input.pulled.transactions && input.pulled.transactions.rows) || input.transactions || null;
  var rawOrders = (input.pulled && input.pulled.orders && input.pulled.orders.rows) || input.orders || null;
  var orders = [];
  if(Array.isArray(rawOrders)){
    orders = rawOrders.map(function(order){
      if(order && order.lines && order.orderId && order.buyerShippingKnown != null) return order;
      return normalizeOrder(order, saleTransaction(order && order.orderId, Array.isArray(transactions) ? transactions : []));
    }).filter(function(order){
      return order.orderId && (!order.soldAt || inWindow(order.soldAt, period.from, period.to));
    });
    attachListings(orders, listings);
  }
  var tx = Array.isArray(transactions) ? transactions : [];
  var orderFailed = input.ebayError || (input.pulled && input.pulled.orders && input.pulled.orders.failed);
  var txFailed = input.ebayError || (input.pulled && input.pulled.transactions && input.pulled.transactions.failed);
  var shipping = orderFailed
    ? { orders: [], multi: [], totalGain: null, totalNote: '', knownCount: 0, unknownCount: 0, unmatchedLabels: [], unmatchedCount: 0, noOrderId: null, unavailable: input.ebayError || ebayFailText(input.pulled.orders.status, input.pulled.orders.body) }
    : shippingSection(orders, txFailed ? [] : tx, period);
  if(!orderFailed && txFailed){
    var labelWhy = ebayFailText(input.pulled.transactions.status, input.pulled.transactions.body);
    shipping.orders.forEach(function(row){
      row.labelCost = null;
      row.labelNote = labelWhy;
      row.gain = null;
      row.outcome = 'not available';
    });
    shipping.totalGain = null;
    shipping.knownCount = 0;
    shipping.unknownCount = shipping.orders.length;
    shipping.totalNote = 'Label costs are not available. ' + labelWhy;
    shipping.unmatchedLabels = [];
    shipping.unmatchedCount = 0;
    shipping.noOrderId = null;
    shipping.multi = shipping.orders.filter(function(row){ return row.multi === true; });
  }
  var net = orderFailed
    ? { orders: [], byCategory: [], total: null, totalEstimated: false, completeCount: 0, incompleteCount: 0, suppliesPerOrder: supplies, suppliesNote: suppliesNote(supplies), unavailable: input.ebayError || 'Orders could not be read.' }
    : netSection(orders, txFailed ? [] : tx, supplies);
  if(!orderFailed && txFailed) net.unavailable = ebayFailText(input.pulled.transactions.status, input.pulled.transactions.body);
  var promoted = promotedSection(orderFailed ? [] : orders, txFailed ? null : tx, listings, input.promoted || {}, period);
  if(txFailed){
    promoted.adFees = null;
    promoted.adFeesKnown = false;
    promoted.byCategory = [];
    promoted.note = (input.ebayError || ebayFailText(input.pulled.transactions.status, input.pulled.transactions.body)) + ' ' + promoted.note;
  }
  var hours = input.hours || {};
  var reese = reeseSection(listings, hours, period);
  var active = input.activeItems || [];
  var aging = agingBuckets(active, now);
  aging.fresh = !!input.activeFresh;
  aging.sourceNote = input.activeFresh
    ? 'Active stock was read from eBay just now. Same list Stale stock uses.'
    : ('Active stock is the last saved list' + (input.activeAt ? (' from ' + String(input.activeAt).replace('T', ' ').slice(0, 16) + ' UTC') : '') + (input.activeError ? ('. A fresh read failed: ' + input.activeError) : '. Open Stale stock and refresh if this looks old.'));
  var speed = orderFailed
    ? { byCategory: [], counted: 0, missingListingDate: 0, missingNote: '', unavailable: input.ebayError || 'Orders could not be read, so days to sell is not available.' }
    : timeToSell(orders);
  var returnsStatus = { ok: true, refundDollars: txFailed ? null : refundDollars(tx, period) };
  if(input.ebayError && !input.returns){
    returnsStatus = { ok: false, error: input.ebayError, refundDollars: null };
  } else if(input.pulled && input.pulled.returns && input.pulled.returns.ok === false){
    returnsStatus.ok = false;
    returnsStatus.error = input.pulled.returns.error || 'Return reasons are not available.';
  } else if(input.returnsError){
    returnsStatus.ok = false;
    returnsStatus.error = input.returnsError;
  }
  var returnsPayload = (input.pulled && input.pulled.returns && input.pulled.returns.members) || input.returns || input.returnsPayload || [];
  var returns = returnsSection(returnsStatus.ok ? returnsPayload : null, listings, period, returnsStatus);
  var gaps = [];
  if(input.itemFactNote) gaps.push(input.itemFactNote);
  if(input.ebayError) gaps.push(input.ebayError);
  if(shipping.unavailable) gaps.push('Shipping: ' + shipping.unavailable);
  if(shipping.unknownCount) gaps.push(shipping.unknownCount + ' order' + (shipping.unknownCount === 1 ? '' : 's') + ' are missing buyer shipping or the label cost.');
  if(input.pulled && input.pulled.orders && input.pulled.orders.truncated) gaps.push('eBay had more orders than this report read. Order totals may be short.');
  if(input.pulled && input.pulled.transactions && input.pulled.transactions.truncated) gaps.push('eBay had more money transactions than this report read. Fee and label totals may be short.');
  if(net.incompleteCount) gaps.push(net.incompleteCount + ' order' + (net.incompleteCount === 1 ? '' : 's') + ' are left out of What you keep because a number was missing.');
  if(!promoted.adFeesKnown) gaps.push('Ad fees for this period are not available.');
  if(promoted.attributedSales == null) gaps.push('Sales attributed to ads are not available until the promoted report is downloaded.');
  if(!reese.whoKnown) gaps.push(WHO_NOTE);
  if(!reese.hoursComplete) gaps.push('Reese hours are missing for ' + reese.missingDays.length + ' day' + (reese.missingDays.length === 1 ? '' : 's') + ' in this period.');
  if(speed.missingListingDate) gaps.push(speed.missingNote);
  if(aging.unknownAge) gaps.push(aging.unknownAge + ' active listing' + (aging.unknownAge === 1 ? '' : 's') + ' had no start date, so they are not in the 60 or 90 day counts.');
  if(!returns.available) gaps.push('Returns: ' + returns.note);
  return {
    readOnly: true,
    wrote: false,
    account: ACCOUNT,
    period: period,
    supplies: { perOrder: supplies, estimated: true, source: 'setting', note: net.suppliesNote },
    shipping: shipping,
    net: net,
    promoted: promoted,
    reese: reese,
    aging: aging,
    timeToSell: speed,
    returns: returns,
    gaps: gaps
  };
}

function ebayHostPath(href, fallbackHost){
  if(!href) return null;
  if(String(href).charAt(0) === '/') return { host: fallbackHost, path: String(href) };
  try {
    var u = new URL(href);
    var host = u.hostname.toLowerCase();
    if(host !== 'ebay.com' && host.slice(-9) !== '.ebay.com') return null;
    return { host: u.hostname, path: u.pathname + u.search };
  } catch(e){
    return null;
  }
}
function pullGetPages(client, start, cb){
  var rows = [];
  var pages = 0;
  var maxPages = start.maxPages || 8;
  function step(host, path){
    if(pages >= maxPages){
      cb(null, { rows: rows, truncated: true, status: 200, failed: false });
      return;
    }
    pages++;
    client.rest({ host: host, method: 'GET', path: path, auth: start.auth, headers: start.headers }, function(err, status, body){
      if(err){ cb(err); return; }
      if(status && status >= 400){
        cb(null, { rows: rows, status: status, body: body, failed: !rows.length, truncated: false });
        return;
      }
      if(typeof body === 'string'){
        cb(null, { rows: rows, status: status || 200, body: body, failed: !rows.length, truncated: false });
        return;
      }
      var chunk = body && body[start.listKey];
      if(Array.isArray(chunk)) rows = rows.concat(chunk);
      if(body && body.next){
        var parsed = ebayHostPath(body.next, host);
        if(!parsed){
          cb(null, { rows: rows, truncated: true, status: status || 200, failed: false, note: 'eBay sent a next page this report would not follow.' });
          return;
        }
        step(parsed.host, parsed.path);
        return;
      }
      cb(null, { rows: rows, truncated: false, status: status || 200, failed: false });
    });
  }
  step(start.host, start.path);
}
function pullReturns(client, period, cb){
  var members = [];
  var offset = 0;
  var limit = 200;
  var pages = 0;
  function step(){
    if(pages >= 5){ cb(null, { ok: true, members: members, truncated: true }); return; }
    pages++;
    var path = '/post-order/v2/return/search?limit=' + limit + '&offset=' + offset
      + '&creation_date_range_from=' + encodeURIComponent(period.from)
      + '&creation_date_range_to=' + encodeURIComponent(period.to);
    client.rest({
      host: 'api.ebay.com',
      method: 'GET',
      path: path,
      auth: 'IAF',
      headers: { 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' }
    }, function(err, status, body){
      if(err){ cb(null, { ok: false, members: [], error: 'The returns search did not answer (' + (err.message || 'network') + ').' }); return; }
      if(status >= 400){ cb(null, { ok: false, members: [], status: status, error: ebayFailText(status, body) }); return; }
      var chunk = returnMembers(body);
      members = members.concat(chunk);
      var total = body && body.paginationOutput && body.paginationOutput.totalEntries;
      if((total != null && members.length < total && chunk.length) || chunk.length === limit){
        offset += chunk.length || limit;
        step();
        return;
      }
      cb(null, { ok: true, members: members, status: status || 200, truncated: false });
    });
  }
  step();
}
function pullSources(client, period, opts, cb){
  if(typeof opts === 'function'){ cb = opts; opts = {}; }
  opts = opts || {};
  var financesHost = opts.financesHost || 'apiz.ebay.com';
  var from = new Date(Date.parse(period.from) - 2 * 86400000).toISOString();
  var toMs = Date.parse(period.to) + 14 * 86400000;
  var cap = Date.now() + 3600000;
  if(toMs > cap) toMs = cap;
  var to = new Date(toMs).toISOString();
  var orderPath = '/sell/fulfillment/v1/order?limit=200&filter=' + encodeURIComponent('creationdate:[' + period.from + '..' + period.to + ']');
  var txPath = '/sell/finances/v1/transaction?limit=200&filter=' + encodeURIComponent('transactionDate:[' + from + '..' + to + ']');
  pullGetPages(client, { host: 'api.ebay.com', path: orderPath, listKey: 'orders' }, function(e1, orders){
    if(e1){ cb(e1); return; }
    pullGetPages(client, { host: financesHost, path: txPath, listKey: 'transactions' }, function(e2, txs){
      if(e2){ cb(e2); return; }
      pullReturns(client, period, function(retErr, returns){
        cb(null, {
          orders: orders,
          transactions: txs,
          returns: returns || { ok: false, members: [], error: retErr && retErr.message }
        });
      });
    });
  });
}

function moneyLine(label, amount, known, note, estimated){
  var value;
  if(!known || amount == null) value = 'not available' + (note ? (' — ' + note) : '');
  else value = '$' + moneyText(amount) + (estimated ? ' (estimated)' : '');
  return '<div class="pc-row"><span>' + htmlEscape(label) + '</span><span>' + htmlEscape(value) + '</span></div>';
}
function outcomeText(row){
  if(row.gain == null){
    var why = [];
    if(row.buyerPaid == null) why.push(row.buyerPaidNote || 'what the buyer paid for shipping');
    if(row.labelCost == null) why.push(row.labelNote || 'the label cost');
    return 'not available — ' + why.join('; ');
  }
  if(row.gain > 0) return 'You kept $' + moneyText(row.gain);
  if(row.gain < 0) return 'You lost $' + moneyText(Math.abs(row.gain));
  return 'Even ($0.00)';
}
function orderCard(row, extra){
  var banner = row.multi === true ? '<div class="pc-flag">Multi-quantity' + (row.qty != null ? (' · ' + row.qty + ' items') : '') + '</div>' : '';
  return '<div class="pc-card">' + banner
    + '<strong>' + htmlEscape(row.title || row.orderId || 'Order') + '</strong>'
    + '<div style="color:#555;font-size:13px;">' + htmlEscape(row.orderId || '') + (row.qty != null && row.multi !== true ? (' · qty ' + row.qty) : '') + '</div>'
    + extra + '</div>';
}
function pageHtml(report, role){
  report = report || buildProfitReport({});
  var period = report.period || profitPeriod({}, Date.now());
  var css = '<style>'
    + '.pc-card{background:#fff;border-radius:10px;padding:12px 14px;margin:0 0 10px;}'
    + '.pc-num{font-size:28px;font-weight:bold;line-height:1.2;margin:4px 0 8px;}'
    + '.pc-row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #eee;font-size:16px;}'
    + '.pc-flag{display:inline-block;background:#fff3e0;color:#e65100;font-weight:bold;border-radius:6px;padding:2px 8px;margin-bottom:6px;}'
    + '.pc-links a{display:inline-block;margin:0 8px 8px 0;padding:10px 12px;background:#1565c0;color:#fff;border-radius:8px;text-decoration:none;font-weight:bold;}'
    + '.pc-links a.on{background:#0d47a1;}'
    + 'h2{margin:22px 0 8px;font-size:22px;}'
    + 'input,button{font-size:16px;padding:10px;}'
    + '</style>';
  function on(href, text, active){
    return '<a class="' + (active ? 'on' : '') + '" href="' + href + '">' + text + '</a>';
  }
  var picker = '<div class="pc-links">'
    + on('/profit-checks', 'Last 7 days', period.days === 7 && !period.month)
    + on('/profit-checks?days=30', 'Last 30 days', period.days === 30)
    + on('/profit-checks?month=prev', 'Last calendar month', period.month === 'prev')
    + '</div>';
  var gaps = (report.gaps || []).slice(0, 8).map(function(line){
    return '<li>' + htmlEscape(line) + '</li>';
  }).join('');
  var ship = report.shipping || { orders: [] };
  var shipTotal = ship.unavailable
    ? 'not available — ' + ship.unavailable
    : (ship.totalGain == null ? 'not available' : ((ship.totalGain < 0 ? 'Lost $' : 'Kept $') + moneyText(Math.abs(ship.totalGain))));
  var shipCards = (ship.orders || []).map(function(row){
    return orderCard(row,
      moneyLine('Buyer paid for shipping', row.buyerPaid, row.buyerPaid != null, row.buyerPaidNote, false)
      + moneyLine('Label cost', row.labelCost, row.labelCost != null, row.labelNote, false)
      + '<div class="pc-row"><span>Gain or loss</span><span>' + htmlEscape(outcomeText(row)) + '</span></div>');
  }).join('');
  var multiN = (ship.multi || []).length;
  var net = report.net || { orders: [], byCategory: [] };
  var netTotal = net.unavailable
    ? 'not available — ' + net.unavailable
    : (net.total == null ? 'not available' : ('$' + moneyText(net.total) + ' (estimated supplies)'));
  function countBits(row){
    var bits = '';
    if(row.orders != null) bits += ' · ' + row.orders + ' order' + (row.orders === 1 ? '' : 's');
    if(row.units != null) bits += ' · ' + row.units + ' unit' + (row.units === 1 ? '' : 's');
    return bits;
  }
  var catRows = (net.byCategory || []).map(function(row){
    var name = row.category || 'not available';
    var why = !row.category && row.note ? (' — ' + row.note) : '';
    return '<div class="pc-row"><span>' + htmlEscape(name + why + countBits(row)) + '</span><span>$' + moneyText(row.net) + ' (estimated supplies)</span></div>';
  }).join('');
  var netCards = (net.orders || []).filter(function(row){ return row.net == null; }).slice(0, 12).map(function(row){
    return orderCard(row, '<div class="pc-row"><span>What you keep</span><span>not available — missing ' + htmlEscape((row.missing || []).join(', ')) + '</span></div>');
  }).join('');
  var promo = report.promoted || {};
  var promoCats = (promo.byCategory || []).map(function(row){
    var name = row.category || 'not available';
    var why = !row.category && row.note ? (' — ' + row.note) : '';
    return '<div class="pc-row"><span>' + htmlEscape(name + why + countBits(row)) + '</span><span>$' + moneyText(row.adFees) + '</span></div>';
  }).join('');
  var promoSales = (promo.attributedByCategory || []).map(function(row){
    var name = row.category || 'not available';
    var why = !row.category && row.note ? (' — ' + row.note) : '';
    return '<div class="pc-row"><span>' + htmlEscape(name + why) + '</span><span>sales $' + moneyText(row.sales) + ' · report fees $' + moneyText(row.adFees) + '</span></div>';
  }).join('');
  var rates = (promo.byRate || []).map(function(row){
    var rate = (row.rate == null || row.rate === '') ? 'rate not on the report' : (row.rate + '%');
    return '<div class="pc-row"><span>' + htmlEscape(rate) + '</span><span>' + row.count + ' listings · sales $' + moneyText(row.sales) + '</span></div>';
  }).join('');
  var reese = report.reese || { days: [] };
  var dayRows = (reese.days || []).map(function(day){
    var listed = day.listed + ' listed, target ' + day.target + (day.shortBy ? (' (short ' + day.shortBy + ')') : ' (met)');
    var hours = day.hours == null ? 'hours not available — not entered' : (day.hours + ' h');
    var per = day.perListing == null ? ('labor per listing not available — ' + (day.perListingNote || '')) : ('$' + moneyText(day.perListing) + ' labor per listing');
    return '<div class="pc-card"><strong>' + htmlEscape(day.date) + '</strong>'
      + '<div class="pc-row"><span>Listed</span><span>' + htmlEscape(listed) + '</span></div>'
      + '<div class="pc-row"><span>Processed</span><span>' + day.processed + '</span></div>'
      + '<div class="pc-row"><span>Hours</span><span>' + htmlEscape(hours) + '</span></div>'
      + '<div class="pc-row"><span>Labor</span><span>' + htmlEscape(per) + '</span></div></div>';
  }).join('');
  var hoursForm = '<form id="hoursForm" class="pc-card">'
    + '<strong>Enter Reese\'s hours</strong>'
    + '<p>Kendall\'s daily log is not in the app. $' + WAGE + ' an hour. This saves hours only. It does not change a listing.</p>'
    + '<p><label>Day<br><input name="date" type="date" required></label></p>'
    + '<p><label>Hours<br><input name="hours" inputmode="decimal" required></label></p>'
    + '<p><label>Kendall\'s PIN<br><input name="pin" type="password" inputmode="numeric" required></label></p>'
    + '<p><button type="submit">Save hours</button> <span id="hoursMsg"></span></p></form>'
    + '<script>document.getElementById("hoursForm").onsubmit=function(ev){ev.preventDefault();var f=ev.target;fetch("/api/reese-hours",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({date:f.date.value,hours:f.hours.value,pin:f.pin.value})}).then(function(r){return r.json();}).then(function(d){var m=document.getElementById("hoursMsg");m.textContent=d.success?"Saved.":(d.error||"Could not save");if(d.success)setTimeout(function(){location.reload();},600);}).catch(function(){document.getElementById("hoursMsg").textContent="Network error";});};</script>';
  var aging = report.aging || { over60: {}, over90: {} };
  function ageBlock(title, bucket){
    bucket = bucket || {};
    var value = bucket.valueComplete === false
      ? ('$' + moneyText(bucket.value || 0) + ' — not complete, ' + (bucket.missingPrice || 0) + ' had no price')
      : ('$' + moneyText(bucket.value || 0));
    return '<div class="pc-card"><div>' + title + '</div><div class="pc-num">' + (bucket.count || 0) + '</div><div>' + htmlEscape(value) + '</div></div>';
  }
  var speed = report.timeToSell || { byCategory: [] };
  var speedRows = (speed.byCategory || []).map(function(row){
    var name = row.category || 'not available';
    var why = !row.category && row.note ? (' — ' + row.note) : '';
    var orders = row.orders != null ? row.orders : row.count;
    var units = row.units != null ? (' · ' + row.units + ' unit' + (row.units === 1 ? '' : 's')) : '';
    return '<div class="pc-row"><span>' + htmlEscape(name + why) + '</span><span>' + row.averageDays + ' days · ' + orders + ' order' + (orders === 1 ? '' : 's') + units + '</span></div>';
  }).join('');
  var returns = report.returns || {};
  var reasonRows = (returns.byReason || []).map(function(row){
    var tag = row.notAsDescribed ? ' · not as described' : '';
    return '<div class="pc-row"><span>' + htmlEscape(row.plain || 'Reason not included') + tag + '</span><span>' + row.count + '</span></div>';
  }).join('');
  var returnCats = (returns.byCategory || []).map(function(row){
    var name = row.category || 'not available';
    var why = !row.category && row.note ? (' — ' + row.note) : '';
    var units = row.units != null ? (' · ' + row.units + ' unit' + (row.units === 1 ? '' : 's')) : '';
    return '<div class="pc-row"><span>' + htmlEscape(name + why) + '</span><span>' + row.count + ' return' + (row.count === 1 ? '' : 's') + units + (row.notAsDescribed ? (' · ' + row.notAsDescribed + ' not as described') : '') + '</span></div>';
  }).join('');
  var inner = css
    + '<h1>Profit checks</h1>'
    + '<p>Read only, for the ' + htmlEscape(ACCOUNT) + ' account. This page does not change a listing, a price, an ad, or a shipping policy. ' + htmlEscape(period.label) + '.</p>'
    + picker
    + (gaps ? ('<div class="pc-card"><strong>Look here first</strong><ul>' + gaps + '</ul></div>') : '')
    + '<h2>Shipping on each order</h2>'
    + '<p>What the buyer paid for shipping, minus the eBay label. <a href="/ship-check">Shipping check</a> is the other tool: it looks at live multi-quantity listings, not at orders that already sold.</p>'
    + '<div class="pc-card"><div>Total gain or loss</div><div class="pc-num">' + htmlEscape(shipTotal) + '</div>'
    + (ship.totalNote ? ('<p>' + htmlEscape(ship.totalNote) + '</p>') : '')
    + '<p>' + multiN + ' multi-quantity order' + (multiN === 1 ? '' : 's') + ' in this period. They are marked below.</p></div>'
    + (ship.unavailable ? '' : (shipCards || '<div class="pc-card">No orders in this period.</div>'))
    + (ship.noOrderId && ship.noOrderId.count ? ('<p>' + ship.noOrderId.count + ' shipping label' + (ship.noOrderId.count === 1 ? '' : 's') + ' for $' + moneyText(ship.noOrderId.amount || 0) + (ship.noOrderId.count === 1 ? ' had no order number, so it is not on an order.' : ' had no order number, so they are not on an order.') + '</p>') : '')
    + (ship.unmatchedCount ? ('<p>' + ship.unmatchedCount + ' label' + (ship.unmatchedCount === 1 ? '' : 's') + ' named an order in this period but could not be attached. ' + (ship.unmatchedCount === 1 ? 'It is' : 'They are') + ' not added into an order.</p>') : '')
    + '<h2>What you keep</h2>'
    + '<p>Sale price + shipping the buyer paid − eBay fees − ad fees − the shipping label − supplies. The shipping gain above is already inside this number. Do not add the two totals together.</p>'
    + '<div class="pc-card"><div>Total kept</div><div class="pc-num">' + htmlEscape(netTotal) + '</div><p>' + htmlEscape(net.suppliesNote || '') + '</p></div>'
    + (catRows ? ('<div class="pc-card"><strong>By category</strong>' + catRows + (net.coverage && net.coverage.note ? ('<p>' + htmlEscape(net.coverage.note) + '</p>') : '') + '</div>') : '')
    + netCards
    + '<h2>Promoted listings</h2>'
    + '<div class="pc-card"><div>Ad fees in this period</div><div class="pc-num">' + (promo.adFees == null ? 'not available' : ('$' + moneyText(promo.adFees))) + '</div>'
    + '<div class="pc-row"><span>Sales attributed to ads</span><span>' + (promo.attributedSales == null ? 'not available' : ('$' + moneyText(promo.attributedSales))) + '</span></div>'
    + '<p>' + htmlEscape(promo.note || '') + '</p></div>'
    + (promoCats ? ('<div class="pc-card"><strong>Ad fees by category</strong>' + promoCats + '</div>') : '')
    + (promoSales ? ('<div class="pc-card"><strong>Attributed sales by category</strong>' + promoSales + '</div>') : '')
    + (rates ? ('<div class="pc-card"><strong>By ad rate</strong>' + rates + '</div>') : '')
    + '<p><a href="/promoted">Open Promoted</a> to download a new report. That page only suggests a rate. It does not change one.</p>'
    + '<h2>Reese</h2>'
    + '<p>' + htmlEscape(reese.whoNote || '') + '</p>'
    + '<div class="pc-card"><div>Items processed per hour</div><div class="pc-num">' + (reese.perHour == null ? ('not available' + (reese.perHourNote ? (' — ' + htmlEscape(reese.perHourNote)) : '')) : reese.perHour) + '</div>'
    + '<div class="pc-row"><span>Listed in the period</span><span>' + (reese.listed || 0) + ' (target ' + LIST_TARGET + ' a day)</span></div>'
    + '<div class="pc-row"><span>Labor per listing</span><span>' + (reese.perListing == null ? ('not available — ' + htmlEscape(reese.perListingNote || '')) : ('$' + moneyText(reese.perListing))) + '</span></div>'
    + '<div class="pc-row"><span>What those listings sold for</span><span>' + (reese.soldCount || 0) + ' sold · $' + moneyText(reese.soldValue || 0) + '</span></div>'
    + '<p>' + htmlEscape(reese.soldNote || '') + '</p>'
    + (reese.laborNote ? ('<p>' + htmlEscape(reese.laborNote) + '</p>') : '')
    + '</div>'
    + dayRows
    + hoursForm
    + '<h2>How long things take to sell</h2>'
    + '<p>Days from the eBay listing start to the sale. If eBay has no start date, the scanner date is used. A 0-day result that is only the processing date is left out. <a href="/stale-stock">Stale stock</a> and <a href="/markdown">Markdowns</a> use the same ages for active stock.</p>'
    + (speed.unavailable ? ('<p>not available — ' + htmlEscape(speed.unavailable) + '</p>') : (speedRows ? ('<div class="pc-card">' + speedRows + '</div>') : '<div class="pc-card">No sales with a listing date in this period.</div>'))
    + (speed.missingNote ? ('<p>' + htmlEscape(speed.missingNote) + '</p>') : '')
    + '<div class="pc-card"><strong>Active stock sitting</strong><p>' + htmlEscape(aging.sourceNote || aging.note || '') + '</p><p>' + htmlEscape(aging.note || '') + '</p></div>'
    + ageBlock('Older than 60 days', aging.over60)
    + ageBlock('Older than 90 days', aging.over90)
    + '<h2>Returns</h2>'
    + (returns.available
      ? ('<div class="pc-card"><div>Return requests</div><div class="pc-num">' + returns.count + '</div>'
        + '<div class="pc-row"><span>Not as described</span><span>' + returns.notAsDescribed + '</span></div>'
        + '<div class="pc-row"><span>Refund dollars</span><span>' + (returns.refundDollars == null ? 'not available' : ('$' + moneyText(returns.refundDollars))) + '</span></div>'
        + '<p>' + htmlEscape(returns.refundNote || '') + '</p></div>'
        + (reasonRows ? ('<div class="pc-card"><strong>Reasons</strong>' + reasonRows + '</div>') : '')
        + (returnCats ? ('<div class="pc-card"><strong>By category</strong>' + returnCats + '</div>') : ''))
      : ('<div class="pc-card">not available — ' + htmlEscape(returns.note || '') + '</div>'));
  return ops.pageShell('Profit checks', role, inner);
}

module.exports = {
  ACCOUNT: ACCOUNT,
  WAGE: WAGE,
  LIST_TARGET: LIST_TARGET,
  SUPPLIES_DEFAULT: SUPPLIES_DEFAULT,
  WHO_NOTE: WHO_NOTE,
  profitPeriod: profitPeriod,
  monthToDatePeriod: monthToDatePeriod,
  revenueMonthToDate: revenueMonthToDate,
  pullOrdersForPeriod: pullOrdersForPeriod,
  suppliesAmount: suppliesAmount,
  hoursEntry: hoursEntry,
  hoursMap: hoursMap,
  applyHours: applyHours,
  listingFromRecord: listingFromRecord,
  normalizeOrder: normalizeOrder,
  buyerShippingOf: buyerShippingOf,
  shippingGain: shippingGain,
  labelForOrder: labelForOrder,
  netForSale: netForSale,
  splitFees: splitFees,
  laborMath: laborMath,
  agingBuckets: agingBuckets,
  timeToSell: timeToSell,
  returnsSection: returnsSection,
  buildProfitReport: buildProfitReport,
  pullSources: pullSources,
  mergeItemFacts: mergeItemFacts,
  itemFactRequest: itemFactRequest,
  parseItemFacts: parseItemFacts,
  itemIdsToRead: itemIdsToRead,
  pullItemFacts: pullItemFacts,
  pageHtml: pageHtml,
  pacificMidnight: pacificMidnight,
  pacificYmd: pacificYmd
};
