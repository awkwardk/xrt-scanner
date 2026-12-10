# Listing fixtures: real drafts 3181 to 3193

Test material for the listings page rebuild described in docs/LISTING_PAGE_SPEC.md (see Section 6b, "The fixtures", and the TESTS part of Section 11).

## What these files are

- One file per draft, 3181.json to 3193.json. Each is the full response of the small read-only per-item endpoint, GET /api/listings/dual/<sku>, pulled on Dec 9, 2026, about 11 PM Pacific.
- Top-level keys: success, sku, listing, gemini, sonnet, listed_pipeline, dual_pipeline.
- The "listing" part holds the title, price (suggested_price), the old saved accept_price and decline_price, condition text (condition_box), description_html, item_specifics, listed_weight and listed_weight_unit, box fields, shipping policy, the lot fields (is_lot, lot_quantity, quantity), price notes and comps, and edit and price history.
- Listing data only. Checked before committing: no tokens, PINs, passwords, or buyer personal data. No photos are included or needed.
- custom_sku is the shelf location code (for example 3181-F4), not a secret.

## What these files do not contain

The per-item endpoint leaves out the record-level Actual Package override (manual_package), the raw scale weight, and Reese's raw notes. Where a test needs one of those, build that input from what the spec describes:
- Weight and padding: spec Section 4.6.
- The lot field and the count mismatch: spec Section 4.12.
- 3192 (note says 5, real count 3): spec Section 6b.

## Notes on individual drafts

- 3183: the model listing. Price lowered by Kendall from $133 to $99.99; the saved accept is $106.40 (stale, 80% of $133).
- 3185, 3186, 3187, 3190: price basis "no_solds_new_ceiling" (the #55 cap from cheap accessory listings).
- 3189: title "Lot of 8 Stevens Wireless Radio Hand Mics Model 6WL For Parts Or Repair", but is_lot is false and lot_quantity is 1.
- 3191 and 3192: the condition text is Reese's raw note, pasted twice.
- 3192: title "Lot of 3" but lot_quantity 5.
- 3193: quantity 3 separate docks, not a lot.
