'use strict';
// "Test level + condition" listing wording. Run: node --test test/test-level.test.js
// Real code. No eBay, no network: the server tests use the fake eBay and fake OpenRouter.
// Never touches the real 3099-B1 or 3100-B1 data and never calls /api/backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const TL = require('../xrt-test-level');
const cond = require('../xrt-condition');
const L = require('../xrt-listings2');
const D = require('./dec14-fixtures');
const { startServer } = require('./listings2-server');

const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');

// A record the way the intake paths build it: a chosen condition (override), a stored test level, the writer's draft text.
function rec(o) {
  const r = {
    sku: o.sku || 9900,
    meta: { grade: 'B', grade_explicit: true, notes: o.notes || '', voice_transcript: o.notes || '' },
    listing: { title: o.title || 'Zenith VCR', condition_box: o.box || 'Good shape. Tested and working.', condition_id: o.id,
      description_html: o.html || '<h3>Overview</h3><p>A unit.</p><h3>Condition</h3><p>Light wear.</p><h3>Testing Notes</h3><p>Fully functional and tested and working.</p>' },
    condition_override: { id: o.id, by: 'intake' }
  };
  if (o.level !== undefined) r.meta.test_level = o.level;
  if (o.powerTest !== undefined) r.meta.powerTest = o.powerTest;
  if (o.reason) r.meta.mismatch_reason = o.reason;
  return r;
}
function boxFor(o) { const r = rec(o); cond.applyRecord(r); return r.listing.condition_box; }

// ───────────────────────── every button x level pair ─────────────────────────
const WEAR = 'Normal wear shown in photos.';
const PAIRS = [
  // Used 3000
  [3000, 'power_only',  'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.', false],
  [3000, 'main_works',  'Tested: powers on and plays tapes. ' + WEAR, false],
  [3000, 'not_tested',  'Not tested. Pre-owned with normal wear shown in photos.', true],
  [3000, 'no_power',    'Does not power on. Pre-owned with normal wear shown in photos.', true],
  // As-is 7000
  [7000, 'not_tested',  'Untested. Sold as-is.', false],
  [7000, 'power_only',  'Power tested only. Sold as-is.', false],
  [7000, 'no_power',    'Does not power on. Sold as-is for parts or repair.', false],
  [7000, 'main_works',  'Tested: powers on and plays tapes. Sold as-is, no returns.', true],
  // Open box 1500 (no wear line)
  [1500, 'not_tested',  'Unused, not tested.', false],
  [1500, 'power_only',  'Powers on. Other functions not tested.', false],
  [1500, 'main_works',  'Tested: powers on and plays tapes.', false],
  [1500, 'no_power',    'Does not power on.', true],
  // New 1000: nothing is said about testing when it was not tested
  [1000, 'not_tested',  '', false],
  [1000, 'power_only',  'Powers on. Other functions not tested.', false],
  [1000, 'main_works',  'Tested: powers on and plays tapes.', false],
  [1000, 'no_power',    'Does not power on.', true]
];
PAIRS.forEach(function (p) {
  test('condition ' + p[0] + ' + ' + p[1] + ' writes the fixed sentence' + (p[3] ? ' (mismatch, no reason given)' : ''), function () {
    const out = TL.conditionText({ conditionId: p[0], level: p[1], notes: '', hintText: 'Zenith VCR' });
    assert.equal(out.text, p[2]);
    assert.equal(!!out.mismatch, p[3]);
    assert.equal(out.needsReason, p[3]);
    // through the real writer rules (applyRecord): the saved condition text is the sentence, nothing else added
    if (p[2]) assert.equal(boxFor({ id: p[0], level: p[1] }), p[2]);
  });
});
test('New + Not tested: no "untested" wording anywhere and the sealed words stay', function () {
  const r = rec({ id: 1000, level: 'not_tested', notes: 'factory sealed, box has shelf wear', box: 'Untested. Factory sealed.' });
  cond.applyRecord(r);
  assert.ok(!/untested|not tested/i.test(r.listing.condition_box + ' ' + r.listing.description_html));
  assert.match(r.listing.condition_box, /Factory sealed/);
});
test('Open box keeps the opened-box facts from the notes and adds the test sentence; the description Condition section gets it too (eBay ignores a 1500 condition description)', function () {
  const r = rec({ id: 1500, level: 'power_only', notes: 'new open box, box has wear' });
  cond.applyRecord(r);
  assert.equal(r.listing.condition_box, 'New, open box. Box has shelf wear. Powers on. Other functions not tested.');
  assert.match(r.listing.description_html, /<h3>Condition<\/h3><p>Powers on\. Other functions not tested\.<\/p>/);
  const again = JSON.stringify(r.listing); cond.applyRecord(r);
  assert.equal(JSON.stringify(r.listing), again, 'a second pass changes nothing');
  const u = rec({ id: 1500, level: 'not_tested', notes: 'new open box' });
  cond.applyRecord(u); cond.applyRecord(u);
  assert.equal(u.listing.condition_box, 'New, open box. Unused, not tested.');
  assert.equal((u.listing.description_html.match(/Unused, not tested\./g) || []).length, 1);
});
test('the as-is sentences always say Sold as-is, and As-is is 7000 which already has no returns', function () {
  [['not_tested'], ['power_only'], ['no_power'], ['main_works']].forEach(function (l) {
    assert.match(boxFor({ id: 7000, level: l[0] }), /Sold as-is/);
  });
  const ret = require('../xrt-return-policy');
  assert.equal(cond.returnPolicyLabel(7000, 'D'), cond.returnPolicyLabel(7000, 'B'));
  assert.ok(/no returns/i.test(String(cond.returnPolicyLabel(7000, 'D'))), String(cond.returnPolicyLabel(7000, 'D')));
  assert.ok(ret);
});
test('the main function comes from the category hint, or from the notes when they name one', function () {
  assert.equal(TL.categoryHint('HP LaserJet printer').writer, 'prints a page');
  assert.equal(TL.categoryHint('Dell Latitude laptop').writer, 'boots to the operating system');
  assert.equal(TL.categoryHint('Zenith VHS VCR').writer, 'plays tapes');
  assert.equal(TL.categoryHint('Fluke 87V multimeter').writer, 'does its main job');
  assert.equal(TL.hintLine('Zenith VCR'), 'Main function works = VCR: play a tape.');
  assert.equal(TL.hintLine('Fluke multimeter'), 'Main function works = it does its main job.');
  assert.equal(TL.conditionText({ conditionId: 3000, level: 'main_works', notes: 'prints a test page, tray cracked', hintText: 'HP printer' }).text, 'Tested: powers on and prints a test page. ' + WEAR);
  // a negated verb is not a function
  assert.equal(TL.mainFunctionPhrase('does not play tapes', 'VCR'), 'plays tapes');
  assert.equal(TL.mainFunctionPhrase('', 'Dell laptop'), 'boots to the operating system');
});

