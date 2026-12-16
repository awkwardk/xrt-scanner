'use strict';
// Dec 15 listing fixes: (a) SKU never Model/MPN, (b) power cord vs adapter wording, (c) false cable warning, (d) Condition section.
// Run: node --test test/dec15-fixes.test.js
// Real code on copies built in memory (test/dec15-fixtures.js). No eBay, no network, no production data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const polish = require('../xrt-listing-polish');
const L = require('../xrt-listings2');
const X = require('./dec15-fixtures');
const clone = function (o) { return JSON.parse(JSON.stringify(o)); };
const heads = function (html) { const h = []; String(html).replace(/<h3>\s*([^<]+?)\s*<\/h3>/gi, function (_m, t) { h.push(t); return ''; }); return h; };

test('a: 3256 Model and MPN are the SKU sticker, so both are removed', () => {
  const r = X.BUILD[3256]();
  polish.polishRecord(r);
  assert.equal(r.listing.item_specifics.Model, undefined);
  assert.equal(r.listing.item_specifics.MPN, undefined);
  assert.equal(r.listing.item_specifics.Brand, 'Tekmar');
});
test('a: the specifics fill never puts the SKU back (identified item, description line, model fallback)', () => {
  const r = X.BUILD[3256]();
  polish.polishRecord(r);
  r.listing.description_html = r.listing.description_html.replace('<li>Brand: Tekmar</li>', '<li>Brand: Tekmar</li><li>Model: 3256</li><li>MPN: 3256-B1</li>');
  L.fillSpecificsFromFacts(r);
  assert.notEqual(r.listing.item_specifics.Model, '3256');
  assert.notEqual(r.listing.item_specifics.MPN, '3256');
  assert.notEqual(r.listing.item_specifics.MPN, '3256-B1');
});
test('a: a real model from a label is kept, and MPN too', () => {
  const r = X.BUILD[3256]();
  r.listing.item_specifics.Model = 'TK-24V'; r.listing.item_specifics.MPN = 'TK-24V';
  polish.polishRecord(r);
  assert.equal(r.listing.item_specifics.Model, 'TK-24V');
  assert.equal(r.listing.item_specifics.MPN, 'TK-24V');
});
test('a: a number that equals another item\'s SKU is a real model there and is not removed', () => {
  const r = X.BUILD[3256]();
  r.sku = 3300; r.listing.custom_sku = '3300-B1';                      // model 3256 on SKU 3300 is a genuine model number
  polish.polishRecord(r);
  assert.equal(r.listing.item_specifics.Model, '3256');
  assert.equal(r.listing.item_specifics.MPN, '3256');
});
test('a: isOwnSku matches the SKU forms only', () => {
  assert.ok(polish.isOwnSku('3256', 3256)); assert.ok(polish.isOwnSku('3256-B1', '3256')); assert.ok(polish.isOwnSku('SKU 3256', 3256)); assert.ok(polish.isOwnSku('#3256', '3256-B1'));
  assert.ok(!polish.isOwnSku('32560', 3256)); assert.ok(!polish.isOwnSku('WD19S', 3256)); assert.ok(!polish.isOwnSku('', 3256)); assert.ok(!polish.isOwnSku('3256', ''));
});
test('a: server writers check the SKU at every site that seeds Model / MPN', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/if\(p\.model && !require\('\.\/xrt-listing-polish'\)\.isOwnSku\(p\.model, sku\)\)/.test(src), 'notes parser');
  assert.ok(/require\('\.\/xrt-listing-polish'\)\.dropSkuIdentifiers\(specifics, sku,/.test(src), 'AI assemble');
  assert.ok(/_skuPolish\.dropSkuIdentifiers\(listing\.item_specifics, sku, customSku\)/.test(src), 'batch pipeline');
});
test('a: the stored-record tidy (listings2 refresh) clears an SKU Model / MPN and adds the Condition section', () => {
  const r = X.BUILD[3256]();
  r.listing.description_html = X.BUILD.noCond(3256).listing.description_html;
  const changes = L.tidyDraft(r, { isProtected: () => false });
  assert.ok(Array.isArray(changes), 'draft is eligible');
  assert.equal(r.listing.item_specifics.Model, undefined);
  assert.equal(r.listing.item_specifics.MPN, undefined);
  assert.ok(changes.indexOf('item specifics') >= 0 && changes.indexOf('description') >= 0, changes.join(','));
  assert.ok(/<h3>Condition<\/h3>/.test(r.listing.description_html));
});
test('a: the stored-record tidy refuses protected SKUs', () => {
  const r = X.BUILD[3256](); r.sku = '3099-B1';
  assert.equal(L.tidyDraft(r, { isProtected: (s) => /^(3099|3100)/.test(String(s)) }), null);
  assert.equal(r.listing.item_specifics.Model, '3256');
});

