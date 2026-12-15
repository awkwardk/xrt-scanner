'use strict';
// Round 5b: drafts made through the regular Submit Item button (/api/submit-item -> queue -> processItem) get the same automatic
// category + eBay specifics check and condition words as /api/fast-submit. Real server.js, fake eBay and a fake OpenRouter.
// Run: node --test test/listings2-round5b-e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const ASPECTS = [
  { name: 'Brand', required: true, values: [] },
  { name: 'Model', required: true, values: [] },
  { name: 'Lot Size', recommended: true, values: [] }
];
const CATS = { '36326': 'RFID Readers & Writers', '46701': 'Other Retail & Services' };
const SUGG = { 'rfid': [{ id: 46701, name: 'Other Retail & Services', ancestors: ['Business'] }, { id: 36326, name: 'RFID Readers & Writers', ancestors: ['Business'] }] };
// one answer that satisfies both the identification step and the listing step
const AI = JSON.stringify({
  item_name: 'Alien ALR-9800 RFID Reader', brand: 'Alien', model: 'ALR-9800', product_type: 'RFID Reader', category: 'RFID Reader',
  title: 'Alien ALR-9800 RFID Reader Sealed Factory Sealed',
  description_html: '<h3>Overview</h3><p>Alien ALR-9800 RFID reader.</p><p>This item is in used condition and sealed.</p><h3>Testing Notes</h3><p>Tested.</p>',
  condition_box: 'Used condition.', item_specifics: { Brand: 'Alien', Model: 'ALR-9800', 'Country/Region of Manufacture': 'Japan' },
  suggested_price: 120, avg_sold_price: 140, price_low: 90, price_high: 180, grade: 'B', claude_grade: 'B', available_quantity: 1, is_lot: false, lot_quantity: 1
});
const control = function () { return { aspects: ASPECTS, categories: CATS, category_suggestions: SUGG, openrouter: { status: 200, content: AI } }; };
const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');

async function submit(srv, sku, extra) {
  const body = Object.assign({
    sku: sku, grade: 'B', powerTest: 'Pass', notes: 'RFID reader, works', shelf: 'A1', weight_lbs: 3, weight_oz: 0, item_length: 10, item_width: 8, item_height: 4,
    box_confirmed: true, box_length: 12, box_width: 10, box_height: 8, photos: [jpg, jpg, jpg, jpg, jpg, jpg],   // 5 listing photos + the scale shot timestamp: new Date().toISOString(),
    photo_checklist: { override_reason: 'test run' }
  }, extra || {});
  return srv.kendall('POST', '/api/submit-item', body);
}
async function waitFor(srv, sku, pred, ms) {
  const until = Date.now() + (ms || 40000);
  while (Date.now() < until) {
    try { const r = srv.record(sku); if (pred(r)) return r; } catch (e) { /* not written yet */ }
    await new Promise(function (r) { setTimeout(r, 250); });
  }
  throw new Error('timed out waiting for SKU ' + sku + ': ' + (function () { try { return JSON.stringify(Object.keys(srv.record(sku))); } catch (e) { return 'no listing.json'; } })() + '\n' + srv.log().slice(-1500));
}

test('Submit Item draft (condition 7000): processItem writes it, the automatic check runs (category + specifics_checked), the title keeps For Parts, and no "used condition"', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: control(), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await submit(srv, 9601, { grade: 'D', powerTest: 'Fail', condition_id: 7000 });
  assert.equal(r.success, true, JSON.stringify(r));
  const rec = await waitFor(srv, 9601, function (x) { return x.listing && x.l2 && x.l2.aspects; });
  assert.ok(rec.l2.aspects.fetched_at, 'the specifics were read from eBay without anyone tapping Check');
  assert.equal(String(rec.ebay_category_id || rec.listing.category_id), '36326', 'best-fit category, not the top hit');
  assert.match(rec.listing.title, /For Parts/);
  assert.ok(rec.listing.title.length <= 80);
  assert.ok(!/used condition/i.test(rec.listing.description_html + ' ' + rec.listing.condition_box));
  const review = (await srv.kendall('GET', '/api/listings2/review/9601')).review;
  assert.equal(review.specifics_checked, true);
  assert.equal(review.category.id, '36326');
  assert.equal(srv.record(9601).listing.item_specifics['Country/Region of Manufacture'], undefined, 'a guessed country is not kept');
  // the post-generation spec pipeline starts only AFTER the check (it would overwrite item_specifics with what it read earlier)
  const until = Date.now() + 15000; let log = srv.log();
  const usings = function (l) { return (l.match(/\[PIPELINE\] SKU 9601 using/g) || []).length; };
  while (usings(log) < 2 && Date.now() < until) { await new Promise(function (r) { setTimeout(r, 250); }); log = srv.log(); }
  assert.ok(log.indexOf('SKU 9601 draft checked with eBay') >= 0 && log.indexOf('SKU 9601 draft checked with eBay') < log.lastIndexOf('[PIPELINE] SKU 9601 using'), 'check first, then the pipeline\n' + log.split('\n').filter(function (l) { return /PIPELINE|draft checked|QUEUE|AUDIT/.test(l); }).join('\n'));
  await new Promise(function (r) { setTimeout(r, 1500); });
  assert.ok(srv.record(9601).l2.aspects.fetched_at, 'the checked aspect list survived the pipeline');
});