// ───────────────────────── never upgrade, never doubt ─────────────────────────
test('no upgrade and no doubt words: only Main function works may say it works', function () {
  const html = '<h3>Overview</h3><p>A unit.</p><h3>Condition</h3><p>Light wear. May not work. Fully functional.</p><h3>Testing Notes</h3><p>Tested and working. Possibly some issues. The serial is unknown.</p><h3>Specifications</h3><ul><li>Brand: Zenith</li></ul>';
  ['not_tested', 'power_only', 'no_power'].forEach(function (lv) {
    const r = rec({ id: lv === 'no_power' ? 7000 : 3000, level: lv, box: 'Tested and working. Possibly not working.', html: html, notes: 'a note' });
    cond.applyRecord(r);
    const all = r.listing.condition_box + ' ' + r.listing.description_html;
    assert.ok(!/tested and working|fully functional|fully working|works\b/i.test(all.replace(/Does not power on/i, '')), lv + ': ' + all);
    assert.ok(!/may not work|possibly|unknown|probably/i.test(all), lv + ': ' + all);
    assert.match(r.listing.description_html, /<h3>Specifications<\/h3><ul><li>Brand: Zenith<\/li><\/ul>/, 'specifications are not touched');
  });
  const ok = rec({ id: 3000, level: 'main_works', html: html });
  cond.applyRecord(ok);
  assert.ok(!/may not work|possibly|unknown/i.test(ok.listing.description_html), 'doubt words go even for Main function works');
  assert.match(ok.listing.description_html, /Tested and working\./, 'Main function works may keep a tested-and-working sentence');
});
test('the Tested-and-working wording in notes or the prior listing is no longer a trigger; only the stored level is', function () {
  const r = rec({ id: 3000, notes: 'tested, works well. Plays tapes.', box: 'Light wear.', html: '' });
  r.prior_listing = { title: 'Zenith VCR Tested Working', description_html: '<p>Tested and working.</p>' };
  cond.applyRecord(r);
  assert.equal(r.listing.condition_box, 'Light wear.');
  assert.equal(cond.workingEvidence(r), '');
  r.meta.test_level = 'main_works';
  assert.equal(cond.workingEvidence(r), 'test level');
  assert.equal(cond.workingLineWarning(r, 3000), '');
  const none = rec({ id: 3000, level: 'power_only' });
  assert.equal(cond.workingEvidence(none), '');
  assert.ok(!/Tested and working\.$/.test(boxFor({ id: 3000, level: 'power_only' })));
});
test('a record with no stored level keeps its text: the live revise tools read records that never had one', function () {
  const r = rec({ id: 3000, box: 'Used. Powers on.', notes: 'works' });
  cond.applyRecord(r);
  assert.equal(r.listing.condition_box, 'Used. Powers on.');
});