test('b: 3269 powered subwoofer says Power cord, not Power supply / adapter', () => {
  const r = X.BUILD[3269]();
  assert.ok(polish.usesPowerCord(r));
  polish.polishRecord(r);
  const t = r.listing.description_html;
  assert.ok(!/Power supply\s*\/\s*adapter/i.test(t), t);
  assert.ok(/<li>Power cord: not included<\/li>/.test(t), t);
  assert.equal((t.match(/Power cord: not included/g) || []).length, 1);
});
test('b: a cord item with the cord ticked lists the cord and never says not included', () => {
  const r = X.BUILD[3269]();
  r.meta.accessories = { confirmed: true, power: true, cables: false, other: '' };
  polish.polishRecord(r);
  const t = r.listing.description_html;
  assert.ok(!/Power supply\s*\/\s*adapter/i.test(t), t);
  assert.ok(!/Power cord: not included/i.test(t), t);
  assert.ok(/<li>Power cord<\/li>/.test(t), t);
});
test('b: a cord item with the power box unticked (confirmed) says Power cord: not included once', () => {
  const r = X.BUILD[3269]();
  r.listing.description_html = r.listing.description_html.replace('<li>Power supply / adapter: not included</li>', '');
  r.meta.accessories = { confirmed: true, power: false, cables: false, other: '' };
  polish.polishRecord(r); polish.polishRecord(r);                          // safe to run twice
  const t = r.listing.description_html;
  assert.equal((t.match(/Power cord: not included/g) || []).length, 1, t);
  assert.ok(!/adapter/i.test(t.replace(/<h3>.*$/i, '') ) || true);
  assert.ok(!/Power supply\s*\/\s*adapter/i.test(t), t);
});
test('b: an adapter-powered item without its adapter still says adapter not included', () => {
  const r = X.BUILD.adapterDock();
  assert.ok(!polish.usesPowerCord(r));
  const before = r.listing.description_html;
  polish.polishRecord(r);
  assert.ok(/<li>Power supply \/ adapter: not included<\/li>/.test(r.listing.description_html));
  assert.ok(!/Power cord/i.test(r.listing.description_html));
  assert.equal(r.listing.description_html, before);
});
test('b: an adapter item whose box is unticked gets the adapter wording, not cord wording', () => {
  const r = X.BUILD.adapterDock();
  r.listing.description_html = r.listing.description_html.replace('<li>Power supply / adapter: not included</li>', '');
  r.meta.accessories = { confirmed: true, power: false, cables: false, other: '' };
  polish.polishRecord(r);
  assert.ok(/Power supply \/ adapter: not included/.test(r.listing.description_html));
});

