'use strict';
// Test-only preload (NODE_OPTIONS=--require). It replaces https.request inside the server process with a FAKE eBay:
// api.ebay.com and apim.ebay.com are answered locally, every other host is refused and logged. Nothing leaves the machine.
// The server code under test is the real production code (token refresh, ebayTradingCall, photo upload, policies,
// daily limit gate); only the network underneath it is fake.
//   FAKE_EBAY_LOG      file that receives one JSON line per call (call name, path, body with no credentials)
//   FAKE_EBAY_CONTROL  JSON file read on every call to steer replies:
//     { add: 'ok' | 'reject', add_error: {code, short, long}, add_401_once: bool, revise_item: 'ok' | 'fail',
//       delay_ms: hold AddItem/Revise answers this long (to test the one-send-per-SKU lock),
//       revise_fixed: 'ok' | 'fail', revise_refuse_field: 'title' | 'specifics' | ... (a revise that touches that field is refused with a plain eBay-style reason), unsupported_offer: bool (AddItem / ReviseFixedPriceItem refuse a BestOfferAutoAcceptPrice), aspects: [...], policies_missing_payment: bool }
const fs = require('fs');
const https = require('https');
const { EventEmitter } = require('events');

const LOG = process.env.FAKE_EBAY_LOG || '';
const CONTROL = process.env.FAKE_EBAY_CONTROL || '';
let itemCounter = 0;
let imageCounter = 0;
let sent401 = false;
let promoSeq = 0;
const PROMO_CPS_TSV = 'listing_id\tlisting_title\tcampaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n1001\tMonitor\tc1\t100\t5\t1.50\t1\t30.00\n1002\tMouse\tc1\t50\t2\t0.50\t1\t10.00\n';
const PROMO_CPC_TSV = 'listing_id\tlisting_title\tcampaign_id\tcpc_impressions\tcpc_clicks\tcpc_attributed_sales\tcpc_ad_fees_listingsite_currency\tcpc_ad_fees_payout_currency\tcpc_sale_amount_listingsite_currency\tcpc_sale_amount_payout_currency\n1001\tMonitor\tc2\t200\t10\t1\t2.00\t2.00\t40.00\t40.00\n1003\tKeyboard\tc2\t80\t4\t0\t1.25\t1.25\t0.00\t0.00\n';
const LIVE = {};   // ItemID -> what the fake eBay currently has for that listing (AddItem creates it, ReviseFixedPriceItem changes it)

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


