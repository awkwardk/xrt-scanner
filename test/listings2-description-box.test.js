'use strict';
// The editable eBay description on /listings2 cards: server side, against the REAL server.js with the fake eBay.
// Saving goes through POST /api/listings2/:sku/edit { fields: { description_html } }. Nothing is sent to eBay.
// Run: node --test test/listings2-description-box.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../xrt-listings2');
const D = require('./desc-box-fixtures');
const { startServer } = require('./listings2-server');

const NEW_DESC = '<h3>Overview</h3><p>Two Dell Latitude E7450 laptops, tested.</p><ul><li>Two (2) laptops</li><li>Two (2) chargers</li></ul>';

test('cleanDescriptionHtml leaves normal markup alone and takes out script, iframe, object, embed and on... attributes', function () {
  const normal = '<h3>Overview</h3><p>A <b>dock</b> &amp; cable.<br>Turn it on = works.</p><ul><li>One</li></ul><p><a href="https://example.com/x" class="k">link</a> <img src="https://i.example.com/a.jpg" alt="a"></p>';
  assert.equal(L.cleanDescriptionHtml(normal), normal, 'normal description markup is unchanged');
  assert.equal(L.cleanDescriptionHtml('<p>Hi</p><script>alert(1)</script>'), '<p>Hi</p>');
  assert.equal(L.cleanDescriptionHtml('<SCRIPT src="x.js"></SCRIPT><p>a</p>'), '<p>a</p>');
  assert.equal(L.cleanDescriptionHtml('<p>a</p><script>'), '<p>a</p>', 'an unclosed script tag goes too');
  assert.equal(L.cleanDescriptionHtml('<iframe src="x"></iframe><object data="y"></object><embed src="z"><p>ok</p>'), '<p>ok</p>');
  assert.equal(L.cleanDescriptionHtml('<p onclick="x()" class="a">Hi</p>'), '<p class="a">Hi</p>');
  assert.equal(L.cleanDescriptionHtml('<img src=a ONERROR=alert(1)><p onmouseover = \'b\'>t</p>'), '<img src=a><p>t</p>');
  assert.equal(L.descriptionHasContent('  <p> &nbsp; </p> '), false);
  assert.equal(L.descriptionHasContent(''), false);
  assert.equal(L.descriptionHasContent('<p>a</p>'), true);
});

