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
