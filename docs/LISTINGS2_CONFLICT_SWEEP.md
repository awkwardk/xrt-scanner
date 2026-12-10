# Conflict sweep (round 3)

Searched: server.js (old page, publish, intake, the AI writer prompts, the relist poster, the 60 s poster tick, the 15 min / 6 h / 24 h / hourly jobs), xrt-seller-ops.js, xrt-package-revise*.js, xrt-pricing.js, xrt-condition*.js, xrt-text-revise*.js, the phone intake page script. Rules checked: weight and padding, the Heavy line, box sizes, auto-accept at 80% with no decline, the title as saved, the closing line, condition words, shipping policy ids.

## Fixed (the same rule written twice, now pointed at xrt-weight-rule.js)

| Where | What it was | Now |
| --- | --- | --- |
| server.js `shippingPolicyIdForOz` (also the relist poster's policy choice at the old line 9193) | Heavy over 15 lb (240 oz) | shared band rule: Heavy over 20 lb packed |
| server.js `calculateShippingTier` (intake padding) | its own padding table, Heavy over 15 lb, band judged on the scale weight | shared packed weight (+4 oz poly, +1 / +2 / +3 lb, whole pounds), band judged on the packed weight |
| server.js `calcShipping` (older estimator) | its own padding, Heavy over 15 lb | shared packed weight and band |
| server.js `selectBestBox` / `addedOzFor` / `POLY_MAILER_SPEC` | a third padding rule (+3 oz poly under 12 oz, +8 / +32 / +48 oz) | shared rule (poly is 10 oz or less, +4 oz; the rest from the shared packed weight) |
| server.js `effectivePackage` / `effectiveShipping` (old card, old publish, audit) | band from the scale weight, "over 15 lb" | packed weight, shared band; applies everywhere, not only on the old publish |
| server.js `tierBoxForOz`, `boxFitWarning`, `BOX_LIGHT_MAX_OZ`, and the phone intake script's own copy in `PROCESSOR_HTML` | Heavy box and "over 15 lb" warning | judged on the packed weight, "over 20 lb" |
| server.js `shippingPolicyName`, `calcShipping` | policy ids written as literals | `weightRule.POLICY` |
| xrt-seller-ops.js `light_on_heavy` flag, `auditDefaultBox`, policy name and kind ids | 15 lb or less on Heavy; literals | 20 lb or less on Heavy; shared constants |
| xrt-package-revise.js, xrt-package-revise-page.js | 240 oz Heavy line, literals, "through 15 lb" wording | shared rule and constants, "through 20 lb" |

## Round 4: fixed

Items #1 to #7 and #12 below were fixed in round 4 (the old publish is now a pure send; the old page no longer revises a live price by itself). Where, in server.js:

| # | Fixed where |
| --- | --- |
| 1 | `createEbayListing` no longer calls `sanitizeListingData` or `conditionPolicy.applyRecord`; `buildAddItemXml` has no condition-wording rules. `sanitizeListingData` is now called only by intake (`assembleVoiceRecordFromAI`). |
| 2 | The condition-text rules inside `buildAddItemXml` are removed (no "untested" strip, no as-is lead, no working line). |
| 3 | The title cut in `buildAddItemXml` and the auto-truncate block are removed. A title over 80 characters stops the publish: "The title is N characters. eBay allows 80. Shorten it." |
| 4 | The title-error retry that cut the title is removed. |
| 5 | `condFallbacks` and both condition retries are removed. eBay's rejection text goes back to the card. |
| 6 | The not-a-leaf fall back to 183446 and `recheckCategory` are removed. `fallbackCategory` keeps a category you confirmed as 183446 and otherwise stops with a plain message. |
| 7 | `autoFillRequiredSpecifics` is no longer called at publish or by the relist poster; both use `publishMissingRequired` (facts on the record only) and stop with "Missing required specifics: ...". Placeholders are dropped from every request by `dropPlaceholderSpecifics`. The poster skips such an item, saves the reason on the poster page and moves on. Still calling `autoFillRequiredSpecifics`: the intake draft assembly for category 177 only. |
| 12 | `schedulePriceRevise` is no longer called by the old card's price edit or by markdown approval on its own. The old card has the explicit "Send price to eBay" button; markdown approval runs it only after the confirmation. |

## Listed only (would change behavior beyond the same rule twice)

| # | File and line | What it does now | What the spec says |
| --- | --- | --- | --- |
| 1 | server.js 12748 (`sanitizeListingData(record)` in `createEbayListing`) | The old publish rewrites the saved title, condition text and description (strips stickers, adds the closing line, trims policy words) right before sending | 4.8: publish is a pure send; text is made at draft or Regenerate and shown on the card |
| 2 | server.js 12752 (`conditionPolicy.applyRecord`) and 11780-11800 (condition text rules inside `buildAddItemXml`) | The old publish re-applies condition wording rules to the text it sends | 4.5, 4.10: removed from publish |
| 3 | server.js 11756 and 12761 | Title cut to 80 characters at publish | 4.10: removed; the card shows the problem and you decide |
| 4 | server.js 12949 | On an eBay title error the old publish cuts the title to 80 and retries | 4.8: show eBay's reason, no silent retry |
| 5 | server.js 12835 | Condition falls back to Used (3000), then New (1000) when eBay rejects it | 4.8 and 4.10: removed |
| 6 | server.js 12935 | Category falls back to 183446 when eBay says the category is not a leaf | 4.8: no silent fallback |
| 7 | server.js 12797, 12996, 13059, 9258 (the poster) | Missing required specifics are auto-filled with guesses or the literal "Not Specified" at publish and in the poster | 4.7: never invent a value, never send a placeholder |
| 8 | server.js 13396 and 13520 | The old card shows "LOT OF n:" before the title when quantity is above 1 | 4.2 display rule: the title exactly as saved |
| 9 | server.js 1244-1245, 5757-5778, 11172-11173, xrt-pricing.js 489-490 | New drafts still save accept_price (80%) and decline_price (60%) once | 4.4: not displayed, not saved, not sent |
| 10 | server.js 13355-13356 and 13449-13450 | The old card still shows the saved accept and decline numbers, and falls back to 80% / 60% of price | 4.4: one computed auto-accept, no decline shown |
| 11 | server.js 10033 (the writer's JSON shape) | The AI writer is asked for accept_price and decline_price | 4.4: only a computed auto-accept exists |
| 12 | server.js 7711 and `schedulePriceRevise` (2100) | A price edit on a live listing on the old page updates eBay by itself | 4.4 rule 6: only the "Send new price and offers" button sends |
| 13 | server.js 403-426 (`calcShipping`) | The older estimator still pads the box +2 in on every band and +3 in on Heavy, and only treats a poly mailer as poly when the item is 13 x 10 x 1.5 in or smaller | 4.6: +4 in over 6 lb (+2 in under), height last; poly is a weight rule (10 oz or less) |
| 14 | server.js `postRefreshItem` (the poster) and its page | The poster still uses the old listing's saved weight and box as they are and shows accept/decline numbers on its own cards | 4.11: the poster is not changed in this build; only its policy choice follows the shared rule now |
| 15 | server.js 11713 and xrt-seller-ops.js 2456 (`estimateShipCost`) | A flat $8 + $0.80 per lb shipping cost estimate for listings without business policies | Not a spec rule (cost estimate only). Listed so it is not mistaken for one |
| 16 | server.js `applyLotPrice` (1240) and `groundPrice` (xrt-pricing.js) | Sold comps, when found, set a new draft's price; lots use 5% under lot sales or 10% off unit x count | 4.3 rule 4: sold data is only a check. Not changed (new-draft pricing is for a later round) |

Not found in conflict: auto-accept pushed to eBay by the 6 h job and the Settings page is `price x percent` (current price, 80% default) with no decline, the closing sentence is in both writer prompts and `finishBuyerCopy`, box padding in `selectBestBox` is +2 in under 6 lb and +4 in otherwise with height last, and the shipping policy ids match everywhere.
