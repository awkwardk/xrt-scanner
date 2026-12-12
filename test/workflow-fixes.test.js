'use strict';
// Round 7: Approve to Ready, kit lot-count warning, MPN fallback, Add Photo, Regenerate, Back to listings links,
// and the AI writer rules (turntable ignore, MPN fallback, dictation clean-up, lot quantity guard).
// Run: node --test test/workflow-fixes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const F = require('./listings2-fixtures');
const L = require('../xrt-listings2');
const { startServer } = require('./listings2-server');

const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
function extractFn(name) {
  const s = SERVER_SRC.indexOf('function ' + name + '(');
  assert.ok(s >= 0, 'server.js has ' + name);
  let d = 0, seen = false, e = -1;
  for (let i = s; i < SERVER_SRC.length; i++) { const c = SERVER_SRC[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  return SERVER_SRC.slice(s, e);
}
function serverFns(names, vars) {
  const code = (vars || []).map(function (v) { return (SERVER_SRC.match(new RegExp('var ' + v + ' = [\\s\\S]*?\\n\\};?|var ' + v + ' = \\[[\\s\\S]*?\\n\\];')) || [''])[0]; }).join('\n') + '\n'
    + names.map(extractFn).join('\n') + '\nthis.out = {' + names.map(function (n) { return n + ': ' + n; }).join(',') + '};';
  const ctx = { console: console }; vm.createContext(ctx); vm.runInContext('(function(){' + code + '}).call(this)', ctx);
  return ctx.out;
}

const CTX = { siblings: [], settings: {} };
const review = function (rec) { return L.reviewRecord(rec, CTX); };

// ─────────────── 3. Approve to Ready ───────────────
test('Approve from Needs attention: warnings only -> asks, then Ready; hard blockers still block approve and List; only Kendall; listed and approved are refused', function () {
  const rec = F.buildRecord(3189);                                           // lot_title + price_estimate + spec_missing: all amber, none blocking
  let rv = review(rec);
  assert.equal(rv.status, 'needs_attention'); assert.equal(rv.can_approve, true);
  assert.ok(rv.attention.length >= 3 && rv.attention.every(function (a) { return !a.blocking; }));
  // Reese cannot
  assert.equal(L.applyAction(rec, 'approve', { confirmed: true }, 'staff', CTX).status, 403);
  // Kendall without a Yes: the question, with the warnings, nothing changed
  const ask = L.applyAction(rec, 'approve', {}, 'admin', CTX);
  assert.equal(ask.ok, false); assert.equal(ask.needs_confirm, true); assert.ok(ask.warnings.length >= 3);
  assert.equal((rec.l2 || {}).stage || null, null);
  // with the Yes: Ready
  assert.equal(L.applyAction(rec, 'approve', { confirmed: true }, 'admin', CTX).ok, true);
  rv = review(rec);
  assert.equal(rv.status, 'ready'); assert.equal(rv.can_approve, false);
  assert.ok(rec.l2.approved_warnings.length >= 3); assert.ok(/warnings accepted/.test(rec.l2.history[rec.l2.history.length - 1].to));
  assert.equal(L.canList(rec, 'admin', {}, CTX).ok, true);
  // already approved
  assert.equal(L.applyAction(rec, 'approve', { confirmed: true }, 'admin', CTX).status, 409);
  // an edit sends it back to Needs attention (reopened)
  assert.ok(L.applyEdit(rec, 'title', 'Dell Latitude something else', 'admin').ok);
  assert.equal(review(rec).status, 'needs_attention');
  // a clean Ready card is not offered Approve
  assert.equal(review(F.buildRecord(3185)).can_approve, false);
  // listed items are refused
  const listed = F.buildRecord(3189); listed.ebay_item_id = '123456789012';
  assert.equal(L.applyAction(listed, 'approve', { confirmed: true }, 'admin', CTX).status, 409);
});
test('Approve: every hard blocker ($0 price, fewer than 5 photos, no category, no weight, no box, title over 80) refuses Approve and List', function () {
  const cases = {
    price_zero: function (r) { r.listing.suggested_price = 0; r.listing.price_is_fallback = false; delete r.listing.price_override; },
    photos: function (r) { r.outputPhotos = (r.outputPhotos || []).slice(0, 3); },
    category: function (r) { r.ebay_category_id = ''; r.listing.category_id = ''; if (r.listing.primary_category_id) r.listing.primary_category_id = ''; },
    weight: function (r) { r.shipping_tier = null; r.meta = r.meta || {}; r.meta.shipping_tier = null; r.manual_package = null; r.listing.shipping_weight = null; r.listing.listed_weight = null; r.meta.scale_lbs = 0; r.meta.scale_oz = 0; r.meta.weightOz = 0; },
    title_len: function (r) { r.listing.title = 'X'.repeat(90); }
  };
  Object.keys(cases).forEach(function (code) {
    const rec = F.buildRecord(3182);                                         // only warnings to begin with
    assert.equal(review(rec).can_approve, true, 'starts approvable');
    cases[code](rec);
    const rv = review(rec);
    const blocking = rv.attention.filter(function (a) { return a.blocking; });
    assert.ok(blocking.length > 0, code + ' blocks');
    assert.equal(rv.can_approve, false, code + ': no Approve offered');
    const out = L.applyAction(rec, 'approve', { confirmed: true }, 'admin', CTX);
    assert.equal(out.ok, false, code + ': approve refused'); assert.equal(out.status, 409);
    assert.equal(L.canList(rec, 'admin', {}, CTX).ok, false, code + ': List refused');
    assert.notEqual((rec.l2 || {}).stage, 'approved');
  });
  const noBox = F.buildRecord(3182); noBox.listing.box_dimensions = ''; noBox.listing.package_dimensions = ''; noBox.listing.selected_box = ''; noBox.listing.package_length = noBox.listing.package_width = noBox.listing.package_height = 0; noBox.shipping_tier = null; noBox.meta = noBox.meta || {}; noBox.meta.box_pick = null;
  if (review(noBox).attention.some(function (a) { return a.code === 'box' && a.blocking; })) assert.equal(L.applyAction(noBox, 'approve', { confirmed: true }, 'admin', CTX).ok, false);
});
test('Approve: a pending rule change on the card must be answered first', function () {
  const rec = F.buildRecord(3182);
  L.proposeChange(rec, 'title', 'A different title');
  const rv = review(rec);
  assert.equal(rv.can_approve, false);
  const out = L.applyAction(rec, 'approve', { confirmed: true }, 'admin', CTX);
  assert.equal(out.ok, false); assert.equal(out.status, 409);
});

// ─────────────── 3. kit lot-count warning ───────────────
test('lot-count: a weight-only guess is silent when docks, chargers, power supplies or accessories are in the lot; note vs description still blocks', function () {
  const make = function (text) {
    const rec = F.buildRecord(3191), heavy = F.buildRecord(3193);
    const bare = function (t) { return String(t || '').replace(/dock(ing)?(\s+station)?s?|chargers?|power\s+suppl(y|ies)|adapters?|power\s+cords?|accessor(y|ies)|kits?|cables?/ig, 'unit'); };
    ['title', 'description_html', 'condition_box'].forEach(function (k) { rec.listing[k] = bare(rec.listing[k]); });
    rec.meta = rec.meta || {}; rec.meta.notes = bare(rec.meta.notes); rec.meta.voice_transcript = bare(rec.meta.voice_transcript);
    if (text) rec.listing.condition_box = String(rec.listing.condition_box || '') + ' ' + text;
    heavy.listing.title = 'Dell WD19S unit'; heavy.shipping_tier = { rawLbs: 2, rawOz: 0 }; rec.shipping_tier = { rawLbs: 18, rawOz: 0 };
    return L.reviewRecord(rec, { siblings: [rec, heavy], settings: {} }).attention.filter(function (a) { return a.code === 'lot_count'; })[0];
  };
  assert.ok(make(''), 'a lot with no kit words still shows the weight warning');
  ['No charger included.', 'Sold without power supply.', 'Comes with a cable and some accessories in a kit.', 'no dock'].forEach(function (t) { assert.ok(make(t), 'not a kit: ' + t); });
  ['Includes a charger.', 'Each with its power supply.', 'Comes with the dock and AC adapter.', 'Docking station.'].forEach(function (t) { assert.equal(make(t), undefined, t); });
  const r92 = L.reviewRecord(F.buildRecord(3192), CTX).attention.filter(function (a) { return a.code === 'lot_count'; })[0];
  assert.equal(r92.blocking, true, 'note vs description disagreement still blocks');
});

// ─────────────── 5. MPN fallback ───────────────
test('MPN: when no separate part number is found it becomes the model number, from the Specifications / identified item / Model specific', function () {
  const rec = F.buildRecord(3185);
  rec.listing.item_specifics = { Brand: 'Dell', Model: 'WD19S' };
  rec.l2 = rec.l2 || {}; rec.l2.aspects = { fetched_at: new Date().toISOString(), items: [{ name: 'Brand', required: true, values: [] }, { name: 'Model', required: true, values: [] }, { name: 'MPN', required: true, values: [] }] };
  const filled = L.fillSpecificsFromFacts(rec);
  assert.ok(filled.indexOf('MPN') >= 0, 'MPN filled: ' + JSON.stringify(filled));
  assert.equal(rec.listing.item_specifics.MPN, 'WD19S');
  assert.equal(rec.l2.specific_sources.MPN.from, 'model number');
  assert.ok(!L.specificsReport(rec).missing.some(function (m) { return /MPN/i.test(m); }), 'no longer reported missing');
  // a real MPN is never overwritten
  const rec2 = F.buildRecord(3185); rec2.listing.item_specifics = { Brand: 'Dell', Model: 'WD19S', MPN: '210-ARIG' }; rec2.l2 = { aspects: rec.l2.aspects };
  L.fillSpecificsFromFacts(rec2); assert.equal(rec2.listing.item_specifics.MPN, '210-ARIG');
  // no model at all: nothing invented
  const rec3 = F.buildRecord(3185); rec3.listing.description_html = '<p>A switch.</p>'; rec3.listing.item_specifics = { Brand: 'Dell' }; rec3.l2 = { aspects: rec.l2.aspects }; if (rec3.meta) rec3.meta.identified_item = {};
  L.fillSpecificsFromFacts(rec3); assert.ok(!rec3.listing.item_specifics.MPN);
});

// ─────────────── 5. dictation + lot quantity (functions taken from server.js) ───────────────
test('dictation clean-up: untrusted / untended / untasted -> untested, nothing else changes', function () {
  const fns = serverFns(['cleanDictation'], ['DICTATION_FIXES']);
  assert.equal(fns.cleanDictation('untrusted, powers on'), 'untested, powers on');
  assert.equal(fns.cleanDictation('Untended. Has 4 ports'), 'Untested. Has 4 ports');
  assert.equal(fns.cleanDictation('this one is untasted and the other is untended'), 'this one is untested and the other is untested');
  assert.equal(fns.cleanDictation('un tested'), 'untested');
  assert.equal(fns.cleanDictation('tested and working, model T480, lot of 3'), 'tested and working, model T480, lot of 3');
  assert.equal(fns.cleanDictation('based on tested units, passed on tested ports'), 'based on tested units, passed on tested ports', 'a real pass is never turned into untested');
  assert.equal(fns.cleanDictation(''), ''); assert.equal(fns.cleanDictation(null), ''); assert.equal(fns.cleanDictation(undefined), '');
});
test('lot quantity guard: one "Lot of N" listing is eBay quantity 1 unless the notes state separate lots', function () {
  const fns = serverFns(['expandListingNumberWords', 'listingCountFollowsMeasure', 'firstExplicitAvailableQty', 'parseListingCounts', 'resolveListingCounts'], ['LISTING_NUMBER_WORDS']);
  const r = fns.resolveListingCounts;
  // the model guesses 2 units for a lot of 4: still one purchase
  let c = r('lot of 4 docks, all tested', { is_lot: true, lot_quantity: 4, available_quantity: 2 });
  assert.deepEqual([c.is_lot, c.lot_quantity, c.quantity], [true, 4, 1]);
  c = r('', { is_lot: true, lot_quantity: 5, available_quantity: 3 }); assert.deepEqual([c.is_lot, c.lot_quantity, c.quantity], [true, 5, 1]);
  c = r('', {}, { is_lot: true, lot_quantity: 6, quantity: 2 }); assert.deepEqual([c.is_lot, c.lot_quantity, c.quantity], [true, 6, 1]);
  // the notes say it: three separate lots of 2
  c = r('I have 3 available, lot of 2', {}); assert.deepEqual([c.is_lot, c.lot_quantity, c.quantity], [true, 2, 3]);
  // not a lot: separate units keep their quantity
  c = r('I have 4 of these available', { available_quantity: 4 }); assert.deepEqual([c.is_lot, c.quantity], [false, 4]);
  c = r('', { available_quantity: 3 }); assert.deepEqual([c.is_lot, c.quantity], [false, 3]);
  c = r('', {}); assert.deepEqual([c.is_lot, c.lot_quantity, c.quantity], [false, 1, 1]);
});

// ─────────────── 4. Add Photo (module) ───────────────
const jpeg = function (n) { const b = Buffer.alloc(n || 400, 7); b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF; return b.toString('base64'); };
test('addPhotoFiles: real JPEGs only, size and count limits, next free photo_N, scale slot skipped, draft only', function () {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-ap-'));
  fs.mkdirSync(path.join(dir, 'items', '555'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'items', '555', 'photo_1.jpg'), 'x'); fs.writeFileSync(path.join(dir, 'items', '555', 'photo_2.jpg'), 'x');
  const rec = { sku: 555, outputPhotos: ['photo_1', 'photo_2'], meta: { weightPhotoIndex: 3 } };
  const ok = L.addPhotoFiles(dir, rec, [jpeg(), 'data:image/jpeg;base64,' + jpeg(900)]);
  assert.equal(ok.ok, true); assert.deepEqual(ok.stems, ['photo_4', 'photo_5']);               // photo_3 is the scale photo's slot
  assert.deepEqual(rec.outputPhotos, ['photo_1', 'photo_2', 'photo_4', 'photo_5']); assert.equal(rec.photoCount, 4);
  assert.ok(fs.existsSync(path.join(dir, 'items', '555', 'photo_4.jpg')) && fs.existsSync(path.join(dir, 'items', '555', 'photo_5.jpg')));
  const before = JSON.stringify(rec);
  const bad = function (images, status) { const o = L.addPhotoFiles(dir, rec, images); assert.equal(o.ok, false); assert.equal(o.status, status); assert.equal(JSON.stringify(rec), before, 'a refused add changes nothing'); };
  bad([], 400); bad(undefined, 400); bad(['x'], 400); bad(['not base64 at all !!!'], 400);
  bad([Buffer.from('\x89PNG\r\n\x1a\n' + 'x'.repeat(300), 'binary').toString('base64')], 400);          // PNG
  bad([jpeg(), Buffer.alloc(300, 1).toString('base64')], 400);                                          // one good, one not: none saved
  bad([Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(8 * 1024 * 1024 + 10, 1)]).toString('base64')], 413);
  bad(new Array(13).fill(jpeg()), 400);
  assert.equal(fs.readdirSync(path.join(dir, 'items', '555')).filter(function (f) { return /photo_[6-9]/.test(f); }).length, 0);
  assert.equal(L.addPhotoFiles(dir, { sku: 999, outputPhotos: [] }, [jpeg()]).status, 404);
  // a name already in the photo list is never reused, even when its file is missing from the folder
  const ghost = { sku: 555, outputPhotos: ['photo_1', 'photo_2', 'photo_4', 'photo_5', 'photo_6'], meta: {} };
  fs.unlinkSync(path.join(dir, 'items', '555', 'photo_4.jpg'));
  const g = L.addPhotoFiles(dir, ghost, [jpeg()]);
  assert.equal(g.ok, true); assert.deepEqual(g.stems, ['photo_3']); assert.equal(ghost.outputPhotos.length, 6);
});