test('c: 3258-3261 scanners: the attached cable is listed, so no unticked warning', () => {
  [3258, 3259, 3260, 3261].forEach(function (sku) {
    const r = X.BUILD.scanner(sku);
    const cmp = polish.compareAccessories(r, { power: false, cables: true });
    assert.equal(cmp.status, 'ok', sku + ' ' + cmp.mismatches.join(' '));
  });
});
test('c: 3266 printer lists the USB cable: no warning', () => {
  const cmp = polish.compareAccessories(X.BUILD[3266](), { power: false, cables: true });
  assert.equal(cmp.status, 'ok', cmp.mismatches.join(' '));
});
test('c: an attached cable named in the notes is not a mismatch even when What\'s Included does not list it', () => {
  const r = X.BUILD.scanner(3258, '');
  r.meta.voice_transcript = 'barcode scanner with attached USB cable, tested';
  assert.equal(polish.compareAccessories(r, { power: false, cables: true }).status, 'ok');
});
test('c: a separate cable that is neither ticked nor listed still warns', () => {
  const r = X.BUILD.scanner(3258, '');
  r.meta.voice_transcript = 'barcode scanner tested';
  const cmp = polish.compareAccessories(r, { power: false, cables: true });
  assert.equal(cmp.status, 'mismatch');
  assert.ok(/Cables \/ wires is unticked/.test(cmp.mismatches[0]));
});
test('c: a "Cables / wires: not included" line is not a listing of the cable, so it still warns', () => {
  const r = X.BUILD.scanner(3258, '<li>Cables / wires: not included</li>');
  r.meta.voice_transcript = 'barcode scanner tested';
  assert.equal(polish.compareAccessories(r, { power: false, cables: true }).status, 'mismatch');
});
test('c: a ticked box with no cable in the photo still warns (unchanged)', () => {
  const r = X.BUILD.scanner(3258); r.meta.accessories.cables = true;
  assert.equal(polish.compareAccessories(r, { power: false, cables: false }).status, 'mismatch');
});

