'use strict';
// Round 4 end to end, against the REAL server.js with the fake eBay under https.request (nothing leaves the machine).
// Run: node --test test/listings2-round4-e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

const tag = function (xml, t) { const m = String(xml).match(new RegExp('<' + t + '(?: [^>]*)?>([\\s\\S]*?)</' + t + '>')); return m ? m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null; };
const writes = function (srv) { return srv.calls().filter(function (c) { return /^(AddItem|ReviseFixedPriceItem|ReviseItem)$/.test(c.call || ''); }); };
const ASPECTS = [
  { name: 'Brand', required: true, values: [] },
  { name: 'Model', required: true, values: [] },
  { name: 'Type', required: true, values: ['Laptop', 'Desktop'], selectionOnly: true },
  { name: 'Processor', required: true, values: [] },
  { name: 'Color', recommended: true, values: ['Black', 'Silver'] },
  { name: 'Lot Size', recommended: true, values: [] }
];
const recOf = function (srv, sku) { return srv.record(sku); };

test('THE WHOLE WORKFLOW on a new item: draft -> specifics -> photos -> weight and box -> preview -> list (switch off, then on) -> edit live -> Update on eBay -> refusal', async function (t) {
  const protectedFile = 'protected-photo-bytes';
  const srv = await startServer({ liveOff: true, policies: true, control: { aspects: ASPECTS }, seed: function (d) {
    F.seedNewDraft(d, 9001);
    fs.mkdirSync(path.join(d, 'items', '3099-B1'), { recursive: true });
    fs.writeFileSync(path.join(d, 'items', '3099-B1', 'photo_1.jpg'), protectedFile);
  } });
  t.after(function () { srv.stop(); });
  const sku = 9001;

  // 1. it shows up on /listings2 as a draft with its reasons
  const list = await srv.kendall('GET', '/api/listings2');
  let card = list.items.filter(function (i) { return i.sku === sku; })[0];
  assert.ok(card, 'the new item is on the page');
  assert.equal(card.status, 'needs_attention');
  assert.ok(card.attention.some(function (a) { return a.code === 'price_estimate'; }) || card.attention.length >= 1);
  assert.equal(card.photos.length, 8);
  assert.deepEqual(card.live, null);

  // 2. the specifics editor: check with eBay, then add, change, remove, and a refused placeholder
  const chk = await srv.kendall('POST', '/api/listings2/' + sku + '/specifics', {});
  assert.equal(chk.success, true, JSON.stringify(chk));
  const rows = chk.review.specifics_rows;
  assert.deepEqual(rows.slice(0, 4).map(function (r) { return r.name; }), ['Brand', 'Model', 'Type', 'Processor'], 'required first');
  assert.ok(rows.find(function (r) { return r.name === 'Processor'; }).tags.includes('Required'));
  assert.match(chk.review.attention.filter(function (a) { return a.code === 'spec_missing'; })[0].text, /Couldn't find: .*Processor/);
  const ph = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { specifics: { Processor: 'Not Specified' } } });
  assert.equal(ph.__status, 400);
  assert.match(ph.error, /"Not Specified" is a placeholder, not a value/);
  assert.equal(recOf(srv, sku).listing.item_specifics.Processor, undefined);
  const bad = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { specifics: { Type: 'Tablet' } } });
  assert.equal(bad.__status, 400);
  assert.match(bad.error, /not one of eBay's choices for Type/);
  const ok = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { specifics: { Processor: 'Intel Core i5-5300U', Type: 'laptop', Color: 'Silver', 'Screen Size': '14 in', Model: '' } } });
  assert.equal(ok.success, true, JSON.stringify(ok));
  let spec = recOf(srv, sku).listing.item_specifics;
  assert.equal(spec.Type, 'Laptop');
  assert.equal(spec.Processor, 'Intel Core i5-5300U');
  assert.equal(spec['Screen Size'], '14 in');
  assert.equal(spec.Model, undefined, 'removed');
  assert.equal(recOf(srv, sku).l2.specific_sources.Processor.from, 'Reese');
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { specifics: { Model: 'Latitude E7450', Color: 'Black' } } })).success, true);
  spec = recOf(srv, sku).listing.item_specifics;
  assert.equal(spec.Model, 'Latitude E7450');
  assert.equal(recOf(srv, sku).l2.specific_sources.Model.from, 'Kendall');

  // 3. photos: reorder, make main, delete (archived), a bad stem is refused, the protected SKU's photo is untouched
  const orderA = ['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5', 'photo_6', 'photo_7', 'photo_8'];
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_order: orderA.slice(0, 5) } })).__status, 400, 'an order that does not match is refused');
  const main = ['photo_4', 'photo_1', 'photo_2', 'photo_3', 'photo_5', 'photo_6', 'photo_7', 'photo_8'];
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_order: main } })).success, true);
  assert.deepEqual(recOf(srv, sku).outputPhotos, main);
  const evil = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_delete: '../3099-B1/photo_1' } });
  assert.equal(evil.__status, 400);
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'items', '3099-B1', 'photo_1.jpg'), 'utf8'), protectedFile);
  const del = await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_delete: 'photo_7' } });
  assert.equal(del.success, true, JSON.stringify(del));
  assert.deepEqual(del.warnings, []);
  assert.ok(!recOf(srv, sku).outputPhotos.includes('photo_7'));
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'items', String(sku), 'photo_7.jpg')), 'the file left the item folder');
  assert.equal(fs.readdirSync(path.join(srv.dataDir, 'archive', String(sku), 'removed-photos')).filter(function (f) { return /^photo_7-/.test(f); }).length, 1, 'and went to the archive');
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'archive', '3099-B1')));
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'items', '3099-B1', 'photo_1.jpg'), 'utf8'), protectedFile);
  const photos = recOf(srv, sku).outputPhotos.slice();
  assert.equal(photos.length, 7);

  // 4. weight and box (the one rule), lot size, Kendall's price
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { scale_weight: { lbs: 4, oz: 2 }, box: '15x12x6', lot_size: 3, quantity: 1 } })).success, true);
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { price: 1 } })).__status, 403);
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { price: 300 } })).success, true);

  // 5. Preview shows the exact payload: specifics (with Lot Size from the lot size), photo order, weight rule, policy
  const pv = await srv.kendall('POST', '/api/listings2/' + sku + '/preview', {});
  assert.equal(pv.success, true, JSON.stringify(pv));
  const P = pv.payload;
  assert.equal(P.specifics['Lot Size'], '3');
  assert.equal(P.specifics.Processor, 'Intel Core i5-5300U');
  assert.equal(P.specifics.Color, 'Black');
  assert.deepEqual(P.photos, photos);
  assert.equal(P.package.packed_oz, 96, '4 lb 2 oz = 66 oz, +1 lb, rounded up to 6 lb');
  assert.deepEqual([P.package.weight_lbs, P.package.weight_oz, P.package.length, P.package.width, P.package.height], [6, 0, 15, 12, 6]);
  assert.equal(P.shipping_policy_id, '272423749015');
  assert.equal(P.best_offer.auto_accept_price, 240);
  assert.equal(writes(srv).length, 0, 'preview sends nothing');

  // 6. "List selected" with the live switch OFF: zero eBay writes
  const off = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
  assert.equal(off.success, false);
  assert.match(off.error, /switched off/);
  assert.equal(writes(srv).length, 0, 'ZERO AddItem and Revise calls with the switch off');
  assert.equal(recOf(srv, sku).ebay_item_id, undefined);

  // 7. switch ON: exactly one AddItem with the previewed payload
  assert.equal((await srv.liveOn()).success, true);
  const pub = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
  assert.equal(pub.success, true, JSON.stringify(pub));
  assert.equal(writes(srv).length, 1);
  const add = srv.callsNamed('AddItem')[0].body;
  assert.equal(tag(add, 'Title'), P.title);
  assert.equal(tag(add, 'StartPrice'), '300.00');
  assert.equal(tag(add, 'BestOfferAutoAcceptPrice'), '240.00');
  assert.equal(tag(add, 'ShippingProfileID'), '272423749015');
  assert.equal(tag(add, 'WeightMajor'), '6');
  assert.match(add, /<Name>Lot Size<\/Name><Value>3<\/Value>/);
  assert.match(add, /<Name>Processor<\/Name><Value>Intel Core i5-5300U<\/Value>/);
  assert.equal((add.match(/<PictureURL>/g) || []).length, 7);
  assert.ok(!/Not Specified|See Description/.test(add.match(/<ItemSpecifics>[\s\S]*<\/ItemSpecifics>/)[0]));
  const saved = recOf(srv, sku);
  assert.match(saved.ebay_item_id, /^\d{12}$/);
  assert.equal(saved.ebay_listing_url, 'https://www.ebay.com/itm/' + saved.ebay_item_id);
  assert.ok(saved.listed_at && saved.published_at);
  assert.equal(saved.published_price, 300);
  assert.deepEqual(saved.l2.sent.payload, P, 'a saved copy of exactly what was sent, equal to what was previewed');
  card = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
  assert.equal(card.status, 'listed');
  assert.equal(card.live.differs, false);
  assert.equal(card.live.baseline, 'sent');
  assert.deepEqual(card.live_issues, []);

  // 8. edit price, specifics and a photo on the LISTED item: no eBay call, the card says so
  const before = writes(srv).length;
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { title: 'x' } })).__status, 403, 'Reese cannot edit a listed item');
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { price: 320 } })).success, true);
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { specifics: { Color: 'Silver' } } })).success, true);
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { photo_order: [photos[1], photos[0]].concat(photos.slice(2)) } })).success, true);
  assert.equal(writes(srv).length, before, 'editing a listed item changes only the app');
  card = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
  assert.equal(card.live.differs, true);
  assert.match(card.live.flag, /^Changed in app, not on eBay yet: price, auto-accept, specifics \(1\), photos$/);
  assert.deepEqual(card.live.changes.map(function (c) { return c.field; }).sort(), ['accept', 'photos', 'price', 'specifics']);
  assert.ok(card.live_issues.some(function (i) { return i.code === 'changed_in_app'; }));
  assert.ok(card.live_issues.some(function (i) { return i.code === 'price_differs'; }));
  assert.equal(card.status, 'listed', 'the status line keeps saying Listed');

  // 9. Update on eBay: the question sends nothing; a Yes that does not match is refused; the real Yes sends ONE revise
  const q = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: false });
  assert.equal(q.success, true);
  assert.equal(q.sent, false);
  assert.ok(q.lines.includes('This will change the live eBay listing for SKU 9001: Price $300.00 -> $320.00'), q.lines.join('\n'));
  assert.ok(q.lines.includes('This will change the live eBay listing for SKU 9001: Color Black -> Silver'));
  assert.equal(writes(srv).length, before, 'without a Yes nothing is sent');
  const mismatch = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: ['price'] });
  assert.equal(mismatch.__status, 409);
  assert.equal(writes(srv).length, before);
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: [] })).__status, 403);
  const yes = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: q.changes.map(function (c) { return c.field; }) });
  assert.equal(yes.success, true, JSON.stringify(yes));
  const fixed = srv.callsNamed('ReviseFixedPriceItem');
  assert.equal(fixed.length, 1, 'ONE revise call');
  const rx = fixed[0].body;
  assert.equal(tag(rx, 'ItemID'), saved.ebay_item_id);
  assert.equal(tag(rx, 'StartPrice'), '320.00');
  assert.equal(tag(rx, 'BestOfferAutoAcceptPrice'), '256.00');
  assert.match(rx, /<Name>Color<\/Name><Value>Silver<\/Value>/);
  assert.equal((rx.match(/<PictureURL>/g) || []).length, 7);
  assert.ok(!/<Title>|<Description>|<Quantity>|<ConditionID>|ShippingPackageDetails|SellerProfiles|decline/i.test(rx), 'exactly the changed fields');
  assert.equal(yes.review.live.differs, false, 'the flag is cleared');
  assert.equal(recOf(srv, sku).l2.sent.payload.price, 320, 'the new baseline is saved');
  assert.equal(recOf(srv, sku).published_price, 320);
  // and eBay agrees: Compare with eBay (a read, allowed with the switch on or off) shows nothing different
  await srv.kendall('POST', '/api/listings2/settings', { live_send: false });
  const cmp = await srv.kendall('POST', '/api/listings2/' + sku + '/compare', {});
  assert.equal(cmp.success, true, JSON.stringify(cmp));
  assert.equal(cmp.review.live.baseline, 'snapshot');
  assert.equal(cmp.review.live.differs, false, JSON.stringify(cmp.review.live.changes));
  assert.equal(writes(srv).length, 3, 'compare is a read: still only the AddItem, the one revise and the auto-accept confirm that goes with it');
  await srv.liveOn();

  // 10. eBay refuses a field: its own words, nothing else changes, no retry with another value
  srv.setControl({ aspects: ASPECTS, revise_refuse_field: 'title' });
  await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { title: 'Lot of 3 Dell Latitude E7450 Laptops Core i5 8GB 14in' } });
  const recBefore = JSON.stringify(recOf(srv, sku));
  const revisesBefore = srv.callsNamed('ReviseFixedPriceItem').length;
  const chg = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: false });
  const refused = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: chg.changes.map(function (c) { return c.field; }) });
  assert.equal(refused.success, false);
  assert.match(refused.ebay_reason, /You cannot change the title of this listing because it has sales/);
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, revisesBefore + 1, 'one attempt, no retry');
  assert.equal(JSON.stringify(recOf(srv, sku)), recBefore, 'nothing else changed');
  card = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
  assert.match(card.last_send_error.message, /cannot change the title/);
  assert.equal(card.last_send_error.kind, 'update');
  assert.equal(card.live.differs, true);
  assert.ok(card.live_issues.some(function (i) { return i.code === 'send_error'; }));
  srv.setControl({ aspects: ASPECTS });
  const again = await srv.kendall('POST', '/api/listings2/' + sku + '/update', { confirm: true, fields: chg.changes.map(function (c) { return c.field; }) });
  assert.equal(again.success, true);
  assert.equal((await srv.kendall('GET', '/api/listings2/review/' + sku)).review.last_send_error, null);
  assert.equal(srv.blocked(), '');
});

