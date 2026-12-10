'use strict';
// Round 4 logic tests: specifics editor, Lot Size, photos, live-listing safety, list normalizing, live issues.
// Run: node --test test/listings2-round4.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');

const ALL = F.SKUS.map(function (s) { return F.buildRecord(s); });
const review = function (rec, extra) { return L.reviewRecord(rec, Object.assign({ siblings: ALL, settings: {} }, extra || {})); };
const withAspects = function (rec, items) { rec.l2 = rec.l2 || {}; rec.l2.aspects = { fetched_at: '2026-12-10T00:00:00Z', category_id: '1', items: items }; return rec; };
const listed = function (rec) { rec.ebay_item_id = '110000001001'; return rec; };
const tmp = function () { return fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-r4-')); };

// ───────── 5. list items: the doubled period ─────────
test('normalizeListItem: trailing . .. ". " ! , ; : are removed, text inside is not touched', function () {
  const n = L.normalizeListItem;
  assert.equal(n('9 Sangoma S500 IP desk phones.'), '9 Sangoma S500 IP desk phones');
  assert.equal(n('Power cord..'), 'Power cord');
  assert.equal(n('Power cord. '), 'Power cord');
  assert.equal(n('Handsets!'), 'Handsets');
  assert.equal(n('Handsets;'), 'Handsets');
  assert.equal(n('Handsets,'), 'Handsets');
  assert.equal(n('Handsets .'), 'Handsets');
  assert.equal(n('3.5 mm cable'), '3.5 mm cable');
  assert.equal(n('3.5 mm cable.'), '3.5 mm cable');
  assert.equal(n('AC adapter w/ cord'), 'AC adapter w/ cord');
  assert.equal(n('Dell 7.4 V 3.5 A adapter'), 'Dell 7.4 V 3.5 A adapter');
  assert.equal(n('  - 2 keys,,  '), '2 keys');
  assert.equal(n('Cables... and more.'), 'Cables. and more');
  assert.equal(n('<b>Remote</b>.'), 'Remote');
  assert.equal(n('...'), '');
  assert.equal(n(null), '');
  assert.deepEqual(L.normalizeList(['A.', 'a', '', 'B.,']), ['A', 'B']);
});
test('SKU 3190: the saved "<li>...phones.</li>" no longer prints "phones., 9 Handsets"', function () {
  const rec = F.buildRecord(3190);
  const raw = rec.listing.description_html;
  assert.match(raw, /phones\.<\/li>/, 'the description itself keeps its period');
  const rv = review(rec);
  assert.ok(rv.included.length >= 1);
  rv.included.forEach(function (x) { assert.ok(!/[.,;:!]$/.test(x), '"' + x + '"'); });
  assert.ok(!/\.\s*[;,]\s|\.,/.test(rv.included.join('; ')), rv.included.join('; '));
  assert.equal(rec.listing.description_html, raw, 'reading never rewrites the description');
});
test('editing Included normalizes what is saved, and proposes (never silently applies) a new What\'s Included section', function () {
  const rec = F.buildRecord(3183);
  const descBefore = rec.listing.description_html;
  assert.ok(L.applyEdit(rec, 'included', 'Five (5) Dell WD19TB docking stations.\nFive (5) attached Thunderbolt cables..\nOne 130 W adapter!', 'admin').ok);
  assert.deepEqual(rec.l2.included, ['Five (5) Dell WD19TB docking stations', 'Five (5) attached Thunderbolt cables', 'One 130 W adapter']);
  assert.equal(rec.listing.description_html, descBefore, 'the description is untouched until the change is accepted');
  assert.ok(rec.l2.pending_change && rec.l2.pending_change.field === 'description_html');
  const rv = review(rec);
  const r = rv.attention.filter(function (a) { return a.code === 'pending_change'; })[0];
  assert.ok(r && r.blocking && r.button.kind === 'pending_change');
  assert.match(r.text, /A rule wants to change the description_html/);
  // keep the closing line once, then accept
  assert.ok(L.applyAction(rec, 'add_closing_line', {}, 'admin', {}).ok);
  const withClosing = rec.listing.description_html;
  L.proposeChange(rec, 'description_html', L.descriptionWithIncluded(withClosing, rec.l2.included));
  assert.ok(L.applyAction(rec, 'use_change', {}, 'admin', {}).ok);
  const payload = L.buildPayload(rec, { settings: {} });
  assert.match(payload.description_html, /<li>One 130 W adapter<\/li>/);
  assert.match(payload.description_html, /<li>Five \(5\) attached Thunderbolt cables<\/li>/);
  assert.equal(payload.description_html.split(L.CLOSING_LINE).length - 1, 1, 'the closing line is there once');
  assert.ok(!rec.l2.pending_change);
});
test('"Keep mine" leaves the description exactly as it was, and an unchanged list proposes nothing', function () {
  const rec = F.buildRecord(3183);
  const d0 = rec.listing.description_html;
  L.applyEdit(rec, 'included', ['Five (5) Dell WD19TB docking stations', 'Five (5) attached Thunderbolt cables'], 'admin');
  assert.ok(!rec.l2.pending_change, 'same list, nothing to propose');
  L.applyEdit(rec, 'included', ['Just one thing'], 'admin');
  assert.ok(rec.l2.pending_change);
  assert.ok(L.applyAction(rec, 'keep_mine', {}, 'admin', {}).ok);
  assert.equal(rec.listing.description_html, d0);
  assert.ok(!rec.l2.pending_change);
});
test('the intake and writer join sites leave no period before the separator', function () {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // the same normalizer is used where intake joins what is included
  assert.match(server, /function joinIncludes\(list\)/);
  assert.match(server, /listings2\.normalizeListItem\(x\)/);
  assert.match(server, /with no period or comma at the end of a line/, 'the writer is told not to end a line with a period');
  // behavior: the intake line for a list with periods has none before the comma
  const code = server.slice(server.indexOf('function joinIncludes(list)'), server.indexOf('function buildAddItemXml(record, opts)'));
  const listings2 = L; const out = {}; eval(code + '\nout.fn = joinIncludes;');
  assert.equal(out.fn(['9 phones.', '9 Handsets', 'Cords..', '3.5 mm cable.']), '9 phones, 9 Handsets, Cords, 3.5 mm cable');
});

// ───────── 1. specifics editor (server side) ─────────
const ASPECTS = [
  { name: 'Brand', required: true, values: [] },
  { name: 'Type', required: true, values: ['Docking Station', 'Hub'], selectionOnly: true },
  { name: 'Color', recommended: true, values: ['Black', 'White'] },
  { name: 'Processor', required: true, values: [] },
  { name: 'Lot Size', recommended: true, values: [] }
];
test('specifics rows: required first, then recommended, then the rest, each with its tags and allowed values', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  rec.listing.item_specifics = { Ports: 'USB-C, HDMI', Brand: 'Dell', Color: 'Black', Type: 'Docking Station' };
  const rows = L.specificsRows(rec);
  assert.deepEqual(rows.slice(0, 3).map(function (r) { return r.name; }), ['Brand', 'Type', 'Processor'], 'required first');
  assert.ok(rows.findIndex(function (r) { return r.name === 'Color'; }) < rows.findIndex(function (r) { return r.name === 'Ports'; }), 'recommended before the rest');
  const type = rows.filter(function (r) { return r.name === 'Type'; })[0];
  assert.ok(type.tags.includes('Required'));
  assert.equal(type.selection_only, true);
  assert.deepEqual(type.allowed_values, ['Docking Station', 'Hub']);
  const proc = rows.filter(function (r) { return r.name === 'Processor'; })[0];
  assert.equal(proc.value, '');
  assert.ok(proc.tags.includes('Required'), 'a missing required name shows as an empty Required row');
  assert.match(review(rec).attention.filter(function (a) { return a.code === 'spec_missing'; })[0].text, /^Couldn't find: Processor/);
  const ports = rows.filter(function (r) { return r.name === 'Ports'; })[0];
  assert.deepEqual(ports.tags, []);
  assert.equal(ports.known, false);
});
test('specifics rows work before any check with eBay (free-form rows)', function () {
  const rec = F.buildRecord(3183);
  const rows = L.specificsRows(rec);
  assert.ok(rows.length >= 5);
  assert.ok(rows.every(function (r) { return !r.required && !r.recommended && r.allowed_values.length === 0; }));
});
test('specifics edit: save, tag as set by you and confirmed, remove, and who set it', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  assert.ok(L.applyEdit(rec, 'specifics', { Processor: 'Not needed here', Color: 'White', Ports: '' }, 'staff').ok);
  assert.equal(rec.listing.item_specifics.Color, 'White');
  assert.equal(rec.listing.item_specifics.Ports, undefined, 'an empty value removes it');
  assert.deepEqual([rec.l2.specific_sources.Color.from, rec.l2.specific_sources.Color.confirmed], ['Reese', true]);
  assert.ok(L.applyEdit(rec, 'specifics', { Color: 'Black' }, 'admin').ok);
  assert.equal(rec.l2.specific_sources.Color.from, 'Kendall');
  const row = L.specificsRows(rec).filter(function (r) { return r.name === 'Color'; })[0];
  assert.ok(row.tags.includes('set by you') && row.tags.includes('Recommended'));
});
test('specifics edit: placeholders are refused with a plain message; Does Not Apply only where eBay accepts it', function () {
  ['Not Specified', 'See Description', 'Unbranded', 'N/A', 'none', 'Unknown', 'TBD'].forEach(function (ph) {
    const rec = withAspects(F.buildRecord(3183), ASPECTS);
    const r = L.applyEdit(rec, 'specifics', { Brand: ph }, 'admin');
    assert.equal(r.ok, false, ph);
    assert.match(r.error, /placeholder, not a value/);
    assert.equal(rec.listing.item_specifics.Brand, 'Dell', 'nothing was saved');
  });
  const unchecked = F.buildRecord(3183);
  assert.equal(L.applyEdit(unchecked, 'specifics', { Brand: 'Does Not Apply' }, 'admin').ok, false, 'not known to be accepted before a check');
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  assert.ok(L.applyEdit(rec, 'specifics', { Brand: 'Does Not Apply' }, 'admin').ok, 'free-text aspect');
  assert.equal(rec.listing.item_specifics.Brand, 'Does Not Apply');
  const sel = withAspects(F.buildRecord(3183), ASPECTS);
  assert.equal(L.applyEdit(sel, 'specifics', { Type: 'Does Not Apply' }, 'admin').ok, false, 'selection-only without it in the list');
  const sel2 = withAspects(F.buildRecord(3183), [{ name: 'Type', required: true, values: ['Hub', 'Does Not Apply'], selectionOnly: true }]);
  assert.ok(L.applyEdit(sel2, 'specifics', { Type: 'does not apply' }, 'admin').ok, 'on the list');
  assert.equal(sel2.listing.item_specifics.Type, 'Does Not Apply');
});
test('specifics edit: selection-only values must be eBay\'s; free-text aspects offer the list but take anything', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  const bad = L.applyEdit(rec, 'specifics', { Type: 'Dock' }, 'admin');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not one of eBay's choices for Type/);
  assert.ok(L.applyEdit(rec, 'specifics', { Type: 'hub' }, 'admin').ok);
  assert.equal(rec.listing.item_specifics.Type, 'Hub', 'matched to eBay\'s spelling');
  assert.ok(L.applyEdit(rec, 'specifics', { Color: 'Space Gray' }, 'admin').ok, 'Color is not selection-only');
  assert.equal(rec.listing.item_specifics.Color, 'Space Gray');
});
test('specifics edit: 65 characters per value, unless the comma list rule applies; names too', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  const long = 'x'.repeat(66);
  const r = L.applyEdit(rec, 'specifics', { Color: long }, 'admin');
  assert.equal(r.ok, false);
  assert.match(r.error, /Color has a value of 66 characters\. eBay allows 65 per value/);
  assert.ok(L.applyEdit(rec, 'specifics', { Color: 'x'.repeat(65) }, 'admin').ok, 'exactly 65 is fine');
  const list = 'DisplayPort, Ethernet (RJ-45), HDMI, USB 3.0, USB-C, Thunderbolt 3, Audio out';
  assert.ok(list.length > 65);
  assert.ok(L.applyEdit(rec, 'specifics', { Ports: list }, 'admin').ok, 'several values, each short, split on commas');
  assert.equal(L.applyEdit(rec, 'specifics', { Ports: 'a'.repeat(40) + ', ' + 'b'.repeat(70) }, 'admin').ok, false);
  assert.equal(L.applyEdit(rec, 'specifics', { ['n'.repeat(66)]: 'x' }, 'admin').ok, false);
  assert.equal(L.applyEdit(rec, 'specifics', { '': 'x' }, 'admin').ok, false);
  assert.equal(L.applyEdit(rec, 'specifics', 'nope', 'admin').ok, false);
});
test('specifics edit is all or nothing and a name matches the existing one regardless of case', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  const before = JSON.stringify(rec.listing.item_specifics);
  const r = L.applyEdit(rec, 'specifics', { Color: 'White', Brand: 'Not Specified' }, 'admin');
  assert.equal(r.ok, false);
  assert.equal(JSON.stringify(rec.listing.item_specifics), before, 'the good value was not saved either');
  assert.ok(L.applyEdit(rec, 'specifics', { brand: 'Dell Inc' }, 'admin').ok);
  assert.equal(Object.keys(rec.listing.item_specifics).filter(function (k) { return k.toLowerCase() === 'brand'; }).length, 1);
  assert.equal(rec.listing.item_specifics.Brand, 'Dell Inc');
});
test('adding a specific eBay did not list works, and the payload carries it', function () {
  const rec = withAspects(F.buildRecord(3183), ASPECTS);
  assert.ok(L.applyEdit(rec, 'specifics', { 'Country of Origin': 'Mexico' }, 'admin').ok);
  assert.equal(L.buildPayload(rec, { settings: {} }).specifics['Country of Origin'], 'Mexico');
  assert.ok(L.applyEdit(rec, 'specifics', { 'Country of Origin': '' }, 'admin').ok);
  assert.equal(L.buildPayload(rec, { settings: {} }).specifics['Country of Origin'], undefined);
});

