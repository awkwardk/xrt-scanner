'use strict';
// Round 5 end to end, against the REAL server.js with the fake eBay under https.request (nothing leaves the machine).
// Run: node --test test/listings2-round5-e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const ASPECTS = [
  { name: 'Brand', required: true, values: [] },
  { name: 'Model', required: true, values: [] },
  { name: 'Lot Size', recommended: true, values: [] },
  { name: 'Country/Region of Manufacture', recommended: true, values: ['Japan', 'China', 'United States'] }
];
const CATS = { '36326': 'RFID Readers & Writers', '46701': 'Other Retail & Services', '16204': 'Toner Cartridges', '16205': 'Ink Cartridges', '99999': 'Printers (parent)' };
const SUGG = {
  'rfid': [{ id: 46701, name: 'Other Retail & Services', ancestors: ['Business & Industrial'] }, { id: 36326, name: 'RFID Readers & Writers', ancestors: ['Business & Industrial', 'Retail & Services'] }],
  'toner': [{ id: 16205, name: 'Ink Cartridges', ancestors: ['Computers'] }, { id: 16204, name: 'Toner Cartridges', ancestors: ['Computers'] }]
};
const writes = function (srv) { return srv.calls().filter(function (c) { return /^(AddItem|ReviseFixedPriceItem|ReviseItem)$/.test(c.call || ''); }); };

function seedDraft(d, sku, over) {
  F.seedDataDir(d, [3185]);
  const rec = F.buildRecord(3185); rec.sku = sku; delete rec.ebay_item_id;
  rec.listing.title = 'Alien ALR-9800 RFID Reader'; rec.listing.item_specifics = { Brand: 'Alien', Model: 'ALR-9800', Type: 'RFID Reader', 'Country/Region of Manufacture': 'Japan' };
  rec.ebay_category_id = 46701; rec.ebay_category_name = 'Other Retail & Services'; rec.listing.category_id = 46701; rec.l2 = {};
  const o = over || {};
  if (o.noCategory) { rec.ebay_category_id = 0; rec.ebay_category_name = ''; rec.listing.category_id = 0; }
  if (o.toner) { rec.listing.title = 'HP 87X CF287X High Yield Black Toner Cartridge'; rec.listing.item_specifics = { Brand: 'HP', Model: 'CF287X', Type: 'Toner Cartridge', 'Country/Region of Manufacture': 'Japan' }; }
  if (o.listed) rec.ebay_item_id = '110000009501';
  fs.mkdirSync(path.join(d, 'items', String(sku)), { recursive: true });
  fs.writeFileSync(path.join(d, 'items', String(sku), 'listing.json'), JSON.stringify(rec));
}
const control = function (extra) { return Object.assign({ aspects: ASPECTS, categories: CATS, category_suggestions: SUGG }, extra || {}); };

