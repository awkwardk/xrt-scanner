'use strict';
// Dec 14 drafts 3238-3253 as test fixtures. The real drafts are not in the repo, so each record here is built from what was reported about it
// (the evidence in the task). Where a number is not known (a price, a sale) it is a plausible stand-in and is labelled as such in the test.
const fs = require('fs');
const path = require('path');
const F = require('./listings2-fixtures');

const CLOSING = "Please see pictures for condition and what's included. Only the items shown are included.";
function desc(parts) {
  return ['Overview', "What's Included", 'Condition', 'Testing Notes', 'Specifications'].map(function (h) {
    return parts[h] === undefined ? '' : '<h3>' + h + '</h3>' + parts[h];
  }).join('') + '<p>' + CLOSING + '</p>';
}
function base(sku, o) {
  const l = JSON.parse(JSON.stringify(F.loadFixture(3183).listing));
  ['accept_price', 'decline_price', 'ai_snapshot', 'edit_history', 'price_history', 'price_override', 'audit', 'sold_comps', 'new_comps', 'price_rule', 'lot_count_choice'].forEach(function (k) { delete l[k]; });
  Object.assign(l, {
    condition_id: o.condition_id || 3000, parts_repair: (o.condition_id || 3000) === 7000,
    title: o.title, condition_box: o.condition_box || 'Used condition. Powers on.', description_html: o.description_html,
    item_specifics: o.specifics, suggested_price: o.price == null ? 100 : o.price, ai_suggested_price: o.ai || o.price || 100,
    is_lot: !!o.lot, lot_quantity: o.lot || 1, quantity: 1, custom_sku: sku + '-B2', price_confidence: 'ok', price_basis: 'sold_median',
    box_dimensions: '16x12x12', package_length: 16, package_width: 12, package_height: 12, listed_weight: 8, listed_weight_unit: 'lbs'
  });
  const stems = [1, 2, 3, 4, 5, 6].map(function (i) { return 'photo_' + i; });
  const cid = o.condition_id || 3000;
  const rec = {
    sku: sku, quantity: 1, condition_id: cid, condition_override: { id: cid, by: 'intake' }, outputPhotos: stems, ebay_category_id: '171485', ebay_category_name: o.category || 'Other',
    meta: { grade: 'B', grade_explicit: true, quantity: 1, photoCount: 7, condition_id: cid, condition_source: 'override', voice_transcript: o.notes || '', notes: o.notes || '' },
    listing: l
  };
  if (o.tier) { rec.shipping_tier = o.tier; rec.meta.shipping_tier = o.tier; }
  if (o.scaleWarning) { rec.scale_warning = true; rec.meta.scale_warning = true; rec.meta.scale_lbs = o.scaleWarning.lbs; rec.meta.scale_oz = o.scaleWarning.oz; }
  if (o.noScale) { rec.no_scale_detected = true; rec.meta.no_scale_detected = true; }
  return rec;
}
const SCANNER_SPECS = { Brand: 'Fujitsu', Model: 'fi-7160', Type: 'Document Scanner' };