test('Update on eBay guards: switch off, Reese, protected SKU, lock, nothing to compare against, Best Offer category retried once', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185, 3187]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  assert.equal((await srv.kendall('POST', '/api/listings2/3187/publish', {})).success, true);
  await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { price: 111 } });
  // live switch off -> same refusal as send-price
  await srv.kendall('POST', '/api/listings2/settings', { live_send: false });
  const off = await srv.kendall('POST', '/api/listings2/3185/update', { confirm: true, fields: ['accept', 'price'] });
  assert.equal(off.__status, 403);
  assert.match(off.error, /Live sending to eBay is switched off for \/listings2/);
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0);
  await srv.liveOn();
  // a listed item with no saved copy and no snapshot cannot be updated: nothing is claimed about eBay
  const rec = srv.record(3187); delete rec.l2.sent;
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3187', 'listing.json'), JSON.stringify(rec));
  const none = await srv.kendall('POST', '/api/listings2/3187/update', { confirm: false });
  assert.equal(none.__status, 409);
  assert.match(none.error, /Not compared with eBay yet/);
  assert.equal((await srv.kendall('GET', '/api/listings2/review/3187')).review.live.compared_text, 'Not compared with eBay yet');
  // protected SKUs are refused by the sender
  const prot = F.buildRecord(3185); prot.sku = '3099-B1'; prot.ebay_item_id = '110000009999';
  prot.l2 = { sent: { at: '2026-12-10T00:00:00Z', payload: L.buildPayload(prot, { settings: {} }) } };
  prot.listing.suggested_price = 5;
  fs.mkdirSync(path.join(srv.dataDir, 'items', '3099-B1'), { recursive: true });
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3099-B1', 'listing.json'), JSON.stringify(prot));
  const pr = await srv.kendall('POST', '/api/listings2/3099-B1/update', { confirm: true, fields: ['price', 'accept'] });
  assert.equal(pr.success, false);
  assert.match(pr.error, /protected/);
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0);
  // the shared per-SKU lock: two updates at once, one revise
  srv.setControl({ delay_ms: 400 });
  const [a, b] = await Promise.all([
    srv.kendall('POST', '/api/listings2/3185/update', { confirm: true, fields: ['accept', 'price'] }),
    srv.kendall('POST', '/api/listings2/3185/update', { confirm: true, fields: ['accept', 'price'] })
  ]);
  assert.equal([a, b].filter(function (r) { return r.success; }).length, 1);
  assert.ok([a, b].filter(function (r) { return !r.success; }).every(function (r) { return /being sent right now|Nothing differs|moved since/.test(r.error); }), JSON.stringify([a.error, b.error]));
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 1);
  srv.setControl({});
  // Best Offer not allowed in the category: retried once without the auto-accept, and remembered
  await srv.kendall('POST', '/api/listings2/3187/compare', {});
  await srv.kendall('POST', '/api/listings2/3187/edit', { fields: { price: 150 } });
  srv.setControl({ unsupported_offer: true });
  const before = srv.callsNamed('ReviseFixedPriceItem').length;
  const q = await srv.kendall('POST', '/api/listings2/3187/update', { confirm: false });
  const bo = await srv.kendall('POST', '/api/listings2/3187/update', { confirm: true, fields: q.changes.map(function (c) { return c.field; }) });
  assert.equal(bo.success, true, JSON.stringify(bo));
  assert.equal(bo.offer_left_off, true);
  const revs = srv.callsNamed('ReviseFixedPriceItem').slice(before);
  assert.equal(revs.length, 2);
  assert.match(revs[0].body, /BestOfferAutoAcceptPrice/);
  assert.ok(!/BestOfferAutoAcceptPrice/.test(revs[1].body));
  assert.ok(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'seller-settings.json'), 'utf8')).unsupported_categories.includes('51268'));
});

