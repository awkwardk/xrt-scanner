# Turning on live sending from /listings2

Live sending is OFF by default. The List button on /listings2 builds the package and shows it (Preview works), but nothing goes to eBay until Kendall turns the switch on. Only the admin PIN can turn it on.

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
10. When you are done testing, end the spare listing on eBay if you do not want it, and turn **Live sending to eBay** back to Off in the Tools menu.

If anything looks wrong at step 8 or 9, turn the switch Off and tell Buddy what you saw. Nothing else on the page can send to eBay.
