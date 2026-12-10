'use strict';
// Test-only preload (NODE_OPTIONS=--require). It replaces https.request inside the server process with a FAKE eBay:
// api.ebay.com and apim.ebay.com are answered locally, every other host is refused and logged. Nothing leaves the machine.
// The server code under test is the real production code (token refresh, ebayTradingCall, photo upload, policies,
// daily limit gate); only the network underneath it is fake.
//   FAKE_EBAY_LOG      file that receives one JSON line per call (call name, path, body with no credentials)
//   FAKE_EBAY_CONTROL  JSON file read on every call to steer replies:
//     { add: 'ok' | 'reject', add_error: {code, short, long}, add_401_once: bool, revise_item: 'ok' | 'fail',
//       revise_fixed: 'ok' | 'fail', unsupported_offer: bool (AddItem / ReviseFixedPriceItem refuse a BestOfferAutoAcceptPrice), aspects: [...], policies_missing_payment: bool }
const fs = require('fs');
const https = require('https');
const { EventEmitter } = require('events');

const LOG = process.env.FAKE_EBAY_LOG || '';
const CONTROL = process.env.FAKE_EBAY_CONTROL || '';
let itemCounter = 0;
let imageCounter = 0;
let sent401 = false;

function ctl() { try { return JSON.parse(fs.readFileSync(CONTROL, 'utf8')); } catch (e) { return {}; } }
function log(row) { if (LOG) { try { fs.appendFileSync(LOG, JSON.stringify(row) + '\n'); } catch (e) { /* ignore */ } } }
function note(host) {
  console.error('[FAKE-EBAY] blocked outbound HTTPS to ' + host);
  const f = process.env.XRT_UI_BLOCK_LOG;
  if (f) { try { fs.appendFileSync(f, host + '\n'); } catch (e) { /* ignore */ } }
}
function hostOf(o) {
  if (typeof o === 'string') { try { return new URL(o).hostname; } catch (e) { return ''; } }
  if (o && o.href && o.protocol) return o.hostname || '';
  return String((o && (o.hostname || o.host)) || '').replace(/:\d+$/, '');
}
function xmlResp(ack, inner) { return '<?xml version="1.0" encoding="UTF-8"?><Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>' + ack + '</Ack>' + inner + '</Response>'; }
function errXml(e) {
  return '<Errors><ShortMessage>' + e.short + '</ShortMessage><LongMessage>' + e.long + '</LongMessage><ErrorCode>' + e.code + '</ErrorCode><SeverityCode>Error</SeverityCode></Errors>';
}
function scrub(body) { return String(body || '').replace(/<eBayAuthToken>[^<]*<\/eBayAuthToken>/g, '<eBayAuthToken>[removed]</eBayAuthToken>'); }

