'use strict';
// Sales Intel: read-only analytics over files already on disk (sold-history.json, active-listings.json, saved listing records).
// Pure: no file reads, no network, nothing written. server.js hands in the data and sends back what this returns.
//
//   Tab 1  Category and value scorecard      Tab 2  Repeat items and timing
//   Tab 3  Repeat-buyer directory            Tab 4  Price vs speed and stale listings
//
// All times are Pacific (America/Los_Angeles). Sale rows come from xrt-price-engine (one row per order line: unit_price, qty, lot, sold_at,
// title, tokens, buyer_username, buyer_name).

var engine = require('./xrt-price-engine');
var pricing = require('./xrt-pricing');

var DAY_MS = 86400000;
var TZ = 'America/Los_Angeles';
var DIM_DIVISOR = 139;            // dimensional weight: L x W x H / 139
var DIM_MARGIN_LB = 5;            // flagged only when it is more than this far above the real weight

// ───────────────────────── small helpers ─────────────────────────

function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
function round2(n) { return Math.round(n * 100) / 100; }
function median(list) {
  var a = (list || []).filter(function (x) { return isFinite(x); }).sort(function (x, y) { return x - y; });
  if (!a.length) return 0;
  var m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function pct(part, whole) { return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null; }
function topKeys(counts, n) {
  return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); }).slice(0, n);
}

// ───────────────────────── Pacific time ─────────────────────────

var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var HOUR_BUCKETS = ['6-11 AM', '11 AM-2 PM', '2-6 PM', '6-11 PM', '11 PM-6 AM'];
var ptFormat = null;
function ptParts(iso) {
  var t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!isFinite(t)) return null;
  if (!ptFormat) ptFormat = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hourCycle: 'h23' });
  var p = {};
  ptFormat.formatToParts(new Date(t)).forEach(function (x) { p[x.type] = x.value; });
  var hour = parseInt(p.hour, 10) % 24;
  var weekday = DAY_NAMES.indexOf(p.weekday);
  return { date: p.year + '-' + p.month + '-' + p.day, hour: hour, weekday: weekday, dayName: p.weekday, bucket: hourBucket(hour), weekend: weekday === 0 || weekday === 6 };
}
/** 6-11 AM, 11 AM-2 PM, 2-6 PM, 6-11 PM, 11 PM-6 AM (hour is 0-23 Pacific). */
function hourBucket(hour) {
  if (hour >= 6 && hour < 11) return HOUR_BUCKETS[0];
  if (hour >= 11 && hour < 14) return HOUR_BUCKETS[1];
  if (hour >= 14 && hour < 18) return HOUR_BUCKETS[2];
  if (hour >= 18 && hour < 23) return HOUR_BUCKETS[3];
  return HOUR_BUCKETS[4];
}

// ───────────────────────── categories ─────────────────────────

