'use strict';
// Loaded only by the phone UI test server (NODE_OPTIONS=--require).
// The app is unchanged. Any HTTPS call from that server is refused and logged
// so a test cannot reach eBay, OpenRouter, or any other external host.
const fs = require('fs');
const https = require('https');
const { EventEmitter } = require('events');

function hostFrom(urlOrOptions) {
  if (!urlOrOptions) return '';
  if (typeof urlOrOptions === 'string') {
    try { return new URL(urlOrOptions).hostname; } catch (e) { return ''; }
  }
  if (typeof urlOrOptions.href === 'string' && urlOrOptions.protocol) return urlOrOptions.hostname || '';
  return String(urlOrOptions.hostname || urlOrOptions.host || '').replace(/:\d+$/, '');
}
function allowed(host) {
  const h = String(host || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}
function note(host) {
  const name = String(host || '(unknown)');
  console.error('[UI-TEST] blocked outbound HTTPS to ' + name);
  const file = process.env.XRT_UI_BLOCK_LOG;
  if (!file) return;
  try { fs.appendFileSync(file, name + '\n'); } catch (e) {}
}
function blocked(host) {
  const req = new EventEmitter();
  req.write = function () { return false; };
  req.end = function () { return req; };
  req.abort = function () { return req; };
  req.destroy = function () { return req; };
  req.setTimeout = function () { return req; };
  req.setHeader = function () { return req; };
  req.getHeader = function () { return undefined; };
  req.removeHeader = function () {};
  note(host);
  process.nextTick(function () {
    if (req.listenerCount('error') === 0) return;
    req.emit('error', new Error('UI test blocked outbound HTTPS to ' + host));
  });
  return req;
}
function wrap(orig) {
  return function (a, b, c) {
    const host = hostFrom(a);
    if (allowed(host)) return orig.apply(https, arguments);
    return blocked(host);
  };
}
const origRequest = https.request;
https.request = wrap(origRequest);
https.get = function () {
  const req = https.request.apply(https, arguments);
  req.end();
  return req;
};
