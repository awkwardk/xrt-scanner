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
  { key: 'power', label: 'Power supply / adapter', short: 'power supply', box: 'Power cord / AC adapter included' },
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
    // An older stored reading counted a power cord as "cables", not "power": with a cable in the photo it cannot say the ticked power item is missing.
    if (a.key === 'power' && st.power === true && sv === false && seen.power_rule !== 'any_cord' && seen.cables === true) return;
    if (st[a.key] === true && sv === false) out.push((a.key === 'power' ? powerLabel(record) : a.label) + ' is ticked as included, but the first photo does not show one.');
    if (st[a.key] === false && sv === true) {
      // the cable in the photo is attached to the item, or What's Included already lists it: not a mismatch
      if (a.key === 'cables' && (listedAsIncluded(html, 'cables') || cableAttached(record))) return;
      // an older stored reading counted the power cord as "cables": with the power box ticked, that cable may be the power cord
      if (a.key === 'cables' && seen.power_rule !== 'any_cord' && st.power === true) return;
      out.push((a.key === 'power' ? powerLabel(record) : a.label) + ' is unticked, but the first photo shows one.');
    }
  });
  return { status: out.length ? 'mismatch' : 'ok', mismatches: out };
}
function accessoryPrompt(record) {
  return [
    'Look only at this one photo. It is the first photo of an eBay listing and shows everything that is included.',
    'Answer with JSON only: {"power": true|false|null, "cables": true|false|null, "other": "short list of other accessories shown, or empty"}.',
    '"power" = any power item is visible in the photo: a power cord, AC cable, a power cord attached to the item, a power brick, an AC adapter or a charger. All of these count the same.',
    '"cables" = a cable, cord or wire that is not a power item is visible (speaker wires, USB, Ethernet, video, audio). A power cord or AC cable never counts as "cables".',
    'A data or signal cable attached to the item (a scanner or speaker lead) still counts as "cables".',
    'Use null only if the photo is too unclear to tell. Do not guess from what such items usually come with.',
    PHOTO_STAND_RULE
  ].join('\n');
}
function parseAccessoryReading(data) {
  if (!data || typeof data !== 'object') return null;
  function tri(v) { return v === true ? true : v === false ? false : null; }
  // power_rule marks a reading made with today's prompt, where any power cord counts as "power" (older readings counted power cords as "cables")
  return { power: tri(data.power), cables: tri(data.cables), other: str(data.other).slice(0, 160), power_rule: 'any_cord' };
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

// ───────────────────────── 4. photo stand: never part of the item ─────────────────────────
// Every photo is taken on a wooden swivel board / turntable / lazy Susan. It is never sold with the item. The writer prompts say so (PHOTO_STAND_RULE),
// and this is the safety net after generation: sentences / list entries / specifics that say the item is mounted on, sits on or includes a wooden
// (or swivel / lazy Susan) base, board, platform, stand or turntable are cut, unless Reese's notes or the title mention it.
// Pure text work: it never reads or writes a price, box, quantity, lot count or condition.

var PHOTO_STAND_RULE = [
  'PHOTO STAND — NEVER PART OF THE ITEM: every photo is taken with the item on a wooden swivel board, turntable or lazy Susan. It is a photo prop and is never sold with the item.',
  'Never describe the item as mounted on, attached to, sitting on, bolted to, displayed on, or including a wooden base, board, platform, stand, plinth, turntable, swivel stand or lazy Susan.',
  'Never list it, its mounting bolts or its nuts as included, in the title, the overview, What\'s Included, Condition, Specifications, item specifics or the condition box. Describe the item as if the board were not in the photo.',
  'A wooden base, stand or plinth that is clearly part of the item itself (a lamp, clock, sculpture or speaker) is not the photo stand and may be described.',
  'The only exception: the seller notes explicitly say that base or board is part of what is sold (for example "comes with wooden display base"). Then follow the notes.'
].join('\n');

// What is cut is clear photo-prop wording only; when unsure the text stays:
//  1. mounted / bolted / screwed / attached ONTO a wooden base, board, platform, plate or turntable (the 3264 / 3228 leak), with its mounting bolts
//  2. lazy Susan, "wooden swivel base/stand/board", swivel board / turntable, "photo stand/turntable/board" wherever they appear
//  3. a bare "wooden base / board / platform" ("wooden base platform", 3196) that is an entry of an Included list, a specifics value, or an item in an
//     "includes ..." / accessory list. "with a wooden base" (lamp, clock), "display base", "plinth", "pedestal", "base station", a wooden turntable plate stay.
var WOOD = '(?:wood(?:en)?|plywood|mdf)';
var WOOD_BROAD = '(?:wood(?:en)?|plywood|mdf|particle\\s?board|oak|walnut|pine|maple|cherry|birch|mahogany|bamboo|teak|ash|beech)';
var NOT_BASE_TAIL = '(?!\\s+(?:station|stations|game|games|puzzle|colou?r|colou?red|finish|tone|stain|grain|look|pattern|trim|texture)\\b)';
var ART = '(?:(?:an?|the|its|their|our)\\s+)?';
var ADJ = '(?:(?:custom|small|large|sturdy|solid|simple|flat|square|round|rotating)\\s+){0,2}';
var MID = '(?:(?:swivel|mounting|photo|photography|rotating|revolving|round|circular|square|rectangular|flat|base)\\s+)*';
// Things whose wooden base / stand / plinth is part of the item. When the title, the notes or the text itself names one, its base stays.
var REAL_WORD = '(?:lamps?|lanterns?|clocks?|sculptures?|statues?|statuettes?|figurines?|trophy|trophies|speakers?|vases?|busts?|awards?|plaques?|candlesticks?|candelabras?|globes?|music\\s+box(?:es)?|jewel(?:l)?ery\\s+box(?:es)?)';
var REAL_HEAD_RE = new RegExp('^' + REAL_WORD + '$', 'i');
var TITLE_FILLER_RE = /^(?:pair|pairs|set|sets|lot|of|unit|units|new|used|working|tested|untested|vintage|antique|retro|classic|nice|great|rare|original|oem|genuine|and|or|\d+|pcs?|pack|only|parts|repair|as|is|read)$/i;
// "Real item" = the lamp / clock / statue / speaker IS the thing: its head noun is that word. "Phone Stand Alarm Clock Holder" and "photo taken under lamp light" are not.
function headWord(chunk) {
  var words = str(chunk).split(/[\s\/]+/).map(function (w) { return w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''); }).filter(Boolean);
  while (words.length && TITLE_FILLER_RE.test(words[words.length - 1])) words.pop();
  return words.length ? words[words.length - 1] : '';
}
function titleHeadReal(title) {
  var t = str(title).split(/\s(?:with|w\/|for|from|featuring|includes?|including|-|–)\s|[,(]/i)[0];
  var two = str(headWord(t.replace(/\s+(?:box|boxes)\s*$/i, ' box')));
  return REAL_HEAD_RE.test(two) || /\b(?:music|jewel(?:l)?ery)\s+box(?:es)?\s*$/i.test(t.trim());
}
// the subject of one sentence, or any entry of a short list, is the real item ("The statue is mounted ...", "Each speaker is bolted ...", "lamp, wooden base")
function unitSubjectReal(plain) {
  var t = str(plain).replace(/^\s*(?:includes?|included|including|plus)\s*:?\s*/i, '');
  var subj = t.split(/\b(?:is|are|was|were|has|have|had|holds?|sits?|rests?|stands?(?=\s+(?:on|upon|atop|upright|alone|next|in|at|about|\d)\b)|features?|includes?|comes?|mounted|attached|bolted|screwed|fastened|secured|which|that|with|on)\b/i)[0].replace(/^\s*(?:the|this|that|these|those|each|both|all|every|our|its|an?)\s+/i, '');
  if (/^[^,;]+,\s*(?:which|that|mounted|attached|bolted)\b/i.test(t)) subj = subj.split(',')[0];   // "The lamp, which is mounted ...": the subject is before the comma
  if (subj.trim() && !/[,;]/.test(subj) && REAL_HEAD_RE.test(headWord(subj))) return true;
  if (/\b(?:is|are|was|were|has|have|had|holds?|mounted|attached|bolted|screwed)\b/i.test(t)) return false;
  return t.split(/\s*[,;]\s*|\s+and\s+/i).some(function (e) { return REAL_HEAD_RE.test(headWord(e)); });
}
var PHOTO_T = '(?:\\blazy[\\s-]?susans?\\b|\\b' + WOOD + '\\s+swivel(?:ing)?\\s+(?:base|stand|board|platform|plate|turntable)s?\\b|\\bswivel(?:ing)?\\s+(?:board|turntable)s?\\b|\\bphoto(?:graphy)?\\s+(?:stand|turntable|board|platform|base)s?\\b)';
var MOUNT_V = '(?:mounted|attached|affixed|secured|fastened|bolted|screwed|clamped|installed|mounts?)';
var PROP_V = '(?:mounted|attached|affixed|secured|fastened|bolted|screwed|clamped|installed|mounts?|sits?|sitting|sat|rests?|resting|placed|set|displayed|standing|seated|perched|positioned)';
var PREP = '(?:on|onto|to|atop|upon)';
var LEAD = '(?:(?:and|which|that|is|are|being|was|were)\\s+)*';
var HARDWARE_TAIL = '(?:\\s+(?:and\\s+)?(?:mounting\\s+)?(?:bolts?|nuts?|screws?|hardware)(?:\\s+(?:with|and)\\s+(?:\\w+\\s+)?(?:nuts?|washers?|bolts?|screws?))?)?';
var BARE_TT = '(?:(?:an?|the)\\s+)(?:\\w+\\s+)?(?:turntable|swivel(?:ing)?\\s+(?:base|stand|platform|plate))\\b';   // a real turntable / swivel base exists: only after a mount verb
var NOT_RELATIVE = '(?!\\s*,?\\s*(?:which|that|where|who)\\b)';       // "attached to a wooden base which holds the vials": cutting would orphan the rest, so it stays
function rx(src, flags) { return new RegExp(src, flags || 'ig'); }
var _modes = {};
/** The patterns for one mode. real = the text is about a lamp / clock / statue / speaker...: its wooden base, platform, stand and plinth are the item's own, only a board / turntable / photo wording is cut. */
function modeRes(real) {
  var key = real ? 'real' : 'plain';
  if (_modes[key]) return _modes[key];
  var FOR_PHOTO = '(?=\\s+for\\s+(?:the\\s+|a\\s+)?(?:photos?|pictures?|photography|photographs?)\\b)';
  // plain: a wooden base / board / platform ...; real item (lamp, statue ...): only a turntable / plate / disc, or a board "for the photo" - its own base, platform and a plain board stay
  var TARGET_W = real ? '(?:' + ADJ + '\\b' + WOOD + '\\s+' + MID + '(?:turntable|plate|disc|disk)s?\\b' + NOT_BASE_TAIL + '|' + ADJ + '\\b' + WOOD + '\\s+' + MID + 'boards?' + FOR_PHOTO + ')'
    : ADJ + '\\b' + WOOD + '\\s+' + MID + '(?:base|board|platform|turntable|plate|disc|disk)s?\\b' + NOT_BASE_TAIL;
  var BARE_CORE = real ? WOOD + '\\s+' + MID + 'boards?' + FOR_PHOTO : WOOD + '\\s+' + MID + '(?:platform|board|base)s?\\b' + NOT_BASE_TAIL;
  var BARE = ART + BARE_CORE;
  var BARE_PLAIN = '\\b' + BARE_CORE;
  var o = {
    BARE: BARE, BARE_PLAIN: BARE_PLAIN, BARE_PLAIN_RE: rx(BARE_PLAIN, 'i'),
    CLAUSE_BODY: LEAD + MOUNT_V + '\\s+' + PREP + '\\s+' + ART + '(?:' + TARGET_W + '|' + PHOTO_T + ')' + '(?:\\s+for\\s+(?:the\\s+|a\\s+)?(?:photos?|pictures?|photography|photographs?)\\b)?' + NOT_RELATIVE,
    CLAUSE_TT: LEAD + MOUNT_V + '\\s+' + PREP + '\\s+' + BARE_TT + NOT_RELATIVE,
    HW_ON: '(?:mounting\\s+)?(?:bolts?|nuts?|screws?|hardware)(?:\\s+(?:with|and)\\s+(?:\\w+\\s+)?(?:nuts?|washers?|bolts?|screws?))?\\s+(?:on|to|into|through)\\s+' + ART + TARGET_W,   // the stand's own hardware
    PHOTO_CLAUSE: '(?:' + LEAD + PROP_V + '\\s+' + PREP + '\\s+|\\b(?:with|and|includes?|including|plus|on)\\s+)?' + ART + PHOTO_T,
    BARE_ENTRY_RE: rx('^\\s*(?:(?:includes?|included|including|plus|and)\\s*:?)?\\s*' + BARE + '\\s*$', 'i')
  };
  o.ANY_RE = rx('(?:' + o.HW_ON + ')|(?:' + o.CLAUSE_BODY + ')|(?:' + o.PHOTO_CLAUSE + ')|' + BARE_PLAIN, 'i');
  _modes[key] = o;
  return o;
}
var TT_RE = rx('\\b' + MOUNT_V + '\\s+' + PREP + '\\s+' + BARE_TT, 'i');
var ACC_WORD_RE = /\b(?:cords?|cables?|wires?|remotes?|adapters?|adaptors?|chargers?|manuals?|batter(?:y|ies)|power\s+supply|bolts?|nuts?|screws?|cases?|bags?|stylus|cartridge|feet)\b/i;
var OTHER_VERB_RE = /\b(?:is|are|was|were|has|have|had|holds?|features?|includes?|contains?|comes?|works?|measures?|offers?|provides?|supports?|powers?|tested|shows?|displays?|runs?|turns?|connects?|fits?|stores?|accepts?|weighs?)\b/i;
var VERB_START_RE = /^(?:has|have|had|holds?|features?|includes?|contains?|comes?|works?|measures?|offers?|provides?|supports?|powers?|is|are|was|were|runs?|fits?|stores?|accepts?|weighs?|shows?|displays?|connects?|turns?)\b/i;
var PHOTO_WORDING_RE = /\bphoto(?:graphy|graphs?)?\s+(?:stand|prop|board|turntable|platform|base)\b|\bfor\s+(?:the\s+|our\s+)?(?:photos?|pictures?|photography|photographs?)\b|\b(?:just|only)\s+(?:a\s+|the\s+)?(?:prop|photo\s+prop)\b/i;
var NEGATION_RE = /\b(?:no|not|without|isn'?t|aren'?t|doesn'?t|never|ignore|ignoring|excluding|except|excluded)\b|\bfor\s+(?:the\s+)?(?:photos?|pictures?)\b|\bphoto\s+(?:stand|prop|board|turntable)\b/i;

// Do the notes say the base is sold? A negation only counts when it is in the same clause as the base ("wooden base not included", "no wooden base"):
// "not tested, wooden base included" and "no power cord, oak base included" still protect it.
function noteMentionsStand(notes) {
  var n = str(notes);
  if (!n) return false;
  var re = rx('\\b' + WOOD_BROAD + '\\s+' + '(?:(?:display|swivel|mounting|photo|rotating|round|circular|square|rectangular|flat|base)\\s+)*' + '(?:base|board|platform|stand|plinth|pedestal|turntable|plate)s?\\b' + NOT_BASE_TAIL +
    '|\\blazy[\\s-]?susans?\\b|\\b(?:display|swivel)\\s+(?:base|board|platform|stand)s?\\b|\\b' + MOUNT_V + '\\s+' + PREP + '\\s+' + BARE_TT);
  var m;
  while ((m = re.exec(n))) {
    var sent = (n.slice(0, m.index).split(/[.;!?\n]/).pop() || '') + m[0] + (n.slice(m.index + m[0].length).split(/[.;!?\n]/)[0] || '');
    if (PHOTO_WORDING_RE.test(sent)) continue;          // "just the photo stand, wooden board": the sentence calls it a photo prop
    var before = n.slice(0, m.index), after = n.slice(m.index + m[0].length);
    var b = before.split(/[.;!?,\n]|\b(?:and|but|while)\b/i).pop();          // the clause the base sits in
    var a = after.split(/[.;!?,\n]|\b(?:and|but|while)\b/i)[0];
    if (!NEGATION_RE.test(b + ' ' + m[0] + ' ' + a)) return true;
  }
  return false;
}
function wordCount(t) { return (stripTags(t).match(/[A-Za-z0-9][A-Za-z0-9'\-]*/g) || []).length; }
function cap(t) { return str(t).replace(/^(\s*(?:<[^>]+>\s*)*)([a-z])/, function (_, a, c) { return a + c.toUpperCase(); }); }
function tidyAfterCut(t, orig) {
  var out = str(t).replace(/\(\s*\)/g, ' ').replace(/\s+([,.;:!?)])/g, '$1').replace(/\(\s+/g, '(').replace(/([,;:])\s*([.!?])/g, '$2').replace(/,\s*,+/g, ',').replace(/,\s*(and|or)\s*,/gi, ' $1').replace(/\b(and|or)\s*,/gi, '$1').replace(/;\s*;/g, ';');
  for (var i = 0; i < 3; i++) {                         // a dangling word can sit behind a comma and the comma behind a word
    out = out.replace(/^[\s,;:\-–]+/, '').replace(/[\s,;:\-–]+$/, '')
      .replace(/\s+(?:with|on|onto|and|or|but|plus|to|for|the|a|an|its|each|both|all|every|including|includes?|has|have|comes?)\s*$/i, function (m) {
        var w = m.trim().toLowerCase();
        return orig != null && new RegExp('\\b' + w + '\\s*[.!?]?$', 'i').test(str(orig)) ? m : '';       // "powers on" / "turns on": a word the sentence already ended with stays
      });
  }
  return out.replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ').trim();
}
// text that must never be left behind by a cut: empty brackets, doubled or leading punctuation, a leading "and", a trailing "and" / ";"
function brokenText(t) {
  var x = stripTags(t).trim();
  return /\(\s*\)|\[\s*\]|,\s*,|;\s*;|^[,;:)\]]|^(?:and|or|but|which|that)\b/i.test(x) || /(?:\b(?:and|or|but|which|that|with)\b|[,;(\-–:])\s*[.!?]?$/i.test(x) || /\b(?:is|are|was|were|has|have|had|of|to|in)\s*[.!?]?$/i.test(x) || /\(\s*[,;]|[,;]\s*\)/.test(x) || (x.split('(').length !== x.split(')').length);
}
// "Includes power cord, wooden base, remote" / "Power cord and wooden base": the stand item goes, the others stay
function cutBareFromList(text, M) {
  var BARE = M.BARE, t = text;
  var A = rx('\\s*[,;]\\s*(?:and\\s+|or\\s+)?' + BARE + '(?=\\s*(?:,|;|\\band\\b|$))');                 // ", wooden base" / ", and wooden base"
  var A2 = rx('\\s+and\\s+' + BARE + '(?=\\s*$|\\s*[,;])');                                        // "cord and wooden base"
  var B = rx('\\b(includes?|including|plus)\\s+' + BARE + '\\s*(?:,\\s*(?:and\\s+)?|\\s+and\\s+)');  // "Includes wooden base and cord" -> "Includes cord"
  var C = rx('\\b(includes?|including|plus)\\s+' + BARE + '\\s*$');                                  // "Includes wooden base" -> fragment
  t = t.replace(B, '$1 ').replace(C, '$1');
  if (/\b(?:includes?|including|plus)\b/i.test(text) || ACC_WORD_RE.test(text)) t = t.replace(A, '').replace(A2, '');
  if (t !== text) t = t.replace(/^([^,]*\w),\s+(and|or)\s+/i, '$1 $2 ');           // two items left: no comma before "and"
  return t;
}
/**
 * Cuts one mount / photo-stand clause out of a sentence by its structure and returns the clean sentence, or null when no clean sentence is left.
 *   "The holder is mounted on a wooden base and has 12 slots"  -> "The holder has 12 slots"
 *   "It was mounted on a wooden board and tested, and works"   -> "It was tested, and works"
 *   "The holder has 12 slots, and it is mounted on a wooden base" -> "The holder has 12 slots"
 *   "Vial holder (mounted on a wooden base) with 12 slots"     -> "Vial holder with 12 slots"
 *   "... mounted on a wooden base; it has 12 slots" / ", and the slots are clean" -> the second clause, capitalised
 *   "Mounted on wooden base and includes power cord"          -> "Includes power cord"
 *   "Unit mounted on a wooden board - tested"                 -> "Tested"
 */
function cutClause(body, clauseSrc, hw) {
  var s = body, guard = 0, m;
  var paren = rx('\\(\\s*(?:' + clauseSrc + ')' + hw + '\\s*\\)', 'i'), wrapped = rx(',\\s*(?:' + clauseSrc + ')' + hw + '\\s*,', 'i');
  var general = rx('\\s*,?\\s*(?:(?:and|but|while)\\s+(?:it|they|this|that)\\s+)?(?:' + clauseSrc + ')' + hw, 'i');
  while (guard++ < 4) {
    if (paren.test(s)) { s = s.replace(paren, ' '); continue; }
    if (wrapped.test(s)) {                                                            // "The holder, mounted on its wooden base, holds 12 vials" -> no commas; "Light scuffs, mounted on a board, tested" -> one comma
      s = s.replace(wrapped, function (mm, off) {
        var nxt = s.slice(off + mm.length).trim(), before = s.slice(0, off);
        if (/^and\s+(?:it|they|this|that)\b/i.test(nxt)) return ', ';                      // a new clause keeps its comma
        var lastW0 = (stripTags(before).trim().split(/\s+/).pop() || '');
        if (/^(?:with|for|in|on|at|of)\b/i.test(nxt)) return (wordCount(before) <= 1 || /(?:ed|ing)$/i.test(lastW0)) ? ', ' : ' ';   // "Tested, with a USB cable" / "Glass vial holder with 12 slots"
        if (/^(?:and|or)\b/i.test(nxt)) return ' ';                      // the comma only separated the cut clause: ", and a power cord" -> " and a power cord"
        if (VERB_START_RE.test(nxt)) {                                                         // "The holder, mounted ..., holds" -> no comma; "Tested, mounted ..., powers on" -> "Tested, powers on"
          var lastW = (stripTags(before).trim().split(/\s+/).pop() || '');
          return (wordCount(before) <= 1 || /(?:ed|ing|clean|good|great|fine)$/i.test(lastW)) ? ', ' : ' ';
        }
        return ', ';
      });
      continue;
    }
    m = general.exec(s);
    if (!m) break;
    var P = s.slice(0, m.index), F = s.slice(m.index + m[0].length), F0 = F.replace(/^\s+/, '');
    var beM = m[0].match(/\b(is|are|was|were|sits?|sat|rests?)\b/i), be = beM ? beM[1].toLowerCase() : '';
    var Pverb = OTHER_VERB_RE.test(P), res;
    var part = F0.match(/^(?:,\s*|;\s*|and\s+)?([a-z]+ed\b[\s\S]*)$/i);      // "tested and clean" / "and tested, and works"
    var clauseAfter = F0.match(/^(?:[,;]\s*)(?:(?:and|but|while|so)\s+)?((?:it|they|this|that|the|these|those|its)\b[\s\S]*)$/i);
    var andVerb = F0.match(/^,?\s*(?:and\s+)([\s\S]+)$/i);
    var dash = F0.match(/^[-–—:]\s*([\s\S]+)$/);
    var relative = /^\s*,?\s*(?:which|that)\b/i.test(m[0]);
    var commaVerb = F0.match(/^,\s*([\s\S]+)$/);
    var andClause = F0.match(/^,?\s*and\s+((?:it|they|this|that|the|these|those|its)\b[\s\S]*)$/i);
    var rest = F0.replace(/^,\s*/, '');
    if (relative && F0) {                                                              // the whole ", which / that is mounted ..." clause goes
      var rAnd = F0.match(/^(?:and\s+|;\s*)([\s\S]+)$/i), rCommaAnd = F0.match(/^,\s*and\s+([\s\S]+)$/i);
      if (rAnd && VERB_START_RE.test(rAnd[1])) res = P + ' ' + rAnd[1];                // "..., which is mounted on a wooden base and has 12 slots, is clean" -> "The holder has 12 slots, is clean"
      else if (rAnd && /^[a-z]+ed\b/i.test(rAnd[1])) res = P + ' ' + (be === 'sits' || be === 'rests' || !be ? 'is' : be) + ' ' + rAnd[1];   // "... and tested, works" -> "The unit is tested, works"
      else if (rCommaAnd && /^(?:it|they|this|that)\b/i.test(rCommaAnd[1])) res = Pverb ? P + ', and ' + rCommaAnd[1] : cap(rCommaAnd[1]);
      else if (rCommaAnd) res = P + ' and ' + rCommaAnd[1];                            // "The unit, which is mounted ..., and the remote are included" -> "The unit and the remote are included"
      else if (/^(?:with|for|in|on|at|of)\b/i.test(rest)) res = P + ' ' + rest;         // "Glass vial holder, which is mounted ..., with 12 slots"
      else if (/^[a-z]+ed\b/i.test(F0) && !/^,/.test(F0)) res = P + ' ' + (be === 'sits' || be === 'rests' || !be ? 'is' : be) + ' ' + F0;   // "which is bolted to a wooden base tested"
      else if (VERB_START_RE.test(rest)) res = P + ' ' + rest;                          // "holds 12 vials", ", holds 12 vials", ", is clean": no stray comma before the verb
      else res = P + (/^,/.test(F0) ? ', ' : ' ') + rest;                              // "Vial holder, which is mounted ..., 12 slots"
    }
    else if (relative) res = (be && !Pverb) ? null : P;
    else if (!F0) res = (be && !Pverb) ? null : P;
    else if (clauseAfter && !Pverb) res = cap(clauseAfter[1]);                 // the subject was only "The holder": the second clause is the sentence
    else if (clauseAfter) res = P + (/^[,;]/.test(F0) ? F0.charAt(0) : ',') + ' ' + clauseAfter[1];
    else if (andClause && !be && !Pverb && /^(?:the|its|these|those)\b/i.test(andClause[1])) res = P + ' and ' + andClause[1];   // "The holder mounted on a wooden base and the remote are included"
    else if (andClause) res = Pverb ? P + ' and ' + andClause[1] : cap(andClause[1]);          // "... mounted on a wooden base and it has 12 slots" -> "It has 12 slots"
    else if (commaVerb && VERB_START_RE.test(commaVerb[1])) res = P + ' ' + commaVerb[1];     // "Item mounted on a wooden board for the photo, includes power cord" -> "Item includes power cord"
    else if (andVerb && VERB_START_RE.test(andVerb[1])) res = P + ' ' + andVerb[1];       // "is mounted ... and has 12 slots" -> "has 12 slots"
    else if (part && be && (/^(?:,|and)/i.test(F0) || true) && /^[a-z]+ed\b/i.test(part[1])) res = P + ' ' + (be === 'sits' || be === 'sit' || be === 'sat' || be === 'rests' || be === 'rest' ? 'is' : be) + ' ' + part[1];
    else if (part && !be) res = P + ' ' + part[1];
    else if (dash) res = wordCount(P) <= 3 ? cap(dash[1]) : P + ' - ' + dash[1];
    else if (!be && /^(?:and|or|but)\b/i.test(F0)) return null;                     // "The rack, mounted on a wooden base and holding 12 vials, is clean": no clean sentence
    else if (!be) res = P + (/^[,;)]/.test(F0) ? '' : ' ') + F0;                     // "Glass vial holder with 12 slots mounted on a wooden base with brass feet"
    else res = Pverb ? P + ' ' + F0 : null;
    if (res === null) return null;
    s = res;
    if (be && !OTHER_VERB_RE.test(s) && !/^[A-Z]/.test(s.trim())) { /* nothing */ }
  }
  s = tidyAfterCut(s, body);
  return s;
}
/** One unit of copy (a sentence, a list entry or a specific value). Returns '' when the unit is only about the stand, else the unit without the stand. */
function cutStandFromUnit(unit, opts) {
  opts = opts || {};
  var u = str(unit);
  var plain = stripTags(u).trim().replace(/[.!?]+$/, '');
  var M = modeRes(!!opts.real || unitSubjectReal(plain));
  var hasTT = !opts.titleHasTurntable && TT_RE.test(u);
  if (!M.ANY_RE.test(u) && !hasTT) return u;
  // a whole entry that is only a bare wooden base: cut under an Included list, with an "Included:" label, or when it says platform / board; a plain "Wooden base" elsewhere stays
  if (opts.entry && M.BARE_ENTRY_RE.test(plain) && (opts.included !== false || /^\s*(?:includes?|included|including|plus)\b/i.test(plain) || /\b(?:platform|board)s?\b/i.test(plain))) return '';
  var punct = (u.match(/([.!?])\s*$/) || [])[1] || '';
  var body = u.replace(/[.!?]\s*$/, '');
  var hw = opts.keepHardware ? '' : HARDWARE_TAIL;
  var sources = [M.HW_ON, M.CLAUSE_BODY].concat(hasTT ? [M.CLAUSE_TT] : []).concat([M.PHOTO_CLAUSE]);
  var cut = body;
  for (var i = 0; i < sources.length && cut !== null; i++) cut = cutClause(cut, sources[i], i === 0 ? '' : hw);
  var cutDone = cut !== body;
  if (cut === null) return '';
  // a bare wooden base / board / platform: whole entries and list items only
  if (opts.entry) {
    var items = cut.split(/\s*(?:,|;)\s*/);
    if (items.length > 1 && ACC_WORD_RE.test(stripTags(cut))) {                    // "Power cord, wooden base, remote": the other items are accessories. "Lamp, wooden base, shade" stays
      cut = items.filter(function (x) { return !M.BARE_ENTRY_RE.test(stripTags(x).trim().replace(/[.!?]+$/, '')); }).join(', ');
    }
  }
  var listCut = false;
  if (M.BARE_PLAIN_RE.test(cut)) { var lc = cutBareFromList(cut, M); listCut = lc !== cut; cut = lc; }
  cut = tidyAfterCut(cut, body);
  if (cut === tidyAfterCut(body, body)) return u;
  if (/^[A-Z]/.test(body.replace(/^<[^>]*>/, '').trim())) cut = cap(cut);
  // a clause cut that leaves no verb ("The holder is mounted on a wooden base" -> "The holder"), or text that is broken, goes whole
  var ownVerb = !opts.entry && /\b(?:is|are|was|were|being|sits?|sitting|sat|rests?|resting|stands?|standing|mounts?)\b/i.test(body.replace(cut, '')) && cutDone;
  if (ownVerb && !OTHER_VERB_RE.test(cut) && !/^[A-Z][^,;]*\bwith\b/.test(cut)) return '';
  if (brokenText(cut)) return '';
  var min = (opts.entry || (listCut && !cutDone)) ? 1 : 3;
  if ((wordCount(cut) < min && !(cutDone && OTHER_VERB_RE.test(cut))) || (opts.entry && /:\s*(?:<\/[a-z]+>\s*)*$/i.test(cut)) || /^(?:includes?|including|comes?|come|has|have|features?|featuring|plus|with)\b/i.test(cut) && wordCount(cut) < 2) return '';
  return cut + (opts.entry ? '' : punct);
}
function cutStandFromText(text, opts) {
  var bits = str(text).split(/(?<=[.!?])\s+/);
  var kept = [];
  bits.forEach(function (b) { var n = cutStandFromUnit(b, opts); if (n.trim()) kept.push(n); });
  return kept.join(' ');
}
function cutStandFromHtml(html, opts) {
  var s = str(html);
  if (!s || !(modeRes(false).ANY_RE.test(s) || TT_RE.test(s))) return s;
  var parts = s.split(/(<(?:p|li|td)\b[^>]*>[\s\S]*?<\/(?:p|li|td)>)/i);
  var heading = null;                                                          // the last <h3> before this part: only an Included list makes a plain "Wooden base" entry a claim
  var out = parts.map(function (part, i) {
    var hs = part.match(/<h3[^>]*>([\s\S]*?)<\/h3>/gi);
    if (hs) heading = stripTags(hs[hs.length - 1]);
    opts = Object.assign({}, opts, { included: heading === null || /includ|in the box|contents|accessor|bundle/i.test(heading) });
    if (i % 2 === 1) {                                                         // a paragraph, list entry or cell
      var m = part.match(/^(<(p|li|td)\b[^>]*>)([\s\S]*?)(<\/\2>)$/i);
      if (!m) return part;
      var isLi = /^(?:li|td)$/i.test(m[2]);
      var next = isLi ? cutStandFromUnit(m[3], Object.assign({}, opts, { entry: true })) : cutStandFromText(m[3], opts);
      return next.trim() ? m[1] + next + m[4] : '';
    }
    return part.split(/(<[^>]+>)/).map(function (seg) { return /^</.test(seg) ? seg : cutStandFromText(seg, opts); }).join('');
  }).join('');
  return out === s ? s : out.replace(/<(ul|ol)\b[^>]*>\s*<\/\1>/gi, '');             // a list this emptied goes with its entries
}
/** The identify step's "includes" text ("cable, wooden base, adapter"): entries about the photo stand are dropped unless the notes say it is sold. */
function cleanIncludesText(text, notes, context) {
  var t = str(text);
  if (!t || noteMentionsStand(notes)) return t;
  var real = titleHeadReal(context) || unitSubjectReal(t);                     // "lamp, wooden base": the base is the lamp's
  if (!(modeRes(false).ANY_RE.test(t) || TT_RE.test(t))) return t;
  return t.split(/\s*[;,]\s*|\s+and\s+(?=(?:an?\s+)?(?:wood|swivel|lazy))/i).map(function (x) { return cutStandFromUnit(x, { entry: true, real: real }); }).filter(function (x) { return str(x).trim(); }).join(', ');
}
// only clear leak wording leaves a title: "... Mounted on Wooden Board", lazy Susan, photo stand. "Lamp With Wooden Base" and "Sculpture on Wooden Base" stay
function stripStandFromTitle(title) {
  var t = str(title), M = modeRes(titleHeadReal(t));
  var out = t.replace(rx('\\s*(?:,|-|–)?\\s*' + M.CLAUSE_BODY), ' ').replace(rx('\\s*(?:,|-|–)?\\s*' + M.PHOTO_CLAUSE), ' ').replace(/\s{2,}/g, ' ').trim();
  return out || t;
}
// a title that itself names a wooden base / stand ("Brass Lamp With Wooden Base", "Wooden Stand For Speakers") means it is part of the item
function titleNamesStand(title) {
  return /\b(?:wood(?:en)?|plywood|mdf)\s+(?:\w+\s+)?(?:base|stand|plinth|pedestal|board|platform|turntable)\b/i.test(stripStandFromTitle(title)) || /\blazy[\s-]?susan\b/i.test(str(title));
}
/**
 * Takes the photo stand out of a saved record: description, condition box, title, item specifics and the saved Included list.
 * Skipped when the notes (or extraNotes: a regenerate fix note) say the base is part of what is sold, and for text the title itself names
 * (a "wooden stand" listing, or a record player titled "turntable"). Returns the list of fields it changed ([] = nothing to do).
 */
function stripPhotoStand(record, extraNotes) {
  var changed = [];
  if (!record || !record.listing) return changed;
  var l = record.listing, m = record.meta || {};
  var notes = [notesText(record), m.accessories && m.accessories.other, extraNotes].filter(Boolean).join('\n');
  if (noteMentionsStand(notes)) return changed;
  // a title that names a wooden base / stand as part of the item keeps everything; one that only says "... Mounted on Wooden Board" is the leak
  if (titleNamesStand(l.title)) return changed;
  var vis = record.visionData || {}, idn = (m.identified_item && m.identified_item.item_name) || '';
  var opts = { real: titleHeadReal(l.title || vis.item_name || idn), titleHasTurntable: /\b(?:turntable|swivel)\b/i.test(str(l.title) + ' ' + str(record.ebay_category_name)), keepHardware: /\b(?:bolts?|nuts?|screws?|hardware)\b/i.test(notes) };
  ['description_html', 'condition_box'].forEach(function (k) {
    if (!l[k]) return;
    var next = cutStandFromHtml(l[k], opts);
    if (next !== l[k]) { l[k] = next; changed.push(k); }
  });
  if (l.title) { var tt = stripStandFromTitle(l.title); if (tt !== l.title) { l.title = tt; changed.push('title'); } }
  var specs = l.item_specifics;
  if (specs && typeof specs === 'object' && !Array.isArray(specs)) {
    Object.keys(specs).forEach(function (k) {
      var v = specs[k];
      var one = function (x) { return typeof x === 'string' ? cutStandFromUnit(x, { entry: true, titleHasTurntable: opts.titleHasTurntable, keepHardware: opts.keepHardware, real: opts.real }) : x; };
      if (Array.isArray(v)) {
        var nv = v.map(one).filter(function (x) { return !(typeof x === 'string' && !x.trim()); });
        if (nv.length !== v.length || nv.some(function (x, i) { return x !== v[i]; })) { if (nv.length) specs[k] = nv; else delete specs[k]; changed.push('item_specifics.' + k); }
      } else if (typeof v === 'string') {
        var parts = v.split(/\s*[;,]\s*/), sep = /;/.test(v) ? '; ' : ', ';
        var kept = parts.map(one).filter(function (x) { return String(x).trim(); });
        var joined = kept.join(sep);
        if (joined !== v) { if (joined) specs[k] = joined; else delete specs[k]; changed.push('item_specifics.' + k); }
      }
    });
  }
  var l2 = record.l2;
  if (l2 && Array.isArray(l2.included)) {
    var inc = l2.included.map(function (x) { return typeof x === 'string' ? cutStandFromUnit(x, { entry: true, titleHasTurntable: opts.titleHasTurntable, keepHardware: opts.keepHardware, real: opts.real }) : x; }).filter(function (x) { return !(typeof x === 'string' && !x.trim()); });
    if (inc.length !== l2.included.length || inc.some(function (x, i) { return x !== l2.included[i]; })) { l2.included = inc; changed.push('l2.included'); }
  }
  return changed;
}

/** The whole writer cleanup on one record. Safe to run twice. */
function polishRecord(record, extraNotes) {
  if (!record || !record.listing) return record;
  var l = record.listing;
  stripPhotoStand(record, extraNotes);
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
  polishRecord: polishRecord, stripPhotoStand: stripPhotoStand, cutStandFromHtml: cutStandFromHtml, cutStandFromUnit: cutStandFromUnit, noteMentionsStand: noteMentionsStand, PHOTO_STAND_RULE: PHOTO_STAND_RULE, cleanIncludesText: cleanIncludesText, isOwnSku: isOwnSku, dropSkuIdentifiers: dropSkuIdentifiers, usesPowerCord: usesPowerCord, fixPowerCordWording: fixPowerCordWording, cableAttached: cableAttached, ensureConditionSection: ensureConditionSection, ACC_KEYS: ACC_KEYS, SALESY_RE: SALESY_RE
};
