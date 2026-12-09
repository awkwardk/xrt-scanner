'use strict';
// Builds a throwaway DATA_DIR for phone UI tests. No eBay token file, no real listings.
const fs = require('fs');
const path = require('path');

function auditFingerprint(record) {
  record = record || {};
  const listing = record.listing || {};
  const meta = record.meta || {};
  const spec = listing.item_specifics || {};
  const specStr = Object.keys(spec).sort().map(function (k) { return k + '=' + spec[k]; }).join('|');
  const desc = String(listing.description_html || '');
  return [
    listing.suggested_price, listing.title, desc.length + ':' + desc.slice(0, 240),
    meta.grade, record.quantity || meta.quantity || listing.quantity,
    listing.is_lot ? 1 : 0, listing.lot_quantity,
    record.ebay_category_id || listing.category_id, specStr, listing.price_note || ''
  ].join('||');
}

function writeItem(dataDir, record) {
  const dir = path.join(dataDir, 'items', String(record.sku));
  fs.mkdirSync(dir, { recursive: true });
  record.listing = record.listing || {};
  record.listing.audit = record.listing.audit || { verdict: 'pass', reasons: ['Phone check fixture'], fingerprint: '' };
  record.listing.audit.fingerprint = auditFingerprint(record);
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(record, null, 2));
}

function seed(dataDir) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  // Grade stays B on purpose. The card label comes from the saved condition.
  writeItem(dataDir, {
    sku: 4242,
    quantity: 1,
    condition_id: 3000,
    condition_override: { id: 3000, by: 'intake' },
    entered_length: 8,
    entered_width: 6,
    entered_height: 3,
    entered_weight_lbs: 2,
    shipping_tier: { rawLbs: 2, rawOz: 0, finalLbs: 3, finalOz: 0, boxSize: '22x13x15', shippingPolicyId: '272423749015', tier: 3 },
    meta: { grade: 'B', grade_explicit: true, shelf: 'A1', quantity: 1, photoCount: 0, condition_id: 3000, condition_source: 'override' },
    listing: {
      title: 'Test Widget',
      box_dimensions: '22x13x15',
      condition_id: 3000,
      condition_box: 'Used and tested.',
      description_html: '<p>Test widget for the phone check.</p>',
      suggested_price: 40,
      avg_sold_price: 45,
      price_low: 30,
      price_high: 55,
      accept_price: 36,
      decline_price: 27,
      is_lot: false,
      lot_quantity: 1,
      item_specifics: { Brand: 'Acme' },
      price_note: '',
      audit: { verdict: 'pass', reasons: ['Phone check fixture'], fingerprint: '' }
    }
  });
  writeItem(dataDir, {
    sku: 3178,
    quantity: 1,
    condition_id: 3000,
    condition_override: { id: 3000, by: 'intake' },
    meta: { grade: 'B', grade_explicit: true, shelf: 'C3', quantity: 1, photoCount: 0, condition_id: 3000, condition_source: 'override' },
    listing: {
      title: 'Low Price Radio',
      condition_id: 3000,
      condition_box: 'Used, price checked.',
      description_html: '<p>Used radio, price checked by hand.</p>',
      suggested_price: 12,
      avg_sold_price: 48,
      price_low: 30,
      price_high: 60,
      accept_price: 10,
      decline_price: 8,
      is_lot: false,
      lot_quantity: 1,
      item_specifics: { Brand: 'Acme' },
      price_note: 'Manual price is under the sold range.',
      audit: {
        verdict: 'fail',
        suggested_price: 40,
        reasons: ['Price looks too low versus sold comps'],
        fingerprint: ''
      }
    }
  });
  writeItem(dataDir, {
    sku: 4243,
    quantity: 1,
    condition_id: 7000,
    condition_override: { id: 7000, by: 'intake' },
    meta: { grade: 'B', grade_explicit: false, shelf: 'B2', quantity: 1, photoCount: 0, condition_id: 7000, condition_source: 'override' },
    listing: {
      title: 'Broken Radio',
      condition_id: 7000,
      condition_box: 'Saved for-parts notes.',
      description_html: '<p>Saved for-parts description.</p>',
      suggested_price: 15,
      avg_sold_price: 18,
      price_low: 10,
      price_high: 25,
      accept_price: 12,
      decline_price: 8,
      is_lot: false,
      lot_quantity: 1,
      item_specifics: { Brand: 'Acme' },
      price_note: ''
    }
  });
  fs.writeFileSync(path.join(dataDir, 'promoted-report.json'), JSON.stringify({
    at: '2026-12-03T23:34:55.000Z',
    reportAt: '2026-12-03T23:34:55.000Z',
    dateFrom: '2026-11-26T23:34:55.000Z',
    dateTo: '2026-12-03T23:34:55.000Z',
    pending: false,
    previous: false,
    suggestions: [{
      itemId: '1001',
      title: 'Test Widget',
      ad_fees: 12.5,
      attributed_sales: 40,
      current_rate: null,
      suggested_rate: null,
      text: 'Check the rate in Seller Hub.',
      apply: false
    }]
  }, null, 2));
  return dataDir;
}

module.exports = { seed: seed, auditFingerprint: auditFingerprint };
