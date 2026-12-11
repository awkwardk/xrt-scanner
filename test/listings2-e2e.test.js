'use strict';
// The one end-to-end test (spec 6a) and the round 2 checks, against the REAL server.js.
// eBay is fake: test/fake-ebay.js sits under https.request, so the production sender code (token, photo upload,
// policies, daily limit gate, AddItem, ReviseFixedPriceItem) runs for real and nothing leaves the machine.
// Run: node --test test/listings2-e2e.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');
const { startServer } = require('./listings2-server');

// What Kendall does on the card to clear the blocking reasons each fixture really has (spec 6b).
const FIXES = {
  3181: { scale_weight: { lbs: 4, oz: 2 }, box: '15x12x6' },
  3189: { lot_size: 8, specifics: { 'Form Factor': 'Handheld' } },
  3191: { condition_box: 'Factory sealed, new old stock. Each box has light cosmetic damage and an X written on it.' },
  3192: { lot_size: 3, condition_box: 'Factory sealed, new old stock. The boxes have some damage and an X written on them.' }
};
const unx = function (s) { return String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); };
const tag = function (xml, t) { const m = xml.match(new RegExp('<' + t + '(?: [^>]*)?>([\\s\\S]*?)</' + t + '>')); return m ? unx(m[1]) : null; };
function strip(rec) {
  const c = JSON.parse(JSON.stringify(rec));
  ['ebay_item_id', 'ebay_listing_url', 'ebay_offer_status', 'listed_at', 'published_at', 'published_price'].forEach(function (k) { delete c[k]; });
  if (c.l2) { delete c.l2.sent; delete c.l2.history; }
  return c;
}