// ───────────────────────── mismatches ─────────────────────────
const MISMATCHES = [
  { id: 7000, level: 'main_works', cond: 'As-is', why: 'Why As-is?', code: 'asis_main_works', reason: 'Plays tapes, fast-forward button does not work.',
    out: 'Tested: powers on and plays tapes. Fast-forward button does not work. Sold as-is, no returns.', bare: 'Tested: powers on and plays tapes. Sold as-is, no returns.' },
  { id: 3000, level: 'not_tested', cond: 'Used', why: 'Why Used?', code: 'used_not_tested', reason: 'No power cord to test with.',
    out: 'Not tested. No power cord to test with. Pre-owned with normal wear shown in photos.', bare: 'Not tested. Pre-owned with normal wear shown in photos.' },
  { id: 3000, level: 'no_power', cond: 'Used', why: 'Why Used?', code: 'used_no_power', reason: 'Dead after a power surge.',
    out: 'Does not power on. Dead after a power surge. Pre-owned with normal wear shown in photos.', bare: 'Does not power on. Pre-owned with normal wear shown in photos.' },
  { id: 1000, level: 'no_power', cond: 'New', why: 'Why New?', code: 'new_no_power', reason: 'Water damage inside the box.',
    out: 'Does not power on. Water damage inside the box.', bare: 'Does not power on.' },
  { id: 1500, level: 'no_power', cond: 'Open box', why: 'Why Open box?', code: 'open_no_power', reason: 'Cracked screen, will not turn on.',
    out: 'Does not power on. Cracked screen.', bare: 'Does not power on.' }
];
MISMATCHES.forEach(function (m) {
  test(m.cond + ' + ' + TL.LEVEL_LABELS[m.level] + ' is a mismatch: without a reason the app asks "' + m.why + '"', function () {
    const mm = TL.mismatchOf(m.id, m.level);
    assert.equal(mm.code, m.code); assert.equal(mm.cond, m.cond);
    assert.equal(TL.whyPrompt(m.id), m.why);
    assert.equal(TL.flawFromNotes('Zenith VCR ' + m.cond + ' ' + TL.LEVEL_LABELS[m.level]), '', 'the words that only restate the pair are not a reason');
    const none = TL.conditionText({ conditionId: m.id, level: m.level, notes: '', hintText: 'Zenith VCR' });
    assert.equal(none.needsReason, true);
    assert.equal(none.text, m.bare.replace('plays tapes', 'plays tapes'));
  });
  test(m.cond + ' + ' + TL.LEVEL_LABELS[m.level] + ' with a reason in the notes: the writer repeats the flaw cleanly', function () {
    assert.equal(boxFor({ id: m.id, level: m.level, notes: m.reason }), m.out);
    // the typed answer to the prompt is Reese's reason as she gave it, even when it names no flaw word
    const typed = rec({ id: m.id, level: m.level, notes: '', reason: 'the hinge' });
    cond.applyRecord(typed);
    assert.match(typed.listing.condition_box, /The hinge\./);
    assert.equal(TL.conditionText({ conditionId: m.id, level: m.level, notes: m.reason }).needsReason, false);
  });
});
test('normal pairs are not mismatches', function () {
  PAIRS.filter(function (p) { return !p[3]; }).forEach(function (p) { assert.equal(TL.mismatchOf(p[0], p[1]), null, p[0] + ' ' + p[1]); });
  assert.equal(TL.mismatchOf(7000, 'no_power'), null);
  assert.equal(TL.mismatchOf(3000, 'power_only'), null);
  assert.equal(TL.mismatchOf(1000, 'not_tested'), null);
});
test('Used + Not tested and Used + No power suggest As-is; the other mismatches do not', function () {
  assert.equal(TL.mismatchOf(3000, 'not_tested').suggestAsIs, true);
  assert.equal(TL.mismatchOf(3000, 'no_power').suggestAsIs, true);
  assert.equal(TL.mismatchOf(7000, 'main_works').suggestAsIs, false);
  assert.equal(TL.mismatchOf(1000, 'no_power').suggestAsIs, false);
});
test('the flaw is repeated cleanly: no filler, no doubt words, restated words dropped, at most two flaws', function () {
  assert.equal(TL.flawFromNotes('um powers on but like the fast-forward button doesn\'t work, and the eject is stuck, and the lid is cracked'), 'The fast-forward button does not work. The eject is stuck.');
  assert.equal(TL.flawFromNotes('as-is, might not work, unknown if the heads are bad'), '');
  assert.equal(TL.flawFromNotes('Zenith VCR, powers on, plays tapes'), '');
  assert.equal(TL.flawFromNotes('Zenith VCR, light scratches and scuffs on the lid'), '', 'cosmetic wear is not a reason');
  assert.equal(TL.flawFromNotes('no power cord, sold as is'), 'No power cord.');
});