test('Submit Item draft (condition 1500): New Open Box in the title, no "sealed" in the title or text', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: control(), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await submit(srv, 9602, { grade: 'A', condition_id: 1500 });
  assert.equal(r.success, true, JSON.stringify(r));
  const rec = await waitFor(srv, 9602, function (x) { return x.listing && x.l2 && x.l2.aspects; });
  assert.match(rec.listing.title, /New Open Box$/);
  assert.ok(!/sealed/i.test(rec.listing.title + ' ' + rec.listing.description_html + ' ' + rec.listing.condition_box), 'nothing says sealed');
  assert.ok(rec.listing.title.length <= 80);
  assert.equal(rec.l2.aspects.category_id, String(rec.ebay_category_id || rec.listing.category_id));
});

test('Submit Item draft for a protected SKU (3099, which l2Protected also matches): no automatic check, no category, no rewording', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: control(), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await submit(srv, 3099, { grade: 'D', powerTest: 'Fail', condition_id: 7000 });
  assert.equal(r.success, true, JSON.stringify(r));
  const rec = await waitFor(srv, 3099, function (x) { return x.listing && x.listing.title; });
  await new Promise(function (res) { setTimeout(res, 1500); });
  const after = srv.record(3099);
  assert.ok(!(after.l2 && after.l2.aspects), 'the automatic specifics check skipped the protected SKU');
  assert.ok(!(after.l2 && after.l2.category), 'and set no category on it');
  assert.ok(!/For Parts$/.test(after.listing.title) || /For Parts or Repair/.test(after.listing.title), 'the title was not reworded to add For Parts (only the generator\'s own wording)');
  assert.match(srv.log(), /draft checked with eBay: \{"skipped":"protected"\}/);
});