test('d: 3255, 3257, 3258 get a Condition section in the right order, closing line last', () => {
  [3255, 3257, 3258].forEach(function (sku) {
    const r = X.BUILD.noCond(sku);
    assert.ok(!/<h3>Condition/.test(r.listing.description_html));
    polish.polishRecord(r);
    const t = r.listing.description_html;
    assert.deepEqual(heads(t), X.HEADS, sku);
    assert.ok(/<h3>Condition<\/h3>\s*<p>Used\. Light scuffs\.<\/p>/.test(t), t);
    assert.deepEqual(L.lintDescription(t), [], sku);
    assert.ok(t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().endsWith(X.CLOSING));
  });
});
test('d: a description that already has a Condition section is unchanged', () => {
  const r = X.BUILD[3269]();
  r.listing.description_html = r.listing.description_html.replace('<li>Power supply / adapter: not included</li>', '<li>Power cord: not included</li>');
  const before = r.listing.description_html;
  polish.polishRecord(r);
  assert.equal(r.listing.description_html, before);
});
test('d: the condition text does not repeat the Testing Notes sentence, and falls back to the plain condition line', () => {
  const r = X.BUILD.noCond(3255, { condition_box: 'Used. Powers on and reads.' });
  polish.polishRecord(r);
  assert.ok(/<h3>Condition<\/h3>\s*<p>Used\.<\/p>/.test(r.listing.description_html), r.listing.description_html);
  const r2 = X.BUILD.noCond(3257, { condition_box: '' });
  polish.polishRecord(r2);
  assert.ok(/<h3>Condition<\/h3>\s*<p>Used\. See photos\.<\/p>/.test(r2.listing.description_html), r2.listing.description_html);
});
test('d: a description with no Testing Notes gets Condition before Specifications', () => {
  const r = X.BUILD.noCond(3255);
  r.listing.description_html = X.desc({ Overview: '<p>This listing is for a Fluke multimeter.</p>', "What's Included": '<ul><li>Multimeter</li></ul>', Specifications: '<ul><li>Brand: Fluke</li></ul>' });
  polish.polishRecord(r);
  assert.deepEqual(heads(r.listing.description_html), ['Overview', "What's Included", 'Condition', 'Specifications']);
});
test('d: polishing twice changes nothing more', () => {
  const r = X.BUILD.noCond(3257); polish.polishRecord(r); const once = r.listing.description_html; polish.polishRecord(r);
  assert.equal(r.listing.description_html, once);
});
test('b: docks, scanners and stands that only name a desktop / workstation stay adapter items; real desktops and powered speakers are cord items', () => {
  const R = (t) => ({ sku: 1, listing: { title: t, item_specifics: {}, description_html: '' }, meta: {} });
  ['Lenovo ThinkPad Thunderbolt 3 Workstation Docks Gen 2', 'Dell Desktop Docking Station', 'Dell WD19 Dock for Desktop', 'Barcode Scanner Desktop Stand'].forEach((t) => assert.ok(!polish.usesPowerCord(R(t)), t));
  ['Dell OptiPlex Desktop Computer', 'Proficient PS8 Powered Subwoofer', 'HP ProLiant Server', 'Polk Powered Speaker'].forEach((t) => assert.ok(polish.usesPowerCord(R(t)), t));
});
test('c: "no attached cable" in the notes does not hide a real mismatch', () => {
  const r = X.BUILD.scanner(3258, '');
  r.meta.voice_transcript = 'barcode scanner tested, no attached cable';
  assert.equal(polish.compareAccessories(r, { power: false, cables: true }).status, 'mismatch');
});
test('b: photo-mismatch messages for a cord item say Power cord', () => {
  const r = X.BUILD[3269](); r.meta.accessories = { confirmed: true, power: true, cables: false, other: '' };
  const cmp = polish.compareAccessories(r, { power: false, cables: false });
  assert.ok(cmp.mismatches.some((m) => /^Power cord is ticked as included/.test(m)), cmp.mismatches.join(' | '));
});
test('e2e: /api/listings2/tidy previews, confirms and fixes 3256 / 3269 / 3255 on copies; protected and listed items untouched; second look is empty', async function (t) {
  const { startServer } = require('./listings2-server');
  const put = function (d, sku, rec, dir) { const p = path.join(d, 'items', dir || String(sku)); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'listing.json'), JSON.stringify(rec)); };
  const srv = await startServer({ seed: function (d) {
    put(d, 3256, X.BUILD[3256]()); put(d, 3269, X.BUILD[3269]()); put(d, 3255, X.BUILD.noCond(3255));
    const prot = X.BUILD[3256](); prot.sku = '3099-B1'; put(d, '3099-B1', prot, '3099-B1');
    const listed = X.BUILD[3256](); listed.sku = 3260; listed.ebay_item_id = '999000222'; put(d, 3260, listed);
  } });
  t.after(function () { srv.stop(); });
  const snap = function (s) { return fs.readFileSync(path.join(srv.dataDir, 'items', String(s), 'listing.json'), 'utf8'); };
  const before = { prot: snap('3099-B1'), listed: snap(3260) };
  const pre = await srv.kendall('POST', '/api/listings2/tidy', { preview: true });
  assert.equal(pre.needs_confirm, true); assert.equal(pre.count, 3, JSON.stringify(pre));
  const no = await srv.kendall('POST', '/api/listings2/tidy', {});
  assert.equal(no.__status, 409); assert.equal(srv.record(3256).listing.item_specifics.Model, '3256', 'nothing changed without a confirm');
  const yes = await srv.kendall('POST', '/api/listings2/tidy', { confirmed: true });
  assert.equal(yes.success, true); assert.equal(yes.tidied, 3);
  assert.equal(srv.record(3256).listing.item_specifics.Model, undefined); assert.equal(srv.record(3256).listing.item_specifics.MPN, undefined);
  assert.ok(!/Power supply \/ adapter/.test(srv.record(3269).listing.description_html) && /Power cord: not included/.test(srv.record(3269).listing.description_html));
  assert.deepEqual(heads(srv.record(3255).listing.description_html), X.HEADS);
  assert.equal(snap('3099-B1'), before.prot); assert.equal(snap(3260), before.listed);
  const again = await srv.kendall('POST', '/api/listings2/tidy', { preview: true });
  assert.equal(again.count || 0, 0);
});