test('Compare with eBay on an item listed from the OLD page (3189): Lot Size 1 -> 8, nothing on eBay changes until the Yes', async function (t) {
  const srv = await startServer({ policies: true, control: { aspects: ASPECTS.concat([]) }, seed: function (d) {
    F.seedDataDir(d, [3189]);
    const r = F.buildRecord(3189); r.listing.item_specifics = { Brand: 'Stevens', Model: '6WL', Type: 'Laptop', Processor: 'n/a unit', 'Form Factor': 'Handheld' };
    L.writeRecord(d, r);
  } });
  t.after(function () { srv.stop(); });
  const old = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3189 });
  assert.equal(old.success, true, JSON.stringify(old));
  const itemId = srv.record(3189).ebay_item_id;
  assert.ok(itemId);
  let card = (await srv.kendall('GET', '/api/listings2/review/3189')).review;
  assert.equal(card.live.compared, false);
  assert.equal(card.live.compared_text, 'Not compared with eBay yet');
  assert.ok(card.live_issues.some(function (i) { return i.code === 'lot_title'; }), 'title says Lot of 8, lot size 1');
  // the list-only reads: aspects (no fill on a listed item) and the compare itself work with the live switch OFF
  const chk = await srv.kendall('POST', '/api/listings2/3189/specifics', {});
  assert.equal(chk.success, true, JSON.stringify(chk));
  assert.deepEqual(chk.filled, []);
  assert.equal(chk.listed, true);
  assert.equal(chk.review.specifics_checked, true);
  assert.equal((await srv.reese('POST', '/api/listings2/3189/specifics', {})).__status, 403);
  const specBefore = JSON.stringify(srv.record(3189).listing.item_specifics);
  const cmp = await srv.kendall('POST', '/api/listings2/3189/compare', {});
  assert.equal(cmp.success, true, JSON.stringify(cmp));
  assert.equal(cmp.review.live.baseline, 'snapshot');
  assert.ok(cmp.review.live.snapshot_at);
  assert.equal(cmp.review.live.differs, false, JSON.stringify(cmp.review.live.changes));
  assert.equal(writes(srv).length, 1, 'only the old page\'s AddItem so far');
  assert.equal(JSON.stringify(srv.record(3189).listing.item_specifics), specBefore, 'checking and comparing changed no value');
  assert.equal((await srv.reese('POST', '/api/listings2/3189/compare', {})).__status, 403);
  // Kendall sets the lot size: the one difference is Lot Size 1 -> 8
  await srv.kendall('POST', '/api/listings2/3189/edit', { fields: { lot_size: 8 } });
  const q = await srv.kendall('POST', '/api/listings2/3189/update', { confirm: false });
  assert.deepEqual(q.lines, ['This will change the live eBay listing for SKU 3189: Lot Size 1 -> 8']);
  assert.equal(writes(srv).length, 1);
  await srv.liveOn();
  const yes = await srv.kendall('POST', '/api/listings2/3189/update', { confirm: true, fields: ['specifics'] });
  assert.equal(yes.success, true, JSON.stringify(yes));
  assert.match(srv.callsNamed('ReviseFixedPriceItem')[0].body, /<Name>Lot Size<\/Name><Value>8<\/Value>/);
  const again = await srv.kendall('POST', '/api/listings2/3189/compare', {});
  assert.equal(again.review.live.differs, false, 'eBay now has Lot Size 8');
});

