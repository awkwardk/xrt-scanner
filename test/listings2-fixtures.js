'use strict';
// Builds full saved records from the committed fixtures (test/fixtures/listings/3181.json to 3193.json).
// The fixtures hold only the "listing" part. Where a test needs something the per-item endpoint leaves out,
// it is built here from what docs/LISTING_PAGE_SPEC.md describes:
//   - photos: 6 photo stems per item (the scale photo is not counted), Section 4.2
//   - the condition choice: saved as the operator's pick from the fixture's saved condition_id, Section 4.1
//   - the raw scale weight: the fixture's shipping_weight is scale + 8 oz of box weight (3193: 64.9 oz = the spec's
//     "scale 3 lb 8.9 oz" + 8 oz), so the scale reading is shipping_weight - 8. 3181 has no weight, so none is built.
//   - Reese's raw notes (meta.voice_transcript) for the lot-count drafts, Sections 4.12 and 6b (3191, 3192).
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'fixtures', 'listings');
const SKUS = [];
for (let s = 3181; s <= 3193; s++) SKUS.push(s);

function loadFixture(sku) { return JSON.parse(fs.readFileSync(path.join(DIR, sku + '.json'), 'utf8')); }

const NOTES = {
  3191: 'Lot of five Dell WD19S docking station sealed new old stock part number 07GFHN with power supply',
  3192: 'Lot of five Dell WD19S docking station sealed new old stock boxes have damage part number 07GFHN with power supply'
};

function buildRecord(sku, opts) {
  opts = opts || {};
  const fx = loadFixture(sku);
  const l = JSON.parse(JSON.stringify(fx.listing));
  const rec = {
    sku: sku,
    quantity: l.quantity || 1,
    condition_id: l.condition_id,
    condition_override: { id: l.condition_id, by: 'intake' },
    outputPhotos: [1, 2, 3, 4, 5, 6].map(function (i) { return 'photo_' + i; }),
    meta: { grade: l.grade || 'B', grade_explicit: true, quantity: l.quantity || 1, photoCount: 6, condition_id: l.condition_id, condition_source: 'override' },
    listing: l
  };
  if (NOTES[sku]) rec.meta.voice_transcript = NOTES[sku];
  if (l.shipping_weight && !opts.noScale) {
    const raw = Math.round((l.shipping_weight - 8) * 10) / 10;
    rec.shipping_tier = { rawLbs: Math.floor(raw / 16), rawOz: Math.round((raw % 16) * 10) / 10 };
  }
  return rec;
}

function seedDataDir(dataDir, skus) {
  (skus || SKUS).forEach(function (sku) {
    const rec = buildRecord(sku);
    const dir = path.join(dataDir, 'items', String(sku));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec, null, 2));
    // six stand-in photo files (not real pictures), so the real photo-upload code has something to read
    rec.outputPhotos.forEach(function (stem, i) { fs.writeFileSync(path.join(dir, stem + '.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, i, 0xff, 0xd9])); });
  });
}

/** A NEW item the way the intake leaves it: scale reading, photos, a writer-style listing, a chosen condition, no eBay number. */
function buildNewDraft(sku, o) {
  o = o || {};
  const base = loadFixture(3183).listing;
  const l = JSON.parse(JSON.stringify(base));
  ['accept_price', 'decline_price', 'ai_snapshot', 'edit_history', 'price_history', 'price_override', 'audit', 'sold_comps', 'new_comps', 'price_rule'].forEach(function (k) { delete l[k]; });
  l.title = o.title || 'Lot of 3 Dell Latitude E7450 14 inch Laptops Core i5 8GB';
  l.description_html = '<h3>Overview</h3><p>Three Dell Latitude E7450 business laptops.</p><h3>What\'s Included</h3><ul><li>Three (3) Dell Latitude E7450 laptops</li><li>Three (3) charger cables</li></ul><h3>Condition</h3><p>Used with light scuffs.</p><h3>Testing Notes</h3><p>Powers on. Not tested further.</p><h3>Specifications</h3><ul><li>Brand: Dell</li><li>Model: Latitude E7450</li></ul><p>Please see pictures for condition and what\'s included. Only the items shown are included.</p>';
  l.condition_box = 'Used. Powers on. Light scuffs.';
  l.item_specifics = { Brand: 'Dell', Model: 'Latitude E7450' };
  l.suggested_price = o.price || 300; l.avg_sold_price = l.suggested_price; l.price_confidence = 'ok'; l.price_basis = 'no_solds';
  l.is_lot = true; l.lot_quantity = 1; l.quantity = 1; l.custom_sku = sku + '-A1';
  l.box_dimensions = '15x12x6'; l.package_length = 15; l.package_width = 12; l.package_height = 6; l.listed_weight = 6; l.listed_weight_unit = 'lbs';
  const stems = []; for (let i = 1; i <= (o.photos || 8); i++) stems.push('photo_' + i);
  return { sku: sku, quantity: 1, condition_id: 3000, condition_override: { id: 3000, by: 'intake' }, outputPhotos: stems,
    meta: { grade: 'B', grade_explicit: true, quantity: 1, photoCount: stems.length, condition_id: 3000, condition_source: 'override', voice_transcript: 'three Dell Latitude laptops used' },
    shipping_tier: { rawLbs: 4, rawOz: 2 }, listing: l };
}
function seedNewDraft(dataDir, sku, o) {
  const rec = buildNewDraft(sku, o);
  const dir = path.join(dataDir, 'items', String(sku));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec, null, 2));
  rec.outputPhotos.forEach(function (stem, i) { fs.writeFileSync(path.join(dir, stem + '.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, i, 0xff, 0xd9])); });
  return rec;
}

module.exports = { buildNewDraft, seedNewDraft, SKUS, loadFixture, buildRecord, seedDataDir };