function tagOf(src, t) { const m = String(src).match(new RegExp('<' + t + '(?: [^>]*)?>([\\s\\S]*?)</' + t + '>')); return m ? m[1] : null; }
function unx(t) { return String(t == null ? '' : t).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'); }
function escx(t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
/** The parts of an AddItem / Revise body the fake keeps. Only fields that are present are returned. */
function parseFields(body) {
  const o = {};
  const item = tagOf(body, 'Item') || body;
  const t = tagOf(item, 'Title'); if (t != null) o.title = unx(t);
  const d = tagOf(item, 'Description'); if (d != null) o.description = unx(d);
  const sp = tagOf(item, 'StartPrice'); if (sp != null) o.price = sp;
  const q = tagOf(item, 'Quantity'); if (q != null) o.quantity = q;
  const cid = tagOf(item, 'ConditionID'); if (cid != null) o.condition_id = cid;
  const cd = tagOf(item, 'ConditionDescription'); if (cd != null) o.condition_text = unx(cd);
  const cat = tagOf(item, 'CategoryID'); if (cat != null) o.category = cat;
  const acc = tagOf(item, 'BestOfferAutoAcceptPrice'); if (acc != null) o.accept = acc;
  if (/<ItemSpecifics>/.test(item)) {
    o.specifics = {};
    (item.match(/<NameValueList>[\s\S]*?<\/NameValueList>/g) || []).forEach(function (nv) {
      o.specifics[unx(tagOf(nv, 'Name'))] = (nv.match(/<Value>[\s\S]*?<\/Value>/g) || []).map(function (v) { return unx(v.replace(/<\/?Value>/g, '')); });
    });
  }
  if (/<PictureDetails>/.test(item)) o.pictures = (item.match(/<PictureURL>([^<]+)<\/PictureURL>/g) || []).map(function (u) { return u.replace(/<\/?PictureURL>/g, ''); });
  const pk = tagOf(item, 'ShippingPackageDetails');
  if (pk) o.package = { major: tagOf(pk, 'WeightMajor'), minor: tagOf(pk, 'WeightMinor'), length: tagOf(pk, 'PackageLength'), width: tagOf(pk, 'PackageWidth'), depth: tagOf(pk, 'PackageDepth') };
  const sh = tagOf(item, 'SellerShippingProfile'); if (sh) o.shipping_profile = tagOf(sh, 'ShippingProfileID');
  const rp = tagOf(item, 'SellerReturnProfile'); if (rp) o.return_profile = tagOf(rp, 'ReturnProfileID');
  const pp = tagOf(item, 'SellerPaymentProfile'); if (pp) o.payment_profile = tagOf(pp, 'PaymentProfileID');
  return o;
}
function liveItemXml(id, it) {
  const specs = Object.keys(it.specifics || {}).map(function (k) { return '<NameValueList><Name>' + escx(k) + '</Name>' + it.specifics[k].map(function (v) { return '<Value>' + escx(v) + '</Value>'; }).join('') + '</NameValueList>'; }).join('');
  const pk = it.package ? '<ShippingPackageDetails><WeightMajor unit="lbs">' + it.package.major + '</WeightMajor><WeightMinor unit="oz">' + it.package.minor + '</WeightMinor>' + (it.package.length ? '<PackageLength unit="inches">' + it.package.length + '</PackageLength><PackageWidth unit="inches">' + it.package.width + '</PackageWidth><PackageDepth unit="inches">' + it.package.depth + '</PackageDepth>' : '') + '</ShippingPackageDetails>' : '';
  return '<Item><ItemID>' + id + '</ItemID><Title>' + escx(it.title) + '</Title><Description><![CDATA[' + (it.description || '') + ']]></Description>'
    + '<SellingStatus><CurrentPrice currencyID="USD">' + it.price + '</CurrentPrice><QuantitySold>0</QuantitySold></SellingStatus><Quantity>' + it.quantity + '</Quantity>'
    + '<ConditionID>' + it.condition_id + '</ConditionID><ConditionDescription>' + escx(it.condition_text) + '</ConditionDescription>'
    + '<PrimaryCategory><CategoryID>' + (it.category || '') + '</CategoryID></PrimaryCategory>'
    + '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>' + (it.accept ? '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + it.accept + '</BestOfferAutoAcceptPrice></ListingDetails>' : '')
    + (specs ? '<ItemSpecifics>' + specs + '</ItemSpecifics>' : '') + '<PictureDetails>' + (it.pictures || []).map(function (u) { return '<PictureURL>' + u + '</PictureURL>'; }).join('') + '</PictureDetails>'
    + pk + (it.shipping_profile ? '<SellerProfiles><SellerShippingProfile><ShippingProfileID>' + it.shipping_profile + '</ShippingProfileID></SellerShippingProfile>' + (it.return_profile ? '<SellerReturnProfile><ReturnProfileID>' + it.return_profile + '</ReturnProfileID></SellerReturnProfile>' : '') + (it.payment_profile ? '<SellerPaymentProfile><PaymentProfileID>' + it.payment_profile + '</PaymentProfileID></SellerPaymentProfile>' : '') + '</SellerProfiles>' : '') + '</Item>';
}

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
  if (p.indexOf('/sell/marketing/v1/ad_report_task') === 0 || p.indexOf('/sell/marketing/v1/ad_report/') === 0) {
    // Promoted Listings report tasks, behaving like eBay's Marketing API v1 where it matters here:
    //   POST with two fundingModels -> 400 error 35124; COST_PER_CLICK without listing_id+ad_group_id+campaign_id -> 400 error 35119; COST_PER_SALE with ad_group_id -> 400 error 35123; a future dateTo -> 400 error 35103; a metric of the other model -> 400 error 35122.
    // control.promoted: { delay_ms: hold task calls this long, refuse: { CPS|CPC: { status, errorId, message } }, status: { CPS|CPC: 'PENDING'|'SUCCESS'|'FAILED'|'EXPIRED' },
    //   reports: { CPS|CPC: '<tsv text>' }, gzip: bool, task_http: { CPS|CPC: 404 } }. Read on every call, so a test can flip PENDING to SUCCESS.
    const pc = c.promoted || {};
    const errBody = function (status, id, message) { return { status: status, headers: {}, body: JSON.stringify({ errors: [{ errorId: id, domain: 'API_MARKETING', category: 'REQUEST', message: message }] }) }; };
    const kindOf = function (id) { return String(id).indexOf('CPC') === 0 ? 'CPC' : 'CPS'; };
    if (method === 'POST' && p === '/sell/marketing/v1/ad_report_task') {
      let b = {}; try { b = JSON.parse(text); } catch (e) { return errBody(400, 35120, 'Bad body'); }
      const fm = b.fundingModels || [];
      if (fm.length > 1) return errBody(400, 35124, 'Multiple funding models are not supported. Please use one of the following funding models: COST_PER_SALE');
      if (Date.parse(b.dateTo) > Date.now()) return errBody(400, 35103, 'The date cannot be in future.');
      const kind = fm[0] === 'COST_PER_CLICK' ? 'CPC' : 'CPS';
      const wrong = (b.metricKeys || []).some(function (m) { return kind === 'CPS' ? m.indexOf('cpc_') === 0 : m.indexOf('cpc_') !== 0; });
      if (wrong) return errBody(400, 35122, 'The metric key is not supported for the funding model.');
      // eBay's Listing Performance report rules for the funding model (Promoted Listings reporting page, priority strategy).
      const dk = (b.dimensions || []).map(function (d) { return d && d.dimensionKey; });
      if (kind === 'CPC' && (b.reportType || '') === 'LISTING_PERFORMANCE_REPORT' && ['listing_id', 'ad_group_id', 'campaign_id'].some(function (k) { return dk.indexOf(k) < 0; })) {
        return errBody(400, 35119, "The minimum set of 'dimensionKey' is not provided for the 'reportType' LISTING_PERFORMANCE_REPORT. Minimum required dimensionKeys are: listing_id,ad_group_id,campaign_id.");
      }
      if (kind === 'CPS' && dk.indexOf('ad_group_id') >= 0) return errBody(400, 35123, "The dimension 'ad_group_id' is not valid for the funding model COST_PER_SALE.");
      const rf = (pc.refuse || {})[kind];
      if (rf) return errBody(rf.status, rf.errorId, rf.message);
      promoSeq++;
      const id = kind + '-' + promoSeq;
      return { status: 202, headers: { location: 'https://api.ebay.com/sell/marketing/v1/ad_report_task/' + id }, body: '' };
    }
    const mt = /\/ad_report_task\/([^/?]+)$/.exec(p);
    if (mt) {
      const id = decodeURIComponent(mt[1]), kind = kindOf(id);
      if ((pc.task_http || {})[kind]) return errBody(pc.task_http[kind], 35001, 'Report task not found.');
      const st = (pc.status || {})[kind] || 'SUCCESS';
      const o = { reportTaskId: id, reportTaskStatus: st };
      if (st === 'SUCCESS') o.reportHref = 'https://api.ebay.com/sell/marketing/v1/ad_report/' + id;
      return { status: 200, headers: {}, body: JSON.stringify(o) };
    }
    const mr = /\/ad_report\/([^/?]+)$/.exec(p);
    if (mr) {
      const kind = kindOf(decodeURIComponent(mr[1]));
      const tsv = ((pc.reports || {})[kind]) != null ? pc.reports[kind] : (kind === 'CPS' ? PROMO_CPS_TSV : PROMO_CPC_TSV);
      return { status: 200, headers: { 'content-type': 'application/octet-stream' }, body: pc.gzip ? require('zlib').gzipSync(Buffer.from(tsv)) : tsv };
    }
    return errBody(404, 35001, 'No such report call in the fake.');
  }
  if (p.indexOf('/sell/marketing/v1/item_price_markdown/') === 0) return { status: 200, headers: {}, body: '{}' };
  if (p.indexOf('/identity/v1/oauth2/token') === 0) return { status: 200, headers: {}, body: JSON.stringify({ access_token: 'fake-refreshed-token', expires_in: 7200 }) };
  if (p.indexOf('/sell/fulfillment/v1/order') === 0) {
    // control.fulfillment_orders: [ { orderId, creationDate, lineItems: [...] } ] newest first; honours limit, offset and creationdate:[from..to]
    const q = new URL('https://x' + p).searchParams;
    const limit = Math.min(200, parseInt(q.get('limit'), 10) || 50), offset = parseInt(q.get('offset'), 10) || 0;
    const m = /creationdate:\[([^.\]]*)\.\.([^\]]*)\]/.exec(q.get('filter') || '');
    let all = c.fulfillment_orders || [];
    if (m) all = all.filter(function (o) { const t = Date.parse(o.creationDate); return (!m[1] || t >= Date.parse(m[1])) && (!m[2] || t <= Date.parse(m[2])); });
    if (c.fulfillment_fail_at_offset != null && offset >= c.fulfillment_fail_at_offset && !c.fulfillment_failed_once) { return { status: 500, headers: {}, body: JSON.stringify({ errors: [{ message: 'upstream' }] }) }; }
    return { status: 200, headers: {}, body: JSON.stringify({ total: all.length, limit: limit, offset: offset, orders: all.slice(offset, offset + limit) }) };
  }
  if (p.indexOf('/buy/browse/v1/item_summary/search') === 0) {
    // control.browse_items: [ { title, price: {value}, conditionId, ... } ]; control.browse_fail: HTTP status. The filter used is kept in the call log.
    if (c.browse_fail) return { status: c.browse_fail, headers: {}, body: JSON.stringify({ errors: [{ message: 'browse error' }] }) };
    const q = new URL('https://x' + p).searchParams;
    const f = q.get('filter') || '';
    const cm = /conditionIds:\{([^}]*)\}/.exec(f);
    const ids = cm ? cm[1].split('|') : null;
    const items = (c.browse_items || []).filter(function (it) { return !ids || ids.indexOf(String(it.conditionId)) >= 0; });
    return { status: 200, headers: {}, body: JSON.stringify({ total: items.length, itemSummaries: items }) };
  }
  if (p.indexOf('/commerce/taxonomy/v1/category_tree/0/get_category_suggestions') === 0) {
    // control.category_suggestions: { '<lowercase word in the query>': [ { id, name, ancestors: [...] }, ... ] } in eBay's relevance order
    const q = decodeURIComponent((p.split('q=')[1] || '')).toLowerCase();
    const table = c.category_suggestions || {};
    const key = Object.keys(table).filter(function (k) { return q.indexOf(k) >= 0; })[0];
    const list = key ? table[key] : [];
    return { status: 200, headers: {}, body: JSON.stringify({ categorySuggestions: list.map(function (x, i) { return { category: { categoryId: String(x.id), categoryName: x.name }, categoryTreeNodeAncestors: (x.ancestors || []).map(function (n) { return { categoryName: n }; }), relevancy: String(100 - i) }; }) }) };
  }
  if (p.indexOf('/commerce/taxonomy/v1/category_tree/0/get_category_subtree') === 0) {
    const cid = decodeURIComponent((p.split('category_id=')[1] || '')).split('&')[0];
    const names = c.categories || {};
    // control.subtree_fail: an HTTP status for every subtree call (the Taxonomy call is down). control.non_leaf: categories that have children.
    if (c.subtree_fail) return { status: c.subtree_fail, headers: {}, body: JSON.stringify({ errors: [{ errorId: 62000, message: 'Taxonomy is unavailable' }] }) };
    if (!names[cid]) return { status: 404, headers: {}, body: JSON.stringify({ errors: [{ message: 'Category not found' }] }) };
    const hasKids = c.non_leaf && c.non_leaf.indexOf(cid) >= 0;
    const node = { category: { categoryId: cid, categoryName: names[cid] }, categoryTreeNodeLevel: 3 };
    if (hasKids) node.childCategoryTreeNodes = [{ category: { categoryId: cid + '1', categoryName: names[cid] + ' child' }, categoryTreeNodeLevel: 4, leafCategoryTreeNode: true }];
    else node.leafCategoryTreeNode = true;      // eBay returns this field only when it is true
    return { status: 200, headers: {}, body: JSON.stringify({ categorySubtreeNode: node, categoryTreeId: '0' }) };
  }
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
      const newId = '11000000' + String(1000 + itemCounter);
      LIVE[newId] = parseFields(text);
      return { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>' + newId + '</ItemID>') };
    }
    if (call === 'ReviseFixedPriceItem' && offerRefused) return { status: 200, headers: {}, body: xmlResp('Failure', offerErr) };
    if (call === 'ReviseFixedPriceItem') {
      const rid = tagOf(text, 'ItemID');
      const f = parseFields(text);
      if (c.revise_fixed === 'fail') return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '21916664', short: 'Revise refused.', long: 'The price change was refused by the fake eBay.' })) };
      if (c.revise_refuse_field && f[c.revise_refuse_field] !== undefined) return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '21919028', short: 'Not allowed.', long: 'You cannot change the ' + c.revise_refuse_field + ' of this listing because it has sales.' })) };
      if (rid && LIVE[rid]) Object.keys(f).forEach(function (k) { LIVE[rid][k] = f[k]; });
      return { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>' + rid + '</ItemID>') };
    }
    if (call === 'GetItem') {
      const gid = tagOf(text, 'ItemID');
      if (!LIVE[gid] && c.getitem_xml && c.getitem_xml[gid]) return { status: 200, headers: {}, body: xmlResp('Success', c.getitem_xml[gid]) };
      if (!LIVE[gid]) return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '17', short: 'Item not found.', long: 'The item cannot be found.' })) };
      return { status: 200, headers: {}, body: xmlResp('Success', liveItemXml(gid, LIVE[gid])) };
    }
    if (call === 'GetCategoryFeatures') {
      const cid = tagOf(text, 'CategoryID');
      const names = c.categories || {};
      if (c.features_fail) return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '10007', short: 'Internal error to application.', long: 'The call could not be completed.' })) };   // control.features_fail: GetCategoryFeatures refuses
      if (!names[cid]) return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '87', short: 'Invalid category.', long: 'The category is not valid.' })) };
      const leaf = c.non_leaf && c.non_leaf.indexOf(cid) >= 0 ? 'false' : 'true';
      return { status: 200, headers: {}, body: xmlResp('Success', '<Category><CategoryID>' + cid + '</CategoryID><LeafCategory>' + leaf + '</LeafCategory><ConditionValues><Condition><ID>1000</ID></Condition><Condition><ID>1500</ID></Condition><Condition><ID>3000</ID></Condition><Condition><ID>7000</ID></Condition></ConditionValues></Category>') };
    }
    if (call === 'ReviseItem') return c.revise_item === 'fail'
      ? { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '21916666', short: 'Best offer refused.', long: 'Best Offer was not changed.' })) }
      : { status: 200, headers: {}, body: xmlResp('Success', '<ItemID>ok</ItemID>') };
    return { status: 200, headers: {}, body: xmlResp('Failure', errXml({ code: '0', short: 'Unhandled', long: 'The fake eBay does not know ' + call })) };
  }
  return { status: 404, headers: {}, body: '{}' };
}