var CATEGORIES = [
  'Docking Stations', 'POS/Barcode/Gas Station', 'Lab/Medical/Industrial', 'Toughbooks/Rugged', 'Networking/Telecom/VoIP',
  'Printers/Scanners/Toner', 'Laptops/Desktops/Servers', 'Security Cameras', 'Two-Way Radios', 'Power/Adapters/Cables',
  'Components/GPUs/RAM', 'Consumer/Gaming/AV', 'Other'
];
var R = {
  dock: /\b(dock(ing)?|docking station|port replicator|ultrabase|thunderbolt dock|usb[- ]?c dock)\b/i,
  radio: /\b(two[- ]?way|walkie|handheld radio|baofeng|kenwood|icom|vertex standard|motorola (cp|dp|xpr|apx|xts|ht|rdx|sl)\d*|rdx|xts\s?\d)\b/i,
  rugged: /\b(toughbook|toughpad|rugged|getac|durabook|xplore|cf-?\d{2})\b/i,
  camera: /\b(cctv|nvr|dvr|security camera|ip camera|surveillance|poe camera|hikvision|dahua|lorex|swann|dome camera|bullet camera|ptz|axis (communications|p\d|m\d)|unifi protect|camera system)\b/i,
  pos: /\b(pos|point of sale|barcode|bar code|zebra|symbol|datalogic|verifone|ingenico|gilbarco|dresser wayne|wayne dresser|pin ?pad|card reader|cash drawer|receipt printer|label printer|gas pump|fuel dispenser|magtek|handheld terminal|mobile computer|honeywell (scanner|dolphin|eda)|epson tm-?\w+|star (tsp|micronics)|ls\d{4}|ds\d{4}|mc\d{4})\b/i,
  lab: /\b(medical|patient monitor|ekg|ecg|ultrasound|centrifuge|microscope|spectrometer|oscilloscope|laborator(y|ies)|lab equipment|industrial|plc|allen[- ]?bradley|simatic|hmi|multimeter|fluke|tektronix|keysight|agilent|analy[sz]er|incubator|pipette|autoclave|defibrillator|infusion|oximeter|dental|bench power|function generator|signal generator|spectrum)\b/i,
  nintendo: /\b(nintendo switch|switch (lite|oled))\b/i,
  network: /\b(switch|router|access point|firewall|cisco|juniper|ubiquiti|unifi|aruba|netgear|tp-?link|meraki|fortinet|fortigate|sonicwall|poe|voip|ip phone|polycom|yealink|avaya|mitel|grandstream|transceiver|sfp\+?|modem|gateway|patch panel|media converter|pbx|telephone|catalyst|ethernet|wireless ap|network(ing)?)\b/i,
  printer: /\b(printer|laserjet|officejet|inkjet|toner|ink cartridge|scanner|mfp|copier|plotter|fuser|drum unit|imageclass)\b/i,
  power: /\b(ac adapter|dc adapter|power adapter|adapter|adaptor|charger|power supply|psu|ups|battery|batteries|cable|cord|power strip|surge|inverter|transformer|power brick|wall wart|extension cord|power cord)\b/i,
  computer: /\b(laptop|notebook|macbook|chromebook|thinkpad|latitude|elitebook|probook|inspiron|desktop|optiplex|elitedesk|prodesk|thinkcentre|workstation|poweredge|proliant|server|all[- ]?in[- ]?one|mini pc|nuc|thin client|tower|sff|imac|mac mini|precision|zbook|thinkstation|pavilion|vostro|ideapad)\b/i,
  parts: /\b(gpu|graphics card|video card|geforce|radeon|quadro|nvidia|ram|ddr\d|memory|dimm|sodimm|ssd|hdd|hard drive|nvme|motherboard|cpu|processor|xeon|ryzen|heatsink|raid|hba|pcie|nic|cooler)\b/i,
  accessoryOf: /\b(laptop|notebook|desktop|server|macbook|thinkpad|latitude|elitebook|probook|chromebook|workstation|poweredge|proliant|optiplex|elitedesk)\s+(?!with\b|w\/|includes?\b|incl\b|and\b|plus\b)(?:\w+\s+)?(battery|batteries|charger|ac adapter|dc adapter|power adapter|power supply|power cord|adapter|adaptor)\b(?!\s+(included|incl\b|not included))/i,
  consumer: /\b(xbox|playstation|ps[2-5]|nintendo|gaming|console|television|tv|projector|speaker|soundbar|headphones?|receiver|amplifier|turntable|stereo|dslr|gopro|camcorder|drone|oculus|quest|iphone|ipad|tablet|smart ?watch|kindle|alexa|echo dot|roku|fire (tv|stick)|blu-?ray|dvd|vcr|monitor|display|camera)\b/i
};
function firstIndex(re, text) { var m = re.exec(text); return m ? m.index : -1; }
/** One of CATEGORIES. First match in a fixed order wins, except that an adapter/charger and a computer are decided by whichever word comes first in the title. */
function classify(title) {
  var t = String(title == null ? '' : title);
  if (!t.trim()) return 'Other';
  if (R.dock.test(t)) return 'Docking Stations';
  if (R.radio.test(t)) return 'Two-Way Radios';
  if (R.rugged.test(t)) return 'Toughbooks/Rugged';
  if (R.camera.test(t)) return 'Security Cameras';
  if (R.pos.test(t)) return 'POS/Barcode/Gas Station';
  if (R.lab.test(t)) return 'Lab/Medical/Industrial';
  if (R.nintendo.test(t)) return 'Consumer/Gaming/AV';
  if (R.network.test(t)) return 'Networking/Telecom/VoIP';
  if (R.printer.test(t)) return 'Printers/Scanners/Toner';
  if (R.accessoryOf.test(t)) return 'Power/Adapters/Cables';                  // "Laptop Battery", "Server Power Supply": the part, not the machine
  var pw = firstIndex(R.power, t), pc = firstIndex(R.computer, t);
  if (pw >= 0 && (pc < 0 || pw < pc)) return 'Power/Adapters/Cables';          // "AC Adapter for Dell Latitude" is an adapter
  if (pc >= 0) return 'Laptops/Desktops/Servers';                              // "Latitude 7490 with charger" is a laptop
  if (R.parts.test(t)) return 'Components/GPUs/RAM';
  if (R.consumer.test(t)) return 'Consumer/Gaming/AV';
  return 'Other';
}

// ───────────────────────── value tiers ─────────────────────────

var TIERS = [
  { label: 'Under $20', max: 20 }, { label: '$20-$39', max: 40 }, { label: '$40-$99', max: 100 }, { label: '$100-$249', max: 250 }, { label: '$250+', max: Infinity }
];
/** The tier label for an order value in dollars. */
function valueTier(amount) {
  var a = num(amount);
  for (var i = 0; i < TIERS.length; i++) if (a < TIERS[i].max) return TIERS[i].label;
  return TIERS[TIERS.length - 1].label;
}