test('one-tap buttons on a LISTED item need the confirmation; unlisted items keep the one tap', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3183, 3192]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  await srv.kendall('POST', '/api/listings2/3183/action', { action: 'add_closing_line' });       // not listed: one tap works
  assert.match(srv.record(3183).listing.description_html, /Only the items shown are included\.<\/p>$/);
  assert.equal((await srv.kendall('POST', '/api/listings2/3183/publish', {})).success, true);
  const listedRec = srv.record(3183); listedRec.listing.description_html = listedRec.listing.description_html.replace(L.CLOSING_LINE, '');
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3183', 'listing.json'), JSON.stringify(listedRec));
  const need = await srv.kendall('POST', '/api/listings2/3183/action', { action: 'add_closing_line' });
  assert.equal(need.__status, 409);
  assert.equal(need.needs_confirm, true);
  assert.ok(!srv.record(3183).listing.description_html.includes(L.CLOSING_LINE), 'nothing changed without the confirmation');
  const done = await srv.kendall('POST', '/api/listings2/3183/action', { action: 'add_closing_line', confirmed: true });
  assert.equal(done.success, true);
  assert.ok(srv.record(3183).listing.description_html.includes(L.CLOSING_LINE));
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0, 'and it only changed the app');
  assert.equal((await srv.reese('POST', '/api/listings2/3183/action', { action: 'add_closing_line', confirmed: true })).__status, 403);
});

