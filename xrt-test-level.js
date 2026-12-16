'use strict';
// "Test level + condition" listing wording.
// Pure functions: no network, no disk, no listing writes.
//
// Reese says or taps the SAME few words on every item. The condition button (New / Open box /
// Used / As-is) and the test level (Not tested / Power only / Main function works / No power)
// decide the wording. The sentences are fixed. Nothing here upgrades a test result, adds doubt
// words, or tears an item down.
//
// eBay side (Inventory API ConditionEnum, checked Dec 15 2026): 1000 NEW, 1500 NEW_OTHER,
// 3000 USED_EXCELLENT, 7000 FOR_PARTS_OR_NOT_WORKING. conditionDescription is ignored by eBay
// (with a warning) for NEW / LIKE_NEW / NEW_OTHER / NEW_WITH_DEFECTS and has a 1000 character
// maximum. See docs/TEST_LEVEL_WORDING.md.

var LEVELS = ['not_tested', 'power_only', 'main_works', 'no_power', 'non_electrical'];
var LEVEL_LABELS = {
  not_tested: 'Not tested',
  power_only: 'Power only',
  main_works: 'Main function works',
  no_power: 'No power',
  non_electrical: 'Non-electrical'
};
var COND_NAMES = { 1000: 'New', 1500: 'Open box', 3000: 'Used', 7000: 'As-is' };
var CONDITION_MAX = 1000; // eBay conditionDescription maximum length

function norm(s){ return String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim(); }

// Accepts the stored key, the button label, or a close spelling. '' = not a level.
function normalizeLevel(v){
  var s = norm(v).toLowerCase().replace(/[\s\-]+/g, '_');
  if(LEVELS.indexOf(s) >= 0) return s;
  var map = { untested: 'not_tested', power: 'power_only', power_tested_only: 'power_only', powers_on: 'power_only',
    main: 'main_works', main_function: 'main_works', main_function_works: 'main_works', main_function_working: 'main_works',
    nopower: 'no_power', does_not_power_on: 'no_power',
    not_electrical: 'non_electrical', nonelectrical: 'non_electrical' };
  return map[s] || '';
}

// Old records: Pass -> Power only, Fail -> No power, missing / N/A / anything else -> Not tested.
function legacyLevel(powerTest){
  var s = norm(powerTest).toLowerCase();
  if(s === 'pass') return 'power_only';
  if(s === 'fail') return 'no_power';
  return 'not_tested';
}
// The old Pass/Fail field kept in step so older readers (parts_spoken, the old page) still work.
function legacyPowerTest(level){
  if(level === 'no_power') return 'Fail';
  // Non-electrical is neither Pass nor Fail: nothing was powered or tested.
  if(level === 'power_only' || level === 'main_works') return 'Pass';
  return '';
}

// The level stored on a record, else the old Pass/Fail mapped, else Not tested. Never Pass by default.
function levelOf(record){
  record = record || {};
  var meta = record.meta || {};
  var lv = normalizeLevel(meta.test_level) || normalizeLevel(record.test_level);
  if(lv) return lv;
  return legacyLevel(meta.powerTest != null && meta.powerTest !== '' ? meta.powerTest : record.powerTest);
}
function hasStoredLevel(record){
  record = record || {};
  return !!(normalizeLevel((record.meta || {}).test_level) || normalizeLevel(record.test_level));
}

// ───────────────────────── speech ─────────────────────────