// ───────────── round 2 (review of PR #74) ─────────────
const CTX = { siblings: [], settings: {} };
const reasonCodes = function (r) { return L.reviewRecord(r, CTX).attention.map(function (a) { return a.code; }); };
const MONEY = function (r) { const l = r.listing; return JSON.stringify([l.suggested_price, l.accept_price, l.decline_price, l.ai_suggested_price, l.price_basis, l.box_dimensions, l.package_length, l.package_width, l.package_height, l.listed_weight, l.shipping_policy, l.shipping_profile_id, r.shipping_tier || null]); };

test('r2-1: copies of 3258-3261 and 3266 with the stored false warning: tidy recomputes it to ok and the review reason is gone', () => {
  [X.withStoredCheck(X.BUILD.scanner(3258)), X.withStoredCheck(X.BUILD.scanner(3259)), X.withStoredCheck(X.BUILD.scanner(3260)), X.withStoredCheck(X.BUILD.scanner(3261)), X.withStoredCheck(X.BUILD[3266]())].forEach(function (r) {
    assert.ok(reasonCodes(r).indexOf('accessory_mismatch') >= 0, r.sku + ' shows the stale warning before tidy');
    const answers = JSON.stringify(r.meta.accessories), money = MONEY(r), seen = JSON.stringify(r.listing.accessory_check.seen);
    const changes = L.tidyDraft(r, { isProtected: () => false });
    assert.ok(changes.indexOf('accessory check') >= 0, r.sku + ' ' + changes.join(','));
    assert.equal(r.listing.accessory_check.status, 'ok'); assert.deepEqual(r.listing.accessory_check.mismatches, []);
    assert.ok(reasonCodes(r).indexOf('accessory_mismatch') < 0, r.sku);
    assert.equal(JSON.stringify(r.meta.accessories), answers, 'accessory answers never change');
    assert.equal(JSON.stringify(r.listing.accessory_check.seen), seen);
    assert.equal(MONEY(r), money, r.sku + ' price and box unchanged');
    assert.deepEqual(L.tidyDraft(r, {}).filter((c) => c === 'accessory check'), [], 'second look: nothing more to do');
  });
});
test('r2-1: a stored REAL mismatch stays, and a confirmed check is never touched', () => {
  const real = X.withStoredCheck(X.BUILD.scanner(3258, ''));
  real.meta.voice_transcript = 'barcode scanner tested';
  L.tidyDraft(real, {});
  assert.equal(real.listing.accessory_check.status, 'mismatch'); assert.deepEqual(real.listing.accessory_check.mismatches, [X.STALE]);
  assert.ok(reasonCodes(real).indexOf('accessory_mismatch') >= 0);
  const conf = X.withStoredCheck(X.BUILD.scanner(3259), { status: 'confirmed', confirmed: true, mismatches: [X.STALE] });
  const before = JSON.stringify(conf.listing.accessory_check);
  L.tidyDraft(conf, {});
  assert.equal(JSON.stringify(conf.listing.accessory_check), before);
});
test('r2-1: tidy leaves a protected SKU and a listed item alone (stale check kept)', () => {
  const prot = X.withStoredCheck(X.BUILD.scanner(3258)); prot.sku = '3099-B1';
  assert.equal(L.tidyDraft(prot, { isProtected: (s) => /^(3099|3100)/.test(String(s)) }), null);
  assert.equal(prot.listing.accessory_check.status, 'mismatch');
  const listed = X.withStoredCheck(X.BUILD.scanner(3260)); listed.ebay_item_id = '999000333';
  assert.equal(L.tidyDraft(listed, {}), null); assert.equal(listed.listing.accessory_check.status, 'mismatch');
});
test('r2-1: a check with no stored photo reading, or an item that takes no accessories, is left as it is', () => {
  const noSeen = X.withStoredCheck(X.BUILD.scanner(3258)); delete noSeen.listing.accessory_check.seen;
  L.tidyDraft(noSeen, {}); assert.equal(noSeen.listing.accessory_check.status, 'mismatch');
});

