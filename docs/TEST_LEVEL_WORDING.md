# Test level + condition wording

Reese picks (or says) one of four test levels on every item. The condition button and these rules decide the wording. The code is `xrt-test-level.js`; every record path ends in `xrt-condition.js` `applyRecord`, which calls it.

Levels: Not tested, Power only, Main function works, No power. The old Pass/Fail power test maps Pass -> Power only, Fail -> No power, blank or N/A -> Not tested. `meta.test_level` holds the level. Records with no stored level keep their old text, so live-listing revise tools never rewrite live wording.

## Fixed sentences (condition box)

| Condition | Not tested | Power only | Main function works | No power |
|---|---|---|---|---|
| Used (3000) | mismatch | Powers on. Other functions not tested. Pre-owned with normal wear shown in photos. | Tested: powers on and [main function]. Normal wear shown in photos. | mismatch |
| As-is (7000) | Untested. Sold as-is. | Power tested only. Sold as-is. | mismatch | Does not power on. Sold as-is for parts or repair. |
| Open box (1500) | Unused, not tested. | Powers on. Other functions not tested. | Tested: powers on and [main function]. | mismatch |
| New (1000) | nothing said about testing | Powers on. Other functions not tested. | Tested: powers on and [main function]. | mismatch |

Main function: from the notes if they name one, else the category hint (VCR plays tapes, printer prints a page, laptop boots to the operating system, anything else does its main job).

Nothing upgrades: "works", "fully functional", "tested and working" appear only for Main function works. Doubt words ("may not work", "unknown", "possibly") are always removed.

## Mismatches (Reese had a reason)

As-is + Main function works, Used + Not tested, Used + No power, New or Open box + No power. The writer repeats the flaw from the notes, cleanly ("Tested: powers on and plays tapes. Fast-forward button does not work. Sold as-is, no returns."). Cosmetic wear words are not a reason. With no flaw in the notes the app asks "Why As-is?" (or Used / New / Open box) before the draft is made; the server answers 409 `needs_reason`. The answer is stored as `meta.mismatch_reason` and added to the notes. Used + Not tested and Used + No power also offer Switch to As-is.

## eBay docs

Inventory API ConditionEnum: NEW 1000, NEW_OTHER 1500, USED_EXCELLENT 3000, FOR_PARTS_OR_NOT_WORKING 7000 (LIKE_NEW is 2750). `conditionDescription` is ignored by eBay for NEW, LIKE_NEW, NEW_OTHER and NEW_WITH_DEFECTS, max 1000 characters. So for Open box (1500) the sentence is also put in the description's Condition section.
