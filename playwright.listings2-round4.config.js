'use strict';
// Round 4 browser tests for /listings2 at 390 px (specifics editor, photo manager, live-listing safety, Live issues).
// Own port, own throwaway data folder, fake eBay under https.request. Run: npx playwright test --config=playwright.listings2-round4.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const F = require('./test/listings2-fixtures');
const L = require('./xrt-listings2');

const port = process.env.XRT_L2R4_PORT || '4193';
const dataDir = process.env.XRT_L2R4_DATA_DIR || path.join(os.tmpdir(), 'xrt-listings2-round4-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_L2R4_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  // 9101 draft (8 photos) and 9104 draft with a lot-size mismatch; 9102 and 9103 are already listed
  F.seedNewDraft(dataDir, 9101, { price: 300 });
  F.seedNewDraft(dataDir, 9104, { title: 'Lot of 5 Dell Latitude E7450 Laptops Core i5', price: 400 });
  [[9102, 'Lot of 3 Dell Latitude E7450 14 inch Laptops Core i5 8GB'], [9103, 'Lot of 8 Dell Latitude E7450 14 inch Laptops Core i5']].forEach(function (c) {
    const rec = F.seedNewDraft(dataDir, c[0], { title: c[1], price: 250 });
    if (c[0] === 9102) rec.listing.is_lot = true, rec.listing.lot_quantity = 3;
    rec.ebay_item_id = '1100000099' + String(c[0]).slice(-2);
    rec.ebay_listing_url = 'https://www.ebay.com/itm/' + rec.ebay_item_id; rec.ebay_offer_status = 'ACTIVE'; rec.published_price = 250; rec.listed_at = rec.published_at = '2026-12-09T10:00:00.000Z';
    if (c[0] === 9102) rec.l2 = { sent: { at: '2026-12-09T10:00:00.000Z', by: 'Kendall', payload: L.buildPayload(rec, { settings: {} }), ebay_item_id: rec.ebay_item_id } };
    fs.writeFileSync(path.join(dataDir, 'items', String(c[0]), 'listing.json'), JSON.stringify(rec, null, 2));
  });
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  fs.writeFileSync(path.join(dataDir, 'ebay-policies.json'), JSON.stringify({ fulfillment: [], payment: [], return: [], fulfillment_id: '272423749015', payment_id: '999000111', return_id: '272360797015' }));
  fs.writeFileSync(path.join(dataDir, 'listings2-settings.json'), JSON.stringify({ reese_can_list: false, live_send: true, live_send_on_at: new Date().toISOString() }));
  fs.writeFileSync(path.join(dataDir, 'fake-ebay-control.json'), JSON.stringify({ aspects: [
    { name: 'Brand', required: true, values: [] }, { name: 'Model', required: true, values: [] },
    { name: 'Type', required: true, values: ['Laptop', 'Desktop'], selectionOnly: true },
    { name: 'Processor', required: true, values: [] },
    { name: 'Color', recommended: true, values: ['Black', 'Silver'] }, { name: 'Lot Size', recommended: true, values: [] } ] }));
  process.env.XRT_L2R4_SEEDED = '1';
}
process.env.XRT_L2R4_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui4',
  testMatch: '**/*.spec.js',
  timeout: 45000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/listings2-round4',
  use: { baseURL: 'http://127.0.0.1:' + port, viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, actionTimeout: 8000, screenshot: 'only-on-failure', trace: 'off',
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {} },
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:' + port + '/ping',
    reuseExistingServer: false,
    timeout: 30000,
    env: Object.assign({}, process.env, blank, {
      PORT: String(port), DATA_DIR: dataDir, XRT_ADMIN_PIN: '1111', XRT_STAFF_PIN: '2222', XRT_BACKUP_TOKEN: 'test-only-token',
      XRT_UI_BLOCK_LOG: blockLog, FAKE_EBAY_LOG: path.join(dataDir, 'fake-ebay-calls.jsonl'), FAKE_EBAY_CONTROL: path.join(dataDir, 'fake-ebay-control.json'),
      NODE_OPTIONS: '--require ' + path.join(__dirname, 'test', 'fake-ebay.js')
    })
  }
};
