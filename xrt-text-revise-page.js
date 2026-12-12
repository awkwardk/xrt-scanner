'use strict';
// Browser page for Revise listing text. Admin only. The page has no price,
// photo, shipping, condition, or quantity field, so it cannot change them.
var fs = require('fs');
var path = require('path');

var CLIENT_JS = fs.readFileSync(path.join(__dirname, 'xrt-text-revise-client.js'), 'utf8');

function html(cfg){
  var data = JSON.stringify({
    groups: cfg.groups, labels: cfg.labels, help: cfg.help,
    confirmWord: cfg.confirmWord, titleMax: cfg.titleMax, condMax: cfg.condMax
  }).replace(/</g, '\\u003c');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Revise listing text</title>'
    + '<style>'
    + '*{box-sizing:border-box}body{margin:0;background:#f4f4f4;color:#222;font-family:Arial,sans-serif;font-size:16px;line-height:1.4}'
    + '.wrap{max-width:720px;margin:0 auto;padding:12px 12px 260px}'
    + 'h1{font-size:24px;margin:0 0 6px}h2{font-size:19px;margin:0 0 6px}'
    + '.card{background:#fff;border-radius:12px;padding:14px;margin:0 0 12px;overflow:hidden}'
    + '.btn{display:block;width:100%;min-height:48px;margin:8px 0 0;border:none;border-radius:8px;background:#1565c0;color:#fff;font-size:17px;font-weight:bold}'
    + '.btn.alt{background:#455a64}.btn.go{background:#2e7d32}.btn.stop{background:#c62828}.btn.light{background:#eceff1;color:#222}'
    + '.btn[disabled]{background:#bdbdbd;color:#666}'
    + 'input[type=text],input[type=number],textarea{width:100%;font-size:16px;padding:10px;border:1px solid #bbb;border-radius:8px;font-family:inherit}'
    + 'textarea{min-height:90px}.lbl{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#666;margin:10px 0 2px}'
    + '.box{background:#f7f7f7;border-radius:8px;padding:10px;white-space:pre-wrap;word-break:break-word}'
    + '.box.after{background:#e8f5e9}.note{background:#fff8e1;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:14px}'
    + '.bad{color:#c62828;font-weight:bold}.good{color:#1b5e20;font-weight:bold}.muted{color:#555;font-size:14px}'
    + '.row{border-top:1px solid #e0e0e0;padding:10px 0;word-break:break-word}.row label.pick{display:flex;gap:10px;align-items:flex-start;font-weight:bold}'
    + '.row input[type=checkbox]{width:26px;height:26px;flex:0 0 auto;margin-top:2px}'
    + '.sub{font-weight:normal;color:#555;font-size:14px;word-break:break-word}'
    + 'details summary{cursor:pointer;color:#1565c0;font-weight:bold;padding:8px 0}'
    + '.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:2px solid #1565c0;padding:10px 12px;z-index:5}'
    + '.bar .in{max-width:720px;margin:0 auto}.bar .two{display:flex;gap:8px}.bar .two>*{flex:1;min-width:0}'
    + '.mini{display:inline-block;width:auto;min-height:36px;padding:0 12px;font-size:14px;margin:6px 6px 0 0}'
    + '</style></head><body><div class="wrap">'
    + '<p style="margin:0 0 8px"><a href="/settings">Back to settings</a> &middot; <a href="/listings2">Back to listings</a></p>'
    + '<h1>Revise listing text</h1>'
    + '<p class="muted" style="margin:0 0 12px">Changes only the title, condition description, and description of live listings. Price, photos, condition, shipping, and quantity are never sent. Nothing goes to eBay until you check listings and confirm. 3099-B1 and 3100-B1 are blocked.</p>'
    + '<div class="card"><h2>1. Preview</h2>'
    + '<p class="muted" style="margin:0">Reading a listing uses one eBay call. A preview revises nothing.</p>'
    + '<button class="btn" id="previewSeed" type="button">Preview tonight\'s list</button>'
    + '<button class="btn alt" id="previewAll" type="button">Preview every active listing</button>'
    + '<div class="lbl">Or name listings (SKUs or item numbers, separated by commas or spaces)</div>'
    + '<textarea id="namedBox" rows="2" placeholder="3137, 2254-E2"></textarea>'
    + '<button class="btn alt" id="previewNamed" type="button">Preview these</button>'
    + '<p id="status" aria-live="polite" class="muted" style="margin:10px 0 0"></p>'
    + '<p id="calls" class="muted" style="margin:4px 0 0"></p></div>'
    + '<div class="card"><h2>Edit one listing</h2>'
    + '<p class="muted" style="margin:0">Loads one listing from eBay (one call) with the new rules applied. You can change the text before sending.</p>'
    + '<input type="text" id="singleQuery" placeholder="SKU or item number">'
    + '<button class="btn alt" id="singleLoad" type="button">Load listing</button>'
    + '<button class="btn light" id="singleOrion" type="button">Load the Orion 2254-E2</button>'
    + '<div id="singleForm" hidden>'
    + '<div id="singleHead" style="font-weight:bold;margin-top:12px"></div><div id="singleNotes"></div>'
    + '<div class="lbl">Title (<span id="singleTitleCount">0</span>/' + Number(cfg.titleMax) + ')</div><input type="text" id="singleTitle">'
    + '<div class="lbl">Condition description</div><textarea id="singleCond"></textarea>'
    + '<div class="lbl">Description (HTML)</div><textarea id="singleDesc" style="min-height:160px"></textarea>'
    + '<label class="muted" style="display:flex;gap:8px;margin-top:8px"><input type="checkbox" id="singlePick" checked style="width:24px;height:24px"> Include this listing in the send below</label>'
    + '</div></div>'
    + '<div id="groups"></div>'
    + '<div class="card" id="jobBox" hidden><h2>Sending</h2><div id="jobText"></div><div id="jobRows"></div>'
    + '<button class="btn go" id="resumeBtn" type="button" hidden>Resume</button>'
    + '<button class="btn stop" id="stopBtn" type="button" hidden>Stop after this one</button></div>'
    + '<div class="card"><h2>Revision log</h2><button class="btn light" id="showLog" type="button">Show recent revisions</button><div id="logBox"></div>'
    + '<p style="margin:10px 0 0"><a href="/api/text-revise/log?full=1">Download the full log</a></p></div>'
    + '</div>'
    + '<div class="bar"><div class="in">'
    + '<div id="selCount" style="font-weight:bold">0 selected</div>'
    + '<div class="two"><input type="text" id="who" placeholder="Your name"><input type="text" id="typed" placeholder="Type ' + String(cfg.confirmWord).replace(/[^A-Z]/g, '') + '" autocapitalize="characters" autocomplete="off"></div>'
    + '<label class="muted" style="display:flex;gap:8px;margin-top:6px;align-items:center"><input type="checkbox" id="verify" style="width:22px;height:22px"> Read each listing back from eBay after (doubles the calls)</label>'
    + '<label class="muted" style="display:flex;gap:8px;margin-top:4px;align-items:center">Keep <input type="number" id="reserve" value="10" min="0" style="width:80px"> eBay calls free</label>'
    + '<button class="btn go" id="reviseBtn" type="button" disabled>Revise selected listings</button>'
    + '</div></div>'
    + '<script>var CFG=' + data + ';<\/script>'
    + '<script>' + CLIENT_JS.replace(/<\/script/gi, '<\\/script') + '<\/script></body></html>';
}

module.exports = { html: html };
