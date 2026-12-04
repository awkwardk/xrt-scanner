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

function seed(dataDir) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const sku = '4242';
  const dir = path.join(dataDir, 'items', sku);
  fs.mkdirSync(dir, { recursive: true });
  const record = {
    sku: 4242,
    quantity: 1,
    meta: { grade: 'B', grade_explicit: true, shelf: 'A1', quantity: 1, photoCount: 0 },
    listing: {
      title: 'Test Widget',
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
  };
  record.listing.audit.fingerprint = auditFingerprint(record);
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(record, null, 2));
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
