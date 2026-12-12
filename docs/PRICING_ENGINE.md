# Shared pricing engine (round 6)

One module, `xrt-price-engine.js`, prices both the floor scanner (`/api/analyze`) and the /listings2 draft builder (`applySoldComps`). Both show the same source labels and numbers.

## Tiers (in order)
1. **XRT sold history** ("XRT sold history"): XRT's own sales from the Fulfillment API `getOrders`, kept in `sold-history.json`. Keyed by normalized model words, condition ID and lot size. Records the real transaction price (`discountedLineItemCost` or `lineItemCost`, divided by quantity), so accepted Best Offers are true prices. Close matches first. The UI shows match count and date range.
2. **Product Research link + optional external sold-comps test**: every scanner result, scan-history row and /listings2 card has a pre-filled Seller Hub Product Research link. An external adapter is OFF unless `SOLD_COMPS_API_URL` and `SOLD_COMPS_API_KEY` are both set. Its output is only ever stored in `external_sold_test` {median, low, high, count, at, error}. It never goes into an AI prompt and never sets a price, unless `SOLD_COMPS_API_USE_FOR_PRICE=1` is also set, and then only when XRT has no sales of its own. It shares no keys with eBay.
3. **Active asks** ("Active asks (low confidence)"): Browse `item_summary/search` with exact `conditionIds`, `category_ids`, `buyingOptions`, accessory-noise exclusion and an outlier-trimmed median. Labelled as asks, used as a fallback or ceiling.
If a lookup errors, times out or finds nothing, the result is `CHECK` ("Lookup error" / "No sales or asks found"). It is never KEEP.

## Backfill and sync
- `POST /api/pricing/sold-history/backfill` (admin only; Settings > "Read the last 2 years of XRT sales"). Fixed `creationdate:[from..to]` window, `limit=200`, offset pages, saved after every page, resumes a running job, dedupes on `orderId|lineItemId`. Cancelled, unpaid and fully refunded orders are skipped. Protected SKUs (`l2Protected`) are skipped.
- `GET /api/pricing/sold-history` shows status. Ongoing sync runs from `syncOrdersQuiet` once the backfill is done.
- Scan history: `scan-history.json` (capped at 5000), `GET /api/scan-history?limit=`.

## Removed
The direct scrape of `ebay.com/sch/i.html?LH_Sold=1` and the Marketplace Insights token request are gone. Sold-comp titles are no longer put in any outside-AI prompt, the listing audit prompt included.

## Docs checked
- eBay Sell Fulfillment API `getOrder`s: https://developer.ebay.com/api-docs/sell/fulfillment/resources/order/methods/getOrders (limit max 200, orders up to two years old, `creationdate` filter, `lineItemCost`, `discountedLineItemCost`).
- eBay Buy Browse API `search`: https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search
- Browse filter reference: https://developer.ebay.com/api-docs/buy/static/ref-buy-browse-filters.html
- Buy API requirements: https://developer.ebay.com/api-docs/buy/static/buy-requirements.html
- API License Agreement (restricted-API data may not go to non-eBay AI): https://developer.ebay.com/join/api_license_agreement

## Conflicts / caveats
- Browse is marked Limited Release in eBay's docs. Active asks depend on the app's Buy access. If it is refused, the scanner shows "Lookup error", not KEEP.
- Marketplace Insights is restricted and not used.
- The Product Research URL is a Seller Hub page. It is not an API-documented URL, so it could change.
- No official API exports Product Research data.

