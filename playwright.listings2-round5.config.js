'use strict';
// Round 5 browser tests for /listings2 at 390 px (Tools scroll, Select all Ready, Hide all listed, live default ON, List progress, category).
// Own port, own throwaway data folder, fake eBay under https.request. Run: npx playwright test --config=playwright.listings2-round5.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const F = require('./test/listings2-fixtures');
const L = require('./xrt-listings2');

const port = process.env.XRT_L2R5_PORT || '4194';
const dataDir = process.env.XRT_L2R5_DATA_DIR || path.join(os.tmpdir(), 'xrt-listings2-round5-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_L2R5_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  // Ready: 3185 3186 3187 (+ 9811 9812 for the listing tests). Needs attention: 3181. Listed: 3190 and 9820. Protected and Ready-looking: 3100-B1.
  F.seedDataDir(dataDir, [3181, 3185, 3186, 3187, 3190]);
  const clone = function (from, sku, patch) {
    const r = F.buildRecord(from); r.sku = sku; if (patch) patch(r);
    fs.mkdirSync(path.join(dataDir, 'items', String(sku)), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'items', String(sku), 'listing.json'), JSON.stringify(r, null, 2));
    const photos = path.join(dataDir, 'items', String(from));
    try { fs.readdirSync(photos).filter(function (f) { return /\.(jpg|png)$/i.test(f); }).forEach(function (f) { fs.copyFileSync(path.join(photos, f), path.join(dataDir, 'items', String(sku), f)); }); } catch (e) { /* fixtures may have no files */ }
  };
  const asListed = function (r) { r.ebay_item_id = '1100000' + String(r.sku).replace(/\D/g, '').slice(-5).padStart(5, '0'); r.ebay_listing_url = 'https://www.ebay.com/itm/' + r.ebay_item_id; r.ebay_offer_status = 'ACTIVE'; r.published_price = 99; r.listed_at = r.published_at = '2026-12-09T10:00:00.000Z'; };
  clone(3185, 9811); clone(3186, 9812); clone(3190, 9820, asListed); clone(3185, '3100-B1');
  { const f = path.join(dataDir, 'items', '3190', 'listing.json'); const r = JSON.parse(fs.readFileSync(f, 'utf8')); asListed(r); fs.writeFileSync(f, JSON.stringify(r, null, 2)); }
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  fs.writeFileSync(path.join(dataDir, 'ebay-policies.json'), JSON.stringify({ fulfillment: [], payment: [], return: [], fulfillment_id: '272423749015', payment_id: '999000111', return_id: '272360797015' }));
  // NO listings2-settings.json on purpose: live sending must be ON by default
  fs.writeFileSync(path.join(dataDir, 'fake-ebay-control.json'), JSON.stringify({
    categories: { '36326': 'RFID Readers & Writers', '46701': 'Other Retail & Services' },
    aspects: [{ name: 'Brand', required: true, values: [] }, { name: 'Model', required: true, values: [] }, { name: 'Lot Size', recommended: true, values: [] }] }));
  process.env.XRT_L2R5_SEEDED = '1';
}
process.env.XRT_L2R5_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui5',
  testMatch: '**/*.spec.js',
  timeout: 45000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/listings2-round5',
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
