'use strict';
// Browser tests for the Team Wallboard (/wallboard) at phone (390x844) and desktop (1920x1080). Own port, own throwaway data folder, fake eBay, no live app.
// Run: npx playwright test --config=playwright.wallboard.config.js --trace off
const path = require('path');
const fs = require('fs');
const os = require('os');
const FX = require('./test/throughput-fixtures');
const profit = require('./xrt-profit');

const port = process.env.XRT_WB_PORT || '4202';
const dataDir = process.env.XRT_WB_DATA_DIR || path.join(os.tmpdir(), 'xrt-wallboard-ui');
const blockLog = path.join(dataDir, 'outbound-blocked.log');
if (!process.env.TEST_WORKER_INDEX && process.env.XRT_WB_SEEDED !== '1') {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  FX.seedAll(dataDir, { today: profit.pacificYmd(new Date().toISOString()), edge: false });
  fs.writeFileSync(path.join(dataDir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'fake-access-token-not-real', refresh_token: 'fake-refresh-token-not-real', expires_at: Date.now() + 86400000, scope: 'test' }));
  process.env.XRT_WB_SEEDED = '1';
}
process.env.XRT_WB_DATA_DIR = dataDir;
const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', PUBLIC_BASE_URL: '' };

module.exports = {
  testDir: './test/ui12',
  testMatch: '**/*.spec.js',
  timeout: 60000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/wallboard',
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
