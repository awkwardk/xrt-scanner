'use strict';
// eBay condition rules for sealed, new-old-stock, and open-box items.
// Pure functions: no network, no disk, no listing writes.
// The XRT eBay account is the only seller these reads are for.

var testLevel = require('./xrt-test-level');

var XRT_EBAY_ACCOUNT = 'xtremeco-recytech';
var TITLE_MAX = 80;
var LOOKUP_MAX = 40;

var GRADE_CONDITION = { A: 1000, B: 3000, C: 3000, D: 7000 };
// Kendall lists only these four. 5000 (Used Good) and the other used or
// refurbished ids are not choices. They collapse so nothing can store them.
var KENDALL_CONDITION_IDS = { 1000: 1, 1500: 1, 3000: 1, 7000: 1 };
var CONDITION_ALIAS = { 1750: 1500, 2000: 3000, 2500: 3000, 4000: 3000, 5000: 3000, 6000: 3000 };

function kendallConditionId(id){
  var n = parseInt(id, 10);
  if(KENDALL_CONDITION_IDS[n]) return n;
  if(CONDITION_ALIAS[n]) return CONDITION_ALIAS[n];
  return 0;
}
var USED_IDS = { 3000: 1, 4000: 1, 5000: 1, 6000: 1 };
var CONDITION_NAMES = {
  1000: 'New',
  1500: 'New other',
  2500: 'Seller refurbished',
  3000: 'Used',
  5000: 'Used',
  7000: 'For parts or not working'
};
// Seller business policies. 7000 and grade D are always AS IS, no returns.
var RETURN_PROFILE_NO_RETURNS = '272360861015';
var RETURN_PROFILE_30_DAY = '272360797015';
var LOW_VALUE_WORDS = {
  used: 1, good: 1, fair: 1, the: 1, a: 1, an: 1, and: 1, with: 1, for: 1,
  item: 1, electronics: 1, unit: 1, see: 1, photos: 1, w: 1
};

