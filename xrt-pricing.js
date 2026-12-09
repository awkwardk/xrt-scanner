'use strict';
// Suggested prices from real sold comps. No network and no disk.
// A sold comp's value is the item price plus shipping (free shipping is 0).
// The suggested price is never above the highest relevant sold total unless
// a person has already overridden it.

var WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
var PARTS_OF_WORKING = 0.70;

function roundMoney(n){
  var x = Math.round(Number(n) * 100) / 100;
  return x > 0 ? x : 0;
}
function floorMoney(n){
  var x = Math.floor(Number(n) * 100 + 1e-6) / 100;
  return x > 0 ? x : 0;
}
function dollars(n){
  var v = roundMoney(n);
  return (v % 1 === 0) ? String(v.toFixed(2)) : v.toFixed(2);
}
function median(nums){
  var xs = (nums || []).filter(function(n){ return n > 0; }).sort(function(a, b){ return a - b; });
  if(!xs.length) return 0;
  var mid = Math.floor(xs.length / 2);
  if(xs.length % 2) return xs[mid];
  return (xs[mid - 1] + xs[mid]) / 2;
}
function buyerTotal(comp){
  var price = roundMoney(comp && comp.price);
  if(!(price > 0)) return 0;
  if(comp.freeShipping) return price;
  var ship = Number(comp.shipping);
  if(!(ship > 0)) ship = 0;
  return roundMoney(price + ship);
}
function parseMoney(text){
  var m = String(text || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  return m ? roundMoney(m[1]) : 0;
}
function esc(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function identityTokens(record){
  record = record || {};
  var listing = record.listing || {};
  var spec = listing.item_specifics || {};
  var vis = record.visionData || {};
  var blob = [spec.Model, spec.MPN, vis.model, listing.title, record.meta && record.meta.notes].filter(Boolean).join(' ');
  var found = {};
  var parts = blob.match(/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g) || [];
  parts.forEach(function(p){
    var clean = p.replace(/-/g, '').toLowerCase();
    if(clean.length >= 4 && /\d/.test(clean) && /[a-z]/.test(clean)) found[clean] = 1;
  });
  // "Quest 2" has no single token with both a letter and a digit.
  for(var i = 0; i < parts.length - 1; i++){
    if(/^[A-Za-z]{3,}$/.test(parts[i]) && /^\d{1,4}$/.test(parts[i + 1])){
      found[(parts[i] + parts[i + 1]).toLowerCase()] = 1;
    }
  }
  return Object.keys(found);
}
function normAlnum(s){
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function compMatchesIdentity(comp, tokens){
  if(!tokens || !tokens.length) return true;
  var hay = normAlnum(comp && comp.title);
  for(var i = 0; i < tokens.length; i++){
    if(hay.indexOf(tokens[i]) >= 0) return true;
  }
  return false;
}
function parseSoldDate(value){
  if(!value) return null;
  if(value instanceof Date) return isNaN(value.getTime()) ? null : value.getTime();
  var s = String(value).trim();
  var sold = s.match(/sold\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i);
  if(sold) s = sold[1];
  var t = Date.parse(s);
  return isNaN(t) ? null : t;
}
function withinWindow(soldDate, now){
  var t = parseSoldDate(soldDate);
  if(t == null) return false;
  var end = Number(now) || Date.now();
  return t >= (end - WINDOW_MS) && t <= (end + 36 * 60 * 60 * 1000);
}
function compFamily(comp){
  var id = parseInt(comp && comp.conditionId, 10);
  var cond = String((comp && comp.condition) || '');
  var title = String((comp && comp.title) || '');
  var blob = (cond + ' ' + title).toLowerCase();
  if(id === 7000 || /\b(for parts|parts only|not working)\b/.test(blob)) return 'parts';
  if(id === 1000 || id === 1500 || /\bnew\b/.test(cond.toLowerCase())) return 'new';
  if(/\bbrand new\b|\bfactory sealed\b|\bnew old stock\b/.test(title.toLowerCase()) && !cond) return 'new';
  if(id === 3000 || /\b(used|pre-?owned|refurbished)\b/.test(cond.toLowerCase())) return 'used';
  if(/\b(for parts|parts only)\b/.test(title.toLowerCase())) return 'parts';
  return 'unknown';
}
function isLotComp(comp){
  return /\blot of\b|\blots of\b|\bset of\s+\d+|\b\d+\s*-\s*pack\b/i.test(String(comp && comp.title || ''));
}
function lotCount(comp){
  var title = String(comp && comp.title || '');
  var m = title.match(/\b(?:lot|set|pack)s?\s+of\s+(\d+)/i) || title.match(/\b(\d+)\s*-\s*pack\b/i);
  return m ? (parseInt(m[1], 10) || 0) : 0;
}

function relevantSolds(solds, opts){
  opts = opts || {};
  var now = opts.now || Date.now();
  var tokens = opts.identityTokens || [];
  var lotMode = opts.lotMode || (opts.isLot ? 'lot' : 'single');
  return (solds || []).filter(function(comp){
    if(!compMatchesIdentity(comp, tokens)) return false;
    if(!withinWindow(comp.soldDate, now)) return false;
    if(buyerTotal(comp) <= 0) return false;
    if(lotMode === 'any') return true;
    if(lotMode === 'lot') return isLotComp(comp);
    return !isLotComp(comp);
  });
}

function shapeComp(comp){
  var total = buyerTotal(comp);
  var when = parseSoldDate(comp.soldDate);
  return {
    title: String(comp.title || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    url: String(comp.url || ''),
    item_id: String(comp.itemId || ''),
    sold_date: when ? new Date(when).toISOString() : '',
    price: roundMoney(comp.price),
    shipping: comp.freeShipping ? 0 : (Number(comp.shipping) > 0 ? roundMoney(comp.shipping) : 0),
    total: total,
    condition: String(comp.condition || ''),
    family: compFamily(comp)
  };
}

function groundPrice(opts){
  opts = opts || {};
  var ai = roundMoney(opts.aiPrice);
  if(roundMoney(opts.overridePrice) > 0){
    return {
      suggested_price: roundMoney(opts.overridePrice),
      price_confidence: 'override',
      price_basis: 'override',
      price_note: 'Price set by a person.',
      comps_reason: '',
      ceiling: null,
      sold_comps: [],
      new_comps: [],
      replaced: false
    };
  }
  var partsLike = !!(opts.parts || opts.asIs || parseInt(opts.conditionId, 10) === 7000);
  var familyWant = partsLike ? 'parts' : (parseInt(opts.conditionId, 10) === 1000 || parseInt(opts.conditionId, 10) === 1500 ? 'new' : 'used');
  var lotQty = parseInt(opts.lotQty, 10) || 1;
  var wantLot = !!opts.isLot && lotQty > 1;
  var LOT_DISCOUNT = 0.10;
  function usable(comp, family){
    var f = compFamily(comp);
    if(family === 'used') return f === 'used' || f === 'unknown';
    return f === family;
  }
  var soldOpts = { now: opts.now, identityTokens: opts.identityTokens };
  var singlePool = relevantSolds(opts.solds, Object.assign({ lotMode: 'single' }, soldOpts));
  var lotPool = relevantSolds(opts.solds, Object.assign({ lotMode: 'lot' }, soldOpts)).filter(function(comp){
    if(!wantLot) return false;
    var n = lotCount(comp);
    return !n || n === lotQty;
  });
  var lotMatched = lotPool.filter(function(comp){ return usable(comp, familyWant); });
  var singleMatched = singlePool.filter(function(comp){ return usable(comp, familyWant); });
  var useLot = wantLot && lotMatched.length > 0;
  var pool = useLot ? lotPool : singlePool;
  var matched = useLot ? lotMatched : singleMatched;
  var working = pool.filter(function(comp){ return compFamily(comp) === 'used' || compFamily(comp) === 'unknown'; });
  var useUnits = wantLot && !useLot && (matched.length > 0 || (partsLike && working.length > 0));
  var shown = matched.map(shapeComp).sort(function(a, b){ return String(b.sold_date).localeCompare(String(a.sold_date)); }).slice(0, 8);
  var totals = matched.map(buyerTotal).filter(function(n){ return n > 0; });
  var high = totals.length ? Math.max.apply(null, totals) : 0;
  var low = totals.length ? Math.min.apply(null, totals) : 0;
  var mid = roundMoney(median(totals));
  var workingTotals = working.map(buyerTotal).filter(function(n){ return n > 0; });
  var lowestWorking = workingTotals.length ? Math.min.apply(null, workingTotals) : 0;

  function activePool(rows, want){
    return (rows || []).filter(function(comp){
      if(!compMatchesIdentity(comp, opts.identityTokens || [])) return false;
      if(opts.isLot) return isLotComp(comp);
      if(isLotComp(comp)) return false;
      var f = compFamily(comp);
      if(want === 'new') return (f === 'new' || f === 'unknown') && buyerTotal(comp) > 0;
      return (f === 'used' || f === 'unknown') && buyerTotal(comp) > 0;
    });
  }
  var news = activePool(opts.activeNew, 'new');
  var usedAsks = activePool(opts.activeUsed, 'used');
  var newShown = news.map(shapeComp).slice(0, 5);
  var lowestNew = 0;
  newShown.forEach(function(c){ if(!lowestNew || c.total < lowestNew) lowestNew = c.total; });
  var lowestUsedAsk = 0;
  usedAsks.forEach(function(c){ var t = buyerTotal(c); if(t > 0 && (!lowestUsedAsk || t < lowestUsedAsk)) lowestUsedAsk = t; });

  var suggested = 0;
  var ceiling = null;
  var confidence = 'ok';
  var basis = '';
  var note = '';
  var compsReason = '';
  var lookupReason = (opts.lookup && opts.lookup.reason) || '';
  function soldGap(extra){
    var tail = extra || '';
    if(lookupReason === 'sold_lookup_blocked'){
      return 'Sold lookup blocked. ' + tail + 'This is not the same as no sales. Low confidence — check this price before listing.';
    }
    if((opts.rawSoldCount || 0) > 0){
      return 'Sold listings came back, but none matched this item (same condition, last 90 days, this model). ' + tail + 'Low confidence — check this price before listing.';
    }
    return 'No sales found. ' + tail + 'Low confidence — check this price before listing.';
  }
  function gapReason(){
    if(lookupReason === 'sold_lookup_blocked') return 'sold_lookup_blocked';
    if((opts.rawSoldCount || 0) > 0) return 'no_matching_solds';
    return 'no_sales_found';
  }

  if(partsLike && (totals.length || lowestWorking > 0)){
    if(totals.length) suggested = mid;
    else suggested = floorMoney(lowestWorking * PARTS_OF_WORKING);
    if(lowestWorking > 0 && suggested >= lowestWorking) suggested = floorMoney(lowestWorking - 0.01);
    if(high > 0 && suggested > high) suggested = high;
    ceiling = suggested;
    basis = 'parts_below_working';
    note = 'As-is / for parts. ' + (lowestWorking > 0
      ? ('Working units sold for as little as $' + dollars(lowestWorking) + ' with shipping. ')
      : '') + 'Suggested $' + dollars(suggested) + ', below a working sale.';
    shown = (totals.length ? matched : working).map(shapeComp).sort(function(a, b){ return String(b.sold_date).localeCompare(String(a.sold_date)); }).slice(0, 8);
  } else if(totals.length){
    suggested = mid > high ? high : mid;
    if(suggested > high) suggested = high;
    ceiling = high;
    basis = 'sold_median';
    note = totals.length + ' sold comp' + (totals.length === 1 ? '' : 's') + ' in the last 90 days, same condition, shipping included. Median $' + dollars(mid) + '. Highest was $' + dollars(high) + '. This price is not above that.';
  } else if(lowestNew > 0 || lowestUsedAsk > 0){
    var caps = [];
    if(lowestNew > 0) caps.push(lowestNew);
    if(lowestUsedAsk > 0) caps.push(partsLike ? floorMoney(lowestUsedAsk - 0.01) : lowestUsedAsk);
    ceiling = Math.min.apply(null, caps);
    suggested = ai > 0 ? Math.min(ai, ceiling) : ceiling;
    if(partsLike && lowestUsedAsk > 0 && suggested >= lowestUsedAsk) suggested = floorMoney(lowestUsedAsk - 0.01);
    if(suggested > ceiling) suggested = ceiling;
    confidence = 'low';
    basis = 'no_solds_new_ceiling';
    compsReason = gapReason();
    var askBits = (lowestNew > 0 ? ('Lowest comparable new listing is $' + dollars(lowestNew) + ' with shipping. ') : '') + (lowestUsedAsk > 0 ? ('Lowest current used asking price is $' + dollars(lowestUsedAsk) + ' with shipping. ') : '') + 'Suggested price is not above that current ask. ';
    note = soldGap(askBits);
  } else {
    suggested = ai;
    ceiling = null;
    confidence = 'low';
    basis = 'no_solds';
    compsReason = gapReason();
    note = soldGap('No comparable current listing either. ');
  }
  if(useUnits && suggested > 0 && (basis === 'sold_median' || basis === 'parts_below_working')){
    var unitSuggested = suggested;
    var unitHigh = high;
    var unitMid = mid;
    var unitLow = low;
    suggested = roundMoney(unitSuggested * lotQty * (1 - LOT_DISCOUNT));
    var lotCap = unitHigh > 0 ? roundMoney(unitHigh * lotQty) : 0;
    if(lotCap > 0 && suggested > lotCap) suggested = lotCap;
    mid = unitMid > 0 ? roundMoney(unitMid * lotQty) : suggested;
    high = lotCap || suggested;
    low = unitLow > 0 ? roundMoney(unitLow * lotQty) : suggested;
    ceiling = high;
    if(basis === 'sold_median'){
      basis = 'unit_x_lot';
      note = 'Lot of ' + lotQty + ': no matching lot solds. Per-unit median $' + dollars(unitMid) + ' × ' + lotQty + ' = $' + dollars(unitMid * lotQty) + ', minus 10% lot discount = $' + dollars(suggested) + '. Not above the highest single sale ($' + dollars(unitHigh) + ') times ' + lotQty + '.';
    } else {
      note = 'Lot of ' + lotQty + ' for parts. Per-unit price $' + dollars(unitSuggested) + ' × ' + lotQty + ', minus 10% lot discount = $' + dollars(suggested) + '.';
    }
  }
  if(useLot && basis === 'sold_median'){
    basis = 'lot_comps';
    note = 'Lot of ' + lotQty + ': lot solds. ' + note;
  } else if(useLot && basis === 'parts_below_working'){
    note = 'Lot of ' + lotQty + ': lot solds. ' + note;
  }
  suggested = roundMoney(suggested);
  return {
    suggested_price: suggested,
    avg_sold_price: mid || suggested,
    price_low: low || suggested,
    price_high: high || suggested,
    price_confidence: confidence,
    price_basis: basis,
    price_note: note,
    comps_reason: compsReason,
    ceiling: ceiling,
    sold_comps: shown,
    new_comps: confidence === 'low' ? newShown : [],
    replaced: true
  };
}

function applyGroundedPrice(record, evidence, now){
  record = record || {};
  record.listing = record.listing || {};
  var listing = record.listing;
  var override = listing.price_override && roundMoney(listing.price_override.price);
  var condId = parseInt(listing.condition_id, 10) || 3000;
  var asIs = false;
  var parts = !!(listing.parts_repair || condId === 7000);
  try {
    var condition = require('./xrt-condition');
    var decision = condition.readConditionDecision(record);
    if(decision && decision.id) condId = decision.id;
    parts = parts || condId === 7000;
    asIs = condition.isAsIsRecord(record);
  } catch(e){}
  var grounded = groundPrice({
    aiPrice: parseFloat(listing.suggested_price) || 0,
    overridePrice: override,
    conditionId: condId,
    parts: parts,
    asIs: asIs,
    isLot: !!(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1),
    lotQty: parseInt(listing.lot_quantity, 10) || 1,
    solds: (evidence && evidence.sold) || [],
    activeNew: (evidence && evidence.activeNew) || [],
    activeUsed: (evidence && evidence.activeUsed) || [],
    identityTokens: identityTokens(record),
    lookup: evidence && evidence.lookup,
    rawSoldCount: evidence && evidence.sold ? evidence.sold.length : 0,
    now: now || Date.now()
  });
  listing.sold_comps = grounded.sold_comps;
  listing.new_comps = grounded.new_comps;
  listing.price_confidence = grounded.price_confidence;
  listing.price_basis = grounded.price_basis;
  listing.comps_reason = grounded.comps_reason || '';
  listing.comp_ceiling = grounded.ceiling;
  if(grounded.price_confidence === 'override') return record;
  if(!(grounded.suggested_price > 0)){
    listing.price_note = grounded.price_note;
    return record;
  }
  listing.suggested_price = grounded.suggested_price;
  listing.avg_sold_price = grounded.avg_sold_price;
  listing.price_low = grounded.price_low;
  listing.price_high = grounded.price_high;
  listing.price_note = grounded.price_note;
  listing.accept_price = roundMoney(grounded.suggested_price * 0.8);
  listing.decline_price = roundMoney(grounded.suggested_price * 0.6);
  if(grounded.price_basis === 'sold_median' || grounded.price_basis === 'lot_comps' || grounded.price_basis === 'unit_x_lot' || grounded.price_basis === 'parts_below_working' || grounded.price_basis === 'no_solds_new_ceiling'){
    listing.price_is_fallback = false;
  }
  return record;
}

function enforceCeiling(listing){
  if(!listing || (listing.price_override && roundMoney(listing.price_override.price) > 0)) return listing;
  var cap = Number(listing.comp_ceiling);
  var price = Number(listing.suggested_price);
  if(!(cap > 0) || !(price > cap)) return listing;
  listing.suggested_price = roundMoney(cap);
  if(!/comp ceiling/i.test(String(listing.price_note || ''))){
    listing.price_note = (listing.price_note ? listing.price_note + ' ' : '') + 'Held at the comp ceiling of $' + dollars(cap) + '.';
  }
  return listing;
}

function moneyField(v){
  if(v == null) return 0;
  if(typeof v === 'number' || typeof v === 'string') return parseMoney(v);
  return parseMoney(v.value != null ? v.value : v.amount);
}
function shippingOf(row){
  if(!row) return { shipping: 0, free: false };
  if(row.shippingCost){
    var n = moneyField(row.shippingCost);
    return { shipping: n, free: n === 0 };
  }
  var opt = row.shippingOptions && row.shippingOptions[0];
  if(!opt) return { shipping: 0, free: false };
  var cost = moneyField(opt.shippingCost);
  var free = cost === 0 || /free/i.test(String(opt.shippingCostType || opt.type || ''));
  return { shipping: free ? 0 : cost, free: free };
}
function itemUrl(row){
  var url = row.itemWebUrl || row.itemHref || row.itemAffiliateWebUrl || '';
  if(url) return String(url);
  var id = String(row.itemId || '');
  var num = (id.match(/(\d{9,})/) || [])[1];
  return num ? ('https://www.ebay.com/itm/' + num) : '';
}
function rowToComp(row){
  var ship = shippingOf(row);
  return {
    title: row.title || '',
    url: itemUrl(row),
    itemId: String(row.itemId || ''),
    soldDate: row.lastSoldDate || row.itemEndDate || row.soldDate || '',
    price: moneyField(row.price),
    shipping: ship.shipping,
    freeShipping: ship.free,
    condition: row.condition || row.conditionDisplayName || '',
    conditionId: row.conditionId || ''
  };
}
function parseInsightsSales(body){
  var rows = body && (body.itemSales || body.itemSummaries) || [];
  if(!Array.isArray(rows)) return [];
  return rows.map(rowToComp).filter(function(c){ return c.price > 0 && c.title; });
}
function parseBrowseActives(body){
  var rows = body && body.itemSummaries || [];
  if(!Array.isArray(rows)) return [];
  return rows.map(function(row){
    var comp = rowToComp(row);
    if(!comp.condition && row.condition) comp.condition = row.condition;
    if(/NEW/i.test(String(row.conditionId || row.condition || ''))) comp.condition = comp.condition || 'New';
    return comp;
  }).filter(function(c){ return c.price > 0 && c.title; });
}
function parseSoldSearchHtml(html){
  var src = String(html || '');
  var chunks = src.split(/class="s-(?:item|card)(?:__wrapper)?"/);
  var out = [];
  chunks.forEach(function(chunk, i){
    if(i === 0) return;
    var href = (chunk.match(/href="(https:[^"]*\/itm\/\d+[^"]*)"/i) || [])[1] || '';
    href = href.replace(/&amp;/g, '&');
    var id = (href.match(/\/itm\/(\d+)/) || [])[1] || '';
    var title = (chunk.match(/s-(?:item|card)__title[^>]*>([\s\S]*?)<\//i) || [])[1] || '';
    title = title.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
    title = title.replace(/^New listing\s+/i, '');
    if(!title || /shop on ebay/i.test(title)) return;
    var priceText = (chunk.match(/s-(?:item|card)__price[^>]*>([\s\S]*?)<\//i) || [])[1] || '';
    var price = parseMoney(priceText.replace(/<[^>]+>/g, ' '));
    if(!(price > 0)) return;
    var shipText = (chunk.match(/s-(?:item|card)__shipping[^>]*>([\s\S]*?)<\//i) || [])[1] || '';
    shipText = shipText.replace(/<[^>]+>/g, ' ');
    var free = /free/i.test(shipText);
    var ship = free ? 0 : parseMoney(shipText);
    var dateText = (chunk.match(/Sold\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i) || [])[1] || '';
    var cond = '';
    if(/for parts|parts only/i.test(chunk)) cond = 'For parts or not working';
    else if(/brand new/i.test(chunk)) cond = 'New';
    else if(/pre-?owned|\bused\b/i.test(chunk)) cond = 'Used';
    out.push({
      title: title, url: href || (id ? 'https://www.ebay.com/itm/' + id : ''), itemId: id,
      soldDate: dateText, price: price, shipping: ship, freeShipping: free, condition: cond
    });
  });
  return out;
}

function compSearchQuery(record){
  record = record || {};
  var listing = record.listing || {};
  var spec = listing.item_specifics || {};
  var vis = record.visionData || {};
  var brand = spec.Brand || vis.brand || '';
  var model = spec.Model || vis.model || '';
  var q = [brand, model].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if(q.length < 3){
    q = String(listing.title || '').replace(/\b(sealed|for parts or repair|for parts|tested|grade\s+[abcd])\b/ig, ' ');
  }
  q = q.replace(/\blot of\s+\d+\b/ig, ' ');
  return q.replace(/\s+/g, ' ').trim().slice(0, 80);
}
function compSearchQueries(record){
  var base = compSearchQuery(record);
  var listing = (record && record.listing) || {};
  var qty = parseInt(listing.lot_quantity, 10) || 1;
  var isLot = !!(listing.is_lot && qty > 1);
  var out = [];
  if(isLot && base) out.push({ kind: 'lot', q: ('lot of ' + qty + ' ' + base).replace(/\s+/g, ' ').trim().slice(0, 80) });
  if(base) out.push({ kind: 'single', q: base });
  return out;
}
function soldPageBlock(status, html){
  var code = parseInt(status, 10) || 0;
  var src = String(html || '');
  if(/pardon our interruption/i.test(src)) return 'captcha';
  if(/<title[^>]*>\s*error page/i.test(src)) return code === 403 ? 'http_403' : 'error_page';
  if(/captcha|recaptcha|are you a robot|robot check/i.test(src) && src.length < 80000) return 'captcha';
  if(code === 403) return 'http_403';
  if(code === 429) return 'http_429';
  if(code === 401) return 'http_401';
  if(code === 503) return 'http_503';
  if(code >= 400) return 'http_' + code;
  return '';
}
function soldPageEmptyKind(status, html, parsedCount){
  if(soldPageBlock(status, html)) return 'blocked';
  if(parsedCount > 0) return 'ok';
  var src = String(html || '');
  var code = parseInt(status, 10) || 0;
  if(src.length > 2 && src.charCodeAt(0) === 31 && src.charCodeAt(1) === 139) return 'unparsed';
  if(/no exact matches found|0 results found|did not match any items/i.test(src)) return 'no_sales';
  if(code >= 200 && code < 300 && src.length > 40000) return 'unparsed';
  if(code >= 200 && code < 300) return 'no_sales';
  return 'blocked';
}
function lookupReason(attempts){
  var sold = (attempts || []).filter(function(a){ return a && (a.source === 'insights' || a.source === 'soldpage'); });
  if(sold.some(function(a){ return a.results > 0; })) return '';
  var cleanEmpty = sold.some(function(a){
    var status = parseInt(a.status, 10);
    return !a.blocked && a.emptyKind !== 'unparsed' && status >= 200 && status < 300 && !(a.results > 0);
  });
  if(cleanEmpty) return 'no_sales_found';
  return 'sold_lookup_blocked';
}

function dateLabel(iso){
  var t = Date.parse(iso || '');
  if(isNaN(t)) return '';
  var d = new Date(t);
  var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return months[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
}
function basisLine(listing){
  if(listing.price_basis === 'lot_comps') return 'Basis: lot solds (median of same-condition sales, not above the highest).';
  if(listing.price_basis === 'unit_x_lot') return 'Basis: per-unit solds × lot size, with a 10% lot discount. No matching lot solds.';
  if(listing.price_basis === 'sold_median') return 'Basis: same-condition solds.';
  return '';
}
function compsHtml(listing){
  listing = listing || {};
  var bits = [];
  if(listing.comps_reason === 'sold_lookup_blocked'){
    bits.push('<div style="flex:1 0 100%;color:#e65100;font-weight:bold;">Sold lookup blocked. eBay did not return sold listings, so this is not "no sales".</div>');
  } else if(listing.comps_reason === 'no_sales_found'){
    bits.push('<div style="flex:1 0 100%;color:#e65100;font-weight:bold;">No sales found for this search.</div>');
  } else if(listing.comps_reason === 'no_matching_solds'){
    bits.push('<div style="flex:1 0 100%;color:#e65100;font-weight:bold;">Sold listings came back, but none matched this item.</div>');
  }
  if(listing.price_confidence === 'low'){
    bits.push('<div style="flex:1 0 100%;color:#e65100;font-weight:bold;">Low confidence — check this price before listing.</div>');
  }
  var comps = Array.isArray(listing.sold_comps) ? listing.sold_comps : [];
  var why = basisLine(listing);
  if(!comps.length && listing.price_confidence !== 'low' && !listing.comps_reason && !why) return bits.join('');
  if(comps.length){
    var rows = comps.map(function(c){
      var when = dateLabel(c.sold_date);
      var ship = c.shipping > 0 ? (' + $' + dollars(c.shipping) + ' shipping') : ' free shipping';
      var link = c.url ? ('<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.title || 'Sold listing') + '</a>') : esc(c.title || 'Sold listing');
      return '<li>' + link + ' — ' + (when ? (esc(when) + ' — ') : '') + '$' + dollars(c.price) + ship + ' = $' + dollars(c.total) + (c.condition ? (' (' + esc(c.condition) + ')') : '') + '</li>';
    }).join('');
    bits.push('<div style="flex:1 0 100%;font-size:12.5px;color:#333;"><b>Sold comps used</b> (price + shipping, last 90 days)' + (why ? ('<div>' + esc(why) + '</div>') : '') + '<ul style="margin:4px 0 0 18px;padding:0;">' + rows + '</ul></div>');
  } else if(why){
    bits.push('<div style="flex:1 0 100%;font-size:12.5px;color:#333;"><b>Sold comps used</b><div>' + esc(why) + '</div></div>');
  }
  var news = Array.isArray(listing.new_comps) ? listing.new_comps : [];
  if(news.length && listing.price_confidence === 'low'){
    var nrows = news.slice(0, 3).map(function(c){
      var link = c.url ? ('<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.title || 'New listing') + '</a>') : esc(c.title || 'New listing');
      return '<li>' + link + ' — $' + dollars(c.total) + ' with shipping</li>';
    }).join('');
    bits.push('<div style="flex:1 0 100%;font-size:12.5px;color:#333;"><b>New listings</b> (ceiling, because there were no solds)<ul style="margin:4px 0 0 18px;padding:0;">' + nrows + '</ul></div>');
  }
  return bits.join('');
}

function mainDeviceQuery(item){
  item = item || {};
  var blob = [item.title, item.brand, item.model, item.product_type].filter(Boolean).join(' ');
  if(/\bwii\b|\brvl-00?1\b/i.test(blob)) return 'Nintendo Wii console';
  if(/\bplaystation\b|\bps[2-5]\b/i.test(blob)) return 'PlayStation console';
  if(/\bxbox\b/i.test(blob)) return 'Xbox console';
  if(/\bnintendo switch\b|\butl-001\b/i.test(blob)) return 'Nintendo Switch console';
  return '';
}
var MAIN_DEVICE_RE = /\b(console|projector|laptop|notebook|printer|receiver|encoder|monitor|router|computer|oscilloscope|amplifier|desktop)\b/i;
function accessoryMismatch(query, categoryName){
  var name = String(categoryName || '');
  var q = String(query || '');
  if(!/\baccessories\b/i.test(name)) return false;
  if(/\b(accessory|accessories|remote only|cable only)\b/i.test(q)) return false;
  return MAIN_DEVICE_RE.test(q);
}

function stripInventoryStickers(text){
  var s = String(text == null ? '' : text);
  if(!s) return s;
  s = s.replace(/[^.!?\n<]*(?:inventory|internal|warehouse|bin|shelf|sku)\s+(?:sticker|label|tag)s?[^.!?\n<]*[.!?]?/gi, '');
  s = s.replace(/[^.!?\n<]*\bstickers?\s+(?:labeled|labelled|marked|reading|showing|that\s+says|says)\s+#?\d{3,6}\b[^.!?\n<]*[.!?]?/gi, '');
  s = s.replace(/[^.!?\n<]*\bSKU\s*#?\s*\d{3,6}\b[^.!?\n<]*[.!?]?/gi, '');
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/\s+([,.;])/g, '$1');
  s = s.replace(/<p>\s*<\/p>/gi, '');
  return s.trim();
}

module.exports = {
  WINDOW_MS: WINDOW_MS,
  roundMoney: roundMoney,
  buyerTotal: buyerTotal,
  identityTokens: identityTokens,
  groundPrice: groundPrice,
  applyGroundedPrice: applyGroundedPrice,
  enforceCeiling: enforceCeiling,
  parseInsightsSales: parseInsightsSales,
  parseBrowseActives: parseBrowseActives,
  parseSoldSearchHtml: parseSoldSearchHtml,
  compSearchQuery: compSearchQuery,
  compSearchQueries: compSearchQueries,
  soldPageBlock: soldPageBlock,
  soldPageEmptyKind: soldPageEmptyKind,
  lookupReason: lookupReason,
  compsHtml: compsHtml,
  mainDeviceQuery: mainDeviceQuery,
  accessoryMismatch: accessoryMismatch,
  stripInventoryStickers: stripInventoryStickers
};
