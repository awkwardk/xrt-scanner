'use strict';
// The photo stand (wooden swivel board / turntable / lazy Susan every item is photographed on) is never part of the item.
// The writer prompts say so, and a deterministic net strips it from what the AI wrote when the notes do not say it is sold.
// Covers 3264 (vial holder "mounted on a wooden base"), 3228 ("mounted on a wooden board Mounting bolts with nuts"), 3196 ("wooden base platform"),
// the first generation (voice intake), Regenerate, item specifics, the saved Included list, and what must NOT be stripped.
// Run: node --test test/photo-base-ignore.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const F = require('./listings2-fixtures');
const polish = require('../xrt-listing-polish');
const { startServer } = require('./listings2-server');

const WOODBASE = /wood(?:en)?\s+(?:\w+\s+)?(?:base|board|platform|stand|turntable)|lazy\s+susan|swivel/i;
function rec(sku, notes, listing, extra) {
  return Object.assign({ sku: sku, meta: { notes: notes || '', quantity: 1, grade: 'B' }, listing: Object.assign({ title: 'Glass Vial Holder Rack 12 Slot', condition_id: 3000, suggested_price: 40, quantity: 1, is_lot: false, lot_quantity: 1, item_specifics: { Brand: 'Unbranded', Type: 'Vial Holder' } }, listing) }, extra || {});
}
function money(r) { const l = r.listing; return JSON.stringify([l.suggested_price, l.avg_sold_price, l.price_low, l.price_high, l.accept_price, l.decline_price, l.quantity, l.is_lot, l.lot_quantity, l.condition_id, l.selected_box, l.package_dimensions, l.shipping_policy, l.listed_weight, r.quantity, r.condition_id]); }

// ───────────── the net, on records shaped like what the writer saved ─────────────
test('3264: vial holder notes with no base: no wooden base or board text is left anywhere', function () {
  const r = rec(3264, 'glass vial holder 12 slots clean no cracks', {
    description_html: '<h3>Overview</h3><p>This glass vial holder is mounted on a wooden base.</p><h3>What\'s Included</h3><ul><li>Glass vial holder</li><li>Wooden base platform</li></ul>' +
      '<h3>Condition</h3><p>Light scuffs. The holder sits on a wooden swivel board.</p><h3>Testing Notes</h3><p>Not applicable.</p><h3>Specifications</h3><ul><li>Slots: 12</li></ul><p>Please see pictures for condition and what\'s included. Only the items shown are included.</p>',
    condition_box: 'Used. Glass vial holder with 12 slots mounted on a wooden base. Light scuffs.',
    item_specifics: { Brand: 'Unbranded', Features: 'Wooden base platform, 12 Slots', Type: 'Vial Holder' }
  }, { l2: { included: ['Glass vial holder', 'Wooden base platform', 'Wooden swivel board'] } });
  polish.polishRecord(r);
  const all = JSON.stringify(r);
  assert.ok(!WOODBASE.test(all), 'no stand text anywhere: ' + all);
  assert.ok(/12 slots/i.test(r.listing.condition_box), 'the real facts in that sentence stay: ' + r.listing.condition_box);
  assert.ok(/Glass vial holder/.test(r.listing.description_html) && /Slots: 12/.test(r.listing.description_html));
  assert.ok(/<h3>Overview<\/h3><p>[^<]+<\/p>/.test(r.listing.description_html), 'Overview is refilled, never an empty heading: ' + r.listing.description_html.slice(0, 160));
  assert.deepEqual(r.l2.included, ['Glass vial holder']);
  assert.equal(r.listing.item_specifics.Features, '12 Slots');
  assert.match(r.listing.description_html, /Please see pictures for condition/);
});

test('3228: "mounted on a wooden board Mounting bolts with nuts" with no such note: the board phrase goes', function () {
  const r = rec(3228, 'steel bracket works', { title: 'Steel Mounting Bracket Assembly', description_html: '<h3>What\'s Included</h3><ul><li>Bracket mounted on a wooden board Mounting bolts with nuts</li><li>Power cord</li></ul>' });
  polish.polishRecord(r);
  assert.ok(!/wooden board/i.test(r.listing.description_html), r.listing.description_html);
  assert.match(r.listing.description_html, /<li>Power cord<\/li>/);
  assert.match(r.listing.description_html, /<li>Bracket/);
});

test('3196: "wooden base platform" in the description, the specifics and the Included list', function () {
  const r = rec(3196, 'tested works', { description_html: '<ul><li>Wooden base platform</li><li>Control box</li></ul>', item_specifics: { 'Included Components': ['Wooden base platform', 'Control box'] } }, { l2: { included: ['Control box', 'Wooden base platform'] } });
  polish.polishRecord(r);
  assert.ok(!WOODBASE.test(JSON.stringify(r)), JSON.stringify(r));
  assert.deepEqual(r.listing.item_specifics['Included Components'], ['Control box']);
  assert.deepEqual(r.l2.included, ['Control box']);
});

test('notes that say the base is sold: the text is kept (also from a Regenerate fix note)', function () {
  const html = '<p>Glass vial holder mounted on a wooden base with 12 slots.</p><ul><li>Wooden base platform</li></ul>';
  const a = rec(3264, 'vial holder comes with wooden display base', { description_html: html, item_specifics: { Features: 'Wooden base platform' } });
  polish.polishRecord(a);
  assert.ok(a.listing.description_html.startsWith(html)); assert.equal(a.listing.item_specifics.Features, 'Wooden base platform');
  const b = rec(3264, 'vial holder', { description_html: html });
  polish.polishRecord(b, 'it does come with the wooden display base, say so');
  assert.ok(b.listing.description_html.startsWith(html), 'a regenerate note counts as notes');
  const c = rec(3264, 'vial holder', { description_html: html });
  polish.polishRecord(c);
  assert.ok(!WOODBASE.test(c.listing.description_html), 'same text, no note: stripped: ' + c.listing.description_html);
});

test('notes that say the board is only the photo stand do not keep it', function () {
  const r = rec(3264, 'vial holder. the wooden board is just the photo stand, not included', { description_html: '<p>Glass vial holder with 12 slots mounted on a wooden board.</p>' });
  polish.polishRecord(r);
  assert.ok(!/wooden board/i.test(r.listing.description_html), r.listing.description_html);
});