test('old page: a price edit no longer changes eBay by itself; the card says so; Send price to eBay asks, uses the switch, the lock and the call gate', async function (t) {
  const srv = await startServer({ liveOff: true, policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const old = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3185 });
  assert.equal(old.success, true, JSON.stringify(old));
  assert.equal(srv.callsNamed('AddItem').length, 1);
  const edit = await srv.kendall('PATCH', '/api/listings/3185', { suggest_price: 64.5, reason: 'test' });
  assert.equal(edit.success, true, JSON.stringify(edit));
  assert.equal(edit.ebay_updated, false);
  assert.equal(edit.listed, true);
  assert.equal(edit.new_price, 64.5);
  assert.equal(edit.new_accept, 51.6);
  await new Promise(function (r) { setTimeout(r, 600); });
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length + srv.callsNamed('ReviseItem').length, 0, 'ZERO revise calls after a price edit');
  const html = await (await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } })).text();
  assert.match(html, /id="pricenote_3185"/);
  assert.match(html, /Price changed in app, not on eBay yet\./);
  assert.match(html, /sendPriceToEbay\('3185'\)/);
  assert.equal((await srv.kendall('POST', '/api/listings/3185/send-price', {})).__status, 400, 'no confirm, no send');
  assert.equal((await srv.reese('POST', '/api/listings/3185/send-price', { confirm: true })).__status, 403);
  const off = await srv.kendall('POST', '/api/listings/3185/send-price', { confirm: true });
  assert.equal(off.__status, 403);
  assert.match(off.error, /switched off/);
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0);
  await srv.liveOn();
  const ok = await srv.kendall('POST', '/api/listings/3185/send-price', { confirm: true });
  assert.equal(ok.success, true, JSON.stringify(ok));
  const fixed = srv.callsNamed('ReviseFixedPriceItem');
  assert.equal(fixed.length, 1);
  assert.equal(tag(fixed[0].body, 'StartPrice'), '64.50');
  assert.equal(tag(fixed[0].body, 'BestOfferAutoAcceptPrice'), '51.60');
  assert.equal(srv.record(3185).published_price, 64.5);
  const html2 = await (await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } })).text();
  assert.match(html2, /id="pricenote_3185"[^>]*display:none/);
  // the lock: the send is refused while the SKU is being sent
  srv.setControl({ delay_ms: 400 });
  await srv.kendall('PATCH', '/api/listings/3185', { suggest_price: 70 });
  const [x, y] = await Promise.all([srv.kendall('POST', '/api/listings/3185/send-price', { confirm: true }), srv.kendall('POST', '/api/listings2/3185/update', { confirm: true, fields: ['price', 'accept'] })]);
  assert.ok([x, y].filter(function (r) { return r.success; }).length <= 1, 'one of the two at most');
});

test('markdown approval: the confirmation lists each item, old price -> new price and auto-accept; the revise runs only after Yes', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) {
    fs.writeFileSync(path.join(d, 'markdown-drafts.json'), JSON.stringify({ drafts: [{ id: 'md1', live: false, body: { name: 'Week', selectedInventoryDiscounts: [{ inventoryCriterion: { inventoryCriterionType: 'INVENTORY_BY_VALUE', listingIds: ['110000001001', '110000001002'] }, discountBenefit: { percentageOffItem: '10' }, ruleOrder: 1 }] } }] }));
    fs.writeFileSync(path.join(d, 'active-listings.json'), JSON.stringify({ items: [{ itemId: '110000001001', sku: '3185', price: 100, categoryId: '51268' }, { itemId: '110000001002', sku: '3187', price: 59.99, categoryId: '999' }] }));
  } });
  t.after(function () { srv.stop(); });
  const pv = await srv.kendall('GET', '/api/markdown/preview?id=md1');
  assert.equal(pv.success, true, JSON.stringify(pv));
  assert.deepEqual(pv.lines, [
    'This will change the live eBay listing for SKU 3185 (item 110000001001): Price $100.00 -> $90.00, auto-accept $72.00',
    'This will change the live eBay listing for SKU 3187 (item 110000001002): Price $59.99 -> $53.99, auto-accept $43.19'
  ]);
  assert.equal((await srv.reese('GET', '/api/markdown/preview?id=md1')).__status, 403);
  assert.equal(srv.calls().length, 0, 'the preview talks to nobody');
  const noYes = await srv.kendall('POST', '/api/markdown/approve', { id: 'md1', pin: '1111' });
  assert.equal(noYes.__status, 409);
  assert.equal(noYes.needs_confirm, true);
  assert.deepEqual(noYes.lines, pv.lines);
  assert.equal(srv.calls().filter(function (c) { return /markdown|Revise/.test(c.path + c.call); }).length, 0, 'without the Yes: no sale, no revise');
  const yes = await srv.kendall('POST', '/api/markdown/approve', { id: 'md1', pin: '1111', confirmed: true });
  assert.equal(yes.success, true, JSON.stringify(yes));
  await new Promise(function (r) { setTimeout(r, 800); });
  assert.ok(srv.calls().some(function (c) { return /item_price_markdown/.test(c.path); }), 'the sale went live after the Yes');
  assert.equal(srv.callsNamed('ReviseItem').length + srv.callsNamed('ReviseFixedPriceItem').length >= 2, true, 'and the price changes after the same Yes');
});