// ───────── 1f. Lot Size ─────────
test('Lot Size: a lot of 2 or more sends the lot size as the category\'s own Lot Size aspect (a fact on the record)', function () {
  const rec = withAspects(F.buildRecord(3189), ASPECTS);          // title "Lot of 8", lot size not set yet
  assert.equal(L.buildPayload(rec, { settings: {} }).specifics['Lot Size'], undefined, 'lot size is still 1');
  L.applyEdit(rec, 'lot_size', 8, 'admin');
  const p = L.buildPayload(rec, { settings: {} });
  assert.equal(p.specifics['Lot Size'], '8');
  assert.equal(L.lotSizeSpecific(rec).status, 'sent');
  const xml = L.payloadToAddItemXml(p, {}, {});
  assert.match(xml, /<Name>Lot Size<\/Name><Value>8<\/Value>/);
  const row = L.specificsRows(rec).filter(function (r) { return r.name === 'Lot Size'; })[0];
  assert.equal(row.value, '8');
  assert.ok(row.tags.includes('from lot size'));
  assert.equal(row.derived, true);
  // it is not counted as "couldn't find" when it is required
  const req = withAspects(F.buildRecord(3189), [{ name: 'Lot Size', required: true, values: [] }]);
  L.applyEdit(req, 'lot_size', 8, 'admin');
  assert.ok(!(review(req).specifics_missing || []).includes('Lot Size'));
});
test('Lot Size: typed wins, not sent for a single item, and the card says why when it cannot be sent', function () {
  const rec = withAspects(F.buildRecord(3189), ASPECTS);
  L.applyEdit(rec, 'lot_size', 8, 'admin');
  L.applyEdit(rec, 'specifics', { 'Lot Size': '9' }, 'admin');
  assert.equal(L.buildPayload(rec, { settings: {} }).specifics['Lot Size'], '9');
  assert.equal(L.lotSizeSpecific(rec).status, 'typed');
  const single = withAspects(F.buildRecord(3185), ASPECTS);
  assert.equal(L.lotSizeSpecific(single).status, 'not_lot');
  assert.equal(L.buildPayload(single, { settings: {} }).specifics['Lot Size'], undefined);
  const noAsp = withAspects(F.buildRecord(3189), ASPECTS.filter(function (a) { return a.name !== 'Lot Size'; }));
  L.applyEdit(noAsp, 'lot_size', 8, 'admin');
  assert.equal(L.lotSizeSpecific(noAsp).status, 'no_aspect');
  assert.match(review(noAsp).lot_size_specific.text, /This category has no Lot Size field on eBay, so the lot size of 8 is only in the title\./);
  assert.equal(L.buildPayload(noAsp, { settings: {} }).specifics['Lot Size'], undefined);
  const unchecked = F.buildRecord(3189);
  L.applyEdit(unchecked, 'lot_size', 8, 'admin');
  assert.equal(L.lotSizeSpecific(unchecked).status, 'unchecked');
  const sel = withAspects(F.buildRecord(3189), [{ name: 'Lot Size', recommended: true, values: ['2', '3', '4'], selectionOnly: true }]);
  L.applyEdit(sel, 'lot_size', 8, 'admin');
  assert.equal(L.lotSizeSpecific(sel).status, 'not_allowed');
  assert.equal(L.buildPayload(sel, { settings: {} }).specifics['Lot Size'], undefined);
});