test('whole flow for every fixture through the real sender', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d); }, policies: true });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.liveOn()).success, true);

  const page = await fetch(srv.base + '/listings2', { headers: { Cookie: srv.adminCookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="list"/);
  const list = await srv.kendall('GET', '/api/listings2');
  assert.equal(list.items.length, 13);
  assert.equal(list.settings.accept_pct, 80);
  assert.equal(list.settings.reese_can_list, false);
  assert.equal(list.settings.live_send, true);

  for (const sku of F.SKUS) {
    await t.test('SKU ' + sku + ': card -> price edit -> preview -> publish -> reload', async function () {
      let rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.equal(rv.title, F.loadFixture(sku).listing.title, 'saved title, letter for letter');
      if (FIXES[sku]) assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: FIXES[sku] })).success, true);
      rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.deepEqual(rv.attention.filter(function (a) { return a.blocking; }), [], 'nothing blocks now: ' + JSON.stringify(rv.attention));

      const beforeEdit = srv.record(sku);
      const ed = await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { price: '375' } });
      assert.equal(ed.success, true);
      const afterEdit = srv.record(sku);
      assert.equal(afterEdit.listing.suggested_price, 375);
      assert.equal(afterEdit.listing.price_override.price, 375, 'same price_override the old page writes');
      assert.equal(ed.review.auto_accept.amount, 300);
      assert.equal(afterEdit.listing.title, beforeEdit.listing.title);
      assert.equal(afterEdit.listing.condition_box, beforeEdit.listing.condition_box);
      assert.equal(afterEdit.listing.description_html, beforeEdit.listing.description_html);
      assert.equal(afterEdit.listing.accept_price, beforeEdit.listing.accept_price, 'old saved accept untouched, nothing reads it');
      assert.equal(afterEdit.listing.decline_price, beforeEdit.listing.decline_price);

      const addsBefore = srv.callsNamed('AddItem').length;
      const pv = await srv.kendall('POST', '/api/listings2/' + sku + '/preview', {});
      assert.equal(pv.success, true, JSON.stringify(pv));
      assert.equal(pv.dry_run, true);
      assert.equal(srv.callsNamed('AddItem').length, addsBefore, 'preview sends nothing');
      assert.deepEqual(strip(srv.record(sku)), strip(afterEdit), 'preview does not change the saved record');

      const pub = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
      assert.equal(pub.success, true, JSON.stringify(pub));
      const adds = srv.callsNamed('AddItem');
      assert.equal(adds.length, addsBefore + 1);
      const xml = adds[adds.length - 1].body;
      const saved = srv.record(sku);
      const l = saved.listing, p = pv.payload;
      // what eBay received, field by field, against the saved listing
      assert.equal(tag(xml, 'Title'), l.title);
      assert.equal(tag(xml, 'StartPrice'), '375.00');
      assert.equal(tag(xml, 'Quantity'), String(parseInt(l.quantity || saved.quantity, 10) || 1));
      assert.equal(tag(xml, 'ConditionID'), String(saved.condition_override.id));
      assert.equal(tag(xml, 'ConditionDescription'), l.condition_box);
      assert.equal(tag(xml, 'Description').replace(/^<!\[CDATA\[|\]\]>$/g, ''), l.description_html);
      assert.equal(tag(xml, 'CategoryID'), String(l.category_id));
      assert.equal(tag(xml, 'SKU'), l.custom_sku);
      assert.equal(tag(xml, 'BestOfferAutoAcceptPrice'), '300.00', 'accept recomputed from the NEW price');
      assert.ok(!/decline|MinimumBestOffer/i.test(xml), 'no auto-decline is sent');
      assert.equal(tag(xml, 'ShippingProfileID'), L.bandForPackedOz(L.effectivePackage(saved).packedOz).id, 'band from the final packed weight');
      assert.equal(tag(xml, 'WeightMajor'), String(p.package.weight_lbs));
      assert.equal(tag(xml, 'WeightMinor'), String(p.package.weight_oz));
      assert.equal(tag(xml, 'PackageDepth'), String(p.package.height));
      const pics = (xml.match(/<PictureURL>([^<]+)<\/PictureURL>/g) || []).map(function (x) { return x.replace(/<\/?PictureURL>/g, ''); });
      assert.equal(pics.length, saved.outputPhotos.length, 'one picture per saved photo');
      assert.deepEqual(pics.map(function (u) { return u.match(/IMG(\d+)/)[1] * 1; }), pics.map(function (u, i) { return pics[0].match(/IMG(\d+)/)[1] * 1 + i; }), 'photos uploaded and sent in the saved order');
      Object.keys(p.specifics).forEach(function (k) { assert.ok(xml.indexOf('<Name>' + k + '</Name>') >= 0, 'specific ' + k); });
      assert.ok(!/Not Specified|See Description/.test(xml), 'no placeholder specifics');
      // the saved listing is unchanged by publishing, except what the old publish also writes
      assert.deepEqual(strip(saved), strip(afterEdit), 'publishing rewrote nothing');
      assert.match(saved.ebay_item_id, /^\d{12}$/);
      assert.equal(saved.ebay_listing_url, 'https://www.ebay.com/itm/' + saved.ebay_item_id);
      assert.equal(saved.ebay_offer_status, 'ACTIVE');
      assert.ok(saved.listed_at && saved.published_at);
      assert.equal(saved.published_price, 375);
      assert.deepEqual(saved.l2.sent.payload, p, 'a copy of exactly what was sent is saved');

      const re = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.equal(re.status, 'listed');
      assert.equal(re.listed.item_id, saved.ebay_item_id);
      assert.equal(re.price.amount, 375);
      assert.equal(re.auto_accept.amount, 300);
      assert.equal(re.sent_to_ebay.payload.price, 375);
      const again = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
      assert.equal(again.success, false);
      assert.match(again.error, /Already listed/);
    });
  }
  assert.equal(srv.callsNamed('AddItem').length, 13);
  assert.equal(srv.blocked(), '', 'no outbound HTTPS beyond the fake eBay: ' + srv.blocked());
});

// changed on purpose (round 5): the switch now defaults ON, so this test starts with Kendall's saved "off"
test('with live sending switched off only Kendall turns it on; the old stub switch does nothing', async function (t) {
  // the old stub variable is set on purpose: it must have no effect at all
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true, liveOff: true, env: { XRT_LISTINGS2_STUB_EBAY: '1' } });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.kendall('GET', '/api/listings2')).settings.live_send, false);
  const off = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(off.success, false);
  assert.match(off.error, /switched off/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal(srv.record(3185).ebay_item_id, undefined, 'nothing was marked Listed');
  assert.equal((await srv.reese('POST', '/api/listings2/settings', { live_send: true })).__status, 403);
  assert.equal((await srv.kendall('GET', '/api/listings2')).settings.live_send, false);
  // the preview still works with the switch off
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/preview', {})).success, true);
  // switched on, the real path runs (the fake eBay answers), proving the env variable is not what listed it
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { live_send: true })).success, true);
  const on = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(on.success, true, JSON.stringify(on));
  assert.equal(srv.callsNamed('AddItem').length, 1);
  assert.ok(srv.calls().some(function (c) { return /create_image_from_file/.test(c.path); }), 'photos went through the real upload code');
  // the production code has no stub path left
  assert.ok(!/XRT_LISTINGS2_STUB/.test(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')));
  // the live switch can be turned off again
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { live_send: false })).settings.live_send, false);
});

