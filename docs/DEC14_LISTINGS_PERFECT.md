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

## Round 2 (fixes found against the real saved drafts)
- Price hold reads the writer's estimate (`listing.writer_price`, saved once, also `model_estimate`), not the comp price that replaced it. Real 3240: estimate 199.99 vs sales of $35/$38 -> held.
- "Kendall to set price" now covers any item with no sold comps (real 3253). **Changed on purpose:** `test/listings2-round5b-e2e.test.js` (Submit Item trace) now has Kendall type a price before Preview/List, because that draft has no comps.
- Accessory notes: lists ("power adapters and cables are not included"), "unit only", and false hits ("no power cord damage", "no cable wear", "no missing cables") are handled; a listed accessory never gets a "not included" line; a ticked box is never overridden by notes (an amber `accessory_conflict` line instead).
- Intake: only **Confirm** makes unticked boxes mean "not included". One ticked box or only "Other" confirms nothing.
- The first photo is read even when the boxes were skipped; no power supply/cables shown and the listing silent -> amber line.
- Overviews with "designed for / built for / provides ..." become one factual sentence. "Repair For Parts" -> "For Parts Or Repair" (kept to 80 characters).
- Existing drafts: **Tools > Tidy drafts** (Kendall only). Preview count, Cancel, Yes. Local text and price flags only, no lookup, no price change. Skips listed items, 3099-B1/3100-B1, cards sent for approval or approved, titles/descriptions a person edited, and any draft with a price Kendall typed.
- Fixtures: the real saved JSON for 3238-3253 is not in the repo. `test/dec14-fixtures.js` `REAL` rebuilds 3240, 3242, 3243, 3248, 3250-3253 from the quoted real text only. Commit the real JSON to replace them.

## Round 3
- Overview is built from the title (lot count and condition words removed, brand added only if missing, repeated words dropped, lot type pluralised). Without a title it uses brand + model + type with the type left out when the model already names it.
- The card sheet sends the accessory boxes only when they were touched, or from the new "Save these boxes" button. Saving other fields never confirms them.
- Tidy drafts takes the per-SKU lock for each draft; a busy SKU is skipped (reported as busy) and a record is re-read under the lock.
- Fixtures: 3242/3243 ScanSnap iX500, 3248 Lot of 3 Dell D6000, 3249-3252 Lenovo docks. Titles, condition text and What's Included not quoted in the review are reconstructed.

## Round 4
- Overview name: condition words (As-Is, Untested, For Repair) and trailing category words (Lab Equipment, or the record's category name) are dropped. A title with colour/size shorthand (TL1900 Sub Black 10) uses brand + model + type from the specifics. A lot pluralises the last item noun (station, dock, scanner...) even when codes follow it ("Docks Gen 2 LDC-G2 40AS"); already plural stays. Title codes stay where the title has them, after the model name.
- Tidy drafts runs each read-tidy-write inside the per-SKU write queue the edit routes use (`ctx.withLock`), and still skips a SKU whose eBay send is in flight (`ctx.lock`). One draft at a time.
- "Take off this page" partial-result wording is back to the original line (identical to main, tested).
- "Save these boxes" saves the boxes together with every other field changed in the sheet. Plain Save still sends the boxes only when touched.
- Brand gate: a two-word maker also matches its first word ("Hiranuma Sangyo" / "Hiranuma").
- Fixtures: titles quoted in the reviews are copied exactly (3238, 3246, 3248, 3249, 3250-3253); lots 3248-3252 are condition 7000. Condition text, What's Included and prices are still reconstructed: the real saved JSON is not in the repo.