test('wiring: processItem rewords the title, drops an unverified country, runs the automatic check, and schedules the audit only after it (same as /api/fast-submit)', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const body = src.slice(src.indexOf('function processItem(item, callback) {'), src.indexOf('function processQueue') > 0 ? src.length : src.length);
  const i = src.indexOf('function processItem(item, callback) {');
  const seg = src.slice(i, i + 40000);
  assert.match(seg, /applyConditionWords\(result\);/);
  assert.match(seg, /dropUnverifiedCountry\(result\)/);
  assert.match(seg, /if\(draftWritten\) autoCheckNewDraft\(sku, function\(\)\{ checkDone = true; scheduleListingAudit\(sku\);/);
  assert.ok(seg.indexOf('applyConditionWords(result);') < seg.indexOf('autoCheckNewDraft(sku'), 'words first, then the check');
  assert.match(src, /function applyConditionWords\(record\)\{\s*try \{\s*if\(!record \|\| !record\.listing\) return;\s*if\(l2Protected\(/);
});

test('trace /api/submit-item: refusals (no checklist, no grade, too few photos) write nothing and start no check; an eBay outage still saves the draft with specifics_checked false', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: Object.assign(control(), { category_suggestions: {} }), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  // refusals
  const noList = await submit(srv, 9611, { photo_checklist: {} });
  assert.equal(noList.__status, 400); assert.match(noList.error, /checklist/i);
  const noGrade = await submit(srv, 9612, { grade: '', condition_id: undefined });
  assert.equal(noGrade.__status, 400); assert.match(noGrade.error, /grade/i);
  const fewPhotos = await submit(srv, 9613, { photos: [jpg, jpg] });
  assert.equal(fewPhotos.__status, 400); assert.match(fewPhotos.error, /5 photos/);
  [9611, 9612, 9613].forEach(function (s) { assert.ok(!fs.existsSync(path.join(srv.dataDir, 'items', String(s))) || !fs.existsSync(path.join(srv.dataDir, 'items', String(s), 'listing.json')), 'nothing written for ' + s); });
  // eBay has no category suggestion at all (empty result): the draft is still saved, the check says so, nothing is invented
  const ok = await submit(srv, 9614, { grade: 'B', condition_id: 3000 });
  assert.equal(ok.success, true, JSON.stringify(ok));
  const rec = await waitFor(srv, 9614, function (x) { return x.listing && x.listing.title; });
  await new Promise(function (r) { setTimeout(r, 1200); });
  const after = srv.record(9614);
  assert.equal(after.listing.title, rec.listing.title);
  const review = (await srv.kendall('GET', '/api/listings2/review/9614')).review;
  assert.equal(review.specifics_checked, false, 'no category, so nothing could be checked');
  assert.match(srv.log(), /draft checked with eBay: \{"category":null,"checked":false/);
  // the old button still works afterwards: Check with eBay fails politely (409), it does not crash
  const chk = await srv.kendall('POST', '/api/listings2/9614/specifics', {});
  assert.ok([409, 502].includes(chk.__status), 'polite refusal: ' + chk.__status);
  assert.equal(srv.callsNamed('AddItem').length, 0);
});

test('trace /api/submit-item: an AI failure (OpenRouter HTTP 500) still saves the fallback draft; the automatic check then fails politely (no category, nothing invented, nothing sent)', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: Object.assign(control(), { openrouter: { status: 500, message: 'upstream down' } }), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await submit(srv, 9615, { grade: 'B', condition_id: 3000 });
  assert.equal(r.success, true);
  const rec = await waitFor(srv, 9615, function (x) { return x.listing && x.listing.title; });
  assert.ok(rec.listing.title, 'the fallback draft exists');
  await new Promise(function (res) { setTimeout(res, 1500); });
  const after = srv.record(9615);
  assert.ok(!(after.l2 && after.l2.aspects), 'no specifics were invented');
  assert.match(srv.log(), /SKU 9615 draft checked with eBay: \{"category":null,"checked":false/);
  const review = (await srv.kendall('GET', '/api/listings2/review/9615')).review;
  assert.equal(review.specifics_checked, false);
  assert.equal(srv.callsNamed('AddItem').length, 0);
});

test('wiring: the post-generation pipeline waits for the draft check on the Submit Item path (processQueue -> afterDraftCheck)', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /result\.afterDraftCheck\(runPipe\); else runPipe\(\);/);
  assert.match(src, /Object\.defineProperty\(result, 'afterDraftCheck'/);
});

test('/listings2 regression trace over a Submit Item draft: it shows on the page with category + specifics checked, edits and Preview work, Check with eBay refreshes, List sends the title exactly as saved, and a second List is refused', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: control(), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await submit(srv, 9621, { grade: 'B', condition_id: 3000 });
  assert.equal(r.success, true, JSON.stringify(r));
  await waitFor(srv, 9621, function (x) { return x.listing && x.l2 && x.l2.aspects; });
  // on the page
  const list = await srv.kendall('GET', '/api/listings2');
  const card = list.items.filter(function (i) { return i.sku === 9621; })[0];
  assert.ok(card, 'the Submit Item draft is on /listings2');
  assert.equal(card.category.id, '36326'); assert.equal(card.category.name, 'RFID Readers & Writers'); assert.equal(card.specifics_checked, true);
  assert.equal(card.protected, false);
  // edit (success) and a refused edit (error)
  assert.equal((await srv.kendall('POST', '/api/listings2/9621/edit', { fields: { title: 'Alien ALR-9800 RFID Reader' } })).success, true);
  assert.equal((await srv.kendall('POST', '/api/listings2/9621/edit', { fields: { price: 'abc' } })).success, false);
  assert.equal((await srv.reese('POST', '/api/listings2/9621/edit', { fields: { price: 99 } })).__status, 403);
  // changed on purpose (PR #71 round 2): this draft has no sold comps, so its price is only a guess and Kendall must set it before it can be previewed or listed
  assert.ok((await srv.kendall('GET', '/api/listings2/review/9621')).review.attention.some(function (x) { return x.code === 'price_kendall' && x.blocking; }));
  assert.equal((await srv.kendall('POST', '/api/listings2/9621/publish', {})).success, false);
  assert.equal(srv.callsNamed('AddItem').length, 0, 'nothing sent while the price is only a guess');
  assert.equal((await srv.kendall('POST', '/api/listings2/9621/edit', { fields: { price: 120 } })).success, true);
  // Condition edit re-words the title (7000 keeps For Parts), then back
  const to7000 = await srv.kendall('POST', '/api/listings2/9621/edit', { fields: { condition_id: 7000 } });
  assert.equal(to7000.success, true, JSON.stringify(to7000));
  assert.match(srv.record(9621).listing.title, /For Parts$/);
  // Preview (read only), Check with eBay refresh (read only): nothing is sent
  const pv = await srv.kendall('POST', '/api/listings2/9621/preview', {});
  assert.equal(pv.success, true); assert.equal(pv.payload.title, srv.record(9621).listing.title);
  assert.equal((await srv.kendall('POST', '/api/listings2/9621/specifics', {})).success, true);
  assert.equal(srv.callsNamed('AddItem').length, 0, 'Preview and Check send nothing');
  // List (live default ON): the title goes out exactly as saved
  const title = srv.record(9621).listing.title;
  const pub = await srv.kendall('POST', '/api/listings2/9621/publish', {});
  assert.equal(pub.success, true, JSON.stringify(pub));
  const add = srv.callsNamed('AddItem');
  assert.equal(add.length, 1);
  assert.ok(add[0].body.indexOf('<Title>' + title.replace(/&/g, '&amp;') + '</Title>') >= 0, 'the title is sent exactly as saved');
  // a second List is refused and sends nothing more
  const again = await srv.kendall('POST', '/api/listings2/9621/publish', {});
  assert.equal(again.success, false);
  assert.equal(srv.callsNamed('AddItem').length, 1);
});

async function fastSubmit(srv, extra) {
  return srv.kendall('POST', '/api/fast-submit', Object.assign({
    transcript: 'Alien ALR-9800 RFID reader, powers on, 3 pounds, 10 by 8 by 4 inches, shelf A1',
    shelf: 'A1', condition_id: 3000, photos: [jpg, jpg, jpg, jpg, jpg, jpg],
    manual_package: { lbs: 3, oz: 0, length: 12, width: 10, height: 6 }
  }, extra || {}));
}

test('/api/fast-submit regression trace (shared code untouched by the Submit Item change): refusals, a 7000 draft keeps For Parts, a 1500 draft says New Open Box without sealed, the check runs and the audit waits for it', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: control(), seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  // refusals write nothing
  assert.equal((await fastSubmit(srv, { transcript: '' })).__status, 400);
  assert.equal((await fastSubmit(srv, { condition_id: 0 })).__status, 400);
  assert.equal((await fastSubmit(srv, { photos: [jpg] })).__status, 400);
  // 7000
  const a = await fastSubmit(srv, { condition_id: 7000, transcript: 'Alien ALR-9800 RFID reader, does not power on, for parts, 3 pounds, 10 by 8 by 4 inches, shelf A1' });
  assert.equal(a.success, true, JSON.stringify(a));
  const sku7 = a.sku;
  const r7 = await waitFor(srv, sku7, function (x) { return x.listing && x.l2 && x.l2.aspects; });
  assert.match(r7.listing.title, /For Parts/);
  assert.ok(r7.listing.title.length <= 80);
  assert.ok(!/used condition/i.test(r7.listing.description_html + ' ' + r7.listing.condition_box));
  assert.equal((await srv.kendall('GET', '/api/listings2/review/' + sku7)).review.specifics_checked, true);
  // 1500
  const b = await fastSubmit(srv, { condition_id: 1500, transcript: 'Alien ALR-9800 RFID reader, factory sealed box opened, 3 pounds, 10 by 8 by 4 inches, shelf A2', shelf: 'A2' });
  assert.equal(b.success, true, JSON.stringify(b));
  const r15 = await waitFor(srv, b.sku, function (x) { return x.listing && x.l2 && x.l2.aspects; });
  assert.match(r15.listing.title, /New Open Box$/);
  assert.ok(!/sealed/i.test(r15.listing.title + ' ' + r15.listing.description_html + ' ' + r15.listing.condition_box));
  // the check ran for both; the post-generation pipeline is NOT part of this path (it never was)
  const log = srv.log();
  assert.ok(log.indexOf('SKU ' + sku7 + ' draft checked with eBay') >= 0 && log.indexOf('SKU ' + b.sku + ' draft checked with eBay') >= 0);
  assert.equal(srv.callsNamed('AddItem').length, 0);
});
