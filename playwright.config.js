'use strict';
const path = require('path');
const { seed } = require('./ui/seed-fixture');

const dataDir = process.env.XRT_UI_DATA_DIR || path.join('/tmp', 'xrt-phone-ui');
const port = process.env.XRT_UI_PORT || '4173';
const block = path.join(__dirname, 'ui', 'block-external.js');
const blockLog = path.join(dataDir, 'outbound-blocked.log');

process.env.XRT_ADMIN_PIN = process.env.XRT_ADMIN_PIN || '1111';
process.env.XRT_STAFF_PIN = process.env.XRT_STAFF_PIN || '2222';
process.env.XRT_UI_BLOCK_LOG = blockLog;
process.env.DATA_DIR = dataDir;

if (!process.env.TEST_WORKER_INDEX && process.env.XRT_UI_SEEDED !== '1') {
  seed(dataDir);
  process.env.XRT_UI_SEEDED = '1';
}

const blank = {
  EBAY_APP_ID: '',
  EBAY_DEV_ID: '',
  EBAY_CERT_ID: '',
  EBAY_USER_TOKEN: '',
  EBAY_RUNAME: '',
  EBAY_REDIRECT_URI: '',
  GEMINI_API_KEY: '',
  OPENROUTER_API_KEY: '',
  PUBLIC_BASE_URL: ''
};

module.exports = {
  testDir: './ui',
  testMatch: '**/*.spec.js',
  timeout: 30000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: 'http://127.0.0.1:' + port,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: true,
    actionTimeout: 8000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    permissions: ['clipboard-read', 'clipboard-write']
  },
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:' + port + '/ping',
    reuseExistingServer: false,
    timeout: 30000,
    env: Object.assign({}, process.env, blank, {
      PORT: String(port),
      DATA_DIR: dataDir,
      XRT_ADMIN_PIN: process.env.XRT_ADMIN_PIN,
      XRT_STAFF_PIN: process.env.XRT_STAFF_PIN,
      XRT_BACKUP_TOKEN: 'ui-test-backup-token',
      XRT_UI_BLOCK_LOG: blockLog,
      NODE_OPTIONS: '--require ' + block + (process.env.NODE_OPTIONS ? ' ' + process.env.NODE_OPTIONS : '')
    })
  }
};
