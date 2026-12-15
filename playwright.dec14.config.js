'use strict';
// Round 7 browser tests for /listings2 at 390 px: Approve (mark Ready), Regenerate, Add photo, Back to listings.
// Own port, own throwaway data folder, fake eBay and fake OpenRouter under https.request. Run: npx playwright test --config=playwright.workflow.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const D = require('./test/dec14-fixtures');

const port = process.env.XRT_D14_PORT || '4197';
const dataDir = process.env.XRT_D14_DATA_DIR || path.join(os.tmpdir(), 'xrt-dec14-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_D14_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  // Dec 14 drafts (test/dec14-fixtures.js): 3247 accessories vs first photo, 3250 flagged scale + notes weight, 3252 parts lot with no comps, 3242 scanner
  D.seedDataDir(dataDir, [3242, 3247, 3250, 3252, 3240]);
  const p47 = path.join(dataDir, 'items', '3247', 'listing.json'); const r47 = JSON.parse(fs.readFileSync(p47, 'utf8'));
  r47.meta.accessories = { confirmed: true, power: false, cables: true, other: '' };
  r47.listing.accessory_check = { status: 'mismatch', mismatches: ['Cables / wires is ticked as included, but the first photo does not show one.'], confirmed: false };
  fs.writeFileSync(p47, JSON.stringify(r47, null, 2));
  const p52 = path.join(dataDir, 'items', '3252', 'listing.json'); const r52 = JSON.parse(fs.readFileSync(p52, 'utf8'));
  r52.listing.price_needs_kendall = { text: 'No sold comps were found for this parts lot, so no price is guessed. Set the price.' }; r52.listing.price_is_fallback = true;
  fs.writeFileSync(p52, JSON.stringify(r52, null, 2));
  const p40 = path.join(dataDir, 'items', '3240', 'listing.json'); const r40 = JSON.parse(fs.readFileSync(p40, 'utf8'));
  r40.listing.suggested_price = 35; r40.listing.price_hold = { text: 'the sold comps say $35.00, far below the model estimate of $150.00. The comps may be a different brand or model. Kendall to check the price.' };
  fs.writeFileSync(p40, JSON.stringify(r40, null, 2));
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  fs.writeFileSync(path.join(dataDir, 'fake-ebay-control.json'), JSON.stringify({ openrouter: { status: 200, content: JSON.stringify({ title: 'Regenerated Latitude 5520 Laptop Used Working', condition_box: 'Used. Powers on.', description_html: '<p>A tested laptop.</p>', suggested_price: 150, avg_sold_price: 150 }) } }));
  process.env.XRT_D14_SEEDED = '1';
}
process.env.XRT_D14_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: 'test-key-not-real', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui8',
  testMatch: '**/*.spec.js',
  timeout: 60000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/dec14',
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
