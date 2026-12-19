#!/usr/bin/env node
/**
 * XRT Server Feature & Logic Test Suite
 * Run before every deploy: node xrt-test-suite.js server.js
 */
'use strict';
const fs = require('fs');
var weightRule = require('./xrt-weight-rule');   // the evals below run server.js functions that read it
var listings2 = require('./xrt-listings2');      // ...and this one (the placeholder list)

const serverFile = process.argv[2] || 'server.js';
if(!fs.existsSync(serverFile)){
  console.error('ERROR: File not found:', serverFile);
  process.exit(1);
}

const content = fs.readFileSync(serverFile, 'utf8');
let passed = 0, failed = 0;
const failures = [];

function has(str){ return content.includes(str); }
function codeOnly(src){
  return String(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}
function exFn(name){
  var s2 = content.indexOf('function ' + name + '(');
  if (s2 < 0) return '';
  var d = 0, seen = false, e = -1;
  for (var i = s2; i < content.length; i++) {
    var c = content[i];
    if (c === '{') { d++; seen = true; }
    else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } }
  }
  return content.slice(s2, e);
}
function geminiPrelude(){
  var names = ['GEMINI_MODEL_ID','GEMINI_THINKING_EXTRACT','GEMINI_THINKING_REASON','GEMINI_THINKING_ALLOWED'];
  var lines = names.map(function(n){
    var m = content.match(new RegExp('(?:const|var) ' + n + ' = [^;]*;'));
    if(!m) throw new Error('missing ' + n);
    return 'var ' + m[0].replace(/^(?:const|var) /, '');
  });
  var fns = ['geminiOpenRouterModel','geminiGenerateContentPath','normalizeGeminiThinking','buildOpenRouterGeminiPayload','assertFlashLiteChatBody','assertFlashLiteGenerateBody','buildScanIdentifyBody','buildScanPriceBody'];
  return lines.join('\n') + '\n' + fns.map(exFn).join('\n\n');
}
function test(name, condition){
  if(condition){ console.log('  \u2713 ', name); passed++; }
  else { console.log('  \u2717 ', name); failed++; failures.push(name); }
}
function section(name){ console.log('\n' + name); console.log('-'.repeat(50)); }

console.log('='.repeat(60));
console.log('XRT SERVER TEST SUITE');
console.log('File:', serverFile);
console.log('='.repeat(60));

section('SCANNER APP');
test('Scanner HTML at /',          has("req.url==='/'"));
test('Ping route /ping',           has('/ping'));
test('Scan API /api/analyze',      has('/api/analyze'));
test('Scanner PWA manifest',       has('manifest-scanner'));
test('Scanner icon',               has('icon-scanner'));
// changed on purpose (round 6): the verdict now comes from the shared price engine (scanVerdict), not from the Gemini price step
var engineSrc = fs.readFileSync(require('path').join(__dirname, 'xrt-price-engine.js'), 'utf8');
test('Sell threshold enforced',    engineSrc.indexOf('result.price >= sell') > 0 && has('priceEngine.scanVerdict('));
test('RECYCLE below lot threshold',engineSrc.indexOf('result.price < lot') > 0);
test('LOT requires 3+ sales',      has('3 or more completed lot'));
test('LOT requires lot total $30', has('Lot total sale price at least'));
test('LOT requires per-unit $10',  has('Per-unit value'));
// changed on purpose (round 6): an error, a timeout or an empty result is CHECK (a person looks), never the default KEEP
test('No price is CHECK, never KEEP', engineSrc.indexOf("return 'CHECK'") > 0 && !has('default KEEP') && has("verdict: 'CHECK'"));
test('Vintage items protected',    has('Vintage'));
test('Medical equipment RECYCLE',  has('Medical'));
test('Gemini 3.5 Flash-Lite used for scan', has("const GEMINI_MODEL_ID = 'gemini-3.5-flash-lite'") && has('function buildScanIdentifyBody(') && has('function buildScanPriceBody(') && has("thinkingLevel: 'MINIMAL'") && has("thinkingLevel: 'LOW'"));
test('retired gemini-2.5-flash id is not in executable code', !codeOnly(content).includes('gemini-2.5-flash'));
test('scan requests do not set temperature', !/\btemperature\s*:/.test(codeOnly(content)));
test('requests do not send a thinking budget', !/thinkingBudget\s*:/.test(codeOnly(content)) && !/thinking_budget\s*:/.test(codeOnly(content)));
test('Google Search grounding',    has('google_search'));
test('Gemini key loaded',          has('GEMINI_KEY'));
test('callGemini function',        has('function callGemini('));

section('PROCESSOR APP');
test('Processor HTML at /processor', has('/processor'));
test('Processor PWA manifest',       has('manifest-processor'));
test('Processor icon',               has('icon-processor'));
test('Server-side SKU counter',      has('getNextSku'));
test('Claim SKU route',              has('/api/claim-sku'));
test('Peek SKU route',               has('/api/next-sku'));
test('Submit item route',            has('/api/submit-item'));
test('Photos saved to disk',         has('photo_'));
test('Queue listing on submit',      has('enqueueListing(sku)'));
test('Queue 8s gap between calls',   has('QUEUE_GAP_MS = 8000'));
test('Shelf OCR route',              has('/api/read-shelf'));
test('Pending items route',          has('/api/pending-items'));

section('LISTINGS PAGE');
test('generateListingsPage function', has('function generateListingsPage('));
test('loadListings function',         has('function loadListings()'));
test('saveListings function',         has('function saveListings('));
test('Copy Title button',             has('Copy Title'));
test('Copy Condition button',         has('Copy Condition'));
test('Copy HTML button',              has('Copy HTML'));
test('Clear All button',              has('clearAll'));
test('Clear listings route',          has('/api/clear-listings'));
test('Photo serving route',           has("req.url.startsWith('/api/photo/')"));
test('Grade conflict flag',           has('GRADE CONFLICT'));
test('Pricing breakdown',             has('Suggest') && has('Accept') && has('Decline'));
test('Shelf location shown',          has('Shelf:'));

section('PROCESSOR APP UI');
test('Shutter sound',         has('playShutter'));
test('Back btn - power test', has('goToGrade'));
test('Back btn - notes',      has('goToPowerTest'));
test('Back btn - photos',     has('goToNotes'));
test('Back btn - shelf',      has('goToPhotos'));
test('Back btn - review',     has('goToShelf'));
test('Offline queue',         has('xrt_queue'));
test('Status dot indicator',  has('statusDot'));
test('Square photo crop',     has('Math.min(vw,vh)'));
test('Full screen camera',    has('camContainer'));
test('Grade conflict UI',     has('pfConflict'));
// CHANGED ON PURPOSE (test level): the Pass/Fail/N-A power screen is now the four-button Test level screen.
test('Power test fail UI',    has('tl_no_power') && has("selectTestLevel('no_power')"));

section('NEW FEATURES v3.0');
test('Identify route /api/identify-item', has('/api/identify-item'));
test('Identifier uses Gemini Flash-Lite', exFn('callGeminiVisionParts').includes('geminiOpenRouterModel(false)') && exFn('callGeminiVisionParts').includes('GEMINI_THINKING_EXTRACT'));
test('Vision via callGeminiVisionParts',  has('function callGeminiVisionParts('));
test('No Anthropic dependency',           !has('api.anthropic.com') && !has('ANTHROPIC_API_KEY') && !has('claude-sonnet-4-5') && !has('function callClaude('));
test('Web search tool enabled',           has('openrouter:web_search'));
test('Quantity saved in meta',            has('quantity: parsed.quantity'));
test('listing.json saved per item',       has("'listing.json'"));
test('Rebuild listings route',            has('/api/rebuild-listings'));
test('rebuildListings function',          has('function rebuildListings('));
test('loadListings scans folders',        has('readdirSync(itemsDir)'));
test('Persistent SKU init',               has('function initSku('));
test('SKU scans highest folder',          has('scanHighestItemFolder'));
test('SKU never below 2000',              has('Math.max(stored, highest + 1, 2000)'));
test('Power test N/A accepted',           has("selectTestLevel('not_tested')") && has('tl_not_tested') && has("function selectPowerTest(r){selectTestLevel(XRTTL.legacyLevel(r));}"));
test('N/A power label not applicable',    has('Not applicable'));
test('Grade conflict only on FAIL',       has("currentItem.test_level==='no_power'&&currentItem.grade!=='D'") || has("tlWarnHtml(currentItem.condition_id"));
test('Below threshold flag (page)',       has('Below minimum threshold'));
test('Below threshold flag (data)',       has('belowThreshold'));
test('1600x1600 photo output',            has('var outSize=1600'));
test('Tap to focus ring indicator',       has('function attachTapToFocus(') && has('focus-ring'));
test('Manual focus is not the default; macro may use close focus', has("focusMode:'continuous'") && !has('pointsOfInterest') && has('function macroPlanFor('));
test('Photo Download All button',         has('Download All Photos'));
test('Per-photo download attr',           has('download='));
test('Multi-qty lot title',               has('Lot of '));
test('QTY badge on listings',             has('QTY: '));
test('Per Unit / Total shown',            has('Per Unit:') && has('Total:'));
test('Identifier screen',                 has('identifyScreen'));
test('Quantity confirm screen',           has('quantityScreen'));
test('Value check screen',                has('valueScreen'));
test('Testing instructions screen',       has('testingScreen'));
test('Test notes screen',                 has('testNotesScreen'));
test('SKU claim screen',                  has('skuClaimScreen'));
test('Identify prompt JSON shape',        has('testing_instructions'));
test('Identify reads text verbatim',      has('Read ALL visible text in the image exactly as printed'));
test('Identify char accuracy rule',       has('never substitute similar-looking characters'));
test('Log action route',                  has('/api/log-action'));
test('Camera square aspect ratio',        has('aspect-ratio:1/1'));

section('NEW FEATURES v4.0 — Camera & Photos');
test('Camera 4:3 aspectRatio',        has('aspectRatio') && has('1.333'));
test('Camera format setting',         has('xrt_cam_format') && has('toggleCamFormat'));
test('Camera format options labels',  has('4:3 Landscape') && has('1:1 Square'));
test('Rotation via screen.orientation', has('screen.orientation'));
test('Canvas rotate for portrait',    has('ctx.rotate'));
test('Square fallback preserved',     has('var outSize=1600'));
test('captureFrame helper',           has('function captureFrame('));
test('Testing photo capture',         has('captureTestPhoto') && has('Capture Testing Photo'));
test('Testing photos stored',         has('test_photo_'));
test('Testing photos in meta',        has('testingPhotos'));
test('Photo delete + undo',           has('function deletePhoto(') && has('Undo delete') && has('function undoDelete('));
test('Photo reorder (drag)',          has('function voiceMovePhoto(from,to)') && has('var VOICE_DRAG_HOLD=250') && has("addEventListener('pointerdown'") && has('},VOICE_DRAG_HOLD)') && has('voicePhotos.splice(from,1)') && has('voicePhotos.splice(to,0,it)'));
test('classic Photos drag left unchanged', has("setAttribute('draggable','true')") && has('function movePhoto(from,to)') && has('function deletePhoto(idx)') && has('function undoDelete('));

section('NEW FEATURES v4.0 — Weight, Shipping, Parts');
test('Weight detection (AI scan)',    has('function detectWeightAndDims('));
test('Weight photo index tracked',    has('weightPhotoIndex'));
test('Output photo ordering',         has('outputPhotos'));
test('Shipping calculator',           has('function calcShipping('));
test('GA policy profile id',          has('272423749015'));
test('FedEx policy profile id',       has('272434338015'));
test('Heavy policy profile id',       has('272360974015'));
test('Standard box sets',             has('STANDARD_GA_BOXES') && has('STANDARD_FEDEX_BOXES'));
test('Shipping fields in listing',    has('shipping_profile_id') && has('listed_weight') && has('box_dimensions') && has('polymailer'));
test('Category id field',             has('category_id'));
test('Item specifics in prompt',       has('Return an item_specifics object') && has('Compatible Brand'));
test('Item specifics in JSON shape',   has('"item_specifics"'));
test('Item specifics stored/normalized', has('listing.item_specifics'));
test('Aspects from item specifics',    has('aspects[k] = Array.isArray(v)') && has('function buildItemSpecificsXml('));
test('Item specifics collapsible UI',  has('Item Specifics (') && has('<details'));
test('Aspect rule in prompt',         has('65 characters or less') && has('array of individual short strings') && has('at most 10 words'));
test('Category specifics: phones',     has('Business phones (VoIP') && has('Number of Lines'));
test('Category specifics: switches',   has('Network switches / routers') && has('Number of Ports') && has('Transfer Rate'));
test('Category specifics: audio',      has('Audio equipment: Brand, Model, MPN, Type, Connectivity, Color, Features'));
test('Category specifics: video',      has('Video equipment') && has('Resolution'));
test('Category specifics: industrial', has('Business / Industrial electronics'));
test('Specifics must be specific',     has('SPECIFIC and ACCURATE for this exact item'));
test('trimAspects helper exists',      has('function trimAspects('));
test('splitToLimit helper',            has('function splitToLimit(') && has('LIMIT = 65'));
test('trimAspects splits Features',    has("k === 'Features'"));
test('trimAspects dedupes values',     has('remove empties + dedupe'));
test('trimAspects applied to offer',   has('aspects = trimAspects(aspects)'));
test('Pre-flight validate helper',     has('function validateForPublish('));
test('Validate title under 80',        has('max 80) — shorten'));
test('Validate price greater than 0',  has('Price must be greater than 0'));
test('Validate aspect under 65',       has('over 65 characters'));
test('Listing blocks on validation',   has('Cannot list — fix these first'));
test('Parts/repair demand field',     has('parts_repair_demand'));
test('Parts/repair price field',      has('parts_repair_price'));
test('Parts/repair flag',             has('parts_repair'));
test('Parts/repair banner UI',        has('parts-banner') || has('partsBanner'));
test('Parts/repair badge (listings)', has('PARTS/REPAIR'));
test('5-Minute Test label',           has('5-Minute Test'));

section('NEW FEATURES v4.0 — Shelf & Flow');
test('Shelf A1/A1A format',           has('A1 or A1A'));
test('SKU claimed after identify',    has('claimSkuAndContinue') && has("showScreen('identifyScreen')"));

section('NEW FEATURES v4.0 — eBay (OAuth + status)');
test('eBay auth route',               has('/ebay-auth'));
test('eBay auth callback route',      has('/ebay-auth-callback'));
test('eBay status route',             has('/ebay-status'));
test('eBay refresh token route',      has('/api/ebay-refresh-token'));
test('eBay deletion notification',    has('/api/ebay-deletion-notification'));
test('Send to eBay route',            has('/api/send-to-ebay'));
test('OAuth stores tokens',           has('writeEbayTokens') && has('grant_type=authorization_code'));
test('callback sends Kendall home',   has('ebayReconnectedLocation') && has('ebayReconnectToastHtml') && !has('You can close this tab'));
test('reconnect keeps the return path', has('/ebay-auth?return=%2Fapi%2Flistings') && has('Auth accepted URL'));
test('getEbayToken helper',           has('function getEbayToken('));
test('ebayStatus helper',             has('function ebayStatus('));
test('eBay status bar (page)',        has('eBay connected') && has('Connect eBay Account'));
test('DATA_DIR default /data',        has("'/data/xrt-data'"));
test('ebay-tokens.json in DATA_DIR',  has("path.join(DATA_DIR, 'ebay-tokens.json')"));
test('Inventory token from file only',has('Inventory/Sell API calls MUST use the OAuth token'));
test('No env-token API fallback',     !has('access_token: EBAY_USER_TOKEN'));
test('eBay scopes configured',        has('sell.inventory') && has('sell.fulfillment'));
test('eBay readonly scopes',          has('sell.inventory.readonly') && has('sell.account.readonly'));
test('eBay debug route',              has('/ebay-debug'));
test('Debug redacts token value',     has('tokens_file_contents_redacted') && has('access_token_length'));

section('eBay TRADING API — AddItem');
test('Inventory item/offer removed',  !has('inventory_item') && !has('/sell/inventory/v1/offer') && !has('/api/publish-ebay') && !has('/ebay-offers'));
test('createEbayListing helper',      has('function createEbayListing('));
test('Trading endpoint api.dll',      has('/ws/api.dll'));
test('AddItem call name',             has('X-EBAY-API-CALL-NAME') && has("'AddItem'"));
test('Trading API headers',           has('X-EBAY-API-DEV-NAME') && has('X-EBAY-API-CERT-NAME') && has('X-EBAY-API-COMPATIBILITY-LEVEL'));
test('Compatibility level 967',       has("'967'"));
test('Bearer auth on trading call',   has("'Authorization': 'Bearer ' + token"));
test('RequesterCredentials in XML',   has('<RequesterCredentials><eBayAuthToken>') && has('xmlEscape(token)'));
test('Token injected into request',   has('xmlBody.replace(') && has("'$1' + creds"));
test('AddItem XML builder',           has('AddItemRequest') && has('function buildAddItemXml('));
test('FixedPriceItem + GTC',          has('FixedPriceItem') && has('<ListingDuration>GTC'));
test('Dispatch time max 1',           has('<DispatchTimeMax>1'));
test('CDATA description',             has('<![CDATA['));
test('Condition ID in XML',           has('<ConditionID>'));
test('Condition desc non-empty default', has('used, tested. See photos'));
test('Location Clovis + postal 93612',has('Clovis, CA') && has('93612'));
test('Country US + Currency USD',     has('<Country>US') && has('<Currency>USD'));
test('Returns not accepted',          has('ReturnsNotAccepted'));
test('Ship to US only',               has('<ShipToLocations>US'));
test('Flat shipping from weight',     has('function estimateShipCost(') && has('listed_weight'));
test('ItemSpecifics XML',             has('<ItemSpecifics>') && has('NameValueList'));
test('ItemSpecific value 65 cap',     has('String(v).slice(0,65)'));
test('Photo upload to eBay CDN',      has('/commerce/media/v1_beta/image/create_image_from_file') && has('function uploadAllPhotos('));
test('Photo multipart form-data',     has('function ebayTradingMultipart(') && has('multipart/form-data'));
test('Photo sent as raw binary',      has('Buffer.concat([ Buffer.from(pre') && has(', imageBuffer, Buffer.from(post') && !has('Content-Transfer-Encoding: base64') && !has("imageBuffer.toString('base64')"));
test('Photo Media API success',       has('photo uploaded to CDN:') && has('imageUrl'));
test('Photo upload sends the file bytes', has('create_image_from_file') && has('fs.readFileSync(filePath)') && !has('urls.push(serverUrl)'));
test('Photo upload failure blocks publish', has('Not published.') && has('photo upload failed for SKU'));
test('PictureDetails from CDN URLs',  has('<PictureDetails>') && has('<PictureURL>'));
test('Business policies routes',      has('/ebay-policies') && has('/ebay-setup-policies') && has('/ebay-setup-all'));
test('fetchEbayPolicies helper',      has('function fetchEbayPolicies('));
test('Account policy endpoints',      has('/sell/account/v1/fulfillment_policy') && has('/sell/account/v1/payment_policy') && has('/sell/account/v1/return_policy'));
test('Policies stored to disk',       has('ebay-policies.json'));
test('SellerProfiles in XML',         has('<SellerProfiles>') && has('ShippingProfileID') && has('ReturnProfileID') && has('PaymentProfileID'));
test('Shipping policy mapping',       has('function pickShippingPolicyId(') && has('shipping_map'));
test('Merchant location helper',      has('function createMerchantLocation(') && has('/sell/inventory/v1/location/xrt-clovis'));
test('setup-all summary',             has('/ebay-setup-all') && has('summary'));
test('Business policy retry',         has('21919456') && has('seller uses business policies'));
test('Photo source URL base',         has('/api/photo/'));
test('Parse eBay XML errors',         has('function parseEbayErrors('));
// getSuggestedCategory: migrated off the retired Trading API GetSuggestedCategories (HTTP 410
// Gone in production) to the Taxonomy REST API's get_category_suggestions.
test('getSuggestedCategory uses Taxonomy REST endpoint', has('function getSuggestedCategory(query, token, callback){') && has("path: '/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=' + encodeURIComponent(query),"));
test('Taxonomy request uses correct auth headers', has("'Authorization': 'Bearer ' + token,") && has("'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',") && has("'Accept': 'application/json'"));
test('Taxonomy request hostname respects EBAY_BASE (sandbox-safe)', has("hostname: EBAY_BASE.replace('https://', ''),\n    path: '/commerce/taxonomy/v1/category_tree/0/get_category_suggestions"));
test('parses categorySuggestions[0].category as the top match', has('var suggestions = Array.isArray(body.categorySuggestions) ? body.categorySuggestions : [];') && has('var top = suggestions[0];') && has('var cat = top && top.category;'));
// changed on purpose (round 5): the shape now also carries every suggestion (candidates) so a top hit that conflicts with the item can be passed over
test('returns {category_id, category_name} shape',   has("callback(null, { category_id: cat.categoryId, category_name: cat.categoryName || '', candidates: candidates });"));
test('0 suggestions treated as a failed attempt (not a crash)', has("if(!suggestions.length){ callback(new Error('get_category_suggestions returned 0 suggestions for \"' + query + '\"')); return; }"));
test('logs the exact Taxonomy response for diagnosis', has("console.log('[CATEGORY] Taxonomy get_category_suggestions \"' + query + '\" -> HTTP ' + resp.statusCode + ': ' + (d ? d.slice(0, 500) : '(empty body)'));"));
test('Suggested category stored',      has('ebay_category_id') && has('ebay_category_name'));
test('183446 fallback path',           has('function fallbackCategory(') && has('falling back to 183446'));
test('GetCategoryFeatures leaf parse', has("parseXmlTag(scope, 'LeafCategory')") && has("parseXmlTag(scope, 'ConditionValues')") && has('callback(null, {leaf: leaf, conditions: ids, conditionEnabled: conditionEnabled});'));
// Taxonomy suggestions are already leaf-guaranteed, so trySuggestedLeaf no longer iterates/rejects
// candidates — it fetches conditions for the one suggestion and trusts it even if that lookup fails.
test('trySuggestedLeaf trusts the Taxonomy suggestion unconditionally', has('if(fErr){ console.log(\'[CATEGORY] GetCategoryFeatures failed for Taxonomy-suggested category \' + cat.category_id + \' (\' + cat.category_name + \') — using it anyway: \' + fErr.message); }'));
test('no more per-candidate leaf-rejection loop', !has('function tryNext(') && !has('trying next suggestion'));
test('No hardcoded category chain',    !has('categoryFallbacks') && !has('9394') && !has('58058') && !has('175672'));
test('Listings page shows category',   has('eBay Category:'));
test('Prompt asks for leaf category',  has('most specific eBay LEAF category') && has('177 (PC Laptops)'));
test('(round 4) the single 183446 fallback is gone; a confirmed 183446 is kept, anything else stops with a message', !has('CATEGORY ERROR for SKU') && has('record.category_confirmed') && has('no eBay category could be found for this item'));
test('(round 4) no condition fallback list (3000 then 1000)',  !has('condFallbacks = [ 3000, 1000 ]') && !has('condFallbacks['));
test('(round 4) no title cut at publish; a title over 80 stops it',          !has('truncating to 80') && has('eBay allows 80. Shorten it.'));
test('ItemID stored + itm url',       has('ebay_item_id') && has('ebay_listing_url') && has('ebay.com/itm/'));
test('List on eBay button',           has('List on eBay') && has('function listEbay('));
test('Listed link after success',     has('Listed &#10003;'));
test('No Publish button',             !has('Publish to eBay') && !has('function publishEbay'));
test('conditionIdForCategory helper', has('function conditionIdForCategory('));
test('Condition grade->ID map',       has('idMap = { A:1000, B:3000, C:3000, D:7000 }'));
test('Condition IDs are per-category',  has('function conditionIdForCategory(grade, categoryId, partsRepair, validIds)') && has('validIds && validIds.length'));
test('(round 4) a condition rejection is not retried and not turned into a category error', !has('CONDITION ERROR for SKU') && !has('/category|not a leaf') && has('NOT retried with a different value'));
test('(round 4) the category recheck that restarted the condition ladder is gone',  !has('function recheckCategory(') && !has('restart the condition ladder'));
test('eBay debug full fields',        has('env_user_token_present') && has('ebay_auth_scopes') && has('authorization_header_format'));

section('eBay AddItem PRODUCTION HARDENING');
test('CDATA-safe helper',             has('function cdataSafe(') && has(']]]]><![CDATA[>'));
test('Description uses cdataSafe',     has('cdataSafe(descHtml)') && has('stripExternalLinks(listing.description_html'));
test('(round 4) buildAddItemXml sends the title as saved',         !has(".slice(0, 80); // truncate title to 80") && has('The title goes out exactly as saved'));
test('Duplicate SKU -> Revise',       has('ReviseFixedPriceItem') && has('reviseItemId') && has('switching to ReviseFixedPriceItem'));
test('Revise XML root + ItemID',      has('ReviseFixedPriceItemRequest') && has("'<ItemID>' + xmlEscape(opts.reviseItemId)"));
test('0-photo blocks publish',        has('No photos on disk') && has('Not published.'));
test('Photos filtered by existence',  has('stems.filter(function(s){ return fs.existsSync('));
test('Token refresh + retry',         has('refreshEbayToken(function(rErr, nt){ if(!rErr && nt) token = nt; attempt(); })'));
test('(round 4) no category fallback to 183446 on a not-a-leaf error: eBay\'s reason is returned', !has('CATEGORY ERROR for SKU') && !has('recheckCategory(183446') && has('No more falling back to 183446'));
test('GetCategoryFeatures helper',     has('function getCategoryFeatures(') && has('GetCategoryFeatures') && has('ConditionValues'));
test('Valid conditions stored',        has('ebay_valid_conditions') && has('function pickValidCondition('));
test('Condition constrained to valid', has('function resolvePublishCondition(') && has('pickValidCondition'));
test('GetCategorySpecifics helper',    has('function getCategorySpecifics(') && has('GetCategorySpecifics') && has('NameRecommendation'));
test('Required specifics added',       has('ebay_required_specifics') && has("'Not Specified'"));
test('Required by MinValues',          has("parseInt(parseXmlTag(rc, 'MinValues')"));
test('No PaymentMethods (managed pay)',!has('<PaymentMethods>') && !has('PayPal'));
test('Title format instruction',       has('[Brand] [Model] [Type] [Key Feature] [Condition]') && has('front-load'));
test('Listings page category+specifics', has('eBay Category') && has('Category &amp; Item Specifics') && has('(required)'));
test('(round 4) no condition retry at publish',      !has('condition invalid — retrying with condition ID'));
test('(round 4) no title-cut retry',          !has('title too long — truncating to 80 and retrying'));

section('LISTING GENERATION QUEUE');
test('Queue array exists',            has('var listingQueue'));
test('enqueueListing function',       has('function enqueueListing('));
test('processQueue function',         has('function processQueue('));
test('One-at-a-time processing flag', has('queueProcessing'));
test('8 second gap between calls',    has('QUEUE_GAP_MS = 8000'));
test('429 pause 60 seconds',          has('QUEUE_RATELIMIT_PAUSE_MS = 60000'));
test('Rate limit detection',          has('QUEUE_RATELIMIT_PAUSE_MS') && has('rateLimited'));
test('Max 3 retries per item',        has('QUEUE_MAX_RETRIES = 3'));
test('Failed items tracked',          has('failedItems'));
test('Queue status route',            has('/api/queue-status') && has('last_completed_sku'));
test('Queue status fields',           has('pending:') && has('processing:'));
test('Retry listing route',           has('/api/retry-listing'));
test('Listings page queue banner',    has('queueBanner') && has('generating...'));
test('Queue auto-refresh 10s',        has('setInterval(loadQueue,10000)'));
test('Failed items + retry button',   has('failedItems') && has('function retryListing('));

section('eBay AddItem 10-SCENARIO BUILDER (functional)');
(function(){
  function extractFn(name){
    var s = content.indexOf('function ' + name + '(');
    if(s < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s, e);
  }
  try {
    var code = '';
    ['xmlEscape','cdataSafe','splitToLimit','trimAspects','conditionIdForCategory','estimateShipCost','sanitizeSpecificValue','stripExternalLinks','buildItemSpecificsXml','formatBoxTriple','parseBoxSpec','shippingPolicyIdForOz','shippingPolicyName','effectivePackage','dropPlaceholderSpecifics','buildAddItemXml'].forEach(function(n){ code += extractFn(n) + '\n'; });
    // strict-mode eval keeps declarations local — capture the entry point (it closes over the rest)
    var fns = {};
    eval(code + '\nfns.buildAddItemXml = buildAddItemXml;');
    var buildAddItemXml = fns.buildAddItemXml;
    var pol = {fulfillment_id:'F1', payment_id:'P1', return_id:'R1', shipping_map:{}};
    function rec(sku, grade, cat, o){ o = o || {}; return {sku:sku, meta:{grade:grade, quantity:o.qty||1}, listing:{title:o.title||('Item '+sku), description_html:'<p>x & y ]]> z</p>', suggested_price:o.price||45, category_id:cat, shipping_policy:'GA 6lbs or less', custom_sku:sku+'-A1', listed_weight:32, listed_weight_unit:'oz', parts_repair:o.parts||false, item_specifics:o.spec||{Brand:'Acme', Features:'A, B, C'}}}; }
    var scen = [
      ['Scenario 1 — B/Pass VoIP 80258',        rec('t1','B',80258),                  ['p1']],
      ['Scenario 2 — D/Fail Parts Switch 182091',rec('t2','D',182091,{parts:true}),   ['p1']],
      ['Scenario 3 — A New Sealed Laptop 177',   rec('t3','A',177),                   ['p1']],
      ['Scenario 4 — C/Pass Audio 14969',        rec('t4','C',14969),                 ['p1']],
      ['Scenario 5 — B qty5 VoIP lot 80258',     rec('t5','B',80258,{qty:5}),         ['p1']],
      ['Scenario 6 — D/Fail Vintage 162989',     rec('t6','D',162989),                ['p1']],
      ['Scenario 7 — B Monitor NO PHOTOS 80053', rec('t7','B',80053),                 []],
      ['Scenario 8 — A Tablet title>80 171485',  rec('t8','A',171485,{title:'Z'.repeat(120)}), ['p1']],
      ['Scenario 9 — C Printer spec>65 1245',    rec('t9','C',1245,{spec:{Brand:'Acme',Type:'Y'.repeat(90),Features:'a, b, c, d'}}), ['p1']],
      ['Scenario 10 — B General cat 293',        rec('t10','B',293),                  ['p1']]
    ];
    scen.forEach(function(sc){
      var r = sc[1], pics = sc[2];
      var xml = buildAddItemXml(r, {pictureUrls:pics, policies:pol, categoryId:r.listing.category_id});
      var t = (xml.match(/<Title>([\s\S]*?)<\/Title>/) || [])[1] || '';
      var cid = (xml.match(/<ConditionID>(\d+)<\/ConditionID>/) || [])[1];
      var want = r.listing.parts_repair ? '7000' : ({A:'1000',B:'3000',C:'3000',D:'7000'}[r.meta.grade]);
      var wantReturn = (want === '7000' || r.meta.grade === 'D') ? '272360861015' : '272360797015';
      var vals = (xml.match(/<Value>([\s\S]*?)<\/Value>/g) || []).map(function(v){ return v.replace(/<\/?Value>/g,''); });
      var good = /<AddItemRequest[\s\S]*<\/AddItemRequest>$/.test(xml)
        && (r.listing.title.length > 80 ? t === r.listing.title : t.length <= 80)
        && cid === want
        && xml.indexOf('<ReturnProfileID>' + wantReturn + '</ReturnProfileID>') >= 0
        && xml.indexOf('<CategoryID>' + r.listing.category_id) >= 0
        && (pics.length ? xml.indexOf('<PictureDetails>') >= 0 : xml.indexOf('<PictureDetails>') < 0)
        && vals.every(function(v){ return v.length <= 65; })
        && xml.indexOf('<![CDATA[') >= 0
        && xml.indexOf('<SellerProfiles>') >= 0
        && xml.indexOf('<Quantity>' + r.meta.quantity + '</Quantity>') >= 0;
      test(sc[0], good);
    });
  } catch(e){
    test('AddItem 10-scenario builder eval', false);
    console.log('    ERROR:', e.message);
  }
})();

section('RETURN POLICY FOLLOWS CONDITION 7000');
(function(){
  var policy = require('./xrt-condition');
  test('named return profile ids', policy.RETURN_PROFILE_NO_RETURNS === '272360861015' && policy.RETURN_PROFILE_30_DAY === '272360797015');
  test('7000 with grade B means no returns', policy.returnProfileIdFor(7000, 'B') === policy.RETURN_PROFILE_NO_RETURNS && policy.returnPolicyLabel(7000, 'B') === 'No returns (As Is)');
  test('grade D means no returns even when the condition is Used', policy.returnProfileIdFor(3000, 'D') === policy.RETURN_PROFILE_NO_RETURNS && policy.returnPolicyLabel(5000, 'D') === 'No returns (As Is)');
  test('Used and New mean 30-day returns', policy.returnProfileIdFor(3000, 'B') === policy.RETURN_PROFILE_30_DAY && policy.returnProfileIdFor(1000, 'A') === policy.RETURN_PROFILE_30_DAY && policy.returnPolicyLabel(1000, 'A') === 'Free 30 day returns' && policy.returnPolicyLabel(3000, 'C') === 'Free 30 day returns');
  function extractFn(name){
    var s = content.indexOf('function ' + name + '(');
    if(s < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s, e);
  }
  try {
    var code = '';
    ['xmlEscape','cdataSafe','splitToLimit','trimAspects','conditionIdForCategory','estimateShipCost','sanitizeSpecificValue','stripExternalLinks','buildItemSpecificsXml','formatBoxTriple','parseBoxSpec','shippingPolicyIdForOz','shippingPolicyName','effectivePackage','dropPlaceholderSpecifics','buildAddItemXml'].forEach(function(n){ code += extractFn(n) + '\n'; });
    var fns = {};
    eval(code + '\nfns.buildAddItemXml = buildAddItemXml;');
    var buildAddItemXml = fns.buildAddItemXml;
    var pol = {fulfillment_id:'F1', payment_id:'P1', return_id:'R1', shipping_map:{}};
    function item(grade, cond, opts){
      opts = opts || {};
      return {
        sku: 'ret-' + grade + '-' + (cond || 'map'),
        grade: grade,
        meta: { grade: grade },
        listing: {
          title: 'Return policy item',
          description_html: '<p>See photos.</p>',
          suggested_price: 40,
          category_id: 177,
          condition_id: opts.stored,
          custom_sku: 'ret',
          listed_weight: 16,
          listed_weight_unit: 'oz',
          parts_repair: !!opts.parts,
          item_specifics: { Brand: 'Acme' }
        }
      };
    }
    function profileOf(xml){ return (xml.match(/<ReturnProfileID>(\d+)<\/ReturnProfileID>/) || [])[1] || ''; }
    function condOf(xml){ return (xml.match(/<ConditionID>(\d+)<\/ConditionID>/) || [])[1] || ''; }
    var quiet = console.log; console.log = function(){};
    var partsB = buildAddItemXml(item('B', 7000, { stored: 7000 }), { policies: pol, categoryId: 177 });
    var gradeD = buildAddItemXml(item('D', 3000), { policies: pol, categoryId: 177, conditionId: 3000 });
    var used = buildAddItemXml(item('B', 3000), { policies: pol, categoryId: 177, conditionId: 3000 });
    var fresh = buildAddItemXml(item('A', 1000), { policies: pol, categoryId: 177, conditionId: 1000 });
    var override = buildAddItemXml(item('B', 3000, { stored: 3000 }), { policies: pol, categoryId: 177, conditionId: 7000 });
    var legacyParts = buildAddItemXml(item('B', 7000, { stored: 7000 }), { categoryId: 177 });
    var legacyUsed = buildAddItemXml(item('B', 3000), { categoryId: 177, conditionId: 3000 });
    console.log = quiet;
    test('AddItem XML: 7000 with grade B uses the no-returns profile', condOf(partsB) === '7000' && profileOf(partsB) === policy.RETURN_PROFILE_NO_RETURNS);
    test('AddItem XML: grade D uses the no-returns profile', condOf(gradeD) === '3000' && profileOf(gradeD) === policy.RETURN_PROFILE_NO_RETURNS);
    test('AddItem XML: Used and New use the 30-day profile', condOf(used) === '3000' && profileOf(used) === policy.RETURN_PROFILE_30_DAY && condOf(fresh) === '1000' && profileOf(fresh) === policy.RETURN_PROFILE_30_DAY);
    test('an override to 7000 follows the no-returns profile', condOf(override) === '7000' && profileOf(override) === policy.RETURN_PROFILE_NO_RETURNS && item('B', 3000, { stored: 3000 }).listing.condition_id === 3000);
    test('legacy ReturnPolicy is ReturnsNotAccepted for 7000 and for other conditions', legacyParts.indexOf('<ReturnProfileID>') < 0 && legacyUsed.indexOf('<ReturnProfileID>') < 0 && legacyParts.indexOf('<ReturnsAcceptedOption>ReturnsNotAccepted</ReturnsAcceptedOption>') > 0 && legacyUsed.indexOf('<ReturnsAcceptedOption>ReturnsNotAccepted</ReturnsAcceptedOption>') > 0);
    test('the listing card shows the return policy next to the condition', (function(){
      var box = extractFn('conditionSubmitHtml');
      var condAt = box.indexOf('eBay condition:');
      var retAt = box.indexOf('id="returns_');
      return condAt > 0 && retAt > condAt && box.indexOf('returnPolicyLabel(id, grade)') > 0
        && box.indexOf('overflow-wrap:anywhere') > 0
        && has('returnProfileIdFor(condId, gradeVal)')
        && has('condition_returns');
    })());
    var pubBox = {};
    eval('var conditionPolicy = require("./xrt-condition");\n' + extractFn('resolvePublishCondition') + '\npubBox.pub = resolvePublishCondition;');
    var overriddenRec = { meta: { grade: 'B', grade_explicit: true }, listing: { title: 'Widget', condition_id: 3000 }, condition_override: { id: 7000 } };
    var overriddenPick = pubBox.pub(overriddenRec, ['1000', '1500', '3000']);
    test('resolvePublishCondition submits an override of 7000', overriddenPick.id === 7000 && overriddenPick.via === 'override');
  } catch(e){
    test('return policy AddItem eval', false);
    console.log('    ERROR:', e.message);
  }
  test('List, Schedule, revise, and the refresh poster share buildAddItemXml', exFn('createEbayListing').indexOf('buildAddItemXml(record, opts)') > 0 && exFn('postRefreshItem').indexOf('buildAddItemXml(record, opts)') > 0 && exFn('createEbayListing').indexOf('reviseItemId') > 0 && has('function scheduleEbay('));
})();

section('findCompletedItems CATEGORY PIPELINE (functional)');
(function(){
  function extractFn(name){
    var s = content.indexOf('function ' + name + '(');
    if(s < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s, e);
  }
  // ── findCompletedItemsCategory with a synchronous mocked Finding API ──
  var realHttps = require('https');
  var https = realHttps; // the extracted function references the bare name `https`
  var origRequest = realHttps.request;
  try {
    var EE = require('events').EventEmitter;
    var fixtureFn = null;
    realHttps.request = function(options, cb){
      var pth = options.path || '';
      var m = pth.match(/[?&]q=([^&]*)/); // Browse API uses ?q=<keywords>
      var kw = m ? decodeURIComponent(m[1]) : '';
      var bodyStr = fixtureFn ? fixtureFn(kw) : '{}';
      var res = new EE(); res.statusCode = 200;
      var req = { on: function(){ return req; }, write: function(){ return true; }, end: function(){ cb(res); res.emit('data', Buffer.from(bodyStr)); res.emit('end'); } };
      return req;
    };
    var fns = {};
    // The extracted function references getEbayToken, EBAY_BASE, https — stub the first two
    eval('function getEbayToken(cb){ cb(null, "tok"); }\nvar EBAY_BASE = "https://api.ebay.com";\n' + extractFn('findCompletedItemsCategory') + '\nfns.f = findCompletedItemsCategory;');
    function item(id, name){ return { categories:[{categoryId:id, categoryName:name}] }; } // Browse item_summary shape
    function resp(items){ return JSON.stringify({ itemSummaries: items }); }

    fixtureFn = function(){ return resp([item('182091','Enterprise Network Switches'), item('182091','Enterprise Network Switches')]); };
    var r1 = null; fns.f('Cisco SG300-28 Network Switch', 'APP', function(e, r){ r1 = r; });
    test('Browse valid -> category shape', !!(r1 && r1.category_id === '182091' && r1.category_name && r1.search_level === 1 && r1.price_reliable === false && r1.source === 'ebay_browse'));

    fixtureFn = function(kw){ return /SG300-28/.test(kw) ? resp([]) : resp([item('182091','Enterprise Network Switches'), item('182091','Enterprise Network Switches')]); };
    var r2 = null; fns.f('Cisco SG300-28 Network Switch', 'APP', function(e, r){ r2 = r; });
    test('Browse L1 fail -> L2 success', !!(r2 && r2.search_level === 2 && r2.price_reliable === false && r2.source === 'ebay_browse'));

    fixtureFn = function(){ return resp([]); };
    var got3 = false, r3 = 'x'; fns.f('Cisco SG300-28 Network Switch', 'APP', function(e, r){ got3 = true; r3 = r; });
    test('Browse all fail -> null', got3 && r3 === null);
  } catch(e){ test('findCompletedItems functional eval', false); console.log('    ERROR:', e.message); }
  realHttps.request = origRequest; // restore

  // ── validateLeafCategory with stubbed getEbayToken + getCategoryFeatures ──
  try {
    var leaf = { val: true };
    var fns2 = {};
    eval('function getEbayToken(cb){ cb(null, "tok"); }\nfunction getCategoryFeatures(id, t, cb){ cb(null, { leaf: leaf.val }); }\n' + extractFn('validateLeafCategory') + '\nfns2.v = validateLeafCategory;');
    leaf.val = true;  var v1 = null; fns2.v(177,   function(e, v){ v1 = v; });
    test('validateLeafCategory true for leaf',  v1 === true);
    leaf.val = false; var v2 = null; fns2.v(58058, function(e, v){ v2 = v; });
    test('validateLeafCategory false for parent', v2 === false);
  } catch(e){ test('validateLeafCategory functional eval', false); console.log('    ERROR:', e.message); }
})();

section('Confirmed category WIRING');
test('identify calls findCompletedItems', has('findCompletedItemsCategory(data.item_name, EBAY_APP_ID'));
test('identify sets new fields',          has('data.ebay_category_id = result.category_id') && has('data.category_source') && has('data.category_confirmed') && has('data.category_needs_review') && has('data.pricing_source'));
test('Level 1 price overrides estimate',  has('data.estimated_low = result.price_low') && has("data.pricing_source = 'ebay_completed'"));
test('Listing uses confirmed category',   has('var confirmedCategoryId = null') && has('using confirmed category') && has('listing.category_id = confirmedCategoryId;'));
test('Listing prompt has confirmed cat',  has('Confirmed eBay category from completed sold listings'));
test('send-to-ebay category priority',    has('var rawKnownCat = record.ebay_category_id'));
test('send-to-ebay leaf-validates known', has('validateLeafCategory(knownCat'));
test('Route returns needs_category_review', has('info.blocked') && has('needs_category_review:true'));

// ── LEAF CATEGORY PRE-FLIGHT (Error [87] prevention) ──
// A known category that fails leaf validation now auto-resolves via GetSuggestedCategories
// instead of blocking the listing (previous behavior encoded in "Non-leaf structured error",
// removed above — replaced by the tests in this section).
section('LEAF CATEGORY PRE-FLIGHT (auto-resolve, never block)');
test('resolveLeafCategoryFromTitle exists', has('function resolveLeafCategoryFromTitle(item, token, callback){'));
test('isUsableCategoryId helper exists',    has('function isUsableCategoryId(v){'));
test('isUsableCategoryId rejects (set)',    has('/^\\(?\\s*set\\s*\\)?$/i.test(s)'));
test('missing/0/"(set)" auto-resolves',     has('var knownCat = isUsableCategoryId(rawKnownCat) ? rawKnownCat : null;'));
test('non-leaf known category auto-resolves not blocked', has("autoResolveCategory('known category ' + knownCat + ' is not a leaf');") && !has('needs_category_review: true'));
test('no known category auto-resolves',    has("autoResolveCategory('no known category');"));
test('auto-resolve falls back to 183446 if none found', has('function autoResolveCategory(reason){') && has("fallbackCategory(reason + (rErr ? (': ' + rErr.message) : ': no leaf found'));"));
test('createEbayListing pre-flight reuses shared resolver', has('resolveLeafCategoryFromTitle(catItem, token, function(rErr, cat){'));

// ── CLEAN CATEGORY QUERY (root-cause fix: raw 80-char title -> 183446 fallback) ──
section('CLEAN CATEGORY QUERY (progressive Clean Core / Sanitized Title / Brand+Type)');
test('sanitizeTitleForCategoryQuery exists',  has('function sanitizeTitleForCategoryQuery(title){'));
test('strips w/ and with noise',              has("'w/', 'with', 'bundle', 'tested', 'working', 'for parts', 'as is', 'as-is',"));
test('strips grade a/b/c/d noise',            has("'grade a', 'grade b', 'grade c', 'grade d'"));
test('strips long serial/part tokens > 8 chars', has('return !(clean.length > 8 && /[0-9]/.test(clean) && /[a-z]/i.test(clean));'));
test('trySuggestedLeaf does the actual Taxonomy call', has('function trySuggestedLeaf(query, token, callback, item){') && has("getSuggestedCategory(query, token, function(scErr, cat){"));   // changed on purpose (round 5): the item is passed in so the best-fit suggestion is chosen
test('trySuggestedLeaf fetches conditions for the resolved category', has("getCategoryFeatures(cat.category_id, token, function(fErr, feat){"));
test('Attempt 1 is Clean Core (brand+model+type)', has("addQuery([brand, model, productType].filter(Boolean).join(' '));   // Attempt 1: Clean Core"));
test('Attempt 2 is Sanitized Title',          has('addQuery(sanitizeTitleForCategoryQuery(item.title));                // Attempt 2: Sanitized Title'));
test('Attempt 3 is Brand + Type',             has("addQuery([brand, productType].filter(Boolean).join(' '));           // Attempt 3: Brand + Type"));
test('never sends raw title as the first query', (function(){
  var s = content.indexOf('function resolveLeafCategoryFromTitle(item, token, callback){');
  var e = content.indexOf('function isUsableCategoryId(v){', s);
  var body = content.slice(s, e);
  var i1 = body.indexOf('Attempt 1'); var i2 = body.indexOf('item.title');
  return s >= 0 && e > s && i1 >= 0 && i2 >= 0 && i1 < i2; // Clean Core (no title) is built before item.title is ever touched
})());
test('bare string still accepted (back-compat)', has("if(typeof item === 'string') item = { title: item };"));
test('voice worker builds clean item from item_specifics', has("model: (record.listing.item_specifics && record.listing.item_specifics.Model) || '',"));
test('createEbayListing pre-flight builds clean item too', has("model: (listing.item_specifics && listing.item_specifics.Model) || '',"));

// ── RE-RESOLVE ON CLICK / GENERIC 183446 (SKU 2644/2645 style stuck cards) ──
section('RE-RESOLVE FOR EXISTING CARDS (click category, or List on eBay)');
test('183446 always attempts a better leaf before trusting it', has("if(knownCat && String(knownCat) === '183446'){") && has("autoResolveCategory('category is the generic 183446 fallback — attempting a more specific leaf');"));
test('PATCH auto_resolve_category endpoint exists', has('if(parsed.auto_resolve_category === true){'));
test('re-resolve endpoint uses the shared clean resolver', has('resolveLeafCategoryFromTitle(rItem, rtTok, function(rErr, cat){'));
test('re-resolve endpoint updates category_id + primary_category_id + category_name', has('pRec.listing.category_id = cat.id; pRec.listing.primary_category_id = cat.id;') && has('pRec.meta.category_name = cat.name;'));
test('click on "(set)" or 183446 auto-resolves instead of manual entry', has('if(!cur||cur==="0"||cur==="183446"){span.dataset.editing="1";') && has('body:JSON.stringify({auto_resolve_category:true})'));
test('click on a real category still allows manual override', has('span.dataset.editing="1";var inp=document.createElement("input");inp.type="text";inp.inputMode="numeric";inp.value=cur;'));

section('HUMAN GROUND TRUTH — presence');
test('human_facts captured on record',      has('human_facts: buildHumanFacts(meta, visionData)'));
test('buildHumanFacts single source',       has('function buildHumanFacts('));
test('shared human-facts prompt block',     has('function humanFactsPromptBlock('));
test('spec allowlist helper',               has('function isAllowlistedSpecField('));
test('protected-fact helper',               has('function isProtectedFactField('));
test('human-note conflict helper',          has('function claimStatedByHuman('));
test('description-rewrite blocker',         has('function isDescriptionRewrite('));
test('surgical patch enforcer',             has('function applySurgicalCorrections('));
test('deterministic quantity guard',        has('function enforceQuantityGuard('));
test('guard revert log line',               has('[GUARD] SKU'));
test('verifier takes humanFacts',           has('function verifySpecs(sku, listing, pipeline, humanFacts, callback)'));
test('verifier surgical contract',          has('NEVER return a rewritten description'));
test('web search stays openrouter:web_search', has("'openrouter:web_search'"));
test('scale is_scale_photo OCR field',      has('is_scale_photo'));
test('resolveScalePhoto helper',            has('function resolveScalePhoto('));
test('no_scale_detected flag',              has('no_scale_detected'));
test('scale manual toggle route',           has('/scale-toggle') && has('function toggleScalePhoto('));
test('no-scale warning on page',            has('No scale photo detected'));
test('discrete lot qty field (processor)',  has('identLotQty'));

section('HUMAN GROUND TRUTH — enforcement (functional)');
(function(){
  function extractFn(name){
    var s = content.indexOf('function ' + name + '(');
    if(s < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s, e);
  }
  function withLogs(fn){ var logs = []; var o = console.log; console.log = function(){ logs.push(Array.prototype.slice.call(arguments).join(' ')); }; try { fn(); } finally { console.log = o; } return logs; }
  try {
    var code = '';
    code += (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n';
    ['expandListingNumberWords','listingCountFollowsMeasure','firstExplicitAvailableQty','parseListingCounts','_normText','splitNoteClauses','isNegationClause','isAllowlistedSpecField','isProtectedFactField','claimStatedByHuman','isDescriptionRewrite','applySurgicalCorrections','enforceQuantityGuard','ensureUnitPriceDescription','resolveScalePhoto','buildHumanFacts'].forEach(function(n){ code += extractFn(n) + '\n'; });
    var fns = {};
    eval(code + '\nfns.apply=applySurgicalCorrections;fns.guard=enforceQuantityGuard;fns.scale=resolveScalePhoto;fns.hf=buildHumanFacts;');

    // single source: brand/model/qty/notes all land on ONE object
    var hf = fns.hf({ quantity:5, notes:'no power cord included', test_notes:'powers on', identified_item:{ brand:'Cisco', model:'SG300-28' } }, {});
    test('buildHumanFacts captures qty+notes+identity', hf.lot_quantity === 5 && /no power cord/.test(hf.additional_notes) && hf.brand === 'Cisco');

    // GUARD — wrong quantity reverted in field + title + item specifics, with a proof log line
    var lst1 = { title:'Lot of 1 Cisco SG300-28 Switch', lot_quantity:1, item_specifics:{ 'Number of Items':'1' } };
    var glogs = withLogs(function(){ fns.guard('9001', lst1, { lot_quantity:5 }); });
    test('GUARD reverts qty in field+title+specifics', lst1.lot_quantity === 5 && /Lot of 5/.test(lst1.title) && lst1.item_specifics['Number of Items'] === '5');
    test('GUARD emits [GUARD] revert log', glogs.some(function(l){ return /\[GUARD\] SKU 9001 reverted quantity 1 /.test(l); }));
    console.log('    ↳ GUARD logs: ' + glogs.filter(function(l){ return /\[GUARD\]/.test(l); }).join('  |  '));

    // ALLOWLIST — a full description rewrite is rejected in code (not applied), with proof log
    var lst2 = { title:'Printer', description_html:'<p>orig</p>', item_specifics:{} };
    var rlogs = withLogs(function(){ fns.apply('9002', lst2, [{ field:'description_html', old:'<p>orig</p>', new:'<p>a brand new description that also claims a power cord is included plus lots of extra prose text</p>' }], {}, 'SPEC'); });
    test('ALLOWLIST rejects full description rewrite (no mutation)', lst2.description_html === '<p>orig</p>' && rlogs.some(function(l){ return /REJECTED.*description/i.test(l); }));
    console.log('    ↳ REJECT logs: ' + rlogs.filter(function(l){ return /REJECTED/.test(l); }).join('  |  '));

    // PROTECTED — quantity + includes patches refused, listing untouched
    var lst3 = { title:'Lot of 5 Widgets', item_specifics:{ 'Lot Quantity':'5', 'Includes':'unit only' } };
    var plogs = withLogs(function(){ fns.apply('9003', lst3, [{ field:'Lot Quantity', old:'5', new:'3' }, { field:'Includes', old:'unit only', new:'unit + power cord' }], {}, 'CHECKER'); });
    test('PROTECTED fields (quantity, includes) not patched', lst3.item_specifics['Lot Quantity'] === '5' && lst3.item_specifics['Includes'] === 'unit only');
    test('PROTECTED patches both logged as rejected', plogs.filter(function(l){ return /REJECTED/.test(l); }).length === 2);
    console.log('    ↳ PROTECTED logs: ' + plogs.filter(function(l){ return /REJECTED/.test(l); }).join('  |  '));

    // HUMAN NOTE — "no power cord included" note blocks a contradicting cord claim (conflict path)
    var lst4 = { title:'Widget', description_html:'no power cord included', item_specifics:{} };
    var hlogs = withLogs(function(){ fns.apply('9004', lst4, [{ field:'Connectivity', old:'no power cord included', new:'includes power cord' }], { additional_notes:'no power cord included' }, 'CHECKER'); });
    test('Human-stated note blocks contradicting patch', /no power cord included/.test(lst4.description_html) && hlogs.some(function(l){ return /REJECTED.*human-stated/i.test(l); }));

    // NOTE-DERIVED protection (rule 38): a NON-electronics note protects its OWN claim with no
    // vocabulary — the words come from the note, not from a hardcoded list. "roller"/"worn" appear
    // nowhere in server.js yet a patch touching that claim is still rejected.
    var lstR = { title:'Zebra ZM400 label printer', description_html:'<p>Thermal transfer printer.</p>', item_specifics:{ 'Print Technology':'thermal' } };
    var rlogsR = withLogs(function(){ fns.apply('9007', lstR, [{ field:'Print Technology', old:'roller worn', new:'roller replaced' }], { additional_notes:'roller worn, needs replacement' }, 'CHECKER'); });
    test('Note-derived protection blocks a non-electronics note (roller worn)', rlogsR.some(function(l){ return /REJECTED.*human-stated/i.test(l); }) && lstR.item_specifics['Print Technology'] === 'thermal');
    console.log('    ↳ ROLLER-note reject: ' + rlogsR.filter(function(l){ return /REJECTED/.test(l); }).join('  |  ') + '  [\"roller\" in server.js? ' + (content.indexOf('roller') >= 0) + ']');

    // ALLOWLISTED spec DOES get corrected surgically (positive control)
    var lst5 = { title:'Laptop 4GB RAM', item_specifics:{ 'RAM':'4GB' } };
    fns.apply('9005', lst5, [{ field:'RAM', old:'4GB', new:'8GB' }], {}, 'SPEC');
    test('Allowlisted spec (RAM) corrected surgically', lst5.item_specifics['RAM'] === '8GB' && /8GB/.test(lst5.title));

    // SCALE — is_scale_photo false keeps the photo; default/undefined keeps rule 21 behavior
    var sT = fns.scale(6, true), sF = fns.scale(6, false), sU = fns.scale(6, undefined);
    test('scale detected -> last photo excluded', sT.weightPhotoIndex === 6 && sT.no_scale_detected === false);
    test('is_scale_photo=false -> photo KEPT + flagged', sF.weightPhotoIndex === null && sF.no_scale_detected === true);
    test('is_scale_photo undefined -> rule 21 default', sU.weightPhotoIndex === 6 && sU.no_scale_detected === false);

    // GRACEFUL — malformed input never throws, listing survives (both layers never block)
    var lst6 = { title:'X', item_specifics:{} }, survived = true;
    try { fns.apply('9006', lst6, null, {}, 'SPEC'); fns.apply('9006', lst6, [null, {}, { field:'RAM' }], {}, 'SPEC'); fns.guard('9006', lst6, {}); } catch(e){ survived = false; }
    test('Enforcement never throws on malformed input', survived && lst6.title === 'X');
  } catch(e){ test('human-facts enforcement functional eval', false); console.log('    ERROR:', e.message); }
})();

section('OMISSION DEFENSE — presence');
test('omission guard (restore missing notes)', has('function enforceNoteOmissionGuard('));
test('note-text conflict detector',            has('function detectNoteTextConflicts('));
test('negated-object extractor',               has('function extractNegatedObjects('));
test('negation clause detector',               has('function isNegationClause('));
test('shared deterministic guard entry',       has('function applyHumanFactGuards('));
test('claimStatedByHuman is note-derived (no vocab)', !has('keyPhrases') && !has('roller worn'));
test('positive omission flagged not appended', has('flagged omitted positive note'));
test('omission restore log line',              has('restored omitted human note'));
test('guards run in pipeline',                 has('applyHumanFactGuards(sku, record.listing, hf, null)'));
test('lot qty field empty default (dirty/null)', has("placeholder='1'") && !has("step='1' value='1'"));

section('OMISSION DEFENSE — presence check (functional)');
(function(){
  function extractFn(name){
    var s = content.indexOf('function ' + name + '(');
    if(s < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s, e);
  }
  function withLogs(fn){ var logs = []; var o = console.log; console.log = function(){ logs.push(Array.prototype.slice.call(arguments).join(' ')); }; try { fn(); } finally { console.log = o; } return logs; }
  try {
    var code = '';
    ['isAllowlistedSpecField','isProtectedFactField','claimStatedByHuman','isDescriptionRewrite','applySurgicalCorrections','enforceQuantityGuard','ensureUnitPriceDescription','_normText','splitNoteClauses','isNegationClause','clauseRepresented','collectNoteClauses','enforceNoteOmissionGuard','extractNegatedObjects','detectNoteTextConflicts','applyHumanFactGuards'].forEach(function(n){ code += extractFn(n) + '\n'; });
    var fns = {};
    eval(code + '\nfns.apply=applySurgicalCorrections;fns.omit=enforceNoteOmissionGuard;fns.textConf=detectNoteTextConflicts;fns.guards=applyHumanFactGuards;fns.guard=enforceQuantityGuard;fns.collect=collectNoteClauses;');
    var HF = { testing_notes:'', additional_notes:'no power cord included' };

    // (i) a layer patch that DELETES the human note is rejected (all three shapes)
    var d1 = { title:'X', description_html:'Unit powers on. No power cord included.', item_specifics:{} };
    var r1a = withLogs(function(){ fns.apply('i1', d1, [{ field:'description_html', old:'No power cord included.', new:'Unit powers on.' }], HF, 'CHECKER'); });
    var r1b = withLogs(function(){ fns.apply('i1', d1, [{ field:'Notes', old:'No power cord included.', new:'' }], HF, 'CHECKER'); });
    var r1c = withLogs(function(){ fns.apply('i1', d1, [{ field:'Connectivity', old:'no power cord included', new:'includes power cord' }], HF, 'CHECKER'); });
    test('(i) deletion via description-rewrite rejected', /No power cord included\./.test(d1.description_html) && r1a.some(function(l){ return /REJECTED/.test(l); }));
    test('(i) deletion via empty value rejected', r1b.some(function(l){ return /REJECTED.*empty/.test(l); }));
    test('(i) note inversion via allowlisted field rejected', r1c.some(function(l){ return /REJECTED.*human-stated/.test(l); }) && /No power cord included\./.test(d1.description_html));
    console.log('    ↳ DELETION-attempt logs: ' + [].concat(r1a, r1b, r1c).filter(function(l){ return /REJECTED/.test(l); }).join('  |  '));

    // (ii) if a stripped note somehow lands, the omission guard restores it + logs
    var d2 = { description_html:'<p>Cisco switch, powers on and boots.</p>', item_specifics:{} };
    var r2 = withLogs(function(){ fns.omit('i2', d2, HF); });
    test('(ii) omission guard restores stripped note', /no power cord included/i.test(d2.description_html));
    test('(ii) omission guard logs the restore', r2.some(function(l){ return /\[GUARD\] SKU i2 restored omitted human note: "no power cord included"/.test(l); }));
    console.log('    ↳ OMISSION log: ' + r2.filter(function(l){ return /restored omitted/.test(l); }).join('  |  '));
    var d2b = { description_html:'<p>Powers on. No power cord included.</p>', item_specifics:{} };
    var r2b = withLogs(function(){ fns.omit('i2b', d2b, HF); });
    test('(ii) already-present negation not re-restored', r2b.filter(function(l){ return /restored/.test(l); }).length === 0);

    // (2 split) POSITIVE omission -> FLAGGED (conflict), NOT appended (kills the noise)
    var d7 = { description_html:'<p>Cisco switch, clean cosmetics.</p>', item_specifics:{} };
    var om7, r7 = withLogs(function(){ om7 = fns.omit('i7', d7, { testing_notes:'powers on and passes self test', additional_notes:'' }); });
    test('(2) positive omission flagged, not appended', om7.conflicts.length >= 1 && om7.restored.length === 0 && !/Seller notes/.test(d7.description_html) && r7.some(function(l){ return /flagged omitted positive note/.test(l); }));
    console.log('    ↳ POSITIVE-FLAG: ' + (om7.conflicts[0] ? om7.conflicts[0].note : '(none)'));
    // (2 split) NEGATION still hard-restored + appended, in the same guard
    var d8 = { description_html:'<p>Powers fine.</p>', item_specifics:{} };
    var om8 = fns.omit('i8', d8, { testing_notes:'', additional_notes:'no rack ears included' });
    test('(2) negation still hard-restored (appended)', om8.restored.length === 1 && /no rack ears included/i.test(d8.description_html) && om8.conflicts.length === 0 && /Seller notes/.test(d8.description_html));

    // (iii) negation survives the full pipeline: checker tries to invert (rejected), guards keep it
    var d3 = { title:'Cisco switch', description_html:'<p>Powers on. No power cord included.</p>', item_specifics:{}, lot_quantity:1 };
    withLogs(function(){ fns.apply('i3', d3, [{ field:'Connectivity', old:'no power cord included', new:'power cord included' }], HF, 'CHECKER'); });
    fns.guards('i3', d3, HF, { verdict:'PASS' });
    test('(iii) negation survives pipeline (present + not inverted)', /no power cord included/i.test(d3.description_html) && fns.textConf(d3, HF).length === 0);

    // (2c) generator hallucination: text asserts the cord, note says none, NO photo conflict -> flagged
    var d4 = { title:'Cisco switch with power cord', description_html:'<p>Includes power cord and rack ears.</p>', item_specifics:{ 'Connectivity':'RJ45' } };
    var conf = fns.textConf(d4, HF);
    test('(2c) listing-text conflict detected without any photo', conf.length >= 1 && /power cord/.test(conf[0].human_fact));
    console.log('    ↳ TEXT-CONFLICT: ' + (conf[0] ? conf[0].note : '(none)'));
    var d5 = { title:'Cisco switch', description_html:'<p>No power cord included.</p>', item_specifics:{} };
    test('(2c) honored negation not falsely flagged', fns.textConf(d5, HF).length === 0);

    // (follow-up 1) explicit lot quantity of 1 is enforced against a layer that set 5
    var d6 = { title:'Lot of 5 Widgets', lot_quantity:5, item_specifics:{ 'Number of Items':'5' } };
    var r6 = withLogs(function(){ fns.guard('i6', d6, { lot_quantity:1 }); });
    // Changed on purpose (multi-quantity fix): a listing that is not a lot loses "Lot of N" instead of getting "Lot of 1".
    test('(1) explicit qty 1 survives a layer changing it to 5', d6.lot_quantity === 1 && !/Lot of/i.test(d6.title) && d6.title === 'Widgets' && d6.item_specifics['Number of Items'] === '1' && r6.some(function(l){ return /reverted quantity 5 /.test(l); }));

    // ── NOTE DUPLICATION REGRESSION (production bug, SKUs 2363-2367) ──
    // The operator typed the same sentence into BOTH testing_notes and additional_notes, and every
    // clause was restored/flagged once per source field. These lock the deduped behaviour in.
    var DUP = { testing_notes:'Powers on. No further testing done.', additional_notes:'Powers on. No further testing done.' };
    test('(dup) collectNoteClauses dedupes across both note fields',
      fns.collect(DUP).filter(function(c){ return /no further testing done/i.test(c); }).length === 1);
    var d9 = { description_html:'<p>Adtran Atlas 830 rackmount unit.</p>', item_specifics:{} };
    var om9 = fns.omit('dup1', d9, DUP);
    test('(dup) identical negation in both fields restored ONCE',
      om9.restored.filter(function(c){ return /no further testing done/i.test(c); }).length === 1);
    test('(dup) restored note appears once in the description',
      (String(d9.description_html).match(/no further testing done/gi) || []).length === 1);
    // SKU 2367's real failure: "Works great" typed twice -> two identical conflicts.
    var d10 = { description_html:'<p>Xbox controller, light wear.</p>', item_specifics:{} };
    var om10 = fns.omit('dup2', d10, { testing_notes:'Works great', additional_notes:'Works great' });
    test('(dup) identical positive note in both fields flagged ONCE', om10.conflicts.length === 1);
    var chkDup = fns.guards('dup3', { title:'X', description_html:'<p>Xbox controller.</p>', item_specifics:{}, lot_quantity:1 },
      { testing_notes:'Works great', additional_notes:'Works great', lot_quantity:1 }, { verdict:'PASS' });
    test('(dup) merged conflict list carries no duplicates',
      chkDup.conflicts.length === 1 && /works great/i.test(chkDup.conflicts[0].note));
    // Over-dedup regression: genuinely DIFFERENT clauses in the two fields must both survive.
    var d11 = { description_html:'<p>Switch.</p>', item_specifics:{} };
    var om11 = fns.omit('dup4', d11, { testing_notes:'no power cord included', additional_notes:'no rack ears included' });
    test('(dup) distinct notes in both fields are both still restored', om11.restored.length === 2);
    // Text-conflict detector deduped too (same negation typed twice -> one conflict).
    var d12 = { title:'Cisco switch with power cord', description_html:'<p>Includes power cord.</p>', item_specifics:{} };
    test('(dup) text-conflict detector reports one conflict per distinct note',
      fns.textConf(d12, { testing_notes:'no power cord included', additional_notes:'no power cord included' }).length === 1);
  } catch(e){ test('omission defense functional eval', false); console.log('    ERROR:', e.message); }
})();

section('CHECKER INPUT — no truncated review text');
test('descriptionTextForReview exists',        has('function descriptionTextForReview('));
test('Checker no longer excerpts to 500',      !has('stripHtmlExcerpt(listing.description_html, 500)'));
test('Spec Verifier no longer excerpts to 800', !has('stripHtmlExcerpt(listing.description_html, 800)'));
(function(){
  // Functional: the real SKU 2364 failure shape — a ~1100 char description must reach the Checker
  // whole. The old 500-char excerpt cut mid-sentence and the Checker reported the cut as a defect.
  var s = content.indexOf('function descriptionTextForReview(');
  if(s < 0){ test('descriptionTextForReview returns full text for a real-length description', false); return; }
  var d = 0, seen = false, e = -1;
  for(var i = s; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
  var box = {};
  try {
    // NB: this file is strict mode, so eval'd declarations do not leak — hand the fn out via `box`.
    eval('var REVIEW_TEXT_MAX = 12000;\n' + content.slice(s, e) + '\nbox.f = descriptionTextForReview;');
    var body = '<h3>Adtran Atlas 830</h3><p>' + new Array(60).join('cosmetic wear consistent with its age and use in an industrial or data center environment. ') + '</p>';
    var outFull = box.f(body);
    var plain = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    test('descriptionTextForReview returns full text for a real-length description',
      outFull.length === plain.length && /environment\.$/.test(outFull.trim()));
    test('descriptionTextForReview labels a genuine overflow cut',
      /TRUNCATED HERE FOR REVIEW LENGTH ONLY/.test(box.f('<p>' + new Array(4000).join('long words here ') + '</p>')));
  } catch(err){ test('descriptionTextForReview returns full text for a real-length description', false); console.log('    ERROR:', err.message); }
})();

section('CHECKER SCOPE — photo-inferred claims only');
test('identity recorded in human facts',       has('identity_confirmed:'));
test('old awareness-flag rule removed',        !has('verified by research, not visible in photos'));

section('UNCONFIRMED SLOTS / BAYS / MODULES');
// Generator: never guess at what is inside a slot or bay it cannot see into.
test('generator rule present',                 has('EXPANSION SLOTS, BAYS, PORTS AND MODULAR AREAS — NEVER GUESS AT THE CONTENTS'));
test('no negative characterisation',           has('"empty", "missing", "unpopulated", "vacant", "not included"'));
test('no positive characterisation either',    has('Do NOT call it populated either'));
test('no inferring counts from slot count',    has('Do NOT infer how many modules, interfaces or supplies are present'));
test('seller notes are the only override',     has('The ONLY thing that overrides this is the seller notes'));
test('neutral default wording specified',      has('See photos for full details of included components/modules.'));
test('covers slots/bays/ports generally',      has('drive bays, power-supply bays, and any comparable modular area'));
// Checker: ambiguous bay/slot presence is not a discrepancy.

section('COVERS / PANELS SHOWN OPEN OR REMOVED (documentation photos)');
// Generator: an open/removed cover in one frame is a documentation shot, not a missing part.
test('generator rule present',                 has('COVERS, PANELS, DOORS AND COMPARTMENTS SHOWN OPEN OR REMOVED'));
test('framed as a documentation photo',        has('is almost always a DOCUMENTATION photo'));
test('judge across whole photo set',           has('Judge presence across the WHOLE photo set, never from a single frame'));
test('assembled majority means included',      has('that part IS present and') && has('included — describe it as included'));
test('no missing/absent wording',              has('"missing", "not included", "absent" or'));
test('no condition downgrade for it',          has('do NOT downgrade the condition or grade because of it'));
test('two explicit exceptions only',           has('no photo anywhere shows it in place') && has('the seller notes explicitly say it is missing'));
test('describe what the photo documents',      has('describe what it DOCUMENTS'));
test('covers closures generally',              has('battery covers and doors, access and service panels'));
// Checker: same case is out of scope.

section('DESCRIPTION TEMPLATE LOCK');
test('template block present',                 has('REQUIRED DESCRIPTION TEMPLATE — MANDATORY, EVERY ITEM, EVERY TIME'));
test('Overview section required',              has('<h3>Overview</h3>'));
test('What\'s Included section required',      has('<h3>What\\\'s Included</h3>'));
test('Condition section required',             has('<h3>Condition</h3>'));
test('Testing Notes section required',         has('<h3>Testing Notes</h3>'));
test('Specifications section required',        has('<h3>Specifications</h3>'));
test('no-repetition rule present',             has('NO-REPETITION RULE'));
test('single-placement rule stated',           has('State each fact EXACTLY ONCE, in its designated section only'));
test('closing paragraph banned',               has('Do NOT append a closing paragraph'));


section('REGENERATE — writes review state where the UI reads it');
test('sonnet branch runs Spec Verifier',       has("verifySpecs(sku, rec.listing, 'sonnet', hf,"));
test('guards mutate the displayed copy',       has('applyHumanFactGuards(sku, rec.listing, hf, null)'));
test('sonnet view still maintained',           has('r.sonnet = view;'));
test('regen returns post-guard copy',          has('result.description_html = rec.listing.description_html;'));
test('regen reloads card to show new verdict', has('(reloading)'));


section('VOICE INTAKE (additive)');
test('mic button on processor',        has("id='vMicBtn'") && has('toggleVoiceMic'));
test('MediaRecorder API used',         has('navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}})') && has('new MediaRecorder('));
test('voice intake screen',            has("id='voiceScreen'") && has('startVoiceIntake'));
test('home entry point',               has('Voice Intake'));
test('transcript + shelf + photos UI', has("id='vTranscript'") && has("id='vShelf'") && has("id='vPhotoInput'"));
test('unsupported browser handled',    has('Recording not supported on this browser'));
test('fast-submit endpoint',           has("req.url==='/api/fast-submit'"));
test('fast-submit writes listing.json',has("path.join(itemDir, 'listing.json')") && has('buildVoiceListingRecord('));
test('fast-submit saves photos',       has("'photo_' + (i+1) + '.jpg'"));
test('parseVoiceTranscript helper',    has('function parseVoiceTranscript('));
test('listing schema asks for available quantity', has('"available_quantity":1'));
test('prompt separates 2-pack and a couple from quantity', has('2-pack') && has('a couple') && has('I have 3 lots of 2'));
test('lot price fields are in the JSON schema', has('"lot_comp_median":0') && has('"unit_median_price":0'));
test('review page shows the lot price note', has('Price note:') && has('listing.price_note'));
test('buildCassiniTitle helper',       has('function buildCassiniTitle('));
test('voice grade->condition map',     has('var map = { A:1000, B:3000, C:3000, D:7000 };'));
test('voice parts/repair rule',        has("if(out.grade === 'D') out.parts_repair = true;") && has("return 'For Parts or Repair';"));
test('voice reuses shipping tier',     has('tier = calculateShippingTier(p.weight_lbs || 0, p.weight_oz || 0, sku)'));
test('voice never re-implements ship', has('shippingPolicyName(tier.shippingPolicyId)'));

// ── functional: transcript -> listing data ──
(function(){
  function ex(n){
    var st = content.indexOf('function ' + n + '(');
    if(st < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = st; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(st, e);
  }
  try {
    var box = {};
    var code = 'var testLevelPolicy = require("./xrt-test-level");\n' + (content.match(/var VOICE_BRANDS = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + (content.match(/var VOICE_TYPES = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + 'var MIN_THRESHOLD = 30;\n'
      + ex('shippingPolicyIdForOz') + '\n' + ex('calculateShippingTier') + '\n' + ex('shippingPolicyName') + '\n' + ex('calcShipping') + '\n'
      + (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('expandListingNumberWords') + '\n' + ex('listingCountFollowsMeasure') + '\n' + ex('firstExplicitAvailableQty') + '\n' + ex('parseListingCounts') + '\n'
      + ex('parseEnteredMeasure') + '\n'
      + ex('parseVoiceTranscript') + '\n' + ex('voiceGradeConditionId') + '\n' + ex('voiceConditionWord') + '\n'
      + ex('buildCassiniTitle') + '\n' + ex('joinIncludes') + '\n' + ex('buildVoiceListingRecord') + '\n'
      + 'box.parse = parseVoiceTranscript; box.title = buildCassiniTitle; box.cond = voiceGradeConditionId; box.rec = buildVoiceListingRecord;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    var P = box.parse, T = box.title, C = box.cond, R = box.rec;
    var a = P('Dell Latitude E5470 laptop grade B powers on includes charger and dock 4 pounds 8 ounces');
    test('(voice) brand extracted',        a.brand === 'Dell');
    test('(voice) model extracted',        a.model === 'E5470');
    test('(voice) product type extracted', a.product_type === 'Laptop');
    test('(voice) grade extracted',        a.grade === 'B');
    test('(voice) power test extracted',   a.power_test === 'Pass');
    test('(voice) weight extracted',       a.weight_lbs === 4 && a.weight_oz === 8);
    var boseSpoken = P('4 lbs 10x10x7. Pair of Bose companion 2 series III speakers');
    test('(voice) raw dims and spoken weight stay on the parse', boseSpoken.item_length === 10 && boseSpoken.item_width === 10 && boseSpoken.item_height === 7 && boseSpoken.weight_lbs === 4 && boseSpoken.weight_oz === null && boseSpoken.model !== '10X10X7');
    test('(voice) bundle excludes weight', a.includes.indexOf('charger') >= 0 && !/pound|ounce/.test(a.includes.join(' ')));

    var hp = P('HP LaserJet printer grade D no power for parts 12 lbs');
    test('(voice) acronym brand casing',   hp.brand === 'HP');
    test('(voice) grade D -> parts',       hp.parts_repair === true);
    var hpT = T({ brand:hp.brand, model:hp.model, product_type:hp.product_type, features:hp.features, includes:hp.includes, grade:hp.grade, parts_repair:hp.parts_repair, quantity:1 });
    test('(voice) parts title phrase',     /For Parts or Repair/.test(hpT));

    var fail = P('Sony amplifier grade B no power 8 lbs');
    test('(voice) power fail -> parts',    fail.parts_repair === true);

    test('(voice) condition A=1000',       C('A', false) === 1000);
    test('(voice) condition B=3000',       C('B', false) === 3000);
    test('(voice) condition C=3000',       C('C', false) === 3000);
    test('(voice) condition D=7000',       C('D', false) === 7000);
    test('(voice) parts forces 7000',      C('B', true) === 7000);

    var titles = [
      'Dell Latitude E5470 laptop grade B powers on includes charger and docking station and extra battery and power adapter 4 pounds',
      'Cisco Catalyst WS-C2960X-48TS-L network switch 48 ports gigabit poe grade A works includes rack ears and power cable 12 lbs'
    ].map(function(x){ var p = P(x); return T({ brand:p.brand, model:p.model, product_type:p.product_type, features:p.features, includes:p.includes, grade:p.grade, parts_repair:p.parts_repair, quantity:p.quantity }); });
    test('(voice) titles <= 80 chars',     titles.every(function(x){ return x.length <= 80 && x.length > 0; }));

    var lot = P('Lot of 5 Polycom VVX411 phones grade B tested working 6 lbs');
    test('(voice) lot sets is_lot/lot_quantity, not quantity', lot.is_lot === true && lot.lot_quantity === 5 && lot.quantity === 1);
    var lotT = T({ brand:lot.brand, model:lot.model, product_type:lot.product_type, features:lot.features, includes:lot.includes, grade:lot.grade, parts_repair:lot.parts_repair, is_lot:lot.is_lot, lot_quantity:lot.lot_quantity });
    test('(voice) lot quantity in title',  /Lot of 5/.test(lotT));

    var avail = P('Quantity 5 Polycom VVX411 phones grade B tested working 6 lbs');
    test('(voice) "quantity N" sets real quantity, not a lot', avail.quantity === 5 && avail.is_lot === false);
    var avail2 = P('Polycom VVX411 phones grade B tested working 6 lbs, 8 of these available');
    test('(voice) "N of these available" sets real quantity', avail2.quantity === 8 && avail2.is_lot === false);
    var avail3 = P('Polycom VVX411 phones grade B tested working 6 lbs, I have 3');
    test('(voice) "I have N" sets real quantity',  avail3.quantity === 3 && avail3.is_lot === false);
    var availT = T({ brand:avail.brand, model:avail.model, product_type:avail.product_type, features:avail.features, includes:avail.includes, grade:avail.grade, parts_repair:avail.parts_repair, is_lot:avail.is_lot, lot_quantity:avail.lot_quantity });
    test('(voice) available quantity never says "Lot of" in title', !/Lot of/.test(availT));

    var four = P('Cisco switch grade B I have four of these');
    test('(qty) "I have four of these" -> 4', four.quantity === 4 && four.is_lot === false && four.lot_quantity === 1);
    var avail4 = P('Cisco switch grade B I have 4 available');
    test('(qty) "I have 4 available" -> 4', avail4.quantity === 4 && avail4.is_lot === false && avail4.lot_quantity === 1);
    var got3 = P('got 3 of these Polycom phones grade B');
    test('(qty) "got 3 of these" -> 3', got3.quantity === 3 && got3.is_lot === false);
    var lotTwo = P('lot of two Polycom phones grade B');
    test('(qty) "lot of two" -> qty 1, lot 2', lotTwo.quantity === 1 && lotTwo.is_lot === true && lotTwo.lot_quantity === 2);
    var lotDigits = P('lot of 2 Polycom phones grade B');
    test('(qty) "lot of 2" -> qty 1, lot 2', lotDigits.quantity === 1 && lotDigits.is_lot === true && lotDigits.lot_quantity === 2);
    var pack = P('2-pack HDMI cables grade B');
    test('(qty) "2-pack" -> qty 1, lot 2', pack.quantity === 1 && pack.is_lot === true && pack.lot_quantity === 2);
    var set3 = P('set of 3 toner cartridges grade B');
    test('(qty) "set of 3" -> qty 1, lot 3', set3.quantity === 1 && set3.is_lot === true && set3.lot_quantity === 3);
    var both = P('I have 3 lots of 2 Polycom phones grade B');
    test('(qty) "I have 3 lots of 2" -> qty 3, lot 2', both.quantity === 3 && both.is_lot === true && both.lot_quantity === 2);
    var couple = P('I have a couple of these Cisco phones grade B');
    test('(qty) "a couple" is not a count', couple.quantity === 1 && couple.is_lot === false && couple.lot_quantity === 1);
    var none = P('Cisco switch grade B powers on');
    test('(qty) no mention -> qty 1', none.quantity === 1 && none.is_lot === false && none.lot_quantity === 1);
    var lotTitle = T({ brand:lotTwo.brand, model:lotTwo.model, product_type:lotTwo.product_type, features:lotTwo.features, includes:lotTwo.includes, grade:lotTwo.grade, parts_repair:lotTwo.parts_repair, is_lot:lotTwo.is_lot, lot_quantity:lotTwo.lot_quantity });
    test('(qty) lot of two puts Lot of 2 in the title', /Lot of 2/.test(lotTitle));

    var loc = P('Dell laptop grade B shelf G4 powers on 4 pounds');
    test('(voice) shelf extracted',        loc.shelf === 'G4');
    var binLoc = P('Dell laptop grade B bin B3 powers on 4 pounds');
    test('(voice) bin extracted as shelf', binLoc.shelf === 'B3');

    var skuSpoken = P('Dell laptop grade B SKU 2005 powers on 4 pounds');
    test('(voice) spoken SKU extracted',   skuSpoken.spoken_sku === 2005);
    var skuSpoken2 = P('Dell laptop grade B item number 2010 powers on 4 pounds');
    test('(voice) "item number N" extracted as SKU', skuSpoken2.spoken_sku === 2010);
    // fast-submit's resolution order must try the spoken SKU FIRST — the Custom SKU field is always
    // pre-filled with the next auto-increment number, so if that were checked first a spoken override
    // ("SKU 3050") could never win. Guard against reintroducing parsed.sku-first precedence.
    test('(fast-submit) spoken SKU resolved before the pre-filled field', (function(){
      var i1 = content.indexOf('pvHints.spoken_sku || parseInt(parsed.sku, 10) || 0');
      return i1 >= 0;
    })());

    var dirty = P('Dell laptop grade B shelf G4 SKU 2005 powers on 4 pounds 8 ounces includes charger');
    test('(voice) condition_notes strips shelf',   !/shelf g4/i.test(dirty.condition_notes));
    test('(voice) condition_notes strips SKU',     !/sku 2005/i.test(dirty.condition_notes));
    test('(voice) condition_notes strips weight',  !/4 pounds|8 ounces/i.test(dirty.condition_notes));
    test('(voice) condition_notes keeps real content', /charger/i.test(dirty.condition_notes));

    var lotRec = R(1, lot, 'A1', 2, {});
    test('(voice) record description mentions lot count', /lot of 5/i.test(lotRec.listing.description_html));

    // shipping tiers preserved: GA <= 6lb, FedEx 6-15lb, Heavy > 15lb
    function pol(lbs){ return R(1, P('Dell server grade B ' + lbs + ' pounds'), 'A1', 0, {}).listing.shipping_policy; }
    test('(voice) GA when the packed weight is 6 lb or less (scale 5 lb packs to 6 lb)',  /GA/.test(pol(3)) && /GA/.test(pol(5)) && /FedEx/.test(pol(6)));
    test('(voice) FedEx for a packed weight over 6 lb through 20 lb (scale 15 lb and 18 lb both pack to 20 lb or less)',           /FedEx/.test(pol(10)) && /FedEx/.test(pol(15)) && /FedEx/.test(pol(18)));
    test('(voice) Heavy only when the packed weight is over 20 lb',           /Heavy/.test(pol(19)) && /Heavy/.test(pol(20)) && !/Heavy/.test(pol(18)));

    var rec = R(2601, a, 'B3', 3, {});
    test('(voice) record has listing',     !!(rec && rec.listing && rec.listing.title));
    test('(voice) record renders fields',  ['condition_box','description_html','item_specifics','custom_sku','box_dimensions'].every(function(k){ return rec.listing[k] !== undefined; }));
    test('(voice) record carries sku',     rec.sku === 2601 && rec.meta.shelf === 'B3');
    test('(voice) item specifics built',   rec.listing.item_specifics.Brand === 'Dell' && rec.listing.item_specifics.Model === 'E5470');
    test('(voice) source tagged',          rec.source === 'voice_intake' && rec.meta.source === 'voice_intake');
    var partsVoice = R(7001, P('Dell monitor scratched bezel 2 pounds'), 'A1', 0, { condition_id: 7000 });
    // CHANGED ON PURPOSE (test level): As-is + Not tested now reads "Untested. Sold as-is." instead of "For parts" wording.
    test('(voice) chosen 7000 shows For parts and grade D', partsVoice.meta.grade === 'D' && partsVoice.listing.condition_id === 7000 && partsVoice.listing.condition_box === 'Untested. Sold as-is.' && partsVoice.meta.test_level === 'not_tested' && !/grade\s*b/i.test(partsVoice.listing.condition_box) && !/grade\s*b/i.test(partsVoice.listing.description_html));
    var plainVoice = R(7002, P('Dell monitor powers on 2 pounds'), 'A1', 0, {});
    test('(voice) fallback text has no Grade B', !/grade\s*b/i.test(plainVoice.listing.condition_box) && !/grade\s*b/i.test(plainVoice.listing.description_html) && plainVoice.listing.condition_box === 'Powers on. Other functions not tested. Pre-owned with normal wear shown in photos.');   // CHANGED ON PURPOSE (test level): Used + Power only reads "Pre-owned" now
    var boseRec = R(3142, boseSpoken, 'E4', 0, {});
    test('(voice) intake stores raw dims and spoken weight on the item', boseRec.entered_length === 10 && boseRec.entered_width === 10 && boseRec.entered_height === 7 && boseRec.entered_weight_lbs === 4 && boseRec.meta.entered_height === 7 && boseRec.listing.box_dimensions !== '10x10x7');
  } catch(e){
    test('voice intake functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();


section('VOICE RECORDING (MediaRecorder + server-side Gemini transcription)');
test('tracks explicit recording intent', has('var voiceIsRecording=false;'));
test('mic + noise-suppression requested', has('echoCancellation:true,noiseSuppression:true'));
test('feature-detect gate before recording', has('if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia||!window.MediaRecorder){voiceStatus(\'Recording not supported on this browser'));
test('prefers audio/webm, falls back to audio/mp4', has("if(MediaRecorder.isTypeSupported('audio/webm'))mimeType='audio/webm';else if(MediaRecorder.isTypeSupported('audio/mp4'))mimeType='audio/mp4';"));
test('recording timer updates status text', has('function voiceSetRecordTimer(){') && has("voiceStatus('Recording... '+m+':'"));
test('audio posted to /api/voice/transcribe', has("fetch('/api/voice/transcribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({audio:b64,mime_type:mt})})"));
test('transcript inserted into vTranscript textarea', has('if(d&&d.success&&d.transcript){var ta=document.getElementById(\'vTranscript\');'));
test('transcription failure never blocks manual entry', has("voiceStatus((d&&d.error?d.error:'Transcription failed')+' - type the description instead');") && has("voiceStatus('Network error transcribing - type the description instead');"));
test('microphone tracks always stopped', has('function voiceStopStream(){try{if(voiceMediaStream){voiceMediaStream.getTracks().forEach(function(t){t.stop();});voiceMediaStream=null;}}catch(e){}}'));
test('mic UI has two states',            has('function voiceSetMicUI(rec)') && has("mb.className='vmic-rec'") && has("mb.className='vmic-idle'"));
test('stop label while recording',       has("mb.innerHTML='&#9209; Stop Recording'"));
test('pulsing red recording style',      has('.vmic-rec{') && has('@keyframes vpulse'));
test('getUserMedia permission denial handled', has("voiceStatus('Microphone blocked - allow mic access, then try again');"));
test('submitVoiceIntake stops an in-progress recording', has('if(voiceIsRecording){voiceIsRecording=false;if(voiceRecordTimerId){clearInterval(voiceRecordTimerId);voiceRecordTimerId=null;}try{if(voiceMediaRecorder&&voiceMediaRecorder.state!==\'inactive\')voiceMediaRecorder.stop();}catch(e){}voiceStopStream();voiceSetMicUI(false);}var skuField='));
test('no leftover webkitSpeechRecognition dictation code', !has('function voiceCreateRecognition(') && !has('window.webkitSpeechRecognition'));

// ── functional: drive the real client code through a simulated MediaRecorder lifecycle ──
(function(){
  // Minimal synchronous thenable — the whole suite runs synchronously (no await), so getUserMedia()/
  // fetch() resolve/reject immediately when .then()/.catch() is called, instead of via the real
  // microtask queue. Correctly propagates rejection through a .then() with no onReject, same as a
  // real Promise, so .catch() further down the chain still receives it.
  function fakePromise(state, value){
    return {
      then: function(onFulfill, onReject){
        if(state === 'fulfilled'){
          if(onFulfill){ try { var r = onFulfill(value); return (r && typeof r.then === 'function') ? r : fakePromise('fulfilled', r); } catch(e){ return fakePromise('rejected', e); } }
          return fakePromise('fulfilled', value);
        }
        if(onReject){ try { var r2 = onReject(value); return (r2 && typeof r2.then === 'function') ? r2 : fakePromise('fulfilled', r2); } catch(e2){ return fakePromise('rejected', e2); } }
        return fakePromise('rejected', value);
      },
      catch: function(onReject){ return this.then(undefined, onReject); }
    };
  }
  try {
    var k = 'PROCESSOR_HTML = "';
    var st = content.indexOf(k) + k.length - 1;
    var qc = content[st], j = st + 1, esc = false;
    for(; j < content.length; j++){ var ch = content[j]; if(esc){ esc = false; continue; } if(ch === '\\'){ esc = true; continue; } if(ch === qc) break; }
    var html = eval(content.slice(st, j + 1));
    var script = (html.match(/<script>([\s\S]*?)<\/script>/) || [])[1];

    var els = {};
    function stub(id){ return { id:id, value:'', textContent:'', innerHTML:'', className:'', disabled:false, style:{}, classList:{add:function(){},remove:function(){},toggle:function(){},contains:function(){ return false; }}, setAttribute:function(){}, appendChild:function(){}, addEventListener:function(){}, focus:function(){}, closest:function(){ return null; }, getBoundingClientRect:function(){ return { top:0, bottom:0, height:0 }; } }; }
    ['vTranscript','vShelf','vThumbs','vErr','vMicStatus','vMicBtn','vSubmitBtn'].forEach(function(id){ els[id] = stub(id); });
    var timers = [];
    var stoppedTracks = 0;
    var gumMode = 'ok'; // 'ok' | 'deny'
    var fetchMode = 'ok'; // 'ok' | 'apifail' | 'network'
    function fakeStream(){ return { getTracks: function(){ return [{ stop: function(){ stoppedTracks++; } }]; } }; }
    function FakeMediaRecorder(stream, opts){ liveRecorder = this; this.state = 'inactive'; this.mimeType = (opts && opts.mimeType) || ''; this.stream = stream; }
    FakeMediaRecorder.prototype.start = function(){ this.state = 'recording'; };
    FakeMediaRecorder.prototype.stop = function(){ this.state = 'inactive'; if(this.onstop) this.onstop(); };
    FakeMediaRecorder.isTypeSupported = function(t){ return t === 'audio/webm'; };
    function FakeFileReader(){}
    FakeFileReader.prototype.readAsDataURL = function(blob){ this.result = 'data:audio/webm;base64,ZmFrZWF1ZGlv'; if(this.onload) this.onload(); };
    var liveRecorder = null;

    var sandbox = {
      document: { getElementById:function(id){ return els[id] || stub(id); }, querySelectorAll:function(){ return []; }, addEventListener:function(){}, createElement:function(){ return stub('x'); }, body:{appendChild:function(){},removeChild:function(){}} },
      window: { addEventListener:function(){}, removeEventListener:function(){}, MediaRecorder: FakeMediaRecorder },
      alert:function(){}, setTimeout:function(fn){ timers.push(fn); return timers.length; }, clearTimeout:function(){}, setInterval:function(){ return 0; },
      FileReader: FakeFileReader, localStorage:{ getItem:function(){ return null; }, setItem:function(){}, removeItem:function(){} },
      navigator:{ mediaDevices:{ getUserMedia:function(){ return gumMode === 'deny' ? fakePromise('rejected', new Error('Permission denied')) : fakePromise('fulfilled', fakeStream()); } } },
      AudioContext:function(){ return { createBuffer:function(){ return {getChannelData:function(){ return []; }}; }, createBufferSource:function(){ return {connect:function(){},start:function(){}}; }, createGain:function(){ return {connect:function(){},gain:{}}; }, destination:{}, sampleRate:44100, close:function(){} }; },
      screen:{ orientation:{angle:0} },
      fetch:function(){
        if(fetchMode === 'network') return fakePromise('rejected', new Error('network down'));
        var body = fetchMode === 'apifail' ? {success:false, error:'Transcription failed'} : {success:true, transcript:'Dell Latitude E5470 grade B powers on'};
        return fakePromise('fulfilled', { json: function(){ return fakePromise('fulfilled', body); } });
      }
    };

    var runner = new Function('document','window','alert','setTimeout','clearTimeout','setInterval','FileReader','localStorage','navigator','AudioContext','screen','fetch','MediaRecorder',
      script + '\nreturn { start:startVoiceIntake, toggle:toggleVoiceMic, rec:function(){ return voiceIsRecording; } };');
    var api = runner(sandbox.document, sandbox.window, sandbox.alert, sandbox.setTimeout, sandbox.clearTimeout, sandbox.setInterval,
      sandbox.FileReader, sandbox.localStorage, sandbox.navigator, sandbox.AudioContext, sandbox.screen, sandbox.fetch, sandbox.window.MediaRecorder);

    var T = function(){ return els.vTranscript.value; };
    // Real MediaRecorder delivers actual audio Blob chunks to ondataavailable while recording;
    // simulate that with Node's real global Blob so the >=800-byte "too short" guard is satisfied.
    function feedFakeAudioChunk(){ if(liveRecorder && liveRecorder.ondataavailable) liveRecorder.ondataavailable({ data: new Blob(['x'.repeat(2000)]) }); }

    // ── start -> getUserMedia resolves -> MediaRecorder created + started ──
    api.start(); api.toggle();
    test('(rec) enters recording state on mic tap', api.rec() === true && els.vMicBtn.className === 'vmic-rec');
    test('(rec) MediaRecorder actually started',     liveRecorder && liveRecorder.state === 'recording');
    test('(rec) prefers audio/webm mimeType',         liveRecorder && liveRecorder.mimeType === 'audio/webm');

    // ── stop -> onstop fires -> Blob built -> FileReader -> POST /api/voice/transcribe -> textarea filled ──
    feedFakeAudioChunk();
    api.toggle();
    test('(rec) explicit stop ends recording state', api.rec() === false);
    test('(rec) button returns to idle',             els.vMicBtn.className === 'vmic-idle');
    test('(rec) mic tracks stopped on stop',          stoppedTracks >= 1);
    test('(rec) transcript inserted after transcription', T() === 'Dell Latitude E5470 grade B powers on');
    test('(rec) status shows transcribed message',    els.vMicStatus.textContent === 'Transcribed - review and edit below');

    // ── second recording appends rather than overwrites ──
    api.toggle(); feedFakeAudioChunk(); api.toggle();
    test('(rec) second recording appends, does not overwrite', T() === 'Dell Latitude E5470 grade B powers on Dell Latitude E5470 grade B powers on');

    // ── transcription API returns success:false -> manual editing never blocked ──
    els.vTranscript.value = 'operator typed this by hand';
    fetchMode = 'apifail';
    api.toggle(); feedFakeAudioChunk(); api.toggle();
    test('(rec) API failure leaves manually-typed text untouched', T() === 'operator typed this by hand');
    test('(rec) API failure message tells operator to type instead', /Transcription failed - type the description instead/.test(els.vMicStatus.textContent));

    // ── network error talking to /api/voice/transcribe -> same graceful fallback ──
    fetchMode = 'network';
    api.toggle(); feedFakeAudioChunk(); api.toggle();
    test('(rec) network error message tells operator to type instead', /Network error transcribing - type the description instead/.test(els.vMicStatus.textContent));
    test('(rec) network error leaves prior text untouched', T() === 'operator typed this by hand');
    fetchMode = 'ok';

    // ── getUserMedia permission denial -> clean recovery, no crash ──
    gumMode = 'deny';
    api.toggle();
    test('(rec) mic denial does not enter recording state', api.rec() === false);
    test('(rec) mic denial message shown',                  els.vMicStatus.textContent === 'Microphone blocked - allow mic access, then try again');
    gumMode = 'ok';

    // ── no MediaRecorder support at all -> graceful message, never throws ──
    var noMR = new Function('document','window','alert','setTimeout','clearTimeout','setInterval','FileReader','localStorage','navigator','AudioContext','screen','fetch','MediaRecorder',
      script + '\nreturn { start:startVoiceIntake, toggle:toggleVoiceMic, rec:function(){ return voiceIsRecording; } };')(
      sandbox.document, { addEventListener:function(){}, removeEventListener:function(){} }, sandbox.alert, sandbox.setTimeout, sandbox.clearTimeout, sandbox.setInterval,
      sandbox.FileReader, sandbox.localStorage, sandbox.navigator, sandbox.AudioContext, sandbox.screen, sandbox.fetch, undefined);
    noMR.start(); noMR.toggle();
    test('(rec) unsupported browser never throws, stays idle', noMR.rec() === false && els.vMicStatus.textContent === 'Recording not supported on this browser - type the description instead');
  } catch(e){
    test('voice recording functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

section('VOICE AUDIO TRANSCRIPTION (/api/voice/transcribe backend)');
test('route exists',                          has("req.url==='/api/voice/transcribe'"));
test('route requires an audio field',          has("var audioB64 = String(parsed.audio || '').trim();") && has("if(!audioB64){ sendJSON(res,400,{success:false, error:'No audio provided'}); return; }"));
test('route degrades gracefully with no OPENROUTER_KEY', has("if(!OPENROUTER_KEY){ sendJSON(res,200,{success:false, error:'Transcription unavailable — type the description instead'}); return; }"));
test('route never throws — wrapped in try/catch', has("console.log('[VOICE-TRANSCRIBE] error: ' + e.message);") && has("sendJSON(res,200,{success:false, error:'Server error — type the description instead'});"));
test('transcription failure returns 200, not an HTTP error (never blocks submission)', has("'Transcription failed — type the description instead'") && has("sendJSON(res,200,{success:false, error: (tErr && tErr.status === 402)"));   // changed on purpose (round 5): HTTP 402 says "needs credits"; every other failure keeps the old words
test('success response matches { success: true, transcript }', has('sendJSON(res,200,{success:true, transcript:transcript});'));
test('transcribeVoiceAudio uses Gemini 3.5 Flash-Lite', exFn('transcribeVoiceAudio').includes('geminiOpenRouterModel(false)') && exFn('transcribeVoiceAudio').includes('GEMINI_THINKING_EXTRACT'));
test('system instruction matches spec exactly', has('You are an expert audio transcriber for an electronics and merchandise reselling warehouse. Accurately transcribe the spoken audio verbatim. Pay special attention to quiet speech, alphanumeric model numbers (e.g., P4T, DSi, UTL-001), dimensions (e.g., 14x10x6), testing notes, and cosmetic flaw descriptions. Output ONLY the clean transcribed text without markdown formatting or commentary.'));
test('audio sent as an input_audio content block', has("{ type: 'input_audio', input_audio: { data: base64Audio, format: fmt } }"));

// ── functional: transcribeVoiceAudio's real format-detection + response parsing, stubbed HTTP ──
// Mirrors the "TAXONOMY RESPONSE PARSING" pattern above: stub https.request (not callOpenRouter or
// transcribeVoiceAudio themselves), so this exercises the actual mime-type -> format mapping and
// OpenRouter response parsing code with mock audio buffers.
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  var https = require('https');
  var realRequest = https.request;
  // The response callback must fire from end() (after write()), matching real Node — callOpenRouter
  // does https.request(opts, cb) THEN req.write(body) THEN req.end(); firing cb synchronously inside
  // https.request() itself would run the whole response chain before write() ever captured the body.
  function mockHttps(statusCode, bodyObj){
    https.request = function(options, cb){
      var body = JSON.stringify(bodyObj);
      return { on: function(){}, write: function(){}, end: function(){
        var res = { statusCode: statusCode, on: function(evt, handler){ if(evt === 'data') handler(body); else if(evt === 'end') handler(); } };
        cb(res);
      } };
    };
  }
  try {
    var box = {};
    var code = "var OPENROUTER_KEY = 'test-key';\nvar GEMINI_KEY = 'test-key';\n" + geminiPrelude() + '\n' + ex('callOpenRouter') + '\n' + ex('transcribeVoiceAudio') + '\nbox.transcribe = transcribeVoiceAudio;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;
    var TR = box.transcribe;

    var mockAudioB64 = Buffer.from('fake webm audio bytes for a mock recording').toString('base64');

    // Mock captures the written request body too, so we can verify the mock audio buffer and the
    // detected format token actually landed in the outgoing OpenRouter request.
    var sentBody = null;
    https.request = function(options, cb){
      return { on: function(){}, write: function(w){ sentBody = w; }, end: function(){
        var res = { statusCode: 200, on: function(evt, handler){ if(evt === 'data') handler(JSON.stringify({ choices: [ { message: { content: 'Dell Latitude E5470 laptop grade B powers on' } } ] })); else if(evt === 'end') handler(); } };
        cb(res);
      } };
    };
    TR(mockAudioB64, 'audio/webm;codecs=opus', function(err, transcript){
      test('(transcribe) parses OpenRouter response into transcript text', !err && transcript === 'Dell Latitude E5470 laptop grade B powers on');
      test('(transcribe) mock audio buffer sent as base64 in the request body', !!sentBody && sentBody.indexOf(mockAudioB64) >= 0);
      test('(transcribe) audio/webm;codecs=opus maps to format "webm"', !!sentBody && sentBody.indexOf('"format":"webm"') >= 0);
      var tb = JSON.parse(sentBody);
      test('(transcribe) Flash-Lite body uses minimal thinking and omits temperature', tb.model === 'google/gemini-3.5-flash-lite' && tb.reasoning && tb.reasoning.effort === 'minimal' && tb.temperature == null && tb.top_p == null && !(tb.reasoning.max_tokens != null) && tb.messages[tb.messages.length - 1].role === 'user');
    });

    mockHttps(200, { choices: [ { message: { content: '```\nZebra P4T label printer\n```' } } ] });
    TR(mockAudioB64, 'audio/wav', function(err, transcript){
      test('(transcribe) strips markdown code fences from the response', !err && transcript === 'Zebra P4T label printer');
    });
    https.request = function(options, cb){ return { on:function(){}, write:function(w){ sentBody = w; }, end:function(){ var res = { statusCode: 200, on: function(evt, handler){ if(evt === 'data') handler(JSON.stringify({ choices: [ { message: { content: 'x' } } ] })); else if(evt === 'end') handler(); } }; cb(res); } }; };
    TR(mockAudioB64, 'audio/mp4', function(){ test('(transcribe) audio/mp4 maps to format "mp4"', !!sentBody && sentBody.indexOf('"format":"mp4"') >= 0); });

    mockHttps(500, { error: 'server error' });
    TR(mockAudioB64, 'audio/webm', function(err, transcript){
      test('(transcribe) OpenRouter failure/empty response surfaces as an error, not a crash', !!err && !transcript);
    });

    mockHttps(200, { choices: [] });
    TR(mockAudioB64, 'audio/webm', function(err, transcript){
      test('(transcribe) empty choices array surfaces as an error, not a crash', !!err && !transcript);
    });
  } catch(e){
    test('transcribeVoiceAudio functional eval', false);
    console.log('    ERROR:', e.message);
  } finally {
    https.request = realRequest;
  }
})();


section('VOICE INTAKE v2 (background submit, photo reorder, custom SKU)');
// ── fix 1: background processing & instant UI release ──
test('response sent before background generation', has("sendJSON(res,200,{ success:true, sku:sku, photos_saved:saved });") && has('setTimeout(function(){'));
test('background block never crashes response', has('} catch(e2){') && has("console.log('[VOICE] SKU ' + sku + ' background generation error: ' + e2.message);"));

// ── fast-submit now runs the OpenRouter Gemini 2.5 Flash pipeline, not the deterministic parser ──
section('VOICE INTAKE AI PIPELINE (fast-submit primary path)');
test('voiceIdentifyFromPhotos helper exists',   has('function voiceIdentifyFromPhotos(transcript, photoB64Array, callback){'));
test('generateVoiceListingAI helper exists',    has('function generateVoiceListingAI(sku, transcript, shelf, pvHints, weightLine, visionInfo, photoBlocks, callback){'));
test('assembleVoiceRecordFromAI helper exists', has('function assembleVoiceRecordFromAI(sku, shelf, saved, transcript, pvHints, winfo, weightPhotoIndex, noScaleDetected, tier, visionInfo, aiData){'));
test('step 1 vision uses plain Flash-Lite', exFn('voiceIdentifyFromPhotos').includes('callGeminiVisionParts(') && exFn('callGeminiVisionParts').includes('geminiOpenRouterModel(false)') && !exFn('callGeminiVisionParts').includes('geminiOpenRouterModel(true)'));
test('step 2 pricing uses :online grounding',   exFn('generateVoiceListingAI').includes('geminiOpenRouterModel(true)') && exFn('generateVoiceListingAI').includes('GEMINI_THINKING_REASON'));
test('visual label override corrects phonetics', has('VISUAL LABEL OVERRIDE:') && has('"four team"') && has('"utah zero zero one"'));
test('strict factuality rule present',          has('RULE OF STRICT FACTUALITY:'));
test('no unverified positive assumptions rule', has('NO UNVERIFIED POSITIVE ASSUMPTIONS:') && has('"hinge is sturdy"'));
test('missing parts accuracy rule',             has('MISSING PARTS ACCURACY:') && has('Battery and battery cover not included'));
test('condition box stays 2-3 sentences',       has('Keep the condition box strictly factual and concise (2-3 sentences max'));
test('scale reading stays last-photo-only',     has('detectWeightAndDims(scaleB64, function(winfo){'));
test('scale photo excluded from id photos',     has('if(pi === weightPhotoIndex) continue;'));
test('shipping tier stays server-computed',     has('tier = calculateShippingTier(winfo.lbs, winfo.oz, sku);'));
test('AI failure falls back to deterministic',  has('function fallbackToDeterministic(reason){') && has("if(!OPENROUTER_KEY){ fallbackToDeterministic('OPENROUTER_API_KEY not set'); return; }") && has("if(!aiData){ fallbackToDeterministic('Step 2 returned no data'); return; }"));
test('fallback still writes a real record',    has('var fbRecord = buildVoiceListingRecord(sku, pv2, shelf, saved, {});'));
test('photos saved before responding',   has("photos.forEach(function(b64, i){") && has("sendJSON(res,200,{ success:true, sku:sku"));
test('client shows toast not alert on success', has("voiceToast('") && has('voiceResetFields();'));
test('toast auto-hides itself',          has('voiceToastTimer=setTimeout(') && has("el.classList.remove('show');"));
test('reset re-peeks SKU + clears fields', has('function voiceResetFields(){clearVoicePackageFields();voicePhotos=[];') && has('voiceLoadNextSku();}'));

// ── fix 2: photo order + reorder controls ──
test('addVoicePhotos reads sequentially', has('function addVoicePhotos(input){') && has('function next(){') && !has('files.forEach(function(file)'));
test('gallery selection keeps the order the photos were taken', has('for(var i=0;i<files.length;i++)arr.push(files[i]);var idx=0;') && !exFn('addVoicePhotos').includes('arr.reverse()') && !exFn('addVoicePhotos').includes('.reverse()'));
test('one FileReader in flight at a time', has('idx>=arr.length'));
test('client-side compression to canvas', has('function voiceCompressImage(dataUrl,cb)') && has("canvas.toDataURL('image/jpeg',0.85)"));
test('compression capped at 2048px',      has('voiceScaleDims(img.width,img.height,2048)'));
test('camera button opens the in-app camera', has("id='vCamOpenBtn'") && has('openVoiceCamera()') && has('1. Take Photos'));
test('native camera link falls back off-Android via preventDefault', has('function voiceCameraLinkClick(e){') && has('/android/i.test(navigator.userAgent') && has('e.preventDefault()') && has("document.getElementById('vPhotoInput');if(inp)inp.click();"));
test('two-button Step 1 UI: camera + gallery import', has('1. Take Photos') && has('&#128229; 2. Add Recent Photos'));
test('gallery import button has no capture attribute', !/id=.vPhotoInput.[^>]*capture=/.test(content));
test('compression failure falls back',    has('}catch(e){cb(null);}};') && has('if(!b64){var c=v.indexOf'));
test('voiceScaleDims pure helper',        has('function voiceScaleDims(w,h,max){'));
test('reverse button wired',              has("id='vReverseBtn'") && has('voiceReversePhotos()'));
test('reverse function',                  has('function voiceReversePhotos(){voicePhotos.reverse();'));
test('mobile reverse button is a prominent button, not a tiny link', has("id='vReverseBtn' onclick='voiceReversePhotos()' style='display:inline-block;padding:8px 16px;border:2px solid var(--accent);border-radius:8px;") && has('&#8646; REVERSE PHOTO ORDER</span>'));
test('desktop /api/listings card has a prominent Reverse button above the photo strip', has('&#8646; REVERSE PHOTO ORDER</button>') && has('function reverseCardPhotoOrder(sku,btn){'));
test('reverseCardPhotoOrder reverses thumbs then persists via savePhotoOrder', has('thumbs.reverse().forEach(function(t){strip.appendChild(t);});') && has('savePhotoOrder(sku,order,strip);'));
test('per-thumb shift buttons',           has('function voiceShiftPhoto(idx,dir)') && has("lb.onclick=function(){voiceShiftPhoto(idx,-1);};") && has("rb.onclick=function(){voiceShiftPhoto(idx,1);};"));
test('shift buttons disabled at ends',    has('lb.disabled=(idx===0);') && has('rb.disabled=(idx===voicePhotos.length-1);'));
test('thumbnails show position number',   has('num.textContent=String(idx+1);'));
test('voice thumbs drag by pointer after a short hold', has('var VOICE_DRAG_HOLD=250') && has('function bindVoiceThumbDrag(el)') && has('function voiceThumbFromPoint(x,y,strip)') && has("el.style.touchAction='none'") && has('{passive:false}'));
test('voice camera strip uses the same thumb drag', has('voicePhotoThumb(b64,idx,false)') && has('function renderVoiceCamThumbs()'));
test('listing photo drag binds after the row exists', has('var LP_DRAG_HOLD=250') && has('function bindListingThumbDrag(el,strip)') && has('function lpThumbFromPoint(x,y,strip)') && has('document.addEventListener("DOMContentLoaded",initPhotoReorder)') && !has('initPhotoReorder();') && has('el.style.touchAction="none"') && has('{passive:false}'));
test('listing page always offers Take Photo and Add Recent Photos', has('function listingAddPhotosHtml(skuStr, live)') && has('class="lp-add-photos"') && has('>Take Photo') && has('>Add Recent Photos') && has('id="addrecent_') && has('capture="environment"') && has('multiple onchange="addListingPhoto(') && !has('Add a photo <input'));
test('listing add photos keeps picker order', has('JSON.stringify({images:images})') && !exFn('addListingPhoto').includes('.reverse()'));
test('photo edits stay on the draft', has('ebay_updated: false') && has('draft only, eBay not updated') && has('photo order updated (draft only)'));
test('reorder cannot pull the scale photo into the listing', has('clean = clean.filter(function(s){ return s !== weightStem; })'));
test('voice photo delete stays in the draft and can be undone', has('function voiceDeletePhoto(idx)') && has('function voiceUndoDelete()') && has("id='vUndoBar'") && has('voiceDeletedPhoto={b64:voicePhotos[idx],idx:idx}') && has('Undo delete') && !exFn('voiceDeletePhoto').includes('fetch(') && !exFn('voiceDeletePhoto').includes('/api/'));
test('intake 7000 button says For parts / As-is', has('>For parts / As-is</div>') && has('Not working or sold as-is. No returns. (7000)') && has('For parts / As-is has no returns.') && has("7000:'For parts / As-is (7000)'"));
test('listing condition dropdown still says For parts (7000)', has('{v:"7000",l:"For parts (7000)"}'));

// ── fix 3: explicit Custom SKU field ──
test('Custom SKU field above Shelf',      has("id='vCustomSku'"));
test('prefilled from next-sku peek',      has("function voiceLoadNextSku(){fetch('/api/next-sku')") && has("f.value=String(d.sku);"));
test('peek is non-claiming (GET)',        has("req.method==='GET' && req.url==='/api/next-sku'") && has('peekNextSku()'));
test('manual override sent to server',    has('if(!isNaN(skuVal)&&skuVal>0)body.sku=skuVal;'));
test('reserveSkuAtLeast keeps counter ahead', has('function reserveSkuAtLeast(n){') && has('if(n >= SKU_NEXT){ SKU_NEXT = n + 1; writeSkuFile(); }'));
test('custom sku never overwrites existing item', has("!fs.existsSync(path.join(DATA_DIR, 'items', String(reqSku)))"));
test('collision check looks at the whole folder, not just listing.json (root-cause fix)', !has("!fs.existsSync(path.join(DATA_DIR, 'items', String(reqSku), 'listing.json'))"));
test('collision falls back to auto-claim',   has("already used or reserved — claiming next available instead"));
test('manual SKU folder locked in the same synchronous block (instant lock & burn)', has('// instant lock: create the folder now, synchronously, before any async work'));
test('custom_sku combines as [SKU]-[SHELF]', has("custom_sku: String(sku) + (shelf ? '-' + shelf : '')"));

// ── functional: manual SKU override registry logic — reservation, re-use prevention, custom_sku ──
// Extracts the REAL getNextSku/peekNextSku/reserveSkuAtLeast from server.js and drives them through
// the exact conditional /api/fast-submit uses to decide a SKU, with an in-memory set standing in for
// fs.existsSync(DATA_DIR/items/<sku>) — proves the registry itself (not just the route's wiring).
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = 'var SKU_NEXT = 2000; var _writes = 0;\n'
      + 'function writeSkuFile(){ _writes++; }\n' // stub — no real file I/O needed for this registry-logic test
      + ex('getNextSku') + '\n' + ex('peekNextSku') + '\n' + ex('reserveSkuAtLeast') + '\n'
      + 'box.getNext = getNextSku; box.peek = peekNextSku; box.reserve = reserveSkuAtLeast; box.setNext = function(n){ SKU_NEXT = n; }; box.writes = function(){ return _writes; };';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    // Mirrors /api/fast-submit's real SKU-decision conditional exactly (folder-existence check,
    // not listing.json-specific), with usedFolders standing in for the filesystem.
    var usedFolders = {};
    function decideSku(reqSkuRaw){
      var reqSku = parseInt(reqSkuRaw, 10);
      var sku;
      if(reqSku && reqSku > 0 && !usedFolders[reqSku]){ sku = reqSku; box.reserve(sku); }
      else { sku = box.getNext(); }
      usedFolders[sku] = true; // instant lock: folder created synchronously right after the decision
      return sku;
    }

    box.setNext(2650);
    // Manual SKU AHEAD of the current auto-counter (a new sticker roll started higher) must be
    // honored AND must bump the shared counter past it, so auto-increment never re-reaches it later.
    test('(sku) fresh manual SKU ahead of the counter is honored exactly as requested', decideSku(3000) === 3000);
    test('(sku) manual SKU reserves the counter past it, never reissued by auto-increment', box.peek() === 3001);

    var second = decideSku(3000); // same manual SKU submitted again
    test('(sku) re-submitting the same manual SKU falls back to auto-claim, never re-issues it', second !== 3000 && second === 3001);
    test('(sku) auto-claim still advances the shared counter normally', box.peek() === 3002);

    var lower = decideSku(100); // a manual SKU below the current auto-counter (alternate sticker roll)
    test('(sku) a manual SKU below the current auto-counter is still honored', lower === 100);
    test('(sku) reserving a lower manual SKU never moves the counter backwards', box.peek() === 3002);

    function customSku(sku, shelf){ return String(sku) + (shelf ? '-' + shelf : ''); }
    test('(sku) custom_sku payload is [MANUAL_SKU]-[SHELF]', customSku(500, 'A3') === '500-A3');
    test('(sku) custom_sku with no shelf omits the trailing dash', customSku(500, '') === '500');
  } catch(e){
    test('manual SKU override functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// ── fix 4: error resilience ──
test('network failure shows alert',       has("alert('Network error - your description and photos were kept. Try submitting again.');"));
test('server failure shows alert too',    has("alert('Could not submit: '+msg+"));
test('failure keeps transcript/photos (no reset call in error paths)', (function(){
  var i = content.indexOf('function submitVoiceIntake(){');
  var body = content.slice(i, content.indexOf('function goToPhotos', i));
  var errBranch = body.slice(body.indexOf('}else{'), body.indexOf('.catch(function(){')); // d.success===false branch
  var catchBranch = body.slice(body.indexOf('.catch(function(){'));
  return errBranch.indexOf('voiceResetFields') < 0 && catchBranch.indexOf('voiceResetFields') < 0;
})());
test('button re-enabled on both failure paths', (function(){
  var i = content.indexOf('function submitVoiceIntake(){');
  var body = content.slice(i, content.indexOf('function goToPhotos', i));
  return (body.match(/b\.disabled=false;b\.textContent='Create Listing';/g) || []).length >= 1;
})());

// ── functional: voiceScaleDims math (pure, DOM-free) ──
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    eval(ex('voiceScaleDims') + '\nbox.dims = voiceScaleDims;');
    var D = box.dims;
    test('(voice) scale dims: cap wide image',   JSON.stringify(D(3000, 2000, 1600)) === JSON.stringify({ w: 1600, h: 1067 }));
    test('(voice) scale dims: cap tall image',   JSON.stringify(D(2000, 3000, 1600)) === JSON.stringify({ w: 1067, h: 1600 }));
    test('(voice) scale dims: under cap unchanged', JSON.stringify(D(800, 600, 1600)) === JSON.stringify({ w: 800, h: 600 }));
    test('(voice) scale dims: zero-size no crash', JSON.stringify(D(0, 0, 1600)) === JSON.stringify({ w: 0, h: 0 }));
  } catch (e) {
    test('voiceScaleDims functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

section('VOICE DIMENSIONS — stock box catalog & selectBestBox (presence)');
test('POLY_MAILER_SPEC matches spec (4 oz padding from the shared rule)',   has("var POLY_MAILER_SPEC = { box_name: 'Poly Mailer', length: 13, width: 10, height: 2, added_weight_oz: weightRule.packedWeight(weightRule.POLY_MAX_OZ).paddingOz };") && weightRule.packedWeight(10).paddingOz === 4);
test('STOCK_BOXES catalog matches spec', has('{ l: 12, w: 8, h: 8 },') && has('{ l: 12, w: 10, h: 8 },') && !has('{ l: 12, w: 8, h: 6 }') && !has('{ l: 12, w: 8, h: 10 }') && has('{ l: 15, w: 12, h: 10 },') && has('{ l: 16, w: 12, h: 12 },') && has('{ l: 17, w: 11, h: 12 },') && has('{ l: 16, w: 16, h: 16 },') && has('{ l: 18, w: 18, h: 16 },') && has('{ l: 20, w: 16, h: 15 },') && has('{ l: 22, w: 13, h: 15 },') && has('{ l: 26, w: 16, h: 15 },') && has('{ l: 27, w: 15, h: 17 },') && has('{ l: 24, w: 18, h: 18 },') && has('{ l: 24, w: 20, h: 20 },') && has('{ l: 24, w: 18, h: 24 },') && has('{ l: 22, w: 22, h: 21.5 }') && has('Grainger #11R208') && has('Grainger #11R327') && has('Grainger #11A747') && has('Grainger; also Lowe\'s small'));
test('old fallback sizes are not a second list', !has('22x13x8') && !has('24x18x12') && !has('24x18x14'));
test('selectBestBox exists',            has('function selectBestBox(rawWeightOz, itemDims){'));
test('10 oz or less returns Poly Mailer',  has('if(rawWeightOz > 0 && rawWeightOz <= weightRule.POLY_MAX_OZ){') && has("path_label: 'saved box Poly Mailer'"));
test('padding constants: 2 in per dimension under 6 lb, 4 in at 6 lb and over', has('var BOX_LIGHT_MAX_OZ = weightRule.GA_MAX_OZ;') && weightRule.GA_MAX_OZ === 96 && has('var BOX_PAD_LIGHT_IN = 2;') && has('var BOX_PAD_HEAVY_IN = 4;') && has('var BOX_OVERSIZE_SIDE_IN = 6;') && has('var BOX_OVERSIZE_VOLUME_RATIO = 3;'));
test('stock length and width stay fixed; only height is cut', has('box.l * box.w * cut.h') && has('box.h + 1e-9 >= needH') && !has('var orders = [[0,1,2]'));
test('the card note names the item, the padding, and the stock box', has('in padding -> box ') && has('cut from '));
test('tare weight comes from the shared packed-weight rule',  has('return weightRule.packedWeight(oz).packedOz - oz;'));

section('VOICE DIMENSIONS — Step 1 prompt parses spoken dimensions');
test('Step 1 prompt asks for spoken dims', has('DIMENSIONS: If the seller spoke the item') && has('function voiceIdentifyFromPhotos'));
test('Step 1 JSON contract includes item_length/width/height', has("'  \"item_length\": 0,'") && has("'  \"item_width\": 0,'") && has("'  \"item_height\": 0'"));
test('unspoken dims default to 0, never guessed from photos', has('return all three as 0 — do not guess dimensions from the photos.'));

section('VOICE DIMENSIONS — wired into assembleVoiceRecordFromAI + Box: badge');
test('boxPick computed from tier + visionInfo',     has('boxPick = selectBestBox(rawTotalOz, v);'));
test('box selection overrides tier weight and box',  has('tier.finalLbs = Math.floor(finalOzTotal / 16);') && has('tier.finalOz = finalOzTotal % 16;') && has("tier.boxSize = boxPick.length + 'x' + boxPick.width + 'x' + boxPick.height;"));
test('package_length/width/height/selected_box saved to listing.json', has('package_length: boxPick ? boxPick.length : null,') && has('package_width: boxPick ? boxPick.width : null,') && has('package_height: boxPick ? boxPick.height : null,') && has('selected_box: boxPick ? boxPick.box_name : null,'));
test('package_length/width/height/selected_box saved to meta.json',    (content.match(/package_length: boxPick \? boxPick\.length : null,/g) || []).length === 2 && (content.match(/selected_box: boxPick \? boxPick\.box_name : null/g) || []).length === 2);
test('shipping_weight and package_dimensions saved to listing.json',   has('shipping_weight: (boxPick && tier) ? ((tier.rawLbs * 16) + tier.rawOz + boxPick.added_weight_oz) : null,') && has("package_dimensions: boxPick ? (boxPick.length + 'x' + boxPick.width + 'x' + boxPick.height) : null,"));
test('Box badge shows the package publish sends', has('function effectivePackage(record, packedOpts){') && has('var pkg = effectivePackage(record);') && has("(eff.boxSize || '(set)')") && has("(eff.boxSize||'(set)')"));

// ── functional: selectBestBox itself, pure — no network, no eBay dependency ──
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = (content.match(/var POLY_MAILER_SPEC = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var STOCK_BOXES = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + ex('selectBestBox') + '\nbox.pick = selectBestBox;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;
    var B = box.pick;

    test('(box) 10 oz or less -> Poly Mailer regardless of dims', (function(){ var p = B(8, { item_length: 20, item_width: 20, item_height: 20 }); return p && p.box_name === 'Poly Mailer' && p.length === 13 && p.width === 10 && p.height === 2 && p.added_weight_oz === 4 && p.path_label === 'saved box Poly Mailer'; })());
    test('(box) 10 oz is a poly mailer, 11 oz is not (cutoff is 10 oz)', B(10, { item_length: 4, item_width: 4, item_height: 1 }).box_name === 'Poly Mailer' && B(11, null) === null && B(12, null) === null);
    test('(box) no dims spoken -> null (caller falls back)', B(50, null) === null && B(50, { item_length: 0, item_width: 0, item_height: 0 }) === null);

    // 8x6x4 under 6 lb is +2 in per dimension: 10x8x6. 12x8x8 keeps that footprint and cuts only height.
    var exact = B(50, { item_length: 8, item_width: 6, item_height: 4 });
    test('(box) 8x6x4 pads to 12x8x6 from the 12x8x8 box', exact && exact.length === 12 && exact.width === 8 && exact.height === 6);
    test('(box) the cut note keeps stock length and width', exact && exact.box_name === '12x8x6 (from 12x8x8)' && exact.path_label === 'Item 8x6x4 + 2in padding -> box 12x8x6 (cut from 12x8x8 stock)');
    test('(box) small-box tare is the shared rule (50 oz + 1 lb, rounded up to 5 lb = 30 oz)',  exact && exact.added_weight_oz === 30);

    // Item 18x9x8 over 6 lb is +4 in: 22x13x12. 22x13x15 cuts only the height.
    var cut = B(150, { item_length: 18, item_width: 9, item_height: 8 });
    test('(box) height cut-down matches the worked example', cut && cut.box_name === '22x13x12 (from 22x13x15)' && cut.length === 22 && cut.width === 13 && cut.height === 12);
    test('(box) medium-box tare is the shared rule (150 oz + 2 lb, rounded up to 12 lb = 42 oz)', cut && cut.added_weight_oz === 42);

    // A heavy 18x14x8 plus 4 inches is 22x18x12. 24x18x18 cuts only the height.
    var heavy = B(300, { item_length: 18, item_width: 14, item_height: 8 });
    test('(box) heavy item uses 4 inches on each dimension', heavy && heavy.length === 24 && heavy.width === 18 && heavy.height === 12);
    test('(box) heavy cut-down box name',  heavy && heavy.box_name === '24x18x12 (from 24x18x18)');
    test('(box) heavy tare is the shared rule (300 oz + 2 lb, rounded up to 21 lb = 36 oz)',      heavy && heavy.added_weight_oz === 36);

    // Seller spoke length as the SHORTER side (item_length 9 < item_width 13). 1 inch per face
    // pads to 11x15x6, sorted 15x11x6, which fits 15x12x10 cut to 15x12x6.
    var swapped = B(50, { item_length: 9, item_width: 13, item_height: 4 });
    test('(box) spoken L/W order does not matter — still resolves correctly', swapped && swapped.box_name === '15x12x6 (from 15x12x10)' && swapped.length === 15 && swapped.width === 12);

    // Too large for every stock box -> the item's own size plus the weight's padding. Never throws.
    var noFit = B(500, { item_length: 40, item_width: 30, item_height: 30 });
    test('(box) nothing fits -> item + 4in padding, never throws', noFit && noFit.path === 'item_padding' && noFit.length === 44 && noFit.width === 34 && noFit.height === 34 && noFit.path_label === 'Item 40x30x30 + 4in padding -> box 44x34x34 (no stock box fits)');

    // 10x10x7 under 6 lb is +2 in: 12x12x9. 15x12x10 holds that and cuts only height.
    var fourLb = B(4 * 16, { item_length: 10, item_width: 10, item_height: 7 });
    test('10x10x7 at 4 lb needs 12x12x9 and takes 15x12x10 cut to 15x12x9', fourLb && fourLb.box_name === '15x12x9 (from 15x12x10)' && fourLb.length === 15 && fourLb.width === 12 && fourLb.height === 9);
    var eightLb = B(8 * 16, { item_length: 10, item_width: 10, item_height: 7 });
    test('10x10x7 at 8 lb adds 4 inches and cuts 16x16x16 to 16x16x11', eightLb && eightLb.length === 16 && eightLb.width === 16 && eightLb.height === 11 && eightLb.box_name === '16x16x11 (from 16x16x16)');
    var boseLb = B(4.4 * 16, { item_length: 10, item_width: 10, item_height: 7 });
    test('10x10x7 at 4.4 lb picks the same 15x12x9 box', boseLb && boseLb.box_name === '15x12x9 (from 15x12x10)');

    // Confirmed short-notice sizes. 2 lb is 6 lb or less, so 1 inch per face.
    // 10x6x4 pads to 12x8x6, so 12x8x8 is cut down to that height.
    var smallExact = B(2 * 16, { item_length: 10, item_width: 6, item_height: 4 });
    test('10x6x4 at 2 lb picks 12x8x8 cut to 12x8x6', smallExact && smallExact.box_name === '12x8x6 (from 12x8x8)' && smallExact.length === 12 && smallExact.width === 8 && smallExact.height === 6);
    var cubeItem = B(2 * 16, { item_length: 14, item_width: 14, item_height: 11 });
    test('14x14x11 at 2 lb picks 16x16x16 cut to 16x16x13', cubeItem && cubeItem.box_name === '16x16x13 (from 16x16x16)' && cubeItem.length === 16 && cubeItem.width === 16 && cubeItem.height === 13);
    // The long side was spoken as the height. It stays the height. No stock box is close, so the package is the padded item.
    var turned = B(2 * 16, { item_length: 4, item_width: 6, item_height: 10 });
    test('a 4x6x10 item keeps height last and is not cut from a box stood on its side', turned && turned.height === 12 && turned.length === 6 && turned.width === 8 && turned.path === 'item_padding' && turned.box_name.indexOf('from ') < 0);
    var cutSmall = B(2 * 16, { item_length: 6, item_width: 4, item_height: 2 });
    test('6x4x2 at 2 lb cuts only the height of 12x8x8', cutSmall && cutSmall.box_name === '12x8x4 (from 12x8x8)' && cutSmall.length === 12 && cutSmall.width === 8 && cutSmall.height === 4 && cutSmall.path === 'stock');
    // 21x16x14 at 10 lb is +4 in: 25x20x18, which no stock footprint holds.
    var fitsLarge = B(10 * 16, { item_length: 21, item_width: 16, item_height: 14 });
    test('21x16x14 at 10 lb needs 25x20x18, which no stock box holds', fitsLarge && fitsLarge.path === 'item_padding' && fitsLarge.length === 25 && fitsLarge.width === 20 && fitsLarge.height === 18);
    // Under 6 lb, 20x18x3 plus 2 inches is 22x20x5. 24x20x20 cuts only the height, so it stays flat.
    var flatTall = B(4 * 16, { item_length: 20, item_width: 18, item_height: 3 });
    test('a 3 inch tall item stays flat; only the stock height is cut', flatTall && flatTall.height === 5 && flatTall.length === 24 && flatTall.width === 20 && flatTall.path === 'stock' && flatTall.height < 22);
    var tiny = B(2 * 16, { item_length: 3, item_width: 3, item_height: 3 });
    test('a tiny light item whose best stock box is much bigger uses item + 2in padding', tiny && tiny.path === 'item_padding' && tiny.length === 5 && tiny.width === 5 && tiny.height === 5);
    // The old picker rotated 15x12x10 and reported 12x10x14 (from 15x12x10) for a 10x8x12 item.
    // Height is last and cannot become the length. Under 6 lb this needs 12x10x14, so 16x16x16 is cut to 16x16x14.
    var dock3183 = B(4 * 16, { item_length: 10, item_width: 8, item_height: 12 });
    test('3183-style 10x8x12 is not 12x10x14 cut from 15x12x10', dock3183 && dock3183.box_name !== '12x10x14 (from 15x12x10)' && dock3183.length === 16 && dock3183.width === 16 && dock3183.height === 14 && dock3183.box_name === '16x16x14 (from 16x16x16)');
    test('3183-style card note shows the item, the padding, and the stock box', dock3183 && dock3183.path_label === 'Item 10x8x12 + 2in padding -> box 16x16x14 (cut from 16x16x16 stock)');
    var sixLb = B(6 * 16, { item_length: 12, item_width: 10, item_height: 8 });
    test('12x10x8 at 6 lb adds 4 inches and cuts only the height', sixLb && sixLb.length === 16 && sixLb.width === 16 && sixLb.height === 12 && sixLb.path_label === 'Item 12x10x8 + 4in padding -> box 16x16x12 (cut from 16x16x16 stock)');
    var decimalBox = B(2 * 16, { item_length: 20, item_width: 20, item_height: 19 });
    test('22x22x21.5 keeps the decimal in the stock label', decimalBox && decimalBox.box_name === '22x22x21 (from 22x22x21.5)' && decimalBox.height === 21);

    var fitCode = 'var selectBestBox = box.pick;\n' + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('boxVolumeOf') + '\n' + ex('tierBoxForOz') + '\n' + ex('boxFitWarning') + '\n' + ex('applyMeasuredBox') + '\n' + ex('rememberBoxPick') + '\n' + ex('boxEditBlocked') + '\n' + ex('titleClaimsWeight') + '\n' + ex('stripTitleFromMeasureText') + '\n' + ex('parseEnteredMeasure') + '\n' + ex('ensureEnteredMeasure') + '\n' + ex('recalculateDraftBox') + '\n' + ex('listingPhotosFromIntake') + '\n' + ex('intakeBlockReason') + '\nbox.warn = boxFitWarning; box.apply = applyMeasuredBox; box.block = intakeBlockReason; box.shots = listingPhotosFromIntake; box.recalc = recalculateDraftBox;';
    eval(fitCode);
    var light = box.warn({ lbs: 2, oz: 0 });
    test('a 2 lb item with no size would have shipped in the 15x12x10 weight-band box', light.ok === false && light.box === '15x12x10' && /15x12x10/.test(light.warning));
    var sized = box.warn({ lbs: 2, oz: 0, length: 6, width: 4, height: 2 });
    test('the same 2 lb item with a size gets the smallest box that fits', sized.ok === true && sized.box === '12x8x4' && sized.warning === '');
    var tooBig = box.warn({ lbs: 2, oz: 0, length: 6, width: 4, height: 2, box: '15x12x10' });
    test('typing the big box when a smaller one fits is flagged', tooBig.ok === false && /12x8x4/.test(tooBig.warning));
    var tier = { rawLbs: 2, rawOz: 0, finalLbs: 3, finalOz: 0, boxSize: '15x12x10' };
    var applied = box.apply(tier, { length: 6, width: 4, height: 2 });
    test('a measured size replaces the weight-band box on the tier', applied && tier.boxSize === '12x8x4' && tier.measured_box === true && tier.box_pick_label === 'Item 6x4x2 + 2in padding -> box 12x8x4 (cut from 12x8x8 stock)');
    var spokenTier = { rawLbs: 4, rawOz: 0, finalLbs: 5, finalOz: 0, boxSize: '15x12x10' };
    box.apply(spokenTier, { item_length: 10, item_width: 8, item_height: 4 });
    test('spoken weight stays the item weight and the packed weight follows the shared rule (4 lb + 1 lb = 5 lb)', spokenTier.rawLbs === 4 && spokenTier.rawOz === 0 && spokenTier.finalLbs === 5 && spokenTier.finalOz === 0);
    test('the scale shot does not count toward the 5 listing photos', box.shots(6) === 5 && box.shots(5) === 4);
    test('intake blocks short photos, a missing weight, and the big default box', /5 photos/.test(box.block({ photos: 5, lbs: 2 })) && /weight/.test(box.block({ photos: 6 })) && /15x12x10/.test(box.block({ photos: 6, lbs: 2 })) && box.block({ photos: 6, lbs: 2, length: 6, width: 4, height: 2 }) === '' && box.block({ photos: 6, lbs: 2, boxConfirmed: true }) === '');
    test('intake blocks an item over 20 lb packed until it is measured; an 18 lb item (packed 20 lb) is FedEx, not Heavy', /24x18x18/.test(box.block({ photos: 6, lbs: 20 })) && /over 20 lb/.test(box.block({ photos: 6, lbs: 18, oz: 1 })) && /22x13x15/.test(box.block({ photos: 6, lbs: 18 })) && !/over 20 lb/.test(box.block({ photos: 6, lbs: 18 })) && box.block({ photos: 6, lbs: 20, length: 19, width: 16, height: 4 }) === '' && box.block({ photos: 6, lbs: 20, boxConfirmed: true }) === '');
    var manualRec = {
      sku: 3181,
      entered_length: 19, entered_width: 16, entered_height: 4, entered_weight_lbs: 28,
      manual_package: { lbs: 28, oz: 0, length: 24, width: 20, height: 9 },
      shipping_tier: { rawLbs: 18, rawOz: 0, finalLbs: 21, finalOz: 0, boxSize: '24x18x18', shippingPolicyId: 272360974015 },
      listing: { title: 'Peavey', box_dimensions: '24x18x18', custom_sku: '3181' },
      meta: {}
    };
    manualRec.meta.shipping_tier = manualRec.shipping_tier;
    var keptManual = box.recalc(manualRec);
    test('an Actual Pkg saved by hand is not replaced', keptManual.ok === false && keptManual.kept === 'manual' && manualRec.manual_package.height === 9 && manualRec.listing.box_dimensions === '24x18x18');
    var flatDraft = {
      sku: 5001,
      entered_length: 8, entered_width: 6, entered_height: 3, entered_weight_lbs: 2,
      shipping_tier: { rawLbs: 2, rawOz: 0, finalLbs: 3, finalOz: 0, boxSize: '22x13x15', shippingPolicyId: 272423749015 },
      listing: { title: 'Flat', box_dimensions: '22x13x15', custom_sku: '5001' },
      meta: {}
    };
    flatDraft.meta.shipping_tier = flatDraft.shipping_tier;
    var redone = box.recalc(flatDraft);
    test('recalculate replaces a tall weight-band box for a 3 inch item', redone.ok === true && flatDraft.listing.box_dimensions === '12x8x5' && flatDraft.listing.box_pick_label === 'Item 8x6x3 + 2in padding -> box 12x8x5 (cut from 12x8x8 stock)' && flatDraft.shipping_tier.boxSize === '12x8x5');
    var handsOff = {
      sku: '3099',
      entered_length: 8, entered_width: 6, entered_height: 3, entered_weight_lbs: 2,
      shipping_tier: { rawLbs: 2, rawOz: 0, boxSize: '12x8x8' },
      listing: { title: 'Leave it', box_dimensions: '12x8x8', custom_sku: '3099-B1' },
      meta: {}
    };
    var prot = box.recalc(handsOff);
    test('3099-B1 is not recalculated', prot.ok === false && prot.kept === 'protected' && handsOff.listing.box_dimensions === '12x8x8');
    test('intake checks and the on-phone photo look are wired', has('function photoLook(canvas){') && has('Retake it now, while the item is in front of you.') && has('v.item_length = spokenSize.length') && has('meta.intake_weight'));
  } catch(e){
    test('selectBestBox functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// FedEx estimate allowances are 1 lb higher than they were. Ground Advantage (item weight
// 6 lb or less) and a weight typed in as the finished box are not.
section('FEDEX ESTIMATE PADDING — over 6 lb is 1 lb higher; 6 lb and under, and typed weights, are not');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = 'var testLevelPolicy = require("./xrt-test-level");\nvar MIN_THRESHOLD = 30;\n'
      + (content.match(/var STOCK_BOXES = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + (content.match(/const STANDARD_GA_BOXES\s*=[\s\S]*?;/) || [''])[0] + '\n'
      + (content.match(/const STANDARD_FEDEX_BOXES\s*=[\s\S]*?;/) || [''])[0] + '\n'
      + (content.match(/var POLY_MAILER_SPEC = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('_sorted3') + '\n' + ex('_fitsBox') + '\n' + ex('_pickBox') + '\n' + ex('_boxStr') + '\n'
      + ex('calcShipping') + '\n'
      + ex('shippingPolicyIdForOz') + '\n' + ex('calculateShippingTier') + '\n' + ex('shippingPolicyName') + '\n'
      + ex('selectBestBox') + '\n' + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('effectivePackage') + '\n' + ex('normalizeManualPackage') + '\n' + ex('effectiveShipping') + '\n'
      + ex('splitToLimit') + '\n' + ex('trimAspects') + '\n'
      + ex('sanitizeSpecificValue') + '\n' + ex('stripIllegalXmlChars') + '\n' + ex('stripExternalLinks') + '\n' + ex('finishBuyerCopy') + '\n' + ex('sanitizeListingData') + '\n'
      + (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('expandListingNumberWords') + '\n' + ex('listingCountFollowsMeasure') + '\n' + ex('firstExplicitAvailableQty') + '\n' + ex('parseListingCounts') + '\n'
      + ex('resolveListingCounts') + '\n' + ex('ensureLotInTitle') + '\n' + ex('ensureUnitPriceDescription') + '\n' + ex('applyLotSpecific') + '\n' + ex('priceForLot') + '\n' + ex('applyLotPrice') + '\n'
      + ex('voiceGradeConditionId') + '\n' + ex('buildCassiniTitle') + '\n' + ex('assembleVoiceRecordFromAI') + '\n'
      + ex('xmlEscape') + '\n' + ex('cdataSafe') + '\n' + ex('estimateShipCost') + '\n' + ex('buildItemSpecificsXml') + '\n' + ex('dropPlaceholderSpecifics') + '\n' + ex('buildAddItemXml') + '\n'
      + 'box.tier = calculateShippingTier; box.ship = calcShipping; box.pick = selectBestBox; box.name = shippingPolicyName;'
      + 'box.norm = normalizeManualPackage; box.eff = effectiveShipping; box.assemble = assembleVoiceRecordFromAI; box.xml = buildAddItemXml;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    function quiet(fn){ var prev = console.log; console.log = function(){}; try { return fn(); } finally { console.log = prev; } }
    var tier = function(lbs, oz){ return quiet(function(){ return box.tier(lbs, oz, 1); }); };
    var gaName = 'GA 6lbs or less';
    var fedexName = 'FedEx 6lbs or more';

    // Scale / photo path. 6 lb 12 oz used to pack to 8 lb (add 1 lb 4 oz, round up). It now packs to 9 lb.
    var fedex8 = tier(6, 12);
    test('(scale) an estimate that was 8 lb FedEx is now 9 lb', fedex8.finalLbs === 9 && fedex8.finalOz === 0 && box.name(fedex8.shippingPolicyId) === fedexName);
    // 4 lb 8 oz packs to exactly 5 lb on the unchanged Ground Advantage allowance.
    var ga5 = tier(4, 8);
    test('(scale) 4 lb 8 oz packs to 6 lb and stays Ground Advantage', ga5.finalLbs === 6 && ga5.finalOz === 0 && box.name(ga5.shippingPolicyId) === gaName);
    // 5 lb 8 oz packs to exactly 6 lb. Still Ground Advantage, still 6 lb.
    var ga6 = tier(5, 8);
    test('(scale) 5 lb 8 oz packs to 7 lb, which is over 6 lb packed, so FedEx', ga6.finalLbs === 7 && ga6.finalOz === 0 && box.name(ga6.shippingPolicyId) === fedexName);
    // The 6 lb line is the item weight, decided before the allowance. Exactly 6 lb 0 oz stays
    // Ground Advantage and keeps today's +8 oz round-up (7 lb). It does not take the FedEx allowance.
    var line = tier(6, 0);
    test('(scale) exactly 6 lb on the scale packs to 7 lb, so the band (judged on the packed weight) is FedEx', line.finalLbs === 7 && line.finalOz === 0 && box.name(line.shippingPolicyId) === fedexName);
    // One ounce over that line is already FedEx, so it gets the higher allowance (9 lb, was 8 lb).
    var justOver = tier(6, 1);
    test('(scale) 6 lb 1 oz is FedEx and packs to 9 lb (over 6 lb adds 2 lb)', justOver.finalLbs === 9 && justOver.finalOz === 0 && box.name(justOver.shippingPolicyId) === fedexName);
    // Heavy allowance is +3 lb (was +2). Leftover ounces still round up one more pound.
    var heavyExact = tier(19, 0);
    var heavyOz = tier(19, 1);
    var fed20 = tier(18, 0);
    var fed15 = tier(15, 0);
    test('(scale) Heavy is over 20 lb packed: 19 lb packs to 21 lb, 19 lb 1 oz packs to 22 lb', heavyExact.finalLbs === 21 && heavyExact.finalOz === 0 && heavyOz.finalLbs === 22 && heavyOz.finalOz === 0 && box.name(heavyExact.shippingPolicyId) === 'Heavy Calculated' && box.name(heavyOz.shippingPolicyId) === 'Heavy Calculated');
    test('(scale) a 15 lb to 20 lb packed item gets FedEx, not Heavy (15 lb packs to 17 lb, 18 lb packs to 20 lb)', fed15.finalLbs === 17 && fed20.finalLbs === 20 && box.name(fed15.shippingPolicyId) === fedexName && box.name(fed20.shippingPolicyId) === fedexName);

    // Spoken dimensions. The allowance is added to the item weight and leftover ounces are kept.
    // 7 lb + the old 1 lb was 8 lb; 7 lb + 2 lb is 9 lb.
    function spoken(lbs, oz, dims){
      return quiet(function(){
        var t = box.tier(lbs, oz, 2);
        var ai = { title: 'Acme Widget Used', grade: 'B', parts_repair: false, condition_box: 'Used.', description_html: '<p>Used.</p>', avg_sold_price: 40, suggested_price: 40, item_specifics: { Brand: 'Acme', Type: 'Widget' }, is_lot: false, lot_quantity: 1 };
        var hints = { grade: 'B', brand: 'Acme', product_type: 'Widget', includes: [], features: [], quantity: 1 };
        return box.assemble('2', 'A1', 1, 'acme widget grade B', hints, { lbs: lbs, oz: oz }, null, false, t, dims, ai);
      });
    }
    var dims = { item_length: 8, item_width: 6, item_height: 4 };
    var dimFedex = spoken(7, 0, dims);
    test('(dims) a 7 lb item estimates 9 lb FedEx (was 8 lb)', dimFedex.listing.listed_weight === 9 && dimFedex.shipping_tier.finalLbs === 9 && dimFedex.shipping_tier.finalOz === 0 && dimFedex.listing.shipping_policy === fedexName);
    var dim5 = spoken(4, 8, dims);
    test('(dims) 4 lb 8 oz packs to 6 lb and stays Ground Advantage', dim5.listing.listed_weight === 6 && dim5.shipping_tier.finalOz === 0 && dim5.listing.shipping_policy === gaName);
    var dim6 = spoken(5, 8, dims);
    test('(dims) 5 lb 8 oz packs to 7 lb, so FedEx', dim6.listing.listed_weight === 7 && dim6.shipping_tier.finalOz === 0 && dim6.listing.shipping_policy === fedexName);
    var dimLine = spoken(6, 0, dims);
    test('(dims) exactly 6 lb packs to 7 lb, so FedEx', dimLine.shipping_tier.finalLbs === 7 && dimLine.shipping_tier.finalOz === 0 && dimLine.listing.shipping_policy === fedexName);

    // Older fallback estimator, same bands.
    var oldFedex = box.ship(108, null, {});
    var oldGa = box.ship(72, null, {});
    var oldLine = box.ship(96, null, {});
    test('(fallback) the older estimator uses the shared packed-weight rule and band', oldFedex.listed_weight === 144 && oldFedex.shipping_policy === fedexName && oldGa.listed_weight === 96 && oldGa.shipping_policy === gaName && oldLine.listed_weight === 112 && oldLine.shipping_policy === fedexName);

    // Typed finished-box weight. No allowance and no round-up, including when an estimate exists beside it.
    function enteredXml(lbs, length, width, height){
      var norm = box.norm({ lbs: lbs, oz: 0, length: length, width: width, height: height });
      var rec = { sku: 9, manual_package: norm.value, shipping_tier: tier(8, 0), listing: { title: 'Packed box', suggested_price: 25, custom_sku: '9-A1', item_specifics: {} }, meta: { grade: 'B' } };
      var xml = quiet(function(){ return box.xml(rec, { categoryId: 293, pictureUrls: [], conditionId: 3000, policies: null }); });
      var shown = box.eff(rec);
      return { norm: norm, xml: xml, shown: shown };
    }
    var pack10 = enteredXml(10, 18, 14, 10);
    var pack4 = enteredXml(4, 12, 9, 6);
    test('(entered) a typed 10 lb packed box stays 10 lb', pack10.norm.ok && pack10.norm.value.lbs === 10 && pack10.norm.value.oz === 0 && pack10.shown.lbs === 10 && pack10.shown.oz === 0 && pack10.shown.manual === true && pack10.xml.indexOf('<WeightMajor unit="lbs">10</WeightMajor>') >= 0 && pack10.xml.indexOf('<WeightMinor unit="oz">0</WeightMinor>') >= 0 && pack10.xml.indexOf('<PackageLength unit="inches">18</PackageLength>') >= 0 && pack10.xml.indexOf('<PackageWidth unit="inches">14</PackageWidth>') >= 0 && pack10.xml.indexOf('<PackageDepth unit="inches">10</PackageDepth>') >= 0);
    test('(entered) a typed 4 lb packed box stays 4 lb', pack4.norm.ok && pack4.norm.value.lbs === 4 && pack4.norm.value.oz === 0 && pack4.shown.lbs === 4 && pack4.shown.oz === 0 && pack4.xml.indexOf('<WeightMajor unit="lbs">4</WeightMajor>') >= 0 && pack4.xml.indexOf('<WeightMinor unit="oz">0</WeightMinor>') >= 0 && pack4.xml.indexOf('<PackageLength unit="inches">12</PackageLength>') >= 0 && pack4.xml.indexOf('<PackageDepth unit="inches">6</PackageDepth>') >= 0);
  } catch(e){
    test('FedEx estimate padding functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// ── functional: full voice-submitted payload -> AddItem XML builder (pre-flight simulation) ──
// Simulates what createEbayListing actually sends after leaf-category resolution: build a
// voice-intake record with assembleVoiceRecordFromAI (same function the fast-submit background
// worker calls), attach a resolved leaf category ID (as resolveLeafCategoryFromTitle would), and
// run it through buildAddItemXml — the exact function that produces the AddItem request body.
section('VOICE INTAKE -> ADDITEM BUILDER (pre-flight simulation)');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = 'var testLevelPolicy = require("./xrt-test-level");\nvar MIN_THRESHOLD = 30;\n'
      + (content.match(/var POLY_MAILER_SPEC = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var STOCK_BOXES = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + (content.match(/var CATEGORY_REQUIRED_ASPECTS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var KNOWN_MODEL_SPECS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var GENERIC_SPEC_FALLBACKS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('splitToLimit') + '\n' + ex('trimAspects') + '\n'
      + ex('shippingPolicyIdForOz') + '\n' + ex('calculateShippingTier') + '\n' + ex('shippingPolicyName') + '\n' + ex('calcShipping') + '\n'
      + ex('selectBestBox') + '\n'
      + ex('lookupKnownModelSpecs') + '\n' + ex('autoFillRequiredSpecifics') + '\n'
      + ex('sanitizeSpecificValue') + '\n' + ex('stripIllegalXmlChars') + '\n' + ex('stripExternalLinks') + '\n' + ex('finishBuyerCopy') + '\n' + ex('sanitizeListingData') + '\n'
      + (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('expandListingNumberWords') + '\n' + ex('listingCountFollowsMeasure') + '\n' + ex('firstExplicitAvailableQty') + '\n' + ex('parseListingCounts') + '\n'
      + ex('resolveListingCounts') + '\n' + ex('ensureLotInTitle') + '\n' + ex('ensureUnitPriceDescription') + '\n' + ex('applyLotSpecific') + '\n' + ex('priceForLot') + '\n' + ex('applyLotPrice') + '\n'
      + ex('voiceGradeConditionId') + '\n' + ex('buildCassiniTitle') + '\n' + ex('assembleVoiceRecordFromAI') + '\n'
      + ex('xmlEscape') + '\n' + ex('cdataSafe') + '\n' + ex('conditionIdForCategory') + '\n'
      + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('effectivePackage') + '\n'
      + ex('estimateShipCost') + '\n' + ex('buildItemSpecificsXml') + '\n' + ex('dropPlaceholderSpecifics') + '\n' + ex('buildAddItemXml') + '\n'
      + 'box.assemble = assembleVoiceRecordFromAI; box.buildXml = buildAddItemXml; box.tier = calculateShippingTier; box.selectBestBox = selectBestBox; box.autoFill = autoFillRequiredSpecifics; box.sanitizeValue = sanitizeSpecificValue;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    // Simulates uploadAllPhotos(): one CDN-style URL per record.outputPhotos stem, in order —
    // outputPhotos already excludes the scale/weight photo (assembleVoiceRecordFromAI rule).
    function simulatePictureUrls(record){
      return (record.outputPhotos || []).map(function(stem){ return 'https://i.ebayimg.com/00/s/' + stem + '.jpg'; });
    }

    // ── Zebra P4T thermal label printer — saved=4 photos, photo_4 is the scale photo ──
    var zTier = box.tier(3, 2, 601);
    var zVision = { item_name: 'Zebra P4T Direct Thermal Label Printer', brand: 'Zebra', model: 'P4T', category: 'Label Printers', includes: 'AC power adapter', condition_notes: 'light scuffing on case' };
    var zPvHints = { grade: 'B', power_test: 'Pass', brand: 'Zebra', model: 'P4T', product_type: 'Label Printer', includes: ['power adapter'], features: [], quantity: 1 };
    var zAiData = { title: 'Zebra P4T Direct Thermal Label Printer - Tested', grade: 'B', parts_repair: false,
      condition_box: 'Light scuffing on case. Powers on and prints test label. AC adapter included.',
      description_html: '<h3>Overview</h3><p>Zebra P4T label printer.</p>',
      avg_sold_price: 62, price_low: 45, price_high: 78, suggested_price: 58, accept_price: 46, decline_price: 35,
      item_specifics: { Brand: 'Zebra', Model: 'P4T', Type: 'Label Printer' }, is_lot: false, lot_quantity: 1 };
    var zRecord = box.assemble('601', 'A3', 4, 'zebra p forty printer grade B powers on prints test label', zPvHints, { lbs: 3, oz: 2 }, 4, false, zTier, zVision, zAiData);
    // Simulate the pre-flight leaf resolution (Error [87] prevention) that runs before this write —
    // 175677 = Label/Thermal Printers, a real eBay leaf category.
    zRecord.listing.category_id = 175677; zRecord.listing.primary_category_id = 175677; zRecord.meta.category_name = 'Label/Thermal Printers';
    var zXml = box.buildXml(zRecord, { categoryId: zRecord.listing.category_id, pictureUrls: simulatePictureUrls(zRecord), conditionId: null, policies: null });

    test('(zebra) leaf category resolved in AddItem XML', zXml.indexOf('<PrimaryCategory><CategoryID>175677</CategoryID></PrimaryCategory>') >= 0);
    test('(zebra) price formatted correctly',              zXml.indexOf('<StartPrice currencyID="USD">58</StartPrice>') >= 0);
    test('(zebra) custom SKU matches [SKU]-[SHELF]',        zXml.indexOf('<SKU>601-A3</SKU>') >= 0 && zRecord.listing.custom_sku === '601-A3');
    test('(zebra) scale photo stripped from listing images', zRecord.outputPhotos.indexOf('photo_4') < 0 && zRecord.outputPhotos.length === 3 && zXml.indexOf('photo_4') < 0);
    test('(zebra) three non-scale photos uploaded',         (zXml.match(/<PictureURL>/g) || []).length === 3);

    // ── Same Zebra printer, but the seller SPOKE dimensions. 9 lb is over 6 lb, so
    // 18x9x8 plus 4 inches is 22x13x12. 22x13x15 cuts only the height. AddItem must send 12, never the stock 15.
    var zTierCut = box.tier(9, 6, 604); // 150oz total
    var zVisionCut = { item_name: 'Zebra P4T Direct Thermal Label Printer', brand: 'Zebra', model: 'P4T', category: 'Label Printers', includes: 'AC power adapter', condition_notes: 'light scuffing on case', item_length: 18, item_width: 9, item_height: 8 };
    var zRecordCut = box.assemble('604', 'A3', 4, 'zebra p forty printer 18 by 9 by 8 grade B powers on prints test label', zPvHints, { lbs: 9, oz: 6 }, 4, false, zTierCut, zVisionCut, zAiData);
    zRecordCut.listing.category_id = 175677; zRecordCut.listing.primary_category_id = 175677;
    var zXmlCut = box.buildXml(zRecordCut, { categoryId: zRecordCut.listing.category_id, pictureUrls: simulatePictureUrls(zRecordCut), conditionId: null, policies: null });

    test('(zebra cut-down) package_height is the cut-down height, not stock', zRecordCut.listing.package_height === 12);
    test('(zebra cut-down) package_length/width match the stock box footprint', zRecordCut.listing.package_length === 22 && zRecordCut.listing.package_width === 13);
    test('(zebra cut-down) selected_box leads with cut-down dims',   zRecordCut.listing.selected_box === '22x13x12 (from 22x13x15)');
    test('(zebra cut-down) the card says which path was used', zRecordCut.listing.box_pick_label === 'Item 18x9x8 + 4in padding -> box 22x13x12 (cut from 22x13x15 stock)');
    test('(zebra cut-down) box_dimensions is the clean cut-down triple', zRecordCut.listing.box_dimensions === '22x13x12');
    test('(zebra cut-down) AddItem XML PackageDepth uses cut-down 12, never stock 15', zXmlCut.indexOf('<PackageDepth unit="inches">12</PackageDepth>') >= 0 && zXmlCut.indexOf('<PackageDepth unit="inches">15</PackageDepth>') < 0);
    test('(zebra cut-down) AddItem XML PackageLength/Width match footprint', zXmlCut.indexOf('<PackageLength unit="inches">22</PackageLength>') >= 0 && zXmlCut.indexOf('<PackageWidth unit="inches">13</PackageWidth>') >= 0);

    // ── Nintendo Switch OLED console — saved=6 photos, photo_6 is the scale photo ──
    var nTier = box.tier(2, 4, 602);
    var nVision = { item_name: 'Nintendo Switch OLED Console', brand: 'Nintendo', model: 'UTL-001', category: 'Video Game Consoles', includes: 'dock, HDMI cable, one Joy-Con', condition_notes: 'screen has minor scratches' };
    var nPvHints = { grade: 'C', power_test: 'Pass', brand: 'Nintendo', model: 'UTL-001', product_type: 'Game Console', includes: ['dock', 'HDMI cable'], features: [], quantity: 1 };
    var nAiData = { title: 'Nintendo Switch OLED Console UTL-001 with Dock - For Parts Missing Joy-Con', grade: 'C', parts_repair: false,
      condition_box: 'Screen has minor scratches. Powers on and boots to home menu. Dock and HDMI cable included; only one Joy-Con included.',
      description_html: '<h3>Overview</h3><p>Nintendo Switch OLED console.</p>',
      avg_sold_price: 145, price_low: 110, price_high: 175, suggested_price: 139.99, accept_price: 120, decline_price: 95,
      item_specifics: { Brand: 'Nintendo', Model: 'UTL-001', Console: 'Nintendo Switch' }, is_lot: false, lot_quantity: 1 };
    var nRecord = box.assemble('602', 'C1', 6, 'nintendo utah zero zero one switch grade C powers on boots to home menu missing one joy con', nPvHints, { lbs: 2, oz: 4 }, 6, false, nTier, nVision, nAiData);
    // 139971 = Video Game Consoles, a real eBay leaf category (per spec example).
    nRecord.listing.category_id = 139971; nRecord.listing.primary_category_id = 139971; nRecord.meta.category_name = 'Video Game Consoles';
    var nXml = box.buildXml(nRecord, { categoryId: nRecord.listing.category_id, pictureUrls: simulatePictureUrls(nRecord), conditionId: null, policies: null });

    test('(nintendo) leaf category resolved in AddItem XML', nXml.indexOf('<PrimaryCategory><CategoryID>139971</CategoryID></PrimaryCategory>') >= 0);
    test('(nintendo) price formatted correctly (decimal preserved)', nXml.indexOf('<StartPrice currencyID="USD">139.99</StartPrice>') >= 0);
    test('(nintendo) custom SKU matches [SKU]-[SHELF]',      nXml.indexOf('<SKU>602-C1</SKU>') >= 0 && nRecord.listing.custom_sku === '602-C1');
    test('(nintendo) scale photo stripped from listing images', nRecord.outputPhotos.indexOf('photo_6') < 0 && nRecord.outputPhotos.length === 5 && nXml.indexOf('photo_6') < 0);
    test('(nintendo) five non-scale photos uploaded',        (nXml.match(/<PictureURL>/g) || []).length === 5);

    function voiceBlob(rec){ return [rec.listing.title, rec.listing.condition_box, rec.listing.description_html].join('\n'); }
    var nosAi = { title: 'HP 55X CE255XC Black High Yield Toner Cartridge', grade: 'B', parts_repair: false,
      condition_box: 'Unused and untested. No functionality testing was performed.',
      description_html: '<h3>Overview</h3><p>HP 55X toner.</p><h3>Testing Notes</h3><p>No testing was performed.</p>',
      avg_sold_price: 48, suggested_price: 48, item_specifics: { Brand: 'HP', Model: 'CE255XC', Type: 'Toner' } };
    var nosRec = box.assemble('3096', 'B1', 2, 'new old stock. Box has wear.', { grade: '', power_test: '', brand: 'HP', model: 'CE255XC', product_type: 'Toner', includes: [], features: [], quantity: 1 }, null, null, false, box.tier(1, 0, 3096), { item_name: 'HP 55X CE255XC toner', brand: 'HP', model: 'CE255XC' }, nosAi);
    test('(nos) new old stock with box wear is New 1000', nosRec.listing.condition_id === 1000);
    test('(nos) title includes Sealed within 80 characters', /\bSealed\b/.test(nosRec.listing.title) && nosRec.listing.title.length <= 80);
    test('(nos) says factory sealed and shelf wear, with no untested wording', /factory sealed/i.test(nosRec.listing.condition_box) && /shelf wear/i.test(nosRec.listing.condition_box) && !/\buntested\b|\bnot tested\b|\bno testing was performed\b|\bno functionality testing\b/i.test(voiceBlob(nosRec)));
    var openRec = box.assemble('3112', 'E3', 2, 'new open box', { grade: '', power_test: '', brand: 'EVGA', product_type: 'Cooler', includes: [], features: [], quantity: 1 }, null, null, false, box.tier(1, 0, 3112), { brand: 'EVGA' }, { title: 'EVGA CPU Cooler New', grade: 'A', parts_repair: false, condition_box: 'New, unused and untested.', description_html: '<h3>Testing Notes</h3><p>No functionality testing was performed.</p>', avg_sold_price: 30, suggested_price: 30, item_specifics: { Brand: 'EVGA', Type: 'Cooler' } });
    test('(open box) new open box is New other 1500', openRec.listing.condition_id === 1500);
    test('(open box) no untested wording', !/\buntested\b|\bno functionality testing\b|\bno testing was performed\b/i.test(voiceBlob(openRec)));
    var sealedOnly = box.assemble('3099', 'B1', 1, 'sealed', { grade: '', brand: 'HP', product_type: 'Toner', includes: [], features: [], quantity: 1 }, null, null, false, box.tier(1, 0, 3099), { brand: 'HP' }, { title: 'HP 410A Toner', grade: 'B', condition_box: 'untested', description_html: '<p>untested</p>', avg_sold_price: 40, suggested_price: 40, item_specifics: { Brand: 'HP' } });
    test('(sealed) the word sealed is New 1000', sealedOnly.listing.condition_id === 1000 && /\bSealed\b/.test(sealedOnly.listing.title) && !/untested/i.test(voiceBlob(sealedOnly)));
    var usedRec = box.assemble('4001', 'A1', 1, 'used, untested, scratches on the bezel', { grade: '', brand: 'Dell', product_type: 'Monitor', includes: [], features: [], quantity: 1 }, null, null, false, box.tier(1, 0, 4001), { brand: 'Dell' }, { title: 'Dell Monitor', grade: 'B', condition_box: 'Scratches on the bezel. Untested.', description_html: '<p>Untested. Sold as-is.</p>', avg_sold_price: 40, suggested_price: 40, item_specifics: { Brand: 'Dell' } });
    test('(used) untested notes stay Used and keep the wording', usedRec.listing.condition_id === 3000 && /not tested/i.test(usedRec.listing.condition_box) && /untested/i.test(usedRec.listing.description_html));   // CHANGED ON PURPOSE (test level): Used + Not tested says "Not tested." in the condition box
    var spoken = box.assemble('4002', 'A1', 1, 'grade B light scratches', { grade: 'B', brand: 'Dell', product_type: 'Laptop', includes: [], features: [], quantity: 1 }, null, null, false, box.tier(1, 0, 4002), { brand: 'Dell' }, { title: 'Dell Laptop', grade: 'A', condition_box: 'Nice.', description_html: '<p>Nice.</p>', avg_sold_price: 40, suggested_price: 40, item_specifics: {} });
    test('(grade) a spoken grade B wins over an AI grade of A', spoken.listing.condition_id === 3000 && spoken.meta.grade_explicit === true);
  } catch(e){
    test('voice -> AddItem builder functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// ── functional: Category 177 (PC Laptops & Netbooks) required-specifics auto-fill + Error 240
// sanitizer, real SKU 2649 (Panasonic Toughbook CF-52, single unit) and a synthetic parts lot ──
section('CATEGORY 177 ITEM SPECIFICS AUTO-FILL + ERROR 240 SANITIZER');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = 'var testLevelPolicy = require("./xrt-test-level");\nvar MIN_THRESHOLD = 30;\n'
      + (content.match(/var CATEGORY_REQUIRED_ASPECTS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var KNOWN_MODEL_SPECS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var GENERIC_SPEC_FALLBACKS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('splitToLimit') + '\n' + ex('trimAspects') + '\n'
      + ex('shippingPolicyIdForOz') + '\n' + ex('calculateShippingTier') + '\n' + ex('shippingPolicyName') + '\n' + ex('calcShipping') + '\n' + ex('selectBestBox') + '\n'
      + ex('lookupKnownModelSpecs') + '\n' + ex('autoFillRequiredSpecifics') + '\n'
      + ex('sanitizeSpecificValue') + '\n' + ex('stripIllegalXmlChars') + '\n' + ex('stripExternalLinks') + '\n' + ex('finishBuyerCopy') + '\n' + ex('sanitizeListingData') + '\n'
      + (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ex('expandListingNumberWords') + '\n' + ex('listingCountFollowsMeasure') + '\n' + ex('firstExplicitAvailableQty') + '\n' + ex('parseListingCounts') + '\n'
      + ex('resolveListingCounts') + '\n' + ex('ensureLotInTitle') + '\n' + ex('ensureUnitPriceDescription') + '\n' + ex('applyLotSpecific') + '\n' + ex('priceForLot') + '\n' + ex('applyLotPrice') + '\n'
      + ex('voiceGradeConditionId') + '\n' + ex('buildCassiniTitle') + '\n' + ex('assembleVoiceRecordFromAI') + '\n'
      + ex('xmlEscape') + '\n' + ex('cdataSafe') + '\n' + ex('conditionIdForCategory') + '\n'
      + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('effectivePackage') + '\n'
      + ex('estimateShipCost') + '\n' + ex('buildItemSpecificsXml') + '\n' + ex('dropPlaceholderSpecifics') + '\n' + ex('buildAddItemXml') + '\n'
      + 'box.assemble = assembleVoiceRecordFromAI; box.buildXml = buildAddItemXml; box.tier = calculateShippingTier; box.sanitizeValue = sanitizeSpecificValue; box.stripControl = stripIllegalXmlChars; box.stripLinks = stripExternalLinks; box.priceForLot = priceForLot;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    function simulatePictureUrls(record){ return (record.outputPhotos || []).map(function(stem){ return 'https://i.ebayimg.com/00/s/' + stem + '.jpg'; }); }

    // ── SKU 2649 — single-unit Panasonic Toughbook CF-52, "FOR PARTS", Screen Size/Processor
    // never extracted by the AI (mirrors the real failure) ──
    var cfTier = box.tier(21, 4.6, 2649);
    var cfVision = { item_name: 'Panasonic Toughbook CF-52 Laptop', brand: 'Panasonic', model: 'CF-52', category: 'Notebook/Laptop', includes: 'AC adapter', condition_notes: 'heavy wear, does not power on' };
    var cfPvHints = { grade: 'D', power_test: 'Fail', brand: 'Panasonic', model: 'CF-52', product_type: 'Laptop', includes: [], features: [], quantity: 1 };
    var cfAiData = { title: 'Panasonic Toughbook CF-52 Laptop Intel Core 2 Duo 2.26GHz 2GB RAM FOR PARTS', grade: 'D', parts_repair: true,
      condition_box: 'Heavy cosmetic wear. Does not power on. Sold for parts or repair only.',
      description_html: '<h3>Overview</h3><p>Panasonic Toughbook CF-52, for parts.</p>',
      avg_sold_price: 60, price_low: 40, price_high: 80, suggested_price: 60, accept_price: 55, decline_price: 35,
      item_specifics: { Brand: 'Panasonic', Model: 'CF-52', Type: 'Notebook/Laptop' }, is_lot: false, lot_quantity: 1 }; // no Screen Size / Processor — the real bug
    var cfRecord = box.assemble('2649', 'E3', 25, 'panasonic toughbook cf fifty two for parts does not power on', cfPvHints, { lbs: 21, oz: 4.6 }, 25, false, cfTier, cfVision, cfAiData);
    cfRecord.listing.category_id = 177; cfRecord.listing.primary_category_id = 177; cfRecord.meta.category_name = 'PC Laptops & Netbooks';
    var cfXml = box.buildXml(cfRecord, { categoryId: cfRecord.listing.category_id, pictureUrls: simulatePictureUrls(cfRecord), conditionId: null, policies: null });

    test('(SKU 2649) Screen Size auto-filled from known-model knowledge', cfRecord.listing.item_specifics['Screen Size'] === '15.4 in');
    test('(SKU 2649) Processor auto-filled from known-model knowledge',   cfRecord.listing.item_specifics['Processor'] === 'Intel Core 2 Duo');
    test('(SKU 2649) RAM Size still auto-filled even with no model match', !!cfRecord.listing.item_specifics['RAM Size']);
    test('(SKU 2649) Storage Type OR-group satisfied (no false-missing)', !!cfRecord.listing.item_specifics['Storage Type'] || !!cfRecord.listing.item_specifics['SSD Capacity'] || !!cfRecord.listing.item_specifics['Hard Drive Capacity']);
    test('(SKU 2649) AddItem XML actually carries Screen Size 15.4 in', cfXml.indexOf('<Value>15.4 in</Value>') >= 0);
    test('(SKU 2649) AddItem XML actually carries Processor value',     cfXml.indexOf('<Value>Intel Core 2 Duo</Value>') >= 0);
    test('(SKU 2649) leaf category 177 in AddItem XML',                 cfXml.indexOf('<PrimaryCategory><CategoryID>177</CategoryID></PrimaryCategory>') >= 0);

    // ── synthetic multi-unit PARTS LOT — same model, but a lot must NOT get a single per-unit
    // known-model guess (units may differ); "See Description" is used instead ──
    var lotTier = box.tier(60, 0, 2650);
    var lotVision = { item_name: 'Panasonic Toughbook CF-52 Laptops', brand: 'Panasonic', model: 'CF-52', category: 'Notebook/Laptop', includes: '', condition_notes: 'mixed cosmetic wear across units' };
    var lotPvHints = { grade: 'D', power_test: 'Fail', brand: 'Panasonic', model: 'CF-52', product_type: 'Laptop', includes: [], features: [], quantity: 3 };
    var lotAiData = { title: 'LOT OF 3: Lot of 3 Panasonic Toughbook CF-52 Laptops For Parts or Repair', grade: 'D', parts_repair: true,
      condition_box: 'Lot of 3 units, mixed cosmetic wear, sold for parts or repair only, untested individually.',
      description_html: '<h3>Overview</h3><p>Lot of 3 Panasonic Toughbook CF-52 laptops.</p>',
      avg_sold_price: 90, price_low: 70, price_high: 120, suggested_price: 90, accept_price: 80, decline_price: 55,
      item_specifics: { Brand: 'Panasonic', Model: 'CF-52', Type: 'Notebook/Laptop' }, is_lot: true, lot_quantity: 3 };
    var lotRecord = box.assemble('2651', 'E3', 10, 'lot of three panasonic toughbook cf fifty two for parts', lotPvHints, { lbs: 60, oz: 0 }, 10, false, lotTier, lotVision, lotAiData);
    lotRecord.listing.category_id = 177; lotRecord.listing.primary_category_id = 177;
    var lotXml = box.buildXml(lotRecord, { categoryId: lotRecord.listing.category_id, pictureUrls: simulatePictureUrls(lotRecord), conditionId: null, policies: null });

    test('(parts lot) lot of three is one listing, eBay quantity 1', lotRecord.quantity === 1 && lotRecord.listing.is_lot === true && lotRecord.listing.lot_quantity === 3);
    test('(parts lot) Screen Size falls back to "See Description", not a single guessed size', lotRecord.listing.item_specifics['Screen Size'] === 'See Description');
    test('(parts lot) Processor falls back to "See Description" for the same reason',          lotRecord.listing.item_specifics['Processor'] === 'See Description');
    test('(parts lot) AddItem XML Quantity stays 1 for a lot',      lotXml.indexOf('<Quantity>1</Quantity>') >= 0);
    test('(parts lot) single-unit comp is not the lot price', lotRecord.listing.suggested_price === 243 && /Per-unit median \$90/.test(lotRecord.listing.price_note));
    var lotComp = box.priceForLot({ lotQty: 2, lotCompMedian: 100, unitMedian: 60 });
    test('(lot price) lot comps used, a bit under the median', lotComp && lotComp.basis === 'lot_comps' && lotComp.suggested_price === 95 && lotComp.avg_sold_price === 100 && /lot comps/.test(lotComp.price_note));
    var unitMath = box.priceForLot({ lotQty: 3, lotCompMedian: 0, unitMedian: 40 });
    test('(lot price) otherwise per-unit median x lot size, 10% off', unitMath && unitMath.basis === 'unit_x_lot' && unitMath.suggested_price === 108 && /\$40 × 3 = \$120/.test(unitMath.price_note) && /10% bundle discount = \$108/.test(unitMath.price_note));
    test('(lot price) a single unit is left alone', box.priceForLot({ lotQty: 1, unitMedian: 40 }) === null);
    test('(round 4) a drafting placeholder (See Description) is never sent to eBay', lotXml.indexOf('<Value>See Description</Value>') < 0 && lotXml.indexOf('Not Specified') < 0);

    // ── Universal Value Sanitizer — SKU 2647-style "HDD (Not Included)" / "Not Included" values ──
    var errTier = box.tier(8, 10.5, 2647);
    var errVision = { item_name: 'Panasonic Toughbook CF-31 Laptop', brand: 'Panasonic', model: 'CF-31WLEHLM', category: 'Notebook/Laptop', includes: 'AC adapter', condition_notes: 'light scuffing' };
    var errPvHints = { grade: 'B', power_test: 'Pass', brand: 'Panasonic', model: 'CF-31WLEHLM', product_type: 'Laptop', includes: ['AC adapter'], features: [], quantity: 1 };
    var errAiData = { title: 'Panasonic Toughbook CF-31 CF-31WLEHLM i5-3340M 4GB RAM Rugged Laptop w/ Charger', grade: 'B', parts_repair: false,
      condition_box: 'Light scuffing on case. Powers on and boots. AC adapter included; no hard drive installed.',
      description_html: '<h3>Overview</h3><p>Panasonic Toughbook CF-31, rugged laptop.</p>',
      avg_sold_price: 240, price_low: 180, price_high: 300, suggested_price: 240, accept_price: 200, decline_price: 150,
      item_specifics: { Brand: 'Panasonic', Model: 'CF-31WLEHLM', Type: 'Notebook/Laptop', Processor: 'Intel Core i5 3rd Gen', 'RAM Size': '4 GB',
        'Screen Size': '13.1 in', 'Operating System': 'Not Included', 'Storage Type': 'HDD (Not Included)', Color: 'Silver' },
      is_lot: false, lot_quantity: 1 };
    var errRecord = box.assemble('2647', 'G2', 8, 'panasonic toughbook cf thirty one rugged laptop with charger', errPvHints, { lbs: 8, oz: 10.5 }, 8, false, errTier, errVision, errAiData);
    errRecord.listing.category_id = 177; errRecord.listing.primary_category_id = 177;
    var errXml = box.buildXml(errRecord, { categoryId: errRecord.listing.category_id, pictureUrls: simulatePictureUrls(errRecord), conditionId: null, policies: null });

    test('(SKU 2647) "HDD (Not Included)" sanitized to clean "HDD"', errRecord.listing.item_specifics['Storage Type'] === 'HDD');
    test('(SKU 2647) Operating System "Not Included" left as the correct eBay value', errRecord.listing.item_specifics['Operating System'] === 'Not Included');
    test('(SKU 2647) AddItem XML never contains the raw "(Not Included)" phrase', errXml.indexOf('(Not Included)') < 0);
    test('(SKU 2647) AddItem XML carries the clean Storage Type value', errXml.indexOf('<Value>HDD</Value>') >= 0);
    test('(SKU 2647) AddItem XML carries Operating System correctly',  errXml.indexOf('<Value>Not Included</Value>') >= 0);
    test('(SKU 2647) title w/ shorthand survives XML-safe and unmangled', errXml.indexOf('w/ Charger') >= 0);
    test('(SKU 2647) leaf category 177 in AddItem XML', errXml.indexOf('<PrimaryCategory><CategoryID>177</CategoryID></PrimaryCategory>') >= 0);

    // ── sanitizeSpecificValue direct unit checks (a few more patterns than the end-to-end cases above) ──
    test('(sanitize) "SSD (Not Installed)"-style pattern also cleaned', box.sanitizeValue('Storage Type', 'SSD (Not Installed)') === 'SSD');
    test('(sanitize) bare "Not Included" on a non-OS field becomes "None"', box.sanitizeValue('Battery', 'Not Included') === 'None');
    test('(sanitize) ordinary values pass through unchanged', box.sanitizeValue('Color', 'Silver') === 'Silver');

    // ── control-character stripping (illegal XML bytes from a garbled transcript/OCR pass) ──
    var dirty = 'Silver\x07Case';
    test('(sanitize) illegal control characters stripped',        box.stripControl(dirty) === 'SilverCase');
    test('(sanitize) tab/newline/CR are NOT stripped (legal XML whitespace)', box.stripControl('Line1\tLine2\nLine3\r') === 'Line1\tLine2\nLine3\r');

    // ── external links / citations (the ACTUAL confirmed live Error 240 trigger for SKU 2647 — a
    // Google-Search-grounded response cited its sources as markdown links directly in the HTML) ──
    var realCf31Snippet = '<li><strong>Construction:</strong> Rugged, MIL-STD-810G, MIL-STD-461F & IP65 certified [officedepot.com](https://www.officedepot.com/a/products/419619/Panasonic-Toughbook-31-CF-31WALEHLM-131/), [newegg.com](https://www.newegg.com/panasonic-toughbook-13-1-xga-touch-screen-2-40ghz-4gb-memory-160gb-hdd-black/p/1TS-000H-00EZ7), [barcodediscount.com](https://www.barcodediscount.com/catalog/panasonic/part-cf-31sbleb1m.htm)</li>';
    var cleanedSnippet = box.stripLinks(realCf31Snippet);
    // VERIFIED LIVE against the real SKU 2647: keeping the anchor text ("officedepot.com" as plain
    // text) still triggered Error 240 — eBay's filter also flags plain-text competitor-site mentions,
    // not only clickable links. So the whole citation is dropped, domain name included, not de-linked.
    test('(links) real SKU 2647 citation snippet has no URLs left', !/https?:\/\//.test(cleanedSnippet));
    test('(links) citation domain names are dropped entirely, not just de-linked', !/officedepot\.com/.test(cleanedSnippet) && !/newegg\.com/.test(cleanedSnippet) && !/barcodediscount\.com/.test(cleanedSnippet));
    test('(links) surrounding sentence survives intact',            /MIL-STD-810G, MIL-STD-461F & IP65 certified/.test(cleanedSnippet));
    test('(links) citation cluster leaves no double-comma/space debris', cleanedSnippet === '<li><strong>Construction:</strong> Rugged, MIL-STD-810G, MIL-STD-461F & IP65 certified</li>');
    test('(links) real HTML <a> tags dropped entirely, not just unwrapped', box.stripLinks('See <a href="https://example.com/x">the spec sheet</a> for details.') === 'See for details.');
    test('(links) bare URL with no markdown/anchor also removed',   box.stripLinks('Source: https://example.com/foo?bar=1 confirmed.') === 'Source: confirmed.');
    test('(links) plain text with no links passes through unchanged', box.stripLinks('Powers on and boots to BIOS.') === 'Powers on and boots to BIOS.');

    // ── end-to-end: buildAddItemXml never contains a link OR a citation domain name, using the
    // real SKU 2647 description ──
    var linkyRecord = { sku: '2647', listing: { title: 'Panasonic Toughbook CF-31 w/ Charger', category_id: 177, suggested_price: 240, custom_sku: '2647-G2',
      description_html: '<h3>Overview</h3><p>Rugged laptop.</p><h3>Specifications</h3><ul>' + realCf31Snippet + '</ul>', item_specifics: {} }, meta: { grade: 'B' } };
    var linkyXml = box.buildXml(linkyRecord, { categoryId: 177, pictureUrls: [], conditionId: null, policies: null });
    test('(links) buildAddItemXml output contains no http(s) URLs at all', !/https?:\/\//.test(linkyXml));
    test('(links) buildAddItemXml output contains no citation domain names', !/officedepot\.com/.test(linkyXml) && !/newegg\.com/.test(linkyXml) && !/barcodediscount\.com/.test(linkyXml));

    // ── SECOND root cause, also confirmed live on SKU 2647: a record already partially cleaned by
    // an OLDER deploy of this sanitizer (markdown syntax stripped, bare domain name left behind and
    // persisted to disk) has no "[text](url)" pattern left to match — must also catch bare citation
    // debris with no link syntax at all, or a previously-mangled record can never actually clean up.
    var alreadyMangled = '<li><strong>Construction:</strong> Rugged, MIL-STD-810G, MIL-STD-461F & IP65 certified officedepot.com, newegg.com, barcodediscount.com</li>'
      + '<li><strong>Ports:</strong> Ethernet (RJ-45), HDMI, USB 2.0 (specific quantities not visible but generally present on this model) officedepot.com, barcodediscount.com</li>'
      + '<li><strong>Wireless LAN:</strong> IEEE 802.11a/b/g/n officedepot.com</li>';
    var cleanedMangled = box.stripLinks(alreadyMangled);
    test('(links) bare leftover domain-name citations (no brackets/URL) also removed', !/officedepot\.com/.test(cleanedMangled) && !/newegg\.com/.test(cleanedMangled) && !/barcodediscount\.com/.test(cleanedMangled));
    test('(links) surrounding facts survive the bare-domain cleanup intact', cleanedMangled === '<li><strong>Construction:</strong> Rugged, MIL-STD-810G, MIL-STD-461F & IP65 certified</li><li><strong>Ports:</strong> Ethernet (RJ-45), HDMI, USB 2.0 (specific quantities not visible but generally present on this model)</li><li><strong>Wireless LAN:</strong> IEEE 802.11a/b/g/n</li>');
    test('(links) a legitimate mid-sentence word is not mistaken for a domain', box.stripLinks('The laptop.com screen displays clearly and the specs continue after this point.') === 'The laptop.com screen displays clearly and the specs continue after this point.');
  } catch(e){
    test('category 177 auto-fill + sanitizer functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// ── functional: sanitizeTitleForCategoryQuery + resolveLeafCategoryFromTitle query priority ──
// Proves the sanitizer really strips the exact noise the spec calls out (grade words, "w/",
// "Tested", a long part number) and proves resolveLeafCategoryFromTitle tries Clean Core first,
// then Sanitized Title, then Brand+Type — stubbing getSuggestedCategory/getCategoryFeatures so
// this runs with no network, deterministically choosing which attempt "wins".
section('CLEAN QUERY functional behavior (no network)');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = ex('sanitizeTitleForCategoryQuery') + '\n'
      + 'box.sanitize = sanitizeTitleForCategoryQuery;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;
    var S = box.sanitize;

    var zebraTitle = 'Zebra P4T Direct Thermal Label Printer w/ Power Adapter P4D-0UJ10000-00 Grade B Tested';
    var zClean = S(zebraTitle);
    test('(sanitize) strips "w/ Power Adapter" phrase marker', zClean.toLowerCase().indexOf('w/') < 0);
    test('(sanitize) strips long part number P4D-0UJ10000-00', zClean.indexOf('0UJ10000') < 0);
    test('(sanitize) strips "Grade B"',                        !/grade b/i.test(zClean));
    test('(sanitize) strips "Tested"',                         !/\btested\b/i.test(zClean));
    test('(sanitize) keeps short model number P4T',            /\bP4T\b/.test(zClean));
    test('(sanitize) keeps brand and product words',           /Zebra/.test(zClean) && /Label/i.test(zClean) && /Printer/i.test(zClean));

    var nintendoTitle = 'Nintendo Switch OLED Console UTL-001 with Dock - For Parts Missing Joy-Con';
    var nClean = S(nintendoTitle);
    test('(sanitize) strips "with" and "for parts" noise',     !/\bwith\b/i.test(nClean) && !/for parts/i.test(nClean));
    test('(sanitize) keeps short model number UTL-001',        /UTL-001/.test(nClean));
  } catch(e){
    test('sanitizeTitleForCategoryQuery functional eval', false);
    console.log('    ERROR:', e.message);
  }

  // ── query priority order, stubbed network ──
  try {
    var box2 = {};
    var code2 = ex('sanitizeTitleForCategoryQuery') + '\n' + ex('trySuggestedLeaf') + '\n' + ex('resolveLeafCategoryFromTitle') + '\n'
      + 'box2.resolve = resolveLeafCategoryFromTitle;';
    var _log2 = console.log; console.log = function(){};
    eval(code2);
    console.log = _log2;
    var R = box2.resolve;

    // Stub getSuggestedCategory (now the Taxonomy REST call, returning a single {category_id,
    // category_name} object per the migrated contract) / getCategoryFeatures so ONLY the "Zebra
    // P4T Label Printer" query (the Clean Core attempt) resolves — proves attempt 1 wins when it
    // works, and that resolveLeafCategoryFromTitle never even tries the noisy attempts after a hit.
    var queriesTried = [];
    global.getSuggestedCategory = function(q, tok, cb){ queriesTried.push(q); if(q === 'Zebra P4T Label Printer'){ cb(null, {category_id:'175677', category_name:'Label/Thermal Printers'}); } else { cb(new Error('get_category_suggestions returned 0 suggestions for "' + q + '"')); } };
    global.getCategoryFeatures = function(id, tok, cb){ cb(null, {leaf: id === '175677', conditions: ['1000','3000']}); };
    R({ brand:'Zebra', model:'P4T', product_type:'Label Printer', title: 'Zebra P4T Direct Thermal Label Printer w/ Power Adapter P4D-0UJ10000-00 Grade B Tested' }, 'tok', function(err, cat){
      test('(priority) Clean Core query used first',   queriesTried[0] === 'Zebra P4T Label Printer');
      test('(priority) stops after first successful attempt', queriesTried.length === 1);
      test('(priority) resolves the expected leaf',    !err && cat && cat.id === 175677);
    });

    // Now make Clean Core fail (0 suggestions) so it must fall through to Sanitized Title.
    var queriesTried2 = [];
    global.getSuggestedCategory = function(q, tok, cb){ queriesTried2.push(q); if(q.indexOf('Zebra') === 0 && q.indexOf('Printer') > 0 && queriesTried2.length > 1){ cb(null, {category_id:'175677', category_name:'Label/Thermal Printers'}); } else { cb(new Error('get_category_suggestions returned 0 suggestions for "' + q + '"')); } };
    global.getCategoryFeatures = function(id, tok, cb){ cb(null, {leaf: id === '175677', conditions: []}); };
    R({ brand:'Zebra', model:'P4T', product_type:'Label Printer', title: 'Zebra P4T Direct Thermal Label Printer w/ Power Adapter P4D-0UJ10000-00 Grade B Tested' }, 'tok', function(err, cat){
      test('(priority) falls through to a later attempt when Clean Core finds nothing', queriesTried2.length > 1);
    });
    delete global.getSuggestedCategory; delete global.getCategoryFeatures;
  } catch(e){
    test('resolveLeafCategoryFromTitle priority functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

// ── functional: getSuggestedCategory's OWN HTTP-response parsing, against realistic Taxonomy
// JSON — stubs https.request (not getSuggestedCategory itself), so this exercises the actual
// migrated parsing code, proving it reads categorySuggestions[0].category.{categoryId,
// categoryName} the way eBay's real Taxonomy API responds.
section('TAXONOMY RESPONSE PARSING (real parser, stubbed HTTP)');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  var https = require('https');
  var realRequest = https.request;
  function mockHttps(statusCode, bodyObj){
    https.request = function(options, cb){
      var body = JSON.stringify(bodyObj);
      var res = { statusCode: statusCode, on: function(evt, handler){ if(evt === 'data') handler(body); else if(evt === 'end') handler(); } };
      cb(res);
      return { on: function(){}, end: function(){} };
    };
  }
  try {
    var box = {};
    var code = "var EBAY_BASE = 'https://api.ebay.com';\n" + ex('getSuggestedCategory') + '\nbox.get = getSuggestedCategory;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;
    var G = box.get;

    mockHttps(200, { categorySuggestions: [
      { category: { categoryId: '175677', categoryName: 'Label/Thermal Printers' }, categoryTreeNodeLevel: 5 },
      { category: { categoryId: '183446', categoryName: 'Other Consumer Electronics' }, categoryTreeNodeLevel: 3 }
    ]});
    G('Zebra P4T Label Printer', 'tok', function(err, cat){
      test('(taxonomy parse) uses categorySuggestions[0], not a later entry', !err && cat.category_id === '175677');
      test('(taxonomy parse) reads category_name from category.categoryName', !err && cat.category_name === 'Label/Thermal Printers');
    });

    mockHttps(200, { categorySuggestions: [] });
    G('totally unmatched gibberish query', 'tok', function(err, cat){
      test('(taxonomy parse) 0 suggestions -> error, not a crash', !!err && !cat);
    });

    mockHttps(410, { errors: [{ message: 'Resource not found' }] });
    G('Zebra P4T Label Printer', 'tok', function(err, cat){
      test('(taxonomy parse) non-2xx HTTP surfaces as an error', !!err && /410/.test(err.message));
    });

    mockHttps(200, { categorySuggestions: [ { categoryTreeNodeLevel: 5 } ] }); // malformed: no .category
    G('Zebra P4T Label Printer', 'tok', function(err, cat){
      test('(taxonomy parse) missing category.categoryId -> error, not a crash', !!err && !cat);
    });
  } catch(e){
    test('getSuggestedCategory Taxonomy parsing functional eval', false);
    console.log('    ERROR:', e.message);
  } finally {
    https.request = realRequest;
  }
})();

section('GEMINI 3.5 FLASH-LITE REQUEST BODIES');
(function(){
  var https = require('https');
  var realRequest = https.request;
  var sent = null;
  var calls = 0;
  https.request = function(options, cb){
    calls++;
    return { on: function(){}, write: function(w){ sent = w; }, end: function(){
      var res = { statusCode: 200, on: function(evt, handler){
        if(evt === 'data') handler(JSON.stringify({ choices: [ { message: { content: 'Cisco ABC Network Switch' } } ] }));
        else if(evt === 'end') handler();
      }};
      cb(res);
    }};
  };
  try {
    var box = {};
    var code = "var OPENROUTER_KEY = 'test-key';\nvar GEMINI_KEY = 'test-key';\n" + geminiPrelude() + '\n' + exFn('callGemini') + '\n' + exFn('callOpenRouter') + '\nbox.id = buildScanIdentifyBody;\nbox.price = buildScanPriceBody;\nbox.callGemini = callGemini;\nbox.callOpenRouter = callOpenRouter;\nbox.assertGen = assertFlashLiteGenerateBody;\nbox.path = geminiGenerateContentPath;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;

    var idBody = box.id('QUJD');
    test('scan identify generateContent body is valid for Flash-Lite', box.assertGen(idBody) === idBody);
    test('scan identify uses MINIMAL thinking and no temperature', idBody.generationConfig.thinkingConfig.thinkingLevel === 'MINIMAL' && idBody.generationConfig.temperature == null && idBody.generationConfig.topP == null && !idBody.generationConfig.thinkingConfig.thinkingBudget);
    test('scan identify does not end on a model turn', !(idBody.contents[idBody.contents.length - 1] && idBody.contents[idBody.contents.length - 1].role === 'model'));
    test('native generateContent path uses gemini-3.5-flash-lite', box.path() === '/v1beta/models/gemini-3.5-flash-lite:generateContent?key=test-key');
    box.callGemini({ path: box.path() }, JSON.stringify(idBody), function(err, resp){
      var b = JSON.parse(sent);
      test('scan identify OpenRouter body uses google/gemini-3.5-flash-lite', !err && b.model === 'google/gemini-3.5-flash-lite');
      test('scan identify request omits sampling params and thinking budget', b.reasoning && b.reasoning.effort === 'minimal' && b.temperature == null && b.top_p == null && b.top_k == null && b.reasoning.max_tokens == null && b.frequency_penalty == null && b.presence_penalty == null);
      test('scan identify last turn is the user, with the original one-line prompt', b.messages[b.messages.length - 1].role === 'user' && JSON.stringify(b.messages).indexOf('Never return just a model number alone') >= 0);
      test('scan identify response still maps back to Gemini candidates', resp && resp.candidates[0].content.parts[0].text === 'Cisco ABC Network Switch');
    });

    var priceBody = box.price('Cisco ABC Switch', 30, 8);
    test('scan price generateContent body is valid for Flash-Lite', box.assertGen(priceBody) === priceBody);
    test('scan price uses LOW thinking, google_search, and no temperature', priceBody.generationConfig.thinkingConfig.thinkingLevel === 'LOW' && priceBody.tools[0].google_search && priceBody.generationConfig.temperature == null);
    test('scan price has no function response', JSON.stringify(priceBody).indexOf('functionResponse') < 0);
    box.callGemini({}, JSON.stringify(priceBody), function(err){
      var b = JSON.parse(sent);
      test('scan price OpenRouter body uses the :online slug', !err && b.model === 'google/gemini-3.5-flash-lite:online');
      test('scan price request uses low thinking and keeps the lot rules', b.reasoning && b.reasoning.effort === 'low' && b.temperature == null && b.top_p == null && JSON.stringify(b.messages).indexOf('3 or more completed lot sales') >= 0 && b.messages[b.messages.length - 1].role === 'user');
    });

    var withTemp = box.id('x');
    withTemp.generationConfig.temperature = 0.1;
    var rejected = false;
    try { box.assertGen(withTemp); } catch(e){ rejected = /temperature/.test(e.message); }
    test('temperature on a scan body is rejected', rejected);

    var withBudget = box.id('x');
    withBudget.generationConfig.thinkingConfig.thinkingBudget = 128;
    rejected = false;
    try { box.assertGen(withBudget); } catch(e){ rejected = /thinking budget/.test(e.message); }
    test('thinkingBudget on a scan body is rejected', rejected);

    var callsBefore = calls;
    box.callOpenRouter({
      model: 'google/gemini-3.5-flash-lite',
      thinking: 'minimal',
      messages: [ { role:'user', content:'hi' }, { role:'assistant', content:'prefill' } ]
    }, function(err){
      test('prefilled assistant turn is rejected and not sent', !!err && /prefilled/.test(err.message) && calls === callsBefore);
    });
    box.callOpenRouter({
      model: 'google/gemini-3.5-flash-lite',
      thinking: 'low',
      messages: [ { role:'tool', content:'{}' }, { role:'user', content:'continue' } ]
    }, function(err){
      test('function result without a call id is rejected', !!err && /missing id/.test(err.message));
    });
  } catch(e){
    test('Flash-Lite request body eval', false);
    console.log('    ERROR:', e.message);
  } finally {
    https.request = realRequest;
  }
})();

section('PRICING AUDIT');
test('review page shows the audit badge and still lists', has('function refreshListingAudit(') && has('AUDIT PENDING') && has('Publishing is not blocked') && has('List on eBay'));
test('pricing rules have a read-only page', has("req.url.split('?')[0]==='/pricing-rules'") && has('function pricingRulesHtml('));
(function(){
  function ex(n){
    var st = content.indexOf('function ' + n + '(');
    if(st < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = st; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(st, e);
  }
  try {
    var code = ['moneyPrice','appendPriceHistory','includesAndMissing','captureAiPrice','pricingMedian','lotSizeKey','pricingBucketKey','plainRuleSentence','buildPricingRules','ruleForListing','applyPricingRule','auditFingerprint','auditCacheFresh','normalizeAuditResult','publishBlockedByAudit','buildAuditPrompt','escAudit','formatPacific','auditAckWhen','auditBadgeHtml','pricingRulesHtml'].map(ex).join('\n');
    code += '\nvar PRICING_RULE_MIN_SAMPLES = 5;\n';
    var box = {};
    eval(code + '\nbox.append=appendPriceHistory;box.capture=captureAiPrice;box.median=pricingMedian;box.rules=buildPricingRules;box.ruleFor=ruleForListing;box.apply=applyPricingRule;box.fp=auditFingerprint;box.fresh=auditCacheFresh;box.norm=normalizeAuditResult;box.block=publishBlockedByAudit;box.prompt=buildAuditPrompt;box.badge=auditBadgeHtml;box.page=pricingRulesHtml;box.plain=plainRuleSentence;');

    var hist = { suggested_price: 100 };
    box.append(hist, 100, 100, 'operator');
    test('unchanged price is not logged', !hist.price_history || hist.price_history.length === 0);
    box.append(hist, 100, 80, 'operator');
    test('price edit logs from, to, and by', hist.price_history && hist.price_history.length === 1 && hist.price_history[0].from === 100 && hist.price_history[0].to === 80 && hist.price_history[0].by === 'operator' && !!hist.price_history[0].at);

    var rec = { listing: { suggested_price: 50, avg_sold_price: 55, price_low: 40, price_high: 70, is_lot: true, lot_quantity: 2, price_note: 'Lot of 2' }, meta: { grade: 'B', notes: 'no power cord included' }, ebay_category_name: 'PC Laptops & Netbooks' };
    box.capture(rec, 'initial');
    test('first AI price and comps are kept', rec.listing.ai_suggested_price === 50 && rec.listing.ai_snapshot.avg_sold_price === 55 && rec.listing.ai_snapshot.price_low === 40 && rec.listing.ai_snapshot.grade === 'B' && rec.listing.ai_snapshot.category_name === 'PC Laptops & Netbooks' && rec.listing.ai_snapshot.is_lot === true && rec.listing.ai_snapshot.missing.length === 1);
    rec.listing.suggested_price = 60;
    box.capture(rec, 'initial');
    test('a later AI write does not overwrite the original price', rec.listing.ai_suggested_price === 50);
    box.capture(rec, 'regenerate');
    test('regenerate stores a separate price', rec.listing.ai_regenerated_price === 60 && rec.listing.ai_suggested_price === 50);
    var old = { listing: { suggested_price: 40 }, meta: {} };
    box.capture(old, 'regenerate');
    test('existing listings are not backfilled', old.listing.ai_suggested_price == null && old.listing.ai_regenerated_price === 40);
    var fallback = { listing: { suggested_price: 40, price_is_fallback: true }, meta: {} };
    box.capture(fallback, 'initial');
    test('placeholder fallback is not stored as the AI price', fallback.listing.ai_suggested_price == null);

    function sample(finalP, ai, avg, cat, grade, lot){
      return { published_price: finalP, ebay_category_name: cat, meta: { grade: grade }, listing: { ai_suggested_price: ai, suggested_price: ai, avg_sold_price: avg, is_lot: lot > 1, lot_quantity: lot, ai_snapshot: { avg_sold_price: avg, category_name: cat, grade: grade } } };
    }
    var rows = [];
    for(var i = 0; i < 5; i++) rows.push(sample(92, 100, 100, 'laptops', 'B', 1));
    var rules = box.rules(rows);
    var bucket = rules.buckets.filter(function(b){ return b.category === 'laptops' && b.grade === 'B'; })[0];
    test('five samples produce a laptop rule', bucket && bucket.n === 5 && bucket.median_final_over_ai === 0.92 && bucket.median_final_over_avg === 0.92);
    test('rule sentence names the markdown', /Grade B laptops: Kendall prices ~8% under median sold, 5 samples/.test(bucket.plain));
    test('even-count median averages the middle pair', box.median([0.8, 1]) === 0.9);
    var lone = box.rules([sample(50, 100, 100, 'phones', 'C', 1)]);
    test('fewer than 5 samples does not apply', box.ruleFor(lone, sample(50, 100, 100, 'phones', 'C', 1)) === null);
    var fresh = sample(92, 100, 100, 'laptops', 'B', 1);
    fresh.published_price = null;
    fresh.listing.suggested_price = 100;
    var applied = box.apply(fresh, rules, 'initial');
    test('rule adjusts the AI price and says -8%', applied && fresh.listing.suggested_price === 92 && fresh.listing.price_rule.label === 'rule applied: -8%' && fresh.listing.ai_suggested_price === 100);
    test('applying the same rule twice does not stack', box.apply(fresh, rules, 'initial') && fresh.listing.suggested_price === 92 && fresh.listing.price_history.length === 1 && fresh.listing.price_history[0].by === 'rule');
    test('rules page is read-only wording', /Kendall prices ~8% under median sold/.test(box.page(rules)) && /Back to listings/.test(box.page(rules)));

    var card = { sku: 42, quantity: 1, meta: { grade: 'B' }, listing: { suggested_price: 92, title: 'Dell Laptop', description_html: '<p>No power cord.</p>', is_lot: false, lot_quantity: 1, item_specifics: { Brand: 'Dell' }, price_rule: { label: 'rule applied: -8%', n: 5 } } };
    test('missing audit shows pending and does not block', /AUDIT PENDING/.test(box.badge(card)) && box.block({ verdict: 'fail' }) === false);
    card.listing.audit = { verdict: 'warn', suggested_price: 88, reasons: ['priced above the sold range'], fingerprint: box.fp(card) };
    test('a fresh audit is reused', box.fresh(card) === true && /AUDIT WARN/.test(box.badge(card)) && /Publishing is not blocked/.test(box.badge(card)));
    card.listing.suggested_price = 70;
    test('a price change makes the audit stale', box.fresh(card) === false);
    var failCard = { sku: 3178, quantity: 1, meta: { grade: 'B' }, listing: { suggested_price: 12, title: 'Low Price Radio', description_html: '<p>Used radio.</p>', is_lot: false, lot_quantity: 1, item_specifics: { Brand: 'Acme' }, price_note: '' } };
    failCard.listing.audit = { verdict: 'fail', suggested_price: 40, reasons: ['Price looks too low versus sold comps'], fingerprint: box.fp(failCard) };
    var failHtml = box.badge(failCard);
    test('a failed audit shows the check button', /AUDIT FAIL/.test(failHtml) && /I checked this/.test(failHtml) && /data-needs-ack="1"/.test(failHtml) && /id="ackbtn_3178"/.test(failHtml));
    failCard.listing.audit_ack = { fingerprint: failCard.listing.audit.fingerprint, at: '2026-12-08T04:42:00.000Z', by: 'admin' };
    var checkedHtml = box.badge(failCard);
    test('an acknowledged audit replaces the failed badge', /AUDIT CHECKED/.test(checkedHtml) && /Good to list/.test(checkedHtml) && /data-needs-ack="0"/.test(checkedHtml) && /2026/.test(checkedHtml) && !/AUDIT FAIL/.test(checkedHtml) && !/I checked this/.test(checkedHtml));
    test('checking an audit paints the card and clears that batch error', has('function showAuditCleared(') && has('AUDIT CHECKED') && has('function clearAuditListError(') && has('Good to list'));
    test('listing shows a busy button and a batch count', has('function setListButtonBusy(') && has('Listing…') && has('"Listing "') && has('" of "'));
    test('a missing audit fingerprint is still saved on the check', has('if(!auditNow.fingerprint) auditNow.fingerprint = auditFingerprint(pRec)') && has('needs_ack: access.failAuditNeedsAck(pRec)'));
    var norm = box.norm({ verdict: 'FAIL', reasons: ['lot priced as one unit'], suggested_price: 30 });
    test('audit JSON normalizes to fail', norm.verdict === 'fail' && norm.suggested_price === 30 && norm.reasons[0] === 'lot priced as one unit');
    test('an unknown audit verdict becomes warn', box.norm({ verdict: 'maybe' }).verdict === 'warn');
    test('audit prompt covers price, lot, quantity, and missing parts', (function(){ var p = box.prompt(card); return /price versus comps/.test(p) && /priced as a lot/.test(p) && /quantity versus lot/.test(p) && /missing or not-included/.test(p); })());
    var auditRec = { listing: { suggested_price: 75, title: 'Dell WD19S Dock', unit_median_price: 75, model_estimate: 75, no_sold_data: true, avg_sold_price: null, price_low: null, price_high: null, ai_suggested_price: 75, active_comps: [{ title: 'Cooling Fan for Dell WD19S', total: 12.95, reject: 'accessory' }] }, meta: {} };
    var auditPrompt = box.prompt(auditRec);
    test('audit sees the model estimate, comp titles, and that there are no solds', /No sold data: yes/.test(auditPrompt) && /Model estimate: 75/.test(auditPrompt) && /Cooling Fan for Dell WD19S/.test(auditPrompt) && /Avg sold: none/.test(auditPrompt) && /none \/ none/.test(auditPrompt));
    var askCapped = sample(75, 12.95, 12.95, 'docks', 'B', 1);
    askCapped.listing.price_basis = 'no_solds_new_ceiling';
    var trained = [];
    for(var t = 0; t < 5; t++) trained.push(sample(92, 100, 100, 'laptops', 'B', 1));
    trained.push(askCapped);
    var mixedRules = box.rules(trained);
    var laptopBucket = mixedRules.buckets.filter(function(b){ return b.category === 'laptops' && b.grade === 'B'; })[0];
    test('ask-capped fallback prices do not train pricing rules', laptopBucket && laptopBucket.n === 5 && !mixedRules.buckets.some(function(b){ return b.category === 'docks'; }));
    test('publish path does not read the audit verdict', ex('createEbayListing').indexOf('audit.verdict') < 0 && ex('createEbayListing').indexOf('does not block AddItem') >= 0);
    var soldRows = [];
    for(var s = 0; s < 5; s++) soldRows.push({ published_price: 100, sale: { sold_price: 50 }, ebay_category_name: 'soldcat', meta: { grade: 'A' }, listing: { ai_suggested_price: 100, is_lot: false, lot_quantity: 1, ai_snapshot: { avg_sold_price: 100, category_name: 'soldcat', grade: 'A' } } });
    var soldBucket = box.rules(soldRows).buckets.filter(function(b){ return b.category === 'soldcat'; })[0];
    test('a sold price weighs more than the publish price', soldBucket && soldBucket.n === 5 && soldBucket.median_final_over_ai === 0.5);
  } catch(e){
    test('pricing audit eval', false);
    console.log('    ERROR:', e.message);
  }
})();

section('ACCESS, BACKUP, LEARNING');
(function(){
  var access = require('./xrt-access');
  var env = { XRT_ADMIN_PIN: '1111', XRT_STAFF_PIN: '2222', XRT_BACKUP_TOKEN: 'backup-token' };
  test('login is closed until both PINs are set', access.pinsConfigured({}) === false && access.roleForPin('1111', {}) === null);
  test('admin PIN beats staff PIN', access.roleForPin('1111', env) === 'admin' && access.roleForPin('2222', env) === 'staff' && access.roleForPin('9999', env) === null);
  var token = access.signSession('staff', env, 1000);
  var sess = access.readSessionToken(token, env, 1000);
  test('session lasts and keeps the role', sess && sess.role === 'staff' && sess.exp === 1000 + access.SESSION_MS);
  test('expired session is rejected', access.readSessionToken(token, env, sess.exp + 1) === null);
  test('health and login stay public', access.isPublicPath('GET', '/ping') && access.isPublicPath('POST', '/api/login') && !access.isPublicPath('GET', '/api/listings'));
  test('clear, buyer delete, and learning edits are admin only', access.isAdminOnly('POST', '/api/clear-listings') && access.isAdminOnly('DELETE', '/api/buyers/abc') && access.isAdminOnly('POST', '/api/learning/accept') && !access.isAdminOnly('POST', '/api/send-to-ebay') && !access.isAdminOnly('DELETE', '/api/listings/12/photo/photo_1'));
  test('CORS allows only this host', access.corsAllowOrigin('https://xrt-scanner.onrender.com', 'xrt-scanner.onrender.com', 'https') === 'https://xrt-scanner.onrender.com' && access.corsAllowOrigin('https://evil.example', 'xrt-scanner.onrender.com', 'https') === '');
  test('backup token is required', access.backupTokenOk('', {}).status === 503 && access.backupTokenOk('Bearer backup-token', env).ok === true && access.backupTokenOk('Bearer no', env).ok === false);
  test('backup skips eBay tokens', access.backupExcluded('ebay-tokens.json') && access.backupExcluded('my-secret.txt') && !access.backupExcluded('pricing-rules.json') && !access.backupExcluded('buyers.json'));
  test('Clear All requires the word CLEAR', access.clearConfirmed({confirm:'CLEAR'}) && !access.clearConfirmed({confirm:'clear'}));
  test('deleting files requires the word DELETE', access.deleteConfirmed({confirm:'DELETE'}) && !access.deleteConfirmed({confirm:'delete'}) && !access.deleteConfirmed({confirm:'CLEAR'}));
  test('hide, archive, and delete-files are admin only', access.isAdminOnly('POST', '/api/listings/3096/hide') && access.isAdminOnly('POST', '/api/listings/3096/archive') && access.isAdminOnly('POST', '/api/listings/3096/delete-files') && !access.isAdminOnly('POST', '/api/listings/3096/hide/extra'));
  var listing = { title: 'Old' };
  access.appendFieldEdit(listing, 'title', 'Old', 'New', 'operator');
  access.appendFieldEdit(listing, 'title', 'New', 'New', 'operator');
  test('title edits are logged once', listing.edit_history.length === 1 && listing.edit_history[0].field === 'title' && listing.edit_history[0].to === 'New');
  var fail = { listing: { audit: { verdict:'fail', fingerprint:'abc' } } };
  test('a failed audit needs one acknowledgement', access.failAuditNeedsAck(fail) === true);
  fail.listing.audit_ack = { fingerprint:'abc' };
  test('acknowledgement is for this audit only', access.failAuditNeedsAck(fail) === false);
  fail.listing.audit.fingerprint = 'new';
  test('a new failure asks again', access.failAuditNeedsAck(fail) === true);
  test('checklist allows a short override reason', access.checklistOk({ powerTest:'Pass', photo_checklist:{ override_reason:'no screen' } }).ok === true);
  test('checklist blocks a blank submit', access.checklistOk({ powerTest:'Pass', photo_checklist:{} }).ok === false);
  var all = { front:1, back:1, label:1, ports:1, powered:1, accessories:1, damage:1 };
  test('a complete checklist passes', access.checklistOk({ powerTest:'Pass', photo_checklist: all }).ok === true);
  var sale = access.saleFromItem({ listing_status:'Completed', quantity_sold:'1', current_price:'42.5', end_time:'2026-11-01T00:00:00.000Z' });
  test('GetItem sold price is recorded', sale.sold_price === 42.5 && sale.sold_at === '2026-11-01T00:00:00.000Z');
  test('an unsold item keeps the current price only', access.saleFromItem({ quantity_sold:0, current_price:10 }).sold_price === null);
  var now = Date.parse('2026-11-20T00:00:00.000Z');
  var rows = [];
  for(var n=0;n<6;n++){
    rows.push({ ebay_category_name:'monitors', meta:{grade:'B'}, listing:{ is_lot:false, lot_quantity:1, ai_suggested_price:100, price_history:[{ at:'2026-11-18T00:00:00.000Z', from:100, to:90, by:'operator' }] } });
  }
  var ideas = access.weeklySuggestions(rows, now);
  test('weekly note suggests the repeated markdown', ideas.length === 1 && /Grade B monitors/.test(ideas[0].text) && /apply -10%/.test(ideas[0].text));
  var askRows = rows.concat([
    { ebay_category_name:'docks', meta:{grade:'B'}, listing:{ price_basis:'no_solds_new_ceiling', is_lot:false, lot_quantity:1, ai_suggested_price:12.95, price_history:[{ at:'2026-11-18T00:00:00.000Z', from:12.95, to:75, by:'operator' }] } },
    { ebay_category_name:'docks', meta:{grade:'B'}, listing:{ price_basis:'no_solds_new_ceiling', is_lot:false, lot_quantity:1, ai_suggested_price:12.95, price_history:[{ at:'2026-11-18T00:00:00.000Z', from:12.95, to:75, by:'operator' }] } },
    { ebay_category_name:'docks', meta:{grade:'B'}, listing:{ price_basis:'no_solds_new_ceiling', is_lot:false, lot_quantity:1, ai_suggested_price:12.95, price_history:[{ at:'2026-11-18T00:00:00.000Z', from:12.95, to:75, by:'operator' }] } }
  ]);
  var ideasWithAsks = access.weeklySuggestions(askRows, now);
  test('ask-capped drafts do not become a pricing suggestion', ideasWithAsks.length === 1 && /monitors/.test(ideasWithAsks[0].text));
  test('buyer PIN is not hardcoded', !has('1090') && has('XRT_ROLE'));
  test('backup route is documented in the server', has("reqPath === '/api/backup'") && has('xrt-backup-'));

  var sampleRec = {
    sku: 42,
    ebay_category_name: 'monitors',
    published_price: 80,
    published_at: '2026-11-02T00:00:00.000Z',
    meta: { grade: 'B' },
    quantity: 1,
    listing: {
      ai_suggested_price: 100,
      is_lot: false,
      lot_quantity: 1,
      avg_sold_price: 100,
      price_low: 70,
      price_high: 120,
      ai_snapshot: { avg_sold_price: 100, price_low: 70, price_high: 120, category_name: 'monitors', grade: 'B' },
      price_history: [
        { at: '2026-11-01T00:00:00.000Z', from: 100, to: 90, by: 'kendall', reason: 'heavy wear' },
        { at: '2026-11-01T01:00:00.000Z', from: 100, to: 95, by: 'rule' }
      ]
    }
  };
  var fromHist = access.rowsFromRecord(sampleRec);
  test('answer key uses human price edits and skips rule moves', fromHist.length === 2 && fromHist[0].final_price === 90 && fromHist[0].reason === 'heavy wear' && fromHist[0].delta_pct === -10 && fromHist[1].who === 'publish');
  var askGroundedRec = { sku: 3193, listing: { price_basis: 'no_solds_new_ceiling', ai_suggested_price: 12.95, price_history: [{ at: '2026-12-09T00:00:00.000Z', from: 12.95, to: 75, by: 'kendall' }] } };
  test('answer key skips prices that were grounded on active asks', access.rowsFromRecord(askGroundedRec).length === 0);
  var merged = access.mergeAnswerKey(fromHist, [sampleRec]);
  test('backfill does not duplicate rows', merged.length === fromHist.length);
  var freshListing = { sku: 7, ebay_category_name: 'monitors', meta: { grade: 'B' }, listing: { ai_suggested_price: 88, suggested_price: 88, is_lot: false, lot_quantity: 1 } };
  var examples = [];
  for(var k = 0; k < 4; k++) examples.push({ sku: k, category: 'monitors', grade: 'B', lot_size: '1', qty: 1, ai_price: 100, final_price: 90, when: '2026-11-0' + (k + 1), comps: { avg_sold_price: 100 } });
  var near = access.gradeAiPrice(freshListing, examples);
  test('grader passes a price inside the usual band', near.verdict === 'pass' && near.n === 4 && /usually prices similar items at \$90/.test(near.text));
  freshListing.listing.ai_suggested_price = 140;
  var far = access.gradeAiPrice(freshListing, examples);
  test('grader warns without changing the price', far.verdict === 'warn' && /based on 4 examples/.test(far.text) && freshListing.listing.suggested_price === 88 && /GRADER WARN/.test(access.graderBadgeHtml(far)));
  var coachRows = [];
  for(var c = 0; c < 5; c++) coachRows.push({ category: 'monitors', grade: 'B', lot_size: '1', ai_price: 100, final_price: 80, when: '2026-11-0' + (c + 1) });
  var proposal = access.proposeCoachRule(coachRows);
  test('coach proposes one rule with a replay', proposal && proposal.closer > proposal.worse && proposal.closer + proposal.worse <= coachRows.length);
  var replay = access.replayCoach(proposal, coachRows);
  test('replay counts closer and worse', replay.closer === proposal.closer && replay.worse === proposal.worse);
  var promoted = access.promoteCandidate({ overrides: [] }, proposal);
  test('accept stores one override and does not invent a second', promoted.overrides.length === 1 && promoted.overrides[0].source === 'coach');
  var report = access.graderReport(examples.concat([{ sku: 9, category: 'monitors', grade: 'B', lot_size: '1', ai_price: 200, final_price: 90, delta_pct: -55, when: '2026-11-20T00:00:00.000Z' }]));
  test('answer key page counts misses', report.count === 5 && report.misses.length >= 1 && /Recent misses/.test(access.answerKeyPageHtml(report)));
  test('answer key is on the review tools', has("'/answer-key'") && has('why? (optional)') && has('pricing-rules.candidate.json'));

  var baseScopes = ['https://api.ebay.com/oauth/api_scope/sell.inventory', 'https://api.ebay.com/oauth/api_scope/sell.fulfillment'];
  test('extra eBay scopes stay off', access.ebayScopes({}, baseScopes).length === 2 && access.ebayScopes({ EBAY_EXTRA_SCOPES: '0' }, baseScopes).length === 2 && !access.ebayExtraScopesOn({ EBAY_EXTRA_SCOPES: 'false' }));
  var widened = access.ebayScopes({ EBAY_EXTRA_SCOPES: 'on' }, baseScopes);
  test('the flag adds the four future scopes once', widened.length === 6 && widened.indexOf('https://api.ebay.com/oauth/api_scope/sell.marketing') > 0 && widened.indexOf('https://api.ebay.com/oauth/api_scope/commerce.notification.subscription') > 0);
  test('RuName is the OAuth redirect', access.ebayOAuthRedirectUri({ EBAY_RUNAME: 'Kendall-XRT-PRD', EBAY_REDIRECT_URI: 'https://xrt-scanner.onrender.com/ebay-auth-callback' }) === 'Kendall-XRT-PRD');
  test('missing RuName keeps the old callback URL', access.ebayOAuthRedirectUri({ EBAY_REDIRECT_URI: '' }) === 'https://xrt-scanner.onrender.com/ebay-auth-callback' && access.ebayAuthAcceptedUrl({}) === 'https://xrt-scanner.onrender.com/ebay-auth-callback');
  test('return path stays on this site', access.safeReturnPath('/api/listings', '/api/listings') === '/api/listings' && access.safeReturnPath('https://evil.example/steal', '/api/listings') === '/api/listings' && access.safeReturnPath('//evil.example', '/api/listings') === '/api/listings' && access.safeReturnPath('%2F%2Fevil.example', '/api/listings') === '/api/listings');
  test('consent lands back on listings with a toast', access.ebayReconnectedLocation('/api/listings') === '/api/listings?ebay=reconnected' && access.ebayReconnectedLocation('/api/listings?ebay=reconnected') === '/api/listings?ebay=reconnected' && /eBay reconnected/.test(access.ebayReconnectToastHtml(true)) && access.ebayReconnectToastHtml(false) === '');
  var auth = access.ebayAuthorizeUrl({ authBase: 'https://auth.ebay.com', clientId: 'app', redirectUri: 'Kendall-XRT-PRD', scopes: baseScopes, state: '/api/listings' });
  test('authorize URL sends the RuName and the return path', auth.indexOf('redirect_uri=Kendall-XRT-PRD') > 0 && auth.indexOf('state=' + encodeURIComponent('/api/listings')) > 0);
})();

section('SELLER OPS — settings, offers, markdowns, payouts');
(function(){
  var ops = require('./xrt-seller-ops');
  var settings = ops.defaultSettings({ min_threshold: 30 });
  test('default auto-accept is 80 percent', settings.best_offer_accept_pct === 80 && ops.normalizeSettings({}).best_offer_accept_pct === 80 && settings.floor_pct === 40 && settings.min_threshold === 30 && settings.markdown_tiers.length === 4 && settings.markdown_tiers[3].action === 'decide');
  var globalOffer = ops.acceptPriceFor({ listing: { suggested_price: 100 } }, settings);
  var itemOffer = ops.acceptPriceFor({ listing: { suggested_price: 100 }, best_offer_accept_pct: 70 }, settings);
  test('auto-accept follows the setting and a per-item override', globalOffer.amount === 80 && itemOffer.amount === 70 && itemOffer.source === 'item');
  test('offer xml never sets an auto-decline price', ops.bestOfferXml(85).indexOf('BestOfferAutoAcceptPrice') > 0 && ops.bestOfferXml(85).indexOf('MinimumBestOfferPrice') < 0 && ops.revisePriceXml('9', 100, 85, 'FixedPriceItem').indexOf('<StartPrice') > 0);
  var now = Date.parse('2026-11-26T18:00:00.000Z');
  var rows = ops.staleRows([
    { itemId: '1', title: 'New', price: 10, quantity: 1, watchers: 0, startTime: new Date(now - 2 * 86400000).toISOString() },
    { itemId: '2', title: 'Week two', price: 40, quantity: 1, watchers: 3, startTime: new Date(now - 10 * 86400000).toISOString() },
    { itemId: '3', title: 'Old', price: 40, quantity: 2, watchers: 1, startTime: new Date(now - 40 * 86400000).toISOString() }
  ], settings, now);
  test('stale buckets follow the markdown tiers', rows[0].action === 'decide' && /25% off/.test(rows[1].bucket) && rows[2].bucket.indexOf('New') === 0 && ops.staleCsv(rows).indexOf('Week two') > 0);
  var plan = ops.markdownPlan([
    { itemId: '2', title: 'Week two', price: 100, originalPrice: 100, startTime: new Date(now - 10 * 86400000).toISOString() },
    { itemId: '3', title: 'Old', price: 80, originalPrice: 80, startTime: new Date(now - 40 * 86400000).toISOString() },
    { itemId: '4', title: 'Too cheap', price: 32, originalPrice: 100, startTime: new Date(now - 16 * 86400000).toISOString() }
  ], settings, now);
  test('markdown drafts skip the decide list and the floor', plan.decide.length === 1 && plan.groups['25'] && plan.groups['25'][0].itemId === '2' && plan.held.length === 1);
  var body = ops.draftBodies(plan, now)[0];
  test('a markdown is created as a draft', body.promotionStatus === 'DRAFT' && body.selectedInventoryDiscounts[0].discountBenefit.percentageOffItem === '25');
  test('approval is what schedules the sale', ops.liveMarkdownBody(body, now).promotionStatus === 'SCHEDULED');
  test('eBay percent steps are used', ops.snapMarkdownPercent(27) === 25 && ops.snapMarkdownPercent(45) === 45);
  var money = ops.summarizeWeek(
    [{ payoutStatus: 'SUCCEEDED', amount: { value: '50.00' } }],
    [{ transactionType: 'SHIPPING_LABEL', amount: { value: '4.00' } }, { transactionType: 'NON_SALE_CHARGE', feeType: 'AD_FEE', amount: { value: '2.00' } }, { transactionType: 'REFUND', amount: { value: '9.00' } }]
  );
  test('payout summary separates labels, ads, and refunds', money.payouts === 50 && money.labels === 4 && money.ad_fees === 2 && money.refunds === 9 && /Seller Hub/.test(money.verify));
  var packed = ops.ordersFromFulfillment({ orders: [{ orderId: '9', creationDate: '2026-11-26T00:00:00.000Z', lineItems: [{ title: 'Dock', sku: '4', lineItemCost: { value: '22.00' }, lineItemFulfillmentInstructions: { shipByDate: '2026-11-27T00:00:00.000Z' } }] }] });
  test('an order keeps the ship-by date', packed[0].title === 'Dock' && packed[0].shipBy.indexOf('2026-11-27') === 0 && packed[0].price === 22);
  var ads = ops.suggestAdChanges([{ itemId: '5', title: 'Mouse', ad_fees: 0, attributed_sales: 30, ad_rate: 5 }]);
  test('ad suggestions are never applied', ads[0].apply === false && /No change/.test(ads[0].text));
  test('missing scopes ask for a reconnect', /Reconnect eBay/.test(ops.reconnectNote({ scope: '' }, 'payouts')) && ops.reconnectNote({ scope: 'sell.finances' }, 'payouts') === '');
  var promoNote = ops.reconnectNote({ scope: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment' }, 'promoted', '/promoted');
  var promoPage = ops.promotedPageHtml({}, 'staff', promoNote);
  test('a missing permission note links back to this page', promoNote.indexOf('sell.marketing') > 0 && promoNote.indexOf('/ebay-auth?return=' + encodeURIComponent('/promoted')) > 0 && promoNote.indexOf('>Reconnect eBay</a>') > 0 && ops.reconnectNote({ scope: 'sell.marketing' }, 'promoted', '/promoted') === '' && promoPage.indexOf('href="/ebay-auth?return=' + encodeURIComponent('/promoted') + '"') > 0 && promoPage.indexOf('>Reconnect eBay</a>') > 0);
  var asked = ['https://api.ebay.com/oauth/api_scope/sell.inventory', 'https://api.ebay.com/oauth/api_scope/sell.marketing', 'https://api.ebay.com/oauth/api_scope/sell.finances'];
  var gapBar = ops.listingsReconnectBar({ connected: true, scope: 'https://api.ebay.com/oauth/api_scope/sell.inventory' }, asked);
  test('the listings bar names a missing permission and links to reconnect', gapBar.indexOf('sell.marketing') > 0 && gapBar.indexOf('sell.finances') > 0 && gapBar.indexOf('>Reconnect eBay</a>') > 0 && gapBar.indexOf('/ebay-auth?return=' + encodeURIComponent('/api/listings')) > 0 && ops.listingsReconnectBar({ connected: true, scope: asked.join(' ') }, asked) === '' && ops.listingsReconnectBar({ connected: true, scope: '' }, asked) === '' && ops.listingsReconnectBar({ connected: false, expired: true, scope: '' }, asked) === '');
  test('the listings page shows that bar from the stored scope', has('listingsReconnectBar(ebayStat, EBAY_SCOPES)') && has('scope: t.scope'));
  test('eBay sign-in does not ask for the metadata scope', !has('sell.metadata.readonly') && has('scopes: EBAY_SCOPES'));
  test('staff can read settings but not the editor', ops.settingsPageHtml(settings, 'staff').indexOf('Only Kendall can change') > 0 && ops.settingsPageHtml(settings, 'admin').indexOf('Save settings') > 0);
  var rehearsal = ops.rehearse(now);
  test('mock eBay run updates offers, drafts a sale, and does not touch ads', rehearsal.done && rehearsal.problems.length === 0 && rehearsal.offer.updated === 2 && rehearsal.approved.live === true && rehearsal.promoted.suggestions[0].apply === false);
  test('seller tools are wired and payouts use the backup token', has("'/settings'") && has("'/api/ops/orders'") && has("'/api/ops/payouts'") && has('sell.marketing') && has('sell.analytics.readonly') && has('sell.finances') && has('BestOfferAutoAcceptPrice') && !has('sell/negotiation') && !has('<MinimumBestOfferPrice'));
  var ending = ops.weekBounds('2026-11-29');
  var sheet = [
    { payoutStatus: 'SUCCEEDED', payoutDate: '2026-11-22T18:00:00.000Z', amount: { value: '1725.00' } },
    { payoutStatus: 'SUCCEEDED', payoutDate: '2026-11-24T18:00:00.000Z', amount: { value: '83.71' } },
    { payoutStatus: 'SUCCEEDED', payoutDate: '2026-11-30T05:00:00.000Z', amount: { value: '1800.00' } }
  ].filter(function(p){ return ops.inPacificWeek(p.payoutDate, ending); });
  var sheetSum = ops.summarizeWeek(sheet, [{ transactionType: 'NON_SALE_CHARGE', feeType: 'EXPRESS_PAYOUT_FEE', transactionDate: '2026-11-30T05:00:00.000Z', amount: { value: '2.00' } }]);
  test('payout week is Monday through Sunday and keeps the Sunday payout', ending.label === '2026-11-29' && ending.startYmd === '2026-11-23' && sheet.length === 2 && sheetSum.payouts === 1883.71 && sheetSum.non_sale === 2 && ops.weekBounds('2026-11-24').label === '2026-11-29');
  test('a date in the next week is not pulled backward', ops.weekBounds('2026-11-30').label === '2026-12-06');
  var onPayout = ops.summarizeWeek([{ payoutStatus: 'SUCCEEDED', amount: { value: '1800.00' }, fees: [{ feeType: 'EXPRESS_PAYOUT_FEE', amount: { value: '2.00' } }] }], []);
  test('instant payout fee is counted with the payout', onPayout.payouts === 1800 && onPayout.non_sale === 2);
  var saleXml = '<Ack>Failure</Ack><Errors><ErrorCode>21916664</ErrorCode><ShortMessage>The price for this item cannot be updated since it is a part of a sale</ShortMessage></Errors>';
  var saleVerdict = ops.classifyRevise(saleXml);
  test('a markdown sale is retried later instead of treated as done', saleVerdict.kind === 'sale' && /after the sale ends/.test(saleVerdict.reason));
  var held = [{ itemId: '55', kind: 'sale', reason: 'x' }];
  ops.attachSaleRetry(held, '2026-12-04T07:00:00.000Z', Date.parse('2026-12-01T00:00:00.000Z'));
  test('sale items wait until the sale end date', held[0].retryAfter.indexOf('2026-12-04') === 0 && /2026-12-04/.test(held[0].reason));
  var offerXml = ops.reviseAutoAcceptXml('55', 80, 'FixedPriceItem');
  test('auto-accept turns Best Offer on and uses ReviseItem', offerXml.indexOf('<ReviseItemRequest') > 0 && offerXml.indexOf('<BestOfferEnabled>true</BestOfferEnabled>') > 0 && offerXml.indexOf('MinimumBestOfferPrice') < 0 && offerXml.indexOf('ReviseFixedPriceItem') < 0);
  var line = ops.offerRunLine({ updated: 3, skipped: [{ reason: 'In a markdown sale. Auto-accept will be set after the sale ends.' }, { reason: 'In a markdown sale. Auto-accept will be set after the sale ends.' }] });
  test('each auto-accept run logs updated and skipped counts', line === '[OFFER] auto-accept: updated 3, skipped 2 (2 In a markdown sale. Auto-accept will be set after the sale ends.)');
  test('auto-accept logs a start line and progress every 25', ops.offerStartLine(120) === '[OFFER] auto-accept run started: 120 active listings' && ops.offerProgressLine(25, 120) === '[OFFER] auto-accept progress: 25 of 120');
  var many = [];
  for(var n = 0; n < 30; n++) many.push({ itemId: String(1000 + n), price: 50, categoryId: '177', listingType: 'FixedPriceItem' });
  var marks = [];
  ops.runBestOfferSync(many, settings, { trading: function(name, xml, cb){ cb(null, 200, '<Ack>Success</Ack>'); } }, function(err, result){
    test('a 30-listing run reports progress at 25 and finishes all 30', !err && result.updated === 30 && marks.length === 1 && marks[0] === 25);
  }, function(snap){ if(snap.done % 25 === 0) marks.push(snap.done); });
  var status = ops.publicOfferStatus(ops.finishOfferRun(ops.beginOfferRun(), { updated: 1, skipped: [{ itemId: '9', kind: 'other', reason: 'eBay took too long' }, { itemId: '8', kind: 'sale', reason: 'In a markdown sale. Auto-accept will be set after the sale ends.', retryAfter: '2026-12-04T00:00:00.000Z' }] }, 'finished'));
  test('offer status has counts, a few errors, and the retry queue', status.state === 'finished' && status.updated === 1 && status.skipped === 2 && status.failed.length === 1 && status.failed[0].message === 'eBay took too long' && status.waiting_count === 1 && !status.access_token);
  test('offer status route uses the backup token', has("'/api/ops/offer-status'") && fs.readFileSync('xrt-access.js', 'utf8').indexOf("'/api/ops/offer-status'") > 0);
  test('settings shows the last auto-accept run', ops.settingsPageHtml(settings, 'admin', { at: '2026-12-01T04:36:00.000Z', updated: 0, skipped: [{ reason: 'In a markdown sale. Auto-accept will be set after the sale ends.' }] }).indexOf('Updated 0, skipped 1') > 0);
  test('payout page names the Monday-Sunday week', ops.payoutsPageHtml({ bounds: ending, summary: sheetSum }, 'admin', '').indexOf('Monday through Sunday') > 0);
  var opsNames = {};
  content.replace(/ops\.([A-Za-z0-9_]+)/g, function(_, name){ opsNames[name] = true; });
  var missingOps = Object.keys(opsNames).filter(function(name){ return typeof ops[name] !== 'function'; });
  if(missingOps.length) console.log('    missing ops exports: ' + missingOps.join(', '));
  test('every ops call in server.js is exported', missingOps.length === 0 && typeof ops.pullActiveListings === 'function');
})();

section('SELLER OPS — server timers do not crash');
(function(){
  var fs = require('fs');
  var os = require('os');
  var path = require('path');
  var https = require('https');
  var dir = path.join(os.tmpdir(), 'xrt-offer-crash-' + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ebay-tokens.json'), JSON.stringify({ access_token: 'test-token', expires_at: Date.now() + 3600000 }));
  process.env.DATA_DIR = dir;
  process.env.PORT = '0';
  var calls = [];
  var revises = [];
  var onRevise = null;
  var origRequest = https.request;
  https.request = function(options, cb){
    var urlPath = options.path || '';
    calls.push(urlPath);
    var hdrs = options.headers || {};
    var callName = hdrs['X-EBAY-API-CALL-NAME'] || hdrs['x-ebay-api-call-name'] || '';
    if(/^Revise/.test(callName)){ revises.push(callName); if(onRevise) onRevise(); }
    var res = new (require('events').EventEmitter)();
    res.statusCode = 200;
    res.headers = { location: 'https://api.ebay.com/sell/marketing/v1/item_price_markdown/PROMO1' };
    var body = urlPath.indexOf('/ws/api.dll') >= 0
      ? '<Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><Item><ItemID>1001</ItemID><Title>Monitor</Title><SKU>10</SKU><ListingType>FixedPriceItem</ListingType><QuantityAvailable>1</QuantityAvailable><WatchCount>1</WatchCount><StartTime>2026-11-01T00:00:00.000Z</StartTime><SellingStatus><CurrentPrice currencyID="USD">100.00</CurrentPrice></SellingStatus><PrimaryCategory><CategoryID>177</CategoryID></PrimaryCategory></Item></ActiveList>'
      : '{"promotions":[],"reportTaskStatus":"PENDING"}';
    var req = { on: function(){ return req; }, write: function(){ return req; }, end: function(){ cb(res); res.emit('data', Buffer.from(body)); res.emit('end'); } };
    return req;
  };
  var crashed = null;
  var saved = false;
  var retryRevises = -1, raceFlag = null;
  var offReads = false, offRevises = -1, offLogged = false, offCache = null, offDrafts = false, onRevises = -1, weeklyPromo = null;
  var activeFile = path.join(dir, 'active-listings.json');
  try {
    var app = require('./server');
    // a price that changed since the last read (90 -> 100), so the auto-accept step has something to do
    fs.writeFileSync(activeFile, JSON.stringify({ at: 'x', items: [{ itemId: '1001', price: 90 }] }));
    var logged = []; var origLog = console.log; console.log = function(){ logged.push(Array.prototype.join.call(arguments, ' ')); };
    // an old finished promoted report (more than 6 days old) with rows: the weekly step must refresh it without dropping them
    var weeklySeed = { at: new Date(Date.now() - 10 * 86400000).toISOString(), reportAt: '2026-11-26T20:00:00.000Z', dateFrom: '2026-11-19T20:00:00.000Z', dateTo: '2026-11-26T20:00:00.000Z', pending: false, failed: false, numbersMissing: false, taskId: '', suggestions: [{ itemId: '77', title: 'Kept row', ad_fees: 2, attributed_sales: 20, text: 'Check the rate in Seller Hub.', apply: false }], note: '' };
    fs.writeFileSync(path.join(dir, 'promoted-report.json'), JSON.stringify(weeklySeed));
    app.weeklySellerOps();            // switch is OFF by default: reads and drafts run, no revise
    try { weeklyPromo = JSON.parse(fs.readFileSync(path.join(dir, 'promoted-report.json'), 'utf8')); } catch(e){}
    console.log = origLog;
    offReads = calls.some(function(p){ return p.indexOf('/ws/api.dll') >= 0; });
    offRevises = revises.length;
    offLogged = logged.some(function(l){ return l.indexOf('auto-accept revise skipped, switch off') >= 0; });
    try { offCache = JSON.parse(fs.readFileSync(activeFile, 'utf8')); } catch(e){}
    offDrafts = fs.existsSync(path.join(dir, 'markdown-drafts.json'));
    // the deferred-offer retry runs with the switch OFF (it only finishes changes that were already confirmed)
    var before = revises.length;
    fs.writeFileSync(path.join(dir, 'offer-run.json'), JSON.stringify({ state: 'finished', waiting: [{ itemId: '1001', kind: 'sale', retryAfter: '2020-01-01T00:00:00.000Z' }] }));
    app.retryDeferredOffers();
    retryRevises = revises.length - before;
    fs.writeFileSync(path.join(dir, 'seller-settings.json'), JSON.stringify({ auto_sync: true }));
    fs.writeFileSync(activeFile, JSON.stringify({ at: 'x', items: [{ itemId: '1001', price: 90 }] }));
    app.weeklySellerOps();            // switch ON: the revise step runs too
    onRevises = revises.length;
    app.applyAutoAcceptAll(function(err){ saved = !err; });
    // the race: Kendall turns the switch OFF while an auto-accept run is in flight. The run must not write the old value back.
    fs.writeFileSync(path.join(dir, 'seller-settings.json'), JSON.stringify({ auto_sync: true }));
    onRevise = function(){ fs.writeFileSync(path.join(dir, 'seller-settings.json'), JSON.stringify({ auto_sync: false, best_offer_accept_pct: 66 })); onRevise = null; };
    app.applyAutoAcceptAll(function(){});
    onRevise = null;
    try { raceFlag = JSON.parse(fs.readFileSync(path.join(dir, 'seller-settings.json'), 'utf8')); } catch(e){}
  } catch(err){
    crashed = err;
  } finally {
    https.request = origRequest;
  }
  test('weekly job and Settings save run against fake eBay', !crashed && saved && calls.some(function(p){ return p.indexOf('/ws/api.dll') >= 0; }) && fs.existsSync(path.join(dir, 'offer-run.json')));
  // changed on purpose (round 4d): the switch used to stop the whole weekly run; now it only stops the step that changes listings
  test('(round 4d) sync switch OFF: active listings are still read and refreshed, markdown drafts still built, ZERO revise calls, and it logs "skipped, switch off"', offReads && offRevises === 0 && offLogged && offCache && offCache.items && offCache.items[0].price === 100 && offDrafts);
  test('the weekly promoted step keeps the old rows, report time and window, and writes the two-task fields', weeklyPromo && weeklyPromo.suggestions.length === 1 && weeklyPromo.suggestions[0].title === 'Kept row' && weeklyPromo.reportAt === '2026-11-26T20:00:00.000Z' && weeklyPromo.dateFrom === '2026-11-19T20:00:00.000Z' && weeklyPromo.dateTo === '2026-11-26T20:00:00.000Z' && weeklyPromo.tasks && weeklyPromo.tasks.CPS && weeklyPromo.tasks.CPC && weeklyPromo.note === 'eBay did not start a report.' && weeklyPromo.pending === false);
  test('a weekly run that eBay refused does not move the saved time, so the next 6-hourly run tries again', weeklyPromo && Date.now() - Date.parse(weeklyPromo.at) > 9 * 86400000);
  test('(round 4d) the deferred-offer retry runs with the switch OFF', retryRevises > 0);
  test('(round 4d) a settings Save made while an auto-accept run is in flight is not undone by the run (switch and percent stay as saved)', raceFlag && raceFlag.auto_sync === false && raceFlag.best_offer_accept_pct === 66);
  test('(round 4d) sync switch ON: the auto-accept revise step runs', onRevises > 0);
  if(crashed) console.log('    crash: ' + crashed.message);
})();

section('PHOTO REPAIR');
(function(){
  var ops = require('./xrt-seller-ops');
  var list = ops.photoRepairSkuList([
    { sku: 4000, ebay_item_id: '9', listed_at: new Date().toISOString() },
    { sku: 1, ebay_item_id: '8', listed_at: '2020-01-01T00:00:00.000Z' },
    { sku: '3096', ebay_item_id: '1', listed_at: '2020-01-01T00:00:00.000Z' },
    { sku: '3099', ebay_item_id: '2', listed_at: new Date().toISOString(), listing: { custom_sku: '3099-B1' } },
    { sku: '3095', ebay_item_id: '3', listed_at: new Date().toISOString(), sale: { sold_price: 10 } }
  ], Date.now());
  test('recent repair list does not force old SKUs and skips sold and boxed SKUs', list.indexOf('4000') >= 0 && list.indexOf('3096') < 0 && list.indexOf('3106') < 0 && list.indexOf('3099') < 0 && list.indexOf('3095') < 0 && list.indexOf('1') < 0 && list.length === 1);
  var xml = ops.revisePicturesXml('55', ['https://i.ebayimg.com/a.jpg']);
  test('photo repair revises pictures only', xml.indexOf('<PictureURL>') > 0 && xml.indexOf('StartPrice') < 0 && xml.indexOf('<Title>') < 0 && xml.indexOf('BestOffer') < 0);
  test('only eBay-hosted pictures count as present', ops.ebayHostedPhotoCount('<PictureDetails><PictureURL>https://i.ebayimg.com/a.jpg</PictureURL><PictureURL>https://xrt-scanner.onrender.com/api/photo/1/photo_1</PictureURL></PictureDetails>') === 1);
  test('repair endpoint is backup-token and dry-run capable', has("'/api/ops/repair-photos'") && has("query.apply === '1'") && fs.readFileSync('xrt-access.js','utf8').indexOf("'/api/ops/repair-photos'") > 0);
  var pics = ops.classifyEbayPictures('<PictureDetails><PictureURL>https://xrt-scanner.onrender.com/api/photo/3096/photo_1</PictureURL></PictureDetails>');
  test('a private photo URL is not an eBay picture', pics.kind === 'private-app-url' && pics.hosted === 0 && ops.classifyEbayPictures('<Item></Item>').kind === 'none');
  var zipPath = require('path').join(require('os').tmpdir(), 'xrt-photo-zip-' + process.pid + '.zip');
  fs.writeFileSync(zipPath, ops.zipStored([{ name: 'photo_1.jpg', data: Buffer.from('jpeg-bytes') }]));
  var listed = require('child_process').execFileSync('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.read("photo_1.jpg").decode())', zipPath], { encoding: 'utf8' }).trim();
  test('photo zip opens and contains the jpeg', listed === 'jpeg-bytes');
  test('photo zip download is behind login or the backup token', has('/photos/') && fs.readFileSync('xrt-access.js','utf8').indexOf('ops\\/photos') > 0);
  test('startup reports how many item folders are on disk', has('[DISK] DATA_DIR=') && has('itemFolders='));
  test('Clear page hides listings and leaves the item folders', (function(){
    var src = fs.readFileSync('server.js','utf8');
    var start = src.indexOf("req.url==='/api/clear-listings'");
    var end = src.indexOf('Force rebuild of listings.json', start);
    var block = src.slice(start, end);
    return block.indexOf('hideEveryListing') > 0 && block.indexOf('rmSync') < 0 && block.indexOf('archiveItemFolder') < 0 && src.indexOf('hidden_from_page') > 0;
  })());
  test('only an explicit DELETE removes an item folder', has('function deleteItemFolder(') && has('confirm:"DELETE"') && has('Type DELETE to remove') && has('function archiveItemFolder('));
})();

section('SNAPSHOT RESTORE');
(function(){
  var fs = require('fs');
  var os = require('os');
  var path = require('path');
  var child = require('child_process');
  var ops = require('./xrt-seller-ops');
  test('snapshot restore accepts every numeric SKU and still blocks secrets', ops.snapshotItemFile('items/3092/photo_1.jpg').sku === '3092' && ops.snapshotItemFile('items/3095/photo_1.jpg').sku === '3095' && ops.snapshotItemFile('items/3107/listing.json').file === 'listing.json' && ops.snapshotItemFile('items/3096/photo_1.jpg').sku === '3096' && ops.snapshotItemFile('./items/3106/listing.json').file === 'listing.json' && !ops.snapshotItemFile('ebay-tokens.json') && !ops.snapshotItemFile('orders.json') && !ops.snapshotItemFile('seller-settings.json') && !ops.snapshotItemFile('items/3096/../../ebay-tokens.json') && !ops.snapshotItemFile('/data/xrt-data/ebay-tokens.json') && !ops.snapshotItemFile('items/3099-B1/photo_1.jpg'));
  var report = ops.snapshotSkuReport({ '3096': { 'listing.json': '{"ebay_item_id":"555","sku":3096}', 'photo_1.jpg': true, 'photo_2.jpg': true }, '3092': { 'photo_1.jpg': true } });
  test('snapshot report lists only the SKUs that are present', report.length === 2 && report[0].sku === '3092' && report[0].photoCount === 1 && report[1].sku === '3096' && report[1].photoCount === 2 && report[1].itemId === '555');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-snap-'));
  fs.mkdirSync(path.join(dir, 'items', '3096'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'items', '2000'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'items', '3096', 'listing.json'), JSON.stringify({ sku: 3096, ebay_item_id: '111222333' }));
  fs.writeFileSync(path.join(dir, 'items', '3096', 'photo_1.jpg'), 'jpeg-a');
  fs.writeFileSync(path.join(dir, 'items', '3096', 'photo_2.jpg'), 'jpeg-b');
  fs.writeFileSync(path.join(dir, 'items', '2000', 'photo_1.jpg'), 'other');
  fs.writeFileSync(path.join(dir, 'ebay-tokens.json'), '{"access_token":"secret-token"}');
  fs.writeFileSync(path.join(dir, 'orders.json'), '{"orders":[]}');
  fs.writeFileSync(path.join(dir, 'seller-settings.json'), '{"best_offer_accept_pct":80}');
  var tarPath = path.join(os.tmpdir(), 'pre-clear-99.tar.gz');
  child.execFileSync('tar', ['-czf', tarPath, '-C', dir, '.']);
  var dry = ops.inspectSnapshot(tarPath);
  var row = dry.skus.filter(function(r){ return r.sku === '3096'; })[0];
  var also = dry.skus.filter(function(r){ return r.sku === '2000'; })[0];
  test('inspect lists every SKU in the snapshot', row.inSnapshot === true && row.photoCount === 2 && row.itemId === '111222333' && also && also.photoCount === 1 && dry.members.some(function(m){ return m.sku === '2000'; }) && dry.members.some(function(m){ return m.sku === '3096'; }) && dry.members.every(function(m){ return m.sku === '3096' || m.sku === '2000'; }));
  var dest = path.join(dir, 'restored');
  fs.mkdirSync(path.join(dest, '3096'), { recursive: true });
  fs.writeFileSync(path.join(dest, '3096', 'photo_1.jpg'), 'keep-me');
  var unnamed = ops.restoreSnapshot(tarPath, path.join(dir, 'empty-restore'));
  var applied = ops.restoreSnapshot(tarPath, dest, ['3096']);
  var restored = JSON.parse(fs.readFileSync(path.join(dest, '3096', 'listing.json'), 'utf8'));
  test('restore needs a SKU list, restores only those folders, and does not overwrite a photo', unnamed.restored.length === 0 && unnamed.note === 'Name the SKUs to restore.' && applied.restored.join(',') === '3096' && applied.skipped.indexOf('3096/photo_1.jpg') >= 0 && restored.hidden_from_page === true && restored.ebay_item_id === '111222333' && fs.readFileSync(path.join(dest, '3096', 'photo_1.jpg'), 'utf8') === 'keep-me' && fs.readFileSync(path.join(dest, '3096', 'photo_2.jpg'), 'utf8') === 'jpeg-b' && !fs.existsSync(path.join(dest, '2000')) && !fs.existsSync(path.join(dest, 'ebay-tokens.json')) && !fs.existsSync(path.join(dest, 'orders.json')) && !fs.existsSync(path.join(dest, 'seller-settings.json')));
  var access = require('./xrt-access');
  test('snapshot ops routes use the backup token', access.isPublicPath('GET', '/api/ops/snapshots') && access.isPublicPath('GET', '/api/ops/snapshots/restore') && has("'/api/ops/snapshots'") && has("'/api/ops/snapshots/restore'") && has('listSafetySnapshots') && has('resolvePreClearSnapshot'));
})();

section('SELLER OPS — save uses the same token as orders');
(function(){
  var fs = require('fs');
  var os = require('os');
  var path = require('path');
  var dir = path.join(os.tmpdir(), 'xrt-same-token-' + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ebay-tokens.json'), JSON.stringify({
    access_token: 'live-token',
    refresh_token: 'refresh-token',
    expires_at: 1
  }));
  var scriptPath = path.join(dir, 'check.js');
  fs.writeFileSync(scriptPath, [
    "process.env.DATA_DIR = " + JSON.stringify(dir) + ";",
    "process.env.PORT = '0';",
    "var https = require('https');",
    "var events = require('events');",
    "var seen = [];",
    "https.request = function(options, cb){",
    "  var headers = options.headers || {};",
    "  seen.push(String(headers.Authorization || headers.authorization || ''));",
    "  var urlPath = options.path || '';",
    "  var res = new events.EventEmitter();",
    "  res.headers = {};",
    "  var body;",
    "  if(urlPath.indexOf('/identity/') >= 0){ res.statusCode = 400; body = '{\"error\":\"invalid_scope\",\"error_description\":\"scope not granted\"}'; }",
    "  else if(urlPath.indexOf('/ws/api.dll') >= 0){ res.statusCode = 200; body = '<Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><Item><ItemID>1001</ItemID><Title>Monitor</Title><ListingType>FixedPriceItem</ListingType><QuantityAvailable>1</QuantityAvailable><WatchCount>0</WatchCount><StartTime>2026-11-01T00:00:00.000Z</StartTime><SellingStatus><CurrentPrice currencyID=\"USD\">40.00</CurrentPrice></SellingStatus><PrimaryCategory><CategoryID>177</CategoryID></PrimaryCategory></Item></ActiveList>'; }",
    "  else { res.statusCode = 200; body = '{\"orders\":[{\"orderId\":\"1\",\"creationDate\":\"2026-11-30T22:23:00.000Z\",\"lineItems\":[{\"title\":\"Monitor\",\"sku\":\"10\",\"quantity\":1,\"lineItemCost\":{\"value\":\"40\"}}]}]}'; }",
    "  var req = { on: function(){ return req; }, setTimeout: function(){ return req; }, destroy: function(){}, write: function(){ return req; }, end: function(){ cb(res); res.emit('data', Buffer.from(body)); res.emit('end'); return req; } };",
    "  return req;",
    "};",
    "var app = require(" + JSON.stringify(path.resolve('server.js')) + ");",
    "app.applyAutoAcceptAll(function(err){",
    "  app.syncOrdersQuiet(function(err2, saved){",
    "    console.log(JSON.stringify({ save: err ? String(err.message) : 'ok', orders: err2 ? String(err2.message) : ((saved && saved.orders) ? saved.orders.length : 0), auth: seen }));",
    "    process.exit(0);",
    "  });",
    "});"
  ].join('\n'));
  var output = '';
  try {
    output = require('child_process').execFileSync(process.execPath, [scriptPath], { encoding: 'utf8', timeout: 20000 });
  } catch(err){
    output = String(err.stdout || '') + String(err.stderr || '') + String(err.message || '');
  }
  var jsonLine = output.trim().split('\n').filter(function(line){ return line.charAt(0) === '{'; }).pop();
  var parsed = null;
  try { parsed = JSON.parse(jsonLine); } catch(e){ parsed = null; }
  if(!parsed) console.log('    same-token output: ' + output.slice(-500));
  test('save succeeds when orders sync can use the current token', !!parsed && parsed.save === 'ok' && parsed.orders >= 1 && parsed.auth.some(function(header){ return header.indexOf('Bearer live-token') === 0; }));
})();

section('DISK CLEANUP');
(function(){
  var fs = require('fs');
  var os = require('os');
  var path = require('path');
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  var day = 86400000;
  var now = Date.parse('2026-12-01T00:00:00.000Z');
  test('retention defaults to 30 photo days and 14 snapshot days', ops.defaultSettings().photo_keep_days === 30 && ops.normalizeSettings({}).snapshot_keep_days === 14 && ops.normalizeSettings({ photo_keep_days: 45, snapshot_keep_days: 7 }).photo_keep_days === 45 && ops.normalizeSettings({ photo_keep_days: 0, snapshot_keep_days: 'no' }).snapshot_keep_days === 14);
  test('settings page keeps the retention fields', ops.settingsPageHtml(ops.defaultSettings(), 'admin').indexOf('photo_keep_days') > 0 && ops.settingsPageHtml(ops.defaultSettings(), 'admin').indexOf('snapshot_keep_days') > 0);
  var old = { ebay_item_id: '555', listed_at: new Date(now - 31 * day).toISOString(), hidden_from_page: true, title: 'Keep me' };
  var hosted = { kind: 'ebay-hosted', hosted: 2 };
  test('hosted photos older than 30 days can be removed', ops.planPhotoCleanup(old, hosted, now, 30).remove === true);
  test('unpublished items and items without an item id keep their photos', ops.planPhotoCleanup({ listed_at: old.listed_at }, hosted, now, 30).reason === 'no item id' && ops.planPhotoCleanup({ ebay_item_id: '555' }, hosted, now, 30).reason === 'not published' && ops.planPhotoCleanup({ ebay_item_id: '555', listed_at: new Date(now - 10 * day).toISOString() }, hosted, now, 30).remove === false);
  test('photos stay when eBay is not hosting them', ops.planPhotoCleanup(old, { kind: 'private-app-url', hosted: 0 }, now, 30).remove === false && ops.planPhotoCleanup(old, { kind: 'none', hosted: 0 }, now, 30).remove === false && ops.planPhotoCleanup(old, { kind: 'unread', hosted: 0 }, now, 30).remove === false);
  var snaps = ops.planSnapshotCleanup([
    { name: 'pre-clear-1.tar.gz', time: new Date(now - 40 * day).toISOString() },
    { name: 'pre-clear-2.tar.gz', time: new Date(now - 20 * day).toISOString() },
    { name: 'pre-clear-3.tar.gz', time: new Date(now - 10 * day).toISOString() },
    { name: 'orders.json', time: new Date(now - 40 * day).toISOString() }
  ], now, 14);
  test('old snapshots go and the newest one stays', snaps.keep === 'pre-clear-3.tar.gz' && snaps.remove.join(',') === 'pre-clear-2.tar.gz,pre-clear-1.tar.gz');
  test('the only snapshot is kept even when it is old', ops.planSnapshotCleanup([{ name: 'pre-clear-9.tar.gz', time: new Date(now - 40 * day).toISOString() }], now, 14).remove.length === 0);
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xrt-clean-'));
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify({ ebay_item_id: '555', title: 'Keep me', hidden_from_page: true }));
  fs.writeFileSync(path.join(dir, 'photo_1.jpg'), 'jpeg-bytes');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
  var cleaned = ops.cleanHostedPhotos(dir, true);
  var noted = ops.notePhotosCleaned(JSON.parse(fs.readFileSync(path.join(dir, 'listing.json'), 'utf8')), cleaned.removed, cleaned.bytes, '2026-12-01T00:00:00.000Z');
  fs.writeFileSync(path.join(dir, 'listing.json'), JSON.stringify(noted));
  var after = JSON.parse(fs.readFileSync(path.join(dir, 'listing.json'), 'utf8'));
  test('cleanup deletes photo files and keeps the listing record', cleaned.removed === 1 && !fs.existsSync(path.join(dir, 'photo_1.jpg')) && fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8') === 'keep' && after.ebay_item_id === '555' && after.title === 'Keep me' && after.hidden_from_page === true && after.photos_cleaned_at === '2026-12-01T00:00:00.000Z');
  test('disk endpoint is a backup-token dry run unless apply=1', access.isPublicPath('GET', '/api/ops/disk') && has("'/api/ops/disk'") && has('fs.statfsSync(DATA_DIR)') && has("safeJob('[CLEANUP]'") && has('maybeDailyCleanup'));
  var body = exFn('runDiskCleanup');
  test('cleanup log matches the daily line and leaves orders and offers alone', body.indexOf('cleanupLogLine') > 0 && ops.cleanupLogLine(2, 3 * 1024 * 1024, 1) === '[CLEANUP] photos removed for 2 items, freed 3 MB; snapshots removed 1' && body.indexOf('ORDERS') < 0 && body.indexOf('applyAutoAccept') < 0 && body.indexOf('beginOfferRun') < 0 && body.indexOf('hidden_from_page') < 0);
})();

section('SEALED / OPEN-BOX CONDITION AND READ-ONLY LOOKUP');
(function(){
  var cond = require('./xrt-condition');
  var access = require('./xrt-access');
  function blob(listing){ return [listing.title, listing.condition_box, listing.description_html].join('\n'); }
  function draft(title, box, html){
    return { listing: { title: title, condition_box: box, description_html: html, condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false, notes: '' } };
  }
  var nos = draft('HP 55X CE255XC Black High Yield Toner Cartridge', 'Unused and untested. No functionality testing was performed.', '<h3>Testing Notes</h3><p>No testing was performed. The item is unused and untested.</p>');
  nos.meta.notes = 'new old stock. Box has wear.';
  nos.meta.voice_transcript = nos.meta.notes;
  var nosDecision = cond.applyRecord(nos);
  test('NOS with box wear is condition 1000', nosDecision.id === 1000 && nos.listing.condition_id === 1000);
  test('NOS title keeps Sealed inside 80 characters', /\bSealed\b/.test(nos.listing.title) && /New Old Stock/i.test(nos.listing.title) && nos.listing.title.length <= 80);
  test('NOS condition text is factory sealed with shelf wear', /Factory sealed/.test(nos.listing.condition_box) && /Box has shelf wear/.test(nos.listing.condition_box));
  test('NOS copy has no untested wording', !cond.hasUntestedWording(blob(nos.listing)));

  var opened = draft('EVGA CPU Cooler New', 'New, unused and untested.', '<p>No functionality testing was performed.</p>');
  opened.meta.notes = 'new open box';
  opened.meta.voice_transcript = opened.meta.notes;
  opened.meta.grade = 'A';
  var openDecision = cond.applyRecord(opened);
  test('new open box is condition 1500 even if a guessed grade was A', openDecision.id === 1500 && opened.listing.condition_id === 1500);
  test('open box copy has no untested wording', !cond.hasUntestedWording(blob(opened.listing)) && /open box/i.test(opened.listing.condition_box));

  var sealed = draft('HP 410A Toner', 'untested', '<p>not tested</p>');
  sealed.meta.notes = 'sealed';
  test('the word sealed is condition 1000', cond.applyRecord(sealed).id === 1000 && /\bSealed\b/.test(sealed.listing.title) && !cond.hasUntestedWording(blob(sealed.listing)));

  var used = draft('Dell Monitor', 'Scratches on the bezel. Untested.', '<p>Untested. Sold as-is.</p>');
  used.meta.notes = 'used, untested, scratches on the bezel';
  used.meta.grade = 'B';
  var usedDecision = cond.applyRecord(used);
  test('a used item with untested notes stays Used and keeps the wording', usedDecision.id === 3000 && /untested/i.test(used.listing.condition_box) && /untested/i.test(used.listing.description_html));

  var chosen = draft('Widget', 'See photos.', '<p>See photos.</p>');
  chosen.meta.grade = 'B';
  chosen.meta.grade_explicit = true;
  chosen.meta.notes = 'light scratches';
  test('an explicit grade B is still Used', cond.applyRecord(chosen).id === 3000 && chosen.meta.condition_source === 'explicit_grade');

  function bose3142(){
    return {
      sku: '3142',
      listing: {
        title: 'Bose Companion 2 Series III Speakers - For Parts',
        condition_box: 'For parts or repair. Pair of speakers.',
        description_html: '<p>For parts or repair.</p>',
        condition_id: 3000,
        selected_box: '20x16x11 (from 20x16x15)'
      },
      meta: {
        grade: 'B',
        grade_explicit: false,
        condition_source: 'default',
        condition_id: 3000,
        voice_transcript: '4 lbs 10x10x7. Pair of Bose companion 2 series III speakers.',
        notes: '',
        shelf: 'E4'
      }
    };
  }
  var boseItem = bose3142();
  var boseDecision = cond.applyRecord(boseItem);
  test('SKU 3142-E4 for-parts title and condition box submit as 7000, not Used', boseDecision.id === 7000 && boseDecision.source === 'parts_copy' && boseItem.listing.condition_id === 7000 && boseItem.meta.condition_source === 'parts_copy');
  var bosePublished = cond.publishConditionId(boseDecision, ['1000', '1500', '3000', '7000'], 'B', false, function(){ return 3000; });
  test('SKU 3142-E4 is not mapped back to Used 3000', bosePublished.id === 7000);
  test('SKU 3142-E4 says the condition came from the title and condition box', cond.conditionHowText(boseDecision, boseItem) === 'Taken from the title and condition box.');
  var defaulted = draft('Dell Monitor', 'Scratches on the bezel.', '<p>See photos.</p>');
  defaulted.meta.grade = 'B';
  defaulted.meta.grade_explicit = false;
  defaulted.meta.notes = 'light scratches on the bezel';
  var defaultedDecision = cond.applyRecord(defaulted);
  test('a grade nobody chose stays Used and is marked defaulted', defaultedDecision.id === 3000 && defaultedDecision.source === 'default' && cond.conditionHowText(defaultedDecision, defaulted) === 'Condition was not chosen, defaulted.');
  var chosenParts = draft('Bose Speakers - For Parts', 'For parts or repair.', '<p>See photos.</p>');
  chosenParts.meta.grade = 'B';
  chosenParts.meta.grade_explicit = true;
  chosenParts.meta.notes = 'light scratches';
  test('an explicit grade B stays Used even when the title says For Parts', cond.applyRecord(chosenParts).id === 3000 && chosenParts.meta.condition_source === 'explicit_grade');
  test('a For Parts title with Used warns in plain words', cond.conditionConflictWarning(chosenParts, 3000) === 'The title says for parts, but the condition is Used (3000).');
  var sealedDespiteTitle = draft('HP Toner - For Parts', 'Factory sealed.', '<p>sealed</p>');
  sealedDespiteTitle.meta.notes = 'new old stock';
  sealedDespiteTitle.meta.grade = 'B';
  sealedDespiteTitle.meta.grade_explicit = false;
  test('sealed notes stay New 1000 even if the title says For Parts', cond.applyRecord(sealedDespiteTitle).id === 1000);
  var openedDespiteTitle = draft('Cooler - For Parts', 'New, open box.', '<p>opened</p>');
  openedDespiteTitle.meta.notes = 'new open box';
  openedDespiteTitle.meta.grade = 'B';
  openedDespiteTitle.meta.grade_explicit = false;
  test('opened notes stay New other 1500', cond.applyRecord(openedDespiteTitle).id === 1500);
  var overridden = bose3142();
  overridden.condition_override = { id: 3000 };
  test('a saved condition choice is what gets submitted', cond.applyRecord(overridden).id === 3000 && overridden.meta.condition_source === 'override');
  test('card labels match the eBay names', cond.conditionChoiceLabel(7000) === 'For parts or not working (7000)' && cond.conditionChoiceLabel(3000) === 'Used (3000)' && cond.conditionChoiceLabel(1000) === 'New (1000)' && cond.conditionChoiceLabel(1500) === 'New other / Open box (1500)');
  var chosenNos = draft('HP Toner', 'untested', '<p>untested</p>');
  chosenNos.meta.grade = 'C';
  chosenNos.meta.grade_explicit = true;
  chosenNos.meta.notes = 'factory sealed, box has wear';
  test('an explicit used grade wins over NOS, and untested wording still comes out', cond.applyRecord(chosenNos).id === 3000 && chosenNos.listing.condition_id === 3000 && !cond.hasUntestedWording(blob(chosenNos.listing)) && /\bSealed\b/.test(chosenNos.listing.title));

  test('unopened is New and unsealed is New other', cond.resolveCondition({ notes: 'unopened' }).id === 1000 && cond.resolveCondition({ notes: 'unsealed' }).id === 1500);
  test('box damage is kept and does not downgrade a sealed item', (function(){
    var d = cond.resolveCondition({ notes: 'factory sealed. Corner is crushed.' });
    return d.id === 1000 && /Corner is crushed/.test(cond.sealedConditionText('factory sealed. Corner is crushed.', d.pack));
  })());
  var note3191 = 'Lot of five Dell wd19s docking station sealed New Old stock part number 07gfhn with power supply box has light cosmetic damage has x written on box 18 lb 12x12x12';
  var closer3191 = 'Please see pictures for condition and what\'s included. Only the items shown are included.';
  function lot3191(extra){
    return {
      sku: '3191',
      listing: {
        title: 'Lot of 5 Dell WD19S Docking Station',
        condition_box: 'The model wrote a clean condition and this should not survive as the raw note.',
        description_html: '<h3>Overview</h3><p>Five Dell WD19S docks.</p><h3>Condition</h3><p>' + note3191 + (extra || '') + '</p><h3>Testing Notes</h3><p>Untested. No testing was performed.</p><p>' + closer3191 + '</p>',
        condition_id: 3000,
        is_lot: true,
        lot_quantity: 5
      },
      meta: { grade: 'B', grade_explicit: false, notes: note3191, voice_transcript: note3191 }
    };
  }
  var rec3191 = lot3191();
  var dec3191 = cond.applyRecord(rec3191, note3191);
  var again3191 = cond.applyRecord(rec3191, note3191);
  test('3191 sealed lot stays New, says Sealed, and does not say untested', dec3191.id === 1000 && again3191.id === 1000 && /\bSealed\b/.test(rec3191.listing.title) && !cond.hasUntestedWording(blob(rec3191.listing)));
  test('3191 condition box is clean sentences, not the raw note twice', rec3191.listing.condition_box === 'Factory sealed. New old stock. An X is written on the box. The box has light cosmetic damage. Power supply is included.' && (rec3191.listing.condition_box.match(/Lot of five/gi) || []).length === 0 && !/\b18\s*lb\b/i.test(rec3191.listing.condition_box) && !/12x12x12/.test(rec3191.listing.condition_box) && !/part number/i.test(rec3191.listing.condition_box) && (rec3191.listing.condition_box.match(/cosmetic damage/gi) || []).length === 1);
  test('3191 description keeps the X and the closing line, without the dictation or the weight', (function(){
    var html = rec3191.listing.description_html;
    return /An X is written on the box/.test(html) && html.indexOf(closer3191) > 0 && (html.match(/Please see pictures/g) || []).length === 1 && !/Lot of five Dell wd19s/i.test(html) && !/\b18\s*lb\b/i.test(html) && !/12x12x12/.test(html) && !/per seller notes/i.test(html);
  })());
  var sellerPhrase = lot3191(' per seller notes');
  sellerPhrase.meta.notes = note3191 + ' per seller notes';
  sellerPhrase.meta.voice_transcript = sellerPhrase.meta.notes;
  cond.applyRecord(sellerPhrase, sellerPhrase.meta.notes);
  test('3191 drops an internal per seller notes phrase', !/per seller notes/i.test(sellerPhrase.listing.condition_box + sellerPhrase.listing.description_html) && /An X is written on the box/.test(sellerPhrase.listing.condition_box));
  var sangomaOverview = 'Lot of 9 Sangoma S500 IP phones with handsets and stands, pulled from a working office.';
  var stevensOverview = 'Lot of Stevens microphones with clips, cables, and stands, pulled from a working radio station and sold together.';
  var rawDock = 'Lot of five docking stations, has an X on the box 11lbs 12x12x8';
  var voiceOnly = 'Lot of five spare handsets pulled from the closet and marked with tape on the bag';
  function lotOverviewRecord(sku, pasted, note){
    return {
      sku: sku,
      listing: {
        title: 'Lot of 9 Sangoma S500 IP Phones',
        condition_box: pasted,
        description_html: '<h3>Overview</h3><p>' + sangomaOverview + '</p><p>' + stevensOverview + '</p><h3>Condition</h3><p>' + pasted + '</p>',
        condition_id: 3000
      },
      meta: { grade: 'B', grade_explicit: true, notes: note, voice_transcript: note }
    };
  }
  var phones3190 = lotOverviewRecord('3190', rawDock, rawDock);
  cond.applyRecord(phones3190);
  test('a long Lot of 9 overview survives cleanup', sangomaOverview.length > 80 && phones3190.listing.description_html.indexOf(sangomaOverview) >= 0);
  test('a long Lot of overview with no count survives cleanup', stevensOverview.length > 80 && !/\blot of\s+\d/i.test(stevensOverview) && phones3190.listing.description_html.indexOf(stevensOverview) >= 0);
  test('a raw docking note with weight and box size is removed from the condition text', phones3190.listing.condition_box.toLowerCase().indexOf('lot of five docking') < 0 && phones3190.listing.condition_box.indexOf('11lbs') < 0 && phones3190.listing.condition_box.indexOf('12x12x8') < 0 && phones3190.listing.description_html.toLowerCase().indexOf('lot of five docking') < 0 && phones3190.listing.description_html.indexOf('11lbs') < 0 && phones3190.listing.description_html.indexOf('12x12x8') < 0);
  var mics3189 = lotOverviewRecord('3189', voiceOnly, voiceOnly);
  cond.applyRecord(mics3189);
  test('a pasted voice transcript is removed and the overviews stay', mics3189.listing.condition_box.indexOf(voiceOnly) < 0 && mics3189.listing.description_html.indexOf(voiceOnly) < 0 && mics3189.listing.description_html.indexOf(sangomaOverview) >= 0 && mics3189.listing.description_html.indexOf(stevensOverview) >= 0);
  var note3192 = 'Lot of five Dell wd19s docking station sealed New Old stock part number 07gfhn with power supply box has light cosmetic damage has x written on box 18 lb 12x12x12';
  var rec3192 = {
    sku: '3192',
    listing: {
      title: 'Lot of 5 Dell WD19S Docking Station Sealed',
      description_html: '<h3>Overview</h3><p>Lot of 3 Dell WD19S docking stations. 3x Power supplies included.</p>',
      condition_box: 'Factory sealed. New old stock.',
      is_lot: true,
      lot_quantity: 5,
      suggested_price: 427.5,
      item_specifics: { Brand: 'Dell', Model: 'WD19S' }
    },
    meta: { notes: note3192 },
    shipping_tier: { rawLbs: 11, rawOz: 0 }
  };
  var sib3191 = {
    sku: '3191',
    listing: { title: 'Lot of 5 Dell WD19S Docking Station Sealed', is_lot: true, lot_quantity: 5, suggested_price: 859.7, item_specifics: { Model: 'WD19S' } },
    shipping_tier: { rawLbs: 18, rawOz: 0 }
  };
  var flag3192 = cond.lotCountMismatch(rec3192, [sib3191]);
  test('3192 lot count flag names the note, the description, and the weight', flag3192 && flag3192.text === 'Note says 5, photos/description say 3, weight fits ~3' && flag3192.choices.join(',') === '3,5' && rec3192.listing.lot_quantity === 5 && rec3192.listing.suggested_price === 427.5);
  var picked3192 = cond.acceptLotCount(rec3192, 3, flag3192);
  test('picking 3 updates the lot size and leaves the price and description alone', picked3192.ok === true && rec3192.listing.lot_quantity === 3 && rec3192.listing.is_lot === true && /Lot of 3/.test(rec3192.listing.title) && rec3192.listing.suggested_price === 427.5 && /Lot of 3 Dell WD19S/.test(rec3192.listing.description_html) && /3x Power supplies/.test(rec3192.listing.description_html) && cond.lotCountMismatch(rec3192, [sib3191]) === null);
  test('a count that is not on the flag is refused', cond.acceptLotCount(rec3192, 4, flag3192).ok === false && rec3192.listing.lot_quantity === 3);
  var agreed = { sku: '1', listing: { title: 'Lot of 2 Widgets', description_html: '<p>Lot of 2 widgets.</p>', is_lot: true, lot_quantity: 2, item_specifics: { Model: 'ZZ9' } }, meta: { notes: 'lot of two' }, shipping_tier: { rawLbs: 4, rawOz: 0 } };
  var agreedSib = { sku: '2', listing: { title: 'Widget ZZ9', is_lot: false, lot_quantity: 1, item_specifics: { Model: 'ZZ9' } }, shipping_tier: { rawLbs: 2, rawOz: 0 } };
  test('matching note, description, and weight do not raise a flag', cond.lotCountMismatch(agreed, [agreedSib]) === null);
  test('plain new without packaging is New other', cond.resolveCondition({ notes: 'unused, no box' }).id === 1500 && cond.resolveCondition({ notes: 'brand new' }).id === 1500);
  var crowded = cond.ensureSealedTitle('HP LaserJet Extra Words The Item With Photos And More Filler Text That Makes This Title Much Too Long For eBay', { nos: true, sealed: true });
  test('a long sealed title drops other words before Sealed', crowded.length <= 80 && /\bSealed\b/.test(crowded) && crowded.indexOf('Sealed') > crowded.length - 12);

  var missing = cond.publishConditionId(cond.resolveCondition({ notes: 'new old stock' }), [], 'B', false, function(){ return 3000; });
  test('NOS is sent when the category valid-conditions list is missing', missing.id === 1000 && /no category valid-conditions list/.test(missing.note));
  var rejected = cond.publishConditionId(cond.resolveCondition({ notes: 'sealed' }), ['3000', '7000'], 'B', false, function(){ return 3000; });
  test('a keyword condition is still sent when the category list omits it', rejected.id === 1000 && /sending it anyway/.test(rejected.note));
  test('a normal used grade still follows the category list', cond.publishConditionId(cond.resolveCondition({ notes: 'scratches', grade: 'B' }), ['3000', '7000'], 'B', false, function(){ return 3000; }).id === 3000);

  var sampleXml = '<GetItemResponse><Ack>Success</Ack><Item><ItemID>123456789012</ItemID><SKU>3096-B1</SKU><Title>HP 55X Toner Sealed</Title>'
    + '<ConditionID>3000</ConditionID><ConditionDisplayName>Used</ConditionDisplayName><ConditionDescription>Unused and untested.</ConditionDescription>'
    + '<Description><![CDATA[<p>No testing was performed.</p>]]></Description><Seller><UserID>xtremeco-recytech</UserID></Seller></Item></GetItemResponse>';
  var summary = cond.summarizeGetItem('3096-B1', sampleXml, null);
  test('GetItem summary reports condition fields and untested wording', summary.conditionId === '3000' && summary.conditionDisplayName === 'Used' && summary.conditionDescription === 'Unused and untested.' && summary.title === 'HP 55X Toner Sealed' && summary.hasUntestedWording === true && summary.sku === '3096-B1' && !summary.description);
  var other = cond.summarizeGetItem('9', sampleXml.replace('xtremeco-recytech', 'someone-else'), null);
  test('a listing on another eBay account is not returned', other.error === 'Not on the XRT eBay account' && !other.conditionId);
  var readXml = cond.getItemReadXml({ itemId: '123456789012' });
  var skuXml = cond.getItemReadXml({ sku: '3096-B1' });
  test('the lookup request is GetItem only', /<GetItemRequest\b/.test(readXml) && /<ItemID>123456789012<\/ItemID>/.test(readXml) && /<SKU>3096-B1<\/SKU>/.test(skuXml) && !/Revise|EndItem|AddItem|Relist/i.test(readXml + skuXml));
  var calls = [];
  cond.runReadOnlyLookup(['123456789012', '3096-B1'], {
    gapMs: 250,
    delay: function(ms, fn){ calls.push('wait:' + ms); fn(); },
    getItem: function(xml, cb){ calls.push(xml); cb(null, sampleXml); }
  }, function(err, result){
    test('a mocked lookup reads two items and writes nothing', !err && result.readOnly === true && result.wrote === false && result.items.length === 2 && result.items[0].conditionId === '3000' && calls[0].indexOf('GetItemRequest') > 0 && calls[1] === 'wait:250');
  });
  var tooMany = [];
  for(var n = 0; n < 41; n++) tooMany.push(String(100000000000 + n));
  cond.runReadOnlyLookup(tooMany, { getItem: function(){ throw new Error('should not call eBay'); } }, function(err){
    test('more than 40 ids is refused before any eBay call', err && /40/.test(err.message));
  });
  test('listing-condition is a backup-token ops route', access.isPublicPath('GET', '/api/ops/listing-condition') && access.isPublicPath('POST', '/api/ops/listing-condition') && has("'/api/ops/listing-condition'") && has('buddyAuth(req, res)'));
  test('the batch path no longer injects sealed-untested wording', !has('Sealed in original packaging — untested') && !has('If nothing was tested, say so plainly'));
  var reader = exFn('readListingConditions');
  test('the ops lookup only calls GetItem', reader.indexOf("ebayTradingCall('GetItem'") > 0 && !/ReviseItem|EndItem|AddItem|RelistItem|ReviseFixedPriceItem/.test(reader));

  function untouched(rec){
    return JSON.parse(JSON.stringify(rec));
  }
  var bare = { listing: { title: 'Sony Receiver', condition_box: 'See photos.', condition_id: 3000, suggested_price: 80 }, meta: { grade: 'B', grade_explicit: false, notes: 'light scratches' }, condition_id: 3000 };
  var bareBefore = untouched(bare);
  var bareDecision = cond.readConditionDecision(bare);
  test('reading a defaulted condition does not change the saved id', bareDecision.source === 'default' && bareDecision.id === 3000 && JSON.stringify(bare) === JSON.stringify(bareBefore) && cond.conditionNeedsChoice(bare) === true && /not chosen/.test(cond.conditionBlockReason(bare)) && /not changed/.test(cond.conditionBlockReason(bare)));
  var guessed = { listing: { title: 'Sony Receiver', condition_id: 1000 }, meta: { grade: 'A', grade_explicit: false, notes: 'looks clean' } };
  test('an AI grade nobody confirmed still needs a choice', cond.readConditionDecision(guessed).source === 'default' && cond.conditionNeedsChoice(guessed) === true && guessed.listing.condition_id === 1000);
  var pickedGrade = { listing: { title: 'Widget', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: true, notes: 'light scratches' } };
  test('a grade picked on the processor is a real condition choice', cond.readConditionDecision(pickedGrade).source === 'explicit_grade' && cond.conditionBlockReason(pickedGrade) === '');
  var cardPick = { listing: { title: 'Widget', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false }, condition_override: { id: 7000 } };
  test('a condition saved on the card is a real choice', cond.readConditionDecision(cardPick).source === 'override' && cond.readConditionDecision(cardPick).id === 7000 && cond.conditionBlockReason(cardPick) === '');
  var sealedBare = { listing: { title: 'HP Toner', condition_box: 'Factory sealed.', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false, notes: 'new old stock. Box has wear.' } };
  var sealedBefore = sealedBare.listing.condition_id;
  test('sealed notes are New without a grade and the saved id stays put', cond.readConditionDecision(sealedBare).id === 1000 && (cond.readConditionDecision(sealedBare).source === 'notes' || cond.readConditionDecision(sealedBare).source === 'sealed_not_used') && cond.conditionBlockReason(sealedBare) === '' && sealedBare.listing.condition_id === sealedBefore);
  var openedBare = { listing: { title: 'Cooler', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false, notes: 'new open box' } };
  test('opened notes are New other without a grade', cond.readConditionDecision(openedBare).id === 1500 && cond.conditionBlockReason(openedBare) === '');
  var partsBare = { listing: { title: 'Bose Speakers - For Parts', condition_box: 'For parts or repair.', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false, notes: 'light scratches' } };
  test('for-parts wording is a condition and is not the Used default', cond.readConditionDecision(partsBare).id === 7000 && cond.readConditionDecision(partsBare).source === 'parts_copy' && cond.conditionBlockReason(partsBare) === '');
  test('intake accepts the four real conditions and rejects a blank', cond.parseIntakeCondition(1000) === 1000 && cond.parseIntakeCondition('1500') === 1500 && cond.parseIntakeCondition(3000) === 3000 && cond.parseIntakeCondition(7000) === 7000 && cond.parseIntakeCondition('') === 0 && cond.parseIntakeCondition(999) === 0);
  var stamped = { listing: { title: 'HP Toner Sealed', condition_id: 1000 }, meta: { grade: 'B', grade_explicit: false, notes: 'sealed' } };
  cond.stampChosenCondition(stamped, 3000, 'intake');
  test('a tapped condition is what gets stored', stamped.condition_override.id === 3000 && stamped.listing.condition_id === 3000 && cond.conditionBlockReason(stamped) === '' && /\bSealed\b/.test(stamped.listing.title));

  function ready(over){
    var rec = {
      listing: { title: 'Widget', condition_id: 3000, suggested_price: 40, box_dimensions: '12x8x6' },
      meta: { grade: 'B', grade_explicit: true },
      condition_override: { id: 3000 },
      outputPhotos: ['photo_1', 'photo_2', 'photo_3', 'photo_4', 'photo_5'],
      ebay_category_id: 14981,
      shipping_tier: { rawLbs: 2, rawOz: 0, boxSize: '12x8x6' }
    };
    Object.keys(over || {}).forEach(function(k){ rec[k] = over[k]; });
    return rec;
  }
  test('a complete chosen listing has nothing blocking publish', cond.publishBlockReasons(ready()) .length === 0);
  var weighed = ready({ shipping_tier: null, scale_warning: true, manual_package: { lbs: 35, oz: 0, length: 24, width: 18, height: 12 } });
  test('actual package weight counts when the scale field is empty', cond.weightBlockReason(weighed) === '' && cond.hasManualPackageWeight(weighed) === true && cond.publishBlockReasons(weighed).length === 0);
  var misread = ready({ scale_warning: true });
  test('a scale that may be wrong blocks until someone enters a weight', /scale reading may be wrong/.test(cond.weightBlockReason(misread)));
  var noWt = ready({ shipping_tier: null });
  test('no scale and no package weight blocks listing', /No weight is saved/.test(cond.weightBlockReason(noWt)));
  var noBox = ready({ shipping_tier: null, manual_package: { lbs: 10, oz: 0 }, listing: { title: 'Widget', condition_id: 3000, suggested_price: 40, box_dimensions: '' } });
  test('package weight without a box size blocks listing', /box size/.test(cond.boxBlockReason(noBox)));
  var boxed = ready({ shipping_tier: { rawLbs: 0, rawOz: 0, boxSize: '15x12x10' }, manual_package: { lbs: 10, oz: 0 } });
  test('a tier box covers package weight that has no dimensions of its own', cond.boxBlockReason(boxed) === '');
  test('fewer than 5 listing photos blocks, and the scale shot is not one of them', /at least 5/.test(cond.photoBlockReason(ready({ outputPhotos: ['photo_1', 'photo_2', 'photo_3', 'photo_4'] }))) && cond.listingPhotoCount({ photoCount: 6, weightPhotoIndex: 6 }) === 5 && cond.photoBlockReason({ photoCount: 6, weightPhotoIndex: 6, listing: { suggested_price: 10 }, meta: { grade: 'B', grade_explicit: true }, condition_override: { id: 3000 }, shipping_tier: { rawLbs: 1, rawOz: 0, boxSize: '12x8x6' } }) === '');
  test('a placeholder price blocks and a real price does not', /placeholder/.test(cond.priceBlockReason(ready({ listing: { title: 'Widget', suggested_price: 40, price_is_fallback: true } }))) && cond.priceBlockReason(ready()) === '');
  test('the generic category blocks until someone confirms it', /generic/.test(cond.genericCategoryBlock({ ebay_category_id: 183446 })) && cond.genericCategoryBlock({ ebay_category_id: 183446, category_confirmed: true }) === '' && cond.genericCategoryBlock({ ebay_category_id: 14981 }) === '' && /not set yet/.test(cond.categoryNotice({ listing: {} })));
  test('publish refuses a defaulted condition before it can rewrite the record', has('conditionPolicy.publishBlockReasons(record)') && has('Cannot list — fix these first:') && has("Pick an eBay condition before submitting.") && has('Pick a grade before submitting.') && has('the category is still the generic Other Consumer Electronics fallback'));
  test('voice intake sends the tapped condition', has('condition_id:voiceConditionId') && has("id='vCond1000'") && has("id='vCond1500'") && has("id='vCond3000'") && has("id='vCond7000'"));
  test('voice blockers stay with Create Listing', has("id='vBlockList'") && has('function voiceSubmitTap()') && has('function voiceGoToBlock(') && has("onclick='voiceSubmitTap()'"));
  test('voice blockers go photos, condition, weight, box, then description', (function(){
    var fn = exFn('voiceBlockers');
    var at = ['photos', 'cond', 'weight', 'box', 'desc'].map(function(k){ return fn.indexOf("key:'" + k + "'"); });
    return at[0] >= 0 && at[0] < at[1] && at[1] < at[2] && at[2] < at[3] && at[3] < at[4] && fn.indexOf('things missing') < 0;
  })());
  test('the blocker bar collapses to a short summary', has("id=\\\"vBlockSum\\\"") && has('things missing') && has('function voiceToggleBlocks()') && has('function voiceScrollTo('));
  test('classic condition screen is labeled Condition', has('topbar-brand\\">Condition</div>') && !has('topbar-brand\\">Grade</div>'));
  test('classic New Item offers the same four conditions', has('id=\\"ebay1000\\"') && has('id=\\"ebay1500\\"') && has('id=\\"ebay3000\\"') && has('id=\\"ebay7000\\"') && has('function selectEbayCondition(id)') && has('condition_id:currentItem.condition_id') && !has('eBay: Used.</div>'));
  var gradeC = { listing: { title: 'Widget', condition_box: 'Works. Heavy wear.', condition_id: 5000 }, meta: { grade: 'C', grade_explicit: true, notes: 'works, heavy wear' } };
  test('grade C saves Used 3000, not 5000', cond.applyRecord(gradeC).id === 3000 && gradeC.listing.condition_id === 3000 && gradeC.condition_id === 3000);
  var oddOverride = { listing: { title: 'Widget', condition_id: 5000 }, meta: { grade: 'C', grade_explicit: true, notes: '' }, condition_override: { id: 5000 } };
  test('a saved 5000 is rewritten to Used 3000', cond.applyRecord(oddOverride).id === 3000 && oddOverride.listing.condition_id === 3000 && oddOverride.condition_override.id === 3000);
  test('nothing outside the four conditions can be stored', [1000, 1500, 3000, 7000].every(function(id){ return cond.kendallConditionId(id) === id; }) && cond.kendallConditionId(5000) === 3000 && cond.kendallConditionId(4000) === 3000 && cond.kendallConditionId(6000) === 3000 && cond.kendallConditionId(2500) === 3000 && cond.kendallConditionId(2000) === 3000 && cond.kendallConditionId(1750) === 1500 && cond.kendallConditionId(9999) === 0 && cond.parseIntakeCondition(5000) === 0 && cond.parseIntakeCondition(2500) === 0 && cond.parseIntakeCondition(1500) === 1500);
  var stamped5000 = { listing: { title: 'Widget' }, meta: {} };
  cond.stampChosenCondition(stamped5000, 5000, 'test');
  test('stamping 5000 stores Used 3000', stamped5000.listing.condition_id === 3000 && stamped5000.condition_override.id === 3000);
  var published5000 = cond.publishConditionId({ id: 5000, source: 'explicit_grade' }, ['5000', '6000'], 'C', false, function(){ return 5000; });
  test('publish never sends 5000 even when the category list prefers it', published5000.id === 3000);
  var catPick = (new Function(exFn('conditionIdForCategory') + '\n' + exFn('pickValidCondition') + '\nreturn { cat: conditionIdForCategory, pick: pickValidCondition };'))();
  test('grade C stays 3000 when the category only advertises 5000', catPick.cat('C', '14981', false, ['5000', '6000']) === 3000 && catPick.pick('C', false, ['5000']) === 3000 && catPick.cat('A', null, false, ['5000']) === 1000 && catPick.cat('D', null, true, ['5000', '3000']) === 7000);
  var openBox = { listing: { title: 'Sealed Widget', condition_id: 1000 }, meta: { grade: 'A', grade_explicit: true, notes: 'factory sealed', intake_condition_id: 1500 } };
  cond.applyRecord(openBox);
  test('an explicit Open box choice is 1500', cond.stampChosenCondition(openBox, 1500, 'processor').listing.condition_id === 1500);

  test('chosen conditions map to grades', cond.gradeForCondition(1000) === 'A' && cond.gradeForCondition(1500) === 'A' && cond.gradeForCondition(3000) === 'B' && cond.gradeForCondition(7000) === 'D');
  var voiceParts = { listing: { title: 'Old radio', condition_box: 'Keep this description.', description_html: '<p>Keep this description.</p>', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: false } };
  cond.stampChosenCondition(voiceParts, 7000, 'intake');
  test('a voice item stamped 7000 shows For parts and grade D', voiceParts.meta.grade === 'D' && cond.displayConditionLabel(voiceParts) === 'For parts' && voiceParts.listing.condition_id === 7000);
  test('stamping a condition does not rewrite the saved title or description', voiceParts.listing.title === 'Old radio' && voiceParts.listing.condition_box === 'Keep this description.' && voiceParts.listing.description_html === '<p>Keep this description.</p>');
  cond.stampChosenCondition(voiceParts, 3000, 'card');
  test('changing the condition on the card updates the label', voiceParts.meta.grade === 'B' && cond.displayConditionLabel(voiceParts) === 'Used' && voiceParts.listing.title === 'Old radio');
  var staleParts = { listing: { title: 'Saved title', condition_box: 'Saved box.', condition_id: 7000 }, meta: { grade: 'B', grade_explicit: false }, condition_override: { id: 7000 } };
  var staleBefore = staleParts.listing.title + '|' + staleParts.listing.condition_box + '|' + staleParts.meta.grade;
  test('an old 7000 item shows For parts from the saved condition without a migration', cond.displayConditionLabel(staleParts) === 'For parts' && (staleParts.listing.title + '|' + staleParts.listing.condition_box + '|' + staleParts.meta.grade) === staleBefore);
  var prompt7000 = cond.conditionPromptLine({ meta: { grade: 'B' }, listing: { condition_id: 7000 }, condition_override: { id: 7000 } });
  test('the AI prompt for 7000 says for parts or not working and has no good used', /for parts/i.test(prompt7000) && /not working/i.test(prompt7000) && !/good used/i.test(prompt7000));
  var fallback7000 = cond.fallbackConditionSentence({ listing: { condition_id: 7000 }, meta: { grade: 'B' }, condition_override: { id: 7000 } }, 'See photos.');
  var fallbackUsed = cond.fallbackConditionSentence({ listing: { condition_id: 3000 }, meta: { grade: 'B' } }, 'See photos.');
  test('fallback text names the condition and has no Grade B', /For parts or not working/.test(fallback7000) && !/grade\s*b/i.test(fallback7000) && /Used/.test(fallbackUsed) && !/grade\s*b/i.test(fallbackUsed));
  test('listing prompts and cards use the condition, not a Grade badge', exFn('buildDualUserMessage').indexOf('conditionPromptLine') > 0 && exFn('regenerateListing').indexOf('conditionPromptLine') > 0 && exFn('processItem').indexOf('conditionPromptLine') > 0 && exFn('generateVoiceListingAI').indexOf('conditionPromptLine') > 0 && exFn('buildAddItemXml').indexOf('fallbackConditionSentence') > 0 && has('function listingConditionBadge(') && has('condbadge_') && !has("B:'Good'") && !has("Grade ' + grade") && !has("Grade '+grade"));
  try {
    var conditionPolicy = require('./xrt-condition');
    var dualPrompt = (new Function('conditionPolicy', exFn('buildDualUserMessage') + '\nreturn buildDualUserMessage;'))(conditionPolicy);
    var dualText = dualPrompt({ sku: 1, meta: { grade: 'B' }, listing: { title: 'Radio', condition_id: 7000 }, condition_override: { id: 7000 } }, '');
    test('the dual-pipeline prompt input for 7000 has no good used', /for parts/i.test(dualText) && /not working/i.test(dualText) && !/good used/i.test(dualText));
  } catch(promptErr){
    test('the dual-pipeline prompt input for 7000 has no good used', false);
    console.log('    ERROR:', promptErr.message);
  }
})();

section('SEALED LISTING FIX — preview, approval, SKU prefix');
(function(){
  var fix = require('./xrt-condition-fix');
  var access = require('./xrt-access');
  var policy = require('./xrt-condition');
  test('the fix list has the 28 reviewed listings', fix.plans().length === 28 && fix.planByItemId('800741233759').sku === '1830' && fix.planByItemId('800928124799').sku === '1491');
  test('3099 and 3100 are never in the fix list', fix.plans().every(function(p){ return p.sku !== '3099' && p.sku !== '3100'; }) && fix.isProtectedSku('3099-B1') && fix.isProtectedSku('3100-B1'));

  function live(over){
    var row = { itemId: '800741233759', sku: '1830-G5', title: 'HP Toner', conditionId: '1000', conditionDisplayName: 'New', conditionDescription: 'In the box.', description: '<p>Factory sealed in the box.</p>', listingStatus: 'Active', quantity: 1, quantitySold: 0, seller: 'xtremeco-recytech', categoryId: '16204' };
    Object.keys(over || {}).forEach(function(k){ row[k] = over[k]; });
    return row;
  }
  var near = 'HP 55X CE255XC High Yield Black Toner Cartridge Extra Words XX';
  while(near.length < 76) near += ' X';
  near = near.slice(0, 76);
  var sealedPlan = fix.planByItemId('800741233759');
  var nearRow = fix.buildPreview(sealedPlan, live({ title: near, itemId: sealedPlan.itemId }), { validConditions: ['1000', '1500', '3000'] });
  test('a full title is not chopped to make room for Sealed', nearRow.sendable === false && nearRow.proposed.title === near && /80|part number/.test(nearRow.note));
  var roomy = 'HP Toner and Cartridge';
  while(roomy.length < 74) roomy += ' x';
  var roomyRow = fix.buildPreview(sealedPlan, live({ title: roomy, itemId: sealedPlan.itemId }), { validConditions: ['1000', '1500', '3000'] });
  test('Sealed is added when a filler word can make it fit', roomyRow.sendable === true && roomyRow.proposed.title.length <= 80 && /\bSealed\b/.test(roomyRow.proposed.title) && !/\bNew Old\b/.test(roomyRow.proposed.title));

  var untestedPlan = fix.planByItemId('800826184289');
  var untested = fix.buildPreview(untestedPlan, live({
    itemId: untestedPlan.itemId, sku: '2404-A1',
    title: 'Widget New',
    conditionDescription: 'Unused and untested.',
    description: '<h3>Overview</h3><p>A toner cartridge.</p><h3>Testing Notes</h3><p>No testing was performed.</p><h3>Specifications</h3><p>Black.</p>'
  }), { validConditions: ['1000', '3000'] });
  test('untested sentences come out and the rest of the description stays', untested.sendable === true && untested.proposed.conditionId === '1000' && !policy.hasUntestedWording(untested.proposed.description + untested.proposed.conditionDescription + untested.proposed.title) && /toner cartridge/i.test(untested.proposed.description) && /Black/.test(untested.proposed.description) && untested.descriptionChange.removed.length >= 1);

  var wearPlan = fix.planByItemId('800647126203');
  var wear = fix.buildPreview(wearPlan, live({
    itemId: wearPlan.itemId, sku: '2739-B1', conditionId: '3000', conditionDisplayName: 'Used',
    title: 'HP Toner Used',
    conditionDescription: 'Untested. Box has wear.',
    description: '<p>New old stock. Box has wear. No functionality testing was performed.</p>'
  }), { validConditions: ['1000', '3000', '7000'] });
  test('a sealed toner moves to New and keeps the wear that was written', wear.sendable === true && wear.proposed.conditionId === '1000' && wear.proposed.conditionDescription === '' && /Box has wear/.test(wear.proposed.description) && /\bSealed\b/.test(wear.proposed.title) && !policy.hasUntestedWording(wear.proposed.description));

  var openPlan = fix.planByItemId('800751911647');
  var open = fix.buildPreview(openPlan, live({
    itemId: openPlan.itemId, sku: '1846-C2', title: 'EVGA Cooler New',
    conditionDescription: 'New, unused and untested.',
    description: '<p>New open box. No testing was performed. Fan is included.</p>'
  }), { validConditions: ['1000', '1500', '3000'] });
  test('open box becomes New other without Sealed or untested wording', open.sendable === true && open.proposed.conditionId === '1500' && !/\bsealed\b/i.test(open.proposed.title) && /open box/i.test(open.proposed.description) && !/untested/i.test(open.proposed.conditionDescription) && /Fan is included/.test(open.proposed.description));

  var done = fix.buildPreview(sealedPlan, live({ title: 'HP Toner Sealed', conditionDescription: 'Factory sealed.', description: '<p>Factory sealed.</p>' }), { validConditions: ['1000'] });
  test('a listing already fixed by hand is not sent again', done.sendable === false && done.status === 'already_ok');

  var drifted = fix.buildPreview(sealedPlan, live({ conditionId: '7000', conditionDisplayName: 'For parts or not working' }), { validConditions: ['1000', '7000'] });
  test('live condition that disagrees with the review is not forced', drifted.sendable === false && drifted.status === 'disagree' && /Nothing will be sent/.test(drifted.note));

  var banned = fix.buildPreview(openPlan, live({ itemId: openPlan.itemId }), { validConditions: ['3000', '7000'] });
  test('a category that does not allow the condition is shown and not sent', banned.sendable === false && banned.status === 'blocked' && /does not allow condition 1500/.test(banned.note));

  var ended = fix.buildPreview(sealedPlan, live({ listingStatus: 'Ended' }), { validConditions: ['1000'] });
  var sold = fix.buildPreview(sealedPlan, live({ listingStatus: 'Completed', quantitySold: 1, quantity: 0 }), { validConditions: ['1000'] });
  test('sold and ended listings are skipped', ended.sendable === false && /ended/.test(ended.note) && sold.sendable === false && /sold/.test(sold.note));

  var handsOff = fix.buildPreview({ sku: '3099', itemId: '1', seen: '1000', target: '1000', sealTitle: true, verdict: 'no' }, live({ sku: '3099-B1', itemId: '1' }), { validConditions: ['1000'] });
  test('3099-B1 cannot be revised by this fixer', handsOff.sendable === false && /3099-B1/.test(handsOff.note));

  var xml = fix.reviseXml('ReviseItem', sealedPlan.itemId, nearRow.proposed);
  var fixedXml = fix.reviseXml('ReviseFixedPriceItem', sealedPlan.itemId, nearRow.proposed);
  test('the revise changes condition, title, and description only', /<ReviseItemRequest\b/.test(xml) && /<ItemID>800741233759<\/ItemID>/.test(xml) && /<ConditionID>1000<\/ConditionID>/.test(xml) && /<Title>/.test(xml) && xml.indexOf('ConditionDescription') < 0 && /<Description>/.test(xml) && xml.indexOf('<StartPrice') < 0 && xml.indexOf('<Quantity') < 0 && xml.indexOf('Picture') < 0 && xml.indexOf('BestOffer') < 0 && xml.indexOf('ItemSpecifics') < 0 && xml.indexOf('Shipping') < 0 && /<ReviseFixedPriceItemRequest\b/.test(fixedXml) && fixedXml.indexOf('ConditionDescription') < 0 && fixedXml.indexOf('<StartPrice') < 0);
  test('New other still sends the condition note', fix.reviseXml('ReviseItem', openPlan.itemId, open.proposed).indexOf('<ConditionDescription>') > 0);
  var toParts = fix.reviseXml('ReviseFixedPriceItem', '55', { conditionId: '7000', title: 'Switch For Parts', conditionDescription: 'For parts.', description: '<p>For parts.</p>' }, { conditionId: '3000' });
  var untouched = fix.reviseXml('ReviseItem', sealedPlan.itemId, nearRow.proposed, nearRow.current);
  test('the condition-fix revise path includes the no-returns profile when the condition becomes 7000', /<ReviseFixedPriceItemRequest\b/.test(toParts) && /<ConditionID>7000<\/ConditionID>/.test(toParts) && toParts.indexOf('<SellerProfiles><SellerReturnProfile><ReturnProfileID>' + policy.RETURN_PROFILE_NO_RETURNS + '</ReturnProfileID></SellerReturnProfile></SellerProfiles>') > 0);
  test('a revise that does not move to or from 7000 leaves the return profile out', untouched.indexOf('ReturnProfileID') < 0 && untouched.indexOf('SellerProfiles') < 0);
  test('approved condition fixes pass the live condition into the revise', exFn('sendRevise').indexOf('reviseXml(call, row.itemId, row.proposed, row.current)') > 0);

  var titles = {
    '1832': 'Paul Mitchell Express Ion Unclipped 1" Bubble Rod Attachment New Old Stock',
    '1942': 'Allied Telesis AT-FS716L 16-Port 10/100 Fast Ethernet Switch New Old Stock',
    '1943': 'Aruba HPE J9782A 2530-24 24-Port Fast Ethernet Managed Switch New Sealed',
    '1977': 'HP 410A Black Toner Cartridge New Sealed Box 2024 Exp',
    '2934': 'Brother TN660 Toner New Sealed Box #1',
    '2969': 'Cat6 Ethernet Cable 2-Pack New Sealed',
    '3046': 'Monoprice 14ft Cat6 Ethernet Cable New Sealed'
  };
  function titleAfter(sku, title){
    var plan = fix.plans().filter(function(p){ return p.sku === sku; })[0];
    var row = fix.buildPreview(plan, live({ itemId: plan.itemId, sku: sku + '-A1', title: title, conditionId: plan.seen === 'used' ? '3000' : (plan.seen === '7000' ? '7000' : (plan.seen === 'blank' ? '' : '1000')), conditionDisplayName: '', description: '<p>In the box.</p>', conditionDescription: 'In the box.' }), { validConditions: ['1000', '1500', '3000', '7000'] });
    return row.proposed.title;
  }
  test('1832 and 1942 replace New Old Stock with NOS Sealed', titleAfter('1832', titles['1832']) === 'Paul Mitchell Express Ion Unclipped 1" Bubble Rod Attachment NOS Sealed' && titleAfter('1942', titles['1942']) === 'Allied Telesis AT-FS716L 16-Port 10/100 Fast Ethernet Switch NOS Sealed');
  test('titles that already say Sealed are unchanged', ['1943', '1977', '2934', '2969', '3046'].every(function(sku){ return titleAfter(sku, titles[sku]) === titles[sku]; }));
  test('proposed titles do not grow a cut-off New Old phrase', ['1832', '1942', '1943', '1977', '2934', '2969', '3046'].every(function(sku){
    var after = titleAfter(sku, titles[sku]);
    return after.length <= 80 && !/\bNew Old\b/.test(after) && !/\bNew Sealed New\b/.test(after);
  }));

  var note1943 = 'New old stock, sealed in its original plastic wrap. There are some minor tears in the plastic. No original box or power cord is included.';
  var row1943 = fix.buildPreview(fix.planByItemId('800883691805'), live({
    itemId: '800883691805', sku: '1943-A1', conditionId: '7000', conditionDisplayName: 'For parts or not working',
    title: titles['1943'], conditionDescription: note1943,
    description: '<p>There are some minor tears in the plastic. Has not been tested for functionality.</p><h3>Specifications</h3><ul><li>Blade: 1005 3-hole blade</li></ul>'
  }), { validConditions: ['1000', '3000', '7000'] });
  test('1943 keeps the tears in the description and does not send a New condition note', /minor tears in the plastic/.test(row1943.proposed.description) && /3-hole blade/.test(row1943.proposed.description) && row1943.proposed.conditionId === '1000' && row1943.proposed.conditionDescription === '' && fix.reviseXml('ReviseItem', '800883691805', row1943.proposed).indexOf('ConditionDescription') < 0 && !/3-hole/.test(row1943.proposed.conditionDescription));
  var fromParts = fix.reviseXml('ReviseItem', '800883691805', row1943.proposed, row1943.current);
  test('the condition-fix revise path includes the 30-day profile when the condition leaves 7000', row1943.current.conditionId === '7000' && fromParts.indexOf('<ConditionID>1000</ConditionID>') > 0 && fromParts.indexOf('<ReturnProfileID>' + policy.RETURN_PROFILE_30_DAY + '</ReturnProfileID>') > 0 && fromParts.indexOf(policy.RETURN_PROFILE_NO_RETURNS) < 0);

  var row1902 = fix.buildPreview(fix.planByItemId('800832099776'), live({
    itemId: '800832099776', sku: '1902-A1', title: 'Widget', conditionDescription: 'Inner parts are still in their sealed bags.',
    description: '<p>Inner parts are still in their sealed bags.</p>'
  }), { validConditions: ['1000', '1500', '3000'] });
  test('1902 keeps the sealed-bags note', row1902.proposed.conditionId === '1500' && /sealed bags/.test(row1902.proposed.conditionDescription));

  var row1846 = fix.buildPreview(fix.planByItemId('800751911647'), live({
    itemId: '800751911647', sku: '1846-A1', title: 'Blade New', conditionDescription: 'Open box.',
    description: '<p>Open box.. No power-on or functional testing was performed.</p><h3>Specifications</h3><ul><li>Blade: 1005 3-hole blade</li></ul>'
  }), { validConditions: ['1000', '1500', '3000'] });
  test('1846 drops the testing sentence and does not copy spec HTML into the note', row1846.proposed.conditionDescription === 'Open box.' && !/<li/.test(row1846.proposed.conditionDescription) && !/functional testing/.test(row1846.proposed.description) && !/\.\./.test(fix.stripTestingHtml(row1846.proposed.description)) && /3-hole blade/.test(row1846.proposed.description));

  function descOf(itemId, html, extra){
    var plan = fix.planByItemId(itemId);
    var row = fix.buildPreview(plan, live(Object.assign({
      itemId: itemId, sku: plan.sku + '-A1', title: 'Item Sealed', conditionId: plan.seen === 'used' ? '3000' : '1000',
      conditionDescription: 'In the box.', description: html
    }, extra || {})), { validConditions: ['1000', '1500', '3000', '7000'] });
    return row.proposed.description;
  }
  var d1832 = descOf('800741233179', '<h3>Testing Notes</h3><p>This item is new and unopened, therefore no testing was performed.</p><h3>Overview</h3><p>Paul Mitchell rod.</p>');
  var d2404 = descOf('800826184289', '<p>The cartridge is in its original packaging. No power-on or functional testing was performed as the item is factory-sealed.</p>');
  var d2969 = descOf('800906217322'.replace('800906217322', '800796761723'), '<p>Ships in original packaging; therefore no further functional testing has been conducted.</p><h3>Specifications</h3><p>Brand: Cable</p>');
  test('1832 removes the testing clause and keeps the unopened fact', /Paul Mitchell rod/.test(d1832) && /new and unopened/.test(d1832) && !/therefore/.test(d1832) && !/testing/i.test(d1832));
  test('2404 keeps the packaging sentence and drops the testing sentence', /original packaging/.test(d2404) && !/functional testing/.test(d2404) && !/factory-sealed/.test(d2404) && !/as the item/.test(d2404));
  test('2969 keeps the specs block and does not mash sentences into it', /Ships in original packaging/.test(d2969) && /<h3>Specifications<\/h3>/.test(d2969) && /Brand: Cable/.test(d2969) && !/therefore/.test(d2969) && !/functional testing/.test(d2969));

  ['800741233759', '800807593201', '800815976399', '800832111205', '800847206200', '800883692117', '800883691805', '800906214225', '800883693465', '800843157426', '800567979792', '800567979274', '800754214291', '800780702241', '800878644710', '800878652411', '800963043668'].forEach(function(id){
    var plan = fix.planByItemId(id);
    var row = fix.buildPreview(plan, live({
      itemId: id, sku: plan.sku + '-A1',
      conditionId: plan.seen === 'used' ? '3000' : (plan.seen === '7000' ? '7000' : (plan.seen === 'blank' ? '' : '1000')),
      title: plan.sealTitle ? 'Sample Product New Old Stock' : 'Sample Product Sealed',
      conditionDescription: 'In the box.',
      description: '<p>Overview of the item.</p><p>No power-on or functional testing was performed.</p><p>No further functional testing has been conducted.</p><p>It has not been tested for functionality.</p>'
    }), { validConditions: ['1000', '1500', '3000', '7000'] });
    test('SKU ' + plan.sku + ' description has no testing language', row.proposed && !fix.readinessProblems(row.proposed, plan).length && !/functional testing|has not been tested|for functionality/i.test(row.proposed.description));
  });

  test('a cut-off title or HTML note is not ready to send', fix.readinessProblems({ title: 'Switch New Old', conditionDescription: 'Factory sealed.', description: '<p>Fine.</p>' }, { sealTitle: true }).length > 0 && fix.readinessProblems({ title: 'X'.repeat(81), conditionDescription: 'Fine.', description: '<p>Fine.</p>' }, {}).some(function(p){ return /80/.test(p); }) && fix.readinessProblems({ title: 'Fine Sealed', conditionDescription: '<li>Blade</li>', description: '<p>Fine.</p>' }, { sealTitle: true }).some(function(p){ return /HTML/.test(p); }));

  var inheritedXml = '<GetCategoryFeaturesResponse><Ack>Success</Ack><SiteDefaults><ConditionValues><Condition><ID>1000</ID></Condition><Condition><ID>3000</ID></Condition><Condition><ID>7000</ID></Condition></ConditionValues></SiteDefaults><Category><CategoryID>16204</CategoryID><ConditionEnabled>Enabled</ConditionEnabled></Category></GetCategoryFeaturesResponse>';
  var specificXml = '<GetCategoryFeaturesResponse><Ack>Success</Ack><SiteDefaults><ConditionValues><Condition><ID>7000</ID></Condition></ConditionValues></SiteDefaults><Category><CategoryID>16204</CategoryID><ConditionValues><Condition><ID>1000</ID></Condition><Condition><ID>1500</ID></Condition></ConditionValues></Category></GetCategoryFeaturesResponse>';
  test('a category with no own condition list inherits the site values', fix.conditionIdsFromFeaturesXml(inheritedXml, '16204').join(',') === '1000,3000,7000');
  test('a category condition list beats the site defaults', fix.conditionIdsFromFeaturesXml(specificXml, '16204').join(',') === '1000,1500');
  test('a category with no Trading conditions is left unread', exFn('readConditionFixPreview').indexOf('getCategoryFeatures') > 0 && exFn('readConditionFixPreview').indexOf('getItemConditionPolicies') < 0 && exFn('readConditionFixPreview').indexOf('GetCategoryFeatures returned no ConditionValues') > 0 && !has('getItemConditionPolicies') && !has('sell/metadata') && !has('sell.metadata.readonly'));

  function phraseRow(itemId, html, note){
    var plan = fix.planByItemId(itemId);
    return fix.buildPreview(plan, live({
      itemId: itemId,
      sku: plan.sku + '-A1',
      title: plan.sealTitle ? 'Sample Product New Old Stock' : 'Sample Product',
      conditionId: plan.seen === 'used' ? '3000' : (plan.seen === '7000' ? '7000' : (plan.seen === 'blank' ? '' : '1000')),
      conditionDescription: note || 'In the box.',
      description: html
    }), { validConditions: ['1000', '1500', '3000', '7000'] });
  }
  var live1846 = phraseRow('800751911647', '<p>No further testing was performed.</p><p>Open box.</p>', 'Open box.');
  var live1894 = phraseRow('800832111205', '<p>The unit has not been powered on or tested.</p><p>It is new.</p>');
  var live2739 = phraseRow('800647126203', '<p>The item has not been removed from its packaging for testing. No power or functional tests were performed.</p><p>Sealed in the original packaging.</p>', 'Sealed. There is no visible wear or damage.');
  var desc2739 = '<h3>Overview</h3>\nThis is a Samsung Anyway S103 High Voltage Test Pack Jig, designed for diagnostic and service applications for Samsung mobile phones.\n\n<h3>What\'s Included</h3>\n<ul>\n <li>Samsung Anyway S103 High Voltage Test Pack Jig</li>\n</ul>\n\n<h3>Condition</h3>\nThis item is new old stock and remains sealed in its original bubble wrap packaging. It exhibits no signs of use, wear, scratches, or other cosmetic damage. All labels and ports appear clean and intact.\n\n<h3>Testing Notes</h3>\nThis item is new old stock and has not been removed from its packaging for testing. No power or functional tests were performed.\n\n<h3>Specifications</h3>\n<ul>\n <li>Brand: Samsung</li>\n <li>Model: Anyway S103</li>\n <li>Type: High Voltage Test Pack Jig</li>\n <li>Jig Name: Anyway Jig-24V S103</li>\n <li>Serial No: JT - 190930 - 00198</li>\n</ul>';
  var row2739 = fix.buildPreview(fix.planByItemId('800647126203'), live({
    itemId: '800647126203', sku: '2739-B1', conditionId: '3000', conditionDisplayName: 'Used',
    title: 'Samsung Anyway S103 High Voltage Test Pack Jig New Old Stock',
    conditionDescription: 'New old stock, still sealed in bubble wrap. Appears to be in excellent, unused cosmetic condition with no visible wear or damage.',
    description: desc2739,
    specifics: ['Samsung', 'Anyway S103', 'Phone Test Jig']
  }), { validConditions: ['1000', '3000', '7000'] });
  var live2947 = phraseRow('800780702241', '<p>This has not been powered on or tested.</p>');
  var live3061 = phraseRow('800878652411', '<p>These have not been powered on or tested.</p>');
  var live2396 = phraseRow('800843157426', '<p>The packaging shows no significant wear.</p>', 'The packaging shows no significant wear.');
  var live1942 = phraseRow('800883692117', '<p>No power cord is included and no power or functional tests were performed.</p>', 'New old stock, sealed. There are some scuffs.');
  function clean(row){ return fix.stripTestingHtml(row.proposed.description); }
  test('1846 drops No further testing was performed', live1846.sendable === true && !/further testing/i.test(clean(live1846)) && !fix.readinessProblems(live1846.proposed, fix.planByItemId('800751911647')).length && /Open box/.test(clean(live1846)));
  test('1894 drops has not been powered on or tested', live1894.sendable === true && !/powered on|tested/i.test(clean(live1894)) && /It is new/.test(clean(live1894)));
  test('2739 drops the packaging-for-testing sentence and the power-test sentence', live2739.sendable === true && !/for testing|functional tests|powered on/i.test(clean(live2739)) && /original packaging/.test(clean(live2739)) && live2739.proposed.conditionId === '1000' && live2739.proposed.conditionDescription === '');
  test('2739 keeps the product name and drops only the testing claims', row2739.sendable === true && row2739.proposed.conditionId === '1000' && row2739.proposed.conditionDescription === '' && row2739.proposed.title === 'Samsung Anyway S103 High Voltage Test Pack Jig NOS Sealed' && row2739.proposed.title.length <= 80 && /\bSealed\b/.test(row2739.proposed.title) && /This is a Samsung Anyway S103 High Voltage Test Pack Jig, designed for diagnostic and service applications for Samsung mobile phones/.test(row2739.proposed.description) && /<li>Samsung Anyway S103 High Voltage Test Pack Jig<\/li>/.test(row2739.proposed.description) && /<li>Type: High Voltage Test Pack Jig<\/li>/.test(row2739.proposed.description) && /What's Included/.test(row2739.proposed.description) && /<h3>Overview<\/h3>/.test(row2739.proposed.description) && /<h3>Specifications<\/h3>/.test(row2739.proposed.description) && !/for testing|functional tests|Testing Notes/i.test(row2739.proposed.description) && !fix.readinessProblems(row2739.proposed, fix.planByItemId('800647126203')).length);
  var cut2739 = fix.buildPreview(fix.planByItemId('800647126203'), live({
    itemId: '800647126203', sku: '2739-B1', conditionId: '1000', conditionDisplayName: 'New',
    title: 'Samsung Anyway S103 High Voltage Test Pack Jig NOS Sealed',
    conditionDescription: '',
    description: '<h3>Overview</h3>\ndesigned for diagnostic and service applications for Samsung mobile phones.\n<h3>What\'s Included</h3>\n<ul></ul>\n<h3>Specifications</h3>\n<ul><li>Brand: Samsung</li></ul>'
  }), { validConditions: ['1000', '3000'] });
  test('2739 puts the cut product sections back', cut2739.sendable === true && cut2739.proposed.conditionId === '1000' && /This is a Samsung Anyway S103 High Voltage Test Pack Jig, designed for diagnostic and service applications for Samsung mobile phones/.test(cut2739.proposed.description) && /<li>Samsung Anyway S103 High Voltage Test Pack Jig<\/li>/.test(cut2739.proposed.description) && /Type: High Voltage Test Pack Jig/.test(cut2739.proposed.description) && !/for testing|functional tests|Testing Notes/i.test(cut2739.proposed.description));
  test('2947 and 3061 drop powered-on or tested', !/powered on|tested/i.test(clean(live2947) + clean(live3061)) && live2947.sendable === true && live3061.sendable === true);
  test('2396 does not invent shelf wear and stays blocked', live2396.sendable === false && live2396.status === 'blocked' && /does not use item conditions/.test(live2396.note) && /by hand/.test(live2396.note) && /no significant wear/.test(live2396.proposed.description) && live2396.proposed.conditionDescription === '');
  test('1942 keeps No power cord is included', /No power cord is included/.test(clean(live1942)) && !/functional tests/i.test(clean(live1942)));
  test('the gate flags the same phrases the stripper removes', fix.readinessProblems({ title: 'Fine Sealed', conditionDescription: 'Fine.', description: '<p>No further testing was performed.</p>' }, { sealTitle: true }).some(function(p){ return /testing language/.test(p); }) && fix.readinessProblems(live1846.proposed, fix.planByItemId('800751911647')).length === 0);
  var nestedXml = '<GetCategoryFeaturesResponse><Category><CategoryID>99</CategoryID><Category><CategoryID>16204</CategoryID><ConditionValues><Condition><ID>1000</ID></Condition><Condition><ID>3000</ID></Condition></ConditionValues></Category></Category></GetCategoryFeaturesResponse>';
  var disabledXml = '<GetCategoryFeaturesResponse><Category><CategoryID>555</CategoryID><ConditionEnabled>Disabled</ConditionEnabled></Category><SiteDefaults><ConditionValues><Condition><ID>1000</ID></Condition></ConditionValues></SiteDefaults></GetCategoryFeaturesResponse>';
  test('nested category condition values are still found', fix.conditionIdsFromFeaturesXml(nestedXml, '16204').join(',') === '1000,3000');
  test('a category with conditions disabled does not inherit site defaults', fix.readConditionFeatures(disabledXml, '555').disabled === true && fix.readConditionFeatures(disabledXml, '555').ids.length === 0);
  var phone = fix.pageHtml(fix.summarize([roomyRow]));
  test('the phone page has per-item and approve-all buttons', /Approve this listing/.test(phone) && /Approve all/.test(phone) && /Back to listings/.test(phone));
  test('approve shows progress on the page and does not rely on window.confirm', /Sending /.test(phone) && /to eBay/.test(phone) && /Don't tap again/.test(phone) && /sent, /.test(phone) && /not changed/.test(phone) && /Still working or the connection dropped\. Refresh in a minute to check/.test(phone) && /id="confirmYes"/.test(phone) && /id="confirmNo"/.test(phone) && /90000/.test(phone) && phone.indexOf('window.confirm') < 0);
  var doneNew = fix.buildPreview(sealedPlan, live({ title: 'HP Toner Sealed', conditionId: '1000', conditionDescription: '', description: '<p>Factory sealed.</p>' }), { validConditions: ['1000'], fixLog: [{ itemId: sealedPlan.itemId, ok: true, at: '2026-12-02T18:29:49.000Z' }] });
  test('a New listing that already matches is marked done from the log', doneNew.sendable === false && doneNew.status === 'already_ok' && doneNew.note === 'Done — fixed on Dec 2, 2026');
  test('a product name with Test is not a testing claim', !fix.readinessProblems({ title: 'Voltage Test Lead Sealed', conditionDescription: '', description: '<p>Includes a Test Fixture and a Tester.</p>' }, { sealTitle: true }).some(function(p){ return /testing language/.test(p); }) && /Test Fixture/.test(fix.stripTestingHtml('<p>Includes a Test Fixture. No test was performed.</p>')) && !/No test was performed/.test(fix.stripTestingHtml('<p>Includes a Test Fixture. No test was performed.</p>')));

  test('plain SKU 1830 matches 1830-G5 and not 18301', (function(){
    var hit = policy.matchSkuPrefix('1830', [{ sku: '1830-G5', itemId: '800741233759' }, { sku: '18301-A1', itemId: '999' }]);
    return hit && hit.itemId === '800741233759' && hit.sku === '1830-G5';
  })());
  test('two shelf codes for one SKU stay ambiguous', (function(){
    var hit = policy.matchSkuPrefix('1830', [{ sku: '1830-G5', itemId: '1' }, { sku: '1830-H2', itemId: '2' }]);
    return hit && hit.ambiguous && hit.ambiguous.length === 2;
  })());
  var allowSrc = exFn('conditionFixApplyAllowed');
  var allow = null;
  eval(allowSrc + '\nallow = conditionFixApplyAllowed;');
  test('the backup token cannot approve a fix', allow({ headers: { authorization: 'Bearer backup-token' }, xrtRole: '' }) === false && allow({ xrtRole: 'staff' }) === false && allow({ xrtRole: 'admin' }) === true);
  test('apply is admin-only and not a backup-token route', access.isAdminOnly('POST', '/api/condition-fix/apply') && access.isAdminOnly('GET', '/condition-fix') && !access.isPublicPath('POST', '/api/condition-fix/apply') && !access.isPublicPath('GET', '/condition-fix') && access.isPublicPath('GET', '/api/ops/condition-fix'));
  var previewFn = exFn('readConditionFixPreview');
  var applyFn = exFn('applyApprovedConditionFixes');
  test('the ops preview only reads', previewFn.indexOf("ebayTradingCall('GetItem'") > 0 && previewFn.indexOf('getCategoryFeatures') > 0 && !/ReviseItem|ReviseFixedPriceItem|EndItem|AddItem/.test(previewFn));
  test('apply uses ReviseItem and still refuses a non-admin', /ebayTradingCall\(call/.test(applyFn) && /ReviseItem/.test(applyFn) && applyFn.indexOf('buddyAuth') < 0 && applyFn.indexOf('backupToken') < 0 && has("conditionFixApplyAllowed(req)") && has("'/api/ops/condition-fix'"));
})();

section('SHIPPING QUANTITY CHECK');
(function(){
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  var example = {
    itemId: '55', title: 'Five widgets', sku: '10', quantity: 5,
    weightLb: 2, length: 12, width: 8, height: 6,
    shippingType: 'Calculated', policyName: 'FedEx 6lbs or more', policyId: '272434338015',
    service: 'FedExHomeDelivery'
  };
  var packed = ops.packBoxes(12, 8, 6, 5);
  test('five 12x8x6 boxes keep the real cubic inches', packed.volume === 2880 && packed.waste === 0 && packed.length * packed.width * packed.height === 2880);
  var flagged = ops.evaluateShipListing(example, { quotes: { 2: 8, 3: 12, 5: 18.4 }, zip: '10001' });
  var full = flagged.rows.filter(function(r){ return r.qty === 5; })[0];
  test('5 x 2 lb in a 12x8x6 box is flagged', flagged.flagged === true && flagged.status === 'flag' && full.charged_lb === 10 && full.real_lb === 21 && full.gap_lb === 11 && full.real_dim_lb === 20.72);
  test('qty 2 and qty 3 are checked with the full quantity', flagged.rows.map(function(r){ return r.qty; }).join(',') === '2,3,5' && flagged.rows[0].flag === true);
  test('the suggestion is text and names the three fixes', /flat rate/.test(flagged.suggestion) && /one lot/.test(flagged.suggestion) && /limit each buyer to one/.test(flagged.suggestion) && /does not change the listing/.test(flagged.suggestion) && flagged.suggestion.indexOf('<button') < 0);
  var single = ops.evaluateShipListing({ quantity: 1, weightLb: 2, length: 12, width: 8, height: 6, shippingType: 'Calculated', policyName: 'FedEx 6lbs or more' });
  test('a single quantity is not flagged', single.flagged === false && single.status === 'ok' && single.rows.length === 0);
  var light = ops.evaluateShipListing({
    quantity: 2, weightLb: 0.25, length: 6, width: 4, height: 1,
    shippingType: 'Calculated', policyName: 'GA 6lbs or less', service: 'USPSParcel'
  });
  test('a small light USPS item is not flagged', light.flagged === false && light.carrier === 'usps' && light.rows[0].dim_applies === false && light.rows[0].gap_lb === 0);
  var dense = ops.evaluateShipListing({
    quantity: 2, weightLb: 2, length: 6, width: 4, height: 2,
    shippingType: 'Calculated', policyName: 'FedEx 6lbs or more'
  });
  test('a small dense item is not flagged when the real weight still wins', dense.flagged === false && dense.rows[0].gap_lb === 0);
  test('USPS dimensional weight starts only over 1728 cubic inches', ops.billableFor(1, 12, 12, 12, 'usps').dim_applies === false && ops.billableFor(1, 12, 12, 13, 'usps').dim_applies === true && ops.billableFor(2, 12, 8, 6, 'parcel').dim_applies === true);
  var blind = ops.evaluateShipListing({ itemId: '57', title: 'No box', quantity: 4, weightLb: 1, length: 0, width: 0, height: 0, shippingType: 'Calculated', policyName: 'FedEx 6lbs or more' });
  var noWeight = ops.evaluateShipListing({ itemId: '58', title: 'No weight', quantity: 3, weightLb: 0, length: 12, width: 8, height: 6, shippingType: 'Calculated' });
  test('missing dimensions or weight is can\'t check, not a silent skip', blind.status === 'cant_check' && blind.flagged === false && /no dimensions/.test(blind.note) && noWeight.status === 'cant_check' && /no weight/.test(noWeight.note));
  var flatLoss = ops.evaluateShipListing({
    quantity: 5, weightLb: 2, length: 12, width: 8, height: 6,
    shippingType: 'Flat', service: 'USPSPriority', flatCost: 5, additionalCost: 1
  });
  var flatOk = ops.evaluateShipListing({
    quantity: 5, weightLb: 2, length: 12, width: 8, height: 6,
    shippingType: 'Flat', flatCost: 20, additionalCost: 10
  });
  var flatFull = flatLoss.rows.filter(function(r){ return r.qty === 5; })[0];
  test('flat shipping with a low extra-item amount is flagged in dollars', flatLoss.flagged === true && flatLoss.mode === 'flat' && flatFull.compare === 'dollars' && flatFull.charged_dollars === 9 && flatFull.real_dollars === 24.8 && flatFull.gap_dollars === 15.8 && /rough estimate/.test(flatLoss.note));
  test('a flat rate that covers the combined box is not flagged', flatOk.flagged === false);
  var noExtra = ops.evaluateShipListing({ quantity: 3, weightLb: 2, length: 12, width: 8, height: 6, shippingType: 'Flat', flatCost: 8 });
  test('flat shipping with no per-extra amount is can\'t check', noExtra.status === 'cant_check' && /per-extra-item/.test(noExtra.note));
  var stored = ops.packageFromRecord({ manual_package: { lbs: 2, oz: 0, length: 12, width: 8, height: 6 }, listing: { shipping_policy: 'FedEx 6lbs or more', shipping_profile_id: '272434338015' } });
  test('a stored package can fill a blank eBay response', stored.weightLb === 2 && stored.length === 12 && stored.height === 6);
  var parsed = ops.parseShipGetItem('<GetItemResponse><Ack>Success</Ack><Item><ItemID>55</ItemID><Title>Five widgets</Title><SKU>10</SKU><ShippingDetails><ShippingType>Calculated</ShippingType><ShippingServiceOptions><ShippingService>FedExHomeDelivery</ShippingService><ShippingServicePriority>1</ShippingServicePriority></ShippingServiceOptions></ShippingDetails><SellerProfiles><SellerShippingProfile><ShippingProfileID>272434338015</ShippingProfileID><ShippingProfileName>FedEx 6lbs or more</ShippingProfileName></SellerShippingProfile></SellerProfiles><ShippingPackageDetails><WeightMajor unit="lbs">2</WeightMajor><WeightMinor unit="oz">0</WeightMinor><PackageLength unit="inches">12</PackageLength><PackageWidth unit="inches">8</PackageWidth><PackageDepth unit="inches">6</PackageDepth></ShippingPackageDetails></Item></GetItemResponse>');
  test('GetItem package details are read', parsed.weightLb === 2 && parsed.length === 12 && parsed.width === 8 && parsed.height === 6 && parsed.shippingType === 'Calculated' && parsed.policyName === 'FedEx 6lbs or more' && !parsed.error);
  test('GetItemShipping reads the priority-1 price', ops.parseItemShippingCost('<GetItemShippingResponse><Ack>Success</Ack><ShippingDetails><ShippingServiceOptions><ShippingService>UPSGround</ShippingService><ShippingServiceCost currencyID="USD">22.50</ShippingServiceCost><ShippingServicePriority>2</ShippingServicePriority></ShippingServiceOptions><ShippingServiceOptions><ShippingService>FedExHomeDelivery</ShippingService><ShippingServiceCost currencyID="USD">18.40</ShippingServiceCost><ShippingServicePriority>1</ShippingServicePriority></ShippingServiceOptions></ShippingDetails></GetItemShippingResponse>') === 18.4);
  test('a failed shipping price is not treated as zero', ops.parseItemShippingCost('<GetItemShippingResponse><Ack>Failure</Ack><Errors><ShortMessage>Nope</ShortMessage></Errors></GetItemShippingResponse>') === null);
  test('the rate request is GetItemShipping for a ZIP and a quantity', ops.shipGetRateXml('55', 5, '02101').indexOf('<GetItemShippingRequest') > 0 && ops.shipGetRateXml('55', 5, '02101').indexOf('<QuantitySold>5</QuantitySold>') > 0 && ops.shipGetRateXml('55', 5, '02101').indexOf('<DestinationPostalCode>02101</DestinationPostalCode>') > 0 && ops.shipGetRateXml('55', 5, 'nope').indexOf('10001') > 0 && ops.shipGetItemXml('55').indexOf('<GetItemRequest') > 0 && !/Revise|EndItem|AddItem|Relist/.test(ops.shipGetItemXml('55') + ops.shipGetRateXml('55', 5, '')));
  test('the far-zone ZIP defaults to 10001', ops.shipCheckZip('') === '10001' && ops.shipCheckZip('10001-1234') === '10001' && ops.DEFAULT_SHIP_ZIP === '10001');
  var estSrc = exFn('estimateShipCost');
  var estFn;
  eval(estSrc + '\nestFn = estimateShipCost;');
  test('the flat estimate matches the existing ship cost function', ops.shipCostForPounds(10) === parseFloat(estFn({ listed_weight: 10, listed_weight_unit: 'lbs' })) && ops.shipCostForPounds(2.5) === parseFloat(estFn({ listed_weight: 40, listed_weight_unit: 'oz' })) && ops.shipCostForPounds(21) === 24.8);
  function activeXml(){
    function item(id, title, sku, qty){
      return '<Item><ItemID>' + id + '</ItemID><Title>' + title + '</Title><SKU>' + sku + '</SKU><QuantityAvailable>' + qty + '</QuantityAvailable><ListingType>FixedPriceItem</ListingType><WatchCount>0</WatchCount><StartTime>2026-11-01T00:00:00.000Z</StartTime><SellingStatus><CurrentPrice currencyID="USD">20.00</CurrentPrice></SellingStatus><PrimaryCategory><CategoryID>177</CategoryID></PrimaryCategory></Item>';
    }
    return '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>'
      + item('55', 'Five widgets', '10', 5) + item('56', 'One widget', '11', 1) + item('57', 'No box', '12', 4)
      + '</ActiveList></GetMyeBaySellingResponse>';
  }
  var calls = [];
  var client = { trading: function(name, xml, cb){
    calls.push(name);
    if(name === 'GetMyeBaySelling'){ cb(null, 200, activeXml()); return; }
    if(name === 'GetItem'){
      var id = (xml.match(/<ItemID>([^<]*)<\/ItemID>/) || [])[1];
      if(id === '57'){
        cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>57</ItemID><Title>No box</Title><Quantity>4</Quantity><ShippingDetails><ShippingType>Calculated</ShippingType></ShippingDetails><ShippingPackageDetails><WeightMajor unit="lbs">1</WeightMajor><WeightMinor unit="oz">0</WeightMinor></ShippingPackageDetails></Item></GetItemResponse>');
        return;
      }
      cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>55</ItemID><Title>Five widgets</Title><SKU>10</SKU><Quantity>5</Quantity><ShippingDetails><ShippingType>Calculated</ShippingType></ShippingDetails><SellerProfiles><SellerShippingProfile><ShippingProfileName>FedEx 6lbs or more</ShippingProfileName></SellerShippingProfile></SellerProfiles><ShippingPackageDetails><WeightMajor unit="lbs">2</WeightMajor><WeightMinor unit="oz">0</WeightMinor><PackageLength unit="inches">12</PackageLength><PackageWidth unit="inches">8</PackageWidth><PackageDepth unit="inches">6</PackageDepth></ShippingPackageDetails></Item></GetItemResponse>');
      return;
    }
    if(name === 'GetItemShipping'){
      cb(null, 200, '<GetItemShippingResponse><Ack>Success</Ack><ShippingDetails><ShippingServiceOptions><ShippingServiceCost currencyID="USD">18.40</ShippingServiceCost><ShippingServicePriority>1</ShippingServicePriority></ShippingServiceOptions></ShippingDetails></GetItemShippingResponse>');
      return;
    }
    cb(new Error('not a read'));
  }};
  var report = null, reportErr = null;
  ops.pullShipCheck(client, { pauseMs: 0 }, function(err, result){ reportErr = err; report = result; });
  var names = {};
  calls.forEach(function(name){ names[name] = true; });
  test('the live check only reads and flags the 5-pack', !reportErr && report.readOnly === true && report.wrote === false && report.zip === '10001' && report.skipped_single === 1 && report.counts.flagged === 1 && report.counts.cant_check === 1 && report.items.some(function(it){ return it.itemId === '55' && it.flagged; }) && report.items.some(function(it){ return it.itemId === '57' && it.status === 'cant_check'; }) && !report.items.some(function(it){ return it.itemId === '56'; }) && names.GetMyeBaySelling && names.GetItem && names.GetItemShipping && !names.ReviseItem && !names.ReviseFixedPriceItem && !names.EndItem && !names.AddItem);
  var page = ops.shipCheckPageHtml(report, 'staff');
  test('the shipping page shows the gap and has no apply control', page.indexOf('Shipping check') > 0 && page.indexOf('Five widgets') > 0 && page.indexOf('21') > 0 && page.indexOf('10') > 0 && page.indexOf("Can't check") > 0 && /flat rate/.test(page) && page.indexOf('<button') < 0 && page.indexOf('Revise') < 0 && page.indexOf('method="POST"') < 0 && /rough/.test(ops.shipCheckPageHtml({ items: [flatLoss], zip: '10001' }, 'staff')));
  test('shipping check sits with the other seller tools', ops.toolsNav('staff').indexOf('/ship-check') > ops.toolsNav('staff').indexOf('/stale-stock') && ops.toolsNav('staff').indexOf('/ship-check') < ops.toolsNav('staff').indexOf('/markdown') && ops.toolsNav('staff').indexOf('>Shipping check<') > 0);
  test('the ops route is a backup-token read and the page is not admin-only', access.isPublicPath('GET', '/api/ops/ship-check') && !access.isPublicPath('GET', '/ship-check') && !access.isAdminOnly('GET', '/ship-check') && has("pathOnly === '/api/ops/ship-check'") && has('This check only reads.') && has("pathOnly === '/ship-check'") && has('XRT_SHIP_CHECK_ZIP') && has('buddyAuth(req, res)'));
  var sender = exFn('sendShipCheck');
  test('sending the check does not revise a listing', sender.indexOf('pullShipCheck') > 0 && sender.indexOf('wrote: false') > 0 && !/ReviseItem|ReviseFixedPriceItem|EndItem|AddItem|RelistItem/.test(sender));
})();

section('PROFIT CHECKS');
(function(){
  var profit = require('./xrt-profit');
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  test('supplies estimate defaults to $1.50 and can be set', ops.normalizeSettings({}).supplies_per_order === 1.5 && ops.normalizeSettings({ supplies_per_order: 2.25 }).supplies_per_order === 2.25 && ops.normalizeSettings({ supplies_per_order: 0 }).supplies_per_order === 0 && ops.normalizeSettings({ supplies_per_order: -3 }).supplies_per_order === 1.5);
  test('settings shows the supplies estimate', ops.settingsPageHtml(ops.defaultSettings(), 'admin').indexOf('supplies_per_order') > 0 && ops.settingsPageHtml(ops.defaultSettings(), 'admin').indexOf('name="supplies_per_order"') > 0);
  var gain = profit.shippingGain(8, true, 6, true);
  var loss = profit.shippingGain(5, true, 9, true);
  var missing = profit.shippingGain(5, true, null, false);
  test('shipping gain and loss use buyer pay minus the label', gain.gain === 2 && gain.outcome === 'gain' && loss.gain === -4 && loss.outcome === 'loss' && missing.gain === null && missing.outcome === 'not available');
  var kept = profit.netForSale({ sale: 20, saleKnown: true, buyerShipping: 8, buyerShippingKnown: true, fees: 3, feesKnown: true, adFees: 1, adsKnown: true, label: 6, labelKnown: true, supplies: 1.5, suppliesEstimated: true });
  var blocked = profit.netForSale({ sale: 30, saleKnown: true, buyerShipping: 5, buyerShippingKnown: true, fees: 4, feesKnown: true, adFees: null, adsKnown: false, label: 9, labelKnown: true, supplies: 1.5, suppliesEstimated: true });
  test('what you keep subtracts fees, ads, the label, and estimated supplies', kept.net === 16.5 && kept.estimated === true && kept.missing.length === 0);
  test('a missing piece leaves the net not available', blocked.net === null && blocked.missing.indexOf('ad fees') >= 0);
  var labor = profit.laborMath({
    days: ['2026-12-01', '2026-12-02'],
    hours: { '2026-12-01': 5, '2026-12-02': 0 },
    listedByDay: { '2026-12-01': 2, '2026-12-02': 0 },
    processedByDay: { '2026-12-01': 10, '2026-12-02': 0 },
    wage: 25
  });
  test('labor is $25 an hour divided by listings that day', labor.days[0].labor === 125 && labor.days[0].perListing === 62.5 && labor.days[0].perHour === 2 && labor.perListing === 62.5 && labor.perHour === 2 && labor.days[0].shortBy === 13 && labor.days[0].target === 15);
  test('profit checks daily list target is 15, a whole number', profit.LIST_TARGET === 15 && labor.target === 15 && labor.days.every(function(d){ return d.target === 15; }));
  var targetPage = profit.pageHtml({ reese: { days: labor.days, listed: 2 } }, 'staff');
  test('profit checks page says target 15 and never target 10 or 14.3', targetPage.indexOf('target 15') > 0 && targetPage.indexOf('target 10') < 0 && targetPage.indexOf('14.3') < 0 && targetPage.indexOf('(target 15 a day)') > 0 && targetPage.indexOf('2 listed, target 15 (short 13)') > 0);
  test('zero hours does not invent items per hour', labor.days[1].perHour === null && /0/.test(labor.days[1].perHourNote));
  var openLabor = profit.laborMath({ days: ['2026-12-01', '2026-12-02'], hours: { '2026-12-01': 5 }, listedByDay: { '2026-12-01': 2 }, processedByDay: { '2026-12-01': 4 }, wage: 25 });
  test('missing hours leave the period labor not available', openLabor.labor === null && openLabor.perListing === null && openLabor.missingDays[0] === '2026-12-02' && openLabor.days[0].perListing === 62.5);
  var now = Date.parse('2026-12-03T20:00:00.000Z');
  var ages = profit.agingBuckets([
    { itemId: '9', price: 10, quantity: 2, startTime: '2026-09-01T00:00:00.000Z' },
    { itemId: '8', price: 25, quantity: 1, startTime: '2026-10-01T00:00:00.000Z' },
    { itemId: '7', price: 5, quantity: 1, startTime: '2026-11-20T00:00:00.000Z' },
    { itemId: '6', price: 5, quantity: 1, startTime: '' }
  ], now);
  test('aging buckets count value over 60 and 90 days', ages.over60.count === 2 && ages.over60.value === 45 && ages.over90.count === 1 && ages.over90.value === 20 && ages.unknownAge === 1);
  var report = profit.buildProfitReport({
    now: now,
    query: { days: 7 },
    suppliesPerOrder: 1.5,
    orders: [
      { orderId: '1', creationDate: '2026-12-02T18:00:00.000Z', pricingSummary: { deliveryCost: { value: '8.00' } }, lineItems: [{ lineItemId: 'L1', legacyItemId: '111', sku: '10', title: 'Mouse', quantity: 1, lineItemCost: { value: '20.00' } }] },
      { orderId: '2', creationDate: '2026-12-01T18:00:00.000Z', pricingSummary: { deliveryCost: { value: '5.00' } }, lineItems: [{ lineItemId: 'L2', legacyItemId: '222', sku: '11', title: 'Cables', quantity: 3, lineItemCost: { value: '30.00' } }] },
      { orderId: '3', creationDate: '2026-12-01T12:00:00.000Z', lineItems: [{ lineItemId: 'L3', legacyItemId: '333', sku: '12', title: 'Dock', quantity: 1, lineItemCost: { value: '40.00' } }] }
    ],
    transactions: [
      { transactionId: 'lab1', transactionType: 'SHIPPING_LABEL', orderId: '1', bookingEntry: 'DEBIT', amount: { value: '6.00' }, transactionDate: '2026-12-02T19:00:00.000Z' },
      { transactionId: 'lab2', transactionType: 'SHIPPING_LABEL', orderId: '2', bookingEntry: 'DEBIT', amount: { value: '11.00' }, transactionDate: '2026-12-01T20:00:00.000Z' },
      { transactionId: 'lab3', transactionType: 'SHIPPING_LABEL', orderId: '2', bookingEntry: 'CREDIT', amount: { value: '2.00' }, transactionDate: '2026-12-02T20:00:00.000Z', transactionMemo: 'Refund' },
      { transactionId: 'sale1', transactionType: 'SALE', orderId: '1', transactionDate: '2026-12-02T18:00:00.000Z', orderLineItems: [{ lineItemId: 'L1', marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: { value: '2.60' } }, { feeType: 'FINAL_VALUE_FEE_FIXED_PER_ORDER', amount: { value: '0.40' } }, { feeType: 'AD_FEE', amount: { value: '1.00' } }] }] },
      { transactionId: 'sale2', transactionType: 'SALE', orderId: '2', transactionDate: '2026-12-01T18:00:00.000Z', totalFeeAmount: { value: '4.00' } }
    ],
    listings: [
      { itemId: '111', sku: '10', category: 'Mice', listedAt: '2026-11-20T00:00:00.000Z', processedAt: '2026-11-20T00:00:00.000Z' },
      { itemId: '222', sku: '11', category: 'Cables', listedAt: '2026-11-01T00:00:00.000Z', processedAt: '2026-12-01T15:00:00.000Z' },
      { itemId: '444', sku: '13', category: 'Keyboards', listedAt: '2026-12-01T18:00:00.000Z', processedAt: '2026-12-01T16:00:00.000Z', soldPrice: 50 }
    ],
    activeItems: [
      { itemId: '9', price: 10, quantity: 2, startTime: '2026-09-01T00:00:00.000Z' },
      { itemId: '8', price: 25, quantity: 1, startTime: '2026-10-01T00:00:00.000Z' },
      { itemId: '7', price: 5, quantity: 1, startTime: '2026-11-20T00:00:00.000Z' }
    ],
    activeFresh: true,
    hours: { '2026-12-01': 5 },
    promoted: { at: '2026-12-03T00:00:00.000Z', suggestions: [{ itemId: '111', title: 'Mouse', ad_fees: 1, attributed_sales: 20, current_rate: 5, apply: false }] },
    returnsPayload: { members: [
      { creationInfo: { creationDate: { value: '2026-12-02T00:00:00.000Z' }, reason: 'NOT_AS_DESCRIBED', reasonType: 'SNAD', item: { itemId: '111' } } },
      { creationInfo: { creationDate: { value: '2026-12-02T00:00:00.000Z' }, reason: 'ORDERED_ACCIDENTALLY', reasonType: 'REMORSE', item: { itemId: '222' } } }
    ]}
  });
  var ship1 = report.shipping.orders.filter(function(row){ return row.orderId === '1'; })[0];
  var ship2 = report.shipping.orders.filter(function(row){ return row.orderId === '2'; })[0];
  var ship3 = report.shipping.orders.filter(function(row){ return row.orderId === '3'; })[0];
  test('each order shows shipping gain or loss and multi-quantity stands apart', ship1.gain === 2 && ship2.gain === -4 && ship2.multi === true && ship2.labelCost === 9 && report.shipping.multi.length === 1 && report.shipping.multi[0].orderId === '2' && report.shipping.totalGain === -2 && ship3.gain === null && /label/.test(ship3.labelNote));
  var net1 = report.net.orders.filter(function(row){ return row.orderId === '1'; })[0];
  var net2 = report.net.orders.filter(function(row){ return row.orderId === '2'; })[0];
  test('category rollup keeps only complete orders and marks supplies estimated', net1.net === 16.5 && net1.netEstimated === true && net1.category === 'Mice' && net2.net === null && report.net.total === 16.5 && report.net.byCategory[0].category === 'Mice' && report.net.byCategory[0].net === 16.5);
  var day = report.reese.days.filter(function(row){ return row.date === '2026-12-01'; })[0];
  test('Reese hours make labor per listing and the report says who is untagged', day.processed === 2 && day.listed === 1 && day.perListing === 125 && day.perHour === 0.4 && report.reese.soldValue === 50 && report.reese.whoKnown === false && /does not save who/.test(report.reese.whoNote) && report.reese.labor === null);
  test('days to sell and promoted fees use the real numbers', report.timeToSell.byCategory.some(function(row){ return row.category === 'Mice' && row.averageDays === 12; }) && report.timeToSell.missingListingDate === 1 && report.promoted.adFees === 1 && report.promoted.attributedSales === 20 && report.returns.count === 2 && report.returns.notAsDescribed === 1 && report.aging.over90.value === 20);
  test('a label with no charge-or-refund flag is not guessed', profit.labelForOrder('9', [{ transactionType: 'SHIPPING_LABEL', orderId: '9', amount: { value: '4.00' } }]).known === false);
  test('a shipping discount is not guessed when the order total is missing', profit.buyerShippingOf({ pricingSummary: { deliveryCost: { value: '8.00' }, deliveryDiscount: { value: '3.00' } } }).known === false && profit.buyerShippingOf({ pricingSummary: { deliveryCost: { value: '0.00' } } }).amount === 0);
  var grossShip = profit.buyerShippingOf({ pricingSummary: { priceSubtotal: { value: '20.00' }, deliveryCost: { value: '8.00' }, deliveryDiscount: { value: '3.00' }, total: { value: '25.00' } }, lineItems: [{ lineItemCost: { value: '20.00' }, quantity: 1 }] });
  var netShip = profit.buyerShippingOf({ pricingSummary: { priceSubtotal: { value: '20.00' }, deliveryCost: { value: '5.00' }, deliveryDiscount: { value: '3.00' }, total: { value: '25.00' } }, lineItems: [{ lineItemCost: { value: '20.00' }, quantity: 1 }] });
  var badShip = profit.buyerShippingOf({ pricingSummary: { priceSubtotal: { value: '20.00' }, deliveryCost: { value: '8.00' }, deliveryDiscount: { value: '3.00' }, total: { value: '40.00' } }, lineItems: [{ lineItemCost: { value: '20.00' }, quantity: 1 }] });
  test('shipping discount is subtracted only when that matches the order total', grossShip.known === true && grossShip.amount === 5 && /minus the discount/.test(grossShip.rule));
  test('shipping discount already inside the total is kept when that matches', netShip.known === true && netShip.amount === 5 && /shipping total eBay stated/.test(netShip.rule));
  test('shipping stays not available when neither reading matches the order total', badShip.known === false && /Neither matches/.test(badShip.note));
  var covered = profit.buildProfitReport({
    now: now,
    query: { days: 7 },
    suppliesPerOrder: 1.5,
    orders: [
      { orderId: 'T', creationDate: '2026-12-02T18:00:00.000Z', pricingSummary: { priceSubtotal: { value: '30.00' }, deliveryCost: { value: '8.00' }, deliveryDiscount: { value: '3.00' }, total: { value: '35.00' } }, lineItems: [{ lineItemId: 'LT', legacyItemId: '555', sku: '55', title: 'Toner', quantity: 2, lineItemCost: { value: '30.00' } }] },
      { orderId: 'U', creationDate: '2026-12-02T12:00:00.000Z', pricingSummary: { priceSubtotal: { value: '10.00' }, deliveryCost: { value: '4.00' }, total: { value: '14.00' } }, lineItems: [{ lineItemId: 'LU', legacyItemId: '556', title: 'Odd', quantity: 1, lineItemCost: { value: '10.00' } }] }
    ],
    transactions: [
      { transactionId: 'lt', transactionType: 'SHIPPING_LABEL', orderId: 'T', bookingEntry: 'DEBIT', amount: { value: '4.00' }, transactionDate: '2026-12-02T19:00:00.000Z' },
      { transactionId: 'lu', transactionType: 'SHIPPING_LABEL', orderId: 'U', bookingEntry: 'DEBIT', amount: { value: '4.00' }, transactionDate: '2026-12-02T13:00:00.000Z' },
      { transactionId: 'st', transactionType: 'SALE', orderId: 'T', transactionDate: '2026-12-02T18:00:00.000Z', orderLineItems: [{ lineItemId: 'LT', marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: { value: '3.00' } }, { feeType: 'AD_FEE', amount: { value: '1.00' } }] }] },
      { transactionId: 'su', transactionType: 'SALE', orderId: 'U', transactionDate: '2026-12-02T12:00:00.000Z', orderLineItems: [{ lineItemId: 'LU', marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: { value: '1.00' } }] }] },
      { transactionId: 'old', transactionType: 'SHIPPING_LABEL', orderId: 'OLD-ORDER', bookingEntry: 'DEBIT', amount: { value: '9.00' }, transactionDate: '2026-12-02T19:00:00.000Z' },
      { transactionId: 'noid', transactionType: 'SHIPPING_LABEL', bookingEntry: 'DEBIT', amount: { value: '31.29' }, transactionDate: '2026-12-02T19:00:00.000Z' }
    ],
    listings: [{ itemId: '556', category: '', listedAt: '2026-12-02T12:00:00.000Z', processedAt: '2026-12-02T12:00:00.000Z' }],
    itemFacts: [{ itemId: '555', category: 'Toner', categoryId: '182', startTime: '2026-11-01T00:00:00.000Z' }],
    returnsPayload: { members: [{ creationInfo: { creationDate: { value: '2026-12-02T00:00:00.000Z' }, reason: 'NOT_AS_DESCRIBED', reasonType: 'SNAD', item: { itemId: '555', returnQuantity: 2 } } }] }
  });
  var toner = covered.net.byCategory.filter(function(row){ return row.category === 'Toner'; })[0];
  var tonerDays = covered.timeToSell.byCategory.filter(function(row){ return row.category === 'Toner'; })[0];
  test('a category from eBay is used when the scanner does not have the item', toner && toner.orders === 1 && toner.units === 2 && toner.net === 25.5 && covered.promoted.byCategory.some(function(row){ return row.category === 'Toner' && row.adFees === 1 && row.units === 2; }) && covered.returns.byCategory[0].category === 'Toner' && covered.returns.byCategory[0].units === 2);
  test('days to sell prefers the eBay start and drops a 0-day processing date', tonerDays && tonerDays.averageDays === 31 && tonerDays.orders === 1 && tonerDays.units === 2 && covered.timeToSell.withDate.orders === 1 && covered.timeToSell.missingDate.orders === 1 && covered.timeToSell.withDate.orders + covered.timeToSell.missingDate.orders + covered.timeToSell.partial.orders === covered.timeToSell.totalOrders && covered.timeToSell.withDate.units + covered.timeToSell.missingDate.units === covered.timeToSell.totalUnits);
  test('orders and units are counted separately and the missing counts add up', covered.net.coverage.orders === 2 && covered.net.coverage.categorizedOrders === 1 && covered.net.coverage.uncategorizedOrders === 1 && covered.net.coverage.categorizedUnits === 2 && covered.net.coverage.uncategorizedUnits === 1 && covered.net.coverage.categorizedOrders + covered.net.coverage.uncategorizedOrders + covered.net.coverage.mixedOrders === covered.net.coverage.orders);
  test('labels for other periods are hidden and a label with no order is one line', covered.shipping.unmatchedCount === 0 && covered.shipping.noOrderId.count === 1 && covered.shipping.noOrderId.amount === 31.29 && covered.shipping.orders.filter(function(row){ return row.orderId === 'T'; })[0].buyerPaid === 5);
  var realisticItem = '<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Timestamp>2026-12-03T16:00:00.000Z</Timestamp><Ack>Success</Ack><Version>1199</Version><Item><ItemID>123456789012</ItemID><StartTime>1999-01-01T00:00:00.000Z</StartTime><ListingDetails><StartTime>2026-09-15T18:22:11.000Z</StartTime><EndTime>2026-12-15T18:22:11.000Z</EndTime><ViewItemURL>https://www.ebay.com/itm/123456789012</ViewItemURL></ListingDetails><PrimaryCategory><CategoryID>175673</CategoryID><CategoryName>Monitors, Projectors &amp; Accs</CategoryName></PrimaryCategory><Title>Dell monitor</Title></Item></GetItemResponse>';
  var realistic = profit.parseItemFacts(realisticItem);
  var factReq = profit.itemFactRequest('123456789012');
  test('GetItem uses ListingDetails.StartTime and decodes the category once', realistic.ok === true && realistic.startTime === '2026-09-15T18:22:11.000Z' && realistic.category === 'Monitors, Projectors & Accs' && realistic.categoryId === '175673' && factReq.indexOf('Item.ListingDetails.StartTime') > 0 && factReq.indexOf('<OutputSelector>Item.StartTime</OutputSelector>') < 0 && factReq.indexOf('IncludeItemSpecifics') > 0);
  var ampReport = profit.buildProfitReport({
    now: Date.parse('2026-12-03T20:00:00.000Z'),
    query: { days: 90 },
    itemFacts: [{ itemId: '123456789012', category: realistic.category, startTime: realistic.startTime }],
    orders: [{
      orderId: 'AMP',
      creationDate: '2026-12-02T18:00:00.000Z',
      pricingSummary: { priceSubtotal: { value: '40.00' }, deliveryCost: { value: '0.00' }, total: { value: '40.00' } },
      lineItems: [{ lineItemId: 'LA', legacyItemId: '123456789012', title: 'Dell monitor', quantity: 1, lineItemCost: { value: '40.00' } }]
    }, {
      orderId: 'LINE',
      creationDate: '2026-12-01T18:00:00.000Z',
      lineItems: [{ lineItemId: 'LB', legacyItemId: '777', title: 'Switch', quantity: 1, lineItemCost: { value: '15.00' }, listingStartTime: '2026-10-01T00:00:00.000Z' }]
    }],
    transactions: [
      { transactionType: 'SALE', orderId: 'AMP', transactionDate: '2026-12-02T18:00:00.000Z', orderLineItems: [{ lineItemId: 'LA', marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: { value: '4.00' } }] }] },
      { transactionType: 'SALE', orderId: 'LINE', transactionDate: '2026-12-01T18:00:00.000Z', orderLineItems: [{ lineItemId: 'LB', marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: { value: '2.00' } }] }] }
    ]
  });
  var ampPage = profit.pageHtml(ampReport, 'staff');
  test('days to sell uses the listing start and the page shows an ampersand once', ampReport.timeToSell.withDate.orders === 2 && ampReport.timeToSell.missingDate.orders === 0 && ampReport.timeToSell.byCategory.some(function(row){ return row.category === 'Monitors, Projectors & Accs' && row.averageDays > 0; }) && ampPage.indexOf('Monitors, Projectors &amp; Accs') > 0 && ampPage.indexOf('&amp;amp;') < 0);
  var parsedFact = profit.parseItemFacts('<GetItemResponse><Ack>Success</Ack><Item><ItemID>55</ItemID><StartTime>2026-10-01T00:00:00.000Z</StartTime><PrimaryCategory><CategoryID>177</CategoryID><CategoryName>Laptops</CategoryName></PrimaryCategory></Item></GetItemResponse>');
  test('GetItem category and start time are read', parsedFact.ok === true && parsedFact.category === 'Laptops' && parsedFact.categoryId === '177' && parsedFact.startTime === '2026-10-01T00:00:00.000Z' && profit.itemFactRequest('55').indexOf('<GetItemRequest') > 0 && profit.itemFactRequest('55').indexOf('Revise') < 0 && profit.parseItemFacts('<GetItemResponse><Ack>Failure</Ack><Errors><ShortMessage>Missing</ShortMessage></Errors></GetItemResponse>').ok === false);
  var factCalls = [];
  profit.pullItemFacts({ trading: function(name, xml, cb){ factCalls.push(name); cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><StartTime>2026-10-01T00:00:00.000Z</StartTime><PrimaryCategory><CategoryID>1</CategoryID><CategoryName>Mice</CategoryName></PrimaryCategory></Item></GetItemResponse>'); } }, ['555'], { pauseMs: 0 }, function(err, result){
    test('category lookup only calls GetItem', !err && result.facts[0].category === 'Mice' && result.facts[0].startTime.indexOf('2026-10-01') === 0 && factCalls.length === 1 && factCalls[0] === 'GetItem' && profit.pullItemFacts.toString().indexOf('Revise') < 0 && profit.itemIdsToRead([{ lineItems: [{ legacyItemId: '555' }] }], [], null, null, [{ itemId: '555', category: 'Mice', startTime: '2026-10-01T00:00:00.000Z' }]).length === 0);
  });
  var month = profit.profitPeriod({ month: 'prev' }, now);
  test('last calendar month is the previous Pacific month', profit.pacificYmd(month.from) === '2026-11-01' && profit.pacificYmd(month.to) === '2026-11-30' && month.label === 'Last calendar month');
  var revNow = Date.parse('2026-12-07T14:05:00Z');
  var revPeriod = profit.monthToDatePeriod(revNow);
  test('month to date starts at Pacific midnight on the 1st and ends now', revPeriod.ym === '2026-12' && revPeriod.from === '2026-12-01T08:00:00.000Z' && revPeriod.to === '2026-12-07T14:05:00.000Z' && profit.monthToDatePeriod(Date.parse('2026-12-01T07:30:00Z')).ym === '2026-11');
  function revOrder(id, sale, ship, extra){
    return Object.assign({ orderId: id, creationDate: '2026-12-03T18:00:00.000Z',
      pricingSummary: { priceSubtotal: { value: String(sale) }, deliveryCost: { value: String(ship) }, total: { value: String(sale + ship) } },
      lineItems: [{ lineItemId: id + '-1', lineItemCost: { value: String(sale) }, quantity: 1, deliveryCost: { shippingCost: { value: String(ship) } } }] }, extra || {});
  }
  var rev = profit.revenueMonthToDate([revOrder('A', 100, 12.5), revOrder('B', 50.25, 0), revOrder('C', 999, 9, { cancelStatus: { cancelState: 'CANCELED' } }), { orderId: 'D', lineItems: [] }], revPeriod, revNow);
  test('month-to-date revenue is sales plus buyer shipping; cancelled and unreadable orders are not counted', rev.sales === 150.25 && rev.buyerShipping === 12.5 && rev.revenue === 162.75 && rev.orders === 2 && rev.cancelledOrders === 1 && rev.unknownOrders === 1 && rev.month === '2026-12' && rev.asOf === '2026-12-07T14:05:00.000Z');
  test('revenue token is its own narrow token and closed until set', access.revenueTokenOk('Bearer abc', { XRT_REVENUE_TOKEN: 'abc' }).ok === true && access.revenueTokenOk('Bearer nope', { XRT_REVENUE_TOKEN: 'abc' }).status === 401 && access.revenueTokenOk('Bearer abc', {}).status === 503 && access.revenueTokenOk('Bearer abc', { XRT_BACKUP_TOKEN: 'abc' }).ok === false);
  test('revenue-mtd route only reads and sits behind a token', access.isPublicPath('GET', '/api/ops/revenue-mtd') && has("pathOnly === '/api/ops/revenue-mtd'") && has('access.revenueTokenOk(') && has('This report only reads.') && profit.pullOrdersForPeriod.toString().indexOf('POST') < 0 && profit.pullOrdersForPeriod.toString().indexOf('/sell/finances/') < 0);
  test('listing-counts route only reads, is public for the token call and uses the revenue token', access.isPublicPath('GET', '/api/ops/listing-counts') && !access.isAdminOnly('GET', '/api/ops/listing-counts') && has("pathOnly === '/api/ops/listing-counts'") && has('listingCounts.payloadFrom(throughput.build({ dataDir: DATA_DIR, isProtected: l2Protected }))') && content.indexOf("pathOnly === '/api/ops/listing-counts'") > content.indexOf("pathOnly === '/api/ops/revenue-mtd'"));
  test('hours entry rejects a bad day and keeps a valid one', profit.hoursEntry({ date: 'tomorrow', hours: 5 }).ok === false && profit.hoursEntry({ date: '2026-12-01', hours: 6.5 }).hours === 6.5 && profit.applyHours({ days: {} }, { date: '2026-12-01', hours: 6.5 }, now).days['2026-12-01'].hours === 6.5);
  var calls = [];
  var client = { rest: function(spec, cb){
    calls.push(spec.method + ' ' + spec.path);
    if(spec.path.indexOf('/sell/fulfillment/') === 0){ cb(null, 200, { orders: [] }); return; }
    if(spec.path.indexOf('/sell/finances/') === 0){ cb(null, 200, { transactions: [] }); return; }
    if(spec.path.indexOf('/post-order/') === 0){ cb(null, 200, { members: [], paginationOutput: { totalEntries: 0 } }); return; }
    cb(new Error('unexpected'));
  }};
  var pulled = null;
  profit.pullSources(client, profit.profitPeriod({ days: 7 }, now), function(err, result){ pulled = result; test('the eBay read is GET only', !err && pulled.orders.rows && pulled.transactions.rows && pulled.returns.ok === true && calls.length === 3 && calls.every(function(line){ return line.indexOf('GET ') === 0; }) && profit.pullSources.toString().indexOf('POST') < 0 && profit.pullSources.toString().indexOf('Revise') < 0); });
  var page = profit.pageHtml(report, 'staff');
  test('the page names each check in plain words', page.indexOf('Shipping on each order') > 0 && page.indexOf('What you keep') > 0 && page.indexOf('Promoted listings') > 0 && page.indexOf('>Reese<') > 0 && page.indexOf('How long things take to sell') > 0 && page.indexOf('>Returns<') > 0 && page.indexOf('estimated') > 0 && page.indexOf('not available') > 0 && page.indexOf('Multi-quantity') > 0 && page.indexOf('/api/reese-hours') > 0 && page.indexOf('ReviseItem') < 0 && page.indexOf('EndItem') < 0);
  test('profit checks sit with the seller tools and the JSON route only reads', ops.toolsNav('staff').indexOf('/profit-checks') > ops.toolsNav('staff').indexOf('/markdown') && access.isPublicPath('GET', '/api/ops/profit-checks') && access.isPublicPath('POST', '/api/ops/profit-checks') && !access.isPublicPath('GET', '/profit-checks') && !access.isPublicPath('POST', '/api/reese-hours') && !access.isAdminOnly('GET', '/profit-checks') && has("pathOnly === '/api/ops/profit-checks'") && has('This report only reads.') && has("pathOnly === '/profit-checks'") && has("'/api/reese-hours'") && has('Enter Kendall\'s PIN to save hours.') && has('buddyAuth(req, res)'));
  var sender = exFn('sendProfitReport');
  test('building the report does not revise a listing', sender.indexOf('pullSources') > 0 && sender.indexOf('pullActiveListings') > 0 && sender.indexOf('pullItemFacts') > 0 && sender.indexOf('PROFIT_ITEM_CACHE') > 0 && has('profit-item-cache.json') && !/ReviseItem|ReviseFixedPriceItem|EndItem|AddItem|RelistItem|item_price_markdown|ad_report_task/.test(sender));
})();

section('MISSING PHOTOS AND PROMOTED REFRESH');
(function(){
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  var zlib = require('zlib');
  var none = ops.photoFlagReason({ count: 0, hosted: 0, urls: [] });
  var priv = ops.photoFlagReason(ops.classifyEbayPictures('<PictureDetails><PictureURL>https://xrt-scanner.onrender.com/api/photo/3092/photo_1</PictureURL></PictureDetails>'));
  var hosted = ops.photoFlagReason(ops.classifyEbayPictures('<PictureDetails><PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL></PictureDetails>'));
  test('photo scan flags no pictures and private URLs', none === 'no pictures' && priv === 'picture URL is not hosted on eBay' && hosted === '');
  var calls = [];
  var client = { trading: function(name, xml, cb){
    calls.push(name);
    if(name === 'GetMyeBaySelling'){
      cb(null, 200, '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>'
        + '<Item><ItemID>11</ItemID><Title>Empty</Title><SKU>3092</SKU></Item>'
        + '<Item><ItemID>12</ItemID><Title>Private</Title><SKU>3093</SKU></Item>'
        + '<Item><ItemID>13</ItemID><Title>Hosted</Title><SKU>3094</SKU></Item></ActiveList></GetMyeBaySellingResponse>');
      return;
    }
    if(xml.indexOf('<ItemID>11</ItemID>') >= 0){
      cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>11</ItemID><SKU>3092</SKU><Title>Empty</Title><SellingStatus><ListingStatus>Active</ListingStatus><QuantitySold>0</QuantitySold></SellingStatus></Item></GetItemResponse>');
      return;
    }
    if(xml.indexOf('<ItemID>12</ItemID>') >= 0){
      cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>12</ItemID><SKU>3093</SKU><Title>Private</Title><SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus><PictureDetails><PictureURL>https://xrt-scanner.onrender.com/api/photo/3093/photo_1</PictureURL></PictureDetails></Item></GetItemResponse>');
      return;
    }
    cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>13</ItemID><SKU>3094</SKU><Title>Hosted</Title><SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus><PictureDetails><PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL></PictureDetails></Item></GetItemResponse>');
  }};
  ops.pullPhotoCheck(client, function(err, result){
    var flagged = (result && result.flagged || []).map(function(row){ return row.sku; }).sort().join(',');
    test('the active-listing scan is read only and flags 3092 and 3093', !err && result.readOnly === true && result.wrote === false && result.checked === 3 && flagged === '3092,3093' && calls.indexOf('ReviseItem') < 0 && calls.indexOf('UploadSiteHostedPictures') < 0);
  });
  var plan = ops.planPictureRepair([
    { sku: '3092', itemId: '11', photosOnDisk: 2, listingStatus: 'Active' },
    { sku: '3095', itemId: '12', photosOnDisk: 2, sold: true },
    { sku: '3099-B1', itemId: '13', photosOnDisk: 2 },
    { sku: '3100-B1', itemId: '14', photosOnDisk: 1, record: { listing: { custom_sku: '3100-B1' } } },
    { sku: '3094', itemId: '15', photosOnDisk: 1, listingStatus: 'Ended' },
    { sku: '3093', itemId: '', photosOnDisk: 0, listingStatus: 'Active' }
  ]);
  var bySku = {};
  plan.forEach(function(row){ bySku[row.sku] = row; });
  var pictureXml = ops.revisePicturesXml('11', ['https://i.ebayimg.com/images/g/abc/s-l1600.jpg']);
  test('dry-run repair changes pictures only and skips sold, ended, and boxed SKUs', bySku['3092'].wouldRevisePictures === true && bySku['3092'].changes === 'pictures only' && bySku['3095'].wouldRevisePictures === false && bySku['3099-B1'].skip.indexOf('3099-B1') >= 0 && bySku['3100-B1'].wouldRevisePictures === false && bySku['3094'].skip.indexOf('Sold or ended') >= 0 && bySku['3093'].wouldRevisePictures === false && pictureXml.indexOf('<PictureURL>') > 0 && pictureXml.indexOf('StartPrice') < 0 && pictureXml.indexOf('<Title>') < 0 && pictureXml.indexOf('Quantity') < 0 && pictureXml.indexOf('Description') < 0);
  var photoBlock = content.slice(content.indexOf("pathOnly === '/api/ops/photo-check'"), content.indexOf("pathOnly === '/api/photo-repair'"));
  var applyFn = exFn('applyNamedPhotoRepair');
  test('the ops photo check is a read-only GET and the dry run does not upload', access.isPublicPath('GET', '/api/ops/photo-check') && photoBlock.indexOf("req.method !== 'GET'") > 0 && photoBlock.indexOf('This check only reads.') > 0 && photoBlock.indexOf('planNamedPhotoRepair') > 0 && photoBlock.indexOf('ReviseItem') < 0 && photoBlock.indexOf('UploadSiteHosted') < 0 && photoBlock.indexOf('applyNamedPhotoRepair') < 0 && !access.isPublicPath('POST', '/api/photo-repair') && !access.isPublicPath('GET', '/photo-check'));
  test('applying a photo repair uses the PIN, uploads through the publish path, and revises pictures only', has("pathOnly === '/api/photo-repair'") && has("Enter Kendall's PIN to replace listing photos.") && applyFn.indexOf('uploadPhotoToEbay') > 0 && applyFn.indexOf('uploadSiteHostedPicture') < 0 && applyFn.indexOf('pictureRepairAfterUploads') > 0 && applyFn.indexOf("ebayTradingCall('ReviseItem'") > applyFn.indexOf('if(!decision.revise)') && applyFn.indexOf('revisePicturesXml') > 0 && applyFn.indexOf('wouldRevisePictures') > 0 && applyFn.indexOf('StartPrice') < 0 && applyFn.indexOf('<Title>') < 0 && exFn('uploadPhotoToEbay').indexOf('uploadSiteHostedPicture') > 0 && exFn('uploadSiteHostedPicture').indexOf('hostedPictureFromXml') > 0);
  var failXml = '<UploadSiteHostedPicturesResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Failure</Ack><Errors><ShortMessage><![CDATA[Auth token is invalid.]]></ShortMessage><LongMessage>Token has hard expired.</LongMessage><ErrorCode>931</ErrorCode></Errors></UploadSiteHostedPicturesResponse>';
  var failedUpload = ops.hostedPictureFromXml(200, failXml);
  var noRevise = ops.pictureRepairAfterUploads([failedUpload]);
  test('HTTP 200 with Ack Failure keeps the ShortMessage and does not revise', failedUpload.ok === false && failedUpload.shortMessage === 'Auth token is invalid.' && failedUpload.longMessage === 'Token has hard expired.' && failedUpload.errorCode === '931' && failedUpload.error.indexOf('Auth token is invalid.') >= 0 && failedUpload.error.indexOf('931') >= 0 && !/^UploadSiteHostedPictures HTTP 200$/.test(failedUpload.error) && failedUpload.error.indexOf('HTTP 200') < 0 && noRevise.revise === false && noRevise.urls.length === 0);
  var okXml = '<ebay:UploadSiteHostedPicturesResponse><ebay:Ack>Success</ebay:Ack><ebay:SiteHostedPictureDetails><ebay:FullURL><![CDATA[https://i.ebayimg.com/images/g/abc/s-l1600.jpg]]></ebay:FullURL></ebay:SiteHostedPictureDetails></ebay:UploadSiteHostedPicturesResponse>';
  var hosted = ops.hostedPictureFromXml(200, okXml);
  var doRevise = ops.pictureRepairAfterUploads([hosted]);
  var pictureXml = ops.revisePicturesXml('111', doRevise.urls);
  test('a hosted FullURL is what ReviseItem sends, and only the pictures', hosted.ok === true && hosted.url === 'https://i.ebayimg.com/images/g/abc/s-l1600.jpg' && doRevise.revise === true && pictureXml.indexOf('<PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL>') > 0 && pictureXml.indexOf('StartPrice') < 0 && pictureXml.indexOf('<Title>') < 0 && pictureXml.indexOf('Description') < 0 && pictureXml.indexOf('Quantity') < 0);
  test('the page does not say finished when a photo was not replaced', ops.photoRepairStatusText({ success: false, results: [{ sku: '3092', revised: false, error: failedUpload.error }] }) === 'Photos were not changed.' && ops.photoRepairStatusText({ success: true, results: [{ sku: '3092', revised: false, error: failedUpload.error }] }).indexOf('Finished') < 0 && ops.photoRepairStatusText({ success: true, results: [{ sku: '3092', revised: true }, { sku: '3093', revised: true }, { sku: '3094', revised: true }] }) === 'Finished. Pictures replaced on 3 listings.' && ops.photoRepairStatusText({ success: false, error: 'eBay is not connected' }) === 'eBay is not connected');
  var repairHtml = ops.photoRepairPanelHtml();
  test('the repair button script matches that finished rule', repairHtml.indexOf('Photos were not changed.') > 0 && repairHtml.indexOf('Finished. Pictures replaced on ') > 0 && repairHtml.indexOf('Finished. Pictures only') < 0 && repairHtml.indexOf('d.success===true&&!failed&&replaced.length') > 0);
  var settingsHtml = ops.settingsPageHtml(ops.defaultSettings({}), 'admin', null);
  var photoHtml = ops.photoCheckPageHtml({}, 'admin');
  test('settings and the photo page both render the check and repair buttons', settingsHtml.indexOf('id="photoCheckBtn"') > 0 && settingsHtml.indexOf('>Check listing photos<') > 0 && settingsHtml.indexOf('id="photoRepairBtn"') > 0 && settingsHtml.indexOf('Put photos back on eBay (') > 0 && settingsHtml.indexOf('fetch("/api/photo-check")') > 0 && settingsHtml.indexOf('apply:true') > 0 && settingsHtml.indexOf('href="/photo-check"') > 0 && photoHtml.indexOf('id="photoCheckBtn"') > 0 && photoHtml.indexOf('>Check listing photos<') > 0 && photoHtml.indexOf('id="photoRepairBtn"') > 0 && photoHtml.indexOf('"/api/photo-repair"') > 0 && photoHtml.indexOf('apply:true') > 0);
  test('Remove drops that markdown tier row', settingsHtml.indexOf('data-remove') > 0 && settingsHtml.indexOf('getAttribute("data-remove")') > 0 && settingsHtml.indexOf('removeChild(row)') > 0);
  test('the listings header wraps on a phone and the wide layout stays', has('@media (max-width:640px)') && has('.actions{flex-wrap:wrap;width:100%;}') && has('.actions{display:flex;gap:10px;}'));
  var described = ops.describePhotoFlags([
    { sku: '3092', itemId: '11', title: 'A', reason: 'picture URL is not hosted on eBay', count: 1 },
    { sku: '3095', itemId: '12', title: 'B', reason: 'picture URL is not hosted on eBay', count: 1 },
    { sku: '3099-B1', itemId: '13', title: 'C', reason: 'no pictures', count: 0 }
  ], function(row){
    if(row.sku === '3092') return { photosOnDisk: 11, itemId: '11' };
    if(row.sku === '3095') return { photosOnDisk: 4, sold: true, itemId: '12' };
    return { photosOnDisk: 2, itemId: '13', record: { listing: { custom_sku: '3099-B1' } } };
  });
  test('the check names photo counts and what would change', described[0].photosOnDisk === 11 && described[0].wouldRevisePictures === true && described[0].changes === 'pictures only' && described[1].wouldRevisePictures === false && described[2].skip.indexOf('3099-B1') >= 0);
  var privateItem = ops.parsePhotoItemXml('<GetItemResponse><Ack>Success</Ack><Item><ItemID>111</ItemID><SKU>3092</SKU><SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus><PictureDetails><PictureURL>https://xrt-scanner.onrender.com/api/photo/3092/photo_1</PictureURL><PictureURL>https://xrt-scanner.onrender.com/api/photo/3092/photo_2</PictureURL></PictureDetails></Item></GetItemResponse>');
  var hostPlan = ops.planPictureRepair([{ sku: '3092', itemId: '111', photosOnDisk: 11, pictures: { kind: privateItem.pictures.kind, count: privateItem.pictures.count, hosted: privateItem.pictures.hosted } }]);
  test('a named photo check can say whether pictures are hosted on eBay', hostPlan[0].pictures.kind === 'private-app-url' && hostPlan[0].pictures.count === 2 && hostPlan[0].pictures.hosted === 0 && ops.classifyEbayPictures('<PictureDetails><PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL></PictureDetails>').kind === 'ebay-hosted');
  var photoPage = content.slice(content.indexOf("pathOnly === '/photo-check'"), content.indexOf("pathOnly === '/ship-check'"));
  test('the photo page is sent immediately and the phone check uses the login', photoPage.indexOf('photoCheckPageHtml') > 0 && photoPage.indexOf('pullPhotoCheck') < 0 && photoPage.indexOf('planNamedPhotoRepair') < 0 && has("pathOnly === '/api/photo-check'") && !access.isPublicPath('GET', '/api/photo-check') && access.isPublicPath('GET', '/api/ops/photo-check'));
  var reportBody = ops.reportTaskBody(Date.parse('2026-12-03T12:00:00Z'));
  test('the report request asks for a gzipped TSV', reportBody.reportFormat === 'TSV_GZIP');
  // CHANGED ON PURPOSE (Dec 16): eBay refuses two funding models in one request (400 error 35124), so there are two
  // single-model requests now. The old test asserted one request with both models and both metric sets.
  var cpsBody = ops.reportTaskBody(Date.parse('2026-12-03T12:00:00Z'), 'CPS');
  var cpcBody = ops.reportTaskBody(Date.parse('2026-12-03T12:00:00Z'), 'CPC');
  test('each report asks for ONE funding model with only its own metrics and the listing title', cpsBody.fundingModels.length === 1 && cpsBody.fundingModels[0] === 'COST_PER_SALE' && cpcBody.fundingModels.length === 1 && cpcBody.fundingModels[0] === 'COST_PER_CLICK' && cpsBody.metricKeys.join(',') === 'impressions,clicks,ad_fees,sales,sale_amount,ctr,avg_cost_per_sale' && cpcBody.metricKeys.join(',') === 'cpc_impressions,cpc_clicks,cpc_ctr,cpc_attributed_sales,cpc_ad_fees_listingsite_currency,cpc_ad_fees_payout_currency,cpc_sale_amount_listingsite_currency,cpc_sale_amount_payout_currency' && !cpsBody.metricKeys.some(function(m){ return m.indexOf('cpc_') === 0; }) && !cpcBody.metricKeys.some(function(m){ return m.indexOf('cpc_') !== 0; }) && JSON.stringify(cpsBody.dimensions).indexOf('listing_title') >= 0 && JSON.stringify(cpsBody.dimensions).indexOf('campaign_id') >= 0 && cpsBody.marketplaceId === 'EBAY_US' && cpcBody.metricKeys.indexOf('ad_rate') < 0 && ops.reportTaskBody(Date.parse('2026-12-03T12:00:00Z')).fundingModels.length === 1);
  test('the report ends a few minutes before now and covers 7 days', Date.parse('2026-12-03T12:00:00Z') - Date.parse(cpsBody.dateTo) === 5 * 60 * 1000 && Date.parse(cpsBody.dateTo) - Date.parse(cpsBody.dateFrom) === 7 * 86400000 && cpsBody.dateTo === cpcBody.dateTo && cpsBody.dateFrom === cpcBody.dateFrom);
  var cpcText = '"listing_id"\t"Listing Title"\t"cpc_ad_fees_listingsite_currency"\t"cpc_sale_amount_listingsite_currency"\n"2002"\t"Switch"\t"$266.59"\t"USD 10.00"\n';
  var cpcRows = ops.parseReportTsv(cpcText);
  test('CPC columns and dollar amounts are read', cpcRows.length === 1 && cpcRows[0].itemId === '2002' && cpcRows[0].title === 'Switch' && cpcRows[0].ad_fees === 266.59 && cpcRows[0].attributed_sales === 10 && cpcRows[0].ad_rate == null && cpcRows.headers.join(',').indexOf('cpc_ad_fees_listingsite_currency') >= 0);
  var cpcAdvice = ops.suggestAdChanges(cpcRows);
  test('a missing ad rate is not treated as zero', cpcAdvice[0].current_rate == null && cpcAdvice[0].suggested_rate == null && cpcAdvice[0].text.indexOf('Check the rate in Seller Hub.') >= 0 && cpcAdvice[0].text.indexOf('0%') < 0 && cpcAdvice[0].apply === false);
  var zeroAdvice = ops.suggestAdChanges([{ itemId: '1', title: 'A', ad_fees: 0, attributed_sales: 0, ad_rate: null }, { itemId: '2', title: 'B', ad_fees: '$0.00', attributed_sales: '0', ad_rate: '' }]);
  test('all-zero rows say the numbers did not come through', zeroAdvice.length === 2 && zeroAdvice[0].text === 'The numbers did not come through from eBay' && zeroAdvice[1].text.indexOf('No change suggested') < 0);
  var knownRate = ops.suggestAdChanges([{ itemId: '9', title: 'Lamp', ad_fees: 40, attributed_sales: 100, ad_rate: 10 }]);
  test('a known rate can still be lowered', knownRate[0].current_rate === 10 && knownRate[0].suggested_rate === 8 && knownRate[0].text.indexOf('8%') >= 0);
  var gz = zlib.gzipSync(Buffer.from('listing_id\ttitle\tad_fees\tsale_amount\n1001\tMonitor\t1\t4\n'));
  test('a gzipped report is unpacked before it is read', ops.decodeReportBody(gz).indexOf('listing_id') === 0 && ops.parseReportTsv(ops.decodeReportBody(gz))[0].itemId === '1001');
  function promoClient(mode){
    var seen = [];
    var posted = null;
    return {
      seen: seen,
      rest: function(spec, cb){
        seen.push(spec.method + ' ' + spec.path);
        if(spec.method === 'POST'){
          posted = spec.body;
          this.posted = posted;
          if(mode === 'noid'){ cb(null, 202, {}, {}); return; }
          cb(null, 202, { reportTaskId: 'NEW' }, { location: 'https://api.ebay.com/sell/marketing/v1/ad_report_task/NEW' });
          return;
        }
        if(String(spec.path).indexOf('ad_report_task/') >= 0){
          var id = String(spec.path).split('/').pop();
          if(mode === 'failed' && id === 'OLD'){ cb(null, 200, { reportTaskStatus: 'FAILED' }); return; }
          if(mode === 'pending' || (mode === 'old' && id === 'OLD')){ cb(null, 200, { reportTaskStatus: 'PENDING' }); return; }
          if(mode === 'gzip' || mode === 'ready'){ cb(null, 200, { reportTaskStatus: 'SUCCESS', reportHref: 'https://api.ebay.com/sell/marketing/v1/ad_report/' + id }); return; }
          cb(null, 200, { reportTaskStatus: 'PENDING' });
          return;
        }
        if(spec.raw){
          cb(null, 200, mode === 'gzip' ? gz : 'listing_id\ttitle\tad_fees\tsale_amount\n1001\tMonitor\t1\t4\n');
          return;
        }
        cb(null, 200, {});
      }
    };
  }
  var now = Date.parse('2026-12-03T12:00:00.000Z');
  var fresh = { pending: true, taskId: 'OLD', at: new Date(now - 30 * 60 * 1000).toISOString(), suggestions: [] };
  var freshClient = promoClient('pending');
  ops.pullPromoted(freshClient, fresh, now, function(err, result){
    test('refresh checks a pending report before starting another', !err && result.pending === true && freshClient.seen.join('|') === 'GET /sell/marketing/v1/ad_report_task/OLD' && freshClient.seen.join('|').indexOf('POST') < 0);
  });
  var oldSaved = { pending: true, taskId: 'OLD', at: new Date(now - 3 * 60 * 60 * 1000).toISOString(), suggestions: [] };
  var oldClient = promoClient('old');
  ops.pullPromoted(oldClient, oldSaved, now, function(err, result){
    test('a report request older than two hours is replaced', !err && result.pending === true && result.taskId === 'NEW' && oldClient.seen[0] === 'GET /sell/marketing/v1/ad_report_task/OLD' && oldClient.seen[1] === 'POST /sell/marketing/v1/ad_report_task' && oldClient.seen[2] === 'GET /sell/marketing/v1/ad_report_task/NEW' && oldClient.rest && oldClient.posted && oldClient.posted.reportFormat === 'TSV_GZIP');
  });
  var failedClient = promoClient('failed');
  ops.pullPromoted(failedClient, fresh, now, function(err, result){
    test('a failed report is asked for again', !err && result.taskId === 'NEW' && failedClient.seen[0].indexOf('GET ') === 0 && failedClient.seen[1].indexOf('POST ') === 0);
  });
  var pageClient = promoClient('old');
  ops.pullPromoted(pageClient, oldSaved, now, { create: false }, function(err, result){
    test('opening the page only checks the saved report', !err && result.pending === true && result.taskId === 'OLD' && pageClient.seen.join('|') === 'GET /sell/marketing/v1/ad_report_task/OLD');
  });
  var noneClient = promoClient('noid');
  ops.pullPromoted(noneClient, null, now, function(err, result){
    test('a missing eBay task id is not treated as success', !err && result.started === false && result.note === 'eBay did not start a report.' && noneClient.seen.join('|').indexOf('POST ') === 0);
  });
  var gzipClient = promoClient('gzip');
  ops.pullPromoted(gzipClient, null, now, function(err, result){
    test('a gzipped report download becomes suggestions', !err && result.pending === false && result.suggestions.length === 1 && result.suggestions[0].itemId === '1001');
  });
  var page = ops.promotedPageHtml({ pending: true, note: 'eBay is still preparing the report.' }, 'staff', '');
  test('the refresh button shows progress and a failure', page.indexOf('id="promoBtn"') > 0 && page.indexOf('Asking eBay for the report...') > 0 && page.indexOf('Could not reach the server. Try again.') > 0 && page.indexOf('eBay did not start a report.') > 0 && page.indexOf('btn.disabled=true') > 0);
  var stamped = ops.promotedPageHtml({
    reportAt: '2026-12-03T23:34:55.000Z',
    dateFrom: '2026-11-26T23:34:55.000Z',
    dateTo: '2026-12-03T23:34:55.000Z',
    numbersMissing: true,
    suggestions: [{ title: 'Switch', text: 'The numbers did not come through from eBay', ad_fees: 0, attributed_sales: 0 }]
  }, 'staff', '');
  test('the promoted page names the report time in Pacific time', stamped.indexOf('Report from Dec 3, 2026, 3:34 PM PT') > 0 && stamped.indexOf('Nov 26, 2026 through Dec 3, 2026') > 0 && stamped.indexOf('The numbers did not come through from eBay') > 0 && stamped.indexOf('No change suggested') < 0);
  var building = ops.promotedPageHtml({
    pending: true,
    previous: true,
    reportAt: '2026-12-03T23:34:55.000Z',
    suggestions: [{ title: 'Old lamp', text: 'Check the rate in Seller Hub.', ad_fees: 1, attributed_sales: 2 }]
  }, 'staff', '');
  test('a report still building labels the previous rows', building.indexOf('eBay is still preparing the report') > 0 && building.indexOf('previous report') > 0 && building.indexOf('Report from Dec 3, 2026, 3:34 PM PT') > 0 && building.indexOf('Old lamp') > 0);
  var promoLogs = [];
  var promoLog = console.log;
  console.log = function(){
    promoLogs.push(Array.prototype.slice.call(arguments).join(' '));
    promoLog.apply(console, arguments);
  };
  try {
    ops.pullPromoted(promoClient('gzip'), null, now, function(){});
    ops.pullPromoted({ rest: function(spec, done){ done(new Error('socket down')); } }, null, now, function(){});
  } finally {
    console.log = promoLog;
  }
  test('promoted refresh logs the task, the headers, the row count, and errors', promoLogs.some(function(line){ return line.indexOf('[PROMOTED] refresh start') === 0; }) && promoLogs.some(function(line){ return line.indexOf('[PROMOTED] task NEW status SUCCESS') >= 0; }) && promoLogs.some(function(line){ return line.indexOf('[PROMOTED] rows 1 headers') >= 0 && line.indexOf('ad_fees') >= 0; }) && promoLogs.some(function(line){ return line.indexOf('[PROMOTED] error socket down') >= 0; }));
  var promoRoute = content.slice(content.indexOf("pathOnly === '/promoted'"), content.indexOf("pathOnly === '/api/promoted/refresh'") + 900);
  // CHANGED ON PURPOSE (Dec 16): the routes now go through runPromoted(), which calls pullPromoted() once for the page poll,
  // the button and the 6-hourly job. The old test looked for pullPromoted(client, savedPromo / promo, ...) in the route text.
  var promoRoute = content.slice(content.indexOf("pathOnly === '/promoted'"), content.indexOf("pathOnly === '/api/admin/set-return-policy'"));
  var runFn = content.slice(content.indexOf('function runPromoted('), content.indexOf('var photoScan = null;'));
  test('the page and the button use the saved report tasks', promoRoute.indexOf('runPromoted(client, false') > 0 && promoRoute.indexOf('runPromoted(client, true') > 0 && promoRoute.indexOf('promotedHasPending(savedPromo)') > 0 && promoRoute.indexOf('eBay did not start a report.') > 0 && runFn.indexOf('{ create: create }') > 0 && runFn.indexOf('ops.promotedHasPending(prev) ? prev : null') > 0 && runFn.indexOf('savePromotedReport(prev, result)') > 0 && runFn.indexOf('if(finished) return;') > 0 && runFn.indexOf('promotedRun = null') > 0);
  // ---- Two reports, one per funding model (Dec 16). Fake eBay only; it refuses what the real Marketing API refuses. ----
  var CPS_TSV = 'listing_id\tlisting_title\tcampaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n1001\tMonitor\tc1\t100\t5\t1.50\t1\t30.00\n1002\tMouse\tc1\t50\t2\t0.50\t1\t10.00\n';
  var CPC_TSV = 'listing_id\tlisting_title\tcampaign_id\tcpc_impressions\tcpc_clicks\tcpc_attributed_sales\tcpc_ad_fees_listingsite_currency\tcpc_ad_fees_payout_currency\tcpc_sale_amount_listingsite_currency\tcpc_sale_amount_payout_currency\n1001\tMonitor\tc2\t200\t10\t1\t2.00\t2.00\t40.00\t40.00\n1003\tKeyboard\tc2\t80\t4\t0\t1.25\t1.25\t0.00\t0.00\n';
  function ebayPromoFake(o){
    o = o || {};
    var fake = { seen: [], posts: [], n: 0 };
    fake.rest = function(spec, cb){
      fake.seen.push(spec.method + ' ' + spec.path);
      var m;
      if(spec.method === 'POST'){
        var b = spec.body;
        fake.posts.push(b);
        var fm = b.fundingModels || [];
        if(fm.length > 1){ cb(null, 400, { errors: [{ errorId: 35124, domain: 'API_MARKETING', category: 'REQUEST', message: 'Multiple funding models are not supported. Please use one of the following funding models: COST_PER_SALE' }] }, {}); return; }
        if(Date.parse(b.dateTo) > (o.now || Date.now())){ cb(null, 400, { errors: [{ errorId: 35103, message: 'The date cannot be in future.' }] }, {}); return; }
        var key = fm[0] === 'COST_PER_SALE' ? 'CPS' : 'CPC';
        var wrong = (b.metricKeys || []).some(function(mk){ return key === 'CPS' ? mk.indexOf('cpc_') === 0 : mk.indexOf('cpc_') !== 0; });
        if(wrong){ cb(null, 400, { errors: [{ errorId: 35122, message: 'The metric key is not supported for the funding model.' }] }, {}); return; }
        var dks = (b.dimensions || []).map(function(d){ return d && d.dimensionKey; });
        if(key === 'CPC' && ['listing_id', 'ad_group_id', 'campaign_id'].some(function(k){ return dks.indexOf(k) < 0; })){ cb(null, 400, { errors: [{ errorId: 35119, domain: 'API_MARKETING', category: 'REQUEST', message: "The minimum set of 'dimensionKey' is not provided for the 'reportType' LISTING_PERFORMANCE_REPORT. Minimum required dimensionKeys are: listing_id,ad_group_id,campaign_id." }] }, {}); return; }
        if(key === 'CPS' && dks.indexOf('ad_group_id') >= 0){ cb(null, 400, { errors: [{ errorId: 35123, message: "The dimension 'ad_group_id' is not valid for the funding model COST_PER_SALE." }] }, {}); return; }
        if(o.refuse && o.refuse[key]){ var r = o.refuse[key]; cb(null, r.status, { errors: [{ errorId: r.errorId, domain: 'API_MARKETING', message: r.message }] }, {}); return; }
        var id = key + '-' + (++fake.n);
        cb(null, 202, {}, { location: 'https://api.ebay.com/sell/marketing/v1/ad_report_task/' + id });
        return;
      }
      if((m = /ad_report_task\/([^/?]+)$/.exec(spec.path))){
        var tid = decodeURIComponent(m[1]);
        var k2 = tid.indexOf('CPC') === 0 ? 'CPC' : (tid.indexOf('CPS') === 0 ? 'CPS' : 'OLD');
        var st = (o.status && (typeof o.status[k2] === 'function' ? o.status[k2]() : o.status[k2])) || (o.status && o.status[tid]) || 'SUCCESS';
        if(o.taskHttp && o.taskHttp[k2]){ cb(null, o.taskHttp[k2], { errors: [{ errorId: 35001, message: 'Report task not found.' }] }, {}); return; }
        cb(null, 200, { reportTaskId: tid, reportTaskStatus: st, reportHref: st === 'SUCCESS' ? 'https://api.ebay.com/sell/marketing/v1/ad_report/' + tid : undefined }, {});
        return;
      }
      if((m = /\/ad_report\/([^/?]+)$/.exec(spec.path))){
        var rk = m[1].indexOf('CPC') === 0 ? 'CPC' : 'CPS';
        var tsv = (o.reports && o.reports[rk] != null) ? o.reports[rk] : (rk === 'CPS' ? CPS_TSV : CPC_TSV);
        cb(null, 200, (o.gzip ? zlib.gzipSync(Buffer.from(tsv)) : tsv), {});
        return;
      }
      cb(null, 200, {}, {});
    };
    return fake;
  }
  function captureLogs(fn){
    var lines = [];
    var orig = console.log;
    console.log = function(){ lines.push(Array.prototype.slice.call(arguments).join(' ')); };
    try { fn(); } finally { console.log = orig; }
    return lines;
  }
  function pullSync(client, saved, opts){
    var out = {};
    ops.pullPromoted(client, saved, now, opts || {}, function(err, result){ out.err = err; out.result = result; });
    return out;
  }
  function rowOf(result, id){ return (result.suggestions || []).filter(function(r){ return r.itemId === id; })[0]; }

  var f1 = ebayPromoFake({ now: now });
  var r1 = pullSync(f1, null);
  test('Refresh against an eBay that refuses two funding models succeeds and creates two tasks', !r1.err && f1.posts.length === 2 && f1.posts.every(function(b){ return b.fundingModels.length === 1; }) && f1.posts[0].fundingModels[0] === 'COST_PER_SALE' && f1.posts[1].fundingModels[0] === 'COST_PER_CLICK' && r1.result.started === true && r1.result.tasks.CPS.taskId === 'CPS-1' && r1.result.tasks.CPC.taskId === 'CPC-2');
  var m1001 = rowOf(r1.result, '1001'), m1002 = rowOf(r1.result, '1002'), m1003 = rowOf(r1.result, '1003');
  test('both reports SUCCESS: rows merge by listing_id with CPS and CPC added together', r1.result.pending === false && r1.result.suggestions.length === 3 && m1001.ad_fees === 3.5 && m1001.attributed_sales === 70 && m1001.clicks === 15 && m1001.impressions === 300 && m1001.title === 'Monitor' && r1.result.apply === false);
  test('a listing in only one report still appears, and the CPC fee is not counted twice (listing-site and payout currency are the same money)', m1002 && m1002.ad_fees === 0.5 && m1002.attributed_sales === 10 && m1003 && m1003.ad_fees === 1.25 && m1003.clicks === 4 && r1.result.note === '' && r1.result.dateFrom && r1.result.dateTo && Date.parse(r1.result.dateTo) < now);
  test('the finished state keeps the task ids and no row data', r1.result.tasks.CPS.status === 'done' && r1.result.tasks.CPC.status === 'done' && !r1.result.tasks.CPS.rows && !r1.result.tasks.CPC.rows);
  var gzFake = ebayPromoFake({ now: now, gzip: true });
  var gzOut = pullSync(gzFake, null);
  test('gzipped files for both reports are unpacked and merged', !gzOut.err && gzOut.result.suggestions.length === 3 && rowOf(gzOut.result, '1001').ad_fees === 3.5);
  var dupRows = ops.mergeReportRows([ops.parseReportTsv('listing_id\tlisting_title\tcampaign_id\tad_fees\tsale_amount\n7\tLamp\ta\t1.00\t5\n7\tLamp\tb\t2.00\t5\n')]);
  test('a listing in two campaigns of one report is one row', dupRows.length === 1 && dupRows[0].ad_fees === 3 && dupRows[0].attributed_sales === 10);

  // ---- CPC dimensions (Dec 16 evening): eBay needs listing_id, ad_group_id and campaign_id for CPC and refuses ad_group_id for CPS. ----
  var NOW_T = Date.parse('2026-12-03T12:00:00Z');
  var dimFresh = new Date(now - 30 * 60000).toISOString();
  var cpcDims = ops.reportTaskBody(NOW_T, 'CPC').dimensions, cpsDims = ops.reportTaskBody(NOW_T, 'CPS').dimensions;
  test('the CPC report asks for listing_id (with the title), ad_group_id and campaign_id', JSON.stringify(cpcDims) === JSON.stringify([{ dimensionKey: 'listing_id', annotationKeys: ['listing_title'] }, { dimensionKey: 'ad_group_id' }, { dimensionKey: 'campaign_id' }]));
  test('the CPS report is unchanged: listing_id (with the title) and campaign_id, no ad_group_id', JSON.stringify(cpsDims) === JSON.stringify([{ dimensionKey: 'listing_id', annotationKeys: ['listing_title'] }, { dimensionKey: 'campaign_id' }]) && JSON.stringify(ops.reportTaskBody(NOW_T, 'CPS')) === JSON.stringify({ reportType: 'LISTING_PERFORMANCE_REPORT', marketplaceId: 'EBAY_US', dateFrom: '2026-11-26T11:55:00.000Z', dateTo: '2026-12-03T11:55:00.000Z', fundingModels: ['COST_PER_SALE'], dimensions: cpsDims, metricKeys: ['impressions', 'clicks', 'ad_fees', 'sales', 'sale_amount', 'ctr', 'avg_cost_per_sale'], reportFormat: 'TSV_GZIP' }));
  test('the CPC body keeps one funding model, seven days, its own metrics and no extra fields', (function(){ var b = ops.reportTaskBody(NOW_T, 'CPC'); return b.fundingModels.join() === 'COST_PER_CLICK' && b.reportFormat === 'TSV_GZIP' && b.marketplaceId === 'EBAY_US' && Date.parse(b.dateTo) - Date.parse(b.dateFrom) === 7 * 86400000 && Date.parse(b.dateTo) === NOW_T - 5 * 60 * 1000 && Object.keys(b).sort().join() === 'dateFrom,dateTo,dimensions,fundingModels,marketplaceId,metricKeys,reportFormat,reportType' && b.metricKeys.length === 8 && b.metricKeys.every(function(m){ return m.indexOf('cpc_') === 0; }); })());
  test('the body dimensions are copies: changing one request never changes the next', (function(){ var a = ops.reportTaskBody(NOW_T, 'CPC'); a.dimensions.push({ dimensionKey: 'x' }); a.dimensions[0].annotationKeys.push('y'); return ops.reportTaskBody(NOW_T, 'CPC').dimensions.length === 3 && ops.reportTaskBody(NOW_T, 'CPC').dimensions[0].annotationKeys.length === 1; })());
  var oldStyle = ebayPromoFake({ now: now });
  var oldCpc = null, cpsBad = null;
  oldStyle.rest({ method: 'POST', path: '/sell/marketing/v1/ad_report_task', body: { reportType: 'LISTING_PERFORMANCE_REPORT', fundingModels: ['COST_PER_CLICK'], dimensions: [{ dimensionKey: 'listing_id' }, { dimensionKey: 'campaign_id' }], metricKeys: ['cpc_clicks'], dateTo: new Date(now - 600000).toISOString() } }, function(e, st, js){ oldCpc = { st: st, js: js }; });
  oldStyle.rest({ method: 'POST', path: '/sell/marketing/v1/ad_report_task', body: { reportType: 'LISTING_PERFORMANCE_REPORT', fundingModels: ['COST_PER_SALE'], dimensions: [{ dimensionKey: 'listing_id' }, { dimensionKey: 'ad_group_id' }, { dimensionKey: 'campaign_id' }], metricKeys: ['ad_fees'], dateTo: new Date(now - 600000).toISOString() } }, function(e, st, js){ cpsBad = { st: st, js: js }; });
  test('the fake eBay refuses the old CPC body with 400 / 35119 and a CPS body with ad_group_id with 400 / 35123', oldCpc.st === 400 && oldCpc.js.errors[0].errorId === 35119 && oldCpc.js.errors[0].message.indexOf('Minimum required dimensionKeys are: listing_id,ad_group_id,campaign_id.') > 0 && cpsBad.st === 400 && cpsBad.js.errors[0].errorId === 35123);
  var fDim = ebayPromoFake({ now: now });
  var rDim = pullSync(fDim, null);
  test('Refresh against that fake creates both tasks: no 35119 and no refusal note', !rDim.err && fDim.posts.length === 2 && fDim.posts[1].dimensions.map(function(d){ return d.dimensionKey; }).join() === 'listing_id,ad_group_id,campaign_id' && fDim.posts[0].dimensions.map(function(d){ return d.dimensionKey; }).join() === 'listing_id,campaign_id' && rDim.result.tasks.CPC.status === 'done' && rDim.result.note === '' && JSON.stringify(rDim.result).indexOf('35119') < 0);
  // CPC file: listing 2001 is in two ad groups and two campaigns; 1003 only in CPC. CPS has 2001 once.
  var CPC_AG = 'listing_id\tlisting_title\tad_group_id\tcampaign_id\tcpc_impressions\tcpc_clicks\tcpc_attributed_sales\tcpc_ad_fees_listingsite_currency\tcpc_ad_fees_payout_currency\tcpc_sale_amount_listingsite_currency\tcpc_sale_amount_payout_currency\n'
    + '2001\tRouter\tag1\tc1\t100\t4\t1\t1.00\t1.00\t20.00\t20.00\n'
    + '2001\tRouter\tag2\tc1\t50\t2\t0\t0.50\t0.50\t0.00\t0.00\n'
    + '2001\tRouter\tag3\tc2\t30\t1\t1\t0.25\t0.25\t15.00\t15.00\n'
    + '1003\tKeyboard\tag9\tc2\t80\t4\t0\t1.25\t1.25\t0.00\t0.00\n';
  var CPS_ONE = 'listing_id\tlisting_title\tcampaign_id\timpressions\tclicks\tad_fees\tsales\tsale_amount\n2001\tRouter\tc7\t10\t1\t3.00\t1\t60.00\n';
  var fRoll = ebayPromoFake({ now: now, reports: { CPS: CPS_ONE, CPC: CPC_AG } });
  var rRoll = pullSync(fRoll, null);
  var g2001 = rowOf(rRoll.result, '2001');
  test('CPC rows across ad groups and campaigns roll up to one row per listing: fees, sales, clicks and impressions summed', rRoll.result.suggestions.length === 2 && rRoll.result.suggestions.filter(function(r){ return r.itemId === '2001'; }).length === 1 && g2001.title === 'Router' && g2001.ad_fees === 4.75 && g2001.attributed_sales === 95 && g2001.clicks === 8 && g2001.impressions === 190);
  test('the CPS amounts are added once and a CPC-only listing still appears', g2001.ad_fees === 1.75 + 3 && g2001.attributed_sales === 35 + 60 && rowOf(rRoll.result, '1003').ad_fees === 1.25 && rowOf(rRoll.result, '1003').clicks === 4);
  var rollRows = ops.mergeReportRows([ops.parseReportTsv(CPC_AG)]);
  test('rolling up twice gives the same numbers (the saved rows are already one per listing)', JSON.stringify(ops.mergeReportRows([rollRows])) === JSON.stringify(rollRows) && rollRows.length === 2);
  // A CPC half saved before the rollup (one row per listing x campaign) while CPS was still pending: not counted twice when CPS lands.
  var preRows = ops.parseReportTsv(CPC_AG).map(function(r){ return Object.assign({}, r); });
  var preSaved = { pending: true, taskId: 'CPS-8', at: dimFresh, tasks: { CPS: { taskId: 'CPS-8', status: 'pending', created: dimFresh }, CPC: { taskId: 'CPC-8', status: 'done', created: dimFresh, rows: preRows } } };
  var fPre = ebayPromoFake({ now: now, reports: { CPS: CPS_ONE } });
  var rPre = pullSync(fPre, preSaved);
  test('a CPC half saved before the rollup is summed once with CPS and not asked for again', fPre.posts.length === 0 && rPre.result.pending === false && rPre.result.suggestions.length === 2 && rowOf(rPre.result, '2001').ad_fees === 4.75 && rowOf(rPre.result, '2001').attributed_sales === 95 && rowOf(rPre.result, '2001').clicks === 8);
  var rPre2 = pullSync(ebayPromoFake({ now: now, reports: { CPS: CPS_ONE } }), preSaved, { create: false });
  test('the same saved file read again on a page poll gives the same numbers', rowOf(rPre2.result, '2001').ad_fees === 4.75 && rowOf(rPre2.result, '1003').ad_fees === 1.25);
  // The CPC half refused with 35119 before this change is asked for again on Refresh, with the new dimensions.
  var refusedSaved = { pending: true, taskId: 'CPS-3', at: dimFresh, tasks: { CPS: { taskId: 'CPS-3', status: 'pending', created: dimFresh }, CPC: { status: 'refused', created: dimFresh, note: 'eBay refused the CPC report (HTTP 400, error 35119): The minimum set of dimensionKey is not provided.' } }, suggestions: [] };
  var fRef = ebayPromoFake({ now: now });
  var rRef = pullSync(fRef, refusedSaved);
  test('a CPC half refused with 35119 before this change is asked for again on Refresh and now works', fRef.posts.length === 1 && fRef.posts[0].fundingModels[0] === 'COST_PER_CLICK' && fRef.posts[0].dimensions.length === 3 && rRef.result.tasks.CPC.status === 'done' && rRef.result.tasks.CPS.status === 'done' && rRef.result.note === '');

  // one half still pending, then a later poll finishes it
  var cpcState = 'PENDING';
  var f2 = ebayPromoFake({ now: now, status: { CPC: function(){ return cpcState; } } });
  var r2 = pullSync(f2, null);
  var page2 = ops.promotedPageHtml(r2.result, 'staff', '');
  test('one report still PENDING: the answer is pending and the page says eBay is still preparing it', r2.result.pending === true && r2.result.suggestions.length === 0 && r2.result.tasks.CPS.status === 'done' && r2.result.tasks.CPS.rows.length === 2 && r2.result.tasks.CPC.status === 'pending' && page2.indexOf('eBay is still preparing the report') > 0);
  var savedPending = JSON.parse(JSON.stringify({ pending: true, taskId: r2.result.taskId, at: new Date(now).toISOString(), tasks: r2.result.tasks, suggestions: [] }));
  test('the saved state keeps the finished half so the next poll does not ask for it again', savedPending.tasks.CPS.rows.length === 2 && savedPending.taskId === 'CPC-2' && ops.promotedHasPending(savedPending) === true);
  var f2b = ebayPromoFake({ now: now, status: { CPC: function(){ return 'PENDING'; } } });
  var r2b = pullSync(f2b, savedPending, { create: false });
  test('a poll while it is still pending checks only the pending task and creates nothing', r2b.result.pending === true && f2b.seen.join('|') === 'GET /sell/marketing/v1/ad_report_task/CPC-2');
  cpcState = 'SUCCESS';
  var f2c = ebayPromoFake({ now: now + 60000, status: { CPC: function(){ return cpcState; } } });
  var r2c = pullSync(f2c, savedPending, { create: false });
  test('a later poll finishes it and merges both halves', r2c.result.pending === false && r2c.result.suggestions.length === 3 && rowOf(r2c.result, '1001').ad_fees === 3.5 && f2c.posts.length === 0 && f2c.seen.join('|').indexOf('POST') < 0);

  // CPC refused: 403 / 35089
  var refuse35089 = { CPC: { status: 403, errorId: 35089, message: 'You are currently not authorized to access the Promoted Listings Advanced program. Please contact support' } };
  var f3 = ebayPromoFake({ now: now, refuse: refuse35089 });
  var logs3 = captureLogs(function(){ f3.out = pullSync(f3, null); });
  var r3 = f3.out;
  var page3 = ops.promotedPageHtml(Object.assign({ reportAt: new Date(now).toISOString() }, r3.result), 'staff', '');
  test('CPC refused with 403 / 35089: the CPS rows still show with a note about the missing CPC half', !r3.err && r3.result.started === true && r3.result.pending === false && r3.result.suggestions.length === 2 && !rowOf(r3.result, '1003') && r3.result.note.indexOf('Cost Per Click (CPC) half is missing') >= 0 && r3.result.note.indexOf('35089') >= 0 && r3.result.note.indexOf('not authorized') >= 0 && page3.indexOf('Cost Per Click (CPC) half is missing') > 0 && page3.indexOf('Monitor') > 0 && !r3.result.reconnect);
  test('a refused create is logged with the HTTP status, error id and eBay message', logs3.some(function(l){ return l === '[PROMOTED] create CPC HTTP 403 error 35089 You are currently not authorized to access the Promoted Listings Advanced program. Please contact support'; }) && logs3.every(function(l){ return !/bearer|token=|authorization/i.test(l); }));
  var f3b = ebayPromoFake({ now: now, refuse: { CPS: { status: 403, errorId: 35089, message: 'No access' } } });
  var r3b = pullSync(f3b, null);
  test('CPS refused: the CPC rows still show with a note about the missing CPS half', r3b.result.suggestions.length === 2 && !!rowOf(r3b.result, '1003') && r3b.result.note.indexOf('Cost Per Sale (CPS) half is missing') >= 0);

  // both refused
  var f4 = ebayPromoFake({ now: now, refuse: { CPS: { status: 400, errorId: 35124, message: 'Multiple funding models are not supported.' }, CPC: { status: 400, errorId: 35121, message: 'The fundingModel is invalid.' } } });
  var logs4 = captureLogs(function(){ f4.out = pullSync(f4, null); });
  var r4 = f4.out;
  test('both refused: nothing started, the plain message carries eBay\'s reason, status and error id', !r4.err && r4.result.started === false && r4.result.pending === false && r4.result.suggestions.length === 0 && r4.result.note.indexOf('Multiple funding models are not supported.') >= 0 && r4.result.note.indexOf('HTTP 400, error 35124') >= 0 && r4.result.note.indexOf('error 35121') >= 0 && r4.result.note !== 'eBay did not start a report.');
  test('both refused: each refusal is logged', logs4.some(function(l){ return l.indexOf('[PROMOTED] create CPS HTTP 400 error 35124 Multiple funding models') === 0; }) && logs4.some(function(l){ return l.indexOf('[PROMOTED] create CPC HTTP 400 error 35121 ') === 0; }));
  var page4 = ops.promotedPageHtml({ note: r4.result.note, suggestions: [] }, 'staff', '');
  test('the page shows the refusal in plain words', page4.indexOf('eBay refused the CPS report (HTTP 400, error 35124)') > 0);

  // missing sell.marketing permission still asks for a reconnect, and the second create is never sent
  var f5 = { seen: [], rest: function(spec, cb){ f5.seen.push(spec.method); cb(null, 403, { errors: [{ errorId: 1100, message: 'Insufficient permissions to fulfill the request.' }] }, {}); } };
  var r5 = pullSync(f5, null);
  test('a missing sell.marketing permission still means reconnect (one request only)', r5.result.reconnect === true && f5.seen.length === 1);

  // stale tasks
  var oldIso = new Date(now - 3 * 3600000).toISOString();
  var freshIso = new Date(now - 30 * 60000).toISOString();
  var staleSaved = { pending: true, taskId: 'CPS-OLD', at: oldIso, tasks: { CPS: { taskId: 'CPS-OLD', status: 'pending', created: oldIso }, CPC: { taskId: 'CPC-NEW', status: 'pending', created: freshIso } } };
  var f6 = ebayPromoFake({ now: now, status: { CPS: 'PENDING', CPC: 'PENDING' } });
  var r6 = pullSync(f6, staleSaved);
  test('only the half older than two hours is replaced; the fresh half is kept', f6.posts.length === 1 && f6.posts[0].fundingModels[0] === 'COST_PER_SALE' && r6.result.tasks.CPC.taskId === 'CPC-NEW' && r6.result.tasks.CPS.taskId !== 'CPS-OLD' && r6.result.pending === true);
  var f6b = ebayPromoFake({ now: now, status: { CPS: 'PENDING', CPC: 'PENDING' } });
  var r6b = pullSync(f6b, staleSaved, { create: false });
  test('the page poll never replaces a stale task but says so', f6b.posts.length === 0 && r6b.result.pending === true && r6b.result.note.indexOf('2 hours') > 0);
  var failSaved = { pending: true, taskId: 'CPC-9', at: freshIso, tasks: { CPS: { taskId: 'CPS-9', status: 'done', created: freshIso, rows: ops.parseReportTsv(CPS_TSV).slice() }, CPC: { taskId: 'CPC-9', status: 'pending', created: freshIso } } };
  var f7 = ebayPromoFake({ now: now, status: { CPC: 'FAILED' } });
  var r7 = pullSync(f7, failSaved);
  test('a FAILED half is asked for again on its own; the finished half is not asked for again', f7.posts.length === 1 && f7.posts[0].fundingModels[0] === 'COST_PER_CLICK' && f7.seen.filter(function(x){ return x.indexOf('/ad_report/CPS') >= 0 || x.indexOf('ad_report_task/CPS') >= 0; }).length === 0 && r7.result.tasks.CPC.taskId === 'CPC-1');
  var f7b = ebayPromoFake({ now: now, status: { CPC: 'EXPIRED' } });
  var r7b = pullSync(f7b, failSaved, { create: false });
  test('an EXPIRED half on a page poll shows the other half with a note', r7b.result.pending === false && r7b.result.suggestions.length === 2 && r7b.result.note.indexOf('half is missing') >= 0 && r7b.result.note.indexOf('could not finish') >= 0 && f7b.posts.length === 0);
  var f7c = ebayPromoFake({ now: now, status: { CPS: 'FAILED', CPC: 'FAILED' }, refuse: {} });
  var f7cSaved = { pending: true, taskId: 'CPS-5', at: freshIso, tasks: { CPS: { taskId: 'CPS-5', status: 'pending', created: freshIso }, CPC: { taskId: 'CPC-5', status: 'pending', created: freshIso } } };
  var r7c = pullSync(f7c, f7cSaved, { create: false });
  test('both halves FAILED on a page poll: failed, with a plain note, no rows', r7c.result.failed === true && r7c.result.suggestions.length === 0 && r7c.result.note.indexOf('Tap Refresh') > 0);
  var f7d = ebayPromoFake({ now: now, taskHttp: { CPS: 404 } , status: { CPC: 'PENDING' } });
  var r7d = pullSync(f7d, f7cSaved, { create: false });
  test('a report request eBay no longer knows (404) is a failed half, not a pending one', r7d.result.pending === true && r7d.result.note.indexOf('HTTP 404') > 0);

  // old saved file with one task id
  var legacy = { at: freshIso, pending: true, taskId: 'OLD', suggestions: [{ itemId: '5', title: 'Old row', ad_fees: 1, attributed_sales: 2, text: 'Check the rate in Seller Hub.', apply: false }] };
  var legacyDone = { at: freshIso, reportAt: freshIso, pending: false, taskId: '', suggestions: legacy.suggestions };
  var f8 = ebayPromoFake({ now: now, status: { OLD: 'PENDING' } });
  var r8 = pullSync(f8, legacy);
  test('an old saved file with a single taskId is polled and, when fresh, kept (no new tasks)', !r8.err && r8.result.pending === true && f8.posts.length === 0 && f8.seen.join('|') === 'GET /sell/marketing/v1/ad_report_task/OLD' && ops.promotedHasPending(legacy) === true);
  var f8b = ebayPromoFake({ now: now, status: { OLD: 'PENDING' } });
  var r8b = pullSync(f8b, Object.assign({}, legacy, { at: oldIso }));
  test('an old single task older than two hours is replaced by the two new ones', f8b.posts.length === 2 && r8b.result.tasks.ALL === undefined && !!r8b.result.tasks.CPS && !!r8b.result.tasks.CPC);
  var f8c = ebayPromoFake({ now: now });
  var r8c = pullSync(f8c, legacy);
  test('an old single task that finished is read like any other report', r8c.result.pending === false && f8c.posts.length === 0 && r8c.result.suggestions.length > 0);
  var legacyPage = ops.promotedPageHtml(legacyDone, 'staff', '');
  test('old saved files without tasks still load into the page', legacyPage.indexOf('Old row') > 0 && legacyPage.indexOf('Report from') > 0 && ops.promotedHasPending(legacyDone) === false && ops.promotedHasPending({}) === false && ops.promotedHasPending(null) === false);

  // networking
  var r9 = pullSync({ rest: function(spec, done){ done(new Error('socket down')); } }, null);
  test('no connection at all is still an error', !!r9.err && r9.err.message === 'socket down');
  var nothingYet = pullSync(ebayPromoFake({ now: now }), { pending: false, suggestions: [{ itemId: '1' }], note: 'x' }, { create: false });
  test('a page poll with nothing pending asks eBay nothing', nothingYet.result.suggestions.length === 1 && nothingYet.result.started === false);
  var noId = pullSync({ rest: function(spec, cb){ cb(null, 202, {}, {}); } }, null);
  test('a 202 with no task id is still "eBay did not start a report."', noId.result.started === false && noId.result.note === 'eBay did not start a report.');
  var dlFail = ebayPromoFake({ now: now });
  var origRest = dlFail.rest;
  dlFail.rest = function(spec, cb){ if(/\/ad_report\/CPC/.test(spec.path)){ cb(null, 500, { errors: [{ errorId: 1, message: 'boom' }] }, {}); return; } origRest(spec, cb); };
  var dlOut = pullSync(dlFail, null);
  test('a report file that cannot be downloaded yet stays pending instead of losing the task', dlOut.result.pending === true && dlOut.result.tasks.CPC.status === 'pending' && dlOut.result.tasks.CPS.status === 'done');
  var emptyFile = pullSync(ebayPromoFake({ now: now, reports: { CPC: '' } }), null);
  test('an empty report file is a failed half with a note, and the other half still shows', emptyFile.result.suggestions.length === 2 && emptyFile.result.note.indexOf('empty CPC report file') > 0);
  var headerOnly = pullSync(ebayPromoFake({ now: now, reports: { CPC: 'listing_id\tcpc_clicks\n' } }), null);
  test('a report with only a header row is a finished report with no rows', headerOnly.result.suggestions.length === 2 && headerOnly.result.note === '');
  var blankNums = pullSync(ebayPromoFake({ now: now, reports: { CPS: 'listing_id\tlisting_title\tad_fees\tsale_amount\n1\tA\t0\t0\n', CPC: 'listing_id\tlisting_title\tcpc_ad_fees_listingsite_currency\n1\tA\t0\n' } }), null);
  test('all-zero numbers still say they did not come through from eBay', blankNums.result.numbersMissing === true && blankNums.result.note === 'The numbers did not come through from eBay');
  // the page keeps its three lines
  var pageKeep = ops.promotedPageHtml(Object.assign({ reportAt: '2026-12-03T23:34:55.000Z' }, r1.result, { dateFrom: '2026-11-26T23:34:55.000Z', dateTo: '2026-12-03T23:34:55.000Z' }), 'staff', '');
  test('the page still shows Report from, the 7-day window and the merged rows', pageKeep.indexOf('Report from Dec 3, 2026, 3:34 PM PT') > 0 && pageKeep.indexOf('Nov 26, 2026 through Dec 3, 2026 (7 days).') > 0 && pageKeep.indexOf('Ad fees $3.50') > 0);
  var pageScripts = (pageKeep.match(/<script>([\s\S]*?)<\/script>/g) || []).map(function(x){ return x.replace(/<\/?script>/g, ''); });
  var parseOk = pageScripts.length > 0;
  pageScripts.forEach(function(src){ try { new Function(src); } catch(e){ parseOk = false; } });
  test('the promoted page inline script parses', parseOk);
})();

section('REESE ENTERED SIZE AND WEIGHT');
(function(){
  function ex(n){
    var st = content.indexOf('function ' + n + '(');
    if(st < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = st; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(st, e);
  }
  try {
    var box = {};
    var code = ex('titleClaimsWeight') + '\n' + ex('stripTitleFromMeasureText') + '\n' + ex('parseEnteredMeasure') + '\n' + ex('formatMeasureNumber') + '\n' + ex('formatEnteredWeight') + '\n'
      + ex('ensureEnteredMeasure') + '\n' + ex('boxUsedLabel') + '\n' + ex('boxPathLabel') + '\n' + ex('formatEnteredLine') + '\n'
      + 'box.parse = parseEnteredMeasure; box.fill = ensureEnteredMeasure; box.line = formatEnteredLine;';
    eval(code);
    var spoken = box.parse('4 lbs 10x10x7. Pair of Bose companion 2 series III speakers');
    test('parser reads 10x10x7 and 4 lbs from the Bose note', spoken.length === 10 && spoken.width === 10 && spoken.height === 7 && spoken.weight_lbs === 4 && spoken.weight_oz === null);
    test('parser reads pounds and ounces', (function(){ var w = box.parse('4 pounds 8 ounces'); return w.weight_lbs === 4 && w.weight_oz === 8 && w.length === null; })());
    test('parser reads by-and-inches sizes', (function(){ var a = box.parse('dimensions 8 by 5 by 2'); var b = box.parse('roughly 10 inches by 6 by 4'); return a.length === 8 && a.width === 5 && a.height === 2 && b.length === 10 && b.width === 6 && b.height === 4; })());
    var old = { sku: 3142, listing: { selected_box: '20x16x11 (from 20x16x15)' }, meta: { voice_transcript: '4 lbs 10x10x7. Pair of Bose companion 2 series III speakers.' }, shipping_tier: { rawLbs: 3, rawOz: 14.6 } };
    box.fill(old);
    test('an old item is filled from the saved transcript without a migration', old.entered_length === 10 && old.entered_width === 10 && old.entered_height === 7 && old.entered_weight_lbs === 4 && old.scale_lbs === 3 && old.scale_oz === 14.6);
    test('the card line matches the Bose example', box.line(old) === 'Reese entered: 10x10x7 in, 4 lbs | Scale: 3 lbs 14.6 oz | Box used: 20x16x11 (from 20x16x15)');
    var blank = { listing: {}, meta: { voice_transcript: 'Pair of speakers, no size given.' } };
    test('unparsed size and weight say not entered', box.line(blank) === 'Reese entered: not entered | Scale: not entered | Box used: not entered');
    test('a stored measure is not overwritten by a later read', (function(){ var kept = { entered_length: 12, entered_width: 8, entered_height: 4, entered_weight_lbs: 2, meta: { voice_transcript: '9 lbs 1x1x1' }, listing: {} }; box.fill(kept); return kept.entered_length === 12 && kept.entered_weight_lbs === 2; })());
    var bench = { listing: { title: '150lb Rollerball Bench Scale' }, meta: { notes: '150lb Rollerball Bench Scale grade B' }, shipping_tier: { rawLbs: 150, rawOz: 0 } };
    box.fill(bench);
    test('a capacity written in the title is not the scale weight', bench.scale_lbs == null && bench.entered_weight_lbs == null);
  } catch(e){
    test('entered measure functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();
test('listing card shows Reese entered and the eBay condition', has('Reese entered:') && has('eBay condition:') && has('function saveConditionChoice(') && has('condition_override') && has('Change condition'));
test('the condition list is cached category data, not a new eBay call', exFn('conditionSubmitHtml').indexOf('getCategoryFeatures') < 0 && exFn('conditionOptionIds').indexOf('getCategoryFeatures') < 0 && exFn('cachedConditionIds').indexOf('ebay_valid_conditions') > 0 && exFn('getCategoryFeatures').indexOf('rememberCategoryConditions') > 0);
test('box selection is unchanged', has('boxPick = selectBestBox(rawTotalOz, v);') && has('function selectBestBox(rawWeightOz, itemDims){'));
test('Actual package save is unchanged', has('Actual Package Weight &amp; Dimensions') && has('function savePackage(sku)') && has('Save Actual'));
test('List and Schedule keep the condition override and stop when the daily limit is used up', (function(){
  var fn = exFn('createEbayListing');
  var sendAt = content.indexOf("req.url==='/api/send-to-ebay'");
  var route = content.slice(sendAt, sendAt + 2800);
  return fn.indexOf('resolvePublishCondition') > 0
    && fn.indexOf('ensureRoom({ aggregate: 4, add: 1 }') > 0
    && fn.indexOf('if(e){ callback(e); return; }') > 0
    && route.indexOf('tradingUsage.isUsageLimit(lErr)') > 0
    && route.indexOf('payload.usageLimit = true') > 0
    && has('condition_override')
    && has('d.usageLimit||d.stopped');
})());


section('OWN SOLD MATCHING (round 8)');
(function(){
  var pricing = require('./xrt-pricing');
  var engine = require('./xrt-price-engine');
  var now = Date.now();
  var sale = function(i, title, price){ return { key: 'k' + i, title: title, unit_price: price, qty: 1, lot: (String(title).match(/lot of (\d+)/i) || [0, 1])[1] * 1, sold_at: new Date(now - (3 + i) * 86400000).toISOString(), condition_id: null }; };
  var cache = engine.emptyCache(); cache.sales.a = sale(1, 'Lot of 5 Dell WD19S USB-C Docking Station', 300);
  var scaled = engine.findOwnSolds(cache, engine.buildQuery({ title: 'Lot of 2 Dell WD19S Docking Stations', model: 'WD19S', conditionId: 3000, lotSize: 2 }));
  test('a Lot of 2 is scaled per unit from a Lot of 5 at $300 ($60 each, minus 10%)', scaled.level === 'scaled' && scaled.median === 108 && /Scaled per unit: 1 sale of Lot of 5 \(\$60\.00 each\) x 2/.test(scaled.note));
  test('an AC adapter listing with power cords is not an accessory; a cooling fan for a dock still is', pricing.isAccessoryTitle('Lot of 25 Dell 90W AC Adapters LA90PM130 w/ Power Cords', ['la90pm130'], { powerSupply: true }) === false && pricing.isAccessoryTitle('Cooling Fan for Dell WD19S', ['wd19s'], { powerSupply: false }) === true && pricing.isAccessoryTitle('Cooling Fan for Dell LA90PM130', ['la90pm130'], { powerSupply: true }) === true);
  test('NOS / sealed titles with no condition are New; unsealed and not sealed are not', pricing.compFamily({ title: 'Dell 90W NOS' }) === 'new' && pricing.compFamily({ title: 'Dell 90W Factory Sealed' }) === 'new' && pricing.compFamily({ title: 'Dell 90W not sealed' }) === 'unknown' && pricing.compFamily({ title: 'Dell 90W unsealed' }) === 'unknown');
  var q = engine.buildQuery({ title: 'Dell LA90PM130 90W 19.5V 4.62A AC Adapter', brand: 'Dell', model: 'LA90PM130', conditionId: 1000 });
  var c2 = engine.emptyCache(); c2.sales.a = sale(1, 'Dell 01XMKR 90W 19.5V 4.62A NOS', 28); c2.sales.b = sale(2, 'Dell 90W 19.5V 3.34A NOS', 40); c2.sales.c = sale(3, 'Dell 90W NOS charger', 41);
  var spec = engine.findOwnSolds(c2, q);
  test('an adapter matches by brand + watts + volts + amps (all three), never by watts alone', spec.count === 1 && spec.by_spec === 1 && spec.median === 28);
  test('no sales at all is still no data', engine.findOwnSolds(engine.emptyCache(), q).count === 0);
  var bc = engine.emptyCache(); bc.sales.a = sale(1, 'Dell WD19S Docking Station', 100); bc.sales.b = sale(2, 'Dell WD19S Docking Station', 60); bc.sales.b.condition_id = 3000;
  var asNew = engine.findOwnSolds(bc, engine.buildQuery({ title: 'Dell WD19S Docking Station', model: 'WD19S', conditionId: 1500 }));
  test('a blank-condition own sale counts for New / New Open Box; explicit Used does not', asNew.count === 1 && asNew.median === 100 && asNew.blank_as_new === 1);
  var pq = engine.buildQuery({ title: 'Dell LA90PM130 90W AC Adapter', model: 'LA90PM130' });
  test('an adapter cord or cable sold on its own is an accessory; with a cord is not', pricing.isAccessoryTitle('Dell 90W AC Adapter Power Cable LA90PM130', pq.tokens, { powerSupply: true }) === true && pricing.isAccessoryTitle('Dell LA90PM130 AC Adapter DC Power Jack Cable', pq.tokens, { powerSupply: true }) === true && pricing.isAccessoryTitle('Dell 90W AC Adapter LA90PM130 with Power Cord', pq.tokens, { powerSupply: true }) === false);
  test('a laptop that includes an adapter is not an adapter', pricing.isPowerSupplyItem('Dell Latitude 5520 Laptop 90W AC Adapter included') === false && pricing.isPowerSupplyItem('Dell 90W AC Adapter') === true);
  test('multi-unit titles the cache saved as lot 1 are lots; spec counts are not', pricing.compLot({ title: 'Lot 4 Dell Docking Stations WD19S', ownHistory: true, lot: 1 }) === 4 && pricing.compLot({ title: '10x Dell 90W AC Adapters', ownHistory: true, lot: 1 }) === 10 && pricing.compLot({ title: 'Dell Dock 2x USB-C 3x DisplayPort', ownHistory: true, lot: 1 }) === 1 && pricing.compLot({ title: '4x DDR4 8GB RAM', ownHistory: true, lot: 1 }) === 1);
  test('a mixed-model lot is not N of one model', pricing.isMixedLot('Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S') === true && pricing.isMixedLot('Lot of 4 Dell WD19S') === false);
  test('a laptop with "AC Adapter Included" is not an adapter, with or without a device word', pricing.isPowerSupplyItem('Dell Latitude 5520 AC Adapter included') === false && pricing.isPowerSupplyItem('Lenovo T480 Charger Included') === false && pricing.isPowerSupplyItem('Dell 90W AC Adapter Power Cord Included') === true);
  test('adapter output spec is read from the description Output line, not the input line', JSON.stringify(engine.parseOutputSpec('<li>Input: 100-240V 1.5A</li><li>Output: 19.5V == 4.62A</li>')) === JSON.stringify({ watts: 0, volts: 19.5, amps: 4.62 }));
})();

section('EBAY DAILY LIMIT');
(function(){
  var usage = require('./xrt-trading-usage');
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  usage.resetForTests();
  var noon = usage.nextPacificMidnight('2026-12-03T20:00:00.000Z');
  var almost = usage.nextPacificMidnight('2026-12-04T07:59:59.000Z');
  var exactly = usage.nextPacificMidnight('2026-12-04T08:00:00.000Z');
  var summer = usage.nextPacificMidnight('2026-07-03T18:00:00.000Z');
  test('reset time is the next Pacific midnight', noon.toISOString() === '2026-12-04T08:00:00.000Z' && almost.toISOString() === '2026-12-04T08:00:00.000Z' && exactly.toISOString() === '2026-12-05T08:00:00.000Z' && summer.toISOString() === '2026-07-04T07:00:00.000Z' && usage.pacificDay(noon) === '2026-12-04');
  var limit518 = usage.limitFromXml('<GetItemResponse><Ack>Failure</Ack><Errors><ShortMessage>Call usage limit has been reached.</ShortMessage><ErrorCode>518</ErrorCode></Errors></GetItemResponse>', '2026-12-03T20:00:00.000Z');
  var limitMsg = usage.limitFromXml('<Errors><ErrorCode>10007</ErrorCode><ShortMessage>Call usage limit has been reached.</ShortMessage></Errors>', '2026-12-03T20:00:00.000Z');
  // Changed on purpose (round 7): 21919300 used to count as a usage limit. eBay's 21919xxx codes are listing validation errors
  // (21919303 = a required item specific is missing), so they never halt the app. 518 and an explicit usage-limit message still do.
  var itemSpec = '<AddFixedPriceItemResponse><Ack>Failure</Ack><Errors><ShortMessage>The item specific MPN is missing.</ShortMessage><LongMessage>The item specific MPN is missing. Add MPN to this listing, enter a valid value, and then try again.</LongMessage><ErrorCode>21919303</ErrorCode><SeverityCode>Error</SeverityCode></Errors></AddFixedPriceItemResponse>';
  test('518 and an explicit usage-limit message become a usage limit error with the reset time', usage.isUsageLimit(limit518) && limit518.name === 'UsageLimitError' && limit518.code === '518' && limit518.resetAt === '2026-12-04T08:00:00.000Z' && limit518.message === "eBay's daily limit is used up. Try again after 12:00 AM Pacific." && usage.isUsageLimit(limitMsg) && !usage.limitFromXml('<Ack>Success</Ack>'));
  test('21919303 (missing item specific) and other 21919xxx validation codes never become a usage limit', usage.limitFromXml(itemSpec, '2026-12-03T20:00:00.000Z') === null && usage.limitFromXml('<Errors><ErrorCode>21919300</ErrorCode><ShortMessage>Usage limit</ShortMessage></Errors>') === null && usage.limitFromXml('<Errors><ErrorCode>21919301</ErrorCode></Errors>') === null && usage.limitFromXml('<Errors><ErrorCode>21916587</ErrorCode><LongMessage>Limit exceeded: usage limit</LongMessage></Errors>') === null);
  usage.resetForTests();
  var at = Date.parse('2026-12-03T20:00:00.000Z');
  usage.trip(usage.asLimit(new Error('eBay rejected the listing'), itemSpec, at));
  test('an item-specific error (21919303) does not trip the halt lock', usage.currentHalt(at) === null);
  usage.trip(usage.asLimit(new Error('limit'), '<Errors><ErrorCode>518</ErrorCode></Errors>', at));
  test('a 518 still trips the halt lock until the next Pacific midnight', !!usage.currentHalt(at) && usage.currentHalt(Date.parse('2026-12-04T08:00:01.000Z')) === null);
  usage.resetForTests();
  var logs = [];
  var realLog = console.log;
  console.log = function(){ logs.push(Array.prototype.slice.call(arguments).join(' ')); };
  try {
    usage.noteCall('GetItem', '2026-12-04T07:00:00.000Z');
    usage.noteCall('ReviseItem', '2026-12-04T07:30:00.000Z');
    var beforeRoll = usage.countForDay('2026-12-04T07:30:00.000Z');
    usage.noteCall('AddItem', '2026-12-04T08:30:00.000Z');
    var afterRoll = usage.countForDay('2026-12-04T08:30:00.000Z');
    test('the daily count is Pacific and each call is logged', beforeRoll === 2 && afterRoll === 1 && usage.pacificDay('2026-12-04T07:30:00.000Z') === '2026-12-03' && usage.pacificDay('2026-12-04T08:30:00.000Z') === '2026-12-04' && logs.some(function(line){ return line.indexOf('[TRADING] GetItem') === 0; }) && logs.some(function(line){ return line.indexOf('[TRADING] ReviseItem') === 0; }) && logs.some(function(line){ return line.indexOf('[TRADING] AddItem') === 0; }));
  } finally {
    console.log = realLog;
    usage.resetForTests();
  }
  var fetches = 0;
  var rulesXml = '<GetApiAccessRulesResponse><Ack>Success</Ack>'
    + '<ApiAccessRule><CallName>ApplicationAggregate</CallName><DailyHardLimit>5000</DailyHardLimit><DailyUsage>4900</DailyUsage></ApiAccessRule>'
    + '<ApiAccessRule><CallName>ReviseItem</CallName><DailyHardLimit>3000</DailyHardLimit><DailyUsage>2998</DailyUsage></ApiAccessRule>'
    + '<ApiAccessRule><CallName>AddItem</CallName><DailyHardLimit>1000</DailyHardLimit><DailyUsage>10</DailyUsage></ApiAccessRule>'
    + '</GetApiAccessRulesResponse>';
  var now = Date.parse('2026-12-03T20:00:00.000Z');
  usage.readRules(function(done){ fetches++; done(null, rulesXml); }, now, function(err, rules){
    test('rules are cached for about five minutes', !err && rules.calls.ApplicationAggregate.remaining === 100 && fetches === 1);
    usage.readRules(function(done){ fetches++; done(null, rulesXml); }, now + 60 * 1000, function(err2, again){
      test('a fresh rules read is not repeated inside five minutes', !err2 && again.calls.ReviseItem.remaining === 2 && fetches === 1);
      usage.readRules(function(done){ fetches++; done(new Error('rules down')); }, now + 6 * 60 * 1000, function(err3, kept){
        test('a failed rules read does not block the job', !!err3 && usage.allowJob(null, { aggregate: 50 }).ok === true && usage.allowJob(null, { aggregate: 50 }).skipped === true && usage.allowJob(rules, { aggregate: 40, add: 5 }).ok === true && usage.allowJob(rules, { aggregate: 200 }).ok === false && usage.allowJob(rules, { revise: 3 }).error === 'Not enough eBay calls left for this. Try again after 12:00 AM Pacific.');
      });
    });
  });
  var state = null;
  var first = ops.claimPhotoScan(state, 'job-1');
  state = first.job;
  var second = ops.claimPhotoScan(state, 'job-2');
  state.status = 'done';
  var third = ops.claimPhotoScan(state, 'job-3');
  test('only one photo scan runs at a time', first.started === true && second.started === false && second.job.id === 'job-1' && third.started === true && third.job.id === 'job-3');
  var scopeNow = Date.parse('2026-12-03T20:00:00.000Z');
  var scoped = ops.selectPhotoScope([
    { sku: '3101', itemId: '1', startTime: '2026-11-25T00:00:00.000Z' },
    { sku: '3102', itemId: '2', startTime: '2026-01-01T00:00:00.000Z' },
    { sku: '3125-C2', itemId: '3', startTime: '2020-01-01T00:00:00.000Z' }
  ], { days: 14, skus: ['3125-C2'] }, scopeNow).map(function(item){ return item.sku; }).sort().join(',');
  var allScoped = ops.selectPhotoScope([
    { sku: '3102', itemId: '2', startTime: '2026-01-01T00:00:00.000Z' }
  ], { all: true, days: 14 }, scopeNow);
  test('the default photo check is 14 days plus named SKUs', scoped === '3101,3125-C2' && allScoped.length === 1 && allScoped[0].sku === '3102');
  var seen = [];
  var limitClient = { trading: function(name, xml, cb){
    seen.push(name + ':' + ((String(xml).match(/<ItemID>([^<]*)<\/ItemID>/) || [])[1] || ''));
    if(name === 'GetMyeBaySelling'){
      cb(null, 200, '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>'
        + '<Item><ItemID>11</ItemID><SKU>3092</SKU><Title>Empty</Title><StartTime>2026-12-01T00:00:00.000Z</StartTime></Item>'
        + '<Item><ItemID>99</ItemID><SKU>3125-C2</SKU><Title>Missed</Title><StartTime>2026-12-01T00:00:00.000Z</StartTime></Item>'
        + '<Item><ItemID>22</ItemID><SKU>3093</SKU><Title>Later</Title><StartTime>2026-12-01T00:00:00.000Z</StartTime></Item>'
        + '</ActiveList></GetMyeBaySellingResponse>');
      return;
    }
    if(String(xml).indexOf('>11<') >= 0){
      cb(usage.UsageLimitError('518', '2026-12-04T08:00:00.000Z'), 200, '<Errors><ErrorCode>518</ErrorCode><ShortMessage>Call usage limit has been reached.</ShortMessage></Errors>');
      return;
    }
    cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>x</ItemID><PictureDetails><PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL></PictureDetails></Item></GetItemResponse>');
  }};
  ops.pullPhotoCheck(limitClient, function(err, result){
    var getItems = seen.filter(function(line){ return line.indexOf('GetItem:') === 0; });
    var repairable = (result.flagged || []).filter(function(row){ return row.reason !== 'could not check' && !row.couldNotCheck; });
    test('a 518 stops the photo check and the next SKU is not read', !err && result.usageLimit === true && getItems.length === 1 && getItems[0] === 'GetItem:11' && repairable.length === 0 && result.unchecked.length === 3 && result.unchecked[0].sku === '3092' && result.unchecked[1].notTried === true && result.unchecked[2].sku === '3093');
  }, { all: true });
  var readSeen = [];
  var readClient = { trading: function(name, xml, cb){
    readSeen.push(name + ':' + ((String(xml).match(/<ItemID>([^<]*)<\/ItemID>/) || [])[1] || ''));
    if(name === 'GetMyeBaySelling'){
      cb(null, 200, '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>'
        + '<Item><ItemID>11</ItemID><SKU>3092</SKU><Title>Known</Title><PictureDetails><PictureURL>https://i.ebayimg.com/images/g/abc/s-l1600.jpg</PictureURL></PictureDetails></Item>'
        + '<Item><ItemID>12</ItemID><SKU>3093</SKU><Title>Broken</Title></Item>'
        + '<Item><ItemID>13</ItemID><SKU>3125-C2</SKU><Title>Empty body</Title></Item>'
        + '</ActiveList></GetMyeBaySellingResponse>');
      return;
    }
    if(String(xml).indexOf('>12<') >= 0){ cb(new Error('GetItem failed')); return; }
    if(String(xml).indexOf('>13<') >= 0){ cb(null, 200, ''); return; }
    cb(null, 200, '<GetItemResponse><Ack>Failure</Ack><Errors><ShortMessage>No</ShortMessage></Errors></GetItemResponse>');
  }};
  ops.pullPhotoCheck(readClient, function(err, result){
    var described = ops.describePhotoFlags((result.flagged || []).concat(result.unchecked || []), function(){ return { photosOnDisk: 4, itemId: '1' }; });
    test('a picture already on the selling response skips GetItem', !err && readSeen.indexOf('GetItem:11') < 0 && readSeen.indexOf('GetItem:12') >= 0);
    test('could not check is left out of the repair count', ops.photoRepairCount(described) === 0 && described.every(function(row){ return row.wouldRevisePictures === false && row.couldNotCheck === true; }) && result.unchecked.some(function(row){ return row.sku === '3125-C2' && row.reason === 'could not check'; }) && !(result.flagged || []).some(function(row){ return row.sku === '3125-C2'; }));
  }, { all: true });
  var tried = [];
  ops.runPhotoRepairBatch([
    { sku: '3092', itemId: '11', wouldRevisePictures: true },
    { sku: '3125-C2', itemId: '22', wouldRevisePictures: true }
  ], {
    stems: function(){ return ['photo_1']; },
    upload: function(sku, stem, cb){
      tried.push('upload:' + sku);
      cb(null, 'https://i.ebayimg.com/images/g/abc/s-l1600.jpg');
    },
    revise: function(itemId, urls, cb){
      tried.push('revise:' + itemId);
      if(itemId === '11') cb(usage.UsageLimitError('518', '2026-12-04T08:00:00.000Z'), 200, '<Errors><ErrorCode>518</ErrorCode></Errors>');
      else cb(null, 200, '<Ack>Success</Ack>');
    }
  }, function(err, out){
    test('a 518 aborts the repair and the second SKU is never tried', !err && out.usageLimit === true && tried.join(',') === 'upload:3092,revise:11' && out.results[0].sku === '3092' && out.results[0].revised === false && out.results[1].sku === '3125-C2' && out.results[1].notTried === true && out.results[1].skip === 'not tried' && out.error === "eBay's daily limit is used up. Try again after 12:00 AM Pacific.");
  });
  var offerCalls = [];
  ops.runBestOfferSync([
    { itemId: '1', price: 20, categoryId: '1', listingType: 'FixedPriceItem' },
    { itemId: '2', price: 20, categoryId: '1', listingType: 'FixedPriceItem' }
  ], ops.defaultSettings({}), { trading: function(name, xml, cb){
    offerCalls.push(String(xml).indexOf('>1<') >= 0 ? '1' : '2');
    cb(usage.UsageLimitError('518', '2026-12-04T08:00:00.000Z'), 200, '<Errors><ErrorCode>518</ErrorCode></Errors>');
  }}, function(err, result){
    test('auto-accept stops after the usage limit', !err && result.usageLimit === true && offerCalls.join(',') === '1' && result.skipped.some(function(row){ return row.itemId === '2' && row.notTried === true; }));
  });
  test('ebay usage is a read-only backup route', access.isPublicPath('GET', '/api/ops/ebay-usage') && has("'/api/ops/ebay-usage'") && has("pathOnly === '/api/ops/ebay-usage'") && has('GetApiAccessRules') && has('function ensureRoom(') && has('usageCheck') && has('daily limit is used up. Try again after 12:00 AM Pacific.') && usage.LIMIT_TEXT === "eBay's daily limit is used up. Try again after 12:00 AM Pacific.");
  usage.resetForTests();
})();

section('RETURN POLICY ONLY');
(function(){
  var returns = require('./xrt-return-policy');
  var access = require('./xrt-access');
  var NO_RETURNS = '272360861015';
  var THIRTY = '272360797015';
  var policies = [
    { returnPolicyId: NO_RETURNS, name: 'AS IS No Returns' },
    { returnPolicyId: THIRTY, name: 'Free 30 Day Returns' }
  ];
  function itemXml(over){
    over = over || {};
    return '<GetItemResponse><Ack>Success</Ack><Item>'
      + '<ItemID>' + (over.itemId || '800741233759') + '</ItemID>'
      + '<SKU>' + (over.sku || '1830-G5') + '</SKU>'
      + '<Title>HP Toner Sealed</Title>'
      + '<Description>Factory sealed.</Description>'
      + '<ConditionID>1000</ConditionID>'
      + '<Seller><UserID>' + (over.seller || 'xtremeco-recytech') + '</UserID></Seller>'
      + '<SellingStatus><BidCount>' + (over.bids == null ? 0 : over.bids) + '</BidCount><ListingStatus>' + (over.status || 'Active') + '</ListingStatus></SellingStatus>'
      + '<SellerProfiles>'
      + '<SellerShippingProfile><ShippingProfileID>' + (over.ship || '111') + '</ShippingProfileID></SellerShippingProfile>'
      + '<SellerReturnProfile><ReturnProfileID>' + (over.returnId || THIRTY) + '</ReturnProfileID><ReturnProfileName>' + (over.returnName || 'Free 30 Day Returns') + '</ReturnProfileName></SellerReturnProfile>'
      + '<SellerPaymentProfile><PaymentProfileID>' + (over.pay || '222') + '</PaymentProfileID></SellerPaymentProfile>'
      + '</SellerProfiles></Item></GetItemResponse>';
  }
  function harness(body, opts){
    opts = opts || {};
    var calls = [];
    returns.setReturnPolicy(body, {
      getItem: function(xml, cb){
        calls.push({ kind: 'get', xml: xml });
        if(opts.getErr){ cb(opts.getErr); return; }
        cb(null, opts.xml || itemXml(opts.item));
      },
      listPolicies: function(cb){
        calls.push({ kind: 'policies' });
        if(opts.policyErr){ cb(opts.policyErr); return; }
        cb(null, opts.policies || policies);
      },
      revise: function(xml, call, cb){
        calls.push({ kind: 'revise', call: call, xml: xml });
        if(opts.revise){ opts.revise(xml, call, cb); return; }
        cb(null, 200, '<ReviseItemResponse><Ack>Success</Ack></ReviseItemResponse>');
      }
    }, function(err, result){
      opts.done(err, result, calls);
    });
  }
  function noRevise(calls){ return !calls.some(function(c){ return c.kind === 'revise'; }); }
  function returnsOnly(xml){
    return returns.xmlIsReturnsOnly(xml)
      && xml.indexOf('<ReturnProfileID>' + NO_RETURNS + '</ReturnProfileID>') > 0
      && xml.indexOf('<ShippingProfileID>111</ShippingProfileID>') > 0
      && xml.indexOf('<PaymentProfileID>222</PaymentProfileID>') > 0
      && xml.indexOf('<Title>') < 0
      && xml.indexOf('Description') < 0
      && xml.indexOf('ConditionID') < 0
      && xml.indexOf('StartPrice') < 0
      && xml.indexOf('<Quantity>') < 0;
  }
  test('the route is admin-only and not a backup-token route', access.isAdminOnly('POST', '/api/admin/set-return-policy') && !access.isAdminOnly('POST', '/api/admin/set-return-policy/extra') && !access.isPublicPath('POST', '/api/admin/set-return-policy') && !access.isPublicPath('GET', '/api/admin/set-return-policy'));
  var routeFn = exFn('setListingReturnPolicy');
  test('the handler uses the trading token helpers and does not open its own eBay socket', routeFn.indexOf("ebayTradingCall('GetItem'") > 0 && routeFn.indexOf('ebayTradingCall(callName') > 0 && routeFn.indexOf('/sell/account/v1/return_policy?marketplace_id=EBAY_US') > 0 && routeFn.indexOf('https.request') < 0 && routeFn.indexOf('<Title>') < 0 && has("pathOnly === '/api/admin/set-return-policy'") && has('setListingReturnPolicy(body'));
  test('setting the return policy is not wired through the backup token', routeFn.indexOf('buddyAuth') < 0 && routeFn.indexOf('backupToken') < 0 && !access.isPublicPath('POST', '/api/admin/set-return-policy'));
  test('the return-policy module does not call eBay itself', (function(){
    var src = require('fs').readFileSync('xrt-return-policy.js', 'utf8');
    return src.indexOf('https') < 0 && src.indexOf('ebay.com') < 0 && src.indexOf('api.ebay') < 0;
  })());
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS }, { done: function(err, result, calls){
    test('a dry run is the default and returns before and after without a write', !err && result.ok === true && result.dryRun === true && result.wrote === false && result.sku === '1830-G5' && result.itemId === '800741233759' && result.before.returnPolicyId === THIRTY && result.before.listingStatus === 'Active' && result.before.seller === 'xtremeco-recytech' && result.before.bidCount === 0 && result.after.returnPolicyId === NO_RETURNS && result.after.returnPolicyName === 'AS IS No Returns' && calls.filter(function(c){ return c.kind === 'get' || c.kind === 'policies'; }).length === 2 && noRevise(calls) && calls[0].xml.indexOf('<GetItemRequest') > 0 && calls[0].xml.indexOf('<SKU>1830-G5</SKU>') > 0);
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: true }, { done: function(err, result, calls){
    test('dryRun true also writes nothing', !err && result.dryRun === true && result.wrote === false && noRevise(calls));
  }});
  harness({ itemId: '800741233759', returnPolicyId: NO_RETURNS, dryRun: false }, { done: function(err, result, calls){
    var revise = calls.filter(function(c){ return c.kind === 'revise'; });
    test('dryRun false sends only the return profile on ReviseItem', !err && result.ok === true && result.wrote === true && result.dryRun === false && result.call === 'ReviseItem' && revise.length === 1 && revise[0].call === 'ReviseItem' && returnsOnly(revise[0].xml) && /<ReviseItemRequest\b/.test(revise[0].xml) && calls[0].xml.indexOf('<ItemID>800741233759</ItemID>') > 0);
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: false }, {
    revise: function(xml, call, cb){
      if(call === 'ReviseItem') cb(null, 200, '<Ack>Failure</Ack><Errors><ErrorCode>21919067</ErrorCode><LongMessage>Please use ReviseFixedPriceItem for a fixed price listing.</LongMessage></Errors>');
      else cb(null, 200, '<Ack>Success</Ack>');
    },
    done: function(err, result, calls){
      var revise = calls.filter(function(c){ return c.kind === 'revise'; });
      test('a fixed-price listing retries with the same return-only body', !err && result.ok === true && result.wrote === true && result.call === 'ReviseFixedPriceItem' && revise.length === 2 && revise[1].call === 'ReviseFixedPriceItem' && returnsOnly(revise[0].xml) && returnsOnly(revise[1].xml) && /<ReviseFixedPriceItemRequest\b/.test(revise[1].xml));
    }
  });
  harness({ sku: '3099-B1', returnPolicyId: NO_RETURNS, dryRun: false }, { done: function(err, result, calls){
    test('3099-B1 is refused before any eBay call', !err && result.ok === false && result.wrote === false && /3099-B1/.test(result.error) && calls.length === 0);
  }});
  harness({ sku: '3100-B1', returnPolicyId: NO_RETURNS, dryRun: false }, { done: function(err, result, calls){
    test('3100-B1 is refused before any eBay call', !err && result.ok === false && result.wrote === false && /3100-B1/.test(result.error) && calls.length === 0);
  }});
  harness({ itemId: '800000000001', returnPolicyId: NO_RETURNS, dryRun: false }, { item: { sku: '3099-B1', itemId: '800000000001' }, done: function(err, result, calls){
    test('a protected SKU found on the listing is not revised', !err && result.ok === false && result.wrote === false && result.sku === '3099-B1' && /left alone/.test(result.error) && noRevise(calls) && !calls.some(function(c){ return c.kind === 'policies'; }));
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: false }, { item: { status: 'Completed' }, done: function(err, result, calls){
    test('a listing that is not active is not revised', !err && result.ok === false && result.wrote === false && /not active/.test(result.error) && noRevise(calls));
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: false }, { item: { seller: 'someone-else' }, done: function(err, result, calls){
    test('another seller is not revised', !err && result.ok === false && result.wrote === false && /XRT eBay account/.test(result.error) && result.before.seller === 'someone-else' && noRevise(calls));
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: false }, { item: { bids: 2 }, done: function(err, result, calls){
    test('a listing with bids is not revised', !err && result.ok === false && result.wrote === false && /bids/.test(result.error) && result.before.bidCount === 2 && noRevise(calls));
  }});
  harness({ sku: '1830-G5', returnPolicyId: '999', dryRun: false }, { done: function(err, result, calls){
    test('a policy that is not on the account is not applied', !err && result.ok === false && result.wrote === false && /not on this eBay account/.test(result.error) && noRevise(calls) && calls.some(function(c){ return c.kind === 'policies'; }));
  }});
  harness({ sku: '1830-G5', returnPolicyId: THIRTY, dryRun: false }, { done: function(err, result, calls){
    test('a listing already on that policy is not revised', !err && result.ok === false && result.wrote === false && /already on that return policy/.test(result.error) && result.before.returnPolicyId === THIRTY && result.after.returnPolicyId === THIRTY && noRevise(calls));
  }});
  harness({ sku: '1830-G5', returnPolicyId: NO_RETURNS, dryRun: false }, {
    revise: function(xml, call, cb){ cb(null, 200, '<Ack>Failure</Ack><Errors><LongMessage>Return profile rejected.</LongMessage></Errors>'); },
    done: function(err, result, calls){
      test('a rejected revise is not reported as written', !err && result.ok === false && result.wrote === false && /Return profile rejected/.test(result.error) && calls.filter(function(c){ return c.kind === 'revise'; }).length === 1);
    }
  });
  harness({}, { done: function(err, result, calls){
    test('a request with no listing is refused before eBay', !err && result.ok === false && result.wrote === false && result.dryRun === true && /sku or an itemId/.test(result.error) && calls.length === 0);
  }});
  harness({ sku: '1830-G5', dryRun: false }, { done: function(err, result, calls){
    test('a missing policy id does not write', !err && result.ok === false && /returnPolicyId/.test(result.error) && calls.length === 0);
  }});
  test('a string false does not count as a write', returns.readRequest({ sku: '1', returnPolicyId: '5', dryRun: 'false' }).dryRun === true && returns.readRequest({ sku: '1', itemId: '800741233759', returnPolicyId: '5', dryRun: false }).dryRun === false);
})();

section('PACKAGE AUDIT AND SAVED BOX');
(function(){
  var ops = require('./xrt-seller-ops');
  var access = require('./xrt-access');
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if(s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s2; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = (content.match(/var POLY_MAILER_SPEC = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + (content.match(/var STOCK_BOXES = \[[\s\S]*?\];/) || [''])[0] + '\n'
      + ex('shippingPolicyIdForOz') + '\n' + ex('calculateShippingTier') + '\n' + ex('shippingPolicyName') + '\n'
      + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('effectivePackage') + '\n' + ex('effectiveShipping') + '\n'
      + ex('savedBoxSpec') + '\n' + ex('writeStoredBox') + '\n' + ex('applyScaleWeight') + '\n'
      + ex('selectBestBox') + '\n' + ex('titleClaimsWeight') + '\n' + ex('stripTitleFromMeasureText') + '\n' + ex('ensureEnteredMeasure') + '\n' + ex('parseEnteredMeasure') + '\n'
      + ex('formatMeasureNumber') + '\n' + ex('formatEnteredWeight') + '\n'
      + ex('packageFitWarning') + '\n'
      + 'box.parse = parseBoxSpec; box.pick = selectBestBox; box.pkg = effectivePackage; box.weight = applyScaleWeight; box.warn = packageFitWarning;';
    var _log = console.log; console.log = function(){};
    eval(code);
    console.log = _log;
    var upper = box.parse('20X16X11');
    var spaced = box.parse('20 x 16 x 11');
    var times = box.parse('20 × 16 × 11');
    var noted = box.parse('20x16x11 (from 20x16x15)');
    var bad = box.parse('big box');
    test('box text is read with X, spaces, a times sign, and a stock note', upper.ok && upper.boxSize === '20x16x11' && spaced.boxSize === '20x16x11' && times.boxSize === '20x16x11' && noted.boxSize === '20x16x11');
    var half = box.parse('22x22x21.5');
    test('a decimal box such as 22x22x21.5 is read', half.ok && half.height === 21.5 && half.boxSize === '22x22x21.5');
    test('a box that cannot be read is rejected', bad.ok === false && /15x12x10/.test(bad.error));
    var bose = box.pick(62.6, { item_length: 10, item_width: 10, item_height: 7 });
    test('a 10x10x7 item near 4 lb fits 15x12x9, not 20x16x11', bose && bose.box_name === '15x12x9 (from 15x12x10)' && bose.length === 15 && bose.width === 12 && bose.height === 9);
    var stale = {
      sku: 3142,
      listing: { selected_box: '20x16x11 (from 20x16x15)', box_dimensions: '20x16x11', shipping_policy: 'GA 6lbs or less' },
      shipping_tier: { rawLbs: 3, rawOz: 14.6, finalLbs: 4, finalOz: 8, boxSize: '15x12x10', shippingPolicyId: 272423749015, tier: 3 },
      meta: {}
    };
    var shown = box.pkg(stale);
    test('the card box is the tier box publish sends, not the old intake label', shown.boxSize === '15x12x10' && shown.length === 15 && shown.width === 12 && shown.height === 10 && has('var pkg = effectivePackage(record);'));
    var manual = { manual_package: { lbs: 4, oz: 0, length: 12, width: 10, height: 8 }, shipping_tier: stale.shipping_tier, listing: { title: 'Packed', suggested_price: 40, custom_sku: '9', item_specifics: {} }, meta: {} };
    var manualShown = box.pkg(manual);
    test('a saved actual package is the box the card shows', manualShown.boxSize === '12x10x8' && manualShown.manual === true && manualShown.lbs === 4);
    var kept = {
      listing: { selected_box: '20x16x11 (from 20x16x15)', title: 'Speakers', suggested_price: 40, item_specifics: {} },
      shipping_tier: { rawLbs: 3, rawOz: 14, finalLbs: 4, finalOz: 0, boxSize: '20x16x11', shippingPolicyId: 272423749015, tier: 3 },
      meta: { shipping_tier: { boxSize: '20x16x11' } }
    };
    var quiet = console.log; console.log = function(){};
    box.weight(kept, 4, 0, 3142);
    console.log = quiet;
    test('a weight edit keeps the saved box instead of jumping back to the weight-band box', kept.shipping_tier.boxSize === '20x16x11' && kept.listing.box_dimensions === '20x16x11' && kept.listing.selected_box === '20x16x11');
    var flagged = {
      entered_length: 10, entered_width: 10, entered_height: 7,
      scale_lbs: 3, scale_oz: 14.6,
      listing: { selected_box: '20x16x11' },
      shipping_tier: { rawLbs: 3, rawOz: 14.6, finalLbs: 4, finalOz: 0, boxSize: '20x16x11', shippingPolicyId: 272423749015 },
      meta: {}
    };
    test('a box far larger than the item is warned on the card', /much bigger/.test(box.warn(flagged)) && /1 cubic foot/.test(box.warn(flagged)));
    var peaveyAuto = {
      sku: 3181,
      entered_length: 19, entered_width: 16, entered_height: 4,
      scale_lbs: 28, scale_oz: 0,
      listing: { box_dimensions: '24x20x9' },
      shipping_tier: { rawLbs: 28, rawOz: 0, finalLbs: 31, finalOz: 0, boxSize: '24x20x9', shippingPolicyId: 272360974015 },
      meta: {}
    };
    var peaveyHand = {
      sku: 3181,
      entered_length: 19, entered_width: 16, entered_height: 4,
      scale_lbs: 28, scale_oz: 0,
      manual_package: { lbs: 28, oz: 0, length: 24, width: 20, height: 9 },
      listing: { box_dimensions: '24x18x18' },
      shipping_tier: peaveyAuto.shipping_tier,
      meta: {}
    };
    test('an automatic 24x20x9 on a 19x16x4 item still warns that the box is much bigger', /much bigger/.test(box.warn(peaveyAuto)) && /24x20x9/.test(box.warn(peaveyAuto)));
    test('a hand-saved Actual Pkg 24x20x9 does not show the oversized-box warning', box.warn(peaveyHand).indexOf('much bigger') < 0);
    var heavyHand = {
      entered_length: 4, entered_width: 4, entered_height: 4,
      scale_lbs: 4, scale_oz: 0,
      manual_package: { lbs: 4, oz: 0, length: 24, width: 20, height: 20 },
      listing: {},
      shipping_tier: { rawLbs: 4, rawOz: 0, finalLbs: 5, finalOz: 0, boxSize: '12x8x8', shippingPolicyId: 272423749015 },
      meta: {}
    };
    test('a hand-saved box still gets the dimensional-weight warning', /1 cubic foot/.test(box.warn(heavyHand)) && box.warn(heavyHand).indexOf('much bigger') < 0);
  } catch(e){
    test('package resolver functional eval', false);
    console.log('    ERROR:', e.message);
  }
  var row = ops.packageAuditRow(
    { itemId: '100', sku: '3142-E4', title: 'Bose', price: 40, quantity: 1, startTime: '2026-01-01T00:00:00.000Z' },
    { weightLb: 4.5, length: 20, width: 16, height: 11, packageType: 'PackageThickEnvelope', policyName: 'GA 6lbs or less', sku: '3142-E4' },
    { box: '15x12x10', length: 15, width: 12, height: 10, weightLb: 4.5, weightLbs: 4, weightOz: 8, overrideLbs: 0, overrideOz: 0, overrideBox: '', scaleLbs: 3, scaleOz: 14.6, policyName: 'GA 6lbs or less' }
  );
  test('the audit flags a box that does not match and a heavy dimensional weight', row.flagged && row.flags.indexOf('differs') >= 0 && row.flags.indexOf('dim_weight') >= 0 && row.flags.indexOf('weight_missing') < 0 && row.flags.indexOf('dims_missing') < 0);
  var heavyPolicy = ops.packageAuditRow(
    { itemId: '101', sku: '9', title: 'Heavy', price: 10, quantity: 1 },
    { weightLb: 8, length: 12, width: 8, height: 6, policyName: 'GA 6lbs or less' },
    { box: '12x8x6', length: 12, width: 8, height: 6, weightLb: 8, weightLbs: 8, weightOz: 0 }
  );
  test('GA 6lbs or less flags a weight over 6 lb', heavyPolicy.flags.indexOf('over_policy') >= 0 && ops.policyWeightLimitLb('GA 6lbs or less') === 6 && ops.policyWeightLimitLb('FedEx 6lbs or more') === 0);
  var missing = ops.packageAuditRow({ itemId: '102', sku: '8', title: 'Bare', price: 5, quantity: 1 }, { weightLb: 0, length: 0, width: 0, height: 0, policyName: '' }, {});
  test('missing weight and dimensions are flagged', missing.flags.indexOf('weight_missing') >= 0 && missing.flags.indexOf('dims_missing') >= 0);
  var csv = ops.packageAuditCsv({ items: [row], error: '' });
  test('the CSV names the columns and the SKU', csv.indexOf('sku,item_id,title') === 0 && csv.indexOf('3142-E4') > 0 && csv.indexOf('yes') > 0);
  var names = {};
  var calls = [];
  var client = { trading: function(name, xml, cb){
    calls.push(name);
    names[name] = true;
    if(name === 'GetMyeBaySelling'){
      cb(null, 200, '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult><Item><ItemID>100</ItemID><Title>Bose</Title><SKU>3142-E4</SKU><QuantityAvailable>1</QuantityAvailable><StartTime>2026-01-01T00:00:00.000Z</StartTime><SellingStatus><CurrentPrice currencyID="USD">40.00</CurrentPrice></SellingStatus></Item></ActiveList></GetMyeBaySellingResponse>');
      return;
    }
    if(name === 'GetItem'){
      cb(null, 200, '<GetItemResponse><Ack>Success</Ack><Item><ItemID>100</ItemID><SKU>3142-E4</SKU><Title>Bose</Title><ShippingPackageDetails><WeightMajor unit="lbs">4</WeightMajor><WeightMinor unit="oz">8</WeightMinor><PackageLength unit="inches">20</PackageLength><PackageWidth unit="inches">16</PackageWidth><PackageDepth unit="inches">11</PackageDepth><ShippingPackage>PackageThickEnvelope</ShippingPackage></ShippingPackageDetails><SellerProfiles><SellerShippingProfile><ShippingProfileName>GA 6lbs or less</ShippingProfileName></SellerShippingProfile></SellerProfiles></Item></GetItemResponse>');
      return;
    }
    cb(new Error('write refused'));
  } };
  var progress = [];
  ops.pullPackageAudit(client, { pauseMs: 0, records: {}, onProgress: function(p){ progress.push(p.done + '/' + p.total); }, appPackage: function(){ return { box: '15x12x10', length: 15, width: 12, height: 10, weightLb: 4.5, weightLbs: 4, weightOz: 8, scaleLbs: 3, scaleOz: 14 }; } }, function(err, report){
    test('the audit only reads GetMyeBaySelling and GetItem', !err && report.readOnly === true && report.wrote === false && report.count === 1 && report.items[0].sku === '3142-E4' && report.items[0].packageType === 'PackageThickEnvelope' && report.items[0].flags.indexOf('differs') >= 0 && names.GetMyeBaySelling && names.GetItem && !names.ReviseItem && !names.AddItem && !names.EndItem && calls.indexOf('ReviseFixedPriceItem') < 0 && progress.join(',') === '0/1,1/1');
  });
  var blocked = { trading: function(name, xml, cb){ cb(new Error('This check only reads')); } };
  ops.pullPackageAudit(blocked, { pauseMs: 0 }, function(err){
    test('a write call is refused by the read-only guard', !!err);
  });
  var first = ops.packageAuditJobStart({ running: false, result: null }, 1000);
  var second = ops.packageAuditJobStart(first.job, 2000);
  var moved = ops.packageAuditJobProgress(second.job, 12, 430);
  var finished = ops.packageAuditJobFinish(moved, { items: [{ sku: '1' }], count: 1, flagged: 0 }, 3000);
  var runningView = ops.packageAuditJobView(first.job);
  var doneView = ops.packageAuditJobView(finished);
  var kept = ops.packageAuditJobFinish({ running: true, id: '9', result: finished.result }, { items: [], error: 'eBay is not connected' }, 4000);
  test('one audit runs at a time and the finished result keeps its time', first.body.started === true && first.body.status === 'running' && second.body.started === false && second.body.id === '1000' && runningView.status === 'running' && runningView.done === 12 && runningView.total === 430 && !runningView.items && doneView.status === 'finished' && doneView.finishedAt === '1970-01-01T00:00:03.000Z' && doneView.count === 1 && kept.result.items.length === 1 && kept.result.lastError === 'eBay is not connected');
  var page = ops.packageAuditPageHtml('admin', doneView);
  var auditRoute = content.slice(content.indexOf("pathOnly === '/api/ops/package-audit'"), content.indexOf("pathOnly === '/api/ops/package-audit'") + 900);
  var starter = exFn('startPackageAudit');
  test('package audit starts in the background and the page reads the saved result', access.isPublicPath('GET', '/api/ops/package-audit') && access.isPublicPath('POST', '/api/ops/package-audit') && !access.isPublicPath('GET', '/package-audit') && !access.isPublicPath('POST', '/api/package-audit') && access.isAdminOnly('GET', '/package-audit') && access.isAdminOnly('GET', '/package-audit.csv') && access.isAdminOnly('POST', '/api/package-audit') && access.isAdminOnly('GET', '/api/package-audit') && page.indexOf('Download CSV') > 0 && page.indexOf('Start audit') > 0 && page.indexOf('id="auditStatus"') > 0 && page.indexOf('Read only') > 0 && page.indexOf('Finished 1970-01-01 00:00:03') > 0 && auditRoute.indexOf("query.start === '1'") > 0 && auditRoute.indexOf('This check only reads.') > 0 && auditRoute.indexOf('startPackageAudit') > 0 && auditRoute.indexOf('ReviseItem') < 0 && has('package-audit.json') && starter.indexOf('pullPackageAudit') > 0 && starter.indexOf('ReviseItem') < 0 && starter.indexOf('AddItem') < 0 && starter.indexOf('EndItem') < 0);
  var dimsFn = content.slice(content.indexOf('function editDims(span)'), content.indexOf('function editDims(span)') + 2200);
  test('the box check mark is painted only after the server confirms the save', dimsFn.indexOf('Saving...') >= 0 && dimsFn.indexOf('Saving...') < dimsFn.indexOf('u2713') && dimsFn.indexOf('res.ok&&d.success') >= 0 && dimsFn.indexOf('res.ok&&d.success') < dimsFn.indexOf('u2713') && has('function enqueuePkg(sku,job)'));
})();


section('AS-IS LEAD AND SEALED UNTESTED (DEC 7)');
(function(){
  var cond = require('./xrt-condition');
  function rec(o){
    return {
      sku: o.sku || 9000,
      condition_override: o.override ? { id: o.override, by: 'intake' } : undefined,
      meta: { grade: 'B', grade_explicit: !!o.override, notes: o.notes || '', voice_transcript: o.notes || '' },
      listing: { title: o.title || '', condition_box: o.box || '', description_html: o.html || '', condition_id: o.override || 3000 }
    };
  }
  var desc = '<h3>Overview</h3>\n<p>An item.</p>\n<h3>Condition</h3>\n<p>Good cosmetic condition.</p>\n<h3>Testing Notes</h3>\n<p>Item is untested and sold as-is.</p>';

  // 3155-style: Reese picked Used at intake, notes say sold as is.
  var asIs = rec({ override: 3000, notes: 'Quixant computer untested sold as is, solid state drive removed.',
    title: 'Quixant Embedded Computer', box: 'Used condition computer motherboard assembly. Untested, sold as-is.', html: desc });
  var d1 = cond.applyRecord(asIs);
  test('as-is condition description leads with the as-is sentence', asIs.listing.condition_box.indexOf('This item is being sold as-is. Used condition') === 0);
  test('as-is description Condition section leads with the as-is sentence', /<h3>Condition<\/h3>\s*<p>This item is being sold as-is\.<\/p>/.test(asIs.listing.description_html));
  test('as-is lead does not change the chosen condition', d1.id === 3000 && asIs.listing.condition_id === 3000 && asIs.condition_override.id === 3000);
  cond.applyRecord(asIs);
  test('as-is lead is added only once', (asIs.listing.condition_box.match(/This item is being sold as-is/g) || []).length === 1 && (asIs.listing.description_html.match(/This item is being sold as-is/g) || []).length === 1);

  var notAsIs = rec({ override: 3000, notes: 'Dell monitor', title: 'Dell Monitor', box: 'Used condition with scratches.', html: desc });
  cond.applyRecord(notAsIs);
  test('an item not marked as-is gets no as-is lead', notAsIs.listing.condition_box === 'Used condition with scratches.' && notAsIs.listing.description_html === desc);
  var testedNotAsIs = rec({ override: 3000, notes: 'Dell monitor tested works', title: 'Dell Monitor', box: 'Used condition with scratches.', html: desc });
  cond.applyRecord(testedNotAsIs);
  // CHANGED ON PURPOSE (test level): notes saying "tested works" no longer add "Tested and working."; the Main function works test level writes the fixed sentence.
  test('notes that say tested and works no longer add the working line by themselves', testedNotAsIs.listing.condition_box === 'Used condition with scratches.');
  var testedLevel = rec({ override: 3000, notes: 'Dell monitor', title: 'Dell Monitor', box: 'Used condition with scratches.', html: desc });
  testedLevel.meta.test_level = 'main_works';
  cond.applyRecord(testedLevel);
  test('a tested item not marked as-is gets the working line and no as-is lead', testedLevel.listing.condition_box === 'Tested: powers on and shows a picture. Normal wear shown in photos.' && testedLevel.listing.condition_box.indexOf('sold as-is') < 0);

  var genOnly = rec({ override: 3000, notes: 'Ubiquiti Bullet M5 Untested.', title: 'Ubiquiti Bullet M5', box: 'Used unit. Untested and sold as-is.', html: desc });
  cond.applyRecord(genOnly);
  test('generated "sold as-is" alone does not mark an item as-is', genOnly.listing.condition_box.indexOf('This item is being sold as-is') !== 0);

  // Warning only, no condition change.
  var warn = cond.conditionConflictWarning(asIs, 3000);
  test('Used on an untested as-is item shows a not-as-described warning', /as-is item is untested/.test(warn) && /7000/.test(warn));
  test('no as-is warning when the condition is For parts', cond.conditionConflictWarning(asIs, 7000) === '');

  // 3096-style sealed with an intake override of New.
  var sealedNew = rec({ override: 1000, notes: 'HP LaserJet CE255XC black toner new old stock. Box has wear.',
    title: 'HP LaserJet CE255XC Toner New Old Stock', box: 'New old stock toner. Untested, factory sealed.',
    html: '<h3>Testing Notes</h3><p>New old stock item, box is unopened/untested.</p>' });
  cond.applyRecord(sealedNew);
  test('sealed item with a chosen New keeps no untested wording', !cond.hasUntestedWording(sealedNew.listing.condition_box + ' ' + sealedNew.listing.description_html + ' ' + sealedNew.listing.title));
  test('slash-joined unopened/untested becomes unopened', /box is unopened\./.test(sealedNew.listing.description_html));
  test('chosen New on a sealed item stays 1000', sealedNew.listing.condition_id === 1000);

  var semi = cond.stripUntestedHtml('<p>New old stock unit. Packaging was inspected visually; no functionality testing was performed.</p>');
  test('a dangling semicolon after a removed untested sentence becomes a period', semi === '<p>New old stock unit. Packaging was inspected visually.</p>');
})();

section('WORKING LINE (DEC 7)');
(function(){
  var fs = require('fs');
  var cond = require('./xrt-condition');
  function rec(o){
    var r = {
      sku: o.sku || 9100,
      condition_override: o.override ? { id: o.override, by: 'intake' } : undefined,
      meta: { grade: 'B', notes: o.notes || '', voice_transcript: o.notes || '' },
      listing: { title: o.title || '', condition_box: o.box || '', description_html: o.html || '', condition_id: o.override || o.cond || 3000 }
    };
    if(o.prior) r.prior_listing = o.prior;
    return r;
  }
  var count = function(s, re){ return (String(s).match(re) || []).length; };

  // 3137-style: Reese's notes say tested, works well; condition description only says powers on.
  var sony = rec({ override: 3000, notes: 'Sony FM stereo/AM receiver, model STR-DA1000ES, tested, works well.',
    title: 'Sony STR-DA1000ES FM Stereo AM 7.1 Channel Audio Video Receiver Tested',
    box: 'This Sony STR-DA1000ES receiver is in good cosmetic condition with minor scuffs. The unit has been tested and powers on with a fully functioning display and normal operation.' });
  // CHANGED ON PURPOSE (test level): the "tested and working" wording in notes is no longer a trigger. Only the Main function works test level is.
  test('no card warning comes from notes wording alone', cond.conditionConflictWarning(sony, 3000) === '');
  var sonyBefore = sony.listing.condition_box;
  cond.applyRecord(sony);
  test('seller notes "tested, works well" no longer add "Tested and working." to condition_box', sony.listing.condition_box === sonyBefore && !/Tested and working/.test(sony.listing.condition_box));
  var sonyLevel = rec({ override: 3000, notes: sony.meta.notes, title: sony.listing.title, box: sonyBefore });
  sonyLevel.meta.test_level = 'main_works';
  cond.applyRecord(sonyLevel);
  test('the Main function works level writes the fixed condition sentence', sonyLevel.listing.condition_box === 'Tested: powers on and plays sound. Normal wear shown in photos.');
  test('no card warning once the test level wrote the sentence', cond.conditionConflictWarning(sonyLevel, 3000) === '');
  cond.applyRecord(sonyLevel);
  test('working line is added only once', count(sonyLevel.listing.condition_box, /Tested: powers on/g) === 1);
  test('working line does not change the chosen condition', sonyLevel.listing.condition_id === 3000 && sonyLevel.condition_override.id === 3000);

  // Orion 2254-E2: prior listing said fully functional, playing tapes.
  var orion = rec({ cond: 3000,
    title: 'Orion VR0211C VHS VCR Player Recorder Digital Auto Tracking HQ',
    box: 'This Orion VR0211C VCR is in good cosmetic condition with some minor scuffs and scratches consistent with normal use. All buttons and ports are intact. Please see photos for full details.',
    prior: { title: 'Orion VVHS HQ VCR VR0211C Auto Tracking Quick Start Full Loading System Tested',
      description_html: '&lt;h4&gt;Condition:&lt;\/h4&gt;&lt;p&gt;The unit has been power-tested and confirmed to be fully functional, playing tapes as expected.&lt;\/p&gt;' } });
  cond.applyRecord(orion);
  // CHANGED ON PURPOSE (test level): a working claim in the prior listing no longer adds a line. The Main function works level does ("plays tapes" for a VCR).
  test('prior listing working claim no longer adds the VCR line', !/Tested and confirmed to play VHS tapes/.test(orion.listing.condition_box));
  var orionLevel = rec({ cond: 3000, title: orion.listing.title, box: orion.listing.condition_box });
  orionLevel.meta.test_level = 'main_works';
  cond.applyRecord(orionLevel);
  test('a VCR with the Main function works level says it plays tapes', orionLevel.listing.condition_box === 'Tested: powers on and plays tapes. Normal wear shown in photos.');

  var zenith = rec({ cond: 3000, title: 'Zenith VRC410 SpeakEZ Voice Directed 4-Head VHS VCR Player Tested',
    box: 'This Zenith VRC410 VCR is in good used condition. It has been tested and confirmed to power on and play VHS tapes.',
    prior: { title: 'Zenith VRC410 VCR Tested Working', description_html: '<p>Tested and working.</p>' } });
  cond.applyRecord(zenith);
  test('a VCR whose condition description already says it plays tapes is not repeated', count(zenith.listing.condition_box, /play VHS tapes/gi) === 1);

  var powerOnly = rec({ override: 3000, notes: 'Cisco switch Used, power tested only, powers on.', title: 'Cisco Switch', box: 'Used switch. Power tested and verified to power on successfully.' });
  cond.applyRecord(powerOnly);
  test('"power tested only" is not a working claim', powerOnly.listing.condition_box === 'Used switch. Power tested and verified to power on successfully.');

  var drift = rec({ override: 3000, notes: 'Lot of 4 used tested fully functional green and blue controllers have left stick drift', title: 'Lot of 4 Xbox Controllers', box: 'Used lot of controllers.' });
  cond.applyRecord(drift);
  test('a noted defect (stick drift) does not get "Tested and working."', !/Tested and working/.test(drift.listing.condition_box));

  var parts = rec({ override: 7000, notes: 'tested, works well', title: 'Receiver For Parts', box: 'For parts or repair.' });
  cond.applyRecord(parts);
  test('For parts (7000) never gets the working line', !/Tested and working/.test(parts.listing.condition_box));

  var newItem = rec({ override: 1000, notes: 'tested and working, new old stock', title: 'Toner New Old Stock', box: 'New old stock.' });
  cond.applyRecord(newItem);
  test('New (1000) never gets the working line', !/Tested and working/.test(newItem.listing.condition_box));

  var asIs = rec({ override: 7000, notes: 'untested sold as is', title: 'Computer As-Is', box: 'Used condition computer. Untested, sold as-is.' });
  cond.applyRecord(asIs);
  test('as-is lead from PR #46 is kept', asIs.listing.condition_box.indexOf('This item is being sold as-is. Used condition') === 0);

  // 2335-I2 HPE: prior listing said "tested and confirmed to be in full working order".
  var hpe = rec({ cond: 3000, title: 'HPE OfficeConnect 1920 JG928A 48-Port Gigabit PoE+ Network Switch Rackmount',
    box: 'This HPE OfficeConnect 1920 switch is in good cosmetic condition with some scuffs and scratches on the casing. All ports appear clean and undamaged. Rack ears are attached.',
    prior: { title: 'HPE OfficeConnect 1920 Series JG928A 48-Port Gigabit PoE+ Network Switch',
      description_html: '&lt;h4&gt;Functionality:&lt;/h4&gt;&lt;p&gt;This unit has been tested and confirmed to be in full working order. It powers on, and all ports are functional.&lt;/p&gt;' } });
  cond.applyRecord(hpe);
  test('"tested and confirmed to be in full working order" in the prior listing no longer adds "Tested and working." (changed on purpose: test level is the trigger)', !/Tested and working\.$/.test(hpe.listing.condition_box));
  test('"presumed to be in full working order" is not a working claim', !cond.claimsWorking('It is presumed to be in full working order as new from the manufacturer.'));

  var cam = cond.isVcrText('RCA CC6364 AutoShot VHS-C Camcorder 400x Digital Zoom For Parts');
  var vfd = cond.isVcrText('ABB ACH550-VCR-012A-4 VFD Drive 7.5HP 480V');
  test('camcorders and VFD drives are not treated as VCRs', !cam && !vfd && cond.isVcrText('Orion VR0211C VHS VCR Player'));

  var src = fs.readFileSync(serverFile, 'utf8');
  test('refresh writer gets the prior listing test result', src.indexOf("'Prior listing test result: ' + priorTest") > 0);
  test('refresh writer no longer hard-codes "Condition notes: See photos"', src.indexOf("'Condition notes: See photos'") < 0);
  var prior = cond.priorTestResultText({ title: 'Orion VVHS HQ VCR VR0211C Tested', description_html: '<h3>Testing Notes:</h3><p>The unit powers on, loads tapes, and plays video successfully.</p><h3>Specifications</h3><ul><li>Power: AC 120V</li></ul>' });
  test('prior test result text includes the prior testing sentence', /plays video successfully/.test(prior) && /Prior title: Orion/.test(prior));
})();

section('REVISE LISTING TEXT (DEC 7)');
(function(){
  var fs = require('fs');
  var tr = require('./xrt-text-revise');
  var access = require('./xrt-access');
  function live(o){
    return Object.assign({ itemId: '800000000001', sku: '3137', title: 'Sony STR-DA1000ES Receiver Tested', conditionId: '3000', conditionDisplayName: 'Used',
      conditionDescription: 'In good cosmetic condition. Powers on.', description: '<h3>Condition</h3><p>Good.</p><h3>Testing Notes</h3><p>Powers on.</p>', listingStatus: 'Active', quantitySold: 0 }, o || {});
  }
  // CHANGED ON PURPOSE (test level): the working-line row is driven by the saved test level, not by notes wording.
  var SAYS_WORKING = { sku: '3137', meta: { notes: 'Sony receiver, tested, works well.', test_level: 'main_works' } };

  // Groups
  var w = tr.planRow(live(), SAYS_WORKING);
  test('tested-and-works notes land in the working-line group', !!w && w.group === 'working');
  test('the working-line row adds the line to the condition description only', w && w.after.conditionDescription === 'Tested: powers on and plays sound. Normal wear shown in photos.' && w.changed.conditionDescription && !w.changed.title && !w.changed.description);
  test('working rows start checked', w && w.checked === true);
  var asis = tr.planRow(live({ sku: '3155-F4', conditionId: '7000', title: 'Quixant QXc-63 Computer As-Is', conditionDescription: 'Used condition computer. Untested, sold as-is.' }), { sku: '3155-F4', meta: { notes: 'untested sold as is' } });
  test('a missing as-is lead lands in the as-is group', !!asis && asis.group === 'asis' && asis.after.conditionDescription.indexOf('This item is being sold as-is. ') === 0);
  var review = tr.planRow(live({ sku: '2324-H2', conditionDescription: 'Used. No power adapter was included, and therefore, the unit was not powered on or tested for functionality.' }),
    { sku: '2324-H2', meta: { test_level: 'main_works' }, prior: { title: 'Avaya IP406', description_html: '<p>The unit has been tested and confirmed to be in working condition.</p>' } });
  test('live text that says untested while an older listing said working goes to Review first', !!review && review.group === 'review');
  test('Review first rows start unchecked', review && review.checked === false);
  var power = tr.planRow(live({ sku: '2335-I2', conditionDescription: 'Used switch.', description: '<h3>Testing Notes</h3><p>This unit has been power tested only.</p>' }),
    { sku: '2335-I2', meta: { test_level: 'main_works' }, prior: { title: 'HPE switch', description_html: '<p>This unit has been tested and confirmed to be in full working order.</p>' } });
  test('"power tested only" live text with an older working claim is Review first', !!power && power.group === 'review');
  var sealed = tr.planRow(live({ sku: '3097-B1', conditionId: '1000', title: 'HP LaserJet 55X Toner New Old Stock #1', conditionDescription: '', description: '<h3>Condition</h3><p>Untested.</p>' }), { sku: '3097-B1', meta: { notes: 'new old stock sealed toner' } });
  test('a New (1000) listing is Sealed / open box and sends no condition description', !!sealed && sealed.group === 'sealed' && sealed.sendCondition === false && sealed.changed.conditionDescription === false);
  test('no fields are sent for the New listing condition description', sealed && tr.fieldsToSend(sealed.before, sealed.after, sealed.sendCondition).conditionDescription === undefined);
  var none = tr.planRow(live({ conditionDescription: 'Tested: powers on and plays sound. Normal wear shown in photos.' }), SAYS_WORKING);
  test('a listing the rules already match gives no row', none === null);
  var forced = tr.planRow(live({ conditionDescription: 'Tested: powers on and plays sound. Normal wear shown in photos.' }), { sku: '3137', meta: SAYS_WORKING.meta, forceRow: true });
  test('single-listing edit still returns a row when nothing changes', !!forced && forced.group === 'manual' && !forced.changed.any);

  // Protected SKUs
  var prot = tr.planRow(live({ sku: '3099-B1', conditionId: '1000', title: 'HP Toner New Old Stock', conditionDescription: '', description: '<h3>Condition</h3><p>Untested.</p>' }), { sku: '3099-B1' });
  test('3099-B1 is a blocked row, unchecked', !prot || (prot.blocked === true && prot.checked === false && prot.group === 'blocked'));
  var prot2 = tr.planRow(live({ sku: '3100-B1', conditionDescription: 'Used. Untested sold as-is.' }), { sku: '3100-B1', meta: { notes: 'sold as is' } });
  test('3100-B1 is a blocked row, unchecked', !prot2 || (prot2.blocked === true && prot2.checked === false));
  test('both protected SKUs are recognised', tr.isProtectedSku('3099-B1') && tr.isProtectedSku('3100-B1') && !tr.isProtectedSku('3097-B1'));

  // Orion hand fix
  var orionLive = live({ itemId: '800883713913', sku: '2254-E2', title: 'Orion VR0211C VHS VCR Player Recorder Digital Auto Tracking HQ',
    conditionDescription: 'This Orion VR0211C VCR is in good cosmetic condition with some minor scuffs and scratches consistent with normal use. All buttons and ports are intact. Please see photos for full details.',
    description: '<h3>Condition</h3><p>Minor scuffs.</p><h3>Testing Notes</h3>\n<p>The unit powers on. No further testing was conducted to confirm playback, recording, or other advanced functions. No remote control or AV cables are included.</p><h3>Specifications</h3><ul><li>Brand: Orion</li></ul>' });
  var orion = tr.planRow(orionLive, { sku: '2254-E2', prior: { title: 'Orion VVHS HQ VCR VR0211C Tested', description_html: '&lt;p&gt;The unit has been power-tested and confirmed to be fully functional, playing tapes as expected.&lt;/p&gt;' } });
  test('Orion row is the approved hand fix', !!orion && orion.group === 'manual' && /bring back the tested claim/.test(orion.label));
  test('Orion title gains Tested and stays within 80 characters', orion && orion.after.title === orionLive.title + ' Tested' && orion.after.title.length === 69);
  test('Orion condition description keeps the cosmetic note and adds the VHS line', orion && orion.after.conditionDescription === orionLive.conditionDescription + ' Tested and confirmed to play VHS tapes.');
  test('Orion testing notes say tested and plays VHS tapes', orion && orion.after.description.indexOf('The unit was tested and plays VHS tapes. No remote control or AV cables are included.') >= 0);
  test('Orion testing notes drop "No further testing was conducted to confirm playback"', orion && !/No further testing was conducted to confirm playback/.test(orion.after.description));
  test('Orion fix leaves the rest of the description alone', orion && orion.after.description.indexOf('<h3>Specifications</h3><ul><li>Brand: Orion</li></ul>') > 0 && orion.after.description.indexOf('<h3>Condition</h3><p>Minor scuffs.</p>') === 0);
  var orionSent = tr.fieldsToSend(orion.before, orion.after, orion.sendCondition);
  test('Orion sends exactly title, description, and condition description', Object.keys(orionSent).sort().join(',') === 'conditionDescription,description,title');
  var drifted = tr.planRow(Object.assign({}, orionLive, { description: '<h3>Testing Notes</h3><p>Something else.</p>' }), { sku: '2254-E2' });
  test('if the live sentence changed, the hand fix says so and does not guess', drifted && drifted.notes.some(function(n){ return /no longer has the sentence/.test(n); }) && drifted.after.description === drifted.before.description);
  var longTitle = 'Orion VR0211C VHS VCR Player Recorder Digital Auto Tracking HQ Extra Words Here';
  var tooLong = tr.planRow(Object.assign({}, orionLive, { title: longTitle }), { sku: '2254-E2' });
  test('"Tested" is not added when the title would pass 80 characters', tooLong && tooLong.after.title === longTitle && tooLong.notes.some(function(n){ return /does not fit/.test(n); }));

  // The request
  var xml = tr.reviseXml('800883713913', { title: 'A & B', conditionDescription: 'x<y', description: '<p>hi ]]> there</p>' });
  test('revise XML is a ReviseFixedPriceItem with the item id', /^<\?xml[^>]*\?><ReviseFixedPriceItemRequest\b/.test(xml) && /<ItemID>800883713913<\/ItemID>/.test(xml));
  test('revise XML carries only Title, Description, and ConditionDescription', !/<(ConditionID|StartPrice|BuyItNowPrice|Quantity|PictureDetails|ShippingDetails|ReturnPolicy|SellerProfiles|PrimaryCategory|ItemSpecifics|SKU)\b/.test(xml));
  test('revise XML escapes the title and condition text and protects the CDATA', /<Title>A &amp; B<\/Title>/.test(xml) && /<ConditionDescription>x&lt;y<\/ConditionDescription>/.test(xml) && xml.indexOf(']]]]><![CDATA[>') > 0);
  var onlyTitle = tr.reviseXml('1', { title: 'T' });
  test('a field that is not being changed is left out of the request', onlyTitle.indexOf('<Description>') < 0 && onlyTitle.indexOf('<ConditionDescription>') < 0);
  test('fields that match the live text are not sent', Object.keys(tr.fieldsToSend({ title: 'a', conditionDescription: 'b', description: 'c' }, { title: 'a', conditionDescription: 'b2', description: 'c' }, true)).join(',') === 'conditionDescription');

  // Validation
  test('validation refuses a price or photo field', /Only the title/.test(tr.validateFields({ title: 'x', price: 5 }, { conditionId: '3000' })) && /Only the title/.test(tr.validateFields({ pictureUrls: ['a'] }, {})));
  test('validation refuses a long title, an empty one, and a condition note on a New listing', /allows 80/.test(tr.validateFields({ title: new Array(83).join('a') }, {})) && /empty/.test(tr.validateFields({ title: ' ' }, {})) && /New listings/.test(tr.validateFields({ conditionDescription: 'x' }, { conditionId: '1000' })));
  test('validation accepts a normal edit', tr.validateFields({ title: 'Fine title', conditionDescription: 'Fine note.' }, { conditionId: '3000' }) === '');

  // Job runner with fake eBay
  function fake(script){
    var calls = [];
    var logs = [];
    var saves = { n: 0 };
    var records = [];
    var i = 0;
    return {
      calls: calls, logs: logs, records: records, saves: saves,
      deps: {
        limitText: 'limit',
        halted: function(){ return null; },
        asLimit: function(err, body){ return /<ErrorCode>518<\/ErrorCode>/.test(String(body || '')) ? { code: '518', resetAt: '2026-12-08T08:00:00.000Z' } : null; },
        send: function(row, cb){ calls.push(row.itemId); var s = script[i++] || 'ok'; if(s === 'ok') cb(null, 200, '<Ack>Success</Ack>'); else if(s === '518') cb(null, 200, '<Ack>Failure</Ack><Errors><ErrorCode>518</ErrorCode></Errors>'); else cb(null, 200, '<Ack>Failure</Ack><Errors><LongMessage>' + s + '</LongMessage></Errors>'); },
        readBack: function(row, cb){ cb(null, { title: row.fields.title || 'same', conditionDescription: 'stale', description: '' }); },
        updateRecords: function(row, by){ records.push(row.itemId + ':' + by); return { item: true, queue: 1, active: false }; },
        log: function(e){ logs.push(e); },
        save: function(){ saves.n++; }
      }
    };
  }
  function mkJob(n, extra){
    var rows = [];
    for(var k = 1; k <= n; k++) rows.push({ itemId: '8000000000' + k, sku: 'S' + k, title: 'T' + k, fields: { conditionDescription: 'after ' + k }, before: { title: 'T' + k, conditionDescription: 'before ' + k, description: '' }, group: 'working' });
    var job = tr.newJob({ by: 'Kendall (admin)', rows: rows, reserve: 5, verify: extra && extra.verify });
    job.status = 'running';
    return job;
  }
  function drive(job, f){
    var guard = 0;
    (function again(){
      tr.step(job, f.deps, function(delay){ if(delay != null && guard++ < 50) again(); });
    })();
  }
  var f1 = fake(['ok', 'ok', 'ok']); var j1 = mkJob(3); drive(j1, f1);
  test('a clean job sends each row once and finishes', f1.calls.length === 3 && j1.status === 'done' && tr.jobCounts(j1).ok === 3);
  test('each successful revise updates the app record, with who did it', f1.records.length === 3 && f1.records[0] === '80000000001:Kendall (admin)');
  test('each revise is logged with who, before, and after', f1.logs.length === 3 && f1.logs[0].by === 'Kendall (admin)' && f1.logs[0].before.conditionDescription === 'before 1' && f1.logs[0].after.conditionDescription === 'after 1' && f1.logs[0].sent.join() === 'conditionDescription' && f1.logs[0].ok === true && !!f1.logs[0].at);
  var f2 = fake(['ok', '518', 'ok']); var j2 = mkJob(4); drive(j2, f2);
  test('eBay 518 stops the job', j2.status === 'stopped-518' && f2.calls.length === 2);
  test('after 518 the rest stay waiting and nothing more is sent', tr.jobCounts(j2).ok === 1 && tr.jobCounts(j2).pending === 3 && tr.jobCounts(j2).failed === 0);
  test('518 records the reset time and a log line that nothing changed', j2.resetAt === '2026-12-08T08:00:00.000Z' && f2.logs[f2.logs.length - 1].ok === false && /518/.test(f2.logs[f2.logs.length - 1].error));
  test('resume is refused before the reset time and allowed after', tr.canResume(j2, Date.parse('2026-12-08T07:00:00.000Z')).ok === false && tr.canResume(j2, Date.parse('2026-12-08T08:00:01.000Z')).ok === true);
  var f2b = fake(['ok', 'ok', 'ok']); j2.status = 'running'; drive(j2, f2b);
  test('resume sends only the rows still waiting', f2b.calls.join() === '80000000002,80000000003,80000000004' && j2.status === 'done' && tr.jobCounts(j2).ok === 4);
  var f3 = fake(['No.', 'No.', 'No.', 'ok']); var j3 = mkJob(5); drive(j3, f3);
  test('three failures in a row stop the job and keep the rest waiting', j3.status === 'stopped-errors' && tr.jobCounts(j3).failed === 3 && tr.jobCounts(j3).pending === 2 && f3.calls.length === 3);
  var f4 = fake(['Title cannot be changed.', 'ok']); var j4 = mkJob(2); drive(j4, f4);
  test('one rejected listing does not stop the others, and its text is not recorded', j4.status === 'done-with-errors' && j4.rows[0].status === 'failed' && /Title cannot/.test(j4.rows[0].error) && f4.records.length === 1);
  var f5 = fake([]); var j5 = mkJob(2); j5.rows[0].sku = '3099-B1'; drive(j5, f5);
  test('a protected SKU is never sent even if it reaches the job', f5.calls.indexOf('80000000001') < 0 && j5.rows[0].status === 'failed' && f5.calls.length === 1);
  var f6 = fake(['ok', 'ok']); var j6 = mkJob(2); j6.stopRequested = true; drive(j6, f6);
  test('stop prevents the next send and keeps rows waiting', j6.status === 'stopped-manual' && f6.calls.length === 0 && tr.jobCounts(j6).pending === 2);
  var f7 = fake(['ok']); var j7 = mkJob(1, { verify: true }); j7.rows[0].fields = { title: 'New T', conditionDescription: 'after 1' }; drive(j7, f7);
  test('read-back that does not show the new text is flagged, not hidden', j7.rows[0].status === 'ok' && j7.rows[0].verified === false && /condition description/.test(j7.rows[0].error));
  var hold = fake(['ok']); hold.deps.halted = function(){ return { resetAt: '2026-12-08T08:00:00.000Z' }; }; var j8 = mkJob(2); drive(j8, hold);
  test('an eBay halt already in effect stops before any send', j8.status === 'stopped-518' && hold.calls.length === 0);
  var f9 = fake([]); f9.deps.send = function(row, cb){ var e = new Error('x'); e.noToken = true; cb(e, 0, ''); }; var j9 = mkJob(1); drive(j9, f9);
  test('a missing eBay connection stops the job without marking the row failed', j9.status === 'stopped-errors' && j9.rows[0].status === 'pending');

  // Keeping records in step
  var rec = { listing: { title: 'old', condition_box: 'oldc', description_html: '<p>old</p>' } };
  tr.applyToListingRecord(rec, { title: 'new', conditionDescription: 'newc' }, 'Kendall (admin)', '2026-12-07T00:00:00Z');
  test('the item record takes the new title and condition text and keeps the old description', rec.listing.title === 'new' && rec.listing.condition_box === 'newc' && rec.listing.description_html === '<p>old</p>' && rec.text_revised.by === 'Kendall (admin)');
  var q = { improved: { title: 'old', condition_box: 'oldc', description_html: '<p>old</p>' } };
  tr.applyToQueueEntry(q, { description: '<p>new</p>' }, 'K', 'now');
  test('the refresh queue entry takes the new description', q.improved.description_html === '<p>new</p>' && q.improved.title === 'old' && q.text_revised.fields.join() === 'description');
  var act = { items: [{ itemId: '1', title: 'old' }, { itemId: '2', title: 'keep' }] };
  test('the active list takes the new title for that item only', tr.applyToActiveList(act, '1', 'new') === true && act.items[0].title === 'new' && act.items[1].title === 'keep');

  // Dry-run seed and server wiring
  var seed = tr.seedItems();
  test("tonight's list has 94 listings and neither protected SKU", seed.length === 94 && !seed.some(function(s){ return tr.isProtectedSku(s.sku); }));
  test("tonight's list includes the Orion, 3137, and the as-is items", ['2254-E2', '3137', '3155-F4', '3156-F4', '3157-F4', '3158-C2', '3160-C3', '3127-G2', '3132-D3', '3135-C4', '3146-D3', '3149-G4'].every(function(s){ return seed.some(function(x){ return x.sku === s; }); }));
  test('the page and its API are admin-only, not backup-token routes', access.isAdminOnly('GET', '/revise-text') && access.isAdminOnly('POST', '/api/text-revise/apply') && access.isAdminOnly('GET', '/api/text-revise/state') && access.isAdminOnly('POST', '/api/text-revise/resume') && !access.isPublicPath('POST', '/api/text-revise/apply') && !access.isPublicPath('GET', '/revise-text'));
  var src = fs.readFileSync(serverFile, 'utf8');
  var from = src.indexOf('// ---- Revise listing text (admin only) ----');
  var to = src.indexOf('var conditionFixBusy = false;');
  var block = src.slice(from, to);
  test('the revise code is admin-checked inside the handler', /req\.xrtRole !== 'admin'/.test(block) && block.indexOf('buddyAuth') < 0);
  test('the revise code uses ReviseFixedPriceItem only', /ReviseFixedPriceItem/.test(block) && !/'ReviseItem'/.test(block) && !/AddItem|EndItem|RelistItem|ReviseInventoryStatus/.test(block));
  test('the revise code never touches price, photos, or quantity', !/StartPrice|PictureDetails|revisePicturesXml|revisePriceXml|ConditionID/.test(block));
  test('the apply route needs the confirm word, a name, and a fresh preview', /Type ' \+ textRevisePolicy\.CONFIRM_WORD/.test(block) && /so the log shows who did it/.test(block) && /more than 24 hours old/.test(block));
  test('the apply route rechecks the room left before it sends', /ensureRoom\(\{ aggregate: rows\.length/.test(block));
  test('a successful revise updates item records, the refresh queue, and the active list', /applyToListingRecord/.test(block) && /applyToQueueEntry/.test(block) && /applyToActiveList/.test(block));
  test('the page is linked from Settings and the listings header for admins', /link\('\/revise-text', 'Revise listing text'\)/.test(fs.readFileSync('./xrt-seller-ops.js', 'utf8')) && /href="\/revise-text"/.test(src));
})();

section('PHOTO CHECK GALLERY URL FIX (DEC 8)');
(function(){
  var ops = require('./xrt-seller-ops');
  function activeXml(items){
    return '<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult>' + items + '</ActiveList></GetMyeBaySellingResponse>';
  }
  function activeItem(id, sku, pics, start){
    return '<Item><ItemID>' + id + '</ItemID><SKU>' + sku + '</SKU><Title>T ' + sku + '</Title>' + (pics || '') + '<StartTime>' + (start || '2026-12-05T00:00:00.000Z') + '</StartTime></Item>';
  }
  var GAL_EBAY = '<PictureDetails><GalleryURL>https://i.ebayimg.com/images/g/abcAAOSw/s-l140.jpg</GalleryURL></PictureDetails>';
  var GAL_APP = '<PictureDetails><GalleryURL>https://xrt-scanner.onrender.com/api/photo/3092/1</GalleryURL></PictureDetails>';
  function getItemXml(id, sku, pics){
    return '<GetItemResponse><Ack>Success</Ack><Item><ItemID>' + id + '</ItemID><SKU>' + sku + '</SKU><Title>T</Title>' + pics + '</Item></GetItemResponse>';
  }
  function client(active, getItems, seen){
    return { trading: function(name, xml, cb){
      seen.push(name + ':' + ((String(xml).match(/<ItemID>([^<]*)<\/ItemID>/) || [])[1] || ''));
      if(name === 'GetMyeBaySelling'){ cb(null, 200, active); return; }
      var id = (String(xml).match(/<ItemID>([^<]*)<\/ItemID>/) || [])[1];
      var body = getItems[id];
      if(body === undefined){ cb(new Error('unexpected GetItem ' + id)); return; }
      cb(null, 200, body);
    }};
  }

  // 1. GalleryURL-only active-list entries
  var g = ops.parseActiveXml(activeXml(activeItem('1', '3155-F4', GAL_EBAY) + activeItem('2', '3092', GAL_APP) + activeItem('3', '3000', '<PictureDetails></PictureDetails>')));
  test('a GalleryURL on eBay in the selling list means the listing has eBay photos', g.items[0].picturesKnown === true && g.items[0].pictures.kind === 'ebay-hosted' && g.items[0].pictures.source === 'gallery-url');
  test('an eBay gallery is not flagged "no pictures" (the false positive)', ops.photoFlagReason(g.items[0].pictures) === '');
  test('a GalleryURL that is a private /api/photo link is flagged', g.items[1].picturesKnown === true && g.items[1].pictures.kind === 'private-app-url' && ops.photoFlagReason(g.items[1].pictures) === 'picture URL is not hosted on eBay');
  test('an empty PictureDetails block is not trusted, so GetItem is used', !g.items[2].picturesKnown);

  var seen = [];
  var act = activeXml(
    activeItem('11', '3155-F4', GAL_EBAY) +
    activeItem('12', '3092', GAL_APP) +
    activeItem('13', '3093', GAL_APP) +
    activeItem('14', '3127-G2', '<PictureDetails></PictureDetails>') +
    activeItem('15', '3091-F2', '')
  );
  ops.pullPhotoCheck(client(act, {
    '14': getItemXml('14', '3127-G2', '<PictureDetails><PictureURL>https://i.ebayimg.com/00/s/x/z/a/$_1.JPG</PictureURL></PictureDetails>'),
    '15': getItemXml('15', '3091-F2', '')
  }, seen), function(err, result){
    var flagged = (result.flagged || []).map(function(r){ return r.sku; }).sort().join(',');
    var getItems = seen.filter(function(l){ return l.indexOf('GetItem:') === 0; }).sort().join(',');
    test('scan flags only the private-link listings and the one with no photos', !err && flagged === '3091-F2,3092,3093');
    test('scan does not spend GetItem on listings whose gallery is known', getItems === 'GetItem:14,GetItem:15');
    var described = ops.describePhotoFlags(result.flagged, function(row){ return { photosOnDisk: row.sku === '3091-F2' ? 0 : 5, itemId: row.itemId }; });
    var fix = described.filter(function(r){ return r.wouldRevisePictures; }).map(function(r){ return r.sku; }).sort().join(',');
    test('the repair offer is the private-link listings that have photos on disk', fix === '3092,3093');
  }, { all: true });

  // 2. Repair plan skips eBay-hosted
  var plan = ops.planPictureRepair([
    { sku: '3155-F4', itemId: '1', photosOnDisk: 8, pictures: { kind: 'ebay-hosted', count: 8, hosted: 8 } },
    { sku: '3127-G2', itemId: '2', photosOnDisk: 8, pictures: 'ebay-hosted' },
    { sku: '3092', itemId: '3', photosOnDisk: 11, pictures: { kind: 'private-app-url', count: 11, hosted: 0 } },
    { sku: '3093', itemId: '4', photosOnDisk: 8, pictures: 'private-app-url' },
    { sku: '3001', itemId: '5', photosOnDisk: 3, pictures: { kind: 'none', count: 0 } },
    { sku: '3091-F2', itemId: '6', photosOnDisk: 0, pictures: { kind: 'none', count: 0 } },
    { sku: '3099-B1', itemId: '7', photosOnDisk: 3, pictures: { kind: 'private-app-url', count: 1 } },
    { sku: '3100-B1', itemId: '8', photosOnDisk: 3, pictures: { kind: 'none', count: 0 } }
  ]);
  function bySku(s){ return plan.filter(function(r){ return r.sku === s; })[0]; }
  test('repair skips a listing whose live pictures are eBay-hosted', bySku('3155-F4').wouldRevisePictures === false && /already shows photos/.test(bySku('3155-F4').skip));
  test('repair skips eBay-hosted even when the picture kind is stored as text', bySku('3127-G2').wouldRevisePictures === false);
  test('repair offers private /api/photo listings', bySku('3092').wouldRevisePictures === true && bySku('3093').wouldRevisePictures === true);
  test('repair offers a listing with no pictures that has photos on disk', bySku('3001').wouldRevisePictures === true);
  test('a listing with no pictures and no photos on disk is not offered', bySku('3091-F2').wouldRevisePictures === false);
  test('3099-B1 and 3100-B1 are still left alone', bySku('3099-B1').wouldRevisePictures === false && bySku('3100-B1').wouldRevisePictures === false && /left alone/.test(bySku('3099-B1').skip));
  var dflag = ops.describePhotoFlags([{ sku: '3155-F4', itemId: '1', reason: 'no pictures', pictures: 'ebay-hosted', count: 1 }], function(){ return { photosOnDisk: 8, itemId: '1' }; });
  test('the check result carries the picture kind through to the repair decision', dflag[0].wouldRevisePictures === false);

  // 3. Also these SKUs: item id lookup and missing names
  var items = [
    { sku: '3101', itemId: '800000000001', startTime: '2026-12-05T00:00:00.000Z' },
    { sku: '2892-H3', itemId: '800982302674', startTime: '2025-01-01T00:00:00.000Z' }
  ];
  var now = Date.parse('2026-12-08T12:00:00.000Z');
  var byId = ops.selectPhotoScope(items, { days: 14, skus: ['800982302674'] }, now).map(function(i){ return i.sku; }).sort().join(',');
  test('typing an eBay item id in "Also these SKUs" adds that older listing', byId === '2892-H3,3101');
  var seen2 = [];
  ops.pullPhotoCheck(client(activeXml(activeItem('21', '3101', GAL_EBAY)), {}, seen2), function(err, result){
    test('a typed SKU that is not an active listing is reported, not dropped', !err && result.unchecked.length === 1 && result.unchecked[0].sku === '7777' && /Not found among active/.test(result.unchecked[0].note));
  }, { days: 14, skus: ['7777'] });
})();

section('SOLD COMPS, STICKERS, SEALED ACCESSORIES, BUNDLE CATEGORY');
(function(){
  var pricing = require('./xrt-pricing');
  var cond = require('./xrt-condition');
  var now = Date.parse('2026-12-09T18:00:00.000Z');
  var projectorSolds = [
    { title: 'Epson PowerLite 1776W Projector', url: 'https://www.ebay.com/itm/111', soldDate: '2026-11-02', price: 179.99, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Epson PowerLite 1776W', url: 'https://www.ebay.com/itm/222', soldDate: '2026-09-16', price: 130, shipping: 10, condition: 'Used', conditionId: '3000' },
    { title: 'Epson PowerLite 1776W Brand New', url: 'https://www.ebay.com/itm/333', soldDate: '2026-11-01', price: 400, freeShipping: true, condition: 'New', conditionId: '1000' },
    { title: 'Epson PowerLite 1785W', url: 'https://www.ebay.com/itm/444', soldDate: '2026-11-01', price: 90, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Epson PowerLite 1776W old sale', url: 'https://www.ebay.com/itm/555', soldDate: '2025-01-01', price: 40, freeShipping: true, condition: 'Used', conditionId: '3000' }
  ];
  var grounded = pricing.groundPrice({
    aiPrice: 215, conditionId: 3000, identityTokens: ['1776w'], solds: projectorSolds, activeNew: [], now: now
  });
  test('projector suggestion stays at or below the highest 90-day used sold', grounded.suggested_price <= 179.99 && grounded.suggested_price < 215 && grounded.ceiling === 179.99);
  test('projector price uses the two relevant solds, shipping included', grounded.sold_comps.length === 2 && grounded.sold_comps.some(function(c){ return c.total === 179.99 && c.url.indexOf('/itm/111') > 0; }) && grounded.sold_comps.some(function(c){ return c.total === 140; }));
  test('Quest 2 is an identity token even though the 2 is its own word', pricing.identityTokens({ listing: { title: 'Oculus Quest 2 Touch Controllers', item_specifics: {} }, visionData: {} }).indexOf('quest2') >= 0);
  test('a new sold and a different model do not set the used price', grounded.price_basis === 'sold_median' && grounded.price_confidence === 'ok');
  var parts = pricing.groundPrice({
    aiPrice: 139.99, conditionId: 7000, parts: true, identityTokens: ['qxi7000'], now: now,
    solds: [{ title: 'Quixant QXi-7000 working', url: 'https://www.ebay.com/itm/777', soldDate: '2026-11-01', price: 200, freeShipping: true, condition: 'Used', conditionId: '3000' }]
  });
  test('for-parts price is below the working sold', parts.suggested_price < 200 && parts.suggested_price > 0 && parts.price_basis === 'parts_below_working');
  var capped = pricing.groundPrice({
    aiPrice: 100, conditionId: 3000, identityTokens: ['rc2000a'], solds: [], now: now,
    activeNew: [{ title: 'Research Concepts RC2000A New', url: 'https://www.ebay.com/itm/888', price: 80, freeShipping: true, condition: 'New', conditionId: '1000' }]
  });
  test('no solds keeps the model estimate and does not drop to a lower new ask', capped.suggested_price === 100 && capped.price_confidence === 'low' && capped.no_sold_data === true && !(capped.avg_sold_price > 0) && !(capped.ceiling > 0 && capped.ceiling < capped.suggested_price));
  var askCap = pricing.groundPrice({
    aiPrice: 215, conditionId: 3000, identityTokens: ['1776w'], solds: [], now: now,
    activeNew: [],
    activeUsed: [{ title: 'Epson PowerLite 1776W', price: 159.89, freeShipping: true, condition: 'Used', conditionId: '3000' }]
  });
  test('when sold comps cannot be read, a lower used ask does not pull the price down', askCap.suggested_price === 215 && askCap.price_confidence === 'low' && askCap.no_sold_data === true && askCap.used_comps.some(function(c){ return c.total === 159.89 && /1776W/.test(c.title); }));
  var underNew = pricing.groundPrice({
    aiPrice: 50, conditionId: 3000, identityTokens: ['rc2000a'], solds: [], now: now,
    activeNew: [{ title: 'Research Concepts RC2000A New', price: 80, freeShipping: true, condition: 'New', conditionId: '1000' }]
  });
  test('an AI price already under the new listing is kept and flagged', underNew.suggested_price === 50 && underNew.price_confidence === 'low');
  var held = { suggested_price: 250, comp_ceiling: 179.99, price_note: 'Median.' };
  pricing.enforceCeiling(held);
  test('a later rule cannot raise the price above the highest sold', held.suggested_price === 179.99);
  var override = pricing.groundPrice({ aiPrice: 215, overridePrice: 250, conditionId: 3000, solds: projectorSolds, identityTokens: ['1776w'], now: now });
  test('a person override is not capped', override.suggested_price === 250 && override.price_confidence === 'override');
  var html = [
    '<li class="s-card">',
    '<a href="https://www.ebay.com/itm/111?hash=item">',
    '<div class="s-card__title">Epson PowerLite 1776W Projector</div>',
    '<span class="s-card__price">$179.99</span>',
    '<span class="s-card__shipping">Free shipping</span>',
    '<span class="s-card__caption">Sold Nov 2, 2026</span>',
    'Pre-Owned',
    '</li>'
  ].join('');
  var parsed = pricing.parseSoldSearchHtml(html);
  test('sold search HTML keeps the link, date, and shipping-inclusive price', parsed.length === 1 && parsed[0].price === 179.99 && parsed[0].freeShipping === true && parsed[0].url.indexOf('/itm/111') > 0 && /Nov 2, 2026/.test(parsed[0].soldDate));
  var insights = pricing.parseInsightsSales({ itemSales: [{ title: 'Epson PowerLite 1776W', itemId: 'v1|222|0', itemWebUrl: 'https://www.ebay.com/itm/222', lastSoldDate: '2026-09-16T00:00:00.000Z', price: { value: '130.00' }, shippingCost: { value: '10.00' }, condition: 'Used', conditionId: '3000' }] });
  test('Marketplace Insights rows become comps with shipping', insights[0].price === 130 && insights[0].shipping === 10 && insights[0].url === 'https://www.ebay.com/itm/222');
  var card = pricing.compsHtml({ price_confidence: 'low', sold_comps: [], new_comps: [{ title: 'New unit', url: 'https://www.ebay.com/itm/9', total: 80, price: 80, shipping: 0 }] });
  test('the draft shows a low-confidence flag and the new-listing link', /Low confidence/.test(card) && card.indexOf('https://www.ebay.com/itm/9') > 0);
  var dirty = '<p>The case is scuffed. A sticker labeled 3172 is on the side.</p><p>SKU 3172.</p>';
  var clean = pricing.stripInventoryStickers(dirty);
  test('inventory stickers and internal SKUs are removed from buyer text', !/sticker labeled/i.test(clean) && !/\bSKU\s*3172\b/.test(clean) && /scuffed/.test(clean));
  test('whole-item new old stock is still sealed', cond.resolveCondition({ notes: 'new old stock. Box has wear.' }).pack.sealed === true);
  test('a sport kit that is new old stock does not seal the bundle', cond.resolveCondition({ notes: 'used Wii console bundle. Sport kit Pro new old stock' }).pack.sealed === false);
  var wii = { listing: { title: 'Nintendo Wii RVL-001 Console Bundle Remotes Charging Station & Sealed', condition_box: 'Factory sealed. New old stock.', description_html: '<p>Sport kit is new old stock.</p>', condition_id: 3000 }, meta: { grade: 'B', grade_explicit: true, notes: 'used console. Sport kit Pro new old stock', voice_transcript: 'used console. Sport kit Pro new old stock' } };
  cond.applyRecord(wii);
  test('a used Wii bundle does not say Sealed in the title or condition', wii.listing.condition_id === 3000 && !/\bsealed\b/i.test(wii.listing.title) && !/\bsealed\b/i.test(wii.listing.condition_box));
  test('bundle category query is the console, not the accessory type', pricing.mainDeviceQuery({ brand: 'Nintendo', model: 'RVL-001', product_type: 'Home Console', title: 'Nintendo Wii RVL-001 Console Bundle Remotes & Sealed' }) === 'Nintendo Wii console');
  test('an accessory category is rejected for a console query', pricing.accessoryMismatch('Nintendo Wii console', 'Smart Speaker Accessories') === true && pricing.accessoryMismatch('Zebra P4T Label Printer', 'Label/Thermal Printers') === false);
  test('comps lookup is wired into voice, regenerate, and batch saves', has('function applySoldComps(') && has('applySoldComps(record, function(){') && has('applySoldComps(result, function(){'));
  test('each comps source is logged and the startup log does not print the App ID', has('[COMPS]') && has('source=') && has('blocked=') && has('function safeCompError(') && !has('EBAY_APP_ID raw value'));
  test('a failed leaf check does not throw away a known category', has("if(isLeaf !== false)") && has('leaf check inconclusive'));
  var lotRecord = { listing: { is_lot: true, lot_quantity: 5, title: 'Lot of 5 Dell WD19TB Dock', item_specifics: { Brand: 'Dell', Model: 'WD19TB' } }, visionData: {} };
  var lotQueries = pricing.compSearchQueries(lotRecord);
  test('a lot searches sold comps for the lot and for one unit', lotQueries.length === 2 && lotQueries[0].kind === 'lot' && lotQueries[0].q === 'lot of 5 Dell WD19TB' && lotQueries[1].kind === 'single' && lotQueries[1].q === 'Dell WD19TB');
  var singleSolds = [
    { title: 'Dell WD19TB Dock', url: 'https://www.ebay.com/itm/901', soldDate: '2026-11-02', price: 40, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Dell WD19TB Docking Station', url: 'https://www.ebay.com/itm/902', soldDate: '2026-10-02', price: 50, shipping: 0, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Dell WD19TB', url: 'https://www.ebay.com/itm/903', soldDate: '2026-09-20', price: 80, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Lot of 2 Dell WD19TB', url: 'https://www.ebay.com/itm/904', soldDate: '2026-11-01', price: 70, freeShipping: true, condition: 'Used', conditionId: '3000' }
  ];
  var fromSingles = pricing.groundPrice({ aiPrice: 133, conditionId: 3000, isLot: true, lotQty: 5, identityTokens: ['wd19tb'], solds: singleSolds, now: now });
  test('a lot with no matching lot solds uses per-unit median times N, 10% off', fromSingles.price_basis === 'unit_x_lot' && fromSingles.suggested_price === 225 && fromSingles.suggested_price <= 80 * 5 && fromSingles.sold_comps.length === 3);
  var lotCard = pricing.compsHtml(fromSingles.sold_comps ? { price_basis: fromSingles.price_basis, sold_comps: fromSingles.sold_comps, price_confidence: 'ok' } : {});
  test('the draft says the lot basis in Sold comps used', /Sold comps used/.test(lotCard) && /per-unit solds/.test(lotCard) && /10% lot discount/.test(lotCard));
  var withLot = singleSolds.concat([{ title: 'Lot of 5 Dell WD19TB Docks', url: 'https://www.ebay.com/itm/905', soldDate: '2026-11-08', price: 180, shipping: 20, condition: 'Used', conditionId: '3000' }]);
  var fromLots = pricing.groundPrice({ aiPrice: 133, conditionId: 3000, isLot: true, lotQty: 5, identityTokens: ['wd19tb'], solds: withLot, now: now });
  test('matching lot solds are used instead of single times N', fromLots.price_basis === 'lot_comps' && fromLots.suggested_price === 200 && fromLots.sold_comps.length === 1 && fromLots.suggested_price <= 200);
  var lotBasisCard = pricing.compsHtml({ price_basis: 'lot_comps', price_confidence: 'ok', sold_comps: fromLots.sold_comps });
  test('lot solds name that basis on the draft', /Basis: lot solds/.test(lotBasisCard));
  test('a sold page 403 is a block, not an empty search', pricing.soldPageBlock(403, '<title>Error Page | eBay</title>') === 'http_403' && pricing.soldPageEmptyKind(403, '<title>Error Page | eBay</title>', 0) === 'blocked');
  test('a captcha page is a block even when the status is 200', pricing.soldPageBlock(200, '<html>Pardon Our Interruption</html>') === 'captcha');
  test('a clean empty sold page is no sales, and a blocked lookup is not', pricing.lookupReason([{ source: 'insights', status: 200, results: 0, emptyKind: 'no_sales', blocked: '' }]) === 'no_sales_found' && pricing.lookupReason([{ source: 'insights', status: 403, results: 0, blocked: 'http_403' }, { source: 'soldpage', status: 403, results: 0, blocked: 'http_403', emptyKind: 'blocked' }]) === 'sold_lookup_blocked');
  var blockedPrice = pricing.groundPrice({ aiPrice: 133, conditionId: 3000, identityTokens: ['wd19tb'], solds: [], lookup: { reason: 'sold_lookup_blocked', blocked: true }, now: now });
  var blockedCard = pricing.compsHtml({ price_confidence: blockedPrice.price_confidence, comps_reason: blockedPrice.comps_reason, sold_comps: [], price_note: blockedPrice.price_note });
  test('a blocked sold lookup is labeled on the draft and does not claim there were no sales', blockedPrice.comps_reason === 'sold_lookup_blocked' && /Sold lookup blocked/.test(blockedPrice.price_note) && /Sold lookup blocked/.test(blockedCard) && !/No sales found/.test(blockedCard));
  var nonePrice = pricing.groundPrice({ aiPrice: 133, conditionId: 3000, identityTokens: ['wd19tb'], solds: [], lookup: { reason: 'no_sales_found' }, rawSoldCount: 0, now: now });
  var noneCard = pricing.compsHtml({ price_confidence: 'low', comps_reason: nonePrice.comps_reason, sold_comps: [] });
  test('a real empty sold search says no sales found', nonePrice.comps_reason === 'no_sales_found' && /No sales found/.test(nonePrice.price_note) && /No sales found/.test(noneCard));
  test('browse comps are not sorted cheapest-first', has('/buy/browse/v1/item_summary/search?q=') && !has('sort=price'));
  test('a plain dock title is not an accessory and a fan for that dock is', pricing.isAccessoryTitle('Dell WD19S Docking Station 130W', ['wd19s']) === false && pricing.isAccessoryTitle('Cooling Fan for Dell WD19S Dock', ['wd19s']) === true && pricing.isAccessoryTitle('Dell WD19S 180W Power Supply', ['wd19s']) === true);
  var dockNew = [
    { title: 'Cooling Fan for Dell WD19S Dock', url: 'https://www.ebay.com/itm/31931', price: 12.95, freeShipping: true, condition: 'New', conditionId: '1000' },
    { title: 'USB Cable for Dell WD19S', url: 'https://www.ebay.com/itm/31932', price: 8.99, freeShipping: true, condition: 'New', conditionId: '1000' },
    { title: 'Dell WD19S Dock Cover Case', url: 'https://www.ebay.com/itm/31933', price: 14.5, freeShipping: true, condition: 'New', conditionId: '1000' },
    { title: 'Desk Mount for Dell WD19S Docking Station', url: 'https://www.ebay.com/itm/31934', price: 18, freeShipping: true, condition: 'New', conditionId: '1000' }
  ];
  var dockUsed = [
    { title: 'Replacement Cooling Fan WD19S', url: 'https://www.ebay.com/itm/31935', price: 11, freeShipping: true, condition: 'Used', conditionId: '3000' },
    { title: 'Dell WD19S Docking Station 130W', url: 'https://www.ebay.com/itm/31936', price: 89, freeShipping: true, condition: 'Used', conditionId: '3000' }
  ];
  var dockPrice = pricing.groundPrice({
    aiPrice: 12.95, unitMedian: 75, conditionId: 3000, identityTokens: ['wd19s'], solds: [],
    activeNew: dockNew, activeUsed: dockUsed, lookup: { reason: 'sold_lookup_blocked' }, now: now
  });
  test('WD19S accessories do not replace the $75 model estimate', dockPrice.suggested_price === 75 && dockPrice.price_basis === 'no_solds' && dockPrice.price_confidence === 'low' && dockPrice.no_sold_data === true && !(dockPrice.avg_sold_price > 0) && !(dockPrice.price_low > 0) && !(dockPrice.price_high > 0) && !(dockPrice.ceiling > 0 && dockPrice.ceiling < 75));
  test('accessory titles are stored and a real dock ask is not the price', dockPrice.active_comps.some(function(c){ return /Cooling Fan for Dell WD19S/.test(c.title) && c.reject === 'accessory'; }) && dockPrice.active_comps.some(function(c){ return /USB Cable/.test(c.title); }) && dockPrice.active_comps.some(function(c){ return /Cover Case/.test(c.title); }) && dockPrice.active_comps.some(function(c){ return /Desk Mount/.test(c.title); }) && dockPrice.used_comps.some(function(c){ return /Docking Station 130W/.test(c.title) && c.total === 89; }) && dockPrice.suggested_price !== 12.95);
  var dockRecord = { listing: { title: 'Dell WD19S Dock', suggested_price: 12.95, avg_sold_price: 12.95, price_low: 12.95, price_high: 12.95, unit_median_price: 75, condition_id: 3000, item_specifics: { Model: 'WD19S' } }, meta: {}, visionData: {} };
  pricing.applyGroundedPrice(dockRecord, { sold: [], activeNew: dockNew, activeUsed: dockUsed, lookup: { reason: 'sold_lookup_blocked' } }, now);
  test('saved listing keeps the model price, comp titles, and no fake sold range', dockRecord.listing.suggested_price === 75 && dockRecord.listing.model_estimate === 75 && dockRecord.listing.no_sold_data === true && dockRecord.listing.avg_sold_price == null && dockRecord.listing.price_low == null && dockRecord.listing.price_high == null && dockRecord.listing.price_basis === 'no_solds' && dockRecord.listing.active_comps.length >= 5 && dockRecord.listing.price_is_fallback !== false);
  var cordLot = pricing.groundPrice({
    aiPrice: 15.99, lotCompMedian: 180, isLot: true, lotQty: 9, conditionId: 3000, identityTokens: ['cp8841'], solds: [],
    activeNew: [{ title: 'Lot of 5 Handset Cords for Cisco CP-8841 IP Phone', url: 'https://www.ebay.com/itm/31901', price: 15.99, freeShipping: true, condition: 'New', conditionId: '1000' }],
    lookup: { reason: 'sold_lookup_blocked' }, now: now
  });
  test('a handset-cord pack does not price a lot of 9 phones', cordLot.suggested_price === pricing.modelEstimate({ isLot: true, lotQty: 9, lotCompMedian: 180 }) && cordLot.suggested_price === 171 && cordLot.suggested_price !== 15.99 && cordLot.active_comps.some(function(c){ return /Handset Cords/.test(c.title) && c.reject === 'accessory'; }));
  var sealedLot = pricing.groundPrice({
    aiPrice: 75, lotCompMedian: 904.95, unitMedian: 75, isLot: true, lotQty: 5, conditionId: 1000, sealed: true, identityTokens: ['wd19s'], solds: [],
    activeUsed: [
      { title: 'Dell WD19S Docking Station', url: 'https://www.ebay.com/itm/31911', price: 75, freeShipping: true, condition: 'Used', conditionId: '3000' },
      { title: 'Lot of 5 Dell WD19S Docks Used', url: 'https://www.ebay.com/itm/31912', price: 400, freeShipping: true, condition: 'Used', conditionId: '3000' }
    ],
    lookup: { reason: 'sold_lookup_blocked' }, now: now
  });
  test('a sealed lot of 5 stays on the lot median, not a single used $75 ask', sealedLot.suggested_price === pricing.modelEstimate({ isLot: true, lotQty: 5, lotCompMedian: 904.95 }) && sealedLot.suggested_price === 859.7 && sealedLot.suggested_price !== 75 && sealedLot.active_comps.some(function(c){ return c.title === 'Dell WD19S Docking Station' && c.total === 75 && c.reject === 'lot_size'; }) && sealedLot.active_comps.some(function(c){ return /Lot of 5/.test(c.title) && c.reject === 'used_on_new'; }) && !(sealedLot.ceiling > 0 && sealedLot.ceiling < sealedLot.suggested_price));
  var switchPrice = pricing.groundPrice({
    aiPrice: 17.09, unitMedian: 110, conditionId: 3000, identityTokens: ['c2960'], solds: [],
    activeNew: [
      { title: 'AC Power Cord for Cisco C2960 Switch', price: 9.95, freeShipping: true, condition: 'New', conditionId: '1000' },
      { title: 'Mounting Bracket for Cisco C2960', price: 17.09, freeShipping: true, condition: 'New', conditionId: '1000' }
    ],
    now: now
  });
  test('switch cords and a bracket do not replace the model estimate', switchPrice.suggested_price === 110 && switchPrice.active_comps.length === 2 && switchPrice.active_comps.every(function(c){ return c.reject === 'accessory'; }));
})();

section('SHIPPING POLICY FROM WEIGHT');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if(s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s2; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var box = {};
    var code = ex('shippingPolicyIdForOz') + '\n' + ex('shippingPolicyName') + '\n'
      + ex('formatBoxTriple') + '\n' + ex('parseBoxSpec') + '\n' + ex('effectivePackage') + '\n'
      + ex('xmlEscape') + '\n' + ex('cdataSafe') + '\n' + ex('estimateShipCost') + '\n'
      + ex('sanitizeSpecificValue') + '\n' + ex('stripExternalLinks') + '\n' + ex('splitToLimit') + '\n' + ex('trimAspects') + '\n'
      + ex('buildItemSpecificsXml') + '\n' + ex('conditionIdForCategory') + '\n' + ex('dropPlaceholderSpecifics') + '\n' + ex('buildAddItemXml') + '\n'
      + 'box.pkg = effectivePackage; box.xml = buildAddItemXml; box.id = shippingPolicyIdForOz; box.name = shippingPolicyName;';
    var logs = [];
    var prev = console.log;
    console.log = function(){ logs.push(Array.prototype.join.call(arguments, ' ')); };
    eval(code);
    console.log = prev;
    var GA = '272423749015', FEDEX = '272434338015', HEAVY = '272360974015';
    test('bands are 6 lb and 20 lb packed, with the saved policy names', box.id(96) === Number(GA) && box.id(97) === Number(FEDEX) && box.id(240) === Number(FEDEX) && box.id(241) === Number(FEDEX) && box.id(320) === Number(FEDEX) && box.id(321) === Number(HEAVY) && box.name(GA) === 'GA 6lbs or less' && box.name(FEDEX) === 'FedEx 6lbs or more' && box.name(HEAVY) === 'Heavy Calculated');
    var policies = { fulfillment_id: HEAVY, payment_id: 'P1', return_id: 'R1', shipping_map: {} };
    function xmlOf(rec){
      logs.length = 0;
      var prev2 = console.log;
      console.log = function(){ logs.push(Array.prototype.join.call(arguments, ' ')); };
      var xml;
      try { xml = box.xml(rec, { policies: policies, categoryId: 177, conditionId: 3000 }); }
      finally { console.log = prev2; }
      return xml;
    }
    function shipId(xml){ return (xml.match(/<ShippingProfileID>([^<]*)<\/ShippingProfileID>/) || [])[1] || ''; }
    var noTier = { sku: '0735', meta: { grade: 'B' }, listing: { title: 'Light item', suggested_price: 20, custom_sku: '0735', listed_weight: 2, listed_weight_unit: 'lbs', item_specifics: { Brand: 'Acme' } } };
    var noTierXml = xmlOf(noTier);
    test('a draft with no shipping tier does not use the account first policy', shipId(noTierXml) === GA && shipId(noTierXml) !== HEAVY && /because /.test(logs.join('\n')) && /GA 6lbs or less/.test(logs.join('\n')));
    var stale = { sku: '2297-E1', meta: { grade: 'B' }, shipping_tier: { rawLbs: 3, rawOz: 0, finalLbs: 4, finalOz: 0, boxSize: '12x10x8', shippingPolicyId: Number(HEAVY) }, listing: { title: 'Stale heavy', suggested_price: 20, custom_sku: '2297-E1', shipping_policy: 'Heavy Calculated', item_specifics: {} } };
    var staleXml = xmlOf(stale);
    test('a saved Heavy id is ignored when the item weight is 3 lb', shipId(staleXml) === GA && /scale 3 lb 0 oz/.test(logs.join('\n')));
    var six = { sku: '6', meta: { grade: 'B' }, shipping_tier: { rawLbs: 6, rawOz: 0, finalLbs: 7, finalOz: 0, boxSize: '15x12x10', shippingPolicyId: Number(GA) }, listing: { title: 'Six', suggested_price: 20, custom_sku: '6', item_specifics: {} } };
    test('exactly 6 lb on the scale packs to 7 lb, so the band (judged on the packed weight) is FedEx', shipId(xmlOf(six)) === FEDEX && six.shipping_tier.finalLbs === 7);
    var just = { sku: '6oz', meta: { grade: 'B' }, shipping_tier: { rawLbs: 6, rawOz: 1, finalLbs: 9, finalOz: 0, shippingPolicyId: Number(FEDEX) }, listing: { title: 'Just over', suggested_price: 20, custom_sku: '6oz', item_specifics: {} } };
    var mid = { sku: '15', meta: { grade: 'B' }, shipping_tier: { rawLbs: 15, rawOz: 0, finalLbs: 18, finalOz: 0, shippingPolicyId: Number(HEAVY) }, listing: { title: 'Fifteen', suggested_price: 20, custom_sku: '15', item_specifics: {} } };
    var mid20 = { sku: '18', meta: { grade: 'B' }, shipping_tier: { rawLbs: 18, rawOz: 0, finalLbs: 20, finalOz: 0, shippingPolicyId: Number(FEDEX) }, listing: { title: 'Eighteen', suggested_price: 20, custom_sku: '18', item_specifics: {} } };
    var over = { sku: '16', meta: { grade: 'B' }, shipping_tier: { rawLbs: 18, rawOz: 1, finalLbs: 21, finalOz: 0, shippingPolicyId: Number(HEAVY) }, listing: { title: 'Heavy', suggested_price: 20, custom_sku: '16', item_specifics: {} } };
    test('6 lb 1 oz is FedEx, 15 lb and 18 lb are FedEx (packed 17 and 20 lb), and 18 lb 1 oz (packed 21 lb) is Heavy', shipId(xmlOf(just)) === FEDEX && shipId(xmlOf(mid)) === FEDEX && shipId(xmlOf(mid20)) === FEDEX && shipId(xmlOf(over)) === HEAVY);
    var packedOnly = { sku: '2024-F1', meta: { grade: 'B' }, shipping_tier: { finalLbs: 2, finalOz: 0, tier: 0 }, listing: { title: 'Refresh', suggested_price: 20, custom_sku: '2024-F1', item_specifics: {} } };
    var packedXml = xmlOf(packedOnly);
    test('a tier with only a packed weight uses that weight, not the first policy', shipId(packedXml) === GA && /listed package weight/.test(logs.join('\n')));
    var manual = { sku: '9', manual_package: { lbs: 10, oz: 0, length: 12, width: 10, height: 8 }, shipping_tier: { rawLbs: 2, rawOz: 0, finalLbs: 3, finalOz: 0, shippingPolicyId: Number(GA) }, listing: { title: 'Packed', suggested_price: 20, custom_sku: '9', item_specifics: {} }, meta: { grade: 'B' } };
    test('an actual package of 10 lb is FedEx', shipId(xmlOf(manual)) === FEDEX && /actual package weight/.test(logs.join('\n')));
  } catch(e){
    test('shipping policy from weight', false);
    console.log('    ERROR:', e.message);
  }
})();

section('PACKAGE AUDIT FLAGS');
(function(){
  var ops = require('./xrt-seller-ops');
  var noCard = ops.packageAuditRow(
    { itemId: '1', sku: '1650g4', title: 'No card', price: 10, quantity: 1, startTime: '2026-12-06T18:00:00.000Z' },
    { weightLb: 3, length: 10, width: 8, height: 6, policyName: 'Heavy Calculated' },
    {}
  );
  test('differs is not flagged when there is no app card', noCard.flags.indexOf('differs') < 0 && noCard.hasCard === false && noCard.listingDate === '2026-12-06' && noCard.flags.indexOf('light_on_heavy') >= 0 && noCard.boxNext === 'measure it');
  var card = ops.packageAuditRow(
    { itemId: '2', sku: '3123-C2', title: 'Has card', startTime: '2026-12-01T00:00:00.000Z' },
    { weightLb: 21.5, length: 24, width: 18, height: 11, policyName: 'Heavy Calculated' },
    { hasCard: true, sku: '3123-C2', box: '24x18x12', length: 24, width: 18, height: 12, weightLb: 21.4375, boxNext: '24x18x12' }
  );
  test('differs is flagged when the app card box does not match', card.hasCard === true && card.flags.indexOf('differs') >= 0 && card.boxNext === '24x18x12');
  var fedexDim = ops.packageAuditRow(
    { itemId: '3', sku: '2906-G5' },
    { weightLb: 3, length: 12, width: 10, height: 8, policyName: 'fedex 6lbs or more' },
    { hasCard: true, weightLb: 3, length: 12, width: 10, height: 8 }
  );
  var gaDim = ops.packageAuditRow(
    { itemId: '4', sku: 'ga' },
    { weightLb: 3, length: 12, width: 10, height: 8, policyName: 'GA 6lbs or less' },
    { hasCard: true, weightLb: 3, length: 12, width: 10, height: 8 }
  );
  test('FedEx dimensional weight uses 139 and GA uses 166', fedexDim.dimDivisor === 139 && fedexDim.flags.indexOf('dim_weight') >= 0 && fedexDim.flags.indexOf('light_on_fedex') >= 0 && gaDim.dimDivisor === 166 && gaDim.flags.indexOf('dim_weight') < 0);
  var gaHeavy = ops.packageAuditRow({ itemId: '5', sku: '2574-C3', startTime: '2026-11-02T00:00:00.000Z' }, { weightLb: 7, length: 22, width: 13, height: 8, policyName: 'GA 6lbs or less' }, { hasCard: true, weightLb: 7, length: 22, width: 13, height: 8 });
  var def = ops.packageAuditRow({ itemId: '6', sku: '2112-C3' }, { weightLb: 8, length: 22, width: 13, height: 15, policyName: 'Heavy Calculated' }, { hasCard: true, weightLb: 8, length: 22, width: 13, height: 15 });
  var measured = ops.packageAuditRow({ itemId: '7', sku: 'ok' }, { weightLb: 8, length: 16, width: 12, height: 10, policyName: 'FedEx 6lbs or more' }, { hasCard: true, weightLb: 8, length: 16, width: 12, height: 10 });
  test('GA over 6 lb, a light item on Heavy, and the weight-band default box are flagged', gaHeavy.flags.indexOf('ga_over') >= 0 && gaHeavy.flags.indexOf('over_policy') >= 0 && def.flags.indexOf('light_on_heavy') >= 0 && def.flags.indexOf('default_box') >= 0 && measured.flags.indexOf('default_box') < 0 && measured.flags.indexOf('light_on_fedex') < 0 && measured.flags.indexOf('light_on_heavy') < 0);
  var csv = ops.packageAuditCsv({ items: [noCard, gaHeavy] });
  test('the CSV has a listing date and does not guess a bigger box', csv.indexOf('listing_date') > 0 && csv.indexOf('2026-12-06') > 0 && csv.indexOf('box_next') > 0 && csv.indexOf('measure it') > 0 && csv.indexOf('Suggested box') < 0);
})();

section('BUYER COPY RULES');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if(s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for(var i = s2; i < content.length; i++){ var c = content[i]; if(c === '{'){ d++; seen = true; } else if(c === '}'){ d--; if(seen && d === 0){ e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  test('the listing prompt requires the closing sentence and forbids guessed upgrades and missing parts', has('Please see pictures for condition and what') && has('Only the items shown are included.') && has('see pictures for cosmetic condition') && has('comes from an equipment upgrade') && has('no hard drive') && has('no power cord') && has('Never guess'));
  test('sealed and for-parts rules are still in the prompt', has('NEVER use the words "untested"') && has('This item is being sold as-is.'));
  try {
    var box = {};
    eval(ex('finishBuyerCopy') + '\nbox.finish = finishBuyerCopy;');
    var closer = 'Please see pictures for condition and what\'s included. Only the items shown are included.';
    var guessed = box.finish('<h3>Overview</h3><p>This unit comes from an equipment upgrade. See pictures for cosmetic condition.</p><ul><li>No power cord included.</li><li>The unit.</li></ul>', 'used laptop, powers on');
    test('guessed upgrade, cosmetic line, and a missing cord are removed, and the closer is added once', guessed.indexOf(closer) > 0 && (guessed.match(/Please see pictures/g) || []).length === 1 && !/equipment upgrade/i.test(guessed) && !/cosmetic condition/i.test(guessed) && !/power cord/i.test(guessed) && /The unit/.test(guessed));
    var told = box.finish('<p>No power cord and no power supply are included. This comes from an equipment upgrade.</p>', 'no power cord, no power supply, comes from an equipment upgrade');
    test('a missing part and an upgrade stay when the processor said so', /power cord/i.test(told) && /power supply/i.test(told) && /equipment upgrade/i.test(told) && told.indexOf(closer) > 0);
    var again = box.finish(told, 'no power cord, no power supply, comes from an equipment upgrade');
    test('the closer is not added twice', (again.match(/Please see pictures/g) || []).length === 1);
    // (round 5) closing line last, plain fact-based copy, no "used condition" on For Parts, no "sealed" on Open Box
    var mid = box.finish('<h3>Overview</h3><p>Dell Latitude laptop.</p><p>Please see pictures for condition and what\'s included. Only the items shown are included.</p><h3>Testing Notes</h3><p>Powers on.</p><h3>Specifications</h3><ul><li>14 inch screen</li></ul>', 'powers on');
    test('(round 5) the closing line is moved from the middle to the very end, once', mid.trim().slice(-closer.length - 4) === closer + '</p>' && (mid.match(/Please see pictures/g) || []).length === 1 && mid.indexOf('Testing Notes') < mid.indexOf(closer) && mid.indexOf('Specifications') < mid.indexOf(closer));
    var fluff = box.finish('<p>A robust workhorse for demanding enterprise applications.</p><p>Includes the original charger.</p><p>Precise engineering throughout.</p>', 'includes charger');
    test('(round 5) salesy filler (robust, demanding, precise) is dropped and facts stay', !/robust|demanding|precise/i.test(fluff) && /charger/i.test(fluff));
    var prec = box.finish('<p>Dell Precision 5520 mobile workstation with 15.6 inch screen.</p>', 'dell precision 5520');
    test('(round 5) a model name like Dell Precision is not mistaken for salesy filler', /Precision 5520/.test(prec));
    var parts = box.finish('<p>This item is in used condition.</p><p>It does not power on.</p>', 'does not power on', { conditionId: 7000 });
    test('(round 5) For Parts (7000) never says "used condition"', !/used condition/i.test(parts) && /does not power on/i.test(parts));
    var usedOk = box.finish('<p>This item is in used condition.</p>', 'used', { conditionId: 3000 });
    test('(round 5) other conditions keep their wording', /used condition/i.test(usedOk));
    var ob = box.finish('<p>Factory sealed box, never opened.</p><p>Includes the power cable.</p>', 'includes power cable', { conditionId: 1500 });
    test('(round 5) Open Box (1500) never says sealed', !/sealed/i.test(ob) && /power cable/i.test(ob));
    var cond = box.finish('Scratches on the bezel. Untested.', 'used, untested', { closer: false });
    test('a used condition note keeps untested and does not grow the closing sentence', /untested/i.test(cond) && cond.indexOf(closer) < 0);
    var note3191 = 'Lot of five Dell wd19s docking station sealed New Old stock part number 07gfhn with power supply box has light cosmetic damage has x written on box 18 lb 12x12x12 per seller notes';
    var rewritten = box.finish('<p>' + note3191 + '. ' + note3191 + '</p>', note3191);
    test('3191 dictation is not pasted into buyer copy, and the closing line is added once', rewritten.indexOf(closer) > 0 && (rewritten.match(/Please see pictures/g) || []).length === 1 && !/Lot of five Dell wd19s/i.test(rewritten) && !/\b18\s*lb\b/i.test(rewritten) && !/12x12x12/.test(rewritten) && !/per seller notes/i.test(rewritten) && /An X is written on the box/.test(rewritten) && (rewritten.match(/cosmetic damage/gi) || []).length === 1);
    var sangomaOverview = 'Lot of 9 Sangoma S500 IP phones with handsets and stands, pulled from a working office.';
    var stevensOverview = 'Lot of Stevens microphones with clips, cables, and stands, pulled from a working radio station and sold together.';
    var rawDock = 'Lot of five docking stations, has an X on the box 11lbs 12x12x8';
    var published = box.finish('<h3>Overview</h3><p>' + sangomaOverview + '</p><p>' + stevensOverview + '</p><h3>Condition</h3><p>' + rawDock + '</p>', rawDock);
    test('publish keeps a long Lot of overview and drops the raw weight note', sangomaOverview.length > 80 && published.indexOf(sangomaOverview) >= 0 && stevensOverview.length > 80 && !/\blot of\s+\d/i.test(stevensOverview) && published.indexOf(stevensOverview) >= 0 && published.toLowerCase().indexOf('lot of five docking') < 0 && published.indexOf('11lbs') < 0 && published.indexOf('12x12x8') < 0);
    var voiceOnly = 'Lot of five spare handsets pulled from the closet and marked with tape on the bag';
    var publishedVoice = box.finish('<h3>Overview</h3><p>' + sangomaOverview + '</p><h3>Condition</h3><p>' + voiceOnly + '</p>', voiceOnly);
    test('publish drops a condition sentence that is the voice transcript', publishedVoice.indexOf(voiceOnly) < 0 && publishedVoice.indexOf(sangomaOverview) >= 0);
  test('a lot-count mismatch is on the card and blocks list and schedule', has('function lotCountFlagHtml(') && has('function pickLotCount(') && has('id="lotcount_') && has('data-list-block') && exFn('createEbayListing').indexOf('lotCountMismatch') > 0 && exFn('createEbayListing').indexOf('Pick the count on the listing card before listing') > 0);
  } catch(e){
    test('buyer copy finisher', false);
    console.log('    ERROR:', e.message);
  }
})();

section('REVISE PACKAGE');
(function(){
  var pkg = require('./xrt-package-revise');
  var access = require('./xrt-access');
  test('the page and its API are admin-only', access.isAdminOnly('GET', '/revise-package') && access.isAdminOnly('POST', '/api/package-revise/apply') && access.isAdminOnly('GET', '/api/package-revise/state') && !access.isPublicPath('GET', '/revise-package') && !access.isPublicPath('POST', '/api/package-revise/apply'));
  var heavyLight = pkg.planRow({ itemId: '8001', sku: '0735', title: 'Light', listingStatus: 'Active', weightLb: 2, length: 12, width: 10, height: 8, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID, returnPolicyId: '272360797015', paymentPolicyId: 'PAY1', startTime: '2026-12-06T00:00:00.000Z' });
  test('a 2 lb listing on Heavy is mismatched and the new policy is Ground Advantage', heavyLight.mismatch === true && heavyLight.checked === false && heavyLight.after.policyName === 'GA 6lbs or less' && heavyLight.after.policyId === pkg.GA_ID && heavyLight.after.weightLb === 2 && heavyLight.after.length === 12 && /6 lb or less/.test(heavyLight.why) && /, not Heavy Calculated/.test(heavyLight.why));
  test('a matching policy does not say not itself', pkg.policyWhy(4, pkg.policyForOz(64), 'GA 6lbs or less').indexOf(', not') < 0);
  var gaOver = pkg.planRow({ itemId: '8002', sku: '2574-C3', listingStatus: 'Active', weightLb: 7, length: 22, width: 13, height: 8, policyName: 'GA 6lbs or less', policyId: pkg.GA_ID });
  test('7 lb on GA becomes FedEx and the weight stays', gaOver.mismatch === true && gaOver.after.policyId === pkg.FEDEX_ID && gaOver.after.weightLb === 7);
  var packedGa = pkg.planRow({ itemId: '8010', sku: '6lb', listingStatus: 'Active', weightLb: 7, policyName: 'GA 6lbs or less', policyId: pkg.GA_ID }, { hasCard: true, scaleLbs: 6, scaleOz: 0, weightLb: 7 });
  test('a 7 lb Ground Advantage listing is a mismatch, and the packed-weight rule agrees with a 6 lb scale weight (6 lb + 1 lb = 7 lb)', packedGa.mismatch === true && packedGa.after.policyId === pkg.FEDEX_ID && !/scale weight was/.test(packedGa.notes.join(' ')));
  var fifteen = pkg.planRow({ itemId: '8003', sku: '2144-D1', listingStatus: 'Active', weightLb: 15, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID });
  var just = pkg.planRow({ itemId: '8004', sku: '3181', listingStatus: 'Active', weightLb: 20.1, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID });
  var ok = pkg.planRow({ itemId: '8005', sku: '4001', listingStatus: 'Active', weightLb: 4, policyName: 'GA 6lbs or less', policyId: pkg.GA_ID });
  test('15 lb and just over 15 lb on Heavy are mismatches (Heavy is over 20 lb packed), just over 20 lb on Heavy is not, and GA at 4 lb matches', fifteen.mismatch === true && fifteen.after.policyId === pkg.FEDEX_ID && just.mismatch === false && just.after.policyId === pkg.HEAVY_ID && ok.mismatch === false && ok.checked === false);
  var blocked = pkg.planRow({ itemId: '8006', sku: '3099-B1', listingStatus: 'Active', weightLb: 2, policyName: 'Heavy Calculated', policyId: pkg.HEAVY_ID });
  var blocked2 = pkg.planRow({ itemId: '8007', sku: '3100-B1', listingStatus: 'Active', weightLb: 2, policyName: 'Heavy Calculated' });
  test('3099-B1 and 3100-B1 are blocked even when the policy is wrong', blocked.blocked === true && blocked.checked === false && blocked.mismatch === false && blocked2.blocked === true && pkg.validateSend(blocked).indexOf('3099-B1') >= 0);
  var xml = pkg.reviseXml(heavyLight);
  test('the revise sends only the package and the shipping profile', xml.indexOf('ReviseFixedPriceItemRequest') > 0 && xml.indexOf('<ShippingProfileID>' + pkg.GA_ID + '</ShippingProfileID>') > 0 && xml.indexOf('<WeightMajor unit="lbs">2</WeightMajor>') > 0 && xml.indexOf('<ReturnProfileID>272360797015</ReturnProfileID>') > 0 && xml.indexOf('PAY1') > 0 && xml.indexOf('<Title>') < 0 && xml.indexOf('StartPrice') < 0 && xml.indexOf('Description') < 0 && xml.indexOf('Picture') < 0 && xml.indexOf('Quantity') < 0 && xml.indexOf('ConditionID') < 0);
  var live = pkg.parseLiveXml('<GetItemResponse><Ack>Success</Ack><Item><ItemID>8001</ItemID><SKU>0735</SKU><Title>Light</Title><ListingStatus>Active</ListingStatus><StartTime>2026-12-06T00:00:00.000Z</StartTime><SellerProfiles><SellerShippingProfile><ShippingProfileID>' + pkg.HEAVY_ID + '</ShippingProfileID><ShippingProfileName>Heavy Calculated</ShippingProfileName></SellerShippingProfile><SellerReturnProfile><ReturnProfileID>272360797015</ReturnProfileID></SellerReturnProfile></SellerProfiles><ShippingPackageDetails><WeightMajor unit="lbs">2</WeightMajor><WeightMinor unit="oz">0</WeightMinor><PackageLength unit="inches">12</PackageLength><PackageWidth unit="inches">10</PackageWidth><PackageDepth unit="inches">8</PackageDepth></ShippingPackageDetails></Item></GetItemResponse>');
  var planned = pkg.buildPlan([live]);
  test('a GetItem package is planned as a mismatch', !live.error && planned.rows.length === 1 && planned.rows[0].mismatch === true && planned.counts.mismatch === 1);
  var job = pkg.newJob({ by: 'Kendall (admin)', rows: [blocked, heavyLight] });
  job.status = 'running';
  var sent = [];
  pkg.step(job, {
    limitText: 'limit',
    halted: function(){ return null; },
    asLimit: function(){ return null; },
    send: function(row, cb){ sent.push(row.sku); cb(null, 200, '<Ack>Success</Ack>'); },
    updateRecords: function(){ return { item: true }; },
    log: function(){},
    save: function(){}
  }, function(){});
  test('a protected SKU is not sent', sent.indexOf('3099-B1') < 0 && job.rows[0].status === 'failed');
  var limited = pkg.newJob({ by: 'Kendall', rows: [heavyLight] });
  limited.status = 'running';
  var called = 0;
  pkg.step(limited, {
    limitText: "eBay's daily limit is used up. Try again after 12:00 AM Pacific.",
    halted: function(){ return { resetAt: '2026-12-10T08:00:00.000Z' }; },
    asLimit: function(){ return null; },
    send: function(row, cb){ called++; cb(null, 200, '<Ack>Success</Ack>'); },
    updateRecords: function(){ return {}; },
    log: function(){},
    save: function(){}
  }, function(){});
  test('the daily eBay limit stops the job before a revise', called === 0 && limited.status === 'stopped-518' && pkg.canResume(limited, Date.parse('2026-12-10T07:00:00.000Z')).ok === false);
  var src = fs.readFileSync(serverFile, 'utf8');
  var seven = pkg.planRow({ itemId: '8011', sku: '2574-C3', listingStatus: 'Active', weightLb: 7, policyName: 'GA 6lbs or less', policyId: pkg.GA_ID }, { hasCard: true });
  var sevenScaled = pkg.planRow({ itemId: '8012', sku: '2965-e2', listingStatus: 'Active', weightLb: 7, policyName: 'GA 6lbs or less' }, { hasCard: true, scaleLbs: 6, scaleOz: 0 });
  test('7 lb on GA with no scale weight is check weight and is left out of select all', seven.checkWeight === true && seven.checked === false && pkg.includeInSelectAll(seven) === false && /Check weight/.test(seven.notes.join(' ')) && sevenScaled.checkWeight === false);
  test('3099-B1 and 3100-B1 stay blocked rows when the read fails', (function(){
    var failed = pkg.buildPlan([
      { itemId: '8099', sku: '3099-B1', error: pkg.AUTH_SKIP_REASON },
      { itemId: '8100', sku: '3100-B1', listingStatus: 'Active', weightLb: 2, policyName: 'Heavy Calculated' }
    ]);
    var a = failed.rows.filter(function(r){ return r.sku === '3099-B1'; })[0];
    var b = failed.rows.filter(function(r){ return r.sku === '3100-B1'; })[0];
    return a && a.blocked && a.group === 'blocked' && b && b.blocked && failed.skipped.length === 0;
  })());
  var skips = pkg.summarizeSkips([
    { sku: '1', reason: pkg.AUTH_SKIP_REASON },
    { sku: '2', reason: 'Not active (Completed).' }
  ]);
  test('skipped rows are counted by reason', skips.total === 2 && skips.auth === 1 && skips.inactive === 1 && skips.text === '2 skipped: 1 auth error, 1 not active.' && pkg.isHardExpiredMessage('Auth token is hard expired, User needs to generate a new token for this application.'));
  test('package revise uses ReviseFixedPriceItem and is linked for admins', src.indexOf("ebayTradingCall('ReviseFixedPriceItem', packageRevisePolicy.reviseXml(row)") > 0 && /link\('\/revise-package', 'Revise package'\)/.test(fs.readFileSync('./xrt-seller-ops.js', 'utf8')) && /href="\/revise-package"/.test(src));
  test('OAuth trading calls use the IAF header and do not put that token in eBayAuthToken', has('function tradingAuthFor(') && has('X-EBAY-API-IAF-TOKEN') && has('hard expired') && has('<RequesterCredentials><eBayAuthToken>'));
  (function(){
    var fns = {};
    eval(exFn('xmlEscape') + '\n' + exFn('tradingAuthFor') + '\nfns.auth = tradingAuthFor;');
    var oauth = fns.auth('v^1.1#oauth-user-token');
    var legacy = fns.auth('AgAAAA**legacy');
    test('an OAuth token is not written into eBayAuthToken', oauth.oauth === true && oauth.headers['X-EBAY-API-IAF-TOKEN'] === 'v^1.1#oauth-user-token' && oauth.credentialsXml === '');
    test('an Auth\'n\'Auth token stays in the request body', legacy.oauth === false && legacy.credentialsXml.indexOf('<eBayAuthToken>AgAAAA**legacy</eBayAuthToken>') > 0 && !legacy.headers['X-EBAY-API-IAF-TOKEN']);
  })();
})();

// Multi-quantity ("3 available", "qty 3") is eBay Quantity N with 1 unit per purchase, never a lot ("Lot of 3").
section('MULTI-QUANTITY IS NOT A LOT');
(function(){
  function ex(n){
    var s2 = content.indexOf('function ' + n + '(');
    if (s2 < 0) return '';
    var d = 0, seen = false, e = -1;
    for (var i = s2; i < content.length; i++) { var c = content[i]; if (c === '{') { d++; seen = true; } else if (c === '}') { d--; if (seen && d === 0) { e = i + 1; break; } } }
    return content.slice(s2, e);
  }
  try {
    var mq = {};
    var code = (content.match(/var LISTING_NUMBER_WORDS = \{[\s\S]*?\};/) || [''])[0] + '\n'
      + ['expandListingNumberWords','listingCountFollowsMeasure','firstExplicitAvailableQty','parseListingCounts','resolveListingCounts',
         'ensureLotInTitle','enforceQuantityGuard','ensureUnitPriceDescription','buildHumanFacts'].map(ex).join('\n')
      + '\nmq.parse = parseListingCounts; mq.resolve = resolveListingCounts; mq.title = ensureLotInTitle; mq.guard = enforceQuantityGuard;'
      + ' mq.desc = ensureUnitPriceDescription; mq.hf = buildHumanFacts;';
    var _log = console.log; console.log = function(){};
    try { eval(code); } finally { console.log = _log; }
    var cond = require('./xrt-condition');
    var quiet = function(fn){ var o = console.log; console.log = function(){}; try { return fn(); } finally { console.log = o; } };
    // One Dell P2419H on the scale (12 lb); a single-unit sibling of the same model also weighs 12 lb, so weight fits ~1.
    var single = { sku: '9100', listing: { title: 'Dell P2419H Monitor', is_lot: false, lot_quantity: 1, item_specifics: { Model: 'P2419H' } }, shipping_tier: { rawLbs: 12, rawOz: 0 } };
    // The writer got it wrong: it made a "Lot of 3" with the lot words in the title and the description.
    var badAi = { title: 'Lot of 3 Dell P2419H 24" Monitor', description_html: '<p>Lot of 3 Dell P2419H monitors.</p>', is_lot: true, lot_quantity: 3, available_quantity: 3 };
    function listFrom(notes){
      var counts = mq.resolve(notes, badAi, {});
      var listing = { title: mq.title(badAi.title, counts.is_lot, counts.lot_quantity), description_html: badAi.description_html,
        is_lot: counts.is_lot, lot_quantity: counts.lot_quantity, quantity: counts.quantity, item_specifics: { Model: 'P2419H', Quantity: String(counts.quantity) } };
      mq.desc(listing);
      quiet(function(){ mq.guard('9101', listing, mq.hf({ notes: notes }, {})); });
      return { counts: counts, listing: listing,
        record: { sku: '9101', listing: listing, meta: { notes: notes }, shipping_tier: { rawLbs: 12, rawOz: 0 } } };
    }
    [['Dell P2419H monitor grade B, 3 available', 3], ['Dell P2419H monitor grade B, I have 4 available', 4],
     ['Dell P2419H monitor grade B, quantity of 3', 3], ['Dell P2419H monitor grade B, qty 3', 3],
     ['Dell P2419H monitor grade B, qty: 5', 5], ['Dell P2419H monitor grade B, quantity: 2', 2],
     ['Dell P2419H monitor grade B, 6 in stock', 6], ['Dell P2419H monitor grade B, I have 3 of these', 3]].forEach(function(c){
      var r = listFrom(c[0]);
      test('(multi-qty) "' + c[0].split(', ')[1] + '" -> quantity ' + c[1] + ', not a lot', r.counts.quantity === c[1] && r.counts.is_lot === false && r.listing.is_lot === false && r.listing.lot_quantity === 1);
      test('(multi-qty) "' + c[0].split(', ')[1] + '" with 1 unit pictured raises no lot-count flag', cond.lotCountMismatch(r.record, [single]) === null && cond.noteLotCount(r.record) === 0);
      test('(multi-qty) "' + c[0].split(', ')[1] + '" title and description say no "Lot of"', !/lot of/i.test(r.listing.title) && !/lot of/i.test(r.listing.description_html) && /Dell P2419H/.test(r.listing.title));
      test('(multi-qty) "' + c[0].split(', ')[1] + '" description says the price is for 1 unit and the Quantity specific is kept', /Price is for 1 unit/.test(r.listing.description_html) && r.listing.item_specifics.Quantity === String(c[1]));
    });
    // A real lot with one unit pictured: still a lot, and the flag still asks (note 3, weight ~1).
    var lot = listFrom('Dell P2419H monitor grade B, lot of 3');
    test('(lot) "lot of 3" -> is_lot, lot_quantity 3, quantity 1', lot.counts.is_lot === true && lot.counts.lot_quantity === 3 && lot.counts.quantity === 1 && lot.listing.is_lot === true && lot.listing.lot_quantity === 3);
    test('(lot) "lot of 3" keeps "Lot of 3" in the title and adds no per-unit price line', /^Lot of 3 Dell/.test(lot.listing.title) && !/Price is for 1 unit/.test(lot.listing.description_html));
    var lotFlag = cond.lotCountMismatch(lot.record, [single]);
    test('(lot) "lot of 3" with 1 unit pictured still raises the lot-count flag', !!lotFlag && lotFlag.note === 3 && lotFlag.weight === 1);
    // Lot words beside a qty still make it a lot; "3 lots of 2" stays as it was.
    var qtyLot = mq.parse('qty 3, sold as a lot');
    test('(lot) "qty 3, sold as a lot" is a lot of 3', qtyLot.is_lot === true && qtyLot.lot_quantity === 3 && qtyLot.quantity === 1);
    var allIn = mq.parse('all 3 included');
    test('(lot) "all 3 included" is a lot of 3', allIn.is_lot === true && allIn.lot_quantity === 3 && allIn.quantity === 1);
    var both = mq.parse('I have 3 lots of 2');
    test('(both) "3 lots of 2" stays quantity 3, lot 2', both.quantity === 3 && both.is_lot === true && both.lot_quantity === 2);
    var units = mq.parse('3 units');
    test('(multi-qty) bare "3 units" is no longer a lot', units.is_lot === false && units.lot_quantity === 1);
    test('(multi-qty) "4 x Dell monitors available" in a description is not a lot count', cond.describedLotCount({ listing: { description_html: '<p>4 x Dell monitors available.</p>' } }) === 0 && cond.describedLotCount({ listing: { description_html: '<p>4 x Dell monitors</p>' } }) === 4);
    test('(multi-qty) "Quantity: 3 available" in a description is not a lot count', cond.describedLotCount({ listing: { description_html: '<p>Quantity: 3 available</p>' } }) === 0);
    // The guard on a listing that is not a lot removes "Lot of N" from the title and never writes "Lot of 1".
    var g = { title: 'Lot of 3 Dell P2419H Monitor', lot_quantity: 3, is_lot: true, item_specifics: { Quantity: '3', 'Number of Items': '3' } };
    var glog = []; var o = console.log; console.log = function(){ glog.push(Array.prototype.slice.call(arguments).join(' ')); };
    try { mq.guard('9102', g, { lot_quantity: 1 }); } finally { console.log = o; }
    test('(guard) non-lot titled "Lot of 3 Dell" ends without "Lot of"', g.title === 'Dell P2419H Monitor' && g.is_lot === false && g.lot_quantity === 1 && !/lot of/i.test(g.title));
    test('(guard) a Quantity specific on a non-lot is not overwritten; a lot-size specific still is', g.item_specifics.Quantity === '3' && g.item_specifics['Number of Items'] === '1');
    test('(guard) the title change is logged', glog.some(function(l){ return /\[GUARD\] SKU 9102 removed "Lot of 3"/.test(l); }));
    var gl = { title: 'Lot of 2 Dell P2419H Monitor', lot_quantity: 2, item_specifics: {} };
    quiet(function(){ mq.guard('9103', gl, { lot_quantity: 3 }); });
    test('(guard) a lot still gets its count fixed in the title', gl.title === 'Lot of 3 Dell P2419H Monitor' && gl.is_lot === true);
  } catch(e){
    test('multi-quantity functional eval', false);
    console.log('    ERROR:', e.message);
  }
})();

section('SYNTAX CHECK');
try {
  require('child_process').execSync('node --check ' + serverFile, {stdio:'pipe'});
  test('JavaScript syntax valid', true);
} catch(e) {
  test('JavaScript syntax valid', false);
  console.log('    ERROR:', e.stderr ? e.stderr.toString().slice(0,200) : e.message);
}

console.log('\n' + '='.repeat(60));
console.log('RESULTS:', passed + '/' + (passed+failed), 'tests passed');
if(failures.length > 0){
  console.log('\nFAILED:');
  failures.forEach(function(f){ console.log('  \u2717', f); });
  console.log('\n\u26A0 DO NOT DEPLOY - fix failures first');
  process.exit(1);
} else {
  console.log('\u2713 All tests passed - safe to deploy');
  process.exit(0);
}