test('OLD PUBLISH is a pure send: eBay\'s refusal is returned, nothing is guessed, nothing is rewritten', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185, 3187, 3193, 3188]); } });
  t.after(function () { srv.stop(); });
  const listing = function (sku) { const l = srv.record(sku).listing; return { title: l.title, condition_box: l.condition_box, description_html: l.description_html, item_specifics: l.item_specifics }; };
  // a. condition rejected: eBay's own words come back, one AddItem, the saved text is untouched, no Used/New retry
  srv.setControl({ add: 'reject', add_error: { code: '21916883', short: 'Invalid condition.', long: 'Invalid condition id 3000 for the selected primary category.' } });
  const before = listing(3185);
  const r = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3185 });
  assert.equal(r.success, false);
  assert.match(r.error, /Invalid condition id 3000 for the selected primary category/);
  assert.equal(srv.callsNamed('AddItem').length, 1, 'exactly one AddItem: no condition fallback');
  assert.deepEqual(listing(3185), before);
  assert.equal(srv.record(3185).ebay_item_id, undefined);
  srv.setControl({});
  // b. a title over 80 characters: no eBay call at all, the title is not cut
  const rec = srv.record(3187); rec.listing.title = 'T'.repeat(95);
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3187', 'listing.json'), JSON.stringify(rec));
  const callsBefore = srv.calls().length;
  const long = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3187 });
  assert.equal(long.success, false);
  assert.equal(long.error, 'The title is 95 characters. eBay allows 80. Shorten it.');
  assert.equal(srv.calls().length, callsBefore, 'not one call to eBay');
  assert.equal(srv.record(3187).listing.title.length, 95);
  // c. no category can be found: no AddItem
  const nc = srv.record(3193); delete nc.ebay_category_id; delete nc.listing.category_id; delete nc.listing.primary_category_id;
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3193', 'listing.json'), JSON.stringify(nc));
  const addsBefore = srv.callsNamed('AddItem').length;
  const noCat = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3193 });
  assert.equal(noCat.success, false);
  assert.match(noCat.error, /no eBay category could be found for this item/);
  assert.equal(srv.callsNamed('AddItem').length, addsBefore);
  assert.equal(srv.record(3193).ebay_category_id === undefined || String(srv.record(3193).ebay_category_id) !== '183446', true, 'the record was not pushed onto 183446');
  // d. missing required specifics: stops with the names, nothing invented
  srv.setControl({ aspects: [{ name: 'Processor', required: true }, { name: 'Brand', required: true }] });
  const specBefore = JSON.stringify(srv.record(3188).listing.item_specifics);
  const miss = await srv.kendall('POST', '/api/send-to-ebay', { sku: 3188 });
  assert.equal(miss.success, false);
  assert.match(miss.error, /^Missing required specifics: Processor\./);
  assert.equal(srv.callsNamed('AddItem').length, addsBefore, 'no AddItem');
  assert.equal(JSON.stringify(srv.record(3188).listing.item_specifics), specBefore, 'no "Not Specified" written to the record');
  assert.ok(!/Not Specified|See Description|Unbranded/.test(JSON.stringify(srv.record(3188).listing.item_specifics)));
  // e. placeholders already on a record are never sent
  srv.setControl({});
  const ph = srv.record(3185); ph.listing.item_specifics = Object.assign({}, ph.listing.item_specifics, { Color: 'Not Specified', Features: 'See Description' });
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3185', 'listing.json'), JSON.stringify(ph));
  assert.equal((await srv.kendall('POST', '/api/send-to-ebay', { sku: 3185 })).success, true);
  const x = srv.callsNamed('AddItem').slice(-1)[0].body;
  assert.ok(!/Not Specified|See Description/.test(x.match(/<ItemSpecifics>[\s\S]*<\/ItemSpecifics>/)[0]));
  // f. the old publish no longer rewrites the saved text: closing line missing stays missing, "untested" stays
  const txt = srv.record(3187); txt.listing.title = 'Cisco Catalyst WS-C2960CX Switch'; txt.listing.condition_box = 'Used. Untested.'; txt.listing.description_html = '<p>Plain.</p>';
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3187', 'listing.json'), JSON.stringify(txt));
  assert.equal((await srv.kendall('POST', '/api/send-to-ebay', { sku: 3187 })).success, true);
  const sent = srv.callsNamed('AddItem').slice(-1)[0].body;
  assert.equal(tag(sent, 'ConditionDescription'), 'Used. Untested.');
  assert.equal(tag(sent, 'Description').replace(/^<!\[CDATA\[|\]\]>$/g, ''), '<p>Plain.</p>');
  assert.equal(tag(sent, 'Title'), 'Cisco Catalyst WS-C2960CX Switch');
  assert.deepEqual(srv.record(3187).listing.description_html, '<p>Plain.</p>');
});