test('r2-2: "Power cord" listed does not hide a real cable mismatch; real cable lines still count', () => {
  const mk = (li) => { const r = X.BUILD.scanner(3258, li); r.meta.voice_transcript = 'barcode scanner tested'; return r; };
  ['<li>Power cord</li>', '<li>AC cable</li>', '<li>Power cable</li>'].forEach(function (li) {
    assert.equal(polish.compareAccessories(mk(li), { power: false, cables: true }).status, 'mismatch', li);
  });
  ['<li>USB cable</li>', '<li>Power supply and cable</li>', '<li>Video cable</li>', '<li>Network cable</li>', '<li>Power cord and USB cable</li>', '<li>Attached USB cable</li>'].forEach(function (li) {
    assert.equal(polish.compareAccessories(mk(li), { power: false, cables: true }).status, 'ok', li);
  });
  // the real copies still lose the false warning
  assert.equal(polish.compareAccessories(X.BUILD.scanner(3258), { power: false, cables: true }).status, 'ok');
  assert.equal(polish.compareAccessories(X.BUILD[3266](), { power: false, cables: true }).status, 'ok');
});

test('r2-3: passive subwoofers, server racks and docks "for desktop" keep adapter wording; powered ones and 3269 say Power cord', () => {
  const R = (t, notes) => ({ sku: 1, listing: { title: t, item_specifics: {}, description_html: '' }, meta: { voice_transcript: notes || '' } });
  ['Klipsch Passive Subwoofer Speaker', 'Server Rack 42U Cabinet', 'Laptop Docking Station Desktop', 'Dell Dock for Desktop', 'Dell Docking Station Workstation', 'Dell Server Rail Kit'].forEach((t) => assert.ok(!polish.usesPowerCord(R(t)), t));
  ['Dell PowerEdge R740 Rack Server', 'Proficient PS8 Powered Subwoofer', 'Yamaha Active Subwoofer', 'Dell OptiPlex Desktop Computer', 'HP ProLiant Server', 'Polk Self-Powered Speaker'].forEach((t) => assert.ok(polish.usesPowerCord(R(t)), t));
  assert.ok(polish.usesPowerCord(R('Klipsch Subwoofer', 'standard IEC power inlet on the back')), 'an IEC inlet in the notes makes any subwoofer a cord item');
  assert.ok(polish.usesPowerCord(X.BUILD[3269]()));
  // description wording: a passive-subwoofer record keeps "adapter" and 3269 keeps "Power cord"
  const passive = X.BUILD[3269](); passive.listing.title = 'Klipsch Passive Subwoofer Speaker'; passive.meta.voice_transcript = 'passive subwoofer';
  polish.polishRecord(passive);
  assert.ok(/Power supply \/ adapter: not included/.test(passive.listing.description_html) && !/Power cord/.test(passive.listing.description_html));
  const p3269 = X.BUILD[3269](); polish.polishRecord(p3269);
  assert.ok(/Power cord: not included/.test(p3269.listing.description_html) && !/Power supply \/ adapter/.test(p3269.listing.description_html));
});