var NO_POWER_RES = [
  /\b(?:did\s*not|didn't|does\s*not|doesn't|do\s*not|don't|will\s*not|won't|would\s*not|wouldn't|can\s*not|cannot|can't|could\s*not|couldn't|fail(?:s|ed)?\s+to|never)\s+(?:power(?:\s*up)?|turn(?:\s*on)?|switch(?:\s*on)?|come\s*on|boot(?:\s*up)?|start(?:\s*up)?)\b/,
  /\bnot\s+(?:powering|turning|coming|booting|starting)\s*(?:up|on)?\b/,
  /\bno\s+power\b(?!\s+(?:cord|cable|supply|adapter|brick|button|light|switch))/,
  /\b(?:dead|for parts|parts only|parts or repair)\b/
];
// Only a whole-item "not working" counts. "Fast-forward does not work" is a flaw, not No power.
var WHOLE_NOT_WORKING_RE = /^(?:(?:it|this|unit|item|the unit|the item|machine)\s+)?(?:is\s+)?(?:not\s+working|does\s*not\s+work|doesn't\s+work|broken|non[\s-]?working)$/;
// Said about the item itself: it is not an electrical item. Checked before No power, so "not electrical, for parts only" is Non-electrical.
var NON_ELECTRICAL_RE = /\bnon[\s-]?electrical\b|\bnot\s+electrical\b/;
var NOT_TESTED_RE = /\b(?:untested|not\s+tested|haven't\s+tested|have\s+not\s+tested|didn't\s+test|did\s+not\s+test|no\s+testing|not\s+been\s+tested)\b/;
var MAIN_WORKS_RE = /\b(?:main\s+function(?:s)?\s+(?:works?|working|tested|ok|good)|main\s+function\s+(?:is\s+)?(?:working|good)|fully\s+(?:working|functional|operational)|tested\s+(?:and\s+)?working|tested\s+(?:and\s+)?(?:confirmed\s+)?works?|works\s+(?:great|perfectly|well|fine))\b/;
var POWER_ONLY_SPEECH_RES = [
  /\bpower(?:s|ed)?\s+(?:test(?:ed)?\s+)?only\b/,
  /\bonly\s+power(?:s|ed)?\s*(?:test(?:ed)?|on)?\b/,
  /\bpower\s+test(?:ed)?\s+only\b/,
  /\b(?:powers?|powered|turns?|comes?|boots?)\s*(?:up|on)\b/,
  /\bpower\s+on\b/
];

// Returns { level, said }. said=false means nothing was said about testing: the level is Not tested,
// never Pass. Order: Non-electrical, then No power wins, then Not tested, then Main function works, then Power only.
function levelFromSpeech(text){
  var t = norm(text).toLowerCase();
  if(!t) return { level: 'not_tested', said: false };
  if(NON_ELECTRICAL_RE.test(t)) return { level: 'non_electrical', said: true };
  for(var i = 0; i < NO_POWER_RES.length; i++){
    if(NO_POWER_RES[i].test(t)) return { level: 'no_power', said: true };
  }
  var parts = t.split(/[.;,!?\n]+|\s+(?:but|and|however)\s+/).map(function(p){ return p.trim(); }).filter(Boolean);
  for(var j = 0; j < parts.length; j++){
    if(WHOLE_NOT_WORKING_RE.test(parts[j])) return { level: 'no_power', said: true };
  }
  if(NOT_TESTED_RE.test(t)) return { level: 'not_tested', said: true };
  if(MAIN_WORKS_RE.test(t)) return { level: 'main_works', said: true };
  for(var k = 0; k < POWER_ONLY_SPEECH_RES.length; k++){
    if(POWER_ONLY_SPEECH_RES[k].test(t)) return { level: 'power_only', said: true };
  }
  return { level: 'not_tested', said: false };
}

// ───────────────────────── category hint (main function) ─────────────────────────

// ui: what the button hint tells Reese to check. writer: the words the listing uses.
var CATEGORY_HINTS = [
  { key: 'vcr',     re: /\bvcr\b|\bvhs\b|\bvideo\s+cassette\b|\bbetamax\b/,                                         label: 'VCR',        ui: 'play a tape',            writer: 'plays tapes' },
  { key: 'disc',    re: /\b(?:dvd|blu[\s-]?ray|cd|disc)\s*(?:player|recorder|changer)\b|\bboombox\b/,               label: 'Disc player', ui: 'play a disc',           writer: 'plays discs' },
  { key: 'printer', re: /\bprinters?\b|\blabel\s+maker\b|\bplotter\b/,                                              label: 'Printer',    ui: 'print a page',           writer: 'prints a page' },
  { key: 'scanner', re: /\bscanners?\b/,                                                                            label: 'Scanner',    ui: 'scan a page',            writer: 'scans a page' },
  { key: 'laptop',  re: /\blaptops?\b|\bnotebooks?\b|\bchromebooks?\b|\bmacbooks?\b|\bdesktops?\b|\ball[\s-]in[\s-]one\b|\bcomputers?\b|\bworkstations?\b|\bthinkpad\b|\bthinkcentre\b|\bpc\b/, label: 'Laptop / computer', ui: 'boot to the operating system', writer: 'boots to the operating system' },
  { key: 'phone',   re: /\b(?:phones?|smartphones?|tablets?|ipad|iphone|kindle)\b/,                                 label: 'Phone / tablet', ui: 'boot to the home screen', writer: 'boots to the home screen' },
  { key: 'monitor', re: /\b(?:monitors?|televisions?|tvs?|displays?|projectors?)\b/,                                label: 'Display',    ui: 'show a picture',         writer: 'shows a picture' },
  { key: 'console', re: /\b(?:consoles?|playstation|xbox|nintendo|wii|switch|ps[2-5])\b/,                           label: 'Game console', ui: 'load a game',           writer: 'loads a game' },
  { key: 'camcorder', re: /\bcamcorders?\b/,                                                                        label: 'Camcorder',  ui: 'record video',           writer: 'records video' },
  { key: 'camera',  re: /\bcameras?\b/,                                                                             label: 'Camera',     ui: 'take a photo',           writer: 'takes a photo' },
  { key: 'turntable', re: /\bturntables?\b|\brecord\s+players?\b/,                                                  label: 'Turntable',  ui: 'play a record',          writer: 'plays records' },
  { key: 'audio',   re: /\b(?:receivers?|amplifiers?|amps?|stereos?|speakers?|radios?|cassette\s+(?:player|deck)|tape\s+deck)\b/, label: 'Audio', ui: 'play sound',          writer: 'plays sound' }
];
var GENERIC_HINT = { key: 'generic', label: 'Item', ui: 'do its main job', writer: 'does its main job' };

function categoryHint(text){
  var t = norm(text).toLowerCase();
  if(t){
    for(var i = 0; i < CATEGORY_HINTS.length; i++){
      if(CATEGORY_HINTS[i].re.test(t)) return { key: CATEGORY_HINTS[i].key, label: CATEGORY_HINTS[i].label, ui: CATEGORY_HINTS[i].ui, writer: CATEGORY_HINTS[i].writer };
    }
  }
  return { key: GENERIC_HINT.key, label: GENERIC_HINT.label, ui: GENERIC_HINT.ui, writer: GENERIC_HINT.writer };
}
// The one-line hint under the "Main function works" button.
function hintLine(text){
  var h = categoryHint(text);
  return 'Main function works = ' + (h.key === 'generic' ? 'it does its main job' : (h.label + ': ' + h.ui)) + '.';
}

// "plays tapes" said in Reese's own notes beats the category default. A negated verb never counts.
var NOTE_FUNCTION_RE = /\b(plays?|prints?|boots?|scans?|records?|reads?|charges?|spins?|burns?|loads?|shows?|displays?|takes?)\s+((?:[a-z]+\s+){0,2}[a-z]+)/g;
var FN_STOP = /^(?:and|but|or|with|on|in|at|for|the|a|an|is|are|not|no)$/;
function mainFunctionPhrase(notes, hintText){
  var t = norm(notes).toLowerCase();
  var m;
  NOTE_FUNCTION_RE.lastIndex = 0;
  while((m = NOTE_FUNCTION_RE.exec(t))){
    var before = t.slice(Math.max(0, m.index - 14), m.index);
    if(/\b(?:not|n't|never|no|cannot|can't|won't|doesn't|does not|didn't|did not)\s*$/.test(before)) continue;
    var verb = m[1].replace(/^(plays?|prints?|boots?|scans?|records?|reads?|charges?|spins?|burns?|loads?|shows?|displays?|takes?)$/, function(v){ return /s$/.test(v) ? v : (v + 's'); });
    var words = m[2].split(' ');
    var kept = [];
    for(var i = 0; i < words.length; i++){
      if(FN_STOP.test(words[i]) && !(kept.length === 0 && /^(?:a|an|the)$/.test(words[i]))) break;
      kept.push(words[i]);
    }
    while(kept.length && /^(?:a|an|the)$/.test(kept[kept.length - 1])) kept.pop();
    if(kept.length) return (verb + ' ' + kept.join(' ')).replace(/\bboots (?:up)$/, 'boots up');
  }
  return categoryHint(hintText).writer;
}

// ───────────────────────── mismatch ─────────────────────────

function condKey(id){
  var n = parseInt(id, 10);
  return COND_NAMES[n] ? n : 0;
}
function condName(id){ return COND_NAMES[condKey(id)] || ''; }

// Mismatch = Reese had a reason. As-is + Main function works; Used + Not tested; Used + No power;
// New or Open box + No power. Everything else is a normal pair, including Non-electrical with any condition.
function mismatchOf(conditionId, level){
  var id = condKey(conditionId);
  level = normalizeLevel(level);
  if(!id || !level) return null;
  if(id === 7000 && level === 'main_works') return { code: 'asis_main_works', cond: 'As-is', suggestAsIs: false };
  if(id === 3000 && level === 'not_tested') return { code: 'used_not_tested', cond: 'Used', suggestAsIs: true };
  if(id === 3000 && level === 'no_power') return { code: 'used_no_power', cond: 'Used', suggestAsIs: true };
  if((id === 1000 || id === 1500) && level === 'no_power') return { code: (id === 1000 ? 'new' : 'open') + '_no_power', cond: COND_NAMES[id], suggestAsIs: false };
  return null;
}
function whyPrompt(conditionId){
  var n = condName(conditionId);
  return n ? ('Why ' + n + '?') : 'Why?';
}

// Words that restate the level or condition. They are not a reason.
var RESTATE_RES = [
  /\b(?:did\s*not|didn't|does\s*not|doesn't|do\s*not|don't|will\s*not|won't|would\s*not|wouldn't|cannot|can't|fail(?:s|ed)?\s+to|never)\s+(?:power(?:\s*up)?|turn(?:\s*on)?|switch(?:\s*on)?|come\s*on|boot(?:\s*up)?|start(?:\s*up)?)(?:\s*(?:on|up))?\b/g,
  /\bno\s+power(?!\s+(?:cord|cable|supply|adapter|brick|button|light|switch))(?:\s+at\s+all)?\b/g,
  /\b(?:main\s+function(?:s)?\s+(?:works?|working|tested|ok|good)|fully\s+(?:working|functional|operational)|tested\s+(?:and\s+)?working|works\s+(?:great|perfectly|well|fine))\b/g,
  /\bpower(?:s|ed)?\s+(?:test(?:ed)?\s+)?only\b/g,
  /\bpowers?\s+on\b/g,
  /\b(?:sold\s+)?as[\s-]?is\b/g,
  /\b(?:for\s+parts(?:\s+or\s+repair)?|parts\s+only|parts\s+or\s+repair)\b/g,
  /\b(?:untested|not\s+tested)\b/g
];
var NEGATIVE_WORD_RE = /\b(?:does\s*not|doesn't|do\s*not|don't|did\s*not|didn't|will\s*not|won't|cannot|can't|couldn't|could\s*not|unable|broken|cracked|crack|damaged|damage|missing|no\s+(?:remote|cable|cord|charger|adapter|power\s+(?:cord|cable|supply)|tape|disc|key|keys|battery|stand|sound|picture|video|audio|display|screen|signal)|without|stuck|jam(?:med|s)?|burn(?:ed|t)?|bad|fail(?:s|ed|ing)?|dead|needs?|faulty|intermittent|skips?|noisy|loose|bent|rust(?:ed|y)?|lines|flicker(?:s|ing)?|dim|glitch(?:es|y)?|stick(?:s|y)|water|liquid|spill(?:ed)?|dropped|fell|leak(?:s|ing)?|corro(?:ded|sion)|swollen|bulging|blown|fuse|tripped|smok(?:e|es|ing)|sparks?|smell|torn|snapped|warped|rattle|rattles|grinding|squeal(?:s|ing)?|couldn't\s+test|can't\s+test|no\s+way\s+to\s+test)\b/;
var DOUBT_RE = /\b(?:may|might|could)\s+(?:not\s+)?(?:work|function|power|run|boot)|\bpossibly\b|\bunknown\b|\bpresumably\b|\bprobably\b|\bnot\s+sure\b|\bunsure\b|\bmaybe\b|\bperhaps\b|\bsupposedly\b|\bI\s+think\b|\bi\s+guess\b/i;
var FILLER_RE = /\b(?:um+|uh+|you\s+know|like|basically|actually|okay|ok|so|well|and then|also)\b[,]?\s*/gi;

function cleanClause(c){
  var s = norm(c).replace(FILLER_RE, ' ').replace(/\s+/g, ' ').replace(/^[\s,;:\-]+|[\s,;:\-]+$/g, '').trim();
  s = s.replace(/^(?:but|however|except|though|although|and)\s+/i, '').replace(/\bcan't\b/gi, 'cannot').replace(/\bcouldn't\b/gi, 'could not')
       .replace(/\bdoesn't\b/gi, 'does not').replace(/\bdon't\b/gi, 'do not').replace(/\bdidn't\b/gi, 'did not').replace(/\bwon't\b/gi, 'will not');
  if(!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// The flaw Reese gave as the reason for a mismatch, repeated cleanly ("Fast-forward button does not work.").
// '' when the notes give none. A clause that only restates the level or condition is not a reason.
// Doubt words are never repeated.
function flawFromNotes(notes){
  var text = norm(notes);
  if(!text) return '';
  var pieces = text.split(/[\n.;|!?]+|,\s*(?:and\s+|but\s+)?|\s+(?:but|however|except)\s+/i);
  var out = [];
  var seen = {};
  pieces.forEach(function(piece){
    var rest = ' ' + piece.toLowerCase() + ' ';
    RESTATE_RES.forEach(function(re){ rest = rest.replace(re, ' '); });
    rest = rest.replace(/\s+/g, ' ').trim();
    if(!rest || !/[a-z]/.test(rest)) return;
    if(DOUBT_RE.test(piece)) return;
    if(!NEGATIVE_WORD_RE.test(rest)) return;
    var c = cleanClause(piece);
    // The restated phrase is dropped from the clause, so "powers on but fast-forward does not work" repeats only the flaw.
    var bare = c;
    RESTATE_RES.forEach(function(re){ bare = bare.replace(re, ' '); });
    bare = cleanClause(bare);
    if(!bare || !/[a-z]{3}/i.test(bare)) return;
    if(bare.length > 120) bare = bare.slice(0, 120).replace(/\s+\S*$/, '');
    var key = bare.toLowerCase();
    if(seen[key]) return;
    seen[key] = 1;
    out.push(bare.replace(/[.!?]+$/, '') + '.');
  });
  return out.slice(0, 2).join(' ');
}

// The answer typed to "Why As-is?" is Reese's reason as she gave it: repeated cleanly, even when it names no flaw word.
function flawFromReason(reason){
  var text = norm(reason);
  if(text.length < 3 || DOUBT_RE.test(text)) return '';
  var viaNotes = flawFromNotes(text);
  if(viaNotes) return viaNotes;
  var c = cleanClause(text);
  RESTATE_RES.forEach(function(re){ c = c.replace(re, ' '); });
  c = cleanClause(c);
  if(!c || !/[a-z]{3}/i.test(c)) return '';
  if(c.length > 120) c = c.slice(0, 120).replace(/\s+\S*$/, '');
  return c.replace(/[.!?]+$/, '') + '.';
}

// ───────────────────────── the fixed sentences ─────────────────────────

var S = {
  USED_POWER:  'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.',
  OPEN_POWER:  'Powers on. Other functions not tested.',
  ASIS_UNTESTED: 'Untested. Sold as-is.',
  ASIS_POWER:  'Power tested only. Sold as-is.',
  ASIS_NO_POWER: 'Does not power on. Sold as-is for parts or repair.',
  OPEN_UNTESTED: 'Unused, not tested.',
  WEAR: 'Normal wear shown in photos.',
  PREOWNED_WEAR: 'Pre-owned with normal wear shown in photos.',
  AS_IS_NO_RETURNS: 'Sold as-is, no returns.',
  NON_ELECTRICAL: 'Non-electrical item, no testing needed. Condition as shown in photos.'
};

function mainLine(main, wear){
  return 'Tested: powers on and ' + main + '.' + (wear ? ' ' + S.WEAR : '');
}

// Returns { text, mismatch, flaw, needsReason, asIsLine }.
//  conditionId  1000 / 1500 / 3000 / 7000
//  level        a test level key
//  notes        Reese's notes (for the mismatch flaw and the main function)
//  hintText     title / product type used to pick the category main-function hint
// text is '' when no sentence applies (New + Not tested: nothing is said about testing).
function conditionText(opts){
  opts = opts || {};
  var id = condKey(opts.conditionId);
  var level = normalizeLevel(opts.level) || 'not_tested';
  var notes = opts.notes || '';
  var mm = mismatchOf(id, level);
  var flaw = mm ? (flawFromReason(opts.reason) || flawFromNotes(notes)) : '';
  var main = mainFunctionPhrase(notes, opts.hintText);
  var text = '';
  var asIsLine = false;
  if(level === 'non_electrical' && id){
    // Same sentence for Used, Open box, New and As-is. Never untested, as-is or no power.
    text = S.NON_ELECTRICAL;
    asIsLine = id === 7000;
  } else if(id === 7000){
    asIsLine = true;
    if(level === 'not_tested') text = S.ASIS_UNTESTED;
    else if(level === 'power_only') text = S.ASIS_POWER;
    else if(level === 'no_power') text = S.ASIS_NO_POWER;
    else text = 'Tested: powers on and ' + main + '. ' + (flaw ? flaw + ' ' : '') + S.AS_IS_NO_RETURNS;
  } else if(id === 3000){
    if(level === 'power_only') text = S.USED_POWER;
    else if(level === 'main_works') text = mainLine(main, true);
    else if(level === 'not_tested') text = 'Not tested. ' + (flaw ? flaw + ' ' : '') + S.PREOWNED_WEAR;
    else text = 'Does not power on. ' + (flaw ? flaw + ' ' : '') + S.PREOWNED_WEAR;
  } else if(id === 1500 || id === 1000){
    if(level === 'not_tested') text = id === 1500 ? S.OPEN_UNTESTED : '';
    else if(level === 'power_only') text = S.OPEN_POWER;
    else if(level === 'main_works') text = mainLine(main, false);
    else text = 'Does not power on.' + (flaw ? ' ' + flaw : '');
  }
  return { text: text.replace(/\s+/g, ' ').trim(), mismatch: mm, flaw: flaw, needsReason: !!(mm && !flaw), asIsLine: asIsLine, level: level, main: main };
}

// Words that must not stay in buyer copy unless the test level is Main function works.
var UPGRADE_RE = /\b(?:tested\s*(?:,|&|and)?\s*(?:confirmed\s+)?(?:fully\s+)?(?:working|works|functional)|fully\s+(?:working|functional|operational)|(?:in\s+)?(?:good\s+|full\s+|great\s+|excellent\s+)?working\s+(?:condition|order)|works\s+(?:great|perfectly|well|fine|good|properly)|confirmed\s+(?:working|functional)|tested\s+and\s+confirmed\s+to\s+play\b[^.]*)\b/i;

function hasDoubtWords(text){ return DOUBT_RE.test(String(text == null ? '' : text)); }
function claimsUpgrade(text){ return UPGRADE_RE.test(String(text == null ? '' : text)); }

// The same code, served to the phone pages as window.XRTTL, so the page and the writer cannot disagree.
var CLIENT_SRC = null;
function clientScript(){
  if(CLIENT_SRC === null){
    var src = require('fs').readFileSync(__filename, 'utf8');
    CLIENT_SRC = '(function(){var module={exports:{}};var exports=module.exports;' + src.replace(/^'use strict';/, '').replace(/<\/script/gi, '<\\/script') + '\nwindow.XRTTL=module.exports;})();';
  }
  return CLIENT_SRC;
}

module.exports = {
  clientScript: clientScript,
  LEVELS: LEVELS, LEVEL_LABELS: LEVEL_LABELS, COND_NAMES: COND_NAMES, CONDITION_MAX: CONDITION_MAX, SENTENCES: S,
  normalizeLevel: normalizeLevel, legacyLevel: legacyLevel, legacyPowerTest: legacyPowerTest,
  levelOf: levelOf, hasStoredLevel: hasStoredLevel, levelFromSpeech: levelFromSpeech,
  categoryHint: categoryHint, hintLine: hintLine, mainFunctionPhrase: mainFunctionPhrase,
  mismatchOf: mismatchOf, whyPrompt: whyPrompt, flawFromNotes: flawFromNotes, flawFromReason: flawFromReason,
  conditionText: conditionText, hasDoubtWords: hasDoubtWords, claimsUpgrade: claimsUpgrade, condName: condName
};