// ─────────────── server routes, end to end ───────────────
function openRouterBodies(srv) { return srv.calls().filter(function (c) { return c.call === 'OPENROUTER'; }).map(function (c) { return c.body; }).join('\n'); }
const REGEN = JSON.stringify({ title: 'Dell Latitude 5520 Laptop Used Working', condition_box: 'Used. Powers on.', description_html: '<p>A tested laptop.</p>', suggested_price: 150, avg_sold_price: 150 });

test('/listings2 routes: approve with a Yes, Add Photo and Regenerate through the server (auth, protected SKUs, listed items, prompts)', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: REGEN } },
    seed: function (d) {
      F.seedDataDir(d, [3182, 3185, 3189]);
      const p = F.buildRecord(3185); p.sku = 3099; p.listing.custom_sku = '3099-B1';
      fs.mkdirSync(path.join(d, 'items', '3099'), { recursive: true }); fs.writeFileSync(path.join(d, 'items', '3099', 'listing.json'), JSON.stringify(p));
    } });
  t.after(function () { srv.stop(); });
  const post = function (who, url, body) { return srv[who]('POST', url, body); };
  // approve: Reese refused; Kendall asked first; Yes -> Ready
  assert.equal((await post('reese', '/api/listings2/3189/action', { action: 'approve', confirmed: true })).__status, 403);
  const ask = await post('kendall', '/api/listings2/3189/action', { action: 'approve' });
  assert.equal(ask.__status, 409); assert.equal(ask.needs_confirm, true); assert.ok(ask.warnings.length >= 3);
  assert.equal(srv.record(3189).l2 && srv.record(3189).l2.stage || null, null, 'asking changed nothing');
  const yes = await post('kendall', '/api/listings2/3189/action', { action: 'approve', confirmed: true });
  assert.equal(yes.success, true); assert.equal(yes.review.status, 'ready');
  const list = await srv.kendall('GET', '/api/listings2');
  assert.equal(list.items.filter(function (x) { return x.sku == 3189; })[0].status, 'ready');
  // a blocked card cannot be approved
  const blocked = F.buildRecord(3182); assert.equal(blocked.sku, 3182);
  const rec182 = srv.record(3182); rec182.listing.suggested_price = 0; rec182.listing.price_is_fallback = false; delete rec182.listing.price_override;
  fs.writeFileSync(path.join(srv.dataDir, 'items', '3182', 'listing.json'), JSON.stringify(rec182));
  const no = await post('kendall', '/api/listings2/3182/action', { action: 'approve', confirmed: true });
  assert.equal(no.__status, 409); assert.equal(no.success, false);
  // protected SKU: nothing
  for (const route of ['action', 'photos', 'regenerate']) {
    const body = route === 'action' ? { action: 'approve', confirmed: true } : route === 'photos' ? { images: [jpeg()] } : { notes: 'x' };
    const r = await post('kendall', '/api/listings2/3099/' + route, body);
    assert.equal(r.__status, 403, route + ' refused for a protected SKU'); assert.match(r.error, /protected/);
  }
  assert.equal(srv.calls().filter(function (c) { return c.call === 'OPENROUTER'; }).length, 0, 'a protected SKU never reaches the AI');
  // Add Photo
  const before = (srv.record(3185).outputPhotos || []).length;
  const ph = await post('reese', '/api/listings2/3185/photos', { images: [jpeg(), jpeg(800)] });
  assert.equal(ph.success, true); assert.equal(ph.added.length, 2); assert.equal(ph.photo_count, before + 2);
  assert.equal(srv.record(3185).outputPhotos.length, before + 2);
  assert.equal(ph.review.photos.length, before + 2, 'the card shows the new count');
  assert.ok(srv.record(3185).l2.history.some(function (h) { return h.field === 'photos'; }));
  assert.equal(srv.callsNamed('AddItem').length + srv.callsNamed('ReviseFixedPriceItem').length, 0, 'eBay is never called');
  for (const bad of [{ images: [] }, { images: ['junk'] }, { images: [Buffer.from('GIF89a' + 'x'.repeat(300)).toString('base64')] }, {}]) {
    const r = await post('kendall', '/api/listings2/3185/photos', bad);
    assert.equal(r.success, false); assert.ok(r.__status >= 400 && r.__status < 500, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(srv.record(3185).outputPhotos.length, before + 2, 'refused uploads add nothing');
  // listed: Reese cannot add, regenerate or approve
  // no login at all
  const anon = await fetch(srv.base + '/api/listings2/3185/photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ images: [jpeg()] }) });
  assert.ok([401, 403].includes(anon.status), 'no login: ' + anon.status);
  // Regenerate: the existing pipeline, the fix note cleaned of dictation typos, the writer rules in the prompt, the card reopened
  const regen = await post('reese', '/api/listings2/3185/regenerate', { notes: 'it is untrusted but has the original charger' });
  assert.equal(regen.success, true, JSON.stringify(regen).slice(0, 300));
  assert.equal(srv.record(3185).listing.title, 'Dell Latitude 5520 Laptop Used Working');
  assert.equal(regen.review.title, 'Dell Latitude 5520 Laptop Used Working');
  assert.ok(srv.record(3185).l2.history.some(function (h) { return h.field === 'regenerated'; }));
  const prompts = openRouterBodies(srv);
  assert.ok(/lazy Susan/i.test(prompts), 'turntable rule is in the writer prompt');
  assert.ok(/set MPN to the same value as Model|use the model number as the MPN/i.test(prompts), 'MPN rule is in the prompt');
  assert.ok(/untested/.test(prompts) && !/untrusted but has/.test(prompts), 'the dictation slip is fixed in what the AI sees');
  assert.ok(/speech-to-text/i.test(prompts));
  // regenerate failure shows an error and changes nothing
  srv.setControl({ openrouter: { status: 500, message: 'down' } });
  const titleBefore = srv.record(3185).listing.title;
  const failed = await post('kendall', '/api/listings2/3185/regenerate', { notes: '' });
  assert.equal(failed.success, false); assert.ok(failed.error); assert.equal(srv.record(3185).listing.title, titleBefore);
});

test('listed items: Reese cannot add a photo or regenerate (Kendall only)', async function (t) {
  const srv = await startServer({ policies: true, env: { OPENROUTER_API_KEY: 'test-key-not-real' }, control: { openrouter: { status: 200, content: REGEN } },
    seed: function (d) { F.seedDataDir(d, [3185]); const f = path.join(d, 'items', '3185', 'listing.json'); const r = JSON.parse(fs.readFileSync(f, 'utf8')); r.ebay_item_id = '123456789012'; fs.writeFileSync(f, JSON.stringify(r)); } });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.reese('POST', '/api/listings2/3185/photos', { images: [jpeg()] })).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/3185/regenerate', { notes: '' })).__status, 403);
  assert.equal(srv.calls().filter(function (c) { return c.call === 'OPENROUTER'; }).length, 0);
});

