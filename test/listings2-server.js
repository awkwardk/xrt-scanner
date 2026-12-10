'use strict';
// Starts the real server.js on a throwaway data folder, with eBay stubbed and all outbound HTTPS blocked.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
function freePort() {
  return new Promise(function (resolve) {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { resolve(p); }); });
  });
}
async function startServer(opts) {
  opts = opts || {};
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-l2-'));
  if (opts.seed) opts.seed(dataDir);
  const port = await freePort();
  const blockLog = path.join(dataDir, 'outbound-blocked.log');
  const blank = { EBAY_APP_ID: '', EBAY_DEV_ID: '', EBAY_CERT_ID: '', EBAY_USER_TOKEN: '', EBAY_RUNAME: '', EBAY_REDIRECT_URI: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', PUBLIC_BASE_URL: '' };
  const env = Object.assign({}, process.env, blank, {
    PORT: String(port), DATA_DIR: dataDir, XRT_ADMIN_PIN: '1111', XRT_STAFF_PIN: '2222', XRT_BACKUP_TOKEN: 'test-only-token',
    XRT_LISTINGS2_STUB_EBAY: '1', XRT_UI_BLOCK_LOG: blockLog,
    NODE_OPTIONS: '--require ' + path.join(ROOT, 'ui', 'block-external.js')
  });
  if (opts.reject) env.XRT_LISTINGS2_STUB_REJECT = '1';
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', function (d) { log += d; });
  child.stderr.on('data', function (d) { log += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/ping'); if (r.ok) break; } catch (e) { /* not up yet */ }
    await new Promise(function (r) { setTimeout(r, 150); });
  }
  async function login(pin) {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: pin }) });
    const c = (r.headers.get('set-cookie') || '').split(';')[0];
    return c;
  }
  const admin = await login('1111');
  const staff = await login('2222');
  function call(cookie) {
    return async function (method, url, body) {
      const r = await fetch(base + url, { method: method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await r.text();
      let j; try { j = JSON.parse(t); } catch (e) { j = { raw: t }; }
      j.__status = r.status; return j;
    };
  }
  return {
    base: base, port: port, dataDir: dataDir, adminCookie: admin, staffCookie: staff, kendall: call(admin), reese: call(staff),
    record: function (sku) { return JSON.parse(fs.readFileSync(path.join(dataDir, 'items', String(sku), 'listing.json'), 'utf8')); },
    sentLog: function () { const f = path.join(dataDir, 'listings2-stub-sent.log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; },
    blocked: function () { return fs.existsSync(blockLog) ? fs.readFileSync(blockLog, 'utf8') : ''; },
    log: function () { return log; },
    stop: function () { child.kill(); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  };
}
module.exports = { startServer };