var UNTESTED_RES = [
  [/\bunused and untested\b/gi, 'unused'],
  [/\buntested and unused\b/gi, 'unused'],
  [/\bunused,\s*untested\b/gi, 'unused'],
  [/\bno functionality testing(?:\s+was|\s+has been)?\s+performed\b/gi, ''],
  [/\bno testing(?:\s+was|\s+has been)?\s+performed\b/gi, ''],
  [/\bnothing was tested\b/gi, ''],
  [/\b(?:has|have|had)(?:\s+not|\s*n['’]t)\s+been\s+tested\b/gi, ''],
  [/\b(?:was|were|is|are)\s+not\s+tested\b/gi, ''],
  [/\bnot tested\b/gi, ''],
  [/\bwithout(?:\s+any)?\s+testing\b/gi, ''],
  [/\btesting was not (?:performed|done|completed)\b/gi, ''],
  [/\bno further testing(?:\s+(?:was\s+)?(?:done|performed))?\b/gi, ''],
  [/\b(?:did not|didn['’]t)\s+test\b/gi, ''],
  [/\bno tests? (?:was|were) performed\b/gi, ''],
  [/\b((?:unopened|unused|sealed|new))\s*\/\s*untested\b/gi, '$1'],
  [/\buntested\s*\/\s*(unopened|unused|sealed|new)\b/gi, '$1'],
  [/\buntested\b/gi, '']
];

function gradeConditionId(grade, partsRepair){
  if(partsRepair) return 7000;
  var g = String(grade || '').toUpperCase();
  return GRADE_CONDITION[g] || null;
}

function returnProfileIdFor(condId, grade){
  var id = parseInt(condId, 10);
  if(id === 7000 || String(grade || '').toUpperCase() === 'D') return RETURN_PROFILE_NO_RETURNS;
  return RETURN_PROFILE_30_DAY;
}
function returnPolicyLabel(condId, grade){
  return returnProfileIdFor(condId, grade) === RETURN_PROFILE_NO_RETURNS ? 'No returns (As Is)' : 'Free 30 day returns';
}
function conditionName(id){
  return CONDITION_NAMES[id] || ('Condition ' + id);
}

// Card label. 1500 is the open-box id eBay calls "New other".
function conditionChoiceLabel(id){
  var n = parseInt(id, 10);
  var names = {
    1000: 'New',
    1500: 'New other / Open box',
    1750: 'New with defects',
    2000: 'Certified refurbished',
    2500: 'Seller refurbished',
    3000: 'Used',
    4000: 'Used',
    5000: 'Used',
    6000: 'Used',
    7000: 'For parts or not working'
  };
  if(!n) return 'Not set';
  return (names[n] || conditionName(n)) + ' (' + n + ')';
}

// The letter stored on the item follows the condition someone actually chose.
// New and Open box are A, Used is B, For parts is D.
var CONDITION_GRADE = { 1000: 'A', 1500: 'A', 3000: 'B', 7000: 'D' };
function gradeForCondition(id){
  var n = kendallConditionId(id);
  return CONDITION_GRADE[n] || '';
}

// Short name for a card badge. The longer "eBay condition" line stays on the card.
function conditionBadgeLabel(id){
  var n = kendallConditionId(id);
  var names = { 1000: 'New', 1500: 'Open box', 3000: 'Used', 7000: 'For parts' };
  return names[n] || '';
}

// Saved condition, ignoring a stale grade letter. Old records keep their
// condition id; the label is computed from that, with no rewrite.
function savedConditionId(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var override = record.condition_override && kendallConditionId(record.condition_override.id);
  if(override) return override;
  return kendallConditionId(listing.condition_id || record.condition_id || meta.condition_id || meta.intake_condition_id) || 0;
}

function displayConditionLabel(record){
  return conditionBadgeLabel(savedConditionId(record));
}

// Buyer-facing prompt text. Describes the eBay condition, never a grade letter.
function conditionPromptLine(record){
  var id = savedConditionId(record);
  if(id === 7000) return 'eBay condition: For parts or not working. Describe the item as for parts or not working.';
  if(id === 1500) return 'eBay condition: Open box. Describe the item as open box.';
  if(id === 1000) return 'eBay condition: New. Describe the item as new.';
  if(id === 3000) return 'eBay condition: Used. Describe the item as used.';
  return 'eBay condition was not chosen. Describe only what the photos and notes show.';
}

function fallbackConditionSentence(record, tail){
  var id = savedConditionId(record);
  var name = id === 7000 ? 'For parts or not working' : (conditionBadgeLabel(id) || 'Used');
  var extra = tail ? (' ' + String(tail).replace(/^\s+/, '')) : ' See photos.';
  return name + '.' + extra;
}

// Title, condition box, or Reese's notes. "no repair" is not a parts signal.
function textIndicatesParts(text){
  var s = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  if(/\b(for parts|parts only|parts or repair|for repair|not working|does not work|doesn'?t work|needs repair)\b/.test(s)) return true;
  if(/\brepair\b/.test(s) && !/\bno repair\b/.test(s)) return true;
  return false;
}

function partsSignalFields(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var notes = [meta.voice_transcript, meta.notes, meta.test_notes, listing.notes].filter(Boolean).join('\n');
  var bits = [];
  if(textIndicatesParts(listing.title)) bits.push('title');
  if(textIndicatesParts(listing.condition_box)) bits.push('condition box');
  if(textIndicatesParts(notes)) bits.push("Reese's notes");
  return bits;
}

function conditionHowText(decision, record){
  decision = decision || {};
  record = record || {};
  var source = decision.source;
  if(source === 'override' || (record.condition_override && parseInt(record.condition_override.id, 10) > 0)) return 'Chosen on this card.';
  if(source === 'default') return 'Condition was not chosen, defaulted.';
  if(source === 'parts_copy' || source === 'parts'){
    var bits = partsSignalFields(record);
    if(bits.length) return 'Taken from the ' + bits.join(' and ') + '.';
    return 'Taken from for-parts wording.';
  }
  var grade = String((record.meta && record.meta.grade) || '').toUpperCase();
  if(source === 'explicit_grade') return 'Taken from grade ' + (grade || '?') + '.';
  if(source === 'sealed_not_used' || (source === 'notes' && decision.id === 1000)) return 'Sealed or new old stock, so this is New.';
  if(decision.id === 1500 && decision.pack && decision.pack.opened) return 'The box was opened, so this is New other.';
  if(source === 'grade') return grade ? ('Taken from grade ' + grade + '.') : 'Taken from the grade.';
  return 'Taken from the notes.';
}

function conditionConflictWarning(record, conditionId){
  record = record || {};
  var listing = record.listing || {};
  var id = parseInt(conditionId, 10);
  if(!id) return '';
  var title = String(listing.title || '');
  var box = String(listing.condition_box || '');
  var desc = String(listing.description_html || '').replace(/<[^>]+>/g, ' ');
  var label = conditionChoiceLabel(id);
  if((textIndicatesParts(title) || textIndicatesParts(box) || textIndicatesParts(desc)) && id !== 7000){
    var where = textIndicatesParts(title) ? 'title' : (textIndicatesParts(box) ? 'condition box' : 'description');
    return 'The ' + where + ' says for parts, but the condition is ' + label + '.';
  }
  var head = title + '\n' + box;
  var opened = /\b(open[\s-]?box|box opened|unsealed)\b/i.test(head);
  var sealed = !opened && /\b(factory sealed|new old stock|\bnos\b|sealed)\b/i.test(head);
  if(sealed && id !== 1000) return 'This reads as sealed, but the condition is ' + label + '.';
  if(opened && id !== 1500) return 'This reads as open box, but the condition is ' + label + '.';
  // Warning only. The condition is not changed; Kendall decides.
  if(id === 3000 && isAsIsRecord(record) && isUntestedRecord(record)){
    return 'This as-is item is untested and listed as Used (3000). Used on an untested as-is item risks "not as described" returns. Consider For parts or not working (7000).';
  }
  return workingLineWarning(record, id);
}

function isUntestedRecord(record){
  record = record || {};
  var listing = record.listing || {};
  var text = sellerNotesBlob(record) + '\n' + String(listing.condition_box || '') + '\n' + String(listing.title || '');
  return hasUntestedWording(text);
}

var ACCESSORY_SEAL_RE = /\b(sport\s*kits?|wii\s*sports?(?:\s+resort)?|remotes?|nunchucks?|nunchuks?|wiimotes?|controllers?|sensor\s*bars?|cables?|chargers?|adapters?|straps?|wrist\s*straps?|games?|batter(?:y|ies)|covers?|docks?|charging\s*stations?|accessories|joy-?cons?|headsets?|mics?|manuals?|stands?)\b/;
var MAIN_SEAL_RE = /\b(console|system|unit|bundle|laptop|projector|printer|monitor|item|device|machine|computer|receiver|encoder)\b/;
var SEAL_WORD_RE = /\b(factory sealed|new sealed|sealed|unopened|new in box|nib|new old stock|nos)\b/;

function clauseSealsWholeItem(clause){
  var s = String(clause || '').toLowerCase().replace(/\s+/g, ' ').trim();
  var m = s.match(SEAL_WORD_RE);
  if(!m) return false;
  var before = s.slice(0, m.index);
  var acc = before.match(ACCESSORY_SEAL_RE);
  var main = before.match(MAIN_SEAL_RE);
  // The noun closest to the sealed words decides. "sport kit new old stock"
  // is the kit. "console is factory sealed" is the console.
  if(acc && (!main || acc.index > main.index)) return false;
  var afterWords = s.slice(m.index + m[0].length).trim().split(/\s+/).slice(0, 3).join(' ');
  if(ACCESSORY_SEAL_RE.test(afterWords) && !MAIN_SEAL_RE.test(afterWords)) return false;
  return true;
}
// Sealed / new old stock counts only when it describes the whole item.
// A sealed accessory inside a used bundle does not.
function wholeItemSeal(notes){
  var text = String(notes || '').toLowerCase();
  var clauses = text.split(/[\n.;|]+/).map(function(c){ return c.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  if(!clauses.length && text.trim()) clauses = [text.replace(/\s+/g, ' ').trim()];
  var sealed = false;
  var nos = false;
  clauses.forEach(function(clause){
    if(!clauseSealsWholeItem(clause)) return;
    sealed = true;
    if(/\bnew old stock\b|\bnos\b/.test(clause)) nos = true;
  });
  return { sealed: sealed, nos: nos };
}
function stripFalseSealedTitle(title){
  var t = String(title || '');
  t = t.replace(/\s*[&+,/|-]\s*(?:factory\s+)?sealed\b/ig, ' ');
  t = t.replace(/\b(?:factory\s+)?sealed\b/ig, ' ');
  t = t.replace(/\bnew old stock\b/ig, ' ');
  t = t.replace(/\s{2,}/g, ' ').replace(/\s+([,&])\s*$/g, '').trim();
  return t;
}
function stripSealedClaims(text){
  var s = String(text == null ? '' : text);
  if(!s) return s;
  var parts = s.split(/(?<=[.!])\s+/);
  var kept = parts.filter(function(part){ return !/\b(sealed|new old stock|\bnos\b)\b/i.test(part); });
  return kept.join(' ').replace(/\s{2,}/g, ' ').trim();
}

function classifyNotes(notes){
  var s = String(notes || '').toLowerCase().replace(/\s+/g, ' ').trim();
  var pack = {
    parts: /\b(for parts|parts only|not working|does not work|doesn'?t work)\b/.test(s),
    opened: false,
    sealed: false,
    nos: false,
    unused: /\bunused\b/.test(s),
    bareNew: false,
    likeNew: /\blike new\b/.test(s),
    refurbished: /\b(seller refurbished|refurbished)\b/.test(s),
    boxWear: /\b(shelf wear|box wear|worn box|storage wear|wear on the box|box has wear|has wear|shows wear|showing wear)\b/.test(s),
    raw: String(notes || '')
  };
  // "unopened" does not count as opened. "unsealed" does.
  var openedSrc = s.replace(/\bunopened\b/g, ' ');
  pack.opened = /\b(open[\s-]?box|new open box|box opened|unsealed|opened)\b/.test(openedSrc);
  var seal = wholeItemSeal(notes);
  pack.nos = seal.nos;
  pack.sealed = seal.sealed;
  // A sealed box that was then opened is open box, not New.
  if(pack.opened){ pack.sealed = false; pack.nos = false; }
  var newSrc = s
    .replace(/\bnew old stock\b/g, ' ')
    .replace(/\bnew in box\b/g, ' ')
    .replace(/\bnew open box\b/g, ' ')
    .replace(/\blike new\b/g, ' ')
    .replace(/\bbrand new\b/g, ' ');
  pack.bareNew = /\bnew\b/.test(newSrc) || /\bbrand new\b/.test(s);
  if(pack.sealed) pack.bareNew = false;
  if(pack.opened) pack.bareNew = false;
  if(pack.parts) pack.bareNew = false;
  return pack;
}

function keywordFromPack(pack){
  if(!pack) return null;
  if(pack.parts) return { id: 7000, name: conditionName(7000), kind: 'parts' };
  if(pack.opened) return { id: 1500, name: 'New other (open box)', kind: 'opened' };
  if(pack.sealed) return { id: 1000, name: 'New', kind: 'sealed' };
  if(pack.refurbished) return { id: 2500, name: conditionName(2500), kind: 'refurbished' };
  if(pack.likeNew) return { id: 1500, name: 'New other', kind: 'like_new' };
  if(pack.unused || pack.bareNew) return { id: 1500, name: 'New other', kind: 'unpackaged' };
  return null;
}

function isExplicitGrade(grade){
  return /^[ABCD]$/.test(String(grade || '').toUpperCase());
}

// opts: { notes, grade, explicitGrade, partsSpoken, partsRepair }
// explicitGrade wins over keywords.
// A sealed / NOS note never becomes Used unless that explicit grade is a used grade.
// Keyword ids are returned even when the caller has no category valid-conditions list.
function resolveCondition(opts){
  opts = opts || {};
  var pack = classifyNotes(opts.notes);
  var explicit = isExplicitGrade(opts.explicitGrade) ? String(opts.explicitGrade).toUpperCase() : '';
  var grade = explicit || (isExplicitGrade(opts.grade) ? String(opts.grade).toUpperCase() : '');
  var keyword = keywordFromPack(pack);
  var id, source;

  // A spoken grade wins over packaging keywords. Spoken "for parts" / a failed
  // power test still means for-parts. Sealed/NOS is pulled back off Used below
  // when nobody actually chose a used grade.
  if(explicit){
    if(explicit === 'D' || opts.partsSpoken){
      id = 7000;
      source = 'parts';
    } else {
      id = gradeConditionId(explicit, false) || 3000;
      source = 'explicit_grade';
    }
  } else if(opts.partsSpoken || (keyword && keyword.kind === 'parts')){
    id = 7000;
    source = 'parts';
  } else if(keyword){
    id = keyword.id;
    source = 'notes';
  } else if(opts.partsRepair || grade === 'D'){
    id = 7000;
    source = 'parts';
  } else if(grade){
    id = gradeConditionId(grade, false) || 3000;
    source = opts.gradeDefaulted ? 'default' : 'grade';
  } else {
    id = 3000;
    source = 'default';
  }

  if(pack.sealed && !pack.opened && USED_IDS[id] && !explicit && !opts.partsSpoken && !(keyword && keyword.kind === 'parts')){
    id = 1000;
    source = 'sealed_not_used';
  }

  // A grade nobody chose must not stay Used when the title, condition box, or
  // Reese's notes say for parts / not working / repair. An explicit grade, and
  // sealed / open-box notes, are left alone.
  var partsCopy = [opts.title, opts.conditionBox, opts.notes].filter(Boolean).join('\n');
  var locked = source === 'explicit_grade' || source === 'notes' || source === 'sealed_not_used' || source === 'parts';
  if(!locked && textIndicatesParts(partsCopy) && id !== 1000 && id !== 1500){
    id = 7000;
    source = 'parts_copy';
  }

  id = kendallConditionId(id) || 3000;
  var newFamily = id === 1000 || id === 1500 || pack.sealed || pack.unused || pack.bareNew;
  if((opts.partsSpoken || (keyword && keyword.kind === 'parts') || id === 7000) && !pack.sealed && !pack.unused && !pack.bareNew && id !== 1000 && id !== 1500){
    newFamily = false;
  }
  return {
    id: id,
    name: (keyword && keyword.id === id && keyword.name) ? keyword.name : conditionName(id),
    source: source,
    pack: pack,
    explicit: !!explicit,
    forbidUntested: !!newFamily
  };
}

function hasUntestedWording(text){
  var s = String(text == null ? '' : text).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').toLowerCase();
  return /\buntested\b|\bnot tested\b|\bno testing (?:was |has been )?performed\b|\bnothing was tested\b|\bno functionality testing\b|\bwithout testing\b|\btesting was not\b|\bno further testing\b/.test(s);
}

function tidyLooseText(s){
  return String(s == null ? '' : s)
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*([,.;:])/g, '$1')
    .replace(/(^|[.!?]\s+)\s*(?:and|but|or)\s+(?=[.!?,<]|$)/gi, '$1')
    .replace(/\s+(?:and|but|or)\s*(?=[.!?])/gi, '')
    .replace(/[\s\-–—,;:]+(?=[.!?])/g, '')
    .replace(/(^|>)\s*[,;:]+\s*/g, '$1')
    .replace(/([A-Za-z0-9])\s*\/+\s*(?=[.,;:!?]|$)/g, '$1')
    .replace(/\s*[;:]+\s*(?=<\/|$)/g, '.')
    .replace(/\s*;\s+(?=[A-Z])/g, '. ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripUntested(text){
  var s = String(text == null ? '' : text);
  if(!s || !hasUntestedWording(s)) return s;
  UNTESTED_RES.forEach(function(pair){ s = s.replace(pair[0], pair[1]); });
  return tidyLooseText(s);
}

function stripUntestedHtml(html){
  var s = String(html == null ? '' : html);
  if(!s) return s;
  s = stripUntested(s);
  s = s.replace(/<(p|li)\b[^>]*>\s*(?:&nbsp;|\s|[,.;:\-–—])*<\/\1>/gi, '');
  s = s.replace(/<h3>\s*Testing Notes\s*<\/h3>\s*(?=<h3\b|$)/gi, '');
  return s;
}

function factKey(s){
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}
function tidyFact(s){
  s = String(s || '').replace(/\s+/g, ' ').trim().replace(/^(?:and|but)\s+/i, '');
  if(!s) return '';
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if(!/[.!?]$/.test(s)) s += '.';
  return s;
}
function pushFact(out, sentence){
  sentence = tidyFact(sentence);
  var key = factKey(sentence);
  if(!key) return;
  for(var i = 0; i < out.length; i++){
    if(factKey(out[i]) === key) return;
  }
  out.push(sentence);
}
function hasShippingWords(text){
  return /\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?|oz|ounces?)\b/i.test(text) || /\b\d+\s*x\s*\d+\s*x\s*\d+\b/i.test(text);
}
function stripShippingWords(text){
  return String(text || '')
    .replace(/\b(?:per|according to)\s+(?:the\s+)?seller(?:'s)?\s+notes\b/gi, ' ')
    .replace(/\b(?:internal|processor)\s+notes?\b/gi, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?|oz|ounces?)\b/gi, ' ')
    .replace(/\b\d+\s*x\s*\d+\s*x\s*\d+\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;])/g, '$1')
    .trim();
}
function noteKey(s){
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}
// True when this buyer sentence is the raw seller note or voice transcript,
// or that same note pasted twice. A longer description that only starts the
// same way is not a copy.
function matchesRawNote(clause, rawNotes){
  var c = noteKey(clause);
  if(c.length < 24) return false;
  var blob = String(rawNotes == null ? '' : rawNotes);
  if(!blob.trim()) return false;
  var parts = blob.split(/\n+/);
  parts.push(blob);
  for(var i = 0; i < parts.length; i++){
    var n = noteKey(parts[i]);
    if(n.length < 24) continue;
    if(c === n || c === n + n) return true;
  }
  return false;
}
// A pasted processing note is not a buyer sentence. Pull the condition facts
// out of it. "Lot of" and length are not enough: an Overview often says
// "Lot of 9 ..." in one long sentence. Drop the clause only when it still
// carries a weight or a box size, or when it is the raw note itself.
function isDictationDump(clause, rawNotes){
  var s = String(clause || '').replace(/\s+/g, ' ').trim();
  if(!s) return false;
  if(matchesRawNote(s, rawNotes)) return true;
  if(hasShippingWords(s)) return true;
  return false;
}
function factsFromClause(clause){
  var out = [];
  var s = String(clause || '');
  if(/\b(?:has\s+)?(?:an?\s+)?["']?x["']?\s+written\s+on\s+(?:the\s+)?box\b/i.test(s)){
    pushFact(out, 'An X is written on the box');
  }
  var boxHas = s.match(/\b(?:the\s+)?box\s+has\s+((?:light|minor|some|slight|heavy)\s+)?((?:cosmetic)\s+)?(damage|wear|scuffs?|scratches?|dents?|marks?)\b/i);
  if(boxHas){
    var adj = String(boxHas[1] || '').replace(/\s+/g, ' ').trim();
    var cosmetic = String(boxHas[2] || '').replace(/\s+/g, ' ').trim();
    var kind = String(boxHas[3] || '').toLowerCase();
    if(!(kind === 'wear' && !adj && !cosmetic)){
      pushFact(out, 'The box has ' + [adj, cosmetic, kind].filter(Boolean).join(' '));
    }
  } else if(/\blight cosmetic damage\b/i.test(s)){
    pushFact(out, 'The box has light cosmetic damage');
  }
  if(/\bwith\s+(?:a\s+)?power\s+supply\b/i.test(s) && !/\b(?:no|without|missing)\s+(?:a\s+)?power\s+supply\b/i.test(s)){
    pushFact(out, 'Power supply is included');
  }
  return out;
}
function boxDamageSentence(notes){
  var parts = String(notes || '').split(/[.;\n]+/).map(function(p){ return p.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  var hits = [];
  var seenPart = {};
  parts.forEach(function(p){
    var partKey = p.toLowerCase();
    if(seenPart[partKey]) return;
    seenPart[partKey] = 1;
    var low = p.toLowerCase();
    var wearOnly = /\b(shelf wear|box wear|box has wear|has wear|shows wear|showing wear|storage wear)\b/.test(low) && !/\bdamage/.test(low);
    var facts = factsFromClause(p);
    if(wearOnly && !/\bwritten\s+on\b/.test(low)){
      facts.forEach(function(f){ pushFact(hits, f); });
      return;
    }
    if(isDictationDump(p)){
      facts.forEach(function(f){ pushFact(hits, f); });
      return;
    }
    facts.forEach(function(f){ pushFact(hits, f); });
    if(facts.length) return;
    if(!/\b(crush\w*|dent\w*|torn|rips?|ripped|punctur\w*|stain\w*|creas\w*|split|hole|damaged|damage|written\s+on)\b/i.test(p)) return;
    var cleaned = stripShippingWords(p);
    if(!cleaned || cleaned.length > 90) return;
    if(/\b(lot of|part number|per seller)\b/i.test(cleaned)) return;
    pushFact(hits, cleaned);
  });
  return hits.join(' ');
}
function scrubBuyerPlain(text, rawNotes){
  var whole = String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if(whole && matchesRawNote(whole, rawNotes)){
    var dumped = [];
    String(text || '').split(/(?<=[.!?])\s+|\n+/).forEach(function(p){
      factsFromClause(p).forEach(function(f){ pushFact(dumped, f); });
    });
    return dumped.join(' ');
  }
  var parts = String(text || '').split(/(?<=[.!?])\s+|\n+/);
  var hits = [];
  parts.forEach(function(p){
    var raw = p.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if(!raw) return;
    if(isDictationDump(raw, rawNotes)){
      factsFromClause(raw).forEach(function(f){ pushFact(hits, f); });
      return;
    }
    var cleaned = stripShippingWords(raw);
    if(!cleaned || !/[a-z]/i.test(cleaned)) return;
    pushFact(hits, cleaned);
  });
  return hits.join(' ');
}
function scrubBuyerHtml(html, rawNotes){
  var s = String(html || '');
  if(!s) return s;
  if(!/<(?:p|li|h3)\b/i.test(s)) return scrubBuyerPlain(s, rawNotes);
  var seen = [];
  s = s.replace(/<(p)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, function(_, tag, attrs, inner){
    var next = scrubBuyerPlain(inner, rawNotes);
    if(!next) return '';
    var key = factKey(next);
    for(var i = 0; i < seen.length; i++){
      if(seen[i] === key || (key && seen[i].indexOf(key) >= 0)) return '';
    }
    if(key) seen.push(key);
    return '<' + tag + (attrs || '') + '>' + next + '</' + tag + '>';
  });
  // Spec lines stay as written. Only a shipping weight or box size is removed.
  s = s.replace(/<(li)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, function(_, tag, attrs, inner){
    var next = stripShippingWords(String(inner).replace(/<[^>]+>/g, ' ')).replace(/\s{2,}/g, ' ').trim();
    if(!next || !/[a-z]/i.test(next)) return '';
    return '<' + tag + (attrs || '') + '>' + next + '</' + tag + '>';
  });
  return s;
}

function sealedConditionText(notes, pack){
  var bits = ['Factory sealed.'];
  if(pack && pack.nos) bits.push('New old stock.');
  if(pack && pack.boxWear) bits.push('Box has shelf wear.');
  var damage = boxDamageSentence(notes);
  if(damage) bits.push(damage);
  return bits.join(' ');
}

function openBoxConditionText(notes, pack){
  var bits = ['New, open box.'];
  if(pack && pack.boxWear) bits.push('Box has shelf wear.');
  var damage = boxDamageSentence(notes);
  if(damage) bits.push(damage);
  return bits.join(' ');
}

function plainTextHas(html, phrase){
  var s = String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  return s.indexOf(String(phrase || '').toLowerCase()) >= 0;
}

function ensureConditionFacts(html, sentence){
  var fact = String(sentence || '').trim();
  if(!fact) return String(html || '');
  if(plainTextHas(html, fact.replace(/\.$/, ''))) return String(html || '');
  var block = '<p>' + fact.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>';
  var src = String(html || '');
  if(/<h3>\s*Condition\s*<\/h3>/i.test(src)){
    return src.replace(/(<h3>\s*Condition\s*<\/h3>)/i, '$1' + block);
  }
  return block + src;
}

function wordKey(w){
  return String(w || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function capTitle(title, mustKeep){
  mustKeep = mustKeep || 'Sealed';
  var words = String(title || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  function joined(){ return words.join(' '); }
  function isKeep(w){ return wordKey(w) === mustKeep.toLowerCase(); }
  while(joined().length > TITLE_MAX && words.length > 1){
    var idx = -1;
    var i;
    for(i = words.length - 1; i >= 0; i--){
      if(isKeep(words[i])) continue;
      if(LOW_VALUE_WORDS[wordKey(words[i])]){ idx = i; break; }
    }
    if(idx < 0){
      for(i = words.length - 1; i >= 0; i--){
        if(!isKeep(words[i])){ idx = i; break; }
      }
    }
    if(idx < 0) break;
    words.splice(idx, 1);
  }
  var out = joined().trim();
  if(out.length > TITLE_MAX){
    var suffix = ' ' + mustKeep;
    var head = out.replace(new RegExp('\\b' + mustKeep + '\\b', 'ig'), ' ').replace(/\s+/g, ' ').trim();
    if(head.length + suffix.length > TITLE_MAX) head = head.slice(0, TITLE_MAX - suffix.length).trim();
    out = (head + suffix).replace(/\s+/g, ' ').trim();
  }
  if(out.length > TITLE_MAX) out = out.slice(0, TITLE_MAX).trim();
  return out;
}

function ensureSealedTitle(title, pack){
  var t = String(title || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/\b(for parts(?: or repair)?|open box|used fair|as-is|as is)\b/ig, ' ');
  t = t.replace(/\bused\b/ig, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if(pack && pack.nos && !/\bnew old stock\b/i.test(t) && !/\bnos\b/i.test(t)){
    t = (t + ' New Old Stock').trim();
  }
  if(!/\bsealed\b/i.test(t)) t = (t + ' Sealed').trim();
  if(!t || t === 'Sealed') t = 'Factory Sealed';
  return capTitle(t, 'Sealed');
}


// As-is is not a stored flag. It is how Reese's notes (or the title) say it:
// "sold as is", "as-is", "AS IS". Generated copy is not used to decide this,
// because the writer adds "sold as-is" to untested items on its own.
var AS_IS_RE = /\bas[\s\-]?is\b/i;
var AS_IS_LEAD = 'This item is being sold as-is.';

function joinUniqueNotes(parts){
  var out = [];
  var seen = [];
  (parts || []).forEach(function(part){
    var s = String(part || '').replace(/\s+/g, ' ').trim();
    if(!s) return;
    var low = s.toLowerCase();
    for(var i = 0; i < seen.length; i++){
      if(seen[i] === low || seen[i].indexOf(low) >= 0) return;
    }
    for(var j = seen.length - 1; j >= 0; j--){
      if(low.indexOf(seen[j]) >= 0 && low !== seen[j]){
        seen.splice(j, 1);
        out.splice(j, 1);
      }
    }
    seen.push(low);
    out.push(s);
  });
  return out.join('\n');
}
function sellerNotesBlob(record, extraNotes){
  var meta = (record && record.meta) || {};
  return joinUniqueNotes([extraNotes, meta.voice_transcript, meta.notes, meta.test_notes]);
}

function isAsIsRecord(record, extraNotes){
  record = record || {};
  var listing = record.listing || {};
  if(AS_IS_RE.test(sellerNotesBlob(record, extraNotes))) return true;
  return AS_IS_RE.test(String(listing.title || ''));
}

function textIsAsIs(notes, title){
  return AS_IS_RE.test(String(notes || '')) || AS_IS_RE.test(String(title || ''));
}

function leadsWithAsIs(text){
  var s = String(text || '').replace(/^\s+/, '');
  return /^this item is being sold as[\s\-]?is\b/i.test(s);
}

// Plain condition description (eBay ConditionDescription).
function leadAsIsText(text){
  var s = String(text == null ? '' : text);
  if(leadsWithAsIs(s)) return s;
  s = s.replace(/^\s+/, '');
  return s ? (AS_IS_LEAD + ' ' + s) : AS_IS_LEAD;
}

// Description body. The template starts with <h3>Overview</h3>; the buyer-facing
// condition text starts the <h3>Condition</h3> section, so the lead goes there.
// With no Condition section, it goes at the very top.
function leadAsIsHtml(html){
  var src = String(html == null ? '' : html);
  var block = '<p>' + AS_IS_LEAD + '</p>';
  var condHead = /<h3[^>]*>\s*Condition\s*<\/h3>/i;
  var m = src.match(condHead);
  if(m){
    var at = m.index + m[0].length;
    var after = src.slice(at);
    var firstP = after.match(/^\s*<p[^>]*>([\s\S]*?)<\/p>/i);
    if(firstP && leadsWithAsIs(firstP[1].replace(/<[^>]+>/g, ' '))) return src;
    if(!firstP && leadsWithAsIs(after.replace(/<[^>]+>/g, ' '))) return src;
    return src.slice(0, at) + '\n' + block + after;
  }
  if(leadsWithAsIs(src.replace(/<[^>]+>/g, ' '))) return src;
  return block + '\n' + src;
}

function applyAsIsLead(listing, asIs){
  if(!asIs || !listing) return listing;
  listing.condition_box = leadAsIsText(listing.condition_box);
  if(listing.description_html) listing.description_html = leadAsIsHtml(listing.description_html);
  return listing;
}

// Untested wording is forbidden on New (1000), New other (1500), and anything
// the notes call sealed, unopened, or new old stock, even when a person chose
// the condition on the card.
function chosenIsNewFamily(id, pack){
  var n = parseInt(id, 10);
  pack = pack || {};
  if(n === 1000 || n === 1500) return true;
  return !!(pack.sealed && !pack.opened);
}

// Copy rules only (sealed wording, no "untested" on new/sealed, as-is lead).
// Never changes listing.condition_id.
function applyTextRules(listing, decision, notes, asIs, record, extraNotes){
  listing = listing || {};
  decision = decision || resolveCondition({ notes: notes });
  var pack = decision.pack || classifyNotes(notes);
  var ruleBase = '';
  if(pack.sealed && !pack.opened && decision.id !== 7000){
    listing.title = ensureSealedTitle(listing.title, pack);
    var sealedText = sealedConditionText(notes, pack);
    listing.condition_box = sealedText;
    ruleBase = sealedText;
    listing.description_html = ensureConditionFacts(listing.description_html, sealedText);
  } else if(pack.opened && decision.id === 1500){
    listing.condition_box = openBoxConditionText(notes, pack);
    ruleBase = listing.condition_box;
  } else if(decision.id === 1500 && (pack.unused || pack.bareNew)){
    listing.condition_box = 'Unused. No original packaging noted.';
    ruleBase = listing.condition_box;
  }
  // A sealed accessory inside a used bundle must not make the title or the
  // eBay condition say Sealed. Whole-item sealed notes already took the branch above.
  if(!(pack.sealed && !pack.opened)){
    if(listing.title) listing.title = stripFalseSealedTitle(listing.title);
    if(listing.condition_box) listing.condition_box = stripSealedClaims(listing.condition_box);
  }
  // The fixed Open box sentence "Unused, not tested." is Reese's test level, not a guess: it survives the strip.
  var KEEP_FIXED = 'Unused, not tested.';
  var KEEP_TOKEN = '\u0001KEPT\u0001';
  if(record && testLevel.hasStoredLevel(record)){
    if(listing.condition_box) listing.condition_box = String(listing.condition_box).split(KEEP_FIXED).join(KEEP_TOKEN);
    if(listing.description_html) listing.description_html = String(listing.description_html).split(KEEP_FIXED).join(KEEP_TOKEN);
  }
  if(decision.forbidUntested){
    if(listing.title) listing.title = stripUntested(listing.title);
    if(listing.condition_box) listing.condition_box = stripUntested(listing.condition_box);
    if(listing.description_html) listing.description_html = stripUntestedHtml(listing.description_html);
    if(pack.sealed && !pack.opened && decision.id !== 7000 && listing.title && !/\bsealed\b/i.test(listing.title)){
      listing.title = ensureSealedTitle(listing.title, pack);
    }
  }
  if(record && testLevel.hasStoredLevel(record)){
    if(listing.condition_box) listing.condition_box = String(listing.condition_box).split(KEEP_TOKEN).join(KEEP_FIXED);
    if(listing.description_html) listing.description_html = String(listing.description_html).split(KEEP_TOKEN).join(KEEP_FIXED);
  }
  if(listing.title && String(listing.title).length > TITLE_MAX){
    listing.title = (pack.sealed && /\bsealed\b/i.test(listing.title)) ? capTitle(listing.title, 'Sealed') : String(listing.title).slice(0, TITLE_MAX).trim();
  }
  if(asIs == null) asIs = textIsAsIs(notes, listing.title);
  applyAsIsLead(listing, asIs && !(pack.sealed && !pack.opened && decision.id === 1000));
  // Test level + condition: the fixed sentences. Only for a record that has a stored test level.
  var leveled = record ? applyTestLevel(listing, decision, record, extraNotes, ruleBase) : null;
  if(!leveled && listing.condition_box) listing.condition_box = scrubBuyerPlain(listing.condition_box, notes);
  if(listing.description_html) listing.description_html = scrubBuyerHtml(listing.description_html, notes);
  if(leveled) listing.description_html = scrubLevelHtml(listing.description_html, leveled.level);
  return listing;
}

// ── TEST LEVEL ──────────────────────────────────────────────────────────────
// The test level (Not tested / Power only / Main function works / No power) and the condition
// button decide the condition wording. The sentences are fixed (xrt-test-level.js). A record
// without a stored test level keeps the wording it has: the live-listing revise tools read
// records that never had one, and must not rewrite live text.
function recordHintText(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var vd = record.visionData || {};
  var ident = meta.identified_item || {};
  var specs = listing.item_specifics || {};
  return [listing.title, vd.item_name, ident.item_name || ident.name, specs.Type, specs['Product Type'], meta.product_type, record.ebay_category_name, meta.category_name].filter(Boolean).join(' ');
}

// Last step before a draft is saved: the later copy cleaners cannot change the fixed sentences.
function finalizeTestLevel(record, extraNotes, opts){
  record = record || {};
  if(!record.listing || !testLevel.hasStoredLevel(record)) return null;
  var id = savedConditionId(record) || kendallConditionId(record.listing.condition_id) || 3000;
  return applyTestLevel(record.listing, { id: id }, record, extraNotes || '', (opts && opts.replace) ? '' : undefined);
}

function recordTestLevel(record){ return testLevel.levelOf(record); }

function applyTestLevel(listing, decision, record, extraNotes, ruleBase){
  if(!listing || !record || !testLevel.hasStoredLevel(record)) return null;
  // The condition Reese tapped wins over the one the notes/grade rules resolved.
  var meta0 = record.meta || {};
  var chosenId = kendallConditionId(record.condition_override && record.condition_override.id) || kendallConditionId(meta0.intake_condition_id);
  var id = chosenId || kendallConditionId(decision && decision.id) || kendallConditionId(listing.condition_id) || 3000;
  var level = testLevel.levelOf(record);
  var res = testLevel.conditionText({ conditionId: id, level: level, notes: sellerNotesBlob(record, extraNotes), reason: meta0.mismatch_reason, hintText: recordHintText(record) });
  var text = res.text;
  var box;
  if(id === 1000 || id === 1500){
    // sealed / open-box facts from the notes stay; the test sentence follows them
    if(ruleBase === undefined){
      // final pass: keep what is there, add the test sentence once
      var cur = String(listing.condition_box || '');
      box = (!text || cur.indexOf(text) >= 0) ? cur : [cur, text].filter(Boolean).join(' ');
    } else {
      box = ruleBase ? [ruleBase, text].filter(Boolean).join(' ') : (text || listing.condition_box || '');
    }
  } else {
    box = text;
  }
  if(box) listing.condition_box = scrubDoubtAndUpgrade(box, level, true);
  // eBay ignores conditionDescription for NEW_OTHER (1500), so the sentence also goes in the description's Condition section there.
  if(text && listing.description_html && id === 1500) listing.description_html = ensureConditionFacts(listing.description_html, text);
  if(testLevel.CONDITION_MAX && String(listing.condition_box || '').length > testLevel.CONDITION_MAX){
    listing.condition_box = String(listing.condition_box).slice(0, testLevel.CONDITION_MAX).replace(/\s+\S*$/, '');
  }
  listing.test_level = level;
  return { level: level, text: text, mismatch: res.mismatch, flaw: res.flaw, needsReason: res.needsReason };
}

// Drops a sentence that upgrades the test result (anything "working" unless Main function works)
// or adds a doubt word ("may not work", "unknown", "possibly"). `keepFixed` leaves the fixed sentences alone.
function scrubDoubtAndUpgrade(text, level, keepFixed){
  var parts = String(text == null ? '' : text).split(/(?<=[.!?])\s+/);
  var kept = parts.filter(function(p){
    if(!p.trim()) return false;
    if(keepFixed && /^(?:Tested: powers on and |Powers on\. |Power tested only\.|Untested\.|Unused, not tested\.|Does not power on\.|Not tested\.|Non-electrical item, no testing needed\.)/.test(p.trim())) return true;
    if(testLevel.hasDoubtWords(p)) return false;
    if(level !== 'main_works' && testLevel.claimsUpgrade(p)) return false;
    return true;
  });
  return kept.join(' ').replace(/\s{2,}/g, ' ').trim();
}

function scrubLevelHtml(html, level){
  var s = String(html || '');
  if(!s) return s;
  s = s.replace(/<p(\s[^>]*)?>([\s\S]*?)<\/p>/gi, function(m, attrs, inner){
    var plain = inner.replace(/<[^>]+>/g, ' ');
    var parts = plain.split(/(?<=[.!?])\s+/);
    var bad = parts.some(function(p){ return testLevel.hasDoubtWords(p) || (level !== 'main_works' && testLevel.claimsUpgrade(p)); });
    if(!bad) return m;
    if(/<[a-z]/i.test(inner)) return m; // markup inside: leave it
    var next = scrubDoubtAndUpgrade(inner, level, false);
    return next ? '<p' + (attrs || '') + '>' + next + '</p>' : '';
  });
  s = s.replace(/<h3>\s*Testing Notes\s*<\/h3>\s*(?=<h3\b|$)/gi, '');
  return s;
}

// WORKING LINE — when Reese's notes, or the prior listing, say the item was
// tested and works, the eBay condition description (condition_box) says so in one
// sentence. The description template keeps test results in Testing Notes, and the
// refresh writer used to get "Condition notes: See photos", so a working claim
// could be dropped (Orion VCR 2254-E2, refreshed Nov 6). "Power tested only" is
// not a working claim.
var WORKING_LINE = 'Tested and working.';
var VCR_WORKING_LINE = 'Tested and confirmed to play VHS tapes.';
var WORKING_CLAIM_RE = /\b(?:tested,?\s+(?:and\s+|&\s+)?(?:confirmed\s+)?(?:to\s+be\s+)?(?:fully\s+)?(?:working|works|functional)|tested\s+(?:and\s+)?confirmed\s+(?:fully\s+)?(?:working|functional)|(?:good|great|fully|full|excellent)\s+working\s+(?:condition|order)|in\s+(?:(?:good|full|great|excellent)\s+)?working\s+(?:condition|order)|works\s+(?:good|well|great|perfectly|fine|properly)|(?:fully|confirmed)\s+(?:functional|working)|fully\s+operational|confirmed\s+working|(?:video|radio|audio|display|screen|disc\s+player|cd\s+player|dvd\s+player|back\s*light)\s+works|plays?\s+(?:vhs\s+|a\s+)?tapes?)\b/i;
var NOT_WORKING_RE = /\b(?:not\s+working|doesn'?t\s+work|does\s+not\s+work|non[\s-]?working|not\s+functional|untested|not\s+(?:been\s+)?tested|for\s+parts|parts\s*(?:or|\/)\s*repair|unknown|issues?|problem|fault|crackl|needs?\s+(?:repair|further\s+testing)|drift|presumed)\b/i;
var POWER_ONLY_RE = /\bpower[\s-]?tested\s+only\b|\bpower\s+test(?:ed)?,?\s+only\b|\bonly\s+power[\s-]?tested\b/i;
var VCR_RE = /\bvcr\b|\bvhs\s*(?:deck|player|recorder|combo)\b|\bvideo\s+cassette\s+recorder\b|\bbetamax\b|\bdvd\s*(?:\/|-)\s*vhs\b|\bvhs\s*(?:\/|-)\s*dvd\b/i;
var NOT_VCR_RE = /\bcamcorders?\b|\bpalmcorder\b|\bvhs-c\b|\bvfd\b|\bdrives?\b/i;

function plainText(s){
  var t = String(s == null ? '' : s);
  // Refresh-queue originals can be entity-escaped HTML (&lt;p&gt;).
  if(/&lt;\/?[a-z]/i.test(t)) t = t.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
  return t
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&apos;|&#39;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ').trim();
}

function sentencesOf(text){
  return plainText(text).split(/(?<=[.!?;])\s+|\s+\|\s+/).map(function(s){ return s.trim(); }).filter(Boolean);
}

// True when the text claims the item was tested and works. A sentence that also
// says untested / not working / for parts / power tested only does not count.
function claimsWorking(text){
  var list = sentencesOf(text);
  for(var i = 0; i < list.length; i++){
    var s = list[i];
    if(/^(?:tested\s*(?:&|and)\s*working|functionality|testing(?:\s*notes)?):?$/i.test(s)) continue;
    if(WORKING_CLAIM_RE.test(s) && !NOT_WORKING_RE.test(s) && !POWER_ONLY_RE.test(s)) return true;
  }
  return false;
}

function isVcrText(text){
  var s = plainText(text);
  return VCR_RE.test(s) && !NOT_VCR_RE.test(s);
}

function workingLineFor(isVcr){
  return isVcr ? VCR_WORKING_LINE : WORKING_LINE;
}

// Buyer-facing title or condition description already says working.
function saysWorking(text){
  return claimsWorking(text);
}

function priorListingBlob(record){
  var p = record && record.prior_listing;
  if(!p || typeof p !== 'object') return '';
  return [p.title, p.description_html, p.condition_box].filter(Boolean).join('\n');
}

// Where the working claim comes from: seller notes first, then the prior listing.
// The only trigger is the test level. Notes and prior-listing wording ("tested and working") no longer
// count: only a stored Main function works level says the item works.
function workingEvidence(record, extraNotes){
  record = record || {};
  if(testLevel.hasStoredLevel(record) && testLevel.levelOf(record) === 'main_works') return 'test level';
  return '';
}

function recordIsVcr(record){
  record = record || {};
  var listing = record.listing || {};
  var p = record.prior_listing || {};
  return isVcrText(listing.title) || isVcrText(p.title);
}

function appendWorkingLine(text, line){
  var s = String(text == null ? '' : text).replace(/\s+$/, '');
  if(claimsWorking(s)) return s;
  if(!s) return line;
  if(!/[.!?]$/.test(s)) s += '.';
  return s + ' ' + line;
}

// Adds the working line to condition_box only. Never touches the condition id,
// and never adds it to For parts (7000) or New / New other items.
function applyWorkingLine(listing, decision, record, extraNotes, liveConditionId){
  if(!listing) return '';
  var ids = [parseInt(decision && decision.id, 10) || 0, parseInt(listing.condition_id, 10) || 0, parseInt(liveConditionId, 10) || 0];
  // Any of the condition ids saying New, New other, or For parts blocks the line.
  if(ids.some(function(id){ return id === 7000 || id === 1000 || id === 1500; })) return '';
  var pack = (decision && decision.pack) || {};
  if(pack.sealed && !pack.opened) return '';
  var evidence = workingEvidence(record, extraNotes);
  if(!evidence) return '';
  if(textIndicatesParts(listing.title) || textIndicatesParts(listing.condition_box)) return '';
  var line = workingLineFor(recordIsVcr(record) || isVcrText(listing.title));
  listing.condition_box = appendWorkingLine(listing.condition_box, line);
  return evidence;
}

// Card warning before listing: the item is known working, but neither the title
// nor the condition description tells the buyer.
function workingLineWarning(record, conditionId){
  record = record || {};
  if(testLevel.hasStoredLevel(record)) return ''; // the fixed sentence for the test level is already in the condition text
  var listing = record.listing || {};
  var id = parseInt(conditionId, 10) || 0;
  if(id === 7000 || id === 1000 || id === 1500) return '';
  if(!workingEvidence(record)) return '';
  if(textIndicatesParts(listing.title)) return '';
  if(saysWorking(listing.title) || saysWorking(listing.condition_box)) return '';
  var line = workingLineFor(recordIsVcr(record));
  return 'This item was tested and works, but the title and condition description do not say working. Add "' + line + '" to the condition description before listing.';
}

// Refresh writer input: the test results written in the prior listing.
function priorTestResultText(original){
  original = original || {};
  var out = [];
  var title = plainText(original.title);
  if(title && (claimsWorking(title) || (/\btested\b/i.test(title) && !/\buntested\b/i.test(title)))) out.push('Prior title: ' + title);
  var desc = String(original.description_html || '');
  var seen = {};
  var secs = desc.split(/(<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>)/i);
  var inSpecs = false;
  var kept = [];
  secs.forEach(function(part){
    if(/^<h[1-6]/i.test(part)){ inSpecs = /specifications/i.test(part); return; }
    if(!inSpecs) kept.push(part);
  });
  sentencesOf(kept.join(' ')).forEach(function(s){
    if(/^(?:tested\s*(?:&|and)\s*working|functionality|testing(?:\s*notes)?|condition):?$/i.test(s)) return;
    if((WORKING_CLAIM_RE.test(s) || /\btested\b|\bpowers?\s+on\b|\bpower[\s-]?tested\b/i.test(s)) && !seen[s.toLowerCase()]){
      seen[s.toLowerCase()] = 1;
      out.push(s);
    }
  });
  return out.join(' ').slice(0, 700);
}

function applyToListing(listing, decision, notes){
  listing = listing || {};
  decision = decision || resolveCondition({ notes: notes });
  applyTextRules(listing, decision, notes);
  listing.condition_id = kendallConditionId(decision.id) || 3000;
  return listing;
}

function noteBlob(record, extraNotes){
  var meta = (record && record.meta) || {};
  var listing = (record && record.listing) || {};
  return joinUniqueNotes([extraNotes, meta.voice_transcript, meta.notes, meta.test_notes, listing.notes]);
}

// A grade letter counts only when someone picked it (processor buttons or a spoken
// "grade B"). An AI guess, and the B used when nobody chose, are not a choice.
function conditionOpts(record, extraNotes){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var explicit = (meta.grade_explicit && isExplicitGrade(meta.grade)) ? String(meta.grade).toUpperCase() : '';
  return {
    notes: noteBlob(record, extraNotes),
    title: listing.title,
    conditionBox: listing.condition_box,
    grade: meta.grade,
    explicitGrade: explicit,
    partsSpoken: !!(meta.parts_spoken || meta.powerTest === 'Fail' || (testLevel.hasStoredLevel(record) && testLevel.levelOf(record) === 'no_power')),
    partsRepair: !!(record.partsRepair || listing.parts_repair),
    gradeDefaulted: !explicit
  };
}

// Read the condition that would be submitted. Does not change the record.
function readConditionDecision(record, extraNotes){
  record = record || {};
  var notes = noteBlob(record, extraNotes);
  var overrideId = record.condition_override && kendallConditionId(record.condition_override.id);
  if(overrideId > 0){
    return { id: overrideId, source: 'override', name: conditionChoiceLabel(overrideId), pack: classifyNotes(notes) };
  }
  return resolveCondition(conditionOpts(record, extraNotes));
}

function conditionNeedsChoice(record){
  return readConditionDecision(record).source === 'default';
}

function applyRecord(record, extraNotes){
  record = record || {};
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  var meta = record.meta;
  var notes = noteBlob(record, extraNotes);
  var overrideId = record.condition_override && kendallConditionId(record.condition_override.id);
  if(overrideId > 0){
    record.condition_override.id = overrideId;
    record.listing.condition_id = overrideId;
    record.condition_id = overrideId;
    meta.condition_id = overrideId;
    meta.condition_source = 'override';
    // A chosen condition is kept as chosen. The text rules (no "untested" on
    // New or sealed, the as-is lead) still apply to the copy.
    var chosenDecision = { id: overrideId, source: 'override', name: conditionChoiceLabel(overrideId), pack: classifyNotes(notes) };
    chosenDecision.forbidUntested = chosenIsNewFamily(overrideId, chosenDecision.pack);
    applyTextRules(record.listing, chosenDecision, notes, isAsIsRecord(record, extraNotes), record, extraNotes);
    return chosenDecision;
  }
  var decision = resolveCondition(conditionOpts(record, extraNotes));
  decision.id = kendallConditionId(decision.id) || 3000;
  applyTextRules(record.listing, decision, notes, isAsIsRecord(record, extraNotes), record, extraNotes);
  record.listing.condition_id = decision.id;
  record.condition_id = decision.id;
  record.listing.condition_id = decision.id;
  meta.condition_source = decision.source;
  meta.condition_id = decision.id;
  return decision;
}

// Staff tapped a condition on the phone or on the card. This is the only write
// that sets a condition someone chose. Callers use it after the person picks.
function stampChosenCondition(record, id, by){
  record = record || {};
  var n = kendallConditionId(id);
  if(!(n > 0)) return record;
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  record.condition_override = { id: n, at: new Date().toISOString(), by: by || 'intake' };
  record.listing.condition_id = n;
  record.condition_id = n;
  record.meta.condition_id = n;
  record.meta.condition_source = 'override';
  record.meta.condition_chosen = true;
  var letter = gradeForCondition(n);
  if(letter){
    record.meta.grade = letter;
    record.grade = letter;
    record.listing.grade = letter;
    record.meta.grade_explicit = true;
    record.meta.parts_spoken = (letter === 'D');
  }
  return record;
}

var INTAKE_CONDITION_IDS = KENDALL_CONDITION_IDS;
var MIN_LISTING_PHOTOS = 5;

function parseIntakeCondition(value){
  var n = parseInt(value, 10);
  if(!INTAKE_CONDITION_IDS[n]) return 0;
  return n;
}

function hasManualPackageWeight(record){
  var mp = record && record.manual_package;
  if(!mp) return false;
  return (parseFloat(mp.lbs) || 0) > 0 || (parseFloat(mp.oz) || 0) > 0;
}

function hasTierWeight(record){
  record = record || {};
  var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
  if(!tier) return false;
  return (parseFloat(tier.rawLbs) || 0) > 0 || (parseFloat(tier.rawOz) || 0) > 0;
}

function listingPhotoCount(record){
  record = record || {};
  var stems = Array.isArray(record.outputPhotos) ? record.outputPhotos.filter(Boolean) : [];
  if(stems.length) return stems.length;
  var meta = record.meta || {};
  var pc = parseInt(record.photoCount || meta.photoCount || 0, 10) || 0;
  var noScale = !!(record.no_scale_detected || meta.no_scale_detected);
  var scale = parseInt(record.weightPhotoIndex || meta.weightPhotoIndex || 0, 10) || 0;
  if(scale && !noScale && pc >= 1) return Math.max(0, pc - 1);
  return pc;
}

function conditionBlockReason(record){
  if(!conditionNeedsChoice(record)) return '';
  var stored = parseInt((record.listing && record.listing.condition_id) || record.condition_id, 10) || 0;
  var shown = stored > 0 ? conditionChoiceLabel(stored) : conditionChoiceLabel(readConditionDecision(record).id);
  return 'Pick an eBay condition before listing. This one was not chosen' + (shown && shown !== 'Not set' ? (' (saved as ' + shown + ', not changed)') : '') + '.';
}

function weightBlockReason(record){
  if(hasManualPackageWeight(record)) return '';
  // Reese's notes weight is a real scale reading: a flagged or missing scale photo does not block it.
  try { if(require('./xrt-listing-polish').weightFromNotes(record)) return ''; } catch(e){}
  var warned = !!(record && (record.scale_warning || (record.meta && record.meta.scale_warning)));
  if(hasTierWeight(record)){
    if(warned) return 'The scale reading may be wrong. Save the actual package weight, or enter the weight again, before listing.';
    return '';
  }
  return 'No weight is saved. Enter the scale weight or save the actual package weight before listing.';
}

function boxBlockReason(record){
  if(!hasManualPackageWeight(record)) return '';
  var mp = (record && record.manual_package) || {};
  if((parseFloat(mp.length) || 0) > 0 && (parseFloat(mp.width) || 0) > 0 && (parseFloat(mp.height) || 0) > 0) return '';
  var tier = (record && (record.shipping_tier || (record.meta && record.meta.shipping_tier))) || null;
  if(tier && tier.boxSize && String(tier.boxSize).split('x').length >= 3) return '';
  var listed = record && record.listing && record.listing.box_dimensions;
  if(listed && String(listed).split('x').length >= 3) return '';
  return 'Save the box size with the actual package weight before listing.';
}

function photoBlockReason(record){
  var n = listingPhotoCount(record);
  if(n >= MIN_LISTING_PHOTOS) return '';
  return 'This listing has ' + n + ' photo' + (n === 1 ? '' : 's') + '. Add at least ' + MIN_LISTING_PHOTOS + ' before listing. The scale photo does not count.';
}

function priceBlockReason(record){
  var listing = (record && record.listing) || {};
  if(listing.price_is_fallback) return 'The price is a placeholder. Set the real price before listing.';
  var price = parseFloat(listing.suggested_price || listing.avg_sold_price || 0);
  if(!(price > 0)) return 'Set a price greater than 0 before listing.';
  return '';
}

// 183446 is the generic fallback. A missing id is left for the publish-time
// lookup, which still stops if the only result is that fallback.
function genericCategoryBlock(record){
  record = record || {};
  var listing = record.listing || {};
  var id = String(record.ebay_category_id || listing.category_id || '').trim();
  if(id === '183446' && !record.category_confirmed){
    return 'The category is still the generic Other Consumer Electronics fallback. Confirm a real category before listing.';
  }
  return '';
}

function categoryNotice(record){
  record = record || {};
  var blocked = genericCategoryBlock(record);
  if(blocked) return blocked;
  var listing = record.listing || {};
  var id = String(record.ebay_category_id || listing.category_id || '').trim();
  if(!id || id === '0' || /^\(?\s*set\s*\)?$/i.test(id)){
    return 'Category is not set yet. Listing stops if the lookup only finds the generic fallback.';
  }
  return '';
}

function publishBlockReasons(record){
  return [conditionBlockReason, weightBlockReason, boxBlockReason, photoBlockReason, priceBlockReason].map(function(fn){
    return fn(record);
  }).filter(Boolean);
}

var LOT_COUNT_WORDS = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12 };
function expandLotCountWords(text, keepCase){
  var s = keepCase ? String(text || '') : String(text || '').toLowerCase();
  Object.keys(LOT_COUNT_WORDS).forEach(function(w){
    s = s.replace(new RegExp('\\b' + w + '\\b', 'gi'), String(LOT_COUNT_WORDS[w]));
  });
  return s;
}
function stripLotMeasureNoise(text){
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?|oz|ounces?)\b/gi, ' ')
    .replace(/\b\d+\s*x\s*\d+\s*x\s*\d+\b/gi, ' ')
    .replace(/\bpart\s+numbers?\s+[a-z0-9-]+\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
// Words that make a qty or pieces count the size of ONE lot: "sold as a lot", "all 3 included". ("lot of 3, qty 2" is two
// lots of 3: the qty there is eBay Quantity, so "lot of N" / "N-pack" do not turn a qty into a lot size.)
function hasExplicitLotWords(text){
  return /\ball\s+\d+\s+(?:[a-z]+\s+)?included\b|\bsold\s+as\s+(?:a\s+)?(?:lot|bundle|set)\b/i.test(String(text || ''));
}
function saysAvailable(text){
  return /\b(?:available|in\s+stock|each)\b/i.test(String(text || ''));
}
function lotCountsIn(text, kind){
  var s = expandLotCountWords(stripLotMeasureNoise(text), kind === 'x');   // "N x" keeps its case: an upper-case X glued to a number is a model suffix
  var found = [];
  // Only explicit quantity wording counts. A model number such as HP 87X, 58A or 3000X is never a lot count: "87X" has no space
  // before the x, so "N x" needs spaces on both sides and a word after it, and the number must not be glued to letters or digits.
  // "qty 3", "quantity: 3", "3 available" mean eBay Quantity (separate units, one per purchase), never a lot. A qty or
  // pieces count only counts as a lot when explicit lot words are also there ("qty 3, sold as a lot", "all 3 included").
  var withLotWords = hasExplicitLotWords(s);
  var res = kind === 'x'
    ? [/(?<![A-Za-z0-9\-.])(\d{1,2})(?:x|\s+[xX])\s+(?=[A-Za-z])/g]
    : [/(?:lot|bundle|set|pack)s?\s+of\s+(\d+)/g,
       withLotWords ? /\b(?:qty|quantity)\.?\s*(?:of\s+)?:?\s*(\d+)\b/g : null,
       /(?<![A-Za-z0-9\-.])(\d{1,2})[\s-]*pack\b/g,
       /\((\d{1,2})\)\s*pack\b/g,
       withLotWords ? /\((\d{1,2})\)\s*(?:pcs|pieces|count)\b/g : null].filter(Boolean);
  var m;
  res.forEach(function(re){
    while((m = re.exec(s))){
      // "4 x Dell monitors available" / "3 x HP 64A in stock" / "2 x $10 each" is a stock count, not a lot.
      if(kind === 'x' && saysAvailable(s.slice(m.index + m[0].length).split(/[.;,\n]/)[0])) continue;
      var n = parseInt(m[1], 10);
      if(n > 0 && n < (kind === 'x' ? 25 : 100)) found.push(n);   // "87x" is a model, not 87 units
    }
  });
  return found;
}
function oneCount(nums){
  var uniq = [];
  (nums || []).forEach(function(n){ if(uniq.indexOf(n) < 0) uniq.push(n); });
  if(uniq.length === 1) return uniq[0];
  return 0;
}
function noteLotCount(record){
  record = record || {};
  var meta = record.meta || {};
  var listing = record.listing || {};
  var text = [meta.notes, meta.test_notes, meta.voice_transcript].filter(Boolean).join('\n');
  var fromNote = oneCount(lotCountsIn(text, 'lot'));
  var stored = (listing.is_lot && parseInt(listing.lot_quantity, 10) > 1) ? parseInt(listing.lot_quantity, 10) : 0;
  if(fromNote > 1) return fromNote;
  return stored > 1 ? stored : 0;
}
function describedLotCount(record){
  record = record || {};
  var listing = record.listing || {};
  var text = [listing.description_html, listing.condition_box].filter(Boolean).join('\n');
  var fromLot = oneCount(lotCountsIn(text, 'lot'));
  if(fromLot > 1) return fromLot;
  var fromX = oneCount(lotCountsIn(text, 'x').filter(function(n){ return n > 1; }));
  return fromX > 1 ? fromX : 0;
}
function recordWeightLbs(record){
  record = record || {};
  var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
  if(tier && ((Number(tier.rawLbs) > 0) || (Number(tier.rawOz) > 0))){
    return (Number(tier.rawLbs) || 0) + (Number(tier.rawOz) || 0) / 16;
  }
  var mp = record.manual_package;
  if(mp && ((Number(mp.lbs) > 0) || (Number(mp.oz) > 0))){
    return (Number(mp.lbs) || 0) + (Number(mp.oz) || 0) / 16;
  }
  var meta = record.meta || {};
  if((Number(meta.scale_lbs) > 0) || (Number(meta.scale_oz) > 0)){
    return (Number(meta.scale_lbs) || 0) + (Number(meta.scale_oz) || 0) / 16;
  }
  return 0;
}
function modelTokensOf(record){
  record = record || {};
  var listing = record.listing || {};
  var spec = listing.item_specifics || {};
  var blob = [spec.Model, spec.MPN, record.visionData && record.visionData.model, listing.title].filter(Boolean).join(' ');
  var parts = blob.match(/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g) || [];
  var out = {};
  parts.forEach(function(p){
    var clean = p.replace(/-/g, '').toLowerCase();
    if(clean.length >= 4 && /\d/.test(clean) && /[a-z]/.test(clean)) out[clean] = 1;
  });
  return Object.keys(out);
}
function sameModelRecord(a, b){
  var as = modelTokensOf(a);
  var bs = modelTokensOf(b);
  for(var i = 0; i < as.length; i++){
    if(bs.indexOf(as[i]) >= 0) return true;
  }
  return false;
}
function unitWeightLbs(record, siblings){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var direct = Number(listing.unit_weight_lbs || meta.unit_weight_lbs);
  if(direct > 0.2) return direct;
  var best = 0;
  var bestN = 0;
  (siblings || []).forEach(function(sib){
    if(!sib || String(sib.sku) === String(record.sku)) return;
    if(!sameModelRecord(record, sib)) return;
    var w = recordWeightLbs(sib);
    var sibListing = sib.listing || {};
    var n = (sibListing.is_lot && parseInt(sibListing.lot_quantity, 10) > 1) ? parseInt(sibListing.lot_quantity, 10) : 1;
    if(!(w > 0) || !(n > 0)) return;
    if(n >= bestN){ bestN = n; best = w / n; }
  });
  return best;
}
function weightFitCount(record, siblings){
  var mine = recordWeightLbs(record);
  var unit = unitWeightLbs(record, siblings);
  if(!(mine > 0) || !(unit > 0.2)) return 0;
  var guess = mine / unit;
  var rounded = Math.round(guess);
  if(rounded < 1 || rounded > 48) return 0;
  if(Math.abs(guess - rounded) > 0.4) return 0;
  return rounded;
}
function lotCountFlagText(src){
  var bits = [];
  if(src.note) bits.push('Note says ' + src.note);
  if(src.described) bits.push('photos/description say ' + src.described);
  if(src.weight) bits.push('weight fits ~' + src.weight);
  return bits.join(', ');
}
function lotCountMismatch(record, siblings){
  record = record || {};
  var src = {
    note: noteLotCount(record),
    described: describedLotCount(record),
    weight: weightFitCount(record, siblings)
  };
  var values = [];
  ['note', 'described', 'weight'].forEach(function(k){
    if(src[k] > 0 && values.indexOf(src[k]) < 0) values.push(src[k]);
  });
  if(values.length < 2) return null;
  var choice = record.listing && record.listing.lot_count_choice;
  if(choice && Number(choice.count) > 0
      && Number(choice.note) === src.note
      && Number(choice.described) === src.described
      && Number(choice.weight) === src.weight){
    return null;
  }
  values.sort(function(a, b){ return a - b; });
  return {
    note: src.note || 0,
    described: src.described || 0,
    weight: src.weight || 0,
    choices: values,
    text: lotCountFlagText(src)
  };
}
// ───────── Country/Region of Manufacture: verified only ─────────
function isCountryOfMakeName(name){
  return /^country(?:\s*\/\s*region)?\s+of\s+(?:manufacture|origin)$/i.test(String(name || '').trim());
}
/**
 * The country is only kept when it was read off a label/photo (visionData.label_country / country_of_origin) or was typed by a
 * person (an entry in the specifics editor, an edit on the old page, or the words in the spoken/typed notes). A guess from the
 * AI (for example "Japan" on a toner) is never kept.
 */
function countryVerified(record, name, value){
  record = record || {}; var listing = record.listing || {}; var v = String(value == null ? '' : value).trim().toLowerCase();
  if(!v) return false;
  var src = record.l2 && record.l2.specific_sources && record.l2.specific_sources[name];
  if(src && (src.confirmed || src.from)) return true;
  var hist = Array.isArray(listing.edit_history) ? listing.edit_history : [];
  if(hist.some(function(h){ return h && String(h.field || '').toLowerCase() === ('item_specifics.' + String(name).toLowerCase()) && String(h.to || '').trim().toLowerCase() === v; })) return true;
  var vd = record.visionData || {};
  var label = String(vd.label_country || vd.country_of_origin || vd.country_of_manufacture || '').trim().toLowerCase();
  if(label && label === v) return true;
  var meta = record.meta || {};
  var said = [meta.notes, meta.test_notes, meta.voice_transcript].filter(Boolean).join(' ').toLowerCase();
  return said.indexOf(v) >= 0 && /\b(?:made|manufactured|built|assembled|product of|origin)\b/.test(said);
}
/** Removes unverified Country/Region of Manufacture values from the record's item specifics. Returns the names removed. */
function dropUnverifiedCountry(record){
  var spec = record && record.listing && record.listing.item_specifics;
  var gone = [];
  if(!spec || typeof spec !== 'object') return gone;
  Object.keys(spec).forEach(function(k){
    if(isCountryOfMakeName(k) && !countryVerified(record, k, spec[k])){ delete spec[k]; gone.push(k); }
  });
  return gone;
}

// ───────── titles: word-boundary trim and the condition words ─────────
var TITLE_MAX = 80;
/** Trim to at most `max` characters at a word boundary (never mid-word), then drop a dangling joiner such as "w/", "with", "-". */
function trimTitleToWords(title, max){
  max = max || TITLE_MAX;
  var t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  if(t.length <= max) return t;
  var cut = t.slice(0, max + 1);
  var sp = cut.lastIndexOf(' ');
  t = sp > 0 ? cut.slice(0, sp) : t.slice(0, max);
  return t.replace(/(?:\s+(?:w\/|with|and|&|-|,|\/|for|of|the|a|an|to|in|on))+$/i, '').replace(/[\s,;:\-\/]+$/, '').trim();
}
var PARTS_PHRASE_RE = /(?:-\s*)?\bfor parts(?:\s+or\s+(?:not working|repair))?\b/i;
var OPEN_BOX_RE = /(?:\bnew\s+)?\bopen[\s-]box\b/i;
/**
 * The title for a condition: 7000 (For parts or not working) always carries "For Parts", 1500 (Open box) always says
 * "New Open Box" and never "sealed". The required words are kept when the title has to be trimmed to 80 characters.
 */
function titleForCondition(title, conditionId, max){
  max = max || TITLE_MAX;
  var id = parseInt(conditionId, 10);
  var t = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  if(id === 7000){
    var m = t.match(PARTS_PHRASE_RE);
    var phrase = m ? m[0].replace(/^-\s*/, '').replace(/^for parts/i, 'For Parts').replace(/\bor\s+not working/i, 'or Not Working').replace(/\bor\s+repair/i, 'or Repair') : 'For Parts';
    var rest = t.replace(PARTS_PHRASE_RE, ' ').replace(/\s+/g, ' ').trim().replace(/[\s\-,]+$/, '');
    if(rest.length + 1 + phrase.length > max) phrase = 'For Parts';
    return (trimTitleToWords(rest, max - phrase.length - 1) + ' ' + phrase).trim();
  }
  if(id === 1500){
    var rest2 = t.replace(/\b(?:factory[\s-]+)?sealed\b/ig, ' ').replace(OPEN_BOX_RE, ' ').replace(/\bnew\b(?=\s*$)/i, ' ').replace(/\s+/g, ' ').trim().replace(/[\s\-,]+$/, '');
    return (trimTitleToWords(rest2, max - 'New Open Box'.length - 1) + ' New Open Box').trim();
  }
  return trimTitleToWords(t, max);
}

/** After the condition is final: 7000 gets "For Parts" in the title, 1500 gets "New Open Box" (and loses "sealed"). Returns true when the title changed. */
function applyConditionWordsToTitle(record){
  var listing = record && record.listing;
  if(!listing || !listing.title) return false;
  var id = parseInt(savedConditionId(record) || listing.condition_id, 10);
  if(id !== 7000 && id !== 1500) return false;
  var next = titleForCondition(listing.title, id, TITLE_MAX);
  if(next === listing.title) return false;
  listing.title = next;
  return true;
}
function retitleForLotCount(title, count){
  var t = String(title || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/\blot of\s+\d+\b/ig, ' ').replace(/\s+/g, ' ').trim();
  var n = parseInt(count, 10);
  if(n > 1) t = ('Lot of ' + n + ' ' + t).replace(/\s+/g, ' ').trim();
  return trimTitleToWords(t, TITLE_MAX);
}
function acceptLotCount(record, count, flag){
  record = record || {};
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  var n = parseInt(count, 10);
  flag = flag || null;
  if(!flag || !flag.choices || flag.choices.indexOf(n) < 0){
    return { ok: false, error: 'Pick one of the counts on the card.' };
  }
  var listing = record.listing;
  var price = listing.suggested_price;
  var description = listing.description_html;
  listing.is_lot = n > 1;
  listing.lot_quantity = n > 1 ? n : 1;
  record.meta.is_lot = listing.is_lot;
  record.meta.lot_quantity = listing.lot_quantity;
  if(listing.title) listing.title = retitleForLotCount(listing.title, n);
  listing.description_html = description;
  listing.suggested_price = price;
  listing.lot_count_choice = {
    count: n,
    note: flag.note || 0,
    described: flag.described || 0,
    weight: flag.weight || 0,
    at: new Date().toISOString()
  };
  return { ok: true, count: n };
}

// Grade-derived conditions still go through the category's allowed list.
// Keyword conditions are sent even when that list is missing or does not include them.
function publishConditionId(decision, validIds, grade, partsRepair, pickValid){
  decision = decision || { id: 3000, source: 'default' };
  decision.id = kendallConditionId(decision.id) || 3000;
  var list = (validIds || []).map(String);
  function finish(row){
    row.id = kendallConditionId(row.id) || 3000;
    return row;
  }
  // For-parts wording is the condition. Do not map it back to the grade
  // (a defaulted grade B would become Used 3000 again).
  if((decision.source === 'parts' || decision.source === 'parts_copy') && parseInt(decision.id, 10) === 7000){
    var partsNote = '';
    if(list.length && list.indexOf('7000') < 0){
      partsNote = 'keyword condition 7000 is not in category valid conditions [' + list.join(',') + '] — sending it anyway';
    }
    return finish({ id: 7000, via: 'parts', note: partsNote, decision: decision });
  }
  if(decision.source === 'override' && parseInt(decision.id, 10) > 0){
    return finish({ id: parseInt(decision.id, 10), via: 'override', note: '', decision: decision });
  }
  var gradeSource = decision.source === 'explicit_grade' || decision.source === 'grade' || decision.source === 'default' || decision.source === 'parts';
  if(gradeSource && list.length && typeof pickValid === 'function'){
    return finish({ id: pickValid(grade, partsRepair, list), via: 'category_grade', decision: decision });
  }
  var id = decision.id;
  var note = '';
  if(!gradeSource && !list.length){
    note = 'keyword condition ' + id + ' applied with no category valid-conditions list';
  } else if(!gradeSource && list.length && list.indexOf(String(id)) < 0){
    note = 'keyword condition ' + id + ' is not in category valid conditions [' + list.join(',') + '] — sending it anyway';
  }
  return finish({ id: id, via: gradeSource ? 'grade' : 'notes', note: note, decision: decision });
}

function xmlEscape(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function xmlTag(xml, tag){
  var m = String(xml || '').match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  if(!m) return '';
  var v = m[1].replace(/^<!\[CDATA\[/i, '').replace(/\]\]>$/i, '');
  return v.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
function cleanQuery(q){
  var s = String(q || '').trim();
  if(!/^[A-Za-z0-9-]{1,40}$/.test(s)) return '';
  return s;
}

// Read-only GetItem request. ItemID or seller SKU. Never a revise, end, or add.
function getItemReadXml(target){
  target = target || {};
  var itemId = String(target.itemId || '').replace(/\D/g, '');
  var sku = cleanQuery(target.sku);
  var body = itemId ? ('<ItemID>' + xmlEscape(itemId) + '</ItemID>') : ('<SKU>' + xmlEscape(sku) + '</SKU>');
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
    + body
    + '<DetailLevel>ReturnAll</DetailLevel>'
    + '<IncludeItemSpecifics>false</IncludeItemSpecifics>'
    + '</GetItemRequest>';
}

function summarizeGetItem(query, body, err){
  var row = { query: String(query || ''), readOnly: true };
  if(err){ row.error = err.message || String(err); return row; }
  var xml = String(body || '');
  var ack = xmlTag(xml, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    row.error = xmlTag(xml, 'ShortMessage') || xmlTag(xml, 'LongMessage') || ('GetItem ' + ack);
    return row;
  }
  if(!xml){ row.error = 'Empty eBay response'; return row; }
  var seller = xmlTag(xmlTag(xml, 'Seller'), 'UserID');
  if(seller && seller.toLowerCase() !== XRT_EBAY_ACCOUNT){
    row.error = 'Not on the XRT eBay account';
    row.seller = seller;
    return row;
  }
  var description = xmlTag(xml, 'Description');
  row.itemId = xmlTag(xml, 'ItemID');
  row.sku = xmlTag(xml, 'SKU');
  row.title = xmlTag(xml, 'Title');
  row.conditionId = xmlTag(xml, 'ConditionID');
  row.conditionDisplayName = xmlTag(xml, 'ConditionDisplayName');
  row.conditionDescription = xmlTag(xml, 'ConditionDescription');
  row.hasUntestedWording = hasUntestedWording(description + ' ' + row.conditionDescription + ' ' + row.title);
  return row;
}

// "1830" matches the stored eBay SKU "1830-G5" and the item id saved with it.
// It does not match "18301". Two shelf codes for the same number stay ambiguous.
function matchSkuPrefix(query, candidates){
  var q = String(query || '').trim();
  if(!q) return null;
  var exact = [];
  var prefixed = [];
  var seen = {};
  var escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  var prefixRe = new RegExp('^' + escaped + '-[A-Za-z0-9]+$');
  (candidates || []).forEach(function(c){
    var sku = String(c && c.sku || '').trim();
    var itemId = String(c && (c.itemId || c.ebay_item_id) || '').replace(/\D/g, '');
    if(!sku) return;
    var key = sku.toLowerCase() + '|' + itemId;
    if(seen[key]) return;
    seen[key] = 1;
    var row = { sku: sku, itemId: itemId };
    if(sku.toLowerCase() === q.toLowerCase()) exact.push(row);
    else if(prefixRe.test(sku)) prefixed.push(row);
  });
  function unique(rows){
    var ids = {};
    var out = [];
    rows.forEach(function(r){
      var k = r.itemId || ('sku:' + r.sku.toLowerCase());
      if(ids[k]) return;
      ids[k] = 1;
      out.push(r);
    });
    return out;
  }
  var exactU = unique(exact);
  if(exactU.length > 1) return { ambiguous: exactU };
  if(exactU.length === 1 && exactU[0].itemId) return exactU[0];
  var prefU = unique(prefixed);
  if(prefU.length > 1) return { ambiguous: prefU };
  if(prefU.length === 1) return prefU[0];
  if(exactU.length === 1) return exactU[0];
  return null;
}

function parseLookupIds(input){
  var raw = [];
  if(Array.isArray(input)) raw = input;
  else if(input && Array.isArray(input.ids)) raw = input.ids;
  else raw = String(input || '').split(/[\s,]+/);
  var ids = [];
  raw.forEach(function(item){
    var s = cleanQuery(item);
    if(s && ids.indexOf(s) < 0) ids.push(s);
  });
  return ids;
}

function runReadOnlyLookup(queries, options, callback){
  options = options || {};
  var max = options.max || LOOKUP_MAX;
  var gap = (options.gapMs == null) ? 250 : options.gapMs;
  var ids;
  try { ids = parseLookupIds(queries); }
  catch(e){ callback(e); return; }
  if(!ids.length){ callback(null, { readOnly: true, wrote: false, account: XRT_EBAY_ACCOUNT, items: [] }); return; }
  if(ids.length > max){ callback(new Error('Send at most ' + max + ' item ids or SKUs at a time.')); return; }
  if(typeof options.getItem !== 'function'){ callback(new Error('eBay is not connected')); return; }
  var items = [];
  var i = 0;
  function finish(){
    callback(null, { readOnly: true, wrote: false, account: XRT_EBAY_ACCOUNT, count: items.length, items: items });
  }
  function step(){
    if(i >= ids.length){ finish(); return; }
    var q = ids[i++];
    var target = (typeof options.resolve === 'function') ? (options.resolve(q) || {}) : {};
    if(target.error){
      items.push({ query: q, readOnly: true, error: target.error });
      if(i >= ids.length){ finish(); return; }
      if(gap > 0 && typeof options.delay === 'function') options.delay(gap, step);
      else if(gap > 0) setTimeout(step, gap);
      else step();
      return;
    }
    if(!target.itemId && !target.sku){
      if(/^\d{10,15}$/.test(q)) target = { itemId: q, sku: '' };
      else target = { itemId: '', sku: q };
    }
    target.query = q;
    var xml = getItemReadXml(target);
    if(!/<GetItemRequest\b/.test(xml) || /<(?:Revise\w*|EndItem|AddItem|RelistItem)Request\b/i.test(xml)){
      items.push({ query: q, readOnly: true, error: 'Blocked a non-read request' });
      step();
      return;
    }
    var started = i;
    options.getItem(xml, function(err, body){
      var row = summarizeGetItem(q, body, err);
      if(!row.itemId && target.itemId) row.itemId = String(target.itemId);
      if(!row.sku && target.sku) row.sku = String(target.sku);
      items.push(row);
      if(started >= ids.length){ finish(); return; }
      if(gap > 0 && typeof options.delay === 'function') options.delay(gap, step);
      else if(gap > 0) setTimeout(step, gap);
      else step();
    });
  }
  step();
}

module.exports = {
  applyConditionWordsToTitle: applyConditionWordsToTitle,
  isCountryOfMakeName: isCountryOfMakeName,
  countryVerified: countryVerified,
  dropUnverifiedCountry: dropUnverifiedCountry,
  trimTitleToWords: trimTitleToWords,
  titleForCondition: titleForCondition,
  modelTokensOf: modelTokensOf,
  noteLotCount: noteLotCount,
  describedLotCount: describedLotCount,
  XRT_EBAY_ACCOUNT: XRT_EBAY_ACCOUNT,
  LOOKUP_MAX: LOOKUP_MAX,
  RETURN_PROFILE_NO_RETURNS: RETURN_PROFILE_NO_RETURNS,
  RETURN_PROFILE_30_DAY: RETURN_PROFILE_30_DAY,
  returnProfileIdFor: returnProfileIdFor,
  returnPolicyLabel: returnPolicyLabel,
  classifyNotes: classifyNotes,
  conditionChoiceLabel: conditionChoiceLabel,
  gradeForCondition: gradeForCondition,
  conditionBadgeLabel: conditionBadgeLabel,
  savedConditionId: savedConditionId,
  displayConditionLabel: displayConditionLabel,
  conditionPromptLine: conditionPromptLine,
  fallbackConditionSentence: fallbackConditionSentence,
  textIndicatesParts: textIndicatesParts,
  conditionHowText: conditionHowText,
  conditionConflictWarning: conditionConflictWarning,
  kendallConditionId: kendallConditionId,
  resolveCondition: resolveCondition,
  hasUntestedWording: hasUntestedWording,
  stripUntested: stripUntested,
  stripUntestedHtml: stripUntestedHtml,
  isAsIsRecord: isAsIsRecord,
  isUntestedRecord: isUntestedRecord,
  leadAsIsText: leadAsIsText,
  leadAsIsHtml: leadAsIsHtml,
  AS_IS_LEAD: AS_IS_LEAD,
  WORKING_LINE: WORKING_LINE,
  VCR_WORKING_LINE: VCR_WORKING_LINE,
  claimsWorking: claimsWorking,
  isVcrText: isVcrText,
  workingEvidence: workingEvidence,
  applyWorkingLine: applyWorkingLine,
  applyTestLevel: applyTestLevel,
  sellerNotesBlob: sellerNotesBlob,
  finalizeTestLevel: finalizeTestLevel,
  recordTestLevel: recordTestLevel,
  recordHintText: recordHintText,
  scrubLevelHtml: scrubLevelHtml,
  workingLineWarning: workingLineWarning,
  priorTestResultText: priorTestResultText,
  workingLineFor: workingLineFor,
  sealedConditionText: sealedConditionText,
  scrubBuyerPlain: scrubBuyerPlain,
  scrubBuyerHtml: scrubBuyerHtml,
  openBoxConditionText: openBoxConditionText,
  ensureSealedTitle: ensureSealedTitle,
  matchSkuPrefix: matchSkuPrefix,
  capTitle: capTitle,
  applyToListing: applyToListing,
  applyRecord: applyRecord,
  readConditionDecision: readConditionDecision,
  conditionNeedsChoice: conditionNeedsChoice,
  stampChosenCondition: stampChosenCondition,
  MIN_LISTING_PHOTOS: MIN_LISTING_PHOTOS,
  parseIntakeCondition: parseIntakeCondition,
  hasManualPackageWeight: hasManualPackageWeight,
  hasTierWeight: hasTierWeight,
  listingPhotoCount: listingPhotoCount,
  conditionBlockReason: conditionBlockReason,
  weightBlockReason: weightBlockReason,
  boxBlockReason: boxBlockReason,
  photoBlockReason: photoBlockReason,
  priceBlockReason: priceBlockReason,
  genericCategoryBlock: genericCategoryBlock,
  categoryNotice: categoryNotice,
  publishBlockReasons: publishBlockReasons,
  lotCountMismatch: lotCountMismatch,
  acceptLotCount: acceptLotCount,
  recordWeightLbs: recordWeightLbs,
  publishConditionId: publishConditionId,
  getItemReadXml: getItemReadXml,
  summarizeGetItem: summarizeGetItem,
  parseLookupIds: parseLookupIds,
  runReadOnlyLookup: runReadOnlyLookup
};