// ───────────────────────── sale rows ─────────────────────────

/** The product model of a sale: first model token with CPU names cut out (so "i5-1135G7" never beats "Latitude 5520"). '' when none. */
var SPEC_TOKEN = /^\d+(gb|tb|mb|kb|w|v|a|ghz|mhz|mah|hz|rpm|p|k|in|mm|cm|ft|pack|ct|pcs)$/;       // 16GB, 256GB, 65W, 1080P: a size, not a model
function modelOf(sale) {
  var title = engine.stripCpu(sale && sale.title);
  var pick = function (list) { return (list || []).filter(function (t) { return t && !SPEC_TOKEN.test(String(t)); })[0] || ''; };
  return pick(pricing.identityTokens({ listing: { title: title } })) || pick(sale && sale.tokens);
}
function buyerKey(sale) {
  var u = String((sale && sale.buyer_username) || '').trim();
  if (u) return u.toLowerCase();
  var n = String((sale && sale.buyer_name) || '').trim();
  return n ? 'name:' + n.toLowerCase() : '';
}
/** Sale rows with what the tabs need worked out once. Rows with no usable date or price are left out. */
function prepareSales(salesObj) {
  var out = [];
  Object.keys(salesObj || {}).forEach(function (k) {
    var s = salesObj[k];
    if (!s || typeof s !== 'object') return;
    var t = Date.parse(s.sold_at);
    var unit = num(s.unit_price), qty = Math.max(1, parseInt(s.qty, 10) || 1);
    if (!isFinite(t) || !(unit > 0)) return;
    var pt = ptParts(t);
    out.push({
      key: String(s.key || k), orderId: String(s.orderId || ''), sku: String(s.sku || ''), itemId: String(s.itemId || ''), title: String(s.title || ''),
      t: t, pt: pt, unit: unit, qty: qty, total: round2(unit * qty), lot: Math.max(1, parseInt(s.lot, 10) || 1),
      category: classify(s.title), model: modelOf(s), buyer: buyerKey(s),
      buyer_username: String(s.buyer_username || ''), buyer_name: String(s.buyer_name || '')
    });
  });
  return out;
}
/** buyer key -> number of distinct orders (all time). Repeat buyer = 2 or more. */
function buyerOrderCounts(rows) {
  var seen = {};
  rows.forEach(function (r) { if (!r.buyer) return; (seen[r.buyer] = seen[r.buyer] || {})[r.orderId || r.key] = 1; });
  var counts = {};
  Object.keys(seen).forEach(function (b) { counts[b] = Object.keys(seen[b]).length; });
  return counts;
}

// ───────────────────────── Tab 1: category and value scorecard ─────────────────────────

var RANGES = { all: 730, d90: 90, d30: 30 };
function inRange(rows, now, days) { var from = now - days * DAY_MS; return rows.filter(function (r) { return r.t >= from && r.t <= now + DAY_MS; }); }
function scorecard(rows, buyerCounts) {
  var cats = {};
  CATEGORIES.forEach(function (c) { cats[c] = []; });
  rows.forEach(function (r) { cats[r.category].push(r); });
  var list = CATEGORIES.map(function (c) {
    var rs = cats[c], totals = rs.map(function (r) { return r.total; });
    var known = rs.filter(function (r) { return r.buyer; });
    var repeat = known.filter(function (r) { return buyerCounts[r.buyer] >= 2; });
    var revenue = totals.reduce(function (a, b) { return a + b; }, 0);
    return { category: c, count: rs.length, revenue: round2(revenue), avg: rs.length ? round2(revenue / rs.length) : 0, median: round2(median(totals)),
      under25_pct: pct(totals.filter(function (x) { return x < 25; }).length, rs.length),
      repeat_buyer_pct: known.length ? pct(repeat.length, known.length) : null };
  }).sort(function (a, b) { return b.revenue - a.revenue || (a.category < b.category ? -1 : 1); });
  function group(rs) { var rev = rs.reduce(function (a, r) { return a + r.total; }, 0); return { count: rs.length, revenue: round2(rev), avg: rs.length ? round2(rev / rs.length) : 0 }; }
  // value tiers are by order (all lines of one order added up)
  var orders = {};
  rows.forEach(function (r) { var id = r.orderId || r.key; orders[id] = (orders[id] || 0) + r.total; });
  var tierMap = {};
  TIERS.forEach(function (t) { tierMap[t.label] = { label: t.label, orders: 0, revenue: 0 }; });
  Object.keys(orders).forEach(function (id) { var t = tierMap[valueTier(orders[id])]; t.orders++; t.revenue += orders[id]; });
  var totalRevenue = rows.reduce(function (a, r) { return a + r.total; }, 0);
  return {
    totals: { count: rows.length, revenue: round2(totalRevenue), orders: Object.keys(orders).length, buyers_known: rows.filter(function (r) { return r.buyer; }).length },
    categories: list,
    lots_vs_singles: { lots: group(rows.filter(function (r) { return r.lot > 1; })), singles: group(rows.filter(function (r) { return r.lot <= 1; })) },
    tiers: TIERS.map(function (t) { var x = tierMap[t.label]; return { label: x.label, orders: x.orders, revenue: round2(x.revenue), pct_orders: pct(x.orders, Object.keys(orders).length) }; })
  };
}