test('eBay rejection: eBay\'s own reason is shown on the card, nothing else changes, no silent fallback; a later success clears it', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true, control: { add: 'reject', add_error: { code: '21916883', short: 'Invalid condition.', long: 'Invalid condition id 3000 for the selected primary category.' } } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const before = srv.record(3185);
  const r = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(r.success, false);
  assert.match(r.ebay_reason, /Invalid condition id 3000 for the selected primary category/);
  assert.equal(srv.callsNamed('AddItem').length, 1, 'one attempt: no retry with a different condition, no category fallback, no title cut');
  assert.deepEqual(srv.record(3185), before, 'the saved listing is untouched by a rejected send');
  const card = (await srv.kendall('GET', '/api/listings2/review/3185')).review;
  assert.equal(card.status, 'ready', 'status unchanged');
  assert.match(card.last_send_error.message, /Invalid condition id 3000/);
  assert.equal(card.last_send_error.kind, 'list');
  srv.setControl({});
  const ok = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(ok.success, true);
  assert.equal((await srv.kendall('GET', '/api/listings2/review/3185')).review.last_send_error, null);
});

test('a 401 from eBay refreshes the token once through the real refresh code and then lists', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3187]); }, policies: true, control: { add_401_once: true } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const r = await srv.kendall('POST', '/api/listings2/3187/publish', {});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(srv.callsNamed('AddItem').length, 2);
  assert.ok(srv.calls().some(function (c) { return /oauth2\/token/.test(c.path); }), 'the token was refreshed');
  assert.ok(!/fake-access-token|fake-refresh-token|fake-refreshed-token/.test(srv.log()), 'no token in the server log');
});

test('without saved business policies the real policy lookup runs first', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  assert.ok(srv.calls().some(function (c) { return /fulfillment_policy/.test(c.path); }));
  assert.equal(tag(srv.callsNamed('AddItem')[0].body, 'PaymentProfileID'), '999000111');
});

test('one send per SKU: two taps at once and the old page together put it on eBay once; the record is re-checked right before sending', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185, 3187]); }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const both = await Promise.all([srv.kendall('POST', '/api/listings2/3185/publish', {}), srv.kendall('POST', '/api/listings2/3185/publish', {}), srv.kendall('POST', '/api/send-to-ebay', { sku: 3185 })]);
  const wins = both.filter(function (r) { return r.success === true; });
  assert.equal(wins.length, 1, JSON.stringify(both.map(function (r) { return r.success + ':' + (r.error || ''); })));
  assert.equal(srv.callsNamed('AddItem').length, 1, 'eBay was asked once');
  assert.ok(both.filter(function (r) { return !r.success; }).every(function (r) { return /being listed right now|Already listed|already listed/i.test(r.error); }), JSON.stringify(both.map(function (r) { return r.error; })));
  // the old page's own guard uses the same lock the other way round
  const first = await Promise.all([srv.kendall('POST', '/api/send-to-ebay', { sku: 3187 }), srv.kendall('POST', '/api/listings2/3187/publish', {})]);
  assert.equal(first.filter(function (r) { return r.success === true; }).length, 1);
  assert.equal(srv.callsNamed('AddItem').length, 2);
});

test('the item is re-read from disk right before sending (unit: a record listed in between is not sent again)', function (t, done) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'xrt-l2-u-'));
  F.seedDataDir(dir, [3185]);
  let sent = 0;
  const ctx = {
    settings: {}, siblings: [],
    lock: function (sku) { const rec = L.readRecord(dir, sku); rec.ebay_item_id = '123456789012'; L.writeRecord(dir, rec); return function () {}; },   // someone else lists it after our check
    sender: function () { sent++; }
  };
  fs.writeFileSync(path.join(dir, 'listings2-settings.json'), JSON.stringify({ live_send: true, live_send_on_at: new Date().toISOString() }));
  L.publish(dir, 3185, 'admin', {}, ctx, function (out) {
    assert.equal(out.ok, false);
    assert.match(out.error, /Already listed/);
    assert.equal(sent, 0);
    fs.rmSync(dir, { recursive: true, force: true });
    done();
  });
});