const BUILD = {
  // 3240: UniFi Dream Router. A NETGEAR MS80 sale ($35) must never count (the test adds the sales).
  3240: function () { return base(3240, { title: 'Ubiquiti UniFi Dream Router UDR Wi-Fi 6 Router', price: 150, ai: 150, specifics: { Brand: 'Ubiquiti', Model: 'UDR', Type: 'Router' }, category: 'Wireless Routers',
    notes: 'Ubiquiti UniFi Dream Router UDR powers on 2 lbs 4 oz 9x7x4', tier: { rawLbs: 2, rawOz: 4 },
    description_html: desc({ Overview: '<p>Ubiquiti UniFi UDR router.</p>', "What's Included": '<ul><li>Router</li></ul>', Condition: '<p>Light wear.</p>', Specifications: '<ul><li>Brand: Ubiquiti</li></ul>' }) }); },
  // 3242: scanner, notes say the power supply is not included; the listing only says "Scanner only as shown in photos"; empty Overview; no scale photo
  3242: function () { return base(3242, { title: 'Fujitsu fi-7160 Document Scanner', price: 120, specifics: SCANNER_SPECS, category: 'Scanners', noScale: true,
    notes: 'Fujitsu fi-7160 scanner powers on. Power supply not included. 7 lbs 6 oz 20x12x10',
    description_html: desc({ Overview: '', "What's Included": '<ul><li>Scanner only as shown in photos</li></ul>', Condition: '<p>Light wear.</p>', 'Testing Notes': '<p>Powers on.</p>', Specifications: '<ul><li>Brand: Fujitsu</li></ul>' }) }); },
  3243: function () { return base(3243, { title: 'Fujitsu fi-7160 Document Scanner', price: 120, specifics: SCANNER_SPECS, category: 'Scanners', noScale: true, notes: 'Fujitsu fi-7160 scanner tested 7 lbs 2 oz 20x12x10',
    description_html: desc({ Overview: '<p>A Fujitsu scanner.</p>', "What's Included": '<ul><li>Scanner</li></ul>', Condition: '<p>Light wear.</p>', 'Testing Notes': '<p>Tested.</p>', Specifications: '<ul><li>Brand: Fujitsu</li></ul>' }) }); },
  3244: function () { return base(3244, { title: 'Fujitsu fi-7160 Document Scanner', price: 120, specifics: SCANNER_SPECS, category: 'Scanners', noScale: true, notes: 'Fujitsu fi-7160 scanner tested 6 lbs 12 oz 20x12x10',
    description_html: desc({ Overview: '<p></p>', "What's Included": '<ul><li>Scanner</li></ul>', Condition: '<p>Light wear.</p>', 'Testing Notes': '<p>Tested.</p>', Specifications: '<ul><li>Brand: Fujitsu</li></ul>' }) }); },
  // 3246 / 3247: speakers whose comps are weak; the learned +21% rule must not apply
  3246: function () { return base(3246, { title: 'Bose Lifestyle Acoustimass Speaker System', price: 80, ai: 80, specifics: { Brand: 'Bose', Model: 'Lifestyle', Type: 'Speaker System' }, category: 'Speakers', notes: 'Bose speaker system powers on',
    tier: { rawLbs: 12, rawOz: 0 }, description_html: desc({ Overview: '<p>A Bose speaker system.</p>', "What's Included": '<ul><li>Bose module</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Bose</li></ul>' }) }); },
  // 3247: first photo shows the Bose module and 2 cubes, no speaker wires
  3247: function () { return base(3247, { title: 'Bose Lifestyle Acoustimass Module with 2 Cube Speakers', price: 90, ai: 90, specifics: { Brand: 'Bose', Model: 'Lifestyle', Type: 'Speaker System' }, category: 'Speakers', notes: 'Bose module and two cube speakers',
    tier: { rawLbs: 10, rawOz: 0 }, description_html: desc({ Overview: '<p>Bose module with two cube speakers.</p>', "What's Included": '<ul><li>Bose module</li><li>Two cube speakers</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Bose</li></ul>' }) }); },
  3248: function () { return base(3248, { title: 'Anker USB 3.0 Type-C /Repair For Parts', price: 25, specifics: { Brand: 'Anker', Model: 'A83', Type: 'Docking Station' }, category: 'Docks', condition_id: 7000, notes: 'dock does not work',
    tier: { rawLbs: 1, rawOz: 4 }, description_html: desc({ Overview: '<p>Anker dock.</p>', "What's Included": '<ul><li>Dock</li></ul>', Condition: '<p>Worn.</p>', Specifications: '<ul><li>Brand: Anker</li></ul>' }) }); },
  // 3249: first photo shows 4 docks, no adapters; the listing says nothing either way
  3249: function () { return base(3249, { title: 'Lot of 4 Dell WD19S Docking Stations', price: 160, lot: 4, specifics: { Brand: 'Dell', Model: 'WD19S', Type: 'Docking Station' }, category: 'Docks', notes: 'four Dell WD19S docks tested',
    tier: { rawLbs: 8, rawOz: 0 }, description_html: desc({ Overview: '<p>Four Dell WD19S docking stations.</p>', "What's Included": '<ul><li>Four (4) Dell WD19S docking stations</li></ul>', Condition: '<p>Used.</p>', 'Testing Notes': '<p>Tested.</p>', Specifications: '<ul><li>Brand: Dell</li></ul>' }) }); },
  // 3250: photo reading flagged (2 lb 20 oz: oz over 15 with pounds), Reese's notes have the weight; blocked today
  3250: function () { return base(3250, { title: 'Cisco Catalyst 2960 Switch', price: 60, specifics: { Brand: 'Cisco', Model: '2960', Type: 'Network Switch' }, category: 'Switches', scaleWarning: { lbs: 2, oz: 20 },
    notes: 'Cisco Catalyst 2960 switch powers on 4 lbs 8 oz 17x10x3',
    description_html: desc({ Overview: '<p>A Cisco switch.</p>', "What's Included": '<ul><li>Switch</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Cisco</li></ul>' }) }); },
  // 3252: for-parts lot, no scale photo, notes weight; no comps (priced by Kendall)
  3252: function () { return base(3252, { title: 'Lot of 6 Assorted Thin Clients For Parts Or Repair', price: 30, lot: 6, condition_id: 7000, specifics: { Brand: 'HP', Model: 't520', Type: 'Thin Client' }, category: 'Thin Clients', noScale: true,
    notes: 'six HP t520 thin clients for parts 12 lbs 2 oz 18x14x10',
    description_html: desc({ Overview: '<p>Six HP thin clients for parts.</p>', "What's Included": '<ul><li>Six thin clients</li></ul>', Condition: '<p>For parts.</p>', Specifications: '<ul><li>Brand: HP</li></ul>' }) }); },
  3253: function () { return base(3253, { title: 'Lot of 4 Zebra Printer Heads For Parts Or Repair', price: 40, lot: 4, condition_id: 7000, specifics: { Brand: 'Zebra', Model: 'ZT410', Type: 'Printer' }, category: 'Printers',
    notes: 'four Zebra ZT410 heads for parts', tier: { rawLbs: 6, rawOz: 0 },
    description_html: desc({ Overview: '<p>Four Zebra printer heads for parts.</p>', "What's Included": '<ul><li>Four heads</li></ul>', Condition: '<p>For parts.</p>', Specifications: '<ul><li>Brand: Zebra</li></ul>' }) }); }
};
// ───── fixtures from the REAL saved text quoted in the PR #71 review (facts only: the full saved JSON is not in the repo) ─────
// Swap these for the real saved JSON (GET /api/listings/dual/<sku>) when it is committed; the tests only rely on the quoted facts.
const OV = function (t) { return '<p>' + t + '</p>'; };
const ISCAN = { Brand: 'Fujitsu', Model: 'iX500', Type: 'Document Scanner' };
const REAL = {
  // 3240: ai_suggested_price 35 (the comp price had replaced it), model_estimate 199.99
  3240: function () { const r = base(3240, { title: 'Ubiquiti UniFi Dream Router UDR Wi-Fi 6 Router', price: 35, ai: 35, specifics: { Brand: 'Ubiquiti', Model: 'UDR', Type: 'Router' }, category: 'Wireless Routers', notes: 'Ubiquiti UniFi Dream Router UDR powers on 2 lbs 4 oz 9x7x4', tier: { rawLbs: 2, rawOz: 4 },
    description_html: desc({ Overview: OV('The Ubiquiti UniFi Dream Router UDR is designed for small offices that need a router and access point in one unit.'), "What's Included": '<ul><li>Router</li></ul>', Condition: '<p>Light wear.</p>', Specifications: '<ul><li>Brand: Ubiquiti</li></ul>' }) });
    r.listing.model_estimate = 199.99; r.listing.price_basis = 'sold_median'; return r; },
  // 3242: Fujitsu ScanSnap iX500; the condition text says "Scanner only as shown in photos"; the saved notes say the power supply is not included
  3242: function () { return base(3242, { title: 'Fujitsu ScanSnap iX500 Document Scanner', price: 120, specifics: ISCAN, category: 'Scanners', noScale: true, condition_box: 'Used condition. Scanner only as shown in photos.',
    notes: 'Fujitsu ScanSnap iX500 powers on. Power supply not included. 7 lbs 6 oz 20x12x10',
    description_html: desc({ Overview: '', "What's Included": '<ul><li>Fujitsu ScanSnap iX500 scanner</li></ul>', Condition: '<p>Light wear.</p>', Specifications: '<ul><li>Brand: Fujitsu</li><li>Model: iX500</li></ul>' }) }); },
  // 3243: same scanner; lists its power cord, notes carry "no power cord damage"
  3243: function () { return base(3243, { title: 'Fujitsu ScanSnap iX500 Document Scanner', price: 120, specifics: ISCAN, category: 'Scanners', noScale: true, notes: 'Fujitsu ScanSnap iX500 tested, no power cord damage, no cable wear, no missing cables. 7 lbs 2 oz 20x12x10',
    description_html: desc({ Overview: OV('The Fujitsu ScanSnap iX500 is designed for high volume document scanning.'), "What's Included": '<ul><li>Fujitsu ScanSnap iX500 scanner</li><li>Power cord</li></ul>', Condition: '<p>Light wear.</p>', Specifications: '<ul><li>Brand: Fujitsu</li></ul>' }) }); },
  // 3238: Intermec CN50 lot, title as saved
  3238: function () { return base(3238, { title: 'Lot of 4 Intermec CN50 Mobile Computer Barcode Scanner Charger As-Is', price: 120, lot: 4, condition_id: 7000, specifics: { Brand: 'Intermec', Model: 'CN50', Type: 'Mobile Computer' }, category: 'Barcode Scanners', notes: 'four Intermec CN50 sold as is',
    tier: { rawLbs: 4, rawOz: 0 }, description_html: desc({ Overview: OV('The Intermec CN50 is designed for warehouse data collection.'), "What's Included": '<ul><li>Four (4) Intermec CN50 mobile computers</li></ul>', Condition: '<p>Sold as is.</p>', Specifications: '<ul><li>Brand: Intermec</li></ul>' }) }); },
  // 3246: Polk Audio TL1900 subwoofer; the title carries shorthand (Sub Black 10)
  3246: function () { return base(3246, { title: 'Polk Audio TL1900 Sub Black 10 Powered Subwoofer', price: 80, specifics: { Brand: 'Polk Audio', Model: 'TL1900', Type: 'Powered Subwoofer' }, category: 'Speakers', notes: 'Polk Audio TL1900 subwoofer powers on', tier: { rawLbs: 20, rawOz: 0 },
    description_html: desc({ Overview: OV('The Polk Audio TL1900 is designed for home theater bass.'), "What's Included": '<ul><li>Subwoofer</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Polk Audio</li></ul>' }) }); },
  // 3248: Lot of 3 Dell D6000, for parts, title with the stray slash (condition 7000)
  3248: function () { return base(3248, { title: 'Lot of 3 Dell D6000 Universal Docking Station USB 3.0 Type-C /Repair For Parts', price: 45, lot: 3, condition_id: 7000, specifics: { Brand: 'Dell', Model: 'D6000', Type: 'Docking Station' }, category: 'Docks', notes: 'three Dell D6000 docks do not work',
    tier: { rawLbs: 6, rawOz: 0 }, description_html: desc({ Overview: OV('The Dell D6000 is designed for USB-C laptops.'), "What's Included": '<ul><li>Three (3) Dell D6000 docking stations</li></ul>', Condition: '<p>Worn.</p>', Specifications: '<ul><li>Brand: Dell</li></ul>' }) }); },
  // 3249: real title as saved; the model specific starts with the brand (condition 7000)
  3249: function () { return base(3249, { title: 'Lot of 4 Lenovo ThinkPad USB-C Dock Gen 2 LDC-G2 40AS For Parts or Repair', price: 160, lot: 4, condition_id: 7000, specifics: { Brand: 'Lenovo', Model: 'Lenovo ThinkPad USB-C Dock Gen 2', Type: 'Docking Station' }, category: 'Docks', notes: 'four Lenovo USB-C dock gen 2 for parts',
    tier: { rawLbs: 8, rawOz: 0 }, description_html: desc({ Overview: OV('The Lenovo ThinkPad USB-C Dock Gen 2 is designed for ThinkPad laptops.'), "What's Included": '<ul><li>Four (4) Lenovo docking stations</li></ul>', Condition: '<p>For parts.</p>', 'Testing Notes': '<p>Not tested.</p>', Specifications: '<ul><li>Brand: Lenovo</li></ul>' }) }); },
  // 3250 / 3251 / 3252: Lenovo docks, for parts (condition 7000); the notes say the accessories are not included, as lists
  3250: function () { return base(3250, { title: 'Lot of 4 Lenovo ThinkPad Thunderbolt 3 Dock 40AC Docking Stations For Parts or Repair', price: 200, lot: 4, condition_id: 7000, specifics: { Brand: 'Lenovo', Model: 'DBB9003L1', Type: 'Docking Station' }, category: 'Docks', scaleWarning: { lbs: 2, oz: 20 },
    notes: 'four Lenovo TB3 40AC docks for parts. Power adapters and cables are not included. 9 lbs 8 oz 17x10x8',
    description_html: desc({ Overview: OV('The Lenovo TB3 40AC dock is designed for ThinkPad laptops.'), "What's Included": '<ul><li>Four (4) Lenovo docking stations</li></ul>', Condition: '<p>For parts.</p>', Specifications: '<ul><li>Brand: Lenovo</li></ul>' }) }); },
  3251: function () { return base(3251, { title: 'Lot of 3 Lenovo ThinkPad Thunderbolt 3 Workstation Dock Gen 2 DK1841 For Parts or Repair', price: 250, lot: 3, condition_id: 7000, specifics: { Brand: 'Lenovo', Model: 'Lenovo ThinkPad Thunderbolt 3 Workstation Dock Gen 2', Type: 'Docking Station' }, category: 'Docks', tier: { rawLbs: 12, rawOz: 0 },
    notes: 'three Lenovo TB3 workstation docks for parts. Power supplies and cables are not included.',
    description_html: desc({ Overview: OV('The Lenovo workstation dock is designed for ThinkPad workstations.'), "What's Included": '<ul><li>Three (3) Lenovo workstation docks</li></ul>', Condition: '<p>For parts.</p>', Specifications: '<ul><li>Brand: Lenovo</li></ul>' }) }); },
  3252: function () { return base(3252, { title: 'Lot of 2 Lenovo ThinkPad Thunderbolt 4 Dock 40B0 DK2131 For Parts or Repair', price: 40, lot: 2, condition_id: 7000, specifics: { Brand: 'Lenovo', Model: '40B0', Type: 'Docking Station' }, category: 'Docks', noScale: true,
    notes: 'two Lenovo TB4 40B0 docks for parts. Power adapters, cables, and accessories are not included. 5 lbs 2 oz 14x10x6',
    description_html: desc({ Overview: OV('The Lenovo TB4 dock is designed for ThinkPad laptops.'), "What's Included": '<ul><li>Two (2) Lenovo docking stations</li></ul>', Condition: '<p>For parts.</p>', Specifications: '<ul><li>Brand: Lenovo</li></ul>' }) }); },
  // 3253: Hiranuma Sangyo EV-6L, Used single item, no sold comps, a $350 model guess; category words trail the title
  3253: function () { const r = base(3253, { title: 'Hiranuma Sangyo EV-6L Aquastar Oil Evaporator Lab Equipment', price: 350, ai: 350, specifics: { Brand: 'Hiranuma Sangyo', Model: 'EV-6L', Type: 'Oil Evaporator' }, category: 'Lab Equipment', notes: 'Hiranuma EV-6L used, powers on', tier: { rawLbs: 20, rawOz: 0 },
    description_html: desc({ Overview: OV('The Hiranuma EV-6L evaporator is designed for laboratory sample preparation.'), "What's Included": '<ul><li>Evaporator</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Hiranuma</li></ul>' }) });
    r.listing.price_basis = 'no_solds'; r.listing.no_sold_data = true; return r; }
};
function buildReal(sku) { return REAL[sku](); }
const SKUS = Object.keys(BUILD).map(Number);
function buildRecord(sku) { return BUILD[sku](); }
function seedDataDir(dataDir, skus) {
  (skus || SKUS).forEach(function (sku) {
    const rec = buildRecord(sku);
    const dir = path.join(dataDir, 'items', String(sku));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(rec, null, 2));
    rec.outputPhotos.forEach(function (stem, i) { fs.writeFileSync(path.join(dir, stem + '.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, i, 0xff, 0xd9])); });
  });
}
module.exports = { SKUS, REAL, buildReal, buildRecord, seedDataDir, desc };
