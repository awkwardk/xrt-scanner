# Round 4: what was built, the test that proves it, and where

All in branch `claude/listings2-round4`. File and line numbers are as of this branch.

| # | Item | Test that proves it | Where |
| --- | --- | --- | --- |
| 1a-d | Item specifics editor: rows (required, recommended, rest), tags, allowed values, 65 characters, placeholders, add, remove, Check with eBay | `test/listings2-round4.test.js` "specifics rows...", "specifics edit: ..." (6 tests); `test/ui4/listings2-round4.spec.js` "specifics editor: free-form before the check..." | `xrt-listings2.js` `specificsRows` 504, `validateSpecificsEdit` 548, `case 'specifics'` in `applyEdit`; page `editSpecifics` `xrt-listings2-page.js` 428 |
| 1e | Check item specifics on a listed item: fetch and save the list, fill nothing | `test/listings2-round4-e2e.test.js` "Compare with eBay on an item listed from the OLD page (3189)..." (`chk.filled` is empty); UI "specifics editor shows Lot Size... Check with eBay also works on a listed item" | route `/specifics` `xrt-listings2.js` 1660, `checkSpecifics(..., { fill: false })` |
| 1f | Lot Size reaches eBay as the category's Lot Size aspect | `listings2-round4.test.js` "Lot Size: a lot of 2 or more sends...", "Lot Size: typed wins..." | `lotSizeSpecific` 489, `specificsForPayload` |
| 2a-c | Thumbnail row for every photo, viewer, make main, reorder (buttons and drag) | UI: "thumbnails: every photo...", "viewer: ...", "photo manager: ..." | page `thumbsHtml` 279, `openViewer` 344, `managePhotos` 387 |
| 2d | Delete a photo with a confirm, archived, refuses other SKUs and path tricks | `listings2-round4.test.js` "photo_delete removes...", "archivePhotoFile moves only that SKU's own file..."; whole-workflow test step 3 | `case 'photo_delete'` 1354, `archivePhotoFile` 1533 |
| 3a-b | Listed items: Reese 403; every edit shows as a difference; baseline from the sent copy or Compare with eBay | `listings2-round4.test.js` "every edit on a listed item...", "no baseline...", "the baseline is the newer of..."; e2e "Reese cannot touch a listed item anywhere..." | `liveChanges` 992, edit route check 1763, compare route 1681 |
| 3c-e | Update on eBay: confirmation lines, one revise for the changed fields, eBay's refusal shown, guards | e2e "THE WHOLE WORKFLOW..." steps 8-10; "Update on eBay guards..." | `reviseItemXml` 1045, route `/update` 1701; server `l2LiveUpdate` 12527, `l2FetchLiveItem` 12578 |
| 3f | Old page stops revising prices by itself; "Send price to eBay"; markdown confirm | e2e "old page: a price edit no longer changes eBay by itself...", "markdown approval: ..." | server `/api/listings/:sku/send-price` 7562, `oldCardPriceNote` 13437, `markdownConfirmLines` 2102, `/api/markdown/preview` 4761 |
| 4 | One-tap buttons on listed items confirm first | e2e "one-tap buttons on a LISTED item..."; UI "one-tap Use n..." | route action check in `handleRequest`; page `liveConfirm` 527 |
| 5 | Included list: no doubled period; edits reach the description by an accepted before/after | `listings2-round4.test.js` "normalizeListItem...", "SKU 3190...", "editing Included normalizes...", "the intake and writer join sites..." | `normalizeListItem` 298, `descriptionWithIncluded` 334; server `joinIncludes` 11804 |
| 6 | Live issues chip and count | `listings2-round4.test.js` "live issues: ..."; UI "one-tap Use n... Live issues chip" | `liveIssues` 798, `counts` 1558 |
| 7a-g | Old publish and relist poster are pure sends | e2e "OLD PUBLISH is a pure send...", "RELIST POSTER: ..."; `xrt-test-suite.js` "(round 4) ..." checks | server `createEbayListing` (title check 12877, category stop 13073), `buildAddItemXml`, `publishMissingRequired` 12810, poster guard 9309 |
| 8 | Rounds 1-3 rules unchanged | all earlier test files, unchanged | |
| 9a | The whole workflow, in one test | e2e "THE WHOLE WORKFLOW on a new item..." | `test/listings2-round4-e2e.test.js` |

Existing tests changed on purpose (their old expectations were the removed behavior): see the pull request description.

## Round 4b fixes (same PR)

1. **Shipping revise keeps all three profiles.** `reviseItemXml` for a shipping change sends `SellerShippingProfile`, `SellerReturnProfile` (`return_profile_id`) and `SellerPaymentProfile` (payment policy id from `readEbayPolicies`, fetched once if the file is missing; passed in `opts.paymentPolicyId` from `l2LiveUpdate`). If the return or payment id is missing it refuses with a plain "Not sent." message and sends nothing (`reviseRefusal`, checked before the daily call gate).
2. **Protected SKUs (3099-B1, 3100-B1)** are refused on the /listings2 edit route (including `photo_delete`) with the same check Update on eBay uses (`l2Protected` -> `packageRevisePolicy.isProtectedSku`, passed to the module as `ctx.isProtected`).
3. **After Update on eBay only the fields actually sent** move into the baseline (`applySentFields`). Everything else keeps what the app knew about eBay, so a later real difference still shows. A snapshot baseline is updated in place; a sent-copy baseline is merged.
4. **"This will change N live eBay listings"** is the first line of every confirm that can change more than one live listing. N is counted from the real list. See the bulk-path list below.