// ───────────────────────── Tab 2: repeat items and timing ─────────────────────────

function timingOf(rows) {
  var days = {}, buckets = {}, weekend = 0;
  DAY_NAMES.forEach(function (d) { days[d] = 0; });
  HOUR_BUCKETS.forEach(function (b) { buckets[b] = 0; });
  rows.forEach(function (r) { if (!r.pt) return; days[r.pt.dayName]++; buckets[r.pt.bucket]++; if (r.pt.weekend) weekend++; });
  var n = rows.length;
  return { weekday_pct: pct(n - weekend, n), weekend_pct: pct(weekend, n), days: days, hours: buckets,
    peak_days: topKeys(days, 2).filter(function (d) { return days[d] > 0; }), peak_hours: topKeys(buckets, 2).filter(function (b) { return buckets[b] > 0; }) };
}
function buyerLabel(r) { return r.buyer_username || r.buyer_name || ''; }
function repeatModels(rows, limit) {
  var by = {};
  rows.forEach(function (r) { if (r.model) (by[r.model] = by[r.model] || []).push(r); });
  var out = Object.keys(by).filter(function (m) { return by[m].length >= 2; }).map(function (m) {
    var rs = by[m].slice().sort(function (a, b) { return b.t - a.t; });
    var prices = rs.map(function (r) { return r.unit; });
    var buyers = {};
    rs.forEach(function (r) { if (r.buyer) { var b = buyers[r.buyer] = buyers[r.buyer] || { buyer: buyerLabel(r), count: 0, spend: 0 }; b.count++; b.spend += r.total; } });
    var timing = timingOf(rs);
    return { model: m, title: rs[0].title, category: rs[0].category, count: rs.length, revenue: round2(rs.reduce(function (a, r) { return a + r.total; }, 0)),
      min: round2(Math.min.apply(null, prices)), median: round2(median(prices)), max: round2(Math.max.apply(null, prices)),
      weekday_pct: timing.weekday_pct, weekend_pct: timing.weekend_pct, peak_days: timing.peak_days, peak_hours: timing.peak_hours, days: timing.days, hours: timing.hours,
      last_sold: rs[0].pt ? rs[0].pt.date : '',
      top_buyers: Object.keys(buyers).map(function (k) { return buyers[k]; }).filter(function (b) { return b.count >= 2; })
        .sort(function (a, b) { return b.count - a.count || b.spend - a.spend; }).slice(0, 5).map(function (b) { return { buyer: b.buyer, count: b.count, spend: round2(b.spend) }; }) };
  }).sort(function (a, b) { return b.revenue - a.revenue || b.count - a.count || (a.model < b.model ? -1 : 1); });
  return limit ? out.slice(0, limit) : out;
}

// ───────────────────────── Tab 3: repeat-buyer directory ─────────────────────────

function repeatBuyers(rows, limit) {
  var by = {};
  rows.forEach(function (r) { if (r.buyer) (by[r.buyer] = by[r.buyer] || []).push(r); });
  var out = Object.keys(by).map(function (b) {
    var rs = by[b].slice().sort(function (a, c) { return c.t - a.t; });
    var orderIds = {};
    rs.forEach(function (r) { orderIds[r.orderId || r.key] = 1; });
    return { rs: rs, orders: Object.keys(orderIds).length };
  }).filter(function (b) { return b.orders >= 2; }).map(function (b) {
    var rs = b.rs, cats = {};
    rs.forEach(function (r) { cats[r.category] = (cats[r.category] || 0) + 1; });
    var named = rs.filter(function (r) { return r.buyer_name; })[0], user = rs.filter(function (r) { return r.buyer_username; })[0];
    var timing = timingOf(rs);
    return { buyer_username: user ? user.buyer_username : '', buyer_name: named ? named.buyer_name : '', orders: b.orders, items: rs.length,
      spend: round2(rs.reduce(function (a, r) { return a + r.total; }, 0)), last_purchase: rs[0].pt ? rs[0].pt.date : '', first_purchase: rs[rs.length - 1].pt ? rs[rs.length - 1].pt.date : '',
      top_categories: topKeys(cats, 3), sample_titles: rs.slice(0, 3).map(function (r) { return r.title; }),
      usual_days: timing.peak_days, usual_hours: timing.peak_hours, days: timing.days, hours: timing.hours };
  }).sort(function (a, b) { return b.spend - a.spend || b.orders - a.orders; });
  return limit ? out.slice(0, limit) : out;
}