test('Send new price and offers to eBay: only the button sends, ReviseFixedPriceItem carries price and auto-accept, never a decline', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  const revises = function () { return srv.callsNamed('ReviseFixedPriceItem').length + srv.callsNamed('ReviseItem').length; };
  // a price edit on a live listing changes eBay by itself? No.
  const ed = await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { price: 400 } });
  assert.equal(ed.review.price_changed_since_sent, true);
  assert.equal(ed.review.auto_accept.amount, 320);
  assert.equal(revises(), 0, 'nothing reached eBay from the edit');
  assert.equal((await srv.reese('POST', '/api/listings2/3185/send-price', {})).__status, 403);
  await srv.kendall('POST', '/api/listings2/settings', { live_send: false });
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/send-price', {})).__status, 403, 'live switch off');
  await srv.kendall('POST', '/api/listings2/settings', { live_send: true });
  // per-item percent: the old page's record.best_offer_accept_pct
  await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { accept_pct: 90 } });
  assert.equal(srv.record(3185).best_offer_accept_pct, 90);
  const r = await srv.kendall('POST', '/api/listings2/3185/send-price', {});
  assert.equal(r.success, true, JSON.stringify(r));
  const fixed = srv.callsNamed('ReviseFixedPriceItem');
  assert.equal(fixed.length, 1);
  assert.equal(tag(fixed[0].body, 'StartPrice'), '400.00');
  assert.equal(tag(fixed[0].body, 'BestOfferAutoAcceptPrice'), '360.00', '400 x 90%');
  assert.equal(tag(fixed[0].body, 'ItemID'), srv.record(3185).ebay_item_id);
  assert.ok(!/decline|MinimumBestOffer|<Title>|<Description>/i.test(fixed[0].body), 'price and auto-accept only');
  assert.equal(srv.callsNamed('ReviseItem').length, 1, 'the auto-accept is confirmed with the call the app already uses for it');
  assert.equal(tag(srv.callsNamed('ReviseItem')[0].body, 'BestOfferAutoAcceptPrice'), '360.00');
  const after = (await srv.kendall('GET', '/api/listings2/review/3185')).review;
  assert.equal(after.price_changed_since_sent, false);
  assert.equal(srv.record(3185).published_price, 400);
  // a failed revise shows eBay's reason and changes nothing
  await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { price: 410 } });
  srv.setControl({ revise_fixed: 'fail' });
  const recBefore = srv.record(3185);
  const bad = await srv.kendall('POST', '/api/listings2/3185/send-price', {});
  assert.equal(bad.success, false);
  assert.match(bad.ebay_reason, /refused by the fake eBay/);
  assert.deepEqual(srv.record(3185), recBefore);
  assert.equal((await srv.kendall('GET', '/api/listings2/review/3185')).review.last_send_error.kind, 'price');
  // the auto-accept confirmation failing is a warning, not a lie
  srv.setControl({ revise_item: 'fail' });
  const warn = await srv.kendall('POST', '/api/listings2/3185/send-price', {});
  assert.equal(warn.success, true);
  assert.match(warn.warning, /did not confirm the auto-accept/);
});

test('item specifics: required and recommended from eBay with allowed values, filled only from facts, never a placeholder', async function (t) {
  const aspects = [
    { name: 'Brand', required: true, values: [] },
    { name: 'Model', required: true, values: [] },
    { name: 'Type', required: true, values: ['Ethernet Switch', 'Hub', 'Router'], selectionOnly: true },
    { name: 'Number of LAN Ports', recommended: true, values: ['4', '8', '16'] },
    { name: 'Color', recommended: true, values: ['Black', 'White'] },
    { name: 'Processor', required: true, values: [] },
    { name: 'Form Factor', recommended: true, values: ['Rackmount', 'Desktop'], selectionOnly: true },
    { name: 'Management', recommended: true, values: ['Unmanaged', 'Smart'], selectionOnly: true }
  ];
  const srv = await startServer({ seed: function (d) {
    F.seedDataDir(d, [3185]);
    const rec = F.buildRecord(3185);
    rec.ebay_required_specifics = ['Brand', 'Model', 'Type', 'Processor'];       // the existing field the old publish saves
    rec.listing.item_specifics = { Brand: 'Cisco', Model: 'Not Specified', Type: 'See Description' };
    rec.listing.description_html = rec.listing.description_html.replace('Form Factor: Compact / Rack Mountable.', 'Form Factor: Rackmount').replace('<li>Management: Fully Managed.</li>', '<li>Management: Fully Managed.</li><li>Color: Not Specified</li>');
    rec.listing.title = 'Cisco Catalyst WS-C2960CX-8PC-L 8-Port Ethernet Switch Black';
    rec.meta.identified_item = { brand: 'Cisco', model: 'WS-C2960CX-8PC-L' };
    L.writeRecord(d, rec);
  }, policies: true, control: { aspects: aspects } });
  t.after(function () { srv.stop(); });
  // before checking: the old record's own required list is read, and placeholders count as missing
  let rv = (await srv.kendall('GET', '/api/listings2/review/3185')).review;
  assert.deepEqual(rv.specifics_missing.sort(), ['Model', 'Processor', 'Type'].sort());
  assert.equal(rv.specifics_checked, false);
  const chk = await srv.reese('POST', '/api/listings2/3185/specifics', {});
  assert.equal(chk.success, true, JSON.stringify(chk));
  assert.ok(srv.calls().some(function (c) { return /get_item_aspects_for_category\?category_id=51268/.test(c.path); }));
  const saved = srv.record(3185);
  assert.equal(saved.listing.item_specifics.Brand, 'Cisco', 'a value already there is never overwritten');
  assert.equal(saved.listing.item_specifics.Model, 'WS-C2960CX-8PC-L', 'placeholder replaced by the fact in the description');
  assert.equal(saved.listing.item_specifics.Type, 'Ethernet Switch', 'the one allowed value found word for word in the title');
  assert.equal(saved.listing.item_specifics.Color, 'Black', 'allowed value found in the title');
  assert.equal(saved.listing.item_specifics['Form Factor'], 'Rackmount', 'from the description Specifications list');
  assert.equal(saved.listing.item_specifics.Processor, undefined, 'nothing found, so nothing invented');
  assert.equal(saved.listing.item_specifics.Management, undefined, 'the description says Fully Managed, which is not on eBay\'s selection-only list, so it is not used');
  assert.equal(saved.l2.specific_sources.Model.from, 'description');
  rv = chk.review;
  assert.equal(rv.specifics_checked, true);
  assert.deepEqual(rv.specifics_missing, ['Processor', 'Management']);
  assert.ok(rv.attention.some(function (a) { return a.code === 'spec_missing' && a.text === "Couldn't find: Processor, Management."; }));
  assert.ok(rv.specifics_aspects.some(function (a) { return a.name === 'Type' && a.allowed_values === 3; }));
  // publish sends only real values
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  const xml = srv.callsNamed('AddItem')[0].body;
  const specBlock = xml.match(/<ItemSpecifics>[\s\S]*?<\/ItemSpecifics>/)[0];
  assert.ok(!/Not Specified|See Description|Unbranded|Does Not Apply/.test(specBlock));
  assert.ok(!/<Name>Processor<\/Name>/.test(xml));
  assert.ok(/<Name>Model<\/Name><Value>WS-C2960CX-8PC-L<\/Value>/.test(xml));
});

