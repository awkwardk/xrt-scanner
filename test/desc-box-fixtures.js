'use strict';
// Items for the description box tests (node test and test/ui13). Built from the committed listings2 fixtures.
//   9301 draft, Needs attention          9302 draft sent for Kendall's approval (reopens on edit)
//   9303 already listed on eBay          3099 protected SKU (refused on every edit path)
const fs = require('fs');
const path = require('path');
const F = require('./listings2-fixtures');
const L = require('../xrt-listings2');

function write(dataDir, rec) { fs.writeFileSync(path.join(dataDir, 'items', String(rec.sku), 'listing.json'), JSON.stringify(rec, null, 2)); }

function seed(dataDir) {
  F.seedNewDraft(dataDir, 9301, { price: 300 });
  const rfk = F.seedNewDraft(dataDir, 9302, { title: 'Dell Latitude E7450 14 inch Laptops Core i5 8GB Tested', price: 200 });
  rfk.l2 = { stage: L.STAGES.RFK, history: [] };
  write(dataDir, rfk);
  const listed = F.seedNewDraft(dataDir, 9303, { title: 'Lot of 4 Dell Latitude E7450 14 inch Laptops Core i5 8GB', price: 250 });
  listed.ebay_item_id = '110000009303'; listed.ebay_listing_url = 'https://www.ebay.com/itm/' + listed.ebay_item_id; listed.ebay_offer_status = 'ACTIVE';
  listed.published_price = 250; listed.listed_at = listed.published_at = '2026-12-09T10:00:00.000Z';
  listed.l2 = { sent: { at: '2026-12-09T10:00:00.000Z', by: 'Kendall', payload: L.buildPayload(listed, { settings: {} }), ebay_item_id: listed.ebay_item_id } };
  write(dataDir, listed);
  F.seedNewDraft(dataDir, 3099, { title: 'Protected item 3099 Dell Latitude E7450', price: 100 });
}

module.exports = { seed };
