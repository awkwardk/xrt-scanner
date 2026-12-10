'use strict';
// node test/listings2-report.js            prints the before/after table (old page vs /listings2) for fixtures 3181-3193
// node test/listings2-report.js --write    rewrites test/fixtures/listings/expected-listings2.json (reviewed by hand, then asserted by the tests)
const fs = require('fs');
const path = require('path');
const L = require('../xrt-listings2');
const F = require('./listings2-fixtures');

const SETTINGS = {}; // Settings default: auto-accept 80%
function rows() {
  const all = F.SKUS.map(function (s) { return F.buildRecord(s); });
  return F.SKUS.map(function (sku) {
    const rec = F.buildRecord(sku);
    const l = rec.listing;
    const rv = L.reviewRecord(rec, { siblings: all, settings: SETTINGS });
    // what the old page shows for the same saved data
    const oldTitle = ((l.quantity || 1) > 1 ? 'LOT OF ' + l.quantity + ': ' : '') + l.title;
    const old = {
      title: oldTitle, price: l.suggested_price, accept: l.accept_price, decline: l.decline_price,
      condition_text: l.condition_box,
      packed: l.listed_weight ? (l.listed_weight + ' ' + (l.listed_weight_unit || '')).trim() : 'none',
      band: l.shipping_policy || '', status: 'Draft (no status; shows a pile of notes)'
    };
    const now = {
      title: rv.title, price: rv.price.amount, accept: rv.auto_accept.amount, decline: 'not shown, not sent',
      condition_text: rv.condition.text,
      packed: rv.weight.packed_text || 'none', band: rv.shipping ? rv.shipping.policy_name : 'none', status: rv.status_label + (rv.attention.length ? ' (' + rv.attention.length + ')' : '')
    };
    return { sku: sku, old: old, now: now, reasons: rv.attention.map(function (a) { return a.code; }) };
  });
}
function expected() {
  const out = {};
  rows().forEach(function (r) {
    out[r.sku] = { title: r.now.title, price: r.now.price, auto_accept: r.now.accept, condition_text: r.now.condition_text, packed_weight: r.now.packed, band: r.now.band, status: r.now.status, reasons: r.reasons };
  });
  return out;
}
if (require.main === module) {
  if (process.argv.includes('--write')) {
    fs.writeFileSync(path.join(__dirname, 'fixtures', 'listings', 'expected-listings2.json'), JSON.stringify(expected(), null, 2) + '\n');
    console.log('wrote expected-listings2.json');
  } else {
    const diffs = [];
    rows().forEach(function (r) {
      ['title', 'price', 'accept', 'decline', 'condition_text', 'packed', 'band', 'status'].forEach(function (f) {
        if (String(r.old[f]) !== String(r.now[f])) diffs.push('| ' + r.sku + ' | ' + f + ' | ' + String(r.old[f]).replace(/\|/g, '/').slice(0, 90) + ' | ' + String(r.now[f]).replace(/\|/g, '/').slice(0, 90) + ' |');
      });
    });
    console.log('| SKU | Field | Old page | /listings2 |\n| --- | --- | --- | --- |\n' + diffs.join('\n'));
  }
}
module.exports = { rows, expected };