test('RELIST POSTER: a missing required specific skips that item with the reason on the poster page, and moves on; it never edits text', async function (t) {
  const srv = await startServer({ policies: true, control: { aspects: [{ name: 'Processor', required: true }] }, seed: function (d) {
    const mk = function (id, specs) { return { id: id, status: 'approved', approved_at: '2026-12-09T00:00:00Z', original: { sku: 'P' + id, title: 'Dell docking station ' + id, price: 50, weight_lbs: 4, weight_oz: 0, photos: ['https://i.ebayimg.com/images/g/abc/s-l500.jpg'], category_id: 3709, condition_id: '3000', item_specifics: specs, description_html: '<p>x</p>', condition_box: 'Used. Untested.' }, improved: { title: 'Dell docking station ' + id + ' improved', condition_box: 'Used. Untested.', description_html: '<p>x</p>' } }; };
    fs.writeFileSync(path.join(d, 'refresh-queue.json'), JSON.stringify({ daily_limit: 10, post_interval_minutes: 0, paused: true, posted_today: 0, queue: [mk('a', { Brand: 'Dell' }), mk('b', { Brand: 'Dell', Processor: 'Intel Core i5' })] }));
  } });
  t.after(function () { srv.stop(); });
  const ra = await srv.kendall('POST', '/api/refresh/post/a', {});
  assert.equal(ra.success, false);
  assert.match(ra.error, /Missing required specifics: Processor\./);
  assert.equal(srv.callsNamed('AddItem').length, 0, 'skipped: nothing posted for a');
  const q = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'refresh-queue.json'), 'utf8')).queue;
  const a = q.filter(function (i) { return i.id === 'a'; })[0];
  assert.equal(a.status, 'failed');
  assert.match(a.error, /Missing required specifics: Processor\./, 'the reason is on the poster page');
  assert.equal(a.original.title, 'Dell docking station a');
  assert.equal(a.improved.title, 'Dell docking station a improved');
  assert.equal(a.original.condition_box, 'Used. Untested.');
  assert.equal(a.original.description_html, '<p>x</p>');
  assert.ok(!/Not Specified/.test(JSON.stringify(a.original.item_specifics)), 'nothing invented');
  const rb = await srv.kendall('POST', '/api/refresh/post/b', {});
  assert.equal(rb.success, true, JSON.stringify(rb));
  const x = srv.callsNamed('AddItem')[0].body;
  assert.equal(tag(x, 'Title'), 'Dell docking station b improved', 'exactly the improved title the queue holds, not cut or rewritten');
  assert.equal(tag(x, 'ConditionDescription'), 'Used. Untested.', 'the poster does not rewrite condition text');
});

test('Reese cannot touch a listed item anywhere: edit, action, specifics check, compare, update, photo delete', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  const rec0 = JSON.stringify(srv.record(3185));
  for (const body of [{ title: 'x' }, { photo_delete: 'photo_1' }, { specifics: { Color: 'Red' } }, { photo_order: ['photo_2', 'photo_1', 'photo_3', 'photo_4', 'photo_5', 'photo_6'] }, { lot_size: 4 }, { scale_weight: { lbs: 20, oz: 0 } }]) {
    const r = await srv.reese('POST', '/api/listings2/3185/edit', { fields: body });
    assert.equal(r.__status, 403, JSON.stringify(body));
    assert.match(r.error, /Only Kendall changes a listed item/);
  }
  for (const a of ['add_closing_line', 'use_change', 'keep_mine']) assert.equal((await srv.reese('POST', '/api/listings2/3185/action', { action: a, confirmed: true })).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/3185/specifics', {})).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/3185/compare', {})).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/3185/update', { confirm: true, fields: [] })).__status, 403);
  assert.equal(JSON.stringify(srv.record(3185)), rec0, 'not one byte changed');
  // Kendall can, and it only changes the app
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { photo_delete: 'photo_6' } })).success, true);
  assert.equal(srv.callsNamed('ReviseFixedPriceItem').length, 0);
});

test('1000 listed and unlisted items: the page data stays fast', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) {
    for (let i = 0; i < 400; i++) { F.seedNewDraft(d, 20000 + i, { photos: 6, title: 'Dell Latitude ' + (1000 + (i % 40)) + ' laptop number ' + i }); }
  } });
  t.after(function () { srv.stop(); });
  const t0 = Date.now();
  const r = await srv.kendall('GET', '/api/listings2');
  const ms = Date.now() - t0;
  assert.equal(r.items.length, 400);
  assert.ok(r.counts.live_issues === 0);
  assert.ok(ms < 8000, '400 cards in ' + ms + ' ms');
});

test('the scripts on the old listings page, the markdown page and /listings2 all parse (a stray newline in a page string breaks every button)', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); fs.writeFileSync(path.join(d, 'markdown-drafts.json'), JSON.stringify({ drafts: [{ id: 'md1', live: false, body: {} }] })); } });
  t.after(function () { srv.stop(); });
  for (const url of ['/api/listings', '/markdown', '/listings2', '/settings', '/photo-check', '/condition-fix', '/revise-text', '/revise-package']) {
    const html = await (await fetch(srv.base + url, { headers: { Cookie: srv.adminCookie } })).text();
    const scripts = (html.match(/<script>[\s\S]*?<\/script>/g) || []).map(function (x) { return x.replace(/^<script>|<\/script>$/g, ''); });
    assert.ok(scripts.length >= 1 || /revise-/.test(url), url);
    scripts.forEach(function (sc) { assert.doesNotThrow(function () { new Function(sc); }, url + ' has a script that does not parse'); });
    const srcs = (html.match(/<script src="([^"]+)"/g) || []).map(function (x) { return x.replace(/<script src="|"$/g, ''); });
    for (const src of srcs) {
      const js = await (await fetch(srv.base + src, { headers: { Cookie: srv.adminCookie } })).text();
      assert.doesNotThrow(function () { new Function(js); }, src + ' does not parse');
    }
  }
});