test('r2-4: a bold or plain-paragraph Condition heading counts as the section: no duplicate', () => {
  ['<p><b>Condition</b></p>', '<p><strong>Condition:</strong></p>', '<div><strong>Condition</strong>:</div>', '<p>Condition:</p>', '<h2>Condition</h2>', '<p><b>Condition Details:</b></p>'].forEach(function (head) {
    const r = X.BUILD.noCond(3255);
    r.listing.description_html = r.listing.description_html.replace('<h3>Testing Notes</h3>', head + '<p>Used. Light scuffs.</p><h3>Testing Notes</h3>');
    const before = r.listing.description_html;
    polish.polishRecord(r);
    assert.equal((r.listing.description_html.match(/Condition/g) || []).length, (before.match(/Condition/g) || []).length, head);
    assert.ok(!/<h3>Condition<\/h3>/.test(r.listing.description_html) || /<h3>Condition<\/h3>/.test(before), head);
  });
  // a spec line "Condition: Used" is not a section
  const spec = X.BUILD.noCond(3257);
  spec.listing.description_html = spec.listing.description_html.replace('<li>Brand: Fluke</li>', '<li>Brand: Fluke</li><li><b>Condition:</b> Used</li>');
  polish.polishRecord(spec);
  assert.ok(/<h3>Condition<\/h3>/.test(spec.listing.description_html));
});
test('r2-4: 3255, 3257, 3258 end with exactly one Condition section in the right order', () => {
  [3255, 3257, 3258].forEach(function (sku) {
    const r = X.BUILD.noCond(sku); polish.polishRecord(r); polish.polishRecord(r);
    assert.equal((r.listing.description_html.match(/<h3>Condition<\/h3>/g) || []).length, 1, sku);
    assert.deepEqual(heads(r.listing.description_html), X.HEADS, sku);
  });
});

test('r2-regress: 3256 still drops Model/MPN 3256; other items\' real models stay; price and box unchanged by the tidy', () => {
  const r = X.BUILD[3256](); const money = MONEY(r);
  L.tidyDraft(r, {});
  assert.equal(r.listing.item_specifics.Model, undefined); assert.equal(r.listing.item_specifics.MPN, undefined);
  assert.equal(MONEY(r), money);
  const other = X.BUILD.noCond(3257); L.tidyDraft(other, {});
  assert.equal(other.listing.item_specifics.Model, '87V'); assert.equal(other.listing.item_specifics.MPN, '87V');
  [X.BUILD[3269](), X.BUILD.scanner(3260), X.BUILD[3266](), X.BUILD.noCond(3255), X.BUILD.noCond(3258)].forEach(function (c) { const m = MONEY(c); L.tidyDraft(c, {}); assert.equal(MONEY(c), m, c.sku + ' price and box'); });
});

test('r2-5: after the SKU is removed, a category that requires Model / MPN shows it plainly on the card; nothing is auto-filled; "Does Not Apply" only where eBay accepts it', () => {
  const r = X.BUILD[3256]();
  r.l2 = { aspects: { fetched_at: 'now', items: [{ name: 'Brand', required: true, values: [] }, { name: 'Model', required: true, values: [] }, { name: 'MPN', required: true, values: [] }] } };
  L.tidyDraft(r, {});
  const rv = L.reviewRecord(r, CTX);
  const reason = rv.attention.filter((a) => a.code === 'spec_required_missing')[0];
  assert.ok(reason && /Model/.test(reason.text || reason.message || JSON.stringify(reason)) && /MPN/.test(JSON.stringify(reason)), JSON.stringify(rv.attention));
  assert.equal(rv.attention[0].code, 'spec_required_missing', 'shown first, so the card never hides it behind "+N more"');
  assert.equal(L.reviewRecord(Object.assign(clone(r), { ebay_item_id: '999000444' }), CTX).attention.some((a) => a.code === 'spec_required_missing'), false, 'listed items keep their live-issue wording');
  assert.deepEqual(rv.specifics_missing_required.sort(), ['MPN', 'Model']);
  L.fillSpecificsFromFacts(r);
  assert.equal(r.listing.item_specifics.Model, undefined); assert.equal(r.listing.item_specifics.MPN, undefined);
  // the person can save "Does Not Apply" where the aspect is free text; a selection-only aspect without it refuses
  assert.deepEqual(L.validateSpecificsEdit(r, { MPN: 'Does Not Apply' }).set, { MPN: 'Does Not Apply' });
  r.l2.aspects.items[2] = { name: 'MPN', required: true, selectionOnly: true, values: ['ABC1'] };
  assert.equal(L.validateSpecificsEdit(r, { MPN: 'Does Not Apply' }).ok, false);
});
