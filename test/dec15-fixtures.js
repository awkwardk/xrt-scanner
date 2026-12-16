'use strict';
// Dec 15 drafts 3255-3269 as test fixtures. The real drafts are not in the repo, so each record is built from what was reported about it:
//  3256 Tekmar vial rack: Model and MPN were the SKU sticker number
//  3269 Proficient PS8 powered subwoofer: "Power supply / adapter: not included" (it has an IEC inlet, so it takes a power cord)
//  3258-3261 USB barcode scanners, 3266 Alere printer: false "Cables / wires is unticked" warning (the attached USB cable is listed as included)
//  3255, 3257, 3258: description with no Condition section
// Nothing here is read from or written to production data.
const F = require('./listings2-fixtures');
const CLOSING = "Please see pictures for condition and what's included. Only the items shown are included.";
const HEADS = ['Overview', "What's Included", 'Condition', 'Testing Notes', 'Specifications'];
function desc(parts) {
  return HEADS.map(function (h) { return parts[h] === undefined ? '' : '<h3>' + h + '</h3>' + parts[h]; }).join('') + '<p>' + CLOSING + '</p>';
}
function rec(sku, o) {
  const l = JSON.parse(JSON.stringify(F.loadFixture(3183).listing));
  ['price_override', 'edit_history', 'price_history', 'audit', 'price_hold', 'price_needs_kendall', 'ai_snapshot'].forEach(function (k) { delete l[k]; });
  Object.assign(l, { condition_id: o.condition_id || 3000, title: o.title, condition_box: o.condition_box === undefined ? 'Used. Light scuffs.' : o.condition_box, description_html: o.description_html,
    item_specifics: o.specifics, custom_sku: sku + '-B1', is_lot: false, lot_quantity: 1, quantity: 1 });
  const r = { sku: sku, quantity: 1, condition_id: l.condition_id, condition_override: { id: l.condition_id, by: 'intake' }, ebay_category_name: o.category || '',
    outputPhotos: ['photo_1', 'photo_2', 'photo_3'], meta: { grade: 'B', grade_explicit: true, quantity: 1, photoCount: 3, condition_id: l.condition_id, condition_source: 'override', voice_transcript: o.notes || '' }, listing: l };
  if (o.accessories) r.meta.accessories = o.accessories;
  if (o.identified) r.meta.identified_item = o.identified;
  return r;
}
const BUILD = {
  3256: () => rec(3256, { title: 'Tekmar 24 Position Laboratory Vial Rack', category: 'Lab Supplies', notes: 'Tekmar vial rack 24 position', identified: { model: '3256' },
    specifics: { Brand: 'Tekmar', Model: '3256', MPN: '3256', Type: 'Vial Rack' },
    description_html: desc({ Overview: '<p>This listing is for a Tekmar 24 position vial rack.</p>', "What's Included": '<ul><li>Vial rack</li></ul>', Condition: '<p>Used. Light scuffs.</p>', Specifications: '<ul><li>Brand: Tekmar</li></ul>' }) }),
  3269: () => rec(3269, { title: 'Proficient PS8 Powered Subwoofer', category: 'Speakers', notes: 'Proficient PS8 powered subwoofer, powers on, standard IEC power inlet on the back',
    specifics: { Brand: 'Proficient', Model: 'PS8', MPN: 'PS8', Type: 'Subwoofer' },
    description_html: desc({ Overview: '<p>This listing is for a Proficient PS8 powered subwoofer.</p>', "What's Included": '<ul><li>Subwoofer</li><li>Power supply / adapter: not included</li></ul>', Condition: '<p>Used. Light scuffs.</p>', 'Testing Notes': '<p>Powers on.</p>', Specifications: '<ul><li>Brand: Proficient</li></ul>' }) }),
  // adapter-powered item with no adapter: the line stays as it is
  adapterDock: () => rec(3270, { title: 'Dell Docking Station', category: 'Docks', notes: 'Dell docking station, AC adapter not included, power brick missing',
    specifics: { Brand: 'Dell', Model: 'K17A', MPN: 'K17A', Type: 'Docking Station' },
    description_html: desc({ Overview: '<p>This listing is for a Dell docking station.</p>', "What's Included": '<ul><li>Docking station</li><li>Power supply / adapter: not included</li></ul>', Condition: '<p>Used.</p>', 'Testing Notes': '<p>Powers on.</p>', Specifications: '<ul><li>Brand: Dell</li></ul>' }) }),
  scanner: (sku, extraLi) => rec(sku, { title: 'Zebra USB Barcode Scanner', category: 'Scanners', notes: 'barcode scanner with attached USB cable',
    specifics: { Brand: 'Zebra', Model: 'LS2208', MPN: 'LS2208', Type: 'Barcode Scanner' }, accessories: { confirmed: true, power: false, cables: false, other: '' },
    description_html: desc({ Overview: '<p>This listing is for a Zebra barcode scanner.</p>', "What's Included": '<ul><li>Barcode scanner</li>' + (extraLi === undefined ? '<li>Attached USB cable</li>' : extraLi) + '</ul>', Condition: '<p>Used.</p>', 'Testing Notes': '<p>Powers on.</p>', Specifications: '<ul><li>Brand: Zebra</li></ul>' }) }),
  3266: () => rec(3266, { title: 'Alere Thermal Label Printer', category: 'Printers', notes: 'Alere printer with attached USB cable',
    specifics: { Brand: 'Alere', Model: 'ALR-1', MPN: 'ALR-1', Type: 'Printer' }, accessories: { confirmed: true, power: false, cables: false, other: '' },
    description_html: desc({ Overview: '<p>This listing is for an Alere printer.</p>', "What's Included": '<ul><li>Printer</li><li>USB cable</li></ul>', Condition: '<p>Used.</p>', 'Testing Notes': '<p>Powers on.</p>', Specifications: '<ul><li>Brand: Alere</li></ul>' }) }),
  // no Condition section
  noCond: (sku, o) => rec(sku, Object.assign({ title: 'Fluke Digital Multimeter', category: 'Test Equipment', specifics: { Brand: 'Fluke', Model: '87V', MPN: '87V', Type: 'Multimeter' },
    description_html: desc({ Overview: '<p>This listing is for a Fluke multimeter.</p>', "What's Included": '<ul><li>Multimeter</li></ul>', 'Testing Notes': '<p>Powers on and reads.</p>', Specifications: '<ul><li>Brand: Fluke</li></ul>' }) }, o || {}))
};
module.exports = { BUILD, desc, rec, CLOSING, HEADS };
// round 2: the stored first-photo check the card shows
const STALE = 'Cables / wires is unticked, but the first photo shows one.';
module.exports.withStoredCheck = function (r, o) {
  o = o || {};
  r.listing.accessory_check = { status: o.status || 'mismatch', mismatches: o.mismatches || [STALE], confirmed: !!o.confirmed, seen: o.seen || { power: false, cables: true }, at: '2026-12-15T12:00:00.000Z' };
  return r;
};
module.exports.STALE = STALE;