test('closing line: a missing one is a reason with a button; tapping it adds the line once; the writer text already ends with it', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3183]); }, policies: true });
  t.after(function () { srv.stop(); });
  let rv = (await srv.reese('GET', '/api/listings2/review/3183')).review;
  const r = rv.attention.filter(function (a) { return a.code === 'desc_lint'; })[0];
  assert.ok(r, 'reason');
  assert.match(r.text, /standard closing line/);
  assert.equal(r.button.kind, 'add_closing');
  assert.equal(rv.status, 'needs_attention');
  const fixed = await srv.reese('POST', '/api/listings2/3183/action', { action: 'add_closing_line' });
  assert.equal(fixed.success, true);
  assert.ok(!fixed.review.attention.some(function (a) { return a.code === 'desc_lint'; }));
  assert.equal(srv.record(3183).listing.description_html.split(L.CLOSING_LINE).length - 1, 1);
  assert.equal((await srv.reese('POST', '/api/listings2/3183/action', { action: 'add_closing_line' })).success, false, 'never twice');
  assert.equal(fixed.review.status, 'ready');
});

test('price edits keep the old page in step: price_override, answer-key row, price history; per-item percent is best_offer_accept_pct', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3183]); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/listings2/3183/edit', { fields: { price: 120 }, reason: 'comps are higher' });
  assert.equal(r.success, true);
  const rec = srv.record(3183);
  assert.equal(rec.listing.price_override.price, 120);
  assert.equal(rec.listing.price_override.reason, 'comps are higher');
  assert.equal(rec.listing.price_confidence, 'override');
  const last = rec.listing.price_history[rec.listing.price_history.length - 1];
  assert.deepEqual([last.from, last.to, last.by, last.reason], [99.99, 120, 'kendall', 'comps are higher']);
  const key = fs.readFileSync(path.join(srv.dataDir, 'answer-key.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(key.length, 1);
  assert.equal(key[0].final_price, 120);
  assert.equal(key[0].who, 'kendall');
  // the same price again adds no second row
  await srv.kendall('POST', '/api/listings2/3183/edit', { fields: { price: 120 } });
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'answer-key.jsonl'), 'utf8').trim().split('\n').length, 1);
  // the old page reads the same per-item percent
  await srv.kendall('POST', '/api/listings2/3183/edit', { fields: { accept_pct: 75 } });
  assert.equal(srv.record(3183).best_offer_accept_pct, 75);
  assert.equal((await srv.kendall('GET', '/api/listings2/review/3183')).review.auto_accept.amount, 90);
  assert.equal(srv.record(3183).l2.accept_pct, undefined);
});

