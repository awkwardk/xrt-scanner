'use strict';
// The one end-to-end test (spec 6a): create draft -> review card -> edit price -> Preview -> Publish (stubbed eBay, dry capture)
// -> compare the eBay package field by field -> reload and check Listed. Plus the Reese flow, lot size, weight cases.
// It runs for every fixture 3181-3193. Run: node --test test/listings2-e2e.test.js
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

function strip(rec) {
  // everything publish is allowed to change
  const c = JSON.parse(JSON.stringify(rec));
  delete c.ebay_item_id; delete c.ebay_offer_status;
  if (c.l2) { delete c.l2.sent; delete c.l2.history; }
  return c;
}

test('whole flow for every fixture, and the Reese flow', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d); } });
  t.after(function () { srv.stop(); });

  // sanity: both roles are logged in, /listings2 serves
  assert.ok(srv.adminCookie && srv.staffCookie);
  const page = await fetch(srv.base + '/listings2', { headers: { Cookie: srv.adminCookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="list"/);

  const list = await srv.kendall('GET', '/api/listings2');
  assert.equal(list.items.length, 13);
  assert.equal(list.counts.all, 13);
  assert.equal(list.settings.accept_pct, 80);
  assert.equal(list.settings.reese_can_list, false);

  for (const sku of F.SKUS) {
    await t.test('SKU ' + sku + ': card -> price edit -> preview -> publish -> reload', async function () {
      // 1 card: what the page reads
      let rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.equal(rv.title, F.loadFixture(sku).listing.title, 'saved title, letter for letter');
      if (FIXES[sku]) {
        const r = await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: FIXES[sku] });
        assert.equal(r.success, true, JSON.stringify(r));
      }
      rv = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.deepEqual(rv.attention.filter(function (a) { return a.blocking; }), [], 'nothing blocks now: ' + JSON.stringify(rv.attention));

      // 2 edit price: saved exactly, auto-accept follows, nothing else changes
      const beforeEdit = srv.record(sku);
      const ed = await srv.kendall('POST', '/api/listings2/' + sku + '/edit', { fields: { price: '375' } });
      assert.equal(ed.success, true);
      const afterEdit = srv.record(sku);
      assert.equal(afterEdit.listing.suggested_price, 375);
      assert.equal(ed.review.price.amount, 375);
      assert.equal(ed.review.auto_accept.amount, 300);
      assert.equal(afterEdit.listing.title, beforeEdit.listing.title);
      assert.equal(afterEdit.listing.condition_box, beforeEdit.listing.condition_box);
      assert.equal(afterEdit.listing.description_html, beforeEdit.listing.description_html);
      assert.equal(afterEdit.listing.accept_price, beforeEdit.listing.accept_price, 'old saved accept untouched, nothing reads it');
      assert.equal(afterEdit.listing.decline_price, beforeEdit.listing.decline_price);

      // 3 preview sends nothing and equals what publish sends
      const sentBefore = srv.sentLog().length;
      const pv = await srv.kendall('POST', '/api/listings2/' + sku + '/preview', {});
      assert.equal(pv.success, true, JSON.stringify(pv));
      assert.equal(pv.dry_run, true);
      assert.equal(srv.sentLog().length, sentBefore, 'preview sends nothing');
      const rec1 = srv.record(sku);
      assert.deepEqual(strip(rec1), strip(afterEdit), 'preview does not change the saved record');

      // 4 publish (stubbed eBay): the captured package, field by field, against the saved listing
      const pub = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
      assert.equal(pub.success, true, JSON.stringify(pub));
      const sent = srv.sentLog().slice(-1)[0];
      assert.equal(sent.sku, sku);
      assert.deepEqual(sent.payload, pv.payload, 'what was previewed is what was sent');
      const saved = srv.record(sku);
      const l = saved.listing, p = sent.payload;
      assert.equal(p.title, l.title);
      assert.equal(p.price, 375);
      assert.equal(p.quantity, parseInt(l.quantity || saved.quantity, 10) || 1);
      assert.equal(p.condition_id, saved.condition_override.id);
      assert.equal(p.condition_text, l.condition_box);
      assert.equal(p.description_html, l.description_html);
      assert.deepEqual(p.photos, saved.outputPhotos, 'photo order as saved');
      assert.equal(p.category_id, String(l.category_id));
      assert.equal(p.best_offer.auto_accept_price, 300, 'accept recomputed from the NEW price');
      assert.ok(!/decline/i.test(sent.xml) && !/decline/i.test(JSON.stringify(p)), 'no auto-decline is sent');
      assert.ok(!/<BestOfferDeclinePrice|MinimumBestOfferPrice/.test(sent.xml));
      assert.match(sent.xml, /<BestOfferAutoAcceptPrice currencyID="USD">300\.00</);
      const pkg = L.effectivePackage(saved);
      assert.equal(p.shipping_policy_id, L.bandForPackedOz(pkg.packedOz).id, 'band comes from the final packed weight');
      assert.equal(p.package.packed_oz, pkg.packedOz);
      assert.match(sent.xml, new RegExp('<WeightMajor unit="lbs">' + p.package.weight_lbs + '</WeightMajor><WeightMinor unit="oz">' + p.package.weight_oz + '</WeightMinor>'));
      assert.match(sent.xml, new RegExp('<PackageDepth unit="inches">' + p.package.height + '</PackageDepth>'));
      assert.match(sent.xml, new RegExp('<ShippingProfileID>' + p.shipping_policy_id + '</ShippingProfileID>'));
      Object.keys(p.specifics).forEach(function (k) { assert.equal(p.specifics[k], l.item_specifics[k]); assert.ok(sent.xml.includes('<Name>' + k + '</Name>')); });
      assert.ok(!/Not Specified|See Description/.test(sent.xml), 'no placeholder specifics');
      // 5 the saved listing is unchanged by publishing, except the eBay item number and the copy of what was sent
      assert.deepEqual(strip(saved), strip(afterEdit), 'publishing rewrote nothing');
      assert.ok(saved.ebay_item_id);
      assert.deepEqual(saved.l2.sent.payload, p, 'a copy of exactly what was sent is saved');

      // 6 reload: Listed with the link; price and offers match
      const re = (await srv.kendall('GET', '/api/listings2/review/' + sku)).review;
      assert.equal(re.status, 'listed');
      assert.equal(re.listed.item_id, saved.ebay_item_id);
      assert.match(re.listed.url, /ebay\.com\/itm\//);
      assert.equal(re.price.amount, 375);
      assert.equal(re.auto_accept.amount, 300);
      assert.equal(re.sent_to_ebay.payload.price, 375);
      // already-listed guard
      const again = await srv.kendall('POST', '/api/listings2/' + sku + '/publish', {});
      assert.equal(again.success, false);
      assert.match(again.error, /Already listed/);
    });
  }

  assert.equal(srv.sentLog().length, 13);
  assert.equal(srv.blocked(), '', 'no outbound HTTPS was attempted: ' + srv.blocked());
});

