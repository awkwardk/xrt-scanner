'use strict';
// Round 7 browser tests for /listings2 at 390 px: Approve (mark Ready), Regenerate, Add photo, Back to listings.
// Own port, own throwaway data folder, fake eBay and fake OpenRouter under https.request. Run: npx playwright test --config=playwright.workflow.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const F = require('./test/listings2-fixtures');

const port = process.env.XRT_WF_PORT || '4196';
const dataDir = process.env.XRT_WF_DATA_DIR || path.join(os.tmpdir(), 'xrt-workflow-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_WF_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  // 3182 3189 3188: warnings only (Approve offered). 3181: hard blockers (weight, box). 3185 3186 3187: already Ready.
  F.seedDataDir(dataDir, [3181, 3182, 3185, 3186, 3187, 3188, 3189]);
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  fs.writeFileSync(path.join(dataDir, 'fake-ebay-control.json'), JSON.stringify({ openrouter: { status: 200, content: JSON.stringify({ title: 'Regenerated Latitude 5520 Laptop Used Working', condition_box: 'Used. Powers on.', description_html: '<p>A tested laptop.</p>', suggested_price: 150, avg_sold_price: 150 }) } }));
  process.env.XRT_WF_SEEDED = '1';
}
process.env.XRT_WF_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: 'test-key-not-real', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui7',
  testMatch: '**/*.spec.js',
  timeout: 60000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/workflow',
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