test('old publish and /listings2 pick the same packed weight and band (one shared rule); the old page card agrees', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185, 3193, 3190]); }, policies: true });
  t.after(function () { srv.stop(); });
  const old = await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } });
  const oldHtml = await old.text();
  const expectedBand = {};
  for (const sku of [3185, 3193, 3190]) {
    const rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
    expectedBand[sku] = rv.shipping;
    const m = oldHtml.match(new RegExp('<span id="ship_' + sku + '">([^<]*)'));
    assert.ok(m, 'old card for ' + sku);
    assert.equal(m[1].trim(), rv.shipping.policy_name, 'the old card shows the same band as /listings2');
  }
  // the old publish itself
  for (const sku of [3185, 3193, 3190]) {
    const r = await srv.kendall('POST', '/api/send-to-ebay', { sku: sku });
    assert.equal(r.success, true, sku + ' ' + JSON.stringify(r));
  }
  const adds = srv.callsNamed('AddItem');
  assert.equal(adds.length, 3);
  [3185, 3193, 3190].forEach(function (sku, i) {
    const rv = L.reviewRecord(F.buildRecord(sku), { siblings: [] });
    assert.equal(tag(adds[i].body, 'ShippingProfileID'), expectedBand[sku].policy_id, 'old publish band ' + sku);
    assert.equal(tag(adds[i].body, 'WeightMajor'), String(rv.weight.packed_lbs), 'old publish packed lbs ' + sku);
    assert.equal(tag(adds[i].body, 'WeightMinor'), String(rv.weight.packed_oz_part), 'old publish packed oz ' + sku);
  });
  // the case that used to disagree: 3185 scale 5 lb 1.5 oz packs to 7 lb, so FedEx (the old rule left it on GA)
  assert.equal(expectedBand[3185].policy_name, 'FedEx 6lbs or more');
  assert.equal(tag(adds[0].body, 'ShippingProfileID'), L.POLICY.FEDEX.id);
});

test('Reese: an item whose only reason is an estimate price can go to Ready for Kendall with the reason shown; Kendall approves it', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3184]); } });
  t.after(function () { srv.stop(); });
  // 3184 is estimate-priced. Add the closing line first (Reese may) so only the estimate reason is left.
  await srv.reese('POST', '/api/listings2/3184/action', { action: 'add_closing_line' });
  let rv = (await srv.reese('GET', '/api/listings2/review/3184')).review;
  assert.deepEqual(rv.attention.map(function (a) { return a.code; }), ['price_estimate']);
  assert.equal(rv.can_send_for_approval, true);
  const sent = await srv.reese('POST', '/api/listings2/3184/action', { action: 'ready_for_kendall' });
  assert.equal(sent.success, true, JSON.stringify(sent));
  assert.equal(sent.review.status, 'ready_for_kendall');
  assert.ok(sent.review.attention.some(function (a) { return a.code === 'price_estimate'; }), 'the estimate reason is still shown');
  assert.equal((await srv.reese('POST', '/api/listings2/3184/edit', { fields: { price: 1 } })).__status, 403, 'Reese still cannot set a price');
  assert.equal((await srv.reese('POST', '/api/listings2/3184/publish', {})).__status, 403);
  const ap = await srv.kendall('POST', '/api/listings2/3184/action', { action: 'approve' });
  assert.equal(ap.success, true);
  assert.equal(ap.review.status, 'ready');
  assert.ok(ap.review.attention.some(function (a) { return a.code === 'price_estimate'; }));
  // a real problem still stops Reese
  await srv.reese('POST', '/api/listings2/3184/edit', { fields: { condition_box: 'Used. Weighs 28 lb in a 24x18x8 box.' } });
  const stuck = (await srv.reese('GET', '/api/listings2/review/3184')).review;
  assert.equal(stuck.status, 'needs_attention');
  assert.equal(stuck.can_send_for_approval, false);
  assert.equal((await srv.reese('POST', '/api/listings2/3184/action', { action: 'ready_for_kendall' })).success, false);
});