test('Reese flow: Ready for Kendall, cannot list, Kendall approves, edit sends it back to Needs attention; switch lets Reese list', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3183, 3193]); } });
  t.after(function () { srv.stop(); });
  const sku = 3183;
  // 3183 carries a stale audit note; clear it the way Kendall would, by seeing nothing blocking. Make it clean:
  let rv = (await srv.reese('GET', '/api/listings2/review/' + sku)).review;
  assert.equal(rv.status, 'ready');
  // Reese cannot change prices or offers or Settings
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { price: 1 } })).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { accept_pct: 50 } })).__status, 403);
  assert.equal((await srv.reese('POST', '/api/listings2/settings', { reese_can_list: true })).__status, 403);
  assert.equal(srv.record(sku).listing.suggested_price, 99.99, 'a refused edit changes nothing');
  // Reese can change title, weight, box, condition text, lot size
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { condition_box: 'Used. Tested and working. Normal scuffs from office use.' } })).success, true);
  // send to Kendall
  const rfk = await srv.reese('POST', '/api/listings2/' + sku + '/action', { action: 'ready_for_kendall' });
  assert.equal(rfk.success, true, JSON.stringify(rfk));
  assert.equal(rfk.review.status, 'ready_for_kendall');
  assert.equal(rfk.review.approval.sent_by, 'Reese');
  assert.ok(rfk.review.approval.sent_at);
  // Reese cannot list or preview-then-send: the server refuses
  const no = await srv.reese('POST', '/api/listings2/' + sku + '/publish', {});
  assert.equal(no.__status, 403);
  assert.match(no.error, /Waiting for Kendall's approval/);
  assert.equal(srv.sentLog().length, 0);
  // Reese cannot approve
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/action', { action: 'approve' })).__status, 403);
  // Kendall sees it in the filter and approves it
  const lst = await srv.kendall('GET', '/api/listings2');
  assert.equal(lst.counts.ready_for_kendall, 1);
  const ap = await srv.kendall('POST', '/api/listings2/' + sku + '/action', { action: 'approve' });
  assert.equal(ap.review.status, 'ready');
  assert.equal(ap.review.approval.approved_by, 'Kendall');
  // an edit after sending: back to Needs attention, must be sent again
  assert.equal((await srv.reese('POST', '/api/listings2/' + sku + '/edit', { fields: { title: 'Lot of 5 Dell WD19TB Thunderbolt Docking Stations with Cables' } })).success, true);
  rv = (await srv.reese('GET', '/api/listings2/review/' + sku)).review;
  assert.equal(rv.status, 'needs_attention');
  assert.ok(rv.attention.some(function (a) { return a.code === 'reopened'; }));
  assert.equal(rv.approval.stage, null);
  // Reese cannot send it for approval while it still needs attention? it has only the non-blocking reopened note. Send again clears it.
  const again = await srv.reese('POST', '/api/listings2/' + sku + '/action', { action: 'ready_for_kendall' });
  assert.equal(again.success, false, 'an item with a Needs attention reason cannot be sent');
  // Kendall edits it back and sends it back
  const sb = await srv.kendall('POST', '/api/listings2/' + sku + '/action', { action: 'send_back', note: 'Check the cables count' });
  assert.equal(sb.success, true);
  assert.ok(sb.review.attention.some(function (a) { return /Check the cables count/.test(a.text); }));
  assert.equal((await srv.kendall('POST', '/api/listings2/' + sku + '/action', { action: 'send_back' })).success, false, 'a note is required');
  // history records who did what and when
  const hist = srv.record(sku).l2.history.concat(srv.record(sku).listing.edit_history);
  assert.ok(hist.some(function (h) { return h.by === 'Reese' && h.at; }));
  assert.ok(hist.some(function (h) { return h.by === 'Kendall' && h.at; }));
  // Settings switch: off by default; when on, Reese lists his own Ready items without the approval step
  const other = 3193;
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { reese_can_list: true })).success, true);
  await srv.kendall('POST', '/api/listings2/' + other + '/edit', { fields: { price: 80 } });
  // 3193 has a current price-check line. Reese's List is allowed only with no Needs attention reasons.
  const rv2 = (await srv.reese('GET', '/api/listings2/review/' + other)).review;
  const res = await srv.reese('POST', '/api/listings2/' + other + '/publish', {});
  if (rv2.attention.length) assert.equal(res.__status, 403); else assert.equal(res.success, true);
  assert.equal(srv.blocked(), '');
});