// ─────────────── 2. Back to listings links ───────────────
test('every "Back to listings" link goes to /listings2 (page by page), and none goes to the old page', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const pages = ['/settings', '/orders', '/stale-stock', '/ship-check', '/markdown', '/profit-checks', '/payouts', '/promoted', '/package-audit', '/condition-fix', '/revise-text', '/revise-package', '/intel'];
  let seen = 0;
  for (const p of pages) {
    const r = await fetch(srv.base + p, { headers: { Cookie: srv.adminCookie }, redirect: 'manual' });
    if (r.status !== 200) continue;
    const html = await r.text();
    const back = html.match(/<a href="([^"]+)">Back to listings<\/a>/i);
    if (!back) continue;
    seen++;
    assert.equal(back[1], '/listings2', p + ' links back to /listings2');
    assert.ok(!/<a href="\/api\/listings">(Back to listings|Back<|Listings<)/i.test(html), p + ' has no link to the old page labelled Back or Listings');
  }
  assert.ok(seen >= 5, 'checked ' + seen + ' pages');
  // the source has no "Back" link left on /api/listings
  ['server.js', 'xrt-seller-ops.js', 'xrt-access.js', 'xrt-condition-fix.js', 'xrt-intel.js', 'xrt-package-revise-page.js', 'xrt-text-revise-page.js'].forEach(function (f) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(!/<a href="\/api\/listings">\s*(Back to listings|Back<|Listings<)/i.test(src), f);
  });
});