test('"wooden case", "walnut wood grain finish" and other real wood stay exactly as written', function () {
  const html = '<h3>Overview</h3><p>Vintage radio in a wooden case.</p><h3>Condition</h3><p>Walnut wood grain finish with light wear. The wooden cabinet has no cracks. Wood frame, wooden handle, wooden shelf and a cutting board.</p><ul><li>Wooden case</li><li>Walnut wood grain finish</li></ul>';
  const r = rec(3300, 'radio works', { title: 'Radio Wooden Case Walnut Finish', description_html: html, condition_box: 'Used. Wooden case, walnut wood grain finish.', item_specifics: { Material: 'Wood', Color: 'Walnut', Features: 'Wooden case' } });
  const before = JSON.stringify(r);
  polish.stripPhotoStand(r);
  assert.equal(JSON.stringify(r), before);
  assert.equal(polish.cutStandFromHtml(html, {}), html);
});

test('the stand\'s mounting bolts go with it, unless the notes mention bolts; a real swivel base is kept', function () {
  const html = '<ul><li>Bracket mounted on a wooden board Mounting bolts with nuts</li><li>Power cord</li></ul>';
  const a = rec(3228, 'steel bracket works', { description_html: html });
  polish.polishRecord(a);
  assert.ok(a.listing.description_html.startsWith('<ul><li>Bracket</li><li>Power cord</li></ul>'), a.listing.description_html);
  const b = rec(3228, 'steel bracket works, comes with 4 bolts and nuts', { description_html: html });
  polish.polishRecord(b);
  assert.ok(b.listing.description_html.startsWith('<ul><li>Bracket Mounting bolts with nuts</li><li>Power cord</li></ul>'), 'bolts the notes mention stay; only the board goes: ' + b.listing.description_html);
  const arm = rec(3304, 'works', { title: 'Dual Monitor Arm Desk Mount', description_html: '<p>Includes a swivel base and a gas spring arm.</p><ul><li>Swivel base</li></ul>' });
  polish.polishRecord(arm);
  assert.match(arm.listing.description_html, /swivel base and a gas spring arm/); assert.match(arm.listing.description_html, /<li>Swivel base<\/li>/);
  const sits = rec(3305, 'works', { title: 'Glass Vial Holder', description_html: '<p>Glass vial holder with 12 slots mounted on a swivel stand.</p>' });
  polish.polishRecord(sits);
  assert.ok(!/swivel/i.test(sits.listing.description_html), sits.listing.description_html);
  const tagged = polish.cutStandFromHtml('<ul><li><b>Included:</b> wooden base</li></ul>', {});
  assert.ok(!/wooden base/i.test(tagged) && !/<b>Included:<\/b><\/li>/.test(tagged), 'a label with nothing left is not kept: ' + tagged);
});

test('ordinary copy that only sounds close is never touched (metal base, wood cabinet, circuit board, wood finish, board game ...)', function () {
  const keep = ['Mounted on a metal base plate with rubber feet.', 'Comes with a metal stand.', 'Sits on a desk or shelf.', 'Includes a wooden handle and a plastic base.',
    'Wooden speaker cabinet with removable grille.', 'Circuit board is clean, no burn marks.', 'Wood and metal construction.', 'Board game set with wooden pieces.',
    'Wooden cutting board included.', 'Mounted on a wall bracket.', 'Attached to a steel base.', 'Hardwood finish base unit', 'The turntable spins at 33 and 45 rpm.',
    'Wooden display case', 'Pine wood base color', 'Wood grain pattern on the platform', 'Wooden chess board', 'Dual monitor stand with swivel base'];
  keep.forEach(function (k) {
    assert.equal(polish.cutStandFromHtml('<p>' + k + '</p>', {}), '<p>' + k + '</p>', k);
    assert.equal(polish.cutStandFromHtml('<ul><li>' + k + '</li></ul>', {}), '<ul><li>' + k + '</li></ul>', k);
  });
});

test('a listing that is about a stand or a record player turntable is left alone', function () {
  const stand = rec(3301, 'works', { title: 'Wooden Stand For Speakers Pair', description_html: '<ul><li>Wooden stand</li></ul>' });
  polish.polishRecord(stand); assert.match(stand.listing.description_html, /Wooden stand/);
  const tt = rec(3302, 'works', { title: 'Technics Turntable Record Player', description_html: '<p>Direct drive turntable. It sits on a turntable platter with a strobe dot ring.</p>' });
  polish.polishRecord(tt); assert.match(tt.listing.description_html, /turntable platter/);
  const lazy = rec(3303, 'works', { title: 'Spice Rack', description_html: '<p>Sold with a wooden lazy Susan.</p>' });
  polish.polishRecord(lazy); assert.ok(!/lazy susan/i.test(lazy.listing.description_html));
});

test('a sentence with other facts keeps them; a quantity in it stays; the title loses "mounted on wooden board"', function () {
  const r = rec(3264, 'three glass vial holders', { title: 'Lot of 3 Glass Vial Holders Mounted on Wooden Board', is_lot: true, lot_quantity: 3, quantity: 1,
    description_html: '<p>Lot of 3 glass vial holders, each mounted on a wooden base.</p><p>The rack holds 12 vials and is mounted on a wooden base.</p>' });
  const before = money(r);
  polish.polishRecord(r);
  assert.equal(r.listing.title, 'Lot of 3 Glass Vial Holders');
  assert.match(r.listing.description_html, /Lot of 3 glass vial holders\./);
  assert.match(r.listing.description_html, /The rack holds 12 vials\./);
  assert.ok(!WOODBASE.test(r.listing.description_html));
  assert.equal(money(r), before, 'price, quantity, lot count, condition and box fields are untouched');
});

test('the net never touches price, box, quantity, condition, weight or SKU fields', function () {
  const r = rec(3264, 'vial holder', { description_html: '<p>Sits on a wooden base.</p>', selected_box: '12x9x4 box', package_dimensions: '12x9x4', listed_weight: 3, avg_sold_price: 55, price_low: 30, price_high: 70, accept_price: 35, decline_price: 25, shipping_policy: 'Ground' });
  const keep = JSON.parse(JSON.stringify(r)); delete keep.listing.description_html;
  polish.polishRecord(r);
  const after = JSON.parse(JSON.stringify(r)); delete after.listing.description_html;
  assert.deepEqual(after, keep);
});