### Bulk paths (anything that can change more than one live eBay listing)

| Path | Confirm | N comes from |
|---|---|---|
| Markdown Approve (`/api/markdown/approve`) | browser confirm, header first; server needs `confirmed:true` | items in the draft |
| Settings Save (`/api/settings`) | preview (`/api/best-offer/preview`) then confirm; server refuses without `confirmed:true`, saves nothing | live active list read from eBay (read only), minus unsupported categories / no price |
| Auto-accept apply-to-all (`/api/best-offer/apply`) | server refuses without `confirmed:true` (409 carries the header) | same live list |
| Fix sealed listings, Approve all (`/api/condition-fix/apply`) | header added to the confirm box | ready list on the page |
| Revise listing text (`/api/text-revise/apply`) | header added; typed REVISE already required | selected items |
| Revise package (`/api/package-revise/apply`) | header added; typed REVISE already required | selected items |
| Put photos back on eBay (photo page and old listings page `/api/repair-photos`) | header added; old page now does a dry run first to count | listings with an item id and photos on disk |
| **Not changed:** the 6-hourly automatic auto-accept sync (`weeklySellerOps`) | none (automatic, no person to ask) | n/a, reported |
| Single-listing: `/api/admin/set-return-policy` (one SKU, dry run by default), Update on eBay, Send price | old -> new sheet | n/a |
| Creates new listings, not changes: List selected, relist poster | n/a | n/a |

## Round 4c (same PR)

- Old listings page `repairPhotos()`: duplicate `.then(r.json())` removed (it always showed "Could not repair photos"). Dry run first, then the "This will change N live eBay listings" confirm. Cancel or an empty dry run says "Nothing was sent." (test runs the page script with a fake fetch).
- Return/payment profile on a shipping Update: Compare with eBay now reads `return_profile_id` and `payment_profile_id`. If what the revise would send differs from eBay's, the confirm sheet has its own "Return policy A -> B" / "Payment policy A -> B" line. If the return profile on eBay is not known, a shipping Update is refused ("Compare with eBay again").
- Server-side confirms (409 with the count unless `confirmed:true`): Fix sealed "Approve all", `/api/repair-photos` (apply), `/api/photo-repair` (apply). Dry runs need no confirm.
- Settings Save only reads eBay and asks for the count when the auto-accept percent, an item override, or the automatic sync switch (turning it on) changed. Other settings save with no eBay call.
- **Automatic auto-accept sync** (Settings, admin, default OFF). Off: the 6-hourly and startup `weeklySellerOps` and the 15-minute deferred-offer retry make no eBay calls and log "skipped, switch off". Note `weeklySellerOps` also refreshed markdown drafts and the promoted report, so those pause while it is off. Turning it on needs the N confirm. Manual price changes and Update on eBay still send auto-accept as before.
- Bug hunt fixes: 3099-B1/3100-B1 are now skipped by the auto-accept sync/plan, markdown plan/confirm/approve and `schedulePriceRevise`, and refused by the old publish (`createEbayListing`); unhandled rejections on the Settings, Markdown and /listings2 Update/Compare scripts; Cancel messages on the markdown and photo pages.

## Round 4d (same PR)

- `GET /api/ops/repair-photos?apply=1` is 409 with the count unless `confirmed=1`. Dry runs stay open.
- The "Automatic auto-accept sync" switch now only stops the revise step of `weeklySellerOps` (logs "auto-accept revise skipped, switch off"). The active-listings refresh, the weekly markdown drafts and the promoted report always run. The 15-minute deferred-offer retry always runs (it only finishes changes already confirmed). Prices that change while the switch is off are not re-sent when it is turned on, because the refresh consumes them.
- `applyAutoAcceptAll`, `schedulePriceRevise` and the old publish re-read settings before writing and change only the unsupported-categories key, so they cannot undo a Settings Save.
- Settings messages: switch only on -> "Saved. Automatic sync starts at the next scheduled run."; confirm header "This can change N live eBay listings on each automatic run".
- Payment policy: the confirm and the sender use the same id (`payload.payment_profile_id`, from `readEbayPolicies`). The id that actually went out at publish is saved with the sent copy. A shipping Update is refused with "Compare with eBay again" when the baseline lacks the return or the payment profile.
- Protected SKUs: the copied `protectedItemSku` is gone; bulk paths use `packageRevise.isProtectedSku` / `l2Protected`; photo repair's own exact-match copy now uses the same check.
- Send price now records only price and auto-accept in the baseline (it used to record the whole payload).