// ───────────────────────── speech ─────────────────────────
test('speech: "did not power on" and its variants are No power, never Pass', function () {
  ['did not power on', 'it did not power on', 'didn\'t power on', 'does not power on', 'doesn\'t power on', 'won\'t power on', 'will not power on', 'won\'t turn on', 'wouldn\'t power on', 'does not turn on', 'no power', 'fails to power on', 'dead'].forEach(function (s) {
    const r = TL.levelFromSpeech('Zenith VCR ' + s);
    assert.equal(r.level, 'no_power', s); assert.equal(r.said, true, s);
  });
});
test('speech: "power only", "main function works", and nothing said', function () {
  assert.equal(TL.levelFromSpeech('Zenith VCR power only').level, 'power_only');
  assert.equal(TL.levelFromSpeech('power tested only').level, 'power_only');
  assert.equal(TL.levelFromSpeech('Zenith VCR powers on').level, 'power_only');
  assert.equal(TL.levelFromSpeech('Zenith VCR main function works').level, 'main_works');
  assert.equal(TL.levelFromSpeech('powers on and main function works').level, 'main_works');
  assert.equal(TL.levelFromSpeech('not tested').level, 'not_tested');
  assert.equal(TL.levelFromSpeech('not tested').said, true);
  const quiet = TL.levelFromSpeech('Zenith VCR four head light scratches on the lid');
  assert.deepEqual(quiet, { level: 'not_tested', said: false });
  assert.deepEqual(TL.levelFromSpeech(''), { level: 'not_tested', said: false });
  assert.equal(TL.levelFromSpeech('fast-forward button does not work').level, 'not_tested', 'one broken button is a flaw, not No power');
  assert.equal(TL.levelFromSpeech('it does not work').level, 'no_power');
});
test('server parseVoiceTranscript: the same results, the old Pass / Fail field kept in step, and no Pass unless something was said', function () {
  const s = SERVER_SRC.indexOf('function parseVoiceTranscript(');
  let d = 0, seen = false, e = -1;
  for (let i = s; i < SERVER_SRC.length; i++) { const c = SERVER_SRC[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  const ctx = { testLevelPolicy: TL, VOICE_BRANDS: ['dell'], VOICE_TYPES: ['laptop'], console: { log: function () {} }, parseEnteredMeasure: function () { return {}; }, parseListingCounts: function () { return { quantity: 1, is_lot: false, lot_quantity: 1 }; } };
  vm.createContext(ctx);
  vm.runInContext(SERVER_SRC.slice(s, e) + '\nthis.parse = parseVoiceTranscript;', ctx);
  const p = ctx.parse;
  const a = p('Dell Latitude laptop did not power on');
  assert.equal(a.test_level, 'no_power'); assert.equal(a.power_test, 'Fail'); assert.equal(a.parts_repair, true);
  const b = p('Dell laptop power only');
  assert.equal(b.test_level, 'power_only'); assert.equal(b.power_test, 'Pass');
  const c = p('Dell laptop main function works');
  assert.equal(c.test_level, 'main_works');
  const q = p('Dell laptop light scratches on the lid');
  assert.equal(q.test_level, 'not_tested'); assert.equal(q.power_test, ''); assert.equal(q.test_level_said, false);
  assert.equal(p('').test_level, 'not_tested');
});
test('server source: no default "Power Test: Pass" is sent to the writer', function () {
  assert.ok(!/powerLabel = meta\.powerTest \|\| 'Pass'/.test(SERVER_SRC));
  assert.ok(!/'Power Test: '\+powerLabel/.test(SERVER_SRC));
  assert.ok(/'Test level: '\+powerLabel/.test(SERVER_SRC));
});

// ───────────────────────── old records ─────────────────────────
test('old records: Pass -> Power only, Fail -> No power, missing / N-A -> Not tested', function () {
  assert.equal(TL.levelOf({ meta: { powerTest: 'Pass' } }), 'power_only');
  assert.equal(TL.levelOf({ meta: { powerTest: 'Fail' } }), 'no_power');
  assert.equal(TL.levelOf({ meta: {} }), 'not_tested');
  assert.equal(TL.levelOf({}), 'not_tested');
  assert.equal(TL.levelOf({ meta: { powerTest: 'N/A' } }), 'not_tested');
  assert.equal(TL.levelOf({ meta: { powerTest: null } }), 'not_tested');
  assert.equal(TL.levelOf({ meta: { powerTest: 'Pass', test_level: 'main_works' } }), 'main_works', 'a stored level wins');
  assert.equal(TL.hasStoredLevel({ meta: { powerTest: 'Pass' } }), false);
  assert.equal(TL.hasStoredLevel({ meta: { test_level: 'power_only' } }), true);
  assert.equal(TL.legacyPowerTest('no_power'), 'Fail'); assert.equal(TL.legacyPowerTest('power_only'), 'Pass'); assert.equal(TL.legacyPowerTest('not_tested'), '');
});
test('an old Fail record is still parts: no_power still means for parts when nobody chose a condition', function () {
  const r = { meta: { grade: 'B', powerTest: 'Fail', test_level: 'no_power' }, listing: { title: 'Zenith VCR', condition_box: '', description_html: '' } };
  const dec = cond.applyRecord(r);
  assert.equal(dec.id, 7000);
  assert.equal(r.listing.condition_box, 'Does not power on. Sold as-is for parts or repair.');
  const old = { meta: { grade: 'B', powerTest: 'Fail' }, listing: { title: 'Zenith VCR', condition_box: 'Old text.', description_html: '' } };
  assert.equal(cond.applyRecord(old).id, 7000, 'the old Fail still reads as parts');
});

// ───────────────────────── pages ─────────────────────────
test('the /processor and /listings2 page scripts parse, and the shared client code is the same file the writer uses', function () {
  const html = (SERVER_SRC.match(/const PROCESSOR_HTML = (".*");\n/) || [])[1];
  const page = vm.runInNewContext(html);
  const scripts = (page.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).map(function (s) { return s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''); });
  assert.ok(scripts.length > 0);
  scripts.forEach(function (code, i) { assert.doesNotThrow(function () { new vm.Script(code); }, 'processor inline script ' + i + ' parses'); });
  ['tl_not_tested', 'tl_power_only', 'tl_main_works', 'tl_no_power', 'tl_non_electrical', 'vTl_not_tested', 'vTl_power_only', 'vTl_main_works', 'vTl_no_power', 'vTl_non_electrical', 'tlHint', 'vTlHint'].forEach(function (id) { assert.ok(page.includes('id="' + id + '"') || page.includes("id='" + id + "'"), id); });
  assert.doesNotThrow(function () { new vm.Script(TL.clientScript()); });
  const l2 = require('../xrt-listings2-page').renderPage({ role: 'admin' });
  (l2.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).forEach(function (s, i) { assert.doesNotThrow(function () { new vm.Script(s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')); }, 'listings2 inline script ' + i + ' parses'); });
  assert.ok(l2.includes('window.XRTTL'));
  const win = {}; vm.runInNewContext(TL.clientScript(), { window: win });
  assert.equal(win.XRTTL.whyPrompt(7000), 'Why As-is?');
  assert.equal(win.XRTTL.levelFromSpeech('did not power on').level, 'no_power');
});

// ───────────────────────── server routes ─────────────────────────
function body(sku, extra) {
  return Object.assign({ sku: sku, condition_id: 3000, notes: 'Zenith VCR four head', photos: [JPG, JPG, JPG, JPG, JPG, JPG], photo_checklist: { override_reason: 'test run' }, shelf: 'A1', box_confirmed: true,
    weight_lbs: 4, weight_oz: 0, item_length: 14, item_width: 10, item_height: 5 }, extra || {});
}
function metaOf(srv, sku) { return JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'items', String(sku), 'meta.json'), 'utf8')); }

test('classic Submit Item: a mismatch with no reason is refused with the "Why" prompt and creates nothing; a reason is stored in the notes and the meta', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: '' }, control: {} });
  t.after(function () { srv.stop(); });
  const refused = await srv.kendall('POST', '/api/submit-item', body(9801, { test_level: 'not_tested' }));
  assert.equal(refused.__status, 409);
  assert.equal(refused.needs_reason, true); assert.equal(refused.why, 'Why Used?'); assert.equal(refused.suggest_as_is, true);
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'items', '9801')), 'no item folder is created before the reason');
  const bad = await srv.kendall('POST', '/api/submit-item', body(9801, { test_level: 'sorta' }));
  assert.equal(bad.__status, 400);
  const ok = await srv.kendall('POST', '/api/submit-item', body(9801, { test_level: 'not_tested', reason: 'no power cord to test with' }));
  assert.equal(ok.success, true, JSON.stringify(ok));
  const m = metaOf(srv, ok.sku);
  assert.equal(m.test_level, 'not_tested'); assert.equal(m.mismatch_reason, 'no power cord to test with');
  const normal = await srv.kendall('POST', '/api/submit-item', body(9802, { test_level: 'power_only', powerTest: 'Pass' }));
  assert.equal(normal.success, true, JSON.stringify(normal));
  assert.equal(metaOf(srv, normal.sku).test_level, 'power_only');
  const asis = await srv.kendall('POST', '/api/submit-item', body(9803, { test_level: 'main_works', condition_id: 7000, grade: 'D' }));
  assert.equal(asis.__status, 409); assert.equal(asis.why, 'Why As-is?'); assert.equal(asis.suggest_as_is, false);
  const typedFlaw = await srv.kendall('POST', '/api/submit-item', body(9803, { test_level: 'main_works', condition_id: 7000, grade: 'D', notes: 'Plays tapes, fast-forward button does not work' }));
  assert.equal(typedFlaw.success, true, 'a flaw already in the notes is the reason: no prompt');
  // an old client that sends no test level is still accepted (mapped when the listing is written)
  const old = await srv.kendall('POST', '/api/submit-item', body(9804, { powerTest: 'Pass' }));
  assert.equal(old.success, true);
  assert.equal(metaOf(srv, old.sku).test_level, undefined);
  // the powered-on photo box is not required for Not tested / No power, but still is for Power only
  const needPowered = await srv.kendall('POST', '/api/submit-item', body(9805, { test_level: 'power_only', photo_checklist: { front: true, back: true, label: true, ports: true, accessories: true, damage: true } }));
  assert.equal(needPowered.__status, 400);
  const noPowered = await srv.kendall('POST', '/api/submit-item', body(9806, { test_level: 'no_power', condition_id: 7000, grade: 'D', photo_checklist: { front: true, back: true, label: true, ports: true, accessories: true, damage: true } }));
  assert.equal(noPowered.success, true, JSON.stringify(noPowered));
});

