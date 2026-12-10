'use strict';
// ONE packed-weight and shipping-band rule (docs/LISTING_PAGE_SPEC.md section 4.6).
// Used by /listings2, the old publish, and the Revise package page, so the three cannot disagree.
// Pure: no disk, no network. Ounces in, ounces out.
//
//   scale weight                      adds     packed weight
//   10 oz or less (poly mailer)       4 oz     scale + 4 oz
//   over 10 oz up to 6 lb             1 lb     rounded up to a whole pound
//   over 6 lb up to 20 lb             2 lb     rounded up to a whole pound
//   over 20 lb                        3 lb     rounded up to a whole pound
//
// The shipping band is judged on the PACKED weight (Kendall's decision):
//   6 lb or less -> GA, over 6 lb through 20 lb -> FedEx, over 20 lb -> Heavy Calculated.
const POLICY = {
  GA: { id: '272423749015', name: 'GA 6lbs or less' },
  FEDEX: { id: '272434338015', name: 'FedEx 6lbs or more' },
  HEAVY: { id: '272360974015', name: 'Heavy Calculated' }
};
const POLY_MAX_OZ = 10;     // poly mailer cutoff (scale weight)
const GA_MAX_OZ = 96;       // 6 lb (packed)
const FEDEX_MAX_OZ = 320;   // 20 lb

function num(v) { const n = parseFloat(v); return isFinite(n) ? n : 0; }
function lbOz(totalOz) {
  const t = Math.round(num(totalOz) * 10) / 10;
  const lb = Math.floor(t / 16 + 1e-9);
  return { lbs: lb, oz: Math.round((t - lb * 16) * 10) / 10 };
}
function weightText(totalOz) { const w = lbOz(totalOz); return w.lbs + ' lb ' + w.oz + ' oz'; }

function packedWeight(scaleOz) {
  scaleOz = num(scaleOz);
  let padOz, rule, packedOz, poly = false;
  if (scaleOz <= POLY_MAX_OZ) { padOz = 4; rule = '10 oz or less (poly mailer): +4 oz'; packedOz = scaleOz + 4; poly = true; }
  else {
    if (scaleOz <= 96) { padOz = 16; rule = 'over 10 oz to 6 lb: +1 lb'; }
    else if (scaleOz <= 320) { padOz = 32; rule = 'over 6 lb to 20 lb: +2 lb'; }
    else { padOz = 48; rule = 'over 20 lb: +3 lb'; }
    packedOz = Math.ceil((scaleOz + padOz) / 16 - 1e-9) * 16;
  }
  return { scaleOz: scaleOz, paddingOz: padOz, packedOz: packedOz, rule: rule, polymailer: poly };
}
function bandForPackedOz(packedOz) {
  packedOz = num(packedOz);
  const p = packedOz > FEDEX_MAX_OZ ? POLICY.HEAVY : (packedOz > GA_MAX_OZ ? POLICY.FEDEX : POLICY.GA);
  const why = packedOz > FEDEX_MAX_OZ ? 'over 20 lb' : (packedOz > GA_MAX_OZ ? 'over 6 lb through 20 lb' : '6 lb or less');
  return { id: p.id, name: p.name, band: why, reason: 'Packed ' + weightText(packedOz) + ' is ' + why + ', so ' + p.name };
}
module.exports = { POLICY, POLY_MAX_OZ, GA_MAX_OZ, FEDEX_MAX_OZ, packedWeight, bandForPackedOz, lbOz, weightText };