test('Reese can list his own Ready item when the Settings switch is on, with nothing else changed', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  assert.equal((await srv.reese('POST', '/api/listings2/3185/publish', {})).__status, 403);
  assert.equal((await srv.kendall('POST', '/api/listings2/settings', { reese_can_list: true })).success, true);
  const rv = (await srv.reese('GET', '/api/listings2/review/3185')).review;
  assert.equal(rv.status, 'ready');
  const r = await srv.reese('POST', '/api/listings2/3185/publish', {});
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(srv.record(3185).l2.sent.by, 'Reese');
});

test('lot size is set directly and weight cases follow the single rule, including an Actual Package', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3189, 3193]); } });
  t.after(function () { srv.stop(); });
  const e = await srv.kendall('POST', '/api/listings2/3189/edit', { fields: { lot_size: 8 } });
  assert.equal(e.review.lot.lot_size, 8);
  assert.equal(e.review.attention.filter(function (a) { return a.code === 'lot_title' || a.code === 'lot_count'; }).length, 0);
  const cases = [
    [{ lbs: 0, oz: 8 }, '0 lb 12 oz', 'GA 6lbs or less'],
    [{ lbs: 3, oz: 0 }, '4 lb 0 oz', 'GA 6lbs or less'],
    [{ lbs: 8, oz: 0 }, '10 lb 0 oz', 'FedEx 6lbs or more'],
    [{ lbs: 25, oz: 0 }, '28 lb 0 oz', 'Heavy Calculated']
  ];
  for (const c of cases) {
    const r = await srv.reese('POST', '/api/listings2/3193/edit', { fields: { scale_weight: c[0] } });
    assert.equal(r.success, true);
    assert.equal(r.review.weight.packed_text, c[1], JSON.stringify(c[0]));
    assert.equal(r.review.shipping.policy_name, c[2]);
    const pv = await srv.kendall('POST', '/api/listings2/3193/preview', {});
    assert.equal(pv.payload.shipping_policy_name, c[2]);
  }
  // an Actual Package Kendall saved is the packed weight, and the band follows it
  await srv.reese('POST', '/api/listings2/3193/edit', { fields: { scale_weight: { lbs: 5, oz: 0 } } });
  assert.equal((await srv.reese('POST', '/api/listings2/3193/edit', { fields: { actual_package: { lbs: 7, oz: 0 } } })).__status, 403, 'only Kendall saves an Actual Package');
  const ap = await srv.kendall('POST', '/api/listings2/3193/edit', { fields: { actual_package: { lbs: 7, oz: 0, length: 16, width: 16, height: 8 } } });
  assert.equal(ap.review.weight.packed_text, '7 lb 0 oz');
  assert.equal(ap.review.shipping.policy_name, 'FedEx 6lbs or more');
  assert.equal(ap.review.weight.actual_package.by, 'Kendall');
  // the review record endpoint shows it (spec 4.13)
  const rr = (await srv.kendall('GET', '/api/listings2/review/3193')).review;
  assert.equal(rr.weight.actual_package.lbs, 7);
  assert.equal(rr.weight.scale_oz, 80);
  assert.ok('lot' in rr && 'approval' in rr && 'edit_history' in rr && 'sent_to_ebay' in rr && 'shipping' in rr);
  assert.ok(!/token|secret|password|pin/i.test(JSON.stringify(rr).replace(/shipping|spinning|pinned/gi, '')), 'no secrets in the review record');
});