test('item 7: a draft with no category gets the BEST-FIT category from eBay\'s suggestions (RFID reader -> 36326, not the top hit 46701) and its specifics are checked', async function (t) {
  const srv = await startServer({ policies: true, control: control(), seed: function (d) { seedDraft(d, 9501, { noCategory: true }); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/listings2/9501/specifics', {});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.review.category.id, '36326');
  assert.equal(r.review.category.name, 'RFID Readers & Writers');
  assert.equal(r.review.specifics_checked, true);
  assert.equal(srv.record(9501).ebay_category_id, 36326);
  assert.equal(writes(srv).length, 0);
});

test('item 7: a toner is not put in Ink Cartridges (HP 87X -> 16204 Toner Cartridges), and "87X" is not a lot of 87', async function (t) {
  const srv = await startServer({ policies: true, control: control(), seed: function (d) { seedDraft(d, 9502, { noCategory: true, toner: true }); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/listings2/9502/specifics', {});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.review.category.id, '16204');
  assert.equal(r.review.category.name, 'Toner Cartridges');
  assert.ok(!r.review.attention.some(function (a) { return a.code === 'lot_count'; }), 'no false lot-of reason');
  assert.equal(r.review.lot.is_lot, false);
});

test('item 7: changing the category (Kendall or Reese) is checked with eBay, saves name + ID, and re-reads the specifics automatically', async function (t) {
  const srv = await startServer({ policies: true, control: control({ non_leaf: ['99999'] }), seed: function (d) { seedDraft(d, 9503, {}); seedDraft(d, '3100-B1', {}); seedDraft(d, 9504, { listed: true }); } });
  t.after(function () { srv.stop(); });
  const before = (await srv.kendall('GET', '/api/listings2/review/9503')).review;
  assert.equal(before.category.id, '46701'); assert.equal(before.specifics_checked, false);
  const ok = await srv.kendall('POST', '/api/listings2/9503/category', { category_id: '36326' });
  assert.equal(ok.success, true, JSON.stringify(ok));
  assert.equal(ok.review.category.id, '36326'); assert.equal(ok.review.category.name, 'RFID Readers & Writers');
  assert.equal(ok.review.specifics_checked, true, 'the specifics were re-checked on the change');
  assert.equal(ok.checked, true);
  assert.ok(srv.calls().some(function (c) { return /get_item_aspects_for_category\?category_id=36326/.test(c.path); }), 'eBay was asked for the NEW category\'s specifics');
  const rec = srv.record(9503);
  assert.equal(rec.listing.category_id, 36326); assert.equal(rec.l2.aspects.category_id, '36326');
  assert.ok(rec.l2.history.some(function (h) { return h.field === 'category' && /36326/.test(h.to); }));
  // a typed number that is not a final category, or not a category at all
  assert.equal((await srv.kendall('POST', '/api/listings2/9503/category', { category_id: '12345' })).__status, 400);
  const nonLeaf = await srv.kendall('POST', '/api/listings2/9503/category', { category_id: '99999' });
  assert.equal(nonLeaf.__status, 400);
  assert.equal(srv.record(9503).listing.category_id, 36326, 'a refused category changes nothing');
  assert.equal((await srv.kendall('POST', '/api/listings2/9503/category', { category_id: '' })).__status, 400);
  // Reese may change the category of his own draft; a listed item and a protected SKU are refused
  assert.equal((await srv.reese('POST', '/api/listings2/9503/category', { category_id: '46701' })).success, true);
  const listed = await srv.kendall('POST', '/api/listings2/9504/category', { category_id: '36326' });
  assert.equal(listed.__status, 409);
  const prot = await srv.kendall('POST', '/api/listings2/3100-B1/category', { category_id: '36326' });
  assert.equal(prot.__status, 403); assert.match(prot.error, /protected/);
  assert.equal(srv.record('3100-B1').listing.category_id, 46701, 'the protected SKU is untouched');
  assert.equal(writes(srv).length, 0, 'no listing was touched on eBay');
});

test('item 8: an unverified Country/Region of Manufacture ("Japan" guessed on a toner) is never in the preview or the package', async function (t) {
  const srv = await startServer({ policies: true, control: control(), seed: function (d) { seedDraft(d, 9505, { toner: true, noCategory: false }); } });
  t.after(function () { srv.stop(); });
  await srv.kendall('POST', '/api/listings2/9505/specifics', {});
  const pv = await srv.kendall('POST', '/api/listings2/9505/preview', {});
  assert.equal(pv.success, true, JSON.stringify(pv));
  assert.equal(pv.payload.specifics['Country/Region of Manufacture'], undefined);
  assert.equal(pv.payload.specifics.Brand, 'HP');
  // typed by Kendall in the specifics editor: it goes out
  const set = await srv.kendall('POST', '/api/listings2/9505/edit', { fields: { specifics: { 'Country/Region of Manufacture': 'Japan' } } });
  assert.equal(set.success, true, JSON.stringify(set));
  const pv2 = await srv.kendall('POST', '/api/listings2/9505/preview', {});
  assert.equal(pv2.payload.specifics['Country/Region of Manufacture'], 'Japan');
});

test('item 7: autoCheckDraft runs on a new draft (category kept, specifics fetched), skips a listed item and a protected SKU, and never throws', function (t, done) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-r5-'));
  seedDraft(dir, 9601, {}); seedDraft(dir, 9602, { listed: true }); seedDraft(dir, '3099-B1', {}); seedDraft(dir, 9603, { noCategory: true });
  const asked = [];
  const ctx = { isProtected: function (s) { return /^3099|^3100/.test(String(s)); }, fetchAspects: function (id, cb) { asked.push(String(id)); cb(null, ASPECTS); }, resolveCategory: function (rec, cb) { cb(null, { id: 36326, name: 'RFID Readers & Writers' }); } };
  L.autoCheckDraft(dir, 9601, ctx, function (e, out) {
    assert.equal(out.checked, true);
    assert.equal(L.readRecord(dir, 9601).l2.aspects.category_id, '46701');
    assert.ok(!(L.readRecord(dir, 9601).l2.history || []).some(function (h) { return h.by === 'Kendall' || h.by === 'Reese'; }), 'the automatic check is not attributed to a person');
    L.autoCheckDraft(dir, 9602, ctx, function (e2, out2) {
      assert.equal(out2.skipped, 'listed');
      L.autoCheckDraft(dir, '3099-B1', ctx, function (e3, out3) {
        assert.equal(out3.skipped, 'protected');
        L.autoCheckDraft(dir, 9603, ctx, function (e4, out4) {
          assert.equal(out4.category, 36326); assert.equal(out4.checked, true);
          assert.equal(L.readRecord(dir, 9603).ebay_category_name, 'RFID Readers & Writers');
          L.autoCheckDraft(dir, 9999, ctx, function (e5, out5) { assert.equal(out5.skipped, 'no record'); L.autoCheckDraft(dir, 9601, { fetchAspects: function (id, cb) { cb(new Error('eBay down')); } }, function (e6, out6) { assert.equal(out6.checked, false); assert.match(out6.note, /eBay down/); assert.deepEqual(asked, ['46701', '36326']); done(); }); });
        });
      });
    });
  });
});

test('item 3: POST /api/listings2/hide: 409 with the count unless confirmed; only LISTED cards; a protected SKU and unlisted cards are never hidden; Reese 403', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) {
    F.seedDataDir(d, [3185]);
    seedDraft(d, 9701, { listed: true }); seedDraft(d, 9702, { listed: true }); seedDraft(d, 9703, {}); seedDraft(d, '3100-B1', { listed: true });
  } });
  t.after(function () { srv.stop(); });
  const q = await srv.kendall('POST', '/api/listings2/hide', { all_listed: true, preview: true });
  assert.equal(q.__status, 200); assert.equal(q.count, 2); assert.equal(q.header, 'This will hide 2 listed cards from this page');
  const no = await srv.kendall('POST', '/api/listings2/hide', { all_listed: true });
  assert.equal(no.__status, 409); assert.equal(no.needs_confirm, true); assert.equal(no.count, 2);
  assert.equal(srv.record(9701).hidden_from_page, undefined, 'nothing hidden without the Yes');
  assert.equal((await srv.reese('POST', '/api/listings2/hide', { all_listed: true, confirmed: true })).__status, 403);
  // an unlisted sku in the list is ignored (a Ready item can never be wiped by this), the protected SKU is left alone
  const some = await srv.kendall('POST', '/api/listings2/hide', { skus: ['9703', '3100-B1', '9701'], confirmed: true });
  assert.equal(some.success, true, JSON.stringify(some)); assert.equal(some.hidden, 1); assert.equal(some.skipped, 1);
  assert.equal(srv.record(9701).hidden_from_page, true);
  assert.equal(srv.record(9703).hidden_from_page, undefined, 'an unlisted card is never hidden here');
  assert.equal(srv.record('3100-B1').hidden_from_page, undefined, 'the protected SKU is untouched');
  assert.ok(fs.existsSync(path.join(srv.dataDir, 'items', '9701', 'listing.json')), 'the record stays on disk');
  const all = await srv.kendall('POST', '/api/listings2/hide', { all_listed: true, confirmed: true });
  assert.equal(all.hidden, 1);                                  // only 9702 was left
  const list = await srv.kendall('GET', '/api/listings2');
  assert.ok(!list.items.some(function (i) { return i.sku === 9701 || i.sku === 9702; }));
  assert.ok(list.items.some(function (i) { return i.sku === 9703; }), 'the unlisted draft is still on the page');
  assert.equal((await srv.kendall('POST', '/api/listings2/hide', { all_listed: true, confirmed: true })).count, 0);
});

test('item 2: the card review carries protected:true so Select all can skip 3099-B1 / 3100-B1', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); seedDraft(d, '3099-B1', {}); } });
  t.after(function () { srv.stop(); });
  const list = await srv.kendall('GET', '/api/listings2');
  const p = list.items.filter(function (i) { return String(i.sku) === '3099-B1'; })[0];
  assert.equal(p.protected, true);
  assert.equal(list.items.filter(function (i) { return String(i.sku) === '3185'; })[0].protected, false);
  // and the publish route still refuses it
  const pub = await srv.kendall('POST', '/api/listings2/3099-B1/publish', {});
  assert.equal(pub.success, false); assert.match(pub.error, /protected/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
});

