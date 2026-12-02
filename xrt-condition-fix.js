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
  { sku: '2396', itemId: '800843157426', seen: 'blank', target: '1000', verdict: 'Blank condition: set New' },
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
      sealTitle: !!p.sealTitle, stripUntested: !!p.stripUntested, verdict: p.verdict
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
    seller: seller
  };
}

// One list for the stripper and the ready-check. A match in the proposed text
// means the listing is not ready, so the stripper has to remove the same words.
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
function hasTestingLanguage(text){
  var s = plain(text);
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
function splitMixedClauses(sentence){
  var splitters = [/\s*;\s*/, /\s*,\s+/, /\s+\band\b\s+/i];
  var chunks = [String(sentence || '').trim()];
  splitters.forEach(function(splitter){
    var next = [];
    chunks.forEach(function(chunk){
      var bits = chunk.split(splitter).map(function(b){ return b.trim(); }).filter(Boolean);
      if(bits.length < 2 || !bits.some(hasTestingLanguage)){ next.push(chunk); return; }
      bits.forEach(function(b){ next.push(b); });
    });
    chunks = next;
  });
  return chunks;
}
function cleanSentence(sentence){
  var s = String(sentence || '').replace(/\s+/g, ' ').trim();
  if(!s) return '';
  if(isPackagingForTesting(s) && !/\bpower cord\b/i.test(s)) return '';
  if(!hasTestingLanguage(s)){
    if(!/[.!?]$/.test(s)) s += '.';
    return s.replace(/\.{2,}/g, '.');
  }
  var kept = [];
  splitMixedClauses(s).forEach(function(chunk){
    var c = chunk.replace(/^(?:and|but|therefore)\s+/i, '').replace(/[.;,]+$/g, '').trim();
    if(!c || hasTestingLanguage(c) || isPackagingForTesting(c)) return;
    if(/^(?:therefore|as the item is(?: factory-sealed)?)$/i.test(c)) return;
    kept.push(c);
  });
  if(!kept.length) return '';
  var text = kept.join(', ').replace(/\s+/g, ' ').trim();
  if(hasTestingLanguage(text) || isPackagingForTesting(text)) return '';
  if(!/[.!?]$/.test(text)) text += '.';
  return text.replace(/\.{2,}/g, '.');
}
function dropTestingSentences(text){
  var src = String(text || '');
  if(!src) return src;
  if(!hasTestingLanguage(src) && !isPackagingForTesting(src) && !/\.{2,}/.test(src)) return src;
  var kept = [];
  splitSentences(src).forEach(function(sentence){
    var next = cleanSentence(sentence);
    if(next) kept.push(next);
  });
  var lead = (src.match(/^\s*/) || [''])[0];
  var tail = (src.match(/\s*$/) || [''])[0];
  var body = kept.join(' ').replace(/\.{2,}/g, '.').replace(/[ \t]{2,}/g, ' ').trim();
  return body ? (lead + body + tail) : '';
}
function stripTestingHtml(html){
  var s = String(html || '');
  if(!s) return s;
  if(s.indexOf('<') < 0) return dropTestingSentences(s);
  s = s.replace(/(^|>)([^<]+)/g, function(m, lead, text){
    var cleaned = dropTestingSentences(text);
    return lead + (cleaned ? (text.match(/^\s*/)[0] + cleaned + text.match(/\s*$/)[0]) : '');
  });
  s = s.replace(/<(p|li|div|span)\b[^>]*>\s*<\/\1>/gi, '');
  s = s.replace(/<h[23]\b[^>]*>\s*Testing Notes\s*<\/h[23]>([\s\S]*?)(?=<h[23]\b|$)/gi, function(m, body){
    if(hasTestingLanguage(body)) return m;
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
  if(hasTestingLanguage(copy)) problems.push('The proposed text still has testing language.');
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

function buildProposal(plan, live){
  var title = proposedTitle(live.title, plan);
  var condDesc = conditionNote(live.conditionDescription, plan);
  var html = stripTestingHtml(live.description || '');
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
  var boxSame = sameText(live.conditionDescription, proposed.conditionDescription);
  var descSame = sameText(live.description, proposed.description);
  row.proposed = proposed;
  row.descriptionChange = sentenceDelta(live.description, proposed.description);
  if(titleSame && condSame && boxSame && descSame){
    row.status = 'already_ok';
    row.note = 'This listing already matches the fix. Nothing will be sent.';
    return row;
  }
  var problems = readinessProblems(proposed, plan);
  if(problems.length){
    row.status = 'blocked';
    row.sendable = false;
    row.note = problems.join(' ') + ' Nothing will be sent.';
    return row;
  }
  row.status = 'ready';
  row.sendable = true;
  if(!row.note) row.note = 'Ready for Kendall to approve.';
  return row;
}

function summarize(items){
  var ready = 0, skipped = 0;
  (items || []).forEach(function(row){ if(row && row.sendable) ready++; else skipped++; });
  return { readOnly: true, wrote: false, count: (items || []).length, ready: ready, skipped: skipped, items: items || [] };
}

// Revise XML that changes only condition, title, condition description, and description.
function reviseXml(callName, itemId, proposed){
  var call = callName === 'ReviseFixedPriceItem' ? 'ReviseFixedPriceItem' : 'ReviseItem';
  proposed = proposed || {};
  var id = String(itemId || '').replace(/\D/g, '');
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + call + 'Request xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEscape(id) + '</ItemID>'
    + '<Title>' + xmlEscape(String(proposed.title || '').slice(0, 80)) + '</Title>'
    + '<Description><![CDATA[' + cdataSafe(proposed.description || '') + ']]></Description>'
    + '<ConditionID>' + xmlEscape(proposed.conditionId) + '</ConditionID>'
    + '<ConditionDescription>' + xmlEscape(proposed.conditionDescription || '') + '</ConditionDescription>'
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
      + '<h3 style="font-size:16px;margin:14px 0 6px;">Condition description</h3>'
      + block('Now', cur.conditionDescription) + block('After', next.conditionDescription)
      + descBits
    ) : (cur.title ? block('Title now', cur.title) : '');
    return '<article id="item-' + htmlEscape(row.itemId) + '" style="background:#fff;border-radius:12px;padding:14px;margin:0 0 14px;">'
      + '<div style="font-size:18px;font-weight:bold;">SKU ' + htmlEscape(row.sku) + '</div>'
      + '<div style="color:#555;margin-bottom:8px;">Item ' + htmlEscape(row.itemId) + (cur.sku ? ' · eBay SKU ' + htmlEscape(cur.sku) : '') + '</div>'
      + '<div style="background:' + bannerColor + ';border-radius:8px;padding:10px;margin-bottom:8px;">' + htmlEscape(row.note || row.status) + '</div>'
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
    + '<div style="position:sticky;top:0;background:#f4f4f4;padding:8px 0 12px;">'
    + '<button type="button" id="approveAll" ' + (ready ? '' : 'disabled') + ' style="width:100%;min-height:52px;background:#2e7d32;color:#fff;border:none;border-radius:10px;font-size:18px;font-weight:bold;">Approve all ' + ready + ' ready listings</button>'
    + '<p id="approveAllMsg" style="font-weight:bold;"></p></div>'
    + cards
    + '</div><script>'
    + 'function postFix(body, done){fetch("/api/condition-fix/apply",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json().then(function(d){d._status=r.status;return d;});}).then(done).catch(function(){done({error:"Network error"});});}'
    + 'function showResults(d){(d.results||[]).forEach(function(row){var el=document.querySelector("[data-result=\\""+row.itemId+"\\"]");if(!el)return;el.style.color=row.ok?"#1b5e20":"#c62828";el.textContent=row.ok?"Sent to eBay.":("Not changed. "+(row.error||"eBay did not accept it."));});}'
    + 'document.querySelectorAll("[data-approve]").forEach(function(btn){btn.onclick=function(){btn.disabled=true;postFix({itemIds:[btn.getAttribute("data-approve")]},function(d){btn.disabled=false;if(d.error){document.getElementById("approveAllMsg").textContent=d.error;return;}showResults(d);});};});'
    + 'var all=document.getElementById("approveAll");if(all)all.onclick=function(){if(!window.confirm("Send the ready fixes to eBay? Price, photos, and shipping stay as they are."))return;all.disabled=true;postFix({all:true},function(d){all.disabled=false;var m=document.getElementById("approveAllMsg");if(d.error){m.style.color="#c62828";m.textContent=d.error;return;}m.style.color="#1b5e20";m.textContent=(d.revised||0)+" sent, "+(d.failed||0)+" not changed.";showResults(d);});};'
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