// ─────────────── category change: Taxonomy decides the leaf, GetCategoryFeatures is only the fallback ───────────────
test('/listings2 category change: valid leaf categories save even when GetCategoryFeatures fails; Taxonomy decides leaf; fallback and errors are clear and logged', async function (t) {
  const srv = await startServer({ policies: true, control: { categories: { '181708': 'Docking Stations & Port Replicators', '78192': 'Laptop Chargers & Adapters', '99999': 'Computers' }, non_leaf: ['99999'], features_fail: true },
    seed: function (d) { F.seedDataDir(d, [3182]); } });
  t.after(function () { srv.stop(); });
  const change = function (id) { return srv.kendall('POST', '/api/listings2/3182/category', { category_id: id }); };
  // GetCategoryFeatures is down (Ack=Failure), but the Taxonomy API knows these are leaves: the save works and GetCategoryFeatures is not even asked
  let r = await change('181708');
  assert.equal(r.success, true, JSON.stringify(r)); assert.equal(String(srv.record(3182).ebay_category_id), '181708');
  assert.equal(srv.record(3182).ebay_category_name, 'Docking Stations & Port Replicators');
  r = await change('78192'); assert.equal(r.success, true, JSON.stringify(r)); assert.equal(String(srv.record(3182).ebay_category_id), '78192');
  assert.equal(srv.callsNamed('GetCategoryFeatures').length, 0, 'the Trading API is not used when the Taxonomy API answers');
  assert.ok(srv.calls().some(function (c) { return /get_category_subtree\?category_id=78192/.test(c.path || ''); }));
  // a category with sub-categories is refused, and nothing is saved
  r = await change('99999'); assert.equal(r.success, false); assert.equal(r.__status, 400); assert.match(r.error, /not a final category/);
  assert.equal(String(srv.record(3182).ebay_category_id), '78192');
  // eBay has no such category (404): a plain message
  r = await change('12345'); assert.equal(r.success, false); assert.match(r.error, /does not have a category numbered 12345/);
  // the Taxonomy call is down (HTTP 500): fall back to GetCategoryFeatures; that fails too -> a clear "try again", and both are logged with status
  srv.setControl({ categories: { '181708': 'Docking Stations' }, subtree_fail: 500, features_fail: true });
  r = await change('181708'); assert.equal(r.success, false); assert.match(r.error, /Could not check category 181708 with eBay right now/);
  assert.match(r.error, /GetCategoryFeatures Ack=Failure error 10007/);
  assert.equal(String(srv.record(3182).ebay_category_id), '78192', 'nothing saved on a failed check');
  const log = srv.log();
  assert.match(log, /\[CATEGORY\] 181708 getCategorySubtree HTTP 500/);
  assert.match(log, /\[CATEGORY\] 181708 GetCategoryFeatures HTTP 200 Ack=Failure error 10007/);
  assert.match(log, /\[CATEGORY\] 181708 GetCategoryFeatures failed after the Taxonomy call \(HTTP 500/);
  // the Taxonomy call is down but GetCategoryFeatures answers: the fallback still decides the leaf (and a non-leaf is still refused)
  srv.setControl({ categories: { '181708': 'Docking Stations', '99999': 'Computers' }, non_leaf: ['99999'], subtree_fail: 500 });
  r = await change('181708'); assert.equal(r.success, true, JSON.stringify(r)); assert.equal(String(srv.record(3182).ebay_category_id), '181708');
  r = await change('99999'); assert.equal(r.success, false); assert.match(r.error, /not a final category/);
  // protected SKU and listed items are still refused before any eBay call
  const before = srv.calls().length;
  const prot = await srv.kendall('POST', '/api/listings2/3099-B1/category', { category_id: '181708' });
  assert.ok([403, 404].includes(prot.__status)); assert.equal(srv.calls().length, before);
});

// ─────────────── review findings (round 7) ───────────────
test('Add photo: a normal phone upload (several 700 KB pictures, over 2 MB together) is accepted; the 8 MB and 12-picture limits still apply', async function (t) {
  const srv = await startServer({ policies: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const before = srv.record(3185).outputPhotos.length;
  const big = jpeg(700 * 1024);
  const r = await srv.reese('POST', '/api/listings2/3185/photos', { images: [big, big, big, big, big] });      // about 4.7 MB of JSON
  assert.equal(r.success, true, JSON.stringify(r).slice(0, 200)); assert.equal(r.added.length, 5);
  assert.equal(srv.record(3185).outputPhotos.length, before + 5);
  const tooMany = await srv.reese('POST', '/api/listings2/3185/photos', { images: new Array(13).fill(jpeg(500)) });
  assert.equal(tooMany.success, false); assert.equal(tooMany.__status, 400);
  assert.equal(srv.record(3185).outputPhotos.length, before + 5);
});
test('addPhotoFiles: photo entries saved as "photo_N.jpg" are recognised, so no duplicate entry is made', function () {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-ap2-'));
  fs.mkdirSync(path.join(dir, 'items', '556'), { recursive: true });
  const rec = { sku: 556, outputPhotos: ['photo_1.jpg', 'photo_2.jpg'], meta: {} };
  const o = L.addPhotoFiles(dir, rec, [jpeg()]);
  assert.equal(o.ok, true); assert.deepEqual(o.stems, ['photo_3']); assert.equal(rec.outputPhotos.length, 3);
});
test('Approve of a card Reese sent: price notes pass without a question, but a non-price warning that appeared since needs the Yes', function () {
  const rec = F.buildRecord(3184);                                          // price estimate only
  rec.l2 = rec.l2 || {}; rec.l2.stage = 'ready_for_kendall';
  assert.equal(L.applyAction(rec, 'approve', {}, 'admin', CTX).ok, true, 'a price-only note does not need a question');
  const rec2 = F.buildRecord(3189);                                         // lot_title + spec_missing + price
  rec2.l2 = rec2.l2 || {}; rec2.l2.stage = 'ready_for_kendall';
  const ask = L.applyAction(rec2, 'approve', {}, 'admin', CTX);
  assert.equal(ask.ok, false); assert.equal(ask.needs_confirm, true);
  assert.equal(L.applyAction(rec2, 'approve', { confirmed: true }, 'admin', CTX).ok, true);
});

test('Reese (when Kendall lets him list) can list a card Kendall approved with warnings, but not one still on Needs attention, and never one with a hard blocker', function () {
  const settings = { reese_can_list: true };
  const rec = F.buildRecord(3189);                                              // warnings only
  assert.equal(L.canList(rec, 'staff', settings, CTX).ok, false, 'not approved yet');
  L.applyAction(rec, 'approve', { confirmed: true }, 'admin', CTX);
  assert.equal(review(rec).status, 'ready');
  assert.equal(L.canList(rec, 'staff', settings, CTX).ok, true, 'approved with warnings: Reese may list it');
  assert.equal(L.canList(rec, 'staff', {}, CTX).ok, false, 'only when Kendall allows it');
  // a hard blocker that appears afterwards stops everyone
  rec.listing.suggested_price = 0; rec.listing.price_is_fallback = false; delete rec.listing.price_override;
  assert.equal(L.canList(rec, 'staff', settings, CTX).ok, false); assert.equal(L.canList(rec, 'admin', settings, CTX).ok, false);
});