test('identify "includes" text loses the board entry only', function () {
  assert.equal(polish.cleanIncludesText('vial holder, wooden swivel board, power cord', 'works'), 'vial holder, power cord');
  assert.equal(polish.cleanIncludesText('vial holder, wooden base', 'comes with wooden base'), 'vial holder, wooden base');
  assert.equal(polish.cleanIncludesText('USB cable, wooden case', ''), 'USB cable, wooden case');
});

test('the rule is in every writer and identify prompt (not only under "included")', function () {
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const sys = SRC.slice(SRC.indexOf('function buildListingSystemPrompt('), SRC.indexOf('function regenerateListing('));
  assert.ok(sys.indexOf('polish.PHOTO_STAND_RULE') > 0 && sys.indexOf('polish.PHOTO_STAND_RULE') < sys.indexOf('PHOTO ANALYSIS'), 'the rule leads the writer system prompt');
  assert.ok(/mounted on, attached to, sitting on/.test(polish.PHOTO_STAND_RULE) && /lazy Susan/.test(polish.PHOTO_STAND_RULE));
  for (const where of ["req.url==='/api/identify-item'", 'function voiceIdentifyFromPhotos(', 'expert electronics appraiser', 'Carefully examine ALL photos']) {
    const at = SRC.indexOf(where); assert.ok(at > 0, where);
    assert.ok(/PHOTO_STAND_RULE|photo stand/.test(SRC.slice(at, at + 4500)), 'prompt near "' + where + '" carries the rule');
  }
  assert.ok(/PHOTO STAND/.test(polish.accessoryPrompt({})), 'the first-photo accessory reader gets it too');
  const regen = SRC.slice(SRC.indexOf('function regenerateListing('), SRC.indexOf('function regenerateListing(') + 3500);
  assert.ok(regen.indexOf("sysLines.push('', polish.PHOTO_STAND_RULE)") > regen.indexOf('Also address this feedback'), 'Regenerate repeats the rule AFTER the seller feedback');
});

// ───────────── through the real server ─────────────
const LEAK_DESC = '<h3>Overview</h3><p>This glass vial holder is mounted on a wooden base.</p><h3>What\'s Included</h3><ul><li>Glass vial holder</li><li>Wooden base platform</li><li>Mounting bolts with nuts on a wooden board</li></ul>' +
  '<h3>Condition</h3><p>Light scuffs.</p><h3>Testing Notes</h3><p>Not applicable.</p><h3>Specifications</h3><ul><li>Slots: 12</li></ul>';
const LEAK = JSON.stringify({ title: 'Glass Vial Holder Rack 12 Slot', condition_box: 'Used. Light scuffs. Holder mounted on a wooden base.', description_html: LEAK_DESC, suggested_price: 40, avg_sold_price: 40, price_low: 30, price_high: 50, item_name: 'Glass Vial Holder', brand: 'Unbranded', model: '', item_specifics: { Brand: 'Unbranded', Type: 'Vial Holder', Features: 'Wooden base platform, 12 Slots' } });
const jpeg = function (n) { const b = Buffer.alloc(n || 400, 7); b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF; return b.toString('base64'); };
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
const aiBodies = function (srv) { return srv.calls().filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n'); };

test('Regenerate (/listings2) on a 3264-like draft: the AI repeats the leak, the saved copy has no board; the prompt carries the rule last', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: LEAK } },
    seed: function (d) { F.seedDataDir(d, [3185]); const f = path.join(d, 'items', '3185', 'listing.json'); const r = JSON.parse(fs.readFileSync(f, 'utf8')); r.meta.notes = 'glass vial holder 12 slots'; fs.writeFileSync(f, JSON.stringify(r)); } });
  t.after(function () { srv.stop(); });
  const before = srv.record(3185).listing;
  const out = await srv.kendall('POST', '/api/listings2/3185/regenerate', { notes: 'mention the 12 slots' });
  assert.equal(out.success, true, JSON.stringify(out).slice(0, 300));
  const saved = srv.record(3185);
  assert.ok(!WOODBASE.test(saved.listing.description_html + ' ' + saved.listing.condition_box + ' ' + JSON.stringify(saved.listing.item_specifics)), saved.listing.description_html);
  assert.match(saved.listing.description_html, /Glass vial holder/); assert.match(saved.listing.description_html, /Light scuffs/);
  assert.deepEqual(saved.listing.item_specifics, before.item_specifics, 'Regenerate keeps the saved specifics');
  const body = aiBodies(srv);
  assert.ok(/PHOTO STAND/.test(body));
  assert.ok(body.lastIndexOf('PHOTO STAND') > body.indexOf('Also address this feedback'), 'rule comes after the seller feedback in the regenerate prompt');
  assert.equal(saved.listing.condition_id, before.condition_id);
});

test('Regenerate with a note that says the base comes with it: the AI text is kept', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: LEAK } },
    seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const out = await srv.kendall('POST', '/api/listings2/3185/regenerate', { notes: 'comes with wooden display base' });
  assert.equal(out.success, true);
  assert.match(srv.record(3185).listing.description_html, /Wooden base platform/);
});

test('first generation (voice intake) on a 3264-like item: the saved listing has no board text', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: LEAK } } });
  t.after(function () { srv.stop(); });
  const res = await srv.kendall('POST', '/api/fast-submit', { transcript: 'glass vial holder twelve slots grade B clean no cracks 3 lbs 12x9x4', shelf: 'G4', condition_id: 3000, photos: [1, 2, 3, 4, 5, 6].map(function (i) { return jpeg(300 + i); }) });
  assert.equal(res.success, true, JSON.stringify(res));
  const sku = res.sku; let r = null;
  for (let i = 0; i < 80; i++) { await sleep(250); try { r = srv.record(sku); if (r && r.listing && r.listing.title) break; } catch (e) {} }
  assert.ok(r && r.listing, 'a listing was written');
  const text = r.listing.description_html + ' ' + r.listing.condition_box + ' ' + JSON.stringify(r.listing.item_specifics);
  assert.ok(!WOODBASE.test(text), text);
  assert.match(r.listing.description_html, /Glass vial holder/);
  assert.ok((aiBodies(srv).match(/PHOTO STAND/g) || []).length >= 2, 'the identify step and the writer both carry the rule');
});