test('eBay rejection is shown as eBay\'s reason; nothing falls back silently and nothing is marked listed', async function (t) {
  const srv = await startServer({ reject: true, seed: function (d) { F.seedDataDir(d, [3185]); } });
  t.after(function () { srv.stop(); });
  const before = srv.record(3185);
  const r = await srv.kendall('POST', '/api/listings2/3185/publish', {});
  assert.equal(r.success, false);
  assert.match(r.ebay_reason, /condition 1500 is not valid/);
  assert.equal(srv.sentLog().length, 1, 'one attempt, no retry with a different condition');
  assert.deepEqual(srv.record(3185), before, 'the saved listing is untouched by a rejected send');
});

test('blocked items cannot be listed and say why in plain words; the old page still answers', async function (t) {
  const srv = await startServer({ seed: function (d) { F.seedDataDir(d, [3181, 3192]); } });
  t.after(function () { srv.stop(); });
  const r = await srv.kendall('POST', '/api/listings2/3181/publish', {});
  assert.equal(r.success, false);
  assert.match(r.error, /No weight is saved/);
  const c = await srv.kendall('POST', '/api/listings2/3192/publish', {});
  assert.match(c.error, /Note says 5, photos\/description say 3/);
  assert.equal(srv.sentLog().length, 0);
  const old = await fetch(srv.base + '/api/listings', { headers: { Cookie: srv.adminCookie } });
  assert.equal(old.status, 200);                                       // old page unchanged and working
  const unauth = await fetch(srv.base + '/api/listings2');
  assert.notEqual(unauth.status, 200);
});