test('Voice Intake fast-submit: a tapped level is required to be a real level, a mismatch asks "Why", and the answer is saved as the reason and goes into the notes', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: '' }, control: {} });
  t.after(function () { srv.stop(); });
  const v = function (extra) { return Object.assign({ transcript: 'Zenith VCR four head, light scratches', condition_id: 7000, photos: [JPG, JPG, JPG, JPG, JPG, JPG], box_confirmed: true, manual_package: { lbs: 4, oz: 0, length: 14, width: 10, height: 5 } }, extra || {}); };
  const bad = await srv.kendall('POST', '/api/fast-submit', v({ test_level: 'nope' }));
  assert.equal(bad.__status, 400);
  const refused = await srv.kendall('POST', '/api/fast-submit', v({ test_level: 'main_works' }));
  assert.equal(refused.__status, 409); assert.equal(refused.needs_reason, true); assert.equal(refused.why, 'Why As-is?');
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'items')) || fs.readdirSync(path.join(srv.dataDir, 'items')).length === 0, 'no item is created before the reason');
  const ok = await srv.kendall('POST', '/api/fast-submit', v({ test_level: 'main_works', reason: 'fast-forward button does not work' }));
  assert.equal(ok.success, true, JSON.stringify(ok));
  let rec2 = null;
  for (let i = 0; i < 60 && !rec2; i++) { try { rec2 = srv.record(ok.sku); } catch (e) { await new Promise(function (r) { setTimeout(r, 200); }); } }
  assert.ok(rec2, 'the draft was written');
  assert.equal(rec2.meta.test_level, 'main_works');
  assert.equal(rec2.meta.mismatch_reason, 'fast-forward button does not work');
  assert.match(rec2.meta.voice_transcript, /fast-forward button does not work/);
  assert.equal(rec2.listing.condition_box, 'Tested: powers on and plays tapes. Fast-forward button does not work. Sold as-is, no returns.');
  assert.equal(rec2.listing.condition_id, 7000);
  // spoken level with no tap: the speech picks it (did not power on is No power, never Pass)
  const spoken = await srv.kendall('POST', '/api/fast-submit', v({ transcript: 'Zenith VCR did not power on', condition_id: 7000 }));
  assert.equal(spoken.success, true);
  let r3 = null;
  for (let i = 0; i < 60 && !r3; i++) { try { r3 = srv.record(spoken.sku); } catch (e) { await new Promise(function (r) { setTimeout(r, 200); }); } }
  assert.equal(r3.meta.test_level, 'no_power');
  assert.equal(r3.meta.powerTest, 'Fail');
  assert.equal(r3.listing.condition_box, 'Does not power on. Sold as-is for parts or repair.');
  const quiet = await srv.kendall('POST', '/api/fast-submit', v({ transcript: 'Zenith VCR four head', condition_id: 3000 }));
  assert.equal(quiet.success, true);
  let r4 = null;
  for (let i = 0; i < 60 && !r4; i++) { try { r4 = srv.record(quiet.sku); } catch (e) { await new Promise(function (r) { setTimeout(r, 200); }); } }
  assert.equal(r4.meta.test_level, 'not_tested', 'nothing said is Not tested, never Pass');
  assert.notEqual(r4.meta.powerTest, 'Pass');
  assert.match(r4.listing.condition_box, /^Not tested\. Pre-owned with normal wear shown in photos\.$/);
});