// ───────────── round 2: keep real wooden parts, cut only the stand, no broken text ─────────────
const cut = function (html, opts) { return polish.cutStandFromHtml(html, opts || {}); };
const p = function (t) { return '<p>' + t + '</p>'; };

test('a. a real wooden base / plinth on a lamp, clock, sculpture or speaker stays', function () {
  assert.equal(cut(p('Brass table lamp with wooden base and fabric shade.')), p('Brass table lamp with wooden base and fabric shade.'));
  assert.equal(cut(p('Desk clock with wooden base.')), p('Desk clock with wooden base.'));
  assert.equal(cut(p('The sculpture rests on a wooden plinth.')), p('The sculpture rests on a wooden plinth.'));
  assert.equal(cut(p('Bookshelf speaker on a wooden stand.')), p('Bookshelf speaker on a wooden stand.'));
  assert.equal(cut('<ul><li>Brass lamp with wooden base</li><li>Wooden pedestal</li></ul>'), '<ul><li>Brass lamp with wooden base</li><li>Wooden pedestal</li></ul>');
  // through the record: a lamp whose title names the wooden base is left whole
  const r = rec(3400, 'lamp works', { title: 'Brass Table Lamp With Wooden Base', description_html: p('Brass lamp mounted on a wooden base.') });
  polish.polishRecord(r); assert.match(r.listing.description_html, /mounted on a wooden base/);
});

test('b. "base station", docking and charging bases are never matched', function () {
  assert.equal(cut(p('The laptop sits in a wooden base station.')), p('The laptop sits in a wooden base station.'));
  assert.equal(cut(p('Phone is mounted on a wooden base station.')), p('Phone is mounted on a wooden base station.'));
  assert.equal(cut(p('Includes charging base and docking base.')), p('Includes charging base and docking base.'));
  assert.equal(cut('<ul><li>Charging base</li><li>Wooden base station</li></ul>'), '<ul><li>Charging base</li><li>Wooden base station</li></ul>');
});

test('c. an appliance turntable plate stays', function () {
  assert.equal(cut(p('The microwave includes a wooden turntable plate.')), p('The microwave includes a wooden turntable plate.'));
  assert.equal(cut('<ul><li>Wooden turntable</li></ul>'), '<ul><li>Wooden turntable</li></ul>');
  assert.equal(cut(p('Includes glass turntable and roller ring.')), p('Includes glass turntable and roller ring.'));
});

test('d. "display base" stays', function () {
  assert.equal(cut(p('Comes with a wooden display base and acrylic cover.')), p('Comes with a wooden display base and acrylic cover.'));
  assert.equal(cut('<ul><li>Wooden display base</li></ul>'), '<ul><li>Wooden display base</li></ul>');
});

test('e. only the stand part of an accessory list goes; the other items stay', function () {
  assert.equal(cut(p('Includes power cord and wooden base.')), p('Includes power cord.'));
  assert.equal(cut(p('Includes power cord, remote and wooden base.')), p('Includes power cord, remote.'));
  assert.equal(cut(p('Power cord, wooden base, remote.')), p('Power cord, remote.'));
  assert.equal(cut(p('Includes wooden base and power cord.')), p('Includes power cord.'));
  assert.equal(cut(p('Includes a wooden base.')), '');
  assert.equal(cut('<ul><li>Power cord, wooden base, remote</li></ul>'), '<ul><li>Power cord, remote</li></ul>');
  assert.equal(cut('<ul><li>Included: wooden base</li><li>Remote</li></ul>'), '<ul><li>Remote</li></ul>');
});

test('f. no stray commas, "and" or "which" after a cut', function () {
  assert.equal(cut(p('The holder, mounted on its wooden base, holds 12 vials.')), p('The holder holds 12 vials.'));
  assert.equal(cut(p('The holder holds 12 vials, which is mounted on a wooden base.')), p('The holder holds 12 vials.'));
  assert.equal(cut(p('Tested, and mounted on a wooden board, with a USB cable.')), p('Tested, with a USB cable.'));   // round 4: one comma stays unless a verb follows
  assert.equal(cut('<ul><li>Power cord, wooden base, remote</li></ul>').indexOf(',,'), -1);
  const spec = rec(3401, 'works', { item_specifics: { Included: 'Power cord, Wooden base, Remote', Features: 'Wooden base platform' } });
  polish.stripPhotoStand(spec);
  assert.equal(spec.listing.item_specifics.Included, 'Power cord, Remote'); assert.equal(spec.listing.item_specifics.Features, undefined);
  [p('Light scuffs, mounted on a wooden board, tested.'), p('It was mounted on a wooden board and tested, and works.')].forEach(function (h) {
    const o = cut(h); assert.ok(!/,\s*,|,\s*\.|\band\s*\.|\bwhich\s*[.,]|\band\s*,/.test(o) && !/wooden board/.test(o), o);
  });
});

test('g. notes protect the base: "only the wooden base included", "oak base included"; a negated note does not', function () {
  const leak = p('Vial holder mounted on a wooden base.') + '<ul><li>Wooden base platform</li></ul>';
  ['only the wooden base included', 'just the wooden base platform is included', 'oak base included', 'walnut display stand included', 'comes with a pine base'].forEach(function (note) {
    assert.equal(polish.noteMentionsStand(note), true, note);
    const r = rec(3402, note, { description_html: leak }); polish.stripPhotoStand(r); assert.equal(r.listing.description_html, leak, note);
  });
  ['wooden board is not included', 'the wooden base is only for photos', 'without the wooden base', 'ignore the wooden board'].forEach(function (note) {
    assert.equal(polish.noteMentionsStand(note), false, note);
  });
  assert.equal(polish.noteMentionsStand('walnut wood grain finish, wooden case'), false);
});