// ───────────────────────── Tab 4: price vs speed and stale listings ─────────────────────────

/** "15x12x4" or "15 x 12 x 4 in" -> [15,12,4], else null. */
function parseBox(text) {
  var m = String(text == null ? '' : text).match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i);
  return m ? [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])] : null;
}
/** Actual weight in pounds from what a saved record knows: listed weight (lbs or oz), else shipping_weight (ounces). null when unknown. */
function actualLbs(extra) {
  if (!extra) return null;
  var w = num(extra.listed_weight), unit = String(extra.listed_weight_unit || 'lbs').toLowerCase();
  if (w > 0) return unit.indexOf('oz') === 0 || unit.indexOf('ounce') === 0 ? w / 16 : w;
  var sw = num(extra.shipping_weight);
  return sw > 0 ? sw / 16 : null;
}
/** Dimensional-weight check: L x W x H / 139 more than 5 lb above the real weight. */
function dimWeight(box, lbs) {
  var dims = Array.isArray(box) ? box : parseBox(box);
  if (!dims) return { dim_lbs: null, flag: false };
  var dim = dims[0] * dims[1] * dims[2] / DIM_DIVISOR;
  return { dim_lbs: round2(dim), flag: lbs != null && dim > lbs + DIM_MARGIN_LB };
}
function skuFolder(sku) { return String(sku || '').split('-')[0]; }

/**
 * activeItems: active-listings.json items. records: saved listing rows { sku, custom_sku, itemId, title, published_price, suggested_price,
 * listed_at, box, listed_weight, listed_weight_unit, shipping_weight }. salesRows: prepared sales. opts.skip(sku) leaves a SKU out (protected).
 */
function priceVsSpeed(activeItems, records, salesRows, now, opts) {
  opts = opts || {};
  var skip = typeof opts.skip === 'function' ? opts.skip : function () { return false; };
  var recBySku = {}, recByItem = {};
  (records || []).forEach(function (r) {
    if (!r || typeof r !== 'object') return;
    [r.sku, r.custom_sku].forEach(function (s) { if (s) recBySku[String(s).toLowerCase()] = r; if (s) recBySku[skuFolder(s).toLowerCase()] = recBySku[skuFolder(s).toLowerCase()] || r; });
    if (r.itemId) recByItem[String(r.itemId)] = r;
  });
  var findRec = function (item) { return recByItem[String(item.itemId || '')] || recBySku[String(item.sku || '').toLowerCase()] || recBySku[skuFolder(item.sku).toLowerCase()] || null; };

  var stale = (activeItems || []).filter(function (it) { return it && !skip(it.sku) && !skip(skuFolder(it.sku)); }).map(function (it) {
    var start = Date.parse(it.startTime);
    var days = isFinite(start) ? Math.max(0, Math.floor((now - start) / DAY_MS)) : null;
    var rec = findRec(it) || null;
    var box = rec && parseBox(rec.box), lbs = rec ? actualLbs(rec) : null, dw = dimWeight(box, lbs);
    return { itemId: String(it.itemId || ''), sku: String(it.sku || ''), title: String(it.title || ''), price: num(it.price), original_price: num(it.originalPrice) || num(it.price),
      watchers: parseInt(it.watchers, 10) || 0, days_active: days, bucket: days == null ? '' : days >= 90 ? '90+' : days >= 60 ? '60+' : days >= 30 ? '30+' : 'under 30',
      box: box ? box.join('x') : '', actual_lbs: lbs == null ? null : round2(lbs), dim_lbs: dw.dim_lbs, dim_flag: dw.flag, has_record: !!rec };
  }).sort(function (a, b) { return (b.days_active == null ? -1 : b.days_active) - (a.days_active == null ? -1 : a.days_active) || b.price - a.price; });
  var buckets = { '30+': 0, '60+': 0, '90+': 0 };
  stale.forEach(function (r) { if (r.days_active >= 30) buckets['30+']++; if (r.days_active >= 60) buckets['60+']++; if (r.days_active >= 90) buckets['90+']++; });

  // app-listed items that have sold: asking price vs sold price, and how long it took
  var sold = [];
  var seen = {};
  (salesRows || []).forEach(function (s) {
    if (skip(s.sku) || skip(skuFolder(s.sku))) return;
    var rec = recByItem[s.itemId] || recBySku[String(s.sku).toLowerCase()] || recBySku[skuFolder(s.sku).toLowerCase()];
    if (!rec || seen[s.key]) return;
    seen[s.key] = 1;
    var asking = num(rec.published_price) || num(rec.suggested_price);
    var listed = Date.parse(rec.listed_at);
    sold.push({ sku: String(rec.sku || s.sku), title: s.title, asking: asking > 0 ? round2(asking) : null, sold: s.unit, discount_pct: asking > 0 ? Math.round(((asking - s.unit) / asking) * 1000) / 10 : null,
      days_to_sell: isFinite(listed) && s.t >= listed ? Math.round((s.t - listed) / DAY_MS) : null, sold_date: s.pt ? s.pt.date : '' });
  });
  sold.sort(function (a, b) { return String(b.sold_date).localeCompare(String(a.sold_date)); });
  var withDisc = sold.filter(function (x) { return x.discount_pct != null; });
  return { active_count: stale.length, buckets: buckets, dim_flag_count: stale.filter(function (r) { return r.dim_flag; }).length, stale: stale,
    sold_matches: sold, sold_summary: { count: sold.length, avg_discount_pct: withDisc.length ? Math.round(withDisc.reduce(function (a, x) { return a + x.discount_pct; }, 0) / withDisc.length * 10) / 10 : null,
      median_days_to_sell: median(sold.filter(function (x) { return x.days_to_sell != null; }).map(function (x) { return x.days_to_sell; })) || null } };
}