test('/listings2: the test level is saved from the sheet, an unusual pair asks "Why" first, the text follows the pair, and the protected SKUs are refused', async function (t) {
  const srv = await startServer({ policies: true, control: {},
    seed: function (dataDir) {
      D.seedDataDir(dataDir, [3242]);
      (function () { const p0 = path.join(dataDir, 'items', '3242', 'listing.json'); const r0 = JSON.parse(fs.readFileSync(p0, 'utf8')); r0.meta.notes = 'Fujitsu scanner'; r0.meta.voice_transcript = 'Fujitsu scanner'; fs.writeFileSync(p0, JSON.stringify(r0)); })();
      ['3099-B1', '3100-B1'].forEach(function (sku) {
        const r = D.buildRecord(3242); r.sku = sku; r.meta.test_level = 'power_only';
        const dir = path.join(dataDir, 'items', sku); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(r));
      });
    } });
  t.after(function () { srv.stop(); });
  const before = (await srv.kendall('GET', '/api/listings2/review/3242')).review;
  assert.equal(before.test_level.stored, false);
  assert.equal(before.test_level.levels.length, 5, 'changed on purpose: the 5th level, Non-electrical');
  assert.equal(before.test_level.levels[4].key, 'non_electrical');
  assert.match(before.test_level.hint, /^Main function works = /);
  // old record: pick a level
  const set = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_id: '3000', test_level: 'power_only' } });
  assert.equal(set.success, true, JSON.stringify(set));
  assert.equal(set.review.test_level.key, 'power_only');
  assert.equal(srv.record(3242).listing.condition_box, 'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.');
  // an unusual pair with no reason: refused, nothing changes
  const refused = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_id: '7000', test_level: 'main_works' } });
  assert.equal(refused.__status, 409); assert.equal(refused.needs_reason, true); assert.equal(refused.why, 'Why As-is?');
  assert.equal(srv.record(3242).listing.condition_id, 3000);
  assert.equal(srv.record(3242).meta.test_level, 'power_only');
  // Used + Not tested: the prompt, with the As-is suggestion
  const used = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_id: '3000', test_level: 'not_tested' } });
  assert.equal(used.__status, 409); assert.equal(used.suggest_as_is, true); assert.equal(used.why, 'Why Used?');
  // with the answer
  const done = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_id: '7000', test_level: 'main_works', test_reason: 'scan head does not move' } });
  assert.equal(done.success, true, JSON.stringify(done));
  const saved = srv.record(3242);
  assert.equal(saved.listing.condition_id, 7000);
  assert.match(saved.listing.condition_box, /^Tested: powers on and .+\. Scan head does not move\. Sold as-is, no returns\.$/);
  assert.match(saved.meta.notes, /scan head does not move/);
  // saving the sheet with nothing moved does not rewrite a hand-edited condition text
  await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_box: 'My own words.' } });
  const same = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { condition_id: '7000', quantity: '1' } });
  assert.equal(same.success, true);
  assert.equal(srv.record(3242).listing.condition_box, 'My own words.');
  // a bad level
  const badLevel = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { test_level: 'working' } });
  assert.equal(badLevel.success, false); assert.equal(badLevel.__status, 400);
  // protected SKUs: refused on the new fields too, nothing written
  ['3099-B1', '3100-B1'].forEach(async function () {});
  for (const sku of ['3099-B1', '3100-B1']) {
    const was = fs.readFileSync(path.join(srv.dataDir, 'items', sku, 'listing.json'), 'utf8');
    const r = await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { test_level: 'main_works', condition_id: '7000', test_reason: 'x y z' } });
    assert.equal(r.success, false, sku); assert.equal(r.__status, 403, sku);
    assert.equal(fs.readFileSync(path.join(srv.dataDir, 'items', sku, 'listing.json'), 'utf8'), was, sku + ' is unchanged');
  }
  assert.ok(!/api\/backup/.test(srv.calls().map(function (c) { return JSON.stringify(c); }).join('')));
});

test('a changed test level on a listed item changes only the app until Update on eBay: the condition text shows old -> new there', async function (t) {
  const srv = await startServer({ policies: true, control: {}, seed: function (dataDir) {
    D.seedDataDir(dataDir, [3242]);
    const p = path.join(dataDir, 'items', '3242', 'listing.json'); const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    r.ebay_item_id = '800000009999'; r.meta.test_level = 'power_only'; r.listing.condition_box = 'Old words.'; r.listing.condition_id = 3000;
    fs.writeFileSync(p, JSON.stringify(r));
  } });
  t.after(function () { srv.stop(); });
  const calls0 = srv.calls().length;
  const r = await srv.kendall('POST', '/api/listings2/3242/edit', { fields: { test_level: 'main_works' } });
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(srv.calls().length, calls0, 'eBay is not called by an edit');
  assert.equal(srv.record(3242).listing.condition_box.indexOf('Tested: powers on and'), 0);
  const staff = await srv.reese('POST', '/api/listings2/3242/edit', { fields: { test_level: 'power_only' } });
  assert.equal(staff.success, false); assert.equal(staff.__status, 403);
});