test('Reese flow, lot size, weight cases, rejection and blocked items (round 1 checks, still true)', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3183, 3185, 3189, 3192, 3181, 3193]); }, policies: true });
  t.after(function () { srv.stop(); });
  // Reese
  await srv.reese('POST', '/api/listings2/3185/action', { action: 'add_closing_line' });
  assert.equal((await srv.reese('POST', '/api/listings2/3185/edit', { fields: { price: 1 } })).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/settings', { reese_can_list: true })).__status, 403);
  const rfk = await srv.reese('POST', '/api/listings2/3185/action', { action: 'ready_for_kendall' });
  assert.equal(rfk.review.status, 'ready_for_kendall');
  assert.equal(rfk.review.approval.sent_by, 'Reese');
  await srv.liveOn();
  const no = await srv.reese('POST', '/api/listings2/3185/publish', {});
  assert.equal(no.__status, 403);
  assert.match(no.error, /Waiting for Kendall's approval/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal((await srv.reese('POST', '/api/listings2/3185/action', { action: 'approve' })).__status, 403);
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/action', { action: 'approve' })).review.status, 'ready');
  assert.equal((await srv.reese('POST', '/api/listings2/3185/edit', { fields: { title: 'Cisco Catalyst WS-C2960CX-8PC-L Managed Gigabit Switch' } })).success, true);
  const re = (await srv.reese('GET', '/api/listings2/review/3185')).review;
  assert.equal(re.status, 'needs_attention');
  assert.ok(re.attention.some(function (a) { return a.code === 'reopened'; }));
  // Reese lists his own Ready item when the switch is on
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { reese_can_list: true })).success, true);
  await srv.reese('POST', '/api/listings2/3183/action', { action: 'add_closing_line' });
  const okRes = await srv.reese('POST', '/api/listings2/3183/publish', {});
  assert.equal(okRes.success, true, JSON.stringify(okRes));
  assert.equal(srv.record(3183).l2.sent.by, 'Reese');
  // lot size and weights
  const e = await srv.kendall('POST', '/api/listings2/3189/edit', { fields: { lot_size: 8 } });
  assert.equal(e.review.lot.lot_size, 8);
  assert.equal(e.review.attention.filter(function (a) { return a.code === 'lot_title' || a.code === 'lot_count'; }).length, 0);
  const cases = [[{ lbs: 0, oz: 8 }, '0 lb 12 oz', 'GA 6lbs or less'], [{ lbs: 3, oz: 0 }, '4 lb 0 oz', 'GA 6lbs or less'], [{ lbs: 8, oz: 0 }, '10 lb 0 oz', 'FedEx 6lbs or more'], [{ lbs: 25, oz: 0 }, '28 lb 0 oz', 'Heavy Calculated']];
  for (const c of cases) {
    const r = await srv.reese('POST', '/api/listings2/3193/edit', { fields: { scale_weight: c[0] } });
    assert.equal(r.review.weight.packed_text, c[1]);
    assert.equal(r.review.shipping.policy_name, c[2]);
  }
  await srv.reese('POST', '/api/listings2/3193/edit', { fields: { scale_weight: { lbs: 5, oz: 0 } } });
  assert.equal((await srv.reese('POST', '/api/listings2/3193/edit', { fields: { actual_package: { lbs: 7, oz: 0 } } })).__status, 403);
  const ap = await srv.kendall('POST', '/api/listings2/3193/edit', { fields: { actual_package: { lbs: 7, oz: 0, length: 16, width: 16, height: 8 } } });
  assert.equal(ap.review.weight.packed_text, '7 lb 0 oz');
  assert.equal(ap.review.shipping.policy_name, 'FedEx 6lbs or more');
  // blocked: 3181 no weight; 3192 note vs description
  assert.match((await srv.kendall('POST', '/api/listings2/3181/publish', {})).error, /No weight is saved/);
  assert.match((await srv.kendall('POST', '/api/listings2/3192/publish', {})).error, /Note says 5, photos\/description say 3/);
  assert.equal((await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } })).status, 200, 'old page still answers');
  assert.notEqual((await fetch(srv.base + '/api/listings2')).status, 200);
  assert.equal(srv.blocked(), '');
});