// ───────────────────────── the whole summary ─────────────────────────

/**
 * input: { sales: { key: row }, activeItems: [], records: [], now, skip(sku) }.
 * Missing or empty inputs give empty tabs, never an error.
 */
function buildSummary(input) {
  input = input || {};
  var now = input.now || Date.now();
  var skip = typeof input.skip === 'function' ? input.skip : function () { return false; };
  var rows = prepareSales(input.sales).filter(function (r) { return !skip(r.sku) && !skip(skuFolder(r.sku)); });
  var counts = buyerOrderCounts(rows);
  var sc = {};
  Object.keys(RANGES).forEach(function (k) { sc[k] = scorecard(inRange(rows, now, RANGES[k]), counts); });
  var times = rows.map(function (r) { return r.t; });
  return {
    generated_at: new Date(now).toISOString(), timezone: TZ,
    data: { sales: rows.length, from: times.length ? ptParts(Math.min.apply(null, times)).date : '', to: times.length ? ptParts(Math.max.apply(null, times)).date : '',
      with_buyer: rows.filter(function (r) { return r.buyer; }).length },
    categories: CATEGORIES, day_names: DAY_NAMES, hour_buckets: HOUR_BUCKETS,
    scorecard: sc,
    models: repeatModels(rows, 600),
    buyers: repeatBuyers(rows, 600),
    stale: priceVsSpeed(input.activeItems, input.records, rows, now, { skip: skip })
  };
}

// ───────────────────────── the page ─────────────────────────