## Bug-hunt notes (round 6)
- Own-sale matching is by whole words on the model token (T480 does not match T480s), accessory titles are ignored, and sales of unknown condition are only used for used-condition items.
- Active asks at or above the sell price give CHECK, never KEEP (asks are a ceiling).
- A failed ongoing sync no longer leaves the saved backfill status at "running".
- The external sold-comps URL must be https and times out after 8 seconds.
- Refunds and cancels: a partly refunded line is stored at the price kept (an un-itemised partial refund is not used). An order cancelled or refunded after it was cached is removed when a later sync sees it; the ongoing sync re-reads the last 14 days.
- - Protected SKUs and sold history: a sale is skipped if the order's SKU is protected, or if its item number / SKU belongs to a local record whose SKU or custom SKU is protected (`l2Protected`). Both `GET /api/pricing/sold-history` and the backfill POST are admin only; `/api/scan-history` is readable by staff because the scanner needs it.
- Docs re-checked for refunds: Fulfillment `LineItem.refunds[]` / `LineItemRefund.amount` (seller's net amount, eBay-collected tax not included) in the developer.ebay.com fulfillment OpenAPI spec. A sale is also skipped if its title names 3099-B1 or 3100-B1.
- Scanner fixes: CHECK result screen is tinted; a drawing error on a good result no longer shows a "not saved" result; the history screen loads up to 1000 scans and says how many are shown.
- Known limit: a sale of an item with no local record, an order SKU that is not protected and a title that does not name the SKU cannot be recognised as protected; the engine only has the order's SKU and the local records to go on. Run against real eBay data this has not been seen.

## Buyer fields and the export route
- Each sale row also keeps `buyer_username` and `buyer_name` (ship-to full name, else the buyer registration full name; blank if eBay leaves it out). Docs checked: Fulfillment `getOrders` OpenAPI (`Order.buyer.username`; `Order.fulfillmentStartInstructions[0].shippingStep.shipTo.fullName`; `Order.buyer.buyerRegistrationAddress.fullName`). No street address, phone or email is read or saved.
- eBay caveats from the spec: `fullName` is not returned for orders more than 90 days old, so a 2-year backfill only fills names for roughly the last 90 days; since 2025-09-26 some developers get an immutable user ID in `username` for US buyers instead of the visible name; `shipTo` is absent for fulfilled-by-eBay orders and is the shipping partner's warehouse for eBay International Shipping.
- Re-running the backfill fills in a missing username or name on a stored row (`bf.enriched` counts them). It never adds a second row and never overwrites a value already there.
- `GET /api/ops/sold-history` returns the saved file (`sales`, `backfill`, `synced_at`, `count`) behind the same backup token as `/api/ops/orders`. 401 without or with a wrong token (a PIN login alone is not enough); other methods get 405. Buyer fields are not in scan answers, scan history, the sold-history status, the /listings2 review, or any AI prompt.
- The file lives in the data folder, so the existing backup route's token-gated copy now includes these fields too.

## Own-sold matching, round 8
No eBay field or call changed (the sold cache already has title, unit price, quantity, lot size and condition id), so no eBay docs were needed.
- **Adapters are not accessories.** If the item priced is itself an AC adapter / charger / power supply (the supply word is in the head of the title, before "with", "w/", "and", "includes"), "w/ Power Cords" and being an adapter no longer reject a sale. Fans, covers, mounts and the like, a cord or cable sold alone ("Power Cord for ...", "Cord Only"), and replacement / compatible / aftermarket / generic clones are still rejected. Docks, laptops and thin clients keep the strict rules.
- **Lots scale per unit.** Same lot size first. If there is none: single sales (the existing per-unit rule), else sales of other lot sizes at price / their lot size, times the lot priced, minus 10%, never above the best per-unit price times the lot. Price basis `unit_x_lot_scaled`; the note reads e.g. "Scaled per unit: 7 sales of Lot of 25 ($4.00-$4.80 each) x 12". A single is never priced from a bulk lot.
- **Blank-condition sales** whose title says NOS (upper case), New Old Stock, Factory Sealed, Sealed, Brand New or New Open Box count as New, with "Condition from title (NOS)" in the note. "Not sealed", "unsealed", "used", "sealed lead acid", "sealed unit" and the like do not. Other blank-condition sales stay used-only.
- **Adapter spec fallback.** With fewer than 3 exact-model sales, the same brand + watts + volts + amps (all three; 4.62A = 4.6A, 19.5V is not 19V) also match, labelled "matched by spec". Wattage / Voltage / Amperage item specifics are used when present (a range such as "100-240V" is ignored).

### PR #70 follow-ups
- **Blank-condition own sales are New-compatible.** eBay leaves the condition blank on New items, so a blank own sale counts for New (1000) and New Open Box (1500) as well as used items, unless its title says used, pre-owned, refurbished, for parts, parts only, as-is, not working, untested, tested, damaged, broken, defective, repair, salvage, pulled, scratched, worn or grade A-D. Explicit Used (3000) and For Parts (7000) sales never mix in. The note says "N sales with no condition recorded counted as New". New with defects (1750) takes no blank sales (the grounded price treats it as used).
- **Adapter spec fallback** counts the exact-model sales the item can use (its condition) before deciding there are fewer than 3. Wattage comes from Wattage / Max. Output Power / Power; missing numbers come from the OUTPUT line of the description, never the input line.
- **Adapter listings.** A cord or cable sold on its own ("AC Adapter Power Cable", "...DC Power Jack Cable", "Charger Cable") is an accessory; "w/ Genuine Dell Power Cord", "with / + / & / and Power Cord", "Cords Included" and "No Power Cord" are the adapter. A laptop, dock or monitor whose title ends "AC Adapter included" is not an adapter.
- **/listings2 card label** says "single-unit sales, scaled per unit" when the scaling came from single sales and "sales of other lot sizes, scaled per unit" when it came from other lot sizes.

### PR #70 cleanup: unrecorded and mixed lots, bundled adapters
- **Lots the cache never recorded.** Older cached sales stored multi-unit titles as lot 1. A sale's lot size is now the larger of the saved one and the one its title says (`compLot`, `saleLot`), so no backfill is needed. The title count reads "Lot of N", "Lot N", "set of N", "N pack" / "N-pack" and a quantity multiplier ("10x Dell ...", "3x ...", "x10 ...", "... x10"). A "Lot ..." phrase wins over a pack or multiplier mention. Spec counts and dimensions are not lots: "2x USB-C", "4x DDR4", "10x optical zoom", "3x2", "PCIe x16", "Box 12 x 10 x 14", and a trailing "x2" on a CPU / GPU / RAM title.
- **Mixed-model lots.** A title that splits the count across different models ("Lot 4 Dell Docking Stations 1 Thunderbolt WD19TBS & 3 WD19S") is not N of one model: it never prices a single unit or scales per unit. A dock's own adapter count ("4 DA180PM111 Adapters") does not make a lot mixed.
- **Bundled adapters.** "<item words> AC Adapter / Charger Included" means the adapter comes with the item ("Dell Latitude 5520 i5 8GB 256GB AC Adapter Included", "Lenovo T480 Charger Included"), so the item is not an adapter. A brand, a wattage, adapter words (slim, smart, USB-C, barrel) and adapter part numbers (LA90PM130, DA180PM111, PA-10) are not item words, so "Dell LA90PM130 90W AC Adapter Included" and "Dell 90W AC Adapter Power Cord Included" stay adapters.