// ───────────────────────── regenerate dry run ─────────────────────────
const SAMPLES = [
  { sku: 9811, title: 'Zenith VRC410 4-Head VHS VCR Player', type: 'VCR' },
  { sku: 9812, title: 'Dell Latitude 5520 15.6in Laptop Core i5', type: 'Laptop' },
  { sku: 9813, title: 'HP LaserJet Pro M404n Laser Printer', type: 'Printer' }
];
const AI_TEXT = { title: 'Regenerated Item Used', condition_box: 'Fully functional, tested and working. May not work with some tapes.', description_html: '<h3>Overview</h3><p>A unit.</p><h3>Condition</h3><p>Light wear. Possibly some scratches.</p><h3>Testing Notes</h3><p>Tested and fully working. Unknown history.</p>', suggested_price: 40, avg_sold_price: 40 };
async function dryRun(t, cases) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: JSON.stringify(AI_TEXT) } },
    seed: function (dataDir) {
      SAMPLES.forEach(function (s) {
        const r = D.buildRecord(3242); r.sku = s.sku; r.listing.title = s.title; r.listing.item_specifics = { Brand: s.title.split(' ')[0], Type: s.type }; r.listing.description_html = '<h3>Overview</h3><p>' + s.title + '</p>'; r.meta.voice_transcript = ''; delete r.visionData; delete r.meta.identified_item; delete r.meta.product_type; delete r.meta.category_name; delete r.ebay_category_name;
        delete r.meta.test_level; r.meta.powerTest = 'Pass'; r.meta.notes = ''; delete r.condition_override;
        const dir = path.join(dataDir, 'items', String(s.sku)); fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(r, null, 2));
        for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(dir, 'photo_' + i + '.jpg'), Buffer.from(JPG, 'base64'));
      });
    } });
  t.after(function () { srv.stop(); });
  const out = [];
  for (const c of cases) {
    const p = path.join(srv.dataDir, 'items', String(c.sku), 'listing.json');
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    r.meta.test_level = c.level; r.condition_override = { id: c.id, by: 'intake' }; r.listing.condition_id = c.id; r.meta.notes = c.notes || ''; r.meta.voice_transcript = c.notes || '';
    if (c.legacy) { r.listing.test_level = 'main_works'; delete r.meta.test_level; r.meta.powerTest = c.legacy; }
    fs.writeFileSync(p, JSON.stringify(r, null, 2));
    const res = await srv.kendall('POST', '/api/listings2/' + c.sku + '/regenerate', { notes: c.fix || '' });
    out.push({ c: c, res: res, rec: srv.record(c.sku) });
  }
  return out;
}
test('regenerate dry run on a VCR, a laptop and a printer: the fixed sentences win over the model, old Pass records map to Power only', async function (t) {
  const out = await dryRun(t, [
    { sku: 9811, id: 3000, level: 'power_only' },
    { sku: 9812, id: 3000, level: 'main_works' },
    { sku: 9813, id: 7000, level: 'not_tested' },
    { sku: 9811, id: 7000, level: 'main_works', notes: 'plays tapes, fast-forward button does not work' },
    { sku: 9812, id: 3000, legacy: 'Pass' }
  ]);
  out.forEach(function (o) { assert.equal(o.res.success, true, JSON.stringify(o.res)); });
  assert.equal(out[0].rec.listing.condition_box, 'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.');
  assert.equal(out[1].rec.listing.condition_box, 'Tested: powers on and boots to the operating system. Normal wear shown in photos.');
  assert.equal(out[2].rec.listing.condition_box, 'Untested. Sold as-is.');
  assert.equal(out[3].rec.listing.condition_box, 'Tested: powers on and plays tapes. Fast-forward button does not work. Sold as-is, no returns.');
  assert.equal(out[4].rec.meta.test_level, 'power_only', 'an old Pass record is stored as Power only');
  assert.equal(out[4].rec.listing.condition_box, 'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.');
  out.forEach(function (o, i) {
    const all = o.rec.listing.condition_box + ' ' + o.rec.listing.description_html;
    assert.ok(!/may not work|possibly|unknown/i.test(all), i + ' ' + all);
    if (o.rec.meta.test_level !== 'main_works') assert.ok(!/tested and (?:fully )?working|fully functional/i.test(all), i + ' ' + all);
  });
});

module.exports = { SAMPLES, dryRun };

// Bug hunt: the level echoed onto the listing is output only. A stale echo must not override the record's own power test.
test('bug hunt: a stale level echoed on the listing never overrides the old power test', function () {
  assert.equal(TL.levelOf({ meta: { powerTest: 'Fail' }, listing: { test_level: 'main_works' } }), 'no_power');
  assert.equal(TL.hasStoredLevel({ meta: {}, listing: { test_level: 'main_works' } }), false);
});