test('item 11 (small fix): the voice route logs the real OpenRouter error and says "needs credits" on HTTP 402; other failures keep the old words', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 402, message: 'Insufficient credits' } }, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/voice/transcribe', { audio: 'AAAA', mime_type: 'audio/webm' });
  assert.equal(r.success, false);
  assert.match(r.error, /needs credits/);
  const log = await srv.log();
  assert.match(log, /\[OPENROUTER\] Error: .*Insufficient credits/);
  assert.match(log, /\[VOICE-TRANSCRIBE\] failed: OpenRouter HTTP 402: Insufficient credits \(HTTP 402\)/);
  srv.setControl({ openrouter: { status: 500, message: 'upstream down' } });
  const r2 = await srv.kendall('POST', '/api/voice/transcribe', { audio: 'AAAA', mime_type: 'audio/webm' });
  assert.equal(r2.error, 'Transcription failed — type the description instead');
  assert.match(await srv.log(), /OpenRouter HTTP 500: upstream down/);
});

test('item 7: after the automatic check a lot draft already has Lot Size in the package, with specifics_checked true (no Check with eBay tap needed)', async function (t) {
  const srv = await startServer({ policies: true, control: control(), seed: function (d) {
    seedDraft(d, 9801, {});
    const r = JSON.parse(fs.readFileSync(path.join(d, 'items', '9801', 'listing.json'), 'utf8'));
    r.listing.title = 'Lot of 3 Alien ALR-9800 RFID Readers'; r.listing.is_lot = true; r.listing.lot_quantity = 3; r.listing.quantity = 1;
    fs.writeFileSync(path.join(d, 'items', '9801', 'listing.json'), JSON.stringify(r));
  } });
  t.after(function () { srv.stop(); });
  const before = await srv.kendall('POST', '/api/listings2/9801/preview', {});
  assert.equal(before.payload.specifics['Lot Size'], undefined, 'not sent before eBay has been asked');
  // what the intake does right after writing the draft
  const out = await new Promise(function (resolve) { L.autoCheckDraft(srv.dataDir, 9801, { isProtected: function () { return false; }, fetchAspects: function (id, cb) { cb(null, ASPECTS); } }, function (e, o) { resolve(o); }); });
  assert.equal(out.checked, true);
  const rv = (await srv.kendall('GET', '/api/listings2/review/9801')).review;
  assert.equal(rv.specifics_checked, true);
  const after = await srv.kendall('POST', '/api/listings2/9801/preview', {});
  assert.equal(after.payload.specifics['Lot Size'], '3');
});