test('saving the description through /edit: both roles, empty refused, unsafe parts stripped, history, listed and protected refused', async function (t) {
  const srv = await startServer({ seed: D.seed });
  t.after(function () { srv.stop(); });

  await t.test('Kendall saves a new description; the review and the preview payload both carry it, eBay is not called', async function () {
    const callsBefore = srv.calls().length;
    const r = await srv.kendall('POST', '/api/listings2/9301/edit', { fields: { description_html: NEW_DESC } });
    assert.equal(r.success, true, JSON.stringify(r));
    assert.equal(srv.record(9301).listing.description_html, NEW_DESC, 'saved exactly as typed');
    assert.equal(r.review.description_html, NEW_DESC);
    const pv = await srv.kendall('POST', '/api/listings2/9301/preview', {});
    assert.equal(pv.payload.description_html, NEW_DESC, 'what eBay would get is the saved description');
    const h = srv.record(9301).listing.edit_history;
    const last = h[h.length - 1];
    assert.equal(last.field, 'description_html'); assert.equal(last.by, 'Kendall'); assert.equal(last.to, '(updated)');
    assert.ok(r.review.edit_history.some(function (e) { return e.field === 'description_html' && e.by === 'Kendall'; }), 'Who changed what shows it');
    assert.equal(srv.calls().length, callsBefore, 'no eBay call');
  });

  await t.test('Reese saves a description on an unlisted card; it is logged as Reese and reopens a card sent for approval', async function () {
    assert.equal(srv.record(9302).l2.stage, 'ready_for_kendall');
    const r = await srv.reese('POST', '/api/listings2/9302/edit', { fields: { description_html: NEW_DESC + '<p>Reese</p>' } });
    assert.equal(r.success, true, JSON.stringify(r));
    const rec = srv.record(9302);
    assert.equal(rec.listing.description_html, NEW_DESC + '<p>Reese</p>');
    assert.equal(rec.l2.stage, null, 'back from Ready for Kendall');
    assert.equal(rec.l2.reopened.by, 'Reese');
    const h = rec.listing.edit_history;
    assert.equal(h[h.length - 1].field, 'description_html'); assert.equal(h[h.length - 1].by, 'Reese');
  });

  await t.test('what the visual editor sends (headings, paragraphs, lists, bold, line breaks, tables) is saved tag for tag', async function () {
    const fromEditor = "<h3>Overview</h3><p>Two Dell laptops &amp; chargers.<br>Second line&nbsp;here.</p><h3>What's Included</h3><ul><li>Two (2) laptops</li><li><b>Two</b> chargers<ul><li>65W</li></ul></li></ul><table border=\"1\"><tbody><tr><th>Model</th><td colspan=\"2\">E7450</td></tr></tbody></table><p><a href=\"https://www.dell.com\">Dell</a> <img src=\"https://i.example.com/a.jpg\" alt=\"a\"></p>";
    for (const who of ['kendall', 'reese']) {
      const r = await srv[who]('POST', '/api/listings2/9301/edit', { fields: { description_html: fromEditor } });
      assert.equal(r.success, true, JSON.stringify(r));
      const saved = srv.record(9301).listing.description_html;
      assert.equal(saved, fromEditor, who + ': saved exactly');
      for (const tag of ['<h3>', '<p>', '<ul>', '<li>', '<b>', '<br>', '<table border="1">', '<td colspan="2">']) assert.ok(saved.includes(tag), tag);
    }
  });

  await t.test('an empty description is refused for both roles and nothing changes', async function () {
    const before = srv.record(9301).listing.description_html;
    for (const who of ['kendall', 'reese']) {
      for (const v of ['', '   ', '<p> </p>', '<p>&nbsp;</p>', '<script>alert(1)</script>']) {
        const r = await srv[who]('POST', '/api/listings2/9301/edit', { fields: { description_html: v } });
        assert.equal(r.__status, 400, who + ' ' + JSON.stringify(v));
        assert.equal(r.success, false);
        assert.equal(r.error, 'The description cannot be empty.');
      }
    }
    assert.equal(srv.record(9301).listing.description_html, before);
  });

  await t.test('script, iframe, object, embed and on... attributes are stripped on save; the rest stays', async function () {
    const typed = '<h3>Overview</h3><p onclick="steal()">Safe text.</p><script>alert(1)</script><iframe src="https://x.example"></iframe><img src="https://i.example.com/a.jpg" onerror="alert(2)"><ul><li>Item</li></ul>';
    const r = await srv.reese('POST', '/api/listings2/9301/edit', { fields: { description_html: typed } });
    assert.equal(r.success, true, JSON.stringify(r));
    const saved = srv.record(9301).listing.description_html;
    assert.equal(saved, '<h3>Overview</h3><p>Safe text.</p><img src="https://i.example.com/a.jpg"><ul><li>Item</li></ul>');
    assert.doesNotMatch(saved, /script|iframe|onerror|onclick/i);
  });

  await t.test('Reese gets 403 on a listed item; Kendall can change the app copy of a listed item and eBay is not called', async function () {
    const before = srv.record(9303).listing.description_html;
    const r = await srv.reese('POST', '/api/listings2/9303/edit', { fields: { description_html: NEW_DESC } });
    assert.equal(r.__status, 403);
    assert.equal(srv.record(9303).listing.description_html, before, 'nothing changed');
    const callsBefore = srv.calls().length;
    const k = await srv.kendall('POST', '/api/listings2/9303/edit', { fields: { description_html: NEW_DESC } });
    assert.equal(k.success, true, JSON.stringify(k));
    assert.equal(srv.record(9303).listing.description_html, NEW_DESC);
    assert.equal(srv.calls().length, callsBefore, 'saving never sends to eBay');
  });

  await t.test('a protected SKU is refused for both roles', async function () {
    const before = srv.record(3099).listing.description_html;
    for (const who of ['kendall', 'reese']) {
      const r = await srv[who]('POST', '/api/listings2/3099/edit', { fields: { description_html: NEW_DESC } });
      assert.equal(r.__status, 403, who);
      assert.match(r.error, /protected/);
    }
    assert.equal(srv.record(3099).listing.description_html, before);
  });
});
