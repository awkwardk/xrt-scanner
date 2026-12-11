# Turning on live sending from /listings2

Live sending is ON by default (changed in round 5: it no longer defaults to off and has no two-hour timer; it stays on until Kendall turns it off in Tools, and a saved off stays off). The List button on /listings2 builds the package and shows it (Preview works), but nothing goes to eBay until Kendall turns the switch on. Only the admin PIN can turn it on.

## What changed in round 4 (read this first)

- **Item specifics editor.** On a card: Details, then **Edit item specifics**. Required names first, then recommended, then the rest. **Check with eBay** inside the sheet fetches the category's required and recommended names and eBay's allowed values (pick lists). Placeholders ("Not Specified", "See Description", "Unbranded", "N/A") are refused. A value over 65 characters is refused unless it is a comma list with each value 65 or less. **Lot Size** is filled from the card's lot size (tag "from lot size") when the category has a Lot Size field, and you can type over it.
- **Photos.** Every photo is under the main one, with the count. Tap one to see it large (Previous, Next, Make main, Move earlier, Move later, Delete). **Photos** opens the manager with arrows and drag and drop. Delete always asks first; the file goes to the archive, never erased.
- **Listed items are Kendall's alone.** Reese cannot edit a listed item. Your edits on a listed item change only the app. The card says **Changed in app, not on eBay yet: ...** and shows **Update on eBay**. Update names every field ("This will change the live eBay listing for SKU 3189: Lot Size 1 -> 8"), and only your Yes sends ONE change request for exactly those fields. If eBay refuses one, you see eBay's words and nothing else changes.
- **Compare with eBay** (on a listed card) reads the live listing (a read, allowed even with live sending off) and uses it as the baseline. Items listed from the old page have no saved copy, so use Compare first. Until then the card says "Not compared with eBay yet".
- **Live issues** chip: listed items with a problem (title says Lot of n but lot size differs, required specifics missing, a specific over 65 characters, changed in app not on eBay, price differs, fewer than 5 photos, eBay refused the last change).
- **Old page:** a price edit no longer changes eBay by itself. The old card says "Price changed in app, not on eBay yet" with **Send price to eBay** (asks first, needs the live switch). Approving a markdown now shows every item, old price -> new price and auto-accept, and nothing is sent until you say yes.

## Steps (one real spare item)

1. Deploy the branch to the Render service the app runs on (Buddy does this, after review). Nothing else to set: there is no environment variable for live sending, and the old test switch (`XRT_LISTINGS2_STUB_EBAY`) no longer exists.
2. Open `/listings2` on your phone, signed in with your admin PIN. eBay must be connected (the old listings page shows the connect status and the Reconnect button).
3. Pick ONE spare item that you do not mind having live: a normal draft with 5 or more photos, a weight, a box and a condition you chose. Do not use SKUs 3099-B1 or 3100-B1 (the page refuses them).
4. On that card tap **Details**, then **Check item specifics with eBay**. Read "Couldn't find: ..." and fill what you can by hand.
5. Tap **Preview what eBay gets**. Check title, price, condition, shipping policy, packed weight, box, auto-accept and the photo count.
6. Tools menu, **Live sending to eBay: Off**, tap it, then **Turn on** in the question that follows. The label changes to On.
7. Tap **List on eBay** on that one card and confirm. Expected: the card turns to **Listed** with an eBay item link. If eBay refuses it, the card shows eBay's own reason under the status line and nothing on the listing has changed.
8. Open the item on eBay. Check: title, price, condition, photos in order, shipping policy for the packed weight, package weight and size, Best Offer on with the auto-accept amount, item specifics with no "Not Specified".
9. Back on the card, change the price, then tap **Send new price and offers to eBay?** (it appears only after a price change on a listed item). On eBay check the new price and the new auto-accept (price times your percent). There is never an auto-decline.
10. Now try the new tools on the same spare item with live sending ON: change the price and one specific, tap **Update on eBay**, read the lines, tap Yes, and check eBay. Then tap **Compare with eBay**: it should say it matches.
11. On an already-listed old-page item such as 3189: tap **Compare with eBay**, set the lot size to 8, tap **Update on eBay** and read "Lot Size 1 -> 8" before you say yes.
12. When you are done testing, end the spare listing on eBay if you do not want it, and turn **Live sending to eBay** back to Off in the Tools menu.

If anything looks wrong at step 8 or 9, turn the switch Off and tell Buddy what you saw. Nothing else on the page can send to eBay.