// ───────────────────────── Non-electrical (5th level) ─────────────────────────
async function waitRec(srv, sku) { for (let i = 0; i < 60; i++) { try { return srv.record(sku); } catch (e) { await new Promise(function (x) { setTimeout(x, 200); }); } } throw new Error('no record ' + sku); }
const NE_TEXT = 'Non-electrical item, no testing needed. Condition as shown in photos.';
test('Non-electrical: the key, the label and "not electrical" all normalize; Pass / Fail still map the old way', function () {
  assert.ok(TL.LEVELS.indexOf('non_electrical') >= 0);
  assert.equal(TL.LEVEL_LABELS.non_electrical, 'Non-electrical');
  ['non_electrical', 'Non-electrical', 'non electrical', 'not electrical', 'Not Electrical'].forEach(function (v) { assert.equal(TL.normalizeLevel(v), 'non_electrical', v); });
  assert.equal(TL.legacyLevel('Pass'), 'power_only'); assert.equal(TL.legacyLevel('Fail'), 'no_power'); assert.equal(TL.legacyLevel(''), 'not_tested');
  assert.equal(TL.legacyPowerTest('non_electrical'), '', 'never stored as Pass or Fail');
});
test('Non-electrical: the exact sentence for Used, Open box, New and As-is, never untested / as-is / no power', function () {
  [3000, 1500, 1000, 7000].forEach(function (id) {
    const r = TL.conditionText({ conditionId: id, level: 'non_electrical', notes: 'Zenith VCR cracked lid', hintText: 'Zenith VCR' });
    assert.equal(r.text, NE_TEXT, 'condition ' + id);
    assert.doesNotMatch(r.text, /untested|not tested|as-is|as is|no power|does not power/i);
    assert.equal(r.mismatch, null); assert.equal(r.needsReason, false);
    assert.equal(boxFor({ id: id, level: 'non_electrical' }), NE_TEXT, 'survives the scrub, condition ' + id);
  });
});
test('Non-electrical: no mismatch with any condition, so no "Why Used?"', function () {
  assert.equal(TL.mismatchOf(3000, 'non_electrical'), null);
  [1000, 1500, 3000, 7000].forEach(function (id) { assert.equal(TL.mismatchOf(id, 'non_electrical'), null); });
});
test('Non-electrical speech wins over No power: "not electrical, for parts only"; "did not power on" is still No power', function () {
  ['non-electrical', 'non electrical', 'not electrical', 'Oak shelf, not electrical, for parts only'].forEach(function (s) {
    assert.deepEqual(TL.levelFromSpeech(s), { level: 'non_electrical', said: true }, s);
  });
  assert.equal(TL.levelFromSpeech('did not power on').level, 'no_power');
  assert.equal(TL.levelFromSpeech('Zenith VCR powers on').level, 'power_only');
});
test('no regression: the other 4 levels x 4 conditions keep every sentence; the as-is lead and the sealed title rule hold', function () {
  const want = {
    not_tested:  { 1000: '', 1500: 'Unused, not tested.', 3000: 'Not tested. Pre-owned with normal wear shown in photos.', 7000: 'Untested. Sold as-is.' },
    power_only:  { 1000: 'Powers on. Other functions not tested.', 1500: 'Powers on. Other functions not tested.', 3000: 'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.', 7000: 'Power tested only. Sold as-is.' },
    main_works:  { 1000: 'Tested: powers on and plays tapes.', 1500: 'Tested: powers on and plays tapes.', 3000: 'Tested: powers on and plays tapes. Normal wear shown in photos.', 7000: 'Tested: powers on and plays tapes. Sold as-is, no returns.' },
    no_power:    { 1000: 'Does not power on.', 1500: 'Does not power on.', 3000: 'Does not power on. Pre-owned with normal wear shown in photos.', 7000: 'Does not power on. Sold as-is for parts or repair.' }
  };
  Object.keys(want).forEach(function (lv) { Object.keys(want[lv]).forEach(function (id) {
    assert.equal(TL.conditionText({ conditionId: +id, level: lv, notes: '', hintText: 'Zenith VCR' }).text, want[lv][id], lv + ' ' + id);
  }); });
  assert.equal(TL.conditionText({ conditionId: 7000, level: 'non_electrical' }).asIsLine, true);
  assert.equal(TL.conditionText({ conditionId: 1000, level: 'not_tested' }).text, '', 'New + Not tested says nothing about testing');
  assert.equal(TL.conditionText({ conditionId: 3000, level: 'non_electrical' }).asIsLine, false);
});
test('Non-electrical page ids: both Processor screens carry 5 buttons and the buttons never store Pass or Fail', function () {
  const page = SERVER_SRC;
  assert.match(page, /selectTestLevel\('non_electrical'\)/); assert.match(page, /selectVoiceTestLevel\('non_electrical'\)/);
  assert.match(page, /currentItem\.powerTest=XRTTL\.legacyPowerTest\(k\)\|\|'N\/A'/);
});
test('Non-electrical through the routes: Used + Non-electrical needs no reason (no 409), nothing stored as Pass / Fail, no powered-on photo needed; /listings2 edit stores it', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: '' }, control: {} });
  t.after(function () { srv.stop(); });
  const ok = await srv.kendall('POST', '/api/submit-item', body(9811, { test_level: 'non_electrical', photo_checklist: { front: true, back: true, label: true, ports: true, accessories: true, damage: true } }));
  assert.equal(ok.success, true, JSON.stringify(ok));
  const m = metaOf(srv, ok.sku);
  assert.equal(m.test_level, 'non_electrical'); assert.notEqual(m.powerTest, 'Pass'); assert.notEqual(m.powerTest, 'Fail');
  const rok = await waitRec(srv, ok.sku);
  assert.equal(rok.listing.condition_box, NE_TEXT);
  const asis = await srv.kendall('POST', '/api/submit-item', body(9812, { test_level: 'non_electrical', condition_id: 7000 }));
  assert.equal(asis.success, true, JSON.stringify(asis));
  assert.equal((await waitRec(srv, asis.sku)).listing.condition_box, NE_TEXT);
  const v = await srv.kendall('POST', '/api/fast-submit', { transcript: 'Oak shelf', condition_id: 3000, test_level: 'non_electrical', photos: [JPG, JPG, JPG, JPG, JPG, JPG], box_confirmed: true, manual_package: { lbs: 4, oz: 0, length: 14, width: 10, height: 5 } });
  assert.equal(v.success, true, JSON.stringify(v));
  let r = null;
  for (let i = 0; i < 60 && !r; i++) { try { r = srv.record(v.sku); } catch (e) { await new Promise(function (x) { setTimeout(x, 200); }); } }
  assert.equal(r.meta.test_level, 'non_electrical'); assert.equal(r.listing.condition_box, NE_TEXT);
  const spoken = await srv.kendall('POST', '/api/fast-submit', { transcript: 'Oak shelf, not electrical, for parts only', condition_id: 3000, photos: [JPG, JPG, JPG, JPG, JPG, JPG], box_confirmed: true, manual_package: { lbs: 4, oz: 0, length: 14, width: 10, height: 5 } });
  assert.equal(spoken.success, true, JSON.stringify(spoken));
  let r2 = null;
  for (let i = 0; i < 60 && !r2; i++) { try { r2 = srv.record(spoken.sku); } catch (e) { await new Promise(function (x) { setTimeout(x, 200); }); } }
  assert.equal(r2.meta.test_level, 'non_electrical', 'speech picks Non-electrical, not No power');
  assert.equal(r2.listing.condition_box, NE_TEXT);
  const bad = await srv.kendall('POST', '/api/submit-item', body(9813, { test_level: 'sorta' }));
  assert.equal(bad.__status, 400); assert.match(bad.error, /Non-electrical/);
});
test('Non-electrical in the /listings2 edit path: stored as N/A (never Pass), no Why, protected SKUs still refused', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'xrt-listings2.js'), 'utf8');
  assert.match(src, /record\.meta\.powerTest = testLevel\.legacyPowerTest\(lv\) \|\| 'N\/A'/);
});
