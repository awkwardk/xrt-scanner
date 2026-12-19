'use strict';
// Round 5 (cleanup): lot detection, titles, descriptions, box orientation, category/specifics, Country of Manufacture, page controls.
// Run: node --test test/listings2-round5.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const cond = require('../xrt-condition');
const F = require('./listings2-fixtures');

const desc = function (t) { return cond.describedLotCount({ listing: { description_html: t } }); };
const note = function (t) { return cond.noteLotCount({ meta: { notes: t }, listing: {} }); };

test('item 6: model numbers (HP 87X, 58A, 3000X, CF287X) are never lot counts; explicit wording still is', function () {
  ['HP 87X toner cartridge', 'HP 58A black toner', 'Dell 3000X monitor', 'CF287X high yield', 'Canon 045H 87X', 'Model 12X ink'].forEach(function (t) {
    assert.equal(desc(t), 0, t);
    assert.equal(note(t), 0, t);
  });
  assert.equal(desc('lot of 5 monitors'), 5);
  assert.equal(note('pack of 10 cables'), 10);
  // Changed on purpose (multi-quantity fix): "qty 4" is eBay Quantity 4, not a lot; with lot words it still is one.
  assert.equal(note('qty 4 phones'), 0);
  assert.equal(note('qty 4 phones, sold as a lot'), 4);
  assert.equal(note('6-pack of mice'), 6);
  assert.equal(note('(6) pack of keyboards'), 6);
  assert.equal(desc('4 x Dell monitors'), 4);
  assert.equal(desc('HP 87X toner. lot of 3'), 3, 'a model number next to a real lot wording does not confuse it');
});

test('item 10: titles trim at a word boundary to <= 80, keep For Parts (7000) and New Open Box (1500), never say sealed', function () {
  const long = 'Lot of 3 Dell Latitude E7450 14 inch Laptop Intel Core i5 8GB RAM 256GB SSD Windows 10 Pro with charger and docking station';
  const t = cond.trimTitleToWords(long, 80);
  assert.ok(t.length <= 80, t.length + ' ' + t);
  assert.ok(long.startsWith(t), 'a clean prefix: ' + t);
  assert.ok(/\s$/.test(long.slice(t.length, t.length + 1)) || long.length === t.length, 'cut at a space, not mid-word');
  assert.ok(!/(?:w\/|with|and|-)$/i.test(t), 'no dangling joiner');
  const p = cond.titleForCondition(long, 7000, 80);
  assert.ok(p.length <= 80 && /For Parts$/.test(p), p);
  assert.ok(/^Lot of 3 Dell/.test(p));
  assert.equal(cond.titleForCondition('HP LaserJet Pro M404n Printer For Parts or Not Working', 7000, 80), 'HP LaserJet Pro M404n Printer For Parts or Not Working');
  assert.equal(cond.titleForCondition('HP LaserJet Pro M404n Printer', 7000, 80), 'HP LaserJet Pro M404n Printer For Parts');
  const o = cond.titleForCondition('Sealed Cisco Catalyst 2960 Switch Open Box', 1500, 80);
  assert.equal(o, 'Cisco Catalyst 2960 Switch New Open Box');
  assert.ok(!/sealed/i.test(o));
  const o2 = cond.titleForCondition(long, 1500, 80);
  assert.ok(o2.length <= 80 && /New Open Box$/.test(o2), o2);
  assert.equal(cond.titleForCondition('Cisco Switch', 3000, 80), 'Cisco Switch', 'other conditions are not changed');
  // the old raw slice(0, 80) cuts are gone from the title paths
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(!/title = title\.slice\(0, 80\)\.trim\(\)/.test(srv));
});