var CLIENT = [
  'var DATA=null,TAB="t1",RANGE="all";',
  'function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e;}',
  'function money(n){return n==null?"-":"$"+Number(n).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});}',
  'function pc(n){return n==null?"n/a":n+"%";}',
  'function table(head,rows){var t=el("table"),h=el("tr");head.forEach(function(x){h.appendChild(el("th",null,x));});t.appendChild(h);rows.forEach(function(r){var tr=el("tr");r.forEach(function(c){tr.appendChild(el("td",null,c));});t.appendChild(tr);});var w=el("div","wrap");w.appendChild(t);return w;}',
  'function empty(msg){return el("p","empty",msg);}',
  'function view(){return document.getElementById("view");}',
  'function t1(v){var s=DATA.scorecard[RANGE];var bar=el("p");var sel=el("select");[["all","All 2 years"],["d90","Last 90 days"],["d30","Last 30 days"]].forEach(function(o){var op=el("option",null,o[1]);op.value=o[0];if(o[0]===RANGE)op.selected=true;sel.appendChild(op);});sel.onchange=function(){RANGE=sel.value;render();};bar.appendChild(el("label",null,"Range: "));bar.appendChild(sel);v.appendChild(bar);',
  'if(!s.totals.count){v.appendChild(empty("No sales in this range."));return;}',
  'v.appendChild(el("p",null,s.totals.count+" sales, "+s.totals.orders+" orders, "+money(s.totals.revenue)+" ("+DATA.data.from+" to "+DATA.data.to+", Pacific time)."));',
  'v.appendChild(table(["Category","Revenue","Sales","Avg $","Median $","Under $25","Repeat buyers"],s.categories.filter(function(c){return c.count>0;}).map(function(c){return [c.category,money(c.revenue),c.count,money(c.avg),money(c.median),pc(c.under25_pct),pc(c.repeat_buyer_pct)];})));',
  'v.appendChild(el("h3",null,"Lots vs singles"));v.appendChild(table(["","Sales","Revenue","Avg $"],[["Lots",s.lots_vs_singles.lots.count,money(s.lots_vs_singles.lots.revenue),money(s.lots_vs_singles.lots.avg)],["Singles",s.lots_vs_singles.singles.count,money(s.lots_vs_singles.singles.revenue),money(s.lots_vs_singles.singles.avg)]]));',
  'v.appendChild(el("h3",null,"Order value"));v.appendChild(table(["Tier","Orders","% of orders","Revenue"],s.tiers.map(function(t){return [t.label,t.orders,pc(t.pct_orders),money(t.revenue)];})));',
  'v.appendChild(el("p","note","Under $25 is the share of sales whose line total is under $25. Repeat buyers is the share of sales (with a known buyer) from a buyer with 2 or more orders."));}',
  'function filt(list,q,keys){q=(q||"").toLowerCase().trim();if(!q)return list;return list.filter(function(x){return keys.some(function(k){return String(x[k]==null?"":x[k]).toLowerCase().indexOf(q)>=0;});});}',
  'var Q2="",S2="revenue",Q3="";',
  'function t2(v){var bar=el("p");var q=el("input");q.type="search";q.placeholder="Search model or title";q.value=Q2;q.oninput=function(){Q2=q.value;list();};var so=el("select");[["revenue","Sort by revenue"],["count","Sort by sale count"]].forEach(function(o){var op=el("option",null,o[1]);op.value=o[0];if(o[0]===S2)op.selected=true;so.appendChild(op);});so.onchange=function(){S2=so.value;list();};bar.appendChild(q);bar.appendChild(so);v.appendChild(bar);var box=el("div");v.appendChild(box);',
  'function list(){box.textContent="";var rows=filt(DATA.models,Q2,["model","title","category"]).slice().sort(function(a,b){return b[S2]-a[S2]||b.count-a.count;});if(!DATA.models.length){box.appendChild(empty("No model has sold twice yet."));return;}if(!rows.length){box.appendChild(empty("No match."));return;}',
  'rows.slice(0,200).forEach(function(m){var d=el("div","card");d.appendChild(el("h4",null,m.model+"  -  "+m.title));d.appendChild(el("p",null,m.count+" sales, "+money(m.revenue)+" | min "+money(m.min)+", median "+money(m.median)+", max "+money(m.max)+" | last sold "+m.last_sold+" | "+m.category));d.appendChild(el("p",null,"Weekdays "+pc(m.weekday_pct)+" / weekends "+pc(m.weekend_pct)+" | peak days: "+(m.peak_days.join(", ")||"-")+" | peak hours (PT): "+(m.peak_hours.join(", ")||"-")));d.appendChild(el("p",null,"Repeat buyers: "+(m.top_buyers.length?m.top_buyers.map(function(b){return b.buyer+" x"+b.count;}).join(", "):"none yet")));box.appendChild(d);});if(rows.length>200)box.appendChild(el("p","note","Showing the first 200. Search to narrow."));}list();}',
  'function t3(v){var bar=el("p");var q=el("input");q.type="search";q.placeholder="Search buyer, name, category or item";q.value=Q3;q.oninput=function(){Q3=q.value;list();};bar.appendChild(q);v.appendChild(bar);var box=el("div");v.appendChild(box);',
  'function list(){box.textContent="";if(!DATA.data.with_buyer){box.appendChild(empty("No buyer names saved yet. Run \\"Read the last 2 years of XRT sales\\" in Settings to fill them in."));return;}if(!DATA.buyers.length){box.appendChild(empty("No buyer has ordered twice yet."));return;}var rows=DATA.buyers.map(function(b){return Object.assign({},b,{_t:b.top_categories.join(" ")+" "+b.sample_titles.join(" ")});});rows=filt(rows,Q3,["buyer_username","buyer_name","_t"]);if(!rows.length){box.appendChild(empty("No match."));return;}',
  'rows.slice(0,300).forEach(function(b){var d=el("div","card");d.appendChild(el("h4",null,(b.buyer_username||"(no username)")+(b.buyer_name?"  -  "+b.buyer_name:"")));d.appendChild(el("p",null,b.orders+" orders, "+b.items+" items, "+money(b.spend)+" | last purchase "+b.last_purchase+" (PT)"));d.appendChild(el("p",null,"Buys: "+(b.top_categories.join(", ")||"-")+" | usually "+(b.usual_days.join(", ")||"-")+", "+(b.usual_hours.join(", ")||"-")+" (PT)"));d.appendChild(el("p","note",b.sample_titles.join(" | ")));box.appendChild(d);});}list();}',
  'var MIN4=30;',
  'function t4(v){var s=DATA.stale;var bar=el("p");var sel=el("select");[[30,"30+ days"],[60,"60+ days"],[90,"90+ days"]].forEach(function(o){var op=el("option",null,o[1]);op.value=o[0];if(o[0]===MIN4)op.selected=true;sel.appendChild(op);});sel.onchange=function(){MIN4=Number(sel.value);render();};bar.appendChild(el("label",null,"Show listings active "));bar.appendChild(sel);v.appendChild(bar);',
  'v.appendChild(el("p",null,s.active_count+" active listings. 30+ days: "+s.buckets["30+"]+", 60+: "+s.buckets["60+"]+", 90+: "+s.buckets["90+"]+". Box may be a blocker (dimensional weight over actual + 5 lb): "+s.dim_flag_count+"."));',
  'if(!s.active_count){v.appendChild(empty("No active listings saved yet. Open Stale stock once to save them."));}else{var rows=s.stale.filter(function(r){return r.days_active!=null&&r.days_active>=MIN4;});if(!rows.length)v.appendChild(empty("Nothing has been listed that long."));else v.appendChild(table(["Item","Days","Price","Watchers","Box","Actual lb","Dim lb","Box flag"],rows.slice(0,300).map(function(r){return [r.title+" ("+r.sku+")",r.days_active,money(r.price),r.watchers,r.box||"-",r.actual_lbs==null?"-":r.actual_lbs,r.dim_lbs==null?"-":r.dim_lbs,r.dim_flag?"CHECK BOX":""];})));}',
  'v.appendChild(el("h3",null,"Asking price vs sold price (items listed from this app)"));if(!s.sold_matches.length){v.appendChild(empty("No sold item matches a saved listing yet. This fills in as app-listed items sell."));}else{v.appendChild(el("p",null,s.sold_summary.count+" matches"+(s.sold_summary.avg_discount_pct!=null?", average discount "+s.sold_summary.avg_discount_pct+"%":"")+(s.sold_summary.median_days_to_sell!=null?", median "+s.sold_summary.median_days_to_sell+" days to sell":"")+"."));v.appendChild(table(["Item","Asking","Sold","Discount","Days to sell","Sold (PT)"],s.sold_matches.slice(0,300).map(function(r){return [r.title+" ("+r.sku+")",r.asking==null?"-":money(r.asking),money(r.sold),r.discount_pct==null?"-":r.discount_pct+"%",r.days_to_sell==null?"-":r.days_to_sell,r.sold_date];})));}}',
  'function render(){var v=view();v.textContent="";if(!DATA){return;}[["t1","Categories"],["t2","Repeat items"],["t3","Repeat buyers"],["t4","Price vs speed"]].forEach(function(t){var b=document.getElementById(t[0]);if(b)b.className=TAB===t[0]?"tab on":"tab";});',
  '({t1:t1,t2:t2,t3:t3,t4:t4})[TAB](v);}',
  '["t1","t2","t3","t4"].forEach(function(id){document.getElementById(id).onclick=function(){TAB=id;render();};});',
  'fetch("/api/intel/summary",{credentials:"same-origin"}).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();}).then(function(d){DATA=d;render();}).catch(function(e){view().textContent="";view().appendChild(empty("Could not load the numbers ("+e.message+"). Reload the page."));});'
].join('\n');

