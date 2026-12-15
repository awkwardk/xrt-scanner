'use strict';
// Suggested prices from real sold comps. No network and no disk.
// A sold comp's value is the item price plus shipping (free shipping is 0).
// The suggested price is never above the highest relevant sold total unless
// a person has already overridden it.
// With no sold comps, the model's estimate is kept. Active asks are stored
// and shown, and they do not lower the price.

var WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
var OWN_WINDOW_MS = 730 * 24 * 60 * 60 * 1000;   // XRT's own sold history (Fulfillment getOrders) reaches back two years
var PARTS_OF_WORKING = 0.70;
// Active asks this far under the model estimate are not the item.
var FAR_BELOW = 0.35;
var LOT_UNDER = 0.05;
var LOT_DISCOUNT = 0.10;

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
  // A network-gear model code that is all capital letters (UDR, UAP, USG) is the model when it is the item's Model specific. Whole words only, and the
  // comps still have to carry the brand (xrt-price-engine brandOk), so a three-letter code never matches another maker's sale.
  var specModel = String(spec.Model || '').trim();
  if(/^[A-Z]{3,6}$/.test(specModel)) found[specModel.toLowerCase()] = 1;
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
function withinWindow(soldDate, now, windowMs){
  var t = parseSoldDate(soldDate);
  if(t == null) return false;
  var end = Number(now) || Date.now();
  return t >= (end - (windowMs || WINDOW_MS)) && t <= (end + 36 * 60 * 60 * 1000);
}
// A sale with no condition id or text can still say "NOS", "New Old Stock", "Factory Sealed", "Sealed", "Brand New" or "New Open Box" in its title.
// "unsealed" and "not sealed" do not count. Returns the words found (upper case), or '' when the title says nothing.
function titleConditionHint(title){
  var t = String(title || '');
  // not new: "not sealed", "not factory sealed", "unsealed", "never sealed", and anything that says it was used, opened or refurbished
  if(/\b(not|never|isn'?t|no\s+longer|was|un-?)\s*(?:\w+\s+)?(?:factory\s+)?sealed\b|\bunsealed\b|\b(used|pre-?owned|refurbished|opened|seal\s+broken|broken\s+seal)\b/i.test(t)) return '';
  if(/\bNOS\b/.test(t)) return 'NOS';                                                  // upper case only: "Nos" is not New Old Stock
  var m = t.match(/\b(new\s+old\s+stock|factory\s+sealed|sealed(?!\s+(?:lead|unit|beam|bearings?|enclosure|connectors?|switch|battery|batteries|cells?|relays?))|brand\s+new|new\s+open\s+box)\b/i);
  return m ? m[1].replace(/\s+/g, ' ').toUpperCase() : '';
}
// XRT's own sold history leaves the condition blank on eBay New items. A blank own sale whose title does not say used / for parts / parts only /
// as-is can therefore be a New or New Open Box item (it stays usable for used items too, as before).
function blankOwnSaleMaybeNew(comp){
  if(!comp || !comp.ownHistory) return false;
  if(parseInt(comp.conditionId, 10) || String(comp.condition || '').trim()) return false;
  return !/\b(used|pre-?owned|refurbished|for\s+parts|parts\s+only|as[- ]is|not\s+working|untested|tested|damaged|broken|defective|repair|salvage|pulled|scratched|worn|grade\s+[a-d])\b/i.test(String(comp.title || ''));
}
function compFamily(comp){
  var id = parseInt(comp && comp.conditionId, 10);
  var cond = String((comp && comp.condition) || '');
  var title = String((comp && comp.title) || '');
  var blob = (cond + ' ' + title).toLowerCase();
  if(id === 7000 || /\b(for parts|parts only|not working)\b/.test(blob)) return 'parts';
  if(id === 1000 || id === 1500 || /\bnew\b/.test(cond.toLowerCase())) return 'new';
  if(!id && !cond && titleConditionHint(title)) return 'new';
  if(id === 3000 || /\b(used|pre-?owned|refurbished)\b/.test(cond.toLowerCase())) return 'used';
  if(/\b(for parts|parts only)\b/.test(title.toLowerCase())) return 'parts';
  return 'unknown';
}
// What follows a leading "4x" when it is a SPEC count and not a quantity ("4x DDR4", "2x USB-C", "10x optical zoom").
var SPEC_AFTER_MULT_RE = /^(?:usb(?:-?[a-c0-9])*|ddr\d?|hdmi|display\s*port|displayport|dp|optical|zoom|ports?|lan|ethernet|rj-?45|sata|pcie?|pci-?e|gb|tb|mb|ghz|mhz|cores?|cpu|dvi|vga|nvme|m\.?2|slots?|lanes?|bays?|fans?|speakers?|cameras?)\b/i;
var SPEC_BEFORE_TRAILING_X_RE = /(?:\bv\d+|\d+\s*(?:gb|tb|mb|ghz|mhz|w)|\bti|\bsuper|\bxt|\b(?:pcie?|pci-?e|express|slots?|lanes?|link|width|usb|ports?))\s*$/i;
// A CPU, GPU or memory title with a trailing "x2" / "x16" is a spec (cores, lanes, sticks), not a quantity.
var COMPONENT_TITLE_RE = /\b(?:xeon|gtx|rtx|radeon|geforce|quadro|cpu|processor|dimm|sodimm|ddr\d?|ram|gpu|graphics)\b/i;
/** A quantity written as a multiplier: a LEADING "10x Dell ..." / "3x Dell WD19S" / "x10 Dell ...", or a trailing "... x10". Never "2x2", "3x DDR4", a mid-title "2x USB-C". 0 when none. */
function multiplierCount(title){
  var t = String(title || '').trim(), m;
  if((m = t.match(/^(\d{1,3})\s*x\s+(?!\d)(\S[\s\S]*)$/i)) && !SPEC_AFTER_MULT_RE.test(m[2])) return parseInt(m[1], 10) || 0;
  if((m = t.match(/^x\s*(\d{1,3})\s+(?!\d)(\S[\s\S]*)$/i)) && !SPEC_AFTER_MULT_RE.test(m[2])) return parseInt(m[1], 10) || 0;
  if((m = t.match(/^([\s\S]*\S)\s+(?:x\s*(\d{1,3})|(\d{1,3})\s*x)\s*$/i)) && !SPEC_BEFORE_TRAILING_X_RE.test(m[1]) && !COMPONENT_TITLE_RE.test(m[1]) && !/\d(?:\.\d+)?\s*[x\u00d7]\s*\d+(?:\.\d+)?\s*(?:in|inch|cm|mm|ft)?\s*$/i.test(m[1]) && !/(?:^|\s)\d{1,3}(?:\.\d+)?\s*(?:in|inch|cm|mm|ft)?$/i.test(m[1])) return parseInt(m[2] || m[3], 10) || 0;      // not a dimension (12 x 10 x 14, "Box 12 x 10"); a 4-digit model before it ("Latitude 5520 x10") is fine
  return 0;
}
/** How many units the TITLE says: "Lot of N", "Lot N", "N pack" / "N-pack", "set of N", a leading "10x". 0 when it says nothing. */
function lotCount(comp){
  var title = String(comp && comp.title || '');
  var best = 0;
  var take = function(n){ n = parseInt(n, 10) || 0; if(n > best) best = n; };
  var m = title.match(/\b(?:lot|set|pack)s?\s+of\s+(\d+)/i); if(m) take(m[1]);
  if((m = title.match(/\blot\s+(\d{1,3})\b/i))) take(m[1]);                       // "Lot 4 Dell Docking Stations ..."
  if(best > 0) return best;                                                         // "Lot of 2 Dell ... 4 pack cables" is a lot of 2
  if((m = title.match(/\b(\d{1,3})\s*-?\s*packs?\b/i))) take(m[1]);                // "4 pack", "4-pack"
  take(multiplierCount(title));
  return best;
}
/**
 * A lot whose title splits the count across different models ("Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S"): two or more
 * "<count> <model number>" parts with different model numbers. It is not N of one model, so it cannot price a single unit or scale per unit.
 */
var ADAPTER_PART_RE = /^(?:la|da|pa|ha|fa|aa|adp|api|ad)-?\d/i;       // Dell / HP / Lenovo / Apple adapter part numbers (LA90PM130, DA180PM111, PA-10, ADP-65)
function isMixedLot(title){
  var t = String(title || '');
  var re = /\b(\d{1,3})\s+(?:[A-Za-z-]+\s+){0,3}?([A-Za-z]{1,6}\d{2,}[A-Za-z0-9-]*)\b/g, m, models = {}, n = 0;
  while((m = re.exec(t))){
    re.lastIndex = m.index + m[1].length;
    var after = t.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if(ADAPTER_PART_RE.test(m[2]) || /^\s*(?:\w+\s+)?(?:adapters?|adaptors?|chargers?|cords?|cables?|psu|power)\b/i.test(after)) continue;      // "4 DA180PM111 Adapters": the dock's own adapters, not another model
    models[m[2].toLowerCase()] = 1; n++;
  }
  return n >= 2 && Object.keys(models).length >= 2;
}
function isLotComp(comp){
  if(lotCount(comp) > 1) return true;
  if(comp && comp.ownHistory && parseInt(comp.lot, 10) > 1) return true;       // XRT's own sale: the lot size saved with it
  return /\blot of\b|\blots of\b|\bset of\s+\d+|\b\d+\s*-\s*pack\b/i.test(String(comp && comp.title || ''));
}
// How many units a sold comp stands for. An own sale carries the lot size saved with it, but an older cached sale saved with lot 1 can still have
// a multi-unit title, so it is the larger of the two. Any other comp is read from its title.
function compLot(comp){
  var n = parseInt(comp && comp.lot, 10);
  var t = lotCount(comp);
  if(comp && comp.ownHistory && n > 0) return Math.max(n, t);
  return t;
}
// Fan, cable, cover, mount, and the same kind of add-on. A dock that is
// "for Latitude" is still the dock; "fan for WD19S" is not.
var ACCESSORY_TITLE_RE = /\b(fans?|cables?|cords?|covers?|cases?|mounts?|mounting|brackets?|replacements?|faceplates?|bezels?|screws?|stands?|cradles?|holsters?|skins?|sleeves?|heatsinks?|antennas?|latches?)\b/i;
function titleMentionsModelAfterFor(title, tokens){
  var low = String(title || '').toLowerCase();
  var at = low.search(/\bfor\b/);
  if(at < 0 || !tokens || !tokens.length) return false;
  var after = normAlnum(low.slice(at + 3));
  var before = normAlnum(low.slice(0, at));
  for(var i = 0; i < tokens.length; i++){
    if(tokens[i] && after.indexOf(tokens[i]) >= 0 && before.indexOf(tokens[i]) < 0) return true;
  }
  return false;
}
// The item being priced is itself an AC adapter, charger or power supply. Only the head of the title counts: what comes after "with", "w/",
// "includes", "and", "plus" or "+" is something that comes with the item ("Thin Client w/ Power Adapter" is a thin client).
var SUPPLY_WORD_RE = /\b(ac\s*adapters?|ac\/dc\s*adapters?|power\s*adapters?|power\s*supplies|power\s*supply|chargers?|psu)\b/i;
function titleHead(text){
  var t = String(text || '');
  var cut = t.search(/\b(?:with|w\/o|includes?|included|including|incl|plus|and)\b|\bw\/|[+&,;]/i);
  return cut > 0 ? t.slice(0, cut) : t;
}
var DEVICE_WORD_RE = /\b(dock(?:ing)?(?:\s+stations?)?|laptops?|notebooks?|desktops?|monitors?|computers?|servers?|projectors?|printers?|consoles?|switches?|phones?|routers?|tablets?|chromebooks?|macbooks?|thin\s+clients?|ipads?)\b/i;
var BRAND_SPEC_NOISE_RE = /\b(?:dell|hp|hewlett|lenovo|apple|asus|acer|toshiba|samsung|microsoft|sony|lg|msi|razer|compaq|ibm|panasonic|fujitsu|gateway|cisco|netgear|genuine|original|oem|new|lot|of|the|an?|and|with|for|smart|slim|usb|type|c|barrel|universal|power|ac|dc|tip|pin|adapters?|chargers?)\b|\b(?:la|da|pa|ha|fa|aa|adp|api|ad)-?\d[A-Za-z0-9-]*\b|\b\d+(?:\.\d+)?\s*(?:w|v|a|watts?|volts?|amps?)\b|[^A-Za-z0-9]|\b\d+\b/ig;
function isPowerSupplyItem(text){
  var t = String(text || '');
  // "Dell Latitude 5520 i5 8GB AC Adapter Included", "Lenovo T480 Charger Included": the adapter comes with the item, so the item is not the adapter.
  // That needs real item words before it (more than a brand, a wattage and the like), so "Dell 90W AC Adapter Included" is still an adapter.
  var bundled = t.match(/\b(?:ac\s*adapters?|ac\/dc\s*adapters?|power\s*adapters?|power\s*supplies|power\s*supply|chargers?|psu)\s+(?:is\s+|are\s+)?(?:included|incl\.?)\b/i);
  if(bundled){
    var before = t.slice(0, bundled.index);
    if(DEVICE_WORD_RE.test(before) || String(before).replace(BRAND_SPEC_NOISE_RE, '').trim().length > 0) t = before;
  }
  return SUPPLY_WORD_RE.test(titleHead(t));
}
// For an adapter listing a cord or "w/ Power Cords" is part of the product. A cord or cable sold on its own is an add-on, and so is anything
// that is not the maker's own (replacement, compatible, aftermarket, generic, clone, universal).
var ACCESSORY_TITLE_PS_RE = /\b(fans?|covers?|cases?|mounts?|mounting|brackets?|faceplates?|bezels?|screws?|stands?|cradles?|holsters?|skins?|sleeves?|heatsinks?|antennas?|latches?)\b/i;
var NOT_OEM_RE = /\b(replacements?|compatible|aftermarket|generic|clones?|universal|third[- ]party)\b/i;
function powerSupplyAccessory(title){
  var t = String(title || '');
  if(ACCESSORY_TITLE_PS_RE.test(t) || NOT_OEM_RE.test(t)) return true;
  if(/\b(cords?|cables?)\s+only\b|\bonly\s+(an?\s+)?(power\s+)?(cords?|cables?)\b/i.test(t)) return true;       // "Power Cord Only", "Cable only"
  var beforeFor = t.split(/\bfor\b/i)[0];
  if(/\b(cords?|cables?)\b/i.test(beforeFor) && !SUPPLY_WORD_RE.test(beforeFor) && !/\b(adapters?|adaptors?)\b/i.test(beforeFor)) return true;   // "Power Cord for Dell 90W AC Adapter"
  // A cord or cable counts as part of the adapter only when the title says it comes WITH it ("w/ Genuine Dell Power Cord", "with Power Cord", "+ Power Cord",
  // "Power Cord Included"). "AC Adapter Power Cable", "AC Adapter DC Power Jack Cable" and "Charger Cable" are the cable sold on its own.
  // "No Power Cord" / "Power Cord Not Included" only say it is missing: the adapter is still the product.
  var MARK = /\bwith\b|\bw\/|\bw\b|\+|\bplus\b|\bincludes?\b|\bincluding\b|\bincl\b|&|\band\b/i;
  var re = /\b(?:cords?|cables?)\b/ig, m;
  while((m = re.exec(t))){
    var upTo = t.slice(0, m.index);
    var after = t.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if(/\b(?:no|without|w\/o|missing)\s+(?:[\w-]+\s+){0,2}$/i.test(upTo) || /^\s*(?:s\b)?\s*(?:is\s+|are\s+)?(?:not|n't)\s+included/i.test(after)) continue;
    var lastSupply = -1, sm, sre = new RegExp(SUPPLY_WORD_RE.source, 'ig');
    while((sm = sre.exec(upTo))) lastSupply = sm.index + sm[0].length;
    var between = lastSupply >= 0 ? upTo.slice(lastSupply) : upTo;                 // what stands between the adapter words and this cord
    var together = MARK.test(between) || /^\s*(?:s\b)?\s*(?:included|incl\b)/i.test(after);
    if(!together) return true;
  }
  return false;
}
// "Scanner no power supply", "Dock w/o adapter", "Laptop (power supply not included)": the item is sold WITHOUT its supply, so the supply word is not an accessory sale.
var NEGATED_SUPPLY_RE = /\b(?:no|without|w\/o|missing|not including)\s+(?:the\s+|an?\s+|original\s+)?(?:(?:ac|power)\s+)?(?:power\s*supply|power\s*adapters?|ac\s*adapters?|adapters?|adaptors?|chargers?|psu|power\s*cords?)\b|\b(?:power\s*supply|power\s*adapters?|ac\s*adapters?|adapters?|chargers?|psu)\s+(?:is\s+|are\s+)?(?:not\s+included|missing)\b/ig;
function powerSupplyOnly(title){
  var t = String(title || '').replace(NEGATED_SUPPLY_RE, ' ');
  var supply = /\b(power\s*supplies|power\s*supply|power\s*adapters?|ac\s*adapters?|chargers?|psu)\b/i.test(t);
  var adapterOnly = /\b(adapters?|adaptors?)\b/i.test(t) && /\bonly\b/i.test(t);
  if(!supply && !adapterOnly) return false;
  var device = /\b(dock(?:s|ing)?(?:\s+stations?)?|switches?|phones?|laptops?|projectors?|monitors?|routers?|printers?|computers?|servers?|consoles?|scanners?|speakers?|sound\s*bars?|cameras?|tablets?|thin\s+clients?)\b/i.test(t);
  if(device && /\b(with|includes|included|w\/)\b/i.test(t)) return false;
  if(device && !/\b(only|replacement|for)\b/i.test(t)) return false;
  return true;
}
function forModelAddon(title, tokens, powerSupply){
  if(!titleMentionsModelAfterFor(title, tokens)) return false;
  var low = String(title || '').toLowerCase();
  var at = low.search(/\bfor\b/);
  var before = title.slice(0, at);
  if(powerSupply ? powerSupplyAccessory(before) : (ACCESSORY_TITLE_RE.test(before) || powerSupplyOnly(before))) return true;
  if(/\b(parts?|add-?ons?|accessories|modules?|boards?|pcb|kits?|trays?|cadd(?:y|ies)|feet|foot|doors?|lids?|filters?|handles?)\b/i.test(before)) return true;
  if(/\b(replacement|compatible|oem|spare|genuine)\b/i.test(before)) return true;
  return false;
}
// opts.powerSupply: the item priced is itself an adapter / charger / power supply (see isPowerSupplyItem).
function isAccessoryTitle(title, tokens, opts){
  var t = String(title || '');
  if(!t.trim()) return false;
  var ps = !!(opts && opts.powerSupply);
  if(ps){
    if(powerSupplyAccessory(t)) return true;
    return forModelAddon(t, tokens || [], true);
  }
  if(ACCESSORY_TITLE_RE.test(t)) return true;
  if(powerSupplyOnly(t)) return true;
  if(forModelAddon(t, tokens || [], false)) return true;
  return false;
}
function itemIsNew(opts){
  var id = parseInt(opts && opts.conditionId, 10);
  if(id === 1000 || id === 1500) return true;
  return !!(opts && (opts.sealed || opts.isNew));
}
function activeLotOk(comp, opts){
  var lotQty = parseInt(opts && opts.lotQty, 10) || 1;
  var wantLot = !!(opts && opts.isLot) && lotQty > 1;
  if(wantLot) return isLotComp(comp) && lotCount(comp) === lotQty;
  return !isLotComp(comp);
}
// The number the model already produced: per unit, or per unit × lot size,
// or the lot median a bit under (same 5% / 10% the lot pricer uses).
function modelEstimate(opts){
  opts = opts || {};
  var lotQty = parseInt(opts.lotQty, 10) || 1;
  var wantLot = !!opts.isLot && lotQty > 1;
  var unit = roundMoney(opts.unitMedian);
  var lotComp = roundMoney(opts.lotCompMedian);
  var ai = roundMoney(opts.aiPrice);
  if(wantLot && lotComp > 0) return roundMoney(lotComp * (1 - LOT_UNDER));
  if(wantLot && unit > 0) return roundMoney(unit * lotQty * (1 - LOT_DISCOUNT));
  if(unit > 0) return unit;
  return ai;
}
function askGroundedListing(listing){
  listing = listing || {};
  return listing.price_basis === 'no_solds_new_ceiling' || !!listing.price_ask_grounded;
}
function reviewActiveList(rows, bucket, opts, estimate){
  var tokens = (opts && opts.identityTokens) || [];
  var wantsNew = itemIsNew(opts);
  var seen = {};
  var out = [];
  (rows || []).forEach(function(comp){
    if(!comp || !compMatchesIdentity(comp, tokens)) return;
    var total = buyerTotal(comp);
    var key = bucket + '|' + normAlnum(comp.title) + '|' + total;
    if(seen[key]) return;
    seen[key] = 1;
    var reason = '';
    if(!(total > 0)) reason = 'price';
    else if(isAccessoryTitle(comp.title, tokens, opts)) reason = 'accessory';
    else if(!activeLotOk(comp, opts)) reason = 'lot_size';
    else if(estimate > 0 && total < estimate * FAR_BELOW) reason = 'far_below';
    else if(wantsNew && bucket === 'used') reason = 'used_on_new';
    out.push({ comp: comp, bucket: bucket, total: total, kept: !reason, reason: reason });
  });
  return out;
}
function shapeAsk(row){
  var shaped = shapeComp(row.comp);
  shaped.kept = !!row.kept;
  shaped.reject = row.reason || '';
  shaped.bucket = row.bucket;
  return shaped;
}

function relevantSolds(solds, opts){
  opts = opts || {};
  var now = opts.now || Date.now();
  var tokens = opts.identityTokens || [];
  var lotMode = opts.lotMode || (opts.isLot ? 'lot' : 'single');
  return (solds || []).filter(function(comp){
    if(!comp.bySpec && !compMatchesIdentity(comp, tokens)) return false;           // a sale matched by spec (brand + watts + volts + amps) has no model token
    if(!withinWindow(comp.soldDate, now, comp.ownHistory ? OWN_WINDOW_MS : WINDOW_MS)) return false;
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
      model_estimate: 0,
      no_sold_data: false,
      sold_comps: [],
      new_comps: [],
      used_comps: [],
      active_comps: [],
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
    if(family === 'new' && f === 'unknown' && blankOwnSaleMaybeNew(comp)) return true;      // eBay leaves the condition blank on New items
    return f === family;
  }
  var soldOpts = { now: opts.now, identityTokens: opts.identityTokens };
  var singlePool = relevantSolds(opts.solds, Object.assign({ lotMode: 'single' }, soldOpts));
  var lotPool = relevantSolds(opts.solds, Object.assign({ lotMode: 'lot' }, soldOpts)).filter(function(comp){
    if(!wantLot) return false;
    var n = compLot(comp);
    return !n || n === lotQty;
  });
  var lotMatched = lotPool.filter(function(comp){ return usable(comp, familyWant); });
  var singleMatched = singlePool.filter(function(comp){ return usable(comp, familyWant); });
  var useLot = wantLot && lotMatched.length > 0;
  var pool = useLot ? lotPool : singlePool;
  var matched = useLot ? lotMatched : singleMatched;
  // No sale of this lot size and no single sale: lots of OTHER sizes are scaled per unit (price / their lot size).
  var scaledRows = [];
  if(wantLot && !useLot && !singleMatched.length){
    relevantSolds(opts.solds, Object.assign({ lotMode: 'lot' }, soldOpts)).forEach(function(comp){
      var n = compLot(comp);
      if(!(n > 1) || n === lotQty || !usable(comp, familyWant)) return;
      var perUnit = roundMoney(buyerTotal(comp) / n);
      if(!(perUnit > 0)) return;
      scaledRows.push(Object.assign({}, comp, { title: 'Scaled per unit from Lot of ' + n + ': ' + String(comp.title || ''), price: perUnit, shipping: 0, freeShipping: true, scaledFromLot: n }));
    });
    if(scaledRows.length){ pool = scaledRows; matched = scaledRows; }
  }
  var useScaled = scaledRows.length > 0 && matched === scaledRows;
  var working = pool.filter(function(comp){ return compFamily(comp) === 'used' || compFamily(comp) === 'unknown'; });
  var useUnits = wantLot && !useLot && (matched.length > 0 || (partsLike && working.length > 0));
  var shown = matched.map(shapeComp).sort(function(a, b){ return String(b.sold_date).localeCompare(String(a.sold_date)); }).slice(0, 8);
  var totals = matched.map(buyerTotal).filter(function(n){ return n > 0; });
  var high = totals.length ? Math.max.apply(null, totals) : 0;
  var low = totals.length ? Math.min.apply(null, totals) : 0;
  var mid = roundMoney(median(totals));
  var workingTotals = working.map(buyerTotal).filter(function(n){ return n > 0; });
  var lowestWorking = workingTotals.length ? Math.min.apply(null, workingTotals) : 0;

  var estimate = modelEstimate(opts);
  var reviewed = reviewActiveList(opts.activeNew, 'new', opts, estimate).concat(reviewActiveList(opts.activeUsed, 'used', opts, estimate));
  var capRows = reviewed.filter(function(r){
    if(!r.kept || !(r.total > 0)) return false;
    if(itemIsNew(opts)) return r.bucket === 'new';
    return r.bucket === 'used';
  });
  var lowestStrict = 0;
  capRows.forEach(function(r){ if(!lowestStrict || r.total < lowestStrict) lowestStrict = r.total; });
  function askNote(rows){
    var kept = rows.filter(function(r){ return r.kept && r.total > 0; });
    var ignored = rows.filter(function(r){ return r.reason === 'accessory' || r.reason === 'lot_size' || r.reason === 'far_below'; }).length;
    var text = '';
    if(kept.length){
      var totals = kept.map(function(r){ return r.total; });
      var lo = Math.min.apply(null, totals);
      var hi = Math.max.apply(null, totals);
      text += 'Comparable active asks run $' + dollars(lo) + (lo === hi ? '' : (' to $' + dollars(hi))) + ' with shipping. ';
    }
    if(ignored) text += ignored + ' active listing' + (ignored === 1 ? '' : 's') + ' ignored (accessory, wrong lot size, or far below the model estimate). ';
    if(rows.some(function(r){ return r.reason === 'used_on_new'; })) text += 'Used asking prices do not cap a new or sealed item. ';
    if(text) text += 'Those asks did not lower this price. ';
    return text;
  }

  var suggested = 0;
  var ceiling = null;
  var confidence = 'ok';
  var basis = '';
  var note = '';
  var compsReason = '';
  var lookupReason = (opts.lookup && opts.lookup.reason) || '';
  function soldGap(extra){
    var tail = extra || '';
    if(lookupReason === 'lookup_error'){
      return 'Price lookup failed. ' + tail + 'This is not the same as no sales. Low confidence — check this price before listing.';
    }
    if(lookupReason === 'sold_lookup_blocked'){
      return 'Sold lookup blocked. ' + tail + 'This is not the same as no sales. Low confidence — check this price before listing.';
    }
    if((opts.rawSoldCount || 0) > 0){
      return 'Sold listings came back, but none matched this item (same condition, last 90 days, this model). ' + tail + 'Low confidence — check this price before listing.';
    }
    return 'No sales found. ' + tail + 'Low confidence — check this price before listing.';
  }
  function gapReason(){
    if(lookupReason === 'lookup_error') return 'lookup_error';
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
    note = totals.length + (matched.length && matched.every(function(c){ return c.ownHistory; }) ? ' of XRT\'s own sale' : ' sold comp') + (totals.length === 1 ? '' : 's') + (matched.length && matched.every(function(c){ return c.ownHistory; }) ? ' in the last two years, same condition, price paid. Median $' : ' in the last 90 days, same condition, shipping included. Median $') + dollars(mid) + '. Highest was $' + dollars(high) + '. This price is not above that.';
  } else {
    suggested = estimate > 0 ? estimate : ai;
    // A strict ask can only stop a later raise. It never pulls the model estimate down.
    ceiling = (suggested > 0 && lowestStrict >= suggested) ? lowestStrict : null;
    confidence = 'low';
    basis = 'no_solds';
    compsReason = gapReason();
    var askBits = askNote(reviewed);
    note = soldGap(askBits || 'No comparable current listing either. ');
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
    if(useScaled && basis === 'sold_median'){
      var sizes = {}; scaledRows.forEach(function(c){ sizes[c.scaledFromLot] = 1; });
      var sizeText = Object.keys(sizes).map(function(n){ return 'Lot of ' + n; }).join(' and ');
      basis = 'unit_x_lot_scaled';
      note = 'Scaled per unit: ' + scaledRows.length + ' sale' + (scaledRows.length === 1 ? '' : 's') + ' of ' + sizeText + ' ($' + dollars(unitLow) + (unitLow === unitHigh ? '' : '-$' + dollars(unitHigh)) + ' each) x ' + lotQty
        + ', minus 10% lot discount = $' + dollars(suggested) + '. Not above the best per-unit price x ' + lotQty + ' ($' + dollars(lotCap) + ').';
    } else if(basis === 'sold_median'){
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
  if(basis !== 'no_solds' && matched.length){
    var fromTitle = {};
    matched.forEach(function(c){ if(c.ownHistory && !parseInt(c.conditionId, 10) && !String(c.condition || '') && titleConditionHint(c.title)) fromTitle[titleConditionHint(c.title)] = 1; });
    if(Object.keys(fromTitle).length) note += ' Condition from title (' + Object.keys(fromTitle).join(', ') + ').';
    var blankNew = familyWant === 'new' ? matched.filter(function(c){ return compFamily(c) === 'unknown' && blankOwnSaleMaybeNew(c); }).length : 0;
    if(blankNew) note += ' ' + blankNew + ' sale' + (blankNew === 1 ? '' : 's') + ' with no condition recorded counted as New (eBay leaves it blank on New items).';
    var bySpec = matched.filter(function(c){ return c.bySpec; }).length;
    if(bySpec) note += ' ' + bySpec + ' sale' + (bySpec === 1 ? '' : 's') + ' matched by spec (brand, watts, volts, amps).';
  }
  suggested = roundMoney(suggested);
  var noSold = basis === 'no_solds';
  function shapedRows(pred){
    return reviewed.filter(pred).map(shapeAsk).slice(0, 40);
  }
  var showAsk = function(r){ return r.reason !== 'accessory' && r.reason !== 'lot_size' && r.reason !== 'far_below' && r.reason !== 'price'; };
  return {
    suggested_price: suggested,
    avg_sold_price: noSold ? 0 : (mid || suggested),
    price_low: noSold ? 0 : (low || suggested),
    price_high: noSold ? 0 : (high || suggested),
    price_confidence: confidence,
    price_basis: basis,
    price_note: note,
    comps_reason: compsReason,
    ceiling: ceiling,
    model_estimate: estimate,
    no_sold_data: noSold,
    sold_comps: shown,
    new_comps: shapedRows(function(r){ return r.bucket === 'new' && showAsk(r); }),
    used_comps: shapedRows(function(r){ return r.bucket === 'used'; }),
    active_comps: shapedRows(function(){ return true; }),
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
  // the estimate from before this pass (the writer's own price), kept for the hold check. A price an earlier comp pass wrote is not the writer's estimate.
  var priorEstimate = parseFloat(listing.model_estimate) || 0;
  if(HOLD_BASES.indexOf(listing.price_basis) < 0) priorEstimate = Math.max(priorEstimate, parseFloat(listing.suggested_price) || 0);
  var sealedBlob = [listing.title, listing.condition_box, record.meta && record.meta.notes].filter(Boolean).join(' ');
  var sealed = /\b(factory sealed|sealed|new old stock|\bnos\b)\b/i.test(sealedBlob) && !/\b(not sealed|unsealed)\b/i.test(sealedBlob);
  var grounded = groundPrice({
    aiPrice: parseFloat(listing.suggested_price) || 0,
    unitMedian: parseFloat(listing.unit_median_price) || 0,
    lotCompMedian: parseFloat(listing.lot_comp_median) || 0,
    overridePrice: override,
    conditionId: condId,
    parts: parts,
    asIs: asIs,
    sealed: sealed,
    isLot: !!(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1),
    lotQty: parseInt(listing.lot_quantity, 10) || 1,
    solds: (evidence && evidence.sold) || [],
    activeNew: (evidence && evidence.activeNew) || [],
    activeUsed: (evidence && evidence.activeUsed) || [],
    identityTokens: identityTokens(record),
    powerSupply: isPowerSupplyItem([listing.title, listing.item_specifics && listing.item_specifics.Model].filter(Boolean).join(' ')),
    lookup: evidence && evidence.lookup,
    rawSoldCount: evidence && evidence.sold ? evidence.sold.length : 0,
    now: now || Date.now()
  });
  listing.sold_comps = grounded.sold_comps;
  listing.new_comps = grounded.new_comps;
  listing.used_comps = grounded.used_comps || [];
  listing.active_comps = grounded.active_comps || [];
  listing.price_confidence = grounded.price_confidence;
  listing.price_basis = grounded.price_basis;
  listing.comps_reason = grounded.comps_reason || '';
  listing.comp_ceiling = grounded.ceiling;
  listing.no_sold_data = !!grounded.no_sold_data;
  if(grounded.model_estimate > 0) listing.model_estimate = grounded.model_estimate;
  if(grounded.price_confidence === 'override'){ delete listing.price_hold; delete listing.price_needs_kendall; return record; }
  setPriceFlags(record, grounded, { parts: parts, isLot: !!(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1), priorEstimate: priorEstimate });
  if(grounded.no_sold_data){
    listing.avg_sold_price = null;
    listing.price_low = null;
    listing.price_high = null;
  }
  if(!(grounded.suggested_price > 0)){
    listing.price_note = grounded.price_note;
    return record;
  }
  listing.suggested_price = grounded.suggested_price;
  if(!grounded.no_sold_data){
    listing.avg_sold_price = grounded.avg_sold_price;
    listing.price_low = grounded.price_low;
    listing.price_high = grounded.price_high;
  }
  listing.price_note = grounded.price_note;
  listing.accept_price = roundMoney(grounded.suggested_price * 0.8);
  listing.decline_price = roundMoney(grounded.suggested_price * 0.6);
  // Ask-capped fallbacks are not a real price. Leave price_is_fallback alone
  // so a $40 placeholder is not stored as the original AI price.
  if(!grounded.no_sold_data && (grounded.price_basis === 'sold_median' || grounded.price_basis === 'lot_comps' || grounded.price_basis === 'unit_x_lot' || grounded.price_basis === 'unit_x_lot_scaled' || grounded.price_basis === 'parts_below_working')){
    listing.price_is_fallback = false;
  }
  return record;
}

// A sold price far below what the model expected is held for Kendall; a parts item or lot with no comps at all gets no guessed price.
var HOLD_BELOW_RATIO = 0.5;
var HOLD_MIN_ESTIMATE = 20;
var HOLD_BASES = ['sold_median', 'lot_comps', 'unit_x_lot', 'unit_x_lot_scaled'];
function setPriceFlags(record, grounded, o){
  var listing = record.listing;
  // the model's own estimate, saved once (the writer's price from before any comps) so a later pass cannot lose it
  if(!(parseFloat(listing.writer_price) > 0)){
    var first = Math.max(o.priorEstimate || 0, grounded.model_estimate || 0);
    if(first > 0) listing.writer_price = first;
  }
  delete listing.price_hold;
  delete listing.price_needs_kendall;
  if(grounded.no_sold_data){
    // No sold comps at all: whatever price is on the draft is only the model's guess. Kendall sets it.
    var what = o.isLot ? (o.parts ? 'parts lot' : 'lot') : (o.parts ? 'for-parts item' : 'item');
    listing.price_needs_kendall = { text: 'No sold comps were found for this ' + what + ', so no price is guessed. Set the price.', at: new Date().toISOString() };
    listing.price_is_fallback = true;
    return;
  }
  // the model's own estimate: the writer's price from before the comps (model_estimate), never the comp price that replaced it
  var est = Math.max(parseFloat(listing.writer_price) || 0, o.priorEstimate || 0, grounded.model_estimate || 0, parseFloat(listing.ai_suggested_price) || 0);
  var price = grounded.suggested_price;
  if(HOLD_BASES.indexOf(grounded.price_basis) >= 0 && est >= HOLD_MIN_ESTIMATE && price > 0 && price < est * HOLD_BELOW_RATIO){
    listing.price_hold = {
      text: 'the sold comps say $' + dollars(price) + ', far below the model estimate of $' + dollars(est) + '. The comps may be a different brand or model. Kendall to check the price.',
      price: price, estimate: est, at: new Date().toISOString()
    };
  }
}
/** Speakers and sound bars: the learned "+N%" rule is not applied on top of weak or mismatched comps. */
function isSpeakerItem(record){
  var l = (record && record.listing) || {}, spec = l.item_specifics || {};
  return /\b(speakers?|sound\s*bars?|soundbars?|subwoofers?)\b/i.test([l.title, spec.Type, record && record.ebay_category_name].filter(Boolean).join(' '));
}
function weakComps(listing){
  listing = listing || {};
  if(listing.price_hold || listing.price_needs_kendall) return true;
  if(listing.no_sold_data) return true;
  if(HOLD_BASES.indexOf(listing.price_basis) < 0 && listing.price_basis !== 'parts_below_working') return true;
  return (Array.isArray(listing.sold_comps) ? listing.sold_comps.length : 0) < 3;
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
// NOT USED by the app any more: the app no longer fetches eBay's sold-search page (a test keeps it that way). Kept only as a pure parser.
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
  var sold = (attempts || []).filter(function(a){ return a && (a.source === 'insights' || a.source === 'soldpage' || a.source === 'ownsold'); });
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
  if(listing.price_basis === 'unit_x_lot_scaled') return 'Basis: lots of other sizes, scaled per unit × lot size, with a 10% lot discount. No sale of this lot size.';
  if(listing.price_basis === 'sold_median') return 'Basis: same-condition solds.';
  return '';
}
function compsHtml(listing){
  listing = listing || {};
  var bits = [];
  if(listing.comps_reason === 'lookup_error'){
    bits.push('<div style="flex:1 0 100%;color:#e65100;font-weight:bold;">Price lookup failed. This is not "no sales" - check by hand.</div>');
  } else if(listing.comps_reason === 'sold_lookup_blocked'){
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
  function askBlock(list, label){
    var rows = (Array.isArray(list) ? list : []).filter(function(c){ return c && (c.kept !== false || c.reject === 'used_on_new'); }).slice(0, 3);
    if(!rows.length || listing.price_confidence !== 'low') return '';
    var html = rows.map(function(c){
      var link = c.url ? ('<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.title || label) + '</a>') : esc(c.title || label);
      return '<li>' + link + ' — $' + dollars(c.total) + ' with shipping</li>';
    }).join('');
    return '<div style="flex:1 0 100%;font-size:12.5px;color:#333;"><b>' + label + '</b> (asking prices only — they do not set the price)<ul style="margin:4px 0 0 18px;padding:0;">' + html + '</ul></div>';
  }
  if(listing.price_confidence === 'low'){
    bits.push(askBlock(listing.new_comps, 'New listings'));
    bits.push(askBlock(listing.used_comps, 'Used listings'));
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
  isAccessoryTitle: isAccessoryTitle, isPowerSupplyItem: isPowerSupplyItem, isMixedLot: isMixedLot, multiplierCount: multiplierCount, isLotComp: isLotComp, lotCount: lotCount, titleConditionHint: titleConditionHint, compLot: compLot, blankOwnSaleMaybeNew: blankOwnSaleMaybeNew,
  modelEstimate: modelEstimate,
  askGroundedListing: askGroundedListing,
  groundPrice: groundPrice,
  applyGroundedPrice: applyGroundedPrice,
  enforceCeiling: enforceCeiling, isSpeakerItem: isSpeakerItem, weakComps: weakComps, setPriceFlags: setPriceFlags,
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
  stripInventoryStickers: stripInventoryStickers,
  OWN_WINDOW_MS: OWN_WINDOW_MS,
  compFamily: compFamily,
  lotCount: lotCount,
  reviewActiveList: reviewActiveList,
  median: median
};