test('item 10: editing the condition in /listings2 fixes the title words, and the card lints a title that does not match', function () {
  const rec = F.buildRecord(3185); rec.listing.title = 'Dell Latitude E7450 Laptop 14in Core i5';
  assert.equal(L.applyEdit(rec, 'condition_id', 7000, 'admin').ok, true);
  assert.match(rec.listing.title, /For Parts$/);
  const rec2 = F.buildRecord(3185); rec2.listing.title = 'Sealed Cisco 2960 Switch'; rec2.listing.condition_id = 3000;
  assert.equal(L.applyEdit(rec2, 'condition_id', 1500, 'admin').ok, true);
  assert.equal(rec2.listing.title, 'Cisco 2960 Switch New Open Box');
  const bad = F.buildRecord(3185); bad.listing.condition_id = 7000; bad.condition_override = { id: 7000, by: 'kendall' }; bad.listing.title = 'Dell Laptop'; 
  const codes = L.reviewRecord(bad, { siblings: [], settings: {} }).attention.map(function (a) { return a.code; });
  assert.ok(codes.includes('title_condition'), codes.join());
  const sealed = F.buildRecord(3185); sealed.listing.condition_id = 1500; sealed.condition_override = { id: 1500, by: 'kendall' }; sealed.listing.title = 'Cisco Switch New Open Box'; sealed.listing.description_html = '<p>Factory sealed.</p>';
  assert.ok(L.reviewRecord(sealed, { siblings: [], settings: {} }).attention.some(function (a) { return a.code === 'sealed_open_box'; }));
});

test('item 9: the item lies flat (any side may be the height); smallest finished package; padding +4 in, +2 under 6 lb; saved box kept when it is no bigger', function () {
  const vol = function (b) { return b.l * b.w * b.h; };
  const typedLast = L.pickBox({ l: 6, w: 6, h: 20 }, 200);                  // longest side typed LAST
  const typedFirst = L.pickBox({ l: 20, w: 6, h: 6 }, 200);
  assert.deepEqual([typedLast.l, typedLast.w, typedLast.h], [typedFirst.l, typedFirst.w, typedFirst.h], 'same box whichever way it was typed');
  assert.ok(vol(typedLast) <= 27 * 15 * 10, 'flat: ' + typedLast.label);
  // raw "height last" would have needed 24 inches of height: that box is up to 3x the volume
  const rawPick = L.STOCK_BOXES.filter(function (b) { return b[2] >= 24; }).map(function (b) { return b[0] * b[1] * b[2]; }).sort(function (a, b) { return a - b; })[0];
  assert.ok(rawPick > 2.5 * vol(typedLast), 'the old pick was ' + rawPick + ' vs ' + vol(typedLast));
  // padding: +2 in under 6 lb (96 oz), +4 in from 6 lb
  const light = L.pickBox({ l: 10, w: 8, h: 4 }, 40), heavy = L.pickBox({ l: 10, w: 8, h: 4 }, 120);
  assert.equal(light.pad, 2); assert.equal(heavy.pad, 4);
  assert.equal(light.h, 6, 'only the height is cut: 4 + 2 in');
  assert.equal(heavy.h, 8, '4 + 4 in');
  // a box that fits flat only because we tried orientations
  assert.ok(L.pickBox({ l: 9, w: 9, h: 25 }, 50), 'a long thin item fits flat');
  // never smaller than the padded item
  const t = L.pickBox({ l: 14, w: 11, h: 5 }, 150);
  assert.ok(t.l >= 15 && t.w >= 12 || t.l >= 12 && t.w >= 15);
  // effectivePackage: the saved box stays when it is no bigger than the pick; a bigger saved box is replaced
  const rec = F.buildRecord(3185);
  rec.entered_length = 20; rec.entered_width = 6; rec.entered_height = 6; rec.shipping_tier = { rawLbs: 12, rawOz: 0 }; rec.l2 = {}; delete rec.manual_package;
  delete rec.listing.package_length; delete rec.listing.package_width; delete rec.listing.package_height; delete rec.listing.package_dimensions; delete rec.listing.selected_box; rec.shipping_tier = { rawLbs: 12, rawOz: 0 };
  rec.listing.box_dimensions = '27x15x10';
  assert.equal(L.effectivePackage(rec).boxSource, 'saved');
  rec.listing.box_dimensions = '24x18x24';
  const ep = L.effectivePackage(rec);
  assert.equal(ep.boxSource, 'picked');
  assert.ok(ep.box.l * ep.box.w * ep.box.h < 24 * 18 * 24);
});

