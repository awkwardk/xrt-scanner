'use strict';
// Power cord vs AC adapter: one combined power box ("Power cord / AC adapter included").
// The label changed on all three boxes, the first-photo check counts any power cord, attached cord, brick or adapter as "power",
// and the AI writer names the right kind of power item. Saved data (meta.accessories = { confirmed, power, cables, other }) is unchanged.
// Run: node --test test/power-cord-box.test.js
// Real code on copies built in memory. No eBay, no network, no production data. Never touches 3099-B1 or 3100-B1 and never calls /api/backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const polish = require('../xrt-listing-polish');
const L = require('../xrt-listings2');
const X = require('./dec15-fixtures');

const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const NEW_LABEL = 'Power cord / AC adapter included';
const HELP = 'Check if a power cable, AC power brick/adapter, or attached cord is included.';
const OLD_LABEL = 'Power supply/adapter included';
function extractFn(name) {
  const s = SERVER_SRC.indexOf('function ' + name + '(');
  assert.ok(s >= 0, 'server.js has ' + name);
  let d = 0, seen = false, e = -1;
  for (let i = s; i < SERVER_SRC.length; i++) { const c = SERVER_SRC[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
  return SERVER_SRC.slice(s, e);
}
function processorPage() {
  const html = (SERVER_SRC.match(/const PROCESSOR_HTML = (".*");\n/) || [])[1];
  assert.ok(html, 'PROCESSOR_HTML found');
  return vm.runInNewContext(html);
}
function scriptsOf(page) {
  return (page.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).map(function (s) { return s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''); }).filter(function (s) { return s.trim(); });
}
const ACC = function (power, confirmed) { return { confirmed: confirmed !== false, power: power, cables: false, other: '' }; };
// a reading made with today's prompt goes through parseAccessoryReading, like the server does
const read = function (o) { return polish.parseAccessoryReading(o); };
// a powered desktop speaker with an attached (non-detachable) power cord
const attachedCordSpeaker = function () {
  const r = X.rec(3290, { title: 'Bose Companion 2 Powered Computer Speakers', category: 'Speakers', notes: 'Bose computer speakers, attached power cord, powers on',
    specifics: { Brand: 'Bose', Model: 'Companion 2', MPN: 'Companion 2', Type: 'Computer Speakers' },
    description_html: X.desc({ Overview: '<p>This listing is for a pair of Bose computer speakers.</p>', "What's Included": '<ul><li>Speakers</li></ul>', Condition: '<p>Used.</p>', Specifications: '<ul><li>Brand: Bose</li></ul>' }) });
  return r;
};
// an adapter item: a dock that ships with an external AC adapter brick
const adapterDockWithBrick = function () {
  const r = X.BUILD.adapterDock();
  r.meta.voice_transcript = 'Dell docking station with AC adapter, powers on';
  r.listing.description_html = r.listing.description_html.replace('<li>Power supply / adapter: not included</li>', '');
  return r;
};

test('label: the intake voice box, the intake review box and the review page box all say "Power cord / AC adapter included" with the helper text', () => {
  const page = processorPage();
  ['vAccPower', 'revAccPower'].forEach(function (id) {
    const at = page.indexOf("id='" + id + "'");
    assert.ok(at >= 0, id);
    const after = page.slice(at, at + 600);
    assert.ok(after.includes(NEW_LABEL), id + ' label');
    assert.ok(after.includes(HELP), id + ' helper text');
  });
  assert.ok(!page.includes(OLD_LABEL), 'the old label is gone from the intake page');
  scriptsOf(page).forEach(function (s, i) { assert.doesNotThrow(function () { new vm.Script(s); }, 'intake script ' + i + ' parses'); });

  const l2 = require('../xrt-listings2-page').renderPage({ role: 'admin' });
  assert.ok(l2.includes('id="accp"'), 'review page has the power box');
  assert.ok(l2.includes(NEW_LABEL), 'review page label');
  assert.ok(l2.includes(HELP), 'review page helper text');
  assert.ok(!l2.includes(OLD_LABEL), 'the old label is gone from the review page');
  scriptsOf(l2).forEach(function (s, i) { assert.doesNotThrow(function () { new vm.Script(s); }, 'review page script ' + i + ' parses'); });
});

test('label only: the box ids and the saved data shape did not change', () => {
  const page = processorPage();
  ['vAccPower', 'vAccCables', 'vAccOther', 'revAccPower', 'revAccCables', 'revAccOther'].forEach(function (id) { assert.ok(page.includes("id='" + id + "'"), id); });
  const c = {}; vm.createContext(c); vm.runInContext(extractFn('normalizeAccessories') + '\nthis.n = normalizeAccessories;', c);
  assert.deepEqual(JSON.parse(JSON.stringify(c.n({ confirmed: true, power: true, cables: false, other: 'Rack ears' }))), { confirmed: true, power: true, cables: false, other: 'Rack ears' });
  assert.deepEqual(JSON.parse(JSON.stringify(c.n({ confirmed: 'true', power: 'true', cables: 'false', other: '' }))), { confirmed: true, power: true, cables: false, other: '' });
  assert.equal(c.n({ confirmed: false, power: false, cables: false, other: '' }), null);
});

test('old saved accessory data still loads: a ticked box stays ticked, an unticked confirmed box stays unticked', () => {
  const ticked = X.BUILD[3269](); ticked.meta.accessories = { confirmed: true, power: true, cables: false, other: 'Remote' };
  const st = polish.accessoryState(ticked);
  assert.equal(st.power, true); assert.equal(st.cables, false); assert.equal(st.other, 'Remote');
  const rv = L.reviewRecord(ticked, { siblings: [], settings: {} });
  assert.equal(rv.accessories.applies, true);
  assert.equal(rv.accessories.power, true);
  assert.equal(rv.accessories.confirmed, true);
  const unticked = X.BUILD.adapterDock(); unticked.meta.accessories = { confirmed: true, power: false, cables: false, other: '' };
  assert.equal(polish.accessoryState(unticked).power, false);
  // a group that was never confirmed keeps an unticked box unanswered
  const partial = X.BUILD[3269](); partial.listing.description_html = partial.listing.description_html.replace('<li>Power supply / adapter: not included</li>', ''); partial.meta.accessories = { confirmed: false, power: false, cables: true, other: '' };
  assert.equal(polish.accessoryState(partial).power, null);
});

test('conflict check: a cord item with the box ticked and the power cord in the first photo is not a mismatch', () => {
  const r = X.BUILD[3269](); r.meta.accessories = ACC(true);
  assert.ok(polish.usesPowerCord(r));
  const cmp = polish.compareAccessories(r, read({ power: true, cables: false }));
  assert.equal(cmp.status, 'ok', cmp.mismatches.join(' | '));
});

test('conflict check: an attached power cord (speakers) with the box ticked is not a mismatch', () => {
  const r = attachedCordSpeaker(); r.meta.accessories = ACC(true);
  assert.ok(polish.accessoriesApply(r));
  assert.equal(polish.compareAccessories(r, read({ power: true, cables: false })).status, 'ok');
});

test('conflict check: an adapter item with the box ticked and the adapter brick in the first photo is not a mismatch', () => {
  const r = adapterDockWithBrick(); r.meta.accessories = ACC(true);
  assert.ok(!polish.usesPowerCord(r));
  assert.equal(polish.compareAccessories(r, read({ power: true, cables: false })).status, 'ok');
});

test('conflict check: a real mismatch still warns (box unticked and confirmed, the power item clearly in the first photo)', () => {
  const cord = X.BUILD[3269](); cord.listing.description_html = cord.listing.description_html.replace('<li>Power supply / adapter: not included</li>', ''); cord.meta.accessories = ACC(false);
  const c1 = polish.compareAccessories(cord, read({ power: true, cables: false }));
  assert.equal(c1.status, 'mismatch');
  assert.ok(c1.mismatches.some(function (m) { return /^Power cord is unticked, but the first photo shows one/.test(m); }), c1.mismatches.join(' | '));
  const dock = adapterDockWithBrick(); dock.meta.accessories = ACC(false);
  const c2 = polish.compareAccessories(dock, read({ power: true, cables: false }));
  assert.equal(c2.status, 'mismatch');
  assert.ok(c2.mismatches.some(function (m) { return /^Power supply \/ adapter is unticked, but the first photo shows one/.test(m); }), c2.mismatches.join(' | '));
  // an unclear photo is never a mismatch
  assert.equal(polish.compareAccessories(cord, read({ power: null, cables: null })).status, 'ok');
  // ticked with no power item in a clear photo still warns
  const none = X.BUILD[3269](); none.meta.accessories = ACC(true);
  assert.equal(polish.compareAccessories(none, read({ power: false, cables: false })).status, 'mismatch');
});

test('conflict check: a power cord in the photo is not counted as an unticked cable', () => {
  const r = X.BUILD[3269](); r.meta.accessories = ACC(true);
  // today's reading puts the cord under "power" only, so the cables box (unticked) is not argued with
  assert.equal(polish.compareAccessories(r, read({ power: true, cables: false })).status, 'ok');
});

test('stored photo readings from before this change (power cords counted as "cables") do not raise a false power conflict', () => {
  const r = X.BUILD[3269](); r.meta.accessories = ACC(true);
  const oldReading = { power: false, cables: true, other: '' };                      // no power_rule: the old prompt
  assert.equal(polish.compareAccessories(r, oldReading).status, 'ok', polish.compareAccessories(r, oldReading).mismatches.join(' | '));
  // the same reading made with today's prompt means a non-power cable and no power item: the ticked box warns
  const now = polish.compareAccessories(r, read({ power: false, cables: true }));
  assert.equal(now.status, 'mismatch');
  assert.ok(now.mismatches.some(function (m) { return /^Power cord is ticked as included/.test(m); }), now.mismatches.join(' | '));
  // an old reading with nothing in the photo still warns about the ticked box
  assert.equal(polish.compareAccessories(r, { power: false, cables: false }).status, 'mismatch');
  // a real old cable mismatch (power not ticked) still warns
  const s = X.BUILD.scanner(3291, ''); s.meta.voice_transcript = 'barcode scanner'; s.meta.accessories = { confirmed: true, power: false, cables: false, other: '' };
  assert.equal(polish.compareAccessories(s, { power: false, cables: true }).status, 'mismatch');
});

test('the first-photo reader prompt: any cord, attached cord, brick, adapter or charger is "power"; a power cord never counts as "cables"', () => {
  const p = polish.accessoryPrompt({});
  assert.match(p, /"power" = any power item/);
  ['power cord', 'AC cable', 'attached to the item', 'power brick', 'AC adapter', 'charger'].forEach(function (w) { assert.ok(p.includes(w), w); });
  assert.match(p, /A power cord or AC cable never counts as "cables"/);
  assert.ok(!/power cords count/.test(p), 'the old "power cords count" under cables is gone');
  assert.match(p, /speaker wires, USB, Ethernet/);
  assert.match(p, /attached to the item \(a scanner or speaker lead\) still counts as "cables"/);
  assert.match(p, /PHOTO STAND/);
  assert.deepEqual(polish.parseAccessoryReading({ power: true, cables: false, other: 'x' }), { power: true, cables: false, other: 'x', power_rule: 'any_cord' });
  assert.equal(polish.parseAccessoryReading(null), null);
});

test('server first-photo check (stub reading): a cord item ticked with the cord in the photo is saved as ok, unticked is saved as a mismatch', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-pwr-'));
  const ctx = { console: { log: function () {} }, fs: fs, path: path, polish: polish, DATA_DIR: dataDir, process: { env: { XRT_STUB_ACCESSORY_READING: '{"power":true,"cables":false}' } }, OPENROUTER_KEY: '',
    l2Protected: function (sku) { return /^(3099|3100)(-B1)?$/.test(String(sku)); }, setTimeout: setTimeout };
  vm.createContext(ctx);
  vm.runInContext(extractFn('checkAccessoriesFirstPhoto') + '\nthis.fn = checkAccessoriesFirstPhoto;', ctx);
  function seed(sku, power) {
    const r = X.BUILD[3269](); r.sku = sku; r.listing.custom_sku = sku + '-B1';
    r.listing.description_html = r.listing.description_html.replace('<li>Power supply / adapter: not included</li>', '');
    r.meta.accessories = ACC(power);
    const dir = path.join(dataDir, 'items', String(sku)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(r));
  }
  const load = function (sku) { return JSON.parse(fs.readFileSync(path.join(dataDir, 'items', String(sku), 'listing.json'), 'utf8')); };
  seed(9801, true); seed(9802, false);
  let n = 0; ctx.fn(9801, function () { n++; }); ctx.fn(9802, function () { n++; });
  assert.equal(n, 2);
  assert.equal(load(9801).listing.accessory_check.status, 'ok', JSON.stringify(load(9801).listing.accessory_check));
  assert.equal(load(9801).listing.accessory_check.seen.power_rule, 'any_cord');
  assert.equal(load(9802).listing.accessory_check.status, 'mismatch');
  assert.match(load(9802).listing.accessory_check.mismatches[0], /Power cord is unticked, but the first photo shows one/);
  assert.deepEqual(load(9801).meta.accessories, ACC(true), 'the answers are never changed');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('AI writer: the system prompt has POWER ITEM WORDING (notes first, then adapter vs cord from the photos, then "power cable included (see photos)")', () => {
  const sys = extractFn('buildListingSystemPrompt');
  assert.ok(sys.includes("'POWER ITEM WORDING:'"));
  assert.match(sys, /When the power box is ticked, or a power item is clearly in the photos or named in Reese\\'s notes/);
  assert.match(sys, /\(a\) if Reese\\'s notes name "AC adapter" or "power cord", use that wording/);
  assert.match(sys, /"AC power adapter" when a power brick \(inline block or wall-wart plug\) with a DC, barrel or proprietary tip is visible/);
  assert.match(sys, /"power cord" when a plain AC cable with no brick is visible \(3-prong, figure-8, or an attached cord like on speakers\)/);
  assert.match(sys, /write "power cable included \(see photos\)" instead of guessing/);
  // the rule sits under WHAT IS INCLUDED, before the slots / bays rules
  assert.ok(sys.indexOf("'WHAT IS INCLUDED:'") < sys.indexOf("'POWER ITEM WORDING:'"));
  assert.ok(sys.indexOf("'POWER ITEM WORDING:'") < sys.indexOf('EXPANSION SLOTS'));
  // the built prompt still parses as a string
  assert.doesNotThrow(function () { new vm.Script('(' + sys + ')'); });
});

test('AI writer: processItem tells the writer when the power box is ticked, and only then', () => {
  const src = extractFn('processItem');
  const at = src.indexOf("meta.accessories && meta.accessories.power === true");
  assert.ok(at >= 0, 'the ticked power box reaches the writer');
  assert.match(src.slice(at, at + 600), /POWER ITEM WORDING/);
  assert.match(src.slice(at, at + 600), /power cable included \(see photos\)/);
});

test('guardrails: description wording for cord and adapter items is unchanged', () => {
  const cord = X.BUILD[3269](); cord.meta.accessories = ACC(true); polish.polishRecord(cord);
  assert.ok(/<li>Power cord<\/li>/.test(cord.listing.description_html), cord.listing.description_html);
  const dock = X.BUILD.adapterDock(); const before = dock.listing.description_html; polish.polishRecord(dock);
  assert.equal(dock.listing.description_html, before);
  assert.ok(/Power supply \/ adapter: not included/.test(dock.listing.description_html));
});