function fakeRequest(opts, cb, openrouter) {   // openrouter: true | 'external'
  const chunks = [];
  const req = new EventEmitter();
  req.write = function (d) { chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d))); return true; };
  req.setTimeout = function () { return req; };
  req.setHeader = function () { return req; };
  req.destroy = req.abort = function () { return req; };
  req.end = function (d) {
    if (d) req.write(d);
    setImmediate(function () {
      const orc = ctl().openrouter || {};
      if (openrouter) log({ host: 'openrouter.ai', method: 'POST', path: '/openrouter', call: 'OPENROUTER', body: Buffer.concat(chunks).toString('utf8').replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+\/=]+/g, '[image]').slice(0, 20000) });
      const r = openrouter === 'external' ? { status: (ctl().external_sold || {}).status || 200, headers: {}, body: JSON.stringify((ctl().external_sold || {}).body || { results: [] }) } : openrouter ? { status: orc.status || 200, headers: {}, body: JSON.stringify(orc.status && orc.status !== 200 ? { error: { message: orc.message || 'error', code: orc.status } } : { choices: [{ message: { content: orc.content || '' } }] }) } : reply(opts, Buffer.concat(chunks));
      const delay = Number(ctl().delay_ms) || 0;
      const res = new EventEmitter();
      res.statusCode = r.status; res.headers = r.headers; res.setEncoding = function () {};
      const go = function () {
        if (cb) cb(res);
        req.emit('response', res);
        setImmediate(function () { if (r.body) res.emit('data', Buffer.from(r.body)); res.emit('end'); });
      };
      const promoDelay = Number((ctl().promoted || {}).delay_ms) || 0;
      if (promoDelay && /\/ad_report_task/.test(String(opts.path))) setTimeout(go, promoDelay);
      else if (delay && /\/ws\/api\.dll/.test(String(opts.path)) && /AddItem|Revise/.test(String((opts.headers && opts.headers['X-EBAY-API-CALL-NAME']) || ''))) setTimeout(go, delay); else go();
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
  if (host === 'sold-comps.test') {
    // control.external_sold: { status: 200, body: {...} } ; the request is logged with the key header NAME only (never a value)
    const ex = ctl().external_sold || {};
    const hdrs = Object.keys((typeof a === 'object' && a.headers) || {});
    log({ host: host, method: 'GET', path: typeof a === 'object' ? a.path : '', call: 'EXTERNAL_SOLD', headers: hdrs });
    return fakeRequest({ hostname: host, path: '/external', headers: {} }, typeof b === 'function' ? b : c, 'external');
  }
  if (host === 'openrouter.ai') {
    // control.openrouter: { status: 402, message: 'Insufficient credits' } answers every OpenRouter call with that error
    return fakeRequest({ hostname: host, path: '/openrouter', headers: {} }, typeof b === 'function' ? b : c, true);
  }
  if (host === 'api.ebay.com' || host === 'apim.ebay.com') return fakeRequest(typeof a === 'object' ? a : { hostname: host }, typeof b === 'function' ? b : c);
  return blocked(host);
};
https.get = function () { const r = https.request.apply(https, arguments); r.end(); return r; };
