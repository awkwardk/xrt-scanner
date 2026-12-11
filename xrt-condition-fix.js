'use strict';
// One-time preview and revise plan for live listings that break the sealed /
// new-old-stock / open-box rules. This file does not call eBay. The server
// reads with GetItem, then revises only after an admin approves a row.

var condition = require('./xrt-condition');

var PROTECTED_SKUS = { '3099': 1, '3100': 1 };
var USED_IDS = { '3000': 1, '4000': 1, '5000': 1, '6000': 1 };
var NAMES = {
  '1000': 'New',
  '1500': 'New other',
  '2500': 'Seller refurbished',
  '3000': 'Used',
  '4000': 'Used',
  '5000': 'Used',
  '6000': 'Used',
  '7000': 'For parts or not working',
  '': 'Not set'
};

// Verdicts from the listing-condition review. seen is the condition family
// that review recorded. The preview checks the live listing before proposing.
var PLANS = [
  { sku: '1830', itemId: '800741233759', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '1832', itemId: '800741233179', seen: '1000', target: '1000', sealTitle: true, stripUntested: true, verdict: 'New: add Sealed and remove untested wording' },
  { sku: '1846', itemId: '800751911647', seen: '1000', target: '1500', stripUntested: true, verdict: 'New: change to New other and remove untested wording' },
  { sku: '1878', itemId: '800807593201', seen: 'used', target: '1500', verdict: 'Used: change to New other' },
  { sku: '1887', itemId: '800815976399', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '1894', itemId: '800832111205', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '1902', itemId: '800832099776', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '1919', itemId: '800847206200', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '1942', itemId: '800883692117', seen: '7000', target: '1000', sealTitle: true, verdict: 'For parts: change to New and add Sealed' },
  { sku: '1943', itemId: '800883691805', seen: '7000', target: '1000', verdict: 'For parts: change to New' },
  { sku: '1977', itemId: '800906217322', seen: 'used', target: '1000', stripUntested: true, verdict: 'Used: change to New and remove untested wording (sealed HP toner)' },
  { sku: '1981', itemId: '800906214225', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '2296', itemId: '800883693465', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '2396', itemId: '800843157426', seen: 'blank', target: '1000', manual: true, verdict: 'Blank condition: set New' },
  { sku: '2404', itemId: '800826184289', seen: '1000', target: '1000', stripUntested: true, verdict: 'New: remove untested wording' },
  { sku: '2624', itemId: '800567979792', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '2625', itemId: '800567979274', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '2739', itemId: '800647126203', seen: 'used', target: '1000', sealTitle: true, verdict: 'Used: change to New and add Sealed' },
  { sku: '2902', itemId: '800754214291', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '2915', itemId: '800763060516', seen: 'used', target: '1000', stripUntested: true, verdict: 'Used: change to New and remove untested wording (sealed toner, expired is still New)' },
  { sku: '2934', itemId: '800773805694', seen: '1000', target: '1000', stripUntested: true, verdict: 'New: remove untested wording' },
  { sku: '2947', itemId: '800780702241', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '2969', itemId: '800796761723', seen: '1000', target: '1000', stripUntested: true, verdict: 'New: remove untested wording' },
  { sku: '3046', itemId: '800869455811', seen: '1000', target: '1000', stripUntested: true, verdict: 'New: remove untested wording' },
  { sku: '3057', itemId: '800878644710', seen: '1000', target: '1500', verdict: 'New: change to New other' },
  { sku: '3061', itemId: '800878652411', seen: '1000', target: '1000', sealTitle: true, verdict: 'New: add Sealed to the title' },
  { sku: '3090', itemId: '800963043668', seen: 'used', target: '1000', sealTitle: true, verdict: 'Used: change to New and add Sealed' },
  { sku: '1491', itemId: '800928124799', seen: '1000', target: '1000', stripUntested: true, verdict: 'New: remove untested wording' }
];

