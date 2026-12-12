'use strict';
// Daily Trading API usage. No network here — server.js performs the calls.
// eBay error 518 is the application daily aggregate. It resets at midnight Pacific.

var LIMIT_TEXT = "eBay's daily limit is used up. Try again after 12:00 AM Pacific.";
var NOT_ENOUGH_TEXT = 'Not enough eBay calls left for this. Try again after 12:00 AM Pacific.';
var RULES_TTL_MS = 5 * 60 * 1000;
var ZONE = 'America/Los_Angeles';

var tally = { day: '', count: 0 };
var cache = null;
var halt = null;

function UsageLimitError(code, resetAt){
  var err = new Error(LIMIT_TEXT);
  err.name = 'UsageLimitError';
  err.code = String(code || '518');
  err.resetAt = resetAt;
  err.usageLimit = true;
  return err;
}

function pad(n){ return (n < 10 ? '0' : '') + n; }

function pacificParts(date){
  var fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  var out = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  fmt.formatToParts(date).forEach(function(part){
    if(part.type !== 'literal' && out.hasOwnProperty(part.type)) out[part.type] = parseInt(part.value, 10) || 0;
  });
  if(out.hour === 24) out.hour = 0;
  return out;
}

function pacificDay(date){
  var p = pacificParts(date instanceof Date ? date : new Date(date));
  return p.year + '-' + pad(p.month) + '-' + pad(p.day);
}