test('h. relist refresh uses the saved notes of the item', async function (t) {
  const seed = function (notes) {
    return function (d) {
      F.seedDataDir(d, [3185]);
      const dir = path.join(d, 'items', '3264'); fs.mkdirSync(dir, { recursive: true });
      const r = F.buildRecord(3185); r.sku = 3264; r.listing.custom_sku = '3264'; r.meta.notes = notes; fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(r));
      fs.writeFileSync(path.join(d, 'refresh-queue.json'), JSON.stringify({ daily_limit: 10, post_interval_minutes: 5, paused: false, last_post_date: null, posted_today: 0, last_post_time: null,
        queue: [{ id: 'r1', status: 'pending', original: { item_id: '1', custom_sku: '3264', title: 'Glass Vial Holder', price: 40, condition_id: 3000, item_specifics: { Brand: 'X' }, photos: [] } }] }));
    };
  };
  const run = async function (notes) {
    const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: LEAK } }, seed: seed(notes) });
    try {
      const out = await srv.kendall('POST', '/api/refresh/generate/r1', { notes: '' });
      assert.equal(out.success, true, JSON.stringify(out).slice(0, 200));
      return JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'refresh-queue.json'), 'utf8')).queue[0].improved;
    } finally { srv.stop(); }
  };
  const stripped = await run('glass vial holder twelve slots');
  assert.ok(!WOODBASE.test(stripped.description_html), stripped.description_html);
  assert.match(stripped.description_html, /Glass vial holder/);
  const kept = await run('vial holder comes with the wooden base platform included');
  assert.match(kept.description_html, /Wooden base platform/, 'the saved notes say it is sold: kept');
});

test('3264 / 3228 / 3196 stay stripped; wooden case, wood grain finish, cabinet unchanged', function () {
  assert.equal(cut(p('This glass vial holder is mounted on a wooden base.')), '');
  assert.equal(cut('<ul><li>Bracket mounted on a wooden board Mounting bolts with nuts</li></ul>'), '<ul><li>Bracket</li></ul>');
  assert.equal(cut('<ul><li>Mounting bolts with nuts on a wooden board</li><li>Power cord</li></ul>'), '<ul><li>Power cord</li></ul>');
  assert.equal(cut('<ul><li>Wooden base platform</li><li>Control box</li></ul>'), '<ul><li>Control box</li></ul>');
  assert.equal(cut(p('The unit sits on a wooden swivel stand.')), '');
  assert.equal(cut(p('Sold with a lazy Susan.')), '');
  assert.equal(cut(p('Housed in a wooden case. Walnut wood grain finish. Wooden cabinet.')), p('Housed in a wooden case. Walnut wood grain finish. Wooden cabinet.'));
});

test('the writer prompt still lets a real wooden part of the item be described', function () {
  assert.match(polish.PHOTO_STAND_RULE, /clearly part of the item itself \(a lamp, clock, sculpture or speaker\)/);
});

test('bug hunt: relative clauses, capital letters, "and" commas, bare entries by section, lazy Susan items, trailing periods', function () {
  assert.equal(cut(p('Unit is attached to a wooden base which holds the vials.')), p('Unit is attached to a wooden base which holds the vials.'), 'unsure: stays');
  assert.equal(cut(p('Screwed onto a wooden platform, the unit weighs 5 lbs and holds 12 vials.')), p('The unit weighs 5 lbs and holds 12 vials.'));
  assert.equal(cut(p('Includes remote, wooden base, and power cord.')), p('Includes remote and power cord.'));
  assert.equal(cut('<ul><li>Lamp, wooden base, shade</li></ul>'), '<ul><li>Lamp, wooden base, shade</li></ul>');
  assert.equal(cut('<h3>Specifications</h3><ul><li>Wooden base</li></ul>'), '<h3>Specifications</h3><ul><li>Wooden base</li></ul>', 'a plain "Wooden base" under Specifications is part of a spec');
  assert.equal(cut('<h3>What\'s Included</h3><ul><li>Wooden base.</li><li>Remote.</li></ul>'), '<h3>What\'s Included</h3><ul><li>Remote.</li></ul>', 'under Included, with a trailing period');
  const lazy = rec(3403, 'spice rack', { title: 'Lazy Susan Spice Rack 12 Jars', description_html: p('Lazy Susan spice rack with 12 jars.') });
  polish.polishRecord(lazy); assert.match(lazy.listing.description_html, /Lazy Susan spice rack/);
});

// ───────────── round 3: real lamp / clock / statue bases, broken text, lists, notes, empty lists ─────────────
const viaRecord = function (title, notes, html, extra) {
  const r = rec(3500, notes || 'works', Object.assign({ title: title, description_html: html }, extra || {}));
  polish.polishRecord(r);
  return r.listing.description_html;
};

test('1. a lamp, clock, statue, trophy or speaker keeps its wooden base, stand and plinth (through polishRecord)', function () {
  [['Brass Table Lamp', 'The lamp is mounted on a wooden base.'],
    ['Mantel Clock', 'The mantel clock is mounted on a wooden base with brass feet.'],
    ['Bronze Statue Figurine', 'The statue is mounted on a wooden base.'],
    ['Gold Trophy', 'The trophy is mounted on a wooden base.'],
    ['Brass Table Lamp', 'Includes wooden base and lamp shade.'],
    ['Bronze Sculpture', 'The statue is attached to a wooden plinth.'],
    ['Bookshelf Speaker Pair', 'Each speaker is bolted to a wooden stand.']].forEach(function (c) {
    const out = viaRecord(c[0], 'works', '<h3>Overview</h3><p>' + c[1] + '</p>');
    assert.ok(out.indexOf('<p>' + c[1] + '</p>') >= 0, c[0] + ': ' + out);
  });
  // the text itself names the item, no title or notes help
  assert.equal(cut(p('The statue is mounted on a wooden base.')), p('The statue is mounted on a wooden base.'));
  assert.equal(cut(p('The sculpture is attached to a wooden plinth.')), p('The sculpture is attached to a wooden plinth.'));
  // the notes name it
  // changed on purpose (round 4): a lamp word in the notes alone no longer makes it a real item; the title head noun or the sentence subject must name it
  assert.equal(viaRecord('Vintage Piece', 'brass lamp works', p('The piece is mounted on a wooden base.')).indexOf('mounted on a wooden base'), -1);
  // What's Included entry and the identify "includes" text
  assert.match(viaRecord('Brass Table Lamp', 'works', '<h3>What\'s Included</h3><ul><li>Wooden base</li><li>Lamp shade</li></ul>'), /<li>Wooden base<\/li><li>Lamp shade<\/li>/);
  assert.equal(polish.cleanIncludesText('lamp, wooden base', 'works', 'Brass Table Lamp'), 'lamp, wooden base');
  assert.equal(polish.cleanIncludesText('lamp, wooden base', 'works'), 'lamp, wooden base', 'the list itself names the lamp');
  assert.equal(polish.cleanIncludesText('vial holder, wooden base platform', 'works', 'Glass Vial Holder'), 'vial holder');
  // still stripped: the photo board wording on those items, and 3264 / 3228 / 3196
  assert.ok(!/lazy susan/i.test(viaRecord('Brass Table Lamp', 'works', p('The lamp sits on a lazy Susan with a brass finial.'))));
  assert.equal(cut(p('This glass vial holder is mounted on a wooden base.')), '');
  assert.equal(cut('<ul><li>Bracket mounted on a wooden board Mounting bolts with nuts</li></ul>'), '<ul><li>Bracket</li></ul>');
  assert.equal(cut('<ul><li>Wooden base platform</li><li>Control box</li></ul>'), '<ul><li>Control box</li></ul>');
});

