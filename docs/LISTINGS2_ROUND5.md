# /listings2 cleanup (round 5)

Branch `claude/listings2-cleanup`, stacked on `claude/listings2-round4` (PR #63).

| # | Change |
|---|---|
| 1 | Tools menu: height is what is left below it (`sizeTools`), `overflow-y:auto`; Kendall's switches (Live sending, Reese can list, Hide all listed, Clear page) come first. |
| 2 | `Select all Ready (N)` / `Clear selection` under the filters. Ticks only unlisted `ready` cards; Listed, needs-attention and protected SKUs have no list checkbox (review carries `protected`). |
| 3 | `POST /api/listings2/hide` (admin): `preview:true` answers the count, no `confirmed:true` is a 409, only LISTED cards are hidden (an unlisted card is never touched), protected SKUs are skipped. Tools > `Hide all listed (N)` and a checkbox on Listed cards with `Take selected off this page (N)`. Clear page stays. |
| 4 | Live sending: default ON, no timer (`LIVE_SEND_MAX_MS` is gone). A saved off stays off. |
| 5 | List on eBay: button becomes `Listing on eBay...` and disabled, a second tap is ignored (`state.busy`). List selected: `Listing X of N...`, bar locked. |
| 6 | Lot detection: model numbers (HP 87X, 58A, 3000X) are never lot counts. Only `lot/pack/bundle/set of N`, `qty N`, `N-pack`, `(N) pack`, and `N x word` (N up to 24, an upper-case X glued to the number is a model suffix). |
| 7 | New drafts: category and eBay's specifics check run when the draft is written (`autoCheckDraft`); the listing audit waits for it. Category pick (`xrt-category-pick.js`) does not take eBay's top hit blindly. Card and Preview show category name + ID; `Change` checks the number is a final category (GetCategoryFeatures) and re-reads specifics. `Check with eBay` is now only a refresh (and finds a category if there is none). |
| 8 | Country/Region of Manufacture is dropped unless read from a label, typed by a person (specifics editor, old-page edit) or said as "made in X" in the notes. |
| 9 | `/listings2` box pick lays the item flat (any side may be the height), picks the smallest finished package, keeps the saved box when it is no bigger. The intake's own `selectBestBox` keeps its "height last" rule and its tests. |
| 10 | Titles: `trimTitleToWords` (word boundary, <= 80). 7000 always ends with `For Parts`, 1500 always says `New Open Box` and never `sealed`. Editing the condition in /listings2 re-words the title. |
| 11 | Descriptions: closing line always last; salesy filler sentences dropped; no `used condition` on 7000; no `sealed` on 1500. Voice route logs OpenRouter's real error; HTTP 402 says "needs credits". |

## Research: can a live listing's category be changed with ReviseFixedPriceItem?
From eBay's ReviseFixedPriceItem reference: the primary category can be changed only if the fixed-price listing has no sales (and the listing does not end within 12 hours; a GTC listing never does). eBay returns `CategoryID` in the response when the primary category changed. The new category must be a valid leaf, and its required item specifics have to be sent with the revise. Nothing here changes a live listing's category: the category control refuses a listed item.

## Taxonomy API checked against eBay's own spec
`https://developer.ebay.com/develop/api/spec/taxonomy_api.json` (Taxonomy API v1.1.1): `get_category_suggestions?q=` returns `categorySuggestions[].category.{categoryId,categoryName}` and `categoryTreeNodeAncestors[].categoryName`; `get_category_subtree?category_id=` returns `categorySubtreeNode.category.categoryName` and `leafCategoryTreeNode`; `get_item_aspects_for_category?category_id=` returns `aspects[].localizedAspectName`, `aspectConstraint.{aspectRequired,aspectUsage(RECOMMENDED|OPTIONAL),aspectMode(FREE_TEXT|SELECTION_ONLY)}`, `aspectValues[].localizedValue`. All match what the code reads. No conflicts.