function plans(){
  return PLANS.map(function(p){
    return {
      sku: p.sku, itemId: p.itemId, seen: p.seen, target: p.target,
      sealTitle: !!p.sealTitle, stripUntested: !!p.stripUntested, manual: !!p.manual, verdict: p.verdict
    };
  });
}
function planByItemId(itemId){
  var id = String(itemId || '').replace(/\D/g, '');
  for(var i = 0; i < PLANS.length; i++){ if(PLANS[i].itemId === id) return plans()[i]; }
  return null;
}
function isProtectedSku(sku){
  var head = String(sku || '').split('-')[0];
  return !!PROTECTED_SKUS[head];
}
function conditionName(id, display){
  if(display) return String(display);
  var key = String(id || '');
  return NAMES[key] || (key ? ('Condition ' + key) : 'Not set');
}
function familyOf(id){
  var key = String(id || '').trim();
  if(!key || key === '0') return 'blank';
  if(key === '1000') return '1000';
  if(key === '1500') return '1500';
  if(key === '7000') return '7000';
  if(USED_IDS[key]) return 'used';
  return key;
}
function seenMatches(seen, liveId){
  var live = familyOf(liveId);
  if(seen === 'used') return live === 'used';
  if(seen === 'blank') return live === 'blank';
  return live === seen;
}
function xmlEscape(s){
  return String(s == null ? '' : s)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function cdataSafe(s){
  return String(s == null ? '' : s).replace(/]]>/g, ']]]]><![CDATA[>');
}
function htmlEscape(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function xmlTag(xml, tag){
  var m = String(xml || '').match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  if(!m) return '';
  return m[1].replace(/^<!\[CDATA\[/i, '').replace(/\]\]>$/i, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
function plain(s){
  return String(s == null ? '' : s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
}
function sentences(s){
  var text = plain(s);
  if(!text) return [];
  var out = [];
  var re = /[^.!?]+(?:[.!?]+|$)/g;
  var m;
  while((m = re.exec(text)) !== null){
    var bit = m[0].replace(/\s+/g, ' ').trim();
    if(bit) out.push(bit);
  }
  return out;
}
function sentenceDelta(before, after){
  var a = sentences(before);
  var b = sentences(after);
  var bLeft = b.slice();
  var removed = [];
  a.forEach(function(s){
    var i = bLeft.indexOf(s);
    if(i >= 0) bLeft.splice(i, 1);
    else removed.push(s);
  });
  return { removed: removed, added: bLeft };
}
function sameText(a, b){
  return plain(a).toLowerCase() === plain(b).toLowerCase();
}

function parseLiveItem(body, err){
  if(err) return { error: err.message || String(err) };
  var xml = String(body || '');
  var ack = xmlTag(xml, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    return { error: xmlTag(xml, 'LongMessage') || xmlTag(xml, 'ShortMessage') || ('GetItem ' + ack) };
  }
  if(!xml) return { error: 'Empty eBay response' };
  var sellerBlock = xmlTag(xml, 'Seller');
  var seller = xmlTag(sellerBlock, 'UserID');
  var primary = xmlTag(xml, 'PrimaryCategory');
  var selling = xmlTag(xml, 'SellingStatus');
  return {
    itemId: xmlTag(xml, 'ItemID'),
    sku: xmlTag(xml, 'SKU'),
    title: xmlTag(xml, 'Title'),
    conditionId: xmlTag(xml, 'ConditionID'),
    conditionDisplayName: xmlTag(xml, 'ConditionDisplayName'),
    conditionDescription: xmlTag(xml, 'ConditionDescription'),
    description: xmlTag(xml, 'Description'),
    listingStatus: xmlTag(selling, 'ListingStatus') || xmlTag(xml, 'ListingStatus'),
    quantitySold: parseInt(xmlTag(selling, 'QuantitySold') || '0', 10) || 0,
    quantity: parseInt(xmlTag(xml, 'Quantity') || '0', 10) || 0,
    categoryId: xmlTag(primary, 'CategoryID') || '',
    categoryName: xmlTag(primary, 'CategoryName') || '',
    specifics: specificValues(xml),
    seller: seller
  };
}
function specificValues(xml){
  var body = String(xml || '');
  var start = body.search(/<ItemSpecifics\b/i);
  if(start < 0) return [];
  var end = body.toLowerCase().indexOf('</itemspecifics>', start);
  var slice = end > start ? body.slice(start, end) : body.slice(start);
  var values = [];
  var re = /<Value>([\s\S]*?)<\/Value>/gi;
  var m;
  while((m = re.exec(slice)) !== null){
    var value = m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
    if(value && values.indexOf(value) < 0) values.push(value);
  }
  return values;
}

// One list for the stripper and the ready-check. A match in the proposed text
// means the listing is not ready, so the stripper has to remove the same words.
// These are claims about whether this item was tested. A product name such as
// "Test Pack Jig" is not a claim.
var TESTING_PATTERNS = [
  /\buntested\b/i,
  /\bnot tested\b/i,
  /\bpowered on\b/i,
  /\bpower-on\b/i,
  /\bpower or functional\b/i,
  /\bfunctional tests?\b/i,
  /\bfunctional testing\b/i,
  /\bfunctionality testing\b/i,
  /\bfor functionality\b/i,
  /\bfor testing\b/i,
  /\bfurther testing\b/i,
  /\btesting\b/i,
  /\btested\b/i,
  /\btests\b/i,
  /\btest\b/i
];
var PRODUCT_TEST_RE = /\b(?:[A-Za-z0-9][A-Za-z0-9.-]*\s+){0,6}(?:testers?|test[\s-]+(?:pack|jig|lead|leads|fixture|fixtures|kit|kits|set|sets|equipment)(?:\s+jig)?)\b/gi;
function addPhrase(phrases, seen, phrase){
  var p = String(phrase || '').replace(/\s+/g, ' ').trim();
  var key = p.toLowerCase();
  if(!p || seen[key]) return;
  seen[key] = 1;
  phrases.push(p);
}
function nounPhrasesIn(src, phrases, seen){
  var local = new RegExp(PRODUCT_TEST_RE.source, 'gi');
  var m;
  while((m = local.exec(String(src || ''))) !== null) addPhrase(phrases, seen, m[0]);
}
function productTestPhrases(text, sources){
  var phrases = [];
  var seen = {};
  nounPhrasesIn(text, phrases, seen);
  (sources || []).forEach(function(src){
    nounPhrasesIn(src, phrases, seen);
    var value = String(src || '').replace(/\s+/g, ' ').trim();
    if(!value || value.length > 140) return;
    if(!/\b(?:test|tests|tester|testers)\b/i.test(value)) return;
    var leftover = value.replace(new RegExp(PRODUCT_TEST_RE.source, 'gi'), ' ');
    if(TESTING_PATTERNS.some(function(re){ return re.test(leftover); })) return;
    addPhrase(phrases, seen, value);
  });
  phrases.sort(function(a, b){ return b.length - a.length; });
  return phrases;
}
function maskProductNames(text, sources){
  var s = String(text || '');
  productTestPhrases(s, sources).forEach(function(phrase){
    var esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(esc, 'gi'), ' ');
  });
  return s;
}
function hasTestingLanguage(text, sources){
  var s = plain(maskProductNames(text, sources));
  if(!s) return false;
  for(var i = 0; i < TESTING_PATTERNS.length; i++){
    if(TESTING_PATTERNS[i].test(s)) return true;
  }
  return false;
}
function isPackagingForTesting(text){
  return /\bpackaging\b/i.test(text) && /\bfor testing\b/i.test(text);
}
function positiveWear(text){
  var clauses = String(text || '').split(/\s*;\s*|\s+and\s+|[.!?]+/i);
  var found = false;
  clauses.forEach(function(clause){
    var c = clause.toLowerCase();
    if(!/\b(wear|damage|creases?|tears?|dents?|creased|dented|torn)\b/.test(c)) return;
    if(/\b(no|not|without|n't)\b/.test(c) || /\bno (?:significant |visible |obvious )?(?:wear|damage|creases|tears|dents)\b/.test(c)){
      if(/\b(minor|some|slight|small|light)\s+(tears?|dents?|creases?|wear|damage)\b/.test(c)) found = true;
      return;
    }
    found = true;
  });
  return found;
}
function splitSentences(text){
  var src = String(text || '').replace(/\s+/g, ' ').trim();
  if(!src) return [];
  var out = [];
  var re = /[^.!?]+[.!?]+|[^.!?]+$/g;
  var m;
  while((m = re.exec(src)) !== null){
    var bit = m[0].replace(/\s+/g, ' ').trim();
    if(bit) out.push(bit);
  }
  return out;
}
function splitMixedClauses(sentence, sources){
  var splitters = [/\s*;\s*/, /\s*,\s+/, /\s+\band\b\s+/i];
  var chunks = [String(sentence || '').trim()];
  splitters.forEach(function(splitter){
    var next = [];
    chunks.forEach(function(chunk){
      var bits = chunk.split(splitter).map(function(b){ return b.trim(); }).filter(Boolean);
      if(bits.length < 2 || !bits.some(function(b){ return hasTestingLanguage(b, sources); })){ next.push(chunk); return; }
      bits.forEach(function(b){ next.push(b); });
    });
    chunks = next;
  });
  return chunks;
}
function cleanSentence(sentence, sources){
  var s = String(sentence || '').replace(/\s+/g, ' ').trim();
  if(!s) return '';
  if(isPackagingForTesting(s) && !/\bpower cord\b/i.test(s)) return '';
  if(!hasTestingLanguage(s, sources)){
    if(!/[.!?]$/.test(s)) s += '.';
    return s.replace(/\.{2,}/g, '.');
  }
  var kept = [];
  splitMixedClauses(s, sources).forEach(function(chunk){
    var c = chunk.replace(/^(?:and|but|therefore)\s+/i, '').replace(/[.;,]+$/g, '').trim();
    if(!c || hasTestingLanguage(c, sources) || isPackagingForTesting(c)) return;
    if(/^(?:therefore|as the item is(?: factory-sealed)?)$/i.test(c)) return;
    kept.push(c);
  });
  if(!kept.length) return '';
  var text = kept.join(', ').replace(/\s+/g, ' ').trim();
  if(hasTestingLanguage(text, sources) || isPackagingForTesting(text)) return '';
  if(!/[.!?]$/.test(text)) text += '.';
  return text.replace(/\.{2,}/g, '.');
}
function dropTestingSentences(text, sources){
  var src = String(text || '');
  if(!src) return src;
  if(!hasTestingLanguage(src, sources) && !isPackagingForTesting(src) && !/\.{2,}/.test(src)) return src;
  var kept = [];
  splitSentences(src).forEach(function(sentence){
    var next = cleanSentence(sentence, sources);
    if(next) kept.push(next);
  });
  var lead = (src.match(/^\s*/) || [''])[0];
  var tail = (src.match(/\s*$/) || [''])[0];
  var body = kept.join(' ').replace(/\.{2,}/g, '.').replace(/[ \t]{2,}/g, ' ').trim();
  return body ? (lead + body + tail) : '';
}
function stripTestingHtml(html, sources){
  var s = String(html || '');
  if(!s) return s;
  if(s.indexOf('<') < 0) return dropTestingSentences(s, sources);
  s = s.replace(/(^|>)([^<]+)/g, function(m, lead, text){
    var cleaned = dropTestingSentences(text, sources);
    return lead + (cleaned ? (text.match(/^\s*/)[0] + cleaned + text.match(/\s*$/)[0]) : '');
  });
  s = s.replace(/<(p|li|div|span)\b[^>]*>\s*<\/\1>/gi, '');
  s = s.replace(/<h[23]\b[^>]*>\s*<\/h[23]>/gi, '');
  s = s.replace(/<h[23]\b[^>]*>\s*Testing Notes\s*<\/h[23]>([\s\S]*?)(?=<h[23]\b|$)/gi, function(m, body){
    if(hasTestingLanguage(body, sources)) return m;
    return body;
  });
  s = s.replace(/<h[23]\b[^>]*>\s*Testing Notes\s*<\/h[23]>\s*(?:<(?:p|div|ul|li)\b[^>]*>\s*<\/(?:p|div|ul|li)>\s*)*(?=<h[23]\b|$)/gi, '');
  s = s.replace(/\.{2,}/g, '.');
  s = s.replace(/\s{2,}/g, ' ');
  return s;
}
function isPartToken(word){
  return /\d/.test(String(word || ''));
}
function addSealedIfFits(title){
  var words = String(title || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  var low = { the:1, a:1, an:1, and:1, with:1, for:1, of:1, w:1 };
  function joined(list){ return list.join(' '); }
  var guard = 0;
  while((joined(words) + ' Sealed').length > 80 && guard < 30){
    guard++;
    var idx = -1;
    var i;
    for(i = words.length - 1; i >= 0; i--){
      var raw = words[i];
      var key = raw.toLowerCase().replace(/[^a-z]/g, '');
      if(!low[key]) continue;
      if(isPartToken(raw)) continue;
      if(key === 'stock') continue;
      idx = i;
      break;
    }
    if(idx < 0) return String(title || '').replace(/\s+/g, ' ').trim();
    words.splice(idx, 1);
  }
  var next = (joined(words) + ' Sealed').replace(/\s+/g, ' ').trim();
  if(next.length <= 80) return next;
  return String(title || '').replace(/\s+/g, ' ').trim();
}
function proposedTitle(title, plan){
  var t = String(title || '').replace(/\s+/g, ' ').trim();
  if(/\bsealed\b/i.test(t)) return t;
  if(/\bnew old stock\b/i.test(t)) return t.replace(/\bnew old stock\b/ig, 'NOS Sealed').replace(/\s+/g, ' ').trim();
  if(plan && plan.sealTitle) return addSealedIfFits(t);
  return t;
}
function conditionNote(existing, plan){
  var original = String(existing || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
  var keptText = dropTestingSentences(original);
  var bits = keptText ? splitSentences(keptText) : [];
  var blob = bits.join(' ');
  var target = String(plan && plan.target || '');
  if(target === '1500'){
    if(!bits.length) bits = ['New, open box.'];
  } else if((plan && plan.sealTitle) || /\bsealed\b|\bnew old stock\b|\bnos\b/i.test(original)){
    if(!/\bsealed\b/i.test(blob)) bits.unshift('Factory sealed.');
    if(/\bnew old stock\b|\bnos\b/i.test(original) && !/\bnew old stock\b|\bnos\b/i.test(blob)) bits.push('New old stock.');
    if(positiveWear(original) && !positiveWear(blob)) bits.push('Box has shelf wear.');
  } else if(target === '1000' && !bits.length){
    bits = ['New.'];
  }
  return bits.join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').replace(/\.{2,}/g, '.').trim();
}
function titleProblems(title, plan){
  var t = String(title || '');
  var problems = [];
  if(t.length > 80) problems.push('The title is over 80 characters.');
  if(/\bnew old\b(?!\s+stock\b)/i.test(t)) problems.push('The title has a cut-off New Old phrase.');
  if((t.match(/\bsealed\b/gi) || []).length > 1) problems.push('The title repeats Sealed.');
  if(/\b(?:new old|therefore|and for functionality)\s*$/i.test(t)) problems.push('The title ends in a fragment.');
  if(plan && plan.sealTitle && !/\bsealed\b/i.test(t) && !/\bnos sealed\b/i.test(t)){
    problems.push('Sealed does not fit in the title without dropping a model or part number.');
  }
  return problems;
}
function readinessProblems(proposed, plan){
  proposed = proposed || {};
  var problems = titleProblems(proposed.title, plan);
  var copy = [proposed.title, proposed.conditionDescription, proposed.description].join('\n');
  if(hasTestingLanguage(copy, [proposed.title])) problems.push('The proposed text still has testing language.');
  if(/<[^>]+>/.test(String(proposed.conditionDescription || ''))) problems.push('The condition note contains HTML.');
  return problems;
}
function idsInSlice(slice){
  var ids = [];
  var re = /<Condition\b[^>]*>([\s\S]*?)<\/Condition>/gi;
  var m;
  while((m = re.exec(String(slice || ''))) !== null){
    var id = ((/<ID>\s*(\d+)\s*<\/ID>/i.exec(m[1]) || /<ConditionID>\s*(\d+)\s*<\/ConditionID>/i.exec(m[1]) || [])[1] || '');
    if(id && ids.indexOf(id) < 0) ids.push(id);
  }
  return ids;
}
function categorySpans(xml){
  var body = String(xml || '');
  var re = /<CategoryID>\s*([^<]+?)\s*<\/CategoryID>/gi;
  var spans = [];
  var m;
  while((m = re.exec(body)) !== null) spans.push({ id: String(m[1]).trim(), index: m.index });
  return spans;
}
function readConditionFeatures(xml, categoryId){
  var body = String(xml || '');
  var wanted = String(categoryId || '').trim();
  var spans = categorySpans(body);
  var found = false;
  var i;
  for(i = 0; i < spans.length; i++){
    if(wanted && spans[i].id !== wanted) continue;
    found = true;
    var end = (i + 1 < spans.length) ? spans[i + 1].index : body.length;
    var siteAt = body.toLowerCase().indexOf('<sitedefaults');
    if(siteAt > spans[i].index && siteAt < end) end = siteAt;
    var slice = body.slice(spans[i].index, end);
    var own = idsInSlice(slice);
    if(own.length) return { ids: own, disabled: false, found: true };
    var enabled = (/<ConditionEnabled>\s*([^<]+)\s*<\/ConditionEnabled>/i.exec(slice) || [])[1] || '';
    if(/disabled|notapplicable|not applicable/i.test(enabled)) return { ids: [], disabled: true, found: true };
    for(var p = i - 1; p >= 0; p--){
      var parentEnd = spans[p + 1].index;
      var parentIds = idsInSlice(body.slice(spans[p].index, parentEnd));
      if(parentIds.length) return { ids: parentIds, disabled: false, found: true };
    }
  }
  var site = xmlTag(body, 'SiteDefaults');
  var inherited = idsInSlice(site);
  if(!found && inherited.length) return { ids: inherited, disabled: false, found: false };
  if(found && inherited.length) return { ids: inherited, disabled: false, found: true };
  return { ids: [], disabled: false, found: found };
}
function conditionIdsFromFeaturesXml(xml, categoryId){
  return readConditionFeatures(xml, categoryId).ids;
}
function listingClosed(live){
  var status = String(live.listingStatus || '').toLowerCase();
  if(status && status !== 'active') return status === 'completed' ? 'This listing has sold.' : 'This listing has ended.';
  var qty = parseInt(live.quantity, 10);
  if((live.quantitySold > 0) && qty === 0) return 'This listing has sold.';
  return '';
}

// The description eBay still serves for 2739. The last revise cut the product
// name out of it, so a live copy that is missing these sections is put back.
var DESC_2739 = '<h3>Overview</h3>\nThis is a Samsung Anyway S103 High Voltage Test Pack Jig, designed for diagnostic and service applications for Samsung mobile phones.\n\n<h3>What\'s Included</h3>\n<ul>\n <li>Samsung Anyway S103 High Voltage Test Pack Jig</li>\n</ul>\n\n<h3>Condition</h3>\nThis item is new old stock and remains sealed in its original bubble wrap packaging. It exhibits no signs of use, wear, scratches, or other cosmetic damage. All labels and ports appear clean and intact.\n\n<h3>Testing Notes</h3>\nThis item is new old stock and has not been removed from its packaging for testing. No power or functional tests were performed.\n\n<h3>Specifications</h3>\n<ul>\n <li>Brand: Samsung</li>\n <li>Model: Anyway S103</li>\n <li>Type: High Voltage Test Pack Jig</li>\n <li>Jig Name: Anyway Jig-24V S103</li>\n <li>Serial No: JT - 190930 - 00198</li>\n <li>Vendor: JIGTECH</li>\n <li>Purchase Code: 1236030400</li>\n <li>Make Date: 19.09.30</li>\n <li>Input Voltage: DC 5V</li>\n <li>Consumption Power: 1A</li>\n <li>Connectivity: USB, DB25, DB9, DC5V barrel jack, 4x banana plug ports</li>\n <li>Features: VBATT On-Off switch, DIP switches for solution selection</li>\n</ul>';
function copySources(live){
  var sources = [];
  if(live && live.title) sources.push(live.title);
  (live && live.specifics || []).forEach(function(value){ if(value) sources.push(value); });
  return sources;
}
function buildProposal(plan, live){
  var title = proposedTitle(live.title, plan);
  var condDesc = String(plan && plan.target) === '1000' ? '' : conditionNote(live.conditionDescription, plan);
  var sources = copySources(live);
  var html = stripTestingHtml(live.description || '', sources);
  if(String(plan && plan.itemId) === '800647126203'){
    var liveHtml = String(live.description || '');
    var hasProduct = /Type:\s*High Voltage Test Pack Jig/i.test(liveHtml) && /What.s Included[\s\S]*Test Pack Jig/i.test(liveHtml);
    var looksCut = /designed for diagnostic and service applications/i.test(liveHtml) && !hasProduct;
    if(looksCut) html = stripTestingHtml(DESC_2739, sources);
  }
  if(!plain(html)) html = '<p>' + htmlEscape(condDesc || title || 'See photos.') + '</p>';
  if(condDesc.length > 1000) condDesc = condDesc.slice(0, 1000).trim();
  return {
    conditionId: String(plan.target),
    conditionName: conditionName(plan.target),
    title: title,
    conditionDescription: condDesc,
    description: html
  };
}

function buildPreview(plan, live, options){
  options = options || {};
  plan = plan || {};
  live = live || {};
  var row = {
    sku: plan.sku || '',
    itemId: plan.itemId || live.itemId || '',
    verdict: plan.verdict || '',
    status: 'ready',
    sendable: false,
    note: '',
    current: null,
    proposed: null,
    descriptionChange: { removed: [], added: [] }
  };
  if(isProtectedSku(plan.sku) || isProtectedSku(live.sku)){
    row.status = 'blocked';
    row.note = 'SKU 3099-B1 and 3100-B1 are left alone.';
    return row;
  }
  if(live.error){
    row.status = 'unread';
    row.note = 'Could not read this listing. ' + live.error;
    return row;
  }
  if(live.seller && String(live.seller).toLowerCase() !== condition.XRT_EBAY_ACCOUNT){
    row.status = 'blocked';
    row.note = 'This listing is not on the XRT eBay account.';
    return row;
  }
  if(live.itemId && plan.itemId && String(live.itemId) !== String(plan.itemId)){
    row.status = 'disagree';
    row.note = 'eBay returned item ' + live.itemId + ' instead of ' + plan.itemId + '. Nothing will be sent.';
    return row;
  }
  row.current = {
    conditionId: String(live.conditionId || ''),
    conditionName: conditionName(live.conditionId, live.conditionDisplayName),
    title: String(live.title || ''),
    conditionDescription: String(live.conditionDescription || ''),
    description: String(live.description || ''),
    listingStatus: live.listingStatus || '',
    sku: live.sku || ''
  };
  var closed = listingClosed(live);
  if(closed){
    row.status = 'blocked';
    row.note = closed + ' Nothing will be sent.';
    return row;
  }
  if(plan.manual){
    var categoryLabelEarly = 'Category ' + (live.categoryId || 'unknown') + (live.categoryName ? ' (' + live.categoryName + ')' : '');
    row.proposed = buildProposal(plan, live);
    row.descriptionChange = sentenceDelta(live.description, row.proposed.description);
    row.status = 'blocked';
    row.sendable = false;
    row.note = categoryLabelEarly + ' does not use item conditions on eBay. Kendall will move this listing by hand. Nothing will be sent.';
    return row;
  }
  var notes = [live.title, live.conditionDescription, live.description].join('\n');
  var pack = condition.classifyNotes(notes);
  if(plan.sealTitle && pack.opened && !pack.sealed){
    row.status = 'disagree';
    row.note = 'The live listing reads as open box, so Sealed will not be added. Nothing will be sent.';
    return row;
  }
  var atTarget = familyOf(live.conditionId) === familyOf(plan.target);
  if(!seenMatches(plan.seen, live.conditionId) && !atTarget){
    row.status = 'disagree';
    row.note = 'The review expected ' + conditionName(plan.seen === 'used' ? '3000' : (plan.seen === 'blank' ? '' : plan.seen))
      + ' and this listing is ' + row.current.conditionName + ' (' + (row.current.conditionId || 'blank') + '). Nothing will be sent.';
    return row;
  }
  var proposed = buildProposal(plan, live);
  var valid = options.validConditions;
  var categoryLabel = 'Category ' + (live.categoryId || 'unknown') + (live.categoryName ? ' (' + live.categoryName + ')' : '');
  if(options.conditionsDisabled){
    row.proposed = proposed;
    row.descriptionChange = sentenceDelta(live.description, proposed.description);
    row.status = 'blocked';
    row.note = categoryLabel + ' does not use item conditions on eBay, so condition ' + proposed.conditionId + ' will not be sent.';
    return row;
  }
  if(Array.isArray(valid) && valid.length && valid.map(String).indexOf(String(proposed.conditionId)) < 0){
    row.proposed = proposed;
    row.descriptionChange = sentenceDelta(live.description, proposed.description);
    row.status = 'blocked';
    row.note = categoryLabel + ' does not allow condition ' + proposed.conditionId
      + ' (' + proposed.conditionName + '). Allowed: ' + valid.join(', ') + '. Nothing will be sent.';
    return row;
  }
  if(valid == null && options.validConditionsChecked){
    row.note = categoryLabel + ': ' + (options.lookupNote || 'eBay returned no ConditionValues.') + ' The category condition list could not be read.';
  }
  var titleSame = sameText(live.title, proposed.title);
  var condSame = String(live.conditionId || '') === String(proposed.conditionId);
  var noteIgnored = String(proposed.conditionId) === '1000';
  var boxSame = noteIgnored || sameText(live.conditionDescription, proposed.conditionDescription);
  var descSame = sameText(live.description, proposed.description);
  row.proposed = proposed;
  row.descriptionChange = sentenceDelta(live.description, proposed.description);
  var problems = readinessProblems(proposed, plan);
  if(problems.length){
    row.status = 'blocked';
    row.sendable = false;
    row.note = problems.join(' ') + ' Nothing will be sent.';
    return row;
  }
  if(titleSame && condSame && boxSame && descSame){
    row.status = 'already_ok';
    row.sendable = false;
    var done = doneLabel(options.fixLog, row.itemId);
    row.note = done || 'This listing already matches the fix. Nothing will be sent.';
    return row;
  }
  row.status = 'ready';
  row.sendable = true;
  if(!row.note) row.note = 'Ready for Kendall to approve.';
  return row;
}

function doneLabel(log, itemId){
  var id = String(itemId || '');
  var best = '';
  (log || []).forEach(function(entry){
    if(!entry || !entry.ok || String(entry.itemId) !== id) return;
    var at = String(entry.at || '');
    if(at && (!best || at > best)) best = at;
  });
  if(!best) return '';
  var when = new Date(best);
  if(isNaN(when.getTime())) return 'Done — fixed on ' + best.slice(0, 10);
  var formatted = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' }).format(when);
  return 'Done — fixed on ' + formatted;
}
function summarize(items){
  var ready = 0, skipped = 0;
  (items || []).forEach(function(row){ if(row && row.sendable) ready++; else skipped++; });
  return { readOnly: true, wrote: false, count: (items || []).length, ready: ready, skipped: skipped, items: items || [] };
}

function conditionDigits(value){
  var n = parseInt(value, 10);
  return n > 0 ? String(n) : '';
}
// When the live condition moves to or from 7000, the revise also sets the
// matching return profile. Other condition changes leave returns alone.
function returnProfileXml(proposed, live){
  var nextId = conditionDigits(proposed && proposed.conditionId);
  var prevRaw = live && (live.conditionId != null && live.conditionId !== '' ? live.conditionId : live.condition_id);
  var prevId = conditionDigits(prevRaw);
  if(nextId !== '7000' && prevId !== '7000') return '';
  if(nextId === prevId) return '';
  var profileId = condition.returnProfileIdFor(nextId, '');
  return '<SellerProfiles><SellerReturnProfile><ReturnProfileID>' + xmlEscape(profileId) + '</ReturnProfileID></SellerReturnProfile></SellerProfiles>';
}
// Revise XML that changes only condition, title, condition description, description,
// and the return profile when the condition moves to or from 7000.
function reviseXml(callName, itemId, proposed, live){
  var call = callName === 'ReviseFixedPriceItem' ? 'ReviseFixedPriceItem' : 'ReviseItem';
  proposed = proposed || {};
  var id = String(itemId || '').replace(/\D/g, '');
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + call + 'Request xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEscape(id) + '</ItemID>'
    + '<Title>' + xmlEscape(condition.trimTitleToWords(String(proposed.title || ''), 80)) + '</Title>'
    + '<Description><![CDATA[' + cdataSafe(proposed.description || '') + ']]></Description>'
    + '<ConditionID>' + xmlEscape(proposed.conditionId) + '</ConditionID>'
    + (String(proposed.conditionId) === '1000' ? '' : ('<ConditionDescription>' + xmlEscape(proposed.conditionDescription || '') + '</ConditionDescription>'))
    + returnProfileXml(proposed, live)
    + '</Item></' + call + 'Request>';
}

function pageHtml(preview){
  preview = preview || { items: [] };
  var ready = preview.ready || 0;
  var cards = (preview.items || []).map(function(row){
    var cur = row.current || {};
    var next = row.proposed || {};
    var change = row.descriptionChange || { removed: [], added: [] };
    function block(label, value){
      return '<div style="margin:8px 0;"><div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#666;">' + htmlEscape(label) + '</div><div style="background:#f7f7f7;border-radius:8px;padding:10px;white-space:pre-wrap;word-break:break-word;">' + htmlEscape(value || '—') + '</div></div>';
    }
    var descBits = '';
    if((change.removed || []).length || (change.added || []).length){
      descBits = '<h3 style="font-size:16px;margin:14px 0 6px;">Description wording</h3>'
        + (change.removed || []).map(function(s){ return block('Remove', s); }).join('')
        + (change.added || []).map(function(s){ return block('After', s); }).join('');
    } else if(row.sendable && row.proposed && !sameText((row.current || {}).description, row.proposed.description)){
      descBits = block('Description now', plain((row.current || {}).description)) + block('Description after', plain(row.proposed.description));
    }
    var bannerColor = row.sendable ? '#e8f5e9' : (row.status === 'already_ok' ? '#eceff1' : '#fff8e1');
    var button = row.sendable
      ? '<button type="button" data-approve="' + htmlEscape(row.itemId) + '" style="width:100%;min-height:48px;margin-top:12px;background:#1565c0;color:#fff;border:none;border-radius:8px;font-size:17px;font-weight:bold;">Approve this listing</button>'
      : '';
    var compare = row.proposed ? (
      '<h3 style="font-size:16px;margin:14px 0 6px;">Condition</h3>'
      + block('Now', (cur.conditionName || '') + (cur.conditionId ? ' (' + cur.conditionId + ')' : ''))
      + block('After', (next.conditionName || '') + (next.conditionId ? ' (' + next.conditionId + ')' : ''))
      + '<h3 style="font-size:16px;margin:14px 0 6px;">Title</h3>'
      + block('Now', cur.title) + block('After', next.title)
      + (String(next.conditionId) === '1000'
        ? '<p style="color:#555;margin:8px 0;">New listings do not keep a condition note on eBay, so none will be sent.</p>'
        : ('<h3 style="font-size:16px;margin:14px 0 6px;">Condition description</h3>'
          + block('Now', cur.conditionDescription) + block('After', next.conditionDescription)))
      + descBits
    ) : (cur.title ? block('Title now', cur.title) : '');
    return '<article id="item-' + htmlEscape(row.itemId) + '" style="background:#fff;border-radius:12px;padding:14px;margin:0 0 14px;">'
      + '<div style="font-size:18px;font-weight:bold;">SKU ' + htmlEscape(row.sku) + '</div>'
      + '<div style="color:#555;margin-bottom:8px;">Item ' + htmlEscape(row.itemId) + (cur.sku ? ' · eBay SKU ' + htmlEscape(cur.sku) : '') + '</div>'
      + '<div id="banner-' + htmlEscape(row.itemId) + '" style="background:' + bannerColor + ';border-radius:8px;padding:10px;margin-bottom:8px;">' + htmlEscape(row.note || row.status) + '</div>'
      + '<div style="color:#333;margin-bottom:8px;">' + htmlEscape(row.verdict || '') + '</div>'
      + compare + button
      + '<p class="fix-result" data-result="' + htmlEscape(row.itemId) + '" style="font-weight:bold;"></p>'
      + '</article>';
  }).join('');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Fix sealed listings</title></head><body style="margin:0;background:#f4f4f4;color:#222;font-family:Arial,sans-serif;">'
    + '<div style="max-width:720px;margin:0 auto;padding:12px;">'
    + '<p style="margin:0 0 8px;"><a href="/api/listings">Back to listings</a></p>'
    + '<h1 style="font-size:24px;margin:0 0 8px;">Fix sealed listings</h1>'
    + '<p style="margin:0 0 12px;">' + ready + ' ready to send. ' + ((preview.skipped || 0)) + ' will be left alone. Price, quantity, photos, shipping, and offers are not changed. Sold or ended listings are skipped.</p>'
    + '<div style="position:sticky;top:0;background:#f4f4f4;padding:8px 0 12px;z-index:2;">'
    + '<button type="button" id="approveAll" ' + (ready ? '' : 'disabled') + ' style="width:100%;min-height:52px;background:#2e7d32;color:#fff;border:none;border-radius:10px;font-size:18px;font-weight:bold;">Approve all ' + ready + ' ready listings</button>'
    + '<div id="confirmBox" hidden style="background:#fff;border:2px solid #1565c0;border-radius:12px;padding:14px;margin-top:10px;">'
    + '<p id="confirmText" style="font-size:18px;margin:0 0 12px;"></p>'
    + '<button type="button" id="confirmYes" style="width:100%;min-height:48px;background:#2e7d32;color:#fff;border:none;border-radius:8px;font-size:17px;font-weight:bold;">Send to eBay</button>'
    + '<button type="button" id="confirmNo" style="width:100%;min-height:48px;margin-top:8px;background:#eee;color:#222;border:none;border-radius:8px;font-size:17px;">Cancel</button>'
    + '</div>'
    + '<p id="approveAllMsg" aria-live="polite" style="font-weight:bold;font-size:18px;margin:10px 0 0;"></p></div>'
    + cards
    + '</div><script>'
    + 'var readyCount=' + ready + ';'
    + 'var dropped="Still working or the connection dropped. Refresh in a minute to check.";'
    + 'function say(text,color){var m=document.getElementById("approveAllMsg");m.style.color=color||"#1b5e20";m.textContent=text;window.scrollTo(0,0);}'
    + 'function setBusy(on){document.querySelectorAll("[data-approve],#approveAll,#confirmYes,#confirmNo").forEach(function(b){if(on){if(!b.hasAttribute("data-lock"))b.setAttribute("data-lock",b.disabled?"1":"0");b.disabled=true;}else{b.disabled=b.getAttribute("data-lock")==="1";b.removeAttribute("data-lock");}});}'
    + 'function askConfirm(message,onYes){var box=document.getElementById("confirmBox");document.getElementById("confirmText").textContent=message;box.hidden=false;document.getElementById("confirmYes").onclick=function(){box.hidden=true;onYes();};document.getElementById("confirmNo").onclick=function(){box.hidden=true;};}'
    + 'function showResults(d){(d.results||[]).forEach(function(row){var el=document.querySelector("[data-result=\\""+row.itemId+"\\"]");var banner=document.getElementById("banner-"+row.itemId);var text=row.ok?"Sent to eBay.":("Not changed. "+(row.error||"eBay did not accept it."));if(el){el.style.color=row.ok?"#1b5e20":"#c62828";el.textContent=text;}if(banner){banner.style.background=row.ok?"#e8f5e9":"#ffebee";banner.textContent=text;}});}'
    + 'function finish(d){if(d&&d.error&&!(d.results&&d.results.length)){say(d.error,"#c62828");setBusy(false);return;}say((d.revised||0)+" sent, "+(d.failed||0)+" not changed.","#1b5e20");showResults(d||{});}'
    + 'function postFix(body){var n=body.all?readyCount:((body.itemIds||[]).length||1);say("Sending "+n+" listing"+(n===1?"":"s")+" to eBay\\u2026 this takes about a minute. Don\'t tap again.","#1b5e20");setBusy(true);var finished=false;var timer=setTimeout(function(){if(finished)return;finished=true;say(dropped,"#e65100");},90000);var ctrl=(typeof AbortController!=="undefined")?new AbortController():null;var abortTimer=ctrl?setTimeout(function(){try{ctrl.abort();}catch(e){}},90000):null;body.confirmed=true;fetch("/api/condition-fix/apply",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:ctrl?ctrl.signal:undefined}).then(function(r){return r.json().then(function(d){d._status=r.status;return d;},function(){throw new Error("bad json");});}).then(function(d){if(finished)return;finished=true;clearTimeout(timer);if(abortTimer)clearTimeout(abortTimer);finish(d);}).catch(function(){if(finished)return;finished=true;clearTimeout(timer);if(abortTimer)clearTimeout(abortTimer);say(dropped,"#e65100");});}'
    + 'document.querySelectorAll("[data-approve]").forEach(function(btn){btn.onclick=function(){if(btn.disabled)return;askConfirm("Send this fix to eBay? Price, photos, and shipping stay as they are.",function(){postFix({itemIds:[btn.getAttribute("data-approve")]});});};});'
    + 'var all=document.getElementById("approveAll");if(all)all.onclick=function(){if(all.disabled)return;askConfirm("This will change "+readyCount+" live eBay listing"+(readyCount===1?"":"s")+". Send the ready fixes to eBay? Price, photos, and shipping stay as they are.",function(){postFix({all:true});});};'
    + '</script></body></html>';
}

module.exports = {
  plans: plans,
  planByItemId: planByItemId,
  isProtectedSku: isProtectedSku,
  parseLiveItem: parseLiveItem,
  buildPreview: buildPreview,
  readinessProblems: readinessProblems,
  stripTestingHtml: stripTestingHtml,
  conditionIdsFromFeaturesXml: conditionIdsFromFeaturesXml,
  readConditionFeatures: readConditionFeatures,
  summarize: summarize,
  reviseXml: reviseXml,
  pageHtml: pageHtml,
  sentenceDelta: sentenceDelta
};
