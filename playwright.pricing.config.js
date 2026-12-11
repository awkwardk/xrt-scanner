'use strict';
// Browser tests for the floor scanner (result stays on screen, errors are CHECK, saved scan history) and the /listings2 price-source line.
// Own port, own throwaway data folder, fake eBay and fake OpenRouter under https.request. Run: npx playwright test --config=playwright.pricing.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const F = require('./test/listings2-fixtures');
const E = require('./xrt-price-engine');

const port = process.env.XRT_PE_PORT || '4195';
const dataDir = process.env.XRT_PE_DATA_DIR || path.join(os.tmpdir(), 'xrt-pricing-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_PE_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  F.seedDataDir(dataDir, [3185]);
  const day = function (n) { return new Date(Date.now() - n * 86400000).toISOString(); };
  const sw = 'Cisco Catalyst 2960-24TT switch';
  const orders = [60, 64, 68].map(function (p, i) { return { orderId: 'O' + i, creationDate: day(10 + i * 10), orderPaymentStatus: 'PAID', lineItems: [{ lineItemId: 'L' + i, legacyItemId: '9' + i, sku: String(2000 + i), title: sw, quantity: 1, lineItemCost: { value: String(p) } }] }; });
  const cache = E.emptyCache(); E.mergeSales(cache, E.ordersToSales({ orders: orders })); cache.backfill = { status: 'done' }; cache.synced_at = new Date().toISOString();
  fs.writeFileSync(path.join(dataDir, 'sold-history.json'), JSON.stringify(cache));
  // the /listings2 card for 3185 carries the engine's evidence
  const f = path.join(dataDir, 'items', '3185', 'listing.json');
  const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
  rec.listing.pricing_engine = { source: 'xrt_sold_history', source_label: 'XRT sold history', confidence: 'ok', price: 64, comp_summary: '3 of XRT\'s own sales (exact match), 2026-11-01 to 2026-11-21, $60.00 to $68.00, median $64.00.',
    own: { count: 3, level: 'exact', from: '2026-11-01', to: '2026-11-21', median: 64, low: 60, high: 68 }, product_research_url: 'https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=Cisco%20Catalyst%202960-24TT&tabName=SOLD', errors: [], at: new Date().toISOString(),
    external_sold_test: { median: 44, low: 40, high: 60, count: 3, at: new Date().toISOString(), error: '' } };
  fs.writeFileSync(f, JSON.stringify(rec, null, 2));
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  fs.writeFileSync(path.join(dataDir, 'fake-ebay-control.json'), JSON.stringify({ openrouter: { status: 200, content: sw } }));
  process.env.XRT_PE_SEEDED = '1';
}
process.env.XRT_PE_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: 'test-key-not-real', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui6',
  testMatch: '**/*.spec.js',
  timeout: 60000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/pricing',
  use: { baseURL: 'http://127.0.0.1:' + port, viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, actionTimeout: 8000, screenshot: 'only-on-failure', trace: 'off',
    launchOptions: Object.assign({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }, process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) },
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