// The next America/Los_Angeles midnight strictly after `now`. That is when the
// daily Trading aggregate resets.
function nextPacificMidnight(now){
  var start = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if(!isFinite(start)) start = Date.now();
  var day = pacificDay(new Date(start));
  var hi = start + 60 * 60 * 1000;
  while(pacificDay(new Date(hi)) === day) hi += 60 * 60 * 1000;
  var lo = hi - 60 * 60 * 1000;
  while(hi - lo > 1){
    var mid = Math.floor((lo + hi) / 2);
    if(pacificDay(new Date(mid)) === day) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

function roll(now){
  var day = pacificDay(now || Date.now());
  if(tally.day !== day){
    tally.day = day;
    tally.count = 0;
  }
  return day;
}

function countForDay(now){
  roll(now || Date.now());
  return tally.count;
}

function noteCall(name, now){
  var day = roll(now || Date.now());
  tally.count += 1;
  console.log('[TRADING] ' + String(name || 'call') + ' day=' + day + ' count=' + tally.count);
  return tally.count;
}

function isUsageLimit(err){
  return !!(err && (err.usageLimit === true || err.name === 'UsageLimitError'));
}

function xmlTexts(xml, tag){
  var re = new RegExp('<(?:[\\w]+:)?' + tag + '\\b[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/(?:[\\w]+:)?' + tag + '>', 'gi');
  var out = [];
  var m;
  var text = String(xml || '');
  while((m = re.exec(text))) out.push(String(m[1] || '').replace(/<[^>]+>/g, '').trim());
  return out;
}

function limitFromXml(xml, now){
  var text = String(xml || '');
  if(!text) return null;
  var codes = xmlTexts(text, 'ErrorCode');
  var msg = xmlTexts(text, 'ShortMessage').concat(xmlTexts(text, 'LongMessage')).join(' ');
  // Only a real daily usage limit halts the app: error 518 ("Call usage limit has been reached"), or an explicit usage-limit message.
  // eBay's 21919xxx codes are listing validation errors (21919303 = a required item specific is missing); they never mean a limit,
  // and neither does any other 21xxxxxx listing-validation code, even if its text happens to say "limit".
  var hit = '';
  for(var i = 0; i < codes.length; i++){
    if(codes[i] === '518'){ hit = '518'; break; }
  }
  var validation = codes.some(function(c){ return /^21\d{6}$/.test(c); });
  if(!hit && !validation && /usage limit|call limit has been reached/i.test(msg)) hit = codes[0] || '518';
  if(!hit) return null;
  var when = nextPacificMidnight(now || Date.now());
  return UsageLimitError(hit, when.toISOString());
}

function asLimit(err, xml, now){
  if(isUsageLimit(err)) return err;
  return limitFromXml(xml, now);
}

function trip(err){
  if(!isUsageLimit(err)) return;
  var until = Date.parse(err.resetAt);
  if(!isFinite(until)) until = nextPacificMidnight(Date.now()).getTime();
  halt = { until: until, error: err };
}

function currentHalt(now){
  if(!halt) return null;
  var t = now instanceof Date ? now.getTime() : (now == null ? Date.now() : new Date(now).getTime());
  if(!(t < halt.until)){ halt = null; return null; }
  return halt.error;
}

function numTag(block, tag){
  var found = xmlTexts(block, tag);
  if(!found.length) return null;
  var n = parseInt(found[0], 10);
  return isFinite(n) ? n : null;
}

function parseRules(xml){
  var text = String(xml || '');
  if(!text || /<Ack>\s*Failure\s*<\/Ack>/i.test(text) && !/<ApiAccessRule\b/i.test(text)) return null;
  var blocks = text.match(/<(?:[\w]+:)?ApiAccessRule\b[^>]*>[\s\S]*?<\/(?:[\w]+:)?ApiAccessRule>/gi) || [];
  if(!blocks.length) return null;
  var calls = {};
  blocks.forEach(function(block){
    var name = (xmlTexts(block, 'CallName')[0] || '').trim();
    if(!name) return;
    var limit = numTag(block, 'DailyHardLimit');
    var used = numTag(block, 'DailyUsage');
    if(limit == null) return;
    calls[name] = {
      dailyLimit: limit,
      dailyUsage: used || 0,
      remaining: Math.max(0, limit - (used || 0))
    };
  });
  if(!Object.keys(calls).length) return null;
  return { calls: calls };
}

function cloneRules(rules){
  var calls = {};
  Object.keys(rules.calls || {}).forEach(function(name){
    var row = rules.calls[name];
    calls[name] = { dailyLimit: row.dailyLimit, dailyUsage: row.dailyUsage, remaining: row.remaining };
  });
  return { calls: calls, at: rules.at || '', countAt: rules.countAt || 0 };
}

function liveRules(now){
  if(!cache || !cache.parsed) return null;
  var copy = cloneRules(cache.parsed);
  copy.at = cache.atIso || '';
  var extra = Math.max(0, countForDay(now || Date.now()) - (cache.countAt || 0));
  if(copy.calls.ApplicationAggregate && extra){
    copy.calls.ApplicationAggregate.remaining = Math.max(0, copy.calls.ApplicationAggregate.remaining - extra);
    copy.calls.ApplicationAggregate.dailyUsage += extra;
  }
  return copy;
}

function readRules(fetcher, now, cb){
  var t = now instanceof Date ? now.getTime() : new Date(now || Date.now()).getTime();
  if(cache && cache.parsed && (t - cache.at) < RULES_TTL_MS){
    cb(null, liveRules(t));
    return;
  }
  fetcher(function(err, xml){
    if(err || !xml){
      cb(err || new Error('no rules'), liveRules(t));
      return;
    }
    var parsed = parseRules(xml);
    if(!parsed){
      cb(new Error('could not read rules'), liveRules(t));
      return;
    }
    cache = { at: t, atIso: new Date(t).toISOString(), countAt: countForDay(t), parsed: parsed };
    cb(null, liveRules(t));
  });
}

function allowJob(rules, need){
  need = need || {};
  if(!rules || !rules.calls) return { ok: true, skipped: true };
  function short(key, want){
    if(!(want > 0)) return false;
    var row = rules.calls[key];
    if(!row || row.remaining == null) return false;
    return row.remaining < want;
  }
  if(short('ApplicationAggregate', need.aggregate) || short('ReviseItem', need.revise) || short('AddItem', need.add)){
    return { ok: false, error: NOT_ENOUGH_TEXT, stopped: true };
  }
  return { ok: true };
}

function publicRules(rules){
  if(!rules || !rules.calls) return null;
  function pick(name){
    var row = rules.calls[name];
    if(!row) return null;
    return { dailyLimit: row.dailyLimit, dailyUsage: row.dailyUsage, remaining: row.remaining };
  }
  return {
    at: rules.at || '',
    ApplicationAggregate: pick('ApplicationAggregate'),
    ReviseItem: pick('ReviseItem'),
    AddItem: pick('AddItem')
  };
}

function rulesRequestXml(){
  return '<?xml version="1.0" encoding="utf-8"?><GetApiAccessRulesRequest xmlns="urn:ebay:apis:eBLBaseComponents"></GetApiAccessRulesRequest>';
}

function resetForTests(){
  tally.day = '';
  tally.count = 0;
  cache = null;
  halt = null;
}

module.exports = {
  LIMIT_TEXT: LIMIT_TEXT,
  NOT_ENOUGH_TEXT: NOT_ENOUGH_TEXT,
  RULES_TTL_MS: RULES_TTL_MS,
  UsageLimitError: UsageLimitError,
  pacificDay: pacificDay,
  nextPacificMidnight: nextPacificMidnight,
  noteCall: noteCall,
  countForDay: countForDay,
  isUsageLimit: isUsageLimit,
  limitFromXml: limitFromXml,
  asLimit: asLimit,
  trip: trip,
  currentHalt: currentHalt,
  parseRules: parseRules,
  liveRules: liveRules,
  readRules: readRules,
  allowJob: allowJob,
  publicRules: publicRules,
  rulesRequestXml: rulesRequestXml,
  resetForTests: resetForTests
};