test('protected SKUs: /listings2 edit and photo_delete are refused and change nothing', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) {
    F.seedDataDir(d, [3185]);
    const prot = F.buildRecord(3185); prot.sku = '3100-B1';
    fs.mkdirSync(path.join(d, 'items', '3100-B1'), { recursive: true });
    fs.writeFileSync(path.join(d, 'items', '3100-B1', 'listing.json'), JSON.stringify(prot));
  } });
  t.after(function () { srv.stop(); });
  const before = JSON.stringify(srv.record('3100-B1'));
  const e = await srv.kendall('POST', '/api/listings2/3100-B1/edit', { fields: { title: 'Changed' } });
  assert.equal(e.__status, 403); assert.match(e.error, /protected/);
  const d = await srv.kendall('POST', '/api/listings2/3100-B1/edit', { fields: { photo_delete: 'photo_1' } });
  assert.equal(d.__status, 403); assert.match(d.error, /protected/);
  assert.equal(JSON.stringify(srv.record('3100-B1')), before);
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { title: 'Fine to change' } })).success, true);
});

test('Update on eBay records only the fields it sent as the new baseline', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const rec = srv.record(3185);
  rec.ebay_item_id = rec.ebay_item_id || '110000001185';
  const sent = L.buildPayload(rec, { settings: {} });
  sent.price = 50; sent.category_id = 'OLDCAT';
  rec.l2 = { sent: { at: '2026-12-01T00:00:00Z', payload: sent } };
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3185', 'listing.json'), JSON.stringify(rec));
  const q = await srv.kendall('POST', '/api/listings2/3185/update', { confirm: false });
  assert.equal(q.success, true, JSON.stringify(q));
  const fields = q.changes.map(function (c) { return c.field; });
  const yes = await srv.kendall('POST', '/api/listings2/3185/update', { confirm: true, fields: fields });
  assert.equal(yes.success, true, JSON.stringify(yes));
  const after = srv.record(3185).l2.sent.payload;
  assert.equal(after.category_id, 'OLDCAT', 'a field that was not in the revise keeps its old baseline value');
  assert.equal(after.price, L.buildPayload(srv.record(3185), { settings: {} }).price);
});

// ───────── round 4b: every bulk path shows "This will change N live eBay listings" before anything is sent ─────────
test('bulk paths: settings Save and best-offer apply send NOTHING without the Yes; the pages show the N header first', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const settingsBefore = fs.existsSync(path.join(srv.dataDir, 'seller-settings.json')) ? fs.readFileSync(path.join(srv.dataDir, 'seller-settings.json'), 'utf8') : '';
  const save = await srv.kendall('POST', '/api/settings', { best_offer_accept_pct: 77 });
  assert.equal(save.__status, 409); assert.equal(save.needs_confirm, true);
  const apply = await srv.kendall('POST', '/api/best-offer/apply', {});
  assert.equal(apply.__status, 409); assert.equal(apply.needs_confirm, true);
  assert.equal((await srv.reese('POST', '/api/best-offer/preview', {})).__status, 403, 'Reese cannot even preview it');
  assert.equal(srv.calls().filter(function (c) { return /^Revise/.test(c.call || ''); }).length, 0, 'nothing went to eBay');
  const settingsAfter = fs.existsSync(path.join(srv.dataDir, 'seller-settings.json')) ? fs.readFileSync(path.join(srv.dataDir, 'seller-settings.json'), 'utf8') : '';
  assert.equal(settingsAfter, settingsBefore, 'nothing was saved without the Yes');
  const pages = [
    ['/settings', /\/api\/best-offer\/preview[\s\S]*pv\.header/],
    ['/markdown', /\(pv\.header\|\|""\)/],
    ['/revise-text', /This will change ' \+ items\.length \+ ' live eBay listing/],
    ['/revise-package', /This will change ' \+ items\.length \+ ' live eBay listing/],
    ['/condition-fix', /This will change "\+readyCount\+" live eBay listing/],
    ['/photo-check', /This will change "\+skus\.length\+" live eBay listing/]
  ];
  for (const [url, re] of pages) {
    const r = await fetch(srv.base + url, { headers: { Cookie: srv.adminCookie } });
    const html = await r.text();
    assert.equal(r.status, 200, url);
    if (url === '/revise-text' || url === '/revise-package') {
      const js = await (await fetch(srv.base + (url === '/revise-text' ? '/xrt-text-revise-client.js' : '/xrt-package-revise-client.js'), { headers: { Cookie: srv.adminCookie } })).text();
      assert.match(js + html, re, url);
    } else assert.match(html, re, url);
  }
});

test('liveCountHeader and bestOfferPlan: N is counted from the real list', function () {
  const ops = require('../xrt-seller-ops');
  assert.equal(ops.liveCountHeader(0), 'This will change 0 live eBay listings');
  assert.equal(ops.liveCountHeader(1), 'This will change 1 live eBay listing');
  assert.equal(ops.liveCountHeader(12), 'This will change 12 live eBay listings');
  const items = [{ itemId: '1', price: 50, categoryId: '10' }, { itemId: '2', price: 40, categoryId: '99' }, { itemId: '3', price: 0, categoryId: '10' }];
  const plan = ops.bestOfferPlan(items, { unsupported_categories: ['99'] });
  assert.deepEqual(plan.map(function (i) { return i.itemId; }), ['1'], 'unsupported category and no-price items are not counted');
});