test('item 8: Country/Region of Manufacture is never guessed; kept only when read from a label or typed by a person', function () {
  const mk = function (extra) { const r = F.buildRecord(3185); r.listing.item_specifics = Object.assign({ Brand: 'HP', 'Country/Region of Manufacture': 'Japan' }, extra && extra.spec || {}); Object.assign(r, extra && extra.rec || {}); return r; };
  // an AI guess on a toner: dropped, and never sent
  const guess = mk();
  assert.ok(!('Country/Region of Manufacture' in L.buildPayload(guess, { settings: {} }).specifics));
  assert.deepEqual(cond.dropUnverifiedCountry(guess), ['Country/Region of Manufacture']);
  assert.equal(guess.listing.item_specifics['Country/Region of Manufacture'], undefined);
  assert.equal(guess.listing.item_specifics.Brand, 'HP', 'nothing else is touched');
  // typed in the specifics editor
  const typed = mk({ rec: { l2: { specific_sources: { 'Country/Region of Manufacture': { from: 'Kendall', confirmed: true } } } } });
  assert.equal(L.buildPayload(typed, { settings: {} }).specifics['Country/Region of Manufacture'], 'Japan');
  assert.deepEqual(cond.dropUnverifiedCountry(typed), []);
  // read off a label
  const label = mk({ rec: { visionData: { label_country: 'Japan' } } });
  assert.deepEqual(cond.dropUnverifiedCountry(label), []);
  // said by the seller ("made in Japan")
  const said = mk({ rec: { meta: { notes: 'label says made in Japan' } } });
  assert.deepEqual(cond.dropUnverifiedCountry(said), []);
  // the same word in the notes without "made in" is not enough; an old-page edit counts
  const loose = mk({ rec: { meta: { notes: 'sold to a Japan buyer' } } });
  assert.equal(cond.dropUnverifiedCountry(loose).length, 1);
  const oldPage = mk(); oldPage.listing.edit_history = [{ field: 'item_specifics.Country/Region of Manufacture', to: 'Japan', by: 'operator' }];
  assert.deepEqual(cond.dropUnverifiedCountry(oldPage), []);
  assert.ok(cond.isCountryOfMakeName('Country of Origin') && !cond.isCountryOfMakeName('Brand'));
});