function reply(opts, body) {
  const c = ctl();
  const host = opts.hostname, p = String(opts.path || ''), method = opts.method || 'GET';
  const call = (opts.headers && (opts.headers['X-EBAY-API-CALL-NAME'] || opts.headers['x-ebay-api-call-name'])) || '';
  const text = Buffer.isBuffer(body) ? body.toString('latin1') : String(body || '');
  const entry = { host: host, method: method, path: p, call: call, body: call ? scrub(text) : (p.indexOf('create_image') >= 0 ? '[image bytes]' : scrub(text).slice(0, 2000)) };
  log(entry);
  if (host === 'apim.ebay.com') {
    if (method === 'POST') { imageCounter++; return { status: 201, headers: { location: 'https://apim.ebay.com/commerce/media/v1_beta/image/IMG' + imageCounter }, body: '' }; }
    const id = p.split('/').pop();
    return { status: 200, headers: {}, body: JSON.stringify({ imageUrl: 'https://i.ebayimg.com/images/g/' + id + '/s-l1600.jpg' }) };
  }
  if (p.indexOf('/identity/v1/oauth2/token') === 0) return { status: 200, headers: {}, body: JSON.stringify({ access_token: 'fake-refreshed-token', expires_in: 7200 }) };
  if (p.indexOf('/commerce/taxonomy/v1/') === 0) {
    const items = c.aspects || [];
    return { status: 200, headers: {}, body: JSON.stringify({ aspects: items.map(function (a) {
      return { localizedAspectName: a.name, aspectConstraint: { aspectRequired: !!a.required, aspectUsage: a.recommended ? 'RECOMMENDED' : 'OPTIONAL', aspectMode: a.selectionOnly ? 'SELECTION_ONLY' : 'FREE_TEXT' },
        aspectValues: (a.values || []).map(function (v) { return { localizedValue: v }; }) };
    }) }) };
  }
  if (p.indexOf('/sell/account/v1/fulfillment_policy') === 0) return { status: 200, headers: {}, body: JSON.stringify({ fulfillmentPolicies: [{ fulfillmentPolicyId: '272423749015', name: 'GA 6lbs or less' }, { fulfillmentPolicyId: '272434338015', name: 'FedEx 6lbs or more' }, { fulfillmentPolicyId: '272360974015', name: 'Heavy Calculated' }] }) };
  if (p.indexOf('/sell/account/v1/payment_policy') === 0) return { status: 200, headers: {}, body: JSON.stringify({ paymentPolicies: [{ paymentPolicyId: '999000111', name: 'eBay payments' }] }) };
  if (p.indexOf('/sell/account/v1/return_policy') === 0) return { status: 200, headers: {}, body: JSON.stringify({ returnPolicies: [{ returnPolicyId: '272360797015', name: '30 day' }] }) };
  if (p.indexOf('/ws/api.dll') === 0) {
    if (call === 'GetApiAccessRules') return { status: 200, headers: {}, body: xmlResp('Success', '') };
    if (call === 'UploadSiteHostedPictures') return { status: 200, headers: {}, body: xmlResp('Success', '<SiteHostedPictureDetails><FullURL>https://i.ebayimg.com/images/g/hosted/s-l1600.jpg</FullURL></SiteHostedPictureDetails>') };
    const offerRefused = c.unsupported_offer && /BestOfferAutoAcceptPrice/.test(text);
    const offerErr = errXml({ code: '21916690', short: 'Best Offer auto-accept not allowed.', long: 'Auto-accept (BestOfferAutoAcceptPrice) is not allowed for this category.' });
    if (call === 'AddItem') {
      if (offerRefused) return { status: 200, headers: {}, body: xmlResp('Failure', offerErr) };
      if (c.add_401_once && !sent401) { sent401 = true; return { status: 401, headers: {}, body: '' }; }
      if (c.add === 'reject') return { status: 200, headers: {}, body: xmlResp('Failure', errXml(c.add_error || { code: '21916883', short: 'Invalid condition.', long: 'Invalid condition id 1500 for the selected primary category.' })) };
      itemCounter++;
      return { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>11000000' + String(1000 + itemCounter) + '</ItemID>') };
    }
    if (call === 'ReviseFixedPriceItem' && offerRefused) return { status: 200, headers: {}, body: xmlResp('Failure', offerErr) };
    if (call === 'ReviseFixedPriceItem') return c.revise_fixed === 'fail'
      ? { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '21916664', short: 'Revise refused.', long: 'The price change was refused by the fake eBay.' })) }
      : { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>ok</ItemID>') };
    if (call === 'ReviseItem') return c.revise_item === 'fail'
      ? { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '21916666', short: 'Best offer refused.', long: 'Best Offer was not changed.' })) }
      : { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>ok</ItemID>') };
    return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '0', short: 'Unhandled', long: 'The fake eBay does not know ' + call })) };
  }
  return { status: 404, headers: {}, body: '{}' };
}

function fakeRequest(opts, cb) {
  const chunks = [];
  const req = new EventEmitter();
  req.write = function (d) { chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d))); return true; };
  req.setTimeout = function () { return req; };
  req.setHeader = function () { return req; };
  req.destroy = req.abort = function () { return req; };
  req.end = function (d) {
    if (d) req.write(d);
    setImmediate(function () {
      const r = reply(opts, Buffer.concat(chunks));
      const res = new EventEmitter();
      res.statusCode = r.status; res.headers = r.headers; res.setEncoding = function () {};
      if (cb) cb(res);
      req.emit('response', res);
      setImmediate(function () { if (r.body) res.emit('data', Buffer.from(r.body)); res.emit('end'); });
    });
    return req;
  };
  return req;
}
function blocked(host) {
  const req = new EventEmitter();
  req.write = function () { return false; }; req.end = function () { return req; }; req.abort = req.destroy = function () { return req; };
  req.setTimeout = function () { return req; }; req.setHeader = function () { return req; };
  note(host);
  process.nextTick(function () { if (req.listenerCount('error')) req.emit('error', new Error('blocked outbound HTTPS to ' + host)); });
  return req;
}
const orig = https.request;
https.request = function (a, b, c) {
  const host = hostOf(a);
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return orig.apply(https, arguments);
  if (host === 'api.ebay.com' || host === 'apim.ebay.com') return fakeRequest(typeof a === 'object' ? a : { hostname: host }, typeof b === 'function' ? b : c);
  return blocked(host);
};
https.get = function () { const r = https.request.apply(https, arguments); r.end(); return r; };
