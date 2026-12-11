'use strict';
// Choosing among eBay's category suggestions (Taxonomy get_category_suggestions). The top hit is NOT taken blindly: a suggestion
// that conflicts with what the item is (a toner landing in Ink Cartridges, an RFID reader landing in "Other Retail & Services")
// loses to a later suggestion that fits the title, model and type. Pure: no network, no files.

var STOP = { the: 1, and: 1, for: 1, with: 1, new: 1, used: 1, lot: 1, of: 1, in: 1, to: 1, a: 1, an: 1, or: 1, w: 1, pro: 1, black: 1, white: 1, gray: 1, grey: 1,
  silver: 1, blue: 1, red: 1, tested: 1, working: 1, parts: 1, repair: 1, open: 1, box: 1, sealed: 1, untested: 1, power: 1, cord: 1, cable: 1, only: 1, oem: 1, genuine: 1 };

function words(text) {
  return String(text == null ? '' : text).toLowerCase().replace(/&/g, ' ').split(/[^a-z0-9]+/).filter(Boolean).map(function (w) {
    return w.length > 3 && /s$/.test(w) && !/ss$/.test(w) ? w.replace(/ies$/, 'y').replace(/s$/, '') : w;
  });
}
// item-kind rules: when the item text matches `item`, a category name must match `want` (bonus) and must not match `forbid` (penalty).
var FAMILIES = [
  { item: /\btoner\b/i, want: /\btoner\b/i, forbid: /\bink\b|\binkjet\b|\bribbon\b/i },
  { item: /\b(ink|inkjet)\b/i, notItem: /\btoner\b/i, want: /\bink\b|\binkjet\b/i, forbid: /\btoner\b/i },
  { item: /\brfid\b/i, want: /\brfid\b/i, forbid: /^$/ },
  { item: /\bbarcode\b|\bscanner\b/i, notItem: /\b(flatbed|document|photo)\b/i, want: /\bbarcode\b|\bscanner\b/i, forbid: /^$/ }
];
var GENERIC = /(^|\b)(other|miscellaneous|everything else|unclassified)\b/i;

/**
 * item: { title, brand, model, product_type }. candidates: [{ category_id, category_name, ancestors: ['Business & Industrial', ...] }]
 * in eBay's own relevance order. Returns { index, candidate, score, reason } for the best fit; ties keep eBay's order.
 */
function pickCategory(item, candidates) {
  item = item || {};
  var list = Array.isArray(candidates) ? candidates : [];
  if (!list.length) return null;
  var brandModel = {}; words(item.brand).concat(words(item.model)).forEach(function (w) { brandModel[w] = 1; });
  var nouns = {};
  words([item.product_type, item.title].join(' ')).forEach(function (w) { if (w.length >= 3 && !STOP[w] && !brandModel[w] && !/^\d+$/.test(w) && !(/\d/.test(w) && /[a-z]/.test(w))) nouns[w] = 1; });
  var itemText = [item.title, item.model, item.product_type].join(' ');
  var scored = list.map(function (c, i) {
    var name = String(c.category_name || '');
    var ancestors = Array.isArray(c.ancestors) ? c.ancestors.join(' ') : '';
    var nameWords = {}; words(name).forEach(function (w) { nameWords[w] = 1; });
    var ancWords = {}; words(ancestors).forEach(function (w) { ancWords[w] = 1; });
    var score = 0, why = [];
    Object.keys(nouns).forEach(function (w) { if (nameWords[w]) { score += 3; why.push('"' + w + '" is in the category name'); } else if (ancWords[w]) { score += 1; } });
    FAMILIES.forEach(function (f) {
      if (!f.item.test(itemText) || (f.notItem && f.notItem.test(itemText))) return;
      if (f.want.test(name)) { score += 6; why.push('matches the item kind'); }
      if (f.forbid && f.forbid.source !== '^$' && f.forbid.test(name)) { score -= 10; why.push('conflicts with the item kind'); }
    });
    if (GENERIC.test(name)) { score -= 4; why.push('a catch-all category'); }
    return { index: i, candidate: c, score: score, reason: why.join('; ') };
  });
  var best = scored[0];
  scored.forEach(function (s) { if (s.score > best.score) best = s; });   // strictly better only: ties keep eBay's order
  return best;
}

module.exports = { pickCategory: pickCategory, words: words };