test('item 7: category pick does not blindly take eBay\'s top hit (toner not Ink, RFID reader not "Other Retail & Services"), and keeps eBay\'s order when nothing conflicts', function () {
  const { pickCategory } = require('../xrt-category-pick');
  const c = function (id, n, a) { return { category_id: id, category_name: n, ancestors: a || [] }; };
  const toner = { title: 'HP 87X CF287X High Yield Black Toner Cartridge', brand: 'HP', model: 'CF287X', product_type: 'Toner Cartridge' };
  const t = pickCategory(toner, [c(1, 'Ink Cartridges'), c(2, 'Toner Cartridges'), c(3, 'Other Printer Supplies')]);
  assert.equal(t.candidate.category_name, 'Toner Cartridges'); assert.equal(t.index, 1);
  const rfid = { title: 'Alien ALR-9800 RFID Reader', brand: 'Alien', model: 'ALR-9800', product_type: 'RFID Reader' };
  assert.equal(pickCategory(rfid, [c('46701', 'Other Retail & Services'), c('36326', 'RFID Readers & Writers')]).candidate.category_id, '36326');
  // an ink cartridge keeps Ink Cartridges
  assert.equal(pickCategory({ title: 'Canon PG-245 Ink Cartridge', brand: 'Canon', model: 'PG-245', product_type: 'Ink Cartridge' }, [c(1, 'Ink Cartridges'), c(2, 'Toner Cartridges')]).index, 0);
  // nothing conflicts: eBay's own first hit stays
  assert.equal(pickCategory({ title: 'Dell Latitude E7450 Laptop', brand: 'Dell', model: 'E7450', product_type: 'Laptop' }, [c(177, 'PC Laptops & Netbooks'), c(9, 'Laptop Bags')]).index, 0);
  assert.equal(pickCategory({}, []), null);
  // wired into the category lookup, and the whole suggestion list is passed along
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /pickCategory\(item && \(item\.title/);
  assert.match(src, /categoryTreeNodeAncestors/);
});

test('item 10: at intake, once the chosen condition is stamped, 7000 gets For Parts and 1500 gets New Open Box in the title', function () {
  const mk = function (title, id) { const r = F.buildRecord(3185); r.listing.title = title; r.listing.condition_id = id; r.condition_override = { id: id, by: 'kendall' }; return r; };
  const parts = mk('Dell Latitude E7450 14 inch Laptop Core i5 8GB RAM 256GB SSD Windows 10 Pro With Charger Dock Bag', 7000);
  assert.equal(cond.applyConditionWordsToTitle(parts), true);
  assert.ok(parts.listing.title.length <= 80 && /For Parts$/.test(parts.listing.title), parts.listing.title);
  const open = mk('Sealed Cisco Catalyst 2960 Switch', 1500);
  assert.equal(cond.applyConditionWordsToTitle(open), true);
  assert.equal(open.listing.title, 'Cisco Catalyst 2960 Switch New Open Box');
  assert.equal(cond.applyConditionWordsToTitle(mk('Cisco Switch', 3000)), false);
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.equal((src.match(/applyConditionWords\((?:fbRecord|record)\);/g) || []).length, 2, 'both intake paths');
});

test('review fix: a saved box that is smaller than the padded item (stale) is replaced; one that still fits is kept', function () {
  const mk = function (box) {
    const r = F.buildRecord(3185);
    r.entered_length = 20; r.entered_width = 6; r.entered_height = 6; r.shipping_tier = { rawLbs: 12, rawOz: 0 }; r.l2 = {}; delete r.manual_package;
    ['package_length', 'package_width', 'package_height', 'package_dimensions', 'selected_box'].forEach(function (k) { delete r.listing[k]; });
    r.listing.box_dimensions = box; return r;
  };
  assert.equal(L.effectivePackage(mk('12x8x8')).boxSource, 'picked', 'a 12x8x8 box cannot hold a 20x6x6 item + 4 in');
  assert.equal(L.effectivePackage(mk('27x15x10')).boxSource, 'saved', 'the stock pick itself is kept');
});

test('review fixes (page script): the bulk selection is counted from cards still on the page and unlisted, and a card List tap is ignored while a bulk run is going', function () {
  const html = require('../xrt-listings2-page').renderPage({ role: 'admin' });
  assert.match(html, /function selectedSkus\(\) \{ return Object\.keys\(state\.selected\)\.filter\(function \(k\) \{ var it = find\(k\); return state\.selected\[k\] && it && it\.status !== 'listed'; \}\); \}/);
  assert.match(html, /var n = selectedSkus\(\)\.length;/);
  assert.match(html, /skus\.forEach\(function \(s\) \{ state\.busy\[s\] = true; \}\);/);
  assert.match(html, /return load\(\);\s*\}\)\.catch\(function \(\) \{ state\.bulk = null; state\.busy = \{\}; render\(\); \}\);/);
  html.match(/<script>([\s\S]*?)<\/script>/g).forEach(function (s) { new Function(s.replace(/^<script>|<\/script>$/g, '')); });
});
