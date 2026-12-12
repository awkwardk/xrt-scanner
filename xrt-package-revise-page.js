'use strict';
// Phone-width page for Revise package. Admin only. The page has no title,
// price, description, photo, condition, or quantity field.
var fs = require('fs');
var path = require('path');

var CLIENT_JS = fs.readFileSync(path.join(__dirname, 'xrt-package-revise-client.js'), 'utf8');

function html(cfg){
  var data = JSON.stringify({ confirmWord: cfg.confirmWord }).replace(/</g, '\\u003c');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Revise package</title>'
    + '<style>'
    + '*{box-sizing:border-box}body{margin:0;background:#f4f4f4;color:#222;font-family:Arial,sans-serif;font-size:16px;line-height:1.4}'
    + '.wrap{max-width:720px;margin:0 auto;padding:12px 12px 560px}'
    + 'h2,.row{scroll-margin-bottom:560px}'
    + 'h1{font-size:24px;margin:0 0 6px}h2{font-size:19px;margin:0 0 6px}'
    + '.card{background:#fff;border-radius:12px;padding:14px;margin:0 0 12px;overflow:hidden}'
    + '.btn{display:block;width:100%;min-height:48px;margin:8px 0 0;border:none;border-radius:8px;background:#1565c0;color:#fff;font-size:17px;font-weight:bold}'
    + '.btn.alt{background:#455a64}.btn.go{background:#2e7d32}.btn.stop{background:#c62828}.btn.light{background:#eceff1;color:#222}'
    + '.btn[disabled]{background:#bdbdbd;color:#666}'
    + 'input[type=text],input[type=number],textarea{width:100%;font-size:16px;padding:10px;border:1px solid #bbb;border-radius:8px;font-family:inherit}'
    + '.lbl{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#666;margin:10px 0 2px}'
    + '.box{background:#f7f7f7;border-radius:8px;padding:10px;white-space:pre-wrap;word-break:break-word}'
    + '.box.after{background:#e8f5e9}.note{background:#fff8e1;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:14px}'
    + '.bad{color:#c62828;font-weight:bold}.good{color:#1b5e20;font-weight:bold}.muted{color:#555;font-size:14px}'
    + '.row{border-top:1px solid #e0e0e0;padding:10px 0;word-break:break-word}.row label.pick{display:flex;gap:10px;align-items:flex-start;font-weight:bold}'
    + '.row input[type=checkbox]{width:26px;height:26px;flex:0 0 auto;margin-top:2px}'
    + '.sub{font-weight:normal;color:#555;font-size:14px;word-break:break-word}'
    + '.pair{display:flex;gap:8px;margin-top:8px}.pair>*{flex:1;min-width:0}'
    + '.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:2px solid #1565c0;padding:10px 12px;z-index:5}'
    + '.bar .in{max-width:720px;margin:0 auto}.bar .two{display:flex;gap:8px}.bar .two>*{flex:1;min-width:0}'
    + '</style></head><body><div class="wrap">'
    + '<p style="margin:0 0 8px"><a href="/settings">Back to settings</a> &middot; <a href="/listings2">Back to listings</a></p>'
    + '<h1>Revise package</h1>'
    + '<p class="muted" style="margin:0 0 12px">Changes only the package weight, box dimensions, and shipping policy of live listings. Title, price, photos, condition, and quantity are never sent. Nothing goes to eBay until you check listings and confirm. 3099-B1 and 3100-B1 are blocked. A light item stays off Heavy Calculated.</p>'
    + '<div class="card"><h2>1. Preview</h2>'
    + '<p class="muted" style="margin:0">Reading a listing uses one eBay call. A preview revises nothing. The new policy is chosen from the packed weight: Ground Advantage at 6 lb or less, FedEx above 6 lb through 20 lb, Heavy Calculated only above 20 lb.</p>'
    + '<button class="btn" id="previewAll" type="button">Preview every active listing</button>'
    + '<div class="lbl">Or name listings (SKUs or item numbers)</div>'
    + '<textarea id="namedBox" rows="2" placeholder="0735, 2024-F1"></textarea>'
    + '<button class="btn alt" id="previewNamed" type="button">Preview these</button>'
    + '<p id="status" aria-live="polite" class="muted" style="margin:10px 0 0"></p>'
    + '<p id="calls" class="muted" style="margin:4px 0 0"></p></div>'
    + '<div class="card"><h2>2. Mismatched policy</h2>'
    + '<p class="muted" style="margin:0">Shows every live listing whose shipping policy does not match its weight. Select all mismatched fixes the policy from that weight and leaves the weight and box as they are.</p>'
    + '<button class="btn alt" id="filterMismatch" type="button">Show mismatched only</button>'
    + '<button class="btn light" id="filterAll" type="button">Show all</button>'
    + '<button class="btn go" id="selectMismatch" type="button">Select all mismatched</button>'
    + '<p class="muted">Nothing starts checked. Select all mismatched checks every mismatch except rows marked check weight. Click a row to leave it unchecked. Click the button again to clear them.</p>'
    + '<div id="rows"></div></div>'
    + '<div class="card" id="jobBox" hidden><h2>Sending</h2><div id="jobText"></div><div id="jobRows"></div>'
    + '<button class="btn go" id="resumeBtn" type="button" hidden>Resume</button>'
    + '<button class="btn stop" id="stopBtn" type="button" hidden>Stop after this one</button></div>'
    + '</div>'
    + '<div class="bar"><div class="in">'
    + '<div id="selCount" style="font-weight:bold">0 selected</div>'
    + '<div class="two"><input type="text" id="who" placeholder="Your name"><input type="text" id="typed" placeholder="Type REVISE" autocapitalize="characters" autocomplete="off"></div>'
    + '<label class="muted" style="display:flex;gap:8px;margin-top:6px;align-items:center">Keep <input type="number" id="reserve" value="10" min="0" style="width:80px"> eBay calls free</label>'
    + '<button class="btn go" id="reviseBtn" type="button" disabled>Revise selected listings</button>'
    + '</div></div>'
    + '<script>var CFG=' + data + ';<\/script>'
    + '<script>' + CLIENT_JS.replace(/<\/script/gi, '<\\/script') + '<\/script></body></html>';
}

module.exports = { html: html };
