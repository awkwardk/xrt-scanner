'use strict';
// Change only the return policy on one live listing.
// This file does not call eBay. The server reads with GetItem, checks that
// the policy exists on the account, then revises only after dryRun is false.
// Title, description, condition, price, quantity, and photos are never sent.

var condition = require('./xrt-condition');

var HANDS_OFF = { '3099': 1, '3100': 1 };
var ACCOUNT = condition.XRT_EBAY_ACCOUNT;

function handsOffSku(sku){
  var head = String(sku || '').trim().split('-')[0];
  return !!HANDS_OFF[head];
}
function digits(value){
  var n = String(value == null ? '' : value).replace(/\D/g, '');
  return n;
}
function xmlEscape(s){
  return String(s == null ? '' : s)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function xmlBlock(xml, tag){
  var m = String(xml || '').match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? m[1] : '';
}
function xmlTag(xml, tag){
  var raw = xmlBlock(xml, tag);
  if(!raw) return '';
  return raw.replace(/^<!\[CDATA\[/i, '').replace(/\]\]>$/i, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
}
function readRequest(body){
  body = body || {};
  var sku = String(body.sku || '').trim();
  var itemId = digits(body.itemId || body.item_id || '');
  var policyId = digits(body.returnPolicyId || body.return_policy_id || '');
  var dryRun = body.dryRun !== false;
  if(!sku && !itemId) return { error: 'Send a sku or an itemId.', dryRun: dryRun };
  if(sku && !/^[A-Za-z0-9-]{1,40}$/.test(sku)) return { error: 'That SKU is not valid.', dryRun: dryRun };
  if(itemId && itemId.length < 10) return { error: 'That item id is not valid.', dryRun: dryRun, sku: sku };
  if(!policyId) return { error: 'Send a returnPolicyId.', dryRun: dryRun, sku: sku, itemId: itemId };
  return { sku: sku, itemId: itemId, returnPolicyId: policyId, dryRun: dryRun };
}
function parsePolicies(list){
  var out = {};
  var rows = list;
  if(list && !Array.isArray(list) && Array.isArray(list.returnPolicies)) rows = list.returnPolicies;
  (rows || []).forEach(function(row){
    var id = digits(row && (row.returnPolicyId || row.id));
    if(!id) return;
    out[id] = String((row && (row.name || row.returnPolicyName)) || '');
  });
  return out;
}
function parseLive(body, err){
  if(err) return { error: err.message || String(err) };
  var xml = String(body || '');
  var ack = xmlTag(xml, 'Ack');
  if(ack && ack !== 'Success' && ack !== 'Warning'){
    return { error: xmlTag(xml, 'LongMessage') || xmlTag(xml, 'ShortMessage') || ('GetItem ' + ack) };
  }
  if(!xml) return { error: 'Empty eBay response' };
  var seller = xmlTag(xmlBlock(xml, 'Seller'), 'UserID');
  var selling = xmlBlock(xml, 'SellingStatus');
  var returns = xmlBlock(xml, 'SellerReturnProfile');
  var shipping = xmlBlock(xml, 'SellerShippingProfile');
  var payment = xmlBlock(xml, 'SellerPaymentProfile');
  var bids = xmlTag(selling, 'BidCount');
  var bidCount = bids === '' ? 0 : parseInt(bids, 10);
  return {
    itemId: digits(xmlTag(xml, 'ItemID')),
    sku: xmlTag(xml, 'SKU'),
    seller: seller,
    listingStatus: xmlTag(selling, 'ListingStatus') || xmlTag(xml, 'ListingStatus'),
    bidCount: bidCount,
    returnPolicyId: digits(xmlTag(returns, 'ReturnProfileID')),
    returnPolicyName: xmlTag(returns, 'ReturnProfileName'),
    shippingProfileId: digits(xmlTag(shipping, 'ShippingProfileID')),
    paymentProfileId: digits(xmlTag(payment, 'PaymentProfileID'))
  };
}
function handsOffMessage(){
  return 'SKU 3099-B1 and 3100-B1 are left alone.';
}
function blank(req, extra){
  var row = {
    ok: false,
    wrote: false,
    dryRun: !req || req.dryRun !== false,
    sku: (req && req.sku) || '',
    itemId: (req && req.itemId) || '',
    before: null,
    after: null,
    error: ''
  };
  if(extra) Object.keys(extra).forEach(function(k){ row[k] = extra[k]; });
  return row;
}
function snapshot(live, policyId, policyName){
  return {
    returnPolicyId: (live && live.returnPolicyId) || policyId || '',
    returnPolicyName: (live && live.returnPolicyName) || policyName || '',
    listingStatus: (live && live.listingStatus) || '',
    seller: (live && live.seller) || '',
    bidCount: live && isFinite(live.bidCount) ? live.bidCount : null
  };
}
// SellerProfiles replaces every profile you leave out, so the shipping and
// payment ids already on the listing are copied through unchanged.
function returnsOnlyXml(callName, item){
  var call = callName === 'ReviseFixedPriceItem' ? 'ReviseFixedPriceItem' : 'ReviseItem';
  var profiles = '';
  if(item.shippingProfileId){
    profiles += '<SellerShippingProfile><ShippingProfileID>' + xmlEscape(item.shippingProfileId) + '</ShippingProfileID></SellerShippingProfile>';
  }
  profiles += '<SellerReturnProfile><ReturnProfileID>' + xmlEscape(item.returnPolicyId) + '</ReturnProfileID></SellerReturnProfile>';
  if(item.paymentProfileId){
    profiles += '<SellerPaymentProfile><PaymentProfileID>' + xmlEscape(item.paymentProfileId) + '</PaymentProfileID></SellerPaymentProfile>';
  }
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + call + 'Request xmlns="urn:ebay:apis:eBLBaseComponents"><Item>'
    + '<ItemID>' + xmlEscape(item.itemId) + '</ItemID>'
    + '<SellerProfiles>' + profiles + '</SellerProfiles>'
    + '</Item></' + call + 'Request>';
}
function xmlIsReturnsOnly(xml){
  var text = String(xml || '');
  if(!/<Revise(?:FixedPriceItem|Item)Request\b/.test(text)) return false;
  if(!/<ReturnProfileID>\d+<\/ReturnProfileID>/.test(text)) return false;
  if(/<(?:Title|Description|ConditionID|ConditionDescription|StartPrice|Quantity|PictureDetails|BestOfferDetails|ItemSpecifics|ShippingDetails|ReturnPolicy|SKU)>/.test(text)) return false;
  return true;
}
function preflight(req, live){
  if(live.error) return live.error;
  if(handsOffSku(live.sku) || handsOffSku(req.sku)) return handsOffMessage();
  if(!live.itemId) return 'eBay did not return an item id.';
  if(String(live.seller || '').toLowerCase() !== ACCOUNT) return 'Not on the XRT eBay account.';
  if(live.listingStatus !== 'Active') return live.listingStatus ? 'This listing is not active.' : 'Could not read the listing status.';
  if(!isFinite(live.bidCount)) return 'Could not read the bid count.';
  if(live.bidCount !== 0) return 'This listing has bids. The return policy was not changed.';
  if(req.sku && live.sku && req.sku.toLowerCase() !== String(live.sku).toLowerCase()){
    var head = String(live.sku).split('-')[0];
    if(req.sku.toLowerCase() !== head.toLowerCase()) return 'That SKU does not match this listing.';
  }
  return '';
}
function finishRead(req, live, error, after){
  var row = blank(req, {
    ok: !error,
    sku: (live && live.sku) || req.sku || '',
    itemId: (live && live.itemId) || req.itemId || '',
    before: live && !live.error ? snapshot(live) : null,
    after: after || null,
    error: error || ''
  });
  if(error) row.ok = false;
  return row;
}
function ackOf(xml){
  return (String(xml || '').match(/<Ack>([^<]*)<\/Ack>/) || [])[1] || '';
}
function messageOf(xml, err){
  return (String(xml || '').match(/<LongMessage>([^<]*)<\/LongMessage>/) || [])[1]
    || (String(xml || '').match(/<ShortMessage>([^<]*)<\/ShortMessage>/) || [])[1]
    || (err && err.message)
    || 'eBay did not accept it';
}
function setReturnPolicy(body, deps, callback){
  var req = readRequest(body);
  if(req.error){ callback(null, blank(req, { error: req.error })); return; }
  if(handsOffSku(req.sku)){
    callback(null, blank(req, { error: handsOffMessage(), sku: req.sku, itemId: req.itemId }));
    return;
  }
  if(!deps || typeof deps.getItem !== 'function' || typeof deps.listPolicies !== 'function'){
    callback(null, blank(req, { error: 'eBay is not connected' }));
    return;
  }
  var readXml = condition.getItemReadXml(req.itemId ? { itemId: req.itemId } : { sku: req.sku });
  deps.getItem(readXml, function(err, itemBody){
    var live = parseLive(itemBody, err);
    var blocked = preflight(req, live);
    if(blocked){
      callback(null, finishRead(req, live.error ? { error: live.error } : live, blocked));
      return;
    }
    if(live.returnPolicyId && live.returnPolicyId === req.returnPolicyId){
      callback(null, finishRead(req, live, 'This listing is already on that return policy.', {
        returnPolicyId: live.returnPolicyId,
        returnPolicyName: live.returnPolicyName || ''
      }));
      return;
    }
    deps.listPolicies(function(pErr, policies){
      if(pErr){
        callback(null, finishRead(req, live, pErr.message || 'Could not read return policies.'));
        return;
      }
      var known = parsePolicies(policies);
      if(!known[req.returnPolicyId]){
        callback(null, finishRead(req, live, 'That return policy is not on this eBay account.'));
        return;
      }
      var after = { returnPolicyId: req.returnPolicyId, returnPolicyName: known[req.returnPolicyId] || '' };
      var planned = finishRead(req, live, '', after);
      planned.ok = true;
      if(req.dryRun){ callback(null, planned); return; }
      if(typeof deps.revise !== 'function'){
        planned.ok = false;
        planned.error = 'eBay is not connected';
        callback(null, planned);
        return;
      }
      sendRevise(deps.revise, {
        itemId: live.itemId,
        returnPolicyId: req.returnPolicyId,
        shippingProfileId: live.shippingProfileId,
        paymentProfileId: live.paymentProfileId
      }, planned, false, callback);
    });
  });
}
function sendRevise(revise, item, planned, triedFixed, callback){
  var call = triedFixed ? 'ReviseFixedPriceItem' : 'ReviseItem';
  var xml = returnsOnlyXml(call, item);
  if(!xmlIsReturnsOnly(xml)){
    planned.ok = false;
    planned.wrote = false;
    planned.error = 'Refused to send a revise that changes more than the return policy.';
    callback(null, planned);
    return;
  }
  revise(xml, call, function(err, status, resp){
    var ack = ackOf(resp);
    var ok = !err && (ack === 'Success' || ack === 'Warning');
    var blob = String(resp || '') + (err && err.message ? err.message : '');
    if(!ok && !triedFixed && /fixed price|ReviseFixedPriceItem|21919067/i.test(blob)){
      sendRevise(revise, item, planned, true, callback);
      return;
    }
    planned.dryRun = false;
    planned.call = call;
    if(!ok){
      planned.ok = false;
      planned.wrote = false;
      planned.error = messageOf(resp, err) || ('HTTP ' + status);
      callback(null, planned);
      return;
    }
    planned.ok = true;
    planned.wrote = true;
    planned.error = '';
    callback(null, planned);
  });
}

module.exports = {
  handsOffSku: handsOffSku,
  readRequest: readRequest,
  parseLive: parseLive,
  returnsOnlyXml: returnsOnlyXml,
  xmlIsReturnsOnly: xmlIsReturnsOnly,
  setReturnPolicy: setReturnPolicy
};