test('2. no broken text after a cut: the verb, the subject, brackets, semicolons and a leading "and" are cleaned or the sentence goes', function () {
  const cases = [
    ['The holder is mounted on a wooden base and has 12 slots.', 'The holder has 12 slots.'],
    ['It was mounted on a wooden board and tested, and works.', 'It was tested, and works.'],
    ['The holder has 12 slots, and it is mounted on a wooden base.', 'The holder has 12 slots.'],
    ['Vial holder (mounted on a wooden base) with 12 slots.', 'Vial holder with 12 slots.'],
    ['The holder is mounted on a wooden base; it has 12 slots.', 'It has 12 slots.'],
    ['The holder is mounted on a wooden base, and the slots are clean.', 'The slots are clean.'],
    ['The unit is mounted on a wooden base, tested and clean.', 'The unit is tested and clean.'],
    ['Mounted on wooden base and includes power cord.', 'Includes power cord.'],
    ['Unit mounted on a wooden board - tested.', 'Tested.'],
    ['The holder is bolted to a wooden board, and works.', 'The holder works.'],
    ['The unit, which is mounted on a wooden base, has 12 slots.', 'The unit has 12 slots.'],
    ['Light scuffs. The holder is mounted on a wooden base and has 12 slots. Clean.', 'Light scuffs. The holder has 12 slots. Clean.'],
    ['The holder is screwed onto a wooden platform and includes a power cord.', 'The holder includes a power cord.']];
  cases.forEach(function (c) { assert.equal(cut(p(c[0])), p(c[1]), c[0]); });
  // sentences with no clean result go whole; nothing is left stray
  ['The holder is mounted on a wooden base.', 'It is mounted on a wooden base so it can be displayed.', 'The item is on a wooden swivel board.',
    'The rack, mounted on a wooden base and holding 12 vials, is clean.', 'Mounted on a wooden base.'].forEach(function (t) { assert.equal(cut(p(t)), '', t); });
  const all = cases.map(function (c) { return cut(p(c[0])); }).join(' ');
  assert.ok(!/\(\s*\)|,\s*,|;\s*[.;]|\b(?:and|or|but)\s*[.,;]|<p>\s*(?:and|or|but)\b|\b(?:it|and|which)\s*\./i.test(all), all);
  // in a saved record, through polishRecord
  const out = viaRecord('Glass Vial Holder', 'works', '<h3>Overview</h3><p>Glass vial holder.</p><h3>Condition</h3><p>The holder is mounted on a wooden base and has 12 slots. Vial holder (mounted on a wooden base) with 12 slots.</p>');
  assert.match(out, /The holder has 12 slots\. Vial holder with 12 slots\./);
});

test('3. lists: only the stand item goes, in paragraphs, list entries and specifics; "Lamp, wooden base, shade" stays', function () {
  assert.equal(cut(p('Power cord, wooden base.')), p('Power cord.'));
  assert.equal(cut(p('Includes wooden base, remote.')), p('Includes remote.'));
  assert.equal(cut(p('Power cord and wooden base.')), p('Power cord.'));
  assert.equal(cut('<ul><li>Power cord and wooden base</li></ul>'), '<ul><li>Power cord</li></ul>');
  assert.equal(cut(p('Power cord; wooden base; remote.')), p('Power cord; remote.'));
  assert.equal(cut(p('Includes cable, wooden base, and adapter.')), p('Includes cable and adapter.'));
  assert.equal(cut(p('Lamp, wooden base, shade')), p('Lamp, wooden base, shade'));
  assert.equal(cut('<ul><li>Lamp, wooden base, shade</li></ul>'), '<ul><li>Lamp, wooden base, shade</li></ul>');
  const s = rec(3501, 'works', { item_specifics: { Included: 'Power cord and wooden base', Accessories: 'Remote, wooden base' } });
  polish.stripPhotoStand(s);
  assert.equal(s.listing.item_specifics.Included, 'Power cord'); assert.equal(s.listing.item_specifics.Accessories, 'Remote');
  const lamp = rec(3502, 'works', { title: 'Brass Lamp', item_specifics: { Included: 'Lamp shade, wooden base' } });
  polish.stripPhotoStand(lamp); assert.equal(lamp.listing.item_specifics.Included, 'Lamp shade, wooden base');
});

test('4. notes: a negation counts only when it is about the base itself', function () {
  ['not tested, wooden base included', 'does not power on, oak base included', 'no power cord, wooden base included', 'never tested. wooden base included',
    'only the wooden base included', 'not tested and wooden base included', 'oak base included'].forEach(function (n) {
    assert.equal(polish.noteMentionsStand(n), true, n);
    const r = rec(3503, n, { description_html: p('Vial holder mounted on a wooden base with 12 slots.') }); polish.stripPhotoStand(r);
    assert.match(r.listing.description_html, /wooden base/, 'kept: ' + n);
  });
  ['wooden base not included', 'no wooden base', 'without the wooden base', 'the wooden base is only for photos', 'ignore the wooden board', 'wooden board is not included'].forEach(function (n) {
    assert.equal(polish.noteMentionsStand(n), false, n);
  });
});