test('item 7: the listing audit is scheduled only AFTER the automatic draft check finishes (the check edits the record, and an audit of an older record is thrown away)', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /autoCheckNewDraft\(sku, function\(\)\{ scheduleListingAudit\(sku\); \}\);/);
  const vr = src.slice(src.indexOf('function writeVoiceRecord(){'), src.indexOf('function resolveCategoryThenWrite(){'));
  assert.ok(!/scheduleListingAudit\(sku\);\s*\n/.test(vr.replace(/autoCheckNewDraft\(sku, function\(\)\{ scheduleListingAudit\(sku\); \}\);/, '')), 'no direct audit call left in the draft write');
  assert.match(src, /var guard = setTimeout\(end, 20000\)/, 'and it never waits longer than 20 seconds');
});

test('item 7: autoCheckDraft calls back only after the checked record is on disk (so a following audit sees the final record)', function (t, done) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-r5b-'));
  seedDraft(dir, 9901, {});
  L.autoCheckDraft(dir, 9901, { isProtected: function () { return false; }, fetchAspects: function (id, cb) { setTimeout(function () { cb(null, ASPECTS); }, 30); } }, function (e, out) {
    const onDisk = L.readRecord(dir, 9901);
    assert.equal(out.checked, true);
    assert.ok(onDisk.l2.aspects && onDisk.l2.aspects.fetched_at, 'the aspect list was already saved when the callback ran');
    done();
  });
});

test('review fix: Check with eBay on a protected SKU is refused (it must not set a category or save aspects on 3099-B1)', async function (t) {
  const srv = await startServer({ policies: true, control: control(), seed: function (d) { seedDraft(d, '3099-B1', { noCategory: true }); } });
  t.after(function () { srv.stop(); });
  const before = JSON.stringify(srv.record('3099-B1'));
  const r = await srv.kendall('POST', '/api/listings2/3099-B1/specifics', {});
  assert.equal(r.__status, 403); assert.match(r.error, /protected/);
  assert.equal(JSON.stringify(srv.record('3099-B1')), before);
});