function pageHtml() {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sales Intel</title>'
    + '<style>body{font-family:Arial,sans-serif;margin:0;background:#f4f4f4;color:#222}.page{max-width:1000px;margin:0 auto;padding:16px}'
    + '.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.tab{padding:10px 14px;border:none;border-radius:6px;background:#455a64;color:#fff;font-size:15px;font-weight:bold;cursor:pointer}.tab.on{background:#1565c0}'
    + '.wrap{overflow-x:auto;background:#fff;border-radius:8px;margin:8px 0}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}th{background:#eceff1}'
    + '.card{background:#fff;border-radius:8px;padding:10px 12px;margin:8px 0}.card h4{margin:0 0 6px}.card p{margin:4px 0;font-size:14px}.note{color:#666;font-size:13px}.empty{background:#fff;border-radius:8px;padding:14px;color:#555}'
    + 'input,select{padding:10px;font-size:15px;margin:0 8px 8px 0}</style></head><body><div class="page">'
    + '<p style="margin:0 0 10px;"><a href="/settings">Back to Settings</a> &middot; <a href="/listings2">Back to listings</a></p><h1>Sales Intel</h1>'
    + '<p class="note">Read only. Built from XRT\'s own saved sales and listings. Times are Pacific.</p>'
    + '<div class="tabs"><button class="tab on" id="t1" type="button">Categories</button><button class="tab" id="t2" type="button">Repeat items</button>'
    + '<button class="tab" id="t3" type="button">Repeat buyers</button><button class="tab" id="t4" type="button">Price vs speed</button></div>'
    + '<div id="view"><p class="empty">Loading...</p></div><script>' + CLIENT + '</script></div></body></html>';
}

module.exports = {
  CATEGORIES: CATEGORIES, TIERS: TIERS, HOUR_BUCKETS: HOUR_BUCKETS, DAY_NAMES: DAY_NAMES, TZ: TZ,
  classify: classify, valueTier: valueTier, ptParts: ptParts, hourBucket: hourBucket, modelOf: modelOf, prepareSales: prepareSales,
  buyerOrderCounts: buyerOrderCounts, scorecard: scorecard, repeatModels: repeatModels, repeatBuyers: repeatBuyers,
  parseBox: parseBox, actualLbs: actualLbs, dimWeight: dimWeight, priceVsSpeed: priceVsSpeed, buildSummary: buildSummary, pageHtml: pageHtml, CLIENT: CLIENT
};
