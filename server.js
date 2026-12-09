'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const child_process = require('child_process');
const access = require('./xrt-access');
const ops = require('./xrt-seller-ops');
const profit = require('./xrt-profit');
const conditionPolicy = require('./xrt-condition');
const pricing = require('./xrt-pricing');
const conditionFix = require('./xrt-condition-fix');
const textRevisePolicy = require('./xrt-text-revise');
const returnPolicy = require('./xrt-return-policy');
const tradingUsage = require('./xrt-trading-usage');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || '/data/xrt-data'; // Render persistent disk mounts at /data

if(!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, {recursive:true});
if(!fs.existsSync(path.join(DATA_DIR, 'items'))) fs.mkdirSync(path.join(DATA_DIR, 'items'), {recursive:true});

// Configurable minimum value threshold (below this = flagged / value-check)
const MIN_THRESHOLD = parseInt(process.env.MIN_THRESHOLD || '30', 10);

// ── PERSISTENT SKU COUNTER (FIX 2) ──
// In-memory value is primary; file is backup written after every claim.
// On startup: counter = max(stored_next, highest_folder + 1, 2000) so the
// SKU never repeats even if /tmp is partially wiped.
var SKU_FILE = path.join(DATA_DIR, 'sku_counter.json');
var SKU_NEXT = 2000;

function scanHighestItemFolder(){
  var max = 0;
  try {
    fs.readdirSync(path.join(DATA_DIR, 'items')).forEach(function(f){
      var n = parseInt(f, 10);
      if(!isNaN(n) && n > max) max = n;
    });
  } catch(e){}
  return max;
}

function writeSkuFile(){
  try { fs.writeFileSync(SKU_FILE, JSON.stringify({next: SKU_NEXT})); }
  catch(e){ console.log('[SKU] write error:', e.message); }
}

function countDiskItems(){
  var itemsDir = path.join(DATA_DIR, 'items');
  var folders = 0, photos = 0;
  try {
    fs.readdirSync(itemsDir).forEach(function(name){
      var sub = path.join(itemsDir, name);
      var st;
      try { st = fs.statSync(sub); } catch(e){ return; }
      if(!st.isDirectory()) return;
      folders++;
      try {
        fs.readdirSync(sub).forEach(function(file){ if(/\.jpe?g$/i.test(file)) photos++; });
      } catch(e){}
    });
  } catch(e){}
  return { folders: folders, photos: photos };
}
function archiveItemFolder(sku, reason){
  var src = path.join(DATA_DIR, 'items', String(sku));
  if(!fs.existsSync(src)) return '';
  var root = path.join(DATA_DIR, 'archive');
  fs.mkdirSync(root, { recursive: true });
  var dest = path.join(root, String(sku) + '-' + Date.now());
  fs.renameSync(src, dest);
  console.log('[ARCHIVE] SKU ' + sku + ' kept at ' + dest + ' (' + (reason || 'archive') + ')');
  return dest;
}
function readListingFile(sku){
  var lp = path.join(DATA_DIR, 'items', String(sku), 'listing.json');
  if(!fs.existsSync(lp)) return null;
  try { return JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ return null; }
}
function writeListingFile(sku, rec){
  fs.writeFileSync(path.join(DATA_DIR, 'items', String(sku), 'listing.json'), JSON.stringify(rec, null, 2));
}
function hideListingOnPage(sku){
  var rec = readListingFile(sku);
  if(!rec) return false;
  rec.hidden_from_page = true;
  rec.hidden_at = new Date().toISOString();
  writeListingFile(sku, rec);
  return true;
}
function hideEveryListing(){
  var n = 0;
  var itemsDir = path.join(DATA_DIR, 'items');
  try {
    fs.readdirSync(itemsDir).forEach(function(name){
      if(hideListingOnPage(name)) n++;
    });
  } catch(e){}
  return n;
}
function deleteItemFolder(sku){
  var src = path.join(DATA_DIR, 'items', String(sku));
  if(!fs.existsSync(src)) return false;
  fs.rmSync(src, { recursive: true, force: true });
  console.log('[DELETE] SKU ' + sku + ' folder removed from disk');
  return true;
}
function initSku(){
  var stored = 0;
  try { if(fs.existsSync(SKU_FILE)) stored = JSON.parse(fs.readFileSync(SKU_FILE,'utf8')).next || 0; } catch(e){}
  var highest = scanHighestItemFolder();
  SKU_NEXT = Math.max(stored, highest + 1, 2000);
  writeSkuFile();
  var disk = countDiskItems();
  console.log('[SKU] Initialized next SKU to', SKU_NEXT, '(stored:', stored, '| highest folder:', highest, ')');
  console.log('[DISK] DATA_DIR=' + DATA_DIR + ' itemFolders=' + disk.folders + ' photoFiles=' + disk.photos);
}

// Claim and increment atomically (single-threaded event loop = atomic)
function getNextSku(){
  var current = SKU_NEXT;
  SKU_NEXT = SKU_NEXT + 1;
  writeSkuFile();
  return current;
}
// Peek without incrementing
function peekNextSku(){
  return SKU_NEXT;
}
// FIX 3 (Voice Intake Custom SKU): bump the shared counter past a client-chosen SKU number so it
// is never reissued to a later claim (from voice intake, the normal processor, or anything else).
function reserveSkuAtLeast(n){
  n = parseInt(n, 10) || 0;
  if(n >= SKU_NEXT){ SKU_NEXT = n + 1; writeSkuFile(); }
}

initSku();

const SCANNER_HTML = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, user-scalable=no\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"theme-color\" content=\"#000000\">\n<title>XRT Floor Scanner</title>\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link href=\"https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Mono:wght@400;500&family=Barlow:wght@400;600;700;900&display=swap\" rel=\"stylesheet\">\n<style>\n:root{--bg:#111;--surface:#1a1a1a;--border:#2c2c2c;--text:#f2f2f2;--muted:#555;--accent:#e8ff00;--keep:#00e676;--lot:#ff9f1c;--recycle:#ff1744;--keep-dark:#003d1a;--lot-dark:#3d2000;--recycle-dark:#4a000e;--display:'Bebas Neue',sans-serif;--body:'Barlow',sans-serif;--mono:'DM Mono',monospace;}\n*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}\nhtml,body{height:100%;overflow:hidden;background:#000;font-family:var(--body);color:var(--text);user-select:none;touch-action:manipulation;}\n.screen{position:fixed;inset:0;display:none;flex-direction:column;}.screen.active{display:flex;}\n#scannerScreen{background:#000;}\n#videoEl{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;}\n.vf-overlay{position:absolute;inset:0;pointer-events:none;}\n.vf-corner{position:absolute;width:32px;height:32px;border-color:var(--accent);border-style:solid;opacity:0.85;}\n.vf-corner.tl{top:22%;left:10%;border-width:3px 0 0 3px;}.vf-corner.tr{top:22%;right:10%;border-width:3px 3px 0 0;}\n.vf-corner.bl{bottom:30%;left:10%;border-width:0 0 3px 3px;}.vf-corner.br{bottom:30%;right:10%;border-width:0 3px 3px 0;}\n.scan-line{position:absolute;left:10%;right:10%;height:2px;background:linear-gradient(90deg,transparent,var(--accent),transparent);top:22%;opacity:0;animation:scanAnim 2.4s ease-in-out infinite;}\n.scan-line.active{opacity:1;}@keyframes scanAnim{0%{top:22%;}50%{top:70%;}100%{top:22%;}}\n.scanner-topbar{position:absolute;top:0;left:0;right:0;padding:16px 18px 12px;display:flex;align-items:center;justify-content:space-between;background:linear-gradient(to bottom,rgba(0,0,0,0.88),transparent);z-index:10;}\n.topbar-brand{font-family:var(--display);font-size:1.6rem;letter-spacing:0.06em;color:#fff;line-height:1;}.topbar-brand span{color:var(--accent);}\n.topbar-right{display:flex;gap:10px;align-items:center;}\n.icon-btn{width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.15);display:flex;align-items:center;justify-content:center;cursor:pointer;backdrop-filter:blur(8px);}\n.mode-badge{font-family:var(--mono);font-size:0.58rem;letter-spacing:0.1em;text-transform:uppercase;padding:5px 10px;border-radius:100px;border:1px solid rgba(255,255,255,0.2);color:#ccc;background:rgba(0,0,0,0.4);}\n.mode-badge.auto{color:var(--accent);border-color:rgba(232,255,0,0.4);}\n.status-pill{position:absolute;bottom:28%;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.72);border:1px solid rgba(255,255,255,0.1);backdrop-filter:blur(12px);border-radius:100px;padding:8px 20px;font-family:var(--mono);font-size:0.65rem;letter-spacing:0.12em;text-transform:uppercase;color:var(--muted);white-space:nowrap;transition:all 0.2s;z-index:10;}\n.status-pill.scanning{color:var(--accent);border-color:rgba(232,255,0,0.35);}.status-pill.ready{color:#fff;}.status-pill.waiting{color:var(--lot);border-color:rgba(255,159,28,0.35);}\n.scanner-bottombar{position:absolute;bottom:0;left:0;right:0;padding:16px 24px calc(env(safe-area-inset-bottom) + 18px);background:linear-gradient(to top,rgba(0,0,0,0.92),transparent);z-index:10;display:flex;align-items:center;justify-content:space-between;}\n.threshold-display{display:flex;flex-direction:column;}\n.threshold-display .label{font-family:var(--mono);font-size:0.55rem;color:var(--muted);letter-spacing:0.1em;text-transform:uppercase;}\n.threshold-display .value{font-family:var(--display);font-size:1.8rem;color:var(--accent);line-height:1;}\n.scan-btn{width:72px;height:72px;border-radius:50%;background:#fff;border:3px solid rgba(255,255,255,0.25);display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform 0.1s,background 0.1s;position:relative;}\n.scan-btn::after{content:'';position:absolute;inset:-7px;border-radius:50%;border:2px solid rgba(255,255,255,0.18);}\n.scan-btn:active{transform:scale(0.91);background:#ddd;}\n.scan-btn.locked{background:#333;cursor:not-allowed;}\n.scan-btn.locked svg{stroke:#666;}\n.scan-btn.locked:active{transform:none;}\n.sound-toggle{display:flex;flex-direction:column;align-items:flex-end;}\n.sound-toggle .label{font-family:var(--mono);font-size:0.55rem;color:var(--muted);letter-spacing:0.1em;text-transform:uppercase;margin-bottom:4px;}\n.pack-btn{background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.14);border-radius:5px;padding:5px 12px;font-family:var(--mono);font-size:0.62rem;color:#ccc;cursor:pointer;letter-spacing:0.06em;}\n#resultScreen{z-index:50;justify-content:center;align-items:center;}\n#resultScreen.keep{background:var(--keep-dark);}\n#resultScreen.lot{background:var(--lot-dark);}\n#resultScreen.recycle{background:var(--recycle-dark);}\n.result-glow{position:absolute;inset:0;pointer-events:none;opacity:0;}\n#resultScreen.keep .result-glow{background:radial-gradient(ellipse at center,rgba(0,230,118,0.2) 0%,transparent 70%);opacity:1;}\n#resultScreen.lot .result-glow{background:radial-gradient(ellipse at center,rgba(255,159,28,0.2) 0%,transparent 70%);opacity:1;}\n#resultScreen.recycle .result-glow{background:radial-gradient(ellipse at center,rgba(255,23,68,0.2) 0%,transparent 70%);opacity:1;}\n.result-inner{position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;padding:0 28px;text-align:center;width:100%;}\n.result-verdict-word{font-family:var(--display);font-size:clamp(5.5rem,24vw,10rem);line-height:0.88;letter-spacing:0.03em;animation:verdictPop 0.32s cubic-bezier(0.34,1.56,0.64,1) both;}\n#resultScreen.keep .result-verdict-word{color:var(--keep);}\n#resultScreen.lot .result-verdict-word{color:var(--lot);}\n#resultScreen.recycle .result-verdict-word{color:var(--recycle);}\n@keyframes verdictPop{from{transform:scale(0.65);opacity:0;}to{transform:scale(1);opacity:1;}}\n.result-divider{width:48px;height:2px;margin:14px auto;opacity:0.35;}\n#resultScreen.keep .result-divider{background:var(--keep);}\n#resultScreen.lot .result-divider{background:var(--lot);}\n#resultScreen.recycle .result-divider{background:var(--recycle);}\n.result-item-name{font-size:1.1rem;font-weight:700;line-height:1.3;color:rgba(255,255,255,0.88);max-width:300px;animation:fadeUp 0.36s 0.12s both;}\n.result-price{font-family:var(--display);font-size:2.8rem;margin-top:10px;animation:fadeUp 0.36s 0.2s both;}\n#resultScreen.keep .result-price{color:var(--keep);}\n#resultScreen.lot .result-price{color:var(--lot);}\n#resultScreen.recycle .result-price{color:var(--recycle);}\n.result-price-label{font-family:var(--mono);font-size:0.58rem;letter-spacing:0.14em;color:rgba(255,255,255,0.38);text-transform:uppercase;margin-top:-2px;animation:fadeUp 0.36s 0.24s both;}\n.result-reason{margin-top:16px;font-size:0.88rem;color:rgba(255,255,255,0.5);max-width:280px;line-height:1.55;animation:fadeUp 0.36s 0.28s both;}\n@keyframes fadeUp{from{opacity:0;transform:translateY(12px);}to{opacity:1;transform:translateY(0);}}\n.result-countdown{position:absolute;bottom:44px;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;}\n.countdown-bar-track{width:130px;height:3px;background:rgba(255,255,255,0.1);border-radius:2px;overflow:hidden;}\n.countdown-bar{height:100%;border-radius:2px;}\n#resultScreen.keep .countdown-bar{background:var(--keep);}\n#resultScreen.lot .countdown-bar{background:var(--lot);}\n#resultScreen.recycle .countdown-bar{background:var(--recycle);}\n.countdown-label{font-family:var(--mono);font-size:0.58rem;letter-spacing:0.1em;color:rgba(255,255,255,0.28);text-transform:uppercase;}\n#loadingScreen{background:#080808;z-index:40;justify-content:center;align-items:center;gap:22px;}\n.loading-ring{width:60px;height:60px;border-radius:50%;border:2px solid var(--border);border-top-color:var(--accent);animation:spin 0.72s linear infinite;}\n@keyframes spin{to{transform:rotate(360deg);}}\n.loading-info{text-align:center;}\n.loading-step{font-family:var(--display);font-size:1.5rem;letter-spacing:0.05em;color:#fff;margin-bottom:5px;}\n.loading-sub{font-family:var(--mono);font-size:0.6rem;color:var(--muted);letter-spacing:0.1em;text-transform:uppercase;}\n#historyScreen{z-index:60;background:var(--bg);flex-direction:column;}\n.history-topbar{padding:16px 18px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--border);}\n.history-title{font-family:var(--display);font-size:1.8rem;letter-spacing:0.04em;}\n.history-actions{display:flex;gap:10px;}\n.history-btn{font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;text-transform:uppercase;padding:8px 14px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;}\n.history-btn.accent{border-color:var(--accent);color:var(--accent);}\n.history-list{flex:1;overflow-y:auto;padding:12px 16px;}\n.history-item{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--border);}\n.history-verdict{font-family:var(--display);font-size:1.1rem;letter-spacing:0.04em;width:80px;flex-shrink:0;}\n.history-verdict.keep{color:var(--keep);}.history-verdict.lot{color:var(--lot);}.history-verdict.recycle{color:var(--recycle);}\n.history-info{flex:1;min-width:0;}\n.history-name{font-size:0.85rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}\n.history-price{font-family:var(--mono);font-size:0.65rem;color:var(--muted);margin-top:2px;}\n.history-time{font-family:var(--mono);font-size:0.58rem;color:var(--border);flex-shrink:0;}\n.history-empty{text-align:center;padding:60px 20px;font-family:var(--mono);font-size:0.65rem;color:var(--muted);letter-spacing:0.08em;text-transform:uppercase;}\n.legend-bar{display:flex;gap:0;border-bottom:1px solid var(--border);}\n.legend-item{flex:1;text-align:center;padding:8px 4px;font-family:var(--mono);font-size:0.55rem;letter-spacing:0.08em;text-transform:uppercase;}\n.legend-item.keep{color:var(--keep);}.legend-item.lot{color:var(--lot);}.legend-item.recycle{color:var(--recycle);}\n#settingsPanel{position:fixed;bottom:0;left:0;right:0;background:var(--surface);border-top:1px solid var(--border);border-radius:20px 20px 0 0;padding:18px 24px calc(env(safe-area-inset-bottom) + 28px);z-index:100;transform:translateY(100%);transition:transform 0.3s cubic-bezier(0.32,0.72,0,1);}\n#settingsPanel.open{transform:translateY(0);}\n.settings-handle{width:40px;height:4px;background:var(--border);border-radius:2px;margin:0 auto 22px;}\n.settings-title{font-family:var(--display);font-size:1.6rem;letter-spacing:0.04em;margin-bottom:26px;}\n.setting-row{margin-bottom:24px;}\n.setting-label{font-family:var(--mono);font-size:0.6rem;letter-spacing:0.12em;text-transform:uppercase;color:var(--muted);margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;}\n.setting-label span{font-size:0.8rem;color:var(--accent);font-family:var(--display);letter-spacing:0.06em;}\n.threshold-slider{width:100%;-webkit-appearance:none;appearance:none;height:4px;background:var(--border);border-radius:2px;outline:none;}\n.threshold-slider::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;border-radius:50%;background:var(--accent);cursor:pointer;border:3px solid #000;box-shadow:0 0 0 2px var(--accent);}\n.lot-slider::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;border-radius:50%;background:var(--lot);cursor:pointer;border:3px solid #000;box-shadow:0 0 0 2px var(--lot);}\n.toggle-row{display:grid;grid-template-columns:1fr 1fr;gap:10px;}\n.toggle-opt{border:1.5px solid var(--border);border-radius:10px;padding:14px 16px;cursor:pointer;transition:all 0.15s;text-align:center;}\n.toggle-opt.selected{border-color:var(--accent);background:rgba(232,255,0,0.06);}\n.toggle-opt-name{font-weight:700;font-size:0.95rem;margin-bottom:4px;}\n.toggle-opt-desc{font-family:var(--mono);font-size:0.58rem;color:var(--muted);line-height:1.4;}\n.toggle-opt.selected .toggle-opt-name{color:var(--accent);}\n.settings-close{width:100%;margin-top:6px;padding:15px;background:var(--border);border:none;border-radius:10px;font-family:var(--display);font-size:1.15rem;letter-spacing:0.06em;color:var(--text);cursor:pointer;}\n.settings-backdrop{position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:99;display:none;backdrop-filter:blur(3px);}\n.settings-backdrop.open{display:block;}\n</style>\n</head>\n<body>\n<div class=\"screen active\" id=\"scannerScreen\">\n  <video id=\"videoEl\" autoplay playsinline muted></video>\n  <canvas id=\"captureCanvas\" style=\"display:none\"></canvas>\n  <div class=\"vf-overlay\">\n    <div class=\"vf-corner tl\"></div><div class=\"vf-corner tr\"></div>\n    <div class=\"vf-corner bl\"></div><div class=\"vf-corner br\"></div>\n    <div class=\"scan-line\" id=\"scanLine\"></div>\n  </div>\n  <div class=\"scanner-topbar\">\n    <div class=\"topbar-brand\">XRT<span>&#183;</span>SCAN</div>\n    <div class=\"topbar-right\">\n      <div class=\"mode-badge\" id=\"modeBadge\">MANUAL</div>\n      <div class=\"icon-btn\" onclick=\"showHistory()\">\n        <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"white\" stroke-width=\"1.8\" width=\"18\" height=\"18\">\n          <path d=\"M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z\"/>\n        </svg>\n      </div>\n      <div class=\"icon-btn\" onclick=\"openSettings()\">\n        <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"white\" stroke-width=\"1.8\" width=\"18\" height=\"18\">\n          <circle cx=\"12\" cy=\"12\" r=\"3\"/>\n          <path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"/>\n        </svg>\n      </div>\n    </div>\n  </div>\n  <div class=\"status-pill\" id=\"statusPill\">Starting camera...</div>\n  <div class=\"scanner-bottombar\">\n    <div class=\"threshold-display\">\n      <div class=\"label\">Min Value</div>\n      <div class=\"value\" id=\"thresholdDisplay\">$30</div>\n    </div>\n    <div class=\"scan-btn\" id=\"scanBtn\" onclick=\"triggerManualScan()\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"black\" stroke-width=\"2.2\" width=\"30\" height=\"30\">\n        <circle cx=\"11\" cy=\"11\" r=\"8\"/><path d=\"m21 21-4.35-4.35\"/>\n      </svg>\n    </div>\n    <div class=\"sound-toggle\">\n      <div class=\"label\">Sound Pack</div>\n      <div class=\"pack-btn\" id=\"packToggleBtn\" onclick=\"cycleSoundPack()\">PACK 1</div>\n    </div>\n  </div>\n</div>\n\n<div class=\"screen\" id=\"loadingScreen\">\n  <div class=\"loading-ring\"></div>\n  <div class=\"loading-info\">\n    <div class=\"loading-step\" id=\"loadingStep\">Identifying item...</div>\n    <div class=\"loading-sub\" id=\"loadingSub\">Checking eBay sold listings</div>\n  </div>\n</div>\n\n<div class=\"screen\" id=\"resultScreen\" onclick=\"dismissResult()\">\n  <div class=\"result-glow\"></div>\n  <div class=\"result-inner\">\n    <div class=\"result-verdict-word\" id=\"resultVerdict\">KEEP</div>\n    <div class=\"result-divider\"></div>\n    <div class=\"result-item-name\" id=\"resultItemName\">--</div>\n    <div class=\"result-price\" id=\"resultPrice\">--</div>\n    <div class=\"result-price-label\" id=\"resultPriceLabel\">avg sold on eBay</div>\n    <div class=\"result-reason\" id=\"resultReason\">--</div>\n  </div>\n  <div class=\"result-countdown\">\n    <div class=\"countdown-bar-track\">\n      <div class=\"countdown-bar\" id=\"countdownBar\" style=\"width:100%\"></div>\n    </div>\n    <div class=\"countdown-label\">Tap to scan next item</div>\n  </div>\n</div>\n\n<div class=\"screen\" id=\"historyScreen\">\n  <div class=\"history-topbar\">\n    <div class=\"history-title\">Scan History</div>\n    <div class=\"history-actions\">\n      <button class=\"history-btn accent\" onclick=\"copyHistory()\">Export CSV</button>\n      <button class=\"history-btn\" onclick=\"hideHistory()\">Close</button>\n    </div>\n  </div>\n  <div class=\"legend-bar\">\n    <div class=\"legend-item keep\">&#9646; Keep</div>\n    <div class=\"legend-item lot\">&#9646; Lot</div>\n    <div class=\"legend-item recycle\">&#9646; Recycle</div>\n  </div>\n  <div class=\"history-list\" id=\"historyList\">\n    <div class=\"history-empty\">No scans yet this session</div>\n  </div>\n</div>\n\n<div class=\"settings-backdrop\" id=\"settingsBackdrop\" onclick=\"closeSettings()\"></div>\n<div id=\"settingsPanel\">\n  <div class=\"settings-handle\"></div>\n  <div class=\"settings-title\">Settings</div>\n  <div class=\"setting-row\">\n    <div class=\"setting-label\">Sell Threshold (single unit) <span id=\"sliderValueLabel\">$30</span></div>\n    <input type=\"range\" class=\"threshold-slider\" id=\"thresholdSlider\" min=\"20\" max=\"80\" value=\"30\" step=\"5\" oninput=\"updateThreshold(this.value)\">\n  </div>\n  <div class=\"setting-row\">\n    <div class=\"setting-label\">Lot Minimum (per unit) <span id=\"lotValueLabel\">$8</span></div>\n    <input type=\"range\" class=\"threshold-slider lot-slider\" id=\"lotSlider\" min=\"3\" max=\"25\" value=\"8\" step=\"1\" oninput=\"updateLotThreshold(this.value)\">\n  </div>\n  <div class=\"setting-row\">\n    <div class=\"setting-label\">Scan Mode</div>\n    <div class=\"toggle-row\">\n      <div class=\"toggle-opt selected\" id=\"modeManualOpt\" onclick=\"setScanMode('manual')\">\n        <div class=\"toggle-opt-name\">Manual</div>\n        <div class=\"toggle-opt-desc\">Tap button to scan only.</div>\n      </div>\n      <div class=\"toggle-opt\" id=\"modeAutoOpt\" onclick=\"setScanMode('auto')\">\n        <div class=\"toggle-opt-name\">Auto</div>\n        <div class=\"toggle-opt-desc\">Fires when camera is steady.</div>\n      </div>\n    </div>\n  </div>\n  <div class=\"setting-row\">\n    <div class=\"setting-label\">Sound Pack</div>\n    <div class=\"toggle-row\">\n      <div class=\"toggle-opt selected\" id=\"pack1Opt\" onclick=\"selectPack(1)\">\n        <div class=\"toggle-opt-name\">Pack 1</div>\n        <div class=\"toggle-opt-desc\">Cash register / Chime / Buzzer</div>\n      </div>\n      <div class=\"toggle-opt\" id=\"pack2Opt\" onclick=\"selectPack(2)\">\n        <div class=\"toggle-opt-name\">Pack 2</div>\n        <div class=\"toggle-opt-desc\">Rising chime / Ding / Low thud</div>\n      </div>\n    </div>\n  </div>\n  <button class=\"settings-close\" onclick=\"closeSettings()\">Done</button>\n</div>\n\n<script>\nvar threshold=30,lotThreshold=8,soundPack=1,isAnalyzing=false,countdownTimer=null;\nvar lastFrameData=null,stableFrames=0,motionInterval=null,scanMode='manual';\nvar scanLocked=false,cooldownTimer=null,cooldownTick=null;\nvar STABLE_NEEDED=8,MOTION_MS=220,RESULT_MS=5000,COOLDOWN_MS=2000;\nvar scanHistory=[];\nvar audioCtx=new(window.AudioContext||window.webkitAudioContext)();\n\nfunction playCashRegister(){var ctx=audioCtx,now=ctx.currentTime;var c=ctx.createOscillator(),cg=ctx.createGain();c.connect(cg);cg.connect(ctx.destination);c.frequency.setValueAtTime(1200,now);c.frequency.exponentialRampToValueAtTime(800,now+0.05);cg.gain.setValueAtTime(0.28,now);cg.gain.exponentialRampToValueAtTime(0.001,now+0.07);c.start(now);c.stop(now+0.08);[[0.1,1046],[0.18,1318],[0.27,1568]].forEach(function(x){var o=ctx.createOscillator(),g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.type='sine';o.frequency.value=x[1];g.gain.setValueAtTime(0.26,now+x[0]);g.gain.exponentialRampToValueAtTime(0.001,now+x[0]+0.38);o.start(now+x[0]);o.stop(now+x[0]+0.39);});}\nfunction playMidChime(){var ctx=audioCtx,now=ctx.currentTime;[659,784].forEach(function(f,i){var o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.connect(g);g.connect(ctx.destination);o.frequency.value=f;var t=now+i*0.14;g.gain.setValueAtTime(0.28,t);g.gain.exponentialRampToValueAtTime(0.001,t+0.5);o.start(t);o.stop(t+0.51);});}\nfunction playBuzzer(){var ctx=audioCtx,now=ctx.currentTime;[0,0.2].forEach(function(t){var o=ctx.createOscillator(),g=ctx.createGain();o.type='sawtooth';o.connect(g);g.connect(ctx.destination);o.frequency.setValueAtTime(145,now+t);o.frequency.exponentialRampToValueAtTime(88,now+t+0.15);g.gain.setValueAtTime(0.32,now+t);g.gain.exponentialRampToValueAtTime(0.001,now+t+0.16);o.start(now+t);o.stop(now+t+0.17);});}\nfunction playRisingChime(){var ctx=audioCtx,now=ctx.currentTime;[523,659,784,1047].forEach(function(f,i){var o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.connect(g);g.connect(ctx.destination);o.frequency.value=f;var t=now+i*0.11;g.gain.setValueAtTime(0.24,t);g.gain.exponentialRampToValueAtTime(0.001,t+0.55);o.start(t);o.stop(t+0.56);});}\nfunction playSingleDing(){var ctx=audioCtx,now=ctx.currentTime;var o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.connect(g);g.connect(ctx.destination);o.frequency.value=880;g.gain.setValueAtTime(0.3,now);g.gain.exponentialRampToValueAtTime(0.001,now+0.6);o.start(now);o.stop(now+0.61);}\nfunction playLowThud(){var ctx=audioCtx,now=ctx.currentTime;var o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.connect(g);g.connect(ctx.destination);o.frequency.setValueAtTime(185,now);o.frequency.exponentialRampToValueAtTime(50,now+0.24);g.gain.setValueAtTime(0.5,now);g.gain.exponentialRampToValueAtTime(0.001,now+0.28);o.start(now);o.stop(now+0.29);setTimeout(function(){var o2=ctx.createOscillator(),g2=ctx.createGain();o2.type='sine';o2.connect(g2);g2.connect(ctx.destination);o2.frequency.setValueAtTime(120,ctx.currentTime);o2.frequency.exponentialRampToValueAtTime(38,ctx.currentTime+0.2);g2.gain.setValueAtTime(0.3,ctx.currentTime);g2.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.22);o2.start(ctx.currentTime);o2.stop(ctx.currentTime+0.23);},170);}\n\nfunction playSound(verdict){\n  audioCtx.resume();\n  var v=verdict.toUpperCase();\n  if(soundPack===1){if(v==='KEEP')playCashRegister();else if(v==='LOT')playMidChime();else playBuzzer();}\n  else{if(v==='KEEP')playRisingChime();else if(v==='LOT')playSingleDing();else playLowThud();}\n}\n\nfunction startCamera(){navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false}).then(function(stream){var v=document.getElementById('videoEl');v.srcObject=stream;v.play();setStatus('Ready','ready');startMotionDetection();}).catch(function(e){setStatus('Camera error: '+e.message,'');});}\n\nfunction startMotionDetection(){var video=document.getElementById('videoEl');var canvas=document.getElementById('captureCanvas');if(motionInterval)clearInterval(motionInterval);motionInterval=setInterval(function(){if(isAnalyzing||scanLocked||scanMode!=='auto'||!video.videoWidth)return;canvas.width=80;canvas.height=45;var ctx=canvas.getContext('2d');ctx.drawImage(video,0,0,80,45);var frame=ctx.getImageData(0,0,80,45).data;if(lastFrameData){var diff=0;for(var i=0;i<frame.length;i+=4)diff+=Math.abs(frame[i]-lastFrameData[i]);var avg=diff/(frame.length/4);if(avg<6){stableFrames++;if(stableFrames===3)setStatus('Hold still...','scanning');if(stableFrames>=STABLE_NEEDED){stableFrames=0;lastFrameData=null;captureAndAnalyze();}}else{stableFrames=0;if(!isAnalyzing&&!scanLocked)setStatus('Point at item','');}}lastFrameData=new Uint8ClampedArray(frame);},MOTION_MS);}\n\nfunction captureAndAnalyze(){var video=document.getElementById('videoEl');var canvas=document.getElementById('captureCanvas');var maxW=800;var scale=Math.min(1,maxW/video.videoWidth);canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);analyze(canvas.toDataURL('image/jpeg',0.75).split(',')[1]);}\n\nfunction triggerManualScan(){if(isAnalyzing||scanLocked)return;stableFrames=0;captureAndAnalyze();}\n\nfunction lockScanner(ms){\n  scanLocked=true;\n  var btn=document.getElementById('scanBtn');\n  btn.classList.add('locked');\n  var remaining=Math.ceil(ms/1000);\n  setStatus('Ready in '+remaining+'s...','waiting');\n  if(cooldownTick)clearInterval(cooldownTick);\n  cooldownTick=setInterval(function(){remaining--;if(remaining<=0){clearInterval(cooldownTick);}else{setStatus('Ready in '+remaining+'s...','waiting');}},1000);\n  clearTimeout(cooldownTimer);\n  cooldownTimer=setTimeout(function(){scanLocked=false;btn.classList.remove('locked');setStatus(scanMode==='auto'?'Point at item':'Ready','ready');},ms);\n}\n\nvar steps=[['Identifying item...','Vision scan in progress'],['Searching eBay...','Checking sold listings'],['Evaluating lot potential...','Checking demand velocity'],['Almost done...','Generating verdict']];\n\nfunction analyze(imageBase64){\n  if(isAnalyzing||scanLocked)return;\n  isAnalyzing=true;\n  showScreen('loadingScreen');\n  var si=0;updateStep(0);\n  var iv=setInterval(function(){si=Math.min(si+1,steps.length-1);updateStep(si);},2200);\n  fetch('/api/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:imageBase64,threshold:threshold,lotThreshold:lotThreshold})})\n  .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})\n  .then(function(data){clearInterval(iv);showResult(data);})\n  .catch(function(e){clearInterval(iv);showResult({verdict:'KEEP',item_name:'Network error - set aside',avg_sold_price:0,reason:'Could not reach server. Set aside for manual review.'});});\n}\n\nfunction updateStep(i){document.getElementById('loadingStep').textContent=steps[i][0];document.getElementById('loadingSub').textContent=steps[i][1];}\n\nfunction showResult(r){\n  var verdict=(r.verdict||'KEEP').toUpperCase();\n  var rs=document.getElementById('resultScreen');\n  var cls=verdict==='KEEP'?'keep':verdict==='LOT'?'lot':'recycle';\n  rs.className='screen active '+cls;\n  document.getElementById('resultVerdict').textContent=verdict;\n  document.getElementById('resultItemName').textContent=r.item_name||'Set aside for review';\n  var priceVal=r.avg_sold_price&&r.avg_sold_price>0?'$'+Number(r.avg_sold_price).toFixed(0):'--';\n  document.getElementById('resultPrice').textContent=priceVal;\n  document.getElementById('resultPriceLabel').textContent=verdict==='LOT'?'est. per unit':'avg sold on eBay';\n  document.getElementById('resultReason').textContent=r.reason||'';\n  showScreen('resultScreen');\n  playSound(verdict);\n  var now=new Date();\n  var timeStr=now.getHours()+':'+(now.getMinutes()<10?'0':'')+now.getMinutes();\n  scanHistory.unshift({verdict:verdict,item_name:r.item_name||'Unknown',avg_sold_price:r.avg_sold_price||0,reason:r.reason||'',time:timeStr});\n  var bar=document.getElementById('countdownBar');\n  bar.style.transition='none';bar.style.width='100%';\n  setTimeout(function(){bar.style.transition='width '+RESULT_MS+'ms linear';bar.style.width='0%';},30);\n  clearTimeout(countdownTimer);\n  countdownTimer=setTimeout(function(){dismissResult();},RESULT_MS);\n}\n\nfunction dismissResult(){\n  clearTimeout(countdownTimer);\n  isAnalyzing=false;stableFrames=0;lastFrameData=null;\n  showScreen('scannerScreen');\n  lockScanner(COOLDOWN_MS);\n}\n\nfunction showScreen(id){document.querySelectorAll('.screen').forEach(function(s){s.classList.remove('active');});document.getElementById(id).classList.add('active');}\nfunction setStatus(t,c){var p=document.getElementById('statusPill');p.textContent=t;p.className='status-pill'+(c?' '+c:'');}\n\nfunction showHistory(){\n  var list=document.getElementById('historyList');\n  if(scanHistory.length===0){list.innerHTML='<div class=\"history-empty\">No scans yet this session</div>';}\n  else{\n    var counts={KEEP:0,LOT:0,RECYCLE:0};\n    scanHistory.forEach(function(s){if(counts[s.verdict]!==undefined)counts[s.verdict]++;});\n    list.innerHTML='<div style=\"font-family:var(--mono);font-size:0.6rem;color:var(--muted);padding:10px 0 16px;letter-spacing:0.08em;\">SESSION: '+scanHistory.length+' scans &nbsp;|&nbsp; <span style=\"color:var(--keep)\">'+counts.KEEP+' KEEP</span> &nbsp;|&nbsp; <span style=\"color:var(--lot)\">'+counts.LOT+' LOT</span> &nbsp;|&nbsp; <span style=\"color:var(--recycle)\">'+counts.RECYCLE+' RECYCLE</span></div>'+\n    scanHistory.map(function(s){\n      var v=s.verdict.toUpperCase();\n      var cls=v==='KEEP'?'keep':v==='LOT'?'lot':'recycle';\n      var price=s.avg_sold_price>0?'$'+Number(s.avg_sold_price).toFixed(0):'--';\n      return '<div class=\"history-item\"><div class=\"history-verdict '+cls+'\">'+v+'</div><div class=\"history-info\"><div class=\"history-name\">'+s.item_name+'</div><div class=\"history-price\">'+price+' &middot; '+s.reason.slice(0,55)+'...</div></div><div class=\"history-time\">'+s.time+'</div></div>';\n    }).join('');\n  }\n  showScreen('historyScreen');\n}\n\nfunction hideHistory(){showScreen('scannerScreen');}\n\nfunction copyHistory(){\n  if(scanHistory.length===0){alert('No scans to export yet.');return;}\n  var csv='Time,Verdict,Item,Avg Unit Price,Reason\\n';\n  csv+=scanHistory.map(function(s){return s.time+','+s.verdict+',\"'+s.item_name.replace(/\"/g,'')+'\",'+s.avg_sold_price+',\"'+s.reason.replace(/\"/g,'')+'\"';}).join('\\n');\n  navigator.clipboard.writeText(csv).then(function(){alert('Copied! Paste into any spreadsheet.');}).catch(function(){alert('Copy failed - try again.');});\n}\n\nfunction updateThreshold(v){threshold=parseInt(v);document.getElementById('sliderValueLabel').textContent='$'+threshold;document.getElementById('thresholdDisplay').textContent='$'+threshold;}\nfunction updateLotThreshold(v){lotThreshold=parseInt(v);document.getElementById('lotValueLabel').textContent='$'+v;}\nfunction setScanMode(mode){scanMode=mode;document.getElementById('modeManualOpt').classList.toggle('selected',mode==='manual');document.getElementById('modeAutoOpt').classList.toggle('selected',mode==='auto');var badge=document.getElementById('modeBadge');badge.textContent=mode.toUpperCase();badge.className='mode-badge'+(mode==='auto'?' auto':'');document.getElementById('scanLine').classList.toggle('active',mode==='auto');setStatus(mode==='auto'?'Point at item':'Ready','ready');stableFrames=0;lastFrameData=null;}\nfunction openSettings(){document.getElementById('settingsPanel').classList.add('open');document.getElementById('settingsBackdrop').classList.add('open');}\nfunction closeSettings(){document.getElementById('settingsPanel').classList.remove('open');document.getElementById('settingsBackdrop').classList.remove('open');}\nfunction selectPack(n){soundPack=n;document.getElementById('pack1Opt').classList.toggle('selected',n===1);document.getElementById('pack2Opt').classList.toggle('selected',n===2);document.getElementById('packToggleBtn').textContent='PACK '+n;playSound('KEEP');}\nfunction cycleSoundPack(){selectPack(soundPack===1?2:1);}\nwindow.addEventListener('load',function(){audioCtx.resume();startCamera();});\ndocument.addEventListener('visibilitychange',function(){\n  if(document.visibilityState==='visible'){\n    var video=document.getElementById('videoEl');\n    if(!video.srcObject||video.paused){startCamera();}\n  }\n});\ndocument.addEventListener('touchstart',function(){audioCtx.resume();},{once:true});\ndocument.addEventListener('click',function(){audioCtx.resume();},{once:true});\n</script>\n</body>\n</html>";
const PROCESSOR_HTML = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, user-scalable=no\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"theme-color\" content=\"#0f0f0f\">\n<title>XRT Processor</title>\n<link href=\"https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Barlow:wght@400;600;700;900&family=DM+Mono:wght@400;500&display=swap\" rel=\"stylesheet\">\n<style>\n:root{--bg:#0f0f0f;--surface:#1a1a1a;--surface2:#222;--border:#2c2c2c;--text:#f2f2f2;--muted:#666;--accent:#e8ff00;--green:#00e676;--red:#ff1744;--orange:#ff9f1c;--blue:#448aff;--display:'Bebas Neue',sans-serif;--body:'Barlow',sans-serif;--mono:'DM Mono',monospace;}\n*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}\nhtml,body{height:100%;overflow:hidden;background:var(--bg);font-family:var(--body);color:var(--text);user-select:none;touch-action:manipulation;}\n.screen{position:fixed;inset:0;display:none;flex-direction:column;background:var(--bg);}.screen.active{display:flex;}\n.topbar{display:flex;align-items:center;justify-content:space-between;padding:14px 20px 12px;background:var(--bg);border-bottom:1px solid var(--border);flex-shrink:0;gap:10px;}\n.topbar-brand{font-family:var(--display);font-size:1.3rem;letter-spacing:0.06em;color:var(--text);white-space:nowrap;}.topbar-brand span{color:var(--accent);}\n.topbar-right{font-family:var(--mono);font-size:0.65rem;letter-spacing:0.1em;color:var(--accent);text-align:right;}\n.back-btn{background:transparent;border:1px solid var(--border);color:var(--muted);padding:6px 12px;border-radius:6px;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;cursor:pointer;white-space:nowrap;flex-shrink:0;}\n.back-btn:active{background:var(--surface2);}\n.status-dot{width:10px;height:10px;border-radius:50%;background:var(--green);flex-shrink:0;}\n.status-dot.offline{background:var(--orange);}\n.status-row{display:flex;align-items:center;gap:6px;}\n.status-text{font-family:var(--mono);font-size:0.6rem;color:var(--muted);letter-spacing:0.08em;}\n.scroll-content{flex:1;overflow-y:auto;padding:22px 20px;}\n.btn{width:100%;padding:18px;border:none;border-radius:8px;font-family:var(--display);font-size:1.3rem;letter-spacing:0.06em;cursor:pointer;transition:all 0.15s;margin-bottom:10px;}\n.btn-primary{background:var(--accent);color:#000;}.btn-primary:active{background:#c8df00;}\n.btn-primary:disabled{background:var(--border);color:var(--muted);cursor:not-allowed;}\n#vSticky{flex-shrink:0;padding:8px 12px 12px;background:#141414;border-top:1px solid #2c2c2c;}#voiceScreen .scroll-content{scroll-padding-bottom:16px;}#vBlockList:empty{display:none;}#vBlockList{display:flex;flex-direction:column;gap:6px;margin-bottom:8px;}.v-block-sum{display:flex;align-items:center;justify-content:space-between;width:100%;margin:0;padding:6px 10px;border:1px solid #ff9f1c;border-radius:8px;background:rgba(255,159,28,0.12);color:#ff9f1c;font-size:14px;line-height:1.2;font-family:inherit;cursor:pointer;}.v-block-sum:after{content:'';width:7px;height:7px;border-right:2px solid #ff9f1c;border-bottom:2px solid #ff9f1c;transform:rotate(45deg);margin-left:8px;flex:0 0 auto;}.v-block-rows{display:none;flex-wrap:wrap;gap:6px;}#vBlockList.open .v-block-rows{display:flex;}#vBlockList.open .v-block-sum:after{transform:rotate(-135deg);margin-top:4px;}.v-block{display:inline-flex;width:auto;max-width:100%;text-align:left;margin:0;padding:4px 8px;border:1px solid #ff9f1c;border-radius:999px;background:rgba(255,159,28,0.12);color:#ff9f1c;font-size:13px;line-height:1.2;font-family:inherit;cursor:pointer;}.v-missing{outline:3px solid #ff9f1c;outline-offset:3px;border-radius:8px;box-shadow:0 0 0 4px rgba(255,159,28,0.55);background:rgba(255,159,28,0.16);}.btn-blocked{opacity:0.72;}\n.btn-secondary{background:var(--surface2);color:var(--text);border:1px solid var(--border);}.btn-secondary:active{background:#2a2a2a;}\n.btn-skip{background:transparent;color:var(--muted);border:1px solid var(--border);font-size:1rem;padding:14px;}\n.section-title{font-family:var(--display);font-size:1.8rem;letter-spacing:0.04em;color:var(--text);margin-bottom:4px;}\n.section-sub{font-size:0.9rem;color:var(--muted);margin-bottom:22px;line-height:1.5;}\n.grade-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;}\n.grade-btn{padding:20px 12px;border:2px solid var(--border);border-radius:10px;background:var(--surface);cursor:pointer;transition:all 0.15s;text-align:center;}\n.grade-btn:active{transform:scale(0.96);}\n.grade-btn.selected{border-color:var(--accent);background:rgba(232,255,0,0.06);}\n.grade-letter{font-family:var(--display);font-size:3rem;line-height:1;margin-bottom:4px;color:var(--text);}\n.grade-name{font-size:0.85rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px;}\n.grade-desc{font-size:0.75rem;color:var(--muted);line-height:1.4;}\n.grade-btn.selected .grade-letter{color:var(--accent);}.grade-btn.selected .grade-name{color:var(--accent);}\n.pf-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;}\n.pf-btn{padding:24px 12px;border:2px solid var(--border);border-radius:10px;background:var(--surface);cursor:pointer;transition:all 0.15s;text-align:center;}\n.pf-btn:active{transform:scale(0.96);}\n.pf-pass.selected{border-color:var(--green);background:rgba(0,230,118,0.06);}\n.pf-fail.selected{border-color:var(--red);background:rgba(255,23,68,0.06);}\n.pf-icon{font-size:2.5rem;margin-bottom:8px;}\n.pf-label{font-family:var(--display);font-size:1.8rem;letter-spacing:0.04em;}\n.pf-pass.selected .pf-label{color:var(--green);}\n.pf-fail.selected .pf-label{color:var(--red);}\n.conflict-banner{background:rgba(255,159,28,0.1);border:1px solid var(--orange);border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:0.85rem;color:var(--orange);line-height:1.5;}\n.notes-input{width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:14px 16px;color:var(--text);font-family:var(--body);font-size:1rem;line-height:1.5;resize:none;outline:none;min-height:120px;-webkit-appearance:none;}\n.notes-input:focus{border-color:var(--accent);}\n.notes-input::placeholder{color:var(--muted);}\n.notes-example{font-family:var(--mono);font-size:0.6rem;letter-spacing:0.06em;color:var(--muted);padding:4px 0;border-bottom:1px solid var(--border);}\n/* Camera */\n#photoScreen{display:none;flex-direction:column;}\n#photoScreen.active{display:flex;}\n#photoScreen .topbar{flex-shrink:0;}\n#camContainer{position:relative;background:#000;overflow:hidden;width:100%;aspect-ratio:1/1;max-height:calc(100vh - 200px);margin:0 auto;}\n#photoVideo{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;}\n#camPrompt{position:absolute;bottom:60px;left:0;right:0;text-align:center;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.12em;text-transform:uppercase;color:var(--accent);pointer-events:none;}\n#camCount{position:absolute;top:12px;right:12px;background:rgba(0,0,0,0.65);border-radius:100px;padding:4px 12px;font-family:var(--mono);font-size:0.65rem;color:#fff;}\n#camThumbs{position:absolute;bottom:8px;left:12px;right:12px;display:flex;gap:6px;overflow-x:auto;flex-wrap:nowrap;-webkit-overflow-scrolling:touch;white-space:nowrap;}\n#camThumbs img{width:44px;height:44px;border-radius:5px;object-fit:cover;border:2px solid rgba(255,255,255,0.4);}\n#photoControls{display:flex;gap:10px;padding:10px 16px;background:var(--bg);flex-shrink:0;border-top:1px solid var(--border);}\n#photoControls button{flex:1;padding:14px;border:none;border-radius:8px;font-family:var(--display);font-size:1rem;letter-spacing:0.05em;cursor:pointer;}\n#shootBtn{background:var(--surface2);color:var(--text);border:2px solid var(--border)!important;display:flex;align-items:center;justify-content:center;gap:8px;}\n#shootBtn:active{background:#2a2a2a;}\n#shootBtn svg{width:18px;height:18px;}\n#photoDoneBtn{background:var(--accent);color:#000;}\n#photoDoneBtn:disabled{background:var(--border);color:var(--muted);}\n#photoSkipBtn{background:transparent;color:var(--muted);border:1px solid var(--border)!important;font-size:0.9rem;max-width:80px;}\n/* Shelf */\n#shelfScreen{display:none;flex-direction:column;}\n#shelfScreen.active{display:flex;}\n#shelfCamContainer{flex:1;position:relative;background:#000;overflow:hidden;}\n#shelfVideo{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;}\n#shelfPrompt{position:absolute;bottom:0;left:0;right:0;padding:10px 14px;background:linear-gradient(to top,rgba(0,0,0,0.9),transparent);font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;text-transform:uppercase;color:var(--accent);}\n#shelfControls{padding:16px 20px;background:var(--bg);border-top:1px solid var(--border);flex-shrink:0;}\n.shelf-result{background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:16px;text-align:center;margin-bottom:12px;}\n.shelf-code{font-family:var(--display);font-size:3.5rem;color:var(--accent);line-height:1;}\n.shelf-code-label{font-family:var(--mono);font-size:0.6rem;letter-spacing:0.12em;color:var(--muted);text-transform:uppercase;margin-top:4px;}\n.shelf-manual-input{width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:14px 16px;color:var(--text);font-family:var(--mono);font-size:1.2rem;letter-spacing:0.15em;text-align:center;outline:none;-webkit-appearance:none;text-transform:uppercase;margin-bottom:12px;}\n.shelf-manual-input:focus{border-color:var(--accent);}\n/* Review */\n.review-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:16px;}\n.review-row{display:flex;justify-content:space-between;align-items:flex-start;padding:12px 16px;border-bottom:1px solid var(--border);}\n.review-row:last-child{border-bottom:none;}\n.review-label{font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;text-transform:uppercase;color:var(--muted);flex-shrink:0;margin-right:12px;padding-top:2px;}\n.review-value{font-size:0.9rem;font-weight:600;color:var(--text);text-align:right;}\n/* Success */\n.success-banner{background:rgba(0,230,118,0.08);border:1px solid rgba(0,230,118,0.3);border-radius:8px;padding:12px 16px;margin-bottom:16px;}\n.success-title{font-family:var(--display);font-size:1.3rem;color:var(--green);margin-bottom:4px;}\n.success-sub{font-family:var(--mono);font-size:0.6rem;color:var(--muted);letter-spacing:0.08em;line-height:1.6;}\n.sku-display{font-family:var(--display);font-size:5rem;color:var(--accent);line-height:1;text-align:center;margin-bottom:8px;}\n/* Offline */\n.offline-bar{background:rgba(255,159,28,0.1);border-top:1px solid var(--orange);padding:8px 20px;display:none;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--orange);text-align:center;text-transform:uppercase;flex-shrink:0;}\n.offline-bar.show{display:block;}\n/* Identifier (Feature 1) + tap-to-focus (FIX 7) */\n#idCamContainer{position:relative;background:#000;overflow:hidden;width:100%;aspect-ratio:1/1;max-height:calc(100vh - 200px);margin:0 auto;}\n#idVideo{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;}\n.id-cam-prompt{position:absolute;bottom:60px;left:0;right:0;text-align:center;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.12em;text-transform:uppercase;color:var(--accent);pointer-events:none;}\n.focus-ring{position:absolute;width:64px;height:64px;border:2px solid var(--accent);border-radius:50%;margin-left:-32px;margin-top:-32px;pointer-events:none;opacity:0;z-index:5;}\n.focus-ring.show{animation:focusFade 0.5s ease-out forwards;}\n@keyframes focusFade{0%{transform:scale(1.4);opacity:1;}100%{transform:scale(1);opacity:0;}}\n.id-result-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:20px;margin-bottom:16px;}\n.id-name{font-family:var(--display);font-size:2rem;letter-spacing:0.02em;line-height:1.05;color:var(--text);margin-bottom:10px;}\n.id-value{font-family:var(--display);font-size:1.6rem;color:var(--green);margin-bottom:6px;}\n.id-qty{font-family:var(--mono);font-size:0.7rem;letter-spacing:0.08em;text-transform:uppercase;color:var(--accent);}\n.qty-control{display:flex;align-items:center;justify-content:center;gap:24px;margin:24px 0;}\n.qty-btn{width:64px;height:64px;border-radius:50%;border:2px solid var(--accent);background:var(--surface);color:var(--accent);font-family:var(--display);font-size:2.2rem;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;}\n.qty-btn:active{background:rgba(232,255,0,0.1);}\n.qty-num{font-family:var(--display);font-size:4rem;color:var(--text);min-width:90px;text-align:center;}\n.value-warn{background:rgba(255,159,28,0.12);border:1px solid var(--orange);border-radius:8px;padding:14px 16px;margin-bottom:18px;font-size:0.95rem;color:var(--orange);font-weight:600;line-height:1.5;}\n.test-bullet{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:8px;margin-bottom:8px;font-size:0.95rem;line-height:1.4;}\n.test-bullet .dot{color:var(--accent);font-weight:bold;flex-shrink:0;}\n.chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0;}\n.chip{padding:9px 14px;border:1px solid var(--border);border-radius:100px;background:var(--surface);color:var(--text);font-size:0.85rem;cursor:pointer;}\n.chip.selected{border-color:var(--accent);background:rgba(232,255,0,0.08);color:var(--accent);}\n.pf-grid.three{grid-template-columns:1fr 1fr 1fr;}\n.pf-na.selected{border-color:var(--blue);background:rgba(68,138,255,0.08);}\n.pf-na.selected .pf-label{color:var(--blue);}\n/* v4: camera format toggle (FIX 1) */\n#vMacroToggle{position:absolute;top:12px;left:12px;background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.25);border-radius:100px;padding:5px 12px;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:#fff;cursor:pointer;z-index:5;}\n#vCamCount{position:absolute;top:12px;right:12px;background:rgba(0,0,0,0.65);border-radius:100px;padding:4px 12px;font-family:var(--mono);font-size:0.65rem;color:#fff;z-index:5;}\n#vCamThumbs{position:absolute;bottom:8px;left:12px;right:12px;display:flex;gap:6px;overflow-x:auto;flex-wrap:nowrap;-webkit-overflow-scrolling:touch;z-index:5;}\n#vCamThumbs{padding-top:2px;}#vCamThumbs img{width:56px;height:56px;border-radius:5px;object-fit:cover;border:2px solid rgba(255,255,255,0.45);}.v-thumb{position:relative;width:80px;height:80px;flex:0 0 auto;touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;}.v-thumb img{width:80px;height:80px;object-fit:cover;border-radius:6px;border:2px solid var(--border);display:block;pointer-events:none;-webkit-user-drag:none;}.v-thumb-num{position:absolute;top:3px;left:3px;background:rgba(0,0,0,0.72);color:#fff;font-size:12px;font-weight:700;padding:1px 5px;border-radius:4px;line-height:1.3;z-index:2;pointer-events:none;}.v-thumb-nav{position:absolute;bottom:0;left:0;right:0;display:flex;z-index:3;}.v-thumb-del{position:absolute;top:0;right:0;width:36px;height:36px;border-radius:50%;background:var(--red);color:#fff;border:2px solid var(--bg);font-size:24px;font-weight:700;line-height:1;display:flex;align-items:center;justify-content:center;padding:0;z-index:5;cursor:pointer;touch-action:manipulation;}.v-thumb.v-dragging{opacity:0.45;}.v-thumb.v-drop-target{box-shadow:inset 0 0 0 3px var(--accent);}#vCamThumbs .v-thumb{width:56px;height:56px;touch-action:pan-x;}#vCamThumbs .v-thumb img{width:56px;height:56px;border-color:rgba(255,255,255,0.55);}#vCamThumbs .v-thumb-del{width:32px;height:32px;font-size:20px;border-color:#000;}#vUndoBar{z-index:1100;top:62px;bottom:auto;left:12px;right:12px;transform:none;width:auto;justify-content:space-between;border-radius:12px;}#vUndoBar button{min-height:44px;font-size:1rem;padding:8px 16px;}\n#vCamContainer.macro-active{box-shadow:inset 0 0 0 3px var(--accent);}\n#macroToggle{position:absolute;top:48px;left:12px;background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.25);border-radius:100px;padding:5px 12px;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:#fff;cursor:pointer;z-index:5;}\n#camContainer.macro-active{box-shadow:inset 0 0 0 3px var(--accent);}\n#photoModeToggle{display:block;text-align:center;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);padding:6px;cursor:pointer;text-decoration:underline;}\n.cam-format-toggle{position:absolute;top:12px;left:12px;background:rgba(0,0,0,0.65);border:1px solid rgba(255,255,255,0.25);border-radius:100px;padding:5px 12px;font-family:var(--mono);font-size:0.6rem;letter-spacing:0.06em;color:var(--accent);cursor:pointer;z-index:6;}\n/* v4: photo management (Feature 2) */\n.thumb-wrap{position:relative;display:inline-block;flex:0 0 auto;}\n.thumb-wrap.dragging{opacity:0.4;}\n.thumb-wrap.drop-target{outline:2px dashed var(--accent);outline-offset:2px;}\n.thumb-del{position:absolute;top:-6px;right:-6px;width:22px;height:22px;border-radius:50%;background:var(--red);color:#fff;border:2px solid var(--bg);font-size:0.85rem;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:3;}\n.undo-bar{position:fixed;bottom:84px;left:50%;transform:translateX(-50%);background:var(--surface2);border:1px solid var(--border);border-radius:100px;padding:10px 18px;display:none;align-items:center;gap:14px;z-index:200;font-size:0.85rem;color:var(--text);}\n.undo-bar.show{display:flex;}\n.undo-bar button{background:var(--accent);color:#000;border:none;border-radius:6px;padding:6px 14px;font-weight:700;cursor:pointer;}\n/* v4: testing photos (Feature 1) */\n.test-cap-btn{width:100%;padding:14px;border:1px solid var(--blue);border-radius:8px;background:rgba(68,138,255,0.08);color:var(--blue);font-family:var(--display);font-size:1.1rem;letter-spacing:0.04em;cursor:pointer;margin:6px 0 10px;}\n#testCamContainer{position:relative;background:#000;overflow:hidden;width:100%;aspect-ratio:1/1;max-height:50vh;margin:0 auto 10px;border-radius:8px;}\n#testVideo{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;}\n.test-photo-thumbs{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;}\n.test-photo-thumbs img{width:64px;height:64px;border-radius:6px;object-fit:cover;border:2px solid var(--green);}\n.parts-banner{background:rgba(255,159,28,0.12);border:1px solid var(--orange);border-radius:8px;padding:14px 16px;margin:14px 0;font-size:0.9rem;color:var(--orange);line-height:1.6;}\ncanvas{display:none;}\n.vmic-idle{width:100%;padding:18px;border:2px solid var(--accent);border-radius:10px;background:transparent;color:var(--accent);font-family:var(--display);font-size:1.3rem;letter-spacing:0.05em;cursor:pointer;transition:all 0.15s;}\n.vmic-idle:active{background:rgba(232,255,0,0.12);}\n.vmic-rec{width:100%;padding:18px;border:2px solid var(--red);border-radius:10px;background:rgba(255,23,68,0.16);color:var(--red);font-family:var(--display);font-size:1.3rem;letter-spacing:0.05em;cursor:pointer;animation:vpulse 1.2s ease-in-out infinite;}\n@keyframes vpulse{0%,100%{box-shadow:0 0 0 0 rgba(255,23,68,0.55);}50%{box-shadow:0 0 0 14px rgba(255,23,68,0);}}\n.vtoast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(20px);background:var(--green);color:#000;padding:12px 22px;border-radius:10px;font-family:var(--display);font-size:1rem;letter-spacing:0.04em;box-shadow:0 4px 16px rgba(0,0,0,0.4);opacity:0;pointer-events:none;transition:opacity 0.2s,transform 0.2s;z-index:500;max-width:88vw;text-align:center;}\n.vtoast.show{opacity:1;transform:translateX(-50%) translateY(0);}\n</style>\n</head>\n<body>\n<div id=\"photoQuality\" style=\"display:none;position:fixed;left:12px;right:12px;bottom:12px;z-index:1000;background:#1a1a1a;color:#fff;border:2px solid #ff9f1c;border-radius:12px;padding:14px;font-size:16px;line-height:1.4;\">\n  <div id=\"photoQualityText\" style=\"margin-bottom:10px;\"></div>\n  <button type=\"button\" onclick=\"photoQualityRetake()\" style=\"width:100%;padding:14px;margin-bottom:8px;border:none;border-radius:8px;background:#e8ff00;color:#000;font-size:16px;font-weight:700;\">Retake</button>\n  <button type=\"button\" onclick=\"photoQualityKeep()\" style=\"width:100%;padding:14px;border:1px solid #666;border-radius:8px;background:transparent;color:#fff;font-size:16px;\">Use it anyway</button>\n</div>\n\n<!-- HOME -->\n<div class=\"screen active\" id=\"homeScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">XRT<span>&#183;</span>PROC</div>\n    <div class=\"status-row\">\n      <div class=\"status-dot\" id=\"statusDot\"></div>\n      <div class=\"status-text\" id=\"statusText\">Online</div>\n    </div>\n  </div>\n  <div class=\"offline-bar\" id=\"offlineBar\">Offline — items queued locally</div>\n  <div class=\"scroll-content\" style=\"display:flex;flex-direction:column;justify-content:center;min-height:calc(100vh - 56px);\">\n    <div style=\"margin-bottom:8px;\">\n      <div style=\"font-family:var(--mono);font-size:0.6rem;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:4px;\">Next SKU</div>\n      <div style=\"font-family:var(--display);font-size:5rem;color:var(--accent);line-height:0.9;margin-bottom:4px;\" id=\"homeSku\">---</div>\n    </div>\n    <div style=\"font-size:1rem;font-weight:600;color:var(--text);margin-bottom:8px;\">Ready to process</div>\n    <div style=\"font-size:0.85rem;color:var(--muted);line-height:1.5;margin-bottom:28px;\">Write SKU on sticker and attach to item before starting.</div>\n    <div id=\"queueBadge\" style=\"display:none;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:10px 14px;margin-bottom:20px;font-family:var(--mono);font-size:0.65rem;color:var(--muted);display:none;\">\n      <span style=\"font-family:var(--display);font-size:1.4rem;color:var(--orange);\" id=\"queueNum\">0</span> items queued offline\n    </div>\n    <button class=\"btn btn-primary\" onclick=\"startItem()\">New Item</button>\n    <button class='btn btn-secondary' onclick='startVoiceIntake()' style='border-color:var(--accent);color:var(--accent);'>&#127908; Voice Intake</button>\n    <button class=\"btn btn-secondary\" onclick=\"window.open('/api/listings','_blank')\">View Listings</button>\n  </div>\n</div>\n\n<!-- IDENTIFY (Feature 1, Step A) -->\n<div class='screen' id='identTextScreen'>\n  <div class='topbar'>\n    <div class='topbar-brand'>Identify</div>\n    <button class='back-btn' onclick='goHome()'>Cancel</button>\n  </div>\n  <div class='scroll-content'>\n    <div class='section-title'>What is this item?</div>\n    <textarea id='identTextInput' rows='4' oninput='identTextChanged()' placeholder='e.g. Zebra ZM400 label printer&#10;Lot of 5 Cisco SG110-16 switches&#10;Dell D3100 docking station&#10;HP 92A toner cartridge' style='width:100%;padding:12px;border:1px solid var(--border);border-radius:6px;font-size:16px;font-family:inherit;resize:vertical;box-sizing:border-box;'></textarea>\n    <div style='font-size:12px;color:#888;margin:8px 0 14px;line-height:1.4;'>Enter brand and model or part number.</div>\n    <div style='display:flex;align-items:center;gap:10px;margin:6px 0 14px;'><label for='identLotQty' style='font-size:14px;font-weight:600;color:var(--text);'>Lot quantity</label><input id='identLotQty' type='number' min='1' step='1' placeholder='1' inputmode='numeric' style='width:88px;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:16px;background:var(--surface);color:var(--text);'><span style='font-size:12px;color:#888;'>1 = single item</span></div>\n    <button class='btn btn-primary' id='identContinueBtn' onclick='identTextContinue()' disabled>Continue &#8594;</button>\n    <button onclick='identUseCamera()' style='margin-top:10px;width:100%;padding:10px;border:none;background:transparent;color:#666;font-weight:600;font-size:14px;text-decoration:underline;cursor:pointer;'>Scan with Camera instead</button>\n  </div>\n</div>\n\n<div class='screen' id='identLoadingScreen' style='background:#080808;justify-content:center;align-items:center;gap:22px;'>\n  <div class='loading-ring'></div>\n  <div class='loading-info'>\n    <div class='loading-step' id='identLoadingText'>Looking up...</div>\n    <div class='loading-sub'>Confirming the item</div>\n  </div>\n</div>\n\n<div class='screen' id='identConfirmScreen'>\n  <div class='topbar'>\n    <div class='topbar-brand'>Confirm Item</div>\n    <button class='back-btn' onclick='goHome()'>Cancel</button>\n  </div>\n  <div class='scroll-content'>\n    <div id='identConfirmName' style='font-size:18px;font-weight:700;margin-bottom:10px;'></div>\n    <div id='identConfirmDesc' style='font-size:14px;line-height:1.5;color:#cfcfcf;margin-bottom:18px;'></div>\n    <button class='btn btn-primary' onclick='confirmIdentText()'>Yes, that&#39;s correct &#8594;</button>\n    <button onclick='editIdentText()' style='margin-top:10px;width:100%;padding:10px;border:none;background:transparent;color:#666;font-weight:600;font-size:14px;text-decoration:underline;cursor:pointer;'>Edit item name</button>\n  </div>\n</div>\n\n<div class=\"screen\" id=\"identifyScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Identify</div>\n    <button class=\"back-btn\" onclick=\"goHome()\">Cancel</button>\n  </div>\n  <div id=\"idCamContainer\">\n    <video id=\"idVideo\" autoplay playsinline muted></video>\n    <div class=\"focus-ring\" id=\"idFocusRing\"></div>\n    <div class=\"id-cam-prompt\" id=\"idPrompt\">Center the item, then tap Identify</div>\n  </div>\n  <div id=\"idControls\" style=\"padding:10px 16px;background:var(--bg);border-top:1px solid var(--border);flex-shrink:0;\">\n    <button class=\"btn btn-primary\" style=\"margin-bottom:0;\" id=\"identifyBtn\" onclick=\"identifyCapture()\">Identify Item</button>\n    <button onclick='skipIdentify()' style='margin-top:10px;width:100%;padding:10px;border:2px solid #2e7d32;border-radius:6px;background:transparent;color:#2e7d32;font-weight:600;font-size:14px;'>Skip - I know this item</button>\n    <div id='skipSearchBox' style='display:none;margin-top:10px;'><div style='font-size:13px;font-weight:600;margin-bottom:6px;'>Enter item name or model number</div><input id='skipSearchInput' type='text' placeholder='e.g. Klipsch KG4 Vintage Bookshelf Speakers' style='width:100%;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:14px;margin-bottom:8px;'><button onclick='manualSearch(&quot;skipSearchInput&quot;,&quot;skipSearchStatus&quot;)' style='width:100%;padding:10px;border:none;border-radius:6px;background:#2e7d32;color:#fff;font-weight:600;font-size:14px;'>Search eBay</button><div id='skipSearchStatus' style='font-size:13px;font-weight:600;color:#2e7d32;margin-top:6px;'></div></div>\n    <div style='margin-top:10px;'><div style='font-size:13px;font-weight:600;margin-bottom:6px;'>Know what this is? Search directly:</div><div style='display:flex;gap:8px;'><input id='manualSearchInput' type='text' placeholder='e.g. Klipsch KG4 vintage speakers' style='flex:1;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:14px;'><button onclick='manualSearch(&quot;manualSearchInput&quot;)' style='padding:10px 16px;border:none;border-radius:6px;background:#2e7d32;color:#fff;font-weight:600;font-size:14px;'>Search</button></div></div>\n  </div>\n  <canvas id=\"idCanvas\"></canvas>\n</div>\n\n<!-- IDENTIFY RESULT (Feature 1, Step A result) -->\n<div class=\"screen\" id=\"idResultScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Identified</div>\n    <button class=\"back-btn\" onclick=\"goHome()\">Cancel</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"id-result-card\">\n      <div class=\"id-name\" id=\"idName\">--</div>\n      <div class=\"id-value\" id=\"idValue\">--</div>\n      <div class=\"id-qty\" id=\"idQty\">--</div>\n      <div class=\"id-qty\" id=\"idCategory\" style=\"display:none;margin-top:6px;font-weight:600;\"></div>\n    </div>\n    <button class=\"btn btn-secondary\" onclick=\"showManualSearch()\">Wrong item? Search again</button>\n    <div id=\"manualSearchBox\" style=\"display:none;margin-bottom:12px;\"><input id=\"manualSearchInput2\" type=\"text\" placeholder=\"Enter item name or model number\" style=\"width:100%;padding:10px;border:1px solid var(--border);border-radius:6px;font-size:14px;margin-bottom:8px;\"><button onclick=\"manualSearch('manualSearchInput2')\" style=\"width:100%;padding:10px;border:none;border-radius:6px;background:#2e7d32;color:#fff;font-weight:600;font-size:14px;\">Search</button></div>\n    <button class=\"btn btn-primary\" id=\"idConfirmBtn\" onclick=\"idConfirm()\">Yes, that's it</button>\n    <button class=\"btn btn-secondary\" onclick=\"idRescan()\">Rescan</button>\n    <button class=\"btn btn-skip\" onclick=\"idSkip()\">Skip ID</button>\n  </div>\n</div>\n\n<!-- QUANTITY (Feature 1, Step B) -->\n<div class=\"screen\" id=\"quantityScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Quantity</div>\n    <button class=\"back-btn\" onclick=\"goHome()\">Cancel</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">Multiple identical items detected</div>\n    <div class=\"section-sub\" id=\"qtyPrompt\">Identical items detected. Is this correct? Use the selector to confirm the count.</div>\n    <div class=\"qty-control\">\n      <div class=\"qty-btn\" onclick=\"qtyAdjust(-1)\">&#8722;</div>\n      <div class=\"qty-num\" id=\"qtyNum\">1</div>\n      <div class=\"qty-btn\" onclick=\"qtyAdjust(1)\">+</div>\n    </div>\n    <div class=\"section-sub\" id=\"qtyExplain\"></div>\n    <button class=\"btn btn-primary\" onclick=\"qtyConfirm()\">Confirm Quantity</button>\n  </div>\n</div>\n\n<!-- VALUE CHECK (Feature 1, Step C) -->\n<div class=\"screen\" id=\"valueScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Value Check</div>\n    <button class=\"back-btn\" onclick=\"goHome()\">Cancel</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"value-warn\" id=\"valueWarn\">Below minimum — estimated $0</div>\n    <div class=\"section-sub\">This item looks low value. What do you want to do?</div>\n    <button class=\"btn btn-primary\" onclick=\"valueListAnyway()\">List It Anyway</button>\n    <button class=\"btn btn-secondary\" onclick=\"valueAction('recycle')\">Recycle</button>\n    <button class=\"btn btn-secondary\" onclick=\"valueAction('hold')\">Hold for Review</button>\n  </div>\n</div>\n\n<!-- TESTING INSTRUCTIONS (Feature 1, Step D) -->\n<div class=\"screen\" id=\"testingScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Testing</div>\n    <button class=\"back-btn\" onclick=\"goHome()\">Cancel</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\" id=\"testItemName\">Item</div>\n    <div class=\"section-sub\">5-Minute Test — Critical checks only</div>\n    <div id=\"testList\"></div>\n    <div class=\"parts-banner\" id=\"partsBanner\" style=\"display:none;\"></div>\n    <button class=\"test-cap-btn\" onclick=\"toggleTestCam()\">&#128247; Capture Testing Photo</button>\n    <div id=\"testCamWrap\" style=\"display:none;\">\n      <div id=\"testCamContainer\"><video id=\"testVideo\" autoplay playsinline muted></video></div>\n      <button class=\"btn btn-secondary\" onclick=\"captureTestPhoto()\">Capture</button>\n    </div>\n    <div class=\"test-photo-thumbs\" id=\"testPhotoThumbs\"></div>\n    <br>\n    <button class=\"btn btn-primary\" onclick=\"goToTestNotes()\">Done Testing — Add Notes</button>\n    <button class=\"btn btn-skip\" onclick=\"skipTestNotes()\">Skip Notes</button>\n  </div>\n  <canvas id=\"testCanvas\"></canvas>\n</div>\n\n<!-- TEST NOTES (Feature 1, Step E) -->\n<div class=\"screen\" id=\"testNotesScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Test Notes</div>\n    <button class=\"back-btn\" onclick=\"showScreen('testingScreen')\">&#8592; Back</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">What Did You Find?</div>\n    <textarea class=\"notes-input\" id=\"testNotesInput\" placeholder=\"What did you find? (or leave blank)\"></textarea>\n    <div class=\"chips\" id=\"testChips\"></div>\n    <button class=\"btn btn-primary\" onclick=\"testNotesContinue()\">Continue</button>\n  </div>\n</div>\n\n<!-- SKU CLAIM (Feature 1, Step F) -->\n<div class=\"screen\" id=\"skuClaimScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">XRT<span>&#183;</span>PROC</div>\n  </div>\n  <div class=\"scroll-content\" style=\"display:flex;flex-direction:column;justify-content:center;min-height:calc(100vh - 56px);\">\n    <div style=\"font-family:var(--mono);font-size:0.6rem;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);text-align:center;margin-bottom:4px;\">SKU Claimed</div>\n    <div class=\"sku-display\" id=\"claimSku\">2000</div>\n    <div class=\"section-sub\" style=\"text-align:center;\">Write this on a sticker and attach to the item.</div>\n    <button class=\"btn btn-primary\" onclick=\"goToPhotos()\">Ready — Continue to Photos</button>\n  </div>\n</div>\n\n<div class='screen' id='voiceScreen'>\n  <div class='undo-bar' id='vUndoBar'><span>Photo deleted</span><button type='button' onclick='voiceUndoDelete()'>Undo delete</button></div>\n  <div id='vToast' class='vtoast'></div>\n  <div class='topbar'>\n    <div class='topbar-brand'>Voice Intake</div>\n    <button class='back-btn' onclick='goHome()'>Cancel</button>\n  </div>\n  <div class='scroll-content' style='padding-top:8px;'>\n    <div class='section-title' style='margin-bottom:6px;'>Step 1 — Add Photos</div>\n    <div style='margin-top:0;'>\n      <div style='display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;'>\n        <div style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;color:var(--muted);text-transform:uppercase;'>Photos</div>\n        <span id='vReverseBtn' onclick='voiceReversePhotos()' style='display:inline-block;padding:8px 16px;border:2px solid var(--accent);border-radius:8px;background:rgba(232,255,0,0.08);color:var(--accent);font-family:var(--display);font-size:0.95rem;letter-spacing:0.05em;cursor:pointer;'>&#8646; REVERSE PHOTO ORDER</span>\n      </div>\n      <div style='display:flex;gap:8px;'>\n        <button type='button' id='vCamOpenBtn' onclick='openVoiceCamera()' style='flex:1;display:inline-flex;align-items:center;justify-content:center;text-align:center;border:1px dashed var(--border);border-radius:8px;padding:8px;cursor:pointer;background:none;color:var(--text);font-family:var(--display);font-size:0.95rem;text-decoration:none;border:2px solid var(--accent);background:rgba(232,255,0,0.08);color:var(--accent);cursor:pointer;'>&#128247; 1. Take Photos</button>\n        <label for='vPhotoInput' style='flex:1;text-align:center;border:1px dashed var(--border);border-radius:8px;padding:8px;cursor:pointer;font-family:var(--display);font-size:0.95rem;color:var(--text);'>&#128229; 2. Add Recent Photos</label>\n      </div>\n      <div style='font-family:var(--mono);font-size:0.6rem;color:var(--muted);margin-top:4px;text-align:center;'>First = main shot, last = scale. Hold a photo, then drag it. Need 5 photos of the item. The scale shot is extra and does not count.</div>\n      <input type='file' id='vPhotoInput' accept='image/*' multiple onchange='addVoicePhotos(this)' style='display:none;'>\n      <div id='vCamOverlay' style='display:none;position:fixed;inset:0;z-index:900;background:#000;flex-direction:column;justify-content:center;'>\n        <div id='vCamContainer' style='position:relative;width:100%;aspect-ratio:1/1;max-height:80vh;margin:0 auto;overflow:hidden;background:#000;'>\n          <video id='vCamVideo' autoplay playsinline muted style='position:absolute;inset:0;width:100%;height:100%;object-fit:cover;'></video>\n          <div class='focus-ring' id='vCamFocusRing'></div>\n          <div id='vMacroToggle' onclick='toggleMacro()'>Macro</div>\n          <div id='vCamCount'>0 photos</div>\n          <div id='vCamThumbs'></div>\n        </div>\n        <div style='display:flex;gap:8px;padding:10px 14px 16px;background:#000;flex-shrink:0;'>\n          <button type='button' onclick='closeVoiceCamera()' style='flex:1;padding:12px;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);font-family:var(--display);font-size:1rem;cursor:pointer;'>Done</button>\n          <button type='button' id='vShootBtn' onclick='voiceTakePhoto()' style='flex:2;padding:12px;border:none;border-radius:8px;background:var(--accent);color:#000;font-family:var(--display);font-size:1.05rem;letter-spacing:0.04em;cursor:pointer;'>&#128247; Capture</button>\n          <label for='vPhotoInput' style='flex:1;padding:12px;border:1px dashed var(--border);border-radius:8px;color:var(--muted);font-family:var(--mono);font-size:0.6rem;text-align:center;cursor:pointer;line-height:1.5;'>Gallery</label>\n        </div>\n        <canvas id='vCamCanvas' style='display:none;'></canvas>\n      </div>\n      <div id='vThumbs' style='display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;'></div>\n    </div>\n    <div class='section-title' style='margin-top:10px;margin-bottom:6px;'>Step 2 — Describe the item</div>\n    <button id='vMicBtn' class='vmic-idle' onclick='toggleVoiceMic()'>&#127908; Start Recording</button>\n    <div id='vMicStatus' style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);text-align:center;margin-bottom:6px;min-height:14px;'></div>\n    <textarea id='vTranscript' class='notes-input' placeholder='Your spoken description appears here. You can edit it before submitting.' oninput='voiceInputChanged()'></textarea>\n    <div class='section-title' style='margin-top:10px;margin-bottom:2px;'>Step 3 — eBay condition</div>\n    <div style='font-size:16px;line-height:1.4;color:var(--muted);margin-bottom:8px;'>Pick one. A listing is not created until you do.</div>\n    <div class='grade-grid' id='vCondGrid'>\n    <div class='grade-btn' id='vCond1000' onclick=\"selectVoiceCondition(1000)\"><div class='grade-name'>New</div><div class='grade-desc'>Sealed or new old stock, even with box wear. (1000)</div></div>\n    <div class='grade-btn' id='vCond1500' onclick=\"selectVoiceCondition(1500)\"><div class='grade-name'>Open box</div><div class='grade-desc'>Actually opened. New other. (1500)</div></div>\n    <div class='grade-btn' id='vCond3000' onclick=\"selectVoiceCondition(3000)\"><div class='grade-name'>Used</div><div class='grade-desc'>Opened and used. (3000)</div></div>\n    <div class='grade-btn' id='vCond7000' onclick=\"selectVoiceCondition(7000)\"><div class='grade-name'>For parts / As-is</div><div class='grade-desc'>Not working or sold as-is. No returns. (7000)</div></div>\n    </div>\n    <div class='section-title' style='margin-top:10px;margin-bottom:2px;'>Actual Package</div>\n    <div style='font-family:var(--mono);font-size:0.58rem;letter-spacing:0.06em;color:var(--muted);margin-bottom:6px;line-height:1.4;'>Enter the weight. A size keeps a small item out of a big box. A box typed here is what ships.</div>\n    <div style='display:flex;align-items:center;gap:6px;margin-bottom:6px;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;width:42px;'>WEIGHT</span>\n      <input id='vPkgLb' oninput='voiceInputChanged()' type='number' min='0' step='1' placeholder='lb' style='flex:1;padding:7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:0.95rem;text-align:center;min-width:0;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;'>lb</span>\n      <input id='vPkgOz' oninput='voiceInputChanged()' type='number' min='0' step='0.1' placeholder='oz' style='flex:1;padding:7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:0.95rem;text-align:center;min-width:0;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;'>oz</span>\n    </div>\n    <div style='display:flex;align-items:center;gap:6px;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;width:42px;'>BOX</span>\n      <input id='vPkgL' oninput='voiceInputChanged()' type='number' min='0' step='0.1' placeholder='L' style='flex:1;padding:7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:0.95rem;text-align:center;min-width:0;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;'>&times;</span>\n      <input id='vPkgW' oninput='voiceInputChanged()' type='number' min='0' step='0.1' placeholder='W' style='flex:1;padding:7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:0.95rem;text-align:center;min-width:0;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;'>&times;</span>\n      <input id='vPkgH' oninput='voiceInputChanged()' type='number' min='0' step='0.1' placeholder='H' style='flex:1;padding:7px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:0.95rem;text-align:center;min-width:0;'>\n      <span style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.08em;color:var(--muted);flex:0 0 auto;'>in</span>\n    </div>\n    <div style='margin-top:8px;'>\n      <div style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;color:var(--muted);text-transform:uppercase;margin-bottom:4px;'>Custom SKU</div>\n      <input id='vCustomSku' type='text' inputmode='numeric' placeholder='e.g. 2005' style='width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:6px;background:var(--surface2);color:var(--text);font-size:16px;font-family:inherit;'>\n    </div>\n    <div style='margin-top:8px;'>\n      <div style='font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;color:var(--muted);text-transform:uppercase;margin-bottom:4px;'>Shelf Location</div>\n      <input id='vShelf' type='text' placeholder='e.g. A1' style='width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:6px;background:var(--surface2);color:var(--text);font-size:16px;font-family:inherit;'>\n    </div>\n    <div id='vIntakeMsg' style='display:none;'></div>\n    <div id='vErr' style='color:var(--red);font-size:0.85rem;margin-top:8px;min-height:16px;'></div>\n  </div>\n  <div id='vSticky'>\n    <div id='vBlockList'></div>\n    <label id='vBoxOkWrap' style='display:none;font-size:16px;line-height:1.4;margin:0 0 8px;'><input id='vBoxOk' type='checkbox' onchange='voiceInputChanged()' style='width:22px;height:22px;vertical-align:middle;margin-right:8px;'>Use this big box anyway</label>\n    <button class='btn btn-primary' id='vSubmitBtn' onclick='voiceSubmitTap()' style='margin:0;'>Create Listing</button>\n  </div>\n</div>\n\n<!-- GRADE -->\n<div class=\"screen\" id=\"gradeScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Condition</div>\n    <div class=\"topbar-right\" id=\"gradeSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToPhotos()\">&#8592; Back</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">eBay condition</div>\n    <div class=\"section-sub\">Same four conditions as Voice Intake. Sealed or new old stock is New. Only an opened box is Open box. For parts / As-is has no returns.</div>\n    <div class=\"grade-grid\" id=\"gradeGrid\">\n      <div class=\"grade-btn\" id=\"ebay1000\" onclick=\"selectEbayCondition(1000)\"><div class=\"grade-name\">New</div><div class=\"grade-desc\">Sealed or new old stock, even with box wear. (1000)</div></div>\n      <div class=\"grade-btn\" id=\"ebay1500\" onclick=\"selectEbayCondition(1500)\"><div class=\"grade-name\">Open box</div><div class=\"grade-desc\">Actually opened. New other. (1500)</div></div>\n      <div class=\"grade-btn\" id=\"ebay3000\" onclick=\"selectEbayCondition(3000)\"><div class=\"grade-name\">Used</div><div class=\"grade-desc\">Opened and used. (3000)</div></div>\n      <div class=\"grade-btn\" id=\"ebay7000\" onclick=\"selectEbayCondition(7000)\"><div class=\"grade-name\">For parts / As-is</div><div class=\"grade-desc\">Not working or sold as-is. No returns. (7000)</div></div>\n    </div>\n    <button class=\"btn btn-primary\" id=\"gradeContinue\" onclick=\"goToPowerTest()\" disabled>Continue</button>\n    <button class=\"btn btn-skip\" onclick=\"goHome()\">Cancel</button>\n  </div>\n</div>\n\n<!-- POWER TEST -->\n<div class=\"screen\" id=\"powerScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Power Test</div>\n    <div class=\"topbar-right\" id=\"powerSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToGrade()\">&#8592; Back</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">Power Test Result</div>\n    <div class=\"section-sub\">Did the item power on and perform its basic function?</div>\n    <div class=\"pf-grid three\">\n      <div class=\"pf-btn pf-pass\" id=\"pfPass\" onclick=\"selectPowerTest('Pass')\">\n        <div class=\"pf-icon\">&#10003;</div>\n        <div class=\"pf-label\">Pass</div>\n      </div>\n      <div class=\"pf-btn pf-fail\" id=\"pfFail\" onclick=\"selectPowerTest('Fail')\">\n        <div class=\"pf-icon\">&#10007;</div>\n        <div class=\"pf-label\">Fail</div>\n      </div>\n      <div class=\"pf-btn pf-na\" id=\"pfNA\" onclick=\"selectPowerTest('N/A')\">\n        <div class=\"pf-icon\">&#8211;</div>\n        <div class=\"pf-label\">N/A</div>\n      </div>\n    </div>\n    <div class=\"conflict-banner\" id=\"pfConflict\" style=\"display:none;\">\n      &#9888; <span id=\"conflictGrade\"></span> selected, and the power test failed. For parts / As-is is the condition when it does not work.\n    </div>\n    <button class=\"btn btn-primary\" id=\"pfContinue\" onclick=\"goToNotes()\" disabled>Continue</button>\n  </div>\n</div>\n\n<!-- NOTES -->\n<div class=\"screen\" id=\"notesScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Notes</div>\n    <div class=\"topbar-right\" id=\"notesSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToPowerTest()\">&#8592; Back</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">Additional Notes</div>\n    <div class=\"section-sub\">Optional. Anything not visible in photos — defects, what is included, anything unusual.</div>\n    <textarea class=\"notes-input\" id=\"notesInput\" placeholder=\"e.g. Disc tray does not eject. Includes power adapter.\"></textarea>\n    <div style=\"margin-top:10px;\">\n      <div class=\"notes-example\">Screen has dead pixel bottom right</div>\n      <div class=\"notes-example\">Powers on, no sound output</div>\n      <div class=\"notes-example\">Includes original box and cables</div>\n      <div class=\"notes-example\">No power cable found</div>\n    </div>\n    <br>\n    <button class=\"btn btn-primary\" onclick=\"goToShelfFromNotes()\">Continue</button>\n    <button class=\"btn btn-skip\" onclick=\"goToShelfFromNotes()\">Skip — No Notes</button>\n  </div>\n</div>\n\n<!-- PHOTOS -->\n<div class=\"screen\" id=\"photoScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Photos</div>\n    <div class=\"topbar-right\" id=\"photoSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToSkuClaim()\">&#8592; Back</button>\n  </div>\n  <div id=\"camContainer\">\n    <video id=\"photoVideo\" autoplay playsinline muted></video>\n    <div class=\"focus-ring\" id=\"photoFocusRing\"></div>\n    <div class=\"cam-format-toggle\" id=\"camFormatToggle\" onclick=\"toggleCamFormat()\">1:1 Square</div>\n    <div id=\"macroToggle\" onclick=\"toggleMacro()\">Macro</div>\n    <div id=\"camPrompt\">Full item, front, label+item, details, weight last</div>\n    <div id=\"camCount\">0 photos</div>\n    <div id=\"camThumbs\"></div>\n  </div>\n  <div class=\"undo-bar\" id=\"undoBar\"><span>Photo deleted</span><button onclick=\"undoDelete()\">Undo delete</button></div>\n  <div id=\"photoControls\">\n    <button id=\"photoDoneBtn\" onclick=\"goToGrade()\" disabled>Next &#10003;</button>\n    <button id=\"shootBtn\" onclick=\"takePhoto()\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z\"/><circle cx=\"12\" cy=\"13\" r=\"4\"/></svg>\n      Take Photo\n    </button>\n    <button id=\"photoSkipBtn\" onclick=\"needMorePhotos()\">Skip</button>\n  </div>\n  <div id='photoModeToggle' onclick='togglePhotoMode()'>Photos: In-App Camera</div>\n  <div id='galleryPick' style='padding:10px 16px 16px;background:var(--bg);flex-shrink:0;'>\n    <div style='display:flex;align-items:center;gap:10px;margin-bottom:10px;color:var(--muted);font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;'><span style='flex:1;height:1px;background:var(--border);'></span>or<span style='flex:1;height:1px;background:var(--border);'></span></div>\n    <label for='galleryInput' style='display:block;text-align:center;border:1px dashed var(--border);border-radius:8px;padding:14px;cursor:pointer;'>\n      <div style='font-family:var(--display);font-size:1.1rem;letter-spacing:0.05em;color:var(--text);'>&#128193; Choose from Gallery</div>\n      <div style='font-family:var(--mono);font-size:0.6rem;color:var(--muted);letter-spacing:0.08em;margin-top:4px;'>Select existing photos from your device</div>\n    </label>\n    <input type='file' id='galleryInput' accept='image/*' multiple onchange='addGalleryPhotos(this)' style='display:none;'>\n  </div>\n  <canvas id=\"photoCanvas\"></canvas>\n</div>\n\n<!-- SHELF -->\n<div class=\"screen\" id=\"shelfScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Shelf</div>\n    <div class=\"topbar-right\" id=\"shelfSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToNotes()\">&#8592; Back</button>\n  </div>\n  <div id=\"shelfCamContainer\">\n    <video id=\"shelfVideo\" autoplay playsinline muted></video>\n    <div id=\"shelfPrompt\">Point at shelf location sticker</div>\n  </div>\n  <div id=\"shelfControls\">\n    <button class=\"btn btn-secondary\" style=\"margin-bottom:10px;\" onclick=\"scanShelf()\">\n      &#128247; Scan Shelf Sticker\n    </button>\n    <div id=\"shelfResultBox\" style=\"display:none;\" class=\"shelf-result\">\n      <div class=\"shelf-code\" id=\"shelfCode\">--</div>\n      <div class=\"shelf-code-label\">Shelf Location Detected</div>\n    </div>\n    <div style=\"font-family:var(--mono);font-size:0.6rem;letter-spacing:0.1em;color:var(--muted);text-align:center;text-transform:uppercase;margin-bottom:8px;\">or type manually</div>\n    <input class=\"shelf-manual-input\" id=\"shelfInput\" type=\"text\" placeholder=\"e.g. A1 or A1A\" maxlength=\"4\" oninput=\"onShelfInput(this.value)\">\n    <button class=\"btn btn-primary\" id=\"shelfContinue\" onclick=\"goToReview()\" disabled>Continue</button>\n  </div>\n  <canvas id=\"shelfCanvas\"></canvas>\n</div>\n\n<!-- REVIEW -->\n<div class=\"screen\" id=\"reviewScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">Review</div>\n    <div class=\"topbar-right\" id=\"reviewSkuLabel\">SKU —</div>\n    <button class=\"back-btn\" onclick=\"goToShelf()\">&#8592; Back</button>\n  </div>\n  <div class=\"scroll-content\">\n    <div class=\"section-title\">Review &amp; Submit</div>\n    <div class=\"section-sub\">Confirm everything looks correct before submitting.</div>\n    <div class=\"conflict-banner\" id=\"reviewConflict\" style=\"display:none;\"></div>\n    <div class=\"review-card\">\n      <div class=\"review-row\"><div class=\"review-label\">SKU</div><div class=\"review-value\" id=\"reviewSku\">--</div></div>\n      <div class=\"review-row\"><div class=\"review-label\">eBay condition</div><div class=\"review-value\" id=\"reviewGrade\">--</div></div>\n      <div class=\"review-row\"><div class=\"review-label\">Power Test</div><div class=\"review-value\" id=\"reviewPower\">--</div></div>\n      <div class=\"review-row\"><div class=\"review-label\">Notes</div><div class=\"review-value\" id=\"reviewNotes\">None</div></div>\n      <div class=\"review-row\"><div class=\"review-label\">Shelf</div><div class=\"review-value\" id=\"reviewShelf\">--</div></div>\n      <div class=\"review-row\"><div class=\"review-label\">Photos</div><div class=\"review-value\" id=\"reviewPhotos\">0</div></div>\n    </div>\n    <div id=\"photoChecklist\" style=\"margin:14px 0;padding:12px;border:1px solid var(--border);border-radius:8px;\">\n    <div class=\"section-title\" style=\"font-size:1rem;\">Photo checklist</div>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"front\"> Front</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"back\"> Back</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"label\"> Label / model / serial</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"ports\"> Ports</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"powered\"> Powered on / screen (if it applies)</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"accessories\"> Accessories / what is included</label>\n    <label style=\"display:block;margin:6px 0;\"><input type=\"checkbox\" class=\"pcheck\" value=\"damage\"> Any damage</label>\n    <input id=\"checkOverride\" placeholder=\"Override reason if a box does not apply\" style=\"width:100%;margin-top:8px;padding:8px;\">\n    </div>\n    <div id=\"intakeWarn\" style=\"display:none;margin:12px 0;padding:12px;border:2px solid #ff9f1c;border-radius:8px;background:rgba(255,159,28,0.12);font-size:16px;line-height:1.4;\"></div>\n    <div class=\"section-title\" style=\"font-size:1rem;margin-top:8px;\">Weight</div>\n    <div style=\"display:flex;gap:8px;align-items:center;margin-bottom:8px;\">\n    <input id=\"revLb\" type=\"number\" min=\"0\" step=\"1\" placeholder=\"lb\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>lb</span>\n    <input id=\"revOz\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"oz\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>oz</span></div>\n    <div class=\"section-title\" style=\"font-size:1rem;\">Item size, inches</div>\n    <div style=\"display:flex;gap:8px;align-items:center;margin-bottom:8px;\">\n    <input id=\"revL\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"L\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>x</span>\n    <input id=\"revW\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"W\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>x</span>\n    <input id=\"revH\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"H\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    </div>\n    <div class=\"section-title\" style=\"font-size:1rem;\">Box you are using, if you already packed it</div>\n    <div style=\"display:flex;gap:8px;align-items:center;margin-bottom:8px;\">\n    <input id=\"revBoxL\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"L\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>x</span>\n    <input id=\"revBoxW\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"W\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    <span>x</span>\n    <input id=\"revBoxH\" type=\"number\" min=\"0\" step=\"0.1\" placeholder=\"H\" oninput=\"refreshIntake()\" style=\"flex:1;min-width:0;padding:12px;font-size:16px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);\">\n    </div>\n    <label id=\"revBoxOkWrap\" style=\"display:none;font-size:16px;line-height:1.4;margin:8px 0 12px;\"><input id=\"revBoxOk\" type=\"checkbox\" onchange=\"refreshIntake()\" style=\"width:22px;height:22px;vertical-align:middle;margin-right:8px;\">Use this big box anyway</label>\n    <p style=\"font-size:16px;line-height:1.4;color:var(--muted);margin:0 0 12px;\">Price and the eBay category are checked after this. A guessed price, or the generic category, waits on the listings page for Kendall.</p>\n    <button class=\"btn btn-primary\" onclick=\"submitItem()\">Submit Item</button>\n    <button class=\"btn btn-secondary\" onclick=\"goToShelf()\">Go Back &amp; Edit</button>\n  </div>\n</div>\n\n<!-- SUCCESS -->\n<div class=\"screen\" id=\"successScreen\">\n  <div class=\"topbar\">\n    <div class=\"topbar-brand\">XRT<span>&#183;</span>PROC</div>\n    <div class=\"status-row\">\n      <div class=\"status-dot\" id=\"successDot\"></div>\n    </div>\n  </div>\n  <div class=\"scroll-content\" style=\"display:flex;flex-direction:column;justify-content:center;min-height:calc(100vh - 56px);\">\n    <div class=\"sku-display\" id=\"successSku\">2000</div>\n    <div class=\"success-banner\" style=\"margin-bottom:24px;\">\n      <div class=\"success-title\">&#10003; Submitted</div>\n      <div class=\"success-sub\" id=\"successMsg\">Photos uploaded. Listing generating in background.</div>\n    </div>\n    <button class=\"btn btn-primary\" onclick=\"nextItem()\">Next Item</button>\n    <button class=\"btn btn-secondary\" onclick=\"goHome()\">Back to Home</button>\n  </div>\n</div>\n\n<script>\nvar currentItem={};\nvar photoB64s=[];\nvar photoStream=null;\nvar shelfStream=null;\nvar nextSku=2000;\nvar offlineQueue=[];\nvar isOnline=true;\nvar wakeLock=null;\nvar identState={item:null,quantity:1,testNotes:'',testPhotos:[]};\nvar identStream=null;\nvar VALUE_THRESHOLD=30;\nvar camFormat=localStorage.getItem('xrt_cam_format')||'1:1';\nvar camMacro=localStorage.getItem('xrt_cam_macro')==='1';\nvar photoMode=localStorage.getItem('xrt_photo_mode')||'camera';\nvar testStream=null;\nvar dragFrom=null;\nvar deletedPhoto=null;\nvar deleteTimer=null;\n\nwindow.addEventListener('load',function(){\n  loadNextSku();\n  checkOnline();\n  setInterval(checkOnline,10000);\n  setInterval(flushQueue,30000);\n});\n\nfunction loadNextSku(){\n  // Fetch next SKU from server - shared across all phones\n  fetch('/api/next-sku')\n  .then(function(r){return r.json();})\n  .then(function(d){\n    nextSku=d.sku||2000;\n    document.getElementById('homeSku').textContent=nextSku;\n  })\n  .catch(function(){\n    // Fallback to localStorage if offline\n    var s=localStorage.getItem('xrt_next_sku');\n    nextSku=s?parseInt(s):2000;\n    document.getElementById('homeSku').textContent=nextSku;\n  });\n}\n\nfunction checkOnline(){\n  fetch('/ping').then(function(){\n    isOnline=true;setStatusDot(true);flushQueue();\n  }).catch(function(){isOnline=false;setStatusDot(false);});\n  updateQueueBadge();\n}\n\nfunction setStatusDot(online){\n  document.querySelectorAll('.status-dot').forEach(function(d){d.className='status-dot'+(online?'':' offline');});\n  var t=document.getElementById('statusText');if(t)t.textContent=online?'Online':'Offline';\n  var bar=document.getElementById('offlineBar');if(bar)bar.className='offline-bar'+(online?'':' show');\n}\n\nfunction getQueue(){try{return JSON.parse(localStorage.getItem('xrt_queue')||'[]');}catch(e){return[];}}\nfunction saveQueue(q){localStorage.setItem('xrt_queue',JSON.stringify(q));}\nfunction updateQueueBadge(){\n  var q=getQueue();\n  var badge=document.getElementById('queueBadge');\n  if(badge){badge.style.display=q.length>0?'flex':'none';}\n  var num=document.getElementById('queueNum');if(num)num.textContent=q.length;\n}\n\nfunction showScreen(id){document.querySelectorAll('.screen').forEach(function(s){s.classList.remove('active');});document.getElementById(id).classList.add('active');}\nfunction goHome(){stopAllCameras();showScreen('homeScreen');}\nfunction goToGrade(){showScreen('gradeScreen');}\nfunction goToPowerTest(){if(!currentItem.grade)return;showScreen('powerScreen');}\nfunction goToNotes(){if(!currentItem.powerTest)return;showScreen('notesScreen');}\nfunction goToSkuClaim(){showScreen('skuClaimScreen');}\nfunction goToShelfFromNotes(){currentItem.notes=document.getElementById('notesInput').value.trim();goToShelf();}\n\nvar voicePhotos=[];var voiceConditionId=0;var voiceMediaRecorder=null;var voiceMediaStream=null;var voiceAudioChunks=[];var voiceIsRecording=false;var voiceRecordStartMs=0;var voiceRecordTimerId=null;var voiceToastTimer=null;function startVoiceIntake(){voiceResetFields();showScreen('voiceScreen');}function voiceResetFields(){clearVoicePackageFields();voicePhotos=[];voiceDeletedPhoto=null;if(voiceDeleteTimer){clearTimeout(voiceDeleteTimer);voiceDeleteTimer=null;}var vub=document.getElementById('vUndoBar');if(vub)vub.classList.remove('show');voiceConditionId=0;document.querySelectorAll('.grade-btn').forEach(function(el){if(el.id&&el.id.indexOf('vCond')===0)el.classList.remove('selected');});voiceIsRecording=false;if(voiceRecordTimerId){clearInterval(voiceRecordTimerId);voiceRecordTimerId=null;}try{if(voiceMediaRecorder&&voiceMediaRecorder.state!=='inactive')voiceMediaRecorder.stop();}catch(e){}try{if(voiceMediaStream){voiceMediaStream.getTracks().forEach(function(t){t.stop();});voiceMediaStream=null;}}catch(e){}voiceAudioChunks=[];var t=document.getElementById('vTranscript');if(t)t.value='';var sh=document.getElementById('vShelf');if(sh)sh.value='';var th=document.getElementById('vThumbs');if(th)th.innerHTML='';var vct=document.getElementById('vCamThumbs');if(vct)vct.innerHTML='';var er=document.getElementById('vErr');if(er)er.textContent='';voiceSetMicUI(false);voiceStatus('');voiceInputChanged();voiceLoadNextSku();}function voiceLoadNextSku(){fetch('/api/next-sku').then(function(r){return r.json();}).then(function(d){var f=document.getElementById('vCustomSku');if(f&&d&&d.sku)f.value=String(d.sku);}).catch(function(){});}function voiceBlockers(){var state=voiceIntakeState();var list=[];var shots=listingShots(state.photos);if(shots<5)list.push({key:'photos',text:'5 item photos (has '+shots+')',target:'vCamOpenBtn'});if(!voiceConditionId)list.push({key:'cond',text:'eBay condition',target:'vCondGrid'});var probe={photos:6,lbs:state.lbs,oz:state.oz,l:state.l,w:state.w,h:state.h,boxL:state.boxL,boxW:state.boxW,boxH:state.boxH,boxConfirmed:state.boxConfirmed};var why=intakeMessage(probe);if(why&&why.indexOf('weight')>=0)list.push({key:'weight',text:'Weight',target:'vPkgLb'});if(why&&why.indexOf('box')>=0)list.push({key:'box',text:'Box is too big',target:'vPkgL'});var t=document.getElementById('vTranscript');if(!(t&&t.value.trim().length>=3))list.push({key:'desc',text:'Description',target:'vTranscript'});return list;}function voiceScrollTo(el){var scroller=el.closest?el.closest('.scroll-content'):null;var bar=document.getElementById('vSticky');if(!scroller){try{el.scrollIntoView({block:'nearest'});}catch(e){}return;}var pad=16;var er=el.getBoundingClientRect();var sr=scroller.getBoundingClientRect();var viewTop=sr.top+pad;var viewBottom=sr.bottom-pad;if(bar){var br=bar.getBoundingClientRect();if(br.top<viewBottom)viewBottom=br.top-pad;}var room=viewBottom-viewTop;var delta=0;if(!(room>0))return;if(er.height>=room)delta=er.top-viewTop;else if(er.top<viewTop)delta=er.top-viewTop;else if(er.bottom>viewBottom)delta=er.bottom-viewBottom;if(delta)scroller.scrollTop+=delta;}function voiceGoToBlock(target){var list=document.getElementById('vBlockList');if(list)list.classList.remove('open');var sum=document.getElementById('vBlockSum');if(sum)sum.setAttribute('aria-expanded','false');var el=document.getElementById(target);if(!el)return;voiceScrollTo(el);el.classList.add('v-missing');setTimeout(function(){el.classList.remove('v-missing');},1800);}function voiceSubmitTap(){var blocks=voiceBlockers();voiceInputChanged();if(blocks.length){voiceGoToBlock(blocks[0].target);return;}submitVoiceIntake();}function voiceToggleBlocks(){var list=document.getElementById('vBlockList');if(!list)return;list.classList.toggle('open');var sum=document.getElementById('vBlockSum');if(sum)sum.setAttribute('aria-expanded',list.classList.contains('open')?'true':'false');}function voiceInputChanged(){var blocks=voiceBlockers();var list=document.getElementById('vBlockList');if(list){if(!blocks.length){list.innerHTML='';list.classList.remove('open');}else{var open=list.classList.contains('open');var n=blocks.length;var label=n+(n===1?' thing missing':' things missing');var rows=blocks.map(function(b){return '<button type=\"button\" class=\"v-block\" onclick=\"voiceGoToBlock(\\''+b.target+'\\')\">'+b.text+'</button>';}).join('');list.innerHTML='<button type=\"button\" class=\"v-block-sum\" id=\"vBlockSum\" aria-expanded=\"'+(open?'true':'false')+'\" onclick=\"voiceToggleBlocks()\">'+label+'</button><div class=\"v-block-rows\">'+rows+'</div>';}}var wrap=document.getElementById('vBoxOkWrap');var box=blocks.some(function(b){return b.key==='box';});if(wrap)wrap.style.display=box?'block':'none';var btn=document.getElementById('vSubmitBtn');if(btn&&btn.textContent!=='Submitting...'){btn.className=blocks.length?'btn btn-primary btn-blocked':'btn btn-primary';btn.disabled=false;}}function voiceSetMicUI(rec){var mb=document.getElementById('vMicBtn');if(!mb)return;if(rec){mb.innerHTML='&#9209; Stop Recording';mb.className='vmic-rec';}else{mb.innerHTML='&#127908; Start Recording';mb.className='vmic-idle';}}function voiceStatus(msg){var st=document.getElementById('vMicStatus');if(st)st.textContent=msg||'';}function voiceToast(msg){var el=document.getElementById('vToast');if(!el)return;el.textContent=msg;el.classList.add('show');clearTimeout(voiceToastTimer);voiceToastTimer=setTimeout(function(){el.classList.remove('show');},2600);}function voiceSetRecordTimer(){if(!voiceIsRecording)return;var secs=Math.floor((Date.now()-voiceRecordStartMs)/1000);var m=Math.floor(secs/60);var s=secs%60;voiceStatus('Recording... '+m+':'+(s<10?'0':'')+s);}function voiceStopStream(){try{if(voiceMediaStream){voiceMediaStream.getTracks().forEach(function(t){t.stop();});voiceMediaStream=null;}}catch(e){}}function voiceHandleRecordingStop(){var chunks=voiceAudioChunks;voiceAudioChunks=[];var mt=(voiceMediaRecorder&&voiceMediaRecorder.mimeType)||'audio/webm';var blob;try{blob=new Blob(chunks,{type:mt});}catch(e){voiceStatus('Recording failed - type the description instead');return;}if(!blob||blob.size<800){voiceStatus('Recording too short - try again or type the description');return;}voiceStatus('Transcribing...');var reader=new FileReader();reader.onload=function(){var result=String(reader.result||'');var comma=result.indexOf(',');var b64=comma>=0?result.slice(comma+1):result;fetch('/api/voice/transcribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({audio:b64,mime_type:mt})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success&&d.transcript){var ta=document.getElementById('vTranscript');if(ta){ta.value=(ta.value?ta.value+' ':'')+String(d.transcript).trim();voiceInputChanged();}voiceStatus('Transcribed - review and edit below');}else{voiceStatus((d&&d.error?d.error:'Transcription failed')+' - type the description instead');}}).catch(function(){voiceStatus('Network error transcribing - type the description instead');});};reader.onerror=function(){voiceStatus('Could not read recording - type the description instead');};reader.readAsDataURL(blob);}function toggleVoiceMic(){if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia||!window.MediaRecorder){voiceStatus('Recording not supported on this browser - type the description instead');return;}if(voiceIsRecording){voiceIsRecording=false;if(voiceRecordTimerId){clearInterval(voiceRecordTimerId);voiceRecordTimerId=null;}voiceSetMicUI(false);try{if(voiceMediaRecorder&&voiceMediaRecorder.state!=='inactive'){voiceMediaRecorder.stop();}else{voiceHandleRecordingStop();}}catch(e){voiceHandleRecordingStop();}voiceStopStream();return;}navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}}).then(function(stream){voiceMediaStream=stream;voiceAudioChunks=[];var mimeType='';try{if(MediaRecorder.isTypeSupported('audio/webm'))mimeType='audio/webm';else if(MediaRecorder.isTypeSupported('audio/mp4'))mimeType='audio/mp4';}catch(e){}try{voiceMediaRecorder=mimeType?new MediaRecorder(stream,{mimeType:mimeType}):new MediaRecorder(stream);}catch(e){voiceStatus('Could not start the microphone');voiceStopStream();return;}voiceMediaRecorder.ondataavailable=function(e){if(e.data&&e.data.size>0)voiceAudioChunks.push(e.data);};voiceMediaRecorder.onstop=function(){voiceHandleRecordingStop();};voiceMediaRecorder.onerror=function(){voiceStatus('Recording error - try again');};voiceMediaRecorder.start();voiceIsRecording=true;voiceRecordStartMs=Date.now();voiceSetMicUI(true);voiceStatus('Recording... 0:00');voiceRecordTimerId=setInterval(voiceSetRecordTimer,500);}).catch(function(){voiceIsRecording=false;voiceSetMicUI(false);voiceStatus('Microphone blocked - allow mic access, then try again');});}function voiceScaleDims(w,h,max){w=w||0;h=h||0;max=max||1600;if(w<=0||h<=0)return{w:0,h:0};if(w<=max&&h<=max)return{w:w,h:h};if(w>=h)return{w:max,h:Math.max(1,Math.round(h*(max/w)))};return{w:Math.max(1,Math.round(w*(max/h))),h:max};}function voiceCompressImage(dataUrl,cb){try{var img=new Image();img.onload=function(){try{var dims=voiceScaleDims(img.width,img.height,2048);var canvas=document.createElement('canvas');canvas.width=dims.w;canvas.height=dims.h;var ctx=canvas.getContext('2d');ctx.drawImage(img,0,0,dims.w,dims.h);var out=canvas.toDataURL('image/jpeg',0.85);var c=out.indexOf(',');cb(c>=0?out.slice(c+1):out);}catch(e){cb(null);}};img.onerror=function(){cb(null);};img.src=dataUrl;}catch(e){cb(null);}}function voiceCameraLinkClick(e){try{if(!/android/i.test(navigator.userAgent||'')){if(e&&e.preventDefault)e.preventDefault();var inp=document.getElementById('vPhotoInput');if(inp)inp.click();return false;}}catch(err){}return true;}\nfunction addVoicePhotos(input){var files=input.files;if(!files||!files.length)return;var arr=[];for(var i=0;i<files.length;i++)arr.push(files[i]);arr.reverse();var idx=0;function next(){if(idx>=arr.length){renderVoiceThumbs();return;}var file=arr[idx];idx++;var fr=new FileReader();fr.onload=function(){var v=String(fr.result||'');voiceCompressImage(v,function(b64c){var b64=b64c;if(!b64){var c=v.indexOf(',');b64=c>=0?v.slice(c+1):v;}voicePhotos.push(b64);next();});};fr.onerror=function(){next();};fr.readAsDataURL(file);}next();input.value='';}var VOICE_DRAG_HOLD=250;\nvar voiceDeletedPhoto=null;\nvar voiceDeleteTimer=null;\nfunction renderVoiceThumbs(){var c=document.getElementById('vThumbs');if(!c)return;c.innerHTML='';voicePhotos.forEach(function(b64,idx){c.appendChild(voicePhotoThumb(b64,idx,true));});renderVoiceCamThumbs();voiceInputChanged();}\nfunction voicePhotoThumb(b64,idx,arrows){\n  var wrap=document.createElement('div');\n  wrap.className='v-thumb';\n  wrap.setAttribute('data-vphoto',String(idx));\n  var img=document.createElement('img');\n  img.alt='';\n  img.draggable=false;\n  img.src='data:image/jpeg;base64,'+b64;\n  wrap.appendChild(img);\n  var num=document.createElement('div');\n  num.className='v-thumb-num';\n  num.textContent=String(idx+1);\n  wrap.appendChild(num);\n  var del=document.createElement('button');\n  del.type='button';\n  del.className='v-thumb-del';\n  del.setAttribute('aria-label','Delete photo');\n  del.innerHTML='&times;';\n  del.addEventListener('pointerdown',function(e){e.stopPropagation();});\n  del.onclick=function(e){if(e&&e.stopPropagation)e.stopPropagation();voiceDeletePhoto(idx);};\n  wrap.appendChild(del);\n  if(arrows){\n    var nav=document.createElement('div');\n    nav.className='v-thumb-nav';\n    var lb=document.createElement('button');\n    lb.type='button';\n    lb.innerHTML='&#9664;';\n    lb.style.cssText='flex:1;border:none;background:rgba(0,0,0,0.55);color:#fff;font-size:11px;padding:3px 0;cursor:pointer;'+(idx===0?'opacity:0.3;':'');\n    lb.disabled=(idx===0);\n    lb.onclick=function(){voiceShiftPhoto(idx,-1);};\n    var rb=document.createElement('button');\n    rb.type='button';\n    rb.innerHTML='&#9654;';\n    rb.style.cssText='flex:1;border:none;background:rgba(0,0,0,0.55);color:#fff;font-size:11px;padding:3px 0;cursor:pointer;'+(idx===voicePhotos.length-1?'opacity:0.3;':'');\n    rb.disabled=(idx===voicePhotos.length-1);\n    rb.onclick=function(){voiceShiftPhoto(idx,1);};\n    nav.appendChild(lb);\n    nav.appendChild(rb);\n    wrap.appendChild(nav);\n  }\n  bindVoiceThumbDrag(wrap);\n  return wrap;\n}\nfunction voiceMovePhoto(from,to){\n  if(from==null||to==null||from===to)return;\n  if(from<0||to<0||from>=voicePhotos.length||to>=voicePhotos.length)return;\n  var it=voicePhotos.splice(from,1)[0];\n  voicePhotos.splice(to,0,it);\n  renderVoiceThumbs();\n}\nfunction voiceThumbFromPoint(x,y,strip){\n  var over=document.elementFromPoint(x,y);\n  var node=over&&over.nodeType===1?over:(over&&over.parentElement);\n  var t=node&&node.closest?node.closest('.v-thumb'):null;\n  if(t&&strip&&strip.contains(t))return t;\n  return null;\n}\nfunction bindVoiceThumbDrag(el){\n  var hold=null,dragging=false,sx=0,sy=0,pid=null;\n  function clearHold(){if(hold){clearTimeout(hold);hold=null;}}\n  function endDrag(){\n    clearHold();\n    dragging=false;\n    el.classList.remove('v-dragging');\n    var marks=document.querySelectorAll('.v-drop-target');\n    for(var i=0;i<marks.length;i++)marks[i].classList.remove('v-drop-target');\n    if(pid!=null){try{el.releasePointerCapture(pid);}catch(e){}pid=null;}\n  }\n  el.addEventListener('contextmenu',function(e){e.preventDefault();});\n  el.addEventListener('pointerdown',function(e){\n    if(e.pointerType==='mouse'&&e.button!==0)return;\n    var tgt=e.target&&e.target.nodeType===1?e.target:(e.target&&e.target.parentElement);\n    if(tgt&&tgt.closest&&tgt.closest('.v-thumb-del,button'))return;\n    if(hold||dragging)return;\n    sx=e.clientX;sy=e.clientY;\n    clearHold();\n    hold=setTimeout(function(){\n      hold=null;\n      dragging=true;\n      el.classList.add('v-dragging');\n      el.style.touchAction='none';\n      try{el.setPointerCapture(e.pointerId);pid=e.pointerId;}catch(err){}\n    },VOICE_DRAG_HOLD);\n  });\n  el.addEventListener('pointermove',function(e){\n    if(hold){\n      var dx=e.clientX-sx,dy=e.clientY-sy;\n      if((dx*dx)+(dy*dy)>100)clearHold();\n      return;\n    }\n    if(!dragging)return;\n    if(e.cancelable)e.preventDefault();\n    var t=voiceThumbFromPoint(e.clientX,e.clientY,el.parentNode);\n    var marks=document.querySelectorAll('.v-drop-target');\n    for(var i=0;i<marks.length;i++)if(marks[i]!==t)marks[i].classList.remove('v-drop-target');\n    if(t&&t!==el)t.classList.add('v-drop-target');\n  });\n  el.addEventListener('pointerup',function(e){\n    var was=dragging;\n    var from=parseInt(el.getAttribute('data-vphoto'),10);\n    var t=was?voiceThumbFromPoint(e.clientX,e.clientY,el.parentNode):null;\n    var to=t?parseInt(t.getAttribute('data-vphoto'),10):NaN;\n    el.style.touchAction='';\n    endDrag();\n    if(was){var blockClick=function(ev){ev.preventDefault();ev.stopPropagation();};document.addEventListener('click',blockClick,true);setTimeout(function(){document.removeEventListener('click',blockClick,true);},0);}if(was&&!isNaN(from)&&!isNaN(to))voiceMovePhoto(from,to);\n  });\n  el.addEventListener('pointercancel',function(){el.style.touchAction='';endDrag();});\n  el.addEventListener('touchmove',function(e){if(dragging&&e.cancelable)e.preventDefault();},{passive:false});\n}\nfunction voiceDeletePhoto(idx){\n  if(idx<0||idx>=voicePhotos.length)return;\n  voiceDeletedPhoto={b64:voicePhotos[idx],idx:idx};\n  voicePhotos.splice(idx,1);\n  renderVoiceThumbs();\n  var bar=document.getElementById('vUndoBar');\n  if(bar)bar.classList.add('show');\n  if(voiceDeleteTimer)clearTimeout(voiceDeleteTimer);\n  voiceDeleteTimer=setTimeout(function(){\n    var b=document.getElementById('vUndoBar');\n    if(b)b.classList.remove('show');\n    voiceDeletedPhoto=null;\n  },3000);\n}\nfunction voiceUndoDelete(){\n  if(voiceDeletedPhoto){\n    voicePhotos.splice(Math.min(voiceDeletedPhoto.idx,voicePhotos.length),0,voiceDeletedPhoto.b64);\n    voiceDeletedPhoto=null;\n    renderVoiceThumbs();\n  }\n  var bar=document.getElementById('vUndoBar');\n  if(bar)bar.classList.remove('show');\n  if(voiceDeleteTimer)clearTimeout(voiceDeleteTimer);\n}\nfunction voiceShiftPhoto(idx,dir){var t=idx+dir;if(t<0||t>=voicePhotos.length)return;var tmp=voicePhotos[idx];voicePhotos[idx]=voicePhotos[t];voicePhotos[t]=tmp;renderVoiceThumbs();}\nfunction voiceReversePhotos(){voicePhotos.reverse();renderVoiceThumbs();}// Reads the Actual Package fields. Returns null when every field is blank so\n// the server treats it as 'no override' and the automatic tier still applies.\nfunction readVoicePackage(){\n  function g(id){var e=document.getElementById(id);return e?String(e.value||'').trim():'';}\n  var o={lbs:g('vPkgLb'),oz:g('vPkgOz'),length:g('vPkgL'),width:g('vPkgW'),height:g('vPkgH')};\n  var any=false;\n  Object.keys(o).forEach(function(k){ if(o[k]!=='')any=true; });\n  return any?o:null;\n}\nfunction clearVoicePackageFields(){\n  ['vPkgLb','vPkgOz','vPkgL','vPkgW','vPkgH'].forEach(function(id){var e=document.getElementById(id);if(e)e.value='';});\n}\nfunction selectVoiceCondition(id){voiceConditionId=id;document.querySelectorAll('#vCondGrid .grade-btn').forEach(function(el){el.classList.remove('selected');});var btn=document.getElementById('vCond'+id);if(btn)btn.classList.add('selected');voiceInputChanged();}function submitVoiceIntake(){var t=document.getElementById('vTranscript');var transcript=t?t.value.trim():'';var er=document.getElementById('vErr');if(transcript.length<3){if(er)er.textContent='Say or type a description first.';return;}if(!voiceConditionId){if(er)er.textContent='Pick an eBay condition first.';return;}var voiceWhy=voiceIntakeMessage();if(voiceWhy){if(er)er.textContent=voiceWhy;return;}if(voiceIsRecording){voiceIsRecording=false;if(voiceRecordTimerId){clearInterval(voiceRecordTimerId);voiceRecordTimerId=null;}try{if(voiceMediaRecorder&&voiceMediaRecorder.state!=='inactive')voiceMediaRecorder.stop();}catch(e){}voiceStopStream();voiceSetMicUI(false);}var skuField=document.getElementById('vCustomSku');var skuVal=skuField?parseInt(skuField.value,10):NaN;var shelf=(document.getElementById('vShelf').value||'').trim();var b=document.getElementById('vSubmitBtn');if(b){b.disabled=true;b.textContent='Submitting...';}if(er)er.textContent='';var body={transcript:transcript,shelf:shelf,photos:voicePhotos.slice(),manual_package:readVoicePackage(),condition_id:voiceConditionId,box_confirmed:!!(document.getElementById('vBoxOk')&&document.getElementById('vBoxOk').checked)};if(!isNaN(skuVal)&&skuVal>0)body.sku=skuVal;fetch('/api/fast-submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(b){b.disabled=false;b.textContent='Create Listing';}if(d&&d.success){voiceToast('✓ SKU '+d.sku+' Submitted! Processing in background.');voiceResetFields();}else{var msg=(d&&d.error)?d.error:'Could not create the listing.';alert('Could not submit: '+msg+'\\n\\nYour description and photos were kept - fix the issue and try again.');if(er)er.textContent=msg;}}).catch(function(){if(b){b.disabled=false;b.textContent='Create Listing';}alert('Network error - your description and photos were kept. Try submitting again.');if(er)er.textContent='Network error - try again. Nothing was lost.';});}function goToPhotos(){\n  document.getElementById('photoSkuLabel').textContent='SKU '+currentItem.sku;\n  var cp=document.getElementById('camPrompt');\n  if(cp){ cp.textContent = currentItem.quantity>1 ? 'Photograph the unit with the most flaws — weight photo last' : 'Full item, front, label+item, details, weight last'; }\n  renderPhotoThumbs();\n  stopShelfCamera();startPhotoCamera();showScreen('photoScreen');\n}\n\nfunction goToShelf(){\n  stopPhotoCamera();\n  document.getElementById('shelfSkuLabel').textContent='SKU '+currentItem.sku;\n  document.getElementById('shelfInput').value='';\n  document.getElementById('shelfResultBox').style.display='none';\n  document.getElementById('shelfContinue').disabled=true;\n  startShelfCamera();showScreen('shelfScreen');\n}\n\nfunction goToReview(){\n  stopShelfCamera();\n  document.getElementById('reviewSku').textContent=currentItem.sku;\n  document.getElementById('reviewGrade').textContent=currentItem.condition_label||currentItem.grade;\n  document.getElementById('reviewPower').textContent=currentItem.powerTest;\n  document.getElementById('reviewNotes').textContent=currentItem.notes||'None';\n  document.getElementById('reviewShelf').textContent=currentItem.shelf;\n  document.getElementById('reviewPhotos').textContent=listingShots(photoB64s.length)+' item photos, scale extra'+(currentItem.quantity>1?' (Qty '+currentItem.quantity+')':'');\n  refreshIntake();\n  var conflict=document.getElementById('reviewConflict');\n  var msgs=[];\n  if(currentItem.powerTest==='Fail'&&currentItem.grade!=='D'){msgs.push((currentItem.condition_label||'This condition')+' with a failed power test. Flagged for review.');}\n  if(currentItem.belowThreshold){msgs.push('Below minimum threshold — estimated $'+(currentItem.estValue||0)+'.');}\n  if(msgs.length){conflict.textContent='\\u26A0 '+msgs.join(' ');conflict.style.display='block';}else{conflict.style.display='none';}\n  showScreen('reviewScreen');\n}\n\nfunction startItem(){\n  // Feature 1: identify the item via text entry first; camera AI vision is the secondary option\n  identState={item:null,quantity:1,testNotes:'',cameraItem:null};\n  showScreen('identTextScreen');\n  var _ti=document.getElementById('identTextInput');if(_ti){_ti.value='';_ti.focus();}\n  identTextChanged();\n}\n\nfunction claimSkuAndContinue(){\n  // Step F: claim SKU only after the identifier flow\n  fetch('/api/claim-sku',{method:'POST'})\n  .then(function(r){return r.json();})\n  .then(function(d){\n    nextSku=d.sku||nextSku;\n    localStorage.setItem('xrt_next_sku',nextSku);\n    initItem(nextSku);\n  })\n  .catch(function(){ initItem(nextSku); });\n}\n\n// ── IDENTIFIER FLOW (Feature 1) ──\nfunction startIdentifyCamera(){\n  var video=document.getElementById('idVideo');\n  if(identStream)return;\n  navigator.mediaDevices.getUserMedia(camConstraints())\n  .then(function(stream){identStream=stream;video.srcObject=stream;video.play();attachTapToFocus(video,document.getElementById('idFocusRing'),function(){return identStream;});})\n  .catch(function(e){console.error('Identify camera error',e);});\n}\nfunction stopIdentifyCamera(){if(identStream){identStream.getTracks().forEach(function(t){t.stop();});identStream=null;}}\n\nfunction identifyCapture(){\n  var video=document.getElementById('idVideo');\n  var canvas=document.getElementById('idCanvas');\n  if(!video.videoWidth){alert('Camera not ready yet.');return;}\n  playShutter();\n  var b64=captureFrame(video,canvas);\n  var btn=document.getElementById('identifyBtn');\n  btn.disabled=true;btn.textContent='Identifying...';\n  fetch('/api/identify-item',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:b64})})\n  .then(function(r){return r.json();})\n  .then(function(d){\n    btn.disabled=false;btn.textContent='Identify Item';\n    if(!d||d.error){alert('Could not identify — try again or Skip ID.');return;}\n    stopIdentifyCamera();\n    cameraResultToText(d);\n  })\n  .catch(function(){btn.disabled=false;btn.textContent='Identify Item';alert('Identify failed — check connection or Skip ID.');});\n}\n\nfunction showIdResult(d){\n  document.getElementById('idName').textContent=d.item_name||'Unknown item';\n  var lo=d.estimated_low||0,hi=d.estimated_high||0;\n  document.getElementById('idValue').textContent=(lo||hi)?('$'+lo+' — $'+hi+' on eBay'):'Value estimate unavailable';\n  var q=(d.quantity&&d.quantity>1)?d.quantity:1;\n  document.getElementById('idQty').textContent=q>1?(q+' identical items detected'):'1 item';\n  var catEl=document.getElementById('idCategory');if(catEl){if(d.manual_override){if(d.category_confirmed&&d.ebay_category_name){catEl.textContent='Category: '+d.ebay_category_name;catEl.style.color='#2e7d32';}else{catEl.textContent='Category not confirmed - will use AI during listing';catEl.style.color='#b8860b';}catEl.style.display='block';}else{catEl.style.display='none';}}\n  var cb=document.getElementById('idConfirmBtn');if(cb){cb.textContent=d.manual_override?'Confirm \\u0026 Continue':('Yes, that'+String.fromCharCode(39)+'s it');}\n  showScreen('idResultScreen');\n}\n\nfunction idConfirm(){\n  var d=identState.item||{};\n  var q=(d.quantity&&d.quantity>1)?d.quantity:1;\n  if(q>1){\n    document.getElementById('qtyPrompt').textContent='I detected '+q+' identical items in your photo. Is this correct? Use the selector to confirm the count.';\n    document.getElementById('qtyNum').textContent=q;\n    updateQtyExplain(q);\n    identState.quantity=q;\n    showScreen('quantityScreen');\n  } else {\n    identState.quantity=1;\n    afterQuantity();\n  }\n}\nfunction spokenCounts(text){\n  var words={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};\n  var tens={twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};\n  var ones={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9};\n  var s=String(text||'').toLowerCase().replace(/\s+/g,' ').trim();\n  Object.keys(tens).forEach(function(t){s=s.replace(new RegExp('\\b'+t+'[\\s-]+(one|two|three|four|five|six|seven|eight|nine)\\b','g'),function(_,u){return String(tens[t]+ones[u]);});});\n  Object.keys(words).sort(function(a,b){return b.length-a.length;}).forEach(function(w){s=s.replace(new RegExp('\\b'+w+'\\b','g'),String(words[w]));});\n  var out={quantity:1,is_lot:false,lot_quantity:1,quantity_stated:false,lot_stated:false,lot_from_field:false};\n  var both=s.match(/(\d+)\s+(?:lots?|bundles?|sets?|packs?)\s+of\s+(\d+)/);\n  var work=s;\n  if(both){var q=parseInt(both[1],10),l=parseInt(both[2],10);if(q>0&&l>1){out.quantity=q;out.quantity_stated=true;out.lot_quantity=l;out.is_lot=true;out.lot_stated=true;}work=work.replace(both[0],' ');}\n  if(!out.lot_stated){var lot=work.match(/(?:lot|bundle|set|pack)s?\s+of\s+(\d+)/)||work.match(/(\d+)\s*-\s*packs?\b/)||work.match(/(\d+)\s+packs?\b/)||work.match(/(\d+)\s*(?:units|pieces|pcs)\b/);if(lot){var lq=parseInt(lot[1],10);if(lq>1){out.lot_quantity=lq;out.is_lot=true;out.lot_stated=true;work=work.replace(lot[0],' ');}}}\n  if(!out.quantity_stated){var qm=work.match(/quantity\s*(?:of\s*)?(\d+)/)||work.match(/(\d+)\s*(?:of\s+these\s+)?available/)||work.match(/\bi\s+have\s+(\d+)\b/)||work.match(/\bgot\s+(\d+)\s+of\s+these\b/)||work.match(/(\d+)\s+of\s+these\b/);if(qm){var n=parseInt(qm[1],10);if(n>1){out.quantity=n;out.quantity_stated=true;}}}\n  if(!out.is_lot)out.lot_quantity=1;\n  return out;\n}\nfunction detectLotQty(t){var c=spokenCounts(t);return (c&&c.quantity>0)?c.quantity:1;}\nfunction identTextChanged(){var inp=document.getElementById('identTextInput');var btn=document.getElementById('identContinueBtn');if(!btn)return;var v=inp?inp.value.trim():'';btn.disabled=v.length<3;}\nfunction identUseCamera(){startIdentifyCamera();showScreen('identifyScreen');}\nfunction cameraResultToText(d){identState.cameraItem=d;var txt=(d&&d.item_name)?d.item_name:'';var inp=document.getElementById('identTextInput');if(inp){inp.value=txt;}var _qf=document.getElementById('identLotQty');if(_qf){_qf.value='';}showScreen('identTextScreen');identTextChanged();if(inp){inp.focus();}}\nfunction identTextContinue(){var inp=document.getElementById('identTextInput');var text=inp?inp.value.trim():'';if(text.length<3){return;}identState.pendingText=text;var _lq=document.getElementById('identLotQty');var _raw=_lq?String(_lq.value).trim():'';var _lqv=parseInt(_raw,10);var _counts=spokenCounts(text);if(_raw!==''&&!isNaN(_lqv)&&_lqv>1&&!_counts.lot_stated){_counts.is_lot=true;_counts.lot_quantity=_lqv;_counts.lot_stated=true;_counts.lot_from_field=true;if(!_counts.quantity_stated)_counts.quantity=1;}identState.pendingCounts=_counts;identState.pendingQty=_counts.quantity;var lt=document.getElementById('identLoadingText');if(lt)lt.textContent='Looking up '+text+'...';showScreen('identLoadingScreen');fetch('/api/identify-text?q='+encodeURIComponent(text)).then(function(r){return r.json();}).then(function(d){showIdentConfirm(text,(d&&d.description)?d.description:null);}).catch(function(){showIdentConfirm(text,null);});}\nfunction showIdentConfirm(text,desc){var nm=document.getElementById('identConfirmName');if(nm)nm.textContent=text;var de=document.getElementById('identConfirmDesc');if(de){if(desc){de.textContent=desc;de.style.color='#cfcfcf';}else{de.textContent='Could not look up this item. Does the name look correct?';de.style.color='#ffb74d';}}showScreen('identConfirmScreen');}\nfunction editIdentText(){var inp=document.getElementById('identTextInput');if(inp&&identState.pendingText){inp.value=identState.pendingText;}showScreen('identTextScreen');if(inp)inp.focus();identTextChanged();}\nfunction confirmIdentText(){var text=identState.pendingText||'';var qty=identState.pendingQty||detectLotQty(text);if(text.length<3){showScreen('identTextScreen');return;}var lt=document.getElementById('identLoadingText');if(lt)lt.textContent='Loading '+text+'...';showScreen('identLoadingScreen');fetch('/api/identify-manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item_name:text})}).then(function(r){return r.json();}).then(function(d){finishIdentText(text,qty,(d&&!d.error)?d:null);}).catch(function(){finishIdentText(text,qty,null);});}\nfunction finishIdentText(text,qty,d){var base=d||identState.cameraItem||{};var item={};for(var k in base){if(Object.prototype.hasOwnProperty.call(base,k))item[k]=base[k];}item.item_name=text;var _sc=identState.pendingCounts||spokenCounts(text);var visionQty=(item.quantity&&item.quantity>1)?item.quantity:1;var fq=(_sc.quantity_stated||_sc.lot_stated)?_sc.quantity:(qty>1?qty:visionQty);item.quantity=fq;item.is_lot=!!(_sc.lot_stated&&_sc.is_lot);item.lot_quantity=item.is_lot?_sc.lot_quantity:1;item.lot_from_field=!!_sc.lot_from_field;identState.item=item;identState.quantity=fq;afterQuantity();}\nfunction manualSearch(inputId,statusId){var inp=document.getElementById(inputId);var term=inp?inp.value.trim():'';if(!term){alert('Type an item name to search.');return;}var st=statusId?document.getElementById(statusId):null;if(st){st.textContent='Searching eBay...';}fetch('/api/identify-manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item_name:term})}).then(function(r){return r.json();}).then(function(d){if(st){st.textContent='';}if(!d||d.error){alert('Search failed - try again or use AI scan.');return;}stopIdentifyCamera();cameraResultToText(d);}).catch(function(){if(st){st.textContent='';}alert('Search failed - check connection.');});}\nfunction showManualSearch(){var b=document.getElementById('manualSearchBox');if(b)b.style.display='block';}\nfunction skipIdentify(){try{stopIdentifyCamera();}catch(e){}var b=document.getElementById('skipSearchBox');if(b)b.style.display='block';var i=document.getElementById('skipSearchInput');if(i)i.focus();}\nfunction idRescan(){identState.item=null;startIdentifyCamera();showScreen('identifyScreen');}\nfunction idSkip(){identState.item=null;identState.quantity=1;identState.testNotes='';stopIdentifyCamera();claimSkuAndContinue();}\n\nfunction qtyAdjust(n){var el=document.getElementById('qtyNum');var v=parseInt(el.textContent,10)||1;v+=n;if(v<1)v=1;el.textContent=v;identState.quantity=v;updateQtyExplain(v);}\nfunction updateQtyExplain(v){var ex=document.getElementById('qtyExplain');if(!ex)return;ex.textContent='Quantity '+v+' is the eBay Quantity: each unit can be bought separately. It is not a lot. A lot (lot of '+v+', a '+v+'-pack, or a set of '+v+') stays Quantity 1 and the count goes in the title as Lot of '+v+'.';}\nfunction qtyConfirm(){identState.quantity=parseInt(document.getElementById('qtyNum').textContent,10)||1;afterQuantity();}\n\nfunction afterQuantity(){\n  var d=identState.item||{};\n  var est=d.estimated_high||d.estimated_low||0;\n  if(est>0&&est<VALUE_THRESHOLD){\n    document.getElementById('valueWarn').textContent='Below minimum — estimated $'+est;\n    showScreen('valueScreen');\n  } else { showTesting(); }\n}\nfunction valueListAnyway(){showTesting();}\nfunction valueAction(kind){\n  var d=identState.item||{};\n  fetch('/api/log-action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:kind,item:d})}).catch(function(){});\n  alert(kind==='recycle'?'Logged as recycled.':'Held for review.');\n  goHome();\n}\n\nfunction showTesting(){\n  var d=identState.item||{};\n  document.getElementById('testItemName').textContent=d.item_name||'Item';\n  var ins=(d.testing_instructions&&d.testing_instructions.length)?d.testing_instructions.slice(0,3):['Visual inspect only — note any damage or missing parts'];\n  if(d.sealed){ins=['Unused — do not open. List as new in original packaging.'];}\n  else if(d.cannot_test){ins=['Visual inspect only — note any damage or missing parts'];}\n  document.getElementById('testList').innerHTML=ins.map(function(t){return '<div class=\"test-bullet\"><span class=\"dot\">&#9656;</span><span>'+t+'</span></div>';}).join('');\n  var pb=document.getElementById('partsBanner');\n  if(d.parts_repair_demand){\n    var wp=d.working_price||d.estimated_high||0; var pp=d.parts_repair_price||0;\n    pb.innerHTML='This item also sells AS-IS for parts/repair.<br>Working price: ~$'+wp+' | Parts/repair price: ~$'+pp+'<br>Worth 5 minutes to test for the price difference.';\n    pb.style.display='block';\n  } else { pb.style.display='none'; }\n  identState.testPhotos=identState.testPhotos||[]; renderTestThumbs();\n  document.getElementById('testCamWrap').style.display='none';\n  showScreen('testingScreen');\n}\nfunction goToTestNotes(){stopTestCam();buildTestChips();document.getElementById('testNotesInput').value='';showScreen('testNotesScreen');}\nfunction skipTestNotes(){stopTestCam();identState.testNotes='';claimSkuAndContinue();}\nfunction buildTestChips(){\n  var d=identState.item||{};\n  var chips=['Powers on','Does not power on','Complete','Missing part','Cosmetic damage','Tested working','Untested'];\n  if(d.sealed)chips=['Sealed / untested','Complete','Cosmetic damage'];\n  document.getElementById('testChips').innerHTML=chips.map(function(c){return '<div class=\"chip\" onclick=\"toggleChip(this)\">'+c+'</div>';}).join('');\n}\nfunction toggleChip(el){el.classList.toggle('selected');}\nfunction testNotesContinue(){\n  var typed=document.getElementById('testNotesInput').value.trim();\n  var tags=[];document.querySelectorAll('#testChips .chip.selected').forEach(function(c){tags.push(c.textContent);});\n  identState.testNotes=[tags.join(', '),typed].filter(function(s){return s;}).join(' — ');\n  claimSkuAndContinue();\n}\n\n// Tap-to-focus (FIX 7) — works on identify + photo cameras\nfunction attachTapToFocus(video,ring,getStream){\n  if(!video||video._tapBound)return;video._tapBound=true;\n  video.addEventListener('touchstart',function(ev){\n    var rect=video.getBoundingClientRect();\n    var t=(ev.touches&&ev.touches[0])?ev.touches[0]:ev;\n    var x=t.clientX-rect.left,y=t.clientY-rect.top;\n    if(ring){ring.style.left=x+'px';ring.style.top=y+'px';ring.classList.remove('show');void ring.offsetWidth;ring.classList.add('show');setTimeout(function(){ring.classList.remove('show');},500);}\n    // Manual focus override removed — it degraded camera quality on Pixel phones.\n    // Show the focus-ring indicator only and let the camera auto-focus naturally.\n  },{passive:true});\n}\n\nfunction goToGradeFromClaim(){showScreen('gradeScreen');}\n\n// v4: camera format (FIX 1)\n// hiRes is requested ONLY by the listing photo camera (startPhotoCamera).\n// The identify and test cams stay at the original 1600 ideal: they feed\n// detection/OCR, where a larger frame is pure processing overhead.\nfunction camConstraints(hiRes){\n  var ar = camFormat==='4:3' ? 1.333 : 1;\n  // For the listing camera, ask for far more than 1600: browsers clamp an\n  // 'ideal' down to the best mode the camera actually supports, so this\n  // yields the device maximum instead of a downscaled stream.\n  var px = hiRes ? 4096 : 1600;\n  var v={facingMode:{ideal:'environment'},aspectRatio:{ideal:ar},width:{ideal:px},height:{ideal:px}};\n  try{\n    var sc=(navigator.mediaDevices.getSupportedConstraints&&navigator.mediaDevices.getSupportedConstraints())||{};\n    if(sc.focusMode){ v.advanced=[{focusMode:'continuous'}]; }\n  }catch(e){}\n  return {video:v,audio:false};\n}\n// Macro is OFF by default and strictly opt-in. A previous fix removed the\n// blanket manual-focus override because it degraded quality on Pixel phones\n// (see attachTapToFocus), so default behavior stays untouched autofocus and\n// close-up constraints are only applied when the operator asks for them.\n// null = not yet probed, true/false = this camera's reported capability.\nvar macroSupported=null;\n// Which viewfinder the macro UI should address. The voice overlay and the\n// item photo screen cannot share element ids, so the active one registers\n// here instead of renderMacroBtn hardcoding a single pair of ids.\nvar CAMUI={btn:'macroToggle',container:'camContainer'};\nfunction macroCapsOf(stream){\n  if(!stream||!stream.getVideoTracks)return null;\n  var tr=stream.getVideoTracks()[0];\n  if(!tr||!tr.getCapabilities||!tr.applyConstraints)return null;\n  try{return tr.getCapabilities()||{};}catch(e){return null;}\n}\n// Single source of truth for \"can this camera do macro, and how\". Detection\n// and application share it, so the button can never claim a capability that\n// applyMacro would not actually be able to use.\nfunction macroPlanFor(caps){\n  if(!caps)return null;\n  if(caps.focusMode&&caps.focusMode.indexOf('macro')>=0)return {focusMode:'macro'};\n  if(caps.focusDistance&&typeof caps.focusDistance.min==='number')return {focusMode:'manual',focusDistance:caps.focusDistance.min};\n  return null;\n}\nfunction applyMacro(stream){\n  var caps=macroCapsOf(stream);\n  if(caps!==null){ macroSupported=!!macroPlanFor(caps); }\n  renderMacroBtn();\n  if(!caps)return;\n  var tr=stream.getVideoTracks()[0];\n  var adv=[];\n  if(camMacro){\n    var plan=macroPlanFor(caps);\n    if(plan){adv.push(plan);}\n  } else {\n    if(caps.focusMode&&caps.focusMode.indexOf('continuous')>=0){adv.push({focusMode:'continuous'});}\n  }\n  if(!adv.length){return;}\n  try{var p=tr.applyConstraints({advanced:adv});if(p&&p.catch)p.catch(function(){});}catch(e){}\n}\n// WYSIWYG framing. captureFrame() centre-crops the video frame to the active\n// camFormat before scaling: Math.min(vw,vh) for 1:1, or a centred 4:3 slice\n// for 4:3. A container with that same aspect ratio plus object-fit:cover on\n// the video crops to the identical region, so the framing shown is the\n// framing saved. #camContainer had aspect-ratio:1/1 hardcoded, which was\n// wrong in 4:3 mode; the voice overlay was flex:1 (full height), which was\n// wrong in both. Both now track camFormat.\n// Note for 4:3: captureFrame rotates the saved JPEG 90 degrees in portrait,\n// so the FILE is portrait while the captured REGION is the 4:3 band shown\n// here. The pixels included are identical; only the file's orientation differs.\nfunction viewfinderAspect(){ return camFormat==='4:3' ? '4 / 3' : '1 / 1'; }\nfunction applyViewfinderAspect(){\n  var a=viewfinderAspect();\n  ['camContainer','vCamContainer'].forEach(function(id){\n    var el=document.getElementById(id);\n    if(el){ el.style.aspectRatio=a; }\n  });\n}\nfunction renderMacroBtn(){\n  var b=document.getElementById(CAMUI.btn);\n  var c=document.getElementById(CAMUI.container);\n  var off=(macroSupported===false);\n  if(b){\n    if(off){\n      b.textContent='Macro N/A';\n      b.style.background='rgba(0,0,0,0.35)';\n      b.style.color='rgba(255,255,255,0.45)';\n      b.style.opacity='0.5';\n      b.style.cursor='default';\n      b.setAttribute('aria-disabled','true');\n      b.title='This camera reports no macro or manual-focus capability';\n    } else {\n      b.textContent=camMacro?'MACRO ON':'Macro';\n      b.style.background=camMacro?'var(--accent)':'rgba(0,0,0,0.55)';\n      b.style.color=camMacro?'#000':'#fff';\n      b.style.opacity='1';\n      b.style.cursor='pointer';\n      b.removeAttribute('aria-disabled');\n      b.title='';\n    }\n  }\n  // The viewfinder only shows the macro border when macro is genuinely active,\n  // never on hardware that cannot honor it.\n  if(c){if(camMacro&&!off){c.classList.add('macro-active');}else{c.classList.remove('macro-active');}}\n}\nfunction toggleMacro(){\n  if(macroSupported===false){return;}\n  camMacro=!camMacro;\n  localStorage.setItem('xrt_cam_macro',camMacro?'1':'0');\n  renderMacroBtn();\n  applyMacro(photoStream);\n}\n// ── Voice-intake in-app camera ───────────────────────────────────────────\n// Step 1 used to hand off to the native camera app through an\n// intent:// link, which Chrome blocks in a standalone PWA and which does\n// nothing at all off-Android (it fell through to the gallery picker). This\n// opens the same in-app pipeline the item photo screen uses — hi-res stream,\n// macro, consecutive capture — and appends straight into voicePhotos.\nvar vCamStream=null;\nfunction renderVoiceCamCount(){\n  var n=document.getElementById('vCamCount');\n  if(n)n.textContent=voicePhotos.length+(voicePhotos.length===1?' photo':' photos');\n}\nfunction renderVoiceCamThumbs(){\n  var c=document.getElementById('vCamThumbs');\n  if(c){\n    c.innerHTML='';\n    voicePhotos.forEach(function(b64,idx){ c.appendChild(voicePhotoThumb(b64,idx,false)); });\n    c.scrollLeft=c.scrollWidth;\n  }\n  renderVoiceCamCount();\n}\nfunction openVoiceCamera(){\n  // Honor the persisted primary-workflow choice: in gallery mode this button\n  // goes straight to the system picker instead of opening the viewfinder.\n  if(photoMode==='gallery'){ var gi=document.getElementById('vPhotoInput'); if(gi)gi.click(); return; }\n  var ov=document.getElementById('vCamOverlay');\n  var v=document.getElementById('vCamVideo');\n  if(!ov||!v)return;\n  ov.style.display='flex';\n  CAMUI={btn:'vMacroToggle',container:'vCamContainer'};\n  renderMacroBtn();\n  applyViewfinderAspect();\n  renderVoiceCamThumbs();\n  if(vCamStream){ return; }\n  navigator.mediaDevices.getUserMedia(camConstraints(true))\n  .then(function(s){\n    vCamStream=s; v.srcObject=s; v.play();\n    attachTapToFocus(v,document.getElementById('vCamFocusRing'),function(){return vCamStream;});\n    applyMacro(vCamStream); renderMacroBtn();\n  })\n  .catch(function(e){\n    console.error('Voice camera error',e);\n    voiceToast('Camera unavailable — use Add Recent Photos');\n    closeVoiceCamera();\n  });\n}\nfunction closeVoiceCamera(){\n  var ov=document.getElementById('vCamOverlay');\n  if(ov)ov.style.display='none';\n  if(vCamStream){ try{vCamStream.getTracks().forEach(function(t){t.stop();});}catch(e){} vCamStream=null; }\n  var v=document.getElementById('vCamVideo'); if(v)v.srcObject=null;\n  CAMUI={btn:'macroToggle',container:'camContainer'};\n  renderVoiceThumbs();\n}\n// Consecutive capture: appends and re-renders without tearing down the\n// viewfinder, so the operator can keep shooting.\nfunction voiceTakePhoto(){\n  var v=document.getElementById('vCamVideo');\n  var c=document.getElementById('vCamCanvas');\n  if(!v||!v.videoWidth){ voiceToast('Camera not ready yet'); return; }\n  playShutter();\n  var b64=captureFrame(v,c);\n  if(!b64) return;\n  var problem=photoLook(c);\n  if(problem){ pendingShot={b64:b64,where:'voice'}; showPhotoQuality(problem); return; }\n  voicePhotos.push(b64); renderVoiceCamThumbs();\n}\n// Primary photo workflow: in-app camera vs the system gallery picker.\n// Persisted in localStorage; the gallery input stays available either way so\n// this only changes which one is presented first, never removing a path.\nfunction applyPhotoMode(){\n  var gallery=(photoMode==='gallery');\n  var cam=document.getElementById('camContainer');\n  var shoot=document.getElementById('shootBtn');\n  var lbl=document.getElementById('photoModeToggle');\n  if(cam)cam.style.display=gallery?'none':'';\n  if(shoot)shoot.style.display=gallery?'none':'';\n  if(lbl)lbl.textContent=gallery?'Photos: Gallery (tap to use In-App Camera)':'Photos: In-App Camera (tap to use Gallery)';\n}\nfunction togglePhotoMode(){\n  photoMode=(photoMode==='gallery')?'camera':'gallery';\n  localStorage.setItem('xrt_photo_mode',photoMode);\n  applyPhotoMode();\n  if(photoMode==='gallery'){stopPhotoCamera();}else{startPhotoCamera();}\n}\nfunction toggleCamFormat(){\n  camFormat = camFormat==='4:3' ? '1:1' : '4:3';\n  localStorage.setItem('xrt_cam_format',camFormat);\n  var lbl=document.getElementById('camFormatToggle'); if(lbl) lbl.textContent = camFormat==='4:3'?'4:3 Landscape':'1:1 Square';\n  applyViewfinderAspect();\n  if(photoStream){ stopPhotoCamera(); startPhotoCamera(); }\n}\n// Capture honoring camFormat: 4:3 crop (rotate 90 if phone portrait, using screen.orientation.angle); square 1:1 fallback at 1600.\nfunction captureFrame(video, canvas){\n  var vw=video.videoWidth, vh=video.videoHeight;\n  var angle=0; try{ angle=(screen.orientation&&typeof screen.orientation.angle==='number')?screen.orientation.angle:(window.orientation||0); }catch(e){}\n  if(camFormat==='4:3' && vw && vh){\n    var srcW, srcH;\n    if(vw/vh > 4/3){ srcH=vh; srcW=Math.round(vh*4/3); } else { srcW=vw; srcH=Math.round(vw*3/4); }\n    var sx=Math.round((vw-srcW)/2), sy=Math.round((vh-srcH)/2);\n    var portrait=vh>vw;\n    var rotate = portrait || angle===0 || angle===180;\n    if(angle===90||angle===270) rotate=false;\n    var outW=1600, outH=1200, ctx;\n    if(rotate){\n      canvas.width=outH; canvas.height=outW; ctx=canvas.getContext('2d');\n      ctx.save(); ctx.translate(canvas.width/2,canvas.height/2); ctx.rotate(Math.PI/2);\n      ctx.drawImage(video,sx,sy,srcW,srcH,-outW/2,-outH/2,outW,outH); ctx.restore();\n    } else {\n      canvas.width=outW; canvas.height=outH; canvas.getContext('2d').drawImage(video,sx,sy,srcW,srcH,0,0,outW,outH);\n    }\n    var d43=canvas.toDataURL('image/jpeg',0.92).split(',')[1];\n    if(d43 && d43.length>100) return d43;\n  }\n  var size=Math.min(vw,vh); var sx2=Math.round((vw-size)/2), sy2=Math.round((vh-size)/2); var outSize=1600;\n  canvas.width=outSize; canvas.height=outSize; canvas.getContext('2d').drawImage(video,sx2,sy2,size,size,0,0,outSize,outSize);\n  return canvas.toDataURL('image/jpeg',0.92).split(',')[1];\n}\n\n// v4: photo management (Feature 2)\nfunction renderPhotoThumbs(){\n  var c=document.getElementById('camThumbs'); if(!c)return; c.innerHTML='';\n  (identState.testPhotos||[]).forEach(function(tb64){var tw=document.createElement('div');tw.className='thumb-wrap';var tim=document.createElement('img');tim.src='data:image/jpeg;base64,'+tb64;tw.appendChild(tim);var tbg=document.createElement('div');tbg.textContent='TEST';tbg.style.cssText='position:absolute;top:2px;left:2px;background:#2e7d32;color:#fff;font-size:9px;font-weight:bold;padding:1px 4px;border-radius:3px;line-height:1.2;z-index:2;';tw.appendChild(tbg);c.appendChild(tw);});\n  photoB64s.forEach(function(b64,idx){\n    var w=document.createElement('div'); w.className='thumb-wrap'; w.setAttribute('draggable','true');\n    var im=document.createElement('img'); im.src='data:image/jpeg;base64,'+b64; w.appendChild(im);\n    var x=document.createElement('div'); x.className='thumb-del'; x.innerHTML='&times;';\n    x.addEventListener('click',function(e){e.stopPropagation();deletePhoto(idx);}); w.appendChild(x);\n    var lp=null;\n    w.addEventListener('touchstart',function(){lp=setTimeout(function(){dragFrom=idx;w.classList.add('dragging');},500);},{passive:true});\n    w.addEventListener('touchend',function(){if(lp)clearTimeout(lp);});\n    w.addEventListener('dragstart',function(){dragFrom=idx;w.classList.add('dragging');});\n    w.addEventListener('dragend',function(){w.classList.remove('dragging');});\n    w.addEventListener('dragover',function(e){e.preventDefault();w.classList.add('drop-target');});\n    w.addEventListener('dragleave',function(){w.classList.remove('drop-target');});\n    w.addEventListener('drop',function(e){e.preventDefault();w.classList.remove('drop-target');movePhoto(dragFrom,idx);dragFrom=null;});\n    w.addEventListener('click',function(){ if(dragFrom!=null && dragFrom!==idx){ movePhoto(dragFrom,idx); dragFrom=null; } });\n    c.appendChild(w);\n  });\n  var itemShots=listingShots(photoB64s.length);\n  document.getElementById('camCount').textContent=itemShots+' of 5 item photos'+(photoB64s.length?' (scale is extra)':'');\n  document.getElementById('photoDoneBtn').disabled = photoB64s.length<6;\n}\nfunction movePhoto(from,to){ if(from==null||to==null||from===to)return; var it=photoB64s.splice(from,1)[0]; photoB64s.splice(to,0,it); renderPhotoThumbs(); }\nfunction deletePhoto(idx){\n  deletedPhoto={b64:photoB64s[idx],idx:idx};\n  photoB64s.splice(idx,1); renderPhotoThumbs();\n  var bar=document.getElementById('undoBar'); if(bar)bar.classList.add('show');\n  if(deleteTimer)clearTimeout(deleteTimer);\n  deleteTimer=setTimeout(function(){ if(bar)bar.classList.remove('show'); deletedPhoto=null; },3000);\n}\nfunction undoDelete(){\n  if(deletedPhoto){ photoB64s.splice(Math.min(deletedPhoto.idx,photoB64s.length),0,deletedPhoto.b64); deletedPhoto=null; renderPhotoThumbs(); }\n  var bar=document.getElementById('undoBar'); if(bar)bar.classList.remove('show'); if(deleteTimer)clearTimeout(deleteTimer);\n}\n\n// v4: testing-phase photos (Feature 1)\nfunction toggleTestCam(){\n  var w=document.getElementById('testCamWrap');\n  if(w.style.display==='none'){ w.style.display='block'; startTestCam(); }\n  else { w.style.display='none'; stopTestCam(); }\n}\nfunction startTestCam(){\n  var v=document.getElementById('testVideo'); if(testStream)return;\n  navigator.mediaDevices.getUserMedia(camConstraints()).then(function(s){testStream=s;v.srcObject=s;v.play();attachTapToFocus(v,null,function(){return testStream;});}).catch(function(e){console.error('Test camera error',e);});\n}\nfunction stopTestCam(){ if(testStream){testStream.getTracks().forEach(function(t){t.stop();});testStream=null;} }\nfunction captureTestPhoto(){\n  var v=document.getElementById('testVideo'); var canvas=document.getElementById('testCanvas');\n  if(!v.videoWidth){alert('Camera not ready yet.');return;}\n  playShutter();\n  var b64=captureFrame(v,canvas);\n  identState.testPhotos=identState.testPhotos||[]; identState.testPhotos.push(b64);\n  renderTestThumbs();\n}\nfunction renderTestThumbs(){\n  var c=document.getElementById('testPhotoThumbs');\n  c.innerHTML=(identState.testPhotos||[]).map(function(b){return '<img src=\"data:image/jpeg;base64,'+b+'\">';}).join('');\n}\n\nfunction initItem(sku){\n  var d=identState.item||{};\n  var est=(d.estimated_high||d.estimated_low||0);\n  currentItem={sku:sku,grade:null,powerTest:null,notes:'',shelf:'',timestamp:new Date().toISOString(),\n    quantity:identState.quantity||1,identified_item:identState.item||null,test_notes:identState.testNotes||'',\n    testPhotos:(identState.testPhotos||[]),\n    estValue:est,belowThreshold:(est>0&&est<VALUE_THRESHOLD)};\n  photoB64s=[];\n  document.querySelectorAll('.grade-btn').forEach(function(b){b.classList.remove('selected');});\n  document.querySelectorAll('.pf-btn').forEach(function(b){b.classList.remove('selected');});\n  document.getElementById('notesInput').value=currentItem.test_notes||'';\n  document.getElementById('gradeContinue').disabled=true;\n  document.getElementById('pfContinue').disabled=true;\n  document.getElementById('pfConflict').style.display='none';\n  document.getElementById('gradeSkuLabel').textContent='SKU '+sku;\n  document.getElementById('powerSkuLabel').textContent='SKU '+sku;\n  document.getElementById('notesSkuLabel').textContent='SKU '+sku;\n  document.getElementById('camCount').textContent='0 photos';\n  document.getElementById('camThumbs').innerHTML='';\n  document.getElementById('photoDoneBtn').disabled=true;\n  document.getElementById('claimSku').textContent=sku;\n  showScreen('skuClaimScreen');\n}\n\nfunction selectEbayCondition(id){\n  var grades={1000:'A',1500:'A',3000:'B',7000:'D'};\n  var labels={1000:'New (1000)',1500:'Open box (1500)',3000:'Used (3000)',7000:'For parts / As-is (7000)'};\n  currentItem.condition_id=id;\n  currentItem.condition_label=labels[id]||'';\n  currentItem.grade=grades[id]||'';\n  document.querySelectorAll('#gradeGrid .grade-btn').forEach(function(b){b.classList.remove('selected');});\n  var btn=document.getElementById('ebay'+id);\n  if(btn)btn.classList.add('selected');\n  document.getElementById('gradeContinue').disabled=false;\n}\nfunction selectGrade(g){\n  var ids={A:1000,B:3000,C:3000,D:7000};\n  selectEbayCondition(ids[String(g||'').toUpperCase()]||3000);\n}\n\nfunction selectPowerTest(r){\n  currentItem.powerTest=r;\n  document.querySelectorAll('.pf-btn').forEach(function(b){b.classList.remove('selected');});\n  var pid=r==='Pass'?'pfPass':(r==='Fail'?'pfFail':'pfNA');\n  document.getElementById(pid).classList.add('selected');\n  document.getElementById('pfContinue').disabled=false;\n  var conflict=document.getElementById('pfConflict');\n  if(r==='Fail'&&currentItem.grade&&currentItem.grade!=='D'){\n    document.getElementById('conflictGrade').textContent=currentItem.condition_label||currentItem.grade;\n    conflict.style.display='block';\n  } else {conflict.style.display='none';}\n}\n\nfunction startPhotoCamera(){\n  var video=document.getElementById('photoVideo');\n  var lbl=document.getElementById('camFormatToggle'); if(lbl) lbl.textContent = camFormat==='4:3'?'4:3 Landscape':'1:1 Square';\n  applyPhotoMode(); renderMacroBtn(); applyViewfinderAspect();\n  if(photoMode==='gallery')return;\n  if(photoStream)return;\n  navigator.mediaDevices.getUserMedia(camConstraints(true))\n  .then(function(stream){photoStream=stream;video.srcObject=stream;video.play();attachTapToFocus(video,document.getElementById('photoFocusRing'),function(){return photoStream;});applyMacro(photoStream);renderMacroBtn();})\n  .catch(function(e){console.error('Camera error',e);});\n}\n\nfunction playShutter(){\n  try{\n    var ctx=new(window.AudioContext||window.webkitAudioContext)();\n    var buf=ctx.createBuffer(1,Math.floor(ctx.sampleRate*0.06),ctx.sampleRate);\n    var data=buf.getChannelData(0);\n    for(var i=0;i<data.length;i++){data[i]=(Math.random()*2-1)*Math.pow(1-i/data.length,2)*0.15;}\n    var src=ctx.createBufferSource();src.buffer=buf;\n    var gain=ctx.createGain();gain.gain.value=0.15;\n    src.connect(gain);gain.connect(ctx.destination);src.start();\n    setTimeout(function(){ctx.close();},300);\n  }catch(e){}\n}\n\nfunction stopPhotoCamera(){if(photoStream){photoStream.getTracks().forEach(function(t){t.stop();});photoStream=null;}}\n\nfunction startShelfCamera(){\n  var video=document.getElementById('shelfVideo');\n  if(shelfStream)return;\n  navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1080},height:{ideal:720}},audio:false})\n  .then(function(stream){shelfStream=stream;video.srcObject=stream;video.play();})\n  .catch(function(e){console.error('Shelf camera error',e);});\n}\n\nfunction stopShelfCamera(){if(shelfStream){shelfStream.getTracks().forEach(function(t){t.stop();});shelfStream=null;}}\nfunction stopAllCameras(){stopPhotoCamera();stopShelfCamera();stopIdentifyCamera();stopTestCam();}\n\nfunction acquireWakeLock(){if('wakeLock' in navigator){navigator.wakeLock.request('screen').then(function(wl){wakeLock=wl;}).catch(function(){});}}\nfunction releaseWakeLock(){if(wakeLock){wakeLock.release().catch(function(){});wakeLock=null;}}\n\nfunction playShutter(){\n  try{\n    var ctx=new(window.AudioContext||window.webkitAudioContext)();\n    var buf=ctx.createBuffer(1,Math.floor(ctx.sampleRate*0.06),ctx.sampleRate);\n    var data=buf.getChannelData(0);\n    for(var i=0;i<data.length;i++){data[i]=(Math.random()*2-1)*Math.pow(1-i/data.length,2)*0.15;}\n    var src=ctx.createBufferSource();src.buffer=buf;\n    var gain=ctx.createGain();gain.gain.value=0.15;\n    src.connect(gain);gain.connect(ctx.destination);src.start();\n    setTimeout(function(){ctx.close();},300);\n  }catch(e){}\n}\n\nfunction addGalleryPhotos(input){var files=input.files;if(!files||!files.length)return;var arr=[];for(var i=0;i<files.length;i++)arr.push(files[i]);arr.forEach(function(file){var fr=new FileReader();fr.onload=function(){var v=String(fr.result||'');var c=v.indexOf(',');var b64=c>=0?v.slice(c+1):v;photoB64s.push(b64);renderPhotoThumbs();};fr.readAsDataURL(file);});input.value='';}\nfunction takePhoto(){\n  var video=document.getElementById('photoVideo');\n  var canvas=document.getElementById('photoCanvas');\n  if(!video.videoWidth){alert('Camera not ready yet.');return;}\n  playShutter();\n  var b64=captureFrame(video,canvas);\n  var problem=photoLook(canvas);\n  if(problem){ pendingShot={b64:b64,where:'processor'}; showPhotoQuality(problem); return; }\n  photoB64s.push(b64);\n  renderPhotoThumbs();\n}\n\nfunction scanShelf(){\n  var video=document.getElementById('shelfVideo');\n  var canvas=document.getElementById('shelfCanvas');\n  if(!video.videoWidth){alert('Camera not ready.');return;}\n  canvas.width=video.videoWidth;canvas.height=video.videoHeight;\n  canvas.getContext('2d').drawImage(video,0,0);\n  var b64=canvas.toDataURL('image/jpeg',0.85).split(',')[1];\n  fetch('/api/read-shelf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:b64})})\n  .then(function(r){return r.json();})\n  .then(function(d){\n    if(d.code){\n      document.getElementById('shelfCode').textContent=d.code;\n      document.getElementById('shelfResultBox').style.display='block';\n      document.getElementById('shelfInput').value=d.code;\n      currentItem.shelf=d.code;\n      document.getElementById('shelfContinue').disabled=false;\n    } else {alert('Could not read sticker. Type code manually below.');}\n  })\n  .catch(function(){alert('Could not read sticker. Type code manually below.');});\n}\n\nfunction onShelfInput(val){\n  var v=val.trim().toUpperCase().replace(/[^A-Z0-9]/g,'');\n  currentItem.shelf=v;\n  document.getElementById('shelfContinue').disabled=!(v.length>=2&&v.length<=4);\n}\n\nfunction photoChecklistPayload(){var c={};document.querySelectorAll(\".pcheck\").forEach(function(el){c[el.value]=!!el.checked;});c.override_reason=(document.getElementById(\"checkOverride\")||{}).value||\"\";return c;}\nfunction listingShots(n){ n=parseInt(n,10)||0; return n>0?n-1:0; }\nfunction needMorePhotos(){ if(photoB64s.length<6){ alert('Take 5 photos of the item. The scale shot is extra and does not count. This has '+listingShots(photoB64s.length)+'.'); return; } goToGrade(); }\nfunction intakeMessage(state){\n  state=state||{};\n  var shots=listingShots(state.photos);\n  if(shots<5) return 'Take 5 photos of the item. The scale shot is extra and does not count. This has '+shots+'.';\n  var lbs=parseFloat(state.lbs)||0, oz=parseFloat(state.oz)||0;\n  if(!(lbs>0)&&!(oz>0)) return 'Enter the weight from the scale or the sealed package before submitting.';\n  if(state.boxConfirmed) return '';\n  var boxL=parseFloat(state.boxL)||0, boxW=parseFloat(state.boxW)||0, boxH=parseFloat(state.boxH)||0;\n  var hasBox=boxL>0&&boxW>0&&boxH>0;\n  var hasItem=parseFloat(state.l)>0&&parseFloat(state.w)>0&&parseFloat(state.h)>0;\n  var total=(lbs*16)+oz;\n  var boxVol=hasBox?boxL*boxW*boxH:0;\n  if(!hasItem && total>0 && total<=96 && !(hasBox && boxVol<15*12*10)) return 'No size was entered, so this light item would ship in a 15x12x10 box. Measure it, or enter the box you are using.';\n  if(!hasItem && total>96 && total<=240 && !(hasBox && boxVol<22*13*15)) return 'No size was entered, so this item would ship in a 22x13x15 box. Measure it if it is smaller than that.';\n  return '';\n}\nfunction photoLook(canvas){\n  try{\n    if(!canvas||!canvas.width) return '';\n    var w=64, h=Math.max(1, Math.round(canvas.height*64/canvas.width));\n    var c=document.createElement('canvas'); c.width=w; c.height=h;\n    var ctx=c.getContext('2d'); ctx.drawImage(canvas,0,0,w,h);\n    var data=ctx.getImageData(0,0,w,h).data;\n    var n=w*h, sum=0, sum2=0, gray=[];\n    var i; for(i=0;i<n;i++){ var g=data[i*4]*0.299+data[i*4+1]*0.587+data[i*4+2]*0.114; gray[i]=g; sum+=g; sum2+=g*g; }\n    var mean=sum/n; var variance=sum2/n-mean*mean; var lap=0, lapN=0, y, x;\n    for(y=1;y<h-1;y++){ for(x=1;x<w-1;x++){ var idx=y*w+x; var v=gray[idx]*4-gray[idx-1]-gray[idx+1]-gray[idx-w]-gray[idx+w]; lap+=v*v; lapN++; } }\n    var lapVar=lapN?lap/lapN:0;\n    if(mean<28) return 'dark';\n    if(variance<64) return 'unclear';\n    if(lapVar<12) return 'blurry';\n    return '';\n  }catch(e){ return ''; }\n}\nvar pendingShot=null;\nfunction showPhotoQuality(problem){\n  var box=document.getElementById('photoQuality'); var text=document.getElementById('photoQualityText');\n  if(!box||!text) return;\n  var words={dark:'This photo is too dark.', blurry:'This photo is blurry.', unclear:'This photo is unclear.'};\n  text.textContent=(words[problem]||'This photo is hard to see.')+' Retake it now, while the item is in front of you.';\n  box.style.display='block';\n}\nfunction photoQualityRetake(){ pendingShot=null; var box=document.getElementById('photoQuality'); if(box) box.style.display='none'; }\nfunction photoQualityKeep(){\n  if(pendingShot&&pendingShot.b64){\n    if(pendingShot.where==='voice'){ voicePhotos.push(pendingShot.b64); renderVoiceThumbs(); if(typeof renderVoiceCamThumbs==='function') renderVoiceCamThumbs(); }\n    else { photoB64s.push(pendingShot.b64); renderPhotoThumbs(); }\n  }\n  pendingShot=null; var box=document.getElementById('photoQuality'); if(box) box.style.display='none';\n}\nfunction reviewState(){\n  function val(id){ var e=document.getElementById(id); return e?e.value:''; }\n  return { photos:photoB64s.length, lbs:val('revLb'), oz:val('revOz'), l:val('revL'), w:val('revW'), h:val('revH'), boxL:val('revBoxL'), boxW:val('revBoxW'), boxH:val('revBoxH'), boxConfirmed:!!(document.getElementById('revBoxOk')&&document.getElementById('revBoxOk').checked) };\n}\nfunction refreshIntake(){\n  var why=intakeMessage(reviewState());\n  var msg=document.getElementById('intakeWarn');\n  var wrap=document.getElementById('revBoxOkWrap');\n  if(msg){ msg.style.display=why?'block':'none'; msg.textContent=why; }\n  if(wrap) wrap.style.display=(why&&why.indexOf('box')>=0)?'block':'none';\n  return why;\n}\nfunction voiceIntakeState(){\n  function val(id){ var e=document.getElementById(id); return e?e.value:''; }\n  var spoken=val('vTranscript');\n  var lbM=spoken.match(/(\\d+(?:\\.\\d+)?)\\s*(?:lbs?|pounds?)/i);\n  var ozM=spoken.match(/(\\d+(?:\\.\\d+)?)\\s*(?:oz|ounces?)/i);\n  var hasSpokenSize=/\\d+(?:\\.\\d+)?\\s*(?:x|by)\\s*\\d+(?:\\.\\d+)?\\s*(?:x|by)\\s*\\d+/i.test(spoken);\n  return { photos:voicePhotos.length, lbs:val('vPkgLb')||(lbM?lbM[1]:0), oz:val('vPkgOz')||(ozM?ozM[1]:0), l:hasSpokenSize?1:0, w:hasSpokenSize?1:0, h:hasSpokenSize?1:0, boxL:val('vPkgL'), boxW:val('vPkgW'), boxH:val('vPkgH'), boxConfirmed:!!(document.getElementById('vBoxOk')&&document.getElementById('vBoxOk').checked) };\n}\nfunction voiceIntakeMessage(){\n  var why=intakeMessage(voiceIntakeState());\n  var msg=document.getElementById('vIntakeMsg');\n  if(msg){ msg.style.display='none'; msg.textContent=why||''; }\n  return why;\n}\nfunction submitItem(){\n  var photo_checklist=photoChecklistPayload();\n  var need=[\"front\",\"back\",\"label\",\"ports\",\"accessories\",\"damage\"];\n  if(currentItem.powerTest!==\"N/A\"&&currentItem.powerTest!==\"NA\")need.push(\"powered\");\n  var missing=need.filter(function(k){return !photo_checklist[k];});\n  if(missing.length && String(photo_checklist.override_reason||\"\").trim().length<3){alert(\"Check every photo box, or type a short reason to override.\");return;}\n  var intakeWhy=refreshIntake(); if(intakeWhy){ alert(intakeWhy); return; }\n  var rev=reviewState();\n  var payload={sku:currentItem.sku,grade:currentItem.grade,condition_id:currentItem.condition_id,powerTest:currentItem.powerTest,notes:currentItem.notes,shelf:currentItem.shelf,timestamp:currentItem.timestamp,quantity:currentItem.quantity||1,identified_item:currentItem.identified_item||null,test_notes:currentItem.test_notes||\"\",testPhotos:currentItem.testPhotos||[],camFormat:camFormat,photos:photoB64s,photo_checklist:photo_checklist,weight_lbs:rev.lbs,weight_oz:rev.oz,item_length:rev.l,item_width:rev.w,item_height:rev.h,box_length:rev.boxL,box_width:rev.boxW,box_height:rev.boxH,box_confirmed:rev.boxConfirmed};\n  if(isOnline){uploadItem(payload);}\n  else{queueItem(payload);showSuccess(true);}\n}\n\nfunction uploadItem(payload){\n  acquireWakeLock();\n  fetch('/api/submit-item',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})\n  .then(function(r){if(!r.ok)throw new Error('Server error');return r.json();})\n  .then(function(){advanceSku();showSuccess(false);releaseWakeLock();})\n  .catch(function(){queueItem(payload);showSuccess(true);releaseWakeLock();});\n}\n\nfunction queueItem(payload){\n  var q=getQueue();q.push(payload);saveQueue(q);updateQueueBadge();\n}\n\nfunction flushQueue(){\n  if(!isOnline)return;\n  var q=getQueue();if(q.length===0)return;\n  var item=q[0];\n  fetch('/api/submit-item',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)})\n  .then(function(r){if(!r.ok)throw new Error();q.shift();saveQueue(q);updateQueueBadge();if(q.length>0)setTimeout(flushQueue,2000);})\n  .catch(function(){});\n}\n\nfunction advanceSku(){\n  // Refresh SKU display from server\n  fetch('/api/next-sku')\n  .then(function(r){return r.json();})\n  .then(function(d){\n    nextSku=d.sku||nextSku;\n    document.getElementById('homeSku').textContent=nextSku;\n  })\n  .catch(function(){\n    nextSku++;\n    document.getElementById('homeSku').textContent=nextSku;\n  });\n}\n\nfunction showSuccess(queued){\n  document.getElementById('successSku').textContent=currentItem.sku;\n  document.getElementById('successMsg').textContent=queued?'Saved locally. Will upload when WiFi reconnects.':'Photos uploaded. Listing generating in background.';\n  showScreen('successScreen');\n}\n\nfunction nextItem(){advanceSku();document.getElementById('homeSku').textContent=nextSku;startItem();}\n</script>\n</body>\n</html>";




const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
console.log('[STARTUP] Gemini key found:', GEMINI_KEY.length > 0);
console.log('[STARTUP] OpenRouter key found:', OPENROUTER_KEY.length > 0);

// The only Gemini model id in this app. Google retires gemini-2.5-flash on
// 2026-12-01 and redirects that id to gemini-3.5-flash-lite, billed at the
// same $0.30 / $2.50 per 1M tokens. OpenRouter still lists
// google/gemini-2.5-flash with expiration_date null (checked 2026-11-14) and
// does not redirect the slug; its provider is Google, so the old slug
// inherits the December redirect. Call the supported slug directly.
// OpenRouter chat completions still accept ":online" on any slug for web search.
const GEMINI_MODEL_ID = 'gemini-3.5-flash-lite';
// Flash-Lite ignores temperature, topP, and topK. thinkingLevel is the
// supported control (OpenRouter field: reasoning.effort). Do not send a
// numeric thinking budget. minimal is the model default and Google's setting
// for classification and JSON extraction, which is how scan ids stay stable
// now that temperature 0.1 has no effect. low is a little reasoning for
// sold-comp pricing, listing copy, and search checks.
const GEMINI_THINKING_EXTRACT = 'minimal';
const GEMINI_THINKING_REASON = 'low';
const GEMINI_THINKING_ALLOWED = { minimal:1, low:1, medium:1, high:1 };

function geminiOpenRouterModel(online){
  return 'google/' + GEMINI_MODEL_ID + (online ? ':online' : '');
}
function geminiGenerateContentPath(){
  return '/v1beta/models/' + GEMINI_MODEL_ID + ':generateContent?key=' + GEMINI_KEY;
}
function normalizeGeminiThinking(level, fallback){
  var v = String(level || '').toLowerCase();
  if(GEMINI_THINKING_ALLOWED[v]) return v;
  return fallback || GEMINI_THINKING_EXTRACT;
}
function buildOpenRouterGeminiPayload(payload){
  payload = payload || {};
  var body = {
    model: payload.model || geminiOpenRouterModel(false),
    max_tokens: payload.max_tokens || 1000,
    messages: payload.messages || [],
    reasoning: { effort: normalizeGeminiThinking(payload.thinking, GEMINI_THINKING_EXTRACT) }
  };
  if(payload.tools) body.tools = payload.tools;
  return body;
}
// Rejects a chat body Flash-Lite would ignore or error on: sampling params,
// a numeric thinking budget, a trailing assistant/model prefill, or a function
// result that does not carry the matching call id.
function assertFlashLiteChatBody(body){
  if(!body || typeof body !== 'object') throw new Error('Flash-Lite request missing body');
  if(String(body.model || '').indexOf(GEMINI_MODEL_ID) < 0) throw new Error('Flash-Lite request uses the wrong model');
  ['temperature','top_p','top_k','frequency_penalty','presence_penalty'].forEach(function(k){
    if(body[k] != null) throw new Error('Flash-Lite request includes unsupported ' + k);
  });
  if(body.reasoning && body.reasoning.max_tokens != null) throw new Error('Flash-Lite request uses thinking budget');
  if(!GEMINI_THINKING_ALLOWED[body.reasoning && body.reasoning.effort]) throw new Error('Flash-Lite request missing thinking level');
  var messages = Array.isArray(body.messages) ? body.messages : [];
  if(messages.length){
    var last = messages[messages.length - 1];
    if(last && (last.role === 'assistant' || last.role === 'model')) throw new Error('Flash-Lite request ends on a prefilled turn');
  }
  messages.forEach(function(m){
    if(m && m.role === 'tool' && !m.tool_call_id) throw new Error('Flash-Lite function result missing id');
    var parts = (m && Array.isArray(m.content)) ? m.content : [];
    parts.forEach(function(part){
      if(!part) return;
      var fr = part.functionResponse;
      if((part.type === 'tool_result' || fr) && !(part.tool_call_id || part.id || (fr && fr.id))){
        throw new Error('Flash-Lite function result missing id');
      }
    });
  });
  return body;
}
function assertFlashLiteGenerateBody(body){
  if(!body || typeof body !== 'object') throw new Error('Flash-Lite generate body missing');
  var cfg = body.generationConfig || {};
  ['temperature','topP','topK','top_p','top_k','frequencyPenalty','presencePenalty','frequency_penalty','presence_penalty'].forEach(function(k){
    if(cfg[k] != null) throw new Error('Flash-Lite generate body includes unsupported ' + k);
  });
  var tc = cfg.thinkingConfig || {};
  if(tc.thinkingBudget != null || tc.thinking_budget != null) throw new Error('Flash-Lite generate body uses thinking budget');
  var level = String(tc.thinkingLevel || tc.thinking_level || '').toUpperCase();
  if(['MINIMAL','LOW','MEDIUM','HIGH'].indexOf(level) < 0) throw new Error('Flash-Lite generate body missing thinkingLevel');
  var contents = Array.isArray(body.contents) ? body.contents : [];
  if(contents.length && contents[contents.length - 1] && contents[contents.length - 1].role === 'model'){
    throw new Error('Flash-Lite generate body ends on a model turn');
  }
  contents.forEach(function(turn){
    ((turn && turn.parts) || []).forEach(function(part){
      if(part && part.functionResponse && !part.functionResponse.id) throw new Error('Flash-Lite function response missing id');
    });
  });
  return body;
}
// Floor scan, step 1. temperature 0.1 used to pin this one-line id. Flash-Lite
// ignores temperature, so the supported stand-in is thinkingLevel MINIMAL plus
// the existing one-line instruction (repeated as a system instruction).
function buildScanIdentifyBody(image){
  return {
    systemInstruction: { parts: [{ text: 'Reply with one line only: brand, model number, and item type. No markdown and no second sentence.' }] },
    contents: [{
      parts: [
        { inline_data: { mime_type: 'image/jpeg', data: image } },
        { text: 'You are an electronics identification expert. Examine this image carefully. Identify the exact brand, model number, and item type. CRITICAL: Always include the item type category even if only a label is visible - use context clues like label format, visible housing, or your knowledge of the brand/model to determine device type. Never return just a model number alone. Reply with ONLY one line: brand model-number item-type-category. Examples: Cisco WS-C2960-24TT-L Network Switch | Apple A1466 MacBook Air Laptop | Tandy TRS-80 Model III Personal Computer | HP LaserJet 4250 Laser Printer' }
      ]
    }],
    // OpenRouter counts thinking tokens against max_tokens. 512 leaves room
    // for minimal thinking; the route still slices the visible line to 150 chars.
    generationConfig: { maxOutputTokens: 512, thinkingConfig: { thinkingLevel: 'MINIMAL' } }
  };
}
// Floor scan, step 2. LOW thinking is the small amount of reasoning sold-comp
// judgment needs. The output contract stays "JSON only", and the route still
// enforces KEEP / RECYCLE from the numeric price.
function buildScanPriceBody(itemName, thresh, lotThresh){
  return {
    systemInstruction: { parts: [{ text: 'Return only the JSON object the user described. No markdown fences. Sold and completed prices only.' }] },
    contents: [{
      parts: [{ text: [
        'You are an eBay resale pricing expert for an e-waste resale business.',
        'Search for eBay completed/sold listings for: ' + itemName,
        '',
        'SEARCH STRATEGY:',
        '1. Search eBay completed sold listings for the single unit price.',
        '2. If single unit price is below $'+thresh+': search specifically for completed LOT listings (search "lot of [item] sold eBay").',
        '3. Only assign LOT if you find real evidence of 3+ lot sales in last 90 days.',
        '',
        'VERDICT RULES:',
        '- KEEP: single unit avg sold price >= $'+thresh,
        '- LOT: ALL must be true from actual search results:',
        '    * Single unit price between $'+lotThresh+' and $'+(thresh-1),
        '    * 3 or more completed lot sales in last 90 days on eBay',
        '    * Lot total sale price at least $30',
        '    * Per-unit value within lots at least $10 per item',
        '    * Pricing consistent - not one outlier',
        '    * Common genuine lot items: office phones, VoIP phones, network switches, keyboards, RAM, power supplies',
        '- RECYCLE: single unit avg sold < $'+lotThresh+', OR no meaningful eBay market, OR fewer than 3 lot sales found, OR lot per-unit under $10',
        '- When price uncertain return KEEP',
        '- Vintage electronics (Apple, Tandy, Commodore, Atari, IBM, HP vintage) almost always have eBay markets - search carefully before RECYCLE',
        '- Medical or regulated equipment: always RECYCLE',
        '',
        'CRITICAL: Only assign LOT when search results prove it. Never assume lot demand.',
        'CRITICAL: Return eBay SOLD/COMPLETED prices only - not current listings or retail prices.',
        'CRITICAL: These are USED / pre-owned resale items. Base the price on USED, pre-owned, open-box, and refurbished condition sold comps. Do NOT use new/sealed sold prices as the baseline — new prices run higher and would overprice a used item.',
        '',
        'Return ONLY this JSON, no markdown:',
        '{"verdict":"KEEP","item_name":"name","avg_sold_price":45,"reason":"One plain English sentence for a warehouse employee. If LOT cite evidence: how many lot sales found and typical lot price."}'
      ].join('\n') }]
    }],
    tools: [{ google_search: {} }],
    generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'LOW' } }
  };
}


// ── eBay configuration (v4) ──
const EBAY_APP_ID = process.env.EBAY_APP_ID || '';
const EBAY_DEV_ID = process.env.EBAY_DEV_ID || '';
const EBAY_CERT_ID = process.env.EBAY_CERT_ID || '';
const EBAY_USER_TOKEN = process.env.EBAY_USER_TOKEN || '';
const EBAY_ENVIRONMENT = process.env.EBAY_ENVIRONMENT || 'production';
const EBAY_BASE = EBAY_ENVIRONMENT === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com';
const EBAY_AUTH_BASE = EBAY_ENVIRONMENT === 'sandbox' ? 'https://auth.sandbox.ebay.com' : 'https://auth.ebay.com';
// OAuth redirect_uri must be the RuName (EBAY_RUNAME). The eBay developer portal
// field "Auth accepted URL" for that RuName is the browser landing page, and it
// must be exactly PUBLIC_BASE_URL + /ebay-auth-callback, for this app:
//   https://xrt-scanner.onrender.com/ebay-auth-callback
// eBay appends ?code= and &state= itself. Do not put the RuName in that field.
// If the portal already uses that URL, leave it. No portal change is required
// for this fix. EBAY_REDIRECT_URI is only the fallback when EBAY_RUNAME is unset.
const EBAY_REDIRECT_URI = process.env.EBAY_REDIRECT_URI || 'https://xrt-scanner.onrender.com/ebay-auth-callback';
const EBAY_PUBLIC_BASE = process.env.PUBLIC_BASE_URL || 'https://xrt-scanner.onrender.com';
const EBAY_TOKENS_FILE = path.join(DATA_DIR, 'ebay-tokens.json');
const EBAY_POLICIES_FILE = path.join(DATA_DIR, 'ebay-policies.json');
const EBAY_SCOPES = access.ebayScopes(process.env, [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.inventory.readonly',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.account.readonly',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  'https://api.ebay.com/oauth/api_scope/sell.marketing',
  'https://api.ebay.com/oauth/api_scope/sell.analytics.readonly',
  'https://api.ebay.com/oauth/api_scope/sell.finances'
]);
// Public base URL eBay uses to fetch our hosted photos for UploadSiteHostedPictures
const EBAY_PHOTO_BASE = process.env.PUBLIC_BASE_URL || 'https://xrt-scanner.onrender.com';
console.log('[STARTUP] eBay App ID found:', EBAY_APP_ID.length > 0, '| env:', EBAY_ENVIRONMENT);
console.log('[STARTUP] EBAY_APP_ID raw value:', JSON.stringify(EBAY_APP_ID));

// ── SHIPPING & DIMENSIONS CALCULATOR (Feature 3) ──
// Inside dimensions, inches. This is the only box list. A weight-only estimate
// uses the same sizes, so it cannot name a box that is not stocked.
// Each comment is the store that sells that size on short notice.
var STOCK_BOXES = [
  { l: 12, w: 8, h: 8 },       // Grainger #11R208
  { l: 12, w: 10, h: 8 },      // Grainger #11R327
  { l: 15, w: 12, h: 10 },     // Walmart; also Lowe's and Home Depot extra-small
  { l: 16, w: 12, h: 12 },     // Grainger; also Lowe's small
  { l: 17, w: 11, h: 12 },     // Walmart small moving
  { l: 16, w: 16, h: 16 },     // Grainger #11A747
  { l: 18, w: 18, h: 16 },     // Lowe's medium
  { l: 20, w: 16, h: 15 },     // Home Depot medium
  { l: 22, w: 13, h: 15 },     // Walmart medium moving
  { l: 26, w: 16, h: 15 },     // Home Depot large
  { l: 27, w: 15, h: 17 },     // Walmart large moving
  { l: 24, w: 18, h: 18 },     // Lowe's large
  { l: 24, w: 20, h: 20 },     // Home Depot extra-large
  { l: 24, w: 18, h: 24 },     // U-Haul extra-large
  { l: 22, w: 22, h: 21.5 }    // Lowe's extra-large
];
const STANDARD_GA_BOXES = STOCK_BOXES.map(function(b){ return [b.l, b.w, b.h] });
const STANDARD_FEDEX_BOXES = STANDARD_GA_BOXES;

function parseWeightOz(w){
  if(w === null || w === undefined || w === '') return null;
  if(typeof w === 'number') return w > 0 ? w : null; // already oz
  var s = String(w).toLowerCase().trim();
  var num = parseFloat(s);
  if(isNaN(num)) return null;
  if(s.indexOf('oz') >= 0 && s.indexOf('lb') < 0) return num;
  if(s.indexOf('lb') >= 0 || s.indexOf('pound') >= 0) return num * 16;
  if(s.indexOf('kg') >= 0) return num * 35.274;
  if(s.indexOf('g') >= 0 && s.indexOf('kg') < 0) return num * 0.035274;
  return num; // bare number assumed oz
}
function _sorted3(a){ return a.slice().sort(function(x,y){return x-y;}); }
function _fitsBox(paddedDims, box){
  var p = _sorted3(paddedDims), b = _sorted3(box);
  return p[0] <= b[0] && p[1] <= b[1] && p[2] <= b[2];
}
function _pickBox(dims, padIn, boxes){
  if(!dims || !dims.l || !dims.w || !dims.h) return null;
  var padded = [dims.l + padIn, dims.w + padIn, dims.h + padIn];
  var fitting = boxes.filter(function(b){ return _fitsBox(padded, b); });
  if(fitting.length === 0) return null;
  fitting.sort(function(a,b){ return (a[0]*a[1]*a[2]) - (b[0]*b[1]*b[2]); });
  return fitting[0];
}
function _boxStr(b){ return b[0] + 'x' + b[1] + 'x' + b[2]; }

// Returns: {shipping_policy, shipping_profile_id, listed_weight, listed_weight_unit, box_dimensions, polymailer, review?}
function calcShipping(itemWeightOz, dims, opts){
  opts = opts || {};
  if(opts.freight){
    return {shipping_policy:'Freight/Local', shipping_profile_id:'', listed_weight:null, listed_weight_unit:'lbs', box_dimensions:'', polymailer:false, review:true};
  }
  var w = (typeof itemWeightOz === 'number' && itemWeightOz > 0) ? itemWeightOz : null;
  if(w === null){
    // Unknown weight — default GA, flag for manual confirmation
    var gaBox = _pickBox(dims, 2, STANDARD_GA_BOXES);
    return {shipping_policy:'GA 6lbs or less', shipping_profile_id:'272423749015', listed_weight:null, listed_weight_unit:'oz',
      box_dimensions: gaBox ? _boxStr(gaBox) : (dims ? _boxStr([dims.l+2,dims.w+2,dims.h+2]) : ''), polymailer:false, review:true};
  }
  var special = opts.specialHandling || w > 480;
  // POLICY 3 — Heavy Calculated: > 15lb (240oz) OR special OR > 30lb.
  // Packaging allowance is 3 lb (was 2 lb), then round up to the next whole pound.
  if(w > 240 || special){
    var listedLb = Math.ceil((w + 48) / 16);
    return {shipping_policy:'Heavy Calculated', shipping_profile_id:'272360974015', listed_weight:listedLb, listed_weight_unit:'lbs',
      box_dimensions: dims ? _boxStr([dims.l+3, dims.w+3, dims.h+3]) : '', polymailer:false};
  }
  // POLICY 2 — FedEx 6lbs or more: 96oz < w <= 240oz.
  // Packaging allowance is 2 lb 4 oz (was 1 lb 4 oz). The band is the item weight, so 6 lb and under never lands here.
  if(w > 96){
    var box2 = _pickBox(dims, 2, STANDARD_FEDEX_BOXES);
    return {shipping_policy:'FedEx 6lbs or more', shipping_profile_id:'272434338015', listed_weight: w + 36, listed_weight_unit:'oz',
      box_dimensions: box2 ? _boxStr(box2) : (dims ? _boxStr([dims.l+2,dims.w+2,dims.h+2]) : ''), polymailer:false};
  }
  // POLICY 1 — GA 6lbs or less: w <= 96oz
  var fitsPoly = (w <= 10) && dims && dims.l && (function(){ var s = _sorted3([dims.l,dims.w,dims.h]); return s[2] <= 13 && s[1] <= 10 && s[0] <= 1.5; })();
  if(w <= 10 && fitsPoly){
    return {shipping_policy:'GA 6lbs or less', shipping_profile_id:'272423749015', listed_weight:15, listed_weight_unit:'oz', box_dimensions:'12x8x4', polymailer:true};
  }
  var box1 = _pickBox(dims, 2, STANDARD_GA_BOXES);
  return {shipping_policy:'GA 6lbs or less', shipping_profile_id:'272423749015', listed_weight: w + 8, listed_weight_unit:'oz',
    box_dimensions: box1 ? _boxStr(box1) : (dims ? _boxStr([dims.l+2,dims.w+2,dims.h+2]) : '12x8x8'), polymailer:false};
}

// Single source of truth for the weight -> eBay fulfillment (shipping) business policy
// mapping. Thresholds mirror calculateShippingTier's tier boundaries exactly:
//   <=  96oz  (6lb)  -> GA 6lbs or less    (272423749015)
//   <= 240oz (15lb)  -> FedEx 6lbs or more (272434338015)
//   >  240oz         -> Heavy Calculated   (272360974015)
// Both the automatic tier path and the manual package override call this, so an
// operator-entered package weight lands on the same policy an identical scale
// reading would have selected. Change a boundary here and both paths follow.
function shippingPolicyIdForOz(totalOz){
  totalOz = parseFloat(totalOz) || 0;
  if(totalOz > 240) return 272360974015;
  if(totalOz > 96)  return 272434338015;
  return 272423749015;
}

// FIX 2B: tier-based shipping from a RAW scale reading (lbs + oz). Packing is added per tier;
// totalOz is used ONLY internally for tier comparison and is never stored or displayed.
// Returns native lbs/oz (raw + packed) plus box size and the eBay fulfillment policy id.
function calculateShippingTier(lbs, oz, sku){
  lbs = parseInt(lbs, 10) || 0; if(lbs < 0) lbs = 0;
  oz = parseFloat(oz) || 0; if(oz < 0) oz = 0;
  var totalOz = (lbs * 16) + oz; // internal tier comparison ONLY
  function packRound(combinedOz){ var cl = Math.floor(combinedOz / 16); var rem = combinedOz % 16; return rem > 0 ? { l: cl + 1, o: 0 } : { l: cl, o: 0 }; }
  var finalLbs, finalOz, boxSize, tier;
  if(totalOz <= 10){
    tier = 1; finalLbs = 0; finalOz = 15; boxSize = '12x8x8';
  } else if(totalOz <= 15){
    tier = 2; finalLbs = 1; finalOz = 15; boxSize = '12x8x8';
  } else if(totalOz <= 96){
    // Ground Advantage, 6 lb or less: +8 oz, then round up to the next whole pound. Unchanged.
    tier = 3; var r3 = packRound(totalOz + 8);  finalLbs = r3.l; finalOz = r3.o; boxSize = '15x12x10';
  } else if(totalOz <= 240){
    // FedEx, over 6 lb through 15 lb: +2 lb 4 oz (was +1 lb 4 oz), then the same round-up.
    tier = 4; var r4 = packRound(totalOz + 36); finalLbs = r4.l; finalOz = r4.o; boxSize = '22x13x15';
  } else {
    // Heavy, over 15 lb: +3 lb (was +2 lb). Leftover ounces still round up one more pound.
    tier = 5; var combinedLbs = lbs + 3; if(oz > 0){ finalLbs = combinedLbs + 1; } else { finalLbs = combinedLbs; } finalOz = 0; boxSize = '24x18x18';
  }
  var result = { rawLbs: lbs, rawOz: oz, finalLbs: finalLbs, finalOz: finalOz, boxSize: boxSize, shippingPolicyId: shippingPolicyIdForOz(totalOz), tier: tier };
  console.log('[WEIGHT] SKU ' + (sku == null ? '?' : sku) + ' raw: ' + lbs + 'lb ' + oz + 'oz | tier ' + tier + ' | packed: ' + finalLbs + 'lb ' + finalOz + 'oz | box: ' + boxSize + ' | policy: ' + result.shippingPolicyId);
  return result;
}
// What a record will ACTUALLY list under, honoring a manual package override.
// The Listings cards used to print listing.shipping_policy, a string frozen at
// record-creation time from the bare-item scale reading, so a package the
// operator weighed at 10lb still displayed "GA 6lbs or less" while
// buildAddItemXml correctly sent FedEx. Every surface that shows or needs the
// effective policy goes through here instead, so the card and the payload can
// never disagree again.
//
// The automatic branch deliberately returns the SAME fields the cards already
// rendered (listing.shipping_policy, selected_box/tier box/box_dimensions) so
// records without an override display byte-identically to before.
function formatBoxTriple(l, w, h){
  function n(x){
    var v = Math.round((parseFloat(x) || 0) * 100) / 100;
    var s = String(v);
    if(s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  return n(l) + 'x' + n(w) + 'x' + n(h);
}
// Reads LxWxH. Accepts x, X, ×, and spaces. A trailing note such as
// "(from 20x16x15)" is ignored. Anything else is an error, not a silent drop.
function parseBoxSpec(text){
  var raw = String(text == null ? '' : text).trim();
  if(!raw) return { ok: true, empty: true, length: 0, width: 0, height: 0, boxSize: '' };
  var m = raw.match(/^(\d+(?:\.\d+)?)\s*[xX×]\s*(\d+(?:\.\d+)?)\s*[xX×]\s*(\d+(?:\.\d+)?)(?:\s*\(.*\))?\s*$/);
  if(!m){
    return { ok: false, empty: false, length: 0, width: 0, height: 0, boxSize: '', error: 'Box size must look like 15x12x10. "' + raw.slice(0, 40) + '" could not be read.' };
  }
  var l = parseFloat(m[1]), w = parseFloat(m[2]), h = parseFloat(m[3]);
  if(!(l > 0 && w > 0 && h > 0)){
    return { ok: false, empty: false, length: 0, width: 0, height: 0, boxSize: '', error: 'Box size must look like 15x12x10.' };
  }
  return { ok: true, empty: false, length: l, width: w, height: h, boxSize: formatBoxTriple(l, w, h) };
}
// The one package (box + weight) the card, the audit, and AddItem all use.
// Actual-package weight and dimensions win. Otherwise the stored tier box wins
// over the intake label, because a box edit is written onto the tier.
function effectivePackage(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var tier = record.shipping_tier || meta.shipping_tier || null;
  var mp = record.manual_package || null;
  var mpLbs = mp ? (parseFloat(mp.lbs) || 0) : 0;
  var mpOz = mp ? (parseFloat(mp.oz) || 0) : 0;
  var manual = (mpLbs > 0 || mpOz > 0);
  var box = { ok: true, empty: true, length: 0, width: 0, height: 0, boxSize: '', boxManual: false };
  if(manual){
    var mpL = parseFloat(mp.length) || 0, mpW = parseFloat(mp.width) || 0, mpH = parseFloat(mp.height) || 0;
    if(mpL > 0 && mpW > 0 && mpH > 0){
      box = { ok: true, empty: false, length: mpL, width: mpW, height: mpH, boxSize: formatBoxTriple(mpL, mpW, mpH), boxManual: true };
    }
  }
  if(box.empty){
    var texts = [];
    if(tier && tier.boxSize) texts.push(String(tier.boxSize));
    if(listing.box_dimensions) texts.push(String(listing.box_dimensions));
    if(listing.selected_box) texts.push(String(listing.selected_box));
    if(meta.selected_box) texts.push(String(meta.selected_box));
    var bad = '';
    for(var bi = 0; bi < texts.length; bi++){
      var parsed = parseBoxSpec(texts[bi]);
      if(parsed.ok && !parsed.empty){ box = parsed; box.boxManual = false; break; }
      if(!parsed.ok && !bad) bad = parsed.error;
    }
    if(box.empty && bad) box = { ok: false, empty: true, length: 0, width: 0, height: 0, boxSize: '', boxManual: false, error: bad };
  }
  var lbs = null, oz = null, policyId = null, policyName = '';
  if(manual){
    var totalOz = Math.round((mpLbs * 16) + mpOz);
    lbs = Math.floor(totalOz / 16);
    oz = totalOz % 16;
    policyId = String(shippingPolicyIdForOz(totalOz));
    policyName = shippingPolicyName(policyId);
  } else if(tier && typeof tier.finalLbs === 'number'){
    lbs = tier.finalLbs;
    oz = tier.finalOz || 0;
    policyId = tier.shippingPolicyId ? String(tier.shippingPolicyId) : null;
    policyName = listing.shipping_policy || (policyId ? shippingPolicyName(policyId) : '');
  } else {
    var lwUnit = String(listing.listed_weight_unit || 'oz').toLowerCase();
    var lwVal = parseFloat(listing.listed_weight) || 0;
    var legacyOz = Math.round(lwUnit.indexOf('lb') >= 0 ? lwVal * 16 : lwVal);
    lbs = Math.floor(legacyOz / 16);
    oz = legacyOz % 16;
    if(lbs >= 1 && oz > 0){ lbs = lbs + 1; oz = 0; }
    policyName = listing.shipping_policy || '';
  }
  return {
    manual: manual,
    boxManual: !!box.boxManual,
    policyId: policyId,
    policyName: policyName,
    lbs: lbs, oz: oz,
    length: box.length || 0, width: box.width || 0, height: box.height || 0,
    boxSize: box.boxSize || '',
    boxError: box.ok ? '' : (box.error || ''),
    boxManualDims: !!box.boxManual
  };
}
function effectiveShipping(record){
  var pkg = effectivePackage(record);
  return {
    manual: pkg.manual,
    policyId: pkg.policyId,
    policyName: pkg.policyName,
    lbs: pkg.lbs, oz: pkg.oz,
    boxSize: pkg.boxSize,
    boxManual: pkg.boxManual,
    length: pkg.length, width: pkg.width, height: pkg.height,
    boxError: pkg.boxError
  };
}
function savedBoxSpec(record){
  var pkg = effectivePackage(record);
  if(pkg.length > 0 && pkg.width > 0 && pkg.height > 0 && !pkg.boxManual){
    return { ok: true, empty: false, length: pkg.length, width: pkg.width, height: pkg.height, boxSize: pkg.boxSize };
  }
  if(pkg.boxManual){
    var listing = (record && record.listing) || {};
    var meta = (record && record.meta) || {};
    var tier = (record && record.shipping_tier) || meta.shipping_tier || null;
    var texts = [];
    if(tier && tier.boxSize) texts.push(String(tier.boxSize));
    if(listing.box_dimensions) texts.push(String(listing.box_dimensions));
    if(listing.selected_box) texts.push(String(listing.selected_box));
    for(var i = 0; i < texts.length; i++){
      var parsed = parseBoxSpec(texts[i]);
      if(parsed.ok && !parsed.empty) return parsed;
    }
  }
  if(pkg.length > 0 && pkg.width > 0 && pkg.height > 0){
    return { ok: true, empty: false, length: pkg.length, width: pkg.width, height: pkg.height, boxSize: pkg.boxSize };
  }
  return { ok: true, empty: true, length: 0, width: 0, height: 0, boxSize: '' };
}
function writeStoredBox(record, spec){
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  var label = '';
  var length = null, width = null, height = null;
  if(spec && !spec.empty && spec.length > 0 && spec.width > 0 && spec.height > 0){
    length = spec.length;
    width = spec.width;
    height = spec.height;
    label = spec.boxSize || formatBoxTriple(length, width, height);
  }
  record.listing.box_dimensions = label;
  record.listing.package_dimensions = label || null;
  record.listing.package_length = length;
  record.listing.package_width = width;
  record.listing.package_height = height;
  record.listing.selected_box = label || null;
  record.meta.selected_box = label || null;
  record.meta.package_length = length;
  record.meta.package_width = width;
  record.meta.package_height = height;
  if(record.shipping_tier) record.shipping_tier.boxSize = label;
  if(record.meta.shipping_tier) record.meta.shipping_tier.boxSize = label;
  record.box_length = length;
  record.box_width = width;
  record.box_height = height;
  return label;
}
// A scale-weight edit updates the packed weight and the shipping policy.
// It does not replace a box that was already chosen.
function applyScaleWeight(record, lbs, oz, sku){
  record = record || {};
  var kept = savedBoxSpec(record);
  var tier = calculateShippingTier(lbs, oz, sku);
  if(kept.ok && !kept.empty) tier.boxSize = kept.boxSize;
  var disp = tier.rawLbs + 'lb ' + tier.rawOz + 'oz';
  record.meta = record.meta || {};
  record.listing = record.listing || {};
  record.weight = disp;
  record.weightManual = true;
  record.noWeightFlag = false;
  record.shipping_tier = tier;
  record.weight_lbs = tier.rawLbs;
  record.weight_oz = tier.rawOz;
  record.scale_warning = false;
  record.scale_lbs = tier.rawLbs;
  record.scale_oz = tier.rawOz;
  record.meta.weight = disp;
  record.meta.weightLbs = tier.rawLbs;
  record.meta.weightOzPart = tier.rawOz;
  record.meta.noWeightFlag = false;
  record.meta.scale_warning = false;
  record.meta.scale_lbs = tier.rawLbs;
  record.meta.scale_oz = tier.rawOz;
  record.meta.shipping_tier = tier;
  record.shipping_policy_id = String(tier.shippingPolicyId);
  record.listing.shipping_policy = shippingPolicyName(tier.shippingPolicyId);
  record.listing.shipping_profile_id = String(tier.shippingPolicyId);
  record.listing.shipping_policy_id = String(tier.shippingPolicyId);
  record.listing.listed_weight = tier.finalLbs;
  record.listing.listed_weight_unit = 'lbs';
  record.listing.polymailer = false;
  writeStoredBox(record, kept.ok && !kept.empty ? kept : parseBoxSpec(tier.boxSize));
  return { ok: true, tier: tier, weight: disp };
}

// Shared markup for the "Ship:" / "Box:" cells on a listing card, so the two
// card builders cannot drift apart.
function shipCellHtml(eff, skuStr){
  if(!eff.policyName) return '';
  return '<span><b>Ship:</b> <span id="ship_' + skuStr + '">' + eff.policyName
    + (eff.manual ? ' <span style="color:#2e7d32;font-weight:bold;">(actual pkg)</span>' : '')
    + '</span></span>';
}
function pkgCellHtml(eff, skuStr){
  if(!eff.manual) return '';
  return '<span id="mppkg_' + skuStr + '" style="color:#2e7d32;font-weight:bold;" '
    + 'title="Actual sealed-package weight entered by the operator. Overrides the automatic tier padding and drives the eBay shipping policy.">'
    + '&#128230; Actual Pkg: ' + eff.lbs + ' lbs ' + eff.oz + ' oz'
    + (eff.boxManual ? (' | ' + eff.boxSize) : '') + '</span>';
}

// Map a shipping policy id back to its human label (for legacy display fields)
function shippingPolicyName(id){
  id = String(id);
  if(id === '272434338015') return 'FedEx 6lbs or more';
  if(id === '272360974015') return 'Heavy Calculated';
  return 'GA 6lbs or less';
}

// ── BOX SELECTION ──
// Padding is 2 inches on EACH item dimension (1 inch per face), at every weight.
// The old rule added 2 inches per face once the item was over 6 lb. A flat rack
// unit then no longer fit lying down, and because only the catalog height could
// be folded, the long side was stood up. A 3-inch-tall unit shipped about 22
// inches tall.
//
// A saved box is grossly oversized when the folded package, compared
// longest-side to longest-side with the item+2 package, has any side more than
// BOX_OVERSIZE_SIDE_IN (6) inches longer, or a volume more than
// BOX_OVERSIZE_VOLUME_RATIO (2) times the item+2 volume. Then the package is
// the item's own size plus 2 inches on each dimension, not a stock box.
// Returns null only when no item size was given. A size that fits nothing, or
// only a grossly oversized box, still returns a package (item + 2in padding).
var POLY_MAILER_SPEC = { box_name: 'Poly Mailer', length: 13, width: 10, height: 2, added_weight_oz: 3 };
function selectBestBox(rawWeightOz, itemDims){
  var BOX_PAD_IN = 2;
  var BOX_OVERSIZE_SIDE_IN = 6;
  var BOX_OVERSIZE_VOLUME_RATIO = 2;
  rawWeightOz = parseFloat(rawWeightOz) || 0;
  if(rawWeightOz > 0 && rawWeightOz < 12){
    return { box_name: POLY_MAILER_SPEC.box_name, length: POLY_MAILER_SPEC.length, width: POLY_MAILER_SPEC.width, height: POLY_MAILER_SPEC.height, added_weight_oz: POLY_MAILER_SPEC.added_weight_oz, path: 'poly', path_label: 'saved box Poly Mailer' };
  }

  var iL = itemDims && parseFloat(itemDims.item_length);
  var iW = itemDims && parseFloat(itemDims.item_width);
  var iH = itemDims && parseFloat(itemDims.item_height);
  if(!(iL > 0) || !(iW > 0) || !(iH > 0)) return null;

  var padded = [iL + BOX_PAD_IN, iW + BOX_PAD_IN, iH + BOX_PAD_IN];
  // Every way to assign the three padded sides onto a box orientation.
  // The box itself is also turned: any stock side can be the open side that
  // gets folded down. A flat unit stays flat.
  var orders = [[0,1,2],[1,0,2],[0,2,1],[2,0,1],[1,2,0],[2,1,0]];

  function dimText(n){
    var v = Math.round((parseFloat(n) || 0) * 100) / 100;
    var s = String(v);
    if(s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  function addedOzFor(oz){
    // Packaging allowance from the ITEM weight, same bands as calculateShippingTier.
    // 6 lb or less stays +8 oz. Over 6 lb through 15 lb is +2 lb. Over 15 lb is +3 lb.
    return oz <= 96 ? 8 : (oz <= 240 ? 32 : 48);
  }
  function tooBig(pkgL, pkgW, pkgH){
    var p = [pkgL, pkgW, pkgH].sort(function(a, b){ return b - a; });
    var item = padded.slice().sort(function(a, b){ return b - a; });
    var side = (p[0] - item[0] > BOX_OVERSIZE_SIDE_IN) || (p[1] - item[1] > BOX_OVERSIZE_SIDE_IN) || (p[2] - item[2] > BOX_OVERSIZE_SIDE_IN);
    var volP = p[0] * p[1] * p[2];
    var volI = item[0] * item[1] * item[2];
    return side || (volI > 0 && volP > volI * BOX_OVERSIZE_VOLUME_RATIO);
  }
  function itemPadPick(){
    var addedOz = addedOzFor(rawWeightOz);
    return {
      box_name: dimText(padded[0]) + 'x' + dimText(padded[1]) + 'x' + dimText(padded[2]) + ' (item + 2in padding)',
      length: padded[0], width: padded[1], height: padded[2],
      added_weight_oz: addedOz, path: 'item_padding', path_label: 'item + 2in padding'
    };
  }

  var best = null;
  for(var bi = 0; bi < STOCK_BOXES.length; bi++){
    var box = STOCK_BOXES[bi];
    var sides = [box.l, box.w, box.h];
    for(var hi = 0; hi < 3; hi++){
      var heightSide = sides[hi];
      var f1 = sides[(hi + 1) % 3];
      var f2 = sides[(hi + 2) % 3];
      for(var oi = 0; oi < orders.length; oi++){
        var o = orders[oi];
        var pl = padded[o[0]], pw = padded[o[1]], ph = padded[o[2]];
        var footOk = (f1 >= pl && f2 >= pw) || (f2 >= pl && f1 >= pw);
        if(heightSide < ph || !footOk) continue;
        var cutH = Math.ceil(ph);
        var wasCut = heightSide > cutH;
        var finalH = wasCut ? cutH : heightSide;
        var pkgL, pkgW;
        if((f1 === box.l && f2 === box.w) || (f1 === box.w && f2 === box.l)){ pkgL = box.l; pkgW = box.w; }
        else if((f1 === box.l && f2 === box.h) || (f1 === box.h && f2 === box.l)){ pkgL = box.l; pkgW = box.h; }
        else { pkgL = box.w; pkgW = box.h; }
        var pkgVol = pkgL * pkgW * finalH;
        var stockVol = box.l * box.w * box.h;
        var better = !best || pkgVol < best.pkgVol || (pkgVol === best.pkgVol && stockVol < best.stockVol);
        if(better) best = { box: box, pkgL: pkgL, pkgW: pkgW, finalH: finalH, wasCut: wasCut, pkgVol: pkgVol, stockVol: stockVol };
      }
    }
  }

  var addedOz = addedOzFor(rawWeightOz);
  if(!best || tooBig(best.pkgL, best.pkgW, best.finalH)) return itemPadPick();

  var stockName = dimText(best.box.l) + 'x' + dimText(best.box.w) + 'x' + dimText(best.box.h);
  var boxName = dimText(best.pkgL) + 'x' + dimText(best.pkgW) + 'x' + dimText(best.finalH) + (best.wasCut ? (' (from ' + stockName + ')') : '');
  return {
    box_name: boxName, length: best.pkgL, width: best.pkgW, height: best.finalH,
    added_weight_oz: addedOz, path: 'stock', path_label: 'saved box ' + stockName
  };
}

// The weight-band box in calculateShippingTier (a 2 lb item and a 6 lb item
// both get 15x12x10) ignores the item. That is why a small light item was
// shipping in a big box. When a size is known, the smallest stock box that
// fits replaces that guess. When no size is known, a light item on the big
// default is sent back to the person holding the item.
function boxVolumeOf(spec){
  var parsed = parseBoxSpec(spec);
  if(!parsed.ok || parsed.empty) return 0;
  return parsed.length * parsed.width * parsed.height;
}
function tierBoxForOz(totalOz){
  totalOz = parseFloat(totalOz) || 0;
  if(totalOz <= 10) return '12x8x8';
  if(totalOz <= 15) return '12x8x8';
  if(totalOz <= 96) return '15x12x10';
  if(totalOz <= 240) return '22x13x15';
  return '24x18x18';
}
function boxFitWarning(opts){
  opts = opts || {};
  var lbs = parseFloat(opts.lbs) || 0;
  var oz = parseFloat(opts.oz) || 0;
  var total = (lbs * 16) + oz;
  if(!(total > 0) && opts.weightOz) total = parseFloat(opts.weightOz) || 0;
  var L = parseFloat(opts.length), W = parseFloat(opts.width), H = parseFloat(opts.height);
  var hasDims = L > 0 && W > 0 && H > 0;
  var typedBox = opts.box ? String(opts.box) : '';
  if(hasDims){
    var picked = selectBestBox(total > 0 ? total : 16, { item_length: L, item_width: W, item_height: H });
    if(picked){
      var fit = picked.length + 'x' + picked.width + 'x' + picked.height;
      if(typedBox && boxVolumeOf(typedBox) > (picked.length * picked.width * picked.height) * 1.2){
        return { ok: false, box: fit, warning: 'The box you entered (' + typedBox + ') is bigger than this item needs (' + fit + '). Use the smaller box, or confirm the big one.' };
      }
      return { ok: true, box: fit, warning: '' };
    }
  }
  var guess = typedBox || tierBoxForOz(total);
  if(!hasDims && total > 0 && total <= 96 && boxVolumeOf(guess) >= 15 * 12 * 10){
    return { ok: false, box: guess, warning: 'No size was entered, so this light item would ship in a ' + guess + ' box. Measure it, or enter the box you are using.' };
  }
  if(!hasDims && total > 96 && total <= 240 && boxVolumeOf(guess) >= 22 * 13 * 15){
    return { ok: false, box: guess, warning: 'No size was entered, so this item would ship in a ' + guess + ' box. Measure it if it is smaller than that.' };
  }
  return { ok: true, box: guess, warning: '' };
}
function applyMeasuredBox(tier, dims){
  if(!tier || !dims) return null;
  var L = parseFloat(dims.item_length != null ? dims.item_length : dims.length);
  var W = parseFloat(dims.item_width != null ? dims.item_width : dims.width);
  var H = parseFloat(dims.item_height != null ? dims.item_height : dims.height);
  if(!(L > 0 && W > 0 && H > 0)) return null;
  var raw = (tier.rawLbs * 16) + tier.rawOz;
  var pick = selectBestBox(raw, { item_length: L, item_width: W, item_height: H });
  if(!pick) return null;
  var finalOzTotal = raw + pick.added_weight_oz;
  tier.finalLbs = Math.floor(finalOzTotal / 16);
  tier.finalOz = finalOzTotal % 16;
  tier.boxSize = pick.length + 'x' + pick.width + 'x' + pick.height;
  tier.measured_box = true;
  tier.box_pick_path = pick.path || '';
  tier.box_pick_label = pick.path_label || '';
  tier.selected_box = pick.box_name || '';
  return pick;
}
function rememberBoxPick(listing, meta, tier, pick){
  if(!pick) return;
  var triple = pick.length + 'x' + pick.width + 'x' + pick.height;
  if(listing){
    listing.box_dimensions = triple;
    listing.package_dimensions = triple;
    listing.package_length = pick.length;
    listing.package_width = pick.width;
    listing.package_height = pick.height;
    listing.selected_box = pick.box_name || triple;
    listing.box_pick_path = pick.path || '';
    listing.box_pick_label = pick.path_label || '';
  }
  if(meta){
    meta.selected_box = pick.box_name || triple;
    meta.package_length = pick.length;
    meta.package_width = pick.width;
    meta.package_height = pick.height;
    meta.box_pick_path = pick.path || '';
    meta.box_pick_label = pick.path_label || '';
    if(meta.shipping_tier){
      meta.shipping_tier.boxSize = triple;
      meta.shipping_tier.box_pick_path = pick.path || '';
      meta.shipping_tier.box_pick_label = pick.path_label || '';
      meta.shipping_tier.selected_box = pick.box_name || '';
    }
  }
  if(tier){
    tier.boxSize = triple;
    tier.box_pick_path = pick.path || '';
    tier.box_pick_label = pick.path_label || '';
    tier.selected_box = pick.box_name || '';
    tier.measured_box = true;
  }
}
function boxEditBlocked(record, sku){
  var names = [String(sku || ''), String(record && record.sku || ''), String(record && record.listing && record.listing.custom_sku || '')];
  return names.indexOf('3099-B1') >= 0 || names.indexOf('3100-B1') >= 0;
}
// Recompute the box from the item size already stored on the draft.
// An Actual Pkg weight saved by hand is left as-is. This does not run on its own.
function recalculateDraftBox(record){
  record = ensureEnteredMeasure(record || {});
  if(boxEditBlocked(record, record.sku)){
    return { ok: false, kept: 'protected', message: 'That SKU is left alone. The box was not changed.' };
  }
  var mp = record.manual_package;
  if(mp && ((parseFloat(mp.lbs) || 0) > 0 || (parseFloat(mp.oz) || 0) > 0)){
    return { ok: false, kept: 'manual', path_label: 'Actual Pkg (saved by hand)', message: 'Actual Pkg is saved by hand. The box was not changed.' };
  }
  var L = parseFloat(record.entered_length) || 0;
  var W = parseFloat(record.entered_width) || 0;
  var H = parseFloat(record.entered_height) || 0;
  if(!(L > 0 && W > 0 && H > 0)){
    return { ok: false, message: 'No item size on this draft, so the box was not changed.' };
  }
  var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || null;
  var raw = 0;
  if(tier) raw = (parseFloat(tier.rawLbs) || 0) * 16 + (parseFloat(tier.rawOz) || 0);
  else raw = (parseFloat(record.scale_lbs) || 0) * 16 + (parseFloat(record.scale_oz) || 0);
  var pick = selectBestBox(raw, { item_length: L, item_width: W, item_height: H });
  if(!pick) return { ok: false, message: 'Could not choose a box.' };
  record.listing = record.listing || {};
  record.meta = record.meta || {};
  rememberBoxPick(record.listing, record.meta, tier, pick);
  if(record.shipping_tier && record.shipping_tier !== tier) rememberBoxPick(null, null, record.shipping_tier, pick);
  return { ok: true, pick: pick };
}
function listingPhotosFromIntake(count){
  var n = parseInt(count, 10) || 0;
  if(n > 0) n = Math.max(0, n - 1);
  return n;
}
function intakeBlockReason(opts){
  opts = opts || {};
  var photos = listingPhotosFromIntake(opts.photos);
  if(photos < 5) return 'Take 5 photos of the item. The scale shot is extra and does not count. This has ' + photos + '.';
  var lbs = parseFloat(opts.lbs) || 0;
  var oz = parseFloat(opts.oz) || 0;
  if(!(lbs > 0) && !(oz > 0)) return 'Enter the weight from the scale or the sealed package before submitting.';
  if(opts.boxConfirmed) return '';
  var box = (parseFloat(opts.boxLength) > 0 && parseFloat(opts.boxWidth) > 0 && parseFloat(opts.boxHeight) > 0)
    ? (opts.boxLength + 'x' + opts.boxWidth + 'x' + opts.boxHeight) : '';
  var fit = boxFitWarning({ lbs: lbs, oz: oz, length: opts.length, width: opts.width, height: opts.height, box: box });
  return fit.warning || '';
}


// ══════════════════════════════════════════════════════════════════════════════
// VOICE INTAKE (ADDITIVE) — deterministic transcript -> eBay listing data.
// Pure functions, no API keys and no network: the operator speaks the item, the
// browser's Web Speech API transcribes it, and these turn that text into the same
// listing.json shape the normal processor pipeline produces. Never throws.
// ══════════════════════════════════════════════════════════════════════════════

var VOICE_BRANDS = ['dell','hp','cisco','apple','lenovo','ibm','zebra','polycom','netgear','linksys',
  'ubiquiti','juniper','aruba','fortinet','sonicwall','apc','tripp lite','startech','logitech','samsung',
  'lg','sony','panasonic','yamaha','denon','pioneer','onkyo','marantz','bose','klipsch','jbl','epson',
  'canon','brother','xerox','lexmark','ricoh','kyocera','intel','amd','nvidia','seagate','western digital',
  'sandisk','crucial','kingston','corsair','asus','acer','msi','gigabyte','toshiba','fujitsu','nec',
  'motorola','avaya','mitel','grandstream','yealink','snom','plantronics','jabra','honeywell','datalogic'];

var VOICE_TYPES = ['laptop','notebook','desktop','workstation','server','switch','router','firewall',
  'access point','modem','printer','scanner','monitor','display','projector','receiver','amplifier',
  'speaker','subwoofer','soundbar','turntable','vcr','dvd player','blu-ray player','camera','camcorder',
  'lens','tablet','phone','headset','keyboard','mouse','docking station','dock','hard drive','ssd',
  'memory','ram','power supply','ups','battery','cable','adapter','toner','cartridge','drum','controller',
  'module','card','antenna','radio','scale','oscilloscope','multimeter','analyzer','tester'];

// Spoken / typed counts. Digits and explicit number words only — "a couple", "a few",
// and "several" are not counts. A lot phrase ("lot of two", "2-pack", "set of 3") is
// ONE listing: eBay Quantity stays 1 and the count is the lot size. A separate
// available-count ("I have four of these", "I have 4 available", "got 3 of these")
// is the eBay Quantity. Both together ("I have 3 lots of 2") keep both numbers.
var LISTING_NUMBER_WORDS = {
  zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9,
  ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16,
  seventeen:17, eighteen:18, nineteen:19, twenty:20, thirty:30, forty:40, fifty:50,
  sixty:60, seventy:70, eighty:80, ninety:90
};
function expandListingNumberWords(text){
  var s = String(text == null ? '' : text).toLowerCase();
  var tens = { twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90 };
  var units = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9 };
  Object.keys(tens).forEach(function(t){
    s = s.replace(new RegExp('\\b' + t + '[\\s-]+(one|two|three|four|five|six|seven|eight|nine)\\b', 'g'), function(_, u){
      return String(tens[t] + units[u]);
    });
  });
  Object.keys(LISTING_NUMBER_WORDS).sort(function(a, b){ return b.length - a.length; }).forEach(function(w){
    s = s.replace(new RegExp('\\b' + w + '\\b', 'g'), String(LISTING_NUMBER_WORDS[w]));
  });
  return s;
}
function listingCountFollowsMeasure(text, numberToken, matchIndex, matchText){
  var at = matchText.indexOf(numberToken);
  if(at < 0) at = 0;
  var after = text.slice(matchIndex + at + numberToken.length);
  return /^\s*(?:lbs?|pounds?|oz|ounces?|inches?|inch|grams?|g|kg|kilos?|gb|tb|mb|ghz|mhz|khz|hz|watts?|w|ports?|pin|pins)\b/.test(after);
}
function firstExplicitAvailableQty(text){
  var patterns = [
    /quantity\s*(?:of\s*)?(\d+)/g,
    /(\d+)\s*(?:of\s+these\s+)?available/g,
    /\bi\s+have\s+(\d+)\b/g,
    /\bgot\s+(\d+)\s+of\s+these\b/g,
    /(\d+)\s+of\s+these\b/g
  ];
  var best = null;
  patterns.forEach(function(re){
    var m;
    while((m = re.exec(text)) !== null){
      if(listingCountFollowsMeasure(text, m[1], m.index, m[0])) continue;
      var n = parseInt(m[1], 10);
      if(!(n > 1)) continue;
      if(!best || m.index < best.index) best = { index: m.index, n: n };
    }
  });
  return best ? best.n : 0;
}
function parseListingCounts(text){
  var out = { quantity:1, is_lot:false, lot_quantity:1, quantity_stated:false, lot_stated:false };
  var raw = expandListingNumberWords(String(text == null ? '' : text).replace(/\s+/g, ' ').trim());
  if(!raw) return out;
  var work = raw;
  var both = work.match(/(\d+)\s+(?:lots?|bundles?|sets?|packs?)\s+of\s+(\d+)/);
  if(both){
    var qBoth = parseInt(both[1], 10);
    var lBoth = parseInt(both[2], 10);
    if(qBoth > 0 && lBoth > 1){
      out.quantity = qBoth;
      out.quantity_stated = true;
      out.lot_quantity = lBoth;
      out.is_lot = true;
      out.lot_stated = true;
    }
    work = work.replace(both[0], ' ');
  }
  if(!out.lot_stated){
    var lot = work.match(/(?:lot|bundle|set|pack)s?\s+of\s+(\d+)/)
      || work.match(/(\d+)\s*-\s*packs?\b/)
      || work.match(/(\d+)\s+packs?\b/)
      || work.match(/(\d+)\s*(?:units|pieces|pcs)\b/);
    if(lot){
      var lq = parseInt(lot[1], 10);
      if(lq > 1){
        out.lot_quantity = lq;
        out.is_lot = true;
        out.lot_stated = true;
        work = work.replace(lot[0], ' ');
      }
    }
  }
  if(!out.quantity_stated){
    var q = firstExplicitAvailableQty(work);
    if(q > 1){ out.quantity = q; out.quantity_stated = true; }
  }
  if(!(out.quantity > 0)) out.quantity = 1;
  if(!out.is_lot) out.lot_quantity = 1;
  return out;
}
// Notes win when they state a count. A lot size is never copied into eBay Quantity.
// Model output is used only for a field the notes left unstated. A model that sets
// available quantity equal to the lot size (Flash-Lite following a schema that had
// no separate quantity field) does not become the eBay Quantity.
function resolveListingCounts(notesText, model, hints){
  model = model || {};
  hints = hints || {};
  var notes = parseListingCounts(notesText);
  var modelLot = parseInt(model.lot_quantity, 10);
  var modelIsLot = !!(model.is_lot || modelLot > 1);
  var modelQty = parseInt(model.available_quantity, 10);
  if(!(modelQty > 1)) modelQty = parseInt(model.quantity, 10);
  if(modelIsLot && modelQty === modelLot) modelQty = 0;
  var hintLot = parseInt(hints.lot_quantity, 10);
  var hintIsLot = !!(hints.is_lot || hintLot > 1);
  var hintQty = parseInt(hints.quantity, 10);
  if(hintIsLot && hintQty === hintLot) hintQty = 0;

  var quantity = 1;
  if(notes.quantity_stated) quantity = notes.quantity;
  else if(modelQty > 1) quantity = modelQty;
  else if(hintQty > 1) quantity = hintQty;

  var isLot = false, lotQty = 1;
  if(notes.lot_stated){
    isLot = notes.lot_quantity > 1;
    lotQty = isLot ? notes.lot_quantity : 1;
    if(!notes.quantity_stated) quantity = 1;
  } else if(notes.quantity_stated){
    isLot = false;
    lotQty = 1;
  } else if(modelIsLot && modelLot > 1){
    isLot = true;
    lotQty = modelLot;
    if(quantity === lotQty) quantity = 1;
  } else if(hintIsLot && hintLot > 1){
    isLot = true;
    lotQty = hintLot;
    if(quantity === lotQty) quantity = 1;
  }
  if(!(quantity > 0)) quantity = 1;
  if(!isLot) lotQty = 1;
  return { quantity: quantity, is_lot: isLot, lot_quantity: lotQty, quantity_stated: notes.quantity_stated, lot_stated: notes.lot_stated };
}
function ensureLotInTitle(title, isLot, lotQty){
  title = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  if(!(isLot && lotQty > 1)){
    title = title.replace(/\blot of\s+\d+\b[:\s-]*/gi, ' ').replace(/\s+/g, ' ').trim();
    return title;
  }
  if(new RegExp('\\blot of\\s+' + lotQty + '\\b', 'i').test(title)){
    if(title.length > 80) title = title.slice(0, 80).trim();
    return title;
  }
  if(/\blot of\s+\d+\b/i.test(title)) title = title.replace(/\blot of\s+\d+\b/i, 'Lot of ' + lotQty);
  else title = ('Lot of ' + lotQty + ' ' + title).trim();
  if(title.length > 80) title = title.slice(0, 80).trim();
  return title;
}
function applyLotSpecific(specifics, isLot, lotQty){
  if(!specifics || typeof specifics !== 'object' || Array.isArray(specifics)) return;
  if(!(isLot && lotQty > 1)) return;
  Object.keys(specifics).forEach(function(k){
    if(/lot\s*size|lot\s*quantity|lot\s*qty|number of items|number of units|units in (?:lot|set|pack)|pieces in (?:lot|set)/i.test(String(k))){
      specifics[k] = String(lotQty);
    }
  });
}
// Lot listings were going to eBay at the single-unit comp. The model is asked for two
// raw numbers (lot_comp_median, unit_median_price) and this function sets the price
// the review page and AddItem actually use:
//   lot comps found → a bit under that lot median (5%)
//   otherwise → per-unit median × lot size, minus a 10% bundle discount
// unitFallback is the single-unit avg/suggested the model already returned, used only
// when it did not fill unit_median_price. Not applied to a non-lot.
function priceForLot(opts){
  opts = opts || {};
  var BUNDLE_OFF = 0.10;
  var UNDER = 0.05;
  function money(n){ var r = Math.round(Number(n) * 100) / 100; return (r > 0) ? r : 0; }
  function dollars(n){ var v = money(n); return (v % 1 === 0) ? String(v) : v.toFixed(2); }
  var lotQty = parseInt(opts.lotQty, 10);
  if(!(lotQty > 1)) return null;
  var lotComp = parseFloat(opts.lotCompMedian);
  var unit = parseFloat(opts.unitMedian);
  if(!(lotComp > 0)) lotComp = 0;
  if(!(unit > 0)) unit = 0;
  if(!(unit > 0)){
    var fb = parseFloat(opts.unitFallback);
    if(fb > 0) unit = fb;
  }
  if(lotComp > 0){
    var suggested = money(lotComp * (1 - UNDER));
    var note = 'Lot of ' + lotQty + ': priced from lot comps. Median lot sale $' + dollars(lotComp) + ', listed a bit under at $' + dollars(suggested) + '.';
    if(unit > 0) note += ' Per-unit median $' + dollars(unit) + ' × ' + lotQty + ' = $' + dollars(unit * lotQty) + ' (not used — lot comps were found).';
    return { basis:'lot_comps', avg_sold_price: money(lotComp), suggested_price: suggested, unit_median_price: unit > 0 ? money(unit) : null, lot_comp_median: money(lotComp), price_note: note };
  }
  if(!(unit > 0)) return null;
  var straight = unit * lotQty;
  var discounted = money(straight * (1 - BUNDLE_OFF));
  return {
    basis: 'unit_x_lot',
    avg_sold_price: money(straight),
    suggested_price: discounted,
    unit_median_price: money(unit),
    lot_comp_median: 0,
    price_note: 'Lot of ' + lotQty + ': no lot comps. Per-unit median $' + dollars(unit) + ' × ' + lotQty + ' = $' + dollars(straight) + ', minus 10% bundle discount = $' + dollars(discounted) + '.'
  };
}
function applyLotPrice(listing, lotQty){
  if(!listing) return null;
  var priced = priceForLot({
    lotQty: lotQty,
    lotCompMedian: listing.lot_comp_median,
    unitMedian: listing.unit_median_price,
    unitFallback: listing.avg_sold_price || listing.suggested_price
  });
  if(!priced) return null;
  listing.lot_comp_median = priced.lot_comp_median;
  listing.unit_median_price = priced.unit_median_price;
  listing.avg_sold_price = priced.avg_sold_price;
  listing.suggested_price = priced.suggested_price;
  listing.price_basis = priced.basis;
  listing.price_note = priced.price_note;
  listing.accept_price = Math.round(priced.suggested_price * 0.8 * 100) / 100;
  listing.decline_price = Math.round(priced.suggested_price * 0.6 * 100) / 100;
  if(!(parseFloat(listing.price_low) > 0) || priced.basis === 'unit_x_lot') listing.price_low = Math.round(priced.suggested_price * 0.85 * 100) / 100;
  if(!(parseFloat(listing.price_high) > 0) || priced.basis === 'unit_x_lot') listing.price_high = Math.round(priced.avg_sold_price * 1.15 * 100) / 100;
  return priced;
}
function countsFromItemText(meta){
  meta = meta || {};
  var idi = meta.identified_item || {};
  var text = [meta.notes, meta.test_notes, meta.voice_transcript, idi.item_name].filter(Boolean).join(' ');
  var counts = parseListingCounts(text);
  var clientQty = parseInt(meta.quantity, 10);
  if(!(clientQty > 0)) clientQty = 1;
  if(counts.quantity_stated || counts.lot_stated){
    return { quantity: counts.quantity, is_lot: counts.is_lot, lot_quantity: counts.lot_quantity };
  }
  if(idi.lot_from_field && parseInt(idi.lot_quantity, 10) > 1){
    return { quantity: 1, is_lot: true, lot_quantity: parseInt(idi.lot_quantity, 10) };
  }
  return { quantity: clientQty, is_lot: false, lot_quantity: 1 };
}

// ── Pricing audit (review page, before publish — never blocks AddItem) ──
var PRICING_RULES_FILE = path.join(DATA_DIR, 'pricing-rules.json');
var ANSWER_KEY_FILE = path.join(DATA_DIR, 'answer-key.jsonl');
var COACH_CANDIDATE_FILE = path.join(DATA_DIR, 'pricing-rules.candidate.json');
var PRICING_RULE_MIN_SAMPLES = 5;

function moneyPrice(n){
  var x = parseFloat(n);
  if(!(x > 0) || isNaN(x)) return null;
  return Math.round(x * 100) / 100;
}
function appendPriceHistory(listing, from, to, by){
  listing = listing || {};
  var next = moneyPrice(to);
  if(next == null) return listing;
  var prev = moneyPrice(from);
  if(prev != null && prev === next) return listing;
  if(!Array.isArray(listing.price_history)) listing.price_history = [];
  listing.price_history.push({ at: new Date().toISOString(), from: prev, to: next, by: by || 'operator' });
  return listing;
}
function includesAndMissing(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var spec = listing.item_specifics || {};
  var includes = spec.Includes || spec.includes || '';
  var notes = [meta.notes, meta.test_notes, meta.voice_transcript].filter(Boolean).join(' | ');
  var missing = [];
  String(notes).split(/[.;|\n]+/).forEach(function(part){
    if(/\b(no|not|without|missing)\b/i.test(part) && part.trim().length > 2) missing.push(part.trim());
  });
  return { includes: includes, missing: missing.slice(0, 8) };
}
// First AI price is kept forever. A later regenerate writes ai_regenerated_price
// and does not fill in a missing original (existing listings stay null).
function captureAiPrice(record, source){
  if(!record || !record.listing) return record;
  var listing = record.listing;
  var price = moneyPrice(listing.suggested_price);
  if(price == null) return record;
  var meta = record.meta || {};
  var idi = meta.identified_item || {};
  var pack = includesAndMissing(record);
  if(source === 'regenerate'){
    listing.price_is_fallback = false;
    listing.ai_regenerated_price = price;
    listing.ai_regenerated_at = new Date().toISOString();
    return record;
  }
  if(listing.price_is_fallback) return record;
  if(listing.ai_suggested_price != null && listing.ai_suggested_price !== '') return record;
  listing.ai_suggested_price = price;
  listing.ai_snapshot = {
    at: new Date().toISOString(),
    suggested_price: price,
    avg_sold_price: moneyPrice(listing.avg_sold_price),
    price_low: moneyPrice(listing.price_low),
    price_high: moneyPrice(listing.price_high),
    unit_median_price: moneyPrice(listing.unit_median_price),
    lot_comp_median: moneyPrice(listing.lot_comp_median),
    price_note: listing.price_note || '',
    is_lot: !!listing.is_lot,
    lot_quantity: parseInt(listing.lot_quantity, 10) || 1,
    quantity: parseInt(record.quantity || meta.quantity || listing.quantity, 10) || 1,
    grade: String(meta.grade || record.grade || '').toUpperCase(),
    category_id: record.ebay_category_id || listing.category_id || idi.ebay_category_id || null,
    category_name: record.ebay_category_name || meta.category_name || idi.ebay_category_name || '',
    includes: pack.includes,
    missing: pack.missing,
    title: listing.title || '',
    condition_box: listing.condition_box || '',
    description_html: String(listing.description_html || '').slice(0, 4000),
    item_specifics: listing.item_specifics || {}
  };
  return record;
}
function pricingMedian(nums){
  var xs = (nums || []).filter(function(n){ return typeof n === 'number' && !isNaN(n) && isFinite(n); }).sort(function(a, b){ return a - b; });
  if(!xs.length) return null;
  var mid = Math.floor(xs.length / 2);
  if(xs.length % 2) return xs[mid];
  return (xs[mid - 1] + xs[mid]) / 2;
}
function lotSizeKey(record){
  var listing = (record && record.listing) || {};
  if(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1) return String(parseInt(listing.lot_quantity, 10));
  return '1';
}
function pricingBucketKey(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var snap = listing.ai_snapshot || {};
  var cat = String(record.ebay_category_name || snap.category_name || meta.category_name || 'uncategorized').trim() || 'uncategorized';
  var grade = String(meta.grade || snap.grade || record.grade || '?').toUpperCase() || '?';
  return { category: cat, grade: grade, lot_size: lotSizeKey(record) };
}
function plainRuleSentence(bucket){
  bucket = bucket || {};
  function phrase(ratio, baseLabel){
    if(ratio == null || isNaN(ratio)) return '';
    var diff = Math.round((1 - ratio) * 100);
    if(diff === 0) return 'about the same as ' + baseLabel;
    if(diff > 0) return '~' + diff + '% under ' + baseLabel;
    return '~' + Math.abs(diff) + '% over ' + baseLabel;
  }
  var n = (bucket.n || 0) + ' sample' + (bucket.n === 1 ? '' : 's');
  var sold = phrase(bucket.median_final_over_avg, 'median sold');
  var ai = phrase(bucket.median_final_over_ai, 'the AI price');
  var who;
  if(bucket.grade === 'all') who = 'Across all listings';
  else {
    who = 'Grade ' + (bucket.grade || '?') + ' ' + (bucket.category || 'items');
    if(bucket.lot_size && bucket.lot_size !== '1' && bucket.lot_size !== 'any') who += ', lot of ' + bucket.lot_size;
  }
  var sentence = who + ': Kendall prices ' + (sold || 'without a sold-comp ratio yet') + ', ' + n + '.';
  if(ai) sentence += ' Versus the AI price, ' + ai + '.';
  return sentence;
}
function buildPricingRules(records){
  var globalAi = [], globalAvg = [], globalN = 0;
  var groups = {};
  (records || []).forEach(function(rec){
    var listing = (rec && rec.listing) || {};
    var ai = moneyPrice(listing.ai_suggested_price);
    var published = moneyPrice(rec && rec.published_price);
    var sold = moneyPrice(rec && rec.sale && rec.sale.sold_price);
    var finalP = sold != null ? sold : published;
    if(ai == null || finalP == null) return;
    var snap = listing.ai_snapshot || {};
    var avg = moneyPrice(snap.avg_sold_price);
    if(avg == null) avg = moneyPrice(listing.avg_sold_price);
    var key = pricingBucketKey(rec);
    var id = key.category.toLowerCase() + '|' + key.grade + '|' + key.lot_size;
    if(!groups[id]) groups[id] = { category: key.category, grade: key.grade, lot_size: key.lot_size, ai: [], avg: [], n: 0 };
    groups[id].n += 1;
    groups[id].ai.push(finalP / ai);
    globalAi.push(finalP / ai);
    globalN += 1;
    if(sold != null){ groups[id].ai.push(sold / ai); globalAi.push(sold / ai); }
    if(avg != null){
      groups[id].avg.push(finalP / avg);
      globalAvg.push(finalP / avg);
    }
  });
  function pack(aiArr, avgArr, extra){
    var medAi = aiArr.length ? Math.round(pricingMedian(aiArr) * 1000) / 1000 : null;
    var medAvg = avgArr.length ? Math.round(pricingMedian(avgArr) * 1000) / 1000 : null;
    var o = { n: (extra && extra.n != null) ? extra.n : aiArr.length, median_final_over_ai: medAi, median_final_over_avg: medAvg };
    Object.keys(extra || {}).forEach(function(k){ o[k] = extra[k]; });
    o.plain = plainRuleSentence(o);
    return o;
  }
  var buckets = Object.keys(groups).map(function(id){
    var g = groups[id];
    return pack(g.ai, g.avg, { category: g.category, grade: g.grade, lot_size: g.lot_size, n: g.n });
  });
  var global = pack(globalAi, globalAvg, { category: 'everything', grade: 'all', lot_size: 'any', n: globalN });
  if(!global.n) global.plain = 'No published prices with an original AI price yet.';
  return { updated_at: new Date().toISOString(), min_samples: PRICING_RULE_MIN_SAMPLES, global: global, buckets: buckets };
}
function ruleForListing(rules, record){
  rules = rules || {};
  var key = pricingBucketKey(record);
  var overs = rules.overrides || [];
  for(var oi = 0; oi < overs.length; oi++){
    var o = overs[oi];
    if(String(o.category).toLowerCase() === String(key.category).toLowerCase()
        && String(o.grade).toUpperCase() === String(key.grade).toUpperCase()
        && String(o.lot_size) === String(key.lot_size)
        && o.ratio > 0){
      return { ratio: o.ratio, n: o.n || 0, label: o.label || 'rule applied', bucket: key.category + ' / ' + key.grade + ' / lot ' + key.lot_size };
    }
  }
  var buckets = rules.buckets || [];
  var match = null;
  for(var i = 0; i < buckets.length; i++){
    var b = buckets[i];
    if(String(b.category).toLowerCase() === String(key.category).toLowerCase()
        && String(b.grade).toUpperCase() === String(key.grade).toUpperCase()
        && String(b.lot_size) === String(key.lot_size)
        && b.n >= PRICING_RULE_MIN_SAMPLES && b.median_final_over_ai > 0){
      match = b;
      break;
    }
  }
  if(!match && rules.global && rules.global.n >= PRICING_RULE_MIN_SAMPLES && rules.global.median_final_over_ai > 0) match = rules.global;
  if(!match) return null;
  var ratio = match.median_final_over_ai;
  var pct = Math.round((1 - ratio) * 100);
  var label = pct > 0 ? ('rule applied: -' + pct + '%') : (pct < 0 ? ('rule applied: +' + Math.abs(pct) + '%') : 'rule applied: no change');
  return { ratio: ratio, n: match.n, label: label, bucket: (match.category || '') + ' / ' + (match.grade || '') + ' / lot ' + (match.lot_size || '') };
}
function applyPricingRule(record, rules, source){
  if(!record || !record.listing) return null;
  var listing = record.listing;
  var base = (source === 'regenerate')
    ? (moneyPrice(listing.ai_regenerated_price) || moneyPrice(listing.ai_suggested_price))
    : moneyPrice(listing.ai_suggested_price);
  if(base == null) return null;
  var rule = ruleForListing(rules, record);
  if(!rule){ listing.price_rule = null; return null; }
  if(listing.price_rule && listing.price_rule.base === base && listing.price_rule.source === (source || 'initial')) return listing.price_rule;
  var adjusted = Math.round(base * rule.ratio * 100) / 100;
  var before = moneyPrice(listing.suggested_price);
  listing.suggested_price = adjusted;
  listing.price_rule = { label: rule.label, ratio: rule.ratio, n: rule.n, bucket: rule.bucket, base: base, source: source || 'initial', at: new Date().toISOString() };
  if(before != null && before !== adjusted) appendPriceHistory(listing, before, adjusted, 'rule');
  return listing.price_rule;
}
function readPricingRules(){
  try {
    if(typeof fs !== 'undefined' && fs.existsSync && fs.existsSync(PRICING_RULES_FILE)) return JSON.parse(fs.readFileSync(PRICING_RULES_FILE, 'utf8'));
  } catch(e){}
  return { updated_at: null, min_samples: PRICING_RULE_MIN_SAMPLES, global: { n: 0, median_final_over_ai: null, median_final_over_avg: null, plain: 'No published prices with an original AI price yet.' }, buckets: [] };
}
function recomputePricingRules(){
  var records = [];
  try {
    var itemsDir = path.join(DATA_DIR, 'items');
    if(typeof fs !== 'undefined' && fs.existsSync && fs.existsSync(itemsDir)){
      fs.readdirSync(itemsDir).forEach(function(f){
        var lp = path.join(itemsDir, f, 'listing.json');
        if(!fs.existsSync(lp)) return;
        try { records.push(JSON.parse(fs.readFileSync(lp, 'utf8'))); } catch(e){}
      });
    }
  } catch(e){}
  var rules = buildPricingRules(records);
  try { if(typeof fs !== 'undefined' && fs.writeFileSync) fs.writeFileSync(PRICING_RULES_FILE, JSON.stringify(rules, null, 2)); } catch(e){}
  return rules;
}
function settleNewAiPrice(record, source){
  captureAiPrice(record, source || 'initial');
  var rules = { buckets: [], global: { n: 0 } };
  if(typeof fs !== 'undefined' && fs.existsSync){
    try { rules = readPricingRules(); } catch(e){}
  }
  applyPricingRule(record, rules, source || 'initial');
  try { pricing.enforceCeiling(record && record.listing); } catch(e){}
  return record;
}
// Read sold comps (Marketplace Insights, then the public sold-search page) and
// active new listings (Browse). The model’s web-search price is only a hint.
// groundPrice replaces it. A person’s price override is left alone.
var COMPS_APP_TOKEN = null;
function appEbayToken(scope, callback){
  if(!EBAY_APP_ID || !EBAY_CERT_ID){ callback(new Error('no app credentials')); return; }
  if(COMPS_APP_TOKEN && COMPS_APP_TOKEN.scope === scope && COMPS_APP_TOKEN.exp > Date.now() + 60000){
    callback(null, COMPS_APP_TOKEN.token);
    return;
  }
  var basic = Buffer.from(EBAY_APP_ID + ':' + EBAY_CERT_ID).toString('base64');
  var body = 'grant_type=client_credentials&scope=' + encodeURIComponent(scope);
  var options = { hostname: EBAY_BASE.replace('https://', ''), path: '/identity/v1/oauth2/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': 'Basic ' + basic, 'Content-Length': Buffer.byteLength(body) } };
  var req = https.request(options, function(res){
    var data = ''; res.on('data', function(c){ data += c; });
    res.on('end', function(){
      var j = null; try { j = JSON.parse(data); } catch(e){ j = null; }
      if(j && j.access_token){
        COMPS_APP_TOKEN = { token: j.access_token, scope: scope, exp: Date.now() + ((j.expires_in || 7200) * 1000) };
        callback(null, j.access_token);
        return;
      }
      callback(new Error('app token ' + (j && j.error ? j.error : res.statusCode)));
    });
  });
  req.on('error', function(e){ callback(e); });
  req.write(body); req.end();
}
function httpsGetJson(hostname, pathUrl, headers, callback){
  var req = https.request({ hostname: hostname, path: pathUrl, method: 'GET', headers: headers }, function(res){
    var data = ''; res.on('data', function(c){ if(data.length < 1500000) data += c; });
    res.on('end', function(){
      var j = null; try { j = data ? JSON.parse(data) : {}; } catch(e){ j = null; }
      callback(null, res.statusCode, j, data);
    });
  });
  req.on('error', function(e){ callback(e); });
  req.end();
}
function lookupPricingEvidence(query, callback){
  var out = { sold: [], activeNew: [], activeUsed: [], source: '' };
  var pending = 4;
  var finished = false;
  function finish(){
    if(finished) return;
    if(pending > 0) return;
    finished = true;
    clearTimeout(timer);
    callback(null, out);
  }
  var timer = setTimeout(function(){ pending = 0; finish(); }, 8000);
  function done(){ if(finished) return; pending--; if(pending <= 0){ clearTimeout(timer); finish(); } }
  var q = String(query || '').trim();
  if(!q){ pending = 0; finish(); return; }
  appEbayToken('https://api.ebay.com/oauth/api_scope/buy.marketplace.insights', function(err, token){
    if(err || !token){ done(); return; }
    var filter = 'lastSoldDate:[' + new Date(Date.now() - pricing.WINDOW_MS).toISOString() + '..]';
    var pathUrl = '/buy/marketplace_insights/v1_beta/item_sales/search?q=' + encodeURIComponent(q) + '&limit=50&filter=' + encodeURIComponent(filter);
    httpsGetJson(EBAY_BASE.replace('https://', ''), pathUrl, {
      'Authorization': 'Bearer ' + token, 'Accept': 'application/json', 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US'
    }, function(e, status, body){
      if(!finished && !e && status >= 200 && status < 300 && body){
        var parsedSales = pricing.parseInsightsSales(body);
        if(parsedSales.length){ out.sold = parsedSales; out.source = 'marketplace_insights'; }
      }
      done();
    });
  });
  var soldPath = '/sch/i.html?_nkw=' + encodeURIComponent(q) + '&LH_Sold=1&LH_Complete=1&_sop=13&rt=nc&_ipg=60';
  httpsGetJson('www.ebay.com', soldPath, {
    'Accept': 'text/html', 'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
  }, function(e, status, _json, raw){
    if(!finished && !e && status >= 200 && status < 300 && raw && out.sold.length === 0){
      var parsedSold = pricing.parseSoldSearchHtml(raw);
      if(parsedSold.length){ out.sold = parsedSold; out.source = out.source || 'sold_search'; }
    }
    done();
  });
  ebayCall('GET', '/buy/browse/v1/item_summary/search?q=' + encodeURIComponent(q) + '&limit=20&sort=price&filter=' + encodeURIComponent('conditions:{NEW}'), null, function(e, status, body){
    if(!finished && !e && status >= 200 && status < 300 && body) out.activeNew = pricing.parseBrowseActives(body);
    done();
  });
  ebayCall('GET', '/buy/browse/v1/item_summary/search?q=' + encodeURIComponent(q) + '&limit=20&sort=price&filter=' + encodeURIComponent('conditions:{USED}'), null, function(e2, status2, body2){
    if(!finished && !e2 && status2 >= 200 && status2 < 300 && body2) out.activeUsed = pricing.parseBrowseActives(body2);
    done();
  });
}
function applySoldComps(record, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  try {
    if(record && record.listing && record.listing.price_override && Number(record.listing.price_override.price) > 0){
      callback(record);
      return;
    }
    var query = pricing.compSearchQuery(record);
    lookupPricingEvidence(query, function(_err, evidence){
      try { pricing.applyGroundedPrice(record, evidence || {}, Date.now()); }
      catch(e){ console.log('[PRICE] comp ground failed: ' + e.message); }
      var n = record && record.listing && record.listing.sold_comps ? record.listing.sold_comps.length : 0;
      console.log('[PRICE] SKU ' + (record && record.sku) + ' comps ' + n + ' basis ' + ((record && record.listing && record.listing.price_basis) || '?') + ' $' + ((record && record.listing && record.listing.suggested_price) || '?'));
      callback(record);
    });
  } catch(e){
    console.log('[PRICE] comp lookup failed: ' + e.message);
    callback(record);
  }
}
function pricingRulesHtml(rules, opts){
  rules = rules || readPricingRules();
  opts = opts || {};
  function esc(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  var rows = (rules.buckets || []).map(function(b){ return '<li>' + esc(b.plain) + '</li>'; }).join('');
  if(!rows) rows = '<li>No category has a published price and an original AI price yet.</li>';
  var ideas = (opts.suggestions || []).map(function(s){
    var buttons = opts.role === 'admin'
      ? (' <button onclick="learn(\'accept\',\'' + esc(s.id) + '\')">Accept</button> <button onclick="learn(\'skip\',\'' + esc(s.id) + '\')">Skip</button>')
      : '';
    return '<li>' + esc(s.text) + buttons + '</li>';
  }).join('');
  var weekly = ideas ? ('<h2>This week</h2><ul>' + ideas + '</ul>') : '<h2>This week</h2><p>No suggested changes from the last 7 days.</p>';
  var script = opts.role === 'admin'
    ? '<script>function learn(kind,id){fetch("/api/learning/"+kind,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:id})}).then(function(){location.reload();});}</script>'
    : '';
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Pricing rules</title></head><body style="font-family:Arial,sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#222;">'
    + '<p><a href="/api/listings">Back to listings</a></p>'
    + '<h1>Pricing rules</h1>'
    + '<p>These are read from published listings that still have the original AI price. A sold price counts twice as much as the price at publish. A rule changes the suggested price only after ' + PRICING_RULE_MIN_SAMPLES + ' samples, or sooner when Kendall accepts a weekly suggestion. Publishing is never blocked.</p>'
    + '<p><strong>' + esc((rules.global && rules.global.plain) || '') + '</strong></p>'
    + '<ul>' + rows + '</ul>'
    + weekly
    + script
    + '</body></html>';
}
function auditFingerprint(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var spec = listing.item_specifics || {};
  var specStr = Object.keys(spec).sort().map(function(k){ return k + '=' + spec[k]; }).join('|');
  var desc = String(listing.description_html || '');
  return [
    listing.suggested_price, listing.title, desc.length + ':' + desc.slice(0, 240),
    meta.grade, record.quantity || meta.quantity || listing.quantity,
    listing.is_lot ? 1 : 0, listing.lot_quantity,
    record.ebay_category_id || listing.category_id, specStr, listing.price_note || ''
  ].join('||');
}
function auditCacheFresh(record){
  var listing = record && record.listing;
  if(!listing || !listing.audit || !listing.audit.verdict || !listing.audit.fingerprint) return false;
  return listing.audit.fingerprint === auditFingerprint(record);
}
function normalizeAuditResult(parsed){
  parsed = parsed || {};
  var v = String(parsed.verdict || '').toLowerCase();
  if(v !== 'pass' && v !== 'warn' && v !== 'fail') v = 'warn';
  var reasons = Array.isArray(parsed.reasons) ? parsed.reasons.map(function(r){ return String(r).replace(/\s+/g, ' ').trim().slice(0, 220); }).filter(Boolean).slice(0, 6) : [];
  if(!reasons.length && parsed.reason) reasons = [String(parsed.reason).replace(/\s+/g, ' ').trim().slice(0, 220)];
  return { verdict: v, suggested_price: moneyPrice(parsed.suggested_price), reasons: reasons };
}
function publishBlockedByAudit(){ return false; }
function buildAuditPrompt(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var snap = listing.ai_snapshot || {};
  var pack = includesAndMissing(record);
  return [
    'Audit this listing before it is published. Do not refuse to list it.',
    'Checks:',
    '- price versus comps (avg sold, low, high, and the price note)',
    '- condition and grade',
    '- lot size handling: a lot must be priced as a lot, not as one unit',
    '- quantity versus lot sanity (a lot of N is usually eBay quantity 1; "I have N" is quantity N and not a lot)',
    '- missing or not-included parts from the seller notes must appear in the description',
    '- obvious title or item-specific errors',
    '',
    'Title: ' + (listing.title || ''),
    'Grade: ' + (meta.grade || snap.grade || ''),
    'eBay quantity: ' + (record.quantity || meta.quantity || listing.quantity || 1),
    'Is lot: ' + (!!listing.is_lot) + ', lot size: ' + (listing.lot_quantity || 1),
    'Suggested price: ' + (listing.suggested_price || ''),
    'Original AI price: ' + (listing.ai_suggested_price == null ? 'unknown' : listing.ai_suggested_price),
    'Avg sold: ' + (snap.avg_sold_price || listing.avg_sold_price || ''),
    'Price low/high: ' + (snap.price_low || listing.price_low || '') + ' / ' + (snap.price_high || listing.price_high || ''),
    'Price note: ' + (listing.price_note || snap.price_note || ''),
    'Category: ' + (record.ebay_category_name || snap.category_name || ''),
    'Seller notes: ' + [meta.notes, meta.test_notes].filter(Boolean).join(' | '),
    'Included: ' + (pack.includes || ''),
    'Missing from notes: ' + (pack.missing || []).join('; '),
    'Item specifics: ' + (function(){ try { return JSON.stringify(listing.item_specifics || {}); } catch(e){ return '{}'; } })(),
    'Description: ' + String(listing.description_html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2500)
  ].join('\n');
}
function escAudit(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function auditAckWhen(ack){
  if(!ack || !ack.at) return '';
  try {
    var when = formatPacific(ack.at);
    return when && when !== '?' ? when : '';
  } catch(e){ return ''; }
}
function auditBadgeHtml(record){
  record = record || {};
  var sku = record.sku != null ? record.sku : '';
  var listing = record.listing || {};
  var rule = listing.price_rule;
  var ruleHtml = (rule && rule.label) ? '<div style="font-size:12.5px;color:#1565c0;font-weight:bold;">' + escAudit(rule.label) + (rule.n ? ' (' + rule.n + ' samples)' : '') + '</div>' : '';
  var fresh = auditCacheFresh(record);
  var needs = (listing.audit && listing.audit.verdict === 'fail' && (!listing.audit_ack || listing.audit_ack.fingerprint !== listing.audit.fingerprint)) ? '1' : '0';
  var skuEsc = escAudit(sku);
  var boxStyle = 'flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;';
  if(!fresh){
    return '<div id="audit_' + skuEsc + '" data-audit-sku="' + skuEsc + '" data-needs-ack="' + needs + '" data-audit-fresh="0" style="' + boxStyle + 'font-size:12.5px;color:#666;">AUDIT PENDING</div>' + ruleHtml;
  }
  var a = listing.audit || {};
  var reasons = (a.reasons || []).map(escAudit).join(' · ');
  var reasonAttr = reasons.replace(/"/g, '&quot;');
  if(a.verdict === 'fail' && needs === '0' && listing.audit_ack){
    var when = auditAckWhen(listing.audit_ack);
    return '<div id="audit_' + skuEsc + '" data-audit-sku="' + skuEsc + '" data-needs-ack="0" data-audit-fresh="1" data-audit-reasons="' + reasonAttr + '" style="' + boxStyle + 'font-size:13px;color:#1b5e20;background:#e8f5e9;border:1px solid #2e7d32;border-radius:6px;padding:8px 10px;line-height:1.4;">'
      + '<span style="background:#2e7d32;color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;margin-right:6px;">AUDIT CHECKED</span>'
      + (reasons ? ('<span style="color:#333;">' + reasons.replace(/\.\s*$/, '') + '.</span><br>') : '')
      + 'You checked this' + (when ? (' at ' + escAudit(when)) : '') + '. Good to list.'
      + '</div>' + ruleHtml;
  }
  var colors = { pass:'#2e7d32', warn:'#e65100', fail:'#c62828' };
  var sug = a.suggested_price ? (' Audit suggests $' + escAudit(a.suggested_price) + '.') : '';
  var ackBtn = needs === '1' ? ' <button type="button" id="ackbtn_' + skuEsc + '" onclick="ackAudit(\'' + skuEsc + '\')" style="margin-left:6px;padding:6px 10px;border:none;border-radius:4px;background:#2e7d32;color:#fff;font-weight:bold;cursor:pointer;font-size:13px;">I checked this</button>' : '';
  var failBox = needs === '1' ? 'background:#ffebee;border:1px solid #c62828;border-radius:6px;padding:8px 10px;line-height:1.45;' : '';
  return '<div id="audit_' + skuEsc + '" data-audit-sku="' + skuEsc + '" data-needs-ack="' + needs + '" data-audit-fresh="1" data-audit-reasons="' + reasonAttr + '" style="' + boxStyle + 'font-size:12.5px;color:#333;' + failBox + '"><span style="background:' + (colors[a.verdict] || '#666') + ';color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;margin-right:6px;">AUDIT ' + escAudit(String(a.verdict || '').toUpperCase()) + '</span>' + reasons + sug + ackBtn + ' Publishing is not blocked.</div>' + ruleHtml;
}
function runListingAudit(sku, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  var lp = path.join(DATA_DIR, 'items', String(sku), 'listing.json');
  var record;
  try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); }
  catch(e){ callback({ success:false, error:'Listing not found' }); return; }
  if(auditCacheFresh(record)){ callback({ success:true, audit: record.listing.audit, cached:true, needs_ack: access.failAuditNeedsAck(record), audit_ack: record.listing.audit_ack || null }); return; }
  var fp = auditFingerprint(record);
  function saveAudit(audit){
    audit.fingerprint = fp;
    audit.at = new Date().toISOString();
    try {
      var fresh = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if(auditFingerprint(fresh) !== fp){ callback({ success:true, audit: audit, cached:false, stale:true }); return; }
      fresh.listing = fresh.listing || {};
      fresh.listing.audit = audit;
      fs.writeFileSync(lp, JSON.stringify(fresh, null, 2));
      callback({ success:true, audit: audit, cached:false, needs_ack: access.failAuditNeedsAck(fresh), audit_ack: fresh.listing.audit_ack || null });
      return;
    } catch(e){}
    callback({ success:true, audit: audit, cached:false });
  }
  if(!OPENROUTER_KEY){
    saveAudit({ verdict:'warn', suggested_price: moneyPrice(record.listing && record.listing.suggested_price), reasons:['Audit skipped: OpenRouter key is not set'], skipped:true });
    return;
  }
  var system = 'You audit an eBay listing before publish. Publishing is not blocked. Return ONLY JSON: {"verdict":"pass|warn|fail","suggested_price":0,"reasons":["one short line"]}. pass means fine to list. warn means look at it. fail means the price, the lot, or a missing part looks wrong. suggested_price is your recommended listing price.';
  callOpenRouter({
    model: geminiOpenRouterModel(false),
    thinking: GEMINI_THINKING_REASON,
    max_tokens: 700,
    messages: [ { role:'system', content: system }, { role:'user', content: buildAuditPrompt(record) } ]
  }, function(err, text){
    var parsed = normalizeAuditResult((!err && text) ? (parseGeminiJson(text) || {}) : {});
    if(err || !text) parsed = { verdict:'warn', suggested_price: moneyPrice(record.listing && record.listing.suggested_price), reasons:['Audit could not be completed'] };
    saveAudit(parsed);
  });
}
function readAnswerKey(){
  try {
    if(!fs.existsSync(ANSWER_KEY_FILE)) return [];
    return fs.readFileSync(ANSWER_KEY_FILE, 'utf8').split('\n').filter(Boolean).map(function(line){
      try { return JSON.parse(line); } catch(e){ return null; }
    }).filter(Boolean);
  } catch(e){ return []; }
}
function writeAnswerKey(rows){
  var body = (rows || []).map(function(row){ return JSON.stringify(row); }).join('\n');
  fs.writeFileSync(ANSWER_KEY_FILE, body ? body + '\n' : '');
}
function appendAnswerKeyRow(row){
  if(!row) return;
  fs.appendFileSync(ANSWER_KEY_FILE, JSON.stringify(row) + '\n');
}
function backfillAnswerKey(){
  var existing = readAnswerKey();
  var merged = access.mergeAnswerKey(existing, loadListings());
  if(merged.length !== existing.length) writeAnswerKey(merged);
  return merged;
}
function whoEdited(role){
  if(role === 'admin') return 'kendall';
  if(role === 'staff') return 'reese';
  return 'operator';
}
function loadCoachCandidate(rows){
  var rules = readPricingRules();
  var skipped = rules.skipped || [];
  var cand = null;
  try { if(fs.existsSync(COACH_CANDIDATE_FILE)) cand = JSON.parse(fs.readFileSync(COACH_CANDIDATE_FILE, 'utf8')); } catch(e){ cand = null; }
  var fresh = cand && cand.id && skipped.indexOf(cand.id) < 0 && (Date.now() - Date.parse(cand.created_at || 0) < 7 * 24 * 60 * 60 * 1000);
  if(fresh) return cand;
  var next = access.proposeCoachRule(rows);
  if(!next || skipped.indexOf(next.id) >= 0){
    try { if(fs.existsSync(COACH_CANDIDATE_FILE)) fs.unlinkSync(COACH_CANDIDATE_FILE); } catch(e){}
    return null;
  }
  next.created_at = new Date().toISOString();
  next.status = 'draft';
  try { fs.writeFileSync(COACH_CANDIDATE_FILE, JSON.stringify(next, null, 2)); } catch(e){}
  return next;
}
function scheduleListingAudit(sku){
  if(sku == null || sku === '') return;
  setTimeout(function(){ try { runListingAudit(sku, function(){}); } catch(e){ console.log('[AUDIT] SKU ' + sku + ' ' + e.message); } }, 0);
}
function syncSoldPrices(callback){
  callback = typeof callback === 'function' ? callback : function(){};
  getEbayToken(function(err, token){
    if(err || !token){ callback({ success:false, error:'eBay is not connected' }); return; }
    var itemsDir = path.join(DATA_DIR, 'items');
    var files = [];
    try {
      fs.readdirSync(itemsDir).forEach(function(f){
        var lp = path.join(itemsDir, f, 'listing.json');
        if(fs.existsSync(lp)) files.push(lp);
      });
    } catch(e){ callback({ success:false, error:'No listings directory' }); return; }
    var updated = 0, i = 0;
    function next(){
      if(i >= files.length){
        try { recomputePricingRules(); } catch(e){}
        callback({ success:true, updated: updated, checked: files.length });
        return;
      }
      var lp = files[i++];
      var rec;
      try { rec = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ next(); return; }
      if(!rec.ebay_item_id){ next(); return; }
      var xml = '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
        + String(rec.ebay_item_id).replace(/[^0-9]/g, '') + '</ItemID><DetailLevel>ReturnAll</DetailLevel></GetItemRequest>';
      ebayTradingCall('GetItem', xml, token, function(ge, sc, body){
        if(!ge && body){
          var selling = (body.match(/<SellingStatus[\s\S]*?<\/SellingStatus>/) || [''])[0];
          var sale = access.saleFromItem({
            listing_status: (selling.match(/<ListingStatus>([^<]*)<\/ListingStatus>/) || [])[1] || '',
            quantity_sold: (selling.match(/<QuantitySold>([^<]*)<\/QuantitySold>/) || [])[1] || '0',
            current_price: (selling.match(/<CurrentPrice[^>]*>([^<]*)<\/CurrentPrice>/) || [])[1] || '',
            end_time: (body.match(/<EndTime>([^<]*)<\/EndTime>/) || [])[1] || ''
          });
          sale.synced_at = new Date().toISOString();
          rec.sale = sale;
          if(sale.sold_price != null && rec.listing){
            access.appendFieldEdit(rec.listing, 'sold_price', rec.published_price, sale.sold_price, 'sale');
          }
          try { fs.writeFileSync(lp, JSON.stringify(rec, null, 2)); updated++; } catch(e){}
        }
        setTimeout(next, 150);
      });
    }
    next();
  });
}
setInterval(function(){ syncSoldPrices(function(){}); }, 24 * 60 * 60 * 1000);

var SELLER_SETTINGS_FILE = path.join(DATA_DIR, 'seller-settings.json');
var ACTIVE_LISTINGS_FILE = path.join(DATA_DIR, 'active-listings.json');
var ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
var MARKDOWN_FILE = path.join(DATA_DIR, 'markdown-drafts.json');
var SHIP_CHECK_FILE = path.join(DATA_DIR, 'ship-check.json');
var PACKAGE_AUDIT_FILE = path.join(DATA_DIR, 'package-audit.json');
var PROMOTED_FILE = path.join(DATA_DIR, 'promoted-report.json');
var PROFIT_ITEM_CACHE = path.join(DATA_DIR, 'profit-item-cache.json');
var OFFER_RUN_FILE = path.join(DATA_DIR, 'offer-run.json');
function readJsonFile(file, fallback){
  try { if(fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch(e){}
  return fallback;
}
function readSellerSettings(){
  return ops.normalizeSettings(readJsonFile(SELLER_SETTINGS_FILE, null), { min_threshold: MIN_THRESHOLD });
}
function writeSellerSettings(settings){
  var clean = ops.normalizeSettings(settings, { min_threshold: MIN_THRESHOLD });
  fs.writeFileSync(SELLER_SETTINGS_FILE, JSON.stringify(clean, null, 2));
  return clean;
}
function tokenMeta(){
  var t = readEbayTokens() || {};
  return { scope: t.scope || '', seller_ops_scopes: !!t.seller_ops_scopes };
}
function ebayJson(host, method, urlPath, token, bodyObj, opts, callback){
  if(typeof opts === 'function'){ callback = opts; opts = null; }
  opts = opts || {};
  var body = (bodyObj && method !== 'GET') ? JSON.stringify(bodyObj) : '';
  var scheme = opts.auth === 'IAF' ? 'IAF ' : 'Bearer ';
  var headers = { 'Authorization': scheme + token, 'Accept': 'application/json' };
  if(method !== 'GET' || body) headers['Content-Type'] = 'application/json';
  if(opts.headers) Object.keys(opts.headers).forEach(function(key){ headers[key] = opts.headers[key]; });
  if(body) headers['Content-Length'] = Buffer.byteLength(body);
  var req = https.request({ hostname: host, path: urlPath, method: method, headers: headers }, function(res){
    var chunks = [];
    res.on('data', function(c){ chunks.push(c); });
    res.on('end', function(){
      var buf = Buffer.concat(chunks);
      if(buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b){
        try { buf = require('zlib').gunzipSync(buf); } catch(e){}
      }
      var text = buf.toString('utf8');
      var parsed = text;
      if(text && (text.charAt(0) === '{' || text.charAt(0) === '[')){
        try { parsed = JSON.parse(text); } catch(e){ parsed = text; }
      }
      callback(null, res.statusCode, parsed, res.headers);
    });
  });
  req.on('error', function(e){ callback(e); });
  if(body) req.write(body);
  req.end();
}
function sellerClient(token){
  return {
    trading: function(name, xml, cb){ ebayTradingCall(name, xml, token, cb); },
    rest: function(spec, cb){
      var host = spec.host || 'api.ebay.com';
      if(EBAY_ENVIRONMENT === 'sandbox' && host === 'api.ebay.com') host = 'api.sandbox.ebay.com';
      ebayJson(host, spec.method || 'GET', spec.path, token, spec.method === 'GET' ? null : spec.body, { auth: spec.auth, headers: spec.headers }, cb);
    }
  };
}
function withSellerClient(cb){
  // Orders, payouts, Settings save, the weekly job, and the after-sale retry
  // all get their eBay client through here. One token file, one refresh.
  getEbayToken(function(err, token){
    if(err || !token){ cb(err || new Error('No eBay token on file. Reconnect eBay from the listings page.')); return; }
    cb(null, sellerClient(token));
  });
}
function rememberActiveItems(items){
  var prev = readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] });
  var known = {};
  (prev.items || []).forEach(function(item){ if(item.itemId) known[item.itemId] = item.originalPrice || item.price; });
  (items || []).forEach(function(item){
    item.originalPrice = known[item.itemId] || item.price;
    var folder = String(item.sku || '').split('-')[0];
    if(!/^\d+$/.test(folder)) return;
    try {
      var rec = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'items', folder, 'listing.json'), 'utf8'));
      var orig = rec.published_price || (rec.listing && rec.listing.ai_suggested_price);
      if(orig > 0) item.originalPrice = orig;
      if(rec.best_offer_accept_pct != null) item.best_offer_accept_pct = rec.best_offer_accept_pct;
    } catch(e){}
  });
  var saved = { at: new Date().toISOString(), items: items };
  try { fs.writeFileSync(ACTIVE_LISTINGS_FILE, JSON.stringify(saved, null, 2)); } catch(e){}
  return saved;
}
function schedulePriceRevise(record){
  if(!record || !record.ebay_item_id) return;
  withSellerClient(function(err, client){
    if(err) return;
    var settings = readSellerSettings();
    var cat = String(record.ebay_category_id || '');
    var blocked = cat && settings.unsupported_categories.indexOf(cat) >= 0;
    var quote = blocked ? null : ops.acceptPriceFor(record, settings);
    var bin = record.listing && record.listing.suggested_price;
    if(!(bin > 0)) return;
    var xml = ops.revisePriceXml(record.ebay_item_id, bin, quote ? quote.amount : 0, 'FixedPriceItem', blocked);
    client.trading('ReviseFixedPriceItem', xml, function(e, sc, body){
      if(!e && ops.bestOfferUnsupported(body)){
        if(cat && settings.unsupported_categories.indexOf(cat) < 0){
          settings.unsupported_categories.push(cat);
          try { writeSellerSettings(settings); } catch(w){}
        }
        client.trading('ReviseFixedPriceItem', ops.revisePriceXml(record.ebay_item_id, bin, 0, 'FixedPriceItem', true), function(){});
        return;
      }
      if(e) console.log('[OFFER] price revise failed for item ' + record.ebay_item_id);
    });
  });
}
function saveOfferStatus(run){
  try { fs.writeFileSync(OFFER_RUN_FILE, JSON.stringify(ops.publicOfferStatus(run), null, 2)); } catch(e){
    console.log('[OFFER] auto-accept: failed — could not save the status file');
  }
}
function recordOfferRun(client, result, run, cb){
  if(typeof run === 'function'){ cb = run; run = ops.beginOfferRun(); }
  run = run || ops.beginOfferRun();
  cb = cb || function(){};
  var waiting = (result.skipped || []).filter(function(row){ return row.kind === 'sale'; });
  function save(saleEnd){
    if(waiting.length) ops.attachSaleRetry(result.skipped, saleEnd, Date.now());
    ops.finishOfferRun(run, result, 'finished');
    saveOfferStatus(run);
    console.log(ops.offerRunLine(result));
    cb(null, run);
  }
  if(!waiting.length || !client){ save(''); return; }
  client.rest({
    host: 'api.ebay.com',
    method: 'GET',
    path: '/sell/marketing/v1/promotion?marketplace_id=EBAY_US&promotion_status=RUNNING&limit=200'
  }, function(err, status, body){
    if(err) console.log('[OFFER] auto-accept: failed — could not read the sale end date');
    var list = body && (body.promotions || []);
    save(ops.storeSaleEnd(list, Date.now()));
  });
}
function applyAutoAcceptAll(cb){
  cb = cb || function(){};
  var run = ops.beginOfferRun();
  saveOfferStatus(run);
  console.log('[OFFER] auto-accept run requested');
  withSellerClient(safeJob('[OFFER] save', function(err, client){
    if(err || !client){
      var message = (err && err.message) || 'eBay is not connected';
      console.log('[OFFER] auto-accept: failed — ' + message);
      run.state = 'failed';
      run.error = message;
      run.finished_at = new Date().toISOString();
      saveOfferStatus(run);
      cb(err || new Error(message));
      return;
    }
    ops.pullActiveListings(client, safeJob('[OFFER] save', function(e2, items){
      if(e2 || !items){
        var message = (e2 && e2.message) || 'could not read listings';
        console.log('[OFFER] auto-accept: failed — ' + message);
        run.state = 'failed';
        run.error = message;
        run.finished_at = new Date().toISOString();
        saveOfferStatus(run);
        cb(e2 || new Error(message));
        return;
      }
      run.state = 'running';
      run.total = items.length;
      saveOfferStatus(run);
      console.log(ops.offerStartLine(items.length));
      var settings = readSellerSettings();
      guardTradingBurst({ aggregate: items.length, revise: items.length }, function(block){
        if(block){
          run.state = 'failed';
          run.error = block.message;
          run.finished_at = new Date().toISOString();
          saveOfferStatus(run);
          console.log('[OFFER] auto-accept: failed — ' + block.message);
          cb(block);
          return;
        }
      ops.runBestOfferSync(items, settings, client, function(e3, result){
        if(e3 || !result){
          var message = (e3 && e3.message) || 'auto-accept stopped';
          console.log('[OFFER] auto-accept: failed — ' + message);
          run.state = 'failed';
          run.error = message;
          run.finished_at = new Date().toISOString();
          saveOfferStatus(run);
          cb(e3 || new Error(message));
          return;
        }
        result.items = items;
        if(result.usageLimit) run.error = result.error || tradingUsage.LIMIT_TEXT;
        settings.unsupported_categories = result.unsupported || [];
        try { writeSellerSettings(settings); } catch(w){ console.log('[OFFER] auto-accept: failed — could not save settings'); }
        try { rememberActiveItems(items); } catch(w){}
        recordOfferRun(client, result, run, function(){ cb(null, run); });
      }, function(snap){
        if(!snap || !snap.last) return;
        if(ops.advanceOfferRun(run, snap.last.ok ? { ok: true } : snap.last)){
          console.log(ops.offerProgressLine(snap.done, snap.total));
          saveOfferStatus(run);
        }
      });
      });
    }));
  }));
}
function retryDeferredOffers(){
  var run = readJsonFile(OFFER_RUN_FILE, null);
  if(!run || !(run.waiting || []).length) return;
  var due = run.waiting.filter(function(row){ return !row.retryAfter || Date.parse(row.retryAfter) <= Date.now(); });
  if(!due.length) return;
  withSellerClient(safeJob('[OFFER] retry', function(err, client){
    if(err || !client) return;
    ops.pullActiveListings(client, safeJob('[OFFER] retry', function(e2, items){
      if(e2 || !items) return;
      var want = {};
      due.forEach(function(row){ want[String(row.itemId)] = true; });
      var picked = items.filter(function(item){ return want[String(item.itemId)]; });
      if(!picked.length) return;
      guardTradingBurst({ aggregate: picked.length, revise: picked.length }, function(block){
        if(block) return;
      ops.runBestOfferSync(picked, readSellerSettings(), client, function(e3, result){
        if(e3 || !result) return;
        var notDue = (run.waiting || []).filter(function(row){ return !want[String(row.itemId)]; });
        result.skipped = (result.skipped || []).concat(notDue);
        recordOfferRun(client, result, function(){});
      });
      });
    }));
  }));
}
function syncOrdersQuiet(cb){
  cb = cb || function(){};
  withSellerClient(function(err, client){
    if(err){ cb(err); return; }
    ops.pullOrders(client, function(e2, result){
      if(e2){ cb(e2); return; }
      if(result && result.reconnect){ cb(null, result); return; }
      var prev = readJsonFile(ORDERS_FILE, { orders: [] });
      var merged = ops.mergeOrders(prev.orders, result.orders);
      var saved = { at: new Date().toISOString(), orders: merged };
      try { fs.writeFileSync(ORDERS_FILE, JSON.stringify(saved, null, 2)); } catch(w){}
      cb(null, saved);
    });
  });
}
function buildMarkdownNow(cb){
  withSellerClient(function(err, client){
    if(err){ cb(err); return; }
    ops.pullActiveListings(client, function(e2, items){
      if(e2){ cb(e2); return; }
      var savedItems = rememberActiveItems(items);
      ops.createMarkdownDrafts(client, savedItems.items, readSellerSettings(), Date.now(), function(e3, result){
        if(e3){ cb(e3); return; }
        if(!result.reconnect){
          try { fs.writeFileSync(MARKDOWN_FILE, JSON.stringify({ drafts: result.drafts, built_at: new Date().toISOString() }, null, 2)); } catch(w){}
        }
        cb(null, result);
      });
    });
  });
}
function safeJob(label, fn){
  return function(){
    try { return fn.apply(null, arguments); }
    catch(err){ console.log(label + ' — ' + (err && err.message ? err.message : err)); }
  };
}
function weeklySellerOps(){
  withSellerClient(safeJob('[OFFER] weekly', function(err, client){
    if(err || !client) return;
    ops.pullActiveListings(client, safeJob('[OFFER] weekly', function(e2, items){
      if(e2 || !items) return;
      var prevItems = readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] }).items || [];
      var oldPrice = {};
      prevItems.forEach(function(item){ oldPrice[item.itemId] = item.price; });
      var saved = rememberActiveItems(items);
      var changed = saved.items.filter(function(item){
        return oldPrice[item.itemId] != null && Math.abs(oldPrice[item.itemId] - item.price) >= 0.01;
      });
      if(changed.length){
        guardTradingBurst({ aggregate: changed.length, revise: changed.length }, function(block){
          if(block) return;
          ops.runBestOfferSync(changed, readSellerSettings(), client, function(){});
        });
      }
      var state = readJsonFile(MARKDOWN_FILE, { built_at: 0 });
      if(Date.now() - Date.parse(state.built_at || 0) > 6 * 86400000){
        ops.createMarkdownDrafts(client, saved.items, readSellerSettings(), Date.now(), function(e3, result){
          if(e3 || !result || result.reconnect) return;
          try { fs.writeFileSync(MARKDOWN_FILE, JSON.stringify({ drafts: result.drafts, built_at: new Date().toISOString() }, null, 2)); } catch(w){}
        });
      }
    }));
    var promo = readJsonFile(PROMOTED_FILE, {});
    var staleReport = promo.pending || (Date.now() - Date.parse(promo.at || 0) > 6 * 86400000);
    if(!staleReport) return;
    ops.pullPromoted(client, promo.pending ? promo : null, Date.now(), safeJob('[OFFER] weekly', function(e3, result){
      if(e3 || !result) return;
      try {
        fs.writeFileSync(PROMOTED_FILE, JSON.stringify({
          at: new Date().toISOString(), pending: !!result.pending, taskId: result.taskId || promo.taskId || '',
          suggestions: result.suggestions || promo.suggestions || [], reconnect: !!result.reconnect
        }, null, 2));
      } catch(w){}
    }));
  }));
}
setInterval(safeJob('[OFFER] orders', function(){ syncOrdersQuiet(function(){}); retryDeferredOffers(); }), 15 * 60 * 1000);
setInterval(safeJob('[OFFER] weekly', weeklySellerOps), 6 * 60 * 60 * 1000);
setTimeout(safeJob('[OFFER] orders', function(){ syncOrdersQuiet(function(){}); }), 2 * 60 * 1000);
setTimeout(safeJob('[OFFER] weekly', weeklySellerOps), 5 * 60 * 1000);
setInterval(safeJob('[CLEANUP]', maybeDailyCleanup), 60 * 60 * 1000);
setTimeout(safeJob('[CLEANUP]', maybeDailyCleanup), 15 * 60 * 1000);
function buddyAuth(req, res){
  var tok = access.backupTokenOk(req.headers.authorization || req.headers['x-backup-token'], process.env);
  if(!tok.ok){ sendJSON(res, tok.status, { error: tok.error }); return false; }
  return true;
}
var listingWriteQueues = {};
function withListingLock(sku, res, fn){
  var key = String(sku);
  if(!listingWriteQueues[key]) listingWriteQueues[key] = [];
  function start(){
    var released = false;
    function release(){
      if(released) return;
      released = true;
      listingWriteQueues[key].shift();
      if(listingWriteQueues[key].length) listingWriteQueues[key][0]();
      else delete listingWriteQueues[key];
    }
    res.once('finish', release);
    res.once('close', release);
    try { fn(); }
    catch(err){ release(); throw err; }
  }
  listingWriteQueues[key].push(start);
  if(listingWriteQueues[key].length === 1) start();
}
function listSafetySnapshots(){
  var dir = path.join(DATA_DIR, 'safety-snapshots');
  var files = [];
  try {
    fs.readdirSync(dir).forEach(function(name){
      if(!name || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return;
      var st;
      try { st = fs.statSync(path.join(dir, name)); } catch(e){ return; }
      if(!st.isFile()) return;
      files.push({ name: name, size: st.size, time: st.mtime.toISOString() });
    });
  } catch(e){}
  files.sort(function(a, b){ return a.time < b.time ? 1 : (a.time > b.time ? -1 : 0); });
  return files;
}
function resolvePreClearSnapshot(name){
  var base = path.basename(String(name || ''));
  if(!base || base !== String(name || '') || !/^pre-clear-\d+\.tar\.gz$/.test(base)) return '';
  var full = path.join(DATA_DIR, 'safety-snapshots', base);
  var st;
  try { st = fs.statSync(full); } catch(e){ return ''; }
  if(!st.isFile()) return '';
  return full;
}
var CLEANUP_STATE_FILE = path.join(DATA_DIR, 'cleanup-state.json');
var cleanupBusy = false;
function diskSpace(){
  var st = fs.statfsSync(DATA_DIR);
  var total = st.blocks * st.bsize;
  var free = st.bavail * st.bsize;
  var used = (st.blocks - st.bfree) * st.bsize;
  return { path: DATA_DIR, total: total, used: used, free: free };
}
function diskFolderReport(){
  var items = ops.directoryUsage(path.join(DATA_DIR, 'items'));
  var archive = ops.directoryUsage(path.join(DATA_DIR, 'archive'));
  var snaps = ops.directoryUsage(path.join(DATA_DIR, 'safety-snapshots'));
  return {
    items: { bytes: items.bytes, items: items.items },
    archive: { bytes: archive.bytes, items: archive.items },
    'safety-snapshots': { bytes: snaps.bytes, files: snaps.items }
  };
}
function itemPhotoDirs(){
  var found = [];
  function scan(root, bucket){
    var names;
    try { names = fs.readdirSync(root); } catch(e){ return; }
    names.forEach(function(name){
      if(!name || name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return;
      var dir = path.join(root, name);
      var st;
      try { st = fs.lstatSync(dir); } catch(e){ return; }
      if(st.isSymbolicLink() || !st.isDirectory()) return;
      var lp = path.join(dir, 'listing.json');
      if(!fs.existsSync(lp)) return;
      var rec;
      try { rec = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ return; }
      var sku = String(rec.sku || String(name).split('-')[0] || '');
      found.push({ bucket: bucket, dir: dir, file: lp, record: rec, sku: sku });
    });
  }
  scan(path.join(DATA_DIR, 'items'), 'items');
  scan(path.join(DATA_DIR, 'archive'), 'archive');
  return found;
}
function maybeDailyCleanup(){
  var state = readJsonFile(CLEANUP_STATE_FILE, {});
  var last = Date.parse(state.at || 0);
  if(last > 0 && (Date.now() - last) < 24 * 60 * 60 * 1000) return;
  runDiskCleanup(true, function(){});
}
function runDiskCleanup(apply, callback){
  if(cleanupBusy){ callback({ busy: true, apply: !!apply }); return; }
  cleanupBusy = true;
  var settings, dirs, snapPlan, photoDays, snapDays;
  try {
    settings = readSellerSettings();
    photoDays = settings.photo_keep_days;
    snapDays = settings.snapshot_keep_days;
    dirs = itemPhotoDirs();
    snapPlan = ops.planSnapshotCleanup(listSafetySnapshots(), Date.now(), snapDays);
  } catch(e){
    cleanupBusy = false;
    console.log('[CLEANUP] failed — ' + (e && e.message ? e.message : e));
    callback({ error: 'Could not read the disk' });
    return;
  }
  var now = Date.now();
  var rows = [];
  var i = 0;
  getEbayToken(function(tokenErr, token){
    var ebayToken = (!tokenErr && token) ? token : '';
    function finish(){
      var photoItems = 0, freeBytes = 0, removedSnaps = 0, pending = 0;
      rows.forEach(function(row){
        if(row.remove){ photoItems++; freeBytes += row.bytes || 0; }
        if(row.reason === 'eBay pictures were not confirmed') pending++;
      });
      if(apply){
        snapPlan.remove.forEach(function(name){
          if(!/^pre-clear-\d+\.tar\.gz$/.test(name)) return;
          var full = path.join(DATA_DIR, 'safety-snapshots', path.basename(name));
          try { fs.unlinkSync(full); removedSnaps++; } catch(e){}
        });
        if(!pending){
          try { fs.writeFileSync(CLEANUP_STATE_FILE, JSON.stringify({ at: new Date().toISOString() })); } catch(e){}
        }
        try { loadListings(); } catch(e){}
        console.log(ops.cleanupLogLine(photoItems, freeBytes, removedSnaps));
      }
      cleanupBusy = false;
      var usage = {}, space = { path: DATA_DIR };
      try { usage = diskFolderReport(); } catch(e){}
      try { space = diskSpace(); } catch(e){ space.error = 'statfs failed'; }
      var previewItems = rows.filter(function(row){ return row.willRemove; }).length;
      var previewBytes = rows.reduce(function(sum, row){ return sum + (row.willRemove ? (row.bytes || 0) : 0); }, 0);
      callback({
        apply: !!apply,
        busy: false,
        disk: space,
        folders: usage,
        itemCount: dirs.filter(function(entry){ return entry.bucket === 'items'; }).length,
        retention: { photo_keep_days: photoDays, snapshot_keep_days: snapDays },
        cleanup: {
          photos: rows,
          snapshots: { keep: snapPlan.keep, remove: snapPlan.remove },
          summary: {
            photoItems: apply ? photoItems : previewItems,
            freeBytes: apply ? freeBytes : previewBytes,
            snapshots: apply ? removedSnaps : snapPlan.remove.length
          }
        }
      });
    }
    function step(){
      if(i >= dirs.length){ finish(); return; }
      var entry = dirs[i++];
      var listed = ops.cleanHostedPhotos(entry.dir, false);
      var extraDir = entry.bucket === 'items' ? path.join(DATA_DIR, 'archive', entry.sku, 'removed-photos') : '';
      var extra = (extraDir && fs.existsSync(extraDir)) ? ops.cleanHostedPhotos(extraDir, false) : { bytes: 0, files: [] };
      var bytes = (listed.bytes || 0) + (extra.bytes || 0);
      var local = ops.planPhotoCleanup(entry.record, null, now, photoDays);
      var row = {
        sku: entry.sku, bucket: entry.bucket, itemId: local.itemId,
        files: (listed.files || []).concat(extra.files || []), bytes: bytes,
        remove: false, willRemove: false, reason: local.reason
      };
      if(!row.files.length){ row.reason = 'no local photos'; rows.push(row); step(); return; }
      if(!local.ask){ rows.push(row); step(); return; }
      if(!ebayToken){ row.reason = 'eBay pictures were not confirmed'; rows.push(row); step(); return; }
      var getXml = '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
        + local.itemId + '</ItemID></GetItemRequest>';
      ebayTradingCall('GetItem', getXml, ebayToken, function(gErr, gStatus, gBody){
        try {
          var pictures = gErr ? { kind: 'unread', hosted: 0 } : ops.classifyEbayPictures(gBody);
          var decision = ops.planPhotoCleanup(entry.record, pictures, now, photoDays);
          row.reason = decision.reason;
          row.willRemove = !!decision.remove;
          if(decision.remove && apply){
            var gone = ops.cleanHostedPhotos(entry.dir, true);
            var more = extraDir && fs.existsSync(extraDir) ? ops.cleanHostedPhotos(extraDir, true) : { removed: 0, bytes: 0 };
            var noted = ops.notePhotosCleaned(entry.record, (gone.removed || 0) + (more.removed || 0), (gone.bytes || 0) + (more.bytes || 0));
            fs.writeFileSync(entry.file, JSON.stringify(noted, null, 2));
            row.remove = true;
            row.bytes = noted.photos_cleaned_bytes;
            row.cleanedAt = noted.photos_cleaned_at;
          }
        } catch(e){
          row.reason = 'eBay pictures were not confirmed';
          console.log('[CLEANUP] SKU ' + entry.sku + ' — ' + (e && e.message ? e.message : e));
        }
        rows.push(row);
        setTimeout(step, 200);
      });
    }
    try { step(); }
    catch(e){
      console.log('[CLEANUP] failed — ' + (e && e.message ? e.message : e));
      cleanupBusy = false;
      callback({ error: 'Cleanup failed' });
    }
  });
}
function photoStemsForSku(sku, record){
  var dir = path.join(DATA_DIR, 'items', String(sku));
  if(!fs.existsSync(dir)) return [];
  var stems = (record && record.outputPhotos && record.outputPhotos.length) ? record.outputPhotos.slice() : [];
  if(!stems.length){
    try {
      fs.readdirSync(dir).forEach(function(name){
        var m = String(name).match(/^(photo_\d+)\.jpg$/i);
        if(m) stems.push(m[1]);
      });
    } catch(e){}
    stems.sort(function(a, b){ return parseInt(String(a).split('_')[1], 10) - parseInt(String(b).split('_')[1], 10); });
  }
  return stems.map(function(s){ return String(s).replace(/\.jpg$/i, ''); }).filter(function(s){
    return /^[a-z0-9_]+$/i.test(s) && fs.existsSync(path.join(dir, s + '.jpg'));
  });
}
function readSkuPhotoFiles(sku){
  var dir = path.join(DATA_DIR, 'items', String(sku));
  if(!/^\d+$/.test(String(sku)) || !fs.existsSync(dir)) return [];
  var names = [];
  try {
    fs.readdirSync(dir).forEach(function(name){
      if(/^(photo|test_photo)_\d+\.jpg$/i.test(name)) names.push(name);
    });
  } catch(e){}
  names.sort();
  return names.map(function(name){
    return { name: name, data: fs.readFileSync(path.join(dir, name)) };
  });
}
function sendPhotoZip(sku, res){
  var files = readSkuPhotoFiles(sku);
  if(!files.length){
    sendJSON(res, 404, { error: 'No photo files in items/' + sku });
    return;
  }
  var zip = ops.zipStored(files);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="sku-' + sku + '-photos.zip"',
    'Content-Length': zip.length,
    'Cache-Control': 'no-store'
  });
  res.end(zip);
}
function runPhotoRepair(apply, callback){
  var records = [];
  try { records = loadListings(); } catch(e){ records = []; }
  var bySku = {};
  records.forEach(function(rec){ if(rec && rec.sku != null) bySku[String(rec.sku)] = rec; });
  var skus = ops.photoRepairSkuList(records, Date.now());
  var results = [];
  var i = 0;
  var stopped = false;
  function markRest(){
    while(i < skus.length) results.push(ops.notTriedRows([skus[i++]])[0]);
  }
  function beginRepair(){
  getEbayToken(function(tokenErr, token){
    var ebayToken = (!tokenErr && token) ? token : '';
    function finish(){ callback({ apply: !!apply, results: results, usageLimit: stopped, error: stopped ? tradingUsage.LIMIT_TEXT : '' }); }
    function step(){
      if(stopped) return;
      if(i >= skus.length){ finish(); return; }
      var sku = skus[i++];
      var rec = bySku[sku] || null;
      var stems = photoStemsForSku(sku, rec);
      var row = { sku: sku, itemId: rec && rec.ebay_item_id ? String(rec.ebay_item_id) : '', photosOnDisk: stems, uploaded: 0, revised: false, missing: stems.length === 0 };
      function afterPictures(){
        if(!stems.length) row.note = 'No photo files in items/' + sku;
        else if(!row.itemId) row.note = 'Photos are on disk. No eBay item id is stored, so the live listing was not changed.';
        else if(!apply) row.note = 'Dry run. Add ?apply=1 to upload these photos and revise the listing.';
        if(!apply || !stems.length || !row.itemId){ results.push(row); step(); return; }
        if(!ebayToken){
          row.error = (tokenErr && tokenErr.message) || 'No eBay token on file. Reconnect eBay from the listings page.';
          results.push(row);
          step();
          return;
        }
        var hosted = row.ebayPictures && row.ebayPictures.hosted;
        if(hosted > 0 && row.ebayPictures.kind === 'ebay-hosted' && !ops.photoFlagReason(row.ebayPictures)){
          row.note = 'Already has eBay photos. Left unchanged.';
          results.push(row);
          step();
          return;
        }
        uploadAllPhotos({ outputPhotos: stems }, sku, ebayToken, function(upErr, urls){
          if(tradingUsage.isUsageLimit(upErr)){
            row.error = tradingUsage.LIMIT_TEXT;
            row.usageLimit = true;
            results.push(row);
            stopped = true;
            markRest();
            finish();
            return;
          }
          if(upErr || !urls || !urls.length){
            row.error = upErr ? upErr.message : 'Photos did not upload.';
            results.push(row);
            step();
            return;
          }
          row.uploaded = urls.length;
          ebayTradingCall('ReviseItem', ops.revisePicturesXml(row.itemId, urls), ebayToken, function(e2, status, body){
            if(tradingUsage.asLimit(e2, body)){
              row.error = tradingUsage.LIMIT_TEXT;
              row.usageLimit = true;
              results.push(row);
              stopped = true;
              markRest();
              finish();
              return;
            }
            var ack = (String(body || '').match(/<Ack>([^<]*)<\/Ack>/) || [])[1] || '';
            if(!e2 && (ack === 'Success' || ack === 'Warning')){
              row.revised = true;
              row.note = 'Photos only. Price and title were not changed.';
            } else {
              row.error = (String(body || '').match(/<ShortMessage>([^<]*)<\/ShortMessage>/) || [])[1] || (e2 && e2.message) || ('HTTP ' + status);
            }
            results.push(row);
            setTimeout(step, 200);
          });
        });
      }
      if(!row.itemId || !ebayToken){ afterPictures(); return; }
      var getXml = '<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>'
        + String(row.itemId).replace(/[^0-9]/g, '') + '</ItemID></GetItemRequest>';
      ebayTradingCall('GetItem', getXml, ebayToken, function(gErr, gStatus, gBody){
        if(tradingUsage.asLimit(gErr, gBody)){
          row.error = tradingUsage.LIMIT_TEXT;
          row.couldNotCheck = true;
          results.push(row);
          stopped = true;
          markRest();
          finish();
          return;
        }
        var outcome = ops.photoReadOutcome(gErr, gBody);
        if(outcome.couldNotCheck){
          row.ebayPictures = { kind: 'unread', count: 0, hosted: 0, urls: [] };
          row.couldNotCheck = true;
          row.note = 'Could not check this listing.';
          results.push(row);
          step();
          return;
        }
        row.ebayPictures = ops.classifyEbayPictures(gBody);
        afterPictures();
      });
    }
    step();
  });
  }
  if(apply && skus.length){
    ensureRoom({ aggregate: skus.length * 2, revise: skus.length }, function(_roomErr, gate){
      if(gate && gate.ok === false){
        callback({ apply: true, stopped: true, usageLimit: !!gate.usageLimit, error: gate.usageLimit ? tradingUsage.LIMIT_TEXT : gate.error, results: ops.notTriedRows(skus) });
        return;
      }
      beginRepair();
    });
    return;
  }
  beginRepair();
}
var conditionLookupState = { busy: false, stamps: [] };
function loadConditionSkuIndex(){
  var list = [];
  function add(sku, itemId){
    sku = String(sku || '').trim();
    itemId = String(itemId || '').replace(/\D/g, '');
    if(!sku && !itemId) return;
    list.push({ sku: sku, itemId: itemId });
  }
  try {
    var active = readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] });
    (active.items || []).forEach(function(item){ add(item.sku, item.itemId); });
  } catch(e){}
  function scan(root){
    var names;
    try { names = fs.readdirSync(root); } catch(e){ return; }
    names.forEach(function(name){
      if(!name || name.indexOf('..') >= 0 || name.indexOf('/') >= 0) return;
      var lp = path.join(root, name, 'listing.json');
      try {
        if(!fs.existsSync(lp)) return;
        var rec = JSON.parse(fs.readFileSync(lp, 'utf8'));
        var custom = rec.listing && rec.listing.custom_sku;
        add(custom || rec.sku || name, rec.ebay_item_id);
        if(custom) add(String(rec.sku || name), rec.ebay_item_id);
      } catch(e){}
    });
  }
  scan(path.join(DATA_DIR, 'items'));
  return list;
}
function resolveConditionTarget(query, candidates){
  var q = (conditionPolicy.parseLookupIds([query]) || [])[0] || '';
  if(!q) return { itemId: '', sku: '' };
  if(/^\d{10,15}$/.test(q)) return { itemId: q, sku: '' };
  var skuNum = q.match(/^(\d{1,6})(?:-[A-Za-z0-9]+)?$/);
  if(skuNum){
    try {
      var lp = path.join(DATA_DIR, 'items', skuNum[1], 'listing.json');
      if(fs.existsSync(lp)){
        var rec = JSON.parse(fs.readFileSync(lp, 'utf8'));
        var itemId = String(rec.ebay_item_id || '').replace(/\D/g, '');
        var custom = (rec.listing && rec.listing.custom_sku) ? String(rec.listing.custom_sku) : q;
        if(itemId) return { itemId: itemId, sku: custom };
        if(custom && custom.toLowerCase() !== q.toLowerCase()) return { itemId: '', sku: custom };
      }
    } catch(e){}
  }
  var pool = candidates || loadConditionSkuIndex();
  var hit = conditionPolicy.matchSkuPrefix(q, pool);
  if(hit && hit.ambiguous){
    return { itemId: '', sku: '', error: 'SKU ' + q + ' matches more than one listing: ' + hit.ambiguous.map(function(r){ return r.sku; }).join(', ') };
  }
  if(hit && hit.itemId) return { itemId: hit.itemId, sku: hit.sku || q };
  if(hit && hit.sku) return { itemId: '', sku: hit.sku };
  if(/^\d{1,6}$/.test(q)) return { itemId: '', sku: '', error: 'No stored listing matches SKU ' + q + '. eBay SKUs look like ' + q + '-G5, so the bare number is not sent.' };
  return { itemId: '', sku: q };
}
// Read ConditionID / title / untested-wording for the XRT eBay account only.
// GetItem is the only Trading call. Nothing here revises, ends, or relists.
function readListingConditions(queries, callback){
  var ids = conditionPolicy.parseLookupIds(queries);
  if(ids.length > conditionPolicy.LOOKUP_MAX){
    callback(new Error('Send at most ' + conditionPolicy.LOOKUP_MAX + ' item ids or SKUs at a time.'));
    return;
  }
  if(conditionLookupState.busy){
    callback(new Error('A condition lookup is already running. Try again in a moment.'));
    return;
  }
  var now = Date.now();
  conditionLookupState.stamps = conditionLookupState.stamps.filter(function(t){ return now - t < 60000; });
  if(conditionLookupState.stamps.length + ids.length > 80){
    callback(new Error('Too many eBay reads. Wait a minute and try again.'));
    return;
  }
  conditionLookupState.busy = true;
  getEbayToken(function(err, token){
    if(err || !token){
      conditionLookupState.busy = false;
      callback(new Error('eBay is not connected'));
      return;
    }
    var skuIndex = loadConditionSkuIndex();
    conditionPolicy.runReadOnlyLookup(ids, {
      gapMs: 250,
      resolve: function(q){ return resolveConditionTarget(q, skuIndex); },
      getItem: function(xml, cb){
        conditionLookupState.stamps.push(Date.now());
        ebayTradingCall('GetItem', xml, token, function(callErr, status, body){ cb(callErr, body); });
      },
      delay: function(ms, fn){ setTimeout(fn, ms); }
    }, function(lookupErr, result){
      conditionLookupState.busy = false;
      callback(lookupErr, result);
    });
  });
}

// ---- Revise listing text (admin only) ----
// Title, ConditionDescription, and Description only. See xrt-text-revise.js.
var TEXT_REVISE_STATE = path.join(DATA_DIR, 'text-revise-state.json');
var TEXT_REVISE_LOG = path.join(DATA_DIR, 'text-revise-log.json');
var TEXT_REVISE_LIVE = path.join(DATA_DIR, 'text-revise-live.json');
var TEXT_REVISE_CACHE_MS = 6 * 60 * 60 * 1000;
var TEXT_REVISE_FRESH_MS = 24 * 60 * 60 * 1000;
var textReviseBusy = false;
var textReviseState = readTextReviseState();

function readTextReviseState(){
  var s = readJsonFile(TEXT_REVISE_STATE, null);
  if(!s || typeof s !== 'object') s = {};
  if(!s.staged || typeof s.staged !== 'object') s.staged = {};
  if(s.preview && s.preview.status === 'reading'){
    s.preview.status = 'error';
    s.preview.error = 'The app restarted while reading. Start the preview again.';
  }
  if(s.job && s.job.status === 'running'){
    s.job.status = 'stopped-restart';
    s.job.message = 'The app restarted. Tap Resume to send the rest.';
  }
  return s;
}
function saveTextReviseState(){
  try { fs.writeFileSync(TEXT_REVISE_STATE, JSON.stringify(textReviseState)); }
  catch(e){ console.log('[TEXT-REVISE] could not save state: ' + e.message); }
}
function appendTextReviseLog(entry){
  var log = readJsonFile(TEXT_REVISE_LOG, []);
  if(!Array.isArray(log)) log = [];
  log.push(entry);
  log = textRevisePolicy.trimLog(log);
  try { fs.writeFileSync(TEXT_REVISE_LOG, JSON.stringify(log)); }
  catch(e){ console.log('[TEXT-REVISE] could not write the log: ' + e.message); }
}
function textReviseDigits(v){ return String(v == null ? '' : v).replace(/\D/g, ''); }
function textReviseContexts(){
  var byItem = {};
  var dir = path.join(DATA_DIR, 'items');
  try {
    fs.readdirSync(dir).forEach(function(name){
      var rec = readListingFile(name);
      var id = rec ? textReviseDigits(rec.ebay_item_id) : '';
      if(id) byItem[id] = { meta: rec.meta || {}, sku: rec.sku || name };
    });
  } catch(e){}
  (readRefreshQueue().queue || []).forEach(function(e){
    var id = textReviseDigits(e && e.ebay_item_id);
    if(!id || e.status !== 'posted' || !e.original) return;
    byItem[id] = byItem[id] || {};
    byItem[id].prior = { title: e.original.title || '', description_html: e.original.description_html || '' };
  });
  return byItem;
}
// Item numbers for a scope. Named scopes accept item numbers and SKUs.
function textReviseResolve(query){
  var tokens = String(query || '').split(/[\s,;]+/).map(function(t){ return t.trim(); }).filter(Boolean);
  var active = readJsonFile(ACTIVE_LISTINGS_FILE, null);
  var rows = (active && Array.isArray(active.items)) ? active.items : [];
  var ids = [];
  var missing = [];
  tokens.forEach(function(tok){
    var id = '';
    if(/^\d{9,14}$/.test(tok)) id = tok;
    else {
      var low = tok.toLowerCase();
      for(var i = 0; i < rows.length && !id; i++){
        if(String(rows[i].sku || '').toLowerCase() === low) id = String(rows[i].itemId);
      }
      if(!id){
        try {
          fs.readdirSync(path.join(DATA_DIR, 'items')).forEach(function(name){
            if(id) return;
            var rec = readListingFile(name);
            if(rec && rec.ebay_item_id && (String(rec.sku || name).toLowerCase() === low || String(name).toLowerCase() === low)) id = textReviseDigits(rec.ebay_item_id);
          });
        } catch(e){}
      }
    }
    if(id){ if(ids.indexOf(id) < 0) ids.push(id); }
    else missing.push(tok);
  });
  return { ids: ids, missing: missing };
}
function textReviseRowLite(row){
  var lite = JSON.parse(JSON.stringify(row));
  lite.before.description = '';
  lite.after.description = '';
  return lite;
}
function textReviseFindRow(itemId){
  var id = textReviseDigits(itemId);
  var p = textReviseState.preview;
  var rows = (p && p.rows) || [];
  for(var i = 0; i < rows.length; i++){ if(rows[i].itemId === id) return { row: rows[i], at: p.builtAt }; }
  var s = textReviseState.staged[id];
  if(s) return { row: s, at: s.stagedAt };
  return null;
}
function textReviseJobView(job){
  if(!job) return null;
  var out = JSON.parse(JSON.stringify(job));
  out.counts = textRevisePolicy.jobCounts(job);
  out.canResume = textRevisePolicy.canResume(job).ok && !textReviseBusy;
  if(job.resetAt){
    try { out.resetAtLocal = new Date(job.resetAt).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }) + ' PT'; } catch(e){}
  }
  out.rows = out.rows.map(function(r){
    return { itemId: r.itemId, sku: r.sku, status: r.status, error: r.error, verified: r.verified, at: r.at };
  });
  return out;
}
function textReviseStateView(){
  var p = textReviseState.preview;
  var view = { protectedNote: textRevisePolicy.PROTECTED_NOTE, tradingCalls: tradingUsage.countForDay(Date.now()) };
  if(p){
    view.preview = {
      id: p.id, status: p.status, scope: p.scope, total: p.total, done: p.done, cached: p.cached || 0,
      builtAt: p.builtAt, error: p.error || '', resetAt: p.resetAt || '', counts: p.counts || null,
      skipped: p.skipped || [], rows: (p.rows || []).map(textReviseRowLite)
    };
  }
  view.job = textReviseJobView(textReviseState.job);
  view.staged = {};
  Object.keys(textReviseState.staged || {}).forEach(function(id){ view.staged[id] = textReviseState.staged[id]; });
  return view;
}
function textReviseReadOne(itemId, token, cb){
  ebayTradingCall('GetItem', conditionPolicy.getItemReadXml({ itemId: itemId }), token, function(err, status, body){
    var limit = tradingUsage.asLimit(err, body);
    if(limit){ cb(limit, null); return; }
    var live = conditionFix.parseLiveItem(body, err);
    if(!live.itemId) live.itemId = itemId;
    cb(null, live);
  });
}
function startTextRevisePreview(ids, opts, callback){
  opts = opts || {};
  if(textReviseBusy){ callback(new Error('Another read or send is running. Wait for it to finish.')); return; }
  if(!ids.length){ callback(new Error('No listings to read.')); return; }
  var cache = readJsonFile(TEXT_REVISE_LIVE, {});
  if(!cache || typeof cache !== 'object') cache = {};
  var now = Date.now();
  var needRead = ids.filter(function(id){ return opts.refresh || !cache[id] || (now - (cache[id].at || 0)) > TEXT_REVISE_CACHE_MS; });
  var reserve = Math.max(0, parseInt(opts.reserve, 10) || 0);
  ensureRoom({ aggregate: needRead.length + reserve }, function(_e, gate){
    if(gate && gate.ok === false){ callback(new Error(gate.error || tradingUsage.NOT_ENOUGH_TEXT)); return; }
    function begin(token){
      textReviseBusy = true;
      var preview = { id: 'pv' + now.toString(36), status: 'reading', scope: opts.scope || '', total: ids.length, done: 0, cached: ids.length - needRead.length, startedAt: new Date(now).toISOString(), builtAt: '', rows: [], skipped: [], counts: null, error: '', resetAt: '' };
      textReviseState.preview = preview;
      saveTextReviseState();
      callback(null, { started: true, total: ids.length, toRead: needRead.length });
      var lives = [];
      var i = 0;
      function finish(status, errText, resetAt){
        var contexts = textReviseContexts();
        var plan = textRevisePolicy.buildPlan(lives, function(l){
          var c = contexts[textReviseDigits(l.itemId)] || {};
          return { sku: l.sku, meta: c.meta, prior: c.prior };
        });
        preview.rows = plan.rows;
        preview.skipped = plan.skipped.concat(opts.missing ? opts.missing.map(function(t){ return { itemId: '', sku: t, reason: 'Not found in the active listings.' }; }) : []);
        preview.counts = plan.counts;
        preview.status = status;
        preview.error = errText || '';
        preview.resetAt = resetAt || '';
        preview.builtAt = new Date().toISOString();
        try { fs.writeFileSync(TEXT_REVISE_LIVE, JSON.stringify(cache)); } catch(e){}
        saveTextReviseState();
        textReviseBusy = false;
        console.log('[TEXT-REVISE] preview ' + status + ': ' + lives.length + ' read, ' + plan.rows.length + ' would change');
      }
      function next(){
        if(i >= ids.length){ finish('ready'); return; }
        var id = ids[i++];
        var hit = cache[id];
        if(!opts.refresh && hit && (Date.now() - (hit.at || 0)) <= TEXT_REVISE_CACHE_MS){
          lives.push(hit.live); preview.done += 1; setImmediate(next); return;
        }
        textReviseReadOne(id, token, function(err, live){
          if(err){
            preview.done = i - 1;
            finish('stopped-518', tradingUsage.LIMIT_TEXT, err.resetAt || '');
            return;
          }
          preview.done += 1;
          if(!live.error) cache[id] = { at: Date.now(), live: live };
          lives.push(live);
          if(preview.done % 10 === 0) saveTextReviseState();
          setTimeout(next, textRevisePolicy.READ_PACE_MS);
        });
      }
      next();
    }
    if(!needRead.length){ begin(''); return; }
    getEbayToken(function(err, token){
      if(err || !token){ callback(new Error('eBay is not connected')); return; }
      begin(token);
    });
  });
}
function readOneTextReviseListing(query, callback){
  var found = textReviseResolve(query);
  if(!found.ids.length){ callback(new Error('Could not find ' + (found.missing[0] || 'that listing') + ' in the active listings. Type the item number.')); return; }
  if(textReviseBusy){ callback(new Error('Another read or send is running. Wait for it to finish.')); return; }
  var halted = tradingUsage.currentHalt(Date.now());
  if(halted){ callback(new Error(tradingUsage.LIMIT_TEXT)); return; }
  getEbayToken(function(err, token){
    if(err || !token){ callback(new Error('eBay is not connected')); return; }
    textReviseReadOne(found.ids[0], token, function(limitErr, live){
      if(limitErr){ callback(new Error(tradingUsage.LIMIT_TEXT)); return; }
      if(live.error){ callback(new Error('eBay would not show that listing. ' + live.error)); return; }
      if(live.listingStatus && live.listingStatus !== 'Active'){ callback(new Error('That listing is not active (' + live.listingStatus + ').')); return; }
      var contexts = textReviseContexts();
      var c = contexts[textReviseDigits(live.itemId)] || {};
      var row = textRevisePolicy.planRow(live, { sku: live.sku, meta: c.meta, prior: c.prior, forceRow: true });
      row.group = row.blocked ? 'blocked' : 'manual';
      row.checked = !row.blocked;
      row.stagedAt = new Date().toISOString();
      textReviseState.staged[row.itemId] = row;
      var keys = Object.keys(textReviseState.staged);
      if(keys.length > 20) delete textReviseState.staged[keys[0]];
      saveTextReviseState();
      callback(null, row);
    });
  });
}
function updateRecordsAfterTextRevise(row, by){
  var at = new Date().toISOString();
  var out = { item: false, queue: 0, active: false };
  try {
    fs.readdirSync(path.join(DATA_DIR, 'items')).forEach(function(name){
      var rec = readListingFile(name);
      if(rec && textReviseDigits(rec.ebay_item_id) === row.itemId){
        textRevisePolicy.applyToListingRecord(rec, row.fields, by, at);
        writeListingFile(name, rec);
        out.item = true;
      }
    });
  } catch(e){ console.log('[TEXT-REVISE] item record: ' + e.message); }
  try {
    var q = readRefreshQueue();
    var changed = false;
    (q.queue || []).forEach(function(e){
      if(e && e.status === 'posted' && textReviseDigits(e.ebay_item_id) === row.itemId){
        textRevisePolicy.applyToQueueEntry(e, row.fields, by, at);
        changed = true;
        out.queue += 1;
      }
    });
    if(changed) writeRefreshQueue(q);
  } catch(e){ console.log('[TEXT-REVISE] queue entry: ' + e.message); }
  try {
    var active = readJsonFile(ACTIVE_LISTINGS_FILE, null);
    if(active && textRevisePolicy.applyToActiveList(active, row.itemId, row.fields.title)){
      fs.writeFileSync(ACTIVE_LISTINGS_FILE, JSON.stringify(active));
      out.active = true;
    }
  } catch(e){}
  return out;
}
function textReviseDeps(){
  return {
    limitText: tradingUsage.LIMIT_TEXT,
    halted: function(){ return tradingUsage.currentHalt(Date.now()); },
    asLimit: function(err, body){ return tradingUsage.asLimit(err, body); },
    send: function(row, cb){
      getEbayToken(function(tErr, token){
        if(tErr || !token){ var e = new Error('eBay is not connected'); e.noToken = true; cb(e, 0, ''); return; }
        ebayTradingCall('ReviseFixedPriceItem', textRevisePolicy.reviseXml(row.itemId, row.fields), token, cb);
      });
    },
    readBack: function(row, cb){
      getEbayToken(function(tErr, token){
        if(tErr || !token){ cb(new Error('eBay is not connected')); return; }
        textReviseReadOne(row.itemId, token, function(rErr, live){ cb(rErr, live); });
      });
    },
    updateRecords: function(row, by){ return updateRecordsAfterTextRevise(row, by); },
    log: function(entry){
      appendTextReviseLog(entry);
      console.log('[TEXT-REVISE] SKU ' + entry.sku + ' Item ' + entry.itemId + (entry.ok ? ' revised' : ' not changed: ' + entry.error));
    },
    save: saveTextReviseState
  };
}
function runTextReviseJob(){
  var job = textReviseState.job;
  textRevisePolicy.step(job, textReviseDeps(), function(delay){
    if(delay == null){
      textReviseBusy = false;
      if(job) console.log('[TEXT-REVISE] job ' + job.id + ' ' + job.status);
      return;
    }
    setTimeout(runTextReviseJob, delay);
  });
}
function startTextReviseJob(body, callback){
  body = body || {};
  if(textReviseBusy || (textReviseState.job && textReviseState.job.status === 'running')){ callback(new Error('A read or send is already running.'), 409); return; }
  if(String(body.confirm || '') !== textRevisePolicy.CONFIRM_WORD){ callback(new Error('Type ' + textRevisePolicy.CONFIRM_WORD + ' to confirm.'), 400); return; }
  var name = String(body.name || '').replace(/[^\w .'-]/g, '').trim().slice(0, 60);
  if(!name){ callback(new Error('Type your name so the log shows who did it.'), 400); return; }
  var items = Array.isArray(body.items) ? body.items : [];
  if(!items.length){ callback(new Error('Check at least one listing.'), 400); return; }
  if(items.length > 500){ callback(new Error('That is too many at once.'), 400); return; }
  var rows = [];
  var seen = {};
  for(var i = 0; i < items.length; i++){
    var it = items[i] || {};
    var id = textReviseDigits(it.itemId);
    if(!id || seen[id]) continue;
    seen[id] = 1;
    var hit = textReviseFindRow(id);
    if(!hit){ callback(new Error('Item ' + id + ' is not in the preview. Build the preview again.'), 400); return; }
    var row = hit.row;
    if(row.blocked || textRevisePolicy.isProtectedSku(row.sku)){ callback(new Error('SKU ' + row.sku + ' is blocked and is never changed from this page.'), 403); return; }
    var at = Date.parse(hit.at || '');
    if(!isFinite(at) || (Date.now() - at) > TEXT_REVISE_FRESH_MS){ callback(new Error('The preview for SKU ' + row.sku + ' is more than 24 hours old. Build it again.'), 409); return; }
    var fields = textRevisePolicy.fieldsToSend(row.before, row.after, row.sendCondition);
    ['title', 'conditionDescription', 'description'].forEach(function(k){
      if(typeof it[k] === 'string'){
        if(it[k] === row.before[k]) delete fields[k];
        else fields[k] = it[k];
      }
    });
    if(!row.sendCondition && fields.conditionDescription !== undefined){ callback(new Error('SKU ' + row.sku + ' is a New listing. eBay keeps no condition description on it.'), 400); return; }
    var bad = textRevisePolicy.validateFields(fields, row);
    if(bad){ callback(new Error('SKU ' + row.sku + ': ' + bad), 400); return; }
    var edited = ['title', 'conditionDescription', 'description'].some(function(k){ return typeof it[k] === 'string' && it[k] !== row.after[k]; });
    rows.push({ itemId: id, sku: row.sku, title: row.title, fields: fields, before: row.before, edited: edited, group: row.group });
  }
  if(!rows.length){ callback(new Error('Nothing to send.'), 400); return; }
  var verify = body.verify === true;
  var reserve = Math.max(0, parseInt(body.reserve, 10) || 0);
  ensureRoom({ aggregate: rows.length * (verify ? 2 : 1) + reserve, revise: rows.length }, function(_e, gate){
    if(gate && gate.ok === false){ callback(new Error(gate.error || tradingUsage.NOT_ENOUGH_TEXT), 409); return; }
    var job = textRevisePolicy.newJob({ by: name + ' (admin)', verify: verify, reserve: reserve, rows: rows });
    job.status = 'running';
    textReviseState.job = job;
    textReviseBusy = true;
    saveTextReviseState();
    console.log('[TEXT-REVISE] job ' + job.id + ' started by ' + job.by + ': ' + rows.length + ' listings');
    callback(null, 200, { ok: true, jobId: job.id, queued: rows.length });
    setTimeout(runTextReviseJob, 50);
  });
}
function handleTextReviseRoute(req, res, pathOnly, query){
  var isPage = req.method === 'GET' && pathOnly === '/revise-text';
  var isApi = /^\/api\/text-revise\//.test(pathOnly);
  if(!isPage && !isApi) return false;
  if(req.xrtRole !== 'admin'){ sendJSON(res, 403, { error: 'Kendall (admin) has to approve listing revisions.' }); return true; }
  if(isPage){
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(textRevisePolicy.pageHtml());
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/text-revise/state'){
    sendJSON(res, 200, textReviseStateView());
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/text-revise/row'){
    var hit = textReviseFindRow(query.itemId);
    if(!hit){ sendJSON(res, 404, { error: 'That listing is not in the preview.' }); return true; }
    sendJSON(res, 200, { row: hit.row });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/text-revise/log'){
    var log = readJsonFile(TEXT_REVISE_LOG, []);
    if(!Array.isArray(log)) log = [];
    if(String(query.full || '') === '1'){
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="text-revise-log.json"' });
      res.end(JSON.stringify(log, null, 2));
      return true;
    }
    var limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 40));
    sendJSON(res, 200, { entries: log.slice(-limit).reverse() });
    return true;
  }
  if(req.method !== 'POST'){ sendJSON(res, 405, { error: 'Use POST.' }); return true; }
  parseBody(req, function(err, body){
    if(err || !body){ sendJSON(res, 400, { error: 'Bad request' }); return; }
    if(pathOnly === '/api/text-revise/preview'){
      var scope = String(body.scope || '');
      var ids = [];
      var missing = [];
      if(scope === 'seed'){ ids = textRevisePolicy.seedItems().map(function(s){ return s.itemId; }); }
      else if(scope === 'all'){
        var active = readJsonFile(ACTIVE_LISTINGS_FILE, null);
        ids = ((active && active.items) || []).map(function(r){ return String(r.itemId); }).filter(Boolean);
        if(!ids.length){ sendJSON(res, 200, { error: 'The app has no list of active listings yet. Open Stale stock and tap Refresh from eBay first.' }); return; }
      } else if(scope === 'named'){
        var found = textReviseResolve(body.query);
        ids = found.ids; missing = found.missing;
        if(!ids.length){ sendJSON(res, 200, { error: 'Could not find ' + (missing[0] || 'those listings') + '. Type item numbers if the SKU is not in the active list.' }); return; }
      } else { sendJSON(res, 400, { error: 'Choose what to preview.' }); return; }
      startTextRevisePreview(ids, { scope: scope, missing: missing, refresh: body.refresh === true, reserve: body.reserve }, function(pErr, started){
        if(pErr){ sendJSON(res, 200, { error: pErr.message }); return; }
        sendJSON(res, 200, started);
      });
      return;
    }
    if(pathOnly === '/api/text-revise/single'){
      readOneTextReviseListing(body.query, function(sErr, row){
        if(sErr){ sendJSON(res, 200, { error: sErr.message }); return; }
        sendJSON(res, 200, { row: row });
      });
      return;
    }
    if(pathOnly === '/api/text-revise/apply'){
      startTextReviseJob(body, function(aErr, code, out){
        if(aErr){ sendJSON(res, typeof code === 'number' ? code : 400, { error: aErr.message }); return; }
        sendJSON(res, code || 200, out);
      });
      return;
    }
    if(pathOnly === '/api/text-revise/resume'){
      var job = textReviseState.job;
      var can = textRevisePolicy.canResume(job, Date.now());
      if(!can.ok || textReviseBusy){ sendJSON(res, 200, { error: can.error || 'It is still running.' }); return; }
      if(tradingUsage.currentHalt(Date.now())){ sendJSON(res, 200, { error: tradingUsage.LIMIT_TEXT }); return; }
      ensureRoom({ aggregate: textRevisePolicy.pendingRows(job).length * (job.verify ? 2 : 1) + (job.reserve || 0), revise: textRevisePolicy.pendingRows(job).length }, function(_e, gate){
        if(gate && gate.ok === false){ sendJSON(res, 200, { error: gate.error || tradingUsage.NOT_ENOUGH_TEXT }); return; }
        job.status = 'running';
        job.message = '';
        textReviseBusy = true;
        saveTextReviseState();
        console.log('[TEXT-REVISE] job ' + job.id + ' resumed');
        sendJSON(res, 200, { ok: true });
        setTimeout(runTextReviseJob, 50);
      });
      return;
    }
    if(pathOnly === '/api/text-revise/stop'){
      var j = textReviseState.job;
      if(!j || j.status !== 'running'){ sendJSON(res, 200, { error: 'Nothing is running.' }); return; }
      j.stopRequested = true;
      saveTextReviseState();
      sendJSON(res, 200, { ok: true });
      return;
    }
    sendJSON(res, 404, { error: 'Not found' });
  });
  return true;
}

var conditionFixBusy = false;
var CONDITION_FIX_LOG = path.join(DATA_DIR, 'condition-fix-log.json');
function conditionFixApplyAllowed(req){
  return !!(req && req.xrtRole === 'admin');
}
function logConditionFix(row){
  var line = '[CONDITION-FIX] SKU ' + (row.sku || '') + ' Item ' + (row.itemId || '') + (row.ok ? ' revised (' + (row.call || 'ReviseItem') + ')' : ' failed: ' + (row.error || 'eBay did not accept it'));
  console.log(line);
  var log = [];
  try { log = JSON.parse(fs.readFileSync(CONDITION_FIX_LOG, 'utf8')); } catch(e){ log = []; }
  if(!Array.isArray(log)) log = [];
  log.push({ at: new Date().toISOString(), sku: row.sku || '', itemId: row.itemId || '', ok: !!row.ok, call: row.call || '', error: row.error || '' });
  if(log.length > 200) log = log.slice(log.length - 200);
  try { fs.writeFileSync(CONDITION_FIX_LOG, JSON.stringify(log, null, 2)); } catch(e){}
}
// Read-only. GetItem and GetCategoryFeatures only. Never revises.
// The Metadata API is not on this eBay key, so a category with no Trading
// ConditionValues is reported as unread instead of calling that API.
function readConditionFixPreview(callback, opts){
  opts = opts || {};
  if(!opts.hold && conditionFixBusy){ callback(new Error('A condition fix is already running. Try again in a moment.')); return; }
  if(!opts.hold) conditionFixBusy = true;
  var catalog = conditionFix.plans();
  getEbayToken(function(err, token){
    if(err || !token){ if(!opts.hold) conditionFixBusy = false; callback(new Error('eBay is not connected')); return; }
    var i = 0;
    var lives = [];
    function nextItem(){
      if(i >= catalog.length){ loadCategories(); return; }
      var plan = catalog[i++];
      var xml = conditionPolicy.getItemReadXml({ itemId: plan.itemId });
      ebayTradingCall('GetItem', xml, token, function(callErr, status, body){
        lives.push({ plan: plan, live: conditionFix.parseLiveItem(body, callErr) });
        setTimeout(nextItem, 250);
      });
    }
    function loadCategories(){
      var ids = [];
      lives.forEach(function(row){
        var id = row.live && row.live.categoryId;
        if(id && ids.indexOf(id) < 0) ids.push(id);
      });
      var map = {};
      var checked = {};
      var lookupNote = {};
      var j = 0;
      function finish(){
        var fixLog = [];
        try { fixLog = JSON.parse(fs.readFileSync(CONDITION_FIX_LOG, 'utf8')); } catch(e){ fixLog = []; }
        if(!Array.isArray(fixLog)) fixLog = [];
        var items = lives.map(function(row){
          var cat = row.live && row.live.categoryId;
          var info = cat ? map[cat] : null;
          var ids = info && Array.isArray(info.ids) ? info.ids : null;
          return conditionFix.buildPreview(row.plan, row.live, {
            validConditions: ids && ids.length ? ids : null,
            validConditionsChecked: !!(cat && checked[cat]),
            conditionsDisabled: !!(info && info.disabled),
            lookupNote: cat ? (lookupNote[cat] || '') : '',
            fixLog: fixLog
          });
        });
        if(!opts.hold) conditionFixBusy = false;
        callback(null, conditionFix.summarize(items));
      }
      function nextCat(){
        if(j >= ids.length){ finish(); return; }
        var id = ids[j++];
        getCategoryFeatures(id, token, function(cErr, feat){
          var idsFromTrading = (!cErr && feat && feat.conditions && feat.conditions.length) ? feat.conditions : [];
          if(feat && feat.conditionEnabled === false){
            checked[id] = true;
            map[id] = { ids: [], disabled: true };
            lookupNote[id] = 'eBay says this category does not use item conditions.';
            setTimeout(nextCat, 200);
            return;
          }
          checked[id] = true;
          if(idsFromTrading.length){
            map[id] = { ids: idsFromTrading, disabled: false };
          } else {
            map[id] = { ids: [], disabled: false };
            lookupNote[id] = 'GetCategoryFeatures returned no ConditionValues for this category.';
          }
          setTimeout(nextCat, 200);
        });
      }
      nextCat();
    }
    nextItem();
  });
}
function applyApprovedConditionFixes(body, callback){
  if(conditionFixBusy){ callback(new Error('A condition fix is already running. Try again in a moment.')); return; }
  conditionFixBusy = true;
  body = body || {};
  var wantAll = body.all === true;
  var wantIds = {};
  if(!wantAll){
    var raw = body.itemIds || body.itemId || [];
    if(!Array.isArray(raw)) raw = [raw];
    raw.forEach(function(id){ var n = String(id || '').replace(/\D/g, ''); if(n) wantIds[n] = 1; });
    if(!Object.keys(wantIds).length){ conditionFixBusy = false; callback(new Error('Choose a listing to approve.')); return; }
  }
  readConditionFixPreview(function(err, preview){
    if(err){ conditionFixBusy = false; callback(err); return; }
    var chosen = (preview.items || []).filter(function(row){
      if(!row.sendable) return false;
      if(conditionFix.isProtectedSku(row.sku)) return false;
      return wantAll || !!wantIds[String(row.itemId)];
    });
    if(!chosen.length){
      conditionFixBusy = false;
      callback(null, { revised: 0, failed: 0, results: [], note: 'Nothing ready to send.' });
      return;
    }
    getEbayToken(function(tErr, token){
      if(tErr || !token){ conditionFixBusy = false; callback(new Error('eBay is not connected')); return; }
      var results = [];
      var n = 0;
      function finish(){
        conditionFixBusy = false;
        var revised = results.filter(function(r){ return r.ok; }).length;
        callback(null, { revised: revised, failed: results.length - revised, results: results });
      }
      function step(){
        if(n >= chosen.length){ finish(); return; }
        var row = chosen[n++];
        sendRevise(token, row, false, function(result){
          results.push(result);
          logConditionFix(result);
          setTimeout(step, 300);
        });
      }
      step();
    });
  }, { hold: true });
  function sendRevise(token, row, triedFixed, done){
    var call = triedFixed ? 'ReviseFixedPriceItem' : 'ReviseItem';
    var xml = conditionFix.reviseXml(call, row.itemId, row.proposed, row.current);
    ebayTradingCall(call, xml, token, function(callErr, status, resp){
      var ack = (String(resp || '').match(/<Ack>([^<]*)<\/Ack>/) || [])[1] || '';
      var ok = !callErr && (ack === 'Success' || ack === 'Warning');
      if(!ok && !triedFixed && /fixed price|ReviseFixedPriceItem|21919067/i.test(String(resp || '') + (callErr ? callErr.message : ''))){
        sendRevise(token, row, true, done);
        return;
      }
      var message = '';
      if(!ok){
        message = (String(resp || '').match(/<LongMessage>([^<]*)<\/LongMessage>/) || [])[1]
          || (String(resp || '').match(/<ShortMessage>([^<]*)<\/ShortMessage>/) || [])[1]
          || (callErr && callErr.message)
          || ('HTTP ' + status);
      }
      done({ sku: row.sku, itemId: row.itemId, ok: ok, call: call, error: message });
    });
  }
}
var shipCheckBusy = false;
function localShipRecords(){
  var map = {};
  var names;
  try { names = fs.readdirSync(path.join(DATA_DIR, 'items')); } catch(e){ return map; }
  names.forEach(function(name){
    if(!name || name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return;
    var rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'items', name, 'listing.json'), 'utf8')); } catch(e){ return; }
    var itemId = String(rec.ebay_item_id || '').replace(/\D/g, '');
    var sku = String(rec.sku || name).split('-')[0];
    if(itemId) map[itemId] = rec;
    if(sku) map['sku:' + sku] = rec;
  });
  return map;
}
function sendShipCheck(res, query, role, asJson){
  function finish(result){
    result = result || { readOnly: true, wrote: false, items: [], error: 'Could not read listings' };
    if(asJson){ sendJSON(res, 200, result); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ops.shipCheckPageHtml(result, role || ''));
  }
  if(shipCheckBusy){
    finish({ readOnly: true, wrote: false, items: [], error: 'A shipping check is already running.' });
    return;
  }
  shipCheckBusy = true;
  withSellerClient(function(err, client){
    if(err || !client){
      shipCheckBusy = false;
      finish({ readOnly: true, wrote: false, items: [], error: 'eBay is not connected' });
      return;
    }
    ops.pullShipCheck(client, {
      zip: (query && query.zip) || process.env.XRT_SHIP_CHECK_ZIP,
      records: localShipRecords()
    }, function(e2, result){
      shipCheckBusy = false;
      if(e2 || !result){
        finish({ readOnly: true, wrote: false, items: [], error: 'Could not read listings' });
        return;
      }
      try { fs.writeFileSync(SHIP_CHECK_FILE, JSON.stringify(result, null, 2)); } catch(w){}
      finish(result);
    });
  });
}
var packageAuditJob = { running: false, result: null };
(function loadSavedPackageAudit(){
  var saved = readJsonFile(PACKAGE_AUDIT_FILE, null);
  if(saved && saved.finishedAt) packageAuditJob.result = saved;
})();
function savePackageAuditResult(){
  if(!packageAuditJob || !packageAuditJob.result) return;
  try { fs.writeFileSync(PACKAGE_AUDIT_FILE, JSON.stringify(packageAuditJob.result)); } catch(e){}
}
function startPackageAudit(){
  if(packageAuditJob && packageAuditJob.running){
    return ops.packageAuditJobStart(packageAuditJob, Date.now()).body;
  }
  if(!ebayStatus().connected){
    return { readOnly: true, wrote: false, started: false, status: 'idle', error: 'eBay is not connected' };
  }
  var begun = ops.packageAuditJobStart(packageAuditJob || {}, Date.now());
  packageAuditJob = begun.job;
  var id = packageAuditJob.id;
  withSellerClient(function(err, client){
    function fail(message){
      if(!packageAuditJob || packageAuditJob.id !== id || !packageAuditJob.running) return;
      packageAuditJob = ops.packageAuditJobFinish(packageAuditJob, { items: [], count: 0, flagged: 0, error: message }, Date.now());
      savePackageAuditResult();
    }
    if(err || !client){ fail(err && err.message ? err.message : 'eBay is not connected'); return; }
    ops.pullPackageAudit(client, {
      pauseMs: 250,
      records: localShipRecords(),
      appPackage: appPackageFromRecord,
      onProgress: function(p){
        if(!packageAuditJob || packageAuditJob.id !== id || !packageAuditJob.running) return;
        ops.packageAuditJobProgress(packageAuditJob, p.done, p.total);
      }
    }, function(e2, report){
      if(!packageAuditJob || packageAuditJob.id !== id) return;
      if(e2 || !report) report = { items: [], count: 0, flagged: 0, error: (e2 && e2.message) || 'Could not read listings' };
      packageAuditJob = ops.packageAuditJobFinish(packageAuditJob, report, Date.now());
      savePackageAuditResult();
    });
  });
  return begun.body;
}
function appPackageFromRecord(record){
  record = record || {};
  try { ensureEnteredMeasure(record); } catch(e){}
  var pkg = effectivePackage(record);
  var mp = record.manual_package || {};
  var scaleLb = parseFloat(record.scale_lbs) || 0;
  var scaleOz = parseFloat(record.scale_oz) || 0;
  if(!(scaleLb > 0) && !(scaleOz > 0)){
    var tier = record.shipping_tier || (record.meta && record.meta.shipping_tier) || {};
    scaleLb = parseFloat(tier.rawLbs) || 0;
    scaleOz = parseFloat(tier.rawOz) || 0;
  }
  var overrideBox = '';
  if((parseFloat(mp.length) || 0) > 0 && (parseFloat(mp.width) || 0) > 0 && (parseFloat(mp.height) || 0) > 0){
    overrideBox = formatBoxTriple(mp.length, mp.width, mp.height);
  }
  return {
    sku: String(record.sku || (record.listing && record.listing.custom_sku) || ''),
    box: pkg.boxSize || '',
    length: pkg.length || 0,
    width: pkg.width || 0,
    height: pkg.height || 0,
    weightLb: (pkg.lbs == null ? 0 : (pkg.lbs || 0)) + ((pkg.oz || 0) / 16),
    weightLbs: pkg.lbs == null ? 0 : pkg.lbs,
    weightOz: pkg.oz == null ? 0 : pkg.oz,
    policyName: pkg.policyName || '',
    overrideLbs: parseFloat(mp.lbs) || 0,
    overrideOz: parseFloat(mp.oz) || 0,
    overrideBox: overrideBox,
    scaleLbs: scaleLb,
    scaleOz: scaleOz
  };
}
function sendPackageAuditCsv(res, report){
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="package-audit.csv"',
    'Cache-Control': 'no-store'
  });
  res.end(ops.packageAuditCsv(report || { items: [], error: 'No audit has finished yet.' }));
}
function sendPackageAudit(res, query, asCsv){
  var view = ops.packageAuditJobView(packageAuditJob);
  if(view.status === 'running'){
    sendJSON(res, 200, view);
    return;
  }
  if(asCsv){
    sendPackageAuditCsv(res, view.status === 'finished' ? view : { items: [], error: view.error || 'No audit has finished yet.' });
    return;
  }
  sendJSON(res, 200, view);
}
var profitBusy = false;
function loadProfitListings(){
  var rows = [];
  var names;
  try { names = fs.readdirSync(path.join(DATA_DIR, 'items')); } catch(e){ return rows; }
  names.forEach(function(name){
    if(!name || name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return;
    var rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'items', name, 'listing.json'), 'utf8')); } catch(e){ return; }
    rows.push(profit.listingFromRecord(rec));
  });
  return rows;
}
function sendProfitReport(res, query, role, asJson){
  function finish(report){
    report = report || profit.buildProfitReport({ query: query, ebayError: 'Could not build the report' });
    if(asJson){ sendJSON(res, 200, report); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(profit.pageHtml(report, role || ''));
  }
  if(profitBusy){
    finish(profit.buildProfitReport({ query: query, ebayError: 'A profit check is already running. Wait a minute and open it again.' }));
    return;
  }
  var settings = readSellerSettings();
  var savedActive = readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] });
  var local = {
    query: query,
    listings: loadProfitListings(),
    hours: profit.hoursMap(readJsonFile(path.join(DATA_DIR, 'reese-hours.json'), { days: {} })),
    suppliesPerOrder: settings.supplies_per_order,
    promoted: readJsonFile(PROMOTED_FILE, {}),
    activeItems: savedActive.items || [],
    activeAt: savedActive.at || ''
  };
  profitBusy = true;
  withSellerClient(function(err, client){
    if(err || !client){
      profitBusy = false;
      finish(profit.buildProfitReport(Object.assign({ ebayError: 'eBay is not connected' }, local)));
      return;
    }
    var period = profit.profitPeriod(query, Date.now());
    profit.pullSources(client, period, { financesHost: ops.financesHost(EBAY_ENVIRONMENT) }, function(pullErr, pulled){
      if(pullErr){
        profitBusy = false;
        finish(profit.buildProfitReport(Object.assign({ ebayError: pullErr.message || 'Could not read eBay' }, local)));
        return;
      }
      var cache = readJsonFile(PROFIT_ITEM_CACHE, { items: {} });
      if(!cache.items || typeof cache.items !== 'object') cache.items = {};
      var known = [];
      Object.keys(cache.items).forEach(function(id){
        var row = cache.items[id];
        if(row && row.category && row.startTime) known.push(row);
      });
      var ids = profit.itemIdsToRead(
        pulled && pulled.orders && pulled.orders.rows,
        local.listings,
        pulled && pulled.returns && pulled.returns.members,
        local.promoted,
        known
      );
      profit.pullItemFacts(client, ids, { pauseMs: 80 }, function(fErr, factResult){
        var freshFacts = (factResult && factResult.facts) || [];
        freshFacts.forEach(function(row){
          if(!row || !row.itemId || !row.category || !row.startTime || row.error) return;
          cache.items[row.itemId] = { itemId: row.itemId, category: row.category, categoryId: row.categoryId || '', startTime: row.startTime };
        });
        try { fs.writeFileSync(PROFIT_ITEM_CACHE, JSON.stringify(cache)); } catch(w){}
        var failedFacts = freshFacts.filter(function(row){ return row && row.error; }).length;
        var factNote = '';
        if(fErr) factNote = 'Some item categories could not be read.';
        else if(factResult && factResult.truncated) factNote = 'Some sold items were not looked up, so a few categories or listing dates may still be missing.';
        else if(failedFacts) factNote = failedFacts + ' item' + (failedFacts === 1 ? '' : 's') + ' did not return a category from eBay.';
        ops.pullActiveListings(client, function(aErr, items){
          profitBusy = false;
          var fresh = !aErr && Array.isArray(items);
          finish(profit.buildProfitReport(Object.assign({}, local, {
            period: period,
            pulled: pulled || {},
            itemFacts: known.concat(freshFacts),
            itemFactNote: factNote,
            activeItems: fresh ? items : local.activeItems,
            activeFresh: fresh,
            activeError: aErr ? (aErr.message || 'Could not read active listings') : ''
          })));
        });
      });
    });
  });
}
function savePromotedReport(prev, result){
  prev = prev || {};
  result = result || {};
  var sameTask = result.pending && prev.pending && prev.taskId && prev.taskId === result.taskId && prev.at;
  var freshRows = !!(result.suggestions && result.suggestions.length) && !result.pending;
  var keptPrevious = !freshRows && !!(prev.suggestions && prev.suggestions.length);
  var window = ops.reportTaskBody(Date.now());
  var saved = {
    at: sameTask ? prev.at : new Date().toISOString(),
    reportAt: freshRows ? new Date().toISOString() : (prev.reportAt || (keptPrevious ? (prev.at || '') : '')),
    dateFrom: result.dateFrom || prev.dateFrom || window.dateFrom,
    dateTo: result.dateTo || prev.dateTo || window.dateTo,
    pending: !!result.pending,
    previous: !!result.pending && keptPrevious,
    failed: !!result.failed,
    numbersMissing: result.numbersMissing != null ? !!result.numbersMissing : !!prev.numbersMissing,
    taskId: result.taskId || (result.pending ? (prev.taskId || '') : ''),
    suggestions: freshRows ? result.suggestions : ((result.suggestions && result.suggestions.length) ? result.suggestions : (prev.suggestions || [])),
    note: result.note || ''
  };
  try { fs.writeFileSync(PROMOTED_FILE, JSON.stringify(saved, null, 2)); } catch(w){}
  return saved;
}
var photoScan = null;
function newPhotoJobId(){
  return 'photo-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1000);
}
function finishPhotoJob(job, result){
  result = result || {};
  job.status = 'done';
  job.checked = result.checked || 0;
  job.done = job.total || result.checked || job.done || 0;
  job.total = job.total || job.done || 0;
  job.flagged = ops.describePhotoFlags(result.flagged || [], photoFlagLookup);
  job.unchecked = result.unchecked || [];
  job.error = result.error || '';
  job.usageLimit = !!result.usageLimit;
  job.readOnly = true;
  job.wrote = false;
  job.dryRun = true;
  console.log('[PHOTO] check done ' + (job.done || 0) + '/' + (job.total || 0) + ' flagged ' + (job.flagged || []).length + ' unchecked ' + (job.unchecked || []).length + (job.error ? (' ' + job.error) : ''));
}
function runPhotoScan(job, client, opts){
  opts = opts || {};
  opts.onProgress = function(snap){
    job.done = snap.done || 0;
    job.total = snap.total || 0;
    job.checked = snap.done || 0;
    job.flagged = ops.describePhotoFlags(snap.flagged || [], photoFlagLookup);
    job.unchecked = snap.unchecked || [];
  };
  opts.room = function(need, done){
    ensureRoom({ aggregate: need }, function(_err, gate){
      done(gate && gate.ok === false ? (gate.error || tradingUsage.NOT_ENOUGH_TEXT) : '');
    });
  };
  ops.pullPhotoCheck(client, function(err, result){
    if(err && !result){
      finishPhotoJob(job, { error: (err && err.message) || 'Could not read listings', flagged: [], unchecked: [] });
    } else {
      finishPhotoJob(job, result || {});
    }
    if(typeof opts.onDone === 'function') opts.onDone(job);
  }, opts);
}
function photoQuerySkus(query){
  return String((query && query.skus) || '').split(/[,\s]+/).map(function(s){ return s.trim(); }).filter(Boolean);
}
function startPhotoScan(query){
  var claim = ops.claimPhotoScan(photoScan, newPhotoJobId());
  if(!claim.started) return claim;
  photoScan = claim.job;
  var all = !!(query && (query.all === '1' || query.all === 'true'));
  var opts = { all: all, days: all ? 0 : 14, skus: photoQuerySkus(query) };
  withSellerClient(function(err, client){
    if(err || !client){
      finishPhotoJob(photoScan, { error: 'eBay is not connected', flagged: [], unchecked: [] });
      return;
    }
    ensureRoom({ aggregate: 2 }, function(_err, gate){
      if(gate && gate.ok === false){
        finishPhotoJob(photoScan, { error: gate.error, usageLimit: !!gate.usageLimit, flagged: [], unchecked: [] });
        return;
      }
      runPhotoScan(photoScan, client, opts);
    });
  });
  return claim;
}
function photoFlagLookup(row){
  var sku = String((row && row.sku) || '').split('-')[0];
  var rec = loadSkuRecord(sku);
  var sold = !!(rec && rec.sale && (rec.sale.sold_price != null || parseInt(rec.sale.quantity_sold, 10) > 0));
  return {
    record: rec,
    itemId: (rec && rec.ebay_item_id) || (row && row.itemId) || '',
    sold: sold,
    photosOnDisk: photoStemsForSku(sku, rec).length
  };
}
function loadSkuRecord(sku){
  var folder = String(sku || '').split('-')[0];
  if(!/^\d+$/.test(folder)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'items', folder, 'listing.json'), 'utf8')); } catch(e){ return null; }
}
function repairRowFromRecord(sku, rec, live){
  var folder = String(sku || '').split('-')[0];
  var stems = photoStemsForSku(folder, rec);
  var soldLocal = !!(rec && rec.sale && (rec.sale.sold_price != null || parseInt(rec.sale.quantity_sold, 10) > 0));
  var status = (live && live.listingStatus) || '';
  var soldLive = !!(live && (live.quantitySold > 0 && String(status).toUpperCase() !== 'ACTIVE' || /completed|ended/i.test(status)));
  return {
    sku: String(sku || ''),
    record: rec,
    itemId: (rec && rec.ebay_item_id) || (live && live.itemId) || '',
    title: (live && live.title) || (rec && rec.listing && rec.listing.title) || '',
    listingStatus: (soldLocal || soldLive) ? 'Completed' : (status || ''),
    sold: soldLocal || soldLive,
    photosOnDisk: stems.length
  };
}
function planNamedPhotoRepair(skus, cb){
  var rows = [];
  var i = 0;
  getEbayToken(function(err, token){
    function next(){
      if(i >= skus.length){
        cb(null, { readOnly: true, wrote: false, dryRun: true, plan: ops.planPictureRepair(rows) });
        return;
      }
      var sku = skus[i++];
      var rec = loadSkuRecord(sku);
      var itemId = rec && String(rec.ebay_item_id || '').replace(/\D/g, '');
      if(err || !token || !itemId){ rows.push(repairRowFromRecord(sku, rec, null)); next(); return; }
      ebayTradingCall('GetItem', ops.photoCheckItemXml(itemId), token, function(e2, status, xml){
        var outcome = ops.photoReadOutcome(e2, xml);
        if(outcome.usageLimit){
          var hit = repairRowFromRecord(sku, rec, null);
          hit.couldNotCheck = true;
          hit.pictures = { kind: 'unread', count: 0, hosted: 0 };
          rows.push(hit);
          while(i < skus.length){
            var leftSku = skus[i++];
            var left = repairRowFromRecord(leftSku, loadSkuRecord(leftSku), null);
            left.couldNotCheck = true;
            left.notTried = true;
            left.pictures = { kind: 'unread', count: 0, hosted: 0 };
            rows.push(left);
          }
          cb(tradingUsage.asLimit(e2, xml), { readOnly: true, wrote: false, dryRun: true, usageLimit: true, error: tradingUsage.LIMIT_TEXT, plan: ops.planPictureRepair(rows) });
          return;
        }
        var live = outcome.couldNotCheck ? null : outcome.parsed;
        var row = repairRowFromRecord(sku, rec, live);
        if(outcome.couldNotCheck){
          row.couldNotCheck = true;
          row.pictures = { kind: 'unread', count: 0, hosted: 0 };
        } else {
          var pics = live && live.pictures;
          row.pictures = pics ? { kind: pics.kind, count: pics.count, hosted: pics.hosted } : { kind: 'unread', count: 0, hosted: 0 };
        }
        rows.push(row);
        next();
      });
    }
    next();
  });
}
function applyNamedPhotoRepair(plan, token, cb){
  var reviseCount = (plan || []).filter(function(row){ return row && row.wouldRevisePictures; }).length;
  console.log('[PHOTO] repair batch ' + reviseCount + ' to revise');
  ops.runPhotoRepairBatch(plan, {
    stems: function(sku){ return photoStemsForSku(String(sku).split('-')[0], loadSkuRecord(sku)); },
    upload: function(sku, stem, done){ uploadPhotoToEbay(String(sku).split('-')[0], stem, token, done); },
    revise: function(itemId, urls, done){
      var decision = ops.pictureRepairAfterUploads((urls || []).map(function(url){ return { ok: true, url: url }; }));
      if(!decision.revise){
        done(new Error(decision.error || 'Photos were not changed.'), 0, '');
        return;
      }
      ebayTradingCall('ReviseItem', ops.revisePicturesXml(itemId, decision.urls), token, done);
    }
  }, function(err, out){
    cb(err, (out && out.results) || []);
  });
}
// Admin only. Reads the listing and the account's return policies, then
// revises the return profile alone. dryRun defaults to true.
function setListingReturnPolicy(body, callback){
  var requested = body || {};
  var dryRun = requested.dryRun !== false;
  getEbayToken(function(err, token){
    if(err || !token){
      callback({ ok: false, wrote: false, dryRun: dryRun, error: 'eBay is not connected' });
      return;
    }
    returnPolicy.setReturnPolicy(requested, {
      getItem: function(xml, cb){
        ebayTradingCall('GetItem', xml, token, function(callErr, status, resp){ cb(callErr, resp); });
      },
      listPolicies: function(cb){
        ebayCall('GET', '/sell/account/v1/return_policy?marketplace_id=EBAY_US', null, function(callErr, status, resp){
          if(callErr){ cb(callErr); return; }
          if(!(status >= 200 && status < 300)){ cb(new Error('Could not read return policies.')); return; }
          cb(null, (resp && resp.returnPolicies) || []);
        });
      },
      revise: function(xml, callName, cb){
        ebayTradingCall(callName, xml, token, cb);
      }
    }, function(runErr, result){
      if(runErr){ callback({ ok: false, wrote: false, dryRun: dryRun, error: runErr.message || 'Could not set the return policy.' }); return; }
      callback(result);
    });
  });
}
var revenueCache = null;
function handleSellerOps(req, res){
  var pathOnly = req.url.split('?')[0];
  var query = require('url').parse(req.url, true).query;
  if(req.method === 'GET' && /^\/api\/ops\/photos\/\d+$/.test(pathOnly)){
    if(!buddyAuth(req, res)) return true;
    sendPhotoZip(pathOnly.split('/')[4], res);
    return true;
  }
  if(req.method === 'GET' && /^\/photos\/\d+$/.test(pathOnly)){
    sendPhotoZip(pathOnly.split('/')[2], res);
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/repair-photos'){
    if(!buddyAuth(req, res)) return true;
    runPhotoRepair(query.apply === '1', function(result){ sendJSON(res, 200, result); });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/disk'){
    if(!buddyAuth(req, res)) return true;
    runDiskCleanup(query.apply === '1', function(result){ sendJSON(res, 200, result || { error: 'Cleanup failed' }); });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/snapshots'){
    if(!buddyAuth(req, res)) return true;
    sendJSON(res, 200, { files: listSafetySnapshots() });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/snapshots/restore'){
    if(!buddyAuth(req, res)) return true;
    var snapPath = resolvePreClearSnapshot(query.name);
    if(!snapPath){ sendJSON(res, 404, { error: 'Snapshot not found. Use a pre-clear-*.tar.gz name from /api/ops/snapshots.' }); return true; }
    var snapStat = fs.statSync(snapPath);
    var snapName = path.basename(snapPath);
    try {
      var skuList = String(query.skus || '').split(/[,\s]+/).map(function(s){ return String(s || '').trim(); }).filter(Boolean);
      if(query.apply === '1'){
        if(!skuList.length){
          sendJSON(res, 400, { readOnly: true, wrote: false, error: 'Name the SKUs to restore, for example skus=3092,3093,3094.' });
          return true;
        }
        var restored = ops.restoreSnapshot(snapPath, path.join(DATA_DIR, 'items'), skuList);
        try { loadListings(); } catch(e){}
        console.log('[SNAPSHOT] restored SKUs ' + restored.restored.join(',') + ' from ' + snapName);
        sendJSON(res, 200, {
          apply: true, wrote: true, name: snapName, size: snapStat.size, time: snapStat.mtime.toISOString(),
          restored: restored.restored, skipped: restored.skipped || [], hidden: true, skus: restored.skus
        });
      } else {
        var dry = ops.inspectSnapshot(snapPath);
        sendJSON(res, 200, {
          apply: false, readOnly: true, wrote: false, name: snapName, size: snapStat.size, time: snapStat.mtime.toISOString(), skus: dry.skus,
          note: 'Dry run. Lists every SKU in the snapshot. Add &apply=1&skus=3092,3093,3094 to restore only those folders. Existing photo files are not overwritten.'
        });
      }
    } catch(e){
      console.log('[SNAPSHOT] could not read ' + snapName);
      sendJSON(res, 500, { error: 'Could not read that snapshot.' });
    }
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/repair-photos'){
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { success:false, error:'Bad request' }); return; }
      if(access.roleForPin(body.pin, process.env) !== 'admin'){
        sendJSON(res, 403, { success:false, error:'Enter Kendall\'s PIN to repair photos.' });
        return;
      }
      runPhotoRepair(body.apply !== false, function(result){ sendJSON(res, 200, result); });
    });
    return true;
  }
  if(pathOnly === '/api/ops/ship-check'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
      return true;
    }
    sendShipCheck(res, query, '', true);
    return true;
  }
  if(pathOnly === '/api/ops/package-audit'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET' && req.method !== 'POST'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
      return true;
    }
    if(req.method === 'POST' || query.start === '1'){
      sendJSON(res, 200, startPackageAudit());
      return true;
    }
    sendPackageAudit(res, query, query.format === 'csv');
    return true;
  }
  if(pathOnly === '/api/package-audit'){
    if(req.method === 'POST'){
      sendJSON(res, 200, startPackageAudit());
      return true;
    }
    if(req.method === 'GET'){
      sendJSON(res, 200, ops.packageAuditJobView(packageAuditJob));
      return true;
    }
    sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
    return true;
  }
  if(pathOnly === '/api/ops/ebay-usage'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
      return true;
    }
    function sendUsage(){
      var snap = tradingUsage.liveRules(Date.now());
      sendJSON(res, 200, {
        readOnly: true,
        wrote: false,
        day: tradingUsage.pacificDay(Date.now()),
        tradingCalls: tradingUsage.countForDay(Date.now()),
        resetAt: tradingUsage.nextPacificMidnight(Date.now()).toISOString(),
        rules: tradingUsage.publicRules(snap)
      });
    }
    if(!ebayStatus().connected){ sendUsage(); return true; }
    tradingUsage.readRules(function(done){
      getEbayToken(function(err, token){
        if(err || !token){ done(err || new Error('no token')); return; }
        ebayTradingCall('GetApiAccessRules', tradingUsage.rulesRequestXml(), token, function(e, status, xml){
          if(e || !xml){ done(e || new Error('no rules')); return; }
          done(null, xml);
        });
      });
    }, Date.now(), function(){ sendUsage(); });
    return true;
  }
  if(pathOnly === '/api/ops/photo-check'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
      return true;
    }
    var named = String(query.skus || '').split(/[,\s]+/).map(function(s){ return s.trim(); }).filter(Boolean);
    if(named.length){
      planNamedPhotoRepair(named, function(err, plan){
        var body = plan || { readOnly: true, wrote: false, dryRun: true, error: err && err.message, plan: [] };
        if(err && tradingUsage.isUsageLimit(err)){
          body.readOnly = true;
          body.wrote = false;
          body.dryRun = true;
          body.usageLimit = true;
          body.error = tradingUsage.LIMIT_TEXT;
        }
        sendJSON(res, 200, body);
      });
      return true;
    }
    if(query.job || (photoScan && photoScan.status === 'running')){
      sendJSON(res, 200, ops.photoJobView(photoScan));
      return true;
    }
    var opsClaim = ops.claimPhotoScan(photoScan, 'ops-' + Date.now());
    if(!opsClaim.started){
      sendJSON(res, 200, ops.photoJobView(opsClaim.job));
      return true;
    }
    photoScan = opsClaim.job;
    withSellerClient(function(err, client){
      if(err || !client){
        finishPhotoJob(photoScan, { error: 'eBay is not connected', flagged: [], unchecked: [] });
        sendJSON(res, 200, ops.photoJobView(photoScan));
        return;
      }
      var allListings = query.all === '1';
      runPhotoScan(photoScan, client, {
        all: allListings,
        days: allListings ? 0 : 14,
        skus: [],
        onDone: function(job){ sendJSON(res, 200, ops.photoJobView(job)); }
      });
    });
    return true;
  }
  if(pathOnly === '/api/photo-repair'){
    if(req.method !== 'POST'){
      sendJSON(res, 405, { wrote: false, error: "Photo repair is a POST with Kendall's PIN." });
      return true;
    }
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { success: false, error: 'Bad request' }); return; }
      if(access.roleForPin(body.pin, process.env) !== 'admin'){
        sendJSON(res, 403, { success: false, error: "Enter Kendall's PIN to replace listing photos." });
        return;
      }
      var named = body.skus || body.sku || [];
      if(!Array.isArray(named)) named = String(named).split(/[,\s]+/);
      named = named.map(function(s){ return String(s || '').trim(); }).filter(Boolean);
      if(!named.length){ sendJSON(res, 400, { success: false, error: 'Name the SKUs to repair.' }); return; }
      ensureRoom({ aggregate: named.length * 2, revise: named.length }, function(_roomErr, gate){
        if(gate && gate.ok === false){
          sendJSON(res, 200, {
            success: false,
            wrote: false,
            dryRun: body.apply !== true,
            stopped: true,
            usageLimit: !!gate.usageLimit,
            error: gate.usageLimit ? tradingUsage.LIMIT_TEXT : gate.error,
            results: ops.notTriedRows(named)
          });
          return;
        }
      planNamedPhotoRepair(named, function(pErr, plan){
        if(pErr && tradingUsage.isUsageLimit(pErr)){
          sendJSON(res, 200, {
            success: false,
            wrote: false,
            dryRun: body.apply !== true,
            usageLimit: true,
            error: tradingUsage.LIMIT_TEXT,
            results: ops.notTriedRows(named),
            plan: plan && plan.plan
          });
          return;
        }
        if(body.apply !== true){
          sendJSON(res, 200, plan || { readOnly: true, wrote: false, dryRun: true, plan: [] });
          return;
        }
        getEbayToken(function(tErr, token){
          if(tErr || !token){ sendJSON(res, 200, { success: false, error: 'eBay is not connected', plan: plan && plan.plan }); return; }
          applyNamedPhotoRepair((plan && plan.plan) || [], token, function(aErr, out){
            var results = Array.isArray(out) ? out : ((out && out.results) || []);
            var usageLimit = !!(out && out.usageLimit) || tradingUsage.isUsageLimit(aErr);
            var intended = results.filter(function(row){ return row && !row.skip && !row.notTried; });
            var revisedCount = intended.filter(function(row){ return row.revised === true; }).length;
            var success = !aErr && !usageLimit && intended.length > 0 && revisedCount === intended.length;
            sendJSON(res, 200, {
              success: success,
              wrote: revisedCount > 0,
              dryRun: false,
              revised: revisedCount,
              usageLimit: usageLimit,
              results: results,
              error: usageLimit ? tradingUsage.LIMIT_TEXT : (success ? '' : ((aErr && aErr.message) || (out && out.error) || 'Photos were not changed.'))
            });
          });
        });
      });
      });
    });
    return true;
  }
  if(pathOnly === '/api/ops/profit-checks'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This report only reads.' });
      return true;
    }
    sendProfitReport(res, query, '', true);
    return true;
  }
  if(pathOnly === '/api/ops/revenue-mtd'){
    // Read-only month-to-date revenue (sales + buyer shipping) for the finance
    // app. Its own narrow token (XRT_REVENUE_TOKEN); the Buddy backup token works too.
    var revHeader = req.headers.authorization || req.headers['x-backup-token'];
    var revAuth = access.revenueTokenOk(revHeader, process.env);
    if(!revAuth.ok && access.backupTokenOk(revHeader, process.env).ok) revAuth = { ok: true };
    if(!revAuth.ok){ sendJSON(res, revAuth.status, { error: revAuth.error }); return true; }
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This report only reads.' });
      return true;
    }
    var revNow = Date.now();
    if(revenueCache && revNow - revenueCache.at < 10 * 60 * 1000){
      sendJSON(res, 200, Object.assign({ success: true, readOnly: true, cached: true }, revenueCache.body));
      return true;
    }
    withSellerClient(function(err, client){
      if(err || !client){ sendJSON(res, 200, { success: false, readOnly: true, error: 'eBay is not connected' }); return; }
      var revPeriod = profit.monthToDatePeriod(revNow);
      profit.pullOrdersForPeriod(client, revPeriod, function(e2, pulledOrders){
        if(e2 || !pulledOrders || pulledOrders.failed){ sendJSON(res, 200, { success: false, readOnly: true, error: 'Could not read eBay orders' }); return; }
        var body = profit.revenueMonthToDate(pulledOrders.rows, revPeriod, revNow);
        body.truncated = !!pulledOrders.truncated;
        revenueCache = { at: revNow, body: body };
        sendJSON(res, 200, Object.assign({ success: true, readOnly: true, cached: false }, body));
      });
    });
    return true;
  }
  if(pathOnly === '/api/reese-hours'){
    if(req.method !== 'POST'){
      sendJSON(res, 405, { wrote: false, error: "Hours are saved with a POST and Kendall's PIN." });
      return true;
    }
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { success: false, error: 'Bad request' }); return; }
      if(access.roleForPin(body.pin, process.env) !== 'admin'){
        sendJSON(res, 403, { success: false, error: "Enter Kendall's PIN to save hours." });
        return;
      }
      var entry = profit.hoursEntry(body);
      if(!entry.ok){ sendJSON(res, 400, { success: false, error: entry.error }); return; }
      var file = path.join(DATA_DIR, 'reese-hours.json');
      var store = profit.applyHours(readJsonFile(file, { days: {} }), entry, Date.now());
      try { fs.writeFileSync(file, JSON.stringify(store, null, 2)); }
      catch(w){ sendJSON(res, 200, { success: false, error: 'Could not save hours.' }); return; }
      sendJSON(res, 200, { success: true, date: entry.date, hours: entry.hours });
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/offer-status'){
    if(!buddyAuth(req, res)) return true;
    sendJSON(res, 200, ops.publicOfferStatus(readJsonFile(OFFER_RUN_FILE, null)));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/orders'){
    if(!buddyAuth(req, res)) return true;
    var feed = readJsonFile(ORDERS_FILE, { orders: [] });
    sendJSON(res, 200, { orders: ops.ordersSince(feed.orders, query.since || ''), updated: feed.at || null });
    return true;
  }
  if(handleTextReviseRoute(req, res, pathOnly, query)) return true;
  if(pathOnly === '/api/ops/condition-fix'){
    if(!buddyAuth(req, res)) return true;
    if(req.method !== 'GET'){
      sendJSON(res, 405, { readOnly: true, wrote: false, error: 'This check only reads.' });
      return true;
    }
    readConditionFixPreview(function(err, preview){
      if(err){
        var limited = /already running/.test(err.message);
        sendJSON(res, limited ? 429 : 200, { readOnly: true, wrote: false, error: err.message });
        return;
      }
      sendJSON(res, 200, preview);
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/condition-fix'){
    if(!conditionFixApplyAllowed(req)){
      sendJSON(res, 403, { error: 'Kendall (admin) has to approve listing fixes.' });
      return true;
    }
    readConditionFixPreview(function(err, preview){
      if(err){
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(conditionFix.pageHtml({ ready: 0, skipped: 0, items: [{ sku: '', itemId: '', status: 'unread', sendable: false, note: err.message, verdict: '' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(conditionFix.pageHtml(preview));
    });
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/condition-fix/apply'){
    if(!conditionFixApplyAllowed(req)){
      sendJSON(res, 403, { error: 'Kendall (admin) has to approve listing fixes.' });
      return true;
    }
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { error: 'Bad request' }); return; }
      applyApprovedConditionFixes(body, function(aErr, result){
        if(aErr){
          var limited = /already running/.test(aErr.message);
          sendJSON(res, limited ? 429 : 200, { error: aErr.message, revised: 0, failed: 0, results: [] });
          return;
        }
        sendJSON(res, 200, result);
      });
    });
    return true;
  }
  if((req.method === 'GET' || req.method === 'POST') && pathOnly === '/api/ops/listing-condition'){
    if(!buddyAuth(req, res)) return true;
    function replyLookup(ids){
      readListingConditions(ids, function(err, result){
        if(err){
          var tooMany = /at a time/.test(err.message);
          var limited = /already running|Wait a minute/.test(err.message);
          sendJSON(res, tooMany ? 400 : (limited ? 429 : 200), { readOnly: true, wrote: false, error: err.message });
          return;
        }
        sendJSON(res, 200, result || { readOnly: true, wrote: false, items: [] });
      });
    }
    if(req.method === 'GET'){
      var rawIds = query.ids || query.id || '';
      if(Array.isArray(rawIds)) rawIds = rawIds.join(',');
      replyLookup(String(rawIds));
      return true;
    }
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { readOnly: true, wrote: false, error: 'Bad request' }); return; }
      replyLookup(body.ids || body.id || []);
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/ops/payouts'){
    if(!buddyAuth(req, res)) return true;
    withSellerClient(function(err, client){
      if(err){ sendJSON(res, 200, { success: false, error: 'eBay is not connected' }); return; }
      ops.pullPayoutWeek(client, query.week || Date.now(), EBAY_ENVIRONMENT, function(e2, result){
        if(e2){ sendJSON(res, 200, { success: false, error: 'Could not read payouts' }); return; }
        if(result.reconnect){ sendJSON(res, 200, { success: false, reconnect: true, error: ops.reconnectPlain(tokenMeta(), 'payouts', '/payouts') }); return; }
        sendJSON(res, 200, { success: true, week: result.bounds.label, summary: result.summary });
      });
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/settings'){
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ops.settingsPageHtml(readSellerSettings(), req.xrtRole || '', readJsonFile(OFFER_RUN_FILE, null)));
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/settings'){
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { success: false, error: 'Bad request' }); return; }
      var saved = writeSellerSettings(body);
      applyAutoAcceptAll(function(){});
      sendJSON(res, 200, { success: true, settings: saved });
    });
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/best-offer/apply'){
    applyAutoAcceptAll(function(err, result){
      if(err){ sendJSON(res, 200, { success: false, error: err.message }); return; }
      sendJSON(res, 200, { success: true, updated: result.updated, skipped: result.skipped });
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/profit-checks'){
    sendProfitReport(res, query, req.xrtRole || '', false);
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/api/photo-check'){
    if(query.job){
      var asked = (photoScan && String(photoScan.id) === String(query.job)) ? photoScan : ((photoScan && photoScan.status === 'running') ? photoScan : null);
      sendJSON(res, 200, asked ? ops.photoJobView(asked) : { readOnly: true, wrote: false, dryRun: true, flagged: [], unchecked: [], error: 'That check is not running.' });
      return true;
    }
    if(photoScan && photoScan.status === 'running'){
      sendJSON(res, 200, ops.photoJobView(photoScan));
      return true;
    }
    if(!ebayStatus().connected){
      sendJSON(res, 200, { readOnly: true, wrote: false, flagged: [], unchecked: [], error: 'eBay is not connected' });
      return true;
    }
    var cachedRules = tradingUsage.liveRules(Date.now());
    if(cachedRules){
      var earlyGate = tradingUsage.allowJob(cachedRules, { aggregate: 2 });
      if(!earlyGate.ok){
        sendJSON(res, 200, { readOnly: true, wrote: false, flagged: [], unchecked: [], stopped: true, error: earlyGate.error });
        return true;
      }
    }
    var begun = startPhotoScan(query);
    sendJSON(res, 200, ops.photoJobView(begun.job));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/photo-check'){
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(ops.photoCheckPageHtml({}, req.xrtRole || ''));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/package-audit'){
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(ops.packageAuditPageHtml(req.xrtRole || '', ops.packageAuditJobView(packageAuditJob)));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/package-audit.csv'){
    var savedAudit = ops.packageAuditJobView({ result: packageAuditJob && packageAuditJob.result });
    sendPackageAuditCsv(res, savedAudit.status === 'finished' ? savedAudit : { items: [], error: 'No audit has finished yet.' });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/ship-check'){
    if(query.refresh === '1'){
      sendShipCheck(res, query, req.xrtRole || '', false);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ops.shipCheckPageHtml(readJsonFile(SHIP_CHECK_FILE, { items: [] }), req.xrtRole || ''));
    }
    return true;
  }
  if(req.method === 'GET' && (pathOnly === '/stale-stock' || pathOnly === '/stale-stock.csv')){
    function sendStale(saved){
      var rows = ops.staleRows(saved.items || [], readSellerSettings(), Date.now());
      if(pathOnly === '/stale-stock.csv'){
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stale-stock.csv"' });
        res.end(ops.staleCsv(rows));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ops.stalePageHtml(rows, req.xrtRole || '', saved.at || ''));
    }
    if(query.refresh === '1'){
      withSellerClient(function(err, client){
        if(err){ sendStale(readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] })); return; }
        ops.pullActiveListings(client, function(e2, items){
          sendStale(e2 ? readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] }) : rememberActiveItems(items));
        });
      });
    } else sendStale(readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] }));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/orders'){
    function sendOrders(saved){
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ops.ordersPageHtml((saved && saved.orders) || [], req.xrtRole || ''));
    }
    if(query.refresh === '1') syncOrdersQuiet(function(err, saved){ sendOrders(saved || readJsonFile(ORDERS_FILE, { orders: [] })); });
    else sendOrders(readJsonFile(ORDERS_FILE, { orders: [] }));
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/markdown'){
    var note = ops.reconnectNote(tokenMeta(), 'markdown', '/markdown');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ops.markdownPageHtml(readJsonFile(MARKDOWN_FILE, { drafts: [] }), req.xrtRole || '', note));
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/markdown/build'){
    buildMarkdownNow(function(err, result){
      if(err){ sendJSON(res, 200, { success: false, error: err.message }); return; }
      if(result && result.reconnect){ sendJSON(res, 200, { success: false, error: ops.reconnectPlain(tokenMeta(), 'markdown', '/markdown') }); return; }
      sendJSON(res, 200, { success: true, drafts: (result.drafts || []).length });
    });
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/markdown/approve'){
    parseBody(req, function(err, body){
      if(err || !body){ sendJSON(res, 400, { success: false, error: 'Bad request' }); return; }
      if(access.roleForPin(body.pin, process.env) !== 'admin'){
        sendJSON(res, 403, { success: false, error: 'Enter Kendall\'s PIN to make this sale live.' });
        return;
      }
      var state = readJsonFile(MARKDOWN_FILE, { drafts: [] });
      var draft = null;
      (state.drafts || []).forEach(function(d){ if(d.id === body.id) draft = d; });
      if(!draft){ sendJSON(res, 404, { success: false, error: 'That draft is not here.' }); return; }
      withSellerClient(function(e2, client){
        if(e2){ sendJSON(res, 200, { success: false, error: e2.message }); return; }
        ops.approveMarkdown(client, draft, Date.now(), function(e3, result){
          if(e3){ sendJSON(res, 200, { success: false, error: e3.message }); return; }
          if(result && result.reconnect){ sendJSON(res, 200, { success: false, error: ops.reconnectPlain(tokenMeta(), 'markdown', '/markdown') }); return; }
          if(!result || !result.live){ sendJSON(res, 200, { success: false, error: 'eBay did not schedule the sale.' }); return; }
          draft.live = true;
          draft.body = result.body;
          try { fs.writeFileSync(MARKDOWN_FILE, JSON.stringify(state, null, 2)); } catch(w){}
          (draft.body.selectedInventoryDiscounts[0].inventoryCriterion.listingIds || []).forEach(function(itemId){
            var pct = parseFloat(draft.body.selectedInventoryDiscounts[0].discountBenefit.percentageOffItem);
            var cached = readJsonFile(ACTIVE_LISTINGS_FILE, { items: [] });
            (cached.items || []).forEach(function(item){
              if(String(item.itemId) !== String(itemId)) return;
              var bin = item.price * (100 - pct) / 100;
              schedulePriceRevise({ ebay_item_id: item.itemId, ebay_category_id: item.categoryId, listing: { suggested_price: bin }, best_offer_accept_pct: item.best_offer_accept_pct });
            });
          });
          sendJSON(res, 200, { success: true });
        });
      });
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/payouts'){
    var note = ops.reconnectNote(tokenMeta(), 'payouts', '/payouts');
    withSellerClient(function(err, client){
      if(err){
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ops.payoutsPageHtml({ bounds: ops.weekBounds(query.week), summary: {} }, req.xrtRole || '', note || 'eBay is not connected'));
        return;
      }
      ops.pullPayoutWeek(client, query.week || Date.now(), EBAY_ENVIRONMENT, function(e2, result){
        var shown = result || { bounds: ops.weekBounds(query.week), summary: {} };
        var extra = (result && result.reconnect) ? ops.reconnectNote(tokenMeta(), 'payouts', '/payouts') : note;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ops.payoutsPageHtml(shown, req.xrtRole || '', extra));
      });
    });
    return true;
  }
  if(req.method === 'GET' && pathOnly === '/promoted'){
    var promoNote = ops.reconnectNote(tokenMeta(), 'promoted', '/promoted');
    var trafficNote = ops.reconnectNote(tokenMeta(), 'traffic', '/promoted');
    var savedPromo = readJsonFile(PROMOTED_FILE, {});
    function sendPromo(state){
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(ops.promotedPageHtml(state || {}, req.xrtRole || '', promoNote || trafficNote));
    }
    if(!savedPromo.pending || !savedPromo.taskId || savedPromo.failed){ sendPromo(savedPromo); return true; }
    withSellerClient(function(err, client){
      if(err || !client){ sendPromo(savedPromo); return; }
      ops.pullPromoted(client, savedPromo, Date.now(), { create: false }, function(e2, result){
        if(e2 || !result){ sendPromo(savedPromo); return; }
        sendPromo(savePromotedReport(savedPromo, result));
      });
    });
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/promoted/refresh'){
    withSellerClient(function(err, client){
      if(err){ sendJSON(res, 200, { success: false, error: err.message }); return; }
      var promo = readJsonFile(PROMOTED_FILE, {});
      ops.pullPromoted(client, promo, Date.now(), function(e2, result){
        if(e2){ sendJSON(res, 200, { success: false, error: e2.message || 'Could not reach eBay.' }); return; }
        if(result && result.reconnect){ sendJSON(res, 200, { success: false, error: ops.reconnectPlain(tokenMeta(), 'promoted', '/promoted') }); return; }
        if(!result || result.started === false){
          sendJSON(res, 200, { success: false, error: (result && result.note) || 'eBay did not start a report.' });
          return;
        }
        var saved = savePromotedReport(promo, result);
        sendJSON(res, 200, { success: true, pending: !!saved.pending, note: saved.note || '' });
      });
    });
    return true;
  }
  if(req.method === 'POST' && pathOnly === '/api/admin/set-return-policy'){
    parseBody(req, function(err, body){
      if(err || !body || typeof body !== 'object'){
        sendJSON(res, 400, { ok: false, wrote: false, dryRun: true, error: 'Bad request' });
        return;
      }
      setListingReturnPolicy(body, function(result){
        sendJSON(res, 200, result || { ok: false, wrote: false, dryRun: true, error: 'Could not set the return policy.' });
      });
    });
    return true;
  }
  return false;
}

// Raw item size and weight Reese spoke or typed. Same parser at intake and when an
// older item is read back. Does not choose a box and does not add padding.
function parseEnteredMeasure(text){
  var out = { length:null, width:null, height:null, weight_lbs:null, weight_oz:null };
  var raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if(!raw) return out;
  var low = raw.toLowerCase();
  var dim = low.match(/\b(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\s*(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\s*(?:x|by)\s*(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in)?\b/);
  if(dim){
    out.length = parseFloat(dim[1]);
    out.width = parseFloat(dim[2]);
    out.height = parseFloat(dim[3]);
  }
  var lb = low.match(/(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/);
  var oz = low.match(/(\d+(?:\.\d+)?)\s*(?:oz|ounces?)\b/);
  if(lb) out.weight_lbs = parseFloat(lb[1]);
  if(oz) out.weight_oz = parseFloat(oz[1]);
  return out;
}
function formatMeasureNumber(n){
  var x = parseFloat(n);
  if(!isFinite(x)) return '';
  var rounded = Math.round(x * 100) / 100;
  var s = String(rounded);
  if(s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}
function formatEnteredWeight(lbs, oz){
  var lb = parseFloat(lbs);
  var hasLb = lbs != null && lbs !== '' && isFinite(lb) && lb > 0;
  var o = parseFloat(oz);
  var hasOz = oz != null && oz !== '' && isFinite(o) && o > 0;
  if(!hasLb && !hasOz) return '';
  var parts = [];
  if(hasLb) parts.push(formatMeasureNumber(lb) + ' lbs');
  if(hasOz) parts.push(formatMeasureNumber(o) + ' oz');
  return parts.join(' ');
}
function ensureEnteredMeasure(record){
  record = record || {};
  record.meta = record.meta || {};
  var meta = record.meta;
  ['entered_length','entered_width','entered_height','entered_weight_lbs','entered_weight_oz','scale_lbs','scale_oz'].forEach(function(key){
    if(record[key] == null && meta[key] != null) record[key] = meta[key];
  });
  var hasDims = parseFloat(record.entered_length) > 0 && parseFloat(record.entered_width) > 0 && parseFloat(record.entered_height) > 0;
  var hasWeight = parseFloat(record.entered_weight_lbs) > 0 || parseFloat(record.entered_weight_oz) > 0;
  if(!hasDims || !hasWeight){
    var text = [meta.voice_transcript, meta.notes, meta.test_notes, record.listing && record.listing.notes].filter(Boolean).join('\n');
    var parsed = parseEnteredMeasure(text);
    if(!hasDims && parsed.length > 0 && parsed.width > 0 && parsed.height > 0){
      record.entered_length = parsed.length;
      record.entered_width = parsed.width;
      record.entered_height = parsed.height;
    }
    if(!hasWeight && (parsed.weight_lbs != null || parsed.weight_oz != null)){
      record.entered_weight_lbs = parsed.weight_lbs;
      record.entered_weight_oz = parsed.weight_oz;
    }
  }
  var noScale = !!(record.no_scale_detected || meta.no_scale_detected);
  if(record.scale_lbs == null && record.scale_oz == null && !noScale){
    var tier = record.shipping_tier || meta.shipping_tier;
    if(tier && ((parseFloat(tier.rawLbs) || 0) > 0 || (parseFloat(tier.rawOz) || 0) > 0)){
      record.scale_lbs = tier.rawLbs;
      record.scale_oz = tier.rawOz;
    }
  }
  return record;
}
function boxUsedLabel(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var selected = listing.selected_box || meta.selected_box || '';
  var eff = '';
  if(typeof effectivePackage === 'function'){
    var pkg = effectivePackage(record);
    if(pkg && pkg.boxSize) eff = String(pkg.boxSize);
  }
  if(selected && eff && String(selected).indexOf(eff) === 0) return String(selected);
  if(eff) return eff;
  if(selected) return String(selected);
  if(listing.box_dimensions) return String(listing.box_dimensions);
  return '';
}
function boxPathLabel(record){
  record = record || {};
  if(typeof effectivePackage === 'function'){
    var pkg = effectivePackage(record);
    if(pkg && pkg.manual) return 'Actual Pkg (saved by hand)';
  }
  var listing = record.listing || {};
  var meta = record.meta || {};
  var tier = record.shipping_tier || meta.shipping_tier || {};
  return listing.box_pick_label || meta.box_pick_label || tier.box_pick_label || '';
}
function formatEnteredLine(record){
  ensureEnteredMeasure(record);
  var dims = (parseFloat(record.entered_length) > 0 && parseFloat(record.entered_width) > 0 && parseFloat(record.entered_height) > 0)
    ? (formatMeasureNumber(record.entered_length) + 'x' + formatMeasureNumber(record.entered_width) + 'x' + formatMeasureNumber(record.entered_height) + ' in')
    : '';
  var wt = formatEnteredWeight(record.entered_weight_lbs, record.entered_weight_oz);
  var reese = 'not entered';
  if(dims && wt) reese = dims + ', ' + wt;
  else if(dims || wt) reese = dims || wt;
  var scale = formatEnteredWeight(record.scale_lbs, record.scale_oz) || 'not entered';
  var box = boxUsedLabel(record) || 'not entered';
  var pathLabel = boxPathLabel(record);
  return 'Reese entered: ' + reese + ' | Scale: ' + scale + ' | Box used: ' + box + (pathLabel ? (' | Pick: ' + pathLabel) : '');
}
function escHtml(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function packageFitWarning(record){
  record = ensureEnteredMeasure(record || {});
  var pkg = effectivePackage(record);
  var notes = [];
  var iL = parseFloat(record.entered_length) || 0;
  var iW = parseFloat(record.entered_width) || 0;
  var iH = parseFloat(record.entered_height) || 0;
  var itemVol = (iL > 0 && iW > 0 && iH > 0) ? iL * iW * iH : 0;
  var boxVol = (pkg.length > 0 && pkg.width > 0 && pkg.height > 0) ? pkg.length * pkg.width * pkg.height : 0;
  // A hand-saved Actual Pkg box is Kendall's choice. The oversized-box note is
  // only for a box the app picked. The dimensional-weight note below still runs.
  if(!pkg.boxManual && itemVol > 0 && boxVol > itemVol * 3){
    notes.push('Box ' + pkg.boxSize + ' is much bigger than the item (' + formatBoxTriple(iL, iW, iH) + '). Check it before listing.');
  }
  var actual = 0;
  if((parseFloat(record.scale_lbs) || 0) > 0 || (parseFloat(record.scale_oz) || 0) > 0){
    actual = (parseFloat(record.scale_lbs) || 0) + (parseFloat(record.scale_oz) || 0) / 16;
  } else if(pkg.lbs != null || pkg.oz != null){
    actual = (pkg.lbs || 0) + ((pkg.oz || 0) / 16);
  }
  var dimLb = boxVol > 0 ? boxVol / 166 : 0;
  if(actual > 0 && dimLb > actual * 2 && boxVol > 1728){
    notes.push('Dimensional weight is more than twice the real weight, and the box is over 1 cubic foot.');
  }
  if(pkg.boxError) notes.push(pkg.boxError);
  return notes.join(' ');
}
function packageFitWarningHtml(record){
  var text = packageFitWarning(record);
  if(!text) return '';
  var skuStr = String((record && record.sku) || '');
  return '<div id="boxwarn_' + skuStr + '" style="flex:1 0 100%;background:#fff3e0;border:1px solid #ef6c00;color:#e65100;padding:10px 12px;border-radius:8px;font-size:16px;line-height:1.45;overflow-wrap:anywhere;">' + escHtml(text) + '</div>';
}
function enteredMeasureHtml(record){
  var skuStr = String((record && record.sku) || '');
  return '<div id="enteredline_' + skuStr + '" style="flex:1 0 100%;font-size:16px;line-height:1.45;overflow-wrap:anywhere;word-break:break-word;">' + escHtml(formatEnteredLine(record)) + '</div>';
}
function boxPathHtml(record, skuStr){
  var label = boxPathLabel(record) || '(not chosen yet)';
  return '<span id="boxpath_' + skuStr + '" style="flex:1 0 100%;font-size:16px;line-height:1.45;overflow-wrap:anywhere;">Pick: ' + escHtml(label) + '</span>';
}
function recalculateBoxButtonHtml(skuStr){
  return '<div style="width:100%;flex:1 0 100%;margin-top:8px;">'
    + '<div style="font-size:16px;line-height:1.4;margin-bottom:6px;overflow-wrap:anywhere;">Recalculate box from the item size. Optional. Does not replace an Actual Pkg saved by hand, and does not run by itself.</div>'
    + '<button id="rebox_' + skuStr + '" type="button" onclick="rebox(\'' + skuStr + '\')" style="display:block;width:100%;max-width:100%;box-sizing:border-box;padding:12px 14px;border:none;border-radius:8px;cursor:pointer;font-size:16px;font-weight:bold;background:#455a64;color:#fff;">Recalculate box</button>'
    + '<span id="reboxmsg_' + skuStr + '" style="display:block;font-weight:bold;font-size:16px;margin-top:6px;overflow-wrap:anywhere;"></span>'
    + '</div>';
}
var USUAL_ELECTRONICS_CONDITIONS = ['1000', '1500', '3000', '7000'];
function categoryIdOf(record){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var identified = meta.identified_item || {};
  return record.ebay_category_id || listing.category_id || identified.ebay_category_id || '';
}
function readConditionCache(){
  try {
    var raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'category-conditions.json'), 'utf8'));
    return (raw && typeof raw === 'object') ? raw : {};
  } catch(e){ return {}; }
}
function rememberCategoryConditions(categoryId, ids){
  if(!categoryId || !ids || !ids.length) return;
  var key = String(categoryId);
  var next = ids.map(String).filter(Boolean);
  if(!next.length) return;
  var cache = readConditionCache();
  if(cache[key] && cache[key].join(',') === next.join(',')) return;
  cache[key] = next;
  try { fs.writeFileSync(path.join(DATA_DIR, 'category-conditions.json'), JSON.stringify(cache)); }
  catch(e){ console.log('[CATEGORY] condition cache write failed: ' + e.message); }
}
function cachedConditionIds(record){
  record = record || {};
  var own = record.ebay_valid_conditions;
  if(own && own.length) return own.map(String).filter(Boolean);
  var cat = categoryIdOf(record);
  if(!cat) return [];
  var cached = readConditionCache()[String(cat)];
  return (cached && cached.length) ? cached.map(String) : [];
}
function conditionOptionIds(record){
  return ['1000', '1500', '3000', '7000'];
}
function conditionSubmitView(record){
  var valid = cachedConditionIds(record);
  return resolvePublishCondition(record, valid);
}
function listingHoldHtml(record, skuStr){
  var reasons = conditionPolicy.publishBlockReasons(record);
  var note = conditionPolicy.categoryNotice(record);
  if(!reasons.length && !note) return '';
  var blocks = reasons.length ? (' data-list-block="' + escHtml(reasons.join(' ')) + '"') : '';
  var body = reasons.map(function(line){
    return '<div style="margin-top:4px;">' + escHtml(line) + '</div>';
  }).join('');
  if(note) body += '<div style="margin-top:4px;">' + escHtml(note) + '</div>';
  return '<div id="listhold_' + skuStr + '"' + blocks + ' style="background:#fff8e1;border:1px solid #f9a825;color:#6d4c00;padding:10px 12px;border-radius:8px;margin:0 0 12px;font-size:16px;line-height:1.45;overflow-wrap:anywhere;max-width:100%;">'
    + '<div style="font-weight:bold;">Fix these before listing</div>' + body + '</div>';
}
// Same condition as the "eBay condition" line and the publish path. The stored
// id can be a stale default (3096-3098-B1: stored Used 3000, sent and live New 1000).
function listingConditionBadge(record, skuStr){
  var view = conditionSubmitView(record);
  var decision = view.decision || {};
  var stored = parseInt((record && record.listing && record.listing.condition_id) || (record && record.condition_id), 10) || 0;
  var id = (decision.source === 'default' && stored > 0) ? stored : view.id;
  var label = conditionPolicy.conditionBadgeLabel(id);
  if(!label) return '';
  return '<span id="condbadge_' + skuStr + '" style="background:rgba(255,255,255,0.2);padding:2px 8px;border-radius:4px;font-size:12px;">' + escHtml(label) + '</span>';
}
function conditionSubmitHtml(record, skuStr){
  var view = conditionSubmitView(record);
  var decision = view.decision || {};
  var needsChoice = decision.source === 'default';
  var stored = parseInt((record && record.listing && record.listing.condition_id) || (record && record.condition_id), 10) || 0;
  var id = (needsChoice && stored > 0) ? stored : view.id;
  var label = conditionPolicy.conditionChoiceLabel(id);
  var listingGrade = (record && record.listing) || {};
  var metaGrade = (record && record.meta) || {};
  var grade = String((record && (record.grade || listingGrade.grade || metaGrade.grade)) || '').toUpperCase();
  var returnsLabel = conditionPolicy.returnPolicyLabel(id, grade);
  var how = conditionPolicy.conditionHowText(decision, record);
  var warning = conditionPolicy.conditionConflictWarning(record, id);
  var options = conditionOptionIds(record).map(function(cid){
    var selected = (!needsChoice && String(cid) === String(id)) ? ' selected' : '';
    return '<option value="' + escHtml(cid) + '"' + selected + '>' + escHtml(conditionPolicy.conditionChoiceLabel(cid)) + '</option>';
  }).join('');
  if(needsChoice) options = '<option value="" selected>Choose a condition</option>' + options;
  var flag = needsChoice
    ? '<div id="condflag_' + skuStr + '" style="background:#ffebee;border:1px solid #c62828;color:#b71c1c;padding:10px 12px;border-radius:8px;margin-bottom:8px;font-size:16px;line-height:1.45;overflow-wrap:anywhere;">Condition was not chosen. Pick one below before this can be listed. The saved condition was not changed.</div>'
    : '';
  return '<div style="margin:0 0 12px;padding:10px 12px;background:#f7f7f7;border:1px solid #e0e0e0;border-radius:8px;max-width:100%;">'
    + flag
    + '<div id="condlabel_' + skuStr + '" style="font-size:16px;line-height:1.45;overflow-wrap:anywhere;">eBay condition: ' + escHtml(label) + '</div>'
    + '<div id="returns_' + skuStr + '" style="font-size:16px;line-height:1.45;margin-top:4px;overflow-wrap:anywhere;word-break:break-word;">Returns: ' + escHtml(returnsLabel) + '</div>'
    + '<div id="condhow_' + skuStr + '" style="font-size:16px;line-height:1.45;margin-top:4px;overflow-wrap:anywhere;">' + escHtml(how) + '</div>'
    + '<label for="condsel_' + skuStr + '" style="display:block;font-size:16px;font-weight:bold;margin-top:8px;">' + (needsChoice ? 'Choose condition' : 'Change condition') + '</label>'
    + '<select id="condsel_' + skuStr + '" onchange="saveConditionChoice(\'' + skuStr + '\')" style="display:block;width:100%;max-width:100%;box-sizing:border-box;font-size:16px;padding:10px;margin-top:4px;">' + options + '</select>'
    + '<div id="condmsg_' + skuStr + '" style="font-weight:bold;font-size:15px;margin-top:4px;"></div>'
    + '<div id="condwarn_' + skuStr + '" style="color:#c62828;font-size:16px;line-height:1.45;margin-top:6px;overflow-wrap:anywhere;' + (warning ? '' : 'display:none;') + '">' + escHtml(warning || '') + '</div>'
    + '</div>';
}

// Extract structured listing inputs from a spoken transcript. Everything is optional —
// a sparse transcript simply yields fewer fields, never an error.
function parseVoiceTranscript(transcript){
  var out = { raw:'', brand:'', model:'', product_type:'', features:[], includes:[], grade:'',
              power_test:'', weight_lbs:null, weight_oz:null, item_length:null, item_width:null, item_height:null,
              quantity:1, is_lot:false, lot_quantity:1,
              shelf:'', spoken_sku:null, parts_repair:false, condition_notes:'' };
  try {
    var t = String(transcript == null ? '' : transcript).replace(/\s+/g, ' ').trim();
    if(!t) return out;
    out.raw = t;
    var low = t.toLowerCase();

    // Grade: "grade B" / "grade b" / "b grade"
    var gm = low.match(/grade\s+([abcd])\b/) || low.match(/\b([abcd])\s+grade\b/);
    if(gm) out.grade = gm[1].toUpperCase();

    // Power test
    if(/\b(for parts|parts only|not working|doesn't work|does not work|no power|won't power|will not power|dead|broken|fails? to power)\b/.test(low)){
      out.power_test = 'Fail'; out.parts_repair = true;
    } else if(/\b(powers? on|works|working|tested (?:good|working|ok)|boots|turns on)\b/.test(low)){
      out.power_test = 'Pass';
    }
    if(out.grade === 'D') out.parts_repair = true;

    // Weight and raw item size: "4 lbs 10x10x7" / "4 pounds 8 ounces" / "8 by 5 by 2".
    // Stored as their own fields later. Box selection does not read this.
    var measured = parseEnteredMeasure(t);
    out.item_length = measured.length;
    out.item_width = measured.width;
    out.item_height = measured.height;
    out.weight_lbs = measured.weight_lbs;
    out.weight_oz = measured.weight_oz;

    // Lot/bundle (one listing, eBay Quantity 1, count is the lot size) vs. available
    // quantity (each unit sold separately). Number words count ("four", "two").
    // "a couple" does not. See parseListingCounts.
    var counts = parseListingCounts(low);
    out.quantity = counts.quantity;
    out.is_lot = counts.is_lot;
    out.lot_quantity = counts.lot_quantity;

    // Shelf/bin location: "shelf G4" / "location H2" / "bin B3"
    var shelfM = low.match(/\b(?:shelf|location|bin)\s+([a-z0-9]{1,6})\b/);
    if(shelfM) out.shelf = shelfM[1].toUpperCase();

    // Spoken SKU override: "SKU 2005" / "item number 2005" / "item # 2005"
    var skuM = low.match(/\b(?:sku|item number|item #)\s*(\d+)\b/);
    if(skuM) out.spoken_sku = parseInt(skuM[1], 10);

    // Brand (longest match wins so "western digital" beats "digital")
    var bestBrand = '';
    VOICE_BRANDS.forEach(function(b){
      if(low.indexOf(b) >= 0 && b.length > bestBrand.length) bestBrand = b;
    });
    if(bestBrand){
      var BRAND_CASE = { 'hp':'HP','ibm':'IBM','lg':'LG','apc':'APC','nec':'NEC','msi':'MSI','jbl':'JBL',
        'amd':'AMD','ups':'UPS','asus':'ASUS','acer':'Acer','sandisk':'SanDisk','startech':'StarTech',
        'tripp lite':'Tripp Lite','western digital':'Western Digital','lenovo':'Lenovo','netgear':'NETGEAR' };
      out.brand = BRAND_CASE[bestBrand] || bestBrand.replace(/\b\w/g, function(c){ return c.toUpperCase(); });
    }

    // Product type (longest match wins so "docking station" beats "dock")
    var bestType = '';
    VOICE_TYPES.forEach(function(ty){
      if(low.indexOf(ty) >= 0 && ty.length > bestType.length) bestType = ty;
    });
    if(bestType){
      out.product_type = bestType.replace(/\b\w/g, function(c){ return c.toUpperCase(); });
    }

    // Model: a token carrying digits that is not a pure measurement/quantity
    var tokens = t.split(/[\s,;]+/);
    for(var i = 0; i < tokens.length; i++){
      var tok = tokens[i].replace(/[.]+$/, '');
      if(!/\d/.test(tok)) continue;
      if(/^\d+(?:\.\d+)?$/.test(tok)) continue;                         // bare number
      if(/^(?:\d+)(?:gb|tb|mb|k|w|v|ohm|hz|khz|mhz|ghz|in|inch|lb|lbs|oz|port|ports)$/i.test(tok)) continue;
      if(/^\d+(?:\.\d+)?(?:x|by)\d+/i.test(tok)) continue;
      if(tok.length < 3) continue;
      out.model = tok.toUpperCase();
      break;
    }

    // Key features: capacities, port counts, resolutions, speeds
    var featPats = [
      /\b\d+\s*(?:gb|tb)\b/gi, /\b\d+\s*(?:port|ports)\b/gi, /\b(?:1080p|4k|8k|720p)\b/gi,
      /\bi[3579]\b/gi, /\b(?:gigabit|poe|wifi|wi-fi|bluetooth|usb-c|thunderbolt)\b/gi,
      /\b\d+\s*(?:ghz|mhz)\b/gi, /\b\d+\s*(?:watt|watts|w)\b/gi
    ];
    featPats.forEach(function(re){
      var m2 = t.match(re);
      if(m2) m2.forEach(function(f){
        var v = f.replace(/\s+/g, '').toUpperCase();
        if(out.features.indexOf(v) < 0 && out.features.length < 4) out.features.push(v);
      });
    });

    // Included bundle: "includes X and Y" / "comes with X" / "with X"
    var bundleSrc = t
      .replace(/\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?|oz|ounces?)\b/gi, ' ')
      .replace(/\bgrade\s+[abcd]\b/gi, ' ')
      .replace(/\b[abcd]\s+grade\b/gi, ' ')
      .replace(/\blot of \d+\b/gi, ' ')
      .replace(/\b(?:powers? on|tested (?:good|working|ok)|not working|no power|for parts|parts only|works|working|boots|turns on)\b/gi, ' ')
      .replace(/\s+/g, ' ').trim();
    var im = bundleSrc.match(/(?:includes?|comes with|bundled with|with)\s+([^.;]+)/i);
    if(im){
      im[1].split(/\s*(?:,|and|plus)\s*/i).forEach(function(part){
        var p = part.trim().replace(/[.]+$/, '');
        if(p && p.length <= 28 && out.includes.length < 4 && !/^\d+$/.test(p)) out.includes.push(p);
      });
    }

    // Buyer-facing condition notes: strip operational/logistics phrases (shelf, bin, SKU, scale-
    // weighing instructions, spoken dimensions) that have no business appearing in customer copy —
    // they're for internal routing only and get surfaced through their own structured fields instead.
    out.condition_notes = t
      .replace(/\b(?:shelf|location|bin)\s+[a-z0-9]{1,6}\b/gi, '')
      .replace(/\b(?:sku|item number|item #)\s*\d+\b/gi, '')
      .replace(/\b\d+(?:\.\d+)?\s*(?:lbs?|pounds?)\b(?:\s*\d+(?:\.\d+)?\s*(?:oz|ounces?)\b)?/gi, '')
      .replace(/\b\d+(?:\.\d+)?\s*(?:oz|ounces?)\b/gi, '')
      .replace(/\b\d+(?:\.\d+)?\s*(?:x|by)\s*\d+(?:\.\d+)?\s*(?:x|by)\s*\d+(?:\.\d+)?\s*(?:inch(?:es)?|in)?\b/gi, '')
      .replace(/\s{2,}/g, ' ').trim();
    return out;
  } catch(e){ console.log('[VOICE] parse error: ' + e.message); return out; }
}

// Grade -> eBay ConditionID for the voice intake record. Kendall uses only
// New 1000, Open box 1500, Used 3000, and For parts 7000. Grade C is Used 3000.
// 5000 is never stored, even when a category advertises it.
function voiceGradeConditionId(grade, partsRepair){
  if(partsRepair) return 7000;
  var map = { A:1000, B:3000, C:3000, D:7000 };
  return map[String(grade || '').toUpperCase()] || 3000;
}

// Grade -> the condition word used at the end of a Cassini title (no eBay-banned words).
function voiceConditionWord(grade, partsRepair){
  if(partsRepair) return 'For Parts or Repair';
  var map = { A:'Open Box', B:'Used', C:'Used Fair', D:'For Parts or Repair' };
  return map[String(grade || '').toUpperCase()] || 'Used';
}

// Cassini-optimised title, hard-capped at 80 chars:
//   Brand + Model + Product Type + Key Features + Included Bundle + Condition
// Segments are appended in that priority order and any segment that would breach 80 is dropped,
// except the condition suffix which is reserved up front so it always survives.
function buildCassiniTitle(p){
  p = p || {};
  var partsRepair = !!p.parts_repair;
  var cond = voiceConditionWord(p.grade, partsRepair);
  var lead = [];
  if(p.is_lot && p.lot_quantity && p.lot_quantity > 1) lead.push('Lot of ' + p.lot_quantity);
  if(p.brand) lead.push(p.brand);
  if(p.model) lead.push(p.model);
  if(p.product_type) lead.push(p.product_type);
  var title = lead.join(' ').replace(/\s+/g, ' ').trim();
  if(!title) title = 'Electronics Item';
  var reserve = cond.length + 1;                      // always keep room for the condition
  (p.features || []).forEach(function(f){
    var next = title + ' ' + f;
    if(next.length + reserve <= 80) title = next;
  });
  (p.includes || []).forEach(function(inc){
    var next = title + ' w/ ' + inc;
    if(next.length + reserve <= 80) title = next;
  });
  title = (title + ' ' + cond).replace(/\s+/g, ' ').trim();
  if(title.length > 80) title = title.slice(0, 80).trim();
  return title;
}

// Turn a parsed transcript into the listing.json record the listings page renders.
// Shipping deliberately reuses calculateShippingTier so the v4.0 padding rules and box sizes
// (GA <= 6lb, FedEx 6-15lb, Heavy > 15lb) are preserved exactly — nothing is re-implemented here.
// Normalizes an operator-entered "actual package" payload into the shape
// buildAddItemXml reads as record.manual_package. Shared by
// POST /api/set-package (listings page) and POST /api/fast-submit (/processor),
// so a value entered at intake and one edited later are validated identically.
// Returns {ok:true, value:null} for "no override / cleared".
function normalizeManualPackage(input){
  if(!input || typeof input !== 'object'){ return { ok:true, value:null }; }
  function pnum(v){ var n = parseFloat(v); return (isNaN(n) || n <= 0) ? 0 : n; }
  function neg(v){ var n = parseFloat(v); return (!isNaN(n) && n < 0); }
  if(neg(input.lbs) || neg(input.oz) || neg(input.length) || neg(input.width) || neg(input.height)){
    return { ok:false, error:'Values must be positive numbers' };
  }
  var lbs = pnum(input.lbs), oz = pnum(input.oz);
  var len = pnum(input.length), wid = pnum(input.width), hei = pnum(input.height);
  var anyWeight = (lbs > 0 || oz > 0);
  var anyDim = (len > 0 || wid > 0 || hei > 0);
  // Partial dimensions are rejected rather than silently half-applied — eBay
  // needs all three or none, and a 2-of-3 entry is a typo, not intent.
  if(anyDim && !(len > 0 && wid > 0 && hei > 0)){
    return { ok:false, error:'Enter all three dimensions (L x W x H) or leave all three blank' };
  }
  if(anyDim && !anyWeight){
    return { ok:false, error:'Enter the actual package weight as well as the dimensions' };
  }
  if(!anyWeight && !anyDim){ return { ok:true, value:null }; }
  var totalOz = Math.round((lbs * 16) + oz);
  return { ok:true, value:{
    lbs: Math.floor(totalOz / 16),
    oz: totalOz % 16,
    length: len || null,
    width: wid || null,
    height: hei || null,
    set_at: new Date().toISOString()
  } };
}

function buildVoiceListingRecord(sku, parsedVoice, shelf, photoCount, extra){
  extra = extra || {};
  var p = parsedVoice || {};
  var chosen = 0;
  try { chosen = require('./xrt-condition').kendallConditionId(extra.condition_id || p.condition_id); } catch(e){ chosen = 0; }
  var explicit = /^[ABCD]$/.test(String(p.grade || extra.grade || '').toUpperCase()) ? String(p.grade || extra.grade).toUpperCase() : '';
  var grade = explicit || 'B';
  if(chosen){
    grade = require('./xrt-condition').gradeForCondition(chosen) || grade;
    explicit = grade;
  }
  var powerTest = p.power_test || extra.power_test || '';
  var spokenParts = !!(p.parts_repair || grade === 'D' || powerTest === 'Fail');
  var partsRepair = spokenParts || chosen === 7000;
  // Lot (one listing, quantity:1, count is copy-only) vs. available quantity (the real eBay
  // Quantity — each of these units is separately purchasable). See parseVoiceTranscript.
  var isLot = !!p.is_lot;
  var lotQty = (p.lot_quantity && p.lot_quantity > 1) ? p.lot_quantity : 1;
  var quantity = (p.quantity && p.quantity > 1) ? p.quantity : 1;
  var title = buildCassiniTitle({
    brand: p.brand, model: p.model, product_type: p.product_type, features: p.features,
    includes: p.includes, grade: grade, parts_repair: partsRepair, is_lot: isLot, lot_quantity: lotQty
  });
  var condId = chosen || voiceGradeConditionId(grade, partsRepair);

  // Shipping — reuse the existing v4.0 tier calculator when a weight was spoken.
  var tier = null, shipInfo;
  if(p.weight_lbs !== null || p.weight_oz !== null){
    tier = calculateShippingTier(p.weight_lbs || 0, p.weight_oz || 0, sku);
    shipInfo = { shipping_policy: shippingPolicyName(tier.shippingPolicyId),
                 shipping_profile_id: String(tier.shippingPolicyId),
                 listed_weight: tier.finalLbs, listed_weight_unit: 'lbs',
                 box_dimensions: tier.boxSize, polymailer: false };
  } else {
    shipInfo = calcShipping(null, null, {});
  }

  var specifics = {};
  if(p.brand) specifics.Brand = p.brand;
  if(p.model){ specifics.Model = p.model; specifics.MPN = p.model; }
  if(p.product_type) specifics.Type = p.product_type;
  if(p.features && p.features.length) specifics.Features = p.features.slice();

  var includesLine = (p.includes && p.includes.length) ? p.includes.join(', ') : 'See photos';
  var testedLine = partsRepair
    ? 'Sold as-is for parts or repair. Not tested / not working.'
    : (powerTest === 'Pass' ? 'Powers on and was confirmed working during testing.' : 'See condition notes.');
  var condSentence = 'Used. ' + (p.condition_notes || 'See photos.');
  try {
    condSentence = require('./xrt-condition').fallbackConditionSentence({
      listing: { condition_id: condId },
      meta: { grade: grade },
      condition_override: chosen ? { id: chosen } : null
    }, (partsRepair ? 'Sold as-is for parts or not working.' : (p.condition_notes || testedLine)));
  } catch(condSentenceErr){}
  var desc = '<h2>' + title + '</h2>'
    + '<p>' + (p.condition_notes ? p.condition_notes : title) + '</p>'
    + (isLot ? ('<p>Sold as one lot of ' + lotQty + ' — quantity reflects a single bundle purchase, not ' + lotQty + ' separate units.</p>') : '')
    + '<h3>What is Included:</h3><ul><li>' + includesLine + '</li></ul>'
    + '<h3>Condition Details:</h3><p>' + condSentence + '</p>'
    + '<h3>Tested &amp; Working:</h3><p>' + testedLine + '</p>';

  var listing = {
    title: title,
    condition_box: condSentence,
    description_html: desc,
    item_specifics: specifics,
    condition_id: condId,
    parts_repair: partsRepair,
    is_lot: isLot,
    lot_quantity: lotQty,
    custom_sku: String(sku) + (shelf ? '-' + shelf : ''),
    avg_sold_price: 0, suggested_price: 0, accept_price: 0, decline_price: 0,
    shipping_policy: shipInfo.shipping_policy,
    shipping_profile_id: shipInfo.shipping_profile_id,
    listed_weight: shipInfo.listed_weight,
    listed_weight_unit: shipInfo.listed_weight_unit,
    box_dimensions: shipInfo.box_dimensions,
    polymailer: !!shipInfo.polymailer,
    category_id: 0
  };

  var meta = {
    sku: sku, grade: grade, grade_explicit: !!explicit, parts_spoken: spokenParts,
    powerTest: powerTest || null, notes: p.raw || '', shelf: shelf || '',
    quantity: quantity, source: 'voice_intake', voice_transcript: p.raw || '',
    weight: tier ? (tier.rawLbs + 'lb ' + tier.rawOz + 'oz') : null,
    weightLbs: tier ? tier.rawLbs : null, weightOzPart: tier ? tier.rawOz : null,
    entered_length: p.item_length, entered_width: p.item_width, entered_height: p.item_height,
    entered_weight_lbs: p.weight_lbs, entered_weight_oz: p.weight_oz,
    shipping_tier: tier, noWeightFlag: !tier, photoCount: photoCount || 0,
    timestamp: new Date().toISOString(), processed: true
  };

  var outputPhotos = [];
  for(var i = 1; i <= (photoCount || 0); i++) outputPhotos.push('photo_' + i);

  var record = {
    sku: sku, meta: meta, listing: listing, source: 'voice_intake',
    visionData: { item_name: title, brand: p.brand || '', model: p.model || '' },
    quantity: quantity, photoCount: photoCount || 0, outputPhotos: outputPhotos,
    weight: meta.weight, shipping_tier: tier, shippingInfo: shipInfo,
    partsRepair: partsRepair, condition_id: condId,
    entered_length: p.item_length, entered_width: p.item_width, entered_height: p.item_height,
    entered_weight_lbs: p.weight_lbs, entered_weight_oz: p.weight_oz,
    noWeightFlag: !tier, threshold: MIN_THRESHOLD, belowThreshold: false,
    generatedAt: meta.timestamp
  };
  try { require('./xrt-condition').applyRecord(record); }
  catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' voice fallback apply failed: ' + condErr.message); }
  if(chosen){
    try { require('./xrt-condition').stampChosenCondition(record, chosen, 'intake'); }
    catch(stampErr){ console.log('[CONDITION] SKU ' + sku + ' voice fallback stamp failed: ' + stampErr.message); }
  }
  return record;
}


// ══════════════════════════════════════════════════════════════════════════════
// VOICE INTAKE — AI PIPELINE (replaces the deterministic parser as the PRIMARY path).
// Two OpenRouter/Gemini calls, run in the background after /api/fast-submit has already
// responded:
//   Step 1b: voiceIdentifyFromPhotos()   — vision-only, confirms brand/model by reading labels
//   Step 2:  generateVoiceListingAI()    — :online (Google Search grounding), full listing + pricing
// Step 1a (scale reading) reuses detectWeightAndDims() UNCHANGED — it is called with ONLY the
// last photo, matching the established, already-fixed convention ("sending all photos caused the
// scale reading to be missed"); the label-reading step below can safely use multiple photos since
// that failure mode does not apply to it.
// Shipping is ALWAYS server-computed via calculateShippingTier() — never trusted from AI output,
// matching every other pipeline in this file.
// If either AI call fails or returns unusable JSON, the /api/fast-submit background block falls
// back to buildVoiceListingRecord() (the original deterministic parser) so the item is never left
// completely unlisted.
// ══════════════════════════════════════════════════════════════════════════════

// STEP 1b: confirm/correct the spoken item identity by reading labels/model plates from photos.
// Vision-only (no search needed) — same model + transport as the scale reader. Returns null on any
// failure so the caller falls back to the transcript-only guess.
function voiceIdentifyFromPhotos(transcript, photoB64Array, callback){
  try {
    if(!photoB64Array || !photoB64Array.length){ callback(null); return; }
    var parts = [];
    photoB64Array.slice(0, 8).forEach(function(b64, i){
      parts.push({ text: 'Photo ' + (i + 1) + ':' });
      parts.push({ b64: b64 });
    });
    parts.push({ text: [
      'The seller spoke this description while processing the item: "' + String(transcript || '').replace(/"/g, "'") + '"',
      '',
      'Examine the photos and CONFIRM or CORRECT the brand and model by reading any labels, nameplates, or model plates',
      'visible in the images (for example a label reading "Zebra P4T" or "Nintendo UTL-001") — reading the label directly',
      'is more accurate than the spoken description alone.',
      '',
      'VISUAL LABEL OVERRIDE: Cross-reference manufacturer labels, serial stickers, and faceplates from the photos',
      'against the voice transcript. Speech-to-text frequently mishears model numbers phonetically (e.g. "four team"',
      'for "4T", "p forty" for "P40", "utah zero zero one" for "UTL-001"). If the transcript has a phonetic error like',
      'this, correct the brand and model to match the EXACT alphanumeric text printed on the label in the photo —',
      'the label is authoritative, the transcript is not, whenever the two disagree on spelling or numbering.',
      '',
      'Also note what accessories/items are visible (What is Included) and any visible cosmetic condition.',
      '',
      'DIMENSIONS: If the seller spoke the item\'s physical size (e.g. "item is 14x10x6", "dimensions 8 by 5 by 2",',
      '"roughly 10 inches by 6 by 4"), extract them in INCHES as item_length (the longer of the two horizontal',
      'dimensions), item_width (the shorter horizontal dimension), and item_height. If no dimensions were spoken,',
      'return all three as 0 — do not guess dimensions from the photos.',
      '',
      'Return ONLY this JSON, no markdown:',
      '{',
      '  "item_name": "full descriptive name with brand and model",',
      '  "brand": "exact brand as printed on the label, or your best identification if no label is visible",',
      '  "model": "exact model number as printed on the label, or empty string if none is visible",',
      '  "category": "eBay category path or item type",',
      '  "includes": "comma-separated list of accessories/items visible in the photos",',
      '  "condition_notes": "honest description of visible cosmetic condition",',
      '  "item_length": 0,',
      '  "item_width": 0,',
      '  "item_height": 0',
      '}'
    ].join('\n') });
    callGeminiVisionParts(parts, 700, function(err, resp){
      if(err || !resp){ console.log('[VOICE] label-verification vision call failed: ' + (err ? err.message : 'empty response')); callback(null); return; }
      var data = extractFirstJson(extractText(resp.content));
      if(!data || !data.item_name){ console.log('[VOICE] label-verification returned no usable JSON'); callback(null); return; }
      callback(data);
    });
  } catch(e){ console.log('[VOICE] label-verification error: ' + e.message); callback(null); }
}

// STEP 2: pricing research + full listing generation, with Google Search grounding via the
// ":online" OpenRouter suffix so pricing reflects REAL completed-sale data (per spec). Reuses
// buildListingSystemPrompt() verbatim — same Cassini-title / HTML-template / item-specifics rules
// every other pipeline in this app already uses. Returns the parsed listing JSON, or null on failure.
function generateVoiceListingAI(sku, transcript, shelf, pvHints, weightLine, visionInfo, photoBlocks, callback){
  try {
    var v = visionInfo || {};
    var itemName = v.item_name || [pvHints.brand, pvHints.model, pvHints.product_type].filter(Boolean).join(' ');
    var systemPrompt = buildListingSystemPrompt() + '\n\n' +
      'VOICE INTAKE — ADDITIONAL RULES:\n' +
      'Extract a grade letter only when the seller said "grade A/B/C/D". Return it as "grade". If they did not, leave grade empty. Do not guess a grade.\n' +
      'Buyer-facing condition_box and description follow the eBay condition in the user message: New, Open box, Used, or For parts or not working. A for-parts item is for parts or not working.\n' +
      'Follow the CONDITION RULES FOR NEW, SEALED, AND OPEN-BOX ITEMS in the system prompt. Sealed and new old stock stay New even if the box has wear. Open box is New other, not New.\n' +
      'If the seller said the item does not power on, fails, or is for parts, OR you determine grade D, set parts_repair:true and include "For Parts or Repair" in the title.\n' +
      'LOT vs. AVAILABLE QUANTITY — these are NOT the same thing and must not be confused. Both fields are required in the JSON (available_quantity, is_lot, lot_quantity):\n' +
      '"is_lot" true + "lot_quantity" N: the seller is bundling N units into ONE purchase. This includes "lot of two", "lot of 2", "2-pack", "set of 3", "bundle of 10". eBay Quantity / available_quantity stays 1. Put "Lot of N" in the title. Never copy N into available_quantity.\n' +
      '"available_quantity" N: the seller has N SEPARATE identical units a buyer can purchase one at a time. Count digits AND number words: "I have four of these" = 4, "I have 4 available" = 4, "got 3 of these" = 3, "quantity 5" = 5. Do NOT put "Lot of" in the title. is_lot stays false and lot_quantity stays 1.\n' +
      'BOTH: "I have 3 lots of 2" means available_quantity 3 and lot_quantity 2 (three separate listings-worth of a 2-pack, so eBay Quantity is 3 and the title says "Lot of 2").\n' +
      '"a couple", "a few", and "several" are NOT counts. Leave available_quantity at 1 when that is all the seller said.\n' +
      'Default available_quantity to 1 and is_lot to false when the seller said neither.\n\n' +
      'STRICT ANTI-HALLUCINATION RULES FOR condition_box AND description_html:\n' +
      'RULE OF STRICT FACTUALITY: Only state what is explicitly mentioned in the voice transcript or indisputably visible in the photos.\n' +
      'NO UNVERIFIED POSITIVE ASSUMPTIONS: Do NOT guess or assume functional/mechanical integrity. Never say "hinge is sturdy", "buttons are responsive", "ports are clean", or "battery cover is present" unless specifically confirmed in the voice notes or clearly shown attached in photos.\n' +
      'MISSING PARTS ACCURACY: If a compartment is open, empty, or missing in photos and the transcript notes something like "no battery" or "no charger", state only what is missing or visible (e.g. "Battery and battery cover not included"). Never hallucinate that missing covers or accessories are present.\n' +
      'NO INTERNAL LOGISTICS IN BUYER-FACING TEXT: never mention shelf/bin location, the internal SKU or item number, an inventory sticker, or a sticker number (never write "sticker labeled 3172" or "SKU 3172"), or raw scale-weighing instructions (e.g. "put it on the scale", "4 pounds 8 ounces") in the title, condition_box, or description_html — these are warehouse routing details, not something a buyer needs to read. They already flow into their own structured fields.\n' +
      'Keep the condition box strictly factual and concise (2-3 sentences max covering observed cosmetic flaws, testing result, and what is/isn\'t included).\n\n' +
      'LAPTOPS/COMPUTERS — REQUIRED ITEM SPECIFICS: If this item is a laptop, notebook, or netbook, item_specifics MUST include Screen Size, Processor, RAM Size, and Storage Type whenever that information is stated in the transcript or legible in the photos (a BIOS/system-info screen, a spec label on the bottom of the unit, a Windows System page). Only state what you can actually read or was actually spoken — never invent a screen size or processor model that was not confirmed.\n' +
      'ITEM SPECIFIC VALUES MUST BE CLEAN: an aspect value is a short controlled-vocabulary term, not a sentence. Never write a value like "HDD (Not Included)" or "SSD (Not Installed)" — if a component described by an aspect (storage, battery, etc.) is missing, put that fact in condition_box/description_html instead and give the aspect just the plain type (e.g. Storage Type: "HDD") or, if no type is known at all, omit the aspect rather than writing a compound phrase.';
    var chosenLine = '';
    try {
      if(pvHints && pvHints.chosen_condition_id){
        chosenLine = require('./xrt-condition').conditionPromptLine({ condition_override: { id: pvHints.chosen_condition_id }, listing: {}, meta: {} });
      }
    } catch(chosenLineErr){}
    var userMessage = [
      'Seller\'s spoken description (verbatim): ' + (transcript || '(none)'),
      chosenLine,
      '',
      'Item identified from photos: ' + (itemName || '(see photos)'),
      'Brand (from label, if read): ' + (v.brand || pvHints.brand || 'not confirmed'),
      'Model (from label, if read): ' + (v.model || pvHints.model || 'not confirmed'),
      'Category: ' + (v.category || pvHints.product_type || 'not specified'),
      'Included items visible in photos: ' + (v.includes || (pvHints.includes && pvHints.includes.join(', ')) || 'see photos'),
      'Condition notes from photos: ' + (v.condition_notes || 'see photos'),
      'Detected from speech (confirm or correct): grade=' + (pvHints.grade || 'not stated') + ', power test=' + (pvHints.power_test || 'not stated') + ', eBay quantity=' + (pvHints.quantity || 1) + ', lot=' + (pvHints.is_lot && pvHints.lot_quantity > 1 ? ('Lot of ' + pvHints.lot_quantity + ' (one purchase, do not set eBay quantity to the lot size)') : 'not a lot'),
      'Shelf location: ' + (shelf || 'not recorded'),
      'Weight: ' + (weightLine || 'not recorded — use standard small-item shipping'),
      '',
      'Look at the photos provided and generate a complete listing for this item. Use the photos as your primary source of truth for what the item is, what is included, and what condition it is in. Use the seller\'s spoken notes to add any details the photos may not show clearly.',
      '',
      'Search eBay sold listings for accurate current pricing for this exact item with these specifications. Return the listing JSON.'
    ].join('\n');

    var content = (photoBlocks || []).concat([{ type:'text', text: userMessage }]);
    console.log('[VOICE] SKU ' + sku + ' Step 2 — generating listing with ' + (photoBlocks || []).length + ' photos via Gemini Flash (online search)');
    callOpenRouter({
      model: geminiOpenRouterModel(true),
      thinking: GEMINI_THINKING_REASON,
      max_tokens: 4096,
      messages: [ { role:'system', content: systemPrompt }, { role:'user', content: content } ]
    }, function(err, text){
      if(err || !text){ console.log('[VOICE] SKU ' + sku + ' Step 2 failed: ' + (err ? err.message : 'empty response')); callback(null); return; }
      var data = parseGeminiJson(text);
      if(!data || !data.title){ console.log('[VOICE] SKU ' + sku + ' Step 2 failed: could not parse listing JSON'); callback(null); return; }
      callback(data);
    });
  } catch(e){ console.log('[VOICE] SKU ' + sku + ' Step 2 error: ' + e.message); callback(null); }
}

// Voice intake audio transcription (POST /api/voice/transcribe) — replaces the old browser-native
// webkitSpeechRecognition dictation with a server-side Gemini 3.5 Flash-Lite transcription call, so it
// works in any browser that supports MediaRecorder (not just Chrome) and handles quiet speech,
// alphanumeric model numbers, and background warehouse noise far better than on-device recognition.
// base64Audio: raw base64 audio data (no data: URL prefix). mimeType: the MediaRecorder blob's type
// (e.g. "audio/webm", "audio/webm;codecs=opus", "audio/mp4"), used only to pick the format token
// OpenRouter/Gemini expects. callback(null, transcriptText) on success, callback(err) on any
// failure — the route below always degrades to manual typing rather than blocking on this.
function transcribeVoiceAudio(base64Audio, mimeType, callback){
  try {
    var mt = String(mimeType || '').toLowerCase();
    var fmt = 'webm';
    if(mt.indexOf('wav') >= 0) fmt = 'wav';
    else if(mt.indexOf('mp4') >= 0 || mt.indexOf('m4a') >= 0 || mt.indexOf('aac') >= 0) fmt = 'mp4';
    else if(mt.indexOf('ogg') >= 0) fmt = 'ogg';
    else if(mt.indexOf('mpeg') >= 0 || mt.indexOf('mp3') >= 0) fmt = 'mp3';
    else if(mt.indexOf('webm') >= 0) fmt = 'webm';

    var systemPrompt = 'You are an expert audio transcriber for an electronics and merchandise reselling warehouse. Accurately transcribe the spoken audio verbatim. Pay special attention to quiet speech, alphanumeric model numbers (e.g., P4T, DSi, UTL-001), dimensions (e.g., 14x10x6), testing notes, and cosmetic flaw descriptions. Output ONLY the clean transcribed text without markdown formatting or commentary.';

    callOpenRouter({
      model: geminiOpenRouterModel(false),
      thinking: GEMINI_THINKING_EXTRACT,
      max_tokens: 1500,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: [
          { type: 'input_audio', input_audio: { data: base64Audio, format: fmt } },
          { type: 'text', text: 'Transcribe this recording.' }
        ] }
      ]
    }, function(err, text){
      if(err || !text){ callback(err || new Error('empty transcription response')); return; }
      var clean = String(text).trim().replace(/^```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim();
      if(!clean){ callback(new Error('empty transcript after cleanup')); return; }
      callback(null, clean);
    });
  } catch(e){ callback(e); }
}

// Assemble the final listing.json record from the AI pipeline's output (Step 1 vision facts + Step 2
// listing data), in the SAME shape buildVoiceListingRecord() produces so /api/listings, Regenerate,
// and every other consumer of a voice-intake record keep working unchanged. Prices are never left at
// $0: falls through the AI's own numbers, then a safe manual default (per spec).
function assembleVoiceRecordFromAI(sku, shelf, saved, transcript, pvHints, winfo, weightPhotoIndex, noScaleDetected, tier, visionInfo, aiData){
  pvHints = pvHints || {};
  aiData = aiData || {};
  // A grade counts as the operator's choice only when someone said "grade B" (or the
  // form sent a grade). An AI guess, and the B we use when nobody said a grade, do not.
  var explicit = /^[ABCD]$/.test(String(pvHints.grade || '').toUpperCase()) ? String(pvHints.grade).toUpperCase() : '';
  var aiGrade = /^[ABCD]$/.test(String(aiData.grade || '').toUpperCase()) ? String(aiData.grade).toUpperCase() : '';
  var grade = explicit || aiGrade || 'B';
  var chosenVoice = 0;
  try { chosenVoice = require('./xrt-condition').kendallConditionId(pvHints.chosen_condition_id); } catch(e){ chosenVoice = 0; }
  if(chosenVoice){
    grade = require('./xrt-condition').gradeForCondition(chosenVoice) || grade;
    if(!explicit) explicit = grade;
  }
  var spokenParts = !!(pvHints.parts_repair || pvHints.power_test === 'Fail' || explicit === 'D');
  var partsRepair = spokenParts || chosenVoice === 7000 || (!explicit && (!!aiData.parts_repair || grade === 'D'));
  // Notes are authoritative when they state a count. The model field is only a fallback:
  // Flash-Lite follows the JSON example and used to omit available_quantity entirely, and
  // it also copies a lot size into quantity. resolveListingCounts keeps those apart.
  var resolvedCounts = resolveListingCounts(transcript || '', aiData, pvHints);
  var isLot = resolvedCounts.is_lot;
  var lotQty = resolvedCounts.lot_quantity;
  var quantity = resolvedCounts.quantity;
  var condId = chosenVoice || voiceGradeConditionId(grade, partsRepair);

  var v = visionInfo || {};
  // Spoken or typed size fills in when the vision step has no measurements.
  // Otherwise a 2 lb item keeps calculateShippingTier's 15x12x10 box.
  var spokenSize = (typeof parseEnteredMeasure === 'function') ? parseEnteredMeasure(transcript || '') : null;
  if(spokenSize && !(parseFloat(v.item_length) > 0) && spokenSize.length > 0 && spokenSize.width > 0 && spokenSize.height > 0){
    v.item_length = spokenSize.length;
    v.item_width = spokenSize.width;
    v.item_height = spokenSize.height;
  }

  // A measured size picks the box even when the scale read was rejected and there
  // is no shipping tier. No size leaves the weight-band box, if a tier exists.
  var shipInfo, boxPick = null;
  var rawTotalOz = tier ? ((tier.rawLbs * 16) + tier.rawOz) : 0;
  boxPick = selectBestBox(rawTotalOz, v);
  if(tier && boxPick){
    var finalOzTotal = rawTotalOz + boxPick.added_weight_oz;
    tier.finalLbs = Math.floor(finalOzTotal / 16);
    tier.finalOz = finalOzTotal % 16;
    tier.boxSize = boxPick.length + 'x' + boxPick.width + 'x' + boxPick.height; // clean — buildAddItemXml splits this on 'x'
    tier.box_pick_path = boxPick.path || '';
    tier.box_pick_label = boxPick.path_label || '';
  }
  if(tier){
    shipInfo = { shipping_policy: shippingPolicyName(tier.shippingPolicyId), shipping_profile_id: String(tier.shippingPolicyId),
                 listed_weight: tier.finalLbs, listed_weight_unit: 'lbs', box_dimensions: tier.boxSize,
                 polymailer: !!(boxPick && boxPick.box_name === 'Poly Mailer') };
  } else {
    shipInfo = calcShipping(null, null, {});
    if(boxPick){
      shipInfo.box_dimensions = boxPick.length + 'x' + boxPick.width + 'x' + boxPick.height;
      shipInfo.polymailer = boxPick.box_name === 'Poly Mailer';
    }
  }

  var specifics = (aiData.item_specifics && typeof aiData.item_specifics === 'object' && !Array.isArray(aiData.item_specifics)) ? aiData.item_specifics : {};
  if(!specifics.Brand && (v.brand || pvHints.brand)) specifics.Brand = v.brand || pvHints.brand;
  if(!specifics.Model && (v.model || pvHints.model)){ specifics.Model = v.model || pvHints.model; if(!specifics.MPN) specifics.MPN = specifics.Model; }
  applyLotSpecific(specifics, isLot, lotQty);
  // Established rule: serial numbers are never surfaced in item_specifics.
  Object.keys(specifics).forEach(function(k){ if(/^serial(\s|_)?(number|no\.?|#)?$/i.test(String(k).trim()) || /^s\/?n$/i.test(String(k).trim())) delete specifics[k]; });

  // Pre-flight required-specifics resolution (best-effort head start — the real eBay category isn't
  // resolved yet at this point in the pipeline; createEbayListing's Taxonomy-API pre-flight is the
  // authoritative re-check right before AddItem). Heuristically detect a laptop-shaped item from
  // whatever text is available so far and auto-fill category 177's required aspects immediately,
  // so a voice-intake laptop never sits with "Screen Size"/"Processor" missing in the meantime.
  var laptopHint = String(specifics.Type || v.category || pvHints.product_type || aiData.title || '').toLowerCase();
  if(/laptop|notebook|netbook/.test(laptopHint)){
    autoFillRequiredSpecifics(specifics, CATEGORY_REQUIRED_ASPECTS['177'], { model: v.model || pvHints.model, isLot: isLot });
  }

  var title = ensureLotInTitle(String(aiData.title || '').trim().slice(0, 80) ||
    buildCassiniTitle({ brand: v.brand || pvHints.brand, model: v.model || pvHints.model, product_type: v.category || pvHints.product_type,
                         features: pvHints.features, includes: pvHints.includes, grade: grade, parts_repair: partsRepair, is_lot: isLot, lot_quantity: lotQty }), isLot, lotQty);

  function num(x, fb){ var n = parseFloat(x); return (x != null && !isNaN(n) && n > 0) ? n : fb; }
  var avg = num(aiData.avg_sold_price, 0);
  var suggested = num(aiData.suggested_price, avg);
  if(!(avg > 0) && !(suggested > 0)){ avg = 40; suggested = 40; console.log('[VOICE] SKU ' + sku + ' AI returned no price — using manual fallback $40'); }
  if(!(avg > 0)) avg = suggested;
  if(!(suggested > 0)) suggested = avg;
  var priceLow = num(aiData.price_low, Math.round(avg * 0.7));
  var priceHigh = num(aiData.price_high, Math.round(avg * 1.3));
  var accept = num(aiData.accept_price, Math.round(suggested * 0.8));
  var decline = num(aiData.decline_price, Math.round(suggested * 0.6));
  var priceWasFallback = !(num(aiData.avg_sold_price, 0) > 0) && !(num(aiData.suggested_price, 0) > 0) && !(num(aiData.unit_median_price, 0) > 0) && !(num(aiData.lot_comp_median, 0) > 0);

  var voiceFallback = (v.condition_notes || 'See photos.');
  try {
    voiceFallback = require('./xrt-condition').fallbackConditionSentence({
      listing: { condition_id: condId },
      meta: { grade: grade },
      condition_override: chosenVoice ? { id: chosenVoice } : null
    }, (v.condition_notes || 'See photos.'));
  } catch(voiceFallbackErr){}
  var listing = {
    title: title,
    condition_box: String(aiData.condition_box || voiceFallback).trim(),
    description_html: String(aiData.description_html || ('<p>' + title + '</p>')),
    item_specifics: specifics,
    condition_id: condId,
    parts_repair: partsRepair,
    custom_sku: String(sku) + (shelf ? '-' + shelf : ''),
    avg_sold_price: avg, price_low: priceLow, price_high: priceHigh,
    suggested_price: suggested, accept_price: accept, decline_price: decline,
    shipping_policy: shipInfo.shipping_policy, shipping_profile_id: shipInfo.shipping_profile_id,
    listed_weight: shipInfo.listed_weight, listed_weight_unit: shipInfo.listed_weight_unit,
    box_dimensions: shipInfo.box_dimensions, polymailer: !!shipInfo.polymailer,
    // Dimension-aware box pick (only set when the seller spoke dimensions in Step 1 — see
    // selectBestBox). package_length/width/height are the FINAL (post-cut-down) numbers; selected_box
    // is the human label, e.g. "22x13x15 (cut to 22x13x12)", shown in the /api/listings Box: badge.
    package_length: boxPick ? boxPick.length : null,
    package_width: boxPick ? boxPick.width : null,
    package_height: boxPick ? boxPick.height : null,
    selected_box: boxPick ? boxPick.box_name : null,
    box_pick_path: boxPick ? (boxPick.path || '') : '',
    box_pick_label: boxPick ? (boxPick.path_label || '') : '',
    shipping_weight: (boxPick && tier) ? ((tier.rawLbs * 16) + tier.rawOz + boxPick.added_weight_oz) : null,
    package_dimensions: boxPick ? (boxPick.length + 'x' + boxPick.width + 'x' + boxPick.height) : null,
    // category_id/primary_category_id are resolved to a real eBay LEAF category by the
    // orchestrator (resolveLeafCategoryFromTitle) right after this record is built — 0 here
    // is a placeholder only, never what gets written to listing.json on the success path.
    category_id: 0, primary_category_id: 0, is_lot: isLot, lot_quantity: lotQty,
    quantity: quantity,
    unit_median_price: num(aiData.unit_median_price, 0) || null,
    lot_comp_median: num(aiData.lot_comp_median, 0) || 0
  };
  if(isLot && lotQty > 1 && !priceWasFallback) applyLotPrice(listing, lotQty);
  if(priceWasFallback) listing.price_is_fallback = true;

  var meta = {
    sku: sku, grade: grade, grade_explicit: !!explicit, parts_spoken: spokenParts,
    powerTest: pvHints.power_test || (spokenParts ? 'Fail' : null), notes: transcript || '', shelf: shelf || '',
    quantity: quantity, is_lot: isLot, lot_quantity: lotQty, source: 'voice_intake', voice_transcript: transcript || '',
    weight: tier ? (tier.rawLbs + 'lb ' + tier.rawOz + 'oz') : null,
    weightLbs: tier ? tier.rawLbs : null, weightOzPart: tier ? tier.rawOz : null,
    shipping_tier: tier, noWeightFlag: !tier, scale_warning: !!(winfo && winfo.scale_warning),
    weightPhotoIndex: weightPhotoIndex, no_scale_detected: !!noScaleDetected,
    photoCount: saved || 0, timestamp: new Date().toISOString(), processed: true,
    category_name: null,
    package_length: boxPick ? boxPick.length : null,
    package_width: boxPick ? boxPick.width : null,
    package_height: boxPick ? boxPick.height : null,
    selected_box: boxPick ? boxPick.box_name : null,
    box_pick_path: boxPick ? (boxPick.path || '') : '',
    box_pick_label: boxPick ? (boxPick.path_label || '') : ''
  };

  // Spoken or typed size, kept beside the scale reading. selectBestBox already
  // read this same text above when the vision step had no measurements.
  var spokenMeasure = (typeof parseEnteredMeasure === 'function') ? parseEnteredMeasure(transcript || '') : null;
  if(spokenMeasure){
    meta.entered_length = spokenMeasure.length;
    meta.entered_width = spokenMeasure.width;
    meta.entered_height = spokenMeasure.height;
    meta.entered_weight_lbs = spokenMeasure.weight_lbs;
    meta.entered_weight_oz = spokenMeasure.weight_oz;
  }
  if(winfo && ((parseFloat(winfo.lbs) || 0) > 0 || (parseFloat(winfo.oz) || 0) > 0)){
    meta.scale_lbs = winfo.lbs;
    meta.scale_oz = winfo.oz;
  }

  // Scale photo excluded from eBay listing downloads (established rules 26/27).
  var outputPhotos = [];
  for(var i = 1; i <= (saved || 0); i++){ if(i !== weightPhotoIndex) outputPhotos.push('photo_' + i); }

  var record = {
    sku: sku, meta: meta, listing: listing, source: 'voice_intake',
    visionData: { item_name: v.item_name || title, brand: v.brand || pvHints.brand || '', model: v.model || pvHints.model || '' },
    quantity: quantity, photoCount: saved || 0, outputPhotos: outputPhotos,
    weight: meta.weight, shipping_tier: tier, shippingInfo: shipInfo,
    partsRepair: partsRepair, condition_id: condId, weightPhotoIndex: weightPhotoIndex,
    entered_length: meta.entered_length, entered_width: meta.entered_width, entered_height: meta.entered_height,
    entered_weight_lbs: meta.entered_weight_lbs, entered_weight_oz: meta.entered_weight_oz,
    scale_lbs: meta.scale_lbs != null ? meta.scale_lbs : null, scale_oz: meta.scale_oz != null ? meta.scale_oz : null,
    scale_warning: !!(winfo && winfo.scale_warning), no_scale_detected: !!noScaleDetected,
    noWeightFlag: !tier, threshold: MIN_THRESHOLD, belowThreshold: (suggested > 0 && suggested < MIN_THRESHOLD),
    generatedAt: meta.timestamp
  };
  // Packaging keywords (sealed / NOS / open box) override a guessed or default grade.
  // require() is inside this function so the test suite can eval it on its own.
  try { require('./xrt-condition').applyRecord(record); }
  catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' voice apply failed: ' + condErr.message); }
  if(chosenVoice){
    try { require('./xrt-condition').stampChosenCondition(record, chosenVoice, 'intake'); }
    catch(stampErr){ console.log('[CONDITION] SKU ' + sku + ' voice stamp failed: ' + stampErr.message); }
  }
  // Universal Value Sanitizer (Error 240 prevention) — clean before this ever hits disk.
  return sanitizeListingData(record);
}

// ── eBay TOKEN HELPERS (Feature 9) ──
function readEbayTokens(){
  // OAuth tokens in ebay-tokens.json are the single source of truth. The
  // EBAY_USER_TOKEN env var is an Auth'n'Auth token with limited scopes that
  // returns 403 on the Sell/Inventory APIs, so it is NEVER used here.
  try { if(fs.existsSync(EBAY_TOKENS_FILE)) return JSON.parse(fs.readFileSync(EBAY_TOKENS_FILE,'utf8')); } catch(e){}
  return null;
}
function writeEbayTokens(t){
  try { fs.writeFileSync(EBAY_TOKENS_FILE, JSON.stringify(t, null, 2)); }
  catch(e){ console.log('[EBAY] token write error:', e.message); }
}
function ebayStatus(){
  var t = readEbayTokens();
  if(!t || !t.access_token) return {connected:false, account:'xtremeco-recytech'};
  var expired = t.expires_at && Date.now() > t.expires_at;
  return {connected: !expired, expired: !!expired, expires_at: t.expires_at || null, scope: t.scope || '', account:'xtremeco-recytech'};
}
function refreshErrorText(data){
  try {
    var j = JSON.parse(data);
    return String(j.error_description || j.error || 'refresh failed').slice(0, 180);
  } catch(e){
    return 'refresh failed';
  }
}
function refreshEbayToken(callback, opts){
  opts = opts || {};
  var t = readEbayTokens();
  if(!t || !t.refresh_token){ callback(new Error('No refresh token')); return; }
  var basic = Buffer.from(EBAY_APP_ID + ':' + EBAY_CERT_ID).toString('base64');
  var body = 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(t.refresh_token);
  if(!opts.omitScope) body += '&scope=' + encodeURIComponent(EBAY_SCOPES.join(' '));
  var options = {hostname: EBAY_BASE.replace('https://',''), path:'/identity/v1/oauth2/token', method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded','Authorization':'Basic '+basic,'Content-Length':Buffer.byteLength(body)}};
  var finished = false;
  function done(err, token){
    if(finished) return;
    finished = true;
    callback(err, token);
  }
  var req = https.request(options, function(res){
    var data=''; res.on('data',function(c){data+=c;});
    res.on('end',function(){
      var j = null;
      try { j = JSON.parse(data); } catch(e){ j = null; }
      if(j && j.access_token){
        t.access_token = j.access_token;
        t.expires_at = Date.now() + ((j.expires_in || 7200) * 1000);
        if(j.refresh_token) t.refresh_token = j.refresh_token;
        if(j.scope) t.scope = j.scope;
        writeEbayTokens(t);
        done(null, t.access_token);
        return;
      }
      if(!opts.omitScope && /invalid_scope/i.test(data)){
        finished = true;
        refreshEbayToken(callback, { omitScope: true });
        return;
      }
      done(new Error(refreshErrorText(data)));
    });
  });
  req.on('error', function(e){ done(e); });
  req.write(body); req.end();
}
function getEbayToken(callback){
  // Inventory/Sell API calls MUST use the OAuth token from ebay-tokens.json,
  // never the EBAY_USER_TOKEN env var (Auth'n'Auth token → 403 Access Denied).
  var t = readEbayTokens();
  if(!t || !t.access_token){ callback(new Error('No eBay token on file. Reconnect eBay from the listings page.')); return; }
  var exp = Number(t.expires_at);
  if(isFinite(exp) && exp > 0 && Date.now() > (exp - 60000) && t.refresh_token){
    refreshEbayToken(function(err, token){
      if(!err && token){ callback(null, token); return; }
      console.log('[EBAY] refresh failed, using the current access token — ' + String(err && err.message || 'no new token').slice(0, 180));
      callback(null, t.access_token);
    });
    return;
  }
  callback(null, t.access_token);
}
// Generic JSON request to eBay REST APIs
function ebayApi(method, urlPath, token, bodyObj, callback){
  var body = bodyObj ? JSON.stringify(bodyObj) : '';
  var options = {hostname: EBAY_BASE.replace('https://',''), path: urlPath, method: method,
    headers:{'Content-Type':'application/json','Accept':'application/json','Authorization':'Bearer '+token,
      'Content-Language':'en-US','Content-Length':Buffer.byteLength(body)}};
  var req = https.request(options, function(res){
    var data=''; res.on('data',function(c){data+=c;});
    res.on('end',function(){
      var parsed=null; try{ parsed = data ? JSON.parse(data) : {}; }catch(e){ parsed={raw:data}; }
      callback(null, res.statusCode, parsed);
    });
  });
  req.on('error', function(e){ callback(e); });
  if(body) req.write(body);
  req.end();
}
// Authenticated eBay call: gets the OAuth token, and on a 401 it force-refreshes
// the token and retries the request exactly once. callback(err, statusCode, body).
function ebayCall(method, urlPath, bodyObj, callback){
  getEbayToken(function(tErr, token){
    if(tErr){ callback(tErr); return; }
    ebayApi(method, urlPath, token, bodyObj, function(e, sc, r){
      if(e){ callback(e); return; }
      if(sc === 401){
        console.log('[EBAY] 401 on', method, urlPath, '- refreshing token and retrying once');
        refreshEbayToken(function(rErr, newTok){
          if(rErr || !newTok){ callback(null, sc, r); return; }
          ebayApi(method, urlPath, newTok, bodyObj, function(e2, sc2, r2){
            if(e2){ callback(e2); return; }
            callback(null, sc2, r2);
          });
        });
        return;
      }
      callback(null, sc, r);
    });
  });
}
// Does an eBay error response contain a given errorId?
function ebayHasError(r, id){
  return !!(r && Array.isArray(r.errors) && r.errors.some(function(e){ return e.errorId === id; }));
}

// ── eBay BUSINESS POLICIES (Account API) ──
function readEbayPolicies(){
  try { if(fs.existsSync(EBAY_POLICIES_FILE)) return JSON.parse(fs.readFileSync(EBAY_POLICIES_FILE,'utf8')); } catch(e){}
  return null;
}
function writeEbayPolicies(p){
  try { fs.writeFileSync(EBAY_POLICIES_FILE, JSON.stringify(p, null, 2)); } catch(e){ console.log('[EBAY] policies write error:', e.message); }
}
// Map our shipping policy name (GA / FedEx / Heavy) to the best-matching fulfillment policy id
function pickShippingPolicyId(fulfillment, shippingPolicyName){
  if(!fulfillment || !fulfillment.length) return null;
  var name = String(shippingPolicyName || '').toLowerCase();
  var key = name.indexOf('fedex') >= 0 ? 'fedex'
          : (name.indexOf('heavy') >= 0 || name.indexOf('calculated') >= 0) ? 'heav'
          : 'ga';
  var match = fulfillment.filter(function(p){ return String(p.name || '').toLowerCase().indexOf(key) >= 0; })[0];
  return (match || fulfillment[0]).id;
}
// Fetch all three business policy types, assemble + store ebay-policies.json
function fetchEbayPolicies(callback){
  var mk = '?marketplace_id=EBAY_US';
  ebayCall('GET', '/sell/account/v1/fulfillment_policy' + mk, null, function(e1, s1, r1){
    if(e1){ callback(e1); return; }
    ebayCall('GET', '/sell/account/v1/payment_policy' + mk, null, function(e2, s2, r2){
      if(e2){ callback(e2); return; }
      ebayCall('GET', '/sell/account/v1/return_policy' + mk, null, function(e3, s3, r3){
        if(e3){ callback(e3); return; }
        var fulfillment = ((r1 && r1.fulfillmentPolicies) || []).map(function(p){ return {id: p.fulfillmentPolicyId, name: p.name}; });
        var payment     = ((r2 && r2.paymentPolicies)     || []).map(function(p){ return {id: p.paymentPolicyId,     name: p.name}; });
        var ret         = ((r3 && r3.returnPolicies)      || []).map(function(p){ return {id: p.returnPolicyId,      name: p.name}; });
        var policies = {
          fulfillment: fulfillment, payment: payment, return: ret,
          fulfillment_id: fulfillment[0] ? fulfillment[0].id : null,
          payment_id: payment[0] ? payment[0].id : null,
          return_id: ret[0] ? ret[0].id : null,
          shipping_map: {
            'GA 6lbs or less':    pickShippingPolicyId(fulfillment, 'GA 6lbs or less'),
            'FedEx 6lbs or more': pickShippingPolicyId(fulfillment, 'FedEx 6lbs or more'),
            'Heavy Calculated':   pickShippingPolicyId(fulfillment, 'Heavy Calculated')
          },
          fetched_at: new Date().toISOString()
        };
        writeEbayPolicies(policies);
        console.log('[EBAY] policies fetched - fulfillment:', fulfillment.length, 'payment:', payment.length, 'return:', ret.length);
        callback(null, policies);
      });
    });
  });
}
// Create the Clovis CA merchant location (idempotent; 25803 = already exists)
function createMerchantLocation(callback){
  var locBody = {
    location:{address:{addressLine1:"Clovis CA",city:"Clovis",stateOrProvince:"CA",postalCode:"93612",country:"US"}},
    locationTypes:["WAREHOUSE"],
    name:"XRT Electronics Clovis",
    merchantLocationStatus:"ENABLED"
  };
  ebayCall('POST', '/sell/inventory/v1/location/xrt-clovis', locBody, function(e, sc, r){
    if(e){ callback(e); return; }
    var exists = ebayHasError(r, 25803);
    if(sc < 400 || exists){ callback(null, {location_key:'xrt-clovis', already_existed: exists}); }
    else { callback(new Error('location create failed (' + sc + ')')); }
  });
}
// Split a string into pieces each <= limit chars, breaking at natural points
// (commas first, then spaces; a single over-long token is hard-sliced as a last resort).
function splitToLimit(str, limit){
  str = String(str == null ? '' : str).trim();
  if(!str) return [];
  if(str.length <= limit) return [str];
  var out = [];
  var commaParts = str.split(',').map(function(s){ return s.trim(); }).filter(Boolean);
  if(commaParts.length > 1){
    commaParts.forEach(function(p){ out = out.concat(splitToLimit(p, limit)); });
    return out;
  }
  // No usable commas — pack words up to the limit
  var words = str.split(/\s+/);
  var cur = '';
  words.forEach(function(w){
    if(w.length > limit){ // single word longer than the limit
      if(cur){ out.push(cur); cur = ''; }
      for(var i = 0; i < w.length; i += limit) out.push(w.slice(i, i + limit));
      return;
    }
    if((cur ? cur.length + 1 : 0) + w.length <= limit){ cur = cur ? cur + ' ' + w : w; }
    else { if(cur) out.push(cur); cur = w; }
  });
  if(cur) out.push(cur);
  return out;
}

// eBay enforces a 65-character maximum per item-specific (aspect) value.
// Splits over-long values at natural break points, always splits Features on
// commas into separate entries, and removes empty/duplicate values.
function trimAspects(aspects){
  var LIMIT = 65;
  var out = {};
  Object.keys(aspects || {}).forEach(function(k){
    var raw = aspects[k];
    if(!Array.isArray(raw)) raw = [raw];
    var vals = [];
    raw.forEach(function(v){
      if(v === null || v === undefined) return;
      var s = String(v).trim();
      if(!s) return;
      // Features (or any comma-separated value) -> split on commas into separate entries
      if(k === 'Features' || s.indexOf(',') >= 0){
        s.split(',').forEach(function(part){
          part = part.trim();
          if(part) vals = vals.concat(splitToLimit(part, LIMIT));
        });
      } else {
        vals = vals.concat(splitToLimit(s, LIMIT));
      }
    });
    // remove empties + dedupe (preserve order)
    var seen = {}, cleaned = [];
    vals.forEach(function(v){ v = String(v).trim(); if(v && !seen[v]){ seen[v] = 1; cleaned.push(v); } });
    if(cleaned.length) out[k] = cleaned;
  });
  return out;
}

// Pre-flight validation before publishing an offer. Returns an array of
// human-readable problems, or null if everything is OK.
function validateForPublish(record){
  var listing = (record && record.listing) || {};
  var problems = [];
  var title = listing.title || '';
  if(!title){ problems.push('Title is missing.'); }
  else if(title.length > 80){ problems.push('Title is ' + title.length + ' characters (max 80) — shorten it.'); }
  var price = parseFloat(listing.suggested_price || listing.avg_sold_price || 0);
  if(!(price > 0)){ problems.push('Price must be greater than 0 (set suggested_price or avg_sold_price).'); }
  // Aspects: after trimAspects every value must be <= 65 chars
  var aspects = {};
  var spec = listing.item_specifics || {};
  Object.keys(spec).forEach(function(k){ var v = spec[k]; if(v === null || v === undefined || v === '') return; aspects[k] = Array.isArray(v) ? v.map(String) : [String(v)]; });
  aspects = trimAspects(aspects);
  Object.keys(aspects).forEach(function(k){
    aspects[k].forEach(function(v){
      if(String(v).length > 65){ problems.push('Item specific "' + k + '" has a value over 65 characters: "' + String(v).slice(0, 40) + '...".'); }
    });
  });
  return problems.length ? problems : null;
}

// Map processor grade letter → eBay Inventory API condition enum + Trading condition ID
function gradeToEbayCondition(grade, partsRepair){
  if(partsRepair || grade === 'D') return {enum:'FOR_PARTS_OR_NOT_WORKING', id:7000};
  if(grade === 'A') return {enum:'NEW', id:1000};
  return {enum:'USED_VERY_GOOD', id:3000};
}
// Map our grade -> the correct eBay condition ID for the item's category.
// Most electronics and Audio/Musical instruments share the same mapping.
// Grade -> eBay ConditionID. `validIds` (from GetCategoryFeatures ConditionValues) is authoritative
// when supplied — condition IDs are PER-CATEGORY, not global.
//
// Kendall's four ids only. Grade C is Used 3000. A category that advertises
// 5000 (Used Good) must not pull a grade-C item onto 5000. If the list omits
// his id, send it anyway rather than the category's first value.
function conditionIdForCategory(grade, categoryId, partsRepair, validIds){
  var idMap = { A:1000, B:3000, C:3000, D:7000 };
  var g = String(grade || '').toUpperCase();
  var id = partsRepair ? 7000 : (idMap[g] || 3000);
  if(validIds && validIds.length){
    var allowed = { '1000': 1000, '1500': 1500, '3000': 3000, '7000': 7000 };
    if(allowed[String(id)] && validIds.indexOf(String(id)) >= 0) return id;
  }
  return id;
}
// eBay Inventory API uses condition enums; map an ID back to its enum.
function conditionIdToEnum(id){
  id = parseInt(id, 10);
  if(id === 1000) return 'NEW';
  if(id === 1500) return 'NEW_OTHER';
  if(id === 3000) return 'USED_VERY_GOOD';
  if(id === 7000) return 'FOR_PARTS_OR_NOT_WORKING';
  return 'USED_VERY_GOOD';
}

function callGemini(options, body, callback) {
  // Route through OpenRouter to bypass Google IP restrictions.
  // options.path is the native generateContent URL (geminiGenerateContentPath).
  // The request that leaves the server is the OpenRouter body below.
  var geminiBody = JSON.parse(body);
  var orBody;
  try {
    assertFlashLiteGenerateBody(geminiBody);
    var messages = [];
    if(geminiBody.systemInstruction && geminiBody.systemInstruction.parts){
      var sysText = geminiBody.systemInstruction.parts.map(function(p){ return (p && p.text) || ''; }).join('\n').trim();
      if(sysText) messages.push({ role:'system', content: sysText });
    }
    var parts = geminiBody.contents[0].parts;
    var content = [];
    parts.forEach(function(part) {
      if(part.text) {
        content.push({type:'text', text:part.text});
      } else if(part.inline_data) {
        content.push({type:'image_url', image_url:{url:'data:'+part.inline_data.mime_type+';base64,'+part.inline_data.data}});
      }
    });
    messages.push({role:'user', content:content});
    var useSearch = geminiBody.tools && geminiBody.tools.some(function(t){ return t.google_search !== undefined; });
    var cfg = geminiBody.generationConfig || {};
    var tc = cfg.thinkingConfig || {};
    orBody = JSON.stringify(assertFlashLiteChatBody(buildOpenRouterGeminiPayload({
      model: geminiOpenRouterModel(!!useSearch),
      max_tokens: cfg.maxOutputTokens || 300,
      messages: messages,
      thinking: tc.thinkingLevel || tc.thinking_level || GEMINI_THINKING_EXTRACT
    })));
  } catch(e) {
    callback(e);
    return;
  }

  var orOptions = {
    hostname: 'openrouter.ai',
    path: '/api/v1/chat/completions',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + OPENROUTER_KEY,
      'HTTP-Referer': 'https://xrt-scanner.onrender.com',
      'X-Title': 'XRT Scanner',
      'Content-Length': Buffer.byteLength(orBody)
    }
  };

  var req = https.request(orOptions, function(res) {
    var data = '';
    res.on('data', function(c) { data += c; });
    res.on('end', function() {
      console.log('[GEMINI] Status:', res.statusCode);
      if(res.statusCode !== 200) console.log('[GEMINI] Error:', data.slice(0,300));
      try {
        var parsed = JSON.parse(data);
        // Convert OpenRouter response back to Gemini format
        var geminiResponse = {
          candidates: [{
            content: {
              parts: [{
                text: parsed.choices && parsed.choices[0] ? parsed.choices[0].message.content : ''
              }]
            }
          }]
        };
        callback(null, geminiResponse);
      }
      catch(e) { callback(new Error('Parse failed: ' + e.message)); }
    });
  });
  req.on('error', function(e) { console.log('[GEMINI] Network error:', e.message); callback(e); });
  req.write(orBody);
  req.end();
}

function callOpenRouter(payload, callback) {
  var body;
  try {
    body = JSON.stringify(assertFlashLiteChatBody(buildOpenRouterGeminiPayload(payload)));
  } catch(e) {
    callback(e);
    return;
  }

  var options = {
    hostname: 'openrouter.ai',
    path: '/api/v1/chat/completions',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + OPENROUTER_KEY,
      'HTTP-Referer': 'https://xrt-scanner.onrender.com',
      'X-Title': 'XRT Scanner',
      'Content-Length': Buffer.byteLength(body)
    }
  };

  var req = https.request(options, function(res) {
    var data = '';
    res.on('data', function(c) { data += c; });
    res.on('end', function() {
      console.log('[OPENROUTER] Status:', res.statusCode);
      if(res.statusCode !== 200) console.log('[OPENROUTER] Error:', data.slice(0,300));
      try {
        var parsed = JSON.parse(data);
        var text = parsed.choices && parsed.choices[0] ? parsed.choices[0].message.content : '';
        callback(null, text);
      }
      catch(e) { callback(new Error('Parse failed')); }
    });
  });
  req.on('error', function(e) { console.log('[OPENROUTER] Network error:', e.message); callback(e); });
  req.write(body);
  req.end();
}

// ── Gemini Flash-Lite vision (via OpenRouter) — the single vision path for XRT.
// Accepts ordered parts: {text:'...'} and/or {b64:'<base64 jpeg>'} and/or {url:'https://...'}.
// Sends them as OpenRouter text / image_url blocks and hands back an Anthropic-SHAPED response
// ({content:[{type:'text',text}]}) so every existing extractText()/extractFirstJson() call site is
// unchanged. Matches the model + transport already used by the main listing pipeline.
function callGeminiVisionParts(parts, maxTokens, callback){
  var content = (Array.isArray(parts) ? parts : []).map(function(p){
    if(p && p.b64) return { type:'image_url', image_url:{ url:'data:image/jpeg;base64,' + p.b64 } };
    if(p && p.url) return { type:'image_url', image_url:{ url: String(p.url) } };
    return { type:'text', text: String((p && p.text) || '') };
  });
  callOpenRouter({
    model: geminiOpenRouterModel(false),
    thinking: GEMINI_THINKING_EXTRACT,
    max_tokens: maxTokens || 1024,
    messages: [{ role:'user', content: content }]
  }, function(err, text){
    if(err){ callback(err, null); return; }
    callback(null, { content: [ { type:'text', text: (text || '') } ] });
  });
}

// FIX 1: optional `sharp` used ONLY to compress the COPY of each photo sent to the model. The original
// file on disk is never modified and the eBay upload pipeline (createImageFromUrl/getImage) always uses
// the full-resolution original. If sharp is not installed the original bytes are sent unchanged.
var _sharp = null;
try { _sharp = require('sharp'); console.log('[PHOTO] sharp available — compressing photos for the model'); }
catch(e){ _sharp = null; console.log('[PHOTO] sharp not installed — sending original photos to the model (add sharp to package.json to enable compression)'); }
// Compress an image buffer for the model: longest side <= 1024px (aspect kept), JPEG quality 85. Async.
// Falls back to the original buffer on any failure — never throws, never blocks listing generation.
function compressForModel(buf, label, cb){
  if(!_sharp){ cb(buf); return; }
  try {
    _sharp(buf).rotate().resize({ width:1024, height:1024, fit:'inside', withoutEnlargement:true }).jpeg({ quality:85 }).toBuffer()
      .then(function(out){
        if(out && out.length){
          console.log('[PHOTO] compressed ' + Math.round(buf.length/1024) + 'KB → ' + Math.round(out.length/1024) + 'KB for model analysis (original file untouched)');
          cb(out);
        } else { cb(buf); }
      })
      .catch(function(e){ console.log('[PHOTO] compression failed for ' + label + ', using original: ' + e.message); cb(buf); });
  } catch(e){ console.log('[PHOTO] compression failed for ' + label + ', using original: ' + e.message); cb(buf); }
}
// Build base64 image content blocks from a listing's LOCAL photo files (Render persistent disk). The
// scale/weight photo (last) is never included — it is for weight OCR only. Selection: 1-7 photos -> all
// except the scale photo; 8+ photos -> first 6 plus any testing/screen photos; scale photo always skipped.
// Each photo is COMPRESSED for the model (original file untouched). Async — calls back with the blocks array.
function buildLocalPhotoBase64Blocks(itemDir, photoCount, weightIdx, testingPhotos, sku, callback){
  var blocks = [];
  function done(){ if(typeof callback === 'function') callback(blocks); }
  try {
    photoCount = parseInt(photoCount, 10) || 0;
    if(!itemDir || photoCount < 1){ done(); return; }
    var scaleIdx = (parseInt(weightIdx, 10) || 0) || photoCount; // scale/weight photo is captured last
    var mainIdxs = [];
    for(var n = 1; n <= photoCount; n++){ if(n !== scaleIdx) mainIdxs.push(n); }
    var files = [];
    if(photoCount <= 7){ mainIdxs.forEach(function(i){ files.push('photo_' + i + '.jpg'); }); }
    else { mainIdxs.slice(0, 6).forEach(function(i){ files.push('photo_' + i + '.jpg'); }); }
    // Testing/screen photos are the strongest functionality evidence — always include them (stored separately).
    (Array.isArray(testingPhotos) ? testingPhotos : []).forEach(function(f){
      var name = String(f || '').replace(/^.*[\\/]/, '');
      if(name && files.indexOf(name) < 0) files.push(name);
    });
    var i = 0;
    function nextFile(){
      if(i >= files.length){ done(); return; }
      var name = files[i]; i++;
      var p = path.join(itemDir, name);
      var buf;
      try { buf = fs.readFileSync(p); }
      catch(e){ console.log('[LISTING] skipping unreadable photo ' + p + ' for SKU ' + sku); nextFile(); return; }
      compressForModel(buf, 'SKU ' + sku + ' ' + name, function(outBuf){
        try { blocks.push({ type:'image', source:{ type:'base64', media_type:'image/jpeg', data: (outBuf || buf).toString('base64') } }); } catch(e2){}
        nextFile();
      });
    }
    nextFile();
  } catch(e){ console.log('[LISTING] base64 photo build error for SKU ' + sku + ': ' + e.message); done(); }
}
// Call Claude with pre-built image content blocks ahead of the text prompt so Sonnet writes the listing
// from what it observes. With no blocks it sends the text-only prompt. If the image-included call fails
// (e.g. an unreadable/inaccessible image), it falls back to a text-only call once so generation never
// breaks because of a photo. Rate-limit/overload responses pass straight through. basePayload omits `messages`.
function extractText(content) {
  return (content||[]).filter(function(b){return b.type==='text';}).map(function(b){return b.text;}).join('');
}

function extractResult(text, fallbackName) {
  var depth=0,start=-1;
  for(var i=0;i<text.length;i++){
    if(text[i]==='{'){if(depth===0)start=i;depth++;}
    else if(text[i]==='}' && depth>0){depth--;if(depth===0&&start!==-1){try{return JSON.parse(text.slice(start,i+1));}catch(e){start=-1;}}}
  }
  var vm=text.match(/"verdict"\s*:\s*"(KEEP|LOT|RECYCLE)"/i);
  var nm=text.match(/"item_name"\s*:\s*"([^"]{3,})"/);
  var pm=text.match(/"avg_sold_price"\s*:\s*(\d+(?:\.\d+)?)/);
  var rm=text.match(/"reason"\s*:\s*"([^"]{5,})"/);
  return {
    verdict: vm?vm[1].toUpperCase():'KEEP',
    item_name: nm?nm[1]:(fallbackName||'Set aside for review'),
    avg_sold_price: pm?parseFloat(pm[1]):0,
    reason: rm?rm[1]:'Uncertain - set aside for processor review.'
  };
}

// Extract the first balanced top-level JSON object from a string (handles
// model output that wraps JSON in prose or markdown fences).
function extractFirstJson(text){
  if(!text) return null;
  var depth=0,start=-1;
  for(var i=0;i<text.length;i++){
    if(text[i]==='{'){if(depth===0)start=i;depth++;}
    else if(text[i]==='}' && depth>0){depth--;if(depth===0&&start!==-1){try{return JSON.parse(text.slice(start,i+1));}catch(e){start=-1;}}}
  }
  return null;
}

function parseBody(req, callback) {
  var body = '';
  req.on('data', function(c) { body += c; });
  req.on('end', function() {
    try { callback(null, JSON.parse(body)); }
    catch(e) { callback(new Error('Bad JSON')); }
  });
}

function sendJSON(res, code, obj) {
  res.writeHead(code, {'Content-Type':'application/json'});
  res.end(JSON.stringify(obj));
}

function xrtSecure(req){
  var proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https';
}
function xrtSession(req){
  var token = access.readCookie(req.headers.cookie, 'xrt_session');
  return access.readSessionToken(token, process.env);
}
function xrtSendLogin(req, res, message){
  if(String(req.url || '').indexOf('/api/') === 0){
    sendJSON(res, 401, { error: message || 'Login required' });
    return;
  }
  res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(access.loginPageHtml(message || ''));
}
const server = http.createServer(function(req, res) {
  var origin = access.corsAllowOrigin(req.headers.origin, req.headers['x-forwarded-host'] || req.headers.host, req.headers['x-forwarded-proto']);
  if(origin){
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods','GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}

  var reqPath = String(req.url || '/').split('?')[0];
  if(req.method==='GET' && reqPath === '/login'){
    if(!access.pinsConfigured(process.env)){
      res.writeHead(503, { 'Content-Type':'text/html; charset=utf-8' });
      res.end('<p>' + access.setupMessage() + '</p>');
      return;
    }
    res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' });
    res.end(access.loginPageHtml(''));
    return;
  }
  if(req.method==='POST' && reqPath === '/api/login'){
    if(!access.pinsConfigured(process.env)){ sendJSON(res, 503, { error: access.setupMessage() }); return; }
    parseBody(req, function(err, body){
      var pin = body && (body.pin || body.password);
      if(!pin && req.headers['content-type'] && String(req.headers['content-type']).indexOf('application/x-www-form-urlencoded') >= 0){
        // parseBody only accepts JSON. Read raw from a form by re-reading is too late.
      }
      var role = access.roleForPin(pin, process.env);
      if(!role){ sendJSON(res, 401, { error: 'That PIN is not recognized.' }); return; }
      var token = access.signSession(role, process.env);
      res.setHeader('Set-Cookie', access.sessionCookie(token, xrtSecure(req)));
      if(req.headers['content-type'] && String(req.headers['content-type']).indexOf('application/json') >= 0){
        sendJSON(res, 200, { success:true, role: role });
        return;
      }
      res.writeHead(302, { Location: '/processor' });
      res.end();
    });
    return;
  }
  if(req.method==='POST' && reqPath === '/api/logout'){
    res.setHeader('Set-Cookie', access.clearCookie(xrtSecure(req)));
    sendJSON(res, 200, { success:true });
    return;
  }
  // Nightly pull (Buddy): curl -fsS -H "Authorization: Bearer $XRT_BACKUP_TOKEN" https://<render-host>/api/backup -o xrt-backup.tar.gz
  // The file is named xrt-backup-YYYY-MM-DD.tar.gz and excludes ebay-tokens.json.
  if(req.method==='GET' && reqPath === '/api/backup'){
    var tok = access.backupTokenOk(req.headers.authorization || req.headers['x-backup-token'], process.env);
    if(!tok.ok){ sendJSON(res, tok.status, { error: tok.error }); return; }
    var stamp = new Date().toISOString().slice(0, 10);
    var filename = 'xrt-backup-' + stamp + '.tar.gz';
    res.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Content-Disposition': 'attachment; filename="' + filename + '"',
      'Cache-Control': 'no-store'
    });
    var tar = child_process.spawn('tar', ['-czf', '-', '--exclude=ebay-tokens.json', '--exclude=safety-snapshots', '-C', DATA_DIR, '.'], { stdio: ['ignore', 'pipe', 'pipe'] });
    tar.stdout.pipe(res);
    tar.on('error', function(){ try { res.end(); } catch(e){} });
    return;
  }

  if(!access.isPublicPath(req.method, req.url)){
    if(!access.pinsConfigured(process.env)){
      var setup = access.setupMessage();
      if(reqPath.indexOf('/api/') === 0) sendJSON(res, 503, { error: setup });
      else { res.writeHead(503, { 'Content-Type':'text/html; charset=utf-8' }); res.end('<p>' + setup + '</p>'); }
      return;
    }
    var sess = xrtSession(req);
    if(!sess){ xrtSendLogin(req, res, ''); return; }
    if(access.isAdminOnly(req.method, req.url) && sess.role !== 'admin'){
      sendJSON(res, 403, { error: 'Kendall (admin) has to do that.' });
      return;
    }
    req.xrtRole = sess.role;
  }

  if(handleSellerOps(req, res)) return;

  // ── SCANNER ROUTES ──
  if(req.method==='GET' && req.url==='/'){
    res.writeHead(200,{'Content-Type':'text/html'});
    var scannerPage = SCANNER_HTML.replace('</head>', '<link rel="manifest" href="/manifest-scanner.json"><link rel="apple-touch-icon" href="/icon-scanner-192.png"></head>');
    res.end(scannerPage);
    return;
  }

  // Health check (UptimeRobot). Tolerate HEAD (UptimeRobot's default probe
  // method) plus query strings / trailing slash so it never falls through to 404.
  if((req.method==='GET' || req.method==='HEAD') && /^\/ping\/?(\?|$)/.test(req.url)){
    if(req.method==='HEAD'){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end();
      return;
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({status:'ok'}));
    return;
  }

  // Get next SKU from server (shared across all phones)
  if(req.method==='GET' && req.url==='/api/next-sku'){
    var nextSku = peekNextSku();
    sendJSON(res,200,{sku:nextSku});
    return;
  }

  // Claim next SKU (called when processor starts a new item)
  if(req.method==='POST' && req.url==='/api/claim-sku'){
    var claimedSku = getNextSku();
    console.log('[SKU] Claimed SKU:', claimedSku);
    sendJSON(res,200,{sku:claimedSku});
    return;
  }

  // PWA manifest for scanner
  if(req.method==='GET' && req.url==='/manifest-scanner.json'){
    res.writeHead(200,{'Content-Type':'application/manifest+json'});
    res.end(JSON.stringify({
      name: 'XRT Floor Scanner',
      short_name: 'XRT Scan',
      description: 'XRT e-waste intake sorting scanner',
      start_url: '/',
      display: 'fullscreen',
      orientation: 'portrait',
      background_color: '#000000',
      theme_color: '#000000',
      icons: [
        {src:'/icon-scanner-192.png', sizes:'192x192', type:'image/png', purpose:'any maskable'},
        {src:'/icon-scanner-512.png', sizes:'512x512', type:'image/png', purpose:'any maskable'}
      ]
    }));
    return;
  }

  // PWA manifest for processor
  if(req.method==='GET' && req.url==='/manifest-processor.json'){
    res.writeHead(200,{'Content-Type':'application/manifest+json'});
    res.end(JSON.stringify({
      name: 'XRT Processor',
      short_name: 'XRT Process',
      description: 'XRT item processing and listing tool',
      start_url: '/processor',
      display: 'fullscreen',
      orientation: 'portrait',
      background_color: '#0f0f0f',
      theme_color: '#0f0f0f',
      icons: [
        {src:'/icon-processor-192.png', sizes:'192x192', type:'image/png', purpose:'any maskable'},
        {src:'/icon-processor-512.png', sizes:'512x512', type:'image/png', purpose:'any maskable'}
      ]
    }));
    return;
  }

  // Icons - generated as PNG from SVG using sharp or canvas
  if(req.method==='GET' && (req.url.startsWith('/icon-scanner') || req.url.startsWith('/icon-processor'))){
    var isScanner = req.url.startsWith('/icon-scanner');
    var size = req.url.includes('512') ? 512 : 192;
    var bg = isScanner ? '#000000' : '#0f0f0f';
    var accent = '#e8ff00';
    var label = isScanner ? 'SCAN' : 'PROC';
    var icon = isScanner ? '&#9711;' : '&#9650;';

    // Generate SVG icon
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+size+'" height="'+size+'" viewBox="0 0 '+size+' '+size+'">'
      + '<rect width="'+size+'" height="'+size+'" fill="'+bg+'"/>'
      + '<rect x="'+Math.round(size*0.08)+'" y="'+Math.round(size*0.08)+'" width="'+Math.round(size*0.84)+'" height="'+Math.round(size*0.84)+'" rx="'+Math.round(size*0.12)+'" fill="'+accent+'"/>'
      + '<text x="'+Math.round(size*0.5)+'" y="'+Math.round(size*0.52)+'" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="'+Math.round(size*0.32)+'" fill="#000000" text-anchor="middle" dominant-baseline="middle">'+label+'</text>'
      + '<text x="'+Math.round(size*0.5)+'" y="'+Math.round(size*0.78)+'" font-family="Arial,sans-serif" font-weight="700" font-size="'+Math.round(size*0.11)+'" fill="#000000" text-anchor="middle" opacity="0.6">XRT</text>'
      + '</svg>';

    res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public,max-age=86400'});
    res.end(svg);
    return;
  }

  if(req.method==='POST' && req.url==='/api/analyze'){
    parseBody(req, function(err, parsed) {
      if(err){sendJSON(res,400,{verdict:'KEEP',item_name:'Bad request',avg_sold_price:0,reason:'Request error.'});return;}

      var thresh = parsed.threshold || 30;
      var lotThresh = parsed.lotThreshold || 8;
      var image = parsed.image || '';
      console.log('[SCAN] Image:', image.length, '| Sell: $'+thresh+' | Lot: $'+lotThresh);

      if(!image || image.length < 100){
        sendJSON(res,200,{verdict:'KEEP',item_name:'Image capture failed - try again',avg_sold_price:0,reason:'Camera did not send a valid image.'});
        return;
      }

      // Step 1: Gemini Flash-Lite vision - identify item
      var step1Body = JSON.stringify(buildScanIdentifyBody(image));

      var step1Opts = {
        hostname: 'generativelanguage.googleapis.com',
        path: geminiGenerateContentPath(),
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(step1Body)}
      };

      callGemini(step1Opts, step1Body, function(err1, r1) {
        if(err1 || !r1) {
          sendJSON(res,200,{verdict:'KEEP',item_name:'Scan error - set aside',avg_sold_price:0,reason:'Could not identify item. Set aside for processor review.'});
          return;
        }

        var itemName = '';
        try {
          itemName = r1.candidates[0].content.parts[0].text.trim().replace(/[\r\n]+/g,' ').slice(0,150);
        } catch(e) { itemName = ''; }

        if(!itemName || itemName.length < 3) itemName = 'Unknown electronic item';
        console.log('[SCAN] Identified:', itemName);

        // Step 2: Gemini Flash-Lite with Google Search grounding - pricing research
        var step2Body = JSON.stringify(buildScanPriceBody(itemName, thresh, lotThresh));

        var step2Opts = {
          hostname: 'generativelanguage.googleapis.com',
          path: geminiGenerateContentPath(),
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(step2Body)}
        };

        callGemini(step2Opts, step2Body, function(err2, r2) {
          if(err2 || !r2) {
            sendJSON(res,200,{verdict:'KEEP',item_name:itemName,avg_sold_price:0,reason:'Could not retrieve pricing. Set aside for review.'});
            return;
          }

          var text2 = '';
          try { text2 = r2.candidates[0].content.parts[0].text; } catch(e) {}

          var result = extractResult(text2, itemName);
          if(!result.item_name || result.item_name.length < 3) result.item_name = itemName;

          // SERVER-SIDE VERDICT ENFORCEMENT - same rules as before
          var price = result.avg_sold_price || 0;
          if(price > 0) {
            if(price >= thresh) {
              result.verdict = 'KEEP';
            } else if(price < lotThresh) {
              result.verdict = 'RECYCLE';
            }
            // Between lotThresh and thresh - trust AI verdict (LOT or RECYCLE)
          } else {
            // No price found - default KEEP
            result.verdict = 'KEEP';
          }

          console.log('[SCAN] Final:', JSON.stringify(result));
          sendJSON(res, 200, result);
        });
      });
    });
    return;
  }


  // ── PROCESSOR ROUTES ──
  if(req.method==='GET' && req.url==='/processor'){
    res.writeHead(200,{'Content-Type':'text/html'});
    var processorPage = PROCESSOR_HTML.replace('</head>', '<link rel="manifest" href="/manifest-processor.json"><link rel="apple-touch-icon" href="/icon-processor-192.png"></head>');
    res.end(processorPage);
    return;
  }

  // Read shelf sticker via OCR
  if(req.method==='POST' && req.url==='/api/read-shelf'){
    parseBody(req, function(err, parsed) {
      if(err){sendJSON(res,400,{error:'Bad request'});return;}
      var image = parsed.image||'';
      if(!image){sendJSON(res,200,{code:null});return;}

      callOpenRouter({
        model: geminiOpenRouterModel(false),
        thinking: GEMINI_THINKING_EXTRACT,
        max_tokens: 128,
        messages:[{role:'user',content:[
          {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+image}},
          {type:'text',text:'You are reading a shelf location sticker in a warehouse. The sticker contains a short alphanumeric code like F4, E5, A12, B3. Read the code and return ONLY the code itself, nothing else. If you cannot read a clear code, return the word UNCLEAR.'}
        ]}]
      }, function(err, r) {
        if(err || !r){sendJSON(res,200,{code:null});return;}
        var code = String(r).trim().toUpperCase().split(/\s+/)[0].replace(/[^A-Z0-9]/g,'').slice(0,8);
        sendJSON(res,200,{code: code.length > 0 && code !== 'UNCLEAR' ? code : null});
      });
    });
    return;
  }

  // FIX 2: text-entry confirmation lookup. Returns a 2-3 sentence description of the typed item so
  // Reese can confirm it was understood before taking photos. Never blocks — returns {description:null}
  // on any failure so the processor can proceed regardless.
  if(req.method==='GET' && req.url.split('?')[0]==='/api/identify-text'){
    var itq = '';
    var itqi = req.url.indexOf('?');
    if(itqi >= 0){ req.url.slice(itqi+1).split('&').forEach(function(p){ var kv = p.split('='); if(kv[0] === 'q'){ try { itq = decodeURIComponent(String(kv[1]||'').replace(/\+/g,' ')); } catch(e){ itq = String(kv[1]||''); } } }); }
    itq = String(itq || '').trim();
    if(!itq || !OPENROUTER_KEY){ sendJSON(res, 200, {description: null}); return; }
    var itPrompt = "The user is an eBay reseller processing this item:\n'" + itq + "'\nIn 2-3 sentences, confirm what this item is, what it is used for, and its key identifying features. Be specific and factual. If this appears to be a lot of multiple items, note that.\nReturn only the description, no preamble.";
    callOpenRouter({ model:geminiOpenRouterModel(false), thinking:GEMINI_THINKING_EXTRACT, max_tokens:512, messages:[{role:'user', content: itPrompt}] }, function(itErr, itText){
      if(itErr || !itText || !String(itText).trim()){ console.log('[IDENTIFY] no description returned (' + (itErr ? itErr.message : 'empty response') + ')'); sendJSON(res, 200, {description: null}); return; }
      var itDesc = String(itText).trim();
      console.log('[IDENTIFY] description returned: "' + itDesc.slice(0, 50) + '"');
      sendJSON(res, 200, {description: itDesc});
    });
    return;
  }

  // ── PROCESSOR IDENTIFIER (FEATURE 1) — Gemini 3.5 Flash-Lite vision via OpenRouter ──
  if(req.method==='POST' && req.url==='/api/identify-item'){
    parseBody(req, function(err, parsed){
      if(err){ sendJSON(res,400,{error:'Bad request'}); return; }
      var image = parsed.image || '';
      if(!image || image.length < 100){ sendJSON(res,200,{error:'no_image'}); return; }
      var idPrompt = [
        'You are an electronics identification expert for an eBay resale warehouse.',
        '1. Read ALL visible text in the image exactly as printed. Do not interpret, infer, or substitute characters. If you see A1 printed, return A1 not A7 or M1.',
        '2. Use the exact text you read to identify the brand and model.',
        '3. Use visual context only to fill in category and details that are not visible as text.',
        'Character accuracy is critical — never substitute similar-looking characters (1 vs 7, 1 vs I, 0 vs O, A vs M, etc).',
        'Return ONLY this JSON, no markdown:',
        '{',
        '  "item_name": "full descriptive name with brand and model",',
        '  "brand": "brand name",',
        '  "model": "model number or name",',
        '  "category": "item category",',
        '  "estimated_low": estimated low eBay sold price (working) as integer,',
        '  "estimated_high": estimated high eBay sold price (working) as integer,',
        '  "quantity": number of identical items visible in frame,',
        '  "testing_instructions": ["MAXIMUM 3 strings, each under 15 words — only the 2-3 checks that most affect resale value"],',
        '  "cannot_test": true if item cannot be meaningfully tested,',
        '  "sealed": true if item appears sealed/new in original packaging,',
        '  "parts_repair_demand": true if this item still sells AS-IS for parts/repair on eBay even when non-working,',
        '  "parts_repair_price": estimated AS-IS parts/repair sold price as integer (0 if no parts demand)',
        '}'
      ].join('\n');
      callGeminiVisionParts([
        { b64: image },
        { text: idPrompt }
      ], 1024, function(err2, resp){
        if(err2 || !resp){ sendJSON(res,200,{error:'vision_error'}); return; }
        var text = extractText(resp.content);
        var data = extractFirstJson(text) || {};
        data.item_name = data.item_name || 'Unknown item';
        data.brand = data.brand || '';
        data.model = data.model || '';
        data.category = data.category || '';
        data.estimated_low = parseInt(data.estimated_low, 10) || 0;
        data.estimated_high = parseInt(data.estimated_high, 10) || 0;
        data.quantity = parseInt(data.quantity, 10) || 1;
        if(data.quantity < 1) data.quantity = 1;
        if(!Array.isArray(data.testing_instructions) || data.testing_instructions.length === 0){
          data.testing_instructions = ['Visual inspect only — note any damage or missing parts'];
        }
        // 5-Minute Test — cap at 3 critical checks (Feature 4)
        data.testing_instructions = data.testing_instructions.slice(0, 3);
        data.cannot_test = !!data.cannot_test;
        data.sealed = !!data.sealed;
        data.parts_repair_demand = !!data.parts_repair_demand;
        data.parts_repair_price = parseInt(data.parts_repair_price, 10) || 0;
        data.working_price = data.estimated_high || data.estimated_low || 0;
        console.log('[IDENTIFY]', data.item_name, '| $'+data.estimated_low+'-$'+data.estimated_high, '| qty', data.quantity, '| parts:', data.parts_repair_demand);

        // ── Step 1.5: confirm category + pricing from real eBay completed sold listings ──
        // Additive: on ANY failure we fall through to the existing AI estimate (Change rule 5).
        function finishIdentify(){
          data.working_price = data.estimated_high || data.estimated_low || 0;
          sendJSON(res, 200, data);
        }
        findCompletedItemsCategory(data.item_name, EBAY_APP_ID, function(_fcErr, result){
          if(result && result.category_id){
            data.ebay_category_id = result.category_id;
            data.ebay_category_name = result.category_name;
            data.category_source = 'ebay_browse';
            data.category_search_level = result.search_level;
            if(result.price_reliable){
              data.estimated_low = result.price_low;
              data.estimated_high = result.price_high;
              data.pricing_source = 'ebay_completed';
            } else {
              data.pricing_source = 'web_search'; // keep the existing AI/web-search estimate
            }
            // eBay's Browse API already designates leafCategoryIds as leaf categories —
            // trust it and skip GetCategoryFeatures validation entirely.
            if(result.ebay_confirmed_leaf === true){
              data.category_confirmed = true;
              data.category_needs_review = false;
              console.log('[IDENTIFY] Category ' + result.category_id + ' (' + result.category_name + ') confirmed leaf by Browse API — skipping validation');
              finishIdentify();
            } else {
              validateLeafCategory(result.category_id, function(_vErr, isLeaf){
                data.category_confirmed = !!isLeaf;
                data.category_needs_review = !isLeaf;
                if(isLeaf) console.log('[IDENTIFY] Category', result.category_id, '(' + result.category_name + ') confirmed leaf — Level', result.search_level, 'match');
                else console.log('[IDENTIFY] Category', result.category_id, 'is not a leaf — flagged for review');
                finishIdentify();
              });
            }
          } else {
            data.ebay_category_id = null;
            data.category_source = 'web_search';
            data.category_confirmed = false;
            data.category_needs_review = true;
            data.pricing_source = 'web_search';
            console.log('[IDENTIFY] Using web search fallback for category and pricing');
            finishIdentify();
          }
        });
      });
    });
    return;
  }

  // FIX 1: manual identifier override — run the Browse cascade on a typed item name.
  // Returns the same shape as /api/identify-item so the processor can show + confirm it.
  // Never blocks: if Browse finds nothing, returns the typed name with category_confirmed:false.
  if(req.method==='POST' && req.url==='/api/identify-manual'){
    parseBody(req, function(err, parsed){
      if(err || !parsed || !parsed.item_name || !String(parsed.item_name).trim()){ sendJSON(res,400,{error:'Bad request'}); return; }
      var typed = String(parsed.item_name).trim();
      findCompletedItemsCategory(typed, EBAY_APP_ID, function(_fcErr, result){
        var data = {
          item_name: typed,
          brand: '', model: '', category: '',
          estimated_low: 0, estimated_high: 0,
          quantity: 1,
          testing_instructions: ['Visual inspect only — note any damage or missing parts'],
          cannot_test: false, sealed: false,
          parts_repair_demand: false, parts_repair_price: 0,
          manual_override: true
        };
        if(result && result.category_id){
          data.ebay_category_id = result.category_id;
          data.ebay_category_name = result.category_name;
          data.category_source = 'ebay_browse';
          data.category_search_level = result.search_level;
          data.category_confirmed = result.ebay_confirmed_leaf === true;
          data.category_needs_review = !(result.ebay_confirmed_leaf === true);
          if(result.price_reliable){
            data.estimated_low = result.price_low; data.estimated_high = result.price_high;
            data.pricing_source = 'ebay_browse';
          } else {
            data.pricing_source = 'web_search';
          }
          console.log('[IDENTIFY-MANUAL] "' + typed + '" → category ' + result.category_id + ' (' + (result.category_name || '') + ')');
        } else {
          data.ebay_category_id = null;
          data.category_source = 'ebay_browse';
          data.category_confirmed = false;
          data.category_needs_review = true;
          data.pricing_source = 'web_search';
          console.log('[IDENTIFY-MANUAL] "' + typed + '" → no category found (proceed anyway)');
        }
        data.working_price = data.estimated_high || data.estimated_low || 0;
        sendJSON(res, 200, data);
      });
    });
    return;
  }

  // Submit processed item
  if(req.method==='POST' && req.url==='/api/submit-item'){
    parseBody(req, function(err, parsed) {
      if(err){sendJSON(res,400,{error:'Bad request'});return;}
      var check = access.checklistOk(parsed);
      if(!check.ok){ sendJSON(res, 400, { error:'Photo checklist is incomplete. Check every box or give a reason.', missing: check.missing }); return; }
      var chosenClassic = conditionPolicy.parseIntakeCondition(parsed.condition_id);
      if(!chosenClassic){
        var gradeLetter = String(parsed.grade || '').toUpperCase();
        var fromGrade = { A: 1000, B: 3000, C: 3000, D: 7000 };
        chosenClassic = fromGrade[gradeLetter] || 0;
      }
      if(!chosenClassic){
        sendJSON(res, 400, { error:'Pick a grade before submitting. That chooses the eBay condition.' });
        return;
      }
      if(!parsed.grade || !/^[ABCD]$/i.test(String(parsed.grade))){
        parsed.grade = ({ 1000: 'A', 1500: 'A', 3000: 'B', 7000: 'D' })[chosenClassic];
      }
      var intakeNotes = parseEnteredMeasure([parsed.notes, parsed.test_notes].filter(Boolean).join('\n'));
      var intakeWhy = intakeBlockReason({
        photos: (parsed.photos || []).length,
        lbs: parseFloat(parsed.weight_lbs) || intakeNotes.weight_lbs || 0,
        oz: parseFloat(parsed.weight_oz) || intakeNotes.weight_oz || 0,
        length: parseFloat(parsed.item_length) || intakeNotes.length || 0,
        width: parseFloat(parsed.item_width) || intakeNotes.width || 0,
        height: parseFloat(parsed.item_height) || intakeNotes.height || 0,
        boxLength: parsed.box_length, boxWidth: parsed.box_width, boxHeight: parsed.box_height,
        boxConfirmed: parsed.box_confirmed === true
      });
      if(intakeWhy){ sendJSON(res, 400, { error: intakeWhy }); return; }

      var sku = parsed.sku;
      var itemDir = path.join(DATA_DIR, 'items', String(sku));
      if(!fs.existsSync(itemDir)) fs.mkdirSync(itemDir, {recursive:true});

      // Save testing-phase photos (Feature 1) as test_photo_N.jpg
      var testPhotos = parsed.testPhotos || [];
      var testingPhotoFiles = [];
      testPhotos.forEach(function(b64, i){
        try {
          fs.writeFileSync(path.join(itemDir, 'test_photo_'+(i+1)+'.jpg'), Buffer.from(b64, 'base64'));
          testingPhotoFiles.push('test_photo_'+(i+1)+'.jpg');
        } catch(e){}
      });

      // Save metadata
      var meta = {
        sku: parsed.sku,
        grade: parsed.grade,
        powerTest: parsed.powerTest,
        notes: parsed.notes,
        shelf: parsed.shelf,
        weight: parsed.weight || null,
        quantity: parsed.quantity && parsed.quantity > 1 ? parsed.quantity : 1,
        identified_item: parsed.identified_item || null,
        test_notes: parsed.test_notes || '',
        photo_checklist: parsed.photo_checklist || null,
        testingPhotos: testingPhotoFiles,
        camFormat: parsed.camFormat || '1:1',
        timestamp: parsed.timestamp,
        photoCount: (parsed.photos||[]).length,
        processed: false,
        grade_explicit: !!(parsed.grade && /^[ABCD]$/i.test(String(parsed.grade))),
        intake_condition_id: chosenClassic,
        parts_spoken: !!(parsed.powerTest === 'Fail' || String(parsed.grade || '').toUpperCase() === 'D')
      };
      var typedMeasure = parseEnteredMeasure([parsed.notes, parsed.test_notes, parsed.voice_transcript].filter(Boolean).join('\n'));
      function intakeNum(v){ var n = parseFloat(v); return n > 0 ? n : null; }
      meta.entered_length = intakeNum(parsed.item_length) || typedMeasure.length;
      meta.entered_width = intakeNum(parsed.item_width) || typedMeasure.width;
      meta.entered_height = intakeNum(parsed.item_height) || typedMeasure.height;
      meta.entered_weight_lbs = intakeNum(parsed.weight_lbs) || typedMeasure.weight_lbs;
      meta.entered_weight_oz = intakeNum(parsed.weight_oz) || typedMeasure.weight_oz;
      meta.intake_weight = !!(meta.entered_weight_lbs || meta.entered_weight_oz);
      meta.box_confirmed = parsed.box_confirmed === true;
      if(intakeNum(parsed.box_length) && intakeNum(parsed.box_width) && intakeNum(parsed.box_height)){
        meta.intake_box = { length: intakeNum(parsed.box_length), width: intakeNum(parsed.box_width), height: intakeNum(parsed.box_height) };
      }
      var _counted = countsFromItemText(meta);
      meta.quantity = _counted.quantity;
      meta.is_lot = _counted.is_lot;
      meta.lot_quantity = _counted.lot_quantity;
      fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(meta, null, 2));

      // Save photos
      var photos = parsed.photos||[];
      photos.forEach(function(b64, i) {
        var buf = Buffer.from(b64, 'base64');
        fs.writeFileSync(path.join(itemDir, 'photo_'+(i+1)+'.jpg'), buf);
      });

      console.log('[SUBMIT] SKU', sku, 'saved with', photos.length, 'photos +', testingPhotoFiles.length, 'testing photos');
      sendJSON(res,200,{success:true, sku:sku});

      // Queue listing generation instead of generating immediately. The queue
      // processes one item at a time with an 8s gap to avoid rate-limit errors.
      enqueueListing(sku);
    });
    return;
  }


  // ── VOICE INTAKE AUDIO TRANSCRIPTION: MediaRecorder blob -> Gemini 3.5 Flash-Lite transcript ──
  // Replaces webkitSpeechRecognition dictation. Body: {audio: base64 (no data: prefix), mime_type}.
  // Never blocks the intake flow: any failure (missing key, network, bad audio) returns
  // success:false with a message telling the operator to type instead — the frontend always
  // re-enables manual entry, so a transcription outage never stops an item from being submitted.
  if(req.method==='POST' && req.url==='/api/voice/transcribe'){
    parseBody(req, function(err, parsed){
      try {
        if(err || !parsed){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
        var audioB64 = String(parsed.audio || '').trim();
        if(!audioB64){ sendJSON(res,400,{success:false, error:'No audio provided'}); return; }
        if(!OPENROUTER_KEY){ sendJSON(res,200,{success:false, error:'Transcription unavailable — type the description instead'}); return; }
        var mimeType = parsed.mime_type || parsed.mimeType || 'audio/webm';
        transcribeVoiceAudio(audioB64, mimeType, function(tErr, transcript){
          if(tErr || !transcript){
            console.log('[VOICE-TRANSCRIBE] failed: ' + (tErr ? tErr.message : 'empty transcript'));
            sendJSON(res,200,{success:false, error:'Transcription failed — type the description instead'});
            return;
          }
          console.log('[VOICE-TRANSCRIBE] ok — ' + transcript.length + ' chars');
          sendJSON(res,200,{success:true, transcript:transcript});
        });
      } catch(e){
        console.log('[VOICE-TRANSCRIBE] error: ' + e.message);
        sendJSON(res,200,{success:false, error:'Server error — type the description instead'});
      }
    });
    return;
  }

  // ── VOICE INTAKE (ADDITIVE): transcript + shelf + photos -> a complete listing record ──
  // Writes items/<sku>/listing.json under DATA_DIR (the same directory /api/listings reads), so
  // the item appears on the listings page immediately. Never crashes; always returns JSON.
  // FIX 1 (Voice Intake background processing): accept the payload, claim/validate the SKU, save
  // raw photos, and respond 200 immediately (all synchronous fs work, no network/AI calls, so this
  // completes in milliseconds) — then build the listing record and write meta/listing.json AFTER
  // the response has already been sent, via setTimeout(...,0). A failure in that deferred step is
  // logged only; it can never crash the server or affect the already-sent response.
  if(req.method==='POST' && req.url==='/api/fast-submit'){
    parseBody(req, function(err, parsed){
      try {
        if(err || !parsed){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
        var transcript = String(parsed.transcript || parsed.voice_transcript || '').trim();
        if(!transcript){ sendJSON(res,400,{success:false, error:'No transcript provided'}); return; }
        var chosenCondition = conditionPolicy.parseIntakeCondition(parsed.condition_id);
        if(!chosenCondition){
          sendJSON(res, 400, { success:false, error:'Pick an eBay condition before submitting.' });
          return;
        }
        // Parsed once, up front, so a spoken shelf/SKU ("shelf G4", "SKU 2005") can fall back into
        // fields the operator left blank — reused below instead of re-parsing in the background block.
        var pvHints = parseVoiceTranscript(transcript);
        var shelf = String(parsed.shelf || '').trim() || pvHints.shelf || '';
        var photos = Array.isArray(parsed.photos) ? parsed.photos : [];
        var voiceMeasure = parseEnteredMeasure(transcript);
        var voicePkg = normalizeManualPackage(parsed.manual_package);
        if(!voicePkg.ok){ sendJSON(res, 400, { success:false, error: voicePkg.error }); return; }
        var voiceWhy = intakeBlockReason({
          photos: photos.length,
          lbs: (voicePkg.value && voicePkg.value.lbs) || voiceMeasure.weight_lbs || 0,
          oz: (voicePkg.value && voicePkg.value.oz) || voiceMeasure.weight_oz || 0,
          length: voiceMeasure.length || 0,
          width: voiceMeasure.width || 0,
          height: voiceMeasure.height || 0,
          boxLength: voicePkg.value && voicePkg.value.length,
          boxWidth: voicePkg.value && voicePkg.value.width,
          boxHeight: voicePkg.value && voicePkg.value.height,
          boxConfirmed: parsed.box_confirmed === true
        });
        if(voiceWhy){ sendJSON(res, 400, { success:false, error: voiceWhy }); return; }
        // Actual package weight/dimensions entered on /processor at intake.
        // Normalized above so an invalid entry is rejected before a SKU is burned,
        // then stamped onto whichever record path writes listing.json below.
        var manualPackage = voicePkg.value;

        // Manual SKU override, instant lock & burn: honor a client-chosen Custom SKU (pre-populated
        // from GET /api/next-sku, editable/pasteable — e.g. from an alternate sticker roll) UNLESS
        // that number is already used or reserved. ROOT-CAUSE FIX: the old check only looked for
        // listing.json specifically, so a folder that existed for any OTHER reason (photos already
        // saved by an in-flight submission, a leftover/partial item with no listing.json yet) was
        // invisible to it — a manual SKU matching that folder would silently write photos into
        // someone else's item. Now checks whether the ITEM FOLDER exists at all, matching "already
        // used or reserved in DATA_DIR/items/" literally. Accepting a SKU reserves it (bumps the
        // shared counter past it) AND creates its folder in this same synchronous block — no async
        // gap between the check and the lock, so no other request can claim the same number.
        // Spoken SKU takes top priority — the Custom SKU field is always pre-filled with the next
        // sequential number (GET /api/next-sku), so treating the field as authoritative whenever it's
        // merely non-empty meant a spoken override ("SKU 3050", "item number 3050") could never win.
        // Only fall back to the pre-filled field when nothing was spoken, then to auto-increment.
        var reqSku = pvHints.spoken_sku || parseInt(parsed.sku, 10) || 0;
        var sku;
        if(reqSku && reqSku > 0 && !fs.existsSync(path.join(DATA_DIR, 'items', String(reqSku)))){
          sku = reqSku;
          reserveSkuAtLeast(sku);
        } else {
          if(reqSku && reqSku > 0) console.log('[VOICE] requested SKU ' + reqSku + ' already used or reserved — claiming next available instead');
          sku = getNextSku();
        }

        var itemDir = path.join(DATA_DIR, 'items', String(sku)); // instant lock: create the folder now, synchronously, before any async work
        if(!fs.existsSync(itemDir)) fs.mkdirSync(itemDir, {recursive:true});
        var saved = 0;
        photos.forEach(function(b64, i){
          try { fs.writeFileSync(path.join(itemDir, 'photo_' + (i+1) + '.jpg'), Buffer.from(b64, 'base64')); saved++; }
          catch(e){ console.log('[VOICE] SKU ' + sku + ' photo ' + (i+1) + ' write failed: ' + e.message); }
        });

        console.log('[VOICE] SKU ' + sku + ' accepted — ' + saved + ' photo(s) saved, generating in background');
        sendJSON(res,200,{ success:true, sku:sku, photos_saved:saved });

        // CRITICAL FIX: the deterministic regex parser is no longer the primary path. The standard
        // OpenRouter Gemini 3.5 Flash-Lite pipeline now drives generation:
        //   Step 1a: detectWeightAndDims()      — scale reading (UNCHANGED, proven — last photo only)
        //   Step 1b: voiceIdentifyFromPhotos()   — confirm brand/model by reading photo labels
        //   Step 2:  generateVoiceListingAI()    — :online (Google Search grounding) pricing + listing
        // buildVoiceListingRecord() (the original parser) is kept as the FAILURE fallback ONLY —
        // if OpenRouter is unreachable or returns unusable output at any stage, the item still gets a
        // real listing.json written (via fallbackToDeterministic below) so it is never left invisible.
        setTimeout(function(){
          pvHints.chosen_condition_id = chosenCondition;
          if(!pvHints.grade && parsed.grade && /^[ABCD]$/i.test(String(parsed.grade))){
            pvHints.grade = String(parsed.grade).toUpperCase();
          }
          var lastIdx = saved;
          var scaleB64 = [];
          if(lastIdx > 0){ try { scaleB64.push(fs.readFileSync(path.join(itemDir,'photo_'+lastIdx+'.jpg')).toString('base64')); } catch(e){} }

          function fallbackToDeterministic(reason){
            try {
              console.log('[VOICE] SKU ' + sku + ' AI pipeline unavailable (' + reason + ') — using deterministic fallback');
              var pv2 = parseVoiceTranscript(transcript);
              if(parsed.grade) pv2.grade = String(parsed.grade).toUpperCase();
              if(parsed.powerTest) pv2.power_test = String(parsed.powerTest);
              if(pv2.grade === 'D' || pv2.power_test === 'Fail') pv2.parts_repair = true;
              pv2.condition_id = chosenCondition;
              var fbRecord = buildVoiceListingRecord(sku, pv2, shelf, saved, {});
              if(manualPackage){ fbRecord.manual_package = manualPackage; }
              conditionPolicy.stampChosenCondition(fbRecord, chosenCondition, 'intake');
              fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(fbRecord.meta, null, 2));
              fs.writeFileSync(path.join(itemDir, 'listing.json'), JSON.stringify(fbRecord, null, 2));
              try { loadListings(); } catch(e){}
              console.log('[VOICE] SKU ' + sku + ' fallback listing written — "' + fbRecord.listing.title + '"');
            } catch(eFallback){ console.log('[VOICE] SKU ' + sku + ' fallback ALSO failed: ' + eFallback.message); }
          }

          try {
            if(!OPENROUTER_KEY){ fallbackToDeterministic('OPENROUTER_API_KEY not set'); return; }
            // pvHints was already parsed once at the top of this route (shelf/SKU fallback) — reused
            // here via closure rather than re-parsing the same transcript a second time.

            // Step 1a: scale reading — reuses detectWeightAndDims() unchanged, last photo only.
            detectWeightAndDims(scaleB64, function(winfo){
              try {
                var _sp = resolveScalePhoto(lastIdx, winfo ? winfo.is_scale_photo : true);
                var weightPhotoIndex = _sp.weightPhotoIndex;
                var noScaleDetected = _sp.no_scale_detected;
                var suspectRead = !!(winfo && winfo.scale_warning);
                var tier = null;
                if(winfo && winfo.lbs !== null && winfo.lbs !== undefined && (winfo.lbs > 0 || winfo.oz > 0) && !suspectRead){
                  tier = calculateShippingTier(winfo.lbs, winfo.oz, sku);
                  console.log('[VOICE] SKU ' + sku + ' scale reading: ' + tier.rawLbs + 'lb ' + tier.rawOz + 'oz');
                } else if(suspectRead){
                  console.log('[VOICE] SKU ' + sku + ' scale read looks wrong — weight NOT set, flagged for manual confirmation');
                } else if(pvHints.weight_lbs !== null || pvHints.weight_oz !== null){
                  // Hands-free fallback: no usable scale photo, but the seller spoke the weight
                  // ("4 pounds 8 ounces") — use that instead of leaving shipping unset.
                  tier = calculateShippingTier(pvHints.weight_lbs || 0, pvHints.weight_oz || 0, sku);
                  console.log('[VOICE] SKU ' + sku + ' using spoken weight (no scale photo): ' + tier.rawLbs + 'lb ' + tier.rawOz + 'oz');
                } else {
                  console.log('[VOICE] SKU ' + sku + ' no scale reading — flagged for manual entry');
                }

                var idPhotos = [];
                for(var pi = 1; pi <= saved; pi++){
                  if(pi === weightPhotoIndex) continue;
                  try { idPhotos.push(fs.readFileSync(path.join(itemDir, 'photo_' + pi + '.jpg')).toString('base64')); } catch(e){}
                }

                // Step 1b: confirm brand/model by reading labels in the (non-scale) photos.
                voiceIdentifyFromPhotos(transcript, idPhotos, function(visionInfo){
                  try {
                    buildLocalPhotoBase64Blocks(itemDir, saved, weightPhotoIndex, [], sku, function(localBlocks){
                      try {
                        var orBlocks = toOpenRouterImageBlocks(localBlocks);
                        var weightLine = tier ? (tier.rawLbs + 'lb ' + tier.rawOz + 'oz') : null;
                        // Step 2: pricing + full listing generation, :online search grounding.
                        generateVoiceListingAI(sku, transcript, shelf, pvHints, weightLine, visionInfo, orBlocks, function(aiData){
                          try {
                            if(!aiData){ fallbackToDeterministic('Step 2 returned no data'); return; }
                            var record = assembleVoiceRecordFromAI(sku, shelf, saved, transcript, pvHints, winfo, weightPhotoIndex, noScaleDetected, tier, visionInfo, aiData);

                            function writeVoiceRecord(){
                              try { settleNewAiPrice(record, 'initial'); } catch(e){ console.log('[PRICE] SKU ' + sku + ' settle error: ' + e.message); }
                              fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(record.meta, null, 2));
                              fs.writeFileSync(path.join(itemDir, 'listing.json'), JSON.stringify(record, null, 2));
                              scheduleListingAudit(sku);
                              try { loadListings(); } catch(e){}
                              console.log('[VOICE] SKU ' + sku + ' generated — "' + record.listing.title + '" | grade ' + record.meta.grade +
                                ' | condition ' + record.listing.condition_id + (record.listing.parts_repair ? ' | PARTS/REPAIR' : '') +
                                ' | ' + record.listing.suggested_price + ' | ' + record.listing.shipping_policy +
                                ' | category ' + (record.listing.category_id || 'UNRESOLVED'));
                            }
                            function resolveCategoryThenWrite(){
                            if(manualPackage){ record.manual_package = manualPackage; }
                            conditionPolicy.stampChosenCondition(record, chosenCondition, 'intake');

                            // Error [87] prevention: resolve a real eBay LEAF category ID from the generated
                            // title BEFORE listing.json is written, so it never reaches /api/listings or the
                            // publish route as 0/"(set)". Never blocks the write — on any failure the record
                            // still gets saved with category_id 0 and createEbayListing's own pre-flight
                            // resolver (Error [87] prevention, publish-time) recovers it at publish time.
                            applySoldComps(record, function(){
                            getEbayToken(function(catTokErr, catToken){
                              if(catTokErr || !catToken){
                                console.log('[VOICE] SKU ' + sku + ' category resolution skipped: no eBay token available');
                                writeVoiceRecord();
                                return;
                              }
                              var catItem = {
                                brand: (record.listing.item_specifics && record.listing.item_specifics.Brand) || '',
                                model: (record.listing.item_specifics && record.listing.item_specifics.Model) || '',
                                product_type: (record.listing.item_specifics && record.listing.item_specifics.Type) || '',
                                title: record.listing.title
                              };
                              resolveLeafCategoryFromTitle(catItem, catToken, function(catErr, cat){
                                if(catErr || !cat){
                                  console.log('[VOICE] SKU ' + sku + ' leaf category resolution failed: ' + (catErr ? catErr.message : 'no leaf found') + ' — will resolve at publish time');
                                } else {
                                  record.listing.category_id = cat.id;
                                  record.listing.primary_category_id = cat.id;
                                  record.meta.category_name = cat.name;
                                  record.ebay_category_id = cat.id;
                                  record.ebay_category_name = cat.name;
                                  console.log('[VOICE] SKU ' + sku + ' leaf category resolved: ' + cat.id + ' (' + cat.name + ')');
                                }
                                writeVoiceRecord();
                              });
                            });
                            });
                            }
                            resolveCategoryThenWrite();
                          } catch(eAssemble){ console.log('[VOICE] SKU ' + sku + ' assembly error: ' + eAssemble.message); fallbackToDeterministic('assembly error'); }
                        });
                      } catch(ePhotos){ console.log('[VOICE] SKU ' + sku + ' photo-block error: ' + ePhotos.message); fallbackToDeterministic('photo-block error'); }
                    });
                  } catch(eVision){ console.log('[VOICE] SKU ' + sku + ' vision-identify error: ' + eVision.message); fallbackToDeterministic('vision-identify error'); }
                });
              } catch(eWeight){ console.log('[VOICE] SKU ' + sku + ' weight-processing error: ' + eWeight.message); fallbackToDeterministic('weight-processing error'); }
            });
          } catch(e2){ console.log('[VOICE] SKU ' + sku + ' background generation error: ' + e2.message); fallbackToDeterministic('top-level error'); }
        }, 0);

      } catch(e){
        console.log('[VOICE] fast-submit error: ' + e.message);
        sendJSON(res,200,{success:false, error:'Server error'});
      }
    });
    return;
  }

  // List pending items (not yet processed into listings)
  // Serve individual photos for XRT items
  if(req.method==='GET' && req.url.startsWith('/api/photo/')){
    var photoParts = req.url.split('?')[0].split('/');
    var photoSku = photoParts[3];
    var photoRef = decodeURIComponent(photoParts[4] || '1');
    if(!photoSku){res.writeHead(404);res.end('Not found');return;}
    // Accept a plain number (→ photo_N.jpg) or a filename stem (photo_2, test_photo_1)
    var stem;
    if(/^\d+$/.test(photoRef)) stem = 'photo_' + parseInt(photoRef, 10);
    else if(/^[a-z0-9_]+$/i.test(photoRef)) stem = photoRef.replace(/\.jpg$/i, '');
    else { res.writeHead(404); res.end('Bad photo ref'); return; }
    var photoPath = path.join(DATA_DIR,'items',String(photoSku), stem + '.jpg');
    if(fs.existsSync(photoPath)){
      res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'public,max-age=3600'});
      res.end(fs.readFileSync(photoPath));
    } else {
      res.writeHead(404);res.end('Photo not found');
    }
    return;
  }

  if(req.method==='POST' && /^\/api\/listings\/\d+\/hide$/.test(req.url.split('?')[0])){
    var hSku = req.url.split('?')[0].split('/')[3];
    if(!hideListingOnPage(hSku)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + hSku}); return; }
    try { loadListings(); } catch(e){}
    console.log('[LISTING] SKU', hSku, '- hidden from the page; photos kept');
    sendJSON(res,200,{success:true, hidden:true});
    return;
  }
  if(req.method==='POST' && /^\/api\/listings\/\d+\/archive$/.test(req.url.split('?')[0])){
    var aSku = req.url.split('?')[0].split('/')[3];
    if(!fs.existsSync(path.join(DATA_DIR, 'items', String(aSku)))){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + aSku}); return; }
    try { archiveItemFolder(aSku, 'explicit archive'); }
    catch(e){ sendJSON(res,500,{success:false, error:'Archive failed: ' + e.message}); return; }
    try { loadListings(); } catch(e){}
    sendJSON(res,200,{success:true, archived:true});
    return;
  }
  if(req.method==='POST' && /^\/api\/listings\/\d+\/delete-files$/.test(req.url.split('?')[0])){
    var xSku = req.url.split('?')[0].split('/')[3];
    parseBody(req, function(xerr, xbody){
      if(!access.deleteConfirmed(xbody)){ sendJSON(res,400,{success:false, error:'Type DELETE to remove this folder from disk.'}); return; }
      if(!fs.existsSync(path.join(DATA_DIR, 'items', String(xSku)))){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + xSku}); return; }
      try { deleteItemFolder(xSku); }
      catch(e){ sendJSON(res,500,{success:false, error:'Delete failed: ' + e.message}); return; }
      try { loadListings(); } catch(e){}
      sendJSON(res,200,{success:true, deleted:true});
    });
    return;
  }

  if(req.method==='POST' && /^\/api\/listings\/\d+\/photo$/.test(req.url.split('?')[0])){
    var addSku = req.url.split('?')[0].split('/')[3];
    parseBody(req, function(perr, pbody){
      if(perr || !pbody){ sendJSON(res, 400, { success:false, error:'Bad request' }); return; }
      var raw = String(pbody.image || '');
      var comma = raw.indexOf(',');
      var b64 = comma >= 0 ? raw.slice(comma + 1) : raw;
      if(b64.length < 100){ sendJSON(res, 400, { success:false, error:'That photo was empty' }); return; }
      var buf;
      try { buf = Buffer.from(b64, 'base64'); } catch(e){ buf = null; }
      if(!buf || buf.length < 50){ sendJSON(res, 400, { success:false, error:'That photo could not be read' }); return; }
      var addDir = path.join(DATA_DIR, 'items', String(addSku));
      var addLp = path.join(addDir, 'listing.json');
      if(!fs.existsSync(addLp)){ sendJSON(res, 404, { success:false, error:'Listing not found for SKU ' + addSku }); return; }
      var addRec;
      try { addRec = JSON.parse(fs.readFileSync(addLp, 'utf8')); }
      catch(e){ sendJSON(res, 500, { success:false, error:'Bad listing.json' }); return; }
      var n = 1;
      while(fs.existsSync(path.join(addDir, 'photo_' + n + '.jpg')) && n < 40) n++;
      var stem = 'photo_' + n;
      try { fs.writeFileSync(path.join(addDir, stem + '.jpg'), buf); }
      catch(e){ sendJSON(res, 500, { success:false, error:'Could not save the photo' }); return; }
      if(!Array.isArray(addRec.outputPhotos)) addRec.outputPhotos = [];
      if(addRec.outputPhotos.indexOf(stem) < 0) addRec.outputPhotos.push(stem);
      addRec.photoCount = addRec.outputPhotos.length;
      addRec.meta = addRec.meta || {};
      addRec.meta.photoCount = addRec.outputPhotos.length;
      try { fs.writeFileSync(addLp, JSON.stringify(addRec, null, 2)); }
      catch(e){ sendJSON(res, 500, { success:false, error:'Write failed' }); return; }
      console.log('[PHOTO] SKU ' + addSku + ' added ' + stem);
      sendJSON(res, 200, { success:true, photo: stem, photoCount: addRec.outputPhotos.length });
    });
    return;
  }

  // FIX 4: delete a single photo from a listing record + disk (listings page X button)
  if(req.method==='DELETE' && req.url.startsWith('/api/listings/')){
    var dParts = req.url.split('?')[0].split('/'); // ['','api','listings',sku,'photo',name]
    if(dParts.length >= 6 && dParts[4] === 'photo'){
      var dSku = dParts[3];
      var dName = decodeURIComponent(dParts[5] || '').replace(/\.jpg$/i,'');
      if(!dSku || !dName || !/^[a-z0-9_]+$/i.test(dName)){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      var dDir = path.join(DATA_DIR, 'items', String(dSku));
      var dLp = path.join(dDir, 'listing.json');
      if(!fs.existsSync(dLp)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + dSku}); return; }
      var dRec; try { dRec = JSON.parse(fs.readFileSync(dLp, 'utf8')); }
      catch(e){ sendJSON(res,500,{success:false, error:'Bad listing.json'}); return; }
      if(Array.isArray(dRec.outputPhotos)){
        dRec.outputPhotos = dRec.outputPhotos.filter(function(s){ return String(s).replace(/\.jpg$/i,'') !== dName; });
      }
      try {
        var dFile = path.join(dDir, dName + '.jpg');
        if(fs.existsSync(dFile)){
          var photoArchive = path.join(DATA_DIR, 'archive', String(dSku), 'removed-photos');
          fs.mkdirSync(photoArchive, { recursive: true });
          fs.renameSync(dFile, path.join(photoArchive, dName + '-' + Date.now() + '.jpg'));
        }
      } catch(e){}
      try { fs.writeFileSync(dLp, JSON.stringify(dRec, null, 2)); }
      catch(e){ sendJSON(res,500,{success:false, error:'Write failed'}); return; }
      console.log('[PHOTO] SKU', dSku, '- deleted photo', dName);
      sendJSON(res,200,{success:true});
      return;
    }
    // DELETE /api/listings/:sku hides the card. Photos and listing.json stay in items/<sku>.
    if(dParts.length === 4 && dParts[3]){
      var wSku = dParts[3];
      if(!/^\d+$/.test(wSku)){ sendJSON(res,400,{success:false, error:'Bad SKU'}); return; }
      if(!hideListingOnPage(wSku)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + wSku}); return; }
      try { loadListings(); } catch(e){}
      console.log('[LISTING] SKU', wSku, '- hidden from the page; photos kept');
      sendJSON(res,200,{success:true, hidden:true});
      return;
    }
    sendJSON(res,404,{success:false, error:'Not found'});
    return;
  }

  // CHANGE 1: regenerate the listing copy (title/condition/description/pricing) for a SKU.
  // Never crashes — always returns JSON. Preserves photos, weight, category, item_specifics, SKU.
  if(req.method==='POST' && /^\/api\/regenerate-listing\/\d+$/.test(req.url.split('?')[0])){
    var rgSku = req.url.split('?')[0].split('/').pop();
    parseBody(req, function(rerr, rbody){
      var userNotes = (rbody && rbody.notes != null) ? String(rbody.notes) : '';
      // ADDITIVE: optional pipeline param — regenerates only that pipeline's listing and re-runs
      // the Checker. Defaults to "sonnet" so existing Regenerate buttons keep working unchanged.
      var rgPipeline = (rbody && rbody.pipeline === 'gemini') ? 'gemini' : 'sonnet';
      try { regenerateListingPipeline(rgSku, rgPipeline, userNotes, function(result){ if(result && result.description_html != null){ result.description_html = sanitizeHtmlForEditableDisplay(result.description_html); } sendJSON(res, 200, result || {success:false, error:'Unknown error'}); }); }
      catch(e){ sendJSON(res, 200, {success:false, error:'Regeneration error'}); }
    });
    return;
  }

  // ── DUAL PIPELINE (ADDITIVE): full record for one SKU (gemini + sonnet views) ──
  if(req.method==='GET' && /^\/api\/listings\/dual\/\d+$/.test(req.url.split('?')[0])){
    var dlSku = req.url.split('?')[0].split('/').pop();
    var dlp = path.join(DATA_DIR, 'items', String(dlSku), 'listing.json');
    if(!fs.existsSync(dlp)){ sendJSON(res, 404, {success:false, error:'Listing not found for SKU ' + dlSku}); return; }
    var drec; try { drec = JSON.parse(fs.readFileSync(dlp, 'utf8')); }
    catch(e){ sendJSON(res, 500, {success:false, error:'Bad listing.json'}); return; }
    sendJSON(res, 200, { success:true, sku: drec.sku, listing: drec.listing || null, gemini: drec.gemini || null, sonnet: drec.sonnet || null, listed_pipeline: drec.listed_pipeline || null, dual_pipeline: !!drec.dual_pipeline });
    return;
  }

  // ── DUAL PIPELINE (ADDITIVE): mark the OTHER pipeline superseded once one is listed ──
  // Body: { listed_pipeline: "gemini" | "sonnet" }. Also syncs the chosen pipeline's copy into
  // record.listing so the (unchanged) eBay posting path publishes the selected version.
  if(req.method==='POST' && /^\/api\/listings\/supersede\/\d+\/(gemini|sonnet)$/.test(req.url.split('?')[0])){
    var spParts = req.url.split('?')[0].split('/');
    var spSku = spParts[4]; var spPathPipe = spParts[5];
    parseBody(req, function(sperr, spbody){
      var listed = (spbody && (spbody.listed_pipeline === 'gemini' || spbody.listed_pipeline === 'sonnet')) ? spbody.listed_pipeline : spPathPipe;
      var other = (listed === 'gemini') ? 'sonnet' : 'gemini';
      var slp = path.join(DATA_DIR, 'items', String(spSku), 'listing.json');
      if(!fs.existsSync(slp)){ sendJSON(res, 404, {success:false, error:'Listing not found for SKU ' + spSku}); return; }
      var srec; try { srec = JSON.parse(fs.readFileSync(slp, 'utf8')); }
      catch(e){ sendJSON(res, 500, {success:false, error:'Bad listing.json'}); return; }
      srec.listed_pipeline = listed;
      if(srec[other] && typeof srec[other] === 'object'){ srec[other].status = 'superseded'; }
      if(srec[listed] && typeof srec[listed] === 'object'){
        srec[listed].status = 'complete';
        // Sync chosen pipeline copy into record.listing (used by createEbayListing).
        srec.listing = srec.listing || {};
        var chosen = srec[listed];
        if(chosen.title != null) srec.listing.title = chosen.title;
        if(chosen.condition_box != null) srec.listing.condition_box = chosen.condition_box;
        if(chosen.description_html != null) srec.listing.description_html = chosen.description_html;
        if(chosen.suggested_price != null) srec.listing.suggested_price = chosen.suggested_price;
        if(chosen.accept_price != null) srec.listing.accept_price = chosen.accept_price;
        if(chosen.decline_price != null) srec.listing.decline_price = chosen.decline_price;
        if(chosen.item_specifics && typeof chosen.item_specifics === 'object') srec.listing.item_specifics = chosen.item_specifics;
      }
      try { fs.writeFileSync(slp, JSON.stringify(srec, null, 2)); }
      catch(e){ sendJSON(res, 500, {success:false, error:'Write failed'}); return; }
      try { loadListings(); } catch(e){}
      console.log('[SUPERSEDE] SKU ' + spSku + ' listed via ' + listed + ' — ' + other + ' superseded');
      sendJSON(res, 200, { success:true, listed_pipeline: listed, superseded: other });
    });
    return;
  }

  // FEATURE 6: manual override — include/exclude the read-only scale photo in the eBay listing set.
  if(req.method==='POST' && /^\/api\/listings\/\d+\/scale-toggle$/.test(req.url.split('?')[0])){
    var stParts = req.url.split('?')[0].split('/'); var stSku = stParts[3];
    parseBody(req, function(stErr, stBody){
      var include = !!(stBody && stBody.include);
      var slp = path.join(DATA_DIR, 'items', String(stSku), 'listing.json');
      if(!fs.existsSync(slp)){ sendJSON(res, 404, {success:false, error:'Listing not found for SKU ' + stSku}); return; }
      var srec; try { srec = JSON.parse(fs.readFileSync(slp, 'utf8')); }
      catch(e){ sendJSON(res, 500, {success:false, error:'Bad listing.json'}); return; }
      var idx = srec.weightPhotoIndex || (srec.meta && srec.meta.weightPhotoIndex) || 0;
      if(!idx){ sendJSON(res, 400, {success:false, error:'No scale photo for this SKU'}); return; }
      var stem = 'photo_' + idx;
      if(!fs.existsSync(path.join(DATA_DIR, 'items', String(stSku), stem + '.jpg'))){ sendJSON(res, 404, {success:false, error:'Scale photo missing'}); return; }
      srec.outputPhotos = Array.isArray(srec.outputPhotos) ? srec.outputPhotos.map(function(s){ return String(s).replace(/\.jpg$/i, ''); }) : [];
      var has = srec.outputPhotos.indexOf(stem) >= 0;
      if(include && !has){ srec.outputPhotos.push(stem); }
      else if(!include && has){ srec.outputPhotos = srec.outputPhotos.filter(function(s){ return s !== stem; }); }
      srec.scale_photo_included = include;
      try { fs.writeFileSync(slp, JSON.stringify(srec, null, 2)); }
      catch(e){ sendJSON(res, 500, {success:false, error:'Write failed'}); return; }
      try { loadListings(); } catch(e){}
      console.log('[SCALE] SKU ' + stSku + ' scale photo ' + (include ? 'INCLUDED in' : 'EXCLUDED from') + ' listing (manual override)');
      sendJSON(res, 200, {success:true, include: include});
    });
    return;
  }

  // FIX 4: PATCH /api/listings/:sku -> update editable fields (quantity) on the listing record
  if(req.method==='PATCH' && req.url.startsWith('/api/listings/')){
    var pParts = req.url.split('?')[0].split('/');
    if(pParts.length !== 4 || !/^\d+$/.test(pParts[3] || '')){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
    var pSku = pParts[3];
    withListingLock(pSku, res, function(){
    parseBody(req, function(perr, parsed){
      if(perr || !parsed){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      var priceTouched = false;
      var pDir = path.join(DATA_DIR, 'items', String(pSku));
      var pLp = path.join(pDir, 'listing.json');
      if(!fs.existsSync(pLp)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + pSku}); return; }
      var pRec; try { pRec = JSON.parse(fs.readFileSync(pLp, 'utf8')); }
      catch(e){ sendJSON(res,500,{success:false, error:'Bad listing.json'}); return; }
      if(parsed.quantity !== undefined){
        var q = parseInt(parsed.quantity, 10);
        if(isNaN(q) || q < 1 || q > 99){ sendJSON(res,400,{success:false, error:'Quantity must be 1-99'}); return; }
        pRec.quantity = q;
        pRec.meta = pRec.meta || {};
        pRec.meta.quantity = q;
      }
      // FIX 3: editable Suggest price — this is the actual eBay listing price.
      // ADDITIVE: an optional `pipeline` targets a dual-pipeline card (gemini/sonnet).
      if(parsed.suggest_price !== undefined){
        var np = parseFloat(parsed.suggest_price);
        if(isNaN(np) || np <= 0){ sendJSON(res,400,{success:false, error:'Price must be greater than 0'}); return; }
        var pPipe = (parsed.pipeline === 'gemini' || parsed.pipeline === 'sonnet') ? parsed.pipeline : null;
        if(pPipe && pRec[pPipe]){ pRec[pPipe].suggested_price = np; }
        pRec.listing = pRec.listing || {};
        var oldp = pRec.listing.suggested_price;
        if(!pPipe || pPipe === 'sonnet'){
          var beforeCount = (pRec.listing.price_history || []).length;
          appendPriceHistory(pRec.listing, oldp, np, whoEdited(req.xrtRole));
          if((pRec.listing.price_history || []).length > beforeCount){
            var reason = String(parsed.reason || '').trim().slice(0, 200);
            if(reason) pRec.listing.price_history[pRec.listing.price_history.length - 1].reason = reason;
            try {
              appendAnswerKeyRow(access.answerKeyRow(pRec, {
                final_price: np,
                who: whoEdited(req.xrtRole),
                reason: reason,
                when: pRec.listing.price_history[pRec.listing.price_history.length - 1].at
              }));
            } catch(e){ console.log('[ANSWER] SKU ' + pSku + ' ' + e.message); }
          }
          pRec.listing.suggested_price = np;
          pRec.listing.price_is_fallback = false;
          pRec.listing.price_override = { price: np, reason: String(parsed.reason || '').trim().slice(0, 200), at: new Date().toISOString() };
          pRec.listing.price_confidence = 'override';
          priceTouched = true;
        }
        console.log('[LISTING] SKU ' + pSku + ' price override' + (pPipe ? ' (' + pPipe + ')' : '') + ': $' + (oldp == null ? '?' : oldp) + ' → $' + np);
      }
      if(parsed.best_offer_pct !== undefined){
        if(parsed.best_offer_pct === null || parsed.best_offer_pct === ''){
          delete pRec.best_offer_accept_pct;
        } else {
          var offerPct = parseFloat(parsed.best_offer_pct);
          if(isNaN(offerPct) || offerPct < 1 || offerPct > 99){ sendJSON(res,400,{success:false, error:'Auto-accept percent must be from 1 to 99'}); return; }
          pRec.best_offer_accept_pct = offerPct;
        }
        priceTouched = true;
      }
      // Editable box. Reject a size that cannot be read, and write the same
      // numbers the card and AddItem use. Empty clears the stored box.
      if(parsed.box_dimensions !== undefined){
        pRec.listing = pRec.listing || {};
        var bd = String(parsed.box_dimensions == null ? '' : parsed.box_dimensions).trim();
        if(!bd){
          writeStoredBox(pRec, null);
          console.log('[LISTING] SKU ' + pSku + ' dimensions cleared');
        } else {
          var boxSpec = parseBoxSpec(bd);
          if(!boxSpec.ok){ sendJSON(res, 400, { success:false, error: boxSpec.error }); return; }
          var already = effectivePackage(pRec);
          if(already.boxSize !== boxSpec.boxSize){
            writeStoredBox(pRec, boxSpec);
            if(pRec.manual_package && ((parseFloat(pRec.manual_package.lbs) || 0) > 0 || (parseFloat(pRec.manual_package.oz) || 0) > 0)){
              pRec.manual_package.length = boxSpec.length;
              pRec.manual_package.width = boxSpec.width;
              pRec.manual_package.height = boxSpec.height;
            }
            console.log('[LISTING] SKU ' + pSku + ' dimensions updated: ' + boxSpec.boxSize);
          }
        }
      }
      // FIX 2: new photo order from listings-page drag-and-drop (used when uploading to eBay).
      // Validate against files on disk; keep at least 1 photo; append any existing not listed.
      if(parsed.photo_order !== undefined){
        if(!Array.isArray(parsed.photo_order) || parsed.photo_order.length < 1){ sendJSON(res,400,{success:false, error:'photo_order must be a non-empty array'}); return; }
        var pdir = path.join(DATA_DIR, 'items', String(pSku));
        var clean = parsed.photo_order.map(function(s){ return String(s).replace(/\.jpg$/i,''); })
          .filter(function(s){ return /^[a-z0-9_]+$/i.test(s) && fs.existsSync(path.join(pdir, s + '.jpg')); });
        if(clean.length){
          var cur = Array.isArray(pRec.outputPhotos) ? pRec.outputPhotos.map(function(s){ return String(s).replace(/\.jpg$/i,''); }) : [];
          cur.forEach(function(s){ if(clean.indexOf(s) < 0 && fs.existsSync(path.join(pdir, s + '.jpg'))) clean.push(s); });
          pRec.outputPhotos = clean;
          console.log('[LISTING] SKU ' + pSku + ' photo order updated: ' + clean.join(', '));
        }
      }
      // FIX 1 (this task): partial item-specifics edit/add from the listings page. Merge the
      // incoming fields into the existing object — never wipe fields not included in the patch.
      if(parsed.item_specifics !== undefined && parsed.item_specifics && typeof parsed.item_specifics === 'object' && !Array.isArray(parsed.item_specifics)){
        pRec.listing = pRec.listing || {};
        if(!pRec.listing.item_specifics || typeof pRec.listing.item_specifics !== 'object' || Array.isArray(pRec.listing.item_specifics)) pRec.listing.item_specifics = {};
        Object.keys(parsed.item_specifics).forEach(function(fk){
          var name = String(fk).trim();
          if(!name) return;
          var val = parsed.item_specifics[fk];
          var specVal = (val == null ? '' : (Array.isArray(val) ? val : String(val)));
          access.appendFieldEdit(pRec.listing, 'item_specifics.' + name, pRec.listing.item_specifics[name], specVal, 'operator');
          pRec.listing.item_specifics[name] = specVal;
          console.log('[LISTING] SKU ' + pSku + ' item specific "' + name + '" updated');
        });
        // Clear any now-filled fields from the missing-required list; lift the review flag when done
        if(Array.isArray(pRec.missing_specifics)){
          var isObj = pRec.listing.item_specifics;
          pRec.missing_specifics = pRec.missing_specifics.filter(function(nm){
            var v = isObj[nm]; var has = Array.isArray(v) ? v.join('').trim() : String(v == null ? '' : v).trim();
            // also match case-insensitively
            if(!has){ Object.keys(isObj).forEach(function(kk){ if(kk.toLowerCase() === String(nm).toLowerCase()){ var vv = isObj[kk]; if(Array.isArray(vv)?vv.join('').trim():String(vv==null?'':vv).trim()) has = true; } }); }
            return !has;
          });
          if(pRec.missing_specifics.length === 0){ pRec.needs_specifics_review = false; }
        }
      }
      // CHANGE 1: editable title (sync). Stored as-is; createEbayListing auto-truncates >80 at publish.
      // ADDITIVE: an optional `pipeline` targets a dual-pipeline card (gemini/sonnet).
      if(parsed.title !== undefined){
        var tPipe = (parsed.pipeline === 'gemini' || parsed.pipeline === 'sonnet') ? parsed.pipeline : null;
        var tVal = String(parsed.title == null ? '' : parsed.title);
        if(tPipe && pRec[tPipe]){ pRec[tPipe].title = tVal; }
        if(!tPipe || tPipe === 'sonnet'){
          pRec.listing = pRec.listing || {};
          access.appendFieldEdit(pRec.listing, 'title', pRec.listing.title, tVal, 'operator');
          pRec.listing.title = tVal;
        }
        console.log('[LISTING] SKU ' + pSku + ' title updated' + (tPipe ? ' (' + tPipe + ')' : '') + ': "' + tVal + '"');
      }
      // TASK: editable Condition Description / HTML Description on the listings review page.
      // Stored as-is; createEbayListing reads these straight off listing.json at publish time,
      // so this is the only channel for a manual edit to reach the eBay payload.
      if(parsed.condition_box !== undefined){
        pRec.listing = pRec.listing || {};
        var condVal = String(parsed.condition_box == null ? '' : parsed.condition_box);
        access.appendFieldEdit(pRec.listing, 'condition_box', pRec.listing.condition_box, condVal, 'operator');
        pRec.listing.condition_box = condVal;
        console.log('[LISTING] SKU ' + pSku + ' condition description updated');
      }
      if(parsed.description_html !== undefined){
        pRec.listing = pRec.listing || {};
        var descVal = sanitizeHtmlForEditableDisplay(parsed.description_html);
        access.appendFieldEdit(pRec.listing, 'description_html', pRec.listing.description_html, descVal, 'operator');
        pRec.listing.description_html = descVal;
        console.log('[LISTING] SKU ' + pSku + ' HTML description updated');
      }
      if(parsed.condition_id !== undefined){
        var cid = conditionPolicy.kendallConditionId(parsed.condition_id);
        if(!cid){
          sendJSON(res, 400, {success:false, error:'Pick New (1000), Open box (1500), Used (3000), or For parts (7000).'});
          return;
        }
        conditionPolicy.stampChosenCondition(pRec, cid, 'card');
        console.log('[LISTING] SKU ' + pSku + ' condition override ' + cid + ' grade ' + (pRec.meta && pRec.meta.grade));
      }
      function finishPatch(extra){
        try { fs.writeFileSync(pLp, JSON.stringify(pRec, null, 2)); }
        catch(e){ sendJSON(res,500,{success:false, error:'Write failed'}); return; }
        if(parsed.quantity !== undefined) console.log('[LISTING] SKU', pSku, '- updated quantity to', pRec.quantity);
        var condView = conditionSubmitView(pRec);
        var returnsGrade = pRec.grade || (pRec.listing && pRec.listing.grade) || (pRec.meta && pRec.meta.grade) || '';
        var shownPkg = effectivePackage(pRec);
        var resp = {success:true, quantity: pRec.quantity, suggested_price: (pRec.listing && pRec.listing.suggested_price), photo_order: pRec.outputPhotos, item_specifics: (pRec.listing && pRec.listing.item_specifics), missing_specifics: pRec.missing_specifics, needs_specifics_review: pRec.needs_specifics_review, title: (pRec.listing && pRec.listing.title), condition_box: (pRec.listing && pRec.listing.condition_box), description_html: (pRec.listing && pRec.listing.description_html), ebay_category_id: pRec.ebay_category_id, ebay_category_name: pRec.ebay_category_name, category_confirmed: pRec.category_confirmed, box_dimensions: shownPkg.boxSize || '', box_size: shownPkg.boxSize || '', condition_id: condView.id, condition_label: conditionPolicy.conditionChoiceLabel(condView.id), condition_how: conditionPolicy.conditionHowText(condView.decision || {}, pRec), condition_warning: conditionPolicy.conditionConflictWarning(pRec, condView.id), condition_returns: conditionPolicy.returnPolicyLabel(condView.id, returnsGrade), condition_badge: conditionPolicy.displayConditionLabel(pRec), grade: (pRec.meta && pRec.meta.grade) || ''};
        if(extra){ Object.keys(extra).forEach(function(k){ resp[k] = extra[k]; }); }
        sendJSON(res, 200, resp);
        if(priceTouched) schedulePriceRevise(pRec);
      }
      // Operator-triggered re-resolve: clicking a "(set)"/183446 category on /api/listings runs
      // the same progressive clean-query resolver (Error [87] prevention) used at publish time —
      // no manual guessing required. Reuses resolveLeafCategoryFromTitle's Clean Core / Sanitized
      // Title / Brand+Type priority order.
      if(parsed.auto_resolve_category === true){
        getEbayToken(function(rtErr, rtTok){
          if(rtErr || !rtTok){ sendJSON(res,200,{success:false, error:'eBay token unavailable — cannot resolve category'}); return; }
          var pSpecifics = (pRec.listing && pRec.listing.item_specifics) || {};
          var rItem = {
            brand: pSpecifics.Brand || '',
            model: pSpecifics.Model || '',
            product_type: pSpecifics.Type || '',
            title: (pRec.listing && pRec.listing.title) || ''
          };
          resolveLeafCategoryFromTitle(rItem, rtTok, function(rErr, cat){
            if(rErr || !cat){
              console.log('[LISTING] SKU ' + pSku + ' category re-resolve failed: ' + (rErr ? rErr.message : 'no leaf found'));
              sendJSON(res,200,{success:false, error: rErr ? rErr.message : 'No leaf category found for this item'});
              return;
            }
            access.appendFieldEdit(pRec.listing, 'category', pRec.ebay_category_name, cat.name, 'operator');
            pRec.ebay_category_id = cat.id; pRec.ebay_category_name = cat.name; pRec.category_confirmed = true;
            pRec.listing = pRec.listing || {}; pRec.listing.category_id = cat.id; pRec.listing.primary_category_id = cat.id;
            pRec.meta = pRec.meta || {}; pRec.meta.category_name = cat.name;
            console.log('[LISTING] SKU ' + pSku + ' category re-resolved: ' + cat.id + ' (' + cat.name + ')');
            finishPatch({category_resolved: true});
          });
        });
        return;
      }
      // CHANGE 1: editable category with LEAF validation before save. Never blocks on failure —
      // if the token is missing or the lookup errors, save anyway and warn; only a confirmed
      // non-leaf result is rejected.
      if(parsed.ebay_category_id !== undefined){
        var newCat = String(parsed.ebay_category_id).trim();
        if(!/^\d+$/.test(newCat)){ sendJSON(res,400,{success:false, error:'Category ID must be a number'}); return; }
        var saveCat = function(extra){
          pRec.listing = pRec.listing || {};
          access.appendFieldEdit(pRec.listing, 'category', pRec.ebay_category_id, newCat, 'operator');
          pRec.ebay_category_id = newCat; pRec.category_confirmed = true; pRec.ebay_category_name = '';
          pRec.listing.category_id = parseInt(newCat,10) || newCat;
          finishPatch(extra);
        };
        getEbayToken(function(ctErr, ctTok){
          if(ctErr || !ctTok){ console.log('[LISTING] SKU ' + pSku + ' category validation unavailable (no token) — saving ' + newCat + ' anyway'); console.log('[LISTING] SKU ' + pSku + ' category updated to ' + newCat); saveCat({category_validation:'skipped'}); return; }
          getCategoryFeatures(newCat, ctTok, function(cfErr, feat){
            if(cfErr){ console.log('[LISTING] SKU ' + pSku + ' category validation error — saving ' + newCat + ' anyway: ' + cfErr.message); console.log('[LISTING] SKU ' + pSku + ' category updated to ' + newCat); saveCat({category_validation:'error'}); return; }
            if(feat && feat.leaf === true){ console.log('[LISTING] SKU ' + pSku + ' category updated to ' + newCat); saveCat({category_valid:true}); }
            else { console.log('[LISTING] SKU ' + pSku + ' category ' + newCat + ' is not a leaf — not saved'); sendJSON(res,200,{success:false, error:'Category ' + newCat + ' is not a valid leaf category — enter a more specific category ID', not_leaf:true}); }
          });
        });
        return;
      }
      // Editable scale weight. Packed weight and the shipping policy change.
      // A box that was already chosen is kept.
      if(parsed.weight_lbs !== undefined || parsed.weight_oz !== undefined){
        var wlbs = parseInt(parsed.weight_lbs, 10); if(isNaN(wlbs)) wlbs = 0;
        var woz = parseFloat(parsed.weight_oz); if(isNaN(woz)) woz = 0;
        if(wlbs < 0 || woz < 0 || (wlbs === 0 && woz === 0)){ sendJSON(res,400,{success:false, error:'Enter a valid weight (lb and/or oz)'}); return; }
        var appliedW = applyScaleWeight(pRec, wlbs, woz, pSku);
        var wtierP = appliedW.tier;
        var wdisp = appliedW.weight;
        try { var wmp = path.join(pDir, 'meta.json'); if(fs.existsSync(wmp)){ var wm = JSON.parse(fs.readFileSync(wmp,'utf8')); wm.weight = wdisp; wm.weightLbs = wtierP.rawLbs; wm.weightOzPart = wtierP.rawOz; wm.noWeightFlag = false; wm.shipping_tier = wtierP; wm.scale_warning = false; wm.selected_box = pRec.listing.selected_box; fs.writeFileSync(wmp, JSON.stringify(wm, null, 2)); } } catch(e){}
        console.log('[LISTING] SKU ' + pSku + ' weight updated — tier ' + wtierP.tier + ', box ' + wtierP.boxSize + ', policy ' + wtierP.shippingPolicyId + ' confirmed');
        finishPatch({ weight: wdisp, weight_lbs: wtierP.rawLbs, weight_oz: wtierP.rawOz, tier: wtierP.tier, box_size: wtierP.boxSize, box_dimensions: wtierP.boxSize, shipping_policy_id: String(wtierP.shippingPolicyId), final_lbs: wtierP.finalLbs, final_oz: wtierP.finalOz });
        return;
      }
      if(parsed.audit_ack === true){
        pRec.listing = pRec.listing || {};
        var auditNow = pRec.listing.audit || null;
        if(auditNow && auditNow.verdict === 'fail'){
          if(!auditNow.fingerprint) auditNow.fingerprint = auditFingerprint(pRec);
          if(!auditNow.fingerprint){
            sendJSON(res, 200, { success:false, error:'Could not save the check. Reload the card and try again.' });
            return;
          }
          pRec.listing.audit_ack = { at: new Date().toISOString(), fingerprint: auditNow.fingerprint, by: req.xrtRole || 'operator' };
          console.log('[LISTING] SKU ' + pSku + ' audit checked');
        }
        finishPatch({ audit_ack: pRec.listing.audit_ack || null, needs_ack: access.failAuditNeedsAck(pRec) });
        return;
      }
      finishPatch();
    });
    });
    return;
  }

  // Log a recycle / hold decision from the value-check screen (Feature 1, Step C)
  if(req.method==='POST' && req.url==='/api/log-action'){
    parseBody(req, function(err, parsed){
      if(err){ sendJSON(res,400,{error:'Bad request'}); return; }
      var line = JSON.stringify({
        action: parsed.action || 'unknown',
        item: (parsed.item && parsed.item.item_name) ? parsed.item.item_name : 'Unknown',
        estimated_low: parsed.item ? parsed.item.estimated_low : null,
        estimated_high: parsed.item ? parsed.item.estimated_high : null,
        at: new Date().toISOString()
      }) + '\n';
      try { fs.appendFileSync(path.join(DATA_DIR, 'actions.log'), line); } catch(e){}
      console.log('[ACTION]', parsed.action, '-', (parsed.item&&parsed.item.item_name)||'Unknown');
      sendJSON(res,200,{success:true});
    });
    return;
  }

  // ── eBay OAuth (Feature 9) ──
  if(req.method==='GET' && req.url.split('?')[0]==='/ebay-auth'){
    var authQuery = require('url').parse(req.url, true).query;
    var returnPath = authQuery.return ? access.safeReturnPath(authQuery.return, '/api/listings') : '';
    if(!returnPath){
      var referer = req.headers.referer || req.headers.referrer || '';
      try {
        var refUrl = new URL(referer);
        if(refUrl.host === String(req.headers.host || '').split(',')[0].trim()){
          returnPath = access.safeReturnPath(refUrl.pathname + (refUrl.search || ''), '/api/listings');
        }
      } catch(e){}
    }
    if(!returnPath) returnPath = '/api/listings';
    var oauthRedirect = access.ebayOAuthRedirectUri(process.env);
    var authUrl = access.ebayAuthorizeUrl({
      authBase: EBAY_AUTH_BASE,
      clientId: EBAY_APP_ID,
      redirectUri: oauthRedirect,
      scopes: EBAY_SCOPES,
      state: returnPath
    });
    res.writeHead(302, { Location: authUrl, 'Cache-Control': 'no-store' }); res.end(); return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/ebay-auth-callback'){
    var cbQuery = require('url').parse(req.url, true).query;
    var code = cbQuery.code;
    if(!code){ res.writeHead(400,{'Content-Type':'text/html'}); res.end('<h2>Missing authorization code</h2>'); return; }
    var basicCb = Buffer.from(EBAY_APP_ID + ':' + EBAY_CERT_ID).toString('base64');
    var oauthRedirectCb = access.ebayOAuthRedirectUri(process.env);
    var cbBody = 'grant_type=authorization_code&code=' + encodeURIComponent(code) + '&redirect_uri=' + encodeURIComponent(oauthRedirectCb);
    var cbOpts = {hostname: EBAY_BASE.replace('https://',''), path:'/identity/v1/oauth2/token', method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded','Authorization':'Basic '+basicCb,'Content-Length':Buffer.byteLength(cbBody)}};
    var cbReq = https.request(cbOpts, function(cbRes){
      var data=''; cbRes.on('data',function(c){data+=c;});
      cbRes.on('end', function(){
        try { var j = JSON.parse(data);
          if(j.access_token){
            writeEbayTokens({access_token:j.access_token, refresh_token:j.refresh_token||'', expires_at: Date.now()+((j.expires_in||7200)*1000), token_type:j.token_type||'Bearer', scope: j.scope || '', seller_ops_scopes: true});
            res.writeHead(302, { Location: access.ebayReconnectedLocation(cbQuery.state), 'Cache-Control': 'no-store' });
            res.end();
          } else { res.writeHead(400,{'Content-Type':'text/html'}); res.end('<h2>Token exchange failed</h2><pre>'+String(data).slice(0,400)+'</pre>'); }
        } catch(e){ res.writeHead(500,{'Content-Type':'text/html'}); res.end('<h2>Error parsing token response</h2>'); }
      });
    });
    cbReq.on('error', function(e){ res.writeHead(502,{'Content-Type':'text/html'}); res.end('<h2>Network error contacting eBay</h2>'); });
    cbReq.write(cbBody); cbReq.end();
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/ebay-status'){
    sendJSON(res, 200, ebayStatus());
    return;
  }
  // ── eBay business policies: fetch + store IDs and names ──
  if(req.method==='GET' && (req.url.split('?')[0]==='/ebay-policies' || req.url.split('?')[0]==='/ebay-setup-policies')){
    fetchEbayPolicies(function(err, policies){
      if(err){ sendJSON(res,200,{success:false, error:err.message}); return; }
      sendJSON(res,200,{success:true, fulfillment:policies.fulfillment, payment:policies.payment, return:policies.return,
        fulfillment_id:policies.fulfillment_id, payment_id:policies.payment_id, return_id:policies.return_id,
        shipping_map:policies.shipping_map, stored: EBAY_POLICIES_FILE});
    });
    return;
  }
  // ── eBay one-time setup: policies + merchant location ──
  if(req.method==='GET' && req.url.split('?')[0]==='/ebay-setup-all'){
    var summary = {};
    fetchEbayPolicies(function(pErr, policies){
      summary.policies = pErr ? {error:pErr.message} :
        {fulfillment: policies.fulfillment.length, payment: policies.payment.length, return: policies.return.length,
         fulfillment_id: policies.fulfillment_id, payment_id: policies.payment_id, return_id: policies.return_id};
      createMerchantLocation(function(lErr, locInfo){
        summary.location = lErr ? {error:lErr.message} : locInfo;
        console.log('[EBAY] setup-all complete:', JSON.stringify(summary));
        sendJSON(res,200,{success:true, summary: summary});
      });
    });
    return;
  }
  // ── eBay diagnostics (token never exposed) ──
  if(req.method==='GET' && req.url.split('?')[0]==='/ebay-debug'){
    var tokensExist = fs.existsSync(EBAY_TOKENS_FILE);
    var tokensRedacted = null;
    if(tokensExist){
      try {
        var raw = JSON.parse(fs.readFileSync(EBAY_TOKENS_FILE,'utf8'));
        tokensRedacted = {
          has_access_token: !!raw.access_token,
          access_token_length: raw.access_token ? String(raw.access_token).length : 0,
          has_refresh_token: !!raw.refresh_token,
          refresh_token_length: raw.refresh_token ? String(raw.refresh_token).length : 0,
          token_type: raw.token_type || null,
          expires_at: raw.expires_at || null,
          expires_at_iso: raw.expires_at ? new Date(raw.expires_at).toISOString() : null,
          expired: raw.expires_at ? (Date.now() > raw.expires_at) : null
        };
      } catch(e){ tokensRedacted = {error:'could not parse ebay-tokens.json'}; }
    }
    sendJSON(res, 200, {
      env_user_token_present: EBAY_USER_TOKEN.length > 0,
      env_user_token_length: EBAY_USER_TOKEN.length,
      tokens_file_path: EBAY_TOKENS_FILE,
      tokens_file_exists: tokensExist,
      tokens_file_contents_redacted: tokensRedacted,
      ebay_auth_scopes: EBAY_SCOPES,
      ebay_environment: EBAY_ENVIRONMENT,
      inventory_api_base: EBAY_BASE,
      authorization_header_format: 'Bearer <access_token>',
      authorization_header_example: 'Authorization: Bearer ' + (tokensRedacted && tokensRedacted.has_access_token ? '<'+tokensRedacted.access_token_length+'-char token present>' : '<no token>')
    });
    return;
  }
  if(req.method==='POST' && req.url==='/api/ebay-refresh-token'){
    refreshEbayToken(function(err, tok){
      if(err){ sendJSON(res,200,{success:false, error:err.message}); }
      else { sendJSON(res,200,{success:true}); }
    });
    return;
  }
  if(req.url.split('?')[0]==='/api/ebay-deletion-notification'){
    // eBay compliance endpoint: GET = verification challenge handshake, POST = log notification
    var delQuery = require('url').parse(req.url, true).query;
    if(req.method==='GET' && delQuery.challenge_code){
      sendJSON(res, 200, {challengeResponse: delQuery.challenge_code});
      return;
    }
    if(req.method==='POST'){
      parseBody(req, function(){ console.log('[EBAY] deletion notification received'); res.writeHead(200); res.end('OK'); });
      return;
    }
    res.writeHead(200); res.end('OK');
    return;
  }
  // ── eBay listing creation via Trading API AddItem (creates a live listing) ──
  if(req.method==='POST' && req.url==='/api/send-to-ebay'){
    parseBody(req, function(err, parsed){
      if(err || !parsed){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      if(parsed.usageCheck){
        var batchCount = parseInt(parsed.count, 10) || 1;
        if(!ebayStatus().connected){ sendJSON(res, 200, { ok: true, skipped: true }); return; }
        ensureRoom({ aggregate: batchCount, add: batchCount }, function(_roomErr, gate){
          sendJSON(res, 200, gate || { ok: true, skipped: true });
        });
        return;
      }
      if(!parsed.sku){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      if(!ebayStatus().connected){ sendJSON(res,200,{success:false, error:'Connect eBay first'}); return; }
      var ackPath = path.join(DATA_DIR, 'items', String(parsed.sku), 'listing.json');
      var ackRec = null;
      try { ackRec = JSON.parse(fs.readFileSync(ackPath, 'utf8')); } catch(e){}
      if(access.failAuditNeedsAck(ackRec)){
        sendJSON(res, 200, { success:false, error:'This audit failed. Tap “I checked this” on the card, then list again.' });
        return;
      }
      createEbayListing(parsed.sku, function(lErr, info){
        if(lErr){
          var payload = { success: false, error: lErr.message || 'Could not list' };
          if(tradingUsage.isUsageLimit(lErr)){
            payload.usageLimit = true;
            payload.error = tradingUsage.LIMIT_TEXT;
          } else if(lErr.stopped){
            payload.stopped = true;
          }
          if(String(payload.error).indexOf('<') >= 0){
            console.log('[EBAY] listing error for SKU ' + parsed.sku + ' kept in the log');
            payload.error = 'eBay did not accept this listing.';
          }
          sendJSON(res, 200, payload);
          return;
        }
        if(info && info.blocked){ sendJSON(res,200,{success:false, error:info.error, needs_category_review:true, category_id:info.category_id}); return; }
        // FIX 3: required item specifics missing -> clear, actionable block (no AddItem)
        if(info && info.blocked_specifics){ sendJSON(res,200,{success:false, error:info.error, missing_specifics:info.missing_specifics, needs_specifics_review:true}); return; }
        // Feature: Schedule Listing — report "Scheduled for [date/time]" instead of "Listed immediately"
        var statusMsg = info.scheduled ? ('Scheduled for ' + formatPacific(info.schedule_time)) : 'Listed immediately';
        sendJSON(res,200,{success:true, item_id:info.item_id, listing_url:info.listing_url, scheduled:!!info.scheduled, schedule_time:info.schedule_time||null, status_message:statusMsg});
      }, parsed.scheduleTime);
    });
    return;
  }

  // BUG 2: manual weight entry from the listings page. Saves the typed weight (lbs)
  // to the listing record and recomputes the shipping policy/box so publishing is unblocked.
  // ── ACTUAL PACKAGE WEIGHT & DIMENSIONS (manual override) ──────────────────
  // (normalizeManualPackage is defined at module scope below — shared with
  //  POST /api/fast-submit so the override normalizes identically either way.)
  // Stores exactly what the operator weighed/measured on the sealed package and
  // nothing else. Deliberately does NOT call calculateShippingTier or touch
  // record.shipping_tier, so the automatic path stays intact underneath and
  // clearing this override restores it. buildAddItemXml reads record.manual_package
  // ahead of the tier. Send all fields blank/0 to clear.
  if(req.method==='POST' && /^\/api\/listings\/\d+\/recalculate-box$/.test(req.url.split('?')[0])){
    var rbSku = req.url.split('?')[0].split('/')[3];
    withListingLock(rbSku, res, function(){
      var rbDir = path.join(DATA_DIR, 'items', String(rbSku));
      var rbLp = path.join(rbDir, 'listing.json');
      if(!fs.existsSync(rbLp)){ sendJSON(res, 404, { success:false, wrote:false, error:'Listing not found for SKU ' + rbSku }); return; }
      var rbRec;
      try { rbRec = JSON.parse(fs.readFileSync(rbLp, 'utf8')); }
      catch(e){ sendJSON(res, 500, { success:false, wrote:false, error:'Bad listing.json' }); return; }
      if(boxEditBlocked(rbRec, rbSku)){
        sendJSON(res, 200, { success:false, wrote:false, kept:'protected', message:'That SKU is left alone. The box was not changed.' });
        return;
      }
      var rbResult = recalculateDraftBox(rbRec);
      if(!rbResult.ok){
        sendJSON(res, 200, { success:false, wrote:false, kept: rbResult.kept || '', message: rbResult.message, box_pick_label: rbResult.path_label || '' });
        return;
      }
      try { fs.writeFileSync(rbLp, JSON.stringify(rbRec, null, 2)); }
      catch(e){ sendJSON(res, 500, { success:false, wrote:false, error:'Write failed' }); return; }
      try { loadListings(); } catch(e){}
      var rbPick = rbResult.pick;
      console.log('[BOX] SKU ' + rbSku + ' recalculated by hand: ' + rbPick.length + 'x' + rbPick.width + 'x' + rbPick.height + ' | ' + rbPick.path_label);
      sendJSON(res, 200, {
        success:true, wrote:true,
        box_dimensions: rbPick.length + 'x' + rbPick.width + 'x' + rbPick.height,
        box_pick_label: rbPick.path_label || '',
        box_pick_path: rbPick.path || '',
        selected_box: rbPick.box_name || ''
      });
    });
    return;
  }

  if(req.method==='POST' && req.url==='/api/set-package'){
    parseBody(req, function(err, parsed){
      if(err || !parsed || !parsed.sku){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      withListingLock(parsed.sku, res, function(){
      var norm = normalizeManualPackage(parsed);
      if(!norm.ok){ sendJSON(res,400,{success:false, error:norm.error}); return; }
      var anyWeight = !!norm.value, anyDim = !!(norm.value && norm.value.length);
      var lbs = norm.value ? norm.value.lbs : 0, oz = norm.value ? norm.value.oz : 0;
      var len = norm.value ? norm.value.length : 0, wid = norm.value ? norm.value.width : 0, hei = norm.value ? norm.value.height : 0;
      var itemDir = path.join(DATA_DIR, 'items', String(parsed.sku));
      var lp = path.join(itemDir, 'listing.json');
      if(!fs.existsSync(lp)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + parsed.sku}); return; }
      var record; try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); }
      catch(e){ sendJSON(res,500,{success:false, error:'Bad listing.json'}); return; }

      if(!norm.value){
        delete record.manual_package;
        console.log('[PACKAGE] SKU ' + parsed.sku + ' manual override CLEARED — reverting to automatic tier');
      } else {
        record.manual_package = norm.value;
        console.log('[PACKAGE] SKU ' + parsed.sku + ' manual override SET: '
          + norm.value.lbs + 'lb ' + norm.value.oz + 'oz'
          + (norm.value.length ? (', ' + norm.value.length + 'x' + norm.value.width + 'x' + norm.value.height + 'in') : ', dimensions from tier')
          + ' (bypasses padding)');
      }
      try { fs.writeFileSync(lp, JSON.stringify(record, null, 2)); }
      catch(e){ sendJSON(res,500,{success:false, error:'Write failed'}); return; }
      var effNow = effectiveShipping(record);
      sendJSON(res,200,{success:true, manual_package: record.manual_package || null,
        shipping_policy: effNow.policyName, shipping_policy_id: effNow.policyId,
        box_dimensions: effNow.boxSize, box_size: effNow.boxSize, manual: effNow.manual,
        pkg_label: effNow.manual ? (effNow.lbs + ' lbs ' + effNow.oz + ' oz' + (effNow.boxManual ? (' | ' + effNow.boxSize) : '')) : ''});
      });
    });
    return;
  }
  if(req.method==='POST' && req.url==='/api/set-weight'){
    parseBody(req, function(err, parsed){
      if(err || !parsed || !parsed.sku){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      withListingLock(parsed.sku, res, function(){
      // FIX 2: accept a RAW scale reading as separate lbs + oz (never total ounces)
      var lbs = parseInt(parsed.lbs, 10); if(isNaN(lbs)) lbs = 0;
      var oz = parseFloat(parsed.oz); if(isNaN(oz)) oz = 0;
      if(lbs < 0 || oz < 0 || (lbs === 0 && oz === 0)){ sendJSON(res,400,{success:false, error:'Enter a valid weight (lb and/or oz)'}); return; }
      var itemDir = path.join(DATA_DIR, 'items', String(parsed.sku));
      var lp = path.join(itemDir, 'listing.json');
      if(!fs.existsSync(lp)){ sendJSON(res,404,{success:false, error:'Listing not found for SKU ' + parsed.sku}); return; }
      var record; try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); }
      catch(e){ sendJSON(res,500,{success:false, error:'Bad listing.json'}); return; }
      var appliedWt = applyScaleWeight(record, lbs, oz, parsed.sku);
      var tier = appliedWt.tier;
      var disp = appliedWt.weight;
      try { fs.writeFileSync(lp, JSON.stringify(record, null, 2)); }
      catch(e){ sendJSON(res,500,{success:false, error:'Write failed'}); return; }
      // Keep the separate meta.json in sync so a rebuild reflects the manual weight
      try { var mp = path.join(itemDir, 'meta.json'); if(fs.existsSync(mp)){ var m = JSON.parse(fs.readFileSync(mp,'utf8')); m.weight = disp; m.weightLbs = tier.rawLbs; m.weightOzPart = tier.rawOz; m.noWeightFlag = false; m.scale_warning = false; m.shipping_tier = tier; m.selected_box = record.listing && record.listing.selected_box; fs.writeFileSync(mp, JSON.stringify(m, null, 2)); } } catch(e){}
      console.log('[WEIGHT] SKU', parsed.sku, '- manual weight set:', disp, '| packed', tier.finalLbs + 'lb ' + tier.finalOz + 'oz | box', tier.boxSize);
      sendJSON(res,200,{success:true, weight:disp, raw_lbs:tier.rawLbs, raw_oz:tier.rawOz, final_lbs:tier.finalLbs, final_oz:tier.finalOz, box_size:tier.boxSize, tier:tier.tier});
      });
    });
    return;
  }

  if(req.method==='GET' && req.url==='/api/pending-items'){
    var itemsDir = path.join(DATA_DIR, 'items');
    var items = [];
    if(fs.existsSync(itemsDir)) {
      fs.readdirSync(itemsDir).forEach(function(dir) {
        var metaPath = path.join(itemsDir, dir, 'meta.json');
        if(fs.existsSync(metaPath)) {
          try {
            var meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if(!meta.processed){
              meta.itemId = dir; // expose itemId for photo fetching
              items.push(meta);
            }
          } catch(e){}
        }
      });
    }
    sendJSON(res,200,{items:items, count:items.length});
    return;
  }

  // Trigger batch listing generation
  if(req.method==='POST' && req.url==='/api/trigger-batch'){
    var itemsDir = path.join(DATA_DIR, 'items');
    var pending = [];
    if(fs.existsSync(itemsDir)) {
      fs.readdirSync(itemsDir).forEach(function(dir) {
        var metaPath = path.join(itemsDir, dir, 'meta.json');
        if(fs.existsSync(metaPath)) {
          try {
            var meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if(!meta.processed) pending.push({meta:meta, dir:path.join(itemsDir,dir)});
          } catch(e){}
        }
      });
    }

    if(pending.length === 0) {
      sendJSON(res,200,{count:0, message:'No pending items to process'});
      return;
    }

    sendJSON(res,200,{count:pending.length, message:'Batch processing started. Items: '+pending.length});

    // Process asynchronously
    processBatch(pending);
    return;
  }

  // Clear the listings page. Photos and listing.json stay in items/<sku>.
  if(req.method==='POST' && req.url==='/api/clear-listings'){
    parseBody(req, function(cerr, cbody){
      if(!access.clearConfirmed(cbody)){ sendJSON(res, 400, { error: 'Type CLEAR to confirm. Nothing was changed.' }); return; }
      var hidden = hideEveryListing();
      try { loadListings(); } catch(e){}
      console.log('[CLEAR] hid ' + hidden + ' listings from the page; item folders kept under ' + path.join(DATA_DIR, 'items'));
      sendJSON(res,200,{success:true, hidden:hidden, kept:true});
    });
    return;
  }

  // Force rebuild of listings.json from individual item folders (FIX 3)
  if(req.method==='GET' && req.url==='/api/rebuild-listings'){
    var rebuilt = rebuildListings();
    sendJSON(res,200,{success:true, count:rebuilt.length});
    return;
  }

  // ── Listing generation queue status ──
  if(req.method==='GET' && req.url==='/api/queue-status'){
    sendJSON(res, 200, {
      pending: listingQueue.length,
      processing: queueProcessing,
      last_completed_sku: lastCompletedSku,
      failed: Object.keys(failedItems).map(function(k){ return failedItems[k]; })
    });
    return;
  }
  // Retry a failed (or any) item's listing generation
  if(req.method==='POST' && req.url==='/api/retry-listing'){
    parseBody(req, function(err, parsed){
      if(err || !parsed || !parsed.sku){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      enqueueListing(parsed.sku); // clears the failed flag and re-queues
      sendJSON(res,200,{success:true, sku: Number(parsed.sku)});
    });
    return;
  }

  if(req.method==='POST' && /^\/api\/listings\/\d+\/audit$/.test(req.url.split('?')[0])){
    var auditSku = req.url.split('?')[0].split('/')[3];
    runListingAudit(auditSku, function(result){ sendJSON(res, 200, result || { success:false }); });
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/pricing-rules'){
    sendJSON(res, 200, readPricingRules());
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/pricing-rules'){
    var answerRows = [];
    try { answerRows = backfillAnswerKey(); } catch(e){ answerRows = []; }
    var coach = null;
    try { coach = loadCoachCandidate(answerRows); } catch(e){ coach = null; }
    var week = coach ? [coach] : [];
    res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' });
    res.end(pricingRulesHtml(readPricingRules(), { suggestions: week, role: req.xrtRole || '' }));
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/answer-key'){
    if(req.xrtRole !== 'admin'){
      res.writeHead(403, { 'Content-Type':'text/html; charset=utf-8' });
      res.end('<p>Only Kendall can open the answer key.</p><p><a href="/api/listings">Back</a></p>');
      return;
    }
    var keyRows = [];
    try { keyRows = backfillAnswerKey(); } catch(e){ keyRows = []; }
    res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' });
    res.end(access.answerKeyPageHtml(access.graderReport(keyRows)));
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/learning/weekly'){
    var ideas = access.weeklySuggestions(loadListings(), Date.now());
    var skip = readPricingRules().skipped || [];
    sendJSON(res, 200, { suggestions: ideas.filter(function(s){ return skip.indexOf(s.id) < 0; }) });
    return;
  }
  if(req.method==='POST' && (req.url.split('?')[0]==='/api/learning/accept' || req.url.split('?')[0]==='/api/learning/skip')){
    var learnKind = req.url.split('?')[0].split('/').pop();
    parseBody(req, function(lerr, lbody){
      if(lerr || !lbody || !lbody.id){ sendJSON(res, 400, { error:'Bad request' }); return; }
      var ideas = access.weeklySuggestions(loadListings(), Date.now());
      var coach = null;
      try { if(fs.existsSync(COACH_CANDIDATE_FILE)) coach = JSON.parse(fs.readFileSync(COACH_CANDIDATE_FILE, 'utf8')); } catch(e){ coach = null; }
      if(coach && coach.id === lbody.id) ideas = [coach].concat(ideas);
      var found = null;
      for(var li = 0; li < ideas.length; li++){ if(ideas[li].id === lbody.id){ found = ideas[li]; break; } }
      var rules = readPricingRules();
      rules.skipped = rules.skipped || [];
      rules.overrides = rules.overrides || [];
      if(rules.skipped.indexOf(lbody.id) < 0) rules.skipped.push(lbody.id);
      if(learnKind === 'accept' && found){
        access.promoteCandidate(rules, found);
      }
      try { fs.writeFileSync(PRICING_RULES_FILE, JSON.stringify(rules, null, 2)); } catch(e){ sendJSON(res, 500, { error:'Could not save the rule' }); return; }
      if(coach && coach.id === lbody.id){ try { fs.unlinkSync(COACH_CANDIDATE_FILE); } catch(e){} }
      sendJSON(res, 200, { success:true });
    });
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/learning/sync-sales'){
    syncSoldPrices(function(result){ sendJSON(res, 200, result || { success:false }); });
    return;
  }

  if(req.method==='GET' && req.url.split('?')[0]==='/api/listings'){
    var listQuery = require('url').parse(req.url, true).query;
    var listings = loadListings();
    var hiddenCount = listings.filter(function(l){ return l && l.hidden_from_page; }).length;
    var showHidden = listQuery.hidden === '1' && req.xrtRole === 'admin';
    var visible = listings.filter(function(l){ return showHidden ? !!l.hidden_from_page : !l.hidden_from_page; });
    var reconnected = listQuery.ebay === 'reconnected';
    var pageSettings = readSellerSettings();
    var listHeaders = { 'Content-Type':'text/html' };
    if(reconnected) listHeaders['Cache-Control'] = 'no-store';
    res.writeHead(200, listHeaders);
    if(visible.length === 0){
      var emptyNote = hiddenCount
        ? '<p style="color:#333;">The page is clear. ' + hiddenCount + ' listing' + (hiddenCount === 1 ? ' is' : 's are') + ' still on disk, with photos.</p>'
          + (req.xrtRole === 'admin' ? '<p><a href="/api/listings?hidden=1">Review hidden listings</a></p>' : '')
        : '<p style="color:#666;">No listings yet. Submit items via the processor app and they will appear here automatically.</p>';
      res.end('<html><body style="font-family:sans-serif;padding:24px;">' + access.ebayReconnectToastHtml(reconnected) + ops.toolsNav(req.xrtRole || '') + emptyNote + '</body></html>');
    } else {
      res.end(generateListingsPage(visible, ebayStatus(), req.xrtRole, { reconnected: reconnected, settings: pageSettings, hiddenCount: hiddenCount, showingHidden: showHidden }));
    }
    return;
  }

  // ── PICKING APP (additive) ──
  if(req.method==='GET' && req.url==='/pick'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(renderPickPage());
    return;
  }
  if(req.method==='GET' && req.url==='/pick-icon.svg'){
    res.writeHead(200,{'Content-Type':'image/svg+xml'});
    res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="24" fill="#FFD700"/><text x="96" y="140" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="120" fill="#1a1a1a">P</text></svg>');
    return;
  }
  if(req.method==='GET' && req.url==='/pick-manifest.json'){
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({
      name: 'XRT Pick List',
      short_name: 'Pick List',
      start_url: '/pick',
      display: 'standalone',
      background_color: '#1a1a1a',
      theme_color: '#FFD700',
      icons: [ { src: '/pick-icon.svg', sizes: '192x192', type: 'image/svg+xml' } ]
    }));
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/pick/orders'){
    fetchPickOrders(function(_e, result){ sendJSON(res, 200, result || { error:'Unknown error', orders: [] }); });
    return;
  }

  // ── BUYER / CONTACT DATABASE (additive — PIN-protected client-side; API returns JSON) ──
  if(req.method==='GET' && req.url==='/buyers'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(renderBuyersPage().replace('__XRT_ROLE__', req.xrtRole === 'admin' ? 'admin' : 'staff'));
    return;
  }
  if(req.method==='GET' && req.url==='/buyers/slip'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(renderBuyersSlip());
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/buyers/search'){
    var bq = ''; var qstr = req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?')+1) : '';
    qstr.split('&').forEach(function(p){ var kv = p.split('='); if(kv[0] === 'q'){ try { bq = decodeURIComponent(String(kv[1]||'').replace(/\+/g,' ')); } catch(e){ bq = String(kv[1]||''); } } });
    sendJSON(res, 200, sortBuyersByDate(readBuyers().filter(function(b){ return buyerMatches(b, bq); })));
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/buyers'){
    sendJSON(res, 200, sortBuyersByDate(readBuyers()));
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/buyers'){
    parseBody(req, function(perr, pbody){
      if(perr || !pbody || typeof pbody !== 'object'){ sendJSON(res,400,{error:'Bad request'}); return; }
      if(!pbody.name || !String(pbody.name).trim()){ sendJSON(res,400,{error:'Name is required'}); return; }
      var blist = readBuyers();
      var b = createBuyerFromBody(pbody);
      blist.push(b); writeBuyers(blist);
      console.log('[BUYERS] added "' + b.name + '" (' + blist.length + ' total)');
      sendJSON(res, 200, b);
    });
    return;
  }
  if(req.method==='PATCH' && /^\/api\/buyers\/[^/?]+$/.test(req.url.split('?')[0])){
    var pid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    parseBody(req, function(perr, pbody){
      if(perr || !pbody || typeof pbody !== 'object'){ sendJSON(res,400,{error:'Bad request'}); return; }
      var blist = readBuyers(); var found = -1;
      for(var i = 0; i < blist.length; i++){ if(blist[i].id === pid){ found = i; break; } }
      if(found < 0){ sendJSON(res,404,{error:'Buyer not found'}); return; }
      var b = blist[found];
      ['name','ebay_username','email','phone','contact_source','notes','company'].forEach(function(k){ if(pbody[k] !== undefined) b[k] = String(pbody[k] == null ? '' : pbody[k]); });
      if(pbody.looking_for !== undefined && Array.isArray(pbody.looking_for)){ b.looking_for = pbody.looking_for.map(function(s){ return String(s).trim(); }).filter(Boolean); }
      if(pbody.last_contacted !== undefined){ b.last_contacted = pbody.last_contacted; b.contact_count = (parseInt(b.contact_count, 10) || 0) + 1; }
      blist[found] = b; writeBuyers(blist);
      console.log('[BUYERS] updated "' + b.name + '"');
      sendJSON(res, 200, b);
    });
    return;
  }
  if(req.method==='DELETE' && /^\/api\/buyers\/[^/?]+$/.test(req.url.split('?')[0])){
    var did = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    var blist = readBuyers();
    blist = blist.filter(function(b){ return b.id !== did; });
    writeBuyers(blist);
    console.log('[BUYERS] deleted ' + did);
    sendJSON(res, 200, {success:true});
    return;
  }

  // ── INACTIVE LISTING PIPELINE (additive — all JSON, never crashes) ──
  if(req.method==='GET' && req.url==='/refresh'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(renderRefreshPage());
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/refresh/pull'){
    try { pullRefreshListings(function(r){ sendJSON(res,200, r || {success:false, error:'Unknown', pulled:0, skipped:0, total:0}); }); }
    catch(e){ sendJSON(res,200,{success:false, error:'Pull error', pulled:0, skipped:0, total:0}); }
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/refresh/queue'){
    sendJSON(res,200, readRefreshQueue());
    return;
  }
  if(req.method==='GET' && req.url.split('?')[0]==='/api/refresh/schedule-status'){
    sendJSON(res,200, refreshScheduleStatus());
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/refresh/run-schedule'){
    try { refreshRunSchedule(function(r){ sendJSON(res,200, r || {success:true, posted:0, reason:'Unknown'}); }); }
    catch(e){ sendJSON(res,200,{success:true, posted:0, reason:'error'}); }
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/refresh/generate-all'){
    try { refreshGenerateAll(function(r){ sendJSON(res,200, r || {success:true, generated:0, failed:0}); }); }
    catch(e){ sendJSON(res,200,{success:true, generated:0, failed:0}); }
    return;
  }
  // Pause / Resume the 60s auto-poster. Body {paused:true|false} sets it
  // explicitly; an empty body toggles. Manual posting is unaffected.
  if(req.method==='POST' && req.url.split('?')[0]==='/api/refresh/pause'){
    parseBody(req, function(perr, pb){
      var q = readRefreshQueue();
      q.paused = (pb && typeof pb.paused === 'boolean') ? pb.paused : !q.paused;
      writeRefreshQueue(q);
      console.log('[REFRESH] auto-poster ' + (q.paused ? 'PAUSED' : 'RESUMED'));
      sendJSON(res,200,{success:true, paused: q.paused});
    });
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/refresh/settings'){
    parseBody(req, function(perr, pb){
      if(perr || !pb){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      var q = readRefreshQueue();
      var dl = parseInt(pb.daily_limit, 10), iv = parseInt(pb.post_interval_minutes, 10);
      if(!isNaN(dl)){ if(dl < 1) dl = 1; if(dl > 100) dl = 100; q.daily_limit = dl; }
      if(!isNaN(iv)){ if(iv < 1) iv = 1; if(iv > 60) iv = 60; q.post_interval_minutes = iv; }
      writeRefreshQueue(q);
      console.log('[REFRESH] settings: ' + q.daily_limit + '/day, ' + q.post_interval_minutes + 'm spacing');
      sendJSON(res,200,{success:true, daily_limit: q.daily_limit, post_interval_minutes: q.post_interval_minutes});
    });
    return;
  }
  if(req.method==='POST' && req.url.split('?')[0]==='/api/refresh/clear-queue'){
    var cq = readRefreshQueue();
    var removed = (cq.queue || []).length;
    writeRefreshQueue({ daily_limit: cq.daily_limit, post_interval_minutes: cq.post_interval_minutes, last_post_date: null, posted_today: 0, last_post_time: null, queue: [] });
    console.log('[REFRESH] queue cleared — ' + removed + ' items removed');
    sendJSON(res,200,{success:true, message:'Queue cleared'});
    return;
  }
  if(req.method==='PATCH' && /^\/api\/refresh\/item\/[^/?]+$/.test(req.url.split('?')[0])){
    var ridP = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    parseBody(req, function(perr, pb){
      if(perr || !pb || typeof pb !== 'object'){ sendJSON(res,400,{success:false, error:'Bad request'}); return; }
      var q = readRefreshQueue(); var it = null;
      for(var i=0;i<q.queue.length;i++){ if(q.queue[i].id === ridP){ it = q.queue[i]; break; } }
      if(!it){ sendJSON(res,404,{success:false, error:'Item not found'}); return; }
      it.improved = it.improved || {};
      ['title','description_html','condition_box','category_id','condition_id'].forEach(function(k){ if(pb[k] !== undefined) it.improved[k] = String(pb[k] == null ? '' : pb[k]); });
      if(pb.condition_id !== undefined){
        var fixedCond = conditionPolicy.kendallConditionId(pb.condition_id);
        it.improved.condition_id = String(fixedCond || 3000);
      }
      ['price','accept_price','decline_price'].forEach(function(k){ if(pb[k] !== undefined){ var n = parseFloat(pb[k]); if(!isNaN(n)) it.improved[k] = n; } });
      ['weight_lbs','weight_oz','dimensions_length','dimensions_width','dimensions_height'].forEach(function(k){ if(pb[k] !== undefined){ var n = parseFloat(pb[k]); it.improved[k] = isNaN(n) ? 0 : n; } });
      if(pb.item_specifics !== undefined && pb.item_specifics && typeof pb.item_specifics === 'object' && !Array.isArray(pb.item_specifics)){ it.improved.item_specifics = pb.item_specifics; }
      if(pb.photos !== undefined && Array.isArray(pb.photos)){ it.improved.photos = pb.photos; }
      writeRefreshQueue(q);
      sendJSON(res,200,it);
    });
    return;
  }
  if(req.method==='POST' && /^\/api\/refresh\/generate\/[^/?]+$/.test(req.url.split('?')[0])){
    var gid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    parseBody(req, function(perr, pb){
      var notes = (pb && pb.notes != null) ? String(pb.notes) : '';
      var q = readRefreshQueue(); var it = null;
      for(var i=0;i<q.queue.length;i++){ if(q.queue[i].id === gid){ it = q.queue[i]; break; } }
      if(!it){ sendJSON(res,404,{success:false, error:'Item not found'}); return; }
      try { generateRefreshItem(it, notes, function(r){ sendJSON(res,200, r || {success:false, error:'Unknown'}); }); }
      catch(e){ sendJSON(res,200,{success:false, error:'Generation error'}); }
    });
    return;
  }
  if(req.method==='POST' && /^\/api\/refresh\/approve\/[^/?]+$/.test(req.url.split('?')[0])){
    var apid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    var q = readRefreshQueue(); var it = null;
    for(var i=0;i<q.queue.length;i++){ if(q.queue[i].id === apid){ it = q.queue[i]; break; } }
    if(!it){ sendJSON(res,404,{success:false, error:'Item not found'}); return; }
    it.status = 'approved'; it.approved_at = new Date().toISOString(); it.error = null;
    writeRefreshQueue(q); console.log('[REFRESH] approved ' + apid); sendJSON(res,200,it);
    return;
  }
  if(req.method==='POST' && /^\/api\/refresh\/unapprove\/[^/?]+$/.test(req.url.split('?')[0])){
    var unid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    var q = readRefreshQueue(); var it = null;
    for(var i=0;i<q.queue.length;i++){ if(q.queue[i].id === unid){ it = q.queue[i]; break; } }
    if(!it){ sendJSON(res,404,{success:false, error:'Item not found'}); return; }
    it.status = 'pending';
    writeRefreshQueue(q); sendJSON(res,200,it);
    return;
  }
  if(req.method==='POST' && /^\/api\/refresh\/remove\/[^/?]+$/.test(req.url.split('?')[0])){
    var rmid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    var q = readRefreshQueue(); q.queue = q.queue.filter(function(it){ return it.id !== rmid; });
    writeRefreshQueue(q); console.log('[REFRESH] removed ' + rmid); sendJSON(res,200,{success:true});
    return;
  }
  if(req.method==='POST' && /^\/api\/refresh\/post\/[^/?]+$/.test(req.url.split('?')[0])){
    var poid = decodeURIComponent(req.url.split('?')[0].split('/').pop());
    var q = readRefreshQueue(); var it = null;
    for(var i=0;i<q.queue.length;i++){ if(q.queue[i].id === poid){ it = q.queue[i]; break; } }
    if(!it){ sendJSON(res,404,{success:false, error:'Item not found'}); return; }
    if(it.status !== 'approved' && it.status !== 'failed'){ sendJSON(res,200,{success:false, error:'Item must be approved before posting'}); return; }
    try { postRefreshItem(it, function(r){ sendJSON(res,200, r || {success:false, error:'Unknown'}); }); }
    catch(e){ sendJSON(res,200,{success:false, error:'Post error'}); }
    return;
  }

  res.writeHead(404);res.end('Not found');
});

// ── BUYER / CONTACT DATABASE BACKEND (additive — never crashes) ──
var BUYERS_FILE = path.join(DATA_DIR, 'buyers.json');
function readBuyers(){
  try { if(fs.existsSync(BUYERS_FILE)){ var a = JSON.parse(fs.readFileSync(BUYERS_FILE, 'utf8')); return Array.isArray(a) ? a : []; } } catch(e){ console.log('[BUYERS] read error:', e.message); }
  return [];
}
function writeBuyers(arr){
  try { fs.writeFileSync(BUYERS_FILE, JSON.stringify(Array.isArray(arr) ? arr : [], null, 2)); return true; }
  catch(e){ console.log('[BUYERS] write error:', e.message); return false; }
}
function sortBuyersByDate(arr){
  return (Array.isArray(arr) ? arr : []).slice().sort(function(a, b){ return String(b.date_added || '').localeCompare(String(a.date_added || '')); });
}
function buyerMatches(b, q){
  q = String(q == null ? '' : q).toLowerCase().trim();
  if(!q) return true;
  var hay = [b.name, b.ebay_username, b.email, b.phone, (Array.isArray(b.looking_for) ? b.looking_for.join(' ') : b.looking_for), b.notes]
    .map(function(x){ return String(x == null ? '' : x).toLowerCase(); }).join(' | ');
  return hay.indexOf(q) >= 0;
}
function genBuyerId(){ return 'b' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1000000).toString(36); }
function createBuyerFromBody(body){
  return {
    id: genBuyerId(),
    name: String(body.name).trim(),
    ebay_username: body.ebay_username ? String(body.ebay_username).trim() : '',
    email: body.email ? String(body.email).trim() : '',
    phone: body.phone ? String(body.phone).trim() : '',
    contact_source: body.contact_source ? String(body.contact_source) : 'other',
    company: body.company ? String(body.company).trim() : '',
    looking_for: Array.isArray(body.looking_for) ? body.looking_for.map(function(s){ return String(s).trim(); }).filter(Boolean) : [],
    notes: body.notes ? String(body.notes) : '',
    date_added: new Date().toISOString(),
    last_contacted: null,
    contact_count: 0
  };
}
// Auto-populate the buyers DB from pick orders whose shipping address carries a company name (business buyers).
// Best-effort and additive: runs in the background after orders are collected, never throws, never blocks the pick list.
function autoPopulateBuyersFromOrders(orders){
  try {
    if(!Array.isArray(orders) || !orders.length) return;
    var todayIso = new Date().toISOString();
    var todayDate = todayIso.slice(0, 10);
    var blist = readBuyers();
    var changed = false;
    orders.forEach(function(order){
      try {
        if(!order || typeof order !== 'object') return;
        var fsi = Array.isArray(order.fulfillmentStartInstructions) ? order.fulfillmentStartInstructions[0] : null;
        var shipTo = (fsi && fsi.shippingStep && fsi.shippingStep.shipTo) ? fsi.shippingStep.shipTo : null;
        var companyName = (shipTo && shipTo.companyName) ? String(shipTo.companyName).trim() : '';
        if(!companyName) return; // not a business buyer — skip this order entirely
        var fullName = (shipTo && shipTo.fullName) ? String(shipTo.fullName).trim() : '';
        var ebayUsername = (order.buyer && order.buyer.username) ? String(order.buyer.username).trim() : '';
        var ca = (shipTo && shipTo.contactAddress) ? shipTo.contactAddress : {};
        var address = [ca.addressLine1, ca.addressLine2, ca.city, ca.stateOrProvince, ca.postalCode, ca.countryCode]
          .map(function(x){ return String(x == null ? '' : x).trim(); }).filter(Boolean).join(', ');
        var li = (Array.isArray(order.lineItems) && order.lineItems[0]) ? order.lineItems[0] : {};
        var itemTitle = li.title ? String(li.title) : '';
        var itemSKU = li.sku ? String(li.sku) : '';
        var orderId = order.orderId ? String(order.orderId) : '';
        var existing = null;
        if(ebayUsername){
          for(var i = 0; i < blist.length; i++){ if(blist[i] && String(blist[i].ebay_username || '') === ebayUsername){ existing = blist[i]; break; } }
        }
        if(existing){
          existing.last_contacted = todayIso;
          existing.contact_count = (parseInt(existing.contact_count, 10) || 0) + 1;
          var repeatNote = todayDate + ' — Repeat purchase: ' + itemTitle + ' (Order ' + orderId + ')';
          existing.notes = (existing.notes && String(existing.notes).trim()) ? (existing.notes + '\n' + repeatNote) : repeatNote;
          if(!existing.company || !String(existing.company).trim()){ existing.company = companyName; }
          changed = true;
          console.log('[BUYERS] updated repeat business buyer: ' + companyName + ' / ' + ebayUsername);
        } else {
          var firstNote = todayDate + ' — First purchase: ' + itemTitle + ' (Order ' + orderId + ') | Address: ' + address;
          blist.push({
            id: genBuyerId(),
            name: fullName,
            ebay_username: ebayUsername,
            email: '',
            phone: '',
            contact_source: 'eBay Order',
            looking_for: [],
            notes: firstNote,
            company: companyName,
            date_added: todayIso,
            last_contacted: todayIso,
            contact_count: 1
          });
          changed = true;
          console.log('[BUYERS] auto-added business buyer: ' + companyName + ' / ' + ebayUsername);
        }
      } catch(inner){ console.log('[BUYERS] auto-populate error: ' + inner.message); }
    });
    if(changed){ writeBuyers(blist); }
  } catch(e){ console.log('[BUYERS] auto-populate error: ' + e.message); }
}
// Printable quarter-sheet package insert (2x2 grid, no PIN). Black & white, print-optimized.
function renderBuyersSlip(){
  var slip = '<div class="slip">'
    + '<div><h1>Xtreme Electronic Recycling</h1>'
    + '<div class="tag">We regularly source electronics, networking gear, business equipment, lab equipment and more.</div></div>'
    + '<div class="msg">Looking for something specific?<br>Message us on eBay &mdash; we may have it or be getting it in soon.</div>'
    + '<div class="store">eBay Store: xtremeco-recytech</div>'
    + '<div class="thanks">We appreciate your business!</div>'
    + '</div>';
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Package Slips</title><style>'
    + '@page{size:letter;margin:0.25in;}'
    + '*{box-sizing:border-box;}'
    + "body{font-family:Georgia,'Times New Roman',serif;margin:0;color:#000;}"
    + '.sheet{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;}'
    + '.slip{border:1px solid #000;padding:0.3in;min-height:4.9in;display:flex;flex-direction:column;justify-content:space-between;text-align:center;}'
    + '.slip h1{font-size:18px;margin:0 0 8px;}'
    + '.tag{font-size:12px;font-style:italic;line-height:1.4;margin-bottom:16px;}'
    + '.msg{font-size:15px;font-weight:bold;line-height:1.5;margin-bottom:16px;}'
    + '.store{font-size:14px;font-weight:bold;margin-bottom:16px;}'
    + '.thanks{font-size:13px;}'
    + '@media screen{body{background:#e0e0e0;padding:16px;}.sheet{max-width:8.5in;margin:0 auto;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,0.3);}}'
    + '@media print{body{background:#fff;}}'
    + '</style></head><body><div class="sheet">' + slip + slip + slip + slip + '</div></body></html>';
}
// Buyer database single-page app. Login is the server session. Delete is admin-only.
function renderBuyersPage(){
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">'
  + '<title>Buyer Database</title><style>'
  + '*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}'
  + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#eceff1;color:#222;}'
  + '.wrap{max-width:480px;margin:0 auto;min-height:100vh;}'
  + '#pin{position:fixed;inset:0;background:#1a2733;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;z-index:100;padding:24px;}'
  + '#pin h1{font-size:24px;margin-bottom:24px;}'
  + '.dots{display:flex;gap:16px;margin-bottom:8px;}'
  + '.dot{width:16px;height:16px;border-radius:50%;border:2px solid #90a4ae;}'
  + '.dot.on{background:#FFD700;border-color:#FFD700;}'
  + '#pinErr{height:20px;color:#ff5252;font-size:13px;font-weight:bold;margin-bottom:14px;}'
  + '.pad{display:grid;grid-template-columns:repeat(3,72px);gap:14px;}'
  + '.key{height:64px;border-radius:50%;background:rgba(255,255,255,0.1);color:#fff;border:none;font-size:24px;font-weight:bold;cursor:pointer;}'
  + '.key:active{background:rgba(255,255,255,0.25);}'
  + '.key.fn{font-size:15px;}'
  + '.shake{animation:shake 0.4s;}'
  + '@keyframes shake{0%,100%{transform:translateX(0);}20%,60%{transform:translateX(-10px);}40%,80%{transform:translateX(10px);}}'
  + '#app{display:none;}'
  + '.hdr{background:#263238;color:#fff;padding:14px 16px;position:sticky;top:0;z-index:10;}'
  + '.hdr-row{display:flex;align-items:center;justify-content:space-between;}'
  + '.hdr h1{font-size:20px;}'
  + '.addbtn{background:#FFD700;color:#1a1a1a;border:none;width:40px;height:40px;border-radius:50%;font-size:26px;line-height:1;cursor:pointer;font-weight:bold;}'
  + '.searchbar{position:relative;margin-top:12px;}'
  + '.searchbar input{width:100%;padding:10px 34px 10px 12px;border:none;border-radius:8px;font-size:14px;}'
  + '.clearx{position:absolute;right:8px;top:50%;transform:translateY(-50%);background:#90a4ae;color:#fff;border:none;width:22px;height:22px;border-radius:50%;font-size:14px;cursor:pointer;display:none;line-height:1;}'
  + '.stats{display:flex;gap:8px;padding:12px;}'
  + '.stat{flex:1;background:#fff;border-radius:8px;padding:10px 6px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,0.1);}'
  + '.stat .n{font-size:20px;font-weight:bold;color:#263238;display:block;}'
  + '.stat .l{font-size:10.5px;color:#789;text-transform:uppercase;letter-spacing:0.03em;}'
  + '.list{padding:0 12px 24px;}'
  + '.card{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,0.12);padding:14px;margin-bottom:12px;}'
  + '.bname{font-size:16px;font-weight:bold;}'
  + '.buser{font-size:12.5px;color:#789;margin-left:6px;font-weight:normal;}'
  + '.bcompany{font-size:12.5px;color:#789;margin-top:2px;}'
  + '.pill{display:inline-block;font-size:11px;font-weight:bold;border-radius:20px;padding:3px 10px;margin-top:6px;}'
  + '.pill.src{background:#eceff1;color:#455a64;}'
  + '.lf{margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;}'
  + '.lftag{background:#e8f5e9;color:#2e7d32;font-size:12px;font-weight:bold;border-radius:20px;padding:3px 10px;cursor:pointer;}'
  + '.row{margin-top:8px;font-size:12.5px;color:#555;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}'
  + '.copyable{cursor:pointer;border-bottom:1px dashed #1565c0;color:#1565c0;}'
  + '.mc{background:#2e7d32;color:#fff;border:none;border-radius:6px;padding:5px 10px;font-size:12px;font-weight:bold;cursor:pointer;}'
  + '.notes{margin-top:8px;font-size:12.5px;color:#444;cursor:pointer;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}'
  + '.notes.expanded{-webkit-line-clamp:unset;}'
  + '.cardbtns{margin-top:10px;display:flex;gap:10px;}'
  + '.cbtn{flex:1;border:none;border-radius:6px;padding:8px;font-size:12.5px;font-weight:bold;cursor:pointer;}'
  + '.cbtn.edit{background:#37474f;color:#fff;}.cbtn.del{background:#fff;color:#c62828;border:1px solid #c62828;}'
  + '.empty{text-align:center;padding:50px 20px;color:#789;font-size:14px;}'
  + '#modal{position:fixed;inset:0;background:rgba(0,0,0,0.45);display:none;z-index:50;align-items:flex-end;}'
  + '.sheetm{background:#fff;width:100%;max-width:480px;margin:0 auto;border-radius:14px 14px 0 0;padding:18px 16px 24px;max-height:92vh;overflow:auto;}'
  + '.sheetm h2{font-size:18px;margin-bottom:12px;}'
  + '.fld{margin-bottom:12px;}'
  + '.fld label{display:block;font-size:12px;font-weight:bold;color:#555;margin-bottom:4px;}'
  + '.fld input,.fld select,.fld textarea{width:100%;padding:9px 10px;border:1px solid #ccc;border-radius:6px;font-size:14px;font-family:inherit;}'
  + '.fld textarea{min-height:64px;resize:vertical;}'
  + '#mtags{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;}'
  + '.mtag{background:#e8f5e9;color:#2e7d32;font-size:12px;font-weight:bold;border-radius:20px;padding:3px 8px;display:inline-flex;align-items:center;gap:6px;}'
  + '.mtag b{cursor:pointer;color:#1b5e20;}'
  + '#mErr{color:#c62828;font-size:12.5px;font-weight:bold;min-height:16px;margin-bottom:8px;}'
  + '.savebtn{width:100%;background:#2e7d32;color:#fff;border:none;border-radius:8px;padding:13px;font-size:15px;font-weight:bold;cursor:pointer;}'
  + '.cancel{display:block;text-align:center;margin-top:10px;color:#1565c0;font-size:14px;cursor:pointer;}'
  + '.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#263238;color:#fff;padding:10px 18px;border-radius:20px;font-size:13px;z-index:200;opacity:0;transition:opacity .2s;pointer-events:none;}'
  + '.toast.show{opacity:1;}'
  + '</style></head><body>'
  + '<div id="pin"><h1>Buyer Database</h1><div class="dots"><div class="dot" id="d0"></div><div class="dot" id="d1"></div><div class="dot" id="d2"></div><div class="dot" id="d3"></div></div><div id="pinErr"></div>'
  + '<div class="pad">'
  + '<button class="key" onclick="pinPress(\'1\')">1</button><button class="key" onclick="pinPress(\'2\')">2</button><button class="key" onclick="pinPress(\'3\')">3</button>'
  + '<button class="key" onclick="pinPress(\'4\')">4</button><button class="key" onclick="pinPress(\'5\')">5</button><button class="key" onclick="pinPress(\'6\')">6</button>'
  + '<button class="key" onclick="pinPress(\'7\')">7</button><button class="key" onclick="pinPress(\'8\')">8</button><button class="key" onclick="pinPress(\'9\')">9</button>'
  + '<button class="key fn" onclick="pinBack()">&#9003;</button><button class="key" onclick="pinPress(\'0\')">0</button><button class="key fn" onclick="pinEnter()">OK</button>'
  + '</div></div>'
  + '<div id="app"><div class="wrap">'
  + '<div class="hdr"><div class="hdr-row"><h1>Buyer Database</h1><button class="addbtn" onclick="openAdd()">+</button></div>'
  + '<div class="searchbar"><input id="searchInput" type="text" placeholder="Search by name, item, notes..." oninput="onSearch()"><button class="clearx" id="clearx" onclick="clearSearch()">&times;</button></div></div>'
  + '<div class="stats"><div class="stat"><span class="n" id="stTotal">0</span><span class="l">Total Buyers</span></div>'
  + '<div class="stat"><span class="n" id="stMonth">0</span><span class="l">Contacted 30d</span></div>'
  + '<div class="stat"><span class="n" id="stWant">0</span><span class="l">Want Lists</span></div></div>'
  + '<div class="list" id="list"></div>'
  + '</div></div>'
  + '<div id="modal"><div class="sheetm">'
  + '<h2 id="mTitle">Add Buyer</h2><div id="mErr"></div>'
  + '<div class="fld"><label>Name (required)</label><input id="f_name" type="text" placeholder="eBay username or real name"></div>'
  + '<div class="fld"><label>Company Name (optional)</label><input id="f_company" type="text" placeholder="e.g. Acme Corp"></div>'
  + '<div class="fld"><label>eBay Username (if different)</label><input id="f_user" type="text" placeholder="optional"></div>'
  + '<div class="fld"><label>Contact Source</label><select id="f_src"><option value="eBay Messages">eBay Messages</option><option value="email">Email</option><option value="phone">Phone</option><option value="other">Other</option></select></div>'
  + '<div class="fld"><label>Email</label><input id="f_email" type="text" placeholder="optional"></div>'
  + '<div class="fld"><label>Phone</label><input id="f_phone" type="text" placeholder="optional"></div>'
  + '<div class="fld"><label>Looking For</label><div id="mtags"></div><input id="f_tag" type="text" placeholder="e.g. Cisco switches, laptops, printers" onkeydown="tagKey(event)"></div>'
  + '<div class="fld"><label>Notes</label><textarea id="f_notes" placeholder="any relevant details"></textarea></div>'
  + '<button class="savebtn" onclick="saveBuyer()">Save</button><span class="cancel" onclick="closeModal()">Cancel</span>'
  + '</div></div>'
  + '<div class="toast" id="toast"></div>'
  + '<script>'
  + 'var BUYERS=[];var editId=null;var modalTags=[];var PINBUF="";'
  + 'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\\"/g,"&quot;");}'
  + 'window.XRT_ROLE="__XRT_ROLE__";function hasAccess(){return true;}'
  + 'function updDots(){for(var i=0;i<4;i++){document.getElementById("d"+i).className="dot"+(i<PINBUF.length?" on":"");}}'
  + 'function pinPress(n){if(PINBUF.length>=4)return;PINBUF+=n;updDots();document.getElementById("pinErr").textContent="";if(PINBUF.length===4)setTimeout(pinEnter,120);}'
  + 'function pinBack(){PINBUF=PINBUF.slice(0,-1);updDots();}'
  + 'function pinEnter(){grant();}'
  + 'function grant(){document.getElementById("pin").style.display="none";document.getElementById("app").style.display="block";load();}'
  + 'function toast(t){var el=document.getElementById("toast");el.textContent=t;el.classList.add("show");setTimeout(function(){el.classList.remove("show");},1500);}'
  + 'function load(){fetch("/api/buyers").then(function(r){return r.json();}).then(function(d){BUYERS=Array.isArray(d)?d:[];render();}).catch(function(){BUYERS=[];render();});}'
  + 'function curQ(){var s=document.getElementById("searchInput");return s?s.value.trim().toLowerCase():"";}'
  + 'function matchB(b,q){if(!q)return true;var hay=[b.name,b.ebay_username,b.email,b.phone,(b.looking_for||[]).join(" "),b.notes].join(" | ").toLowerCase();return hay.indexOf(q)>=0;}'
  + 'function relDate(iso){if(!iso)return "Never";var d=new Date(iso);if(isNaN(d.getTime()))return "Never";var n=Math.floor((Date.now()-d.getTime())/86400000);if(n<=0)return "Today";if(n===1)return "Yesterday";if(n<30)return n+" days ago";if(n<60)return "1 month ago";if(n<365)return Math.floor(n/30)+" months ago";return Math.floor(n/365)+"y ago";}'
  + 'function onSearch(){document.getElementById("clearx").style.display=curQ()?"block":"none";render();}'
  + 'function clearSearch(){var s=document.getElementById("searchInput");s.value="";onSearch();s.focus();}'
  + 'function tagSearch(t){var s=document.getElementById("searchInput");s.value=t;onSearch();window.scrollTo(0,0);}'
  + 'function copyText(el){var v=el.getAttribute("data-v")||el.textContent;if(navigator.clipboard){navigator.clipboard.writeText(v).then(function(){toast("Copied");});}else{toast(v);}}'
  + 'function toggleExpand(el){el.classList.toggle("expanded");}'
  + 'function renderStats(){document.getElementById("stTotal").textContent=BUYERS.length;var m=0;BUYERS.forEach(function(b){if(b.last_contacted){var d=new Date(b.last_contacted);if(!isNaN(d.getTime())&&(Date.now()-d.getTime())<=2592000000)m++;}});document.getElementById("stMonth").textContent=m;var it={};BUYERS.forEach(function(b){(b.looking_for||[]).forEach(function(x){var k=String(x).trim().toLowerCase();if(k)it[k]=1;});});document.getElementById("stWant").textContent=Object.keys(it).length;}'
  + 'function cardHtml(b){var srcMap={"eBay Messages":"eBay","email":"Email","phone":"Phone","other":"Other"};var src=srcMap[b.contact_source]||b.contact_source||"Other";var lf=(b.looking_for||[]).map(function(t){return "<span class=\\"lftag\\" onclick=\\"tagSearch(this.textContent)\\">"+esc(t)+"</span>";}).join("");var ci="";if(b.email)ci+="<span class=\\"copyable\\" data-v=\\""+esc(b.email)+"\\" onclick=\\"copyText(this)\\">"+esc(b.email)+"</span>";if(b.phone)ci+="<span class=\\"copyable\\" data-v=\\""+esc(b.phone)+"\\" onclick=\\"copyText(this)\\">"+esc(b.phone)+"</span>";var user=(b.ebay_username&&b.ebay_username!==b.name)?("<span class=\\"buser\\">@"+esc(b.ebay_username)+"</span>"):"";var notes=b.notes?("<div class=\\"notes\\" onclick=\\"toggleExpand(this)\\">"+esc(b.notes)+"</div>"):"";var comp=b.company?("<div class=\\"bcompany\\">Company: "+esc(b.company)+"</div>"):"";return "<div class=\\"card\\"><div class=\\"bname\\">"+esc(b.name)+user+"</div>"+comp+"<div><span class=\\"pill src\\">"+esc(src)+"</span></div>"+(lf?("<div class=\\"lf\\">"+lf+"</div>"):"")+"<div class=\\"row\\"><b>Last:</b> "+relDate(b.last_contacted)+" <button class=\\"mc\\" data-id=\\""+esc(b.id)+"\\" onclick=\\"markContacted(this.dataset.id)\\">Mark Contacted</button> <span style=\\"color:#90a4ae;\\">("+(b.contact_count||0)+")</span></div>"+(ci?("<div class=\\"row\\">"+ci+"</div>"):"")+notes+"<div class=\\"cardbtns\\"><button class=\\"cbtn edit\\" data-id=\\""+esc(b.id)+"\\" onclick=\\"openEdit(this.dataset.id)\\">Edit</button><button class=\\"cbtn del\\" data-id=\\""+esc(b.id)+"\\" onclick=\\"confirmDelete(this.dataset.id)\\">Delete</button></div></div>";}'
  + 'function render(){renderStats();var q=curQ();var listEl=document.getElementById("list");var shown=BUYERS.filter(function(b){return matchB(b,q);});if(BUYERS.length===0){listEl.innerHTML="<div class=\\"empty\\">No buyers yet. Tap + to add your first contact.</div>";return;}if(shown.length===0){listEl.innerHTML="<div class=\\"empty\\">No matches for \\u201c"+esc(q)+"\\u201d. Try different terms.</div>";return;}listEl.innerHTML=shown.map(cardHtml).join("");}'
  + 'function findB(id){for(var i=0;i<BUYERS.length;i++){if(BUYERS[i].id===id)return BUYERS[i];}return null;}'
  + 'function markContacted(id){fetch("/api/buyers/"+id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({last_contacted:new Date().toISOString()})}).then(function(r){return r.json();}).then(function(d){if(d&&d.id){for(var i=0;i<BUYERS.length;i++){if(BUYERS[i].id===id)BUYERS[i]=d;}render();toast("Contacted marked");}else{toast("Failed");}}).catch(function(){toast("Network error");});}'
  + 'function renderMTags(){document.getElementById("mtags").innerHTML=modalTags.map(function(t,i){return "<span class=\\"mtag\\">"+esc(t)+" <b onclick=\\"removeTag("+i+")\\">&times;</b></span>";}).join("");}'
  + 'function removeTag(i){modalTags.splice(i,1);renderMTags();}'
  + 'function tagKey(e){if(e.key==="Enter"||e.key===","){e.preventDefault();var inp=document.getElementById("f_tag");var v=inp.value.replace(/,$/,"").trim();if(v&&modalTags.indexOf(v)<0){modalTags.push(v);renderMTags();}inp.value="";}}'
  + 'function openAdd(){editId=null;modalTags=[];document.getElementById("mTitle").textContent="Add Buyer";document.getElementById("mErr").textContent="";document.getElementById("f_name").value="";document.getElementById("f_company").value="";document.getElementById("f_user").value="";document.getElementById("f_src").value="eBay Messages";document.getElementById("f_email").value="";document.getElementById("f_phone").value="";document.getElementById("f_tag").value="";document.getElementById("f_notes").value="";renderMTags();document.getElementById("modal").style.display="flex";}'
  + 'function openEdit(id){var b=findB(id);if(!b)return;editId=id;modalTags=(b.looking_for||[]).slice();document.getElementById("mTitle").textContent="Edit Buyer";document.getElementById("mErr").textContent="";document.getElementById("f_name").value=b.name||"";document.getElementById("f_company").value=b.company||"";document.getElementById("f_user").value=b.ebay_username||"";document.getElementById("f_src").value=b.contact_source||"other";document.getElementById("f_email").value=b.email||"";document.getElementById("f_phone").value=b.phone||"";document.getElementById("f_tag").value="";document.getElementById("f_notes").value=b.notes||"";renderMTags();document.getElementById("modal").style.display="flex";}'
  + 'function closeModal(){document.getElementById("modal").style.display="none";}'
  + 'function saveBuyer(){var name=document.getElementById("f_name").value.trim();if(!name){document.getElementById("mErr").textContent="Name is required";return;}var pend=document.getElementById("f_tag").value.trim();if(pend&&modalTags.indexOf(pend)<0)modalTags.push(pend);var payload={name:name,company:document.getElementById("f_company").value.trim(),ebay_username:document.getElementById("f_user").value.trim(),contact_source:document.getElementById("f_src").value,email:document.getElementById("f_email").value.trim(),phone:document.getElementById("f_phone").value.trim(),looking_for:modalTags.slice(),notes:document.getElementById("f_notes").value};var url=editId?("/api/buyers/"+editId):"/api/buyers";var method=editId?"PATCH":"POST";fetch(url,{method:method,headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}).then(function(r){return r.json();}).then(function(d){if(d&&d.id){closeModal();load();toast(editId?"Saved":"Buyer added");}else{document.getElementById("mErr").textContent=(d&&d.error)||"Save failed";}}).catch(function(){document.getElementById("mErr").textContent="Network error";});}'
  + 'function confirmDelete(id){if(window.XRT_ROLE!=="admin"){toast("Only Kendall can delete a buyer");return;}var b=findB(id);if(!b)return;if(!confirm("Remove "+b.name+" from buyer database?"))return;fetch("/api/buyers/"+id,{method:"DELETE"}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){BUYERS=BUYERS.filter(function(x){return x.id!==id;});render();toast("Removed");}else{toast("Delete failed");}}).catch(function(){toast("Network error");});}'
  + 'if(hasAccess()){grant();}else{updDots();}'
  + '</scr'+'ipt></body></html>';
}

// ── INACTIVE LISTING PIPELINE BACKEND (additive — never crashes, always returns JSON) ──
var REFRESH_FILE = path.join(DATA_DIR, 'refresh-queue.json');
function readRefreshQueue(){
  var def = { daily_limit:10, post_interval_minutes:5, paused:false, last_post_date:null, posted_today:0, last_post_time:null, queue:[] };
  try {
    if(fs.existsSync(REFRESH_FILE)){
      var o = JSON.parse(fs.readFileSync(REFRESH_FILE, 'utf8'));
      if(o && typeof o === 'object'){
        if(typeof o.daily_limit !== 'number') o.daily_limit = 10;
        if(typeof o.post_interval_minutes !== 'number') o.post_interval_minutes = 5;
        if(typeof o.paused !== 'boolean') o.paused = false;
        if(typeof o.posted_today !== 'number') o.posted_today = 0;
        if(!Array.isArray(o.queue)) o.queue = [];
        if(o.last_post_date === undefined) o.last_post_date = null;
        if(o.last_post_time === undefined) o.last_post_time = null;
        return o;
      }
    }
  } catch(e){ console.log('[REFRESH] read error:', e.message); }
  return def;
}
function writeRefreshQueue(q){
  try { fs.writeFileSync(REFRESH_FILE, JSON.stringify(q, null, 2)); return true; }
  catch(e){ console.log('[REFRESH] write error:', e.message); return false; }
}
function genRefreshId(){ return 'r' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1000000).toString(36); }
function refreshTodayStr(){ var d = new Date(); return d.getFullYear() + '-' + ('0'+(d.getMonth()+1)).slice(-2) + '-' + ('0'+d.getDate()).slice(-2); }
function refreshGradeLabel(condId){
  condId = String(condId == null ? '' : condId);
  if(condId === '1000' || condId === '1500') return 'A (Like New)';
  if(condId === '2500') return 'B (Refurbished)';
  if(condId === '3000') return 'B (Good)';
  if(condId === '5000') return 'C (Fair)';
  if(condId === '7000') return 'D (Parts/Repair)';
  return 'B (Good)';
}
function refreshGradeLetter(condId){
  condId = String(condId == null ? '' : condId);
  if(condId === '1000' || condId === '1500') return 'A';
  if(condId === '2500' || condId === '3000') return 'B';
  if(condId === '5000') return 'C';
  if(condId === '7000') return 'D';
  return 'B';
}
function refreshDecodeXml(s){ return String(s == null ? '' : s).replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#0?39;/g,"'"); }
// Generated copy must never reference prior listing history. Warn only (never blocks posting).
// Relist-language phrases that must never reach a buyer-facing listing.
// NARROWED deliberately: bare "back" and bare "returned" used to be flagged,
// which false-positives constantly on legitimate hardware copy ("ports on the
// back", "back panel", "returned to service"). Only explicit relist phrasing
// is matched now, so enforcement below can safely strip instead of warn.
var REFRESH_BANNED_PHRASES = [
  'previously listed',
  'relisted',
  're-listed',
  'back again',
  'back in stock',
  'item returned',
  'second chance',
  'now available',
  'listed again'
];
function refreshBannedPhraseRegex(phrase){
  // Escape, then allow any run of whitespace (incl. across HTML newlines)
  // between words so "back   in stock" is caught too.
  var esc = String(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(esc, 'gi');
}
function checkRefreshBannedPhrases(text){
  var s = ' ' + String(text == null ? '' : text).toLowerCase().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') + ' ';
  var found = [];
  REFRESH_BANNED_PHRASES.forEach(function(p){ if(s.indexOf(p) >= 0 && found.indexOf(p) < 0) found.push(p); });
  return found;
}
// Removes banned relist phrasing from a string and tidies the punctuation/
// whitespace left behind. Operates on raw text or HTML; HTML tags are left
// intact because only the phrase itself is removed.
function stripRefreshBannedPhrases(text){
  var s = String(text == null ? '' : text);
  if(!s) return s;
  REFRESH_BANNED_PHRASES.forEach(function(p){ s = s.replace(refreshBannedPhraseRegex(p), ''); });
  // Collapse the debris: doubled spaces, orphaned punctuation, empty parens.
  s = s.replace(/\(\s*\)/g, '')
       .replace(/\[\s*\]/g, '')
       .replace(/[ \t]{2,}/g, ' ')
       .replace(/\s+([,.;:!?])/g, '$1')
       .replace(/([,;:])\s*([,.;:])/g, '$1')
       .replace(/(^|>)\s*[,.;:]\s*/g, '$1')
       // Drop separators left dangling in front of terminal punctuation
       // ("ThinkPad -!" -> "ThinkPad!") and any trailing/leading separator
       // debris ("HP EliteDesk," -> "HP EliteDesk").
       .replace(/[\s\-–—,;:]+(?=[!?.])/g, '')
       .replace(/[\s\-–—,;:]+$/g, '')
       .replace(/^[\s\-–—,;:]+/g, '')
       .replace(/\s+</g, ' <')
       .trim();
  return s;
}
// Parse a GetItem response body into the "original" data shape.
function parseRefreshGetItem(body, fallbackId){
  try {
    var itemId = parseXmlTag(body, 'ItemID') || fallbackId;
    var title = refreshDecodeXml(parseXmlTag(body, 'Title') || '');
    var desc = parseXmlTag(body, 'Description') || '';
    var pics = parseXmlAll(body, 'PictureURL').map(function(u){ return refreshDecodeXml(u); }).filter(Boolean);
    var primary = parseXmlTag(body, 'PrimaryCategory') || '';
    var catId = parseXmlTag(primary, 'CategoryID') || parseXmlTag(body, 'CategoryID') || '';
    var sellingStatus = parseXmlTag(body, 'SellingStatus') || '';
    var price = parseFloat(parseXmlTag(sellingStatus, 'CurrentPrice') || parseXmlTag(body, 'StartPrice') || '0') || 0;
    var condId = parseXmlTag(body, 'ConditionID') || '';
    var isBlock = parseXmlTag(body, 'ItemSpecifics') || '';
    var specs = {};
    parseXmlAll(isBlock, 'NameValueList').forEach(function(nv){ var n = refreshDecodeXml(parseXmlTag(nv, 'Name') || ''); var vals = parseXmlAll(nv, 'Value').map(refreshDecodeXml); if(n){ specs[n] = vals.length > 1 ? vals.join(', ') : (vals[0] || ''); } });
    var pkg = parseXmlTag(body, 'ShippingPackageDetails') || '';
    return {
      item_id: itemId, title: title, description_html: desc, photos: pics, category_id: catId,
      price: price, condition_id: condId, item_specifics: specs,
      weight_lbs: parseInt(parseXmlTag(pkg, 'WeightMajor') || '0', 10) || 0,
      weight_oz: parseFloat(parseXmlTag(pkg, 'WeightMinor') || '0') || 0,
      dimensions_length: parseFloat(parseXmlTag(pkg, 'PackageLength') || '0') || 0,
      dimensions_width: parseFloat(parseXmlTag(pkg, 'PackageWidth') || '0') || 0,
      dimensions_height: parseFloat(parseXmlTag(pkg, 'PackageDepth') || '0') || 0,
      sku: parseXmlTag(body, 'SKU') || null
    };
  } catch(e){ return null; }
}
// Pull unsold ended listings: GetMyeBaySelling UnsoldList (last 24h) -> GetItem per item -> store as pending.
function pullRefreshListings(callback){
  getEbayToken(function(tErr, token){
    if(tErr || !token){ callback({ success:false, error:'eBay not connected', pulled:0, skipped_duplicates:0, total: readRefreshQueue().queue.length }); return; }
    // UnsoldList returns ONLY unsold ended listings natively (DurationInDays 1 = ended in last 24h) — no filtering needed.
    function buildUnsoldXml(pageNum){
      return '<?xml version="1.0" encoding="utf-8"?>'
        + '<GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
        + '<UnsoldList>'
        + '<Include>true</Include>'
        + '<DurationInDays>1</DurationInDays>'
        + '<Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>' + pageNum + '</PageNumber></Pagination>'
        + '</UnsoldList>'
        + '<ErrorLanguage>en_US</ErrorLanguage>'
        + '<WarningLevel>High</WarningLevel>'
        + '<Version>967</Version>'
        + '</GetMyeBaySellingRequest>';
    }
    var allIds = [], totalPages = 1;
    function fetchPage(pageNum){
      ebayTradingCall('GetMyeBaySelling', buildUnsoldXml(pageNum), token, function(e, sc, body){
        if(e){ callback({ success:false, error:e.message, pulled:0, skipped_duplicates:0, total: readRefreshQueue().queue.length }); return; }
        var ack = parseXmlTag(body, 'Ack') || '';
        if(ack !== 'Success' && ack !== 'Warning'){ callback({ success:false, error: (parseEbayErrors(body).join('; ') || ('GetMyeBaySelling Ack ' + ack)), pulled:0, skipped_duplicates:0, total: readRefreshQueue().queue.length }); return; }
        var unsold = parseXmlTag(body, 'UnsoldList') || '';
        if(pageNum === 1){
          var pr = parseXmlTag(unsold, 'PaginationResult') || '';
          totalPages = parseInt(parseXmlTag(pr, 'TotalNumberOfPages') || '1', 10) || 1;
        }
        var itemArray = parseXmlTag(unsold, 'ItemArray') || unsold;
        parseXmlAll(itemArray, 'Item').map(function(b){ return parseXmlTag(b, 'ItemID'); }).filter(Boolean).forEach(function(id){ allIds.push(id); });
        console.log('[REFRESH] pulling page ' + pageNum + ' of ' + totalPages);
        if(pageNum < totalPages){ setTimeout(function(){ fetchPage(pageNum + 1); }, 500); return; }
        processIds(allIds);
      });
    }
    function processIds(ids){
      var q = readRefreshQueue();
      var existing = {}; q.queue.forEach(function(it){ if(it.original && it.original.item_id) existing[String(it.original.item_id)] = true; });
      var toFetch = ids.filter(function(id){ return !existing[String(id)]; });
      var skippedDup = ids.length - toFetch.length, pulled = 0, i = 0;
      function nextItem(){
        if(i >= toFetch.length){
          writeRefreshQueue(q);
          console.log('[REFRESH] pulled ' + pulled + ' unsold ended listings from eBay');
          callback({ success:true, pulled: pulled, skipped: skippedDup, skipped_duplicates: skippedDup, total: q.queue.length });
          return;
        }
        var id = toFetch[i]; i++;
        var giXml = '<?xml version="1.0" encoding="utf-8"?>'
          + '<GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
          + '<ItemID>' + xmlEscape(id) + '</ItemID>'
          + '<DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics>'
          + '</GetItemRequest>';
        ebayTradingCall('GetItem', giXml, token, function(ge, gsc, gbody){
          if(!ge){
            var orig = parseRefreshGetItem(gbody, id);
            if(orig && orig.item_id){ q.queue.push({ id: genRefreshId(), status:'pending', pulled_at: new Date().toISOString(), approved_at:null, posted_at:null, ebay_item_id:null, original: orig, improved:null, error:null }); pulled++; }
          } else { console.log('[REFRESH] GetItem error for ' + id + ':', ge.message); }
          setTimeout(nextItem, 120);
        });
      }
      nextItem();
    }
    fetchPage(1);
  });
}
// AI-generate a completely fresh listing for one queue item. Never references prior history.
function generateRefreshItem(item, userNotes, callback){
  try {
    var orig = item.original || {};
    var itemName = String(orig.title || 'Item').slice(0, 140);
    var conditionLine = conditionPolicy.conditionPromptLine({ listing: { condition_id: orig.condition_id }, meta: {} });
    var specsText = '';
    try { specsText = Object.keys(orig.item_specifics || {}).map(function(k){ return k + ': ' + orig.item_specifics[k]; }).join('; '); } catch(e){}
    var sys = buildListingSystemPrompt() + '\n\n' + [
      'FRESH LISTING RULES — CRITICAL:',
      '- Write this listing completely from scratch as if this item is being listed for the very first time',
      '- Do NOT mention, imply, or reference that this item was previously listed, previously available, unsold, or is being relisted in any way — not in the title, not in the description, not in the condition notes, nowhere',
      "- Do NOT use phrases like 'now available', 'back in stock', 'listed again', 'second chance', or any language that implies prior listing history",
      '- Research current eBay sold comps and price to sell — use the original price only as a reference point, not as a floor',
      '- Write the strongest possible title using the top search terms buyers actually use for this item',
      '- Identify and fill any missing item specifics',
      "- Write the full HTML description using the XRT format: What's Included, Condition Details, Tested & Working"
    ].join('\n');
    if(userNotes && String(userNotes).trim()){ sys += '\nAlso address this feedback from the seller: ' + String(userNotes).trim(); }
    // Carry the prior listing's test results forward. "Condition notes: See photos"
    // gave the writer nothing, so a working claim in the prior listing was dropped.
    var priorTest = conditionPolicy.priorTestResultText(orig);
    var priorTestLine = priorTest
      ? ('Prior listing test result: ' + priorTest)
      : 'Condition notes: none recorded. Do not claim the item was tested, and do not write that testing was not done unless the prior listing says so.';
    if(priorTest && conditionPolicy.claimsWorking(priorTest)){
      priorTestLine += '\nThe prior listing says this item was tested and works. Keep that in Testing Notes, and put "' + conditionPolicy.workingLineFor(conditionPolicy.isVcrText(orig.title)) + '" in condition_box.';
    }
    var userMsg = [
      'Item: ' + itemName,
      conditionLine,
      'Category ID: ' + (orig.category_id || ''),
      'Includes: See photos',
      priorTestLine,
      'Seller notes: ' + (specsText || 'None'),
      '',
      'Search eBay sold listings and generate a complete fresh listing JSON.'
    ].join('\n');
    var prevImp = item.improved || {};
    var refreshPhotoUrls = (prevImp.photos && prevImp.photos.length) ? prevImp.photos : (orig.photos || []);
    // MIGRATION: refresh generation runs on Gemini 3.5 Flash-Lite via OpenRouter. Photos are already on
    // eBay's CDN, so they are passed straight through as remote image_url blocks (max 6, same
    // selection as before: all when <=6, else the first 5 plus the last).
    var _refreshUrls = (Array.isArray(refreshPhotoUrls) ? refreshPhotoUrls : []).map(function(p){
      if(p && typeof p === 'object') return String(p.url || p.src || p.href || '');
      return String(p == null ? '' : p);
    }).filter(function(u){ return u.indexOf('i.ebayimg.com') >= 0; });
    if(_refreshUrls.length > 6){ _refreshUrls = _refreshUrls.slice(0, 5).concat([_refreshUrls[_refreshUrls.length - 1]]); }
    var _refreshBlocks = _refreshUrls.map(function(u){ return { type:'image_url', image_url:{ url: u } }; });
    // PARITY FIX: the ":online" suffix is what gives the model Google Search
    // grounding on OpenRouter. /processor's listing step has always used it
    // (see generateVoiceListingAI). Without it this prompt still said "Search
    // eBay sold listings" while the model had no search tool at all, so every
    // relist price was invented rather than comped. Same model/transport/
    // prompt/parse path as /processor now.
    callOpenRouter({
      model: geminiOpenRouterModel(true),
      thinking: GEMINI_THINKING_REASON,
      max_tokens: 4096,
      messages: [ { role:'system', content: sys }, { role:'user', content: _refreshBlocks.concat([{ type:'text', text: userMsg }]) } ]
    }, function(err, gText){
      if(err){ callback({ success:false, error:'AI request failed' }); return; }
      // Use the same parser /processor uses — it strips ```json fences before
      // extracting, which the old Anthropic-shaped wrapper did not.
      var data = parseGeminiJson(gText);
      if(!data || !data.title){ callback({ success:false, error:'Could not parse generated listing' }); return; }
      var q = readRefreshQueue(); var it = null;
      for(var i = 0; i < q.queue.length; i++){ if(q.queue[i].id === item.id){ it = q.queue[i]; break; } }
      if(!it){ callback({ success:false, error:'Item not found' }); return; }
      var prev = it.improved || {};
      var mergedSpecs = {};
      Object.keys(orig.item_specifics || {}).forEach(function(k){ mergedSpecs[k] = orig.item_specifics[k]; });
      if(prev.item_specifics && typeof prev.item_specifics === 'object'){ Object.keys(prev.item_specifics).forEach(function(k){ mergedSpecs[k] = prev.item_specifics[k]; }); }
      if(data.item_specifics && typeof data.item_specifics === 'object'){ Object.keys(data.item_specifics).forEach(function(k){ var v = data.item_specifics[k]; mergedSpecs[k] = Array.isArray(v) ? v.join(', ') : v; }); }
      function num(v, fb){ var n = parseFloat(v); return (v != null && !isNaN(n)) ? n : fb; }
      it.improved = {
        title: String(data.title),
        description_html: data.description_html ? String(data.description_html) : (prev.description_html || ''),
        condition_box: data.condition_box ? String(data.condition_box) : (prev.condition_box || ''),
        photos: (prev.photos && prev.photos.length) ? prev.photos : (orig.photos || []),
        category_id: prev.category_id || orig.category_id || '',
        price: num(data.suggested_price, (prev.price != null ? prev.price : orig.price)),
        accept_price: num(data.accept_price, (prev.accept_price != null ? prev.accept_price : null)),
        decline_price: num(data.decline_price, (prev.decline_price != null ? prev.decline_price : null)),
        condition_id: prev.condition_id || orig.condition_id || '',
        item_specifics: mergedSpecs,
        weight_lbs: (prev.weight_lbs != null) ? prev.weight_lbs : (orig.weight_lbs || 0),
        weight_oz: (prev.weight_oz != null) ? prev.weight_oz : (orig.weight_oz || 0),
        dimensions_length: (prev.dimensions_length != null) ? prev.dimensions_length : (orig.dimensions_length || 0),
        dimensions_width: (prev.dimensions_width != null) ? prev.dimensions_width : (orig.dimensions_width || 0),
        dimensions_height: (prev.dimensions_height != null) ? prev.dimensions_height : (orig.dimensions_height || 0)
      };
      // REVIEW GATE: generation no longer self-approves. Newly generated items
      // land back in the existing Pending tab with needs_review set, so the
      // 60s auto-poster (which only picks up status==='approved') can never
      // publish an unvetted price. A human presses Approve.
      it.status = 'pending';
      it.approved_at = null;
      it.needs_review = true;
      it.generated_at = new Date().toISOString();
      it.error = null;

      // WORKING LINE: if the prior listing said the item was tested and works, the
      // refreshed condition description says so too (VCR: plays VHS tapes).
      try {
        var priorCondId = parseInt(it.improved.condition_id, 10) || 0;
        var priorRec = {
          listing: { title: it.improved.title, condition_box: it.improved.condition_box, condition_id: priorCondId },
          meta: {},
          prior_listing: { title: orig.title, description_html: orig.description_html }
        };
        conditionPolicy.applyWorkingLine(priorRec.listing, { id: priorCondId }, priorRec);
        it.improved.condition_box = priorRec.listing.condition_box;
      } catch(workErr){ console.log('[REFRESH] working line skipped:', workErr.message); }

      // RELIST SAFEGUARD: strip banned relist phrasing BEFORE the queue is
      // written, rather than logging a warning and saving it anyway.
      var bannedBefore = checkRefreshBannedPhrases(
        (it.improved.title || '') + ' ' + (it.improved.description_html || '') + ' ' + (it.improved.condition_box || '')
      );
      if(bannedBefore.length){
        it.improved.title = stripRefreshBannedPhrases(it.improved.title).slice(0, 80);
        it.improved.description_html = stripRefreshBannedPhrases(it.improved.description_html);
        it.improved.condition_box = stripRefreshBannedPhrases(it.improved.condition_box);
        it.relist_language_stripped = bannedBefore;
        console.log('[REFRESH] stripped relist-language from "' + orig.title + '": ' + bannedBefore.join(', '));
        // Defensive re-check: if anything survived the strip, refuse to let the
        // item look clean — surface it on the card so it cannot be approved blind.
        var bannedAfter = checkRefreshBannedPhrases(
          (it.improved.title || '') + ' ' + (it.improved.description_html || '') + ' ' + (it.improved.condition_box || '')
        );
        if(bannedAfter.length){
          it.error = 'Relist language could not be fully removed: ' + bannedAfter.join(', ') + ' — edit before approving.';
          console.log('[REFRESH] WARNING relist-language survived strip for "' + orig.title + '": ' + bannedAfter.join(', '));
        }
      } else {
        it.relist_language_stripped = null;
      }
      writeRefreshQueue(q);
      console.log('[REFRESH] generated fresh listing for ' + orig.title);
      callback({ success:true, item: it });
    });
  } catch(e){ callback({ success:false, error:'Generation error' }); }
}
function refreshGenerateAll(callback){
  var q = readRefreshQueue();
  var pend = q.queue.filter(function(it){ return it.status === 'pending' && !it.improved; });
  var generated = 0, failed = 0, i = 0;
  function nextGen(){
    if(i >= pend.length){ callback({ success:true, generated: generated, failed: failed }); return; }
    var item = pend[i]; i++;
    generateRefreshItem(item, '', function(r){ if(r && r.success) generated++; else failed++; setTimeout(nextGen, 2000); });
  }
  nextGen();
}
// Re-upload an arbitrary image URL through the existing Media API pipeline (createImageFromUrl
// + getImage). Reuses getEbayImageEps for the getImage step. Returns the fresh EPS URL.
function uploadUrlToEbay(imageUrl, token, callback){
  var bodyStr = JSON.stringify({ imageUrl: imageUrl });
  var options = { hostname:'apim.ebay.com', path:'/commerce/media/v1_beta/image/create_image_from_url', method:'POST',
    headers:{ 'Authorization':'Bearer ' + token, 'Content-Type':'application/json', 'X-EBAY-C-MARKETPLACE-ID':'EBAY_US', 'Content-Length': Buffer.byteLength(bodyStr) } };
  var req = https.request(options, function(resp){
    var d = ''; resp.on('data', function(c){ d += c; });
    resp.on('end', function(){
      var loc = (resp.headers && resp.headers.location) ? String(resp.headers.location) : '';
      var imageId = loc ? loc.split('?')[0].split('/').filter(Boolean).pop() : '';
      if(!imageId){ try { var cj = d ? JSON.parse(d) : {}; imageId = cj.imageId || (cj.image && cj.image.imageId) || ''; } catch(e){} }
      if(!(resp.statusCode >= 200 && resp.statusCode < 300) || !imageId){ callback(new Error('createImageFromUrl HTTP ' + resp.statusCode)); return; }
      getEbayImageEps(imageId, token, callback);
    });
  });
  req.on('error', function(e){ callback(e); });
  req.write(bodyStr); req.end();
}
// FIX 2: normalize old eBay CDN photo URLs to full resolution so re-upload meets the 500px minimum.
function cleanEbayPhotoUrl(url){
  var s = String(url == null ? '' : url);
  var out = s;
  // s-l[size].jpg -> s-l1600.jpg (only when a size token precedes the extension)
  out = out.replace(/(s-l)\d+(\.jpe?g)/i, function(m, p1, ext){ return 's-l1600' + ext; });
  // $_[code].JPG -> $_57.JPG (eBay full-size code)
  out = out.replace(/\$_\d+(\.jpe?g)/i, function(m, ext){ return '$_57' + ext; });
  // thumbs path segment -> images
  out = out.replace(/\/thumbs\//gi, '/images/');
  return out;
}
// Post one approved (or failed/retry) queue item to eBay as a brand-new listing.
function postRefreshItem(item, callback){
  getEbayToken(function(tErr, token){
    if(tErr || !token){ callback({ success:false, error:'eBay not connected' }); return; }
    var q = readRefreshQueue(); var it = null;
    for(var i = 0; i < q.queue.length; i++){ if(q.queue[i].id === item.id){ it = q.queue[i]; break; } }
    if(!it){ callback({ success:false, error:'Item not found' }); return; }
    if(it.status !== 'approved' && it.status !== 'failed'){ callback({ success:false, error:'Item must be approved before posting' }); return; }
    it.status = 'posting'; it.error = null; writeRefreshQueue(q);
    var imp = it.improved || {}, orig = it.original || {};
    var srcPhotos = (imp.photos && imp.photos.length) ? imp.photos : (orig.photos || []);
    var eps = [], pi = 0;
    function nextPhoto(){
      if(pi >= srcPhotos.length || eps.length >= 12){ buildAndPost(); return; }
      var url = srcPhotos[pi]; pi++;
      var cleanUrl = cleanEbayPhotoUrl(url);
      if(cleanUrl !== url){ console.log('[REFRESH] cleaned photo URL: ' + url + ' → ' + cleanUrl); }
      uploadUrlToEbay(cleanUrl, token, function(uerr, epsUrl){
        if(!uerr && epsUrl) eps.push(epsUrl); else console.log('[REFRESH] photo re-upload failed:', uerr ? uerr.message : 'no url');
        setTimeout(nextPhoto, 150);
      });
    }
    function buildAndPost(){
      var condId = String(imp.condition_id || orig.condition_id || '3000');
      var gradeLetter = refreshGradeLetter(condId);
      var allDims = (parseFloat(imp.dimensions_length) > 0 && parseFloat(imp.dimensions_width) > 0 && parseFloat(imp.dimensions_height) > 0);
      var newSku = orig.sku || ('XR-' + Date.now().toString(36));
      var record = {
        sku: newSku, grade: gradeLetter, meta: { grade: gradeLetter, quantity: 1 },
        shipping_tier: { finalLbs: parseInt(imp.weight_lbs != null ? imp.weight_lbs : orig.weight_lbs, 10) || 0, finalOz: parseFloat(imp.weight_oz != null ? imp.weight_oz : orig.weight_oz) || 0, boxSize: allDims ? (imp.dimensions_length + 'x' + imp.dimensions_width + 'x' + imp.dimensions_height) : null, tier: 0 },
        listing: {
          title: imp.title || orig.title || ('SKU ' + newSku),
          description_html: imp.description_html || orig.description_html || '',
          condition_box: imp.condition_box || '',
          suggested_price: imp.price || orig.price || 0, avg_sold_price: imp.price || orig.price || 0,
          category_id: imp.category_id || orig.category_id || 293,
          item_specifics: imp.item_specifics || orig.item_specifics || {},
          custom_sku: newSku, quantity: 1, parts_repair: gradeLetter === 'D'
        }
      };
      var policies = readEbayPolicies();
      var triedPolicies = false, refreshed = false;
      function attempt(){
        var opts = { pictureUrls: eps, categoryId: record.listing.category_id, conditionId: condId, policies: policies };
        var xml = buildAddItemXml(record, opts);
        ebayTradingCall('AddItem', xml, token, function(e, sc, body){
          if(e){ finishFail(e.message); return; }
          if(sc === 401 && !refreshed){ refreshed = true; refreshEbayToken(function(rE, nt){ if(!rE && nt) token = nt; attempt(); }); return; }
          var ack = parseXmlTag(body, 'Ack') || '';
          var itemId = parseXmlTag(body, 'ItemID');
          if((ack === 'Success' || ack === 'Warning') && itemId){ finishOk(itemId); return; }
          var msgs = parseEbayErrors(body);
          var blob = (msgs.join(' ') + ' ' + ebayErrorCodes(body).join(' ')).toLowerCase();
          if(/business polic|opted in|seller profile|21919456/.test(blob) && !triedPolicies){ triedPolicies = true; fetchEbayPolicies(function(pe, pol){ if(!pe && pol) policies = pol; attempt(); }); return; }
          parseXmlAll(body, 'Errors').forEach(function(er){ console.log('[REFRESH] AddItem error ' + (parseXmlTag(er, 'ErrorCode') || '?') + ': ' + (parseXmlTag(er, 'ShortMessage') || '') + ' — ' + (parseXmlTag(er, 'LongMessage') || '')); });
          finishFail(msgs.join(' | ') || ('AddItem Ack ' + ack));
        });
      }
      function finishOk(itemId){
        var q2 = readRefreshQueue();
        for(var j = 0; j < q2.queue.length; j++){ if(q2.queue[j].id === item.id){ q2.queue[j].status = 'posted'; q2.queue[j].ebay_item_id = itemId; q2.queue[j].posted_at = new Date().toISOString(); q2.queue[j].error = null; q2.queue[j].improved = q2.queue[j].improved || {}; if(eps.length) q2.queue[j].improved.photos = eps; } }
        writeRefreshQueue(q2);
        console.log('[REFRESH] posted "' + record.listing.title + '" → eBay ' + itemId);
        callback({ success:true, ebay_item_id: itemId });
      }
      function finishFail(msg){
        var q2 = readRefreshQueue();
        for(var j = 0; j < q2.queue.length; j++){ if(q2.queue[j].id === item.id){ q2.queue[j].status = 'failed'; q2.queue[j].error = String(msg).slice(0, 500); } }
        writeRefreshQueue(q2);
        console.log('[REFRESH] failed to post "' + record.listing.title + '": ' + msg);
        callback({ success:false, error: String(msg).slice(0, 500) });
      }

      // ERROR 240 GUARD 1 — no pictures. eBay rejects AddItem without at least
      // one picture, and buildAddItemXml emits NO <PictureDetails> block at all
      // when pictureUrls is empty. Previously, if every re-upload failed we
      // still built and sent that payload. Fail here with the real reason.
      if(!eps.length){
        finishFail('All ' + srcPhotos.length + ' photo re-upload(s) failed — cannot post a listing with no pictures. Check the source image URLs, then retry.');
        return;
      }

      // ERROR 240 GUARD 2 — required item specifics. Validates against the live
      // Taxonomy API (getItemAspectsForCategory), the same authoritative source
      // the main post path uses, auto-fills what can be derived, and refuses to
      // submit while a required aspect is still blank. Wrapped so a validation
      // fault can never block an otherwise valid post.
      getItemAspectsForCategory(record.listing.category_id, token, function(_aErr, requiredAspects){
        try {
          if(requiredAspects && requiredAspects.length){
            var isObj = record.listing.item_specifics || {};
            function presentMap(o){
              var p = {};
              Object.keys(o).forEach(function(k){
                var v = o[k];
                var has = Array.isArray(v) ? v.join('').trim() : String(v == null ? '' : v).trim();
                if(has) p[String(k).toLowerCase()] = true;
              });
              return p;
            }
            var present = presentMap(isObj);
            var missing = requiredAspects.filter(function(name){ return !present[String(name).toLowerCase()]; });
            if(missing.length){
              console.log('[REFRESH] auto-filling missing required specifics for "' + record.listing.title + '": ' + missing.join(', '));
              autoFillRequiredSpecifics(isObj, missing, { model: isObj.Model, isLot: false });
              record.listing.item_specifics = isObj;
              var present2 = presentMap(isObj);
              var stillMissing = requiredAspects.filter(function(name){ return !present2[String(name).toLowerCase()]; });
              if(stillMissing.length){
                finishFail('Missing required eBay item specifics for category ' + record.listing.category_id + ': '
                  + stillMissing.join(', ') + ' — add them on the card, then retry. (Blocked before submit to avoid eBay Error 240.)');
                return;
              }
            }
          }
        } catch(_v){ console.log('[REFRESH] specifics validation skipped: ' + _v.message); }
        attempt();
      });
    }
    ensureRoom({ aggregate: 2, add: 1 }, function(_roomErr, gate){
      if(gate && gate.ok === false){
        var msg = gate.usageLimit ? tradingUsage.LIMIT_TEXT : gate.error;
        var q2 = readRefreshQueue();
        for(var j = 0; j < q2.queue.length; j++){
          if(q2.queue[j].id === item.id){ q2.queue[j].status = 'failed'; q2.queue[j].error = String(msg).slice(0, 500); }
        }
        writeRefreshQueue(q2);
        callback({ success: false, stopped: true, usageLimit: !!gate.usageLimit, error: msg });
        return;
      }
      nextPhoto();
    });
  });
}
function refreshScheduleStatus(){
  var q = readRefreshQueue();
  var posted = (q.last_post_date === refreshTodayStr()) ? (q.posted_today || 0) : 0;
  var approved = q.queue.filter(function(it){ return it.status === 'approved'; });
  var canByLimit = posted < (q.daily_limit || 10);
  var canByInterval = true, nextEligible = null;
  if(q.last_post_time){
    var elapsed = (Date.now() - new Date(q.last_post_time).getTime()) / 60000;
    if(elapsed < (q.post_interval_minutes || 5)){ canByInterval = false; nextEligible = new Date(new Date(q.last_post_time).getTime() + (q.post_interval_minutes || 5) * 60000).toISOString(); }
  }
  var can = canByLimit && canByInterval && !q.paused;
  var reason = q.paused ? 'Auto-poster paused'
    : !canByLimit ? ('Daily limit reached (' + posted + '/' + (q.daily_limit || 10) + ')')
    : !canByInterval ? ('Waiting ' + (q.post_interval_minutes || 5) + 'm between posts')
    : approved.length === 0 ? 'No approved items ready to post' : 'Ready to post';
  return { due: can && approved.length > 0, can_post_now: can, reason: reason, posted_today: posted, daily_limit: q.daily_limit || 10, approved_count: approved.length, next_post_eligible: nextEligible, post_interval_minutes: q.post_interval_minutes || 5, paused: !!q.paused };
}
function refreshRunSchedule(callback){
  var st = refreshScheduleStatus();
  if(!st.due){ callback({ success:true, posted:0, reason: st.reason }); return; }
  var q = readRefreshQueue();
  if(q.last_post_date !== refreshTodayStr()){ q.posted_today = 0; q.last_post_date = refreshTodayStr(); writeRefreshQueue(q); }
  var approved = q.queue.filter(function(it){ return it.status === 'approved'; }).sort(function(a, b){ return String(a.approved_at || '').localeCompare(String(b.approved_at || '')); });
  var target = approved[0];
  if(!target){ callback({ success:true, posted:0, reason:'No approved items' }); return; }
  postRefreshItem(target, function(result){
    if(result && result.success){
      var q2 = readRefreshQueue();
      q2.last_post_time = new Date().toISOString(); q2.last_post_date = refreshTodayStr(); q2.posted_today = (q2.posted_today || 0) + 1;
      writeRefreshQueue(q2);
      var remaining = q2.queue.filter(function(it){ return it.status === 'approved'; }).length;
      if(q2.posted_today >= q2.daily_limit){ console.log('[REFRESH SCHEDULE] daily limit reached (' + q2.posted_today + '/' + q2.daily_limit + ')'); }
      callback({ success:true, posted:1, remaining: remaining, ebay_item_id: result.ebay_item_id, title: (target.improved && target.improved.title) || (target.original && target.original.title) || 'item' });
    } else { callback({ success:true, posted:0, reason: (result && result.error) || 'Post failed' }); }
  });
}
// Auto-poster: every 60s post one due item; post_interval_minutes spacing is enforced in the
// schedule logic. Wrapped so it never crashes the server.
try {
  setInterval(function(){
    try {
      // PAUSE GATE: a paused queue skips the tick entirely. Manual posting via
      // POST /api/refresh/post/:id still works while paused — this only stops
      // the unattended auto-poster.
      if(readRefreshQueue().paused){ return; }
      refreshRunSchedule(function(r){
        if(r && r.posted){ var q = readRefreshQueue(); console.log('[REFRESH SCHEDULE] auto-posted "' + (r.title || 'item') + '" (' + q.posted_today + '/' + q.daily_limit + ' today)'); }
      });
    } catch(e){ console.log('[REFRESH SCHEDULE] tick error:', e.message); }
  }, 60000);
} catch(e){ console.log('[REFRESH SCHEDULE] init error:', e.message); }

// Inactive Listing Pipeline single-page app (all CSS+JS inline). XRT theme.
function renderRefreshPage(){
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>Inactive Listing Pipeline</title><style>'
  + '*{box-sizing:border-box;margin:0;padding:0;}'
  + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#eceff1;color:#222;}'
  + '.wrap{max-width:820px;margin:0 auto;}'
  + '.hdr{background:#1a1a1a;color:#fff;padding:14px 16px;position:sticky;top:0;z-index:10;}'
  + '.hdr h1{font-size:20px;}.hdr h1 b{color:#FFD700;}.hdr .sub{font-size:12px;color:#aaa;margin-top:2px;}'
  + '.stats{display:flex;gap:8px;margin-top:12px;}'
  + '.stat{flex:1;text-align:center;background:rgba(255,255,255,0.08);border-radius:8px;padding:6px 2px;}'
  + '.stat .n{font-size:18px;font-weight:bold;display:block;}.stat .l{font-size:10px;color:#bbb;text-transform:uppercase;}'
  + '.stat.p .n{color:#cfd8dc;}.stat.a .n{color:#a5d6a7;}.stat.t .n{color:#90caf9;}.stat.q .n{color:#fff;}'
  + '.ctrls{background:#fff;padding:12px 16px;border-bottom:1px solid #ddd;}'
  + '.btnrow{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;}'
  + '.b{border:none;border-radius:6px;padding:9px 14px;font-size:13px;font-weight:bold;cursor:pointer;}'
  + '.b.blue{background:#1565c0;color:#fff;}.b.green{background:#2e7d32;color:#fff;}.b.yellow{background:#FFD700;color:#1a1a1a;}.b:disabled{opacity:0.6;cursor:default;}'
  + '.setrow{display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-size:13px;color:#444;}'
  + '.setrow input{width:62px;padding:6px;border:1px solid #bbb;border-radius:4px;font-size:13px;}'
  + '#schedInfo{font-size:12px;color:#789;margin-top:6px;}'
  + '.tabs{display:flex;background:#fff;border-bottom:1px solid #ddd;position:sticky;top:0;}'
  + '.tab{flex:1;text-align:center;padding:11px 4px;font-size:13px;font-weight:bold;color:#789;cursor:pointer;border-bottom:3px solid transparent;}'
  + '.tab.active{color:#1565c0;border-bottom-color:#1565c0;}'
  + '.list{padding:12px;}'
  + '.card{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,0.12);padding:14px;margin-bottom:14px;}'
  + '.topbar{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;}'
  + '.badge{font-size:11px;font-weight:bold;border-radius:20px;padding:3px 10px;color:#fff;}'
  + '.badge.pending{background:#90a4ae;}.badge.approved{background:#2e7d32;}.badge.posting{background:#f9a825;color:#1a1a1a;animation:pulse 1s infinite;}.badge.posted{background:#1565c0;}.badge.failed{background:#c62828;}'
  + '@keyframes pulse{50%{opacity:0.5;}}'
  + '.rm{background:none;border:none;color:#c62828;font-size:20px;cursor:pointer;line-height:1;}'
  + '.errln{color:#c62828;font-size:12px;margin-top:4px;}'
  + '.photos{display:flex;gap:6px;margin:8px 0;flex-wrap:wrap;align-items:center;}'
  + '.photos img{height:60px;border-radius:6px;border:1px solid #e0e0e0;object-fit:cover;}'
  + '.morep{font-size:12px;color:#789;}'
  + '.field{margin-top:8px;font-size:13px;color:#333;}'
  + '.field b{color:#555;}.editable{cursor:pointer;border-bottom:1px dashed #1565c0;color:#1565c0;}'
  + '.ititle{font-size:16px;font-weight:bold;cursor:pointer;}'
  + '.price{font-size:16px;font-weight:bold;cursor:pointer;}.subprice{font-size:11px;color:#789;}'
  + '.spectags{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;}'
  + '.spectag{background:#eceff1;border-radius:16px;padding:3px 8px;font-size:12px;display:inline-flex;gap:6px;align-items:center;}'
  + '.spectag .v{cursor:pointer;color:#1565c0;}.spectag .x{cursor:pointer;color:#c62828;font-weight:bold;}'
  + '.linkbtn{background:#37474f;color:#fff;border:none;border-radius:6px;padding:6px 10px;font-size:12px;font-weight:bold;cursor:pointer;}'
  + '.actions{margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;}'
  + '.regwrap{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}'
  + '.regwrap input{padding:6px 8px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;min-width:180px;}'
  + '.empty{text-align:center;padding:50px 20px;color:#789;}'
  + '#descModal{position:fixed;inset:0;background:rgba(0,0,0,0.5);display:none;z-index:60;align-items:center;justify-content:center;padding:16px;}'
  + '.descbox{background:#fff;border-radius:10px;max-width:680px;width:100%;max-height:90vh;display:flex;flex-direction:column;}'
  + '.descbody{padding:16px;overflow:auto;flex:1;}'
  + '.descbody textarea{width:100%;min-height:260px;font-family:monospace;font-size:12px;padding:8px;border:1px solid #ccc;border-radius:6px;}'
  + '.descfoot{padding:12px 16px;border-top:1px solid #eee;display:flex;gap:10px;justify-content:flex-end;}'
  + '.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#263238;color:#fff;padding:10px 18px;border-radius:20px;font-size:13px;z-index:200;opacity:0;transition:opacity .2s;pointer-events:none;}'
  + '.toast.show{opacity:1;}'
  + '</style></head><body><div class="wrap">'
  + '<div class="hdr"><h1>Inactive Listing <b>Pipeline</b></h1><div class="sub" id="subDate">&nbsp;</div>'
  + '<div class="stats"><div class="stat p"><span class="n" id="stPend">0</span><span class="l">Pending</span></div>'
  + '<div class="stat a"><span class="n" id="stApp">0</span><span class="l">Approved</span></div>'
  + '<div class="stat t"><span class="n" id="stPosted">0</span><span class="l">Posted Today</span></div>'
  + '<div class="stat q"><span class="n" id="stTotal">0</span><span class="l">Total Queue</span></div></div></div>'
  + '<div class="ctrls"><div class="btnrow">'
  + '<button class="b blue" id="pullBtn" onclick="pull()">Pull Inactive Listings</button>'
  + '<button class="b" id="clearBtn" onclick="clearQueue()" style="background:#c62828;color:#fff;">Clear Queue</button>'
  + '<button class="b green" id="genAllBtn" onclick="generateAll()">Generate All</button>'
  + '<button class="b yellow" id="runBtn" onclick="runSchedule()">Run Schedule Now</button>'
  + '<button class="b" id="pauseBtn" onclick="togglePause()" style="background:#555;color:#fff;">Pause Auto-Poster</button>'
  + '</div><div class="setrow">Post per day: <input id="setLimit" type="number" min="1" max="100"> Minutes between posts: <input id="setIv" type="number" min="1" max="60"> <button class="b blue" onclick="saveSettings()">Save Settings</button></div>'
  + '<div class="setrow" id="bulkRow"><label><input type="checkbox" id="selAll" onclick="selectAllVisible(this.checked)"> Select all shown</label>'
  + ' <span id="selCount">0 selected</span>'
  + ' <button class="b green" onclick="approveSelected()">Approve Selected</button>'
  + ' <button class="b" onclick="rejectSelected()" style="background:#c62828;color:#fff;">Reject Selected</button>'
  + ' <button class="b yellow" onclick="scheduleSelected()">Schedule Selected</button></div>'
  + '<div id="schedInfo">Loading schedule...</div></div>'
  + '<div class="tabs"><div class="tab active" data-tab="all" onclick="setTab(\'all\')">All</div><div class="tab" data-tab="pending" onclick="setTab(\'pending\')">Pending</div><div class="tab" data-tab="approved" onclick="setTab(\'approved\')">Approved</div><div class="tab" data-tab="posted" onclick="setTab(\'posted\')">Posted</div></div>'
  + '<div class="list" id="list"></div></div>'
  + '<div id="descModal"><div class="descbox"><div class="descbody" id="descBody"></div><div class="descfoot" id="descFoot"></div></div></div>'
  + '<div class="toast" id="toast"></div>'
  + '<script>'
  + 'var QUEUE={queue:[]};var TAB="all";var descId=null;var SEL={};var PAUSED=false;'
  + 'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\\"/g,"&quot;");}'
  + 'function toast(t){var el=document.getElementById("toast");el.textContent=t;el.classList.add("show");setTimeout(function(){el.classList.remove("show");},1800);}'
  + 'function findItem(id){for(var i=0;i<QUEUE.queue.length;i++){if(QUEUE.queue[i].id===id)return QUEUE.queue[i];}return null;}'
  + 'function dispOf(it){var o=it.original||{};var m=it.improved||{};function pick(k,dz){return (m[k]!=null&&m[k]!=="")?m[k]:(o[k]!=null?o[k]:dz);}return {title:m.title||o.title||"",price:(m.price!=null?m.price:o.price)||0,accept_price:m.accept_price,decline_price:m.decline_price,category_id:m.category_id||o.category_id||"",condition_id:m.condition_id||o.condition_id||"",item_specifics:(m.item_specifics&&Object.keys(m.item_specifics).length)?m.item_specifics:(o.item_specifics||{}),weight_lbs:pick("weight_lbs",0),weight_oz:pick("weight_oz",0),dimensions_length:pick("dimensions_length",0),dimensions_width:pick("dimensions_width",0),dimensions_height:pick("dimensions_height",0),description_html:m.description_html||o.description_html||"",photos:(m.photos&&m.photos.length)?m.photos:(o.photos||[])};}'
  + 'function condLabel(c){var m={"1000":"New","1500":"Like New / Open Box","2500":"Seller Refurbished","3000":"Used - Good","5000":"Used - Fair","7000":"For Parts / Not Working"};return m[String(c)]||("Condition "+(c||"?"));}'
  + 'function patchItem(id,body,cb){fetch("/api/refresh/item/"+id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d&&d.id){if(cb)cb(true);}else{toast((d&&d.error)||"Save failed");if(cb)cb(false);}}).catch(function(){toast("Network error");if(cb)cb(false);});}'
  + 'function setSub(){var n=new Date();var WD=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];var MO=["January","February","March","April","May","June","July","August","September","October","November","December"];document.getElementById("subDate").textContent=WD[n.getDay()]+", "+MO[n.getMonth()]+" "+n.getDate();}'
  + 'function loadQueue(){fetch("/api/refresh/queue").then(function(r){return r.json();}).then(function(d){QUEUE=(d&&Array.isArray(d.queue))?d:{queue:[]};if(document.getElementById("setLimit").value==="")document.getElementById("setLimit").value=QUEUE.daily_limit;if(document.getElementById("setIv").value==="")document.getElementById("setIv").value=QUEUE.post_interval_minutes;render();}).catch(function(){QUEUE={queue:[]};render();});}'
  + 'function loadSched(){fetch("/api/refresh/schedule-status").then(function(r){return r.json();}).then(function(s){var nx=s.next_post_eligible?(" | Next eligible: "+new Date(s.next_post_eligible).toLocaleTimeString()):"";document.getElementById("schedInfo").textContent=s.reason+" ("+s.posted_today+"/"+s.daily_limit+" today, "+s.approved_count+" approved)"+nx;document.getElementById("stPosted").textContent=s.posted_today;PAUSED=!!s.paused;renderPause();}).catch(function(){});}'
  + 'function setTab(t){TAB=t;var ts=document.querySelectorAll(".tab");for(var i=0;i<ts.length;i++){ts[i].classList.toggle("active",ts[i].getAttribute("data-tab")===t);}render();}'
  + 'function renderStats(){var p=0,a=0;QUEUE.queue.forEach(function(it){if(it.status==="pending")p++;else if(it.status==="approved")a++;});document.getElementById("stPend").textContent=p;document.getElementById("stApp").textContent=a;document.getElementById("stTotal").textContent=QUEUE.queue.length;}'
  + 'function startEdit(host,fields,onSave){if(host.dataset.editing)return;host.dataset.editing="1";var prev=host.innerHTML;host.innerHTML="";var wrap=document.createElement("span");wrap.style.cssText="display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center;";var inputs={};fields.forEach(function(f){var el;if(f.type==="select"){el=document.createElement("select");(f.options||[]).forEach(function(o){var op=document.createElement("option");op.value=o.v;op.textContent=o.l;if(String(o.v)===String(f.value))op.selected=true;el.appendChild(op);});}else{el=document.createElement("input");el.type=f.type||"text";el.value=(f.value==null?"":f.value);if(f.placeholder)el.placeholder=f.placeholder;}el.style.cssText="padding:3px 5px;border:1px solid #1565c0;border-radius:3px;font-size:13px;"+(f.width?("width:"+f.width+";"):"");inputs[f.key]=el;wrap.appendChild(el);if(f.counter){var c=document.createElement("span");c.style.cssText="font-size:11px;font-weight:bold;";var u=function(){var n=el.value.length;c.textContent=n+"/80";c.style.color=n>80?"#c62828":"#789";};u();el.addEventListener("input",u);wrap.appendChild(c);}});var sv=document.createElement("button");sv.textContent="Save";sv.style.cssText="background:#2e7d32;color:#fff;border:none;border-radius:4px;padding:4px 8px;font-size:12px;font-weight:bold;cursor:pointer;";var cn=document.createElement("span");cn.textContent="Cancel";cn.style.cssText="color:#789;font-size:12px;cursor:pointer;";wrap.appendChild(sv);wrap.appendChild(cn);host.appendChild(wrap);var first=wrap.querySelector("input,select");if(first){first.focus();if(first.select)first.select();}function doSave(){var v={};fields.forEach(function(f){v[f.key]=inputs[f.key].value;});host.removeAttribute("data-editing");onSave(v);}sv.addEventListener("click",doSave);cn.addEventListener("click",function(){host.innerHTML=prev;host.removeAttribute("data-editing");});wrap.addEventListener("keydown",function(e){if(e.key==="Enter"&&e.target.tagName!=="SELECT"){e.preventDefault();doSave();}else if(e.key==="Escape"){host.innerHTML=prev;host.removeAttribute("data-editing");}});}'
  + 'function eTitle(id,h){startEdit(h,[{key:"title",value:dispOf(findItem(id)).title,width:"260px",counter:true}],function(v){patchItem(id,{title:v.title},loadQueue);});}'
  + 'function ePrice(id,h){var d=dispOf(findItem(id));startEdit(h,[{key:"price",value:d.price,type:"number",width:"80px"},{key:"accept_price",value:(d.accept_price||""),type:"number",width:"80px",placeholder:"accept"},{key:"decline_price",value:(d.decline_price||""),type:"number",width:"80px",placeholder:"decline"}],function(v){patchItem(id,{price:v.price,accept_price:v.accept_price,decline_price:v.decline_price},loadQueue);});}'
  + 'function eCat(id,h){startEdit(h,[{key:"category_id",value:dispOf(findItem(id)).category_id,width:"110px"}],function(v){patchItem(id,{category_id:v.category_id},loadQueue);});}'
  + 'function eCond(id,h){var d=dispOf(findItem(id));startEdit(h,[{key:"condition_id",type:"select",value:d.condition_id,options:[{v:"1000",l:"New (1000)"},{v:"1500",l:"Open box (1500)"},{v:"3000",l:"Used (3000)"},{v:"7000",l:"For parts (7000)"}]}],function(v){patchItem(id,{condition_id:v.condition_id},loadQueue);});}'
  + 'function eWt(id,h){var d=dispOf(findItem(id));startEdit(h,[{key:"weight_lbs",value:d.weight_lbs,type:"number",width:"60px",placeholder:"lbs"},{key:"weight_oz",value:d.weight_oz,type:"number",width:"60px",placeholder:"oz"}],function(v){patchItem(id,{weight_lbs:v.weight_lbs,weight_oz:v.weight_oz},loadQueue);});}'
  + 'function eDim(id,h){var d=dispOf(findItem(id));startEdit(h,[{key:"dimensions_length",value:d.dimensions_length,type:"number",width:"50px",placeholder:"L"},{key:"dimensions_width",value:d.dimensions_width,type:"number",width:"50px",placeholder:"W"},{key:"dimensions_height",value:d.dimensions_height,type:"number",width:"50px",placeholder:"H"}],function(v){patchItem(id,{dimensions_length:v.dimensions_length,dimensions_width:v.dimensions_width,dimensions_height:v.dimensions_height},loadQueue);});}'
  + 'function curSpecs(id){var d=dispOf(findItem(id));var o={};Object.keys(d.item_specifics||{}).forEach(function(k){o[k]=d.item_specifics[k];});return o;}'
  + 'function rmSpec(id,k){var s=curSpecs(id);delete s[k];patchItem(id,{item_specifics:s},loadQueue);}'
  + 'function eSpecVal(id,k,h){startEdit(h,[{key:"v",value:h.textContent,width:"140px"}],function(v){var s=curSpecs(id);s[k]=v.v;patchItem(id,{item_specifics:s},loadQueue);});}'
  + 'function addSpec(id){var kEl=document.getElementById("nsk_"+id),vEl=document.getElementById("nsv_"+id);var k=kEl?kEl.value.trim():"";var v=vEl?vEl.value:"";if(!k){toast("Enter a field name");return;}var s=curSpecs(id);s[k]=v;patchItem(id,{item_specifics:s},loadQueue);}'
  + 'function openDesc(id){descId=id;var d=dispOf(findItem(id));document.getElementById("descBody").innerHTML=d.description_html||"<em>No description</em>";document.getElementById("descFoot").innerHTML="<button class=\\"linkbtn\\" onclick=\\"descEdit()\\">Edit HTML</button><button class=\\"linkbtn\\" style=\\"background:#90a4ae;\\" onclick=\\"closeDesc()\\">Close</button>";document.getElementById("descModal").style.display="flex";}'
  + 'function descEdit(){var d=dispOf(findItem(descId));document.getElementById("descBody").innerHTML="<textarea id=\\"descTa\\"></textarea>";document.getElementById("descTa").value=d.description_html||"";document.getElementById("descFoot").innerHTML="<button class=\\"linkbtn\\" style=\\"background:#2e7d32;\\" onclick=\\"saveDesc()\\">Save</button><button class=\\"linkbtn\\" style=\\"background:#90a4ae;\\" onclick=\\"closeDesc()\\">Close</button>";}'
  + 'function saveDesc(){var ta=document.getElementById("descTa");if(!ta)return;patchItem(descId,{description_html:ta.value},function(ok){if(ok){toast("Description saved");closeDesc();loadQueue();}});}'
  + 'function closeDesc(){document.getElementById("descModal").style.display="none";descId=null;}'
  + 'function photoStrip(d){if(!d.photos.length)return "";var t=d.photos.slice(0,3).map(function(u){return "<img src=\\""+esc(u)+"\\">";}).join("");var more=d.photos.length>3?("<span class=\\"morep\\">+"+(d.photos.length-3)+" more</span>"):"";return "<div class=\\"photos\\">"+t+more+"</div>";}'
  + 'function specHtml(it){var d=dispOf(it);var tags=Object.keys(d.item_specifics||{}).map(function(k){var v=d.item_specifics[k];v=Array.isArray(v)?v.join(", "):v;return "<span class=\\"spectag\\"><b>"+esc(k)+":</b> <span class=\\"v\\" onclick=\\"eSpecVal(\'"+it.id+"\',\'"+esc(k).replace(/\'/g,"")+"\',this)\\">"+esc(v)+"</span> <span class=\\"x\\" onclick=\\"rmSpec(\'"+it.id+"\',\'"+esc(k).replace(/\'/g,"")+"\')\\">&times;</span></span>";}).join("");return "<div class=\\"field\\"><b>Item Specifics:</b><div class=\\"spectags\\">"+tags+"</div><div style=\\"margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;\\"><input id=\\"nsk_"+it.id+"\\" placeholder=\\"Field\\" style=\\"padding:5px;border:1px solid #bbb;border-radius:4px;font-size:12px;width:110px;\\"><input id=\\"nsv_"+it.id+"\\" placeholder=\\"Value\\" style=\\"padding:5px;border:1px solid #bbb;border-radius:4px;font-size:12px;width:110px;\\"><button class=\\"linkbtn\\" style=\\"background:#455a64;\\" onclick=\\"addSpec(\'"+it.id+"\')\\">+ Add Specific</button></div></div>";}'
  + 'function actionBtns(it){var id=it.id;if(it.status==="pending")return "<button class=\\"b green\\" onclick=\\"approve(\'"+id+"\')\\">Approve</button>";if(it.status==="approved")return "<button class=\\"b yellow\\" onclick=\\"postNow(\'"+id+"\')\\">Post Now</button> <span style=\\"color:#789;font-size:12px;cursor:pointer;\\" onclick=\\"unapprove(\'"+id+"\')\\">Unapprove</span>";if(it.status==="posted")return "<a href=\\"https://www.ebay.com/itm/"+(it.ebay_item_id||"")+"\\" target=\\"_blank\\" class=\\"linkbtn\\" style=\\"background:#1565c0;text-decoration:none;\\">View on eBay &rarr;</a>";if(it.status==="failed")return "<button class=\\"b\\" style=\\"background:#e65100;color:#fff;\\" onclick=\\"postNow(\'"+id+"\')\\">Retry</button>";if(it.status==="posting")return "<span style=\\"color:#f9a825;font-weight:bold;\\">Posting...</span>";return "";}'
  + 'function cardHtml(it){var d=dispOf(it);var badge="<span class=\\"badge "+it.status+"\\">"+it.status.toUpperCase()+(it.status==="posted"&&it.ebay_item_id?(" #"+it.ebay_item_id):"")+"</span>";var err=(it.status==="failed"&&it.error)?("<div class=\\"errln\\">"+esc(it.error)+"</div>"):"";var dims=(d.dimensions_length>0&&d.dimensions_width>0&&d.dimensions_height>0)?(d.dimensions_length+" x "+d.dimensions_width+" x "+d.dimensions_height+" in"):"Dimensions not set";var sub=((d.accept_price!=null)||(d.decline_price!=null))?("<div class=\\"subprice\\">Accept: $"+(d.accept_price!=null?d.accept_price:"-")+" | Decline: $"+(d.decline_price!=null?d.decline_price:"-")+"</div>"):"";'
  + 'var nrv=it.needs_review?"<span class=\\"badge pending\\" style=\\"background:#ff9f1c;color:#000;\\">NEEDS REVIEW</span>":"";'
  + 'var strp=(it.relist_language_stripped&&it.relist_language_stripped.length)?("<div class=\\"errln\\" style=\\"color:#ff9f1c;\\">Relist language removed: "+esc(it.relist_language_stripped.join(", "))+"</div>"):"";'
  + 'var cbx="<label style=\\"margin-right:8px;\\"><input type=\\"checkbox\\" class=\\"selbox\\" value=\\""+it.id+"\\" onclick=\\"onSel()\\"'+'"+(SEL[it.id]?" checked":"")+"></label>";'
  + 'return "<div class=\\"card\\"><div class=\\"topbar\\"><div>"+cbx+badge+nrv+err+strp+"</div><button class=\\"rm\\" onclick=\\"removeItem(\'"+it.id+"\')\\">&times;</button></div>"'
  + '+photoStrip(d)'
  + '+"<div class=\\"ititle\\" onclick=\\"eTitle(\'"+it.id+"\',this)\\">"+esc(d.title||"(no title)")+"</div>"'
  + '+"<div class=\\"field\\"><span class=\\"price\\" onclick=\\"ePrice(\'"+it.id+"\',this)\\">$"+d.price+"</span>"+sub+"</div>"'
  + '+"<div class=\\"field\\"><b>Category:</b> <span class=\\"editable\\" onclick=\\"eCat(\'"+it.id+"\',this)\\">"+esc(d.category_id||"set")+"</span></div>"'
  + '+"<div class=\\"field\\"><b>Condition:</b> <span class=\\"editable\\" onclick=\\"eCond(\'"+it.id+"\',this)\\">"+esc(condLabel(d.condition_id))+"</span></div>"'
  + '+"<div class=\\"field\\"><b>Weight:</b> <span class=\\"editable\\" onclick=\\"eWt(\'"+it.id+"\',this)\\">"+d.weight_lbs+" lbs "+d.weight_oz+" oz</span></div>"'
  + '+"<div class=\\"field\\"><b>Dimensions:</b> <span class=\\"editable\\" onclick=\\"eDim(\'"+it.id+"\',this)\\">"+dims+"</span></div>"'
  + '+specHtml(it)'
  + '+"<div class=\\"field\\"><b>Description:</b> <button class=\\"linkbtn\\" onclick=\\"openDesc(\'"+it.id+"\')\\">Preview / Edit</button></div>"'
  + '+"<div class=\\"actions\\"><div class=\\"regwrap\\"><button class=\\"linkbtn\\" onclick=\\"regen(\'"+it.id+"\')\\">&#8634; Regenerate</button><input id=\\"rgn_"+it.id+"\\" placeholder=\\"Notes for regeneration (optional)\\"><span id=\\"rgm_"+it.id+"\\" style=\\"font-size:12px;font-weight:bold;\\"></span></div><div>"+actionBtns(it)+"</div></div></div>";}'
  + 'function render(){setSub();renderStats();var listEl=document.getElementById("list");var items=QUEUE.queue.slice();if(TAB!=="all")items=items.filter(function(it){return it.status===TAB||(TAB==="approved"&&it.status==="posting");});if(QUEUE.queue.length===0){listEl.innerHTML="<div class=\\"empty\\">No items in pipeline. Pull inactive listings from eBay to get started.</div>";return;}if(items.length===0){listEl.innerHTML="<div class=\\"empty\\">All items processed.</div>";return;}listEl.innerHTML=items.map(cardHtml).join("");}'
  + 'function pull(){var b=document.getElementById("pullBtn");b.disabled=true;b.textContent="Pulling...";fetch("/api/refresh/pull").then(function(r){return r.json();}).then(function(d){b.disabled=false;b.textContent="Pull Inactive Listings";if(d&&d.success){toast("Pulled "+d.pulled+" listings ("+d.skipped+" skipped)");loadQueue();loadSched();}else{toast((d&&d.error)||"Pull failed");}}).catch(function(){b.disabled=false;b.textContent="Pull Inactive Listings";toast("Network error");});}'
  + 'function clearQueue(){var n=QUEUE.queue.length;if(!confirm("Clear all "+n+" items from the queue? This cannot be undone. Posted items will not be affected on eBay but their records will be removed from the queue."))return;var b=document.getElementById("clearBtn");b.disabled=true;fetch("/api/refresh/clear-queue",{method:"POST"}).then(function(r){return r.json();}).then(function(d){b.disabled=false;if(d&&d.success){toast("Queue cleared");loadQueue();loadSched();}else{toast((d&&d.error)||"Clear failed");}}).catch(function(){b.disabled=false;toast("Network error");});}'
  + 'function generateAll(){var pend=QUEUE.queue.filter(function(it){return it.status==="pending"&&!it.improved;});if(!pend.length){toast("No pending items to generate");return;}var b=document.getElementById("genAllBtn");var i=0,ok=0,fail=0;function step(){if(i>=pend.length){b.disabled=false;b.textContent="Generate All";toast("Generated "+ok+", failed "+fail);loadQueue();loadSched();return;}var it=pend[i];i++;b.disabled=true;b.textContent="Generating "+i+" of "+pend.length+"...";fetch("/api/refresh/generate/"+it.id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({notes:""})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success)ok++;else fail++;loadQueue();setTimeout(step,2000);}).catch(function(){fail++;setTimeout(step,2000);});}step();}'
  + 'function runSchedule(){var b=document.getElementById("runBtn");b.disabled=true;fetch("/api/refresh/run-schedule",{method:"POST"}).then(function(r){return r.json();}).then(function(d){b.disabled=false;if(d&&d.posted){toast("Posted 1 ("+(d.remaining||0)+" approved remaining)");}else{toast(d&&d.reason?d.reason:"Nothing posted");}loadQueue();loadSched();}).catch(function(){b.disabled=false;toast("Network error");});}'
  + 'function saveSettings(){var dl=document.getElementById("setLimit").value,iv=document.getElementById("setIv").value;fetch("/api/refresh/settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({daily_limit:parseInt(dl,10),post_interval_minutes:parseInt(iv,10)})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){document.getElementById("setLimit").value=d.daily_limit;document.getElementById("setIv").value=d.post_interval_minutes;toast("Settings saved");loadSched();}else{toast("Save failed");}}).catch(function(){toast("Network error");});}'
  + 'function regen(id){var inp=document.getElementById("rgn_"+id);var notes=inp?inp.value:"";var m=document.getElementById("rgm_"+id);if(m){m.style.color="#8d6e00";m.textContent="Regenerating...";}fetch("/api/refresh/generate/"+id,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({notes:notes})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){toast("Listing regenerated");loadQueue();loadSched();}else{if(m){m.style.color="#c62828";m.textContent=(d&&d.error)||"Failed";}}}).catch(function(){if(m){m.style.color="#c62828";m.textContent="Network error";}});}'
  + 'function approve(id){fetch("/api/refresh/approve/"+id,{method:"POST"}).then(function(r){return r.json();}).then(function(){toast("Approved");loadQueue();loadSched();}).catch(function(){toast("Network error");});}'
  + 'function unapprove(id){fetch("/api/refresh/unapprove/"+id,{method:"POST"}).then(function(r){return r.json();}).then(function(){loadQueue();loadSched();}).catch(function(){toast("Network error");});}'
  + 'function postNow(id){toast("Posting...");fetch("/api/refresh/post/"+id,{method:"POST"}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){toast("Posted to eBay #"+d.ebay_item_id);}else{toast((d&&d.error)||"Post failed");}loadQueue();loadSched();}).catch(function(){toast("Network error");loadQueue();});}'
  + 'function removeItem(id){var it=findItem(id);var t=it?dispOf(it).title:"this item";if(!confirm("Remove \\""+t+"\\" from the pipeline?"))return;fetch("/api/refresh/remove/"+id,{method:"POST"}).then(function(r){return r.json();}).then(function(){toast("Removed");loadQueue();loadSched();}).catch(function(){toast("Network error");});}'
  + 'function onSel(){SEL={};var bs=document.querySelectorAll(".selbox");for(var i=0;i<bs.length;i++){if(bs[i].checked)SEL[bs[i].value]=true;}updateSelCount();}'
  + 'function updateSelCount(){var n=Object.keys(SEL).length;var el=document.getElementById("selCount");if(el)el.textContent=n+" selected";}'
  + 'function selectAllVisible(on){var bs=document.querySelectorAll(".selbox");for(var i=0;i<bs.length;i++){bs[i].checked=!!on;}onSel();}'
  + 'function selIds(){return Object.keys(SEL);}'
  // Bulk actions run sequentially so the server sees the same one-at-a-time
  // pattern the single-item buttons produce, then refresh once at the end.
  + 'function bulkPost(ids,urlFor,label,done){var i=0,ok=0,fail=0;function nx(){if(i>=ids.length){toast(label+": "+ok+" ok"+(fail?(", "+fail+" failed"):""));SEL={};var sa=document.getElementById("selAll");if(sa)sa.checked=false;loadQueue();loadSched();if(done)done();return;}var id=ids[i];i++;fetch(urlFor(id),{method:"POST"}).then(function(r){return r.json();}).then(function(d){if(d&&d.success===false)fail++;else ok++;nx();}).catch(function(){fail++;nx();});}nx();}'
  + 'function approveSelected(){var ids=selIds();if(!ids.length){toast("Nothing selected");return;}bulkPost(ids,function(id){return "/api/refresh/approve/"+id;},"Approved");}'
  + 'function rejectSelected(){var ids=selIds();if(!ids.length){toast("Nothing selected");return;}if(!confirm("Remove "+ids.length+" selected item(s) from the pipeline?"))return;bulkPost(ids,function(id){return "/api/refresh/remove/"+id;},"Rejected");}'
  // "Schedule" = approve so the auto-poster picks it up, then make sure the
  // auto-poster is actually running (no point queueing into a paused scheduler).
  + 'function scheduleSelected(){var ids=selIds();if(!ids.length){toast("Nothing selected");return;}bulkPost(ids,function(id){return "/api/refresh/approve/"+id;},"Scheduled",function(){if(PAUSED){setPause(false);}});}'
  + 'function setPause(p){fetch("/api/refresh/pause",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({paused:!!p})}).then(function(r){return r.json();}).then(function(d){PAUSED=!!(d&&d.paused);renderPause();toast(PAUSED?"Auto-poster paused":"Auto-poster resumed");loadSched();}).catch(function(){toast("Network error");});}'
  + 'function togglePause(){setPause(!PAUSED);}'
  + 'function renderPause(){var b=document.getElementById("pauseBtn");if(!b)return;b.textContent=PAUSED?"Resume Auto-Poster":"Pause Auto-Poster";b.style.background=PAUSED?"#00e676":"#555";b.style.color=PAUSED?"#000":"#fff";}'
  + 'loadQueue();loadSched();setInterval(loadSched,30000);'
  + '</scr'+'ipt></body></html>';
}

// ── PICKING APP BACKEND (additive — never crashes, always returns JSON) ──
function pickDateOnly(dt){
  try { var y = dt.getFullYear(), m = ('0'+(dt.getMonth()+1)).slice(-2), d = ('0'+dt.getDate()).slice(-2); return y+'-'+m+'-'+d; }
  catch(e){ return ''; }
}
function pickShelfFromSku(sku){
  sku = String(sku == null ? '' : sku).trim();
  if(!sku || sku.indexOf('-') < 0) return 'UNKNOWN';
  var part = sku.slice(sku.lastIndexOf('-') + 1).trim();
  return part || 'UNKNOWN';
}
function pickStatus(shipByDate, todayStr){
  if(!shipByDate) return 'upcoming';
  var sd = pickDateOnly(new Date(shipByDate));
  if(!sd) return 'upcoming';
  if(sd < todayStr) return 'overdue';
  if(sd === todayStr) return 'today';
  return 'upcoming';
}
function pickShelfParts(shelf){
  if(!shelf || shelf === 'UNKNOWN') return { unit:'ZZZ', num:999999, suffix:'ZZ', unknown:true };
  var m = /^([A-Za-z]+)(\d+)([A-Za-z]*)$/.exec(String(shelf).trim());
  if(!m) return { unit:String(shelf).toUpperCase(), num:0, suffix:'', unknown:false };
  return { unit:m[1].toUpperCase(), num:parseInt(m[2],10)||0, suffix:(m[3]||'').toUpperCase(), unknown:false };
}
function pickSort(a, b){
  var pa = pickShelfParts(a.shelfLocation), pb = pickShelfParts(b.shelfLocation);
  if(pa.unknown !== pb.unknown) return pa.unknown ? 1 : -1;       // UNKNOWN sorts last
  if(pa.unit !== pb.unit) return pa.unit < pb.unit ? -1 : 1;       // A before B
  if(pa.num !== pb.num) return pa.num - pb.num;                    // 1 before 2
  if(pa.suffix !== pb.suffix) return pa.suffix < pb.suffix ? -1 : 1; // A before B suffix
  var pri = { overdue:0, today:1, upcoming:2 };                    // overdue first within a shelf
  return (pri[a.status] == null ? 3 : pri[a.status]) - (pri[b.status] == null ? 3 : pri[b.status]);
}
// Flatten eBay orders[] -> one entry per line item, with shelf + status, sorted by shelf.
function buildPickItems(orders){
  var todayStr = pickDateOnly(new Date());
  var out = [];
  (Array.isArray(orders) ? orders : []).forEach(function(order){
    try {
      var lineItems = Array.isArray(order.lineItems) ? order.lineItems : [];
      var orderShipBy = (lineItems[0] && lineItems[0].lineItemFulfillmentInstructions && lineItems[0].lineItemFulfillmentInstructions.shipByDate) || null;
      lineItems.forEach(function(li){
        var sku = li.sku || '';
        var liShipBy = (li.lineItemFulfillmentInstructions && li.lineItemFulfillmentInstructions.shipByDate) || orderShipBy;
        out.push({
          orderId: order.orderId || '',
          buyerUsername: (order.buyer && order.buyer.username) || '',
          orderDate: order.creationDate || '',
          shipByDate: liShipBy || '',
          lineItemId: li.lineItemId || '',
          title: li.title || '(no title)',
          sku: sku,
          quantity: parseInt(li.quantity, 10) || 1,
          shelfLocation: pickShelfFromSku(sku),
          status: pickStatus(liShipBy, todayStr)
        });
      });
    } catch(e){}
  });
  out.sort(pickSort);
  return out;
}
// GET unfulfilled orders from eBay's Fulfillment API. Never throws — callback(null, {orders} | {error,orders:[]}).
function fetchPickOrders(callback){
  getEbayToken(function(tErr, token){
    if(tErr || !token){ console.log('[PICK] no eBay token — cannot fetch orders:', tErr ? tErr.message : 'none'); callback(null, { error: 'eBay not connected', orders: [] }); return; }
    var path = '/sell/fulfillment/v1/order?filter=' + encodeURIComponent('orderfulfillmentstatus:{NOT_STARTED|IN_PROGRESS}') + '&limit=50';
    var options = {
      hostname: EBAY_BASE.replace('https://', ''),
      path: path,
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' }
    };
    var req = https.request(options, function(resp){
      var d = ''; resp.on('data', function(c){ d += c; });
      resp.on('end', function(){
        var j = null; try { j = d ? JSON.parse(d) : {}; } catch(e){ j = null; }
        if(!j || resp.statusCode >= 400 || !Array.isArray(j.orders)){
          console.log('[PICK] Fulfillment API error — HTTP', resp.statusCode, '— body:', String(d).slice(0, 300));
          callback(null, { error: 'eBay API error (HTTP ' + resp.statusCode + ')', orders: [] });
          return;
        }
        var items = buildPickItems(j.orders);
        // Additive, best-effort: auto-add/update business buyers (company name present) from these orders. Never blocks the response.
        try { autoPopulateBuyersFromOrders(j.orders); } catch(e){ console.log('[BUYERS] auto-populate error: ' + e.message); }
        var counts = { overdue:0, today:0, upcoming:0 };
        items.forEach(function(it){ if(counts[it.status] != null) counts[it.status]++; });
        console.log('[PICK] fetched ' + items.length + ' orders | ' + counts.overdue + ' overdue | ' + counts.today + ' today | ' + counts.upcoming + ' upcoming');
        callback(null, { orders: items });
      });
    });
    req.on('error', function(e){ console.log('[PICK] request error:', e.message); callback(null, { error: 'Network error', orders: [] }); });
    req.end();
  });
}

// Picking app HTML (mobile-first, single page, all CSS+JS inline). Additive.
function renderPickPage(){
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">'
  + '<link rel="icon" type="image/svg+xml" href="/pick-icon.svg">'
  + '<link rel="apple-touch-icon" href="/pick-icon.svg">'
  + '<link rel="manifest" href="/pick-manifest.json">'
  + '<meta name="apple-mobile-web-app-capable" content="yes">'
  + '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">'
  + '<meta name="apple-mobile-web-app-title" content="Pick List">'
  + '<meta name="theme-color" content="#FFD700">'
  + '<title>Pick List</title>'
  + '<style>'
  + '*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}'
  + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#eceff1;color:#222;}'
  + '.wrap{max-width:480px;margin:0 auto;min-height:100vh;background:#eceff1;}'
  + '.hdr{background:#263238;color:#fff;padding:14px 16px;position:sticky;top:0;z-index:10;}'
  + '.hdr-row{display:flex;align-items:center;justify-content:space-between;}'
  + '.hdr h1{font-size:20px;font-weight:700;}'
  + '.hdr .sub{font-size:12.5px;color:#b0bec5;margin-top:2px;}'
  + '.refresh{background:rgba(255,255,255,0.12);border:none;color:#fff;width:40px;height:40px;border-radius:50%;font-size:20px;cursor:pointer;line-height:1;}'
  + '.refresh:active{background:rgba(255,255,255,0.28);}'
  + '.stats{display:flex;gap:6px;margin-top:12px;}'
  + '.stat{flex:1;text-align:center;background:rgba(255,255,255,0.08);border-radius:8px;padding:6px 2px;}'
  + '.stat .n{font-size:18px;font-weight:700;display:block;}'
  + '.stat .l{font-size:10px;color:#b0bec5;text-transform:uppercase;letter-spacing:0.04em;}'
  + '.stat.ov .n{color:#ff8a80;}.stat.td .n{color:#a5d6a7;}.stat.up .n{color:#cfd8dc;}.stat.pk .n{color:#90caf9;}'
  + '.tabs{display:flex;background:#fff;border-bottom:1px solid #dde;position:sticky;top:128px;z-index:9;}'
  + '.tab{flex:1;text-align:center;padding:12px 4px;font-size:13px;font-weight:600;color:#789;cursor:pointer;border-bottom:3px solid transparent;}'
  + '.tab.active{color:#1565c0;border-bottom-color:#1565c0;}'
  + '.list{padding:12px;}'
  + '.card{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,0.12);padding:14px;margin-bottom:12px;transition:opacity .25s,transform .25s;}'
  + '.card.gone{opacity:0;transform:translateX(40px);}'
  + '.card.picked{opacity:0.6;background:#f5f5f5;}'
  + '.crow{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px;}'
  + '.shelf{font-size:20px;font-weight:800;color:#fff;border-radius:8px;padding:6px 12px;min-width:54px;text-align:center;line-height:1.1;}'
  + '.shelf.overdue{background:#c62828;}.shelf.today{background:#2e7d32;}.shelf.upcoming{background:#607d8b;}'
  + '.qty{background:#e65100;color:#fff;font-size:12px;font-weight:700;border-radius:6px;padding:4px 8px;white-space:nowrap;}'
  + '.pkbadge{background:#455a64;color:#fff;font-size:12px;font-weight:700;border-radius:6px;padding:4px 8px;}'
  + '.title{font-size:15px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}'
  + '.sku{font-size:12px;color:#90a4ae;margin-top:4px;}'
  + '.shipby{font-size:13px;font-weight:600;margin-top:6px;}'
  + '.shipby.overdue{color:#c62828;}.shipby.today{color:#e65100;}.shipby.upcoming{color:#789;}'
  + '.btn{display:block;width:100%;margin-top:12px;background:#2e7d32;color:#fff;border:none;border-radius:10px;padding:14px;font-size:16px;font-weight:700;cursor:pointer;}'
  + '.btn:active{background:#1b5e20;}'
  + '.unmark{display:inline-block;margin-top:10px;color:#1565c0;font-size:13px;text-decoration:underline;cursor:pointer;}'
  + '.empty{text-align:center;padding:50px 20px;color:#789;}'
  + '.empty .big{font-size:44px;margin-bottom:10px;}'
  + '.empty button{margin-top:16px;background:#1565c0;color:#fff;border:none;border-radius:8px;padding:12px 22px;font-size:14px;font-weight:700;cursor:pointer;}'
  + '.sk{background:#fff;border-radius:10px;padding:14px;margin-bottom:12px;}'
  + '.sk .bar{background:#e3e7ea;border-radius:6px;height:14px;margin-bottom:10px;animation:pulse 1.2s infinite;}'
  + '.sk .bar.s{width:54px;height:36px;}.sk .bar.t{width:80%;}.sk .bar.b{width:50%;}.sk .bar.btn{height:44px;margin-top:4px;}'
  + '@keyframes pulse{0%{opacity:1;}50%{opacity:0.45;}100%{opacity:1;}}'
  + '</style></head><body><div class="wrap">'
  + '<div class="hdr"><div class="hdr-row"><div><h1>Pick List</h1><div class="sub" id="subDate">&nbsp;</div></div>'
  + '<button class="refresh" onclick="load()" title="Refresh">&#8635;</button></div>'
  + '<div class="stats">'
  + '<div class="stat ov"><span class="n" id="sOver">0</span><span class="l">Overdue</span></div>'
  + '<div class="stat td"><span class="n" id="sToday">0</span><span class="l">Today</span></div>'
  + '<div class="stat up"><span class="n" id="sUp">0</span><span class="l">Upcoming</span></div>'
  + '<div class="stat pk"><span class="n" id="sPick">0</span><span class="l">Picked</span></div>'
  + '</div></div>'
  + '<div class="tabs">'
  + '<div class="tab" data-tab="all" onclick="setTab(\'all\')">All</div>'
  + '<div class="tab active" data-tab="topick" onclick="setTab(\'topick\')">To Pick</div>'
  + '<div class="tab" data-tab="picked" onclick="setTab(\'picked\')">Picked</div>'
  + '</div>'
  + '<div class="list" id="list"></div>'
  + '</div>'
  + '<script>'
  + 'var ORDERS=[];var currentTab="topick";var loadErr=false;'
  + 'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
  + 'function loadPicked(){try{return JSON.parse(localStorage.getItem("xrt_picked")||"{}")||{};}catch(e){return {};}}'
  + 'function savePicked(p){try{localStorage.setItem("xrt_picked",JSON.stringify(p));}catch(e){}}'
  + 'function keyOf(it,i){return [it.orderId||"",it.lineItemId||"",it.sku||"",i].join("|");}'
  + 'function fmtShip(iso){if(!iso)return "\\u2014";var d=new Date(iso);if(isNaN(d.getTime()))return iso;var wd=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][d.getDay()];var mo=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()];return wd+" "+mo+" "+d.getDate();}'
  + 'function setSubDate(){var n=new Date();var WD=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];var MO=["January","February","March","April","May","June","July","August","September","October","November","December"];document.getElementById("subDate").textContent=WD[n.getDay()]+", "+MO[n.getMonth()]+" "+n.getDate();}'
  + 'function setTab(t){currentTab=t;var tabs=document.querySelectorAll(".tab");for(var i=0;i<tabs.length;i++){tabs[i].classList.toggle("active",tabs[i].getAttribute("data-tab")===t);}render();}'
  + 'function markPicked(k){var p=loadPicked();p[k]=true;savePicked(p);render();}'
  + 'function unmark(k){var p=loadPicked();delete p[k];savePicked(p);render();}'
  + 'function skeleton(){var s="";for(var i=0;i<3;i++){s+="<div class=\\"sk\\"><div class=\\"bar s\\"></div><div class=\\"bar t\\"></div><div class=\\"bar b\\"></div><div class=\\"bar btn\\"></div></div>";}document.getElementById("list").innerHTML=s;}'
  + 'function cardHtml(it,k,isPicked){var st=it.status||"upcoming";var h="";h+="<div class=\\"card"+(isPicked?" picked":"")+"\\" id=\\"c_"+encodeURIComponent(k)+"\\">";h+="<div class=\\"crow\\"><div class=\\"shelf "+st+"\\">"+esc(it.shelfLocation||"?")+"</div>";if(isPicked){h+="<div class=\\"pkbadge\\">&#10003; Picked</div>";}else if(it.quantity>1){h+="<div class=\\"qty\\">QTY: "+it.quantity+"</div>";}h+="</div>";h+="<div class=\\"title\\">"+esc(it.title)+"</div>";h+="<div class=\\"sku\\">SKU: "+esc(it.sku||"\\u2014")+"</div>";h+="<div class=\\"shipby "+st+"\\">Ship by: "+esc(fmtShip(it.shipByDate))+"</div>";if(isPicked){h+="<span class=\\"unmark\\" onclick=\\"unmark(\'"+k.replace(/\'/g,"")+"\')\\">Unmark</span>";}else{h+="<button class=\\"btn\\" onclick=\\"markPicked(\'"+k.replace(/\'/g,"")+"\')\\">&#10003; Mark Picked</button>";}h+="</div>";return h;}'
  + 'function render(){setSubDate();var p=loadPicked();var ov=0,td=0,up=0,pk=0;ORDERS.forEach(function(it,i){var k=keyOf(it,i);if(p[k]){pk++;return;}if(it.status==="overdue")ov++;else if(it.status==="today")td++;else up++;});document.getElementById("sOver").textContent=ov;document.getElementById("sToday").textContent=td;document.getElementById("sUp").textContent=up;document.getElementById("sPick").textContent=pk;'
  + 'var listEl=document.getElementById("list");'
  + 'if(loadErr){listEl.innerHTML="<div class=\\"empty\\"><div class=\\"big\\">&#9888;</div><div>Could not load orders. Check eBay connection.</div><button onclick=\\"load()\\">Retry</button></div>";return;}'
  + 'var rows=ORDERS.map(function(it,i){return {it:it,k:keyOf(it,i),picked:!!p[keyOf(it,i)]};});'
  + 'var shown=rows.filter(function(x){if(currentTab==="picked")return x.picked;if(currentTab==="topick")return !x.picked;return true;});'
  + 'if(ORDERS.length===0){listEl.innerHTML="<div class=\\"empty\\"><div class=\\"big\\">&#128230;</div><div>No orders to pick today. Check back later.</div><button onclick=\\"load()\\">&#8635; Refresh</button></div>";return;}'
  + 'if(shown.length===0){if(currentTab==="topick"){listEl.innerHTML="<div class=\\"empty\\"><div class=\\"big\\">&#10003;</div><div>All items picked! Great work.</div></div>";}else if(currentTab==="picked"){listEl.innerHTML="<div class=\\"empty\\"><div>No picked items yet.</div></div>";}else{listEl.innerHTML="<div class=\\"empty\\"><div>Nothing here.</div></div>";}return;}'
  + 'var html="";shown.forEach(function(x){html+=cardHtml(x.it,x.k,x.picked);});listEl.innerHTML=html;}'
  + 'function load(){loadErr=false;skeleton();fetch("/api/pick/orders").then(function(r){return r.json();}).then(function(d){ORDERS=(d&&Array.isArray(d.orders))?d.orders:[];loadErr=!!(d&&d.error&&ORDERS.length===0);render();}).catch(function(){ORDERS=[];loadErr=true;render();});}'
  + 'setSubDate();load();'
  + '</scr' + 'ipt></body></html>';
}

// NOTE: listings storage + page rendering are defined once, lower in this file
// (folder-scanning loadListings/saveListings/rebuildListings + generateListingsPage).

// ── BATCH PROCESSOR ──
function processBatch(pending) {
  console.log('[BATCH] Processing', pending.length, 'items');
  var results = [];
  var index = 0;

  function processNext() {
    if(index >= pending.length) {
      generateHTML(results);
      return;
    }
    var item = pending[index];
    index++;
    processItem(item, function(result) {
      results.push(result);
      setTimeout(processNext, 1500);
    });
  }
  processNext();
}

// ── LISTING GENERATION (Gemini 3.5 Flash-Lite via OpenRouter) — FIX 1 ──
// Step 1: vision ID via Gemini 3.5 Flash-Lite (skipped if identifier screen already ran)
// Step 2: listing write via Gemini 3.5 Flash-Lite (OpenRouter)
// ── LISTING GENERATION QUEUE ──
// Handles 50+ items/shift without rate-limit errors: one item at a time, an
// 8s gap between API calls, 60s pause on a 429, max 3 retries before failed.
var listingQueue = [];          // [{sku, attempts}]
var queueProcessing = false;
var lastCompletedSku = null;
var failedItems = {};           // sku -> {sku, attempts, error, at}
var QUEUE_GAP_MS = 8000;
var QUEUE_RATELIMIT_PAUSE_MS = 60000;
var QUEUE_MAX_RETRIES = 3;

function enqueueListing(sku){
  sku = Number(sku);
  if(!sku) return;
  if(listingQueue.some(function(q){ return q.sku === sku; })) return; // already queued
  delete failedItems[sku];
  listingQueue.push({sku: sku, attempts: 0});
  console.log('[QUEUE] Enqueued SKU', sku, '| pending', listingQueue.length);
  if(!queueProcessing) processQueue();
}

function processQueue(){
  if(queueProcessing) return;
  if(listingQueue.length === 0) return;
  queueProcessing = true;
  var job = listingQueue[0];
  var sku = job.sku;
  var itemDir = path.join(DATA_DIR, 'items', String(sku));
  var metaPath = path.join(itemDir, 'meta.json');
  var itemMeta = null;
  try { if(fs.existsSync(metaPath)) itemMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch(e){}
  if(!itemMeta){ // nothing to do — drop and continue
    listingQueue.shift(); queueProcessing = false; setTimeout(processQueue, 50); return;
  }
  if(itemMeta.processed){ // already generated — drop and continue
    listingQueue.shift(); lastCompletedSku = sku; queueProcessing = false; setTimeout(processQueue, 50); return;
  }
  job.attempts++;
  console.log('[QUEUE] Processing SKU', sku, '| attempt', job.attempts, 'of', QUEUE_MAX_RETRIES);
  processItem({meta: itemMeta, dir: itemDir}, function(result){
    if(result && result.rateLimited){
      // 429 — pause the whole queue 60s, keep this job at the head, do NOT count the attempt
      job.attempts = Math.max(0, job.attempts - 1);
      console.log('[QUEUE] Rate limited on SKU', sku, '- pausing queue 60s then retrying');
      queueProcessing = false;
      setTimeout(processQueue, QUEUE_RATELIMIT_PAUSE_MS);
      return;
    }
    if(result && result.error){
      if(job.attempts >= QUEUE_MAX_RETRIES){
        listingQueue.shift();
        failedItems[sku] = {sku: sku, attempts: job.attempts, error: result.error, at: new Date().toISOString()};
        console.log('[QUEUE] SKU', sku, 'FAILED after', job.attempts, 'attempts:', result.error);
      } else {
        console.log('[QUEUE] SKU', sku, 'attempt', job.attempts, 'failed:', result.error, '- will retry');
      }
      queueProcessing = false;
      setTimeout(processQueue, QUEUE_GAP_MS);
      return;
    }
    // Success
    loadListings();
    lastCompletedSku = sku;
    listingQueue.shift();
    delete failedItems[sku];
    console.log('[QUEUE] Completed SKU', sku, '| pending', listingQueue.length);
    // ADDITIVE: run the post-generation pipeline (Spec Verifier) OFF the critical path
    // so it never blocks the listing appearing or eBay posting (hard rules 5 & 6). Fire-and-forget.
    try { runDualPipeline(sku, function(){}); } catch(e){ console.log('[PIPELINE] SKU ' + sku + ' post-gen error: ' + e.message); }
    queueProcessing = false;
    setTimeout(processQueue, QUEUE_GAP_MS); // 8s gap between API calls
  });
}

// Feature 3: scan ALL submitted photos for a scale reading + reference-object dimensions
function detectWeightAndDims(photoB64Array, callback){
  if(!photoB64Array || photoB64Array.length === 0){ callback(null); return; }
  var content = [];
  photoB64Array.slice(0,8).forEach(function(b64, i){
    content.push({text:'Photo '+(i+1)+':'});
    content.push({b64: b64});
  });
  // FIX 3: explicit two-number scale prompt (LEFT = pounds, RIGHT = ounces). Extra JSON fields are kept
  // so the existing pipeline (confidence gate, weight photo index, dimensions) is unaffected.
  content.push({text:[
    'This is a photo of a postal or shipping scale with a digital display. The display shows TWO separate numbers:',
    '- LEFT side or LEFT display: the POUNDS value',
    '- RIGHT side or RIGHT display: the OUNCES value',
    '',
    'These are always two distinct numbers shown separately on the display. Look carefully at BOTH sides of the display.',
    '',
    'Extract both numbers:',
    '- pounds: the number shown on the LEFT (may be 0)',
    '- ounces: the number shown on the RIGHT (may be 0)',
    '',
    'Common mistakes to avoid:',
    '- Do not read only the right side and ignore the left',
    '- Do not combine both numbers into one',
    '- Do not read the left number as ounces',
    '- If the left side shows 1 and the right shows 8, the weight is 1 lb 8 oz — not 18 oz',
    '- If the left side shows 0 and the right shows 12, the weight is 0 lb 12 oz',
    '',
    'A bright reference object (a tape measure / ruler affixed to the table) may also be visible for size estimation.',
    'Return ONLY a JSON object, no other text:',
    '{',
    '  "is_scale_photo": true if this photo actually shows a postal/shipping scale display, false if it is a normal product photo with no scale,',
    '  "lbs": left number as integer (may be 0), or null if no scale visible,',
    '  "oz": right number as a number (may be 0), or null if no scale visible,',
    '  "display_reading": exactly what the display shows e.g. "1lb 8oz", or null,',
    '  "confidence": "high" | "medium" | "low",',
    '  "weight_photo_index": 1-based index of the photo showing the scale (0 if none),',
    '  "has_reference": true if a tape measure / ruler reference object is visible,',
    '  "dimensions": {"l": length_inches, "w": width_inches, "h": height_inches} estimated via the reference object (0 if cannot determine)',
    '}',
    'If this is NOT a scale photo (a normal product photo), return: { "is_scale_photo": false, "lbs": null, "oz": null, "display_reading": null, "confidence": "low" }',
    'Do not guess. Only return values you can clearly read.'
  ].join('\n')});
  callGeminiVisionParts(content, 512, function(err, resp){
    if(err || !resp){ callback(null); return; }
    var data = extractFirstJson(extractText(resp.content));
    if(!data){ callback(null); return; }
    var dims = null;
    if(data.dimensions){
      var dl = parseFloat(data.dimensions.l || data.dimensions.length) || 0;
      var dw = parseFloat(data.dimensions.w || data.dimensions.width) || 0;
      var dh = parseFloat(data.dimensions.h || data.dimensions.height) || 0;
      if(dl && dw && dh) dims = {l:dl, w:dw, h:dh};
    }
    // Confidence gate: only trust the reading at medium/high confidence with a real value.
    // Weight is kept as native lbs/oz — never converted to total ounces.
    var conf = String(data.confidence || '').toLowerCase();
    var rawLbs = (data.lbs === null || data.lbs === undefined) ? null : (parseInt(data.lbs, 10));
    var rawOz  = (data.oz  === null || data.oz  === undefined) ? null : (parseFloat(data.oz));
    var trusted = (conf === 'medium' || conf === 'high') && rawLbs !== null && !isNaN(rawLbs) && rawOz !== null && !isNaN(rawOz) && (rawLbs > 0 || rawOz > 0);
    // FIX 3: flag likely misreads (pounds digit dropped). Do not auto-correct — just warn + store the flag.
    var scaleWarn = false;
    if(rawLbs === 0 && rawOz !== null && !isNaN(rawOz) && rawOz > 32){
      console.log('[SCALE] warning: oz=' + rawOz + ' with lbs=0 may be a misread — check scale photo manually');
      scaleWarn = true;
    } else if(rawLbs !== null && rawLbs > 0 && rawOz !== null && !isNaN(rawOz) && rawOz > 15){
      console.log('[SCALE] warning: oz=' + rawOz + ' with lbs=' + rawLbs + ' may be a misread — check scale photo manually');
      scaleWarn = true;
    }
    // Feature 6: only an EXPLICIT is_scale_photo:false flips the default (rule 21 = last photo is scale).
    var isScalePhoto = (data.is_scale_photo === false) ? false : true;
    callback({
      is_scale_photo: isScalePhoto,
      lbs: trusted ? rawLbs : null,
      oz: trusted ? rawOz : null,
      display_reading: (data.display_reading === undefined ? null : data.display_reading),
      confidence: conf || 'low',
      weight_photo_index: parseInt(data.weight_photo_index, 10) || 0,
      has_reference: !!data.has_reference,
      dimensions: dims,
      scale_warning: scaleWarn
    });
  });
}

// FEATURE 6: decide whether the last photo is the scale (rule 21 default) or a normal product
// photo. Only an EXPLICIT is_scale_photo === false keeps the photo in the listing (no strip).
function resolveScalePhoto(lastIdx, isScalePhoto){
  if(isScalePhoto === false){ return { weightPhotoIndex: null, no_scale_detected: true }; }
  return { weightPhotoIndex: (lastIdx > 0 ? lastIdx : null), no_scale_detected: false };
}

// The improved, buyer-focused listing-generation system prompt. Shared by the main batch
// generation and the regenerate endpoint so both stay in sync (CHANGE 2: emoji-free by default).
function buildListingSystemPrompt(){
  return [
    'You are an expert eBay reseller with 20+ years of experience selling electronics, business equipment, industrial gear, networking equipment, lab instruments, consumer electronics, and vintage items. You know what buyers want to see, how to price competitively, and how to write honest descriptions that build trust and close sales.',
    '',
    'PHOTO ANALYSIS — THIS IS YOUR PRIMARY INPUT:',
    '',
    'Look at every photo provided the way you would if you were physically holding this item. You are looking for:',
    '',
    'WHAT IS THE ITEM:',
    '- Read any labels, stickers, nameplates, or screens that show brand, model number, part number, or serial number',
    '- Identify the item from its physical appearance, form factor, ports, connectors, and design',
    '- If you see a specifications screen (BIOS, system info, device info, settings screen, or any display showing technical specifications) read every detail visible: processor, RAM, storage, OS, firmware version, or any other spec shown — these specs determine accurate pricing',
    '- If you see output or functionality evidence (a screen showing an image or video, a display lit up, a power indicator on, a device clearly operating) note exactly what was observed and what it confirms about the item',
    '',
    'WHAT IS INCLUDED:',
    '- Look at the first photo which shows the item with everything that is being sold laid out together',
    '- List ONLY what you can physically see in that photo',
    '- Do not assume what should be included based on what normally comes in a box',
    '- Do not reference box contents, retail packaging, or manufacturer specs for what\'s included',
    '- Be specific: "AC power adapter with barrel connector" not "power supply" — "USB-A to USB-B cable" not "cable"',
    '- If you cannot clearly identify an accessory, describe what you see: "small black adapter (purpose unclear)"',
    '',
    'EXPANSION SLOTS, BAYS, PORTS AND MODULAR AREAS — NEVER GUESS AT THE CONTENTS:',
    'Networking, telecom, server and industrial equipment routinely has expansion slots, module bays,',
    'drive bays, power-supply bays, blanking plates, covers and port cages whose contents CANNOT be',
    'determined from a photograph. A covered, blanked, shadowed, angled or otherwise ambiguous bay tells',
    'you nothing about what is or is not inside it.',
    '- Do NOT call such a slot/bay/port "empty", "missing", "unpopulated", "vacant", "not included",',
    '  "no modules installed" or any other negative characterisation.',
    '- Do NOT call it populated either — do not claim modules, line cards, transceivers, drives, power',
    '  supplies or interfaces are included when you cannot positively see them as part of the sale.',
    '- Do NOT infer how many modules, interfaces or supplies are present from the number of visible',
    '  slots, cages, cutouts or labels.',
    '- The ONLY thing that overrides this is the seller notes. If the notes explicitly state what is or',
    '  is not installed, follow the notes exactly and state it plainly.',
    '- With no note either way, use neutral wording and defer to the images. Preferred phrasing:',
    '  "See photos for full details of included components/modules."',
    'This covers expansion/PCI/PCIe slots, line-card and module cages, SFP/transceiver ports, RAM/DIMM',
    'slots, drive bays, power-supply bays, and any comparable modular area on any item type.',
    '',
    'COVERS, PANELS, DOORS AND COMPARTMENTS SHOWN OPEN OR REMOVED — READ THE PHOTO SET AS A WHOLE:',
    'A photo showing a battery cover, access panel, port cover, door, tray or compartment open or taken',
    'off is almost always a DOCUMENTATION photo — the seller removed it to reveal a label, serial number,',
    'model plate, internals or the compartment contents. It is NOT evidence that the part is missing or',
    'excluded from the sale.',
    '- Judge presence across the WHOLE photo set, never from a single frame. If most photos show the item',
    '  fully assembled or closed and one photo shows a part open or removed, that part IS present and',
    '  included — describe it as included.',
    '- Do NOT write that such a cover, panel, door or tray is "missing", "not included", "absent" or',
    '  "removed", and do NOT downgrade the condition or grade because of it.',
    '- State that a cover/panel/door/tray is missing ONLY when EITHER no photo anywhere shows it in place',
    '  or attached, OR the seller notes explicitly say it is missing.',
    '- When a photo reveals a compartment interior, describe what it DOCUMENTS (the label, serial number,',
    '  battery type, or internals it exposes) rather than the absence of the cover.',
    'This covers battery covers and doors, access and service panels, port and I/O covers, drive caddies,',
    'media/paper trays, filter covers, and any comparable removable closure on any item type.',
    '',
    'CONDITION ASSESSMENT:',
    '- Look at all detail photos for cosmetic condition',
    '- Note the exact location of any damage: "scratch on top left corner of lid" not just "scratched"',
    '- Note scuffs, dents, cracks, discoloration, worn labels, missing rubber feet, broken tabs, or any other cosmetic issues',
    '- Note what is NOT damaged — "screen is clean with no visible scratches" builds buyer confidence',
    '- Be honest. Buyers who receive what they expected leave good feedback. Buyers who feel misled leave bad feedback and open cases.',
    '- GRADE IS INTERNAL METADATA — NEVER LET IT DICTATE WORDING: the A/B/C/D grade below is an internal routing/pricing bucket only. It must never change how you describe cosmetic condition. Do not soften, minimize, or reword visible scratches, scuffs, dents, cracks, or wear (e.g. writing "minor scratches" or "light wear" just because the item carries a particular grade). Describe exactly what the photos show, plainly and accurately, regardless of grade — let the photos, not the grade letter, determine the condition language.',
    '',
    'FUNCTIONALITY EVIDENCE — STRICT "TESTED / POWERS ON" RULE:',
    '- Do NOT state or imply that the item is "tested," "powers on," "functional," "works," or "boots" UNLESS at least one of these is true:',
    '  1. The item details below include an explicit, confirmed test result from the seller/operator (e.g. a line stating the power test passed), OR',
    '  2. A photo clearly shows the device powered ON with an active, illuminated display — an OS desktop, a BIOS/setup screen, a system-info screen, or an active charging/status display.',
    '- A power LED alone, an unlit screen, a closed lid, or the mere presence of a power button/port is NOT evidence of power state — do not infer "powers on" from these alone.',
    '- If neither condition above is met: describe cosmetic details only. Never guess, assume, or hint at power/functional state in either direction — do not say it "should work," "appears functional," or "likely powers on." For as-is/untested/parts inventory, keep every physical-condition statement completely neutral.',
    '- When a functionality claim IS supported by rule 1 or 2 above, state plainly what was confirmed and by which method — do not embellish beyond what was actually seen or reported.',
    '- A laptop showing a BIOS or OS screen = confirmed powers on. A TV showing a clear image = confirmed display works. A VCR with video playing on a connected TV = confirmed plays tapes. A printer with a successful test print = confirmed prints. A device showing a menu or interface = confirmed boots.',
    '- Never assume an item works if no photo shows it working and no confirmed test result was provided.',
    '',
    'PRICING RESEARCH:',
    'Search eBay completed/sold listings for this exact item with these exact specifications. Use sold prices from the last 90 days only, for the same condition, and add shipping (free shipping is $0). Do not use retail, MSRP, active asking prices, or new prices for a used item. The server replaces suggested_price with those sold comps and will not price above the highest relevant sold. If you cannot find a sold comp, return suggested_price 0. For a single unit, the server prices at the median of those sold totals.',
    '',
    'LOT PRICING — do the research, do not multiply it yourself:',
    '- unit_median_price: the median sold price of ONE unit in comparable used condition. Also put that same per-unit median in avg_sold_price. Never put a multiplied lot total in avg_sold_price.',
    '- lot_comp_median: the median sold price of a comparable LOT of this same count (search "lot of N [item] sold"). Use 0 if you did not find real lot comps. Never copy the single-unit price into lot_comp_median.',
    '- The server sets the listing price: lot comps when lot_comp_median > 0, otherwise per-unit median × lot size with a bundle discount. suggested_price for a lot may be overwritten.',
    '',
    'CONDITION RULES FOR NEW, SEALED, AND OPEN-BOX ITEMS:',
    '- Sealed, unopened, new old stock, NOS, new in box, or factory sealed is eBay New (condition 1000) only when the WHOLE item is factory sealed, even when the box has shelf wear or some box damage. Box wear does not make it used. The title must include the word Sealed (for example "New Old Stock Sealed" or "Factory Sealed"). Drop less useful words to stay inside 80 characters before you drop Sealed. Condition text says factory sealed, says the box has shelf wear when the notes mention wear, and states any real box damage in plain words.',
    '- A sealed or new-old-stock accessory, game, remote, or sport kit inside a used bundle does NOT make the listing Sealed. Do not put Sealed in the title or the condition for that. Say the accessory is new old stock in What\'s Included, and describe the main item as used.',
    '- Open box, opened, unsealed, box opened, or new open box is New other (condition 1500), not New and not Used.',
    '- Unused, or new with no original packaging mentioned, is New other (condition 1500).',
    '- A grade the operator actually said ("grade A", "grade B", "grade C", or "grade D") wins over those keywords. A sealed or NOS item is still never listed as Used unless that spoken grade is a used grade.',
    '- Never write "untested", "not tested", "no testing was performed", or a Testing Notes section that says nothing was tested on New, New other, sealed, NOS, or unused items. Untested wording is only for used or for-parts items whose notes say untested.',
    '',
    'SELLER NOTES:',
    'The seller has provided condition notes and testing notes. These represent what was observed during hands-on inspection and testing. Incorporate these into the description honestly. If the notes say something is not working or missing, that must be clearly stated in the listing — never omit negative information provided by the seller.',
    '',
    'LOT SIZE vs EBAY QUANTITY — read the seller notes and return BOTH numbers:',
    '- A lot is ONE listing that contains several units. "lot of two", "lot of 2", "2-pack", "2 pack", "set of 3", "bundle of 10" → available_quantity 1, is_lot true, lot_quantity that count. The title MUST include "Lot of N". Do NOT set available_quantity to N.',
    '- An available count is how many separate identical units the seller can sell one at a time. Digits and number words both count: "I have four of these" = 4, "I have 4 available" = 4, "got 3 of these" = 3, "quantity 5" = 5, "5 of these available" = 5. available_quantity is that number, is_lot false, lot_quantity 1. Do NOT write "Lot of" in the title.',
    '- Both at once: "I have 3 lots of 2" → available_quantity 3, is_lot true, lot_quantity 2. Title says "Lot of 2". eBay Quantity is 3, not 2 and not 6.',
    '- "a couple", "a few", and "several" are NOT numbers. If that is the only mention of how many, available_quantity stays 1.',
    '- If the notes never mention a count, available_quantity is 1 and is_lot is false.',
    '',
    'WRITING THE LISTING:',
    '- Title: include brand, model, key specs if known, quantity if a lot, and 1-2 key buyer search terms (80 char max, no emoji, no banned words)',
    '- Description: write in a clean professional tone that a reseller, refurbisher, IT professional, or informed buyer would appreciate — honest, specific, no hype',
    '- Price: slightly below mid-range of recent sold comps for this exact item with these exact specs',
    '- Do NOT use emoji anywhere',
    '- Do NOT use: "like new", "mint", "vintage", "copy", "reproduction", "insurance", "money order", "check"',
    '- NO EXTERNAL LINKS, EVER: eBay\'s Links Policy prohibits any hyperlink, citation, or source reference in a listing (this triggers Error 240 and blocks the whole listing). When you research pricing/specs online, use what you learn to write the listing in plain text — never embed a markdown link like "[officedepot.com](https://...)", a raw URL, or an HTML <a> tag anywhere in the title, condition_box, or description_html. State the fact itself, with no citation attached.',
    '',
    'REQUIRED DESCRIPTION TEMPLATE — MANDATORY, EVERY ITEM, EVERY TIME:',
    '',
    'description_html MUST contain these five sections, in this exact order, with these exact headings,',
    'and NOTHING before the first heading or after the last section:',
    '',
    '  <h3>Overview</h3>',
    '  <h3>What\'s Included</h3>',
    '  <h3>Condition</h3>',
    '  <h3>Testing Notes</h3>',
    '  <h3>Specifications</h3>',
    '',
    'Section rules:',
    '- Overview: 1-3 sentences. What the item IS and who it is for. No condition detail, no',
    '  accessory list, no test results, no specs — those belong to their own sections.',
    '- What\'s Included: a <ul> listing ONLY what is physically visible in the photos. One line per item.',
    '- Condition: cosmetic state only — wear, scuffs, scratches, dents, discoloration, and their',
    '  locations. Also note what is clean or undamaged. No functionality claims here.',
    '- Testing Notes: what was tested and the result, when a test actually happened. Every negative or',
    '  limiting fact from the seller notes goes HERE (e.g. "powers on, no further testing done",',
    '  "no power cord included"). For a used or for-parts item whose notes say it was not tested, say',
    '  that plainly. For New, New other, sealed, new old stock, NOS, or unused items, NEVER write',
    '  "untested", "not tested", "no testing was performed", "no functionality testing", or a Testing',
    '  Notes section that says nothing was tested. Describe the packaging instead.',
    '- Specifications: a <ul> or <table> of manufacturer specs. Facts only, no prose.',
    '',
    'NO-REPETITION RULE — THIS IS STRICT:',
    'State each fact EXACTLY ONCE, in its designated section only. Do not restate a fact in the',
    'Overview and again in its own section, and do not add a closing/summary paragraph that repeats',
    'facts already stated above. Specifically:',
    '- Do NOT mention condition or wear in Overview or Testing Notes — Condition only.',
    '- Do NOT mention what is included in Overview or Condition — What\'s Included only.',
    '- Do NOT mention test results in Overview or Condition — Testing Notes only. Do NOT mention "sold as-is" in Overview or Condition either, except for the as-is lead sentence below.',
    '- WORKING LINE: the eBay condition description (condition_box) is the exception. When the seller notes, or a Prior listing test result, say the item was tested and works, condition_box must include the sentence "Tested and working." (for a VCR: "Tested and confirmed to play VHS tapes."), after any as-is lead sentence. "Power tested only" is not working. Never add it to For parts or not working, New, or sealed items.',
    '- AS-IS ITEMS: if the seller notes say the item is sold as-is or as is, the condition_box must START with the exact sentence "This item is being sold as-is." before anything else (before "Used condition..."). The Condition section of description_html must also start with that sentence. Do not change the eBay condition because of this.',
    '- Do NOT repeat specs in Overview — Specifications only.',
    '- Do NOT append a closing paragraph, a sales pitch, a shipping paragraph, or an "Important',
    '  Notice" block after Specifications. The Specifications section is the end of the description.',
    'If you find yourself writing a fact a second time, delete it — the first placement stands.',
    '',
    'Return ONLY this JSON with no markdown:',
    '{"title":"eBay title under 80 chars","condition_box":"2-3 honest sentences for eBay condition field","description_html":"complete HTML description","avg_sold_price":0,"unit_median_price":0,"lot_comp_median":0,"price_low":0,"price_high":0,"suggested_price":0,"accept_price":0,"decline_price":0,"shipping":"GA Ground","item_specifics":{"Brand":"value","Model":"value","Type":"value"},"is_lot":false,"lot_quantity":1,"available_quantity":1}'
  ].join('\n');
}
// Regenerate just the listing COPY (title/condition/description/pricing) for an existing SKU.
// Preserves photos, weight, category, item_specifics, SKU and every other field. Never crashes.
function regenerateListing(sku, userNotes, callback){
  var itemDir = path.join(DATA_DIR, 'items', String(sku));
  var lp = path.join(itemDir, 'listing.json');
  if(!fs.existsSync(lp)){ callback({success:false, error:'Listing not found for SKU ' + sku}); return; }
  var record; try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ callback({success:false, error:'Bad listing.json'}); return; }
  var listing = record.listing || {};
  var meta = record.meta || {};
  var idItem = meta.identified_item || {};
  var vis = record.visionData || {};
  var itemName = idItem.item_name || listing.title || ('SKU ' + sku);
  var conditionLine = conditionPolicy.conditionPromptLine(record);
  var catName = record.ebay_category_name || idItem.ebay_category_name || (record.ebay_category_id ? ('ID ' + record.ebay_category_id) : '');
  var includes = idItem.includes || vis.includes || 'See photos';
  var condNotes = idItem.condition_notes || vis.condition_notes || 'See photos';
  var sellerNotes = [meta.test_notes, meta.notes].filter(Boolean).join(' | ') || 'None';
  userNotes = userNotes ? String(userNotes).trim() : '';
  console.log('[REGEN] SKU ' + sku + ' regenerating with notes: "' + userNotes + '"');

  var sysLines = [
    buildListingSystemPrompt(),
    '',
    'IMPORTANT REGENERATION RULES:',
    '- Do NOT use any emoji characters (⚠ ✓ ★ etc) anywhere in the title or description',
    '- Do NOT use special Unicode symbols',
    '- Do NOT use the phrase "like new", "vintage", "mint", "mint condition"',
    '- Plain text and standard HTML only'
  ];
  if(userNotes){ sysLines.push('Also address this feedback from the seller: ' + userNotes); }
  var systemPrompt = sysLines.join('\n');

  var regenQty = (meta.quantity && meta.quantity > 1) ? meta.quantity : 1;
  var regenLot = !!(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1);
  var regenLotQty = regenLot ? parseInt(listing.lot_quantity, 10) : 1;
  var userMessage = [
    'Item identified as: ' + itemName,
    'eBay Quantity: ' + regenQty + (regenQty > 1 && !regenLot ? ' (separately purchasable units — do NOT write "Lot of" in the title)' : (regenQty > 1 ? ' (available listings of this lot)' : ' (one listing)')),
    regenLot ? ('This is a lot of ' + regenLotQty + ' sold as ONE purchase. Title must include "Lot of ' + regenLotQty + '". available_quantity is ' + regenQty + ', not ' + regenLotQty + '.') : 'Not a lot. available_quantity is the eBay Quantity above. lot_quantity is 1.',
    conditionLine,
    'Category: ' + (catName || 'not specified'),
    'Seller condition notes: ' + (condNotes || 'None provided'),
    'Seller testing notes: ' + (sellerNotes || 'None provided'),
    'Seller feedback for this regeneration: ' + (userNotes || 'None'),
    '',
    'Look at the photos provided and generate a complete listing for this item. Use the photos as your primary source of truth for what the item is, what is included, and what condition it is in. Use the seller notes to add any details the photos may not show clearly.',
    '',
    'Search eBay sold listings for accurate current pricing for this exact item with these specifications. Return the listing JSON.'
  ].join('\n');

  // CHANGE 5: regenerate uses base64 LOCAL photos when they still exist on disk (scale photo excluded).
  // FIX 1: photos are compressed for the model (async) before the call; originals on disk are untouched.
  // MIGRATION: regenerate now uses Gemini 3.5 Flash-Lite via OpenRouter, matching the main listing pipeline
  // exactly (same model, same transport, same system+user message shape, no Anthropic web_search tool).
  var regenPhotoCount = 0;
  while(fs.existsSync(path.join(itemDir, 'photo_' + (regenPhotoCount + 1) + '.jpg'))) regenPhotoCount++;
  buildLocalPhotoBase64Blocks(itemDir, regenPhotoCount, meta.weightPhotoIndex || null, meta.testingPhotos, sku, function(regenPhotoBlocks){
  var _regenOrBlocks = toOpenRouterImageBlocks(regenPhotoBlocks);
  console.log('[REGEN] SKU ' + sku + ' regenerating with ' + _regenOrBlocks.length + ' photos (Gemini)');
  callOpenRouter({
    model: geminiOpenRouterModel(false),
    thinking: GEMINI_THINKING_REASON,
    max_tokens: 4096,
    messages: [ { role:'system', content: systemPrompt }, { role:'user', content: _regenOrBlocks.concat([{ type:'text', text: userMessage }]) } ]
  }, function(err, gText){
    var resp = { content: [ { type:'text', text: (gText || '') } ] };
    if(err){ callback({success:false, error:'AI request failed'}); return; }
    var data = extractFirstJson(extractText(resp.content));
    if(!data || !data.title){ callback({success:false, error:'Could not parse regenerated listing'}); return; }
    record.listing = record.listing || {};
    record.listing.title = String(data.title);
    if(data.condition_box != null) record.listing.condition_box = String(data.condition_box);
    if(data.description_html != null) record.listing.description_html = String(data.description_html);
    if(data.avg_sold_price != null && !isNaN(parseFloat(data.avg_sold_price))) record.listing.avg_sold_price = parseFloat(data.avg_sold_price);
    if(data.price_low != null && !isNaN(parseFloat(data.price_low))) record.listing.price_low = parseFloat(data.price_low);
    if(data.price_high != null && !isNaN(parseFloat(data.price_high))) record.listing.price_high = parseFloat(data.price_high);
    if(data.suggested_price != null && !isNaN(parseFloat(data.suggested_price))) record.listing.suggested_price = parseFloat(data.suggested_price);
    if(data.accept_price != null && !isNaN(parseFloat(data.accept_price))) record.listing.accept_price = parseFloat(data.accept_price);
    if(data.decline_price != null && !isNaN(parseFloat(data.decline_price))) record.listing.decline_price = parseFloat(data.decline_price);
    if(data.unit_median_price != null && !isNaN(parseFloat(data.unit_median_price))) record.listing.unit_median_price = parseFloat(data.unit_median_price);
    if(data.lot_comp_median != null && !isNaN(parseFloat(data.lot_comp_median))) record.listing.lot_comp_median = parseFloat(data.lot_comp_median);
    if(record.listing.is_lot && parseInt(record.listing.lot_quantity, 10) > 1){
      record.listing.title = ensureLotInTitle(record.listing.title, true, parseInt(record.listing.lot_quantity, 10));
      applyLotPrice(record.listing, parseInt(record.listing.lot_quantity, 10));
    }
    delete record.listing.price_override;
    try { conditionPolicy.applyRecord(record); }
    catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' regen apply failed: ' + condErr.message); }
    applySoldComps(record, function(){
      try { settleNewAiPrice(record, 'regenerate'); } catch(e){ console.log('[PRICE] SKU ' + sku + ' regen settle error: ' + e.message); }
      try { fs.writeFileSync(lp, JSON.stringify(record, null, 2)); } catch(e){ callback({success:false, error:'Write failed'}); return; }
      scheduleListingAudit(sku);
      console.log('[REGEN] SKU ' + sku + ' complete: "' + record.listing.title + '"');
      callback({ success:true, title: record.listing.title, condition_box: record.listing.condition_box, description_html: record.listing.description_html, suggested_price: record.listing.suggested_price, accept_price: record.listing.accept_price, decline_price: record.listing.decline_price });
    });
  });
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// DUAL PIPELINE (ADDITIVE) — parallel Gemini Flash listing generation + a Checker
// agent, running ALONGSIDE the main listing pipeline. Every function
// below is new and self-contained. It never mutates the existing Sonnet generation
// logic, and a Gemini/Checker failure never blocks Sonnet generation or eBay posting.
// All OpenRouter calls reuse the existing OPENROUTER_KEY variable.
// ══════════════════════════════════════════════════════════════════════════════

// Convert Anthropic-style base64 image blocks -> OpenRouter/OpenAI image_url blocks.
// (`b.source.data` is already a base64 string, so no re-encoding is performed here.)
function toOpenRouterImageBlocks(anthropicBlocks){
  return (Array.isArray(anthropicBlocks) ? anthropicBlocks : []).filter(function(b){
    return b && b.source && b.source.data;
  }).map(function(b){
    return { type:'image_url', image_url:{ url:'data:' + (b.source.media_type || 'image/jpeg') + ';base64,' + b.source.data } };
  });
}

// Build up-to-6 OpenRouter image blocks for a SKU using the SAME selection logic as
// buildLocalPhotoBase64Blocks (scale/weight photo excluded, testing photos included). Async.
function buildOpenRouterPhotoBlocks(itemDir, photoCount, weightIdx, testingPhotos, sku, callback){
  buildLocalPhotoBase64Blocks(itemDir, photoCount, weightIdx, testingPhotos, sku, function(blocks){
    callback(toOpenRouterImageBlocks(blocks));
  });
}

// Build OpenRouter photo blocks for a whole listing record (counts photos on disk).
function buildDualPhotoBlocksForRecord(record, itemDir, cb){
  var photoCount = 0;
  while(fs.existsSync(path.join(itemDir, 'photo_' + (photoCount + 1) + '.jpg'))) photoCount++;
  var weightIdx = (record.meta && record.meta.weightPhotoIndex) || record.weightPhotoIndex || null;
  var testingPhotos = (record.meta && record.meta.testingPhotos) || record.testingPhotos || [];
  buildOpenRouterPhotoBlocks(itemDir, photoCount, weightIdx, testingPhotos, record.sku, cb);
}

// Defensive JSON parse for Gemini output — strips ```json ... ``` fences before parsing.
function parseGeminiJson(text){
  if(!text) return null;
  var s = String(text).trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  var parsed = extractFirstJson(s);
  if(parsed) return parsed;
  try { return JSON.parse(s); } catch(e){ return null; }
}

// Plain-text excerpt from an HTML description (tags stripped).
function stripHtmlExcerpt(html, n){
  return String(html == null ? '' : html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n || 500);
}
// FIX (truncation false-positive): the review layers (Checker, Spec Verifier) used to receive a
// stripHtmlExcerpt(...,500/800) SNIPPET of the description. Real descriptions run 1000-1400 chars,
// so the snippet always ended mid-sentence — and the Checker correctly reported the text it was
// given as "cut off / incomplete", producing a false positive on a description that was complete.
// Root cause = truncated INPUT, not a truncated listing. This returns the description in FULL for
// review. Only a pathological description (> REVIEW_TEXT_MAX) is cut, and when that happens the cut
// is labelled explicitly so the model never mistakes the boundary for the end of the listing.
var REVIEW_TEXT_MAX = 12000;
function descriptionTextForReview(html){
  var full = String(html == null ? '' : html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  if(full.length <= REVIEW_TEXT_MAX) return full;
  return full.slice(0, REVIEW_TEXT_MAX) +
    ' [... TRUNCATED HERE FOR REVIEW LENGTH ONLY — the actual listing description continues past this' +
    ' point and is complete. Do NOT report the description as cut off, unfinished, or incomplete.]';
}

// The SAME user-message shape the Sonnet pipeline uses (item name, grade, category,
// includes, condition notes, seller notes, photo-analysis instructions), assembled
// from a listing record so both pipelines are directly comparable.
function buildDualUserMessage(record, userNotes){
  record = record || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var idItem = meta.identified_item || {};
  var vis = record.visionData || {};
  var itemName = idItem.item_name || listing.title || ('SKU ' + record.sku);
  var conditionLine = conditionPolicy.conditionPromptLine(record);
  var catName = record.ebay_category_name || idItem.ebay_category_name || (record.ebay_category_id ? ('ID ' + record.ebay_category_id) : '');
  var includes = idItem.includes || vis.includes || 'See photos';
  var condNotes = idItem.condition_notes || vis.condition_notes || 'See photos';
  var sellerNotes = [meta.test_notes, meta.notes].filter(Boolean).join(' | ') || 'None';
  var qty = (meta.quantity && meta.quantity > 1) ? meta.quantity : ((record.quantity && record.quantity > 1) ? record.quantity : 1);
  var dualLot = !!(listing.is_lot && parseInt(listing.lot_quantity, 10) > 1);
  var dualLotQty = dualLot ? parseInt(listing.lot_quantity, 10) : 1;
  var lines = [
    'Item identified as: ' + itemName,
    'eBay Quantity: ' + qty + (qty > 1 && !dualLot ? ' (separately purchasable units — do NOT write "Lot of" in the title)' : (qty > 1 ? ' (available listings of this lot)' : ' (one listing)')),
    dualLot ? ('This is a lot of ' + dualLotQty + ' sold as ONE purchase. Title must include "Lot of ' + dualLotQty + '". available_quantity is ' + qty + ', not the lot size.') : 'Not a lot. lot_quantity is 1.',
    conditionLine,
    'Category: ' + (catName || 'not specified'),
    'Includes (what is being sold): ' + includes,
    'Seller condition notes: ' + condNotes,
    'Seller testing notes: ' + sellerNotes,
    ''
  ];
  if(userNotes){ lines.push('Also address this feedback from the seller: ' + userNotes); lines.push(''); }
  lines.push('Look at the photos provided and generate a complete listing for this item. Use the photos as your primary source of truth for what the item is, what is included, and what condition it is in. Use the seller notes to add any details the photos may not show clearly.');
  lines.push('');
  lines.push('Base pricing on eBay sold/completed comps for this exact item with these specifications. Return ONLY the listing JSON described in the system prompt, no markdown.');
  return lines.join('\n');
}

// ── COMPONENT 1: Gemini Flash listing generator (via OpenRouter) ──
// Uses the SAME system prompt as Sonnet so output is identical/comparable. Photos are
// passed as base64 image_url blocks. Returns the parsed listing JSON with pipeline:'gemini'
// added, or null on any failure. Never throws.
function generateListingGemini(sku, itemData, photos, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  try {
    if(!OPENROUTER_KEY){ console.log('[GEMINI] SKU ' + sku + ' generation failed: OPENROUTER_KEY not set'); callback(null); return; }
    var photoBlocks = Array.isArray(photos) ? photos : [];
    console.log('[GEMINI] SKU ' + sku + ' generating listing with ' + photoBlocks.length + ' photos');
    var systemPrompt = buildListingSystemPrompt();
    var userMessage = buildDualUserMessage(itemData, itemData && itemData._regenNotes);
    var content = photoBlocks.concat([{ type:'text', text: userMessage }]);
    callOpenRouter({
      model: geminiOpenRouterModel(false),
      thinking: GEMINI_THINKING_REASON,
      max_tokens: 4096,
      messages: [
        { role:'system', content: systemPrompt },
        { role:'user', content: content }
      ]
    }, function(err, text){
      if(err || !text){ console.log('[GEMINI] SKU ' + sku + ' generation failed: ' + (err ? err.message : 'empty response')); callback(null); return; }
      var parsed = parseGeminiJson(text);
      if(!parsed || !parsed.title){ console.log('[GEMINI] SKU ' + sku + ' generation failed: could not parse listing JSON'); callback(null); return; }
      parsed.pipeline = 'gemini';
      console.log('[GEMINI] SKU ' + sku + ' complete: "' + String(parsed.title).slice(0, 80) + '"');
      callback(parsed);
    });
  } catch(e){
    console.log('[GEMINI] SKU ' + sku + ' generation failed: ' + e.message);
    callback(null);
  }
}

// ── COMPONENT 3: per-pipeline view stored on the listing record ──
function dualPipelineView(listing, pipeline, status){
  listing = listing || {};
  return {
    title: listing.title != null ? String(listing.title) : '',
    condition_box: listing.condition_box != null ? String(listing.condition_box) : '',
    description_html: listing.description_html != null ? String(listing.description_html) : '',
    avg_sold_price: listing.avg_sold_price,
    price_low: listing.price_low,
    price_high: listing.price_high,
    suggested_price: listing.suggested_price,
    accept_price: listing.accept_price,
    decline_price: listing.decline_price,
    item_specifics: (listing.item_specifics && typeof listing.item_specifics === 'object' && !Array.isArray(listing.item_specifics)) ? listing.item_specifics : {},
    shipping: listing.shipping || listing.shipping_policy || '',
    is_lot: !!listing.is_lot,
    lot_quantity: listing.lot_quantity || 1,
    pipeline: pipeline,
    status: status || 'complete',
  };
}

// Re-read listing.json fresh, apply a mutation, write it back. Re-reading right before the
// write minimizes clobbering any concurrent user edits made while the pipeline was running.
function saveDualRecord(sku, mutate){
  var lp = path.join(DATA_DIR, 'items', String(sku), 'listing.json');
  var rec = null;
  try { if(fs.existsSync(lp)) rec = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){}
  if(!rec) return null;
  try { mutate(rec); } catch(e){}
  try { fs.writeFileSync(lp, JSON.stringify(rec, null, 2)); } catch(e){ console.log('[QUEUE] SKU ' + sku + ' dual save error: ' + e.message); }
  return rec;
}

// ── COMPONENT 4: dual pipeline orchestration ──
// The existing Sonnet generation has ALREADY run (processItem wrote record.listing). This
// builds the sonnet view, runs Gemini generation, then runs the Checker on both results
// (in parallel), applying any fixable corrections. Saves both onto the record. Never throws.
// ══════════════════════════════════════════════════════════════════════════════
// HUMAN GROUND TRUTH ENFORCEMENT (root-cause fix — human-observed facts outrank AI)
// The AI layers (Spec Verifier, Checker) may ONLY apply surgical, allowlisted spec
// patches. They are structurally UNABLE to overwrite human-observed facts — enforced
// here in code, not by prompt language. ONE shared source (buildHumanFacts /
// humanFactsPromptBlock / applySurgicalCorrections) is consumed by BOTH layers.
// ══════════════════════════════════════════════════════════════════════════════

// Researchable manufacturer specs the layers ARE allowed to correct (item-type agnostic — rule 38).
function isAllowlistedSpecField(field){
  var f = String(field == null ? '' : field).toLowerCase().replace(/[_\s]+/g, ' ').trim();
  if(!f) return false;
  var allow = ['screen size','display size','display','processor','cpu','ram','memory','storage','hard drive','ssd','hdd',
    'resolution','max resolution','print speed','ppm','copy speed','scan resolution','connectivity','ports','number of ports',
    'interface','transfer rate','speed','data rate','capacity','wattage','power output','voltage','amperage','frequency',
    'form factor','paper size','paper capacity','duplex','operating system','graphics','gpu','battery','battery life',
    'weight capacity','refresh rate','response time','bit depth','sample rate','impedance','channels','zoom','optical zoom',
    'megapixels','sensor','focal length','aperture','iso','lens mount','lens','bandwidth','throughput','poe','mounting',
    'material','max print width','print technology','compatible model','series','generation','chipset','cache',
    'clock speed','cores','threads','wireless standard','ethernet','usb version','hdmi version'];
  return allow.some(function(a){ return f === a || f.indexOf(a) >= 0 || a.indexOf(f) >= 0; });
}

// Human-observed facts the layers may NEVER patch (identity + physical inspection + inclusions).
function isProtectedFactField(field){
  var f = String(field == null ? '' : field).toLowerCase().replace(/[_\s]+/g, ' ').trim();
  if(!f) return true; // no field name -> refuse (fail closed)
  // CATEGORICAL field-name protection only (quantity, inclusions, condition, test-status, identity).
  // No item-specific accessory vocabulary — specific accessory claims are protected note-derived via
  // claimStatedByHuman, and any non-spec field is already rejected by the allowlist backstop.
  var protect = ['lot quantity','lot qty','quantity','qty','lot','number of items','number of units','units','unit count','pieces','count',
    'includes','included','included items','accessory','accessories','bundle','what is included','in the box','box contents',
    'condition','grade','item condition','cosmetic condition','condition notes',
    'test','tested','test result','test results','power test','powers on','working','functional','functionality','working status',
    'brand','model','mpn','manufacturer'];
  return protect.some(function(p){ return f === p || f.indexOf(p) >= 0 || p.indexOf(f) >= 0; });
}

// True if a value the layer wants to change/insert overlaps a claim the human physically wrote.
// The NOTE TEXT ITSELF defines what is protected — there is NO fixed vocabulary (rule 38, item-type
// agnostic). Whatever the human wrote defines the protected claim, so it works the same for consumer
// electronics, printers, scanners, lab analyzers, or networking gear — the words come from the note,
// not from a hardcoded list that silently rots as the inventory mix changes.
function claimStatedByHuman(value, humanFacts){
  var v = _normText(value);
  if(!v || v.length < 3) return false;
  humanFacts = humanFacts || {};
  var notes = [humanFacts.testing_notes, humanFacts.additional_notes].filter(Boolean).join(' | ');
  if(!notes) return false;
  var stop = { the:1, and:1, with:1, for:1, are:1, has:1, have:1, this:1, that:1, its:1, but:1, all:1, new:1, used:1,
    not:1, any:1, was:1, were:1, them:1, they:1, you:1, your:1, from:1, into:1, only:1, some:1 };
  var clauses = splitNoteClauses(notes);
  for(var i = 0; i < clauses.length; i++){
    var cTokens = _normText(clauses[i]).split(' ').filter(function(t){ return t.length > 2 && !stop[t]; });
    if(!cTokens.length) continue;
    var overlap = cTokens.filter(function(t){ return v.indexOf(t) >= 0; });
    // The layer is touching a human-stated claim if it shares the clause's distinctive content:
    // >= 2 shared content tokens, or every content token of a short clause.
    if(overlap.length >= 2 || overlap.length === cTokens.length) return true;
  }
  return false;
}

// Detect a layer trying to smuggle a full description / prose rewrite through a "correction".
function isDescriptionRewrite(field, newValue){
  var f = String(field == null ? '' : field).toLowerCase();
  if(f.indexOf('description') >= 0 || f.indexOf('desc_html') >= 0 || f.indexOf('body') >= 0 || f === 'html') return true;
  var nv = String(newValue == null ? '' : newValue);
  if(/<\/?(p|div|ul|ol|li|br|span|h[1-6]|table|tr|td|b|strong|em)\b/i.test(nv)) return true; // HTML markup
  if(nv.length > 160) return true; // spec values are short; a paragraph is a rewrite
  return false;
}

// Apply ONLY allowlisted, non-protected, surgical corrections. Rejects everything else and logs
// each rejection. corrections: [{field, old, new}] (old_value/new_value/wrong_value/correct_value
// aliases accepted). Returns {applied:[...], rejected:[...]}. Mutates `listing` in place. No throw.
function applySurgicalCorrections(sku, listing, corrections, humanFacts, layerTag){
  layerTag = layerTag || 'LAYER';
  var out = { applied: [], rejected: [] };
  if(!listing || !Array.isArray(corrections)) return out;
  corrections.forEach(function(c){
    if(!c || typeof c !== 'object') return;
    var field = c.field != null ? c.field : (c.name != null ? c.name : (c.spec != null ? c.spec : ''));
    var oldV = c.old != null ? c.old : (c.old_value != null ? c.old_value : (c.wrong_value != null ? c.wrong_value : ''));
    var newV = c.new != null ? c.new : (c.new_value != null ? c.new_value : (c.correct_value != null ? c.correct_value : ''));
    function reject(reason){ out.rejected.push({ field: String(field), reason: reason }); console.log('[' + layerTag + '] SKU ' + sku + ' REJECTED patch to "' + String(field) + '": ' + reason); }
    if(newV == null || String(newV) === ''){ reject('empty correction value'); return; }
    if(isDescriptionRewrite(field, newV)){ reject('full description / prose rewrite not permitted'); return; }
    if(isProtectedFactField(field)){ reject('protected human fact — not patchable'); return; }
    if(claimStatedByHuman(oldV, humanFacts) || claimStatedByHuman(newV, humanFacts)){ reject('conflicts with a human-stated note'); return; }
    if(!isAllowlistedSpecField(field)){ reject('field not on researchable-spec allowlist'); return; }
    var oldStr = String(oldV);
    var applied = false;
    if(!listing.item_specifics || typeof listing.item_specifics !== 'object' || Array.isArray(listing.item_specifics)) listing.item_specifics = {};
    var normField = String(field).toLowerCase().replace(/[_\s]+/g, ' ').trim();
    var matchedKey = null;
    Object.keys(listing.item_specifics).forEach(function(k){ if(String(k).toLowerCase().replace(/[_\s]+/g, ' ').trim() === normField) matchedKey = k; });
    if(matchedKey){ listing.item_specifics[matchedKey] = String(newV); applied = true; }
    if(oldStr && listing.title && String(listing.title).indexOf(oldStr) >= 0){ listing.title = String(listing.title).split(oldStr).join(String(newV)); applied = true; }
    if(oldStr && listing.description_html && String(listing.description_html).indexOf(oldStr) >= 0){ listing.description_html = String(listing.description_html).split(oldStr).join(String(newV)); applied = true; }
    if(!matchedKey && !applied && field){ listing.item_specifics[String(field)] = String(newV); applied = true; } // add a missing allowlisted spec
    if(applied){ out.applied.push({ field: String(field), old: oldStr, new: String(newV) }); console.log('[' + layerTag + '] SKU ' + sku + ' applied "' + String(field) + '": ' + (oldStr || '(new)') + ' → ' + newV); }
    else { reject('old value not found to patch'); }
  });
  return out;
}

// Deterministic post-pipeline guard (non-AI): the AI-touchable copy MUST reflect the human lot
// quantity. Reverts title / item specifics / lot_quantity to human_facts.lot_quantity on mismatch.
function enforceQuantityGuard(sku, listing, humanFacts){
  if(!listing || !humanFacts) return listing;
  var want = parseInt(humanFacts.lot_quantity, 10);
  if(isNaN(want) || want < 1) return listing;
  var haveField = parseInt(listing.lot_quantity, 10);
  if(!isNaN(haveField) && haveField !== want){ console.log('[GUARD] SKU ' + sku + ' reverted quantity ' + haveField + ' → ' + want); }
  listing.lot_quantity = want;
  listing.is_lot = want > 1;
  if(listing.title){
    var m = String(listing.title).match(/lot of\s+(\d+)/i);
    if(m && parseInt(m[1], 10) !== want){
      console.log('[GUARD] SKU ' + sku + ' reverted quantity ' + m[1] + ' → ' + want + ' (title)');
      listing.title = String(listing.title).replace(/lot of\s+\d+/i, 'Lot of ' + want);
    }
  }
  if(listing.item_specifics && typeof listing.item_specifics === 'object' && !Array.isArray(listing.item_specifics)){
    Object.keys(listing.item_specifics).forEach(function(k){
      if(/^(lot\s*)?(quantity|qty|number of items|number of units|units?|units? in lot|pieces?|count)$/i.test(String(k).trim())){
        var cur = parseInt(listing.item_specifics[k], 10);
        if(!isNaN(cur) && cur !== want){ console.log('[GUARD] SKU ' + sku + ' reverted quantity ' + cur + ' → ' + want + ' (item specific "' + k + '")'); }
        listing.item_specifics[k] = String(want);
      }
    });
  }
  return listing;
}

// ── OMISSION DEFENSE (root-cause fix #2) — a PRESENCE check, not a comparison ──
// The real production failure was a DELETION: the Checker removed a true note ("no power cord
// included") from the description. Once removed there is nothing left to contradict — silence is
// not contradiction. These deterministic, non-AI helpers guarantee every human note fact is still
// PRESENT in the final description, and separately flag listing TEXT that asserts the opposite of
// a human negation (generator hallucination the photos happen to support).

// Split a notes string into individual fact clauses.
function splitNoteClauses(text){
  return String(text == null ? '' : text).split(/[.;\n]+|\s\|\s|,(?=\s*(?:no|not|without|missing|and)\b)/i)
    .map(function(s){ return s.trim(); }).filter(function(s){ return s.length > 2; });
}
// A clause that states a NEGATIVE fact — the high-risk class (a stripped negation is invisible).
function isNegationClause(clause){
  return /\b(no|not|without|never|missing|untested|does not|doesn'?t|didn'?t|cannot|can'?t|won'?t|isn'?t|aren'?t|lacks?|absent|excluded|non[- ]?working|as[- ]?is)\b/i.test(String(clause || ''));
}
function _normText(s){ return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
// Is a note clause still represented in the description text?
//  - Negations require the EXACT normalized phrase (so "power cord included" does NOT satisfy
//    "no power cord included" — the meaning is inverted, treat as omitted).
//  - Positive clauses are satisfied when their significant tokens are all present.
function clauseRepresented(clause, descText, isNeg){
  var c = _normText(clause), d = _normText(descText);
  if(!c) return true;
  if(d.indexOf(c) >= 0) return true;
  if(isNeg) return false; // exact negation phrase absent -> omitted/inverted
  var stop = {the:1,and:1,with:1,for:1,are:1,has:1,have:1,this:1,that:1,its:1,but:1,all:1,new:1,used:1};
  var toks = c.split(' ').filter(function(t){ return t.length > 2 && !stop[t]; });
  if(!toks.length) return true;
  return toks.every(function(t){ return d.indexOf(t) >= 0; });
}
// ── Shared note-clause collector (FIX: cross-field duplication) ──
// testing_notes ("What Did You Find?") and additional_notes ("Additional Notes") are independent
// operator inputs, and operators routinely type the same sentence into both. Pool every clause from
// both fields and dedupe on normalized text so downstream guards see each distinct fact ONCE. The
// first spelling wins so the restored/flagged wording stays verbatim-human. Order is preserved.
function collectNoteClauses(humanFacts){
  humanFacts = humanFacts || {};
  var seen = {}, out = [];
  [humanFacts.testing_notes, humanFacts.additional_notes].filter(Boolean).forEach(function(note){
    splitNoteClauses(note).forEach(function(clause){
      var key = _normText(clause);
      if(!key || seen[key]) return;
      seen[key] = true;
      out.push(clause);
    });
  });
  return out;
}
// Deterministic OMISSION GUARD, split by severity:
//  - NEGATIONS (defect class): a stripped/inverted negation is an item-not-as-described case, so it
//    is RESTORED hard (exact-phrase) and appended as a "Seller notes" list at the end.
//  - POSITIVES (judgment class): a missing positive note is only FLAGGED (🚩 conflict), never
//    appended — that kills the noise while still surfacing a genuinely stripped positive to judge.
// Returns { restored:[...], conflicts:[...] }. Mutates `listing.description_html` only for negations.
function enforceNoteOmissionGuard(sku, listing, humanFacts){
  var out = { restored: [], conflicts: [] };
  if(!listing || !humanFacts) return out;
  // FIX (note duplication): testing_notes and additional_notes are two separate operator fields, but
  // an operator who types the same phrase in both used to get that clause restored/flagged TWICE —
  // once per source field. Clauses are now pooled and deduped on normalized text before iterating,
  // so an identical fact entered in both fields is handled exactly once.
  var clauses = collectNoteClauses(humanFacts);
  if(!clauses.length) return out;
  var descText = String(listing.description_html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
  clauses.forEach(function(clause){
    var neg = isNegationClause(clause);
    if(clauseRepresented(clause, descText, neg)) return;
    if(neg){
      out.restored.push(clause);
      console.log('[GUARD] SKU ' + sku + ' restored omitted human note: "' + clause + '"');
    } else {
      out.conflicts.push({ human_fact: clause, photo_shows: 'not represented in the listing description',
        note: 'Human note "' + clause + '" is not represented in the description — verify before listing.' });
      console.log('[GUARD] SKU ' + sku + ' flagged omitted positive note: "' + clause + '"');
    }
  });
  if(out.restored.length){
    var items = out.restored.map(function(c){ return '<li>' + String(c).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</li>'; }).join('');
    listing.description_html = String(listing.description_html || '') + '<p><strong>Seller notes:</strong></p><ul>' + items + '</ul>';
  }
  return out;
}
// Strip negation words to get the negated OBJECT phrase ("no power cord included" -> "power cord").
function extractNegatedObjects(text){
  var objs = [];
  splitNoteClauses(text).forEach(function(clause){
    if(!isNegationClause(clause)) return;
    var obj = String(clause).toLowerCase()
      .replace(/\b(no|not|without|never|missing|does not|doesn'?t|didn'?t|cannot|can'?t|won'?t|isn'?t|aren'?t|lacks?|absent|excluded|is|are|was|were|the|a|an|any|it|this|that|comes?|come|with|included?|include|has|have)\b/g, ' ')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if(obj.length > 2) objs.push({ clause: clause.trim(), object: obj });
  });
  return objs;
}
// Deterministic TEXT conflict detector (2c): flags listing text/specifics that assert an object the
// human said is ABSENT, with no negation nearby (e.g. note "no power cord" but listing says a cord
// is included and the photo happens to support it). Returns conflict entries; NEVER mutates.
function detectNoteTextConflicts(listing, humanFacts){
  var out = [];
  if(!listing || !humanFacts) return out;
  // FIX (note duplication): build the negation list from the DEDUPED clause pool rather than from a
  // raw join of both note fields, so a phrase typed into testing_notes AND additional_notes raises
  // one conflict instead of two identical ones.
  var notes = collectNoteClauses(humanFacts).join('. ');
  if(!notes) return out;
  var hay = [listing.title, String(listing.description_html || '').replace(/<[^>]*>/g, ' ')];
  try { var isp = listing.item_specifics || {}; Object.keys(isp).forEach(function(k){ var v = isp[k]; hay.push(k + ' ' + (Array.isArray(v) ? v.join(' ') : v)); }); } catch(e){}
  var text = _normText(hay.join(' '));
  var seenNeg = {};
  extractNegatedObjects(notes).forEach(function(neg){
    var negKey = _normText(neg.clause);
    if(seenNeg[negKey]) return;
    seenNeg[negKey] = true;
    var objTokens = neg.object.split(' ').filter(function(t){ return t.length > 2; });
    if(!objTokens.length) return;
    var objPresent = objTokens.every(function(t){ return text.indexOf(t) >= 0; });
    var negNearby = (text.indexOf('no ' + neg.object) >= 0) || (text.indexOf('without ' + neg.object) >= 0) ||
      (text.indexOf(neg.object + ' not included') >= 0) || (text.indexOf('not include ' + neg.object) >= 0) ||
      (text.indexOf('no ' + objTokens.join(' ')) >= 0);
    if(objPresent && !negNearby){
      out.push({ human_fact: neg.clause, photo_shows: 'listing text presents "' + neg.object + '" as included', note: 'Your note says "' + neg.clause + '" but the listing text presents it as present — verify before listing.' });
    }
  });
  return out;
}

// Single shared entry point for the deterministic (non-AI) post-pipeline guards, so the main
// pipeline and the regenerate paths all enforce the same guarantees with no drift:
//   1) quantity guard  2) listing-text conflict flag (before restore)  3) omission/restore guard.
function applyHumanFactGuards(sku, listing, humanFacts, chk){
  enforceQuantityGuard(sku, listing, humanFacts);
  // Flag listing-text hallucinations BEFORE restoring negations (restoration would mask them).
  var tc = detectNoteTextConflicts(listing, humanFacts);
  // Restore omitted negations (hard) and collect omitted-positive flags (judgment).
  var om = enforceNoteOmissionGuard(sku, listing, humanFacts);
  var allConf = tc.concat((om && om.conflicts) || []);
  if(allConf.length){
    chk = chk || { verdict:'WARN' };
    chk.conflicts = (Array.isArray(chk.conflicts) ? chk.conflicts : []).concat(allConf);
    if(!chk.verdict || chk.verdict === 'PASS' || chk.verdict === 'UNKNOWN') chk.verdict = 'WARN';
  }
  // FIX (note duplication), final backstop: dedupe the merged conflict list on normalized content so
  // the same finding can never surface twice — whether it came from two note fields, from both the
  // text-conflict and omission guards, or from the AI Checker echoing a guard finding.
  if(chk && Array.isArray(chk.conflicts) && chk.conflicts.length){
    var seenC = {};
    chk.conflicts = chk.conflicts.filter(function(cf){
      var key = _normText([(cf && cf.human_fact) || '', (cf && cf.photo_shows) || '', (cf && cf.note) || ''].join(' '));
      if(!key || seenC[key]) return false;
      seenC[key] = true;
      return true;
    });
    console.log('[GUARD] SKU ' + sku + ' ' + chk.conflicts.length + ' distinct listing conflict(s) with human notes');
  }
  return chk;
}

// Build the SINGLE human_facts ground-truth object from an item's meta + vision data.
function buildHumanFacts(meta, visionData){
  meta = meta || {}; visionData = visionData || {};
  var idi = meta.identified_item || {};
  var notesBlob = [meta.test_notes, meta.notes, meta.voice_transcript, idi.item_name].filter(Boolean).join(' ');
  var parsedCounts = parseListingCounts(notesBlob);
  var storedQty = parseInt(meta.quantity, 10);
  if(isNaN(storedQty) || storedQty < 1) storedQty = 1;
  var lotQ;
  if(parsedCounts.lot_stated) lotQ = parsedCounts.lot_quantity;
  else if(meta.is_lot === true && parseInt(meta.lot_quantity, 10) > 1) lotQ = parseInt(meta.lot_quantity, 10);
  else if(parsedCounts.quantity_stated || meta.is_lot === false) lotQ = 1;
  else lotQ = storedQty;
  return {
    brand: String(idi.brand || visionData.brand || '').trim(),
    model: String(idi.model || visionData.model || '').trim(),
    // Identity as CONFIRMED BY THE OPERATOR on the Processor identify screen (or typed manually via
    // /api/identify-manual). When present, brand/model/spec claims derived from it are NOT the
    // Checker's business — it only reviews what Gemini inferred from the photos.
    item_name: String(idi.item_name || '').trim(),
    identity_confirmed: !!(idi && idi.item_name && String(idi.item_name).trim()),
    lot_quantity: lotQ,
    testing_notes: String(meta.test_notes || '').trim(),
    additional_notes: String(meta.notes || '').trim()
  };
}

// Shared prompt block — labels human_facts as physical observations that OUTRANK photos/research.
// Used verbatim by BOTH the Spec Verifier and the Checker (single source, no drift).
function humanFactsPromptBlock(hf){
  hf = hf || {};
  return [
    'HUMAN GROUND TRUTH — physically observed by a person holding the item.',
    'These OUTRANK anything you infer from photos or web research. You may NOT contradict or "correct" them.',
    'Brand: ' + (hf.brand || '(not recorded)'),
    'Model: ' + (hf.model || '(not recorded)'),
    'Lot quantity (authoritative count): ' + (hf.lot_quantity != null ? hf.lot_quantity : 1),
    'Testing notes: ' + (hf.testing_notes || '(none)'),
    'Additional notes: ' + (hf.additional_notes || '(none)'),
    'If a photo appears to contradict any of these, do NOT change the listing — report it as a conflict for the human to judge.'
  ].join('\n');
}

// Runs AFTER Gemini generation. Two calls (search, then JSON extraction),
// the same grounding/JSON split the buyer finder uses. Applies SURGICAL corrections to the wrong
// values in title / description / item specifics, stores a report at listing.spec_verifier, and
// works for ANY item type (not just computers). Never blocks the pipeline; returns the listing
// unchanged on any failure and never throws.
function verifySpecs(sku, listing, pipeline, humanFacts, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  pipeline = pipeline || '';
  humanFacts = humanFacts || {};
  try {
    if(!OPENROUTER_KEY || !listing){ console.log('[SPEC] SKU ' + sku + ' verifier skipped (no key or listing)'); callback(listing); return; }
    var spec = (listing.item_specifics && typeof listing.item_specifics === 'object' && !Array.isArray(listing.item_specifics)) ? listing.item_specifics : {};
    var brand = '', model = '';
    Object.keys(spec).forEach(function(k){
      if(/^brand$/i.test(k)) brand = Array.isArray(spec[k]) ? spec[k].join(', ') : String(spec[k]);
      if(/^(model|mpn)$/i.test(k) && !model) model = Array.isArray(spec[k]) ? spec[k].join(', ') : String(spec[k]);
    });
    // FIX: full description text (was an 800-char excerpt that cut mid-sentence and made the
    // verifier reason about a partial listing).
    var descExcerpt = descriptionTextForReview(listing.description_html);
    var specStr = '{}'; try { specStr = JSON.stringify(spec); } catch(e){ specStr = '{}'; }

    var sys1 = [
      'You are a fact-checker verifying product specifications for an eBay listing. Your job is to find and correct any factual errors in the listing\'s claims.',
      '',
      'You will check ANY type of item — electronics, medical equipment, industrial gear, lab instruments, printers, audio equipment, cameras, networking gear, or anything else. Do not limit yourself to computer specifications.',
      '',
      'For ANY item, extract and verify:',
      '- All measurements and dimensions mentioned (screen size, weight capacity, paper width, etc.)',
      '- All performance specs (speed, resolution, capacity, output, frequency, wattage, etc.)',
      '- All version or model-specific claims (firmware, protocol version, format support, etc.)',
      '- All compatibility claims (connector types, media types, supported formats, etc.)',
      '- The model number itself — confirm it exists and matches the described item',
      '',
      'Search for this specific item and verify each claim against manufacturer documentation, spec sheets, product pages, or reliable technical sources.',
      '',
      'If a claim is correct: note it as verified.',
      'If a claim is wrong: note the correct value.',
      'If a claim cannot be confirmed: note it as unverified.',
      '',
      'Be thorough but focused — only check claims that are actually in the listing, do not add new specs.'
    ].join('\n');

    var user1 = [
      humanFactsPromptBlock(humanFacts),
      '',
      'Item: ' + (listing.title || ''),
      'Brand: ' + (brand || 'unknown'),
      'Model: ' + (model || 'unknown'),
      '',
      'TITLE TO VERIFY:',
      (listing.title || ''),
      '',
      'DESCRIPTION CLAIMS TO VERIFY (complete text — this is the entire description, not an extract):',
      descExcerpt,
      '',
      'ITEM SPECIFICS TO VERIFY:',
      specStr,
      '',
      'Search for this item and verify all factual claims above.'
    ].join('\n');

    // ── Call 1: extract + search (OpenRouter native web search, same tool as the buyer finder) ──
    callOpenRouter({
      model: geminiOpenRouterModel(false),
      thinking: GEMINI_THINKING_REASON,
      max_tokens: 2048,
      tools: [{ type: 'openrouter:web_search', parameters: { engine: 'native', max_results: 5, search_context_size: 'medium' } }],
      messages: [ { role:'system', content: sys1 }, { role:'user', content: user1 } ]
    }, function(e1, analysis){
      if(e1 || !analysis){ console.log('[SPEC] SKU ' + sku + ' verifier failed: ' + (e1 ? e1.message : 'empty search response')); callback(listing); return; }

      // ── Call 2: extract corrections into JSON (no web search) ──
      // Corrections are FIELD-LEVEL SURGICAL PATCHES only ({field, old, new}). Code enforces an
      // allowlist and rejects protected human facts + any full-description rewrite (rules below).
      var user2 = 'Based on this fact-check:\n' + analysis + '\n\nReturn ONLY this JSON:\n' + [
        '{',
        '  "verified_claims": ["list of claims confirmed correct"],',
        '  "corrections": [',
        '    { "field": "the manufacturer spec that is wrong (e.g. RAM, Screen Size, Print Speed, Resolution)", "old": "exactly what the listing currently says", "new": "the correct value", "source": "where you found it" }',
        '  ],',
        '  "unverified_claims": [',
        '    { "claim": "the spec or claim that could not be confirmed", "reason": "why it could not be verified" }',
        '  ],',
        '  "item_confirmed": true | false',
        '}',
        '',
        'Rules for corrections:',
        '- Only individual manufacturer SPECS (screen size, processor, RAM, storage, resolution, print speed, connectivity, ports, wattage, etc.).',
        '- NEVER return a rewritten description or a whole new description field.',
        '- NEVER correct: lot quantity, what is included/accessories, condition/grade, test results, brand, or model — those are human-observed and off-limits.',
        '- "old" must be the exact current text so it can be surgically replaced.',
        '',
        'item_confirmed = true means the item identity itself (model number, brand, item type) was confirmed to exist and match the listing. false means the item could not be found or does not match.',
        '',
        'Return only JSON, no other text.'
      ].join('\n');
      callOpenRouter({
        model: geminiOpenRouterModel(false), thinking: GEMINI_THINKING_EXTRACT, max_tokens: 1200,
        messages: [ { role:'system', content:'Extract the fact-check findings into JSON.' }, { role:'user', content: user2 } ]
      }, function(e2, jsonText){
        if(e2 || !jsonText){ console.log('[SPEC] SKU ' + sku + ' verifier failed: ' + (e2 ? e2.message : 'empty extraction')); callback(listing); return; }
        var parsed = parseGeminiJson(jsonText) || {};
        var corrections = Array.isArray(parsed.corrections) ? parsed.corrections : [];
        var unverified = Array.isArray(parsed.unverified_claims) ? parsed.unverified_claims : [];
        var verified = Array.isArray(parsed.verified_claims) ? parsed.verified_claims : [];
        // CODE-ENFORCED: apply only allowlisted, non-protected, surgical patches; reject the rest.
        var enforce = applySurgicalCorrections(sku, listing, corrections, humanFacts, 'SPEC');
        listing.spec_verifier = {
          corrections_made: enforce.applied,
          rejected: enforce.rejected,
          unverified_claims: unverified,
          verified_claims: verified,
          item_confirmed: (parsed.item_confirmed === true)
        };
        console.log('[SPEC] SKU ' + sku + ' verified — ' + enforce.applied.length + ' corrections, ' + enforce.rejected.length + ' rejected, ' + unverified.length + ' unverified claims');
        callback(listing);
      });
    });
  } catch(e){ console.log('[SPEC] SKU ' + sku + ' verifier failed: ' + e.message); callback(listing); }
}

// ── CHANGE 1: SINGLE GEMINI PIPELINE ──
// Generation now happens in processItem (Gemini Flash), which writes record.listing. This
// post-generation stage runs the Spec Verifier (web-search accuracy check)
// (photo vs listing), applying corrections to record.listing in place. Legacy dual-test records
// (record.gemini present but record.listing empty) fall back to record.gemini. Never blocks.
// All generation here runs on Gemini 3.5 Flash-Lite via OpenRouter (the Anthropic generator was removed).
function runDualPipeline(sku, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  var itemDir = path.join(DATA_DIR, 'items', String(sku));
  var lp = path.join(itemDir, 'listing.json');
  var record;
  try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); }
  catch(e){ console.log('[PIPELINE] SKU ' + sku + ' skipped (no listing.json)'); callback(); return; }
  if(!record){ callback(); return; }
  // Backward compat: if record.listing is empty but a dual-test gemini result exists, use gemini.
  if((!record.listing || !record.listing.title) && record.gemini && record.gemini.title){
    record.listing = record.listing || {};
    ['title','condition_box','description_html','avg_sold_price','price_low','price_high','suggested_price','accept_price','decline_price','item_specifics','is_lot','lot_quantity'].forEach(function(k){ if(record.gemini[k] !== undefined && record.listing[k] === undefined) record.listing[k] = record.gemini[k]; });
  }
  if(!record.listing){ callback(); return; }
  console.log('[PIPELINE] SKU ' + sku + ' using Gemini Flash single pipeline');

  // ONE shared human-facts ground-truth source, consumed by BOTH layers + the guard.
  var hf = record.human_facts || buildHumanFacts(record.meta, record.visionData);
  buildDualPhotoBlocksForRecord(record, itemDir, function(orBlocks){
    // Stage: Spec Verifier (web-search accuracy) — mutates record.listing in place (surgical only).
    verifySpecs(sku, record.listing, 'gemini', hf, function(){
      // Deterministic (non-AI) post-pipeline guards: quantity + text-conflict + omission/restore.
      // These still repair the listing in place; the AI Checker layer they used to report through
      // has been removed, so their findings are applied silently and never block publication.
      applyHumanFactGuards(sku, record.listing, hf, null);
      try { conditionPolicy.applyRecord(record); }
      catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' post-guard apply failed: ' + condErr.message); }
      (function(){
        // Re-read fresh and merge the corrected copy fields + reports (preserves scaffolding + any
        // concurrent user edits to shipping/category/etc).
        saveDualRecord(sku, function(rec){
          rec.listing = rec.listing || {};
          ['title','condition_box','description_html','item_specifics','avg_sold_price','price_low','price_high','suggested_price','accept_price','decline_price','lot_quantity','is_lot','spec_verifier'].forEach(function(k){ if(record.listing[k] !== undefined) rec.listing[k] = record.listing[k]; });
          rec.human_facts = hf;
          rec.single_pipeline = 'gemini';
        });
        try { loadListings(); } catch(e){}
        var spec = record.listing.spec_verifier || {};
        console.log('[PIPELINE] SKU ' + sku + ' complete — Spec: ' + ((spec.corrections_made && spec.corrections_made.length) ? (spec.corrections_made.length + ' fixed') : (spec.item_confirmed ? 'verified' : 'see report')));
        callback();
      })();
    });
  });
}

// ── COMPONENT 6 helper: regenerate a single pipeline's listing, then re-run its Checker ──
function regenerateListingPipeline(sku, pipeline, notes, callback){
  callback = typeof callback === 'function' ? callback : function(){};
  pipeline = (pipeline === 'gemini') ? 'gemini' : 'sonnet';
  var itemDir = path.join(DATA_DIR, 'items', String(sku));
  var lp = path.join(itemDir, 'listing.json');
  if(!fs.existsSync(lp)){ callback({success:false, error:'Listing not found for SKU ' + sku}); return; }

  if(pipeline === 'sonnet'){
    regenerateListing(sku, notes, function(result){
      if(!result || !result.success){ callback(result || {success:false, error:'Regeneration failed'}); return; }
      var rec; try { rec = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ result.pipeline = 'sonnet'; callback(result); return; }
      if(!rec.listing){ result.pipeline = 'sonnet'; callback(result); return; }
      var hf = rec.human_facts || buildHumanFacts(rec.meta, rec.visionData);
      buildDualPhotoBlocksForRecord(rec, itemDir, function(orBlocks){
        // Stage: Spec Verifier (was skipped entirely on this path) — mutates rec.listing in place.
        verifySpecs(sku, rec.listing, 'sonnet', hf, function(){
          // Deterministic guards operate on the DISPLAYED copy, so restored notes reach it.
          applyHumanFactGuards(sku, rec.listing, hf, null);
          (function(){
            var view = dualPipelineView(rec.listing, 'sonnet', 'complete');
            saveDualRecord(sku, function(r){
              r.listing = r.listing || {};
              ['title','condition_box','description_html','item_specifics','avg_sold_price','price_low','price_high','suggested_price','accept_price','decline_price','lot_quantity','is_lot','spec_verifier'].forEach(function(k){ if(rec.listing[k] !== undefined) r.listing[k] = rec.listing[k]; });
              r.human_facts = hf;
              r.sonnet = view;                  // keep the dual view in sync (backward compat)
              if(r.gemini) r.dual_pipeline = true;
            });
            try { loadListings(); } catch(e){}
            var rspec = rec.listing.spec_verifier || {};
            console.log('[REGEN] SKU ' + sku + ' sonnet complete — Spec: ' + ((rspec.corrections_made && rspec.corrections_made.length) ? (rspec.corrections_made.length + ' fixed') : (rspec.item_confirmed ? 'verified' : 'see report')));
            // Return the POST-verifier / POST-guard copy so the card updates to what was actually saved.
            result.pipeline = 'sonnet';
            result.title = rec.listing.title;
            result.condition_box = rec.listing.condition_box;
            result.description_html = rec.listing.description_html;
            callback(result);
          })();
        });
      });
    });
    return;
  }

  // Gemini regenerate.
  var record; try { record = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch(e){ callback({success:false, error:'Bad listing.json'}); return; }
  record._regenNotes = notes || '';
  buildDualPhotoBlocksForRecord(record, itemDir, function(orBlocks){
    generateListingGemini(sku, record, orBlocks, function(geminiListing){
      if(!geminiListing){
        saveDualRecord(sku, function(r){ r.gemini = dualPipelineView({}, 'gemini', 'failed'); });
        callback({success:false, error:'Gemini generation failed', pipeline:'gemini'});
        return;
      }
      var view = dualPipelineView(geminiListing, 'gemini', 'complete');
      var hf2 = record.human_facts || buildHumanFacts(record.meta, record.visionData);
      applyHumanFactGuards(sku, view, hf2, null);
      (function(){
        saveDualRecord(sku, function(r){ r.gemini = view; if(r.sonnet) r.dual_pipeline = true; });
        try { loadListings(); } catch(e){}
        callback({ success:true, pipeline:'gemini', title:view.title, condition_box:view.condition_box, description_html:view.description_html, suggested_price:view.suggested_price, accept_price:view.accept_price, decline_price:view.decline_price });
      })();
    });
  });
}

function processItem(item, callback) {
  var meta = item.meta;
  var itemDir = item.dir;
  var sku = meta.sku;
  var counted = countsFromItemText(meta);
  var quantity = counted.quantity;
  var isLot = counted.is_lot;
  var lotQty = counted.lot_quantity;
  meta.quantity = quantity;
  meta.is_lot = isLot;
  meta.lot_quantity = lotQty;

  // Load first photo for identification
  var photo1Path = path.join(itemDir, 'photo_1.jpg');
  if(!fs.existsSync(photo1Path)) {
    callback({sku:sku, meta:meta, error:'No photos found'});
    return;
  }

  var photo1B64 = fs.readFileSync(photo1Path).toString('base64');

  // Count photos on disk
  var photoCount = 0;
  while(fs.existsSync(path.join(itemDir, 'photo_'+(photoCount+1)+'.jpg'))) photoCount++;

  console.log('[BATCH] Processing SKU', sku, 'with', photoCount, 'photos (Sonnet)');

  var extractedWeight = meta.weight || null;

  // ── Step 1: identification ──
  function withVision(visionData){
    var itemName = visionData.item_name || 'Unknown item';
    var claudeGrade = visionData.claude_grade || null;

    // Grade conflict only when Claude proposes a different letter grade
    var gradeConflict = null;
    if(claudeGrade && meta.grade && String(claudeGrade).toUpperCase() !== String(meta.grade).toUpperCase()) {
      gradeConflict = {processor: meta.grade, claude: String(claudeGrade).toUpperCase()};
    }

    var customSku = String(meta.sku) + (meta.shelf ? '-' + meta.shelf : '');
    var weightNote = extractedWeight ? extractedWeight : (meta.weight || 'Not recorded');
    var gradeLabel = gradeConflict ? gradeConflict.claude+' (processor said '+gradeConflict.processor+')' : (meta.grade||'B');
    var isBroken = (meta.grade==='D' || meta.powerTest==='Fail');

    // Parts/repair (Feature 4)
    var idItem = meta.identified_item || {};
    var partsRepairDemand = !!idItem.parts_repair_demand;
    var partsRepairPrice = parseInt(idItem.parts_repair_price, 10) || 0;
    var isPartsRepair = (meta.grade==='D' || meta.powerTest==='Fail') && partsRepairDemand;

    // Change 4: prefer the eBay-confirmed category from the identifier step (findCompletedItems)
    var confirmedCategoryId = null;
    if (meta.identified_item && meta.identified_item.ebay_category_id && meta.identified_item.category_confirmed === true) {
      confirmedCategoryId = meta.identified_item.ebay_category_id;
      console.log('[LISTING] SKU', sku, '— using confirmed category', confirmedCategoryId, '(', meta.identified_item.ebay_category_name, ')');
    }

    // Shipping (Feature 3) — derived from the tier result when a weight was read,
    // otherwise the legacy estimator (unknown weight -> GA, flagged for manual entry).
    var shipInfo;
    if(meta.shipping_tier){
      var _t = meta.shipping_tier;
      shipInfo = { shipping_policy: shippingPolicyName(_t.shippingPolicyId), shipping_profile_id: String(_t.shippingPolicyId),
        listed_weight: _t.finalLbs, listed_weight_unit: 'lbs', box_dimensions: _t.boxSize, polymailer: false };
    } else {
      shipInfo = calcShipping(meta.weightOz, meta.dimensions, {});
    }
    if(meta.box_pick){
      shipInfo.box_dimensions = meta.box_pick.length + 'x' + meta.box_pick.width + 'x' + meta.box_pick.height;
      shipInfo.polymailer = meta.box_pick.box_name === 'Poly Mailer';
    }

    // Output photo ordering (Features 1 & 3): main first, testing photo at position 2,
    // remaining details after, weight photo excluded entirely.
    var weightIdx = meta.weightPhotoIndex || null;
    var mains = [];
    for(var mp=1; mp<=photoCount; mp++){ if(mp !== weightIdx) mains.push('photo_'+mp); }
    // FIX 1: testing photos (working proof) are merged into the listing photo set after the
    // first overview photo and before the remaining detail photos. They upload to eBay like
    // any listing photo; only the scale/weight photo is excluded.
    var outputPhotos = [];
    if(mains.length) outputPhotos.push(mains[0]);
    var _testStems = (meta.testingPhotos||[]).map(function(f){ return String(f).replace(/\.jpg$/i,''); });
    _testStems.forEach(function(s){ outputPhotos.push(s); });
    for(var mk=1; mk<mains.length; mk++) outputPhotos.push(mains[mk]);
    if(_testStems.length) console.log('[LISTING] SKU ' + sku + ' merged ' + _testStems.length + ' testing photos into listing photos');

    // Power test phrasing. Sealed / open-box items are not described as untested.
    var powerLabel;
    var packagingNotes = [meta.notes || '', meta.test_notes || '', (idItem && idItem.sealed) ? 'sealed' : ''].join(' ');
    var packaging = conditionPolicy.classifyNotes(packagingNotes);
    if(meta.powerTest === 'N/A' || meta.powerTest === 'NA') {
      powerLabel = packaging.sealed ? 'Factory sealed in original packaging'
        : (packaging.opened ? 'New, open box' : 'Not applicable');
    } else {
      powerLabel = meta.powerTest || 'Pass';
    }

    // CHANGE 2: warmer, buyer-focused system prompt (Quick Lister style)
    var gradeLetter = String(meta.grade || 'B').toUpperCase();
    var conditionLine = conditionPolicy.conditionPromptLine({ meta: meta, listing: { condition_id: meta.intake_condition_id || meta.condition_id } });
    var confirmedCatName = (confirmedCategoryId && meta.identified_item && meta.identified_item.ebay_category_name) ? meta.identified_item.ebay_category_name : (confirmedCategoryId ? ('ID ' + confirmedCategoryId) : '');
    var listingSystemPrompt = buildListingSystemPrompt();

    // CHANGE 4: structured, photo-primary user message. Detailed JSON-shaping instructions are pushed below.
    var sellerCond = (visionData.condition_notes && String(visionData.condition_notes).trim() && visionData.condition_notes !== 'See photos') ? visionData.condition_notes : ((meta.notes && String(meta.notes).trim()) ? meta.notes : 'None provided');
    var sellerTest = (meta.test_notes && String(meta.test_notes).trim()) ? meta.test_notes : 'None provided';
    var promptLines = [
      'Item identified as: '+itemName,
      'eBay Quantity: '+quantity+(isLot ? (' (one listing of a lot of '+lotQty+'; do NOT set available_quantity to '+lotQty+')') : (quantity > 1 ? ' (separately purchasable units — do NOT write "Lot of" in the title)' : ' (one unit)')),
      isLot ? ('Lot size: '+lotQty+'. Title must include "Lot of '+lotQty+'". Search lot comps for this count and return lot_comp_median. unit_median_price and avg_sold_price stay the ONE-unit median.') : 'Not a lot. lot_comp_median is 0. lot_quantity is 1.',
      conditionLine,
      'Category: '+(confirmedCatName || 'not yet confirmed — return the most specific eBay LEAF category_id'),
      'Seller condition notes: '+sellerCond,
      'Seller testing notes: '+sellerTest,
      '',
      'Look at the photos provided and generate a complete listing for this item. Use the photos as your primary source of truth for what the item is, what is included, and what condition it is in. Use the seller notes to add any details the photos may not show clearly.',
      '',
      'Search eBay sold listings for accurate current pricing for this exact item with these specifications. Return the listing JSON.',
      'Power Test: '+powerLabel
    ];

    // FIX 5: force the model to enumerate every visible accessory/cable/adapter/included item
    promptLines.push('Carefully examine ALL photos to identify every accessory, cable, adapter, power supply, remote, manual, or included item visible. List ALL included accessories explicitly in both the title (if space allows) and the description. If a power supply or adapter is visible in any photo, it MUST be mentioned as included. Do not miss accessories — buyers make purchase decisions based on what is included.');

    // Packaging words and an explicit processor grade decide the condition the copy must match.
    var batchDecision = conditionPolicy.resolveCondition({
      notes: packagingNotes,
      grade: gradeLetter,
      explicitGrade: meta.grade ? gradeLetter : '',
      partsSpoken: (meta.powerTest === 'Fail' || gradeLetter === 'D')
    });
    var savedCond = conditionPolicy.savedConditionId({ meta: meta });
    if(savedCond){
      promptLines.push(conditionPolicy.conditionPromptLine({ meta: meta, condition_override: { id: savedCond } }));
    } else if(batchDecision){
      promptLines.push('Condition hint from processor notes: this item should be described as "' + batchDecision.name + '" (eBay condition ' + batchDecision.id + '). Write the condition_box and description to match this exact condition — do not contradict it.');
    }
    if(batchDecision.pack && batchDecision.pack.sealed && batchDecision.id !== 7000){
      promptLines.push('The notes say this item is sealed or new old stock. Put the word Sealed in the title. Say factory sealed in the condition text. If the notes mention box wear, say the box has shelf wear. Do not say untested.');
    }

    if(isLot && lotQty > 1){
      promptLines.push('');
      promptLines.push('This is ONE lot of '+lotQty+' units. eBay Quantity is '+quantity+' (usually 1). Title MUST include "Lot of '+lotQty+'".');
      promptLines.push('Do not price the lot at the single-unit comp. Return unit_median_price (one unit) and lot_comp_median (real lot sales of this count, or 0). The server turns those into the listing price.');
      promptLines.push('Description must say the buyer receives '+lotQty+' units in this one purchase.');
    } else if(quantity > 1){
      promptLines.push('');
      promptLines.push('This listing has '+quantity+' identical units available. Each one is purchased separately. eBay Quantity is '+quantity+'.');
      promptLines.push('Do NOT put "Lot of" in the title. Price is PER UNIT — the buyer pays suggested_price once for one unit.');
      promptLines.push('Mention that '+quantity+' are available, naturally, in the description.');
    }

    if((meta.identified_item && (meta.identified_item.estimated_low||meta.identified_item.estimated_high))){
      promptLines.push('');
      promptLines.push('Pre-scan estimate (reference only): $'+(meta.identified_item.estimated_low||'?')+' - $'+(meta.identified_item.estimated_high||'?')+'. Verify with real eBay sold data.');
    }

    // Feature 7 — weight/shipping, category, new/unused language, parts/repair
    promptLines.push('');
    promptLines.push('Weight: ' + (meta.weight || 'not recorded'));
    promptLines.push('Shipping policy: ' + shipInfo.shipping_policy);
    promptLines.push('Listed weight: ' + (shipInfo.listed_weight != null ? shipInfo.listed_weight + ' ' + shipInfo.listed_weight_unit : 'to be confirmed'));
    promptLines.push('Box dimensions: ' + (shipInfo.box_dimensions || 'to be confirmed'));
    promptLines.push('Return the most specific eBay LEAF category ID for this item. Do not return parent/broad categories. Examples of correct leaf categories: 177 (PC Laptops), 9355 (Cell Phones), 182091 (Enterprise Network Switches), 80258 (IP/VoIP Business Phones), 14969 (Home Audio Equipment). Always use the most specific subcategory available. Include category_id in the JSON.');
    if(confirmedCategoryId){
      promptLines.push('Confirmed eBay category from completed sold listings: ' + (meta.identified_item.ebay_category_name || '') + ' (ID: ' + confirmedCategoryId + '). Use this exact category_id in your JSON response. Generate item_specifics appropriate for this category.');
    }
    promptLines.push('Title: include brand, model number, key descriptive terms, and a condition hint. Format: [Brand] [Model] [Type] [Key Feature] [Condition]. Example: "Cisco WS-C2960-24TT-L 24-Port Network Switch Used Working". Max 80 characters; front-load the most important search terms.');
    if(batchDecision.forbidUntested){
      promptLines.push('This item is NEW or NEW OTHER (sealed, new old stock, unused, or open box). NEVER use the words "untested", "not tested", or "no testing was performed", and do not write a Testing Notes section that says nothing was tested. Describe the packaging in plain words: factory sealed, box has shelf wear when the notes say the box is worn, or new open box.');
    }
    if(isPartsRepair){
      promptLines.push('This item FAILED testing but has parts/repair demand. Title MUST include "For Parts or Repair" or "As-Is". Use parts/repair pricing around $'+partsRepairPrice+'. Include a clear AS-IS banner in the description.');
    }
    promptLines.push('Return an item_specifics object with key-value pairs for common eBay item specifics for this item type. Include: Brand, Model, MPN (model number), Type, Compatible Brand (if applicable), Features, Color, Connectivity, Form Factor, and any other specifics relevant to this item category. Use exact values eBay accepts — no vague descriptions.');
    promptLines.push('Populate the REQUIRED item specifics for this item\'s category (use the best-matching list below):');
    promptLines.push('- Business phones (VoIP / desk phones): Brand, Model, MPN, Type, Compatible Brand, Number of Lines, Connectivity, Color, Condition');
    promptLines.push('- Network switches / routers: Brand, Model, MPN, Type, Number of Ports, Connectivity, Transfer Rate, Compatible Brand, Form Factor');
    promptLines.push('- Audio equipment: Brand, Model, MPN, Type, Connectivity, Color, Features, Compatible Brand');
    promptLines.push('- Video equipment: Brand, Model, MPN, Type, Resolution, Connectivity, Color, Compatible Brand');
    promptLines.push('- Business / Industrial electronics: Brand, Model, MPN, Type, Compatible Brand, Features, Color, Form Factor');
    promptLines.push('Every value must be SPECIFIC and ACCURATE for this exact item — never vague (e.g. use "8 Ports" not "Multiple", "Gigabit Ethernet" not "Fast"). Omit a field only if it genuinely does not apply.');
    promptLines.push('Each item specific VALUE must be 65 characters or less. Features MUST be returned as an array of individual short strings — NEVER a comma-separated string — with each feature a short phrase of at most 10 words. Example: "Features":["Noise Cancellation","Wireless","Magnetic Clip","App Control"]. Never exceed 65 characters in any single value.');
    promptLines.push('Include these fields in the JSON: shipping_policy, listed_weight, listed_weight_unit, box_dimensions, shipping_profile_id, polymailer, category_id, parts_repair, item_specifics.');

    promptLines.push('');
    promptLines.push('Search eBay sold listings and generate listing JSON.');

    // FIX 2: required-aspects fetch gates the listing-generation AI (see below)
    function runListingClaude(){
    var listingPrompt = promptLines.join('\n');
    // CHANGE 1 (Gemini single pipeline): new items are generated by Gemini Flash via OpenRouter.
    // MIGRATION: the Anthropic Sonnet generator has been removed entirely — every AI call in XRT now
    // runs on Gemini 3.5 Flash-Lite via OpenRouter. Photos are still compressed via
    // buildLocalPhotoBase64Blocks, then converted to OpenRouter image_url blocks.
    buildLocalPhotoBase64Blocks(itemDir, photoCount, weightIdx, meta.testingPhotos, sku, function(listingPhotoBlocks){
    var _orBlocks = toOpenRouterImageBlocks(listingPhotoBlocks);
    console.log('[PIPELINE] SKU ' + sku + ' using Gemini Flash single pipeline');
    console.log('[LISTING] SKU ' + sku + ' generating with ' + _orBlocks.length + ' photos (Gemini)');

    // ── Step 2: listing write via Gemini Flash (photos passed as base64 image_url blocks) ──
    callOpenRouter({
      model: geminiOpenRouterModel(false),
      thinking: GEMINI_THINKING_REASON,
      max_tokens: 4096,
      messages: [ { role:'system', content: listingSystemPrompt }, { role:'user', content: _orBlocks.concat([{ type:'text', text: listingPrompt }]) } ]
    }, function(gErr, gText) {
      // Synthesize a content-block-shaped response so the assembly code below stays unchanged.
      var resp2 = { content: [ { type:'text', text: (gText || '') } ] };
      // (The former Anthropic rate-limit guard was removed with the Sonnet layer; it could never fire
      // on a Gemini response. The queue's `rateLimited` pause/retry handling is left intact.)
      var listing = {};
      var listingText = resp2 ? extractText(resp2.content) : '';
      var parsedListing = extractFirstJson(listingText);
      if(parsedListing){
        listing = parsedListing;
      } else {
        listing = {title: itemName, condition_box: 'See photos', description_html: '<p>'+itemName+'</p>', avg_sold_price:0, custom_sku:customSku};
      }
      if(!listing.custom_sku) listing.custom_sku = customSku;

      // Attach authoritative shipping fields (server-computed — Features 3 & 7)
      listing.shipping_policy = shipInfo.shipping_policy;
      listing.shipping_profile_id = shipInfo.shipping_profile_id;
      listing.listed_weight = shipInfo.listed_weight;
      listing.listed_weight_unit = shipInfo.listed_weight_unit;
      listing.box_dimensions = shipInfo.box_dimensions;
      listing.polymailer = !!shipInfo.polymailer;
      if(meta.box_pick){
        listing.selected_box = meta.box_pick.box_name;
        listing.box_pick_path = meta.box_pick.path || '';
        listing.box_pick_label = meta.box_pick.path_label || '';
        listing.package_length = meta.box_pick.length;
        listing.package_width = meta.box_pick.width;
        listing.package_height = meta.box_pick.height;
        listing.package_dimensions = shipInfo.box_dimensions;
        meta.box_pick_path = meta.box_pick.path || '';
        meta.box_pick_label = meta.box_pick.path_label || '';
        meta.selected_box = meta.box_pick.box_name;
        delete meta.box_pick;
      }
      listing.category_id = parseInt(listing.category_id, 10) || 0;
      if(confirmedCategoryId){ listing.category_id = confirmedCategoryId; } // confirmed eBay category wins
      // eBay item specifics (Feature: auto-population) — ensure a plain object
      if(!listing.item_specifics || typeof listing.item_specifics !== 'object' || Array.isArray(listing.item_specifics)) listing.item_specifics = {};
      // FIX 3: serial number removed from listings entirely — strip any serial key the AI returned
      Object.keys(listing.item_specifics).forEach(function(k){ if(/^serial(\s|_)?(number|no\.?|#)?$/i.test(String(k).trim()) || /^s\/?n$/i.test(String(k).trim())){ delete listing.item_specifics[k]; } });
      // Seed Brand/Model/MPN from vision data when the model left them blank
      if(!listing.item_specifics.Brand && visionData.brand) listing.item_specifics.Brand = visionData.brand;
      if(!listing.item_specifics.Model && visionData.model) listing.item_specifics.Model = visionData.model;
      if(!listing.item_specifics.MPN && visionData.model) listing.item_specifics.MPN = visionData.model;
      listing.parts_repair = isPartsRepair || !!listing.parts_repair;
      if(isPartsRepair && partsRepairPrice > 0){
        listing.suggested_price = listing.suggested_price || partsRepairPrice;
        if(!/parts|as-?is|repair/i.test(listing.title || '')){
          listing.title = ((listing.title ? listing.title + ' ' : '') + '- For Parts or Repair').slice(0, 80);
        }
      }
      // FIX 1: guarantee a non-zero price seed so a listing never blocks eBay posting with $0
      // (manual-search items often come back without AI pricing). Prefer the AI's own price,
      // then the identifier estimate, then a safe manual fallback the user can edit before posting.
      var modelPriced = (parseFloat(listing.suggested_price) > 0) || (parseFloat(listing.avg_sold_price) > 0);
      listing.is_lot = isLot;
      listing.lot_quantity = isLot ? lotQty : 1;
      listing.quantity = quantity;
      listing.title = ensureLotInTitle(listing.title || itemName, isLot, lotQty);
      applyLotSpecific(listing.item_specifics, isLot, lotQty);
      if(isLot && lotQty > 1 && modelPriced) applyLotPrice(listing, lotQty);

      if(!(parseFloat(listing.suggested_price) > 0) && !(parseFloat(listing.avg_sold_price) > 0)){
        var _idi = meta.identified_item || {};
        var _lo = parseFloat(_idi.estimated_low) || 0;
        var _hi = parseFloat(_idi.estimated_high) || 0;
        var _src;
        if(_lo > 0 || _hi > 0){ if(!_lo) _lo = _hi; if(!_hi) _hi = _lo; _src = 'ebay_browse'; }
        else { _lo = 25; _hi = 75; _src = 'manual_fallback'; }
        var _mid = Math.round((_lo + _hi) / 2);
        listing.avg_sold_price = _mid;
        listing.suggested_price = _mid;
        if(!listing.price_low) listing.price_low = _lo;
        if(!listing.price_high) listing.price_high = _hi;
        if(!listing.accept_price) listing.accept_price = Math.round(_mid * 0.8);
        if(!listing.decline_price) listing.decline_price = Math.round(_mid * 0.6);
        console.log('[LISTING] SKU ' + sku + ' price seed: $' + _lo + '-$' + _hi + ' (source: ' + _src + ')');
        listing.price_is_fallback = (_src === 'manual_fallback');
      }

      // Operator picked the grade on the processor. A missing grade is not a choice.
      meta.grade_explicit = !!(meta.grade && /^[ABCD]$/i.test(String(meta.grade)));
      meta.parts_spoken = !!(meta.powerTest === 'Fail' || String(meta.grade || '').toUpperCase() === 'D');
      // Mark processed
      meta.processed = true;
      meta.processedAt = new Date().toISOString();
      fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(meta, null, 2));

      var avg = listing.avg_sold_price || 0;
      var result = {
        sku: sku,
        meta: meta,
        visionData: visionData,
        // Human ground truth captured at intake — outranks AI in both verification layers (single source).
        human_facts: buildHumanFacts(meta, visionData),
        listing: listing,
        gradeConflict: gradeConflict,
        weight: extractedWeight,
        quantity: quantity,
        photoCount: photoCount,
        outputPhotos: outputPhotos,
        dimensions: meta.dimensions || null,
        testingPhotos: meta.testingPhotos || [],
        weightPhotoIndex: weightIdx,
        scale_warning: !!meta.scale_warning,
        no_scale_detected: !!meta.no_scale_detected,
        entered_length: meta.entered_length != null ? meta.entered_length : null,
        entered_width: meta.entered_width != null ? meta.entered_width : null,
        entered_height: meta.entered_height != null ? meta.entered_height : null,
        entered_weight_lbs: meta.entered_weight_lbs != null ? meta.entered_weight_lbs : null,
        entered_weight_oz: meta.entered_weight_oz != null ? meta.entered_weight_oz : null,
        scale_lbs: meta.scale_lbs != null ? meta.scale_lbs : null,
        scale_oz: meta.scale_oz != null ? meta.scale_oz : null,
        noWeightFlag: !!meta.noWeightFlag,
        partsRepair: listing.parts_repair,
        partsRepairDemand: partsRepairDemand,
        shippingInfo: shipInfo,
        shipping_tier: meta.shipping_tier || null,
        belowThreshold: avg > 0 && avg < MIN_THRESHOLD,
        threshold: MIN_THRESHOLD,
        generatedAt: meta.processedAt
      };
      if(meta.intake_box && (parseFloat(meta.entered_weight_lbs) > 0 || parseFloat(meta.entered_weight_oz) > 0)){
        var packed = normalizeManualPackage({
          lbs: meta.entered_weight_lbs, oz: meta.entered_weight_oz,
          length: meta.intake_box.length, width: meta.intake_box.width, height: meta.intake_box.height
        });
        if(packed.ok && packed.value) result.manual_package = packed.value;
      }

      // Condition first, then sold comps, then the saved price. The write waits
      // on the comps lookup so the draft shows the grounded price.
      try {
        var condDecision = conditionPolicy.applyRecord(result, packagingNotes);
        var pickedCondition = conditionPolicy.parseIntakeCondition(meta.intake_condition_id);
        if(pickedCondition === 1500 && result.listing){
          var openedTitle = String(result.listing.title || '').replace(/\bSealed\b/gi, ' ').replace(/\s{2,}/g, ' ').replace(/\s+([,.;])/g, '$1').trim();
          result.listing.title = openedTitle;
          if(/\bsealed\b/i.test(String(result.listing.condition_box || '')) && !/\bopen/i.test(String(result.listing.condition_box || ''))){
            result.listing.condition_box = 'Opened. New other / open box.';
          }
        }
        if(pickedCondition) conditionPolicy.stampChosenCondition(result, pickedCondition, 'processor');
        console.log('[CONDITION] SKU ' + sku + ' ' + (condDecision ? condDecision.source : '?') + ' -> ' + (result.listing && result.listing.condition_id));
      } catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' batch apply failed: ' + condErr.message); }
      applySoldComps(result, function(){
        try { settleNewAiPrice(result, 'initial'); } catch(e){ console.log('[PRICE] SKU ' + sku + ' settle error: ' + e.message); }
        try { fs.writeFileSync(path.join(itemDir, 'listing.json'), JSON.stringify(result, null, 2)); }
        catch(e){ console.log('[LISTING] write error:', e.message); }
        scheduleListingAudit(sku);
        callback(result);
      });
    });
    });
    }
    // FIX 2: when a category is confirmed, fetch its REQUIRED item aspects and inject them
    // into the listing-generation prompt before calling the AI. Any failure -> proceed normally.
    if(confirmedCategoryId){
      getEbayToken(function(tErr, token){
        if(tErr || !token){ runListingClaude(); return; }
        getItemAspectsForCategory(confirmedCategoryId, token, function(_aErr, requiredAspects){
          if(requiredAspects && requiredAspects.length){
            promptLines.push('REQUIRED item specifics that MUST be included with valid values (eBay will reject without these): ' + requiredAspects.join(', ') + '. You MUST populate every field in this list. Do not leave any required specific empty or as "Unknown".');
          }
          runListingClaude();
        });
      });
    } else {
      runListingClaude();
    }
  }

  // Runs identification (pre-identified shortcut OR Sonnet vision), then withVision
  function runIdentify(){
    if(meta.identified_item && meta.identified_item.item_name){
      var idi = meta.identified_item;
      console.log('[BATCH] SKU', sku, 'using pre-identified item:', idi.item_name);
      withVision({
        item_name: idi.item_name,
        brand: idi.brand || '',
        model: idi.model || '',
        category: idi.category || '',
        serial_number: 'Not visible',
        condition_notes: 'See photos',
        claude_grade: null
      });
      return;
    }
    callGeminiVisionParts([
      { b64: photo1B64 },
      { text: 'You are an expert electronics appraiser creating eBay listings for an e-waste resale business. Examine this image and identify the item with precision. Return ONLY a JSON object, no markdown, with: item_name (full descriptive name with brand and model), brand, model, serial_number (if visible), category (eBay category path), claude_grade (your own assessment: A=like new, B=normal used, C=heavy wear, D=parts/untested), condition_notes (honest description of what you observe).' }
    ], 1024, function(err1, resp1) {
      var visionData = {};
      if(!err1 && resp1){
        var vt = extractText(resp1.content);
        visionData = extractFirstJson(vt) || {item_name: (vt||'').trim().slice(0,100) || 'Unknown item SKU '+sku};
      } else {
        visionData = {item_name: 'Unknown item SKU '+sku};
      }
      withVision(visionData);
    });
  }

  // FIX 1: the scale photo is always captured LAST. Sending all 12+ photos caused the scale
  // to be missed, so send ONLY the last photo for scale OCR. The last photo is always excluded
  // from eBay upload (weight photo) whether or not a reading was found.
  var lastIdx = photoCount;
  var scalePhotoB64 = [];
  if(lastIdx > 0){
    try { scalePhotoB64.push(fs.readFileSync(path.join(itemDir,'photo_'+lastIdx+'.jpg')).toString('base64')); } catch(e){}
    console.log('[WEIGHT] SKU ' + sku + ' reading scale from last photo (photo ' + lastIdx + ')');
  }

  // Step 0: detect weight + dimensions from the last photo, then identify + write listing
  detectWeightAndDims(scalePhotoB64, function(winfo){
    // MIGRATION GATE: a reading the misread detector flagged (lbs=0 with oz>32, or oz>15 with lbs>0)
    // is NOT allowed to set a shipping tier on its own. It is surfaced for manual confirmation on the
    // listings page instead — the raw numbers are still shown, but the tier/policy stay unset so a bad
    // OCR can never silently pick a shipping tier. Cleared as soon as the weight is confirmed/edited.
    var _suspectRead = !!(winfo && winfo.scale_warning);
    // store weight natively as lbs/oz and run calculateShippingTier (never total oz)
    if(winfo && winfo.lbs !== null && winfo.lbs !== undefined && (winfo.lbs > 0 || winfo.oz > 0) && !_suspectRead){
      meta.dimensions = winfo.dimensions || null;
      var tier = calculateShippingTier(winfo.lbs, winfo.oz, sku);
      meta.weightLbs = tier.rawLbs;
      meta.weightOzPart = tier.rawOz;
      meta.weight = tier.rawLbs + 'lb ' + tier.rawOz + 'oz';
      extractedWeight = meta.weight;
      meta.shipping_tier = tier;
      meta.noWeightFlag = false;
      console.log('[WEIGHT] SKU ' + sku + ' scale reading: ' + tier.rawLbs + 'lb ' + tier.rawOz + 'oz (confidence: ' + (winfo.confidence || '?') + ')');
    } else if(_suspectRead){
      // Keep the raw numbers visible for the human check, but do not derive a tier from them.
      meta.dimensions = (winfo && winfo.dimensions) ? winfo.dimensions : null;
      meta.weightLbs = (winfo.lbs === null || winfo.lbs === undefined) ? null : winfo.lbs;
      meta.weightOzPart = (winfo.oz === null || winfo.oz === undefined) ? null : winfo.oz;
      meta.weight = null;
      meta.shipping_tier = null;
      meta.noWeightFlag = true;
      console.log('[WEIGHT] SKU ' + sku + ' scale read looks wrong (' + winfo.lbs + 'lb ' + winfo.oz + 'oz) — tier NOT set, flagged for manual confirmation');
    } else {
      meta.dimensions = (winfo && winfo.dimensions) ? winfo.dimensions : null;
      meta.shipping_tier = null;
      meta.noWeightFlag = true;
      console.log('[WEIGHT] SKU ' + sku + ' no scale reading — flagged for manual entry');
    }
    // FIX 3: store the scale misread warning flag so the listings page can surface it
    meta.scale_warning = !!(winfo && winfo.scale_warning);
    if(winfo && ((parseFloat(winfo.lbs) || 0) > 0 || (parseFloat(winfo.oz) || 0) > 0)){
      meta.scale_lbs = winfo.lbs;
      meta.scale_oz = winfo.oz;
    }
    // Rule 21 default: the last photo is the scale (excluded from AI + eBay upload — rules 26/27).
    // Feature 6: if the OCR says the last photo is NOT a scale, do NOT strip it — keep it in the
    // listing/eBay set and flag the weight as unverified so Kendall can confirm.
    var _sp = resolveScalePhoto(lastIdx, winfo ? winfo.is_scale_photo : true);
    meta.weightPhotoIndex = _sp.weightPhotoIndex;
    meta.no_scale_detected = _sp.no_scale_detected;
    if(_sp.no_scale_detected){ console.log('[SCALE] SKU ' + sku + ' last photo is NOT a scale — kept in the listing (weight unverified)'); }
    if(!meta.dimensions) meta.dimsFlag = true;
    // A weight typed at intake wins over the scale photo. A measured size
    // replaces the weight-band box with the smallest stock box that fits.
    if(meta.intake_weight && (parseFloat(meta.entered_weight_lbs) > 0 || parseFloat(meta.entered_weight_oz) > 0)){
      var intakeTier = calculateShippingTier(meta.entered_weight_lbs || 0, meta.entered_weight_oz || 0, sku);
      meta.shipping_tier = intakeTier;
      meta.weightLbs = intakeTier.rawLbs;
      meta.weightOzPart = intakeTier.rawOz;
      meta.weight = intakeTier.rawLbs + 'lb ' + intakeTier.rawOz + 'oz';
      meta.noWeightFlag = false;
      meta.scale_warning = false;
      extractedWeight = meta.weight;
    }
    var measuredPick = null;
    if(meta.shipping_tier){
      measuredPick = applyMeasuredBox(meta.shipping_tier, { length: meta.entered_length, width: meta.entered_width, height: meta.entered_height });
    } else if((parseFloat(meta.entered_length) > 0) && (parseFloat(meta.entered_width) > 0) && (parseFloat(meta.entered_height) > 0)){
      measuredPick = selectBestBox(0, { item_length: meta.entered_length, item_width: meta.entered_width, item_height: meta.entered_height });
    }
    meta.box_pick = measuredPick;
    runIdentify();
  });
}

// ── ITEM SPECIFICS PRE-FLIGHT RESOLUTION + UNIVERSAL VALUE SANITIZER (Error 240 / missing-aspects prevention) ──
// Static fallback required-aspect map for well-known categories, keyed by eBay category ID (string).
// This is a BEST-EFFORT head start applied before the real eBay category is even known (voice intake,
// pre-resolution) — createEbayListing's pre-flight gate re-checks the TRUE required list from the
// Taxonomy API (getItemAspectsForCategory) right before AddItem, which is the authoritative source.
// A plain string is a single required aspect name; a nested array is an OR-group — any ONE of the
// alternatives satisfies the requirement (e.g. Storage Type / SSD Capacity / Hard Drive Capacity).
var CATEGORY_REQUIRED_ASPECTS = {
  '177': ['Brand', 'Model', 'Type', 'Screen Size', 'Processor', 'RAM Size', ['Storage Type', 'SSD Capacity', 'Hard Drive Capacity']]
};
// Known-model fallback specs — used only when nothing else (AI extraction, photos) already supplied a
// value. Keyed by a model substring matched case-insensitively against item_specifics.Model.
var KNOWN_MODEL_SPECS = {
  'CF-31': { 'Screen Size': '13.1 in', 'Processor': 'Intel Core i5' },
  'CF-52': { 'Screen Size': '15.4 in', 'Processor': 'Intel Core 2 Duo' }
};
function lookupKnownModelSpecs(modelValue){
  var m = String(modelValue || '').toUpperCase();
  if(!m) return null;
  var keys = Object.keys(KNOWN_MODEL_SPECS);
  for(var i = 0; i < keys.length; i++){ if(m.indexOf(keys[i]) >= 0) return KNOWN_MODEL_SPECS[keys[i]]; }
  return null;
}
// Generic last-resort fallback values, so a required aspect is NEVER left blank even with no
// known-model match. "See Description" is used for spec-shaped fields (accurate specs are in the
// condition/description text); "Not Specified"/"None" for identity/component fields.
var GENERIC_SPEC_FALLBACKS = {
  'screen size': 'See Description', 'processor': 'See Description', 'ram size': 'See Description',
  'storage type': 'None', 'ssd capacity': 'Not Specified', 'hard drive capacity': 'Not Specified',
  'type': 'Not Specified', 'model': 'Not Specified', 'brand': 'Unbranded'
};
// Ensures every required aspect (or, for an OR-group entry, at least one alternative) has a non-empty
// value in specifics — auto-filling from known-model knowledge first, then a safe generic fallback —
// so publish is NEVER blocked on a missing required field. Mutates specifics in place and returns it.
// context: {model, isLot} — for a multi-unit lot, skip the per-unit known-model guess (a single
// screen size/processor may not apply to every unit) and go straight to "See Description".
function autoFillRequiredSpecifics(specifics, requiredNames, context){
  specifics = specifics || {};
  context = context || {};
  var haveLower = {};
  Object.keys(specifics).forEach(function(k){
    var v = specifics[k];
    var has = Array.isArray(v) ? v.join('').trim() : String(v == null ? '' : v).trim();
    if(has) haveLower[String(k).toLowerCase()] = true;
  });
  var known = context.isLot ? null : lookupKnownModelSpecs(context.model || specifics.Model);
  (requiredNames || []).forEach(function(entry){
    var names = Array.isArray(entry) ? entry : [entry];
    var satisfied = names.some(function(n){ return haveLower[String(n).toLowerCase()]; });
    if(satisfied) return;
    var primary = names[0];
    var fillValue = (known && known[primary]) || (context.isLot ? 'See Description' : null) || GENERIC_SPEC_FALLBACKS[String(primary).toLowerCase()] || 'Not Specified';
    specifics[primary] = fillValue;
    haveLower[String(primary).toLowerCase()] = true;
    console.log('[SPECIFICS] auto-filled required aspect "' + primary + '" = "' + fillValue + '"' + (known && known[primary] ? ' (known-model)' : ' (generic fallback)'));
  });
  return specifics;
}
// UNIVERSAL VALUE SANITIZER (prevents Error 240): eBay rejects an item-specific VALUE that isn't a
// clean controlled-vocabulary string — a compound descriptive phrase like "HDD (Not Included)" fails
// aspect validation even though "HDD" alone is a perfectly valid Storage Type. Strips a trailing
// "(Not Included/Missing/N/A/None)" annotation and keeps the real value; the "not included" fact
// belongs in the condition/description text, not a structured aspect. Not storage-specific — applies
// to any field with this pattern (Battery, Charger, Operating System, etc.).
function sanitizeSpecificValue(name, value){
  var v = String(value == null ? '' : value).trim();
  if(!v) return v;
  var n = String(name || '').trim().toLowerCase();
  var m = v.match(/^(.*?)\s*\((?:not included|not installed|missing|n\/a|none)\)\s*$/i);
  if(m){
    var base = m[1].trim();
    if(base) return base; // "HDD (Not Included)" -> "HDD" (accurate type; availability lives in the description)
    return n === 'operating system' ? 'Not Included' : 'None'; // bare "(Not Included)" with nothing before it
  }
  if(/^not (included|installed)$/i.test(v)) return n === 'operating system' ? 'Not Included' : 'None';
  return v;
}
// Strips XML-illegal control characters (a stray byte from a garbled voice transcript or OCR pass
// would otherwise produce genuinely invalid XML even after entity-escaping) — keeps tab/LF/CR.
function stripIllegalXmlChars(s){
  return String(s == null ? '' : s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
// Listings-page description editor (Feature: collapsible/contenteditable description) now renders
// description_html as live, parsed HTML in a contenteditable div instead of inert textarea text —
// strip anything that could execute as script before it ever reaches the browser or gets saved back.
function sanitizeHtmlForEditableDisplay(html){
  var s = String(html == null ? '' : html);
  s = s.replace(/<script[\s\S]*?<\/script\s*>/gi, '');
  s = s.replace(/<iframe[\s\S]*?<\/iframe\s*>/gi, '');
  s = s.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2');
  return s;
}
// Feature: Schedule Listing — the server (Render) runs in UTC, so a plain toLocaleString() on a
// stored UTC ISO timestamp showed the wrong clock time (e.g. a 2pm Pacific schedule read back as
// 9pm). The business is physically in Clovis, CA, so every schedule-time display is pinned to
// America/Los_Angeles regardless of what timezone the server process itself runs in.
function formatPacific(iso){
  if(!iso) return '?';
  var d = new Date(iso);
  if(isNaN(d.getTime())) return '?';
  return d.toLocaleString('en-US', {timeZone:'America/Los_Angeles', dateStyle:'medium', timeStyle:'short'});
}
// eBay's Links Policy prohibits any hyperlink/citation/source-reference in a listing — a confirmed,
// real Error 240 trigger. A Google-Search-grounded AI response (generateVoiceListingAI's :online
// call, or the main pipeline's) can cite its sources as markdown links directly inside the generated
// HTML, e.g. "[officedepot.com](https://...)". VERIFIED LIVE against SKU 2647: de-linking these and
// keeping just the anchor text ("officedepot.com" as plain text) still triggered Error 240 — eBay's
// filter also flags plain-text mentions of other retail/competitor site names, not only clickable
// links. So the whole citation (anchor text AND url) is dropped entirely, including its leading
// separator, rather than de-linked — never drops the surrounding sentence, just the citation itself.
// SECOND ROOT CAUSE, also confirmed live on SKU 2647: a record already partially cleaned by an
// earlier version of this function (markdown brackets/URL stripped, bare domain name kept as anchor
// text) has NO markdown-link syntax left to match — the first regex alone can never touch it. A
// second pass below catches a trailing run of bare "word.tld"-shaped citation tokens even with no
// brackets/URL at all, so an already-mangled stored record gets fully cleaned too, not just fresh
// AI output.
function stripExternalLinks(s){
  var v = String(s == null ? '' : s);
  v = v.replace(/\s*,?\s*\[[^\]\[]*\]\(https?:\/\/[^\s)]+\)/gi, '');
  v = v.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '');
  v = v.replace(/https?:\/\/\S+/gi, '');
  // Bare leftover domain-name citation debris (no link syntax at all) — e.g. "officedepot.com,
  // newegg.com, barcodediscount.com" trailing a sentence right before a tag or end of string.
  var domainToken = '\\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.(?:com|net|org|io|co|us|biz|info)\\b';
  v = v.replace(new RegExp('\\s*,?\\s*' + domainToken + '(?:\\s*,\\s*' + domainToken + ')*\\s*(?=<|$)', 'gi'), '');
  v = v.replace(/[ \t]{2,}/g, ' '); // collapse whitespace left behind by a removed citation
  return v;
}
// Cleans a listing record's title/condition/description/item_specifics in place: strips illegal XML
// control characters, removes external links/citations, and normalizes item_specifics values via
// sanitizeSpecificValue. Called once the record is assembled (voice intake) and again right before
// publish (createEbayListing), so what's STORED and shown on /api/listings is already clean, not
// just what's sent to eBay at the last second.
function sanitizeListingData(record){
  if(!record || !record.listing) return record;
  var listing = record.listing;
  var stripStickers = require('./xrt-pricing').stripInventoryStickers;
  if(listing.title) listing.title = stripStickers(stripIllegalXmlChars(stripExternalLinks(listing.title))).trim();
  if(listing.condition_box) listing.condition_box = stripStickers(stripIllegalXmlChars(stripExternalLinks(listing.condition_box)));
  if(listing.description_html) listing.description_html = stripStickers(stripIllegalXmlChars(stripExternalLinks(listing.description_html)));
  if(listing.item_specifics && typeof listing.item_specifics === 'object'){
    Object.keys(listing.item_specifics).forEach(function(k){
      var v = listing.item_specifics[k];
      if(Array.isArray(v)) listing.item_specifics[k] = v.map(function(x){ return stripIllegalXmlChars(stripExternalLinks(sanitizeSpecificValue(k, x))); });
      else listing.item_specifics[k] = stripIllegalXmlChars(stripExternalLinks(sanitizeSpecificValue(k, v)));
    });
  }
  return record;
}

// ── eBay TRADING API (AddItem) — creates a live FixedPriceItem listing ──
function xmlEscape(s){
  return String(s == null ? '' : s)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
// Make a string safe to embed inside a CDATA section by breaking any "]]>" sequence
function cdataSafe(s){ return String(s == null ? '' : s).replace(/]]>/g, ']]]]><![CDATA[>'); }
function parseXmlTag(xml, tag){
  if(!xml) return null;
  var m = xml.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>'));
  return m ? m[1] : null;
}
function parseXmlAll(xml, tag){
  if(!xml) return [];
  var re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'g');
  var out = [], m;
  while((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}
// Parse eBay XML <Errors> blocks into human-readable messages
function parseEbayErrors(xml){
  return parseXmlAll(xml || '', 'Errors').map(function(e){
    var msg = parseXmlTag(e, 'LongMessage') || parseXmlTag(e, 'ShortMessage') || 'Unknown error';
    var code = parseXmlTag(e, 'ErrorCode') || '';
    return (code ? ('[' + code + '] ') : '') + msg;
  });
}
function ebayErrorCodes(xml){ return parseXmlAll(xml || '', 'ErrorCode'); }

// POST an XML body to the Trading API (api.dll).
// The Trading API requires the auth token INSIDE the XML body (RequesterCredentials),
// not just in the Authorization header — otherwise it returns error 930. We inject it
// right after the opening <...Request> element for every Trading call.
function ebayTradingCall(callName, xmlBody, token, callback){
  var stopped = tradingUsage.currentHalt(Date.now());
  if(stopped && callName !== 'GetApiAccessRules'){
    callback(stopped, 0, '');
    return;
  }
  tradingUsage.noteCall(callName);
  var creds = '<RequesterCredentials><eBayAuthToken>' + xmlEscape(token) + '</eBayAuthToken></RequesterCredentials>';
  if(xmlBody.indexOf('<RequesterCredentials>') === -1){
    xmlBody = xmlBody.replace(/(<[A-Za-z]+Request\b[^>]*>)/, '$1' + creds);
  }
  var options = {
    hostname: EBAY_BASE.replace('https://', ''),
    path: '/ws/api.dll',
    method: 'POST',
    headers: {
      'X-EBAY-API-CALL-NAME': callName,
      'X-EBAY-API-SITEID': '0',
      'X-EBAY-API-APP-NAME': EBAY_APP_ID,
      'X-EBAY-API-DEV-NAME': EBAY_DEV_ID,
      'X-EBAY-API-CERT-NAME': EBAY_CERT_ID,
      'X-EBAY-API-COMPATIBILITY-LEVEL': '967',
      'Content-Type': 'text/xml',
      'Authorization': 'Bearer ' + token,
      'Content-Length': Buffer.byteLength(xmlBody)
    }
  };
  var finished = false;
  function done(err, status, data){
    if(finished) return;
    finished = true;
    var limit = tradingUsage.asLimit(err, data);
    if(limit){
      tradingUsage.trip(limit);
      console.log('[TRADING] ' + callName + ' usage limit ' + limit.code + ' resets ' + limit.resetAt);
      callback(limit, status, data);
      return;
    }
    callback(err, status, data);
  }
  var req = https.request(options, function(res){
    var data = ''; res.on('data', function(c){ data += c; });
    res.on('end', function(){ done(null, res.statusCode, data); });
  });
  if(typeof req.setTimeout === 'function') req.setTimeout(45000, function(){ req.destroy(); done(new Error('eBay took too long')); });
  req.on('error', function(e){ done(e); });
  req.write(xmlBody); req.end();
}

// Flat shipping cost estimated from the listing's calculated listed weight
function estimateShipCost(listing){
  var w = parseFloat(listing.listed_weight) || 0;
  var unit = String(listing.listed_weight_unit || 'oz').toLowerCase();
  var lbs = unit === 'lbs' ? w : (w / 16);
  var cost = 8 + Math.max(0, lbs) * 0.8; // $8 base + $0.80/lb
  return (Math.round(cost * 100) / 100).toFixed(2);
}

// ItemSpecifics XML — name <=65, each value <=65, long values split on commas
function buildItemSpecificsXml(spec){
  spec = spec || {};
  var aspects = {};
  Object.keys(spec).forEach(function(k){
    var v = spec[k];
    if(v === null || v === undefined || v === '') return;
    // FIX 3: never send serial number as an item specific (handles older records too)
    var kt = String(k).trim();
    if(/^serial(\s|_)?(number|no\.?|#)?$/i.test(kt) || /^s\/?n$/i.test(kt)) return;
    // Universal Value Sanitizer (Error 240 prevention): strip "(Not Included)"-style compound
    // phrases and any external link/citation down to a clean value before this reaches eBay's XML.
    aspects[k] = Array.isArray(v) ? v.map(function(x){ return stripExternalLinks(sanitizeSpecificValue(k, x)); }) : [stripExternalLinks(sanitizeSpecificValue(k, v))];
  });
  aspects = trimAspects(aspects); // splits on commas + spaces, 65-char cap, dedupes
  var keys = Object.keys(aspects);
  if(!keys.length) return '';
  var xml = '<ItemSpecifics>';
  keys.forEach(function(k){
    xml += '<NameValueList><Name>' + xmlEscape(String(k).slice(0,65)) + '</Name>';
    aspects[k].forEach(function(v){ xml += '<Value>' + xmlEscape(String(v).slice(0,65)) + '</Value>'; });
    xml += '</NameValueList>';
  });
  return xml + '</ItemSpecifics>';
}

// Build the AddItem XML. opts: {categoryId, conditionId, pictureUrls}
function buildAddItemXml(record, opts){
  opts = opts || {};
  var listing = record.listing || {};
  var meta = record.meta || {};
  var sku = record.sku;
  // Universal Error 240 safety net: strip external links/citations here too, regardless of whether
  // sanitizeListingData already ran upstream for this record's pipeline — every AddItem/Revise call
  // goes through this one function, so this guarantees no pipeline can slip a link past it.
  var title = String(stripExternalLinks(listing.title || ('SKU ' + sku)));
  try {
    if(/\bsealed\b/i.test(title)) title = require('./xrt-condition').capTitle(title, 'Sealed');
  } catch(capErr){}
  title = title.slice(0, 80); // truncate title to 80
  var descHtml = stripExternalLinks(listing.description_html || listing.condition_box || ('<p>' + xmlEscape(title) + '</p>'));
  var categoryId = opts.categoryId || listing.category_id || 293;
  var price = listing.suggested_price || listing.avg_sold_price || 0;
  // opts.conditionId is the publish decision (keyword or grade). A stored condition_id is next,
  // so a sealed/open-box choice survives when the category list was missing. Otherwise the
  // grade map.
  var storedCond = parseInt(listing.condition_id || record.condition_id, 10);
  var rawCond = opts.conditionId || (storedCond > 0 ? storedCond : null);
  var condId = 0;
  try { condId = require('./xrt-condition').kendallConditionId(rawCond); } catch(condClampErr){ condId = 0; }
  if(!condId) condId = conditionIdForCategory(meta.grade, categoryId, listing.parts_repair, opts.validConditions || record.ebay_valid_conditions);
  var condFallback = 'Used. used, tested. See photos.';
  try {
    var condTail = 'See photos.';
    if(require('./xrt-condition').savedConditionId(record) !== 7000) condTail = 'used, tested. See photos.';
    condFallback = require('./xrt-condition').fallbackConditionSentence(record, condTail);
  } catch(condFallbackErr){}
  var condDesc = stripExternalLinks((listing.condition_box && listing.condition_box.trim()) ? listing.condition_box : condFallback);
  try {
    var condMod = require('./xrt-condition');
    var condCheck = condMod.resolveCondition({
      notes: [(meta && meta.voice_transcript) || '', (meta && meta.notes) || '', (meta && meta.test_notes) || ''].join('\n'),
      grade: meta && meta.grade,
      explicitGrade: (meta && meta.grade_explicit) ? meta.grade : '',
      partsSpoken: !!(meta && (meta.parts_spoken || meta.powerTest === 'Fail'))
    });
    var sentCond = parseInt(opts.conditionId, 10) || storedCond;
    var newSent = sentCond === 1000 || sentCond === 1500;
    var sealedNotes = !!(condCheck.pack && condCheck.pack.sealed && !condCheck.pack.opened);
    if(condCheck.forbidUntested || newSent){
      title = condMod.stripUntested(title);
      condDesc = condMod.stripUntested(condDesc);
      descHtml = condMod.stripUntestedHtml(descHtml);
      if(sealedNotes && !/\bsealed\b/i.test(title)) title = condMod.ensureSealedTitle(title, condCheck.pack);
    }
    // As-is items lead the condition description with the as-is sentence.
    // Only for the request being built; the saved draft is not rewritten here.
    if(!(sealedNotes && sentCond === 1000) && condMod.isAsIsRecord(record)){
      condDesc = condMod.leadAsIsText(condDesc);
      descHtml = condMod.leadAsIsHtml(descHtml);
    }
    // Working line in the condition description when notes or the prior listing
    // say the item was tested and works. Request only; saved draft not rewritten.
    var workListing = { title: title, condition_box: condDesc, condition_id: sentCond };
    condMod.applyWorkingLine(workListing, { id: sentCond }, record);
    condDesc = workListing.condition_box;
  } catch(wordErr){}
  var desc = cdataSafe(descHtml);
  // FIX 4: quantity may be set on the listing record (PATCH /api/listings/:sku) or meta
  var qty = parseInt(listing.quantity || record.quantity || meta.quantity || 1, 10) || 1;
  if(qty < 1) qty = 1;
  var customSku = listing.custom_sku || String(sku);
  var shipCost = estimateShipCost(listing);
  // Weight and box are the same numbers the listing card shows (effectivePackage).
  // A saved actual package wins. Otherwise the stored tier box wins. Box text is
  // parsed so 20X16X11 and "20x16x11 (from 20x16x15)" are not dropped.
  var tier = record.shipping_tier || null;
  var pkg = effectivePackage(record);
  var wLbs = pkg.lbs == null ? 0 : pkg.lbs;
  var wOz = pkg.oz == null ? 0 : pkg.oz;
  var dimXml = '';
  var mpPolicyId = (pkg.manual && pkg.policyId) ? pkg.policyId : null;
  if(pkg.length > 0 && pkg.width > 0 && pkg.height > 0){
    dimXml = '<PackageDepth unit="inches">' + xmlEscape(String(pkg.height)) + '</PackageDepth>'
           + '<PackageLength unit="inches">' + xmlEscape(String(pkg.length)) + '</PackageLength>'
           + '<PackageWidth unit="inches">' + xmlEscape(String(pkg.width)) + '</PackageWidth>';
    console.log('[EBAY] SKU ' + sku + (pkg.manual ? ' MANUAL package: ' : ' package: ') + wLbs + 'lb ' + wOz + 'oz, ' + pkg.boxSize + 'in');
  } else if(pkg.boxError){
    console.log('[EBAY] SKU ' + sku + ' box was not sent: ' + pkg.boxError);
  } else {
    var dims = record.dimensions || meta.dimensions || (listing && listing.dimensions) || null;
    var dimL = dims && (dims.l || dims.length), dimW = dims && (dims.w || dims.width), dimH = dims && (dims.h || dims.height);
    if(dimL || dimW || dimH){
      if(dimH) dimXml += '<PackageDepth unit="inches">' + xmlEscape(dimH) + '</PackageDepth>';
      if(dimL) dimXml += '<PackageLength unit="inches">' + xmlEscape(dimL) + '</PackageLength>';
      if(dimW) dimXml += '<PackageWidth unit="inches">' + xmlEscape(dimW) + '</PackageWidth>';
    }
    console.log('[EBAY] SKU ' + sku + ' weight: ' + wLbs + 'lb ' + wOz + 'oz');
  }
  var packageXml = '<ShippingPackageDetails>'
    + '<WeightMajor unit="lbs">' + wLbs + '</WeightMajor>'
    + '<WeightMinor unit="oz">' + wOz + '</WeightMinor>'
    + dimXml
    + '<ShippingIrregular>false</ShippingIrregular>'
    + '</ShippingPackageDetails>';
  var picXml = (opts.pictureUrls && opts.pictureUrls.length)
    ? '<PictureDetails>' + opts.pictureUrls.map(function(u){ return '<PictureURL>' + xmlEscape(u) + '</PictureURL>'; }).join('') + '</PictureDetails>'
    : '';
  // Business policies (SellerProfiles) when available — required when the seller has
  // opted into business policies (error 21919456). Otherwise use legacy shipping/return.
  // The profile follows the ConditionID this request submits (condId), which is also
  // what an override arrives as. 7000 and grade D use RETURN_PROFILE_NO_RETURNS
  // (272360861015, AS IS No Returns). Every other condition uses RETURN_PROFILE_30_DAY
  // (272360797015, Free 30 Day Returns). List, Schedule, duplicate-SKU revise, and
  // the refresh poster all build their XML here.
  var gradeVal = String(record.grade || listing.grade || meta.grade || '').toUpperCase();
  var returnId = require('./xrt-condition').returnProfileIdFor(condId, gradeVal);
  console.log('[EBAY] SKU ' + sku + ' condition ' + condId + ' grade ' + (gradeVal || '?') + ' → return policy ' + returnId);
  var policies = opts.policies;
  var shippingBlock;
  if(policies && policies.fulfillment_id && policies.payment_id && policies.return_id){
    var shipId = mpPolicyId ? String(mpPolicyId)
      : ((tier && tier.shippingPolicyId) ? String(tier.shippingPolicyId)
      : ((policies.shipping_map && policies.shipping_map[listing.shipping_policy]) || policies.fulfillment_id));
    if(mpPolicyId){
      console.log('[EBAY] SKU ' + sku + ' MANUAL package weight ' + wLbs + 'lb ' + wOz + 'oz -> shipping policy '
        + mpPolicyId + ' (' + shippingPolicyName(mpPolicyId) + ')'
        + ((tier && tier.shippingPolicyId && String(tier.shippingPolicyId) !== String(mpPolicyId))
            ? ' — overriding automatic tier policy ' + tier.shippingPolicyId + ' (' + shippingPolicyName(tier.shippingPolicyId) + ')' : ''));
    }
    shippingBlock = '<SellerProfiles>'
      + '<SellerShippingProfile><ShippingProfileID>' + xmlEscape(shipId) + '</ShippingProfileID></SellerShippingProfile>'
      + '<SellerReturnProfile><ReturnProfileID>' + xmlEscape(returnId) + '</ReturnProfileID></SellerReturnProfile>'
      + '<SellerPaymentProfile><PaymentProfileID>' + xmlEscape(policies.payment_id) + '</PaymentProfileID></SellerPaymentProfile>'
      + '</SellerProfiles>';
  } else {
    shippingBlock = '<ShippingDetails>'
      + '<ShippingType>Flat</ShippingType>'
      + '<ShippingServiceOptions>'
      + '<ShippingServicePriority>1</ShippingServicePriority>'
      + '<ShippingService>USPSPriority</ShippingService>'
      + '<ShippingServiceCost currencyID="USD">' + shipCost + '</ShippingServiceCost>'
      + '</ShippingServiceOptions>'
      + '</ShippingDetails>'
      + '<ShipToLocations>US</ShipToLocations>'
      // Legacy accounts with no business policies. 7000 (and grade D) stay
      // ReturnsNotAccepted. Other conditions keep that same option.
      + '<ReturnPolicy><ReturnsAcceptedOption>ReturnsNotAccepted</ReturnsAcceptedOption></ReturnPolicy>';
  }
  // Revise an existing listing (duplicate-SKU recovery) vs. create a new one
  var rootTag = opts.reviseItemId ? 'ReviseFixedPriceItemRequest' : 'AddItemRequest';
  var itemIdXml = opts.reviseItemId ? ('<ItemID>' + xmlEscape(opts.reviseItemId) + '</ItemID>') : '';
  // Scheduled listing (Feature: Schedule Listing) — ScheduleTime only applies to a fresh AddItem,
  // never to a Revise of an already-live listing.
  var scheduleXml = (opts.scheduleTime && !opts.reviseItemId) ? ('<ScheduleTime>' + xmlEscape(opts.scheduleTime) + '</ScheduleTime>') : '';
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<' + rootTag + ' xmlns="urn:ebay:apis:eBLBaseComponents">'
    + '<Item>'
    + itemIdXml
    + '<Title>' + xmlEscape(title) + '</Title>'
    + '<Description><![CDATA[' + desc + ']]></Description>'
    + '<PrimaryCategory><CategoryID>' + xmlEscape(categoryId) + '</CategoryID></PrimaryCategory>'
    + '<StartPrice currencyID="USD">' + xmlEscape(price) + '</StartPrice>'
    + (function(){
        var autoAcceptNum = (opts && isFinite(parseFloat(opts.bestOfferAcceptPrice)) && parseFloat(opts.bestOfferAcceptPrice) > 0) ? (Math.round(parseFloat(opts.bestOfferAcceptPrice) * 100) / 100) : 0;
        var bestBlock = '<BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>';
        if(autoAcceptNum > 0) bestBlock += '<ListingDetails><BestOfferAutoAcceptPrice currencyID="USD">' + autoAcceptNum.toFixed(2) + '</BestOfferAutoAcceptPrice></ListingDetails>';
        return bestBlock;
      })()
    + '<ConditionID>' + condId + '</ConditionID>'
    + '<ConditionDescription>' + xmlEscape(condDesc) + '</ConditionDescription>'
    + '<Country>US</Country>'
    + '<Currency>USD</Currency>'
    + '<DispatchTimeMax>1</DispatchTimeMax>'
    + '<ListingDuration>GTC</ListingDuration>'
    + '<ListingType>FixedPriceItem</ListingType>'
    + scheduleXml
    + '<Location>Clovis, CA</Location>'
    + '<PostalCode>93612</PostalCode>'
    + '<Quantity>' + qty + '</Quantity>'
    + '<SKU>' + xmlEscape(customSku) + '</SKU>'
    + buildItemSpecificsXml(listing.item_specifics)
    + picXml
    + packageXml
    + shippingBlock
    + '</Item>'
    + '</' + rootTag + '>';
}

// POST a multipart Trading API call (XML payload + base64 image) to api.dll
function ensureRoom(need, cb){
  var halted = tradingUsage.currentHalt(Date.now());
  if(halted){
    cb(null, { ok: false, error: tradingUsage.LIMIT_TEXT, usageLimit: true, stopped: true });
    return;
  }
  tradingUsage.readRules(function(done){
    if(!ebayStatus().connected){ done(new Error('eBay is not connected')); return; }
    getEbayToken(function(err, token){
      if(err || !token){ done(err || new Error('no token')); return; }
      ebayTradingCall('GetApiAccessRules', tradingUsage.rulesRequestXml(), token, function(e, status, xml){
        if(e || !xml){ done(e || new Error('no rules')); return; }
        done(null, xml);
      });
    });
  }, Date.now(), function(err, rules){
    if(tradingUsage.isUsageLimit(err) || tradingUsage.currentHalt(Date.now())){
      cb(null, { ok: false, error: tradingUsage.LIMIT_TEXT, usageLimit: true, stopped: true });
      return;
    }
    if(err || !rules){ cb(null, { ok: true, skipped: true }); return; }
    cb(null, tradingUsage.allowJob(rules, need || {}));
  });
}
function guardTradingBurst(need, runFn){
  ensureRoom(need, function(_err, gate){
    if(gate && gate.ok === false){
      console.log('[TRADING] stopped before start: ' + gate.error);
      runFn(new Error(gate.error || tradingUsage.NOT_ENOUGH_TEXT));
      return;
    }
    runFn(null);
  });
}
function ebayTradingMultipart(callName, xmlPayload, imageBuffer, token, callback){
  var stopped = tradingUsage.currentHalt(Date.now());
  if(stopped){ callback(stopped, 0, ''); return; }
  tradingUsage.noteCall(callName);
  var creds = '<RequesterCredentials><eBayAuthToken>' + xmlEscape(token) + '</eBayAuthToken></RequesterCredentials>';
  if(xmlPayload.indexOf('<RequesterCredentials>') === -1){
    xmlPayload = xmlPayload.replace(/(<[A-Za-z]+Request\b[^>]*>)/, '$1' + creds);
  }
  var boundary = 'XRTMIMEBOUNDARY' + imageBuffer.length;
  // multipart/form-data with the RAW image binary (not base64): XML part, then image part
  var pre = '--' + boundary + '\r\n'
    + 'Content-Disposition: form-data; name="XML Payload"\r\n'
    + 'Content-Type: text/xml;charset=utf-8\r\n\r\n'
    + xmlPayload + '\r\n'
    + '--' + boundary + '\r\n'
    + 'Content-Disposition: form-data; name="image"; filename="image.jpg"\r\n'
    + 'Content-Type: application/octet-stream\r\n\r\n';
  var post = '\r\n--' + boundary + '--\r\n';
  var body = Buffer.concat([ Buffer.from(pre, 'utf8'), imageBuffer, Buffer.from(post, 'utf8') ]);
  var options = {
    hostname: EBAY_BASE.replace('https://', ''),
    path: '/ws/api.dll',
    method: 'POST',
    headers: {
      'X-EBAY-API-CALL-NAME': callName,
      'X-EBAY-API-SITEID': '0',
      'X-EBAY-API-APP-NAME': EBAY_APP_ID,
      'X-EBAY-API-DEV-NAME': EBAY_DEV_ID,
      'X-EBAY-API-CERT-NAME': EBAY_CERT_ID,
      'X-EBAY-API-COMPATIBILITY-LEVEL': '967',
      'Content-Type': 'multipart/form-data;boundary=' + boundary,
      'Authorization': 'Bearer ' + token,
      'Content-Length': body.length
    }
  };
  var req = https.request(options, function(res){
    var data = ''; res.on('data', function(c){ data += c; });
    res.on('end', function(){
      var limit = tradingUsage.asLimit(null, data);
      if(limit){
        tradingUsage.trip(limit);
        console.log('[TRADING] ' + callName + ' usage limit ' + limit.code + ' resets ' + limit.resetAt);
        callback(limit, res.statusCode, data);
        return;
      }
      callback(null, res.statusCode, data);
    });
  });
  req.on('error', function(e){ callback(e); });
  req.write(body); req.end();
}

// Upload one photo by sending the JPEG bytes. eBay cannot download /api/photo (login required).
// STEP 1: POST create_image_from_file. STEP 2: getImage for the i.ebayimg.com URL.
// If the Media API rejects the file, UploadSiteHostedPictures sends the same bytes.
function uploadPhotoToEbay(sku, stem, token, callback){
  var stemName = String(stem || '').replace(/\.jpg$/i, '');
  var filePath = path.join(DATA_DIR, 'items', String(sku), stemName + '.jpg');
  if(!fs.existsSync(filePath)){ callback(new Error('Photo file missing: ' + stemName)); return; }
  var imageBuffer;
  try { imageBuffer = fs.readFileSync(filePath); } catch(e){ callback(e); return; }
  postMediaImageFile(imageBuffer, token, function(err, imageId){
    if(!err && imageId){ getEbayImageEps(imageId, token, callback); return; }
    console.log('[PHOTO] media upload failed for SKU ' + sku + ' ' + stemName + ': ' + ((err && err.message) || 'no image id') + '. Trying UploadSiteHostedPictures.');
    uploadSiteHostedPicture(imageBuffer, sku, stemName, token, function(err2, url){
      if(err2 || !url){ callback(err2 || err || new Error('Photo upload failed')); return; }
      callback(null, url);
    });
  });
}
function postMediaImageFile(imageBuffer, token, callback){
  var boundary = 'XRTMEDIA' + imageBuffer.length;
  var pre = '--' + boundary + '\r\n'
    + 'Content-Disposition: form-data; name="image"; filename="image.jpg"\r\n'
    + 'Content-Type: image/jpeg\r\n\r\n';
  var post = '\r\n--' + boundary + '--\r\n';
  var body = Buffer.concat([ Buffer.from(pre, 'utf8'), imageBuffer, Buffer.from(post, 'utf8') ]);
  var options = {
    hostname: 'apim.ebay.com',
    path: '/commerce/media/v1_beta/image/create_image_from_file',
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'multipart/form-data; boundary=' + boundary,
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      'Content-Length': body.length
    }
  };
  var req = https.request(options, function(resp){
    var d = ''; resp.on('data', function(c){ d += c; });
    resp.on('end', function(){
      var loc = (resp.headers && resp.headers.location) ? String(resp.headers.location) : '';
      var imageId = loc ? loc.split('?')[0].split('/').filter(Boolean).pop() : '';
      if(!imageId){ try { var cj = d ? JSON.parse(d) : {}; imageId = cj.imageId || (cj.image && cj.image.imageId) || ''; } catch(e){} }
      if(!(resp.statusCode >= 200 && resp.statusCode < 300) || !imageId){
        callback(new Error('createImageFromFile HTTP ' + resp.statusCode + (d ? (': ' + String(d).slice(0, 300)) : '')));
        return;
      }
      callback(null, imageId);
    });
  });
  req.on('error', function(e){ callback(e); });
  req.write(body); req.end();
}
function uploadSiteHostedPicture(imageBuffer, sku, stem, token, callback){
  var xml = '<?xml version="1.0" encoding="utf-8"?><UploadSiteHostedPicturesRequest xmlns="urn:ebay:apis:eBLBaseComponents"><PictureName>'
    + xmlEscape(String(sku) + '-' + String(stem)) + '</PictureName></UploadSiteHostedPicturesRequest>';
  ebayTradingMultipart('UploadSiteHostedPictures', xml, imageBuffer, token, function(err, status, data){
    if(err){
      console.log('[PHOTO] UploadSiteHostedPictures request failed for SKU ' + sku + ' ' + stem + ': ' + err.message);
      callback(err);
      return;
    }
    var parsed = ops.hostedPictureFromXml(status, data);
    if(parsed.ok){ callback(null, parsed.url); return; }
    console.log('[PHOTO] UploadSiteHostedPictures SKU ' + sku + ' ' + stem + ' Ack=' + parsed.ack + ' ShortMessage=' + parsed.shortMessage + ' LongMessage=' + parsed.longMessage + ' ErrorCode=' + parsed.errorCode + ' body=' + parsed.snippet);
    callback(new Error(parsed.error));
  });
}

// STEP 2 helper: GET the image resource and return its EPS imageUrl (https://i.ebayimg.com/...).
function getEbayImageEps(imageId, token, callback){
  var options = {
    hostname: 'apim.ebay.com',
    path: '/commerce/media/v1_beta/image/' + encodeURIComponent(imageId),
    method: 'GET',
    headers: {
      'Authorization': 'Bearer ' + token,
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US'
    }
  };
  var req = https.request(options, function(resp){
    var d = ''; resp.on('data', function(c){ d += c; });
    resp.on('end', function(){
      var imageUrl = '';
      try { var j = d ? JSON.parse(d) : {}; imageUrl = j.imageUrl || (j.image && j.image.imageUrl) || ''; } catch(e){}
      if(resp.statusCode >= 200 && resp.statusCode < 300 && imageUrl){
        console.log('[EBAY] photo EPS URL: ' + imageUrl);
        callback(null, imageUrl);
        return;
      }
      callback(new Error('getImage HTTP ' + resp.statusCode + (d ? (': ' + String(d).slice(0, 300)) : '')));
    });
  });
  req.on('error', function(e){ callback(e); });
  req.end();
}

// Upload every listing photo from disk. A failed photo is an error. The private
// /api/photo address is never sent to eBay, and a listing is not published without pictures.
function uploadAllPhotos(record, sku, token, callback){
  var dir = path.join(DATA_DIR, 'items', String(sku));
  var stems = (record.outputPhotos && record.outputPhotos.length) ? record.outputPhotos.slice() : [];
  if(!stems.length && fs.existsSync(path.join(dir, 'photo_1.jpg'))) stems = ['photo_1'];
  stems = stems.map(function(s){ return String(s).replace(/\.jpg$/i, ''); });
  stems = stems.filter(function(s){ return fs.existsSync(path.join(dir, s + '.jpg')); });
  if(!stems.length){
    callback(new Error('No photos on disk for SKU ' + sku + '. Not published.'));
    return;
  }
  var urls = [], i = 0, errors = [];
  function next(){
    if(i >= stems.length){
      if(errors.length || urls.length !== stems.length){
        callback(new Error('Photos did not upload for SKU ' + sku + ': ' + errors.join(' | ') + '. Not published.'));
        return;
      }
      callback(null, urls);
      return;
    }
    var stem = stems[i];
    uploadPhotoToEbay(sku, stem, token, function(err, cdnUrl){
      if(tradingUsage.isUsageLimit(err)){ callback(err); return; }
      if(!err && cdnUrl && cdnUrl.indexOf('/api/photo/') < 0){
        urls.push(cdnUrl);
        console.log('[EBAY] photo uploaded to CDN:', cdnUrl);
      } else {
        errors.push(stem + ': ' + (err ? err.message : 'no eBay picture URL'));
        console.log('[EBAY] photo upload failed for SKU ' + sku + ' ' + stem + ': ' + (err ? err.message : 'no imageUrl'));
      }
      setTimeout(function(){ i++; next(); }, 150);
    });
  }
  next();
}

// Ask eBay's Taxonomy API for the top suggested category for a query. MIGRATED off the Trading
// API's GetSuggestedCategories, which started returning HTTP 410 Gone — eBay retired it (that 410
// was the real root cause behind items landing on the 183446 fallback, not query quality; see
// commit a020589 where surfacing the underlying error revealed it). get_category_suggestions only
// ever returns LEAF categories, ranked by relevance, so — unlike the old flow — no separate
// per-candidate GetCategoryFeatures leaf-check loop is needed on the result.
// callback(null, {category_id, category_name}) for the top suggestion, or callback(err) if the
// query returns zero suggestions or the request itself fails. Never throws.
function getSuggestedCategory(query, token, callback){
  query = String(query || '').trim();
  if(!query){ callback(new Error('empty category query')); return; }
  if(!token){ callback(new Error('no eBay token')); return; }
  var options = {
    hostname: EBAY_BASE.replace('https://', ''),
    path: '/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=' + encodeURIComponent(query),
    method: 'GET',
    headers: {
      'Authorization': 'Bearer ' + token,
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      'Accept': 'application/json'
    }
  };
  var req = https.request(options, function(resp){
    var d = ''; resp.on('data', function(c){ d += c; });
    resp.on('end', function(){
      // PRESERVE FALLBACK RESILIENCE: log the exact Taxonomy response body every time (success or
      // failure) so a future regression is diagnosable from logs alone, the way the 410 was.
      console.log('[CATEGORY] Taxonomy get_category_suggestions "' + query + '" -> HTTP ' + resp.statusCode + ': ' + (d ? d.slice(0, 500) : '(empty body)'));
      var body; try { body = d ? JSON.parse(d) : {}; } catch(e){ body = null; }
      if(resp.statusCode < 200 || resp.statusCode >= 300 || !body){
        var msg = 'get_category_suggestions HTTP ' + resp.statusCode;
        if(body && Array.isArray(body.errors) && body.errors[0]){ msg += ': ' + (body.errors[0].message || body.errors[0].longMessage || ''); }
        callback(new Error(msg));
        return;
      }
      var suggestions = Array.isArray(body.categorySuggestions) ? body.categorySuggestions : [];
      if(!suggestions.length){ callback(new Error('get_category_suggestions returned 0 suggestions for "' + query + '"')); return; }
      var top = suggestions[0];
      var cat = top && top.category;
      if(!cat || !cat.categoryId){ callback(new Error('get_category_suggestions response missing category.categoryId')); return; }
      callback(null, { category_id: cat.categoryId, category_name: cat.categoryName || '' });
    });
  });
  req.on('error', function(e){ callback(e); });
  req.end();
}

// GetCategoryFeatures -> { leaf: bool, conditions: ['1000','3000',...] } for a category
function getCategoryFeatures(categoryId, token, callback){
  var xml = '<?xml version="1.0" encoding="utf-8"?>'
    + '<GetCategoryFeaturesRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
    + '<CategoryID>' + xmlEscape(categoryId) + '</CategoryID>'
    + '<DetailLevel>ReturnAll</DetailLevel>'
    + '<FeatureID>ConditionValues</FeatureID>'
    + '<ViewAllNodes>true</ViewAllNodes>'
    + '</GetCategoryFeaturesRequest>';
  ebayTradingCall('GetCategoryFeatures', xml, token, function(err, sc, body){
    if(err){ callback(err); return; }
    var ack = parseXmlTag(body, 'Ack') || '';
    // ROOT-CAUSE FIX: a ReturnAll response contains BOTH the requested <Category> block and a
    // <SiteDefaults> block, each with their own <LeafCategory> and <ConditionValues>. The old code
    // used parseXmlTag(body,...) which returns the FIRST match in the whole document — so it could
    // read SiteDefaults instead of the category, yielding a wrong leaf flag and (worse) a condition
    // list that does not belong to this category. Anchor both reads to the matching <Category> block.
    var scope = null;
    parseXmlAll(body, 'Category').forEach(function(blk){
      if(scope) return;
      if(String(parseXmlTag(blk, 'CategoryID') || '').trim() === String(categoryId).trim()) scope = blk;
    });
    var parsedFeatures = conditionFix.readConditionFeatures(body, categoryId);
    if(!scope){
      console.log('[CATEGORY] ' + categoryId + ' — no matching <Category> block in GetCategoryFeatures response; conditions unknown');
      if(ack === 'Success' || ack === 'Warning'){
        callback(null, {leaf: null, conditions: parsedFeatures.ids, conditionEnabled: parsedFeatures.disabled ? false : null, unknown: !parsedFeatures.ids.length});
        return;
      }
      callback(new Error('GetCategoryFeatures Ack=' + (ack || '?')));
      return;
    }
    var leaf = String(parseXmlTag(scope, 'LeafCategory') || '').toLowerCase() === 'true';
    var cvBlock = parseXmlTag(scope, 'ConditionValues') || '';
    var ids = parseXmlAll(cvBlock, 'Condition').map(function(c){ return (parseXmlTag(c, 'ID') || '').trim(); }).filter(Boolean);
    if(!ids.length){
      var inherited = parsedFeatures.ids;
      if(inherited.length){
        ids = inherited;
        console.log('[CATEGORY] ' + categoryId + ' using inherited ConditionValues [' + ids.join(',') + ']');
      }
    }
    var conditionEnabled = parsedFeatures.disabled ? false : (ids.length ? true : null);
    console.log('[CATEGORY] ' + categoryId + ' leaf=' + leaf + ' validConditions=[' + ids.join(',') + '] enabled=' + conditionEnabled);
    if(ack === 'Success' || ack === 'Warning'){
      if(ids.length) rememberCategoryConditions(categoryId, ids);
      callback(null, {leaf: leaf, conditions: ids, conditionEnabled: conditionEnabled});
      return;
    }
    callback(new Error('GetCategoryFeatures Ack=' + (ack || '?')));
  });
}
// Resolve a numeric LEAF eBay category ID from an item title via the Taxonomy API's
// get_category_suggestions (each suggestion is already leaf-guaranteed — see getSuggestedCategory
// above). Shared pre-flight category resolver — used by the voice-intake background generator
// (Error [87] prevention: resolve BEFORE listing.json is written), by createEbayListing
// (pre-flight + not-a-leaf/generic-fallback recovery, right before AddItem), and by the
// operator-triggered re-resolve action on /api/listings.
//
// ROOT CAUSE FIX: sending the full 80-char Cassini title as the GetSuggestedCategories query
// routinely returns nothing specific — long part numbers ("P4D-0UJ10000-00"), bundle/condition
// noise ("w/ Power Adapter", "Tested", "Grade B") dilute the match and eBay falls back to the
// broad 183446 catch-all. Try progressively cleaner queries instead, in priority order, and use
// the first one that resolves to a real leaf:
function sanitizeTitleForCategoryQuery(title){
  var s = String(title || '');
  var noise = ['w/', 'with', 'bundle', 'tested', 'working', 'for parts', 'as is', 'as-is',
    'grade a', 'grade b', 'grade c', 'grade d'];
  noise.forEach(function(p){
    var esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // (^|\s)...(?=\s|$) rather than \b...\b — \b needs a word char on one side, which "w/" (ends
    // in a symbol) never has when followed by whitespace, so \b\/\b silently fails to match it.
    s = s.replace(new RegExp('(^|\\s)' + esc + '(?=\\s|$)', 'gi'), ' ');
  });
  // Drop long alphanumeric tokens that look like a serial/part number (>8 chars, mixes letters+digits)
  s = s.split(/\s+/).filter(function(tok){
    var clean = tok.replace(/[^a-z0-9]/gi, '');
    return !(clean.length > 8 && /[0-9]/.test(clean) && /[a-z]/i.test(clean));
  }).join(' ');
  return s.replace(/\s+/g, ' ').trim();
}
// Try ONE query: ask the Taxonomy API for its top suggested (guaranteed-leaf) category, then
// fetch that category's valid ConditionValues via GetCategoryFeatures (Trading API — unaffected
// by the GetSuggestedCategories retirement; used here only to harvest conditions, never to
// re-reject the suggestion — Taxonomy is trusted as the leaf authority now). callback(null,
// {id,name,conditions}) on success, callback(err) if this query found nothing.
function trySuggestedLeaf(query, token, callback){
  getSuggestedCategory(query, token, function(scErr, cat){
    if(scErr || !cat){ callback(scErr || new Error('no suggestion for "' + query + '"')); return; }
    var categoryPick = require('./xrt-pricing');
    if(categoryPick.accessoryMismatch(query, cat.category_name)){
      callback(new Error('accessory category ' + cat.category_name + ' does not match the main item "' + query + '"'));
      return;
    }
    getCategoryFeatures(cat.category_id, token, function(fErr, feat){
      if(fErr){ console.log('[CATEGORY] GetCategoryFeatures failed for Taxonomy-suggested category ' + cat.category_id + ' (' + cat.category_name + ') — using it anyway: ' + fErr.message); }
      console.log('[CATEGORY] Taxonomy suggested category', cat.category_id, '(' + cat.category_name + ') for query "' + query + '"');
      callback(null, { id: parseInt(cat.category_id, 10) || cat.category_id, name: cat.category_name, conditions: (feat && feat.conditions) || [] });
    });
  });
}
// item = {brand, model, product_type, title}. A bare string is still accepted (back-compat) and
// treated as {title: string}.
//   Attempt 1 (Clean Core):      "<brand> <model> <product_type>"
//   Attempt 2 (Sanitized Title): the stored title with noise/part-number tokens stripped
//   Attempt 3 (Brand + Type):    "<brand> <product_type>"
function resolveLeafCategoryFromTitle(item, token, callback){
  if(typeof item === 'string') item = { title: item };
  item = item || {};
  var brand = String(item.brand || '').trim();
  var model = String(item.model || '').trim();
  var productType = String(item.product_type || '').trim();
  var queries = [];
  function addQuery(q){ q = String(q || '').replace(/\s+/g, ' ').trim(); if(q && queries.indexOf(q) < 0) queries.push(q); }
  var mainDevice = require('./xrt-pricing').mainDeviceQuery(item);
  if(mainDevice) addQuery(mainDevice);                                // Bundle: the console, not an accessory
  addQuery([brand, model, productType].filter(Boolean).join(' '));   // Attempt 1: Clean Core
  addQuery(sanitizeTitleForCategoryQuery(item.title));                // Attempt 2: Sanitized Title
  addQuery([brand, productType].filter(Boolean).join(' '));           // Attempt 3: Brand + Type
  if(!queries.length){ callback(new Error('no usable category query — brand/model/product_type/title all empty')); return; }
  var qi = 0, lastErr = null;
  (function tryQuery(){
    if(qi >= queries.length){
      callback(new Error('no leaf category found for any query variant (' + queries.length + ' tried: ' +
        queries.map(function(q){ return '"' + q + '"'; }).join(', ') + ')' + (lastErr ? (' — last error: ' + lastErr.message) : '')));
      return;
    }
    var q = queries[qi]; qi++;
    trySuggestedLeaf(q, token, function(err, cat){
      if(cat){ callback(null, cat); return; }
      lastErr = err || lastErr;
      console.log('[CATEGORY] query "' + q + '" found no leaf' + (err ? (' (' + err.message + ')') : '') + ' — trying next query variant');
      tryQuery();
    });
  })();
}
// True when a category id looks like a real, resolvable eBay category — false for missing,
// zero, "(set)"/"set" placeholder text, or anything else that isn't a usable identifier.
function isUsableCategoryId(v){
  if(v === null || v === undefined) return false;
  var s = String(v).trim();
  if(!s || s === '0') return false;
  if(/^\(?\s*set\s*\)?$/i.test(s)) return false;
  return true;
}
// Choose a valid condition ID for the grade, constrained to the category's allowed set
function pickValidCondition(grade, partsRepair, validIds){
  return conditionIdForCategory(grade, null, partsRepair, validIds);
}
// Sealed / NOS is New even when the box is worn. Open box is New other. Plain "new"
// or "unused" with no packaging is New other. A grade the operator actually chose wins.
// Keyword conditions are returned even when the category valid-conditions list is missing.
function resolvePublishCondition(record, validIds){
  var listing = (record && record.listing) || {};
  var meta = (record && record.meta) || {};
  var decision = conditionPolicy.readConditionDecision(record);
  if(decision.source === 'override'){
    return { id: decision.id, via: 'override', decision: decision };
  }
  return conditionPolicy.publishConditionId(decision, validIds, meta.grade, listing.parts_repair, pickValidCondition);
}
// Required + recommended item-specific names for a category (GetCategorySpecifics)
function getCategorySpecifics(categoryId, token, callback){
  var xml = '<?xml version="1.0" encoding="utf-8"?>'
    + '<GetCategorySpecificsRequest xmlns="urn:ebay:apis:eBLBaseComponents">'
    + '<CategoryID>' + xmlEscape(categoryId) + '</CategoryID>'
    + '</GetCategorySpecificsRequest>';
  ebayTradingCall('GetCategorySpecifics', xml, token, function(err, sc, body){
    if(err){ callback(err); return; }
    var ack = parseXmlTag(body, 'Ack') || '';
    var required = [], recommended = [];
    parseXmlAll(body, 'NameRecommendation').forEach(function(rc){
      var name = parseXmlTag(rc, 'Name'); if(!name) return;
      var minv = parseInt(parseXmlTag(rc, 'MinValues') || '0', 10);
      if(minv >= 1) required.push(name); else recommended.push(name);
    });
    if(ack === 'Success' || ack === 'Warning'){ callback(null, {required: required, recommended: recommended}); return; }
    callback(new Error('GetCategorySpecifics Ack=' + (ack || '?')));
  });
}

// FIX 2: REQUIRED item aspects for a category via the modern Taxonomy API (OAuth Bearer,
// same token as the Browse API). Returns an array of required aspect names. Never throws —
// callback(null, []) on any error so the listing/posting flow always continues.
function getItemAspectsForCategory(categoryId, token, callback){
  var done = false;
  function finish(arr){ if(done) return; done = true; callback(null, arr || []); }
  if(!categoryId || !token){ finish([]); return; }
  var pathUrl = '/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=' + encodeURIComponent(categoryId);
  var options = {
    hostname: EBAY_BASE.replace('https://', ''),
    path: pathUrl,
    method: 'GET',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US'
    }
  };
  var req = https.request(options, function(resp){
    var d = ''; resp.on('data', function(c){ d += c; });
    resp.on('end', function(){
      try {
        var j = JSON.parse(d);
        var aspects = Array.isArray(j.aspects) ? j.aspects : [];
        var required = aspects.filter(function(a){
          return a && a.aspectConstraint && a.aspectConstraint.aspectRequired === true;
        }).map(function(a){ return a.localizedAspectName || a.name; }).filter(Boolean);
        console.log('[ASPECTS] Category ' + categoryId + ' requires: ' + required.join(', '));
        finish(required);
      } catch(e){ console.log('[ASPECTS] Category ' + categoryId + ' parse error:', e.message); finish([]); }
    });
  });
  req.on('error', function(e){ console.log('[ASPECTS] Category ' + categoryId + ' request error:', e.message); finish([]); });
  req.end();
}

// ── eBay Browse API (OAuth) — confirm category from real eBay listings via a 3-level
// cascade (exact model -> brand+type -> type only) with majority-vote category selection.
// The legacy Finding API (svcs.ebay.com) was decommissioned by eBay; Browse is the modern
// equivalent. Pricing stays with the existing Gemini web-search fallback for now.
// Never throws: callback(null, null) on any failure so the caller can fall back.
function findCompletedItemsCategory(itemName, appId, callback){
  getEbayToken(function(tErr, token){
    if(tErr || !token){ console.log('[BROWSE API] no eBay token — cannot query Browse API:', tErr ? tErr.message : 'none'); callback(null, null); return; }

    function search(keywords, done){
      if(!keywords || !String(keywords).trim()){ done(null); return; }
      var path = '/buy/browse/v1/item_summary/search?q=' + encodeURIComponent(keywords) + '&limit=20&fieldgroups=EXTENDED';
      var options = {
        hostname: EBAY_BASE.replace('https://', ''),
        path: path,
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US'
        }
      };
      var fullUrl = 'https://' + options.hostname + options.path;
      console.log('[BROWSE API] Request URL:', fullUrl);
      var req = https.request(options, function(resp){
        var d = ''; resp.on('data', function(c){ d += c; });
        resp.on('end', function(){
          try {
            var j = JSON.parse(d);
            var itemSummaries = Array.isArray(j.itemSummaries) ? j.itemSummaries : [];
            done(itemSummaries);
          } catch(e){
            console.log('[BROWSE API] Parse error — HTTP', resp.statusCode, '— Content-Type:', (resp.headers && resp.headers['content-type']) || 'n/a');
            console.log('[BROWSE API] Raw response body (first 1500 chars):', String(d).slice(0, 1500));
            done(null);
          }
        });
      });
      req.on('error', function(e){ console.log('[BROWSE API] Request error:', e.message); done(null); });
      req.end();
    }
    // Majority-vote the leaf category across the returned item summaries
    function majorityCategory(items){
      var counts = {}, names = {}, fromLeaf = {};
      items.forEach(function(it){
        try {
          var cats = (it.categories && it.categories.length) ? it.categories : [];
          var lastCat = cats.length ? cats[cats.length - 1] : null;
          // Prefer the dedicated leafCategoryIds[0]; fall back to the last (leaf-most) categories entry
          var leafId = (it.leafCategoryIds && it.leafCategoryIds[0]) ? it.leafCategoryIds[0] : null;
          var id = leafId || (lastCat ? lastCat.categoryId : null);
          var nm = '';
          for(var ci = 0; ci < cats.length; ci++){ if(cats[ci].categoryId === id){ nm = cats[ci].categoryName; break; } }
          if(!nm && lastCat){ nm = lastCat.categoryName; }
          if(id){ counts[id] = (counts[id]||0) + 1; names[id] = nm || names[id] || ''; if(leafId){ fromLeaf[id] = true; } }
        } catch(e){}
      });
      var best = null, bestN = 0;
      Object.keys(counts).forEach(function(id){ if(counts[id] > bestN){ bestN = counts[id]; best = id; } });
      return best ? { id: best, name: names[best] || '', ebay_confirmed_leaf: fromLeaf[best] === true } : null;
    }
    function stripModel(name){ return String(name||'').split(/\s+/).filter(function(t){ return !/^[A-Za-z]{0,3}[\d][\w\-]{1,}$/.test(t); }).join(' ').trim(); }
    function typeOnly(name){ var t = String(name||'').split(/\s+/).filter(Boolean); return t.slice(Math.max(0, t.length - 3)).join(' ').trim(); }

    var q1 = String(itemName || '').trim();
    search(q1, function(items1){
      console.log('[IDENTIFY] Level 1 search "' + q1 + '" returned ' + (items1 ? items1.length : 0) + ' results');
      var cat1 = items1 && items1.length ? majorityCategory(items1) : null;
      if(cat1){ callback(null, { category_id: cat1.id, category_name: cat1.name, search_level: 1, price_reliable: false, sold_count: items1.length, source: 'ebay_browse', ebay_confirmed_leaf: cat1.ebay_confirmed_leaf === true }); return; }
      var q2 = stripModel(q1);
      search(q2, function(items2){
        console.log('[IDENTIFY] Level 2 search "' + q2 + '" returned ' + (items2 ? items2.length : 0) + ' results');
        var cat2 = items2 && items2.length ? majorityCategory(items2) : null;
        if(cat2){ callback(null, { category_id: cat2.id, category_name: cat2.name, search_level: 2, price_reliable: false, sold_count: items2.length, source: 'ebay_browse', ebay_confirmed_leaf: cat2.ebay_confirmed_leaf === true }); return; }
        var q3 = typeOnly(q2);
        search(q3, function(items3){
          console.log('[IDENTIFY] Level 3 search "' + q3 + '" returned ' + (items3 ? items3.length : 0) + ' results');
          var cat3 = items3 && items3.length ? majorityCategory(items3) : null;
          if(cat3){ callback(null, { category_id: cat3.id, category_name: cat3.name, search_level: 3, price_reliable: false, sold_count: items3.length, source: 'ebay_browse', ebay_confirmed_leaf: cat3.ebay_confirmed_leaf === true }); return; }
          console.log('[IDENTIFY] All levels exhausted for "' + itemName + '" — no eBay Browse listings found');
          callback(null, null);
        });
      });
    });
  });
}

// Confirm an eBay category is a LEAF (listable) before posting. Never throws.
function validateLeafCategory(categoryId, callback){
  getEbayToken(function(tErr, token){
    if(tErr || !token){ console.log('[VALIDATE] Category', categoryId, 'leaf check: false (no token)'); callback(null, false); return; }
    getCategoryFeatures(categoryId, token, function(fErr, feat){
      if(fErr || !feat || feat.leaf == null){
        console.log('[VALIDATE] Category', categoryId, 'leaf check inconclusive:', fErr ? fErr.message : 'no leaf flag');
        callback(null, null);
        return;
      }
      var isLeaf = feat.leaf === true;
      console.log('[VALIDATE] Category', categoryId, 'leaf check:', isLeaf);
      callback(null, isLeaf);
    });
  });
}

// Create a live eBay listing via Trading API AddItem (with error-recovery retries)
// CHANGE 3: scan text for words/phrases known to trigger eBay Error 240 (case-insensitive).
// Returns the list of matches found. Used for warnings only — never blocks a post.
function filterEbayPolicyWords(text){
  var words = ['like new','mint condition','mint','vintage','copy','reproduction','insurance','money order','check','mailto','iframe'];
  var s = String(text == null ? '' : text).toLowerCase();
  var found = [];
  words.forEach(function(w){ if(s.indexOf(w) >= 0 && found.indexOf(w) < 0) found.push(w); });
  return found;
}
function createEbayListing(sku, callback, scheduleTime){
  // Feature: Schedule Listing — scheduleTime is an optional ISO-8601 UTC string from the operator's
  // datetime-local picker. Only accept it if it actually parses and is in the future; otherwise list
  // immediately rather than silently failing the whole AddItem call on a bad client-side value.
  var validScheduleTime = null;
  if(scheduleTime){
    var schedMs = Date.parse(scheduleTime);
    if(!isNaN(schedMs) && schedMs > Date.now()){ validScheduleTime = new Date(schedMs).toISOString(); }
    else { console.log('[EBAY] SKU ' + sku + ' ignoring invalid/past scheduleTime: ' + scheduleTime); }
  }
  var itemDir = path.join(DATA_DIR, 'items', String(sku));
  var listingPath = path.join(itemDir, 'listing.json');
  if(!fs.existsSync(listingPath)){ callback(new Error('Listing not found for SKU ' + sku)); return; }
  var record; try { record = JSON.parse(fs.readFileSync(listingPath, 'utf8')); } catch(e){ callback(new Error('Bad listing.json')); return; }
  record.sku = record.sku || Number(sku);
  // Feature: lock listed/scheduled items — refuse a second AddItem for a SKU that already has a live
  // eBay item ID, whether it is already active or just scheduled for the future. The listings page
  // hides the button/checkbox once this is set, but this guard is what actually stops a duplicate
  // listing from reaching eBay if the UI is stale, double-clicked, or bypassed via a direct API call.
  if(record.ebay_item_id){
    callback(new Error((record.ebay_offer_status === 'SCHEDULED' ? 'Already scheduled' : 'Already listed') + ' on eBay (Item ' + record.ebay_item_id + ')'));
    return;
  }
  // Stop a defaulted condition, a missing weight, a short photo set, or a
  // placeholder price before any listing file is rewritten and before AddItem.
  // Bulk and scheduled publishes come through here too.
  var publishBlocks = conditionPolicy.publishBlockReasons(record);
  if(publishBlocks.length){
    callback(new Error('Cannot list — fix these first: ' + publishBlocks.join(' ')));
    return;
  }
  // Universal Value Sanitizer (Error 240 prevention) — clean stored title/specifics before anything
  // else runs, so every downstream check (validateForPublish, buildAddItemXml) sees clean data.
  sanitizeListingData(record);
  // Last pass before AddItem: sealed/open-box condition and no "untested" on new items.
  // This does not revise a listing that is already on eBay (that return is above).
  try {
    var preDecision = conditionPolicy.applyRecord(record);
    if(preDecision) console.log('[CONDITION] SKU ' + sku + ' publish ' + preDecision.source + ' -> ' + preDecision.id);
  } catch(condErr){ console.log('[CONDITION] SKU ' + sku + ' publish apply failed: ' + condErr.message); }

  // Auto-truncate an over-long title to 80 chars up front (eBay hard limit) so it
  // never blocks listing — the spec calls for auto-truncate, not rejection.
  if(record.listing && record.listing.title && String(record.listing.title).length > 80){
    var rawTitle = String(record.listing.title);
    record.listing.title = /\bsealed\b/i.test(rawTitle) ? conditionPolicy.capTitle(rawTitle, 'Sealed') : rawTitle.slice(0, 80);
    console.log('[EBAY] title over 80 chars — auto-truncated before listing');
  }

  // CHANGE 3: warn (never block) about likely Error 240 policy words before AddItem
  try {
    var _pwTitle = filterEbayPolicyWords(record.listing && record.listing.title);
    if(_pwTitle.length) console.log('[EBAY] SKU ' + sku + ' policy word warning in title: ' + _pwTitle.join(', '));
    var _pwDesc = filterEbayPolicyWords(record.listing && record.listing.description_html);
    if(_pwDesc.length) console.log('[EBAY] SKU ' + sku + ' policy word warning in description: ' + _pwDesc.join(', '));
  } catch(e){}

  // Pre-flight validation (price >0, aspect values <=65; title already truncated)
  var problems = validateForPublish(record);
  if(problems){ callback(new Error('Cannot list — fix these first: ' + problems.join(' '))); return; }

  getEbayToken(function(tErr, token){
    if(tErr){ callback(tErr); return; }
    // Resolve required item specifics BEFORE uploading photos or calling AddItem. Uses the Taxonomy
    // API (getItemAspectsForCategory) for the known category — the authoritative, live required-aspect
    // list. Any aspect still missing/empty is now AUTO-FILLED (known-model knowledge, then a generic
    // fallback — see autoFillRequiredSpecifics) instead of blocking the listing: a missing Screen Size
    // or Processor should never be the reason SKU 2649-style items can't be published.
    var _gateCat = record.ebay_category_id
      || (record.meta && record.meta.identified_item && record.meta.identified_item.ebay_category_id)
      || (record.listing && record.listing.category_id)
      || null;
    if(_gateCat){
      getItemAspectsForCategory(_gateCat, token, function(_gErr, requiredAspects){
        if(requiredAspects && requiredAspects.length){
          var isObj = (record.listing && record.listing.item_specifics) || {};
          var present = {};
          Object.keys(isObj).forEach(function(k){ var v = isObj[k]; var has = Array.isArray(v) ? v.join('').trim() : String(v == null ? '' : v).trim(); if(has) present[String(k).toLowerCase()] = true; });
          var missing = requiredAspects.filter(function(name){ return !present[String(name).toLowerCase()]; });
          if(missing.length){
            console.log('[EBAY] SKU ' + sku + ' auto-filling missing required specifics: ' + missing.join(', '));
            record.listing.item_specifics = isObj;
            autoFillRequiredSpecifics(isObj, missing, { model: isObj.Model, isLot: (record.quantity > 1) || !!(record.listing && record.listing.is_lot) });
          }
        }
        // clear any prior review flag now that every required aspect has a value one way or another
        if(record.needs_specifics_review || (record.missing_specifics && record.missing_specifics.length)){
          record.needs_specifics_review = false; record.missing_specifics = [];
        }
        try { fs.writeFileSync(listingPath, JSON.stringify(record, null, 2)); } catch(_w){}
        proceedCreate(token);
      });
    } else {
      proceedCreate(token);
    }
  });

  function proceedCreate(token){
    ensureRoom({ aggregate: 4, add: 1 }, function(_roomErr, gate){
      if(gate && gate.ok === false){
        var roomError = new Error(gate.usageLimit ? tradingUsage.LIMIT_TEXT : gate.error);
        roomError.stopped = true;
        if(gate.usageLimit) roomError.usageLimit = true;
        callback(roomError);
        return;
      }
      runProceed(token);
    });
  }
  function runProceed(token){
    // Upload photos to eBay CDN first (weight photo already excluded from outputPhotos)
    uploadAllPhotos(record, sku, token, function(upErr, cdnUrls){
      if(upErr){ callback(upErr); return; }
      var pictureUrls = cdnUrls || [];
      var listing = record.listing || {};
      if(!pictureUrls.length){
        callback(new Error('No photos on disk for SKU ' + sku + '. Not published.'));
        return;
      }
      var policies = readEbayPolicies();
      var condFallbacks = [ 3000, 1000 ];                            // invalid condition -> 3000, then 1000
      var condIdx = -1, titleTrunc = false, refreshed = false, triedPolicies = false, reviseId = null, triedLeafFallback = false, skipAutoAccept = false;
      // Category + condition resolved via eBay APIs below (guarantees valid leaf + condition).
      var categoryId = listing.category_id || 183446;
      var forcedCondition = null; // from GetCategoryFeatures
      var meta = record.meta || {};

      function attempt(){
        var sellerSettings = readSellerSettings();
        var offerQuote = (!skipAutoAccept && sellerSettings.unsupported_categories.indexOf(String(categoryId)) < 0)
          ? ops.acceptPriceFor(record, sellerSettings) : null;
        var opts = {
          pictureUrls: pictureUrls,
          categoryId: categoryId,
          conditionId: condIdx >= 0 ? condFallbacks[condIdx] : (forcedCondition || null),
          policies: policies,
          reviseItemId: reviseId,
          scheduleTime: validScheduleTime,
          bestOfferAcceptPrice: offerQuote ? offerQuote.amount : 0
        };
        var xml = buildAddItemXml(record, opts);
        var callName = reviseId ? 'ReviseFixedPriceItem' : 'AddItem';
        ebayTradingCall(callName, xml, token, function(e, sc, body){
          if(e){ callback(e); return; }
          // 401 -> refresh OAuth token once and retry
          if(sc === 401 && !refreshed){
            refreshed = true;
            console.log('[EBAY] AddItem 401 — refreshing token and retrying');
            refreshEbayToken(function(rErr, nt){ if(!rErr && nt) token = nt; attempt(); });
            return;
          }
          var ack = parseXmlTag(body, 'Ack') || '';
          var itemId = parseXmlTag(body, 'ItemID') || reviseId;
          console.log('[EBAY]', callName, 'SKU', sku, '| http', sc, '| Ack', ack, '| ItemID', itemId);
          // ISSUE 1: when eBay rejects, log every error it returned (code + short + long message)
          if(ack !== 'Success'){
            parseXmlAll(body, 'Errors').forEach(function(er){
              var ec = parseXmlTag(er, 'ErrorCode') || '?';
              var sm = parseXmlTag(er, 'ShortMessage') || '';
              var lm = parseXmlTag(er, 'LongMessage') || '';
              console.log('[EBAY] AddItem error ' + ec + ': ' + sm + ' — ' + lm);
            });
          }
          if((ack === 'Success' || ack === 'Warning') && itemId){
            // Pricing audit is informational. A fail verdict does not block AddItem.
            record.ebay_item_id = itemId;
            record.ebay_listing_url = 'https://www.ebay.com/itm/' + itemId;
            record.ebay_offer_status = 'ACTIVE';
            record.listed_at = new Date().toISOString();
            record.published_price = moneyPrice(record.listing && record.listing.suggested_price);
            record.published_at = record.listed_at;
            var wasScheduled = !!(opts.scheduleTime && !opts.reviseItemId);
            if(wasScheduled){ record.ebay_offer_status = 'SCHEDULED'; record.ebay_scheduled_time = opts.scheduleTime; }
            try { fs.writeFileSync(listingPath, JSON.stringify(record, null, 2)); } catch(_e){}
            try { recomputePricingRules(); } catch(_re){ console.log('[PRICE] rules rebuild failed: ' + _re.message); }
            callback(null, {item_id: itemId, listing_url: record.ebay_listing_url, scheduled: wasScheduled, schedule_time: wasScheduled ? opts.scheduleTime : null});
            return;
          }
          var msgs = parseEbayErrors(body);
          var blob = (msgs.join(' ') + ' ' + ebayErrorCodes(body).join(' ')).toLowerCase();
          if(!skipAutoAccept && ops.bestOfferUnsupported(body)){
            skipAutoAccept = true;
            var offerCats = sellerSettings.unsupported_categories || [];
            if(offerCats.indexOf(String(categoryId)) < 0){
              offerCats.push(String(categoryId));
              sellerSettings.unsupported_categories = offerCats;
              try { writeSellerSettings(sellerSettings); } catch(offerErr){}
            }
            console.log('[EBAY] SKU ' + sku + ' category does not support auto-accept — listing without it');
            attempt();
            return;
          }
          // Seller opted into business policies -> fetch policies and retry with SellerProfiles
          if((/business polic|opted in|seller profile|21919456/.test(blob)) && !triedPolicies){
            triedPolicies = true;
            console.log('[EBAY] seller uses business policies — fetching policy IDs and retrying with SellerProfiles');
            fetchEbayPolicies(function(pe, pol){ if(!pe && pol) policies = pol; attempt(); });
            return;
          }
          // ── CONDITION errors MUST be tested before category errors ──
          // eBay error 21916883 reads "Invalid condition id ... invalid for the selected primary
          // CATEGORY id". The old category branch matched a bare /category/, so this condition error
          // was mislabeled a CATEGORY ERROR and forced the listing into the 183446 fallback — which
          // then failed its own leaf check (error 87). That is the real source of the "not a leaf"
          // failures, and it is also why manually re-entering the correct category never helped:
          // the category was never the problem, and the fallback overwrote it every time.
          if(/21916883|invalid condition|condition id|conditionid/.test(blob) && condIdx < condFallbacks.length - 1){
            var rejectedCondition = condIdx >= 0 ? condFallbacks[condIdx] : forcedCondition;
            condIdx++;
            console.log('[EBAY] CONDITION ERROR for SKU', sku, '- eBay rejected condition', rejectedCondition, 'for category', categoryId,
              '(' + (msgs.join('; ') || ('code ' + ebayErrorCodes(body).join(','))) + ')');
            console.log('[EBAY] condition invalid — retrying with condition ID', condFallbacks[condIdx], '(fallback after eBay rejected', rejectedCondition + ')');
            attempt(); return;
          }
          // Category not a leaf (error 87). Matched ONLY on explicit leaf/87 signals — never on the
          // bare word "category", which appears in unrelated error text (see above).
          if((/\b87\b|not a leaf|leaf category/.test(blob)) && String(categoryId) !== '183446' && !triedLeafFallback){
            triedLeafFallback = true;
            console.log('[EBAY] CATEGORY ERROR for SKU', sku, '- category', categoryId,
              'rejected (' + (msgs.join('; ') || ('code ' + ebayErrorCodes(body).join(','))) + ') — falling back to 183446');
            categoryId = 183446;
            // A category change invalidates the condition: valid IDs are per-category. Re-derive the
            // condition (and required specifics) for the new category before retrying.
            recheckCategory(183446, function(){ attempt(); });
            return;
          }
          // Any other condition-related rejection -> retry 3000, then 1000
          if(/condition/.test(blob) && condIdx < condFallbacks.length - 1){
            condIdx++;
            console.log('[EBAY] condition invalid — retrying with condition ID', condFallbacks[condIdx]);
            attempt(); return;
          }
          // Title too long -> truncate to 80 and retry
          if(/title/.test(blob) && !titleTrunc){
            titleTrunc = true;
            var longTitle = String(record.listing.title || '');
            record.listing.title = /\bsealed\b/i.test(longTitle) ? conditionPolicy.capTitle(longTitle, 'Sealed') : longTitle.slice(0, 80);
            console.log('[EBAY] title too long — truncating to 80 and retrying');
            attempt(); return;
          }
          // Duplicate SKU / existing listing -> revise the existing ItemID instead of creating new
          if((/duplicate|already have|already a listing|21919067|37|already exist/.test(blob)) && !reviseId && record.ebay_item_id){
            reviseId = record.ebay_item_id;
            console.log('[EBAY] duplicate SKU — switching to ReviseFixedPriceItem for ItemID', reviseId);
            attempt(); return;
          }
          callback(new Error('eBay ' + callName + ' failed: ' + (msgs.join(' | ') || ('HTTP ' + sc))));
        });
      }

      // ── Resolve a LEAF category with valid conditions ──
      // getSuggestedCategory (Taxonomy API) returns a single leaf-guaranteed suggestion; a
      // GetCategoryFeatures call reads its valid ConditionIDs. If no suggestion is found at all,
      // fall back to 183446.
      // Re-resolve everything that is PER-CATEGORY after the category changes mid-flight: leaf status,
      // valid condition IDs, and required item specifics. Without this, a category fallback keeps the
      // previous category's condition (invalid here) and its required specifics (wrong here), so the
      // retry fails for a brand-new reason. Also self-heals the hardcoded 183446 fallback: if 183446
      // is itself no longer a leaf, we search for a real leaf instead of retrying a dead constant.
      function recheckCategory(newCatId, done, _depth){
        _depth = _depth || 0;
        if(_depth > 2){ console.log('[EBAY] SKU', sku, 'category recheck depth exceeded — retrying as-is'); done(); return; }
        getCategoryFeatures(newCatId, token, function(fErr, feat){
          var isLeaf = !!(feat && feat.leaf === true);
          var conds = (feat && feat.conditions) || [];
          if(!fErr && isLeaf){
            categoryId = newCatId;
            record.ebay_category_id = newCatId;
            if(conds.length){
              record.ebay_valid_conditions = conds;
            }
            var rechecked = resolvePublishCondition(record, conds);
            forcedCondition = rechecked.id;
            condIdx = -1; // new category -> restart the condition ladder from the derived value
            if(rechecked.note) console.log('[EBAY] SKU ' + sku + ' ' + rechecked.note + '. If eBay rejects it, the condition fallback will retry.');
            console.log('[EBAY] SKU', sku, 'category', newCatId, 'valid conditions [' + (conds.join(',') || 'none') + '] — using', forcedCondition);
            getCategorySpecifics(newCatId, token, function(spErr, specs){
              if(!spErr && specs && specs.required){
                record.ebay_required_specifics = specs.required;
                var is = record.listing.item_specifics = record.listing.item_specifics || {};
                var have = Object.keys(is).map(function(k){ return k.toLowerCase(); });
                specs.required.forEach(function(n){ if(have.indexOf(String(n).toLowerCase()) < 0) is[n] = 'Not Specified'; });
              }
              try { fs.writeFileSync(listingPath, JSON.stringify(record, null, 2)); } catch(_e){}
              done();
            });
            return;
          }
          // 183446 (or whatever fallback) is not usable — find a genuine leaf instead of looping.
          // getSuggestedCategory now returns the Taxonomy API's single top (guaranteed-leaf)
          // suggestion, so recheckCategory's own leaf/conditions/specifics re-derivation on the
          // recursive call below is all the confirmation needed — no separate candidate loop.
          console.log('[EBAY] SKU', sku, 'fallback category', newCatId, 'is NOT a usable leaf' +
            (fErr ? (' (' + fErr.message + ')') : '') + ' — searching for a real leaf category');
          getSuggestedCategory(record.listing.title, token, function(scErr, cat){
            if(scErr || !cat){ console.log('[EBAY] SKU', sku, 'no suggested category available (' + (scErr ? scErr.message : 'none') + ') — retrying as-is'); done(); return; }
            console.log('[EBAY] SKU', sku, 'recovered leaf category', cat.category_id, '(' + cat.category_name + ') via Taxonomy suggestion');
            recheckCategory(cat.category_id, done, _depth + 1);
          });
        });
      }
      function finalizeCategory(catId, catName, conditions){
        if(String(catId) === '183446' && !record.category_confirmed){
          callback(new Error('Cannot list — the category is still the generic Other Consumer Electronics fallback. Confirm a real category on the card before listing.'));
          return;
        }
        categoryId = catId;
        record.ebay_category_id = catId;
        record.ebay_category_name = catName;
        if(conditions && conditions.length) record.ebay_valid_conditions = conditions;
        // Keyword conditions (sealed, NOS, open box) apply even when this category did not
        // return a valid-conditions list. A grade the operator actually chose still wins.
        // If eBay rejects the id, the condition fallback below retries and logs it.
        try {
          var picked = resolvePublishCondition(record, conditions || []);
          forcedCondition = picked.id;
          if(picked.note) console.log('[EBAY] SKU ' + sku + ' ' + picked.note + '. If eBay rejects it, the condition fallback will retry.');
          else console.log('[EBAY] SKU ' + sku + ' condition ' + picked.id + ' (' + (picked.decision && picked.decision.name) + ', ' + (picked.decision && picked.decision.source) + ')');
        } catch(e){
          console.log('[EBAY] SKU ' + sku + ' condition resolve failed: ' + e.message);
        }
        console.log('[EBAY] category resolved for SKU', sku, '->', catId, '(' + catName + ') | leaf | conditions', (conditions||[]).join(',') || 'n/a', '| using condition', forcedCondition);
        // Required item specifics for this category -> auto-fill any missing ones (known-model
        // knowledge first, then a generic fallback — never a blind "Not Specified" that could
        // itself be a wrong/unhelpful value for a spec-shaped field).
        var _lotCtx = { isLot: (record.quantity > 1) || !!(record.listing && record.listing.is_lot) };
        getCategorySpecifics(catId, token, function(spErr, specs){
          if(!spErr && specs){
            record.ebay_required_specifics = specs.required;
            var is = record.listing.item_specifics = record.listing.item_specifics || {};
            if(specs.required && specs.required.length){
              autoFillRequiredSpecifics(is, specs.required, { model: is.Model, isLot: _lotCtx.isLot });
              console.log('[EBAY] category', catId, 'required specifics:', specs.required.join(', '));
            }
          }
          try { fs.writeFileSync(listingPath, JSON.stringify(record, null, 2)); } catch(_e){}
          // FIX 2: cross-check the category's required aspects (Taxonomy API) too — a second,
          // independent source may name a field GetCategorySpecifics didn't. Auto-fill those as well.
          getItemAspectsForCategory(catId, token, function(_aErr, requiredAspects){
            if(requiredAspects && requiredAspects.length){
              var isObj = record.listing.item_specifics || {};
              var haveKeys = Object.keys(isObj).map(function(k){ return String(k).toLowerCase(); });
              var missing = requiredAspects.filter(function(name){ return haveKeys.indexOf(String(name).toLowerCase()) < 0; });
              if(missing.length){
                autoFillRequiredSpecifics(isObj, missing, { model: isObj.Model, isLot: _lotCtx.isLot });
                console.log('[EBAY] SKU', sku, 'auto-filled aspects from Taxonomy cross-check:', missing.join(', '));
                try { fs.writeFileSync(listingPath, JSON.stringify(record, null, 2)); } catch(_e2){}
              }
            }
            attempt();
          });
        });
      }
      function fallbackCategory(reason){
        console.log('[EBAY] SKU', sku, '- ' + reason + ' — falling back to 183446 (Other Consumer Electronics)');
        getCategoryFeatures(183446, token, function(fe, feat){
          finalizeCategory(183446, 'Other Consumer Electronics (fallback)', (feat && feat.conditions) || []);
        });
      }
      // Pre-flight category resolution (Error [87] prevention): prefer a confirmed/known category
      // (prior attempt -> identifier -> AI), but treat missing/0/"(set)" as unusable up front — those
      // fall straight through to auto-resolution via the Taxonomy API instead of ever reaching
      // eBay. A known category that turns out NOT to be a leaf also auto-resolves now (previously this
      // BLOCKED the listing with needs_category_review) — resolveLeafCategoryFromTitle guarantees a
      // real leaf or falls back to 183446, so AddItem is never sent with a non-leaf or missing category.
      var rawKnownCat = record.ebay_category_id
        || (meta.identified_item && meta.identified_item.ebay_category_id)
        || (listing && listing.category_id)
        || null;
      var knownCat = isUsableCategoryId(rawKnownCat) ? rawKnownCat : null;
      var catSource = record.category_source
        || (meta.identified_item && meta.identified_item.category_source)
        || null;
      if(!knownCat && rawKnownCat){
        console.log('[EBAY] SKU', sku, 'category', JSON.stringify(rawKnownCat), 'is not usable (missing/0/"(set)") — auto-resolving via the Taxonomy API');
      }
      if(knownCat && catSource === 'ebay_browse'){
        // eBay's Browse API leafCategoryIds are leaf categories by definition — trust, skip validation.
        console.log('[EBAY] SKU', sku, 'using known category', knownCat, '(leaf confirmed by Browse API — skipping validation)');
        getCategoryFeatures(knownCat, token, function(fe, feat){
          var nm = record.ebay_category_name || (meta.identified_item && meta.identified_item.ebay_category_name) || '';
          finalizeCategory(knownCat, nm, (feat && feat.conditions) || []);
        });
        return;
      }
      function autoResolveCategory(reason){
        var catItem = {
          brand: (listing.item_specifics && listing.item_specifics.Brand) || '',
          model: (listing.item_specifics && listing.item_specifics.Model) || '',
          product_type: (listing.item_specifics && listing.item_specifics.Type) || '',
          title: listing.title
        };
        resolveLeafCategoryFromTitle(catItem, token, function(rErr, cat){
          if(rErr || !cat){ fallbackCategory(reason + (rErr ? (': ' + rErr.message) : ': no leaf found')); return; }
          console.log('[EBAY] SKU', sku, '— ' + reason + ' — auto-resolved leaf category', cat.id, '(' + cat.name + ')');
          finalizeCategory(cat.id, cat.name, cat.conditions || []);
        });
      }
      // A category already sitting at 183446 (the generic "Other Consumer Electronics" fallback)
      // is always worth one attempt at a more specific leaf before we accept it — this is exactly
      // how a card gets stuck at 183446 forever otherwise: it's a valid leaf, so the leaf-check
      // below would just trust it and never try again. Re-resolve using the clean-query priority
      // order; fallbackCategory (183446 again) is still the safety net if nothing better is found.
      if(knownCat && String(knownCat) === '183446'){
        autoResolveCategory('category is the generic 183446 fallback — attempting a more specific leaf');
        return;
      }
      if(knownCat){
        validateLeafCategory(knownCat, function(_kErr, isLeaf){
          if(isLeaf !== false){
            console.log('[EBAY] SKU', sku, 'using known category', knownCat, isLeaf === true ? '(leaf confirmed)' : '(leaf check inconclusive, keeping it)');
            getCategoryFeatures(knownCat, token, function(fe, feat){
              var nm = record.ebay_category_name || (meta.identified_item && meta.identified_item.ebay_category_name) || '';
              finalizeCategory(knownCat, nm, (feat && feat.conditions) || []);
            });
          } else {
            autoResolveCategory('known category ' + knownCat + ' is not a leaf');
          }
        });
        return;
      }
      autoResolveCategory('no known category');
    });
  }
}

// ── LISTINGS STORAGE (FIX 3) ──
// loadListings always scans item folders and assembles fresh from each
// items/[sku]/listing.json, then writes the listings.json cache. This means
// listings survive partial /tmp wipes as long as item folders exist.
function loadListings(){
  var itemsDir = path.join(DATA_DIR, 'items');
  var out = [];
  try {
    fs.readdirSync(itemsDir).forEach(function(f){
      var lp = path.join(itemsDir, f, 'listing.json');
      if(fs.existsSync(lp)){
        try { out.push(JSON.parse(fs.readFileSync(lp, 'utf8'))); } catch(e){}
      }
    });
  } catch(e){}
  out.sort(function(a,b){ return (b.sku||0) - (a.sku||0); });
  saveListings(out);
  return out;
}
function saveListings(listings){
  var lp = path.join(DATA_DIR, 'listings.json');
  try{ fs.writeFileSync(lp, JSON.stringify(listings)); }catch(e){ console.log('[SAVE] Error:',e.message); }
}
function rebuildListings(){
  var l = loadListings();
  console.log('[REBUILD] Assembled', l.length, 'listings from item folders');
  return l;
}

function sanitizeForFilename(s){
  return String(s||'').replace(/[^a-z0-9]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,40) || 'item';
}

// ── Spec Verifier badge (and click-to-open report panel) for a card ──
// Reads listing.spec_verifier (research accuracy). Records without the field show "Not run".
function renderListingBadges(sku, listing){
  listing = listing || {};
  var skuStr = String(sku);
  function esc(s){ return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  var spec = listing.spec_verifier || null;

  var checkerBadge = '', conflictBadge = '';

  // Spec Verifier badge (research accuracy)
  var sColor, sLabel;
  if(!spec){ sColor = '#757575'; sLabel = '&#10067; Not run'; }
  else {
    var nCorr = (spec.corrections_made && spec.corrections_made.length) || 0;
    var nUnv = (spec.unverified_claims && spec.unverified_claims.length) || 0;
    if(nCorr > 0){ sColor = '#1565c0'; sLabel = '&#128295; Fixed ' + nCorr + ' spec' + (nCorr === 1 ? '' : 's'); }
    else if(nUnv > 0){ sColor = '#f9a825'; sLabel = '&#9888; Unverified'; }
    else if(spec.item_confirmed){ sColor = '#2e7d32'; sLabel = '&#9989; Verified'; }
    else { sColor = '#f9a825'; sLabel = '&#9888; Unverified'; }
  }
  var specBadge = '<span onclick="toggleCardSpec(\'' + skuStr + '\')" title="Spec Verifier — research accuracy. Click for report." style="display:inline-block;cursor:pointer;background:' + sColor + ';color:#fff;padding:3px 10px;border-radius:11px;font-size:12px;font-weight:bold;">Spec Verifier: ' + sLabel + '</span>';

  var cpan = '';

  // Spec Verifier report panel
  var span = '<div id="specpanel_' + skuStr + '" style="display:none;margin:0 16px 8px;background:#fafafa;border:1px solid #e0e0e0;border-radius:6px;padding:10px 12px;font-size:12.5px;color:#444;">';
  if(spec){
    span += '<div style="font-weight:bold;margin-bottom:4px;">Item confirmed: ' + (spec.item_confirmed ? '<span style="color:#2e7d32;">Yes</span>' : '<span style="color:#c62828;">No</span>') + '</div>';
    var scorr = Array.isArray(spec.corrections_made) ? spec.corrections_made : [];
    var srej = Array.isArray(spec.rejected) ? spec.rejected : [];
    var sunv = Array.isArray(spec.unverified_claims) ? spec.unverified_claims : [];
    var sver = Array.isArray(spec.verified_claims) ? spec.verified_claims : [];
    if(scorr.length){ span += '<div style="font-weight:bold;color:#1565c0;margin-top:6px;">Corrections made:</div><ul style="margin:4px 0 4px 18px;">'; scorr.forEach(function(c){ span += '<li>' + (c.field ? esc(c.field) + ': ' : '') + esc(c.old == null || c.old === '' ? '(new)' : c.old) + ' &rarr; ' + esc(c.new) + (c.source ? (' <span style="color:#888;">(' + esc(c.source) + ')</span>') : '') + '</li>'; }); span += '</ul>'; }
    if(srej.length){ span += '<div style="font-weight:bold;color:#8d6e00;margin-top:6px;">Rejected (protected / not on allowlist):</div><ul style="margin:4px 0 4px 18px;">'; srej.forEach(function(rj){ span += '<li>' + esc(rj.field || '') + ' &mdash; ' + esc(rj.reason || '') + '</li>'; }); span += '</ul>'; }
    if(sunv.length){ span += '<div style="font-weight:bold;color:#8d6e00;margin-top:6px;">Unverified claims:</div><ul style="margin:4px 0 4px 18px;">'; sunv.forEach(function(u){ span += '<li>' + esc((u && u.claim) ? u.claim : u) + ((u && u.reason) ? (' <span style="color:#888;">— ' + esc(u.reason) + '</span>') : '') + '</li>'; }); span += '</ul>'; }
    span += '<div style="margin-top:6px;color:#2e7d32;">Verified claims: ' + sver.length + '</div>';
  } else { span += '<div style="color:#757575;">Spec Verifier has not run for this listing yet.</div>'; }
  span += '</div>';

  var gateBar = '';

  return '<div style="padding:8px 16px;background:#fff;border-bottom:1px solid #eee;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">' + checkerBadge + conflictBadge + specBadge + '</div>' + gateBar + cpan + span;
}

// ── DUAL PIPELINE (ADDITIVE): render a shared header + two pipeline cards for one SKU ──
// Gemini card (teal/blue accent) and Sonnet card (purple accent) side by side, each with a
// checker badge/report, per-pipeline title/price editing, Regenerate, and List on eBay. The
// shared header carries item-level fields (photos, weight, category, dimensions, specifics)
// that both pipelines share. Uses the SAME client-side edit functions as the single card.
function buildDualCardHtml(r, i, colors, ebayStat){
  colors = colors || ['#1565c0'];
  var sku = r.sku;
  var skuStr = String(sku);
  var meta = r.meta || {};
  var listing = r.listing || {};
  var headerColor = colors[i % colors.length];
  var quantity = (r.quantity && r.quantity > 1) ? r.quantity : ((meta.quantity && meta.quantity > 1) ? meta.quantity : 1);
  var itemName = (listing.title) || (r.visionData && r.visionData.item_name) || ('SKU ' + sku);
  function attr(s){ return String(s == null ? '' : s).replace(/"/g, '&quot;'); }
  function esc(s){ return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // ── shared photo stems (same selection as the single card) ──
  var stems = (r.outputPhotos && r.outputPhotos.length) ? r.outputPhotos.slice() : [];
  if(stems.length === 0){ var pc = r.photoCount || meta.photoCount || 0; for(var sp = 1; sp <= pc; sp++) stems.push('photo_' + sp); }
  var _tp = (r.testingPhotos || (meta && meta.testingPhotos) || []).map(function(f){ return String(f).replace(/\.jpg$/i, ''); });
  if(_tp.length){ var _have = {}; stems.forEach(function(s){ _have[String(s).replace(/\.jpg$/i, '')] = true; }); var _miss = _tp.filter(function(s){ return !_have[s]; }); if(_miss.length){ stems = stems.slice(0, 1).concat(_miss, stems.slice(1)); } }
  var photoCount = stems.length;
  var photoStrip = '';
  if(photoCount > 0){
    var thumbs = '';
    for(var p = 0; p < Math.min(photoCount, 24); p++){
      var st = stems[p];
      thumbs += '<div class="lp-thumb" data-sku="' + skuStr + '" data-stem="' + st + '" style="position:relative;flex:0 0 auto;cursor:grab;">'
        + '<div class="lp-grip" title="Drag to reorder" style="position:absolute;top:0;left:0;bottom:0;width:28px;display:flex;align-items:center;justify-content:center;z-index:2;background:rgba(0,0,0,0.45);color:#fff;border-radius:6px 0 0 6px;font-size:15px;cursor:grab;touch-action:none;">&#9776;</div>'
        + '<img class="lp-lightboxable" src="/api/photo/' + skuStr + '/' + st + '" onclick="openLightbox(this)" style="width:82px;height:82px;object-fit:cover;border-radius:6px;border:2px solid ' + (st.indexOf('test_photo') === 0 ? '#2e7d32' : '#e0e0e0') + ';cursor:pointer;">'
        + '<button class="thumb-del-btn" onclick="deletePhoto(\'' + skuStr + '\',\'' + st + '\',this)" title="Delete photo" style="position:absolute;top:-7px;right:-7px;width:22px;height:22px;border-radius:50%;border:none;background:#c62828;color:#fff;font-size:14px;font-weight:bold;line-height:1;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,0.4);">&times;</button>'
        + '</div>';
    }
    photoStrip = '<div style="font-size:11px;font-weight:bold;color:#888;letter-spacing:0.08em;text-transform:uppercase;margin:6px 0;">Photos (' + photoCount + ') &middot; weight photo excluded &middot; drag &#9776; to reorder <span class="lp-order-msg" style="font-weight:bold;margin-left:8px;"></span></div>'
      + '<button onclick="reverseCardPhotoOrder(\'' + skuStr + '\', this)" style="width:100%;padding:12px;margin-bottom:8px;border:2px solid #1565c0;border-radius:6px;cursor:pointer;font-size:14px;font-weight:bold;background:#eef5ff;color:#1565c0;">&#8646; REVERSE PHOTO ORDER</button>'
      + '<div class="lp-photostrip" style="display:flex;gap:8px;overflow-x:auto;padding:6px 2px 10px;">' + thumbs + '</div>';
  }

  // ── shared info row (weight / category / dimensions / shipping) — item-level edit fns ──
  var wtier = r.shipping_tier || meta.shipping_tier || null;
  var eff = effectiveShipping(r);
  var hasWeight = !!(wtier && ((wtier.rawLbs || 0) > 0 || (wtier.rawOz || 0) > 0));
  var infoRow = '<div style="background:#f5f5f5;border-bottom:1px solid #ddd;padding:8px 16px;font-size:12.5px;color:#444;display:flex;flex-wrap:wrap;gap:6px 18px;">'
    + '<span><b>Shelf:</b> ' + (meta.shelf || '&mdash;') + '</span>'
    + (wtier ? ('<span><b>Weight:</b> <span id="wt_' + skuStr + '" data-sku="' + skuStr + '" data-lbs="' + wtier.rawLbs + '" data-oz="' + wtier.rawOz + '" onclick="editWeight(this)" title="Click to edit weight" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">' + wtier.rawLbs + ' lbs ' + wtier.rawOz + ' oz &rarr; Tier ' + (wtier.tier != null ? wtier.tier : '?') + ' | ' + (wtier.boxSize || '') + '</span> <span id="wtmsg2_' + skuStr + '" style="font-weight:bold;"></span></span>') : ((r.weight || meta.weight) ? '<span><b>Weight:</b> ' + (r.weight || meta.weight) + '</span>' : ''))
    + '<span><b>Custom SKU:</b> ' + (listing.custom_sku || (skuStr + (meta.shelf ? '-' + meta.shelf : ''))) + '</span>'
    + '<span><b>eBay Category:</b> <span id="cat_' + skuStr + '" data-sku="' + skuStr + '" data-catid="' + (r.ebay_category_id || listing.category_id || '') + '" onclick="editCategory(this)" title="Click to edit category ID" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">' + ((r.ebay_category_id || listing.category_id) ? ((r.ebay_category_name ? r.ebay_category_name + ' ' : '') + '(' + (r.ebay_category_id || listing.category_id) + ')') : '(set)') + '</span> <span id="catmsg_' + skuStr + '" style="font-weight:bold;"></span></span>'
    + shipCellHtml(eff, skuStr)
    + pkgCellHtml(eff, skuStr)
    + '<span><b>Box:</b> <span id="dim_' + skuStr + '" data-sku="' + skuStr + '" onclick="editDims(this)" title="Click to edit dimensions (LxWxH inches)" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">' + (eff.boxSize || '(set)') + '</span> <span id="dimmsg_' + skuStr + '" style="font-weight:bold;"></span></span>'
    + boxPathHtml(r, skuStr)
    + recalculateBoxButtonHtml(skuStr)
    + enteredMeasureHtml(r)
    + packageFitWarningHtml(r)
    + '<span style="display:inline-flex;align-items:center;gap:6px;"><label for="qty_' + skuStr + '"><b>Qty:</b></label><input id="qty_' + skuStr + '" type="number" min="1" max="99" value="' + quantity + '" style="width:56px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;"><button onclick="saveQty(\'' + skuStr + '\')" style="padding:4px 10px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#455a64;color:#fff;">Save</button><span id="qtymsg_' + skuStr + '" style="font-size:12px;"></span></span>'
    + '</div>';
  var weightEntry = !hasWeight ?
    '<div style="background:#fff8e1;border-bottom:1px solid #f9a825;padding:8px 16px;font-size:12.5px;color:#8d6e00;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
    + '<div style="width:100%;font-weight:bold;">&#9888; Scale reading (raw — packing added automatically):</div>'
    + '<input id="wtlb_' + skuStr + '" type="number" min="0" step="1" placeholder="lb" style="width:64px;padding:4px 6px;border:1px solid #f9a825;border-radius:4px;font-size:13px;"><span>lb</span>'
    + '<input id="wtoz_' + skuStr + '" type="number" min="0" step="0.1" placeholder="oz" style="width:64px;padding:4px 6px;border:1px solid #f9a825;border-radius:4px;font-size:13px;"><span>oz</span>'
    + '<button onclick="saveWeight(\'' + skuStr + '\')" style="padding:5px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#f9a825;color:#fff;">Save Weight</button>'
    + '<span id="wtmsg_' + skuStr + '" style="font-weight:bold;"></span>'
    + '</div>' : '';

  // ── shared item specifics (record-level; editSpec / addSpec) ──
  var spec = (listing.item_specifics && typeof listing.item_specifics === 'object') ? listing.item_specifics : {};
  var specKeys = Object.keys(spec).filter(function(k){ var t = String(k).trim(); return !(/^serial(\s|_)?(number|no\.?|#)?$/i.test(t) || /^s\/?n$/i.test(t)); });
  var catId = r.ebay_category_id || listing.category_id || '';
  var detailRows = '';
  if(catId){ detailRows += '<tr><td style="border:1px solid #e0e0e0;padding:5px 8px;font-weight:bold;width:35%;background:#eef5ff;">eBay Category</td><td style="border:1px solid #e0e0e0;padding:5px 8px;background:#eef5ff;">' + (r.ebay_category_name ? r.ebay_category_name + ' ' : '') + '(' + catId + ')</td></tr>'; }
  specKeys.forEach(function(k){
    var v = spec[k]; v = Array.isArray(v) ? v.join(', ') : (v == null ? '' : v);
    var fAttr = String(k).replace(/"/g, '&quot;');
    var valCell = String(v).trim() ? esc(String(v)) : '<span style="color:#bbb;">(tap to add)</span>';
    detailRows += '<tr><td style="border:1px solid #e0e0e0;padding:5px 8px;font-weight:bold;width:35%;background:#fafafa;">' + esc(k) + '</td>'
      + '<td class="spec-val" data-sku="' + skuStr + '" data-field="' + fAttr + '" onclick="editSpec(this)" title="Click to edit" style="border:1px solid #e0e0e0;padding:5px 8px;cursor:pointer;">' + valCell + '</td></tr>';
  });
  var specHtml = '';
  if(detailRows){
    specHtml = '<details style="margin:10px 16px;"><summary style="cursor:pointer;font-size:12px;font-weight:bold;color:#1565c0;">eBay Details &mdash; Category &amp; Item Specifics (' + specKeys.length + ')</summary>'
      + '<table style="border-collapse:collapse;width:100%;font-size:12.5px;color:#444;margin-top:8px;">' + detailRows + '</table>'
      + '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center;">'
      + '<input id="nf_name_' + skuStr + '" type="text" placeholder="Field name" style="flex:1;min-width:110px;padding:5px 7px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;">'
      + '<input id="nf_val_' + skuStr + '" type="text" placeholder="Value" style="flex:1;min-width:110px;padding:5px 7px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;">'
      + '<button onclick="addSpec(\'' + skuStr + '\')" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12.5px;font-weight:bold;background:#455a64;color:#fff;">Add field</button>'
      + '<span id="specmsg_' + skuStr + '" style="font-weight:bold;font-size:12px;"></span></div></details>';
  }

  // ── checker badge + report panel ──

  // ── one pipeline card ──
  function pcard(pl, view){
    view = view || {};
    var accent = pl === 'gemini' ? '#00838f' : '#6a1b9a';
    var label = pl === 'gemini' ? '&#9889; Gemini Flash (B)' : '&#9881; Main Pipeline (Gemini Flash)';
    var otherName = pl === 'gemini' ? 'Main Pipeline' : 'Gemini Flash (B)';
    var status = view.status || 'complete';
    var listedThis = (r.listed_pipeline === pl) && r.ebay_item_id;
    var isSuperseded = (status === 'superseded') || (r.listed_pipeline && r.listed_pipeline !== pl);

    var checkbox = (!r.ebay_item_id && !isSuperseded && status === 'complete') ?
      '<label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:normal;cursor:pointer;"><input type="checkbox" class="bulkSel" value="' + skuStr + '" data-pipeline="' + pl + '" onchange="bulkPick(this)" style="width:16px;height:16px;cursor:pointer;">Select</label>' : '';
    var head = '<div style="background:' + accent + ';color:#fff;padding:8px 12px;font-size:13px;font-weight:bold;display:flex;align-items:center;justify-content:space-between;gap:8px;">'
      + '<span>' + label + '</span>' + checkbox + '</div>';

    var overlay = '<div id="superseded_' + pl + '_' + skuStr + '" style="' + (isSuperseded ? 'display:flex;' : 'display:none;') + 'position:absolute;inset:0;background:rgba(110,110,110,0.55);color:#fff;align-items:center;justify-content:center;flex-direction:column;border-radius:6px;z-index:5;font-weight:bold;text-align:center;padding:12px;">'
      + '<div style="font-size:17px;">Superseded</div>'
      + '<div style="font-size:12px;margin-top:5px;">Listed using ' + otherName + ' version</div>'
      + '</div>';

    var body;
    if(status === 'failed'){
      body = '<div style="padding:18px 12px;text-align:center;color:#c62828;font-weight:bold;">Generation failed'
        + '<div style="margin-top:10px;"><button id="regbtn_' + pl + '_' + skuStr + '" onclick="doRegenPipe(\'' + skuStr + '\',\'' + pl + '\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#37474f;color:#fff;">&#8634; Regenerate</button>'
        + ' <span id="regmsg_' + pl + '_' + skuStr + '" style="font-weight:bold;font-size:12px;"></span></div></div>';
    } else if(status === 'pending'){
      body = '<div style="padding:22px 12px;text-align:center;color:#666;font-weight:bold;">Generating&hellip;</div>';
    } else {
      var title = view.title || itemName;
      var cond = view.condition_box || 'See photos.';
      var desc = view.description_html || ('<p>' + esc(title) + '</p>');
      var suggest = view.suggested_price || 0;
      var accept = view.accept_price || 0;
      var decline = view.decline_price || 0;
      var listBtn;
      if(listedThis){
        listBtn = '<a href="' + (r.ebay_listing_url || ('https://www.ebay.com/itm/' + r.ebay_item_id)) + '" target="_blank" style="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;text-decoration:none;">Listed &#10003;</a>';
      } else if(isSuperseded){
        listBtn = '<button id="ebtn_' + pl + '_' + skuStr + '" disabled style="padding:8px 16px;border:none;border-radius:4px;font-size:13px;font-weight:bold;background:#9e9e9e;color:#fff;opacity:0.6;cursor:not-allowed;">Superseded</button>';
      } else {
        listBtn = '<button id="ebtn_' + pl + '_' + skuStr + '" onclick="listEbayPipe(\'' + skuStr + '\',\'' + pl + '\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#0064d2;color:#fff;">List on eBay</button>';
      }
      body = '<div style="padding:12px;">'
        + '<div id="title_' + pl + '_' + skuStr + '" data-sku="' + skuStr + '" data-pipeline="' + pl + '" data-raw="' + attr(title) + '" onclick="editTitlePipe(this)" title="Click to edit title (eBay limit 80 chars)" style="font-size:14px;font-weight:bold;cursor:pointer;border-bottom:1px dashed #bbb;margin-bottom:6px;">' + esc((quantity > 1 ? 'LOT OF ' + quantity + ': ' : '') + title) + '</div>'
        + '<div style="background:#f5f5f5;border-radius:4px;padding:6px 8px;font-size:12.5px;color:#444;display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0;">'
        + '<span><b>Suggest:</b> $<span id="sug_' + pl + '_' + skuStr + '" data-sku="' + skuStr + '" data-pipeline="' + pl + '" onclick="editSuggestPipe(this)" title="Click to edit listing price" style="cursor:pointer;border-bottom:1px dashed #1565c0;color:#1565c0;">' + suggest + '</span> <span id="sugmsg_' + pl + '_' + skuStr + '" style="font-weight:bold;"></span></span>'
        + '<span><b>Accept:</b> $' + accept + '</span><span><b>Decline:</b> $' + decline + '</span>'
        + '</div>'
        + '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">'
        + '<button id="btn_t_' + pl + '_' + skuStr + '" onclick="cp(this.id.slice(4))" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#1565c0;color:#fff;">Copy Title</button>'
        + '<button id="btn_c_' + pl + '_' + skuStr + '" onclick="cp(this.id.slice(4))" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#37474f;color:#fff;">Copy Condition Box</button>'
        + '<button id="btn_h_' + pl + '_' + skuStr + '" onclick="cp(this.id.slice(4))" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#2e7d32;color:#fff;">Copy HTML Description</button>'
        + '<button id="regbtn_' + pl + '_' + skuStr + '" onclick="toggleRegenPipe(\'' + skuStr + '\',\'' + pl + '\')" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#37474f;color:#fff;">&#8634; Regenerate</button>'
        + listBtn
        + '</div>'
        + '<div id="regpanel_' + pl + '_' + skuStr + '" style="display:none;margin-bottom:8px;background:#f5f5f5;border:1px solid #ddd;border-radius:6px;padding:8px 10px;">'
        + '<textarea id="regnotes_' + pl + '_' + skuStr + '" placeholder="Anything to fix or add? (optional)" style="width:100%;box-sizing:border-box;min-height:44px;padding:6px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;resize:vertical;"></textarea>'
        + '<div style="display:flex;align-items:center;gap:12px;margin-top:6px;">'
        + '<button onclick="doRegenPipe(\'' + skuStr + '\',\'' + pl + '\')" style="padding:6px 14px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;">Regenerate Now</button>'
        + '<span onclick="cancelRegenPipe(\'' + skuStr + '\',\'' + pl + '\')" style="color:#1565c0;font-size:13px;cursor:pointer;text-decoration:underline;">Cancel</span>'
        + '<span id="regmsg_' + pl + '_' + skuStr + '" style="font-weight:bold;font-size:12.5px;"></span>'
        + '</div></div>'
        + '<div style="font-size:16px;line-height:1.45;color:#555;overflow-wrap:anywhere;word-break:break-word;"><b>Condition:</b> ' + esc(cond) + '</div>'
        + '<textarea id="t_' + pl + '_' + skuStr + '" style="display:none;">' + esc(title) + '</textarea>'
        + '<textarea id="c_' + pl + '_' + skuStr + '" style="display:none;">' + esc(cond) + '</textarea>'
        + '<textarea id="h_' + pl + '_' + skuStr + '" style="display:none;">' + esc(desc) + '</textarea>'
        + '</div>';
    }
    return '<div id="pcard_' + pl + '_' + skuStr + '" style="position:relative;flex:1 1 330px;min-width:290px;background:#fff;border:1px solid #e0e0e0;border-radius:6px;overflow:hidden;">' + overlay + head + body + '</div>';
  }

  var header = '<div style="background:' + headerColor + ';color:#fff;padding:12px 16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">'
    + '<span style="background:rgba(255,255,255,0.25);border-radius:4px;padding:2px 8px;font-size:13px;font-weight:bold;">SKU ' + skuStr + '</span>'
    + '<span style="font-size:15px;font-weight:bold;flex:1;">' + esc((quantity > 1 ? 'LOT OF ' + quantity + ': ' : '') + itemName) + '</span>'
    + '<span style="background:rgba(255,255,255,0.28);padding:2px 8px;border-radius:4px;font-size:11px;font-weight:bold;">Dual Pipeline</span>'
    + (quantity > 1 ? '<span style="background:#2e7d32;color:#fff;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:bold;">QTY: ' + quantity + '</span>' : '')
    + listingConditionBadge(r, skuStr)
    + '<button onclick="deleteListing(\'' + skuStr + '\')" style="padding:5px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:rgba(0,0,0,0.25);color:#fff;">Remove</button>'
    + '</div>';

  return '<div id="card_' + skuStr + '" style="background:#fff;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.15);margin-bottom:28px;overflow:hidden;">'
    + header + infoRow + weightEntry
    + '<div style="padding:10px 16px 0;">' + photoStrip + '</div>'
    + specHtml
    + '<div style="padding:8px 16px 0;">' + conditionSubmitHtml(r, skuStr) + '</div>'
    + '<div style="display:flex;flex-wrap:wrap;gap:14px;padding:8px 16px 16px;">' + pcard('gemini', r.gemini) + pcard('sonnet', r.sonnet) + '</div>'
    + '</div>';
}

function generateListingsPage(listings, ebayStat, role, pageOpts){
  pageOpts = pageOpts || {};
  var answerRows = [];
  try { answerRows = backfillAnswerKey(); } catch(e){ answerRows = []; }
  ebayStat = ebayStat || {connected:false};
  var colors=['#1565c0','#2e7d32','#e65100','#6a1b9a','#00838f','#c62828','#37474f','#558b2f'];
  var cards = listings.map(function(r, i) {
    // CHANGE 1: single Gemini pipeline — always render ONE card. buildDualCardHtml is kept in the
    // file but is no longer called. Backward compat for legacy dual-test records: if record.listing
    // is empty but a gemini result exists, fill the missing copy fields from record.gemini.
    if((!r.listing || !r.listing.title) && r.gemini && r.gemini.title){
      r.listing = r.listing || {};
      ['title','condition_box','description_html','avg_sold_price','price_low','price_high','suggested_price','accept_price','decline_price','item_specifics','is_lot','lot_quantity','checker','spec_verifier'].forEach(function(k){ if(r.listing[k] === undefined && r.gemini[k] !== undefined) r.listing[k] = r.gemini[k]; });
    }
    var sku = r.sku;
    var meta = r.meta||{};
    var listing = r.listing||{};
    var headerColor = colors[i%colors.length];
    var price = listing.avg_sold_price||0;
    var suggest = listing.suggested_price||Math.round(price*0.9);
    var accept = listing.accept_price||Math.round(price*0.8);
    var decline = listing.decline_price||Math.round(price*0.6);
    var skuStr = String(sku);
    var quantity = (r.quantity && r.quantity > 1) ? r.quantity : ((meta.quantity&&meta.quantity>1)?meta.quantity:1);
    var threshold = (pageOpts.settings && pageOpts.settings.min_threshold) || r.threshold || 30;
    var below = (r.belowThreshold) || (price > 0 && price < threshold);
    var partsRepair = r.partsRepair || listing.parts_repair;
    // BUG 2: detect listings with no recorded weight so we can offer manual entry
    // FIX 2: weight comes from the stored shipping tier (raw lbs/oz). Offer manual entry when missing.
    var wtier = r.shipping_tier || meta.shipping_tier || null;
    var eff = effectiveShipping(r);
    // A saved actual-package weight is the shipping weight even when the scale
    // field is empty. Don't ask for a scale reading in that case.
    var packageWeight = conditionPolicy.hasManualPackageWeight(r);
    var hasWeight = packageWeight || conditionPolicy.hasTierWeight(r);
    var weightEntry = !hasWeight ?
      '<div style="background:#fff8e1;border-bottom:1px solid #f9a825;padding:8px 16px;font-size:12.5px;color:#8d6e00;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
      +'<div style="width:100%;font-weight:bold;">&#9888; Scale reading (raw — packing added automatically):</div>'
      +'<input id="wtlb_'+skuStr+'" type="number" min="0" step="1" placeholder="lb" style="width:64px;padding:4px 6px;border:1px solid #f9a825;border-radius:4px;font-size:13px;"><span>lb</span>'
      +'<input id="wtoz_'+skuStr+'" type="number" min="0" step="0.1" placeholder="oz" style="width:64px;padding:4px 6px;border:1px solid #f9a825;border-radius:4px;font-size:13px;"><span>oz</span>'
      +'<button onclick="saveWeight(\''+skuStr+'\')" style="padding:5px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#f9a825;color:#fff;">Save Weight</button>'
      +'<span id="wtmsg_'+skuStr+'" style="font-weight:bold;"></span>'
      +'</div>' : '';

    // ── ACTUAL PACKAGE WEIGHT & DIMENSIONS (manual override) ────────────────
    // Always shown, unlike the scale-reading row above which only appears when
    // no weight was recorded at all. These values go to eBay verbatim: no tier
    // padding, no per-face dimensional buffer, no category default. Clearing
    // every field restores the automatic calculation.
    var mpkg = r.manual_package || null;
    var mpOn = !!(mpkg && ((mpkg.lbs||0) > 0 || (mpkg.oz||0) > 0));
    var mv = function(v){ return (v == null || v === 0) ? '' : String(v); };
    var pkgEntry =
      '<div style="background:' + (mpOn ? '#e8f5e9' : '#f5f5f5') + ';border-bottom:1px solid ' + (mpOn ? '#2e7d32' : '#ddd') + ';padding:8px 16px;font-size:12.5px;color:#333;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'
      +'<div style="width:100%;font-weight:bold;color:' + (mpOn ? '#2e7d32' : '#555') + ';">'
      + (mpOn ? '&#10003; Actual Package Weight &amp; Dimensions &mdash; OVERRIDING automatic padding' : 'Actual Package Weight &amp; Dimensions (optional &mdash; sent to eBay exactly as entered, no padding)')
      +'</div>'
      +'<input id="mplb_'+skuStr+'" type="number" min="0" step="1" placeholder="lb" value="'+mv(mpkg&&mpkg.lbs)+'" style="width:58px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><span>lb</span>'
      +'<input id="mpoz_'+skuStr+'" type="number" min="0" step="0.1" placeholder="oz" value="'+mv(mpkg&&mpkg.oz)+'" style="width:58px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><span>oz</span>'
      +'<span style="margin-left:10px;">Box:</span>'
      +'<input id="mpl_'+skuStr+'" type="number" min="0" step="0.1" placeholder="L" value="'+mv(mpkg&&mpkg.length)+'" style="width:54px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><span>&times;</span>'
      +'<input id="mpw_'+skuStr+'" type="number" min="0" step="0.1" placeholder="W" value="'+mv(mpkg&&mpkg.width)+'" style="width:54px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><span>&times;</span>'
      +'<input id="mph_'+skuStr+'" type="number" min="0" step="0.1" placeholder="H" value="'+mv(mpkg&&mpkg.height)+'" style="width:54px;padding:4px 6px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><span>in</span>'
      +'<button onclick="savePackage(\''+skuStr+'\')" style="padding:5px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#2e7d32;color:#fff;">Save Actual</button>'
      +(mpOn ? '<button onclick="clearPackage(\''+skuStr+'\')" style="padding:5px 10px;border:1px solid #999;border-radius:4px;cursor:pointer;font-size:12px;background:#fff;color:#555;">Clear</button>' : '')
      +'<span id="mpmsg_'+skuStr+'" style="font-weight:bold;"></span>'
      +'</div>';

    // Output photos: weight photo excluded, testing photo at position 2 (Features 1 & 3)
    var stems = (r.outputPhotos && r.outputPhotos.length) ? r.outputPhotos.slice() : [];
    if(stems.length === 0){
      var pc = r.photoCount || meta.photoCount || 0;
      for(var sp=1; sp<=pc; sp++) stems.push('photo_'+sp);
    }
    // FIX 1: defensively merge any testing photos missing from older records — insert after the
    // first overview photo, before detail photos (dedupe so we never add one twice).
    var _tp = (r.testingPhotos || (meta && meta.testingPhotos) || []).map(function(f){ return String(f).replace(/\.jpg$/i,''); });
    if(_tp.length){
      var _have = {}; stems.forEach(function(s){ _have[String(s).replace(/\.jpg$/i,'')] = true; });
      var _missing = _tp.filter(function(s){ return !_have[s]; });
      if(_missing.length){ stems = stems.slice(0,1).concat(_missing, stems.slice(1)); }
    }
    var photoCount = stems.length;

    var conflictFlag = r.gradeConflict ?
      '<div style="background:#fff8e1;border-left:4px solid #f9a825;padding:8px 14px;font-size:13px;color:#5d4037;"><strong>&#9888; GRADE CONFLICT</strong> Processor: '+r.gradeConflict.processor+' | Claude: '+r.gradeConflict.claude+'. Claude grade applied.</div>' : '';

    var belowFlag = below ?
      '<div style="background:#fff8e1;border-bottom:1px solid #f9a825;padding:6px 16px;font-size:12.5px;color:#8d6e00;font-weight:bold;">&#9888; Below minimum threshold &mdash; $'+price+' estimated</div>' : '';

    var rawTitle = (listing.title) || (r.visionData&&r.visionData.item_name) || ('SKU '+sku);
    var displayTitle = (quantity > 1 ? 'LOT OF '+quantity+': ' : '') + rawTitle;
    var condBox = listing.condition_box || 'See photos.';
    var descHtml = listing.description_html || '<p>'+rawTitle+'</p>';
    var safeTitle = sanitizeForFilename(rawTitle);

    var qtyBadge = quantity > 1 ?
      '<span style="background:#2e7d32;color:#fff;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:bold;">QTY: '+quantity+'</span>' : '';
    var partsBadge = partsRepair ?
      '<span style="background:#c62828;color:#fff;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:bold;">PARTS/REPAIR</span>' : '';

    // Photo thumbnails + per-photo download buttons (weight photo excluded — Feature 8)
    var photoStrip = '';
    if(photoCount > 0){
      var thumbs = '';
      var dlBtns = '';
      for(var p=0;p<Math.min(photoCount,24);p++){
        var st = stems[p];
        var posLabel = (p===1 && st.indexOf('test_photo')===0) ? 'Test' : ('Photo '+(p+1));
        thumbs += '<div class="lp-thumb" data-sku="'+skuStr+'" data-stem="'+st+'" style="position:relative;flex:0 0 auto;cursor:grab;">'
          +'<div class="lp-grip" title="Drag to reorder" style="position:absolute;top:0;left:0;bottom:0;width:28px;display:flex;align-items:center;justify-content:center;z-index:2;background:rgba(0,0,0,0.45);color:#fff;border-radius:6px 0 0 6px;font-size:15px;cursor:grab;touch-action:none;">&#9776;</div>'
          +'<img class="lp-lightboxable" src="/api/photo/'+skuStr+'/'+st+'" onclick="openLightbox(this)" style="width:90px;height:90px;object-fit:cover;border-radius:6px;border:2px solid '+(st.indexOf("test_photo")===0?"#2e7d32":"#e0e0e0")+';cursor:pointer;" title="Drag to reorder; tap to enlarge">'
          +'<button class="thumb-del-btn" onclick="deletePhoto(\''+skuStr+'\',\''+st+'\',this)" title="Delete photo" style="position:absolute;top:-7px;right:-7px;width:22px;height:22px;border-radius:50%;border:none;background:#c62828;color:#fff;font-size:14px;font-weight:bold;line-height:1;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,0.4);">&times;</button>'
          +'</div>';
        dlBtns += '<a href="/api/photo/'+skuStr+'/'+st+'" download="'+skuStr+'-'+safeTitle+'-photo'+(p+1)+'.jpg" style="padding:6px 12px;border:1px solid #1565c0;border-radius:4px;font-size:12px;font-weight:bold;background:#fff;color:#1565c0;text-decoration:none;">'+posLabel+'</a>';
      }
      var stemArr = '['+stems.map(function(s){return "'"+s+"'";}).join(',')+']';
      photoStrip = '<div style="font-size:11px;font-weight:bold;color:#888;letter-spacing:0.08em;text-transform:uppercase;margin-top:14px;margin-bottom:6px;">Photos ('+photoCount+') &middot; weight photo excluded &middot; drag &#9776; to reorder <span class="lp-order-msg" style="font-weight:bold;margin-left:8px;"></span></div>'
        +'<button onclick="reverseCardPhotoOrder(\''+skuStr+'\', this)" style="width:100%;padding:12px;margin-bottom:8px;border:2px solid #1565c0;border-radius:6px;cursor:pointer;font-size:14px;font-weight:bold;background:#eef5ff;color:#1565c0;">&#8646; REVERSE PHOTO ORDER</button>'
        +'<div class="lp-photostrip" style="display:flex;gap:10px;overflow-x:auto;padding:6px 2px 12px;margin-bottom:10px;">'+thumbs+'</div>'
        +'<div style="font-size:11px;font-weight:bold;color:#888;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:6px;">Download</div>'
        +'<div style="display:flex;gap:8px;flex-wrap:wrap;">'+dlBtns
        +'<button onclick="dlAll(\''+skuStr+'\','+stemArr+',\''+safeTitle+'\')" style="padding:6px 14px;border:none;border-radius:4px;font-size:12px;font-weight:bold;background:#1565c0;color:#fff;cursor:pointer;">Download All Photos</button>'
        +'<a href="/photos/'+skuStr+'" style="padding:6px 14px;border-radius:4px;font-size:12px;font-weight:bold;background:#37474f;color:#fff;text-decoration:none;">Download zip</a>'
        +'</div>';
    }

    // FIX 5: read-only scale (weight reference) photo — excluded from eBay but shown so Reese can verify
    // the reading. Use the tagged weight-photo index, else the last local photo.
    var scalePhotoHtml = '';
    var noScale = !!(r.no_scale_detected || (meta && meta.no_scale_detected));
    // Feature 6: only treat a photo as the scale when one was actually detected — do NOT fall back to
    // the last photo when the OCR said there is no scale (that photo is now a normal listing photo).
    var scaleIdx = r.weightPhotoIndex || (meta && meta.weightPhotoIndex) || 0;
    var _included = (r.outputPhotos || []).map(function(s){ return String(s).replace(/\.jpg$/i, ''); });
    if(noScale){
      scalePhotoHtml = '<div style="background:#fff8e1;border:1px solid #f9a825;color:#8d6e00;padding:8px 12px;border-radius:6px;margin:10px 0;font-size:12.5px;font-weight:bold;">&#9888; No scale photo detected &mdash; weight unverified. The final photo was kept in the listing.</div>';
    } else if(scaleIdx){
      var scaleStem = 'photo_'+scaleIdx;
      var scaleFile = path.join(DATA_DIR, 'items', String(sku), scaleStem + '.jpg');
      if(fs.existsSync(scaleFile)){
        var scaleIncluded = _included.indexOf(scaleStem) >= 0;
        scalePhotoHtml = '<div style="font-size:11px;font-weight:bold;color:#888;letter-spacing:0.08em;text-transform:uppercase;margin-top:10px;margin-bottom:6px;">Weight Reference Photo</div>'
          +'<div style="display:flex;align-items:flex-start;gap:10px;margin-bottom:10px;">'
          +'<img class="lp-lightboxable" src="/api/photo/'+skuStr+'/'+scaleStem+'" onclick="openLightbox(this)" style="width:90px;height:90px;object-fit:cover;border-radius:6px;border:2px solid #f9a825;cursor:pointer;" title="Scale photo">'
          +'<div><div id="scaleinc_'+skuStr+'" style="font-size:11px;color:'+(scaleIncluded?'#2e7d32':'#c62828')+';font-weight:bold;">'+(scaleIncluded?'Included in listing':'Not uploaded to eBay')+'</div>'
          +((r.scale_warning||(meta&&meta.scale_warning))?'<div style="font-size:11px;color:#e65100;font-weight:bold;margin-top:6px;">&#9888; Scale may have misread &mdash; left digit may be missing</div>':'')
          +'<button id="scaletgl_'+skuStr+'" onclick="toggleScalePhoto(\''+skuStr+'\','+(scaleIncluded?'false':'true')+')" style="margin-top:8px;padding:5px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;background:#455a64;color:#fff;">'+(scaleIncluded?'Exclude from listing':'Include in listing')+'</button>'
          +'</div></div>';
      }
    }

    var perUnitTotal = quantity > 1 ?
      '<span><b>Per Unit:</b> $'+price+'</span><span><b>Total:</b> $'+(price*quantity)+'</span><span><b>Qty:</b> '+quantity+'</span>' : '';

    // Collapsible eBay details: category (name + ID) + item specifics (required marked)
    var spec = (listing.item_specifics && typeof listing.item_specifics === 'object') ? listing.item_specifics : {};
    // FIX 3: serial number is removed from output — never display it (handles older records too)
    var specKeys = Object.keys(spec).filter(function(k){ var t = String(k).trim(); return !(/^serial(\s|_)?(number|no\.?|#)?$/i.test(t) || /^s\/?n$/i.test(t)); });
    var catId = r.ebay_category_id || listing.category_id || '';
    var catName = r.ebay_category_name || '';
    var reqList = Array.isArray(r.ebay_required_specifics) ? r.ebay_required_specifics.map(function(n){ return String(n).toLowerCase(); }) : [];
    // FIX 1: missing-required highlight (set when send-to-ebay blocked on required specifics)
    var missingReq = (Array.isArray(r.missing_specifics) ? r.missing_specifics : []).map(function(n){ return String(n).toLowerCase(); });
    var needsReview = r.needs_specifics_review === true;
    var detailRows = '';
    if(catId){
      detailRows += '<tr><td style="border:1px solid #e0e0e0;padding:5px 8px;font-weight:bold;width:35%;background:#eef5ff;">eBay Category</td><td style="border:1px solid #e0e0e0;padding:5px 8px;background:#eef5ff;">'+(catName?catName+' ':'')+'('+catId+')</td></tr>';
    }
    specKeys.forEach(function(k){
      var v = spec[k]; v = Array.isArray(v) ? v.join(', ') : (v==null?'':v);
      var isReq = reqList.indexOf(k.toLowerCase()) >= 0;
      var isMissing = (missingReq.indexOf(k.toLowerCase()) >= 0) || (needsReview && isReq && !String(v).trim());
      var reqTag = isReq ? ' <span style="color:#c62828;font-size:11px;">(required)</span>' : '';
      var fAttr = String(k).replace(/"/g,'&quot;');
      var nameStyle = 'border:1px solid #e0e0e0;padding:5px 8px;font-weight:bold;width:35%;background:#fafafa;' + (isMissing?'color:#c62828;border-left:3px solid #c62828;':'');
      var valStyle = 'border:1px solid #e0e0e0;padding:5px 8px;cursor:pointer;' + (isMissing?'border-left:3px solid #c62828;':'');
      var valCell = String(v).trim() ? v : (isMissing ? '<span style="color:#c62828;">Required &mdash; tap to add</span>' : '<span style="color:#bbb;">(tap to add)</span>');
      detailRows += '<tr>'
        +'<td style="'+nameStyle+'">'+k+reqTag+'</td>'
        +'<td class="spec-val" data-sku="'+skuStr+'" data-field="'+fAttr+'" onclick="editSpec(this)" title="Click to edit" style="'+valStyle+'">'+valCell+'</td></tr>';
    });
    // FIX 1: also render rows for required fields that are MISSING from item_specifics entirely,
    // so the user can tap to add them (these caused the eBay block).
    var _renderedLower = {}; specKeys.forEach(function(k){ _renderedLower[k.toLowerCase()] = true; });
    (Array.isArray(r.missing_specifics) ? r.missing_specifics : []).forEach(function(mf){
      if(_renderedLower[String(mf).toLowerCase()]) return;
      var mAttr = String(mf).replace(/"/g,'&quot;');
      detailRows += '<tr>'
        +'<td style="border:1px solid #e0e0e0;padding:5px 8px;font-weight:bold;width:35%;background:#fafafa;color:#c62828;border-left:3px solid #c62828;">'+mf+' <span style="color:#c62828;font-size:11px;">(required)</span></td>'
        +'<td class="spec-val" data-sku="'+skuStr+'" data-field="'+mAttr+'" onclick="editSpec(this)" title="Click to edit" style="border:1px solid #e0e0e0;padding:5px 8px;cursor:pointer;border-left:3px solid #c62828;"><span style="color:#c62828;">Required &mdash; tap to add</span></td></tr>';
    });
    var specHtml = '';
    if(detailRows){
      specHtml = '<details'+(needsReview?' open':'')+' style="margin-top:12px;"><summary style="cursor:pointer;font-size:12px;font-weight:bold;color:'+(needsReview?'#c62828':'#1565c0')+';letter-spacing:0.04em;">eBay Details &mdash; Category &amp; Item Specifics ('+specKeys.length+')'+(needsReview?' &mdash; required fields missing':'')+'</summary>'
        +'<table style="border-collapse:collapse;width:100%;font-size:12.5px;color:#444;margin-top:8px;">'+detailRows+'</table>'
        +'<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center;">'
          +'<input id="nf_name_'+skuStr+'" type="text" placeholder="Field name" style="flex:1;min-width:110px;padding:5px 7px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;">'
          +'<input id="nf_val_'+skuStr+'" type="text" placeholder="Value" style="flex:1;min-width:110px;padding:5px 7px;border:1px solid #bbb;border-radius:4px;font-size:12.5px;">'
          +'<button onclick="addSpec(\''+skuStr+'\')" style="padding:6px 12px;border:none;border-radius:4px;cursor:pointer;font-size:12.5px;font-weight:bold;background:#455a64;color:#fff;">Add field</button>'
          +'<span id="specmsg_'+skuStr+'" style="font-weight:bold;font-size:12px;"></span>'
        +'</div></details>';
    }

    // eBay publish button — always visible on every card (FIX 1). When already listed,
    // show the live-listing link; otherwise show "List on eBay" (posting logic unchanged —
    // /api/send-to-ebay reports "Connect eBay first" if not connected).
    var ebayBtn = '';
    if(r.ebay_item_id && r.ebay_offer_status === 'SCHEDULED'){
      ebayBtn = '<a href="'+(r.ebay_listing_url||('https://www.ebay.com/itm/'+r.ebay_item_id))+'" target="_blank" id="ebaybtn_'+skuStr+'" style="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:#6a1b9a;color:#fff;text-decoration:none;">Scheduled for '+formatPacific(r.ebay_scheduled_time)+'</a>';
    } else if(r.ebay_item_id){
      ebayBtn = '<a href="'+(r.ebay_listing_url||('https://www.ebay.com/itm/'+r.ebay_item_id))+'" target="_blank" id="ebaybtn_'+skuStr+'" style="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;text-decoration:none;">Listed &#10003;</a>';
    } else {
      ebayBtn = '<button id="ebaybtn_'+skuStr+'" onclick="listEbay(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#0064d2;color:#fff;">List on eBay</button>'
        + '<input type="datetime-local" id="sched_'+skuStr+'" style="padding:7px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;">'
        + '<button onclick="scheduleEbay(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#6a1b9a;color:#fff;">Schedule</button>';
    }

    // FIX 3: bulk-select checkbox — only on listings not yet posted to eBay AND not gated
    var selectBox = (!r.ebay_item_id) ?
      '<input type="checkbox" class="bulkSel" value="'+skuStr+'" onchange="updateBulkCount()" style="width:18px;height:18px;cursor:pointer;flex:0 0 auto;" title="Select for bulk listing">' :
      (!r.ebay_item_id ? '<span class="gatelock" title="Blocked by Checker — resolve findings to enable bulk listing" style="font-size:15px;flex:0 0 auto;opacity:0.85;">&#128274;</span>' : '');

    return '<div id="card_'+skuStr+'" style="background:#fff;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.15);margin-bottom:28px;overflow:hidden;">'
      +'<div style="background:'+headerColor+';color:#fff;padding:12px 16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">'
      +selectBox
      +'<span style="background:rgba(255,255,255,0.25);border-radius:4px;padding:2px 8px;font-size:13px;font-weight:bold;">SKU '+skuStr+'</span>'
      +'<span id="title_'+skuStr+'" data-sku="'+skuStr+'" data-raw="'+String(rawTitle).replace(/"/g,'&quot;')+'" onclick="editTitle(this)" title="Click to edit title (eBay limit 80 chars)" style="font-size:15px;font-weight:bold;flex:1;cursor:pointer;border-bottom:1px dashed rgba(255,255,255,0.55);">'+displayTitle+'</span>'
      +qtyBadge
      +partsBadge
      +listingConditionBadge(r, skuStr)
      +'</div>'
      +belowFlag
      +conflictFlag
      +renderListingBadges(skuStr, listing)
      +'<div style="background:#f5f5f5;border-bottom:1px solid #ddd;padding:8px 16px;font-size:12.5px;color:#444;display:flex;flex-wrap:wrap;gap:6px 18px;">'
      +'<span><b>Suggest:</b> $<span id="sug_'+skuStr+'" onclick="editSuggest(\''+skuStr+'\')" style="cursor:pointer;border-bottom:1px dashed #1565c0;color:#1565c0;" title="Click to edit listing price">'+suggest+'</span> <span id="sugmsg_'+skuStr+'" style="font-weight:bold;"></span></span>'
      +'<input id="why_'+skuStr+'" placeholder="why? (optional)" style="width:150px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;font-size:12px;">'
      +(function(){ var q = ops.acceptPriceFor(r, pageOpts.settings || readSellerSettings()); return q ? '<span><b>Auto-accept:</b> $'+q.amount.toFixed(2)+(q.source==='item'?' (this item)':'')+'</span>' : ''; })()
      +(role==='admin' ? '<input id="bopct_'+skuStr+'" placeholder="this item %" title="Blank uses the Settings percent" style="width:100px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;font-size:12px;" onblur="saveOfferPct(\''+skuStr+'\')">' : '')
      +(listing.price_note ? '<span style="flex:1 0 100%;color:#555;"><b>Price note:</b> '+String(listing.price_note).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</span>' : '')
      +pricing.compsHtml(listing)
      +auditBadgeHtml(r)
      +access.graderBadgeHtml(access.gradeAiPrice(r, answerRows))
      +'<span><b>Accept:</b> $'+accept+'</span>'
      +'<span><b>Decline:</b> $'+decline+'</span>'
      +'<span><b>Shelf:</b> '+(meta.shelf||'&mdash;')+'</span>'
      +(wtier?('<span><b>Weight:</b> <span id="wt_'+skuStr+'" data-sku="'+skuStr+'" data-lbs="'+wtier.rawLbs+'" data-oz="'+wtier.rawOz+'" onclick="editWeight(this)" title="Click to edit weight" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">'+wtier.rawLbs+' lbs '+wtier.rawOz+' oz &rarr; Tier '+(wtier.tier!=null?wtier.tier:'?')+' | '+(wtier.boxSize||'')+'</span> <span id="wtmsg2_'+skuStr+'" style="font-weight:bold;"></span></span>'):((r.weight||meta.weight)?'<span><b>Weight:</b> '+(r.weight||meta.weight)+'</span>':''))
      +((!packageWeight && (r.scale_warning||(meta&&meta.scale_warning)))?'<span style="color:#e65100;font-weight:bold;">&#9888; Weight may be misread &mdash; verify before listing</span>':'')
      +'<span><b>Custom SKU:</b> '+(listing.custom_sku||(skuStr+(meta.shelf?'-'+meta.shelf:'')))+'</span>'
      +'<span><b>eBay Category:</b> <span id="cat_'+skuStr+'" data-sku="'+skuStr+'" data-catid="'+(r.ebay_category_id||listing.category_id||'')+'" onclick="editCategory(this)" title="Click to edit category ID" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">'+((r.ebay_category_id||listing.category_id)?((r.ebay_category_name?r.ebay_category_name+' ':'')+'('+(r.ebay_category_id||listing.category_id)+')'):'(set)')+'</span> <span id="catmsg_'+skuStr+'" style="font-weight:bold;"></span></span>'
      +shipCellHtml(eff,skuStr)
      +pkgCellHtml(eff,skuStr)
      +(!wtier&&listing.listed_weight!=null?'<span><b>Listed Wt:</b> '+listing.listed_weight+' '+(listing.listed_weight_unit||'oz')+'</span>':'')
      +'<span><b>Box:</b> <span id="dim_'+skuStr+'" data-sku="'+skuStr+'" onclick="editDims(this)" title="Click to edit dimensions (LxWxH inches)" style="cursor:pointer;color:#1565c0;border-bottom:1px dashed #1565c0;">'+(eff.boxSize||'(set)')+'</span> <span id="dimmsg_'+skuStr+'" style="font-weight:bold;"></span></span>'
      +boxPathHtml(r, skuStr)
      +recalculateBoxButtonHtml(skuStr)
      +enteredMeasureHtml(r)
      +packageFitWarningHtml(r)
      +perUnitTotal
      +(photoCount < conditionPolicy.MIN_LISTING_PHOTOS
        ? '<span style="color:#c62828;font-weight:bold;flex:1 0 100%;min-width:0;overflow-wrap:anywhere;">Photos: '+photoCount+' — need '+conditionPolicy.MIN_LISTING_PHOTOS+' (scale photo does not count)</span>'
        : (photoCount>0?'<span><b>Photos:</b> '+photoCount+'</span>':''))
      +'</div>'
      +weightEntry
      +pkgEntry
      +'<div style="padding:14px 16px;">'
      +listingHoldHtml(r, skuStr)
      +(photoCount < conditionPolicy.MIN_LISTING_PHOTOS
        ? '<label style="display:block;margin:0 0 12px;font-size:16px;font-weight:bold;">Add a photo <input type="file" accept="image/*" onchange="addListingPhoto(\''+skuStr+'\', this)" style="display:block;width:100%;max-width:100%;margin-top:4px;font-size:16px;"></label>'
        : '')
      +conditionSubmitHtml(r, skuStr)
      +'<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">'
      +'<div id="liststate_'+skuStr+'" data-state="" style="display:none;flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;margin:0;padding:8px 10px;border-radius:6px;border:1px solid transparent;font-size:14px;font-weight:bold;line-height:1.35;"></div>'
      +'<button id="btn_t_'+skuStr+'" onclick="cp(this.id.slice(4))" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#1565c0;color:#fff;">Copy Title</button>'
      +'<button id="btn_c_'+skuStr+'" onclick="cp(this.id.slice(4))" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#37474f;color:#fff;">Copy Condition Box</button>'
      +'<button id="btn_h_'+skuStr+'" onclick="cp(this.id.slice(4))" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;">Copy HTML Description</button>'
      +'<button id="regbtn_'+skuStr+'" onclick="toggleRegen(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#37474f;color:#fff;">&#8634; Regenerate</button>'
      +ebayBtn
      +'<span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:bold;color:#444;"><label for="qty_'+skuStr+'">Qty:</label><input id="qty_'+skuStr+'" type="number" min="1" max="99" value="'+quantity+'" style="width:62px;padding:7px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;"><button onclick="saveQty(\''+skuStr+'\')" style="padding:8px 12px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#455a64;color:#fff;">Save Qty</button><span id="qtymsg_'+skuStr+'" style="font-size:12px;"></span></span>'
      +(pageOpts.showingHidden
        ? '<button onclick="archiveListing(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#455a64;color:#fff;">Archive</button>'
          +'<button onclick="deleteListingFiles(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#c62828;color:#fff;">Delete from disk</button>'
        : '<button onclick="deleteListing(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#546e7a;color:#fff;">Remove from page</button>')
      +'</div>'
      +'<div id="regpanel_'+skuStr+'" style="display:none;margin-bottom:12px;background:#f5f5f5;border:1px solid #ddd;border-radius:6px;padding:10px 12px;">'
        +'<div style="font-size:12.5px;font-weight:bold;color:#444;margin-bottom:6px;">Anything to fix or add? (optional)</div>'
        +'<textarea id="regnotes_'+skuStr+'" placeholder="e.g. remove the stylus was missing, add that charger is included, fix the condition notes" style="width:100%;box-sizing:border-box;min-height:54px;padding:6px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;resize:vertical;"></textarea>'
        +'<div style="display:flex;align-items:center;gap:14px;margin-top:8px;">'
          +'<button onclick="doRegen(\''+skuStr+'\')" style="padding:8px 16px;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;">Regenerate Now</button>'
          +'<span onclick="cancelRegen(\''+skuStr+'\')" style="color:#1565c0;font-size:13px;cursor:pointer;text-decoration:underline;">Cancel</span>'
          +'<span id="regmsg_'+skuStr+'" style="font-weight:bold;font-size:12.5px;"></span>'
        +'</div>'
      +'</div>'
      +'<textarea id="t_'+skuStr+'" style="display:none;">'+rawTitle+'</textarea>'
      +'<details style="margin-bottom:12px;border:1px solid #ddd;border-radius:6px;background:#fafafa;">'
        +'<summary style="cursor:pointer;padding:8px 12px;font-size:12.5px;font-weight:bold;color:#444;">Description &amp; Condition</summary>'
        +'<div style="padding:2px 12px 12px;">'
          +'<div style="margin-bottom:12px;">'
            +'<div style="font-size:12.5px;font-weight:bold;color:#444;margin-bottom:4px;">Condition Description <span id="cmsg_'+skuStr+'" style="font-weight:bold;font-size:12px;"></span></div>'
            +'<textarea id="c_'+skuStr+'" onblur="saveCondition(\''+skuStr+'\')" style="width:100%;box-sizing:border-box;min-height:70px;padding:6px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;font-family:Arial,sans-serif;resize:vertical;">'+condBox+'</textarea>'
          +'</div>'
          +'<div>'
            +'<div style="font-size:12.5px;font-weight:bold;color:#444;margin-bottom:4px;">HTML Description <span id="hmsg_'+skuStr+'" style="font-weight:bold;font-size:12px;"></span></div>'
            +'<div id="h_'+skuStr+'" contenteditable="true" onblur="saveDescription(\''+skuStr+'\')" style="width:100%;box-sizing:border-box;min-height:140px;max-height:420px;overflow-y:auto;padding:8px 10px;border:1px solid #bbb;border-radius:4px;font-size:13px;font-family:Arial,sans-serif;background:#fff;line-height:1.4;">'+sanitizeHtmlForEditableDisplay(descHtml)+'</div>'
          +'</div>'
        +'</div>'
      +'</details>'
      +specHtml
      +photoStrip
      +scalePhotoHtml
      +'</div></div>';
  }).join('');

  // eBay connection status bar (Feature 8)
  var ebayBar;
  if(ebayStat.connected){
    var scopeBar = ops.listingsReconnectBar(ebayStat, EBAY_SCOPES);
    ebayBar = scopeBar || '<div style="background:#e8f5e9;border:1px solid #2e7d32;color:#1b5e20;padding:10px 16px;border-radius:6px;margin-bottom:18px;font-size:13px;font-weight:bold;">&#10003; eBay connected &mdash; Xtreme Electronic Recycling</div>';
  } else if(ebayStat.expired){
    ebayBar = '<div style="background:#fff8e1;border:1px solid #f9a825;color:#8d6e00;padding:10px 16px;border-radius:6px;margin-bottom:18px;font-size:13px;font-weight:bold;">eBay token expired &mdash; <a href="/ebay-auth?return=%2Fapi%2Flistings" style="color:#0064d2;">Reconnect</a></div>';
  } else {
    ebayBar = '<div style="background:#fff3e0;border:1px solid #e65100;color:#e65100;padding:10px 16px;border-radius:6px;margin-bottom:18px;font-size:13px;font-weight:bold;">eBay not connected &mdash; <a href="/ebay-auth?return=%2Fapi%2Flistings" style="color:#0064d2;">Connect eBay Account</a></div>';
  }

  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>XRT eBay Listing Descriptions</title>'
    +'<style>*{box-sizing:border-box;margin:0;padding:0;}body{font-family:Arial,sans-serif;background:#f0f0f0;padding:20px;}.topbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;}h1{font-size:18px;color:#333;}.meta{font-size:12px;color:#777;margin-top:2px;}.actions{display:flex;gap:10px;}'
    +'@media (max-width:640px){body{overflow-wrap:anywhere;}.topbar{flex-wrap:wrap;align-items:flex-start;}.topbar>div:first-child{flex:1 1 100%;min-width:0;}.actions{flex-wrap:wrap;width:100%;}.actions a,.actions button{max-width:100%;}}'
    +'.xrt-spin{display:inline-block;width:12px;height:12px;margin-right:6px;border:2px solid rgba(255,255,255,.45);border-top-color:#fff;border-radius:50%;vertical-align:-1px;animation:xrtspin .7s linear infinite;}@keyframes xrtspin{to{transform:rotate(360deg)}}</style>'
    +'<script>'
    +'function cp(id){var el=document.getElementById(id);if(!el)return;var btn=document.querySelector("[id=btn_"+id+"]");var text=(el.value!=null?el.value:el.innerHTML).trim();navigator.clipboard.writeText(text).then(function(){if(btn){var o=btn.textContent;btn.textContent="Copied!";setTimeout(function(){btn.textContent=o;},1500);}});}'
    +'function clearAll(){var typed=prompt("Type CLEAR to hide every listing from this page. Photos and records stay on disk.");if(typed!=="CLEAR")return;fetch("/api/clear-listings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:"CLEAR"})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){location.reload();}else{alert((d&&d.error)||"Clear failed");}}).catch(function(){alert("Clear failed");});}'
    +'function listStateEl(sku, btn){var el=document.getElementById("liststate_"+sku);if(el)return el;if(!btn)btn=document.getElementById("ebaybtn_"+sku);if(!btn||!btn.parentNode)return null;el=document.createElement("div");el.id="liststate_"+sku;el.setAttribute("data-state","");el.style.cssText="display:none;flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;margin:0 0 4px;padding:8px 10px;border-radius:6px;border:1px solid transparent;font-size:14px;font-weight:bold;line-height:1.35;";btn.parentNode.insertBefore(el, btn);return el;}function setItemListState(sku, kind, text, btn){var el=listStateEl(sku, btn);if(!el)return;el.setAttribute("data-state", kind||"");if(!kind){el.style.display="none";el.textContent="";return;}el.style.display="block";el.textContent=text||"";if(kind==="listing"){el.style.background="#e3f2fd";el.style.borderColor="#1565c0";el.style.color="#0d47a1";}else if(kind==="error"){el.style.background="#ffebee";el.style.borderColor="#c62828";el.style.color="#b71c1c";}else{el.style.background="#e8f5e9";el.style.borderColor="#2e7d32";el.style.color="#1b5e20";}}function isAuditListError(msg){return /audit failed|I checked this/i.test(String(msg||""));}var bulkRun=null;function paintBulkProgress(text){var prog=document.getElementById("bulkProgress");if(!prog)return;prog.setAttribute("data-busy","1");prog.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:15px;font-weight:bold;color:#0d47a1;background:#e3f2fd;border:1px solid #1565c0;border-radius:6px;padding:8px 10px;line-height:1.35;";prog.textContent=text;}function paintBulkResult(){var prog=document.getElementById("bulkProgress");if(!prog||!bulkRun||bulkRun.running)return;var fails=bulkRun.fails||[];var verb=bulkRun.verb||"List";prog.removeAttribute("data-busy");prog.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:14px;font-weight:bold;line-height:1.4;border-radius:6px;padding:8px 10px;border:1px solid "+(fails.length?"#c62828":"#2e7d32")+";background:"+(fails.length?"#ffebee":"#e8f5e9")+";color:"+(fails.length?"#b71c1c":"#1b5e20")+";";var tail=fails.length?(", "+fails.length+" failed ("+fails.map(function(f){return f.sku+": "+f.error;}).join("; ")+")"):"";var extra=(!fails.length&&bulkRun.cleared&&bulkRun.cleared.length)?(". "+bulkRun.cleared.join(", ")+" checked — good to list."):"";prog.textContent=verb+"ed "+bulkRun.ok+" items successfully"+tail+extra;}function clearAuditListError(sku){var el=document.getElementById("liststate_"+sku);if(el&&el.getAttribute("data-state")==="error"&&isAuditListError(el.textContent))setItemListState(sku,"","");if(!bulkRun||!bulkRun.fails)return;var before=bulkRun.fails.length;bulkRun.fails=bulkRun.fails.filter(function(f){return String(f.sku)!==String(sku)||!isAuditListError(f.error);});if(before===bulkRun.fails.length)return;if(!bulkRun.cleared)bulkRun.cleared=[];if(bulkRun.cleared.indexOf(String(sku))<0)bulkRun.cleared.push(String(sku));paintBulkResult();}function setListButtonBusy(btn, scheduleTime){if(!btn||btn.tagName!=="BUTTON")return;btn.disabled=true;btn.style.opacity="0.9";btn.style.cursor="wait";btn.textContent="";var spin=document.createElement("span");spin.className="xrt-spin";spin.setAttribute("aria-hidden","true");btn.appendChild(spin);btn.appendChild(document.createTextNode(scheduleTime?"Scheduling…":"Listing…"));}function restoreListButton(btn, label){if(!btn||btn.tagName!=="BUTTON")return;btn.disabled=false;btn.style.opacity="1";btn.style.cursor="pointer";btn.textContent=label||"Retry";}function setBulkButtonsBusy(scheduleTime){var btn=document.getElementById("listSelectedBtn");var sbtn=document.getElementById("scheduleSelectedBtn");[btn,sbtn].forEach(function(b){if(!b)return;b.disabled=true;b.style.opacity="0.85";b.style.cursor="wait";});var active=scheduleTime?sbtn:btn;setListButtonBusy(active, scheduleTime);}function showAuditCleared(sku, at, reasons){var el=document.getElementById("audit_"+sku);if(!el)return;el.setAttribute("data-needs-ack","0");el.setAttribute("data-audit-fresh","1");el.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:13px;color:#1b5e20;background:#e8f5e9;border:1px solid #2e7d32;border-radius:6px;padding:8px 10px;line-height:1.4;";while(el.firstChild)el.removeChild(el.firstChild);var badge=document.createElement("span");badge.textContent="AUDIT CHECKED";badge.style.cssText="background:#2e7d32;color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;margin-right:6px;";el.appendChild(badge);if(reasons){var why=document.createElement("span");why.style.color="#333";why.textContent=String(reasons).replace(/[.\\s]+$/,"")+". ";el.appendChild(why);el.appendChild(document.createElement("br"));}var when="";if(at){try{when=new Date(at).toLocaleString("en-US",{timeZone:"America/Los_Angeles",dateStyle:"medium",timeStyle:"short"});}catch(e){when="";}if(when==="Invalid Date")when="";}el.appendChild(document.createTextNode("You checked this"+(when?(" at "+when):"")+". Good to list."));clearAuditListError(sku);}function ackAudit(sku){var btn=document.getElementById("ackbtn_"+sku);if(btn){btn.disabled=true;btn.textContent="Saving…";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({audit_ack:true})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success&&d.needs_ack!==true){var el=document.getElementById("audit_"+sku);var reasons=el?(el.getAttribute("data-audit-reasons")||""):"";var at=d.audit_ack&&d.audit_ack.at;showAuditCleared(sku, at, reasons);}else{if(btn){btn.disabled=false;btn.textContent="I checked this";}alert((d&&d.error)||"Could not save the check");}}).catch(function(){if(btn){btn.disabled=false;btn.textContent="I checked this";}alert("Network error");});}'
    +'function dlAll(sku,stems,safe){for(var i=0;i<stems.length;i++){(function(n){setTimeout(function(){var a=document.createElement("a");a.href="/api/photo/"+sku+"/"+stems[n];a.download=sku+"-"+safe+"-photo"+(n+1)+".jpg";document.body.appendChild(a);a.click();document.body.removeChild(a);},n*500);})(i);}}'
    +'function ebayUserError(d){if(d&&d.usageLimit)return "eBay\'s daily limit is used up. Try again after 12:00 AM Pacific.";if(d&&d.stopped&&d.error)return d.error;var msg=(d&&d.error)||"failed";if(String(msg).indexOf("<")>=0)return "eBay did not accept this listing.";return msg;}'+'function listEbay(sku,scheduleTime){var gate=document.getElementById("audit_"+sku);if(gate&&gate.getAttribute("data-needs-ack")==="1"){alert("This audit failed. Tap I checked this, then list again.");return;}var hold=document.getElementById("listhold_"+sku);if(hold&&hold.getAttribute("data-list-block")){alert(hold.getAttribute("data-list-block"));return;}var b=document.getElementById("ebaybtn_"+sku);setListButtonBusy(b,!!scheduleTime);setItemListState(sku,"listing",scheduleTime?"Scheduling…":"Listing…",b);var doList=function(){var body={sku:parseInt(sku,10)};if(scheduleTime)body.scheduleTime=scheduleTime;fetch("/api/send-to-ebay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d.success){setItemListState(sku,"","");if(b){var a=document.createElement("a");a.id="ebaybtn_"+sku;a.href=d.listing_url||"#";a.target="_blank";a.textContent=d.scheduled?(d.status_message||"Scheduled"):"Listed \\u2713";a.style.cssText="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:"+(d.scheduled?"#6a1b9a":"#2e7d32")+";color:#fff;text-decoration:none;";if(b.parentNode)b.parentNode.replaceChild(a,b);}}else{var err=ebayUserError(d);setItemListState(sku,"error",err,b);restoreListButton(b,"Retry");alert(err);}}).catch(function(){setItemListState(sku,"error","Network error contacting server.",b);restoreListButton(b,"Retry");alert("Network error contacting server.");});};var cEl=document.getElementById("c_"+sku);var hEl=document.getElementById("h_"+sku);var flush={};if(cEl)flush.condition_box=cEl.value;if(hEl)flush.description_html=hEl.innerHTML;if(Object.keys(flush).length){fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(flush)}).then(doList).catch(doList);}else{doList();}}'
    +'function scheduleEbay(sku){var inp=document.getElementById("sched_"+sku);var val=inp?inp.value:"";if(!val){alert("Pick a date/time first.");return;}var ms=Date.parse(val);if(isNaN(ms)||ms<=Date.now()){alert("Pick a future date/time.");return;}listEbay(sku,new Date(ms).toISOString());}'
    +'function loadQueue(){fetch("/api/queue-status").then(function(r){return r.json();}).then(function(d){var banner=document.getElementById("queueBanner");if(d.pending>0||d.processing){banner.style.display="block";banner.textContent=d.pending+" listing"+(d.pending===1?"":"s")+" generating...";}else{banner.style.display="none";}var fc=document.getElementById("failedItems");fc.innerHTML="";(d.failed||[]).forEach(function(f){var row=document.createElement("div");row.style.cssText="background:#ffebee;border:1px solid #c62828;color:#b71c1c;padding:8px 14px;border-radius:6px;margin-bottom:8px;font-size:13px;display:flex;align-items:center;gap:12px;";var span=document.createElement("span");span.style.flex="1";span.textContent="SKU "+f.sku+" failed: "+(f.error||"error")+" (after "+f.attempts+" attempts)";var btn=document.createElement("button");btn.textContent="Retry";btn.style.cssText="padding:6px 14px;border:none;border-radius:4px;background:#c62828;color:#fff;font-weight:bold;cursor:pointer;";btn.onclick=function(){retryListing(f.sku);};row.appendChild(span);row.appendChild(btn);fc.appendChild(row);});}).catch(function(){});}'
    +'function retryListing(sku){fetch("/api/retry-listing",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sku:sku})}).then(function(){loadQueue();});}'
    +'var pkgChain={};function enqueuePkg(sku,job){var key=String(sku);var prev=pkgChain[key]||Promise.resolve();var run=prev.then(function(){return new Promise(function(done){try{job(done);}catch(e){done();}});},function(){return new Promise(function(done){try{job(done);}catch(e){done();}});});pkgChain[key]=run.then(function(){},function(){});}'
+'function saveWeight(sku){var lb=document.getElementById("wtlb_"+sku);var oz=document.getElementById("wtoz_"+sku);var msg=document.getElementById("wtmsg_"+sku);var L=lb?parseInt(lb.value,10):0;if(isNaN(L))L=0;var O=oz?parseFloat(oz.value):0;if(isNaN(O))O=0;if(L<0||O<0||(L===0&&O===0)){if(msg){msg.style.color="#c62828";msg.textContent="Enter lb and/or oz";}return;}if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/set-weight",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sku:parseInt(sku,10),lbs:L,oz:O})}).then(function(r){return r.json();}).then(function(d){if(d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Saved \\u2713 Packed: "+d.final_lbs+"lb "+d.final_oz+"oz | Box: "+d.box_size;}setTimeout(function(){location.reload();},1200);}else{if(msg){msg.style.color="#c62828";msg.textContent=d.error||"Save failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function applyPkgLabels(sku,d){var sp=document.getElementById("ship_"+sku);if(sp&&d.shipping_policy){sp.textContent=d.shipping_policy;if(d.manual){var mk=document.createElement("span");mk.style.color="#2e7d32";mk.style.fontWeight="bold";mk.textContent=" (actual pkg)";sp.appendChild(mk);}}var dm=document.getElementById("dim_"+sku);if(dm&&d.box_dimensions){dm.textContent=d.box_dimensions;}var pk=document.getElementById("mppkg_"+sku);if(pk){if(d.manual){pk.innerHTML="&#128230; Actual Pkg: "+d.pkg_label;pk.style.display="";}else{pk.style.display="none";}}}function rebox(sku){var msg=document.getElementById("reboxmsg_"+sku);if(msg){msg.style.color="#555";msg.textContent="Checking the item size...";}fetch("/api/listings/"+sku+"/recalculate-box",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(r){return r.json();}).then(function(d){if(!d||d.success!==true){if(msg){msg.style.color=(d&&d.kept==="manual")?"#2e7d32":"#c62828";msg.textContent=(d&&(d.message||d.error))||"Could not recalculate";}return;}var dm=document.getElementById("dim_"+sku);if(dm&&d.box_dimensions)dm.textContent=d.box_dimensions;var bp=document.getElementById("boxpath_"+sku);if(bp)bp.textContent="Pick: "+(d.box_pick_label||"");var wt=document.getElementById("wt_"+sku);if(wt&&d.box_dimensions){var tx=wt.textContent||"";var bar=tx.lastIndexOf("|");if(bar>=0)wt.textContent=tx.slice(0,bar+1)+" "+d.box_dimensions;}var ent=document.getElementById("enteredline_"+sku);if(ent&&d.box_dimensions){var et=ent.textContent||"";et=et.replace(/Box used: [^|]*/, "Box used: "+d.box_dimensions+" ");et=et.replace(/\s*\|\s*Pick:.*$/, "");if(d.box_pick_label)et=et.replace(/\s+$/,"")+" | Pick: "+d.box_pick_label;ent.textContent=et;}var warn=document.getElementById("boxwarn_"+sku);if(warn)warn.style.display="none";if(msg){msg.style.color="#2e7d32";msg.textContent="Box updated. Nothing was sent to eBay.";}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}function savePackage(sku){var g=function(id){var e=document.getElementById(id+"_"+sku);return e?e.value:"";};var msg=document.getElementById("mpmsg_"+sku);var body={sku:parseInt(sku,10),lbs:g("mplb"),oz:g("mpoz"),length:g("mpl"),width:g("mpw"),height:g("mph")};var neg=["lbs","oz","length","width","height"].some(function(k){var v=parseFloat(body[k]);return !isNaN(v)&&v<0;});if(neg){if(msg){msg.style.color="#c62828";msg.textContent="Values must be positive";}return;}if(msg){msg.style.color="#555";msg.textContent="Saving...";}enqueuePkg(sku,function(finish){fetch("/api/set-package",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(res){var d=res.d||{};if(res.ok&&d.success){if(msg){msg.style.color="#2e7d32";msg.textContent=d.manual_package?"\\u2713 Saved":"Cleared - automatic padding restored";}applyPkgLabels(sku,d);setTimeout(function(){location.reload();},1000);}else{if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"Save failed";}}finish();}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}finish();});});}'
    +'function clearPackage(sku){["mplb","mpoz","mpl","mpw","mph"].forEach(function(p){var e=document.getElementById(p+"_"+sku);if(e)e.value="";});savePackage(sku);}'
    +'function repairPhotos(){var pin=prompt("Kendall PIN. This uploads stored photos onto recent eBay listings. It does not change price or title.");if(!pin)return;fetch("/api/repair-photos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pin:pin,apply:true})}).then(function(r){return r.json();}).then(function(d){var lines=(d.results||[]).map(function(row){return "SKU "+row.sku+": "+(row.photosOnDisk?row.photosOnDisk.length:0)+" on disk, uploaded "+(row.uploaded||0)+", "+(row.revised?"revised":(row.error||row.note||"not revised"));});alert(lines.join("\\n")||d.error||"Done");}).catch(function(){alert("Could not repair photos");});}'
    +'function saveOfferPct(sku){var el=document.getElementById("bopct_"+sku);if(!el)return;var raw=String(el.value||"").trim();var body={best_offer_pct:raw===""?null:parseFloat(raw)};fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){el.style.borderColor=(d&&d.success)?"#2e7d32":"#c62828";}).catch(function(){el.style.borderColor="#c62828";});}'
    +'function editSuggest(sku){var span=document.getElementById("sug_"+sku);if(!span||span.dataset.editing)return;span.dataset.editing="1";var cur=parseFloat(span.textContent)||0;var inp=document.createElement("input");inp.type="number";inp.min="0";inp.step="0.01";inp.value=cur;inp.style.cssText="width:80px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";span.textContent="";span.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=parseFloat(inp.value);var msg=document.getElementById("sugmsg_"+sku);if(isNaN(nv)||nv<=0){span.textContent=cur;span.removeAttribute("data-editing");if(msg){msg.style.color="#c62828";msg.textContent="invalid";}return;}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({suggest_price:nv,reason:(document.getElementById("why_"+sku)||{}).value||""})}).then(function(r){return r.json();}).then(function(d){if(d.success){span.textContent=(d.suggested_price!=null?d.suggested_price:nv);if(msg){msg.style.color="#2e7d32";msg.textContent="\\u2713";setTimeout(function(){msg.textContent="";},1500);}if(window.refreshListingAudit)refreshListingAudit(sku);}else{span.textContent=cur;if(msg){msg.style.color="#c62828";msg.textContent=d.error||"failed";}}span.removeAttribute("data-editing");}).catch(function(){span.textContent=cur;span.removeAttribute("data-editing");if(msg){msg.style.color="#c62828";msg.textContent="error";}});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.textContent=cur;span.removeAttribute("data-editing");}});}'
    +'function addListingPhoto(sku,input){var file=input&&input.files&&input.files[0];if(!file)return;var reader=new FileReader();reader.onload=function(){var img=new Image();img.onload=function(){var max=1600;var w=img.width,h=img.height;if(w>max||h>max){if(w>h){h=Math.round(h*max/w);w=max;}else{w=Math.round(w*max/h);h=max;}}var canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;canvas.getContext("2d").drawImage(img,0,0,w,h);var out=canvas.toDataURL("image/jpeg",0.85);var c=out.indexOf(",");var b64=c>=0?out.slice(c+1):out;fetch("/api/listings/"+sku+"/photo",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({image:b64})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){location.reload();}else{alert((d&&d.error)||"Could not add the photo");}}).catch(function(){alert("Network error");});};img.onerror=function(){alert("That photo could not be read");};img.src=String(reader.result||"");};reader.readAsDataURL(file);}function deletePhoto(sku,name,btn){if(!confirm("Delete this photo from the listing?"))return;fetch("/api/listings/"+sku+"/photo/"+encodeURIComponent(name),{method:"DELETE"}).then(function(r){return r.json();}).then(function(d){if(d.success){var t=btn.parentNode;if(t&&t.parentNode){t.parentNode.removeChild(t);}}else{alert("Delete failed: "+(d.error||"unknown"));}}).catch(function(){alert("Network error deleting photo.");});}'
    +'function saveQty(sku){var inp=document.getElementById("qty_"+sku);var msg=document.getElementById("qtymsg_"+sku);var v=inp?parseInt(inp.value,10):NaN;if(isNaN(v)||v<1||v>99){if(msg){msg.style.color="#c62828";msg.textContent="1-99 only";}return;}if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({quantity:v})}).then(function(r){return r.json();}).then(function(d){if(d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Saved \\u2713";}}else{if(msg){msg.style.color="#c62828";msg.textContent=d.error||"Failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function deleteListing(sku){if(!confirm("Take this off the page? The photos and listing record stay on disk."))return;fetch("/api/listings/"+sku+"/hide",{method:"POST"}).then(function(r){return r.json();}).then(function(d){if(d.success){var c=document.getElementById("card_"+sku);if(c&&c.parentNode){c.parentNode.removeChild(c);}}else{alert("Could not hide: "+(d.error||"unknown"));}}).catch(function(){alert("Network error");});}'
    +'function archiveListing(sku){if(!confirm("Archive SKU "+sku+"? The folder moves to the archive on disk."))return;fetch("/api/listings/"+sku+"/archive",{method:"POST"}).then(function(r){return r.json();}).then(function(d){if(d.success){var c=document.getElementById("card_"+sku);if(c&&c.parentNode){c.parentNode.removeChild(c);}}else{alert((d&&d.error)||"Archive failed");}}).catch(function(){alert("Network error");});}'
    +'function deleteListingFiles(sku){var typed=prompt("Type DELETE to remove SKU "+sku+" photos and the listing record from disk.");if(typed!=="DELETE")return;fetch("/api/listings/"+sku+"/delete-files",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:"DELETE"})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){var c=document.getElementById("card_"+sku);if(c&&c.parentNode){c.parentNode.removeChild(c);}}else{alert((d&&d.error)||"Delete failed");}}).catch(function(){alert("Network error");});}'
    +'function saveCondition(sku){var ta=document.getElementById("c_"+sku);var msg=document.getElementById("cmsg_"+sku);if(!ta)return;if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({condition_box:ta.value})}).then(function(r){return r.json();}).then(function(d){if(d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Saved \\u2713";setTimeout(function(){msg.textContent="";},1500);}}else{if(msg){msg.style.color="#c62828";msg.textContent=d.error||"Failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function saveConditionChoice(sku){var sel=document.getElementById("condsel_"+sku);var msg=document.getElementById("condmsg_"+sku);var warn=document.getElementById("condwarn_"+sku);var id=sel?parseInt(sel.value,10):0;if(!id){return;}if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({condition_id:id})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Saved";}var flag=document.getElementById("condflag_"+sku);if(flag&&flag.parentNode)flag.parentNode.removeChild(flag);var lab=document.getElementById("condlabel_"+sku);if(lab&&d.condition_label)lab.textContent="eBay condition: "+d.condition_label;var badge=document.getElementById("condbadge_"+sku);if(badge&&d.condition_badge)badge.textContent=d.condition_badge;var ret=document.getElementById("returns_"+sku);if(ret&&d.condition_returns)ret.textContent="Returns: "+d.condition_returns;var how=document.getElementById("condhow_"+sku);if(how&&d.condition_how)how.textContent=d.condition_how;if(warn){if(d.condition_warning){warn.style.display="";warn.textContent=d.condition_warning;}else{warn.style.display="none";warn.textContent="";}}setTimeout(function(){location.reload();},400);}else if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"Save failed";}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function saveDescription(sku){var ta=document.getElementById("h_"+sku);var msg=document.getElementById("hmsg_"+sku);if(!ta)return;if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({description_html:ta.innerHTML})}).then(function(r){return r.json();}).then(function(d){if(d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Saved \\u2713";setTimeout(function(){msg.textContent="";},1500);}}else{if(msg){msg.style.color="#c62828";msg.textContent=d.error||"Failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function updateBulkCount(){var all=Array.prototype.slice.call(document.querySelectorAll(".bulkSel"));var sel=all.filter(function(b){return b.checked;});var sa=document.getElementById("selectAll");if(sa){sa.checked=all.length>0&&sel.length===all.length;}if(bulkRun&&bulkRun.running)return;var btn=document.getElementById("listSelectedBtn");if(btn){btn.textContent="List Selected ("+sel.length+")";btn.disabled=sel.length===0;btn.style.opacity=sel.length===0?"0.5":"1";btn.style.cursor=sel.length===0?"not-allowed":"pointer";}var sbtn=document.getElementById("scheduleSelectedBtn");if(sbtn){sbtn.textContent="Schedule Selected ("+sel.length+")";sbtn.disabled=sel.length===0;sbtn.style.opacity=sel.length===0?"0.5":"1";sbtn.style.cursor=sel.length===0?"not-allowed":"pointer";}}'
    +'function toggleSelectAll(cb){var all=Array.prototype.slice.call(document.querySelectorAll(".bulkSel"));all.forEach(function(b){b.checked=cb.checked;});updateBulkCount();}'
    +'function markListed(sku,url,scheduled,statusMsg){var cb=document.querySelector(".bulkSel[value=\\""+sku+"\\"]");if(cb&&cb.parentNode){cb.parentNode.removeChild(cb);}var b=document.getElementById("ebaybtn_"+sku);if(b){var a=document.createElement("a");a.id="ebaybtn_"+sku;a.href=url||"#";a.target="_blank";a.textContent=scheduled?(statusMsg||"Scheduled"):"Listed \\u2713";a.style.cssText="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:"+(scheduled?"#6a1b9a":"#2e7d32")+";color:#fff;text-decoration:none;";if(b.parentNode)b.parentNode.replaceChild(a,b);}}'
    +'function fmtPacific(iso){try{return new Date(iso).toLocaleString("en-US",{timeZone:"America/Los_Angeles",dateStyle:"medium",timeStyle:"short"});}catch(e){return new Date(iso).toLocaleString();}}'
    +'function showBulkStop(prog, ok, rest, text){if(bulkRun)bulkRun.running=false;if(prog){prog.removeAttribute("data-busy");prog.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:14px;font-weight:bold;line-height:1.4;border-radius:6px;padding:8px 10px;border:1px solid #c62828;background:#ffebee;color:#b71c1c;";prog.textContent=(ok?("Listed "+ok+". "):"")+text;}var det=document.getElementById("bulkDetail");var pre=document.getElementById("bulkDetailText");if(det&&pre){pre.textContent=rest.length?("Not tried: "+rest.join(", ")):"";det.open=false;det.style.display=rest.length?"block":"none";}}'
+'function listSelected(scheduleTime){var boxes=Array.prototype.slice.call(document.querySelectorAll(".bulkSel:checked")).map(function(b){return {sku:b.value,pipeline:b.getAttribute("data-pipeline")||""};});if(!boxes.length)return;var verb=scheduleTime?"Schedule":"List";if(!confirm(verb+" "+boxes.length+" items on eBay"+(scheduleTime?(" for "+fmtPacific(scheduleTime)):"")+"?"))return;bulkRun={ok:0,fails:[],cleared:[],total:boxes.length,verb:verb,running:true};setBulkButtonsBusy(!!scheduleTime);paintBulkProgress((scheduleTime?"Scheduling ":"Listing ")+"1 of "+boxes.length);var idx=0,halt=null;function itemButton(item){return document.getElementById(item.pipeline?("ebtn_"+item.pipeline+"_"+item.sku):("ebaybtn_"+item.sku));}function noteFail(item,msg,started){bulkRun.fails.push({sku:item.sku,error:msg});setItemListState(item.sku,"error",msg,itemButton(item));if(started)restoreListButton(itemButton(item),"Retry");}function sendOne(item,done){var hold=document.getElementById("listhold_"+item.sku);if(hold&&hold.getAttribute("data-list-block")){noteFail(item,hold.getAttribute("data-list-block"),false);done();return;}var gate=document.getElementById("audit_"+item.sku);if(gate&&gate.getAttribute("data-needs-ack")==="1"){noteFail(item,"This audit failed. Tap \u201cI checked this\u201d on the card, then list again.",false);done();return;}var ib=itemButton(item);setListButtonBusy(ib,!!scheduleTime);setItemListState(item.sku,"listing",scheduleTime?"Scheduling…":"Listing…",ib);var post=function(){var body={sku:parseInt(item.sku,10)};if(scheduleTime)body.scheduleTime=scheduleTime;fetch("/api/send-to-ebay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){bulkRun.ok++;setItemListState(item.sku,"","");if(item.pipeline){markListedPipe(item.sku,item.pipeline,d.listing_url);}else{markListed(item.sku,d.listing_url,d.scheduled,d.status_message);}}else if(d&&(d.usageLimit||d.stopped)){halt=d;setItemListState(item.sku,"","");restoreListButton(itemButton(item),"List on eBay");}else{noteFail(item,ebayUserError(d),true);}}).catch(function(){noteFail(item,"network error",true);}).then(done);};if(item.pipeline){fetch("/api/listings/supersede/"+item.sku+"/"+item.pipeline,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({listed_pipeline:item.pipeline})}).then(function(r){return r.json();}).then(function(){post();}).catch(function(){post();});}else{post();}}function postNext(){if(halt){bulkRun.running=false;var rest=boxes.slice(idx).map(function(b){return b.sku;});showBulkStop(document.getElementById("bulkProgress"), bulkRun.ok, rest, ebayUserError(halt));updateBulkCount();return;}if(idx>=boxes.length){bulkRun.running=false;paintBulkResult();updateBulkCount();return;}var item=boxes[idx];idx++;paintBulkProgress((scheduleTime?"Scheduling ":"Listing ")+idx+" of "+boxes.length);sendOne(item,function(){if(halt){postNext();return;}setTimeout(postNext,2000);});}fetch("/api/send-to-ebay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({usageCheck:true,count:boxes.length})}).then(function(r){return r.json();}).then(function(gate){if(gate&&gate.ok===false){bulkRun.running=false;showBulkStop(document.getElementById("bulkProgress"), 0, boxes.map(function(b){return b.sku;}), gate.error||"Not enough eBay calls left for this. Try again after 12:00 AM Pacific.");updateBulkCount();return;}postNext();}).catch(function(){postNext();});}'
+'function scheduleSelected(){var inp=document.getElementById("bulkScheduleTime");var val=inp?inp.value:"";if(!val){alert("Pick a date/time first.");return;}var ms=Date.parse(val);if(isNaN(ms)||ms<=Date.now()){alert("Pick a future date/time.");return;}listSelected(new Date(ms).toISOString());}'
    +'function savePhotoOrder(sku,order,strip){var msg=strip.parentNode.querySelector(".lp-order-msg");fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({photo_order:order})}).then(function(r){return r.json();}).then(function(d){if(d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Order saved";setTimeout(function(){msg.textContent="";},1500);}}else{if(msg){msg.style.color="#c62828";msg.textContent=d.error||"Save failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function reverseCardPhotoOrder(sku,btn){var strip=btn.nextElementSibling;if(!strip||!strip.classList||!strip.classList.contains("lp-photostrip"))return;var thumbs=Array.prototype.slice.call(strip.querySelectorAll(".lp-thumb"));thumbs.reverse().forEach(function(t){strip.appendChild(t);});var order=thumbs.map(function(x){return x.getAttribute("data-stem");});savePhotoOrder(sku,order,strip);}'
    +'function flashTick(cell,ok){var s=document.createElement("span");s.textContent=ok?" \\u2713":" \\u2717";s.style.color=ok?"#2e7d32":"#c62828";s.style.fontWeight="bold";cell.appendChild(s);setTimeout(function(){if(s.parentNode)s.parentNode.removeChild(s);},1500);}'
    +'function editSpec(cell){if(cell.dataset.editing)return;cell.dataset.editing="1";var sku=cell.getAttribute("data-sku");var field=cell.getAttribute("data-field");var cur=cell.textContent.replace(/\\s*[\\u2713\\u2717]\\s*$/,"").trim();if(cur==="Required \\u2014 tap to add"||cur==="(tap to add)"||cur==="(empty)")cur="";var inp=document.createElement("input");inp.type="text";inp.value=cur;inp.style.cssText="width:100%;box-sizing:border-box;padding:3px 5px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";cell.textContent="";cell.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=inp.value;var body={item_specifics:{}};body.item_specifics[field]=nv;fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){cell.removeAttribute("data-editing");if(d&&d.success){cell.textContent=(nv.trim()?nv:"(empty)");cell.style.borderLeft="1px solid #e0e0e0";var row=cell.parentNode;if(row){var nm=row.querySelector("td");if(nm){nm.style.color="";nm.style.borderLeft="1px solid #e0e0e0";}}cell.style.background="#e8f5e9";setTimeout(function(){cell.style.background="";},1200);flashTick(cell,true);}else{cell.textContent=(cur||"(empty)");flashTick(cell,false);}}).catch(function(){cell.removeAttribute("data-editing");cell.textContent=(cur||"(empty)");flashTick(cell,false);});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;cell.removeAttribute("data-editing");cell.textContent=(cur||"(empty)");}});}'
    +'function addSpec(sku){var nameI=document.getElementById("nf_name_"+sku);var valI=document.getElementById("nf_val_"+sku);var msg=document.getElementById("specmsg_"+sku);var name=nameI?nameI.value.trim():"";var val=valI?valI.value:"";if(!name){if(msg){msg.style.color="#c62828";msg.textContent="Enter a field name";}return;}var body={item_specifics:{}};body.item_specifics[name]=val;if(msg){msg.style.color="#8d6e00";msg.textContent="Saving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){if(msg){msg.style.color="#2e7d32";msg.textContent="Added \\u2713";}setTimeout(function(){location.reload();},600);}else{if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"Add failed";}}}).catch(function(){if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}'
    +'function editTitle(span){if(span.dataset.editing)return;span.dataset.editing="1";var sku=span.getAttribute("data-sku");var cur=span.getAttribute("data-raw")||span.textContent.replace(/^LOT OF \\d+:\\s*/,"");var inp=document.createElement("input");inp.type="text";inp.value=cur;inp.style.cssText="flex:1;min-width:150px;padding:4px 6px;border:1px solid #1565c0;border-radius:3px;font-size:14px;color:#222;";var cnt=document.createElement("span");cnt.style.cssText="font-size:11px;font-weight:bold;margin-left:6px;";function upd(){var n=inp.value.length;cnt.textContent=n+"/80";cnt.style.color=n>80?"#ff5252":"#cfd8dc";}upd();inp.addEventListener("input",upd);span.textContent="";span.style.borderBottom="none";span.appendChild(inp);span.appendChild(cnt);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=inp.value;fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:nv})}).then(function(r){return r.json();}).then(function(d){span.removeAttribute("data-editing");span.style.borderBottom="1px dashed rgba(255,255,255,0.55)";if(d&&d.success){span.setAttribute("data-raw",nv);span.textContent=nv;flashTick(span,true);}else{span.textContent=cur;flashTick(span,false);}}).catch(function(){span.removeAttribute("data-editing");span.style.borderBottom="1px dashed rgba(255,255,255,0.55)";span.textContent=cur;flashTick(span,false);});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.removeAttribute("data-editing");span.style.borderBottom="1px dashed rgba(255,255,255,0.55)";span.textContent=cur;}});}'
    +'function editCategory(span){if(span.dataset.editing)return;var sku=span.getAttribute("data-sku");var cur=span.getAttribute("data-catid")||((span.textContent.match(/\\d+/)||[""])[0]);var msg=document.getElementById("catmsg_"+sku);var prev=span.innerHTML;if(!cur||cur==="0"||cur==="183446"){span.dataset.editing="1";if(msg){msg.style.color="#8d6e00";msg.textContent="Resolving...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({auto_resolve_category:true})}).then(function(r){return r.json();}).then(function(d){span.removeAttribute("data-editing");if(d&&d.success&&d.ebay_category_id){var id=d.ebay_category_id;var nm=d.ebay_category_name?d.ebay_category_name+" ":"";span.setAttribute("data-catid",id);span.textContent=nm+"("+id+")";if(msg){msg.style.color="#2e7d32";msg.textContent="\\u2713";setTimeout(function(){msg.textContent="";},2000);}}else{span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)?d.error:"could not resolve";}}}).catch(function(){span.removeAttribute("data-editing");span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent="error";}});return;}span.dataset.editing="1";var inp=document.createElement("input");inp.type="text";inp.inputMode="numeric";inp.value=cur;inp.style.cssText="width:90px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";span.textContent="";span.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=inp.value.trim();span.removeAttribute("data-editing");if(!/^\\d+$/.test(nv)){span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent="numbers only";}return;}if(msg){msg.style.color="#8d6e00";msg.textContent="Validating...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({ebay_category_id:nv})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){var id=d.ebay_category_id||nv;var nm=d.ebay_category_name?d.ebay_category_name+" ":"";span.setAttribute("data-catid",id);span.textContent=nm+"("+id+")";if(msg){msg.style.color="#2e7d32";msg.textContent="\\u2713";setTimeout(function(){msg.textContent="";},2000);}}else{span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)?d.error:"failed";}}}).catch(function(){span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent="error";}});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.removeAttribute("data-editing");span.innerHTML=prev;}});}'
    +'function editDims(span){if(span.dataset.editing)return;span.dataset.editing="1";var sku=span.getAttribute("data-sku");var msg=document.getElementById("dimmsg_"+sku);var prev=span.textContent;var cur=prev.trim();if(cur==="(set)")cur="";var inp=document.createElement("input");inp.type="text";inp.value=cur;inp.placeholder="LxWxH";inp.style.cssText="width:90px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";span.textContent="";span.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=inp.value.trim();span.removeAttribute("data-editing");if(msg){msg.style.color="#555";msg.textContent="Saving...";}enqueuePkg(sku,function(finish){fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({box_dimensions:nv})}).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(res){var d=res.d||{};if(res.ok&&d.success){span.textContent=(d.box_size||d.box_dimensions||"(set)");if(msg){msg.style.color="#2e7d32";msg.textContent="\\u2713";setTimeout(function(){msg.textContent="";},1500);}}else{span.textContent=prev;if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"failed";}}finish();}).catch(function(){span.textContent=prev;if(msg){msg.style.color="#c62828";msg.textContent="error";}finish();});});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.removeAttribute("data-editing");span.textContent=prev;}});}'
    +'function toggleRegen(sku){var pa=document.getElementById("regpanel_"+sku);if(!pa)return;var show=(pa.style.display==="none"||!pa.style.display);pa.style.display=show?"block":"none";if(show){var t=document.getElementById("regnotes_"+sku);if(t)t.focus();}}'
    +'function cancelRegen(sku){var pa=document.getElementById("regpanel_"+sku);if(pa)pa.style.display="none";var m=document.getElementById("regmsg_"+sku);if(m)m.textContent="";}'
    +'function applyRegen(sku,d){var tt=document.getElementById("t_"+sku);if(tt&&d.title!=null)tt.value=d.title;var cc=document.getElementById("c_"+sku);if(cc&&d.condition_box!=null)cc.value=d.condition_box;var hh=document.getElementById("h_"+sku);if(hh&&d.description_html!=null)hh.innerHTML=d.description_html;var ts=document.getElementById("title_"+sku);if(ts&&d.title!=null){ts.setAttribute("data-raw",d.title);ts.textContent=d.title;}var sg=document.getElementById("sug_"+sku);if(sg&&d.suggested_price!=null)sg.textContent=d.suggested_price;}'
    +'function doRegen(sku){var inp=document.getElementById("regnotes_"+sku);var notes=inp?inp.value:"";var st=document.getElementById("regmsg_"+sku);var btn=document.getElementById("regbtn_"+sku);if(st){st.style.color="#8d6e00";st.textContent="Regenerating...";}if(btn){btn.disabled=true;btn.innerHTML="Regenerating...";}fetch("/api/regenerate-listing/"+sku,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({notes:notes})}).then(function(r){return r.json();}).then(function(d){if(btn){btn.disabled=false;btn.innerHTML="&#8634; Regenerate";}if(d&&d.success){applyRegen(sku,d);if(st){st.style.color="#2e7d32";st.textContent="Updated \\u2713 (reloading)";}setTimeout(function(){location.reload();},1200);}else{if(st){st.style.color="#c62828";st.textContent=(d&&d.error)||"Failed";}}}).catch(function(){if(btn){btn.disabled=false;btn.innerHTML="&#8634; Regenerate";}if(st){st.style.color="#c62828";st.textContent="Network error";}});}'
    +'function setupStrip(strip){function thumbs(){return Array.prototype.slice.call(strip.querySelectorAll(".lp-thumb"));}thumbs().forEach(function(thumb){thumb.style.cursor="grab";thumb.style.touchAction="none";var dragging=false,moved=false,sku=thumb.getAttribute("data-sku");thumb.addEventListener("pointerdown",function(e){if(e.target.closest&&e.target.closest(".thumb-del-btn"))return;e.preventDefault();try{thumb.setPointerCapture(e.pointerId);}catch(_e){}dragging=true;moved=false;});thumb.addEventListener("pointermove",function(e){if(!dragging)return;e.preventDefault();if(!moved){moved=true;thumb.style.opacity="0.7";thumb.style.cursor="grabbing";thumb.style.borderLeft="3px solid #1565c0";}var over=document.elementFromPoint(e.clientX,e.clientY);var t=(over&&over.closest)?over.closest(".lp-thumb"):null;if(t&&t!==thumb&&t.parentNode===strip){var rect=t.getBoundingClientRect();var before=(e.clientX<rect.left+rect.width/2);strip.insertBefore(thumb,before?t:t.nextSibling);}});function end(e){if(!dragging)return;dragging=false;try{thumb.releasePointerCapture(e.pointerId);}catch(_e){}thumb.style.opacity="";thumb.style.cursor="grab";thumb.style.borderLeft="";if(moved){var order=thumbs().map(function(x){return x.getAttribute("data-stem");});savePhotoOrder(sku,order,strip);}else{var im=thumb.querySelector("img");if(im)openLightbox(im);}}thumb.addEventListener("pointerup",end);thumb.addEventListener("pointercancel",function(e){if(dragging){dragging=false;thumb.style.opacity="";thumb.style.cursor="grab";thumb.style.borderLeft="";try{thumb.releasePointerCapture(e.pointerId);}catch(_e){}}});});}'
    +'function editWeight(span){if(span.dataset.editing)return;span.dataset.editing="1";var sku=span.getAttribute("data-sku");var clbs=parseInt(span.getAttribute("data-lbs"),10)||0;var coz=parseFloat(span.getAttribute("data-oz"))||0;var prev=span.innerHTML;var msg=document.getElementById("wtmsg2_"+sku);span.innerHTML="";var lb=document.createElement("input");lb.type="number";lb.min="0";lb.step="1";lb.value=clbs;lb.style.cssText="width:52px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";var oz=document.createElement("input");oz.type="number";oz.min="0";oz.step="0.1";oz.value=coz;oz.style.cssText="width:52px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;margin-left:4px;";var rc=document.createElement("button");rc.textContent="Recalculate";rc.style.cssText="margin-left:6px;padding:3px 10px;border:none;border-radius:4px;background:#1565c0;color:#fff;font-size:12px;font-weight:bold;cursor:pointer;";span.appendChild(lb);span.appendChild(document.createTextNode(" lb "));span.appendChild(oz);span.appendChild(document.createTextNode(" oz "));span.appendChild(rc);lb.focus();lb.select();var done=false;function restore(){span.removeAttribute("data-editing");span.innerHTML=prev;}function save(){if(done)return;done=true;var L=parseInt(lb.value,10);if(isNaN(L))L=0;var O=parseFloat(oz.value);if(isNaN(O))O=0;if(L<0||O<0||(L===0&&O===0)){if(msg){msg.style.color="#c62828";msg.textContent="Enter lb and/or oz";}restore();return;}if(msg){msg.style.color="#8d6e00";msg.textContent="Recalculating...";}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({weight_lbs:L,weight_oz:O})}).then(function(r){return r.json();}).then(function(d){span.removeAttribute("data-editing");if(d&&d.success){span.setAttribute("data-lbs",d.weight_lbs);span.setAttribute("data-oz",d.weight_oz);span.innerHTML=d.weight_lbs+" lbs "+d.weight_oz+" oz &rarr; Tier "+d.tier+" | "+d.box_size;var dim=document.getElementById("dim_"+sku);if(dim&&d.box_dimensions){dim.textContent=d.box_dimensions;}if(msg){msg.style.color="#2e7d32";msg.textContent="Weight updated - Tier "+d.tier;setTimeout(function(){msg.textContent="";},2500);}}else{span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"Failed";}}}).catch(function(){span.removeAttribute("data-editing");span.innerHTML=prev;if(msg){msg.style.color="#c62828";msg.textContent="Network error";}});}rc.addEventListener("click",save);lb.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();oz.focus();}else if(e.key==="Escape"){done=true;restore();}});oz.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();save();}else if(e.key==="Escape"){done=true;restore();}});}'
    +'var lpLbList=[],lpLbIdx=0,lpTouchX=0;'
    +'function openLightbox(imgEl){var card=imgEl;while(card&&!(card.id&&card.id.indexOf("card_")===0))card=card.parentElement;if(!card)return;var imgs=Array.prototype.slice.call(card.querySelectorAll("img.lp-lightboxable"));if(!imgs.length)return;lpLbList=imgs.map(function(x){return x.getAttribute("src");});lpLbIdx=imgs.indexOf(imgEl);if(lpLbIdx<0)lpLbIdx=0;lpShow();var box=document.getElementById("lpLightbox");if(box)box.style.display="flex";}'
    +'function lpShow(){var img=document.getElementById("lpLbImg");if(img&&lpLbList.length)img.src=lpLbList[lpLbIdx];var c=document.getElementById("lpLbCounter");if(c)c.textContent=(lpLbIdx+1)+" of "+lpLbList.length;}'
    +'function lbNav(dir){if(!lpLbList.length)return;lpLbIdx=(lpLbIdx+dir+lpLbList.length)%lpLbList.length;lpShow();}'
    +'function closeLightbox(){var box=document.getElementById("lpLightbox");if(box)box.style.display="none";lpLbList=[];}'
    +'document.addEventListener("keydown",function(e){var box=document.getElementById("lpLightbox");if(!box||box.style.display!=="flex")return;if(e.key==="ArrowLeft")lbNav(-1);else if(e.key==="ArrowRight")lbNav(1);else if(e.key==="Escape")closeLightbox();});'
    +'document.addEventListener("touchstart",function(e){var box=document.getElementById("lpLightbox");if(box&&box.style.display==="flex")lpTouchX=e.changedTouches[0].clientX;},{passive:true});'
    +'document.addEventListener("touchend",function(e){var box=document.getElementById("lpLightbox");if(box&&box.style.display==="flex"){var dx=e.changedTouches[0].clientX-lpTouchX;if(Math.abs(dx)>40)lbNav(dx<0?1:-1);}},{passive:true});'
    +'function initPhotoReorder(){Array.prototype.slice.call(document.querySelectorAll(".lp-photostrip")).forEach(function(s){setupStrip(s);});}'
    +'function bulkPick(cb){if(cb.checked){var same=document.querySelectorAll(".bulkSel[value=\\""+cb.value+"\\"]");Array.prototype.forEach.call(same,function(o){if(o!==cb)o.checked=false;});}updateBulkCount();}'
    // ── PRE-PUBLISH GATE (client) ── unlock the publish button + bulk checkbox without a reload.
    +'function toggleCardSpec(sku){var p=document.getElementById("specpanel_"+sku);if(!p)return;p.style.display=(p.style.display==="none"||!p.style.display)?"block":"none";}'
    +'function toggleScalePhoto(sku,include){fetch("/api/listings/"+sku+"/scale-toggle",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({include:include})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){location.reload();}else{alert("Toggle failed: "+((d&&d.error)||"unknown"));}}).catch(function(){alert("Network error.");});}'
    +'function editTitlePipe(span){if(span.dataset.editing)return;span.dataset.editing="1";var sku=span.getAttribute("data-sku");var pl=span.getAttribute("data-pipeline");var cur=span.getAttribute("data-raw")||span.textContent.replace(/^LOT OF \\d+:\\s*/,"");var inp=document.createElement("input");inp.type="text";inp.value=cur;inp.style.cssText="width:100%;box-sizing:border-box;padding:3px 5px;border:1px solid #1565c0;border-radius:3px;font-size:14px;color:#222;";span.textContent="";span.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=inp.value;fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:nv,pipeline:pl})}).then(function(r){return r.json();}).then(function(d){span.removeAttribute("data-editing");if(d&&d.success){span.setAttribute("data-raw",nv);span.textContent=(nv);var ta=document.getElementById("t_"+pl+"_"+sku);if(ta)ta.value=nv;flashTick(span,true);}else{span.textContent=cur;flashTick(span,false);}}).catch(function(){span.removeAttribute("data-editing");span.textContent=cur;flashTick(span,false);});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.removeAttribute("data-editing");span.textContent=cur;}});}'
    +'function editSuggestPipe(span){if(!span||span.dataset.editing)return;span.dataset.editing="1";var sku=span.getAttribute("data-sku");var pl=span.getAttribute("data-pipeline");var cur=parseFloat(span.textContent)||0;var inp=document.createElement("input");inp.type="number";inp.min="0";inp.step="0.01";inp.value=cur;inp.style.cssText="width:80px;padding:2px 4px;border:1px solid #1565c0;border-radius:3px;font-size:12.5px;";span.textContent="";span.appendChild(inp);inp.focus();inp.select();var done=false;function save(){if(done)return;done=true;var nv=parseFloat(inp.value);var msg=document.getElementById("sugmsg_"+pl+"_"+sku);if(isNaN(nv)||nv<=0){span.textContent=cur;span.removeAttribute("data-editing");if(msg){msg.style.color="#c62828";msg.textContent="invalid";}return;}fetch("/api/listings/"+sku,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({suggest_price:nv,pipeline:pl})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){span.textContent=nv;if(msg){msg.style.color="#2e7d32";msg.textContent="\\u2713";setTimeout(function(){msg.textContent="";},1500);}}else{span.textContent=cur;if(msg){msg.style.color="#c62828";msg.textContent=(d&&d.error)||"failed";}}span.removeAttribute("data-editing");}).catch(function(){span.textContent=cur;span.removeAttribute("data-editing");if(msg){msg.style.color="#c62828";msg.textContent="error";}});}inp.addEventListener("blur",save);inp.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();inp.blur();}else if(e.key==="Escape"){done=true;span.textContent=cur;span.removeAttribute("data-editing");}});}'
    +'function toggleRegenPipe(sku,pl){var pa=document.getElementById("regpanel_"+pl+"_"+sku);if(!pa)return;var show=(pa.style.display==="none"||!pa.style.display);pa.style.display=show?"block":"none";if(show){var t=document.getElementById("regnotes_"+pl+"_"+sku);if(t)t.focus();}}'
    +'function cancelRegenPipe(sku,pl){var pa=document.getElementById("regpanel_"+pl+"_"+sku);if(pa)pa.style.display="none";var m=document.getElementById("regmsg_"+pl+"_"+sku);if(m)m.textContent="";}'
    +'function applyRegenPipe(sku,pl,d){var tt=document.getElementById("t_"+pl+"_"+sku);if(tt&&d.title!=null)tt.value=d.title;var cc=document.getElementById("c_"+pl+"_"+sku);if(cc&&d.condition_box!=null)cc.value=d.condition_box;var hh=document.getElementById("h_"+pl+"_"+sku);if(hh&&d.description_html!=null)hh.innerHTML=d.description_html;var ts=document.getElementById("title_"+pl+"_"+sku);if(ts&&d.title!=null){ts.setAttribute("data-raw",d.title);ts.textContent=d.title;}var sg=document.getElementById("sug_"+pl+"_"+sku);if(sg&&d.suggested_price!=null)sg.textContent=d.suggested_price;}'
    +'function doRegenPipe(sku,pl){var inp=document.getElementById("regnotes_"+pl+"_"+sku);var notes=inp?inp.value:"";var st=document.getElementById("regmsg_"+pl+"_"+sku);var btn=document.getElementById("regbtn_"+pl+"_"+sku);if(st){st.style.color="#8d6e00";st.textContent="Regenerating...";}if(btn){btn.disabled=true;btn.innerHTML="Regenerating...";}fetch("/api/regenerate-listing/"+sku,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({notes:notes,pipeline:pl})}).then(function(r){return r.json();}).then(function(d){if(btn){btn.disabled=false;btn.innerHTML="&#8634; Regenerate";}if(d&&d.success){applyRegenPipe(sku,pl,d);if(st){st.style.color="#2e7d32";st.textContent="Updated \\u2713 (reloading)";}setTimeout(function(){location.reload();},1200);}else{if(st){st.style.color="#c62828";st.textContent=(d&&d.error)||"Failed";}}}).catch(function(){if(btn){btn.disabled=false;btn.innerHTML="&#8634; Regenerate";}if(st){st.style.color="#c62828";st.textContent="Network error";}});}'
    +'function listEbayPipe(sku,pl){var b=document.getElementById("ebtn_"+pl+"_"+sku);setListButtonBusy(b,false);setItemListState(sku,"listing","Listing…",b);fetch("/api/listings/supersede/"+sku+"/"+pl,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({listed_pipeline:pl})}).then(function(r){return r.json();}).then(function(sd){if(!sd||!sd.success){restoreListButton(b,"Retry");setItemListState(sku,"error",((sd&&sd.error)||"Could not set listing"),b);alert("Could not set listing: "+((sd&&sd.error)||"unknown"));return;}return fetch("/api/send-to-ebay",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sku:parseInt(sku,10)})}).then(function(r){return r.json();}).then(function(d){if(d&&d.success){setItemListState(sku,"","");markListedPipe(sku,pl,d.listing_url);}else{var err=ebayUserError(d);restoreListButton(b,"Retry");setItemListState(sku,"error",err,b);alert(err);}});}).catch(function(){restoreListButton(b,"Retry");setItemListState(sku,"error","Network error contacting server.",b);alert("Network error contacting server.");});}'
    +'function markListedPipe(sku,pl,url){var other=pl==="gemini"?"sonnet":"gemini";var b=document.getElementById("ebtn_"+pl+"_"+sku);if(b){var a=document.createElement("a");a.href=url||"#";a.target="_blank";a.textContent="Listed \\u2713";a.style.cssText="padding:8px 16px;border-radius:4px;font-size:13px;font-weight:bold;background:#2e7d32;color:#fff;text-decoration:none;";if(b.parentNode)b.parentNode.replaceChild(a,b);}var ov=document.getElementById("superseded_"+other+"_"+sku);if(ov)ov.style.display="flex";var ob=document.getElementById("ebtn_"+other+"_"+sku);if(ob){ob.disabled=true;ob.textContent="Superseded";ob.style.background="#9e9e9e";ob.style.opacity="0.6";ob.style.cursor="not-allowed";ob.onclick=null;}var cbs=document.querySelectorAll(".bulkSel[value=\\""+sku+"\\"]");Array.prototype.forEach.call(cbs,function(cb){if(cb.parentNode)cb.parentNode.removeChild(cb);});updateBulkCount();}'
    +'function paintListingAudit(sku,a,extra){extra=extra||{};var el=document.getElementById("audit_"+sku);if(!el||!a)return;var reasons=(a.reasons||[]).join(" · ");el.setAttribute("data-audit-reasons", reasons);if(a.verdict==="fail"&&extra.needs_ack===true){el.setAttribute("data-needs-ack","1");el.setAttribute("data-audit-fresh","1");el.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:13px;color:#333;background:#ffebee;border:1px solid #c62828;border-radius:6px;padding:8px 10px;line-height:1.45;";while(el.firstChild)el.removeChild(el.firstChild);var badge=document.createElement("span");badge.textContent="AUDIT FAIL";badge.style.cssText="background:#c62828;color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;margin-right:6px;";el.appendChild(badge);var sug=a.suggested_price?(" Audit suggests $"+a.suggested_price+"."):"";el.appendChild(document.createTextNode(reasons+sug+" "));var btn=document.createElement("button");btn.type="button";btn.id="ackbtn_"+sku;btn.textContent="I checked this";btn.style.cssText="margin-left:6px;padding:6px 10px;border:none;border-radius:4px;background:#2e7d32;color:#fff;font-weight:bold;cursor:pointer;font-size:13px;";btn.onclick=function(){ackAudit(sku);};el.appendChild(btn);el.appendChild(document.createTextNode(" Publishing is not blocked."));return;}if(a.verdict==="fail"&&extra.needs_ack===false&&extra.audit_ack){showAuditCleared(sku, extra.audit_ack.at, reasons);return;}el.setAttribute("data-audit-fresh","1");if(extra.needs_ack===false)el.setAttribute("data-needs-ack","0");var colors={pass:"#2e7d32",warn:"#e65100",fail:"#c62828"};var sug2=a.suggested_price?(" Audit suggests $"+a.suggested_price+"."):"";el.style.cssText="flex:1 0 100%;min-width:0;max-width:100%;box-sizing:border-box;font-size:12.5px;color:#333;";while(el.firstChild)el.removeChild(el.firstChild);var b2=document.createElement("span");b2.textContent="AUDIT "+String(a.verdict||"").toUpperCase();b2.style.cssText="background:"+(colors[a.verdict]||"#666")+";color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;margin-right:6px;";el.appendChild(b2);el.appendChild(document.createTextNode(reasons+sug2+" Publishing is not blocked."));}function refreshListingAudit(sku){var el=document.getElementById("audit_"+sku);if(el){el.setAttribute("data-audit-fresh","0");el.textContent="AUDIT PENDING";}fetch("/api/listings/"+sku+"/audit",{method:"POST"}).then(function(r){return r.json();}).then(function(d){if(d&&d.audit)paintListingAudit(sku,d.audit,d);}).catch(function(){});}function refreshPendingAudits(){var nodes=document.querySelectorAll("[data-audit-fresh=\\"0\\"]");for(var i=0;i<nodes.length;i++){var sku=nodes[i].getAttribute("data-audit-sku");if(sku)refreshListingAudit(sku);}}'
    +'setInterval(loadQueue,10000);loadQueue();updateBulkCount();initPhotoReorder();refreshPendingAudits();'
    +'<\/script>'
    +'</head><body>'
    +access.ebayReconnectToastHtml(!!pageOpts.reconnected)
    +'<div id="lpLightbox" onclick="if(event.target===this)closeLightbox()" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.92);z-index:99999;align-items:center;justify-content:center;">'
    +'<div id="lpLbCounter" style="position:absolute;top:16px;right:70px;color:#fff;font-size:14px;font-weight:bold;"></div>'
    +'<button onclick="closeLightbox()" title="Close" style="position:absolute;top:10px;right:14px;width:42px;height:42px;border:none;border-radius:50%;background:rgba(255,255,255,0.15);color:#fff;font-size:26px;line-height:1;cursor:pointer;">&times;</button>'
    +'<button onclick="lbNav(-1)" title="Previous" style="position:absolute;left:12px;top:50%;transform:translateY(-50%);width:50px;height:50px;border:none;border-radius:50%;background:rgba(255,255,255,0.15);color:#fff;font-size:30px;line-height:1;cursor:pointer;">&#8249;</button>'
    +'<img id="lpLbImg" src="" style="max-width:92vw;max-height:90vh;object-fit:contain;border-radius:4px;">'
    +'<button onclick="lbNav(1)" title="Next" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);width:50px;height:50px;border:none;border-radius:50%;background:rgba(255,255,255,0.15);color:#fff;font-size:30px;line-height:1;cursor:pointer;">&#8250;</button>'
    +'</div>'
    +'<div class="topbar">'
    +'<div><h1>XRT eBay Listing Descriptions</h1><p class="meta">'+listings.length+' items &nbsp;&middot;&nbsp; Clovis, CA'
    +(pageOpts.hiddenCount ? ' &nbsp;&middot;&nbsp; ' + pageOpts.hiddenCount + ' hidden, photos still on disk' + (role === 'admin' ? (pageOpts.showingHidden ? ' &nbsp;&middot;&nbsp; <a href="/api/listings">Back to the page</a>' : ' &nbsp;&middot;&nbsp; <a href="/api/listings?hidden=1">Review hidden</a>') : '') : '')
    +'</p></div>'
    +'<div class="actions">'
    +'<a href="/pricing-rules" style="padding:8px 16px;background:#455a64;color:#fff;border-radius:4px;text-decoration:none;font-size:13px;font-weight:bold;">Pricing rules</a>'
    +(role === 'admin' ? '<a href="/condition-fix" style="padding:8px 16px;background:#1565c0;color:#fff;border-radius:4px;text-decoration:none;font-size:13px;font-weight:bold;">Fix sealed listings</a>' : '')
    +(role === 'admin' ? '<a href="/revise-text" style="padding:8px 16px;background:#1565c0;color:#fff;border-radius:4px;text-decoration:none;font-size:13px;font-weight:bold;">Revise listing text</a>' : '')
    +(role === 'admin' ? '<a href="/answer-key" style="padding:8px 16px;background:#455a64;color:#fff;border-radius:4px;text-decoration:none;font-size:13px;font-weight:bold;">Answer key</a>' : '')
    +'<a href="/api/listings" style="padding:8px 16px;background:#455a64;color:#fff;border-radius:4px;text-decoration:none;font-size:13px;font-weight:bold;">Refresh</a>'
    +(role === 'admin' && !pageOpts.showingHidden ? '<button onclick="clearAll()" style="padding:8px 16px;background:#ff1744;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:bold;">Clear page</button>' : '')
    +'</div>'
    +'</div>'
    +ops.toolsNav(role)
    +'<p style="margin:-8px 0 14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">'
    +(role === 'admin' ? '<button type="button" onclick="repairPhotos()" style="padding:8px 12px;background:#6a1b9a;color:#fff;border:none;border-radius:4px;font-size:13px;font-weight:bold;cursor:pointer;">Fix missing photos</button>' : '')
    +'<input id="photoSku" placeholder="SKU" inputmode="numeric" style="width:90px;padding:8px;border:1px solid #bbb;border-radius:4px;">'
    +'<button type="button" onclick="var s=(document.getElementById(\'photoSku\').value||\'\').replace(/\\D/g,\'\');if(s)location.href=\'/photos/\'+s;" style="padding:8px 12px;background:#37474f;color:#fff;border:none;border-radius:4px;font-size:13px;font-weight:bold;cursor:pointer;">Download photos</button></p>'
    +ebayBar
    +(listings.some(function(x){ return !x.ebay_item_id; }) ?
       '<div id="bulkBar" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;background:#fff;border:1px solid #ddd;border-radius:6px;padding:10px 16px;margin-bottom:14px;">'
       +'<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:bold;color:#333;cursor:pointer;"><input type="checkbox" id="selectAll" onclick="toggleSelectAll(this)" style="width:18px;height:18px;cursor:pointer;">Select All</label>'
       +'<button id="listSelectedBtn" onclick="listSelected()" disabled style="padding:8px 16px;border:none;border-radius:4px;cursor:not-allowed;font-size:13px;font-weight:bold;background:#0064d2;color:#fff;opacity:0.5;">List Selected (0)</button>'
       +'<input type="datetime-local" id="bulkScheduleTime" style="padding:7px 8px;border:1px solid #bbb;border-radius:4px;font-size:13px;">'
       +'<button id="scheduleSelectedBtn" onclick="scheduleSelected()" disabled style="padding:8px 16px;border:none;border-radius:4px;cursor:not-allowed;font-size:13px;font-weight:bold;background:#6a1b9a;color:#fff;opacity:0.5;">Schedule Selected (0)</button>'
       +'<span id="bulkProgress" style="font-size:13px;font-weight:bold;color:#444;"></span>'
       +'<details id="bulkDetail" style="display:none;flex:1 1 100%;"><summary>Not tried</summary><pre id="bulkDetailText" style="white-space:pre-wrap;font-size:14px;margin:6px 0 0;"></pre></details>'
       +'</div>' : '')
    +'<div id="queueBanner" style="display:none;background:#e3f2fd;border:1px solid #1565c0;color:#0d47a1;padding:10px 16px;border-radius:6px;margin-bottom:14px;font-size:13px;font-weight:bold;"></div>'
    +'<div id="failedItems"></div>'
    +cards
    +'</body></html>';
}

function generateHTML(results) {
  var listings = results.filter(function(r){ return r && r.sku; });
  saveListings(listings);
  console.log('[BATCH] Saved', listings.length, 'listings');
}

// FIX 3: on startup, rebuild listings.json from item folders if missing/empty
(function(){
  var lp = path.join(DATA_DIR, 'listings.json');
  var needRebuild = true;
  try { if(fs.existsSync(lp)){ var cur = JSON.parse(fs.readFileSync(lp,'utf8')); if(Array.isArray(cur) && cur.length > 0) needRebuild = false; } } catch(e){}
  if(needRebuild){ rebuildListings(); }
})();

// On startup, re-queue any unprocessed items so the queue resumes after a restart
(function(){
  var itemsDir = path.join(DATA_DIR, 'items');
  try {
    fs.readdirSync(itemsDir).forEach(function(f){
      var mp = path.join(itemsDir, f, 'meta.json');
      if(fs.existsSync(mp)){
        try { var m = JSON.parse(fs.readFileSync(mp,'utf8')); if(!m.processed) enqueueListing(m.sku || parseInt(f,10)); } catch(e){}
      }
    });
  } catch(e){}
})();

server.listen(PORT, function(){console.log('XRT Server running on port '+PORT);});

module.exports = { weeklySellerOps: weeklySellerOps, applyAutoAcceptAll: applyAutoAcceptAll, syncOrdersQuiet: syncOrdersQuiet };