// ───────── 2. photos ─────────
test('photo_delete removes the stem from the listing, warns under 5, and only the listed stems are accepted', function () {
  const rec = F.buildRecord(3185);
  assert.equal(rec.outputPhotos.length, 6);
  const r = L.applyEdit(rec, 'photo_delete', 'photo_4', 'admin');
  assert.ok(r.ok);
  assert.deepEqual(r.archive, ['photo_4']);
  assert.deepEqual(rec.outputPhotos, ['photo_1', 'photo_2', 'photo_3', 'photo_5', 'photo_6']);
  assert.deepEqual(r.warnings, []);
  const r2 = L.applyEdit(rec, 'photo_delete', 'photo_2', 'admin');
  assert.ok(r2.ok, 'allowed even below 5');
  assert.match(r2.warnings[0], /now has 4 photos\. It needs at least 5/);
  assert.ok(review(rec).attention.some(function (a) { return a.code === 'photos' && a.blocking; }), 'and the existing blocking reason still stops listing');
  ['photo_9', 'photo_4', '', null, '../3099-B1/photo_1', 'photo_1/../photo_3', '..', '.', 'a/b', 'photo_1.jpg/../x', 'C:\\x'].forEach(function (bad) {
    const before = JSON.stringify(rec.outputPhotos);
    const rr = L.applyEdit(rec, 'photo_delete', bad, 'admin');
    assert.equal(rr.ok, false, String(bad));
    assert.equal(JSON.stringify(rec.outputPhotos), before);
  });
  assert.equal(rec.l2.photos_removed.length, 2, 'what was removed is recorded');
});
test('photo order: still rejects an order that does not match the photos, and make-main is an order change', function () {
  const rec = F.buildRecord(3185);
  assert.equal(L.applyEdit(rec, 'photo_order', ['photo_1', 'photo_2'], 'admin').ok, false);
  assert.equal(L.applyEdit(rec, 'photo_order', ['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5', 'nope'], 'admin').ok, false);
  assert.ok(L.applyEdit(rec, 'photo_order', ['photo_4', 'photo_1', 'photo_2', 'photo_3', 'photo_5', 'photo_6'], 'admin').ok);
  assert.equal(rec.outputPhotos[0], 'photo_4');
  assert.equal(L.buildPayload(rec, { settings: {} }).photos[0], 'photo_4');
});
test('archivePhotoFile moves only that SKU\'s own file to archive/<sku>/removed-photos and refuses anything else', function () {
  const dir = tmp();
  F.seedDataDir(dir, [3185]);
  // another SKU (a protected one) with a photo that must never be touched
  fs.mkdirSync(path.join(dir, 'items', '3099-B1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'items', '3099-B1', 'photo_1.jpg'), 'protected');
  const r = L.archivePhotoFile(dir, 3185, 'photo_4');
  assert.ok(r.ok && r.moved);
  assert.ok(!fs.existsSync(path.join(dir, 'items', '3185', 'photo_4.jpg')));
  const arch = fs.readdirSync(path.join(dir, 'archive', '3185', 'removed-photos'));
  assert.equal(arch.length, 1);
  assert.match(arch[0], /^photo_4-\d+\.jpg$/);
  assert.ok(fs.existsSync(path.join(dir, 'items', '3185', 'photo_3.jpg')), 'the other photos stay');
  ['../3099-B1/photo_1', '..', 'photo_1/../../3099-B1/photo_1', 'a/b', '../../x', '/etc/passwd', 'photo_1\0'].forEach(function (bad) {
    const rr = L.archivePhotoFile(dir, 3185, bad);
    assert.equal(rr.ok, false, bad);
  });
  assert.equal(L.archivePhotoFile(dir, '../3099-B1', 'photo_1').ok, false, 'a SKU with a path in it is refused too');
  assert.equal(L.archivePhotoFile(dir, '3099-B1/..', 'photo_1').ok, false);
  assert.equal(fs.readFileSync(path.join(dir, 'items', '3099-B1', 'photo_1.jpg'), 'utf8'), 'protected');
  assert.ok(!fs.existsSync(path.join(dir, 'archive', '3099-B1')), 'nothing was archived for the protected SKU');
  assert.equal(L.archivePhotoFile(dir, 3185, 'photo_99').moved, false, 'a missing file is not an error');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────── 3. live safety: what differs from eBay ─────────
function sentCopy(rec) { rec.l2 = rec.l2 || {}; rec.l2.sent = { at: '2026-12-10T10:00:00.000Z', by: 'Kendall', payload: L.buildPayload(rec, { settings: {} }), ebay_item_id: rec.ebay_item_id }; return rec; }
const SENT = function () { return sentCopy(listed(withAspects(F.buildRecord(3183), ASPECTS))); };
const fieldsOf = function (rec) { return L.liveChanges(rec, { settings: {} }).changes.map(function (c) { return c.field; }); };
test('no baseline: nothing is claimed about eBay', function () {
  const rec = listed(F.buildRecord(3183));
  const lc = L.liveChanges(rec, { settings: {} });
  assert.equal(lc.baseline, null);
  assert.deepEqual(lc.changes, []);
  const rv = review(rec);
  assert.equal(rv.live.compared, false);
  assert.equal(rv.live.compared_text, 'Not compared with eBay yet');
  assert.equal(rv.live.differs, false);
  assert.equal(review(F.buildRecord(3183)).live, null, 'only listed items have a live part');
});
test('every edit on a listed item shows up as a field that differs from the sent copy (and nothing else does)', function () {
  const cases = [
    ['title', function (r) { L.applyEdit(r, 'title', 'Lot of 5 Dell WD19TB docks', 'admin'); }, 'title'],
    ['price', function (r) { L.applyEdit(r, 'price', 120, 'admin'); }, 'price'],
    ['accept', function (r) { L.applyEdit(r, 'accept_pct', 90, 'admin'); }, 'accept'],
    ['quantity', function (r) { L.applyEdit(r, 'quantity', 2, 'admin'); }, 'quantity'],
    ['condition', function (r) { L.applyEdit(r, 'condition_id', 1500, 'admin'); }, 'condition'],
    ['condition_text', function (r) { L.applyEdit(r, 'condition_box', 'Used. Works.', 'admin'); }, 'condition_text'],
    ['description', function (r) { L.applyEdit(r, 'description_html', r.listing.description_html + '<p>x</p>', 'admin'); }, 'description'],
    ['specifics', function (r) { L.applyEdit(r, 'specifics', { Color: 'White' }, 'admin'); }, 'specifics'],
    ['lot size -> specifics', function (r) { L.applyEdit(r, 'lot_size', 4, 'admin'); }, 'specifics'],
    ['photo order', function (r) { L.applyEdit(r, 'photo_order', ['photo_2', 'photo_1', 'photo_3', 'photo_4', 'photo_5', 'photo_6'], 'admin'); }, 'photos'],
    ['photo delete', function (r) { L.applyEdit(r, 'photo_delete', 'photo_6', 'admin'); }, 'photos'],
    ['weight', function (r) { L.applyEdit(r, 'scale_weight', { lbs: 20, oz: 0 }, 'admin'); }, 'package'],
    ['box', function (r) { L.applyEdit(r, 'box', '20x20x20', 'admin'); }, 'package']
  ];
  const clean = SENT();
  assert.deepEqual(fieldsOf(clean), [], 'right after listing nothing differs');
  cases.forEach(function (c) {
    const rec = SENT();
    c[1](rec);
    const f = fieldsOf(rec);
    assert.ok(f.includes(c[2]), c[0] + ' -> ' + f.join(','));
  });
  const w = SENT(); L.applyEdit(w, 'scale_weight', { lbs: 20, oz: 0 }, 'admin');
  assert.ok(fieldsOf(w).includes('shipping'), 'a weight that changes the band changes the policy too');
});
test('the confirmation lines name the SKU, the field and the old and new values; long text shows 80 characters and the length', function () {
  const rec = SENT();
  L.applyEdit(rec, 'price', 120, 'admin');
  L.applyEdit(rec, 'lot_size', 8, 'admin');
  L.applyEdit(rec, 'title', 'T'.repeat(100), 'admin');
  const lines = L.updateLines(rec, L.liveChanges(rec, { settings: {} }).changes);
  assert.ok(lines.includes('This will change the live eBay listing for SKU 3183: Price $99.99 -> $120.00'), lines.join('\n'));
  assert.ok(lines.some(function (l) { return l === 'This will change the live eBay listing for SKU 3183: Lot Size 5 -> 8'; }), lines.join('\n'));
  const t = lines.filter(function (l) { return /: Title /.test(l); })[0];
  assert.match(t, /Title Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables -> T{80}\.\.\. \(100 characters\)/);
});
test('the baseline is the newer of the sent copy and eBay\'s snapshot, and a snapshot compares what eBay lets us see', function () {
  const rec = SENT();
  rec.l2.ebay_snapshot = { at: '2026-12-10T12:00:00.000Z', title: 'A different live title', price: 99.99, quantity: 1, condition_id: 3000, condition_text: rec.listing.condition_box,
    description_hash: L.hashText(rec.listing.description_html), specifics: L.buildPayload(rec, { settings: {} }).specifics, photos_count: 5,
    package: { weight_lbs: 12, weight_oz: 0, packed_oz: 192, length: 12, width: 10, height: 14 }, best_offer: { enabled: true, auto_accept_price: 79.99 } };
  const lc = L.liveChanges(rec, { settings: {} });
  assert.equal(lc.baseline, 'snapshot');
  assert.deepEqual(lc.changes.map(function (c) { return c.field; }).sort(), ['photos', 'title']);
  rec.l2.ebay_snapshot.at = '2026-12-10T09:00:00.000Z';       // older than the sent copy: the sent copy wins
  assert.equal(L.liveChanges(rec, { settings: {} }).baseline, 'sent');
  assert.deepEqual(L.liveChanges(rec, { settings: {} }).changes, []);
});
test('reviseItemXml carries only the changed fields, whole specifics list, photos, and never a decline', function () {
  const rec = SENT();
  L.applyEdit(rec, 'price', 120, 'admin'); L.applyEdit(rec, 'specifics', { Color: 'White' }, 'admin');
  const p = L.buildPayload(rec, { settings: {} });
  const xml = L.reviseItemXml('110000001001', ['price', 'accept', 'specifics'], p, {});
  assert.match(xml, /<ReviseFixedPriceItemRequest/);
  assert.match(xml, /<ItemID>110000001001<\/ItemID>/);
  assert.match(xml, /<StartPrice currencyID="USD">120\.00</);
  assert.match(xml, /<BestOfferAutoAcceptPrice currencyID="USD">96\.00</);
  assert.match(xml, /<Name>Color<\/Name><Value>White<\/Value>/);
  assert.match(xml, /<Name>Brand<\/Name>/, 'the whole specifics list');
  assert.ok(!/<Title>|<Description>|<Quantity>|<ConditionID>|ShippingPackageDetails|PictureDetails|SellerProfiles/.test(xml), 'nothing that did not change');
  assert.ok(!/decline|MinimumBestOffer/i.test(xml));
  const pics = L.reviseItemXml('1', ['photos'], p, { pictureUrls: ['https://i.ebayimg.com/a.jpg', 'https://i.ebayimg.com/b.jpg'] });
  assert.match(pics, /<PictureDetails><PictureURL>https:\/\/i\.ebayimg\.com\/a\.jpg<\/PictureURL><PictureURL>https:\/\/i\.ebayimg\.com\/b\.jpg<\/PictureURL><\/PictureDetails>/);
  p.return_profile_id = p.return_profile_id || '55501';
  const pk = L.reviseItemXml('1', ['package', 'shipping'], p, { paymentPolicyId: '77701' });
  assert.match(pk, /<ShippingPackageDetails><WeightMajor unit="lbs">12<\/WeightMajor>/);
  assert.match(pk, /<ShippingProfileID>272434338015<\/ShippingProfileID>/);
  const off = L.reviseItemXml('1', ['accept'], p, { leaveOfferOff: true });
  assert.ok(!/BestOfferAutoAcceptPrice/.test(off));
});
test('snapshotFromGetItemXml reads what eBay returns, including Lot Size in the specifics', function () {
  const xml = '<GetItemResponse><Ack>Success</Ack><Item><ItemID>1</ItemID><Title>Lot of 8 mics</Title><SellingStatus><CurrentPrice currencyID="USD">55.99</CurrentPrice></SellingStatus><Quantity>1</Quantity>'
    + '<ConditionID>7000</ConditionID><ConditionDescription>As is.</ConditionDescription><Description><![CDATA[<p>x</p>]]></Description>'
    + '<ItemSpecifics><NameValueList><Name>Brand</Name><Value>Stevens</Value></NameValueList><NameValueList><Name>Lot Size</Name><Value>1</Value></NameValueList><NameValueList><Name>Ports</Name><Value>A</Value><Value>B</Value></NameValueList></ItemSpecifics>'
    + '<PictureDetails><PictureURL>u1</PictureURL><PictureURL>u2</PictureURL></PictureDetails><ShippingPackageDetails><WeightMajor unit="lbs">6</WeightMajor><WeightMinor unit="oz">0</WeightMinor><PackageLength unit="inches">15</PackageLength><PackageWidth unit="inches">12</PackageWidth><PackageDepth unit="inches">7</PackageDepth></ShippingPackageDetails>'
    + '<SellerProfiles><SellerShippingProfile><ShippingProfileID>272423749015</ShippingProfileID></SellerShippingProfile></SellerProfiles><BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails><ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">44.79</BestOfferAutoAcceptPrice></ListingDetails></Item></GetItemResponse>';
  const s = L.snapshotFromGetItemXml(xml);
  assert.equal(s.title, 'Lot of 8 mics');
  assert.equal(s.price, 55.99);
  assert.equal(s.condition_id, 7000);
  assert.equal(s.specifics['Lot Size'], '1');
  assert.equal(s.specifics.Ports, 'A, B');
  assert.equal(s.photos_count, 2);
  assert.equal(s.package.packed_oz, 96);
  assert.equal(s.shipping_policy_name, 'GA 6lbs or less');
  assert.equal(s.best_offer.auto_accept_price, 44.79);
  assert.equal(s.description_hash, L.hashText('<p>x</p>'));
});
test('3189 on eBay shows Lot Size 1; after the lot size is set to 8 the difference is exactly "Lot Size 1 -> 8"', function () {
  const rec = withAspects(listed(F.buildRecord(3189)), ASPECTS);
  rec.l2.ebay_snapshot = Object.assign(L.snapshotFromGetItemXml('<Item><Title>x</Title></Item>'), {
    at: '2026-12-10T12:00:00.000Z', title: rec.listing.title, price: rec.listing.suggested_price, quantity: 1, condition_id: 7000, condition_text: rec.listing.condition_box,
    description_hash: L.hashText(rec.listing.description_html), specifics: Object.assign({}, L.buildPayload(rec, { settings: {} }).specifics, { 'Lot Size': '1' }), photos_count: 6, best_offer: { enabled: true, auto_accept_price: L.buildPayload(rec, { settings: {} }).best_offer.auto_accept_price } });
  L.applyEdit(rec, 'lot_size', 8, 'admin');
  const ch = L.liveChanges(rec, { settings: {} }).changes;
  assert.deepEqual(ch.map(function (c) { return c.field; }), ['specifics']);
  assert.deepEqual(L.updateLines(rec, ch), ['This will change the live eBay listing for SKU 3189: Lot Size 1 -> 8']);
});

// ───────── 6. live issues ─────────
test('live issues: the reasons that matter on a listed item, in the review record, and the count', function () {
  const issue = function (rec) { return review(rec).live_issues.map(function (i) { return i.code; }); };
  assert.deepEqual(issue(F.buildRecord(3183)), [], 'not listed: none');
  assert.deepEqual(issue(listed(F.buildRecord(3185))), [], 'a clean listed item has none');
  assert.ok(issue(listed(F.buildRecord(3189))).includes('lot_title'), 'title says Lot of 8, lot size 1');
  const req = withAspects(listed(F.buildRecord(3185)), [{ name: 'Processor', required: true, values: [] }]);
  assert.ok(issue(req).includes('spec_required_missing'));
  const longSpec = listed(F.buildRecord(3185)); longSpec.listing.item_specifics.Notes = 'a'.repeat(70);
  assert.ok(issue(longSpec).includes('spec_long'));
  const few = listed(F.buildRecord(3185)); few.outputPhotos = ['photo_1', 'photo_2'];
  assert.ok(issue(few).includes('photos_few'));
  const diff = sentCopy(listed(F.buildRecord(3183))); L.applyEdit(diff, 'price', 120, 'admin');
  assert.deepEqual(issue(diff).sort(), ['changed_in_app', 'price_differs']);
  assert.match(review(diff).live_issues.filter(function (i) { return i.code === 'price_differs'; })[0].text, /Price differs from eBay: \$99\.99 on eBay, \$120\.00 in the app\./);
  const err = listed(F.buildRecord(3185));
  assert.ok(L.reviewRecord(err, { siblings: [], settings: {}, lastErrors: { 3185: { message: 'Title cannot change', at: 'x', kind: 'update' } } }).live_issues.some(function (i) { return i.code === 'send_error'; }));
  // the chip count
  const items = [review(F.buildRecord(3184)), review(listed(F.buildRecord(3185))), review(listed(F.buildRecord(3189))), review(diff)];
  const c = (function () { return require('../xrt-listings2'); })();
  assert.ok(c);
  assert.equal(items[2].status, 'listed');
  assert.equal(items.filter(function (i) { return i.status === 'listed' && i.live_issues.length; }).length, 2);
});

// ───────── round 4b: revise safety ─────────
const pay = function () { const r = F.buildRecord(3185); const p = L.buildPayload(r, { settings: {} }); p.shipping_policy_id = '272434338015'; p.return_profile_id = '55501'; return p; };

test('shipping-change revise carries ALL THREE profiles (shipping, return, payment), so eBay cannot strip two of them', function () {
  const xml = L.reviseItemXml('110000001001', ['shipping'], pay(), { paymentPolicyId: '77701' });
  assert.match(xml, /<SellerProfiles><SellerShippingProfile><ShippingProfileID>272434338015<\/ShippingProfileID><\/SellerShippingProfile><SellerReturnProfile><ReturnProfileID>55501<\/ReturnProfileID><\/SellerReturnProfile><SellerPaymentProfile><PaymentProfileID>77701<\/PaymentProfileID><\/SellerPaymentProfile><\/SellerProfiles>/);
  assert.equal((xml.match(/<SellerProfiles>/g) || []).length, 1);
  assert.ok(!/<StartPrice|<Title>/.test(xml), 'nothing else is in it');
});

test('shipping-change revise REFUSES (sends nothing) when the return or payment policy id is missing', function () {
  const noReturn = pay(); delete noReturn.return_profile_id;
  assert.throws(function () { L.reviseItemXml('1', ['shipping'], noReturn, { paymentPolicyId: '77701' }); }, /no return policy id/);
  assert.match(L.reviseRefusal(['shipping'], noReturn, { paymentPolicyId: '77701' }), /^Not sent\./);
  assert.throws(function () { L.reviseItemXml('1', ['shipping'], pay(), {}); }, /payment policy id is not known/);
  assert.equal(L.reviseRefusal(['price'], noReturn, {}), null, 'a price-only revise needs neither');
  assert.doesNotThrow(function () { L.reviseItemXml('1', ['price'], noReturn, {}); });
});

test('applySentFields: only the fields actually sent move into the baseline; a real difference elsewhere still shows', function () {
  const rec = listed(F.buildRecord(3185));
  const base = L.buildPayload(rec, { settings: {} });
  base.price = 90; base.shipping_policy_id = '272423749015'; base.shipping_policy_name = 'GA';
  rec.l2 = { sent: { at: '2026-12-01T00:00:00Z', payload: base } };
  const cur = L.buildPayload(rec, { settings: {} });
  assert.notEqual(cur.price, 90);
  const baseObj = L.baselineOf(rec);
  const merged = L.applySentFields(baseObj, cur, ['price']);
  assert.equal(merged.price, cur.price);
  assert.equal(merged.shipping_policy_id, '272423749015', 'shipping was not sent, so the old value stays');
  rec.l2.sent.payload = merged;
  assert.deepEqual(L.liveChanges(rec, { settings: {} }).changes.map(function (c) { return c.field; }), cur.shipping_policy_id === '272423749015' ? [] : ['shipping']);
});
