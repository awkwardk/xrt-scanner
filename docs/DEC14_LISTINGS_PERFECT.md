# Listings come out perfect (Dec 14 drafts 3238-3253)

New module `xrt-listing-polish.js` (pure functions, no eBay calls) plus changes in `xrt-price-engine.js`, `xrt-pricing.js`, `xrt-listings2.js`, `xrt-condition.js`, `server.js`.

| # | Change |
|---|---|
| 1 | Own-sale comps need brand AND model (`brandOk` in the price engine; UniFi = Ubiquiti, HP = Hewlett Packard; no known brand = no gate). An all-capital model code in the Model specific (UDR) is now an identity token. A sold price below 50% of the model estimate (estimate >= $20, sold bases only) sets `listing.price_hold`: a blocking amber line until Kendall types a price. |
| 2 | Notes weight/dims are scale readings. `polish.weightFromNotes`: used when the photo reading is flagged (>15 oz rule), no scale photo, or the intake saved `weight_source:'notes'`. No `weight_guess`, no weight block (listings2 and `xrt-condition.weightBlockReason`). Voice intake: spoken weight wins over the photo. Old page: the "No scale photo detected" banner and the "may be misread" line are hidden. A weight typed on the card/old page sets `weight_source:'manual'` and wins. |
| 3 | The learned "+N%" pricing rule is skipped for speakers with weak comps (`pricing.weakComps`). |
| 4 | Parts items/lots with no sold comps get `price_needs_kendall` ("Kendall to set price."), blocking, price not guessed. A typed price clears it. Ordinary working items keep the estimate path. |
| 5 | Accessory boxes (Power supply/adapter included, Cables/wires included, Other accessories) on both intake screens and the card's "What's offered" sheet (edit field `accessories`). Unanswered = nothing claimed. Unticked and confirmed, or notes saying "not included", write "<accessory>: not included" in What's Included (once). Pricing prefers comps whose title matches ("no power supply"). The first photo is read once after the draft check (`checkAccessoriesFirstPhoto`); a mismatch adds an amber line. |
| 6 | Writer cleanup after every writer path: no empty headings (Overview refilled with one factual sentence, other empty sections dropped and listed in `dropped_sections`), stray title slashes removed, salesy/multi-sentence overview cut. Prompt text updated; SKU 3183 stays the model. |

## Docs checked
- Item condition ID and name values: https://developer.ebay.com/api-docs/sell/static/metadata/condition-id-values.html (7000 = for parts or not working, incl. items missing essential components; 1000/1500/3000 unchanged).
- Inventory API createOrReplaceInventoryItem page loads only as a JavaScript shell here, so its field text could not be read.
- Render docs: not touched (no deploy/config change).

## Conflicts
None found. No eBay request field, call or payload changed: only the text we send and local review flags.

## Fixtures
Drafts 3238-3253 are not in the repo, so `test/dec14-fixtures.js` rebuilds the reported ones from the evidence given (prices and sales are stand-ins).