test('the protected SKUs are never sent from this page', async function (t) {
  const srv = await startServer({ seed: function (d) {
    const rec = F.buildRecord(3185); rec.sku = '3099-B1';
    const dir = path.join(d, 'items', '3099-B1'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec));
    rec.outputPhotos.forEach(function (s) { fs.writeFileSync(path.join(dir, s + '.jpg'), Buffer.from([1, 2, 3])); });
  }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const r = await srv.kendall('POST', '/api/listings2/3099-B1/publish', {});
  assert.equal(r.success, false);
  assert.match(r.error, /protected/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
});

test('Best Offer not allowed in a category: remembered once, retried once without auto-accept, and the card says the offer was left off', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185, 3187]); }, policies: true, control: { unsupported_offer: true } });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  const settingsFile = path.join(srv.dataDir, 'seller-settings.json');
  assert.ok(!fs.existsSync(settingsFile) || !(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).unsupported_categories || []).length);
  const r = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(r.success, true, JSON.stringify(r));
  const adds = srv.callsNamed('AddItem');
  assert.equal(adds.length, 2, 'asked once with the auto-accept, once without');
  assert.match(adds[0].body, /BestOfferAutoAcceptPrice/);
  assert.ok(!/BestOfferAutoAcceptPrice/.test(adds[1].body));
  assert.match(adds[1].body, /<BestOfferEnabled>true<\/BestOfferEnabled>/, 'offers stay open');
  assert.ok(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).unsupported_categories.includes('51268'), 'the category is remembered in the same list the old publish uses');
  assert.equal(r.offer_left_off, true);
  const rec = srv.record(3185);
  assert.equal(rec.l2.sent.payload.best_offer.auto_accept_price, null, 'the saved copy says what was really sent');
  const card = (await srv.kendall('GET', '/api/listings2/review/3185')).review;
  assert.match(card.offer_left_off, /Auto-accept was left off/);
  // the next item in the same category goes out without it the first time
  const before = srv.callsNamed('AddItem').length;
  const pv = await srv.kendall('POST', '/api/listings2/3187/preview', {});
  assert.equal(pv.payload.best_offer.auto_accept_price, null);
  assert.match((await srv.kendall('GET', '/api/listings2/review/3187')).review.offer_left_off, /will be left off/);
  assert.equal((await srv.kendall('POST', '/api/listings2/3187/publish', {})).success, true);
  assert.equal(srv.callsNamed('AddItem').length, before + 1, 'one call, no retry needed');
  // Send new price: the price goes, the auto-accept is left off, no confirm call
  await srv.kendall('POST', '/api/listings2/3187/edit', { fields: { price: 90 } });
  const sp = await srv.kendall('POST', '/api/listings2/3187/send-price', {});
  assert.equal(sp.success, true, JSON.stringify(sp));
  assert.equal(sp.offer_left_off, true);
  const fixed = srv.callsNamed('ReviseFixedPriceItem');
  assert.equal(fixed.length, 1);
  assert.equal(tag(fixed[0].body, 'StartPrice'), '90.00');
  assert.ok(!/BestOfferAutoAcceptPrice/.test(fixed[0].body));
  assert.equal(srv.callsNamed('ReviseItem').length, 0);
});

test('Best Offer refusal on Send new price: retried once without the auto-accept and remembered', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  t.after(function () { srv.stop(); });
  await srv.liveOn();
  assert.equal((await srv.kendall('POST', '/api/listings2/3185/publish', {})).success, true);
  srv.setControl({ unsupported_offer: true });
  await srv.kendall('POST', '/api/listings2/3185/edit', { fields: { price: 100 } });
  const sp = await srv.kendall('POST', '/api/listings2/3185/send-price', {});
  assert.equal(sp.success, true, JSON.stringify(sp));
  assert.equal(sp.offer_left_off, true);
  const fixed = srv.callsNamed('ReviseFixedPriceItem');
  assert.equal(fixed.length, 3 - 1, 'first with auto-accept (refused), then once without');
  assert.match(fixed[0].body, /BestOfferAutoAcceptPrice/);
  assert.ok(!/BestOfferAutoAcceptPrice/.test(fixed[1].body));
  assert.ok(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'seller-settings.json'), 'utf8')).unsupported_categories.includes('51268'));
  assert.match((await srv.kendall('GET', '/api/listings2/review/3185')).review.offer_left_off, /Auto-accept was left off/);
});

// changed on purpose (round 5): no two-hour expiry; live sending defaults ON and only an admin turning it off stops it
test('live sending is ON by default, never expires, and a saved off stays off (atomic write, no temp files)', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); }, policies: true });
  t.after(function () { srv.stop(); });
  const file = path.join(srv.dataDir, 'listings2-settings.json');
  assert.equal((await srv.kendall('GET', '/api/listings2')).settings.live_send, true, 'on with no settings file');
  // an "on" written three hours ago is still on
  fs.writeFileSync(file, JSON.stringify({ reese_can_list: false, live_send: true, live_send_on_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString() }));
  const list = await srv.kendall('GET', '/api/listings2');
  assert.equal(list.settings.live_send, true);
  assert.equal(list.settings.live_send_expires_at, null);
  const offRes = await srv.kendall('POST', '/api/listings2/settings', { live_send: false });
  assert.equal(offRes.settings.live_send, false);
  const refused = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(refused.success, false);
  assert.match(refused.error, /switched off/);
  assert.equal(srv.callsNamed('AddItem').length, 0);
  assert.equal((await srv.kendall('GET', '/api/listings2')).settings.live_send, false, 'a saved off stays off');
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { live_send: true })).settings.live_send, true);
  assert.deepEqual(fs.readdirSync(srv.dataDir).filter(function (f) { return /listings2-settings.*tmp/.test(f); }), []);
});