test('empty lists: a list that loses every entry is removed (3264)', function () {
  assert.equal(cut('<h3>What\'s Included</h3><ul><li>Wooden base platform</li></ul><h3>Condition</h3><p>Clean.</p>'), '<h3>What\'s Included</h3><h3>Condition</h3><p>Clean.</p>');
  const out = viaRecord('Glass Vial Holder', 'vial holder', '<h3>Overview</h3><p>Glass vial holder.</p><h3>What\'s Included</h3><ul><li>Wooden base platform</li></ul><h3>Condition</h3><p>Clean.</p>');
  assert.ok(!/<ul>\s*<\/ul>/.test(out) && !/What's Included/.test(out), out);
  const kept = '<ul><li>A</li></ul><ol></ol>';
  assert.equal(cut(kept), kept, 'html the net did not change is returned as it was');
});

test('round 3: nothing near pricing, boxes, quantity, lot count or condition changes', function () {
  const r = rec(3504, 'vial holder', { description_html: p('The holder is mounted on a wooden base and has 12 slots.'), is_lot: true, lot_quantity: 3, quantity: 2, selected_box: '12x9x4', avg_sold_price: 55, suggested_price: 40, condition_id: 3000 });
  const keep = JSON.parse(JSON.stringify(r)); delete keep.listing.description_html;
  polish.stripPhotoStand(r);
  const after = JSON.parse(JSON.stringify(r)); delete after.listing.description_html;
  assert.deepEqual(after, keep);
});

// ───────────── round 4: photo wording in notes, strict real-item test, clean results kept, leftover text, lamp on a board ─────────────
const body = function (html) { return html.replace(/\n<h3>Condition[\s\S]*$/, ''); };

test('R4-1. notes that call the base / board a photo stand or prop never protect it', function () {
  ['just the photo stand, wooden board', 'photo stand only, wooden board', 'photo stand, wooden base', 'wooden board is the photo prop', 'wooden base, just for photos', 'the wooden board is only for the photos'].forEach(function (n) {
    assert.equal(polish.noteMentionsStand(n), false, n);
  });
  const r = rec(3600, 'just the photo stand, wooden board', { title: 'Glass Vial Holder', description_html: p('The holder is mounted on a wooden base and has 12 slots.') + '<ul><li>Wooden base platform</li></ul>' });
  polish.stripPhotoStand(r);
  assert.ok(!/wooden/i.test(r.listing.description_html), r.listing.description_html);
  // still protecting
  assert.equal(polish.noteMentionsStand('not tested, wooden base included'), true);
  assert.equal(polish.noteMentionsStand('wooden base not included'), false);
  assert.equal(polish.noteMentionsStand('no wooden base'), false);
});

test('R4-2. a lamp / clock / globe word elsewhere does not make it a real item (head noun of the title, or the sentence subject)', function () {
  const leak = p('The holder is mounted on a wooden base and has 12 slots.') + '<ul><li>Wooden base platform</li></ul>';
  const a = viaRecord('Glass Vial Holder', 'photo taken under lamp light', leak);
  assert.ok(!/wooden/i.test(a), 'notes with "lamp light": ' + a);
  assert.match(a, /The holder has 12 slots\./);
  const b = viaRecord('Phone Stand Alarm Clock Holder', 'works', p('The phone stand is mounted on a wooden base.'));
  assert.ok(!/wooden/i.test(b), 'title head noun is Holder: ' + b);
  const c = viaRecord('Desk Organizer', 'globe is missing from shelf', p('The organizer is mounted on a wooden base and has 12 slots.'));
  assert.ok(!/wooden/i.test(c), 'notes with "globe": ' + c);
  assert.match(c, /The organizer has 12 slots\./);
  // the real ones still keep it
  ['Brass Table Lamp', 'Mantel Clock', 'Bronze Statue Figurine', 'Gold Trophy', 'Bookshelf Speaker Pair', 'Lot of 2 Brass Table Lamps', 'Brass Lamp Used Working'].forEach(function (t) {
    assert.match(viaRecord(t, 'works', p('The piece is mounted on a wooden base.')), /mounted on a wooden base/, t);
  });
  assert.equal(cut(p('The statue is mounted on a wooden base.')), p('The statue is mounted on a wooden base.'), 'sentence subject');
  assert.equal(cut(p('The phone stand is mounted on a wooden base.')), '', 'sentence subject is a stand');
  // the three SKUs still strip
  assert.equal(cut(p('This glass vial holder is mounted on a wooden base.')), '');
  assert.equal(cut('<ul><li>Bracket mounted on a wooden board Mounting bolts with nuts</li></ul>'), '<ul><li>Bracket</li></ul>');
  assert.equal(cut('<ul><li>Wooden base platform</li><li>Control box</li></ul>'), '<ul><li>Control box</li></ul>');
});

test('R4-3. sentences with a clean result are cut, not dropped', function () {
  [['The holder which is mounted on a wooden base holds 12 vials.', 'The holder holds 12 vials.'],
    ['The bracket that is mounted on a wooden board has four holes.', 'The bracket has four holes.'],
    ['The holder is mounted on a wooden base and it has 12 slots.', 'It has 12 slots.'],
    ['The holder is mounted on the wooden base and the power cord is included.', 'The power cord is included.']].forEach(function (c) {
    assert.equal(cut(p(c[0])), p(c[1]), c[0]);
  });
});

test('R4-4. no leftover words: "powers on", "turns on", "for the photo", commas around a cut', function () {
  [['The unit is mounted on a wooden board and powers on.', 'The unit powers on.'],
    ['The device is mounted on a wooden base and turns on.', 'The device turns on.'],
    ['Item mounted on a wooden board for the photo, includes power cord.', 'Item includes power cord.'],
    ['Mounted on a wooden board for photos, tested.', 'Tested.'],
    ['Light scuffs, mounted on a wooden board, tested.', 'Light scuffs, tested.'],
    ['The holder, mounted on its wooden base, holds 12 vials.', 'The holder holds 12 vials.']].forEach(function (c) {
    assert.equal(cut(p(c[0])), p(c[1]), c[0]);
  });
  assert.equal(cut('<ul><li>Vial holder, mounted on a wooden base, 12 slots</li></ul>'), '<ul><li>Vial holder, 12 slots</li></ul>');
  // ordinary text that ends in a small word is never trimmed
  ['The unit powers on.', 'The device turns on.', 'The holder has 12 slots with.'].forEach(function (t) { assert.equal(cut(p(t)), p(t), t); });
});

test('R4-5. a lamp on a wooden board keeps it unless the text says photo, lazy Susan, turntable or swivel', function () {
  assert.match(viaRecord('Brass Table Lamp', 'works', p('The lamp is mounted on a wooden board.')), /The lamp is mounted on a wooden board\./);
  ['The lamp is mounted on a wooden board for the photo.', 'The lamp sits on a lazy Susan.', 'The lamp is mounted on a wooden swivel board.', 'The lamp is mounted on a wooden turntable.', 'The lamp is on a photo stand.'].forEach(function (t) {
    assert.equal(viaRecord('Brass Table Lamp', 'works', p(t)).indexOf('lamp is'), -1, t);
  });
  // a vial holder's board still goes
  assert.equal(cut(p('The holder is mounted on a wooden board.')), '');
});

test('R4: normal listings with no wooden base come back byte for byte; money, box, quantity, lot and condition fields untouched', function () {
  const normal = ['<h3>Overview</h3><p>This listing is for a Dell Latitude 5520 laptop.</p><h3>What\'s Included</h3><ul><li>Laptop</li><li>Power adapter, power cord</li></ul><h3>Condition</h3><p>Light scuffs on the lid. The base has a small dent. The board inside was tested, and the laptop powers on.</p><h3>Specifications</h3><ul><li>Base station: none</li><li>Mounted on a metal bracket</li></ul>',
    '<p>Sold as a lot of 3. Each unit is mounted on a steel plate, tested and clean. Includes cable, remote and stand.</p>',
    '<p>The motherboard is attached to the base, which holds the drive. Board game included. Wood grain finish.</p>'];
  normal.forEach(function (h) { assert.equal(cut(h), h); });
  const r = rec(3601, 'works', { description_html: p('The holder is mounted on a wooden base and has 12 slots.'), is_lot: true, lot_quantity: 3, quantity: 2, selected_box: '12x9x4', avg_sold_price: 55, suggested_price: 40, condition_id: 3000 });
  const keep = JSON.parse(JSON.stringify(r)); delete keep.listing.description_html;
  polish.stripPhotoStand(r);
  const after = JSON.parse(JSON.stringify(r)); delete after.listing.description_html;
  assert.deepEqual(after, keep);
});

// ───────────── round 5: relative clauses, ", and" after a cut, missing comma, speaker stands (23fbe1f results kept) ─────────────
test('R5-1. a whole ", which / that is mounted ..." clause is cut and its own verb stays', function () {
  [['The holder, which is mounted on a wooden base and has 12 slots, is clean.', 'The holder has 12 slots, is clean.'],
    ['The unit, which is mounted on a wooden board and tested, works.', 'The unit is tested, works.'],
    ['The rack which is mounted on a wooden board and holds 24 slots is clean.', 'The rack holds 24 slots is clean.'],
    ['Glass vial holder, which is mounted on a wooden board, with 12 slots.', 'Glass vial holder with 12 slots.'],
    ['The holder which is mounted on a wooden base, holds 12 vials.', 'The holder holds 12 vials.'],
    ['The holder, which is mounted on a wooden base, is clean.', 'The holder is clean.'],
    ['The holder that is mounted on a wooden base is clean.', 'The holder is clean.'],
    ['The unit, which is mounted on a wooden base and powers on, is clean.', 'The unit powers on, is clean.'],
    ['The holder, which is mounted on a wooden base; tested.', 'The holder is tested.'],
    ['The holder, which is mounted on a wooden base and has 12 slots.', 'The holder has 12 slots.']].forEach(function (c) {
    const out = cut(p(c[0]));
    assert.equal(out, p(c[1]), c[0]);
    assert.ok(!/\band has\b|\band tested\b|\band holds\b|wooden/i.test(out), out);
  });
  assert.equal(cut(p('The holder that is mounted on a wooden base.')), '', 'nothing clean is left: the sentence goes');
  assert.equal(cut(p('The unit, which sits on a wooden board, has 12 slots.')), p('The unit, which sits on a wooden board, has 12 slots.'));
});

test('R5-2. no comma is left before "and" when it only separated the cut clause', function () {
  [['Includes the unit, which is mounted on a wooden board, and a power cord.', 'Includes the unit and a power cord.'],
    ['The unit, which is mounted on a wooden board, and the remote are included.', 'The unit and the remote are included.'],
    ['The holder, mounted on a wooden base, and the cable are included.', 'The holder and the cable are included.'],
    ['Includes the holder, which is mounted on a wooden base, and the remote.', 'Includes the holder and the remote.'],
    ['Clean, mounted on a wooden board, and works.', 'Clean and works.']].forEach(function (c) { assert.equal(cut(p(c[0])), p(c[1]), c[0]); });
  assert.equal(cut(p('The holder, which is mounted on a wooden base, and it has 12 slots.')), p('The holder, and it has 12 slots.'), 'a new clause keeps its comma');
});

test('R5-3. a comma stays after a one-word or finished-adjective lead before the verb', function () {
  assert.equal(cut(p('Tested, mounted on a wooden board, powers on.')), p('Tested, powers on.'));
  assert.equal(cut(p('Light scuffs, mounted on a wooden board, tested.')), p('Light scuffs, tested.'));
  assert.equal(cut(p('Tested, and mounted on a wooden board, with a USB cable.')), p('Tested, with a USB cable.'));
  assert.equal(cut(p('The holder, mounted on its wooden base, holds 12 vials.')), p('The holder holds 12 vials.'));
});

test('R5-4. speaker stands / monitor stands are not the speaker: their wooden base is the photo stand', function () {
  const s = p('Speaker stands mounted on a wooden base.');
  ['Speaker Stand Pair', 'Monitor Stand', 'Phone Stand'].forEach(function (t) { assert.equal(viaRecord(t, 'works', s), '', t); });
  assert.equal(cut(p('Each speaker stand is bolted to a wooden base.')), '');
  // real speakers / lamps keep theirs
  assert.match(viaRecord('Speaker Pair', 'works', s), /wooden base/);
  assert.match(viaRecord('Brass Table Lamp', 'works', p('The lamp, which is mounted on a wooden base, works.')), /which is mounted on a wooden base/);
  assert.match(viaRecord('Mantel Clock', 'works', p('The statue stands on a wooden base.')), /wooden base/);
});

test('R5-5. found in the bug hunt: "mounted ... and the remote are included" keeps the subject; "which is bolted to ... tested" keeps its verb', function () {
  assert.equal(cut(p('The holder mounted on a wooden base and the remote are included.')), p('The holder and the remote are included.'));
  assert.equal(cut(p('The unit which is bolted to a wooden base tested.')), p('The unit is tested.'));
  assert.equal(cut(p('The holder is mounted on a wooden base and the power cord is included.')), p('The power cord is included.'));
});
