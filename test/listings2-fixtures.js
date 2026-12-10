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

module.exports = { SKUS, loadFixture, buildRecord, seedDataDir };
