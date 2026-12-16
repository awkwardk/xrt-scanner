'use strict';
/**
 * Deterministic listing polish: what the writer's output must look like before anyone sees it.
 *  1. Notes weight: Reese's notes weight and dims are real scale readings. The scale photo is optional.
 *  2. Included accessories: power supply / cables checkboxes, "not included" wording, first-photo mismatch.
 *  3. Writer cleanup: no empty headings, no stray slash fragments in titles, a one-sentence factual overview.
 * Pure functions on a saved record. No eBay calls, no network. Protected SKUs are refused by the callers
 * (server.js l2Protected); nothing here lists, revises or prices anything.
 */

function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
function str(v) { return v == null ? '' : String(v); }
function stripTags(h) { return str(h).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim(); }
function escHtml(s) { return str(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// ───────────────────────── 1. notes weight and dims ─────────────────────────

/** Same reading the server's parseEnteredMeasure does: "12x9x4", "4 lbs", "8 oz". */
function parseMeasure(text) {
  var out = { length: null, width: null, height: null, weight_lbs: null, weight_oz: null };
  var low = str(text).replace(/\s+/g, ' ').trim().toLowerCase();
  if (!low) return out;
  var dim = low.match(/\b(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\s*(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\s*(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\b/);
  if (dim) { out.length = parseFloat(dim[1]); out.width = parseFloat(dim[2]); out.height = parseFloat(dim[3]); }
  var lb = low.match(/(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/), oz = low.match(/(\d+(?:\.\d+)?)\s*(?:oz|ounces?)\b/);
  if (lb) out.weight_lbs = parseFloat(lb[1]);
  if (oz) out.weight_oz = parseFloat(oz[1]);
  return out;
}
function notesText(record) {
  var m = (record && record.meta) || {};
  return [m.voice_transcript, m.notes, m.test_notes].filter(Boolean).join('\n');
}
/**
 * What Reese wrote down: saved intake numbers first (entered_*), else read from his notes.
 * Returns { has, lbs, oz, totalOz, dims: {l,w,h} | null }.
 */
function notesMeasure(record) {
  record = record || {};
  var m = record.meta || {};
  var lbs = num(record.entered_weight_lbs != null ? record.entered_weight_lbs : m.entered_weight_lbs);
  var oz = num(record.entered_weight_oz != null ? record.entered_weight_oz : m.entered_weight_oz);
  var L = num(record.entered_length != null ? record.entered_length : m.entered_length);
  var W = num(record.entered_width != null ? record.entered_width : m.entered_width);
  var H = num(record.entered_height != null ? record.entered_height : m.entered_height);
  if (!(lbs > 0 || oz > 0) || !(L > 0 && W > 0 && H > 0)) {
    var p = parseMeasure(notesText(record));
    if (!(lbs > 0 || oz > 0)) { lbs = num(p.weight_lbs); oz = num(p.weight_oz); }
    if (!(L > 0 && W > 0 && H > 0)) { L = num(p.length); W = num(p.width); H = num(p.height); }
  }
  var has = lbs > 0 || oz > 0;
  return { has: has, lbs: lbs, oz: oz, totalOz: Math.round((lbs * 16 + oz) * 10) / 10, dims: (L > 0 && W > 0 && H > 0) ? { l: L, w: W, h: H } : null };
}
function tierOz(record) {
  var t = (record && (record.shipping_tier || (record.meta && record.meta.shipping_tier))) || null;
  return t ? num(t.rawLbs) * 16 + num(t.rawOz) : 0;
}
/** The photo reading cannot be trusted: flagged as a misread (>15 oz with pounds, oz>32 with 0 lb), flagged a guess, no scale in the photo, or none saved. */
function photoReadingUntrusted(record) {
  record = record || {};
  var m = record.meta || {};
  return !!(record.scale_warning || m.scale_warning || m.weight_guessed || record.no_scale_detected || m.no_scale_detected || !(tierOz(record) > 0));
}
/**
 * True when the shipping weight is Reese's notes weight: the intake saved it as the notes weight, or the photo reading is flagged / missing and
 * the notes have a weight. A hand-saved actual package weight is separate and always wins over both (the callers check it first).
 */
function weightFromNotes(record) {
  record = record || {};
  var m = record.meta || {};
  if (record.weight_source === 'manual' || m.weight_source === 'manual') return false;     // a weight typed on the card or the old page replaces the notes weight
  if (record.weight_source === 'notes' || m.weight_source === 'notes') return true;
  return notesMeasure(record).has && photoReadingUntrusted(record);
}


// ───────────────────────── 1b. the item's own SKU is never a Model / MPN ─────────────────────────

/** True when a Model / MPN value is just this item's own SKU (the sticker number on the item): "3256", "3256-B1", "SKU 3256", "#3256". Other numbers are never touched. */
function isOwnSku(value, sku, customSku) {
  var v = str(value).toLowerCase().replace(/^\s*(?:sku|stock\s*(?:no|number|#)|item\s*(?:no|number|#)|#)\s*[:#-]?\s*/, '').replace(/[\s#]+/g, '').trim();
  if (!v) return false;
  var base = str(sku).toLowerCase().replace(/\s+/g, '');
  if (!base) return false;
  if (v === base) return true;
  if (customSku && v === str(customSku).toLowerCase().replace(/\s+/g, '')) return true;
  var root = /^(\d+)(?:-[a-z0-9]+)?$/.exec(base);                    // "3256-B1" is the shelf form of SKU 3256
  return !!root && (v === root[1] || (v.indexOf(root[1] + '-') === 0 && /^[a-z]\d*$/.test(v.slice(root[1].length + 1))));
}
/** Removes Model and MPN from an item_specifics object when the value is the item's own SKU. Returns the names removed. */
function dropSkuIdentifiers(spec, sku, customSku) {
  var removed = [];
  if (!spec || typeof spec !== 'object' || !sku) return removed;
  Object.keys(spec).forEach(function (k) {
    if (/^(?:model|mpn)$/i.test(k.trim()) && isOwnSku(spec[k], sku, customSku)) { delete spec[k]; removed.push(k); }
  });
  return removed;
}

// ───────────────────────── 2. included accessories ─────────────────────────

var ACCESSORY_TYPE_RE = /\b(switch(?:es)?|firewalls?|desktops?|workstations?|servers?|dock(?:s|ing)?(?:\s+stations?)?|port replicators?|scanners?|barcode|speakers?|soundbars?|sound\s*bars?|subwoofers?|laptops?|notebooks?|chromebooks?|macbooks?|netbooks?|printers?|monitors?|projectors?|thin clients?|label makers?|routers?|access points?|cameras?|tablets?)\b/i;
var ACC_KEYS = [
  { key: 'power', label: 'Power supply / adapter', short: 'power supply', box: 'Power supply/adapter included' },
  { key: 'cables', label: 'Cables / wires', short: 'cables and wires', box: 'Cables/wires included' }
];
/** Docks, scanners, speakers, laptops, printers and similar: the items that normally ship with a power supply and cables. */
function accessoriesApply(record) {
  record = record || {};
  var l = record.listing || {}, spec = l.item_specifics || {};
  var text = [l.title, spec.Type, spec['Product Type'], record.ebay_category_name, record.visionData && record.visionData.item_name].filter(Boolean).join(' ');
  return ACCESSORY_TYPE_RE.test(text);
}
var POWER_W = '(?:power\\s+suppl(?:y|ies)|power\\s+adapters?|ac\\s+adapters?|adapters?|adaptors?|chargers?|power\\s+cords?|power\\s+bricks?|psus?)';
var CABLE_W = '(?:cables?|wires?|speaker\\s+wires?|leads?|cords?)';
var NOT_POWER_RE = new RegExp('\\b(?:(?:no|without|w\\/o|missing|not including)\\s+(?:the\\s+|an?\\s+|any\\s+|original\\s+)?(?:ac\\s+|power\\s+)?' + POWER_W + '|' + POWER_W + '(?:\\s+(?:is|are))?\\s+(?:not\\s+included|missing|not\\s+with|isn\'?t\\s+included|aren\'?t\\s+included))', 'i');
var BAD_AFTER = '(?!\\s+(?:damage[sd]?|wear|worn|issues?|problems?|marks?|scratch\\w*|dents?|cracks?|fray\\w*|cuts?|breaks?|defects?|corrosion|burn\\w*))';
function hasPowerWord(t) { return new RegExp('\\b' + POWER_W + '\\b', 'i').test(t); }
function hasCableWord(t) { return /\b(?:cables?|wires?|leads?)\b|(?<!power\s)\bcords?\b/i.test(t); }
/**
 * Which accessories a piece of text says are NOT included. Reads clause by clause:
 *   "<list> (is|are) not included / missing"   the list before it ("power adapters, cables, and accessories are not included", "power adapters/cables ...")
 *   "no / without / w/o <list>"                 only when the list is the thing itself ("no power cord damage", "no cable wear", "no missing cables" are not statements)
 *   "<scanner|dock|unit|body|head> only"        power and cables are not included
 */
function accessoriesNotIncludedIn(text) {
  var out = { power: false, cables: false };
  String(text == null ? '' : text).replace(/&amp;/gi, '&').split(/[.;\n|!]+/).forEach(function (clause) {
    var c = clause.replace(/\s+/g, ' ').trim();
    if (!c) return;
    var m = new RegExp('^(.*?)\\b(?:(?:is|are)\\s+)?(?:not\\s+included|isn\'?t\\s+included|aren\'?t\\s+included|not\\s+with|missing)\\b', 'i').exec(c);
    if (m && !/\b(?:no|not|nothing|never)\s*$/i.test(m[1].trim())) {
      var pre = m[1].slice(-90).split(/\b(?:but|however|with|while|includes?|tested|works?|working)\b/i).pop();
      if (hasPowerWord(pre)) out.power = true;
      if (hasCableWord(pre)) out.cables = true;
    }
    var re = new RegExp('\\b(?:no|without|w\\/o)\\s+(?:the\\s+|any\\s+|an?\\s+|original\\s+)?((?:' + POWER_W + '|' + CABLE_W + ')(?:\\s*(?:,|and|or|&|\\/)\\s*(?:' + POWER_W + '|' + CABLE_W + '|accessories))*)' + BAD_AFTER, 'ig'), n;
    while ((n = re.exec(c))) {
      if (hasPowerWord(n[1])) out.power = true;
      if (hasCableWord(n[1])) out.cables = true;
    }
    if (/\b(?:scanner|dock|docking station|unit|device|machine|body|head|printer|laptop|speaker)\s+only\b/i.test(c) && !/\bnot\s+(?:the\s+)?(?:\w+\s+)?only\b/i.test(c)) { out.power = true; out.cables = true; }
  });
  return out;
}
function descText(record) { return stripTags(str(record && record.listing && record.listing.description_html).replace(/<\/(?:li|p|h3|ul)>/gi, '. ')); }
/** What the notes (and, when asked, the listing's own condition text and description) already say is not with the item. */
function notesSayNotIncluded(record, withListing) {
  var t = notesText(record);
  if (withListing) t += '. ' + str(record && record.listing && record.listing.condition_box) + '. ' + descText(record);
  return accessoriesNotIncludedIn(t);
}
/**
 * Items that take a standard detachable power cord (IEC inlet) and not an external adapter: desktops, workstations, servers, powered speakers /
 * subwoofers, or any item whose notes / description / photo reading name an IEC / C13 / C14 / AC inlet or a power cord. An item whose text names
 * an adapter / brick / wall charger (and no cord inlet) is an adapter item and stays one.
 */
var NOT_CORD_AFTER = '(?!\\s+(?:racks?|cabinets?|rails?|shelf|shelves|trays?|sleds?|docks?|docking|dock\\b|laptops?|notebooks?|stands?|mounts?|replicators?|adapters?|chargers?|keyboards?|mice|mouse|monitors?|displays?|scanners?|printers?|phones?|cables?|cards?|ssds?|drives?|memory|ram|parts?|cases?|bags?|cover)\\b)';
var CORD_TYPE_RE = new RegExp('(?<!\\b(?:for|fits|fit|with|compatible)\\s)(?<!\\b(?:for|with)\\s\\w+\\s)\\b(?:(?:desktops?|workstations?|servers?)' + NOT_CORD_AFTER + '|(?:powered|active|amplified|self[\\s-]?powered)\\s+(?:\\w+\\s+){0,2}(?:subwoofers?|speakers?|subs?|monitors?))\\b', 'i');
// the item itself is a dock, laptop, scanner, printer, rack or passive speaker: a desktop / workstation / server word is only a modifier
var NOT_CORD_ITEM_RE = /\b(?:docks?|docking|port\s+replicators?|laptops?|notebooks?|scanners?|printers?|kvm|passive)\b/i;
var CORD_TEXT_RE = /\b(?:iec(?:[\s-]?60320)?|c13|c14|c7|c5|ac\s+inlet|power\s+inlet|detachable\s+power\s+cord|removable\s+power\s+cord|kettle\s+(?:cord|lead|plug))\b/i;
var ADAPTER_TEXT_RE = /\b(?:ac\s+adapter|power\s+adapter|wall\s+(?:wart|adapter|charger)|power\s+brick|barrel\s+(?:jack|plug|connector)|dc\s+(?:jack|input|adapter)|external\s+(?:power\s+)?(?:supply|adapter))\b/i;
function powerEvidenceText(record) {
  record = record || {};
  var l = record.listing || {}, spec = l.item_specifics || {}, v = record.visionData || {};
  var desc = stripTags(str(l.description_html)).replace(/Power supply\s*\/\s*adapter\s*:?\s*not included/ig, ' ');
  return [notesText(record), desc, v.item_name, v.notes, v.condition_notes, Array.isArray(v.features) ? v.features.join(' ') : v.features, spec.Features, spec.Type, spec['Product Type'], l.title].filter(Boolean).join(' . ');
}
function usesPowerCord(record) {
  if (!accessoriesApply(record)) return false;
  var l = (record && record.listing) || {}, spec = l.item_specifics || {};
  var typeText = [l.title, spec.Type, spec['Product Type'], record.ebay_category_name, record.visionData && record.visionData.item_name].filter(Boolean).join(' ');
  var ev = powerEvidenceText(record);
  if (ADAPTER_TEXT_RE.test(ev) && !CORD_TEXT_RE.test(ev)) return false;
  return (CORD_TYPE_RE.test(typeText) && !NOT_CORD_ITEM_RE.test(typeText)) || CORD_TEXT_RE.test(ev);
}
/** The label for the power line: "Power cord" for a cord item, "Power supply / adapter" for an adapter item. */
function powerLabel(record) { return usesPowerCord(record) ? 'Power cord' : 'Power supply / adapter'; }
/**
 * A cord item never says "Power supply / adapter: not included". That line becomes "Power cord: not included" (or is removed when the cord is
 * ticked as included, where applyAccessoryWording then lists the cord). Returns true when the description changed.
 */
function fixPowerCordWording(record) {
  var l = record && record.listing;
  if (!l || !str(l.description_html) || !usesPowerCord(record)) return false;
  var st = accessoryState(record);
  var html = str(l.description_html), before = html;
  var cordHeld = !!(st && st.power === true);
  html = html.replace(/<li>\s*Power supply\s*\/\s*adapter\s*:\s*not included\s*\.?\s*<\/li>/gi, cordHeld ? '' : '<li>Power cord: not included</li>');
  html = html.replace(/\bPower supply\s*\/\s*adapter\s*:\s*not included\b/gi, cordHeld ? 'Power cord included' : 'Power cord: not included');
  var seen = false;                                              // one "Power cord: not included" line at most
  html = html.replace(/<li>\s*Power cord\s*:\s*not included\s*\.?\s*<\/li>/gi, function (m) { if (seen) return ''; seen = true; return m; });
  if (html === before) return false;
  l.description_html = html;
  return true;
}
/**
 * The saved accessory answers: record.meta.accessories = { confirmed, power, cables, other } from the intake boxes (true = included).
 * Unticked means "not included" ONLY when the group was confirmed. A ticked box in an unconfirmed group is included and the other box stays unknown.
 * Text that says "not included" answers a box nobody answered; it never overrides a ticked box (accessoryConflicts flags that).
 * null when the item is not an accessory item or nothing is known.
 */
function accessoryState(record) {
  if (!accessoriesApply(record)) return null;
  var a = (record.meta && record.meta.accessories) || record.accessories || null;
  var notes = notesSayNotIncluded(record, true);
  var out = { confirmed: !!(a && a.confirmed), power: null, cables: null, other: '', from: {} };
  if (a) {
    out.other = str(a.other).replace(/\s+/g, ' ').trim().slice(0, 120);
    ['power', 'cables'].forEach(function (k) {
      if (a.confirmed) { out[k] = !!a[k]; out.from[k] = 'checkbox'; }
      else if (a[k] === true) { out[k] = true; out.from[k] = 'checkbox'; }
    });
  }
  ['power', 'cables'].forEach(function (k) {
    if (out[k] === null && notes[k]) { out[k] = false; out.from[k] = 'notes'; }
  });
  if (out.power === null && out.cables === null && !out.other) return null;
  return out;
}
/** A box ticked as included while Reese's own notes say it is not. Never resolved silently. */
function accessoryConflicts(record) {
  var st = accessoryState(record);
  if (!st) return [];
  var n = accessoriesNotIncludedIn(notesText(record)), out = [];
  ACC_KEYS.forEach(function (a) { if (st[a.key] === true && st.from[a.key] === 'checkbox' && n[a.key]) out.push('The notes say the ' + a.short + ' is not included, but "' + a.label + '" is ticked as included.'); });
  return out;
}
var MENTION_POWER_RE = /power\s+supply|power\s+adapter|ac\s+adapter|adapter|charger|power\s+cord|power\s+brick/i;
var MENTION_CABLES_RE = /cables?|wires?|cords?/i;
var STATE_NOT_RE = /\b(?:not\s+included|no\s+\w+|without|missing|w\/o)\b/i;
function statesNotIncluded(html, key) {
  var re = key === 'power' ? MENTION_POWER_RE : MENTION_CABLES_RE;
  var label = (key === 'power' ? 'Power supply / adapter' : 'Cables / wires').toLowerCase() + ': not included';
  var text = str(html).replace(/<\/(?:li|p|h3|ul)>/gi, '. ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
  if (text.toLowerCase().indexOf(label) >= 0) return true;
  return text.split(/[.;]+/).some(function (seg) { return re.test(seg) && /\b(?:not\s+included|no\b|without|missing|w\/o)/i.test(seg); });
}
function liText(label) { return label; }
function addLiToIncluded(html, li) {
  var h = str(html);
  var m = /(<h3>\s*What(?:'|&#39;|&rsquo;|’)s Included\s*<\/h3>\s*)(<ul>)([\s\S]*?)(<\/ul>)/i.exec(h);
  if (m) return h.slice(0, m.index) + m[1] + m[2] + m[3] + '<li>' + escHtml(li) + '</li>' + m[4] + h.slice(m.index + m[0].length);
  var m2 = /(<h3>\s*What(?:'|&#39;|&rsquo;|’)s Included\s*<\/h3>)/i.exec(h);
  if (m2) return h.slice(0, m2.index + m2[0].length) + '<ul><li>' + escHtml(li) + '</li></ul>' + h.slice(m2.index + m2[0].length);
  return h;
}
/** The What's Included block as plain text (empty when the section is missing). */
function includedBlock(html) {
  var m = /<h3>\s*What(?:'|&#39;|&rsquo;|’)s Included\s*<\/h3>([\s\S]*?)(?=<h3>|$)/i.exec(str(html));
  return m ? stripTags(m[1]) : '';
}
/**
 * Writes the accessory facts into What's Included, once each: an unchecked accessory is stated as "not included"; a ticked one is listed;
 * "Other accessories" is listed. A fact the description already states anywhere is not repeated. Returns the list of lines added.
 */
function applyAccessoryWording(record) {
  var added = [];
  var st = accessoryState(record);
  if (!st || !record.listing) return added;
  var listing = record.listing;
  var html = str(listing.description_html);
  if (!html) return added;
  var inc = includedBlock(html);
  ACC_KEYS.forEach(function (a) {
    var re = a.key === 'power' ? MENTION_POWER_RE : MENTION_CABLES_RE;
    if (st[a.key] === false) {
      if (statesNotIncluded(html, a.key)) return;
      if (re.test(inc)) return;                                  // What's Included already lists it: never add "not included" next to it
      var line = (a.key === 'power' ? powerLabel(record) : a.label) + ': not included';
      html = addLiToIncluded(html, line); added.push(line);
    } else if (st[a.key] === true) {
      if (re.test(inc)) return;
      var yes = a.key === 'power' ? powerLabel(record) : a.label;
      html = addLiToIncluded(html, yes); added.push(yes);
    }
  });
  if (st.other && inc.toLowerCase().indexOf(st.other.toLowerCase()) < 0 && stripTags(html).toLowerCase().indexOf(st.other.toLowerCase()) < 0) {
    html = addLiToIncluded(html, st.other); added.push(st.other);
  }
  if (added.length) listing.description_html = html;
  return added;
}
/** What the pricer should prefer: 'none' (no power supply), 'with', or '' (unknown). */
function powerPreference(record) {
  var st = accessoryState(record);
  if (!st) return '';
  return st.power === false ? 'none' : (st.power === true ? 'with' : '');
}
/** Does a sold title say the power supply was left out? */
function titleSaysNoPower(title) { return NOT_POWER_RE.test(str(title)) || /\b(?:no\s+(?:ac|psu|power)|w\/o\s+(?:ac|psu|power)|unit only|body only|head only)\b/i.test(str(title)); }

/** True when a What's Included line lists a cable / power item as included (a "... : not included" or "no ..." line does not count). */
function listedAsIncluded(html, key) {
  var re = key === 'power' ? MENTION_POWER_RE : MENTION_CABLES_RE;
  var m = /<h3>\s*What(?:'|&#39;|&rsquo;|’)s Included\s*<\/h3>([\s\S]*?)(?=<h3>|$)/i.exec(str(html));
  if (!m) return false;
  var items = m[1].split(/<\/li>|<\/p>|<br\s*\/?>/i).map(stripTags).filter(Boolean);
  return items.some(function (t) {
    if (STATE_NOT_RE.test(t)) return false;
    // a line naming only the power cord ("Power cord", "AC cable") is not a data / video / network cable
    if (key === 'cables') t = t.replace(/\b(?:(?:ac|mains)\s+(?:power\s+)?|power\s+)(?:cords?|cables?|leads?)\b/gi, ' ');
    return re.test(t);
  });
}
var ATTACHED_WORD = '(?:attached|built[\\s-]?in|captive|hard[\\s-]?wired|integrated|fixed|non[\\s-]?detachable|permanently\\s+(?:attached|connected))';
var CABLE_ATTACHED_RE = new RegExp('\\b' + ATTACHED_WORD + '\\s+(?:\\w+\\s+){0,2}(?:cables?|cords?|leads?)\\b|\\b(?:cables?|cords?|leads?)\\s+(?:is\\s+|are\\s+)?(?:\\w+\\s+){0,2}' + ATTACHED_WORD + '\\b|\\b(?:with|has|have)\\s+(?:an?\\s+)?(?:attached|built[\\s-]?in)\\s+(?:\\w+\\s+)?(?:cables?|cords?)', 'i');
/** The notes, the description, the condition box or the photo reading say the cable is attached to the item. */
function cableAttached(record) {
  var l = (record && record.listing) || {}, v = (record && record.visionData) || {};
  var t = [notesText(record), descText(record), l.condition_box, v.item_name, v.notes, v.condition_notes, Array.isArray(v.features) ? v.features.join(' ') : v.features].filter(Boolean).join(' . ');
  // "no attached cable", "without a built-in cord" say the opposite
  t = t.replace(/\b(?:no|without|not|missing|lacks?)\s+(?:\w+\s+){0,2}?(?:attached|built[\s-]?in|captive|hard[\s-]?wired|integrated)\b[^.]*/gi, ' ');
  return CABLE_ATTACHED_RE.test(t);
}
/**
 * The first photo shows everything included, no exceptions. `seen` is what the photo reading found: { power, cables } as true / false / null (unknown).
 * A saved answer that disagrees with a clear reading is a mismatch. Returns { status, mismatches[] } with status ok | mismatch | unchecked.
 */
function compareAccessories(record, seen) {
  if (!seen || !accessoriesApply(record)) return { status: 'unchecked', mismatches: [] };
  var st = accessoryState(record) || { power: null, cables: null, from: {} };
  var html = str(record.listing && record.listing.description_html), inc = includedBlock(html);
  var out = [];
  ACC_KEYS.forEach(function (a) {
    var sv = seen[a.key];
    if (sv === null || sv === undefined) return;
    var re = a.key === 'power' ? MENTION_POWER_RE : MENTION_CABLES_RE;
    if (st[a.key] === null) {
      // nobody answered: the photo shows none and the listing says nothing either way
      if (sv === false && !re.test(inc) && !statesNotIncluded(html, a.key)) out.push('The first photo shows no ' + (a.key === 'power' && usesPowerCord(record) ? 'power cord' : a.short) + ', and the listing does not say whether one is included.');
      return;
    }
    if (st.from[a.key] === 'notes') return;                              // the notes already say it: no photo argument
    if (st[a.key] === true && sv === false) out.push((a.key === 'power' ? powerLabel(record) : a.label) + ' is ticked as included, but the first photo does not show one.');
    if (st[a.key] === false && sv === true) {
      // the cable in the photo is attached to the item, or What's Included already lists it: not a mismatch
      if (a.key === 'cables' && (listedAsIncluded(html, 'cables') || cableAttached(record))) return;
      out.push((a.key === 'power' ? powerLabel(record) : a.label) + ' is unticked, but the first photo shows one.');
    }
  });
  return { status: out.length ? 'mismatch' : 'ok', mismatches: out };
}
function accessoryPrompt(record) {
  return [
    'Look only at this one photo. It is the first photo of an eBay listing and shows everything that is included.',
    'Answer with JSON only: {"power": true|false|null, "cables": true|false|null, "other": "short list of other accessories shown, or empty"}.',
    '"power" = a power supply, AC adapter or charger is visible in the photo. "cables" = a cable, cord or wire is visible (speaker wires, USB, Ethernet, power cords count).',
    'Use null only if the photo is too unclear to tell. Do not guess from what such items usually come with.'
  ].join('\n');
}
function parseAccessoryReading(data) {
  if (!data || typeof data !== 'object') return null;
  function tri(v) { return v === true ? true : v === false ? false : null; }
  return { power: tri(data.power), cables: tri(data.cables), other: str(data.other).slice(0, 160) };
}

// ───────────────────────── 3b. every description has a Condition section ─────────────────────────

var SECTION_ORDER = ['Overview', "What's Included", 'Condition', 'Testing Notes', 'Specifications'];
var CLOSING_RE = /<p>\s*Please see pictures for condition and what(?:'|&#39;|’)s included\.[^<]*<\/p>/i;
function sentencesOfPlain(t) { return stripTags(t).split(/(?<=[.!?])\s+/).map(function (x) { return x.trim(); }).filter(Boolean); }
/**
 * The Condition text for a description that has none: the condition box (the eBay condition text), minus any sentence the description already says
 * in Testing Notes. With nothing left, the plain condition line for the saved condition ("Used. See photos.").
 */
function conditionSectionText(record) {
  var l = record.listing || {}, html = str(l.description_html);
  var tn = /<h3>\s*Testing Notes\s*<\/h3>([\s\S]*?)(?=<h3>|$)/i.exec(html);
  var inTesting = tn ? stripTags(tn[1]).toLowerCase() : '';
  var keep = sentencesOfPlain(l.condition_box).filter(function (x) { return !(inTesting && inTesting.indexOf(x.toLowerCase().replace(/[.!?]+$/, '')) >= 0 && x.length > 12); });
  var text = keep.join(' ').trim();
  if (text && !SALESY_RE.test(text)) return text;
  try {
    var cond = require('./xrt-condition');
    var id = parseInt(l.condition_id || record.condition_id || (record.meta && record.meta.condition_id), 10) || 0;
    return cond.fallbackConditionSentence({ listing: { condition_id: id || l.condition_id }, meta: record.meta || {}, condition_override: record.condition_override || null }, 'See photos.');
  } catch (e) { return 'See photos.'; }
}
/** A Condition heading in any form the writer uses: h1-h6, or a bold / plain paragraph ("<p><b>Condition</b></p>", "<strong>Condition:</strong>"). A spec line "<li><b>Condition:</b> Used</li>" is not a section. */
function hasConditionSection(html) {
  var h = str(html);
  return /<h[1-6][^>]*>\s*(?:<[^>]+>\s*)*Condition\b/i.test(h)
    || /<(?:p|div)[^>]*>\s*(?:<(?:b|strong|u|em|span)[^>]*>\s*)+Condition(?:\s+(?:details|notes|report))?\s*:?\s*(?:<\/(?:b|strong|u|em|span)>\s*)+\s*(?::\s*)?(?:<\/(?:p|div)>|<br|$)/i.test(h)
    || /<(?:p|div)[^>]*>\s*Condition(?:\s+(?:details|notes|report))?\s*:?\s*<\/(?:p|div)>/i.test(h);
}
/** Adds <h3>Condition</h3> in its place (after What's Included, before Testing Notes / Specifications / the closing line) when the description has none. */
function ensureConditionSection(record) {
  var l = record && record.listing;
  var html = str(l && l.description_html);
  if (!html || hasConditionSection(html)) return false;
  var text = conditionSectionText(record);
  if (!text) return false;
  var block = '<h3>Condition</h3>\n<p>' + escHtml(text) + '</p>\n';
  var at = -1, re = /<h3>\s*([^<]+?)\s*<\/h3>/gi, m, afterIdx = SECTION_ORDER.indexOf('Condition');
  while ((m = re.exec(html))) {
    var k = SECTION_ORDER.indexOf(m[1].replace(/&#39;|&rsquo;|’/g, "'"));
    if (k > afterIdx) { at = m.index; break; }
  }
  if (at < 0) { var c = CLOSING_RE.exec(html); at = c ? c.index : html.length; }
  l.description_html = html.slice(0, at) + (at > 0 && !/\n$/.test(html.slice(0, at)) ? '\n' : '') + block + html.slice(at);
  return true;
}

// ───────────────────────── 3. writer cleanup ─────────────────────────

/** A slash left hanging on one side ("Type-C /Repair For Parts", "Repair/ For Parts") is dropped. "w/", "w/o", "N/A", "AC/DC", "3.5mm/1/4" are not stray. */
function cleanTitle(title) {
  var t = str(title).replace(/\s+/g, ' ').trim();
  if (!t) return t;
  t = t.replace(/\b(For\s+)?Parts\s*\/\s*(?:Or\s+)?Repair\b/ig, function (_m, f) { return (f || 'For ') + 'Parts Or Repair'; });
  t = t.replace(/(^|\s)\/+(?=\S)/g, '$1');                      // " /Repair" -> " Repair"
  t = t.replace(/(?<=\S)(?<!\bw)\/+(?=\s|$)/gi, '');                     // "Repair/ " -> "Repair "
  t = t.replace(/(^|\s)\/+(?=\s|$)/g, '$1');                    // a lone " / "
  t = t.replace(/\s+/g, ' ').trim();
  // "Repair For Parts" is the wrong order: the wording is "For Parts Or Repair" (kept only when the title still fits in 80)
  var fixed = t.replace(/\bRepair\s+For\s+Parts\b/i, 'For Parts Or Repair');
  return fixed.length <= 80 ? fixed : t.replace(/\bRepair\s+For\s+Parts\b/i, 'For Parts');
}
var SALESY_RE = /\b(?:designed|built for|intended|suitable|provides?|offers?|allows?|enables?|features|used (?:for|to|in)|commonly|widely|perfect(?:ly)?|ideal(?:ly)?|great\s+(?:for|choice|option|addition|value)|excellent|amazing|fantastic|outstanding|superb|premium|high[- ]quality|top[- ]notch|best|robust|reliable|powerful|versatile|seamless(?:ly)?|stunning|must[- ]have|look no further|whether you|designed to|engineered|enhance|elevate|unlock|boost|take your|experience|enjoy|delivers?|crisp|immersive|crystal[- ]clear|sleek|stylish|impressive|exceptional|incredible|upgrade your|transform|ultimate|state[- ]of[- ]the[- ]art|cutting[- ]edge|you(?:'ll| will)?\b|your\b)/i;
function headingKey(s) { return stripTags(s).replace(/[’']/g, "'").toLowerCase(); }
/** One plain sentence from the facts on the record. */
var PLURAL = { station: 'stations', dock: 'docks', laptop: 'laptops', scanner: 'scanners', switch: 'switches', router: 'routers', printer: 'printers', speaker: 'speakers', subwoofer: 'subwoofers', monitor: 'monitors', adapter: 'adapters', computer: 'computers', client: 'clients', module: 'modules', reader: 'readers', camera: 'cameras', projector: 'projectors', server: 'servers', tablet: 'tablets', replicator: 'replicators', evaporator: 'evaporators' };
var PLURAL_FORMS = {}; Object.keys(PLURAL).forEach(function (k) { PLURAL_FORMS[PLURAL[k]] = 1; });
/** Words once each, in order, compared without case (a model that starts with the brand does not repeat it). */
function dedupeWords(text) {
  var seen = {}, out = [];
  str(text).split(/\s+/).filter(Boolean).forEach(function (w) {
    var k = w.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (k && seen[k]) return;
    if (k) seen[k] = 1;
    out.push(w);
  });
  return out.join(' ');
}
// Words that describe the sale, not the item: dropped from a sentence.
var COND_WORDS_RE = /\b(?:for parts or repair|for parts or not working|for parts|for repair|parts or repair|new open box|new other|open box|refurbished|as[- ]is|untested|not working|used|tested|working)\b/ig;
// Category names that title-writers tack on the end ("... Evaporator Lab Equipment").
var CATEGORY_TAIL_RE = /\s+(?:lab|laboratory|test|industrial|office|networking|network|computer|electronic|audio|video|business|medical)\s+(?:equipment|supplies|accessories|electronics|parts)\s*$/i;
var COLOR_RE = /\b(?:black|white|silver|gray|grey|blue|red|brown|walnut|cherry|gold)\b/i;
function nameFromSpecs(spec) {
  var parts = [spec.Brand, spec.Model, spec.Type || spec['Product Type']].map(str).filter(function (x) { return x.trim() && !/^(does not apply|n\/a|unknown|unbranded)$/i.test(x.trim()); });
  if (!parts.length) return '';
  // the type is left out when the brand + model already name it ("Lenovo ThinkPad USB-C Dock Gen 2" + "Docking Station")
  var head = dedupeWords(parts.slice(0, 2).join(' ')).toLowerCase(), typeText = parts.length > 2 ? parts[2] : '';
  var named = typeText && typeText.toLowerCase().split(/\s+/).some(function (w) { return w.length >= 4 && head.indexOf(w.slice(0, 4)) >= 0; });
  return dedupeWords(parts.slice(0, 2).join(' ') + (typeText && !named ? ' ' + typeText : ''));
}
/**
 * The item's name as buyers know it. Normally the title without its lot count, condition words, "with ..." tail and trailing category words
 * (brand added when the title lacks it). A title with colour / size shorthand ("TL1900 Sub Black 10 Powered Subwoofer") is not used: the brand,
 * model and type specifics name the item instead. Part codes in the title (40AS, DK2131) stay where the title has them, after the model name.
 */
function itemNameFromTitle(record) {
  var l = (record && record.listing) || {}, spec = l.item_specifics || {};
  var brand = str(spec.Brand).trim();
  var raw = cleanTitle(l.title);
  if (COLOR_RE.test(raw) && str(spec.Model).trim() && str(spec.Type || spec['Product Type']).trim()) { var bySpec = nameFromSpecs(spec); if (bySpec) return bySpec; }
  var t = raw.replace(/^\s*lot\s+of\s+\d+\s+/i, '').replace(/\blot\s+of\s+\d+\b/ig, ' ').replace(COND_WORDS_RE, ' ')
    .split(/\s(?:with|w\/|w\/o|and\s+\d|plus)\s|[,(]/i)[0].replace(/\s+/g, ' ').trim();
  var cat = str(record && record.ebay_category_name).trim();
  if (cat) t = t.replace(new RegExp('\\s+' + cat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i'), '');
  t = t.replace(CATEGORY_TAIL_RE, '').replace(/[\s\-\/]+$/, '').trim();
  if (!t) return '';
  if (brand && !/^(does not apply|n\/a|unknown|unbranded)$/i.test(brand) && t.toLowerCase().indexOf(brand.toLowerCase()) < 0) t = brand + ' ' + t;
  return dedupeWords(t);
}
/** A lot reads plural: the last item noun in the name (station, dock, scanner ...) is pluralised even when codes or specs follow it. Already plural stays. */
function pluralizeName(name) {
  var words = name.split(' ');
  for (var i = words.length - 1; i >= 0; i--) {
    var w = words[i].toLowerCase();
    if (PLURAL_FORMS[w]) return name;
    if (PLURAL[w]) { words[i] = words[i] + (w === 'switch' ? 'es' : 's'); return words.join(' '); }
  }
  return name;
}
function factualOverview(record) {
  var l = (record && record.listing) || {}, spec = l.item_specifics || {};
  var lot = l.is_lot && num(l.lot_quantity) > 1 ? num(l.lot_quantity) : 0;
  var name = itemNameFromTitle(record) || nameFromSpecs(spec);
  if (!name) return '';
  if (lot) name = pluralizeName(name);
  var article = /^[aeio]/i.test(name) ? 'an' : 'a';
  return 'This listing is for ' + (lot ? 'a lot of ' + lot + ' ' : article + ' ') + name + '.';
}
function firstSentence(text) {
  var t = stripTags(text);
  var m = t.match(/^(.+?[.!?])(?:\s|$)/);
  return (m ? m[1] : t).trim();
}
/**
 * - Overview: one plain sentence. A salesy or multi-sentence overview is cut to its first sentence; if that sentence is still salesy (or empty)
 *   it is replaced by a sentence built from the brand, model and type.
 * - A section heading with nothing under it is removed (Overview is refilled instead). Removed names go in listing.dropped_sections.
 * Everything else in the description is left exactly as written.
 */
function cleanDescription(record) {
  var listing = record && record.listing;
  var html = str(listing && listing.description_html);
  if (!html) return { changed: false, dropped: [] };
  var body = html;
  var parts = body.split(/(<h3>[\s\S]*?<\/h3>)/i);          // [pre, h3, content, h3, content ...]
  var out = [parts[0]], dropped = [];
  for (var i = 1; i < parts.length; i += 2) {
    var head = parts[i], content = parts[i + 1] || '';
    var key = headingKey(head);
    var text = stripTags(content);
    if (key === 'overview') {
      var sentence = firstSentence(content);
      if (!sentence || SALESY_RE.test(sentence) || /^(n\/a|none|see photos)\.?$/i.test(sentence)) sentence = factualOverview(record);
      if (sentence) out.push(head, '<p>' + escHtml(sentence) + '</p>');
      else dropped.push('Overview');                           // nothing to say: no heading either
    } else if (!text) {
      dropped.push(stripTags(head));
    } else out.push(head, content);
  }
  var next = out.join('');
  var changed = next !== html;
  if (changed) listing.description_html = next;
  if (dropped.length) listing.dropped_sections = dropped;
  else if (listing.dropped_sections) delete listing.dropped_sections;
  return { changed: changed, dropped: dropped };
}
/** The whole writer cleanup on one record. Safe to run twice. */
function polishRecord(record) {
  if (!record || !record.listing) return record;
  var l = record.listing;
  if (l.title) { var t = cleanTitle(l.title); if (t !== l.title) l.title = t; }
  cleanDescription(record);
  ensureConditionSection(record);
  fixPowerCordWording(record);
  applyAccessoryWording(record);
  if (l.item_specifics) dropSkuIdentifiers(l.item_specifics, record.sku || (record.meta && record.meta.sku), l.custom_sku);
  return record;
}

module.exports = {
  parseMeasure: parseMeasure, notesMeasure: notesMeasure, photoReadingUntrusted: photoReadingUntrusted, weightFromNotes: weightFromNotes,
  accessoriesApply: accessoriesApply, accessoryState: accessoryState, accessoryConflicts: accessoryConflicts, accessoriesNotIncludedIn: accessoriesNotIncludedIn, notesSayNotIncluded: notesSayNotIncluded, applyAccessoryWording: applyAccessoryWording,
  powerPreference: powerPreference, titleSaysNoPower: titleSaysNoPower, compareAccessories: compareAccessories, accessoryPrompt: accessoryPrompt,
  parseAccessoryReading: parseAccessoryReading, cleanTitle: cleanTitle, cleanDescription: cleanDescription, factualOverview: factualOverview,
  polishRecord: polishRecord, isOwnSku: isOwnSku, dropSkuIdentifiers: dropSkuIdentifiers, usesPowerCord: usesPowerCord, fixPowerCordWording: fixPowerCordWording, cableAttached: cableAttached, ensureConditionSection: ensureConditionSection, ACC_KEYS: ACC_KEYS, SALESY_RE: SALESY_RE
};
