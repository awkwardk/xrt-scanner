# XRT Listing Page Rebuild Plan (Dec 2026)

## Whole-build spec, version 3 (ready for Claude Code)

*Prepared for Kendall, Wednesday Dec 9, 2026, evening. Look-only: nothing in the app, on eBay, or in any listing was changed while writing this. I read the live pages and the saved listing data (read-only), and read the code history. I did not download the full backup.*

## Change log

- **Version 3 (Dec 9, about 11 PM).** Added your answers:
  - **Who builds it:** Buddy writes the spec and the checklist. Claude Code builds it. Buddy checks the live app before you use it. (Section 5)
  - **Poly mailer:** the cutoff is 10 oz, with 4 oz of padding. (Section 4.6)
  - **Packed weight picks the shipping band.** One single weight and box rule replaces the two that disagreed. (Section 4.6)
  - **No auto-decline.** Only auto-accept goes to eBay. (Section 4.4)
  - **Reese:** you approve his Ready items first ("Ready for Kendall"), with a switch to let him list later. (Section 4.9)
  - **Relist poster:** it stays on. I checked it look-only, and the code only posts items that someone approved. (Section 4.11)
  - **Saved accept/decline and the lot field:** removed or derived, and the lot field can be set directly. (Sections 4.1, 4.4, 4.12)
  - **The per-item endpoint** now has to show the Actual Package override and the lot fields. (Section 4.13)
  - Added the **Claude Code build prompt** at the end (Section 11).
  - A small change since version 2: #60 (10:30 PM) stops the publish cleanup from deleting real "Lot of" sentences. (Section 4.10)
- **Version 2 (Dec 9, about 10 PM).** Rewritten as one whole-build spec. The step-by-step phase plan is gone. Added: how the app used to work (pricing, item specifics, weight), what made SKU 3183 a good listing, the new weight rules, a plain offer design, and a plan for the drafts you haven't launched. Applied your answers (Copy buttons, the percent box, Reese, Gemini B, the 60-second poster, VCRs, heavy = over 20 lb).
- **Version 1** (earlier tonight) was the phased plan. It is replaced by this document.

## 1. Does your approach make sense? Yes.

You said the problem is building and testing one small piece at a time, then finding out later that piece 1 broke piece 20. That is exactly how tonight's page got this way. Every fix was tested alone, and nothing checked that all the fixes still worked together.

So this document does it your way:

1. **The whole thing is laid out up front.** Section 4 describes every part (the card, the price, the offers, the text, the weight and box, the item specifics, and what goes to eBay) as results: what you see, what gets saved, and what eBay receives.
2. **It is built together, in one go,** on a new page at /listings2 next to the old one. The old page keeps working the whole time and nothing existing is touched until you approve.
3. **It is tested together, once, from start to finish.** One test follows an item all the way: create the draft, open the review card, change the price, publish, and check exactly what eBay would receive. It runs on your real drafts 3181-3193 (Section 6).
4. **No piece is released by itself.** There is one build and one acceptance test. If a part fails, the fix is checked by running the whole test again, not just that part.

One honest note: while Claude Code builds, it will still run small checks as it goes, because that is how mistakes get caught early. But nothing goes live until the whole test passes.

## 2. How it used to work (what the code history shows)

I read the full history of the app (209 changes, May 30 to Dec 9, 2026). All dates are 2026. "#55" and similar are the numbered changes (pull requests) on GitHub.

### 2a. Pricing

| Date | What happened |
| --- | --- |
| May 30 | First version. An AI model with built-in web search looked up eBay sold listings and gave an average sold price. The app never asked eBay for price data itself. |
| Jun 1-2 | Moved to Google's Gemini Flash model, still using web search to find sold prices. |
| Jun 7 | Safety net: if the AI gave no price, use an eBay estimate or a $25-$75 placeholder, so nothing posts at $0. |
| Jun 24 | The listing writer's instructions got a "PRICING RESEARCH" rule: search eBay sold listings for this exact item, last 90 days, same condition. |
| Jul 2 | Gemini became the only writer. The side-by-side "Gemini B vs Main" comparison was removed from use, but its code and card were left in. Two checkers were added: the **Spec Verifier** (a second AI pass that checks facts with a web search) and the **Checker** (an AI that looks at the photos). |
| Nov 14 (#5) | Moved to a newer Gemini model (gemini-3.5-flash-lite) because Google was retiring the old one on Dec 1. This model is lighter and was set to think "a little." I did not test whether it prices differently. |
| Nov 25 (#6, #7) | Lots are priced as lots (use sold lot prices if found, otherwise one unit times the count, with a discount). A price audit was added. It does not block listing. The app also began learning from your past price edits ("rule applied: no change (87 samples)"). |
| Nov 26 (#9) | Answer key and grader: the "Kendall usually prices similar items at $X" line. |
| Nov 30 (#11) | Settings page for offers. This is where the **auto-accept percent (default 80)** and the **"this item %" box** came from. It is not something you designed. The Settings page also says "This app does not set an auto-decline price." |
| **Dec 8, about 10 PM (#55)** | **The change that broke pricing.** After the Epson projector was priced from the AI's web search with no check, the app was changed to check against real sold sales. It asks eBay's sold-data service (Marketplace Insights), which eBay has not approved our app to use, and then tries to read eBay's public sold page, which blocks us. With no sold data, it capped the price at the cheapest asking listing it could find. Those were fans, power cords, and cases. |
| Dec 9 (#56, #59) | #56 added logging of the failures. #59 stopped the cap: with no sold data the app now keeps the AI's own estimate and ignores accessory listings. Drafts that were already made were not repriced. |

**Drafts hit by #55's cap:** 3185, 3186, 3187, 3190, 3191, 3192, and 3193 (their price basis reads "no\_solds\_new\_ceiling" in the saved data). 3183, 3184, 3188, and 3189 were not capped.

**What to restore:** the original approach. The AI's own sold-price research (with web search) sets the estimate, clearly labeled as an estimate. Real sold data, when we get a working source, is used only to double-check it. Asking prices never lower a price on their own, and accessories never count as comps. That is what #59 moved back toward, and this spec makes it the rule (Section 4.3).

### 2b. Item specifics (the "Brand, Model, Ports..." fields)

| Date | What happened |
| --- | --- |
| Jun 4 | The app asks eBay (its category catalog) which specifics are **required** for the item's category and tells the AI writer to include them. |
| Jun 7 | If a required one is missing, listing is blocked and the field shows red "tap to add." Specifics also became editable on the page. |
| Jul 2 | Spec Verifier added: a second AI pass checks brand, model, and specs with a web search. |
| Jul 16 | What you or Reese said or saw (brand, model, lot size, test notes) can no longer be overwritten by the AI. |
| Aug 30-31 | Category lookup moved to eBay's current catalog service. Then **auto-fill at publish**: any still-missing required field gets a known-model guess, or a placeholder like "See Description", "Not Specified", "Unbranded", or "None", so listing is never blocked. |

Two things you should know. The app only asks eBay for the **required** specifics, so optional ones depend on whatever the AI happened to guess. And the auto-fill placeholders go to eBay without you seeing them at publish time.

**What to restore and improve:** keep the Jun 4 idea (ask eBay what the category wants), but ask for required and recommended specifics, and use eBay's own list of allowed values for each. Fill them from research (Section 4.7).

### 2c. Weight padding (what the old settings were)

There is no settings screen for this. The numbers are in the code. They have been changed twice, and today there are **two different rules at the same time**.

|  | Up to about 10 oz | 11 oz to 6 lb | 6 lb to 15 lb | Over 15 lb |
| --- | --- | --- | --- | --- |
| Original (Jun 3-6) | Poly mailer. Listed as 15 oz flat. | 11-15 oz: listed as 1 lb 15 oz. Up to 6 lb: add 8 oz, round up to the next whole pound. | Add 20 oz, round up | Add 2 lb, round up. "Heavy Calculated" over 15 lb. |
| Now, rule A (the weight table, since Dec 2, #20) | Same | Same | Add 36 oz (2 lb 4 oz), round up | Add 3 lb, round up |
| Now, rule B (the box picker, since Aug 31) | Under 12 oz: poly mailer, adds 3 oz | Add 8 oz | Add 32 oz (2 lb) | Add 48 oz (3 lb) |
| **What you told me (confirmed)** | **Add about 4 oz** | **Add 1 lb, round up** | **6 to 20 lb: add 2 lb, round up** | **Over 20 lb: add 3 lb, round up. Heavy Calculated is over 20 lb.** |

You confirmed the poly mailer cutoff is 10 oz with 4 oz of padding. The original code had "10 oz and under" for the poly mailer, so that part matches your memory, but the box picker used "under 12 oz." I could not find any record of "4 oz" in the history. The "Heavy" line has been at 15 lb since the start, not 20. The new build replaces both current rules with the single rule in Section 4.6.

## 3. The model listing: SKU 3183

I pulled 3183's saved record from the small per-item endpoint (/api/listings/dual/3183). It was made at about 7:03 AM Dec 9. It is a lot of 5 used Dell WD19TB docks. Here is what made it good.

**Title (66 characters):** "Lot of 5 Dell WD19TB Thunderbolt USB-C Docking Stations with Cables". It has the count, brand, model, type, and the one feature a buyer searches for. No filler.

**Description (five short sections, in this order):**

1. **Overview**: two sentences. What it is and who it's for. No condition, no accessories, no test results.
2. **What's Included**: a bullet list of only what is in the photos. "Five (5) Dell WD19TB docking stations", "Five (5) attached Thunderbolt cables."
3. **Condition**: looks only. "Good used condition with minor scuffs and surface wear from normal office use. The chassis plastics are intact and clean."
4. **Testing Notes**: what was tested, plus every limit from the seller notes. "Tested and confirmed fully functional. Power adapters and power cables are not included."
5. **Specifications**: a plain list of facts (Brand, Model, Type, Ports, Color). No sentences.

Each fact appears once. There is no sales pitch, no shipping paragraph, no "important notice." The eBay condition box is three short, honest sentences.

**Price:** the AI's own estimate was $133. It found a lot price of about $140 and a single-unit price of about $30. The saved note says "No sold comps in the last 90 days and no comparable new listing. Low confidence." So $133 was the AI's research, and nothing capped it, because no cheap accessory listings showed up for this model. That is why it looked right. You then lowered it to $99.99. (That fits what you said about reducing it to your usual price.)

**Item specifics:** Brand, Model, Type, Compatible Brand, Color, Ports. Six fields, all real.

**What it is missing:**

- The standard closing line ("Please see pictures for condition and what's included. Only the items shown are included."). That rule was added to the writer's instructions today in #57, after 3183 was written. I can't tell from the saved copy whether the live eBay copy has it, because publishing adds it on its way out.
- Its saved **accept price is $106.40, above its $99.99 price.** That is 80% of the old $133, never updated when you changed the price. This is the same bug you saw on the docks.

**Which code made it:** the shared listing writer, buildListingSystemPrompt in server.js (line 9840). It is used by voice intake, the processor, Regenerate, and the old relist tool. The five-section template and the "say each fact once" rule were added to it on Jul 26 (change 0c00c6b). The record doesn't say which entry point created 3183, so I can't tell you more than that. The pricing research instruction was added Jun 24.

**Spec for the new writer:** keep this style exactly. The five sections, short factual sentences, each fact once, included items from the photos, every limit from the notes in Testing Notes, and the standard closing line at the end of every description. Section 4.5 turns this into rules, and 3183 becomes the example the writer is tested against.

## 4. The target spec

Each part is written as results. "You" means Kendall; Reese is covered in 4.9.

### 4.1 The listing contract (one list of facts about every listing)

A listing is one saved record. Every field below has one home, one owner, and one rule. The card, the save, the preview, and the publish all read from the same saved fields. Nothing is shown that isn't saved, and nothing is sent that isn't saved.

| Field | Who may change it | Rule |
| --- | --- | --- |
| Title | Writer proposes. You edit. | 80 characters or fewer. What the card shows is what eBay gets. "Lot of N" appears only when it is a lot of N. |
| Quantity vs. lot size | You or Reese | A lot of 5 is one listing, quantity 1, lot size 5. Three separate docks is quantity 3, no lot. Title, description, and these two numbers must agree. **There is one editable "Lot size" field on the card that you can always set directly** (4.12). |
| Actual package (override) | You | A hand-saved weight and box for the packed item. It is the packed weight and box, and it also picks the shipping band (4.6). |
| Price | You, or Reese when allowed (4.9) | Your price is never changed by the app. An app price is labeled "estimate." |
| Auto-accept | Computed | Always from the current price and the Settings percent (default 80%). Always shown in dollars. Never stored separately. (4.4) There is no auto-decline. |
| Status | You, or Reese (4.9) | One of: Needs attention, Ready for Kendall, Ready, Listed. Reese can move an item to "Ready for Kendall". Only you can move it to Ready or list it, until you change that in Settings. |
| Condition (eBay's number and words) | You or Reese picks | Chosen on purpose. One of: New, New other / Open box, Used, For parts or not working. |
| Condition text (the short eBay box) | Writer proposes. You edit. | Plain sentences. No weights, box sizes, or shipping words. Never the raw spoken note. |
| Description | Writer proposes. You edit. | The five sections (3). Closing line included once. |
| Included items / Not included | Writer proposes from photos and notes. You edit. | Saved as two short lists. The description's "What's Included" is built from them. |
| Weight | Scale reading entered by Reese or you | The scale weight is saved as read. The packed weight is calculated by the padding rule (4.6). |
| Box | Picked by the app, or set by you | Length x width x height, height last. |
| Shipping policy | Computed from the packed weight | GA up to 6 lb, FedEx over 6 lb through 20 lb, Heavy Calculated over 20 lb. |
| Item specifics | Researched. You edit. | 4.7. |
| Photos | Reese or you | At least 5. The scale photo doesn't count. Photo 1 is the first thing a buyer sees. |
| eBay item number and "what we sent" | The app, at publish | A copy of exactly what was sent is saved, so it can be compared later. |

Everything the app calculates is labeled as calculated ("estimate", "from scale", "from your Settings"). Nothing calculated looks like something you typed.

### 4.2 The review card (phone, one per item)

The card shows only what you check before tapping List: **title, price, weight and dimensions, and what is actually being offered** (the included items and the condition). Plus one status line. Everything else is behind "Details."

```
+----------------------------------+
|  [ PHOTO 1, full width ]         |
|  tap = swipe all photos (9)      |
+----------------------------------+
|  SKU 3193                        |
|  Dell WD19S USB-C Docking Station|
|  with 180W Power Adapter 07GFHN  |
|  New Open Box              [edit]|
+----------------------------------+
|  PRICE   $75.00            [edit]|
|  Auto-accepts offers of $60.00 + |
|  (80% of price, from Settings)   |
+----------------------------------+
|  WEIGHT  5 lb 0 oz  (scale 3 lb  |
|          8.9 oz + padding)       |
|  BOX     15 x 12 x 6   [edit]    |
|  SHIPS   GA, 6 lb or less (from  |
|          packed weight)          |
+----------------------------------+
|  WHAT'S OFFERED                  |
|  Condition: New other / Open box |
|  "New, open box."          [edit]|
|  Included: 1 docking station     |
|            1 180W power adapter  |
|  Not included: (nothing listed)  |
+----------------------------------+
|  (amber) NEEDS ATTENTION (1)     |
|  - The price is an estimate. No  |
|    sold sales were found.        |
+----------------------------------+
|  [ PREVIEW WHAT EBAY GETS ]      |
|  [        LIST ON EBAY        ]  |
|  [Details v]  [Photos v]  [ ... ]|
+----------------------------------+
```

**One status, three colors.**

- **Green: Ready.** Nothing needs you. After listing, the same spot says "Listed" with the eBay link.
- **Amber: Needs attention.** A short list in plain words, at most 3 shown ("+2 more" opens the rest). Each reason says what to do and has a button when it can ("Use 3" / "Use 5").
- **Gray: Information.** Notes that need no action. These are only inside Details.

Blue is only the main button. Red is not used on a card. Dangerous actions (remove, delete files) sit in the "..." menu behind a confirm.

**What earns an "attention" reason** (and nothing else does):

- Something that blocks listing today: condition not chosen, weight missing, box missing, fewer than 5 photos, placeholder price.
- Lot count disagrees between the note, photos, and weight (only when they truly disagree).
- The price is only an estimate (no sold sales found), in one sentence.
- The price check (audit) disagrees with the price, with its reason in one line.
- An item specific couldn't be found by research (4.7).
- The title is over 80 characters.
- A box you set by hand looks far too big.
- The text would be changed by a rule at publish (4.8). It shows as a preview you accept.

**What does not appear on the card** (moved into Details, or removed): Spec Verifier badge, "rule applied", grader line, the long price note, the comps list, shelf, custom SKU, category, "Pick:" line, "Reese entered" line, Recalculate box, the manual package form, per-unit/total math, qty box, schedule, regenerate, photo editing, downloads.

**Display rule:** the title on the card is the saved title, letter for letter. No "LOT OF 3:" prefix. The card never shows a number it didn't read from saved data or label as calculated.

**Text and type:** two sizes only on a phone (16 px for text, 13 px for small labels). Every tap target at least 44 px. The title gets the full width, not a squeezed column. One card is about one phone screen tall when collapsed (today it is about three).

**Removed from the page:** the three Copy buttons (you never use them), the second row of duplicate tool links, the red "Clear page" button in the top row (it moves inside a Tools menu behind a confirm), the "why?" box (price reasons go in the edit window), the "this item %" box (4.4), and the Gemini B side-by-side card (dead code, see 4.10).

**Top of the page:**

```
Listings (11)             [Tools v]  (o) eBay
[All 11] [Needs attention 7]
[Ready for Kendall 0] [Ready 3] [Listed 1]
-- cards --
(a bottom bar shows only when boxes are ticked)
[ List selected (3) ]
```

Every tool link appears once, in the Tools menu. The "Preview what eBay gets" button builds the exact package that Publish would send, shows it, and sends nothing. It uses the same code as Publish, so what you preview is what goes.

### 4.3 Pricing

**What you see:** one price, in dollars, and one line under Details saying where it came from. Examples: "Your price", "Estimate from research. No sold sales found." or "Estimate. Checked against 6 sold sales."

**Rules:**

1. **Your price always wins.** Once you set a price, the app never changes it. Not at publish, not in the background.
2. **A new draft is priced by the AI's sold-price research,** the original method (Section 2a), exactly as it produced 3183. It is labeled "estimate."
3. **Asking prices never lower a price on their own.** They are shown as information in Details only. Accessories and parts for other devices (fans, cords, cases, covers, wrong-count lots) never count as comps.
4. **Real sold data, if and when we have a working source, is a check, not a cap.** If it disagrees with the estimate, the card shows one amber reason: "Estimate is $X, sold sales suggest $Y." It does not change the price.
5. **Lots:** use real lot-sale prices if found. Otherwise one unit times the count, with the same bundle discount as today. The estimate is shown as the whole-lot price.
6. **"Your usual pricing" learning** (today's "rule applied") stays, but visibly. If it changes an estimate, the price line says so: "Adjusted to $X from $Y based on your past prices." If it changes nothing, it is not shown.
7. **The price check (audit)** reads the actual prices and titles it compared. It appears only as an amber reason when it disagrees. A pass shows nothing.
8. **Sold-data source:** the proper fix is for eBay to approve our app for its sold-data service (Marketplace Insights). That is an application to eBay, outside this build. Until then, nothing scrapes eBay's sold page, because it is blocked and was the source of the false "sold lookup blocked" notes.

**What gets saved:** the price, who set it (you, Reese, or the app's estimate), the estimate it started from, the evidence list, and a short history of changes with times.

**What goes to eBay:** the saved price, as typed.

### 4.4 Offers (auto-accept only)

**Your answer:** no auto-decline. Only auto-accept is sent to eBay.

**What you see:** one dollar amount on the card, in plain words: "Auto-accepts offers of $60.00 or more." A small line under it says where it comes from: "80% of price, from Settings." Nothing on the card says "decline."

**Rules:**

1. **Always computed from the current price.** The page, Save, Preview, Publish, and the live update all use the same single calculation: current price x Settings percent. No separate saved accept number that can go stale. (That is what left 3183 at $106.40 on a $99.99 price, and 3190 at $12.79 on a $171 price.)
2. **One default in Settings: auto-accept at 80% of price.** Change it once there.
3. **No confusing per-item box.** If you want a different percent for one item, tap the accept amount. A window opens with one clearly labeled field, **"Auto-accept at \_\_% of price,"** and shows the dollars it will produce as you type. It is saved as a percent, so it still follows later price edits.
4. **The old saved accept and decline numbers are removed.** Today the app saves "accept\_price" (80% of the first price) and "decline\_price" (60% of the first price) once and never updates them, and the page shows them as lines you can't edit. In the new build they are not displayed, not saved, and not sent. The only offer number is the auto-accept computed in rule 1. Old drafts keep their saved values in the data but nothing reads them.
5. **Auto-decline:** not sent, and not shown. The Settings page already says the app does not set one.
6. A price edit on a listing that is already live **does not change eBay by itself.** The card shows "Send new price and offers to eBay?" with the new dollar amount, and you tap to send. (Today a price edit on a live listing updates eBay immediately.)

**What gets saved:** the percent in Settings, and an optional per-item percent. The dollar amount is never saved. It is worked out whenever needed.

### 4.5 Condition and description text

**What you see:** the condition and the "What's Offered" block on the main card, and the full text under Details.

**The writer** (the AI that drafts the text) is told to produce the 3183 style (Section 3):

- Title: count (if a lot), brand, model, type, one search feature. 80 characters or fewer.
- Description: Overview, What's Included, Condition, Testing Notes, Specifications. Each fact once. The standard closing line last, once: "Please see pictures for condition and what's included. Only the items shown are included."
- The eBay condition box: two or three plain sentences.
- Rules kept from today: never say "comes from an equipment upgrade"; name a missing part only when the notes say so; no emoji; no links.
- Never paste in Reese's raw words. His note is facts for the writer to turn into sentences. Weights, box sizes, shipping, and shelf codes never appear in buyer text.
- Sealed or new-old-stock items: the writer writes the sentences ("Factory sealed. New old stock. An X is written on the box. The box has light cosmetic damage."). It is not rebuilt by a separate rule at publish.
- **Test level (replaces the "Tested and working" judgment):** the condition text comes from the stored test level and the condition button, in fixed sentences. See docs/TEST_LEVEL_WORDING.md. "Works" wording only for Main function works. Notes and photos no longer trigger it.
- Included and not-included items are saved as two short lists, then used for both the card block and the description's "What's Included." There is one place to fix them.

**Where it changes:** text is written when the draft is made and when you tap Regenerate. You see it on the card. **It is never rewritten at publish** (4.8).

**What goes to eBay:** the saved title, the saved condition text, and the saved description. Exactly.

### 4.6 Weight and box

**What you see:** "Weight 5 lb 0 oz (scale 3 lb 8.9 oz + padding)", "Box 15 x 12 x 6", and "Ships GA, 6 lb or less." Tap to edit. The raw scale reading is kept and shown in Details.

**Your answer:** poly mailer cutoff is 10 oz, with 4 oz of padding. The packed weight (scale plus padding) picks the shipping band.

**One single weight and box rule.** Today there are two rules that disagree (Section 2c: the weight table and the box picker). The new build has one function that works out the packed weight and one that picks the box, and the card, save, preview, and publish all call them. There is no second copy of the numbers anywhere.

**Packed weight = scale weight + padding** (then rounded up to a whole pound for the non-poly bands):

| Scale weight | Add | Result |
| --- | --- | --- |
| 10 oz or less (poly mailer) | 4 oz | Scale weight + 4 oz, in ounces. Example: 8 oz scale gives 12 oz. |
| Over 10 oz up to and including 6 lb | 1 lb | Round up to the next whole lb |
| Over 6 lb up to and including 20 lb | 2 lb | Round up to the next whole lb |
| Over 20 lb | 3 lb | Round up to the next whole lb |

Example: 3193 scale 3 lb 8.9 oz + 1 lb = 4 lb 8.9 oz, rounded up to **5 lb.** That matches the actual package weight you saved.

**Actual Package override:** if you saved an Actual Package weight, **that is the packed weight.** The padding rule is skipped for that item. The card says "Packed weight set by you."

**Shipping band comes from the final packed weight** (not the scale weight):

| Packed weight | Policy |
| --- | --- |
| 6 lb or less | GA, 6 lb or less (272423749015) |
| Over 6 lb through 20 lb | FedEx, 6 lb or more (272434338015) |
| Over 20 lb | **Heavy Calculated (272360974015)**, was over 15 lb |

**Why this matters:** today the app picks the band from the **scale** weight and ignores the Actual Package override at selection (effectivePackage, server.js around line 545-570, says "the band uses the item weight, before packing allowance"). So an item weighed at 5 lb but packed at 7 lb stayed on "GA, 6 lb or less," and you had to save a 7 lb override to get it onto FedEx. In the new build, the band is worked out from the same final packed weight that is sent to eBay. It is shown on the card with its reason ("Packed 7 lb, so FedEx"). The same rule is used by the relist poster (Section 4.11) and by the Revise package page, so the three can't disagree.

**Box rule, unchanged:** length x width x height with height last. Only the height of a stock box can be cut. Add 4 inches to each dimension, or 2 inches when the item is under 6 lb. The app picks the smallest stock box that fits. The "box too big" warning does not appear for stock boxes the app picked, only for a box you set by hand.

**A box you set by hand** is never changed by the app, on regenerate or at publish. The card says "Box set by you."

**What gets saved:** scale weight (raw), padding rule used, packed weight, box, who set it. **What goes to eBay:** the packed weight (as pounds and ounces), the box dimensions, and the shipping policy.

### 4.7 Item specifics (Brand, Model, Ports, and so on)

You expect the app to fill in as many as it can from real research. That is how it should work. Here is the spec:

1. **Ask eBay what the category wants,** for required and recommended specifics, including eBay's list of allowed values for each one (for example, the allowed "Type" values).
2. **Fill from research, in this order of trust:** (a) what you or Reese said or saw, which the AI never overwrites; (b) the label in the photos; (c) a web search for the exact model (the Spec Verifier's job) confirmed by at least two sources; (d) the AI's own knowledge, marked "unconfirmed." Where eBay has an allowed-values list, the value is matched to it.
3. **Fill as many as research supports,** not just the required ones.
4. **Never invent a value.** No more "Not Specified" or "See Description" slipped in at publish. If research can't find a value, the field is left empty and the card shows one amber line: "Couldn't find: Processor, Screen Size." For fields where eBay accepts "Does Not Apply," the app uses exactly that wording.
5. **Human check that remains:** only the fields research could not find, and any marked "unconfirmed." Everything else just goes. You don't review a list of 20 specifics.

**What gets saved:** each specific with its value, where it came from, and "confirmed" or "unconfirmed." **What goes to eBay:** the saved specifics. Nothing is added or changed at publish.

### 4.8 Publish (what goes to eBay)

Publish is a pure send. It does not rewrite anything.

1. **Check.** The same list as the card's status. If something blocks, Publish stops and says what, in plain words.
2. **Build one package from the saved listing:** title, price, quantity, condition number and text, description, specifics, photos in the saved order, category, shipping policy, packed weight, box, and the auto-accept amount.
3. **Preview** (the "Preview what eBay gets" button) shows exactly that package.
4. **Send.** If eBay rejects something (for example a condition number), the card shows eBay's reason in plain words. The app does not quietly try a different value. Today it falls back to Used, then New, without telling you.
5. **Save a copy** of what was sent, with the eBay item number. Later you can compare it with what the page shows.

**If a rule wants to change something** (a title over 80 characters, missing specifics, condition wording), it shows as a before/after on the card, and nothing is saved until you tap "Use the change" or "Keep mine." The title is never cut automatically.

**Kept as they are:** the "already listed" guard, the daily eBay call limit, and the bulk "List selected."

**Scheduled listing (restored on /listings2).** Publish takes an optional `scheduleTime` (ISO, UTC). It goes through the same gates as List (canList, live sending, the one-send-per-SKU lock, already listed, protected SKUs) and needs `confirmed:true`. The XML gets `<ScheduleTime>` in GMT (Trading API Item.ScheduleTime). With no `scheduleTime` the request is exactly what it was. A time that is invalid, in the past (or under a minute away), or more than 21 days ahead is refused with a message and nothing goes to eBay; it never falls back to listing now. On success the record gets `ebay_offer_status: "SCHEDULED"` and `ebay_scheduled_time`, like the old publish. The page has a Pacific-time picker and a Schedule button on each unlisted card, and a picker plus "Schedule selected (N)" beside "List selected." Each asks first ("Schedule SKU X on eBay for <Pacific time>?" / "This will schedule N listings on eBay for <Pacific time>."). Scheduled cards read "Scheduled for <Pacific time>", the header counts them, and there is a Scheduled filter. Rescheduling or cancelling is done in eBay's scheduled items (My eBay); this page makes no EndItem or ReviseItem call for it.

### 4.9 Reese and roles

Reese doesn't use the page yet, but will, to review and launch his own items. **Your answer:** for now you approve Reese's Ready items before they're listed.

**Same card for both of you.** The three states and the plain "Needs attention" list tell Reese what is left to do.

**The "Ready for Kendall" step:**

1. Reese reviews his item on the card and fixes what needs fixing.
2. When the item has no "Needs attention" reasons, Reese taps **"Ready for Kendall."** The status changes to "Ready for Kendall," with Reese's name and the time.
3. The item appears in a filter at the top of the page: **Ready for Kendall (n).** You open it, check the card, and tap **Approve** (it becomes Ready) or **Send back** with a short note.
4. **Reese cannot list an item himself while this step is on.** The List button is off for him, with "Waiting for Kendall's approval."
5. **If Reese edits the item after sending it, it goes back to Needs attention** and must be sent again. The same happens if you edit it.
6. **Settings switch: "Reese can list his own Ready items" (off by default).** When you turn it on, Reese's button becomes "List on eBay" for Ready items, and the approval step is skipped. Nothing else changes. This is how you later let Reese list on his own.

**Who can change what (default):** Reese can change photos, weight, box, title, condition text, description, and lot size. Only you change prices, offers, and Settings. (This default is my suggestion. Tell me if you want it different.)

**A record of who did what:** every edit, approval, and listing is saved with the name and time, so you can see what Reese changed.

### 4.10 What the app does automatically, and what changes

| Automatic behavior today | In the new build |
| --- | --- |
| Text rules rebuild the condition text at publish (writes it back over yours) | **Removed from publish.** Text is made when drafting or Regenerate, and shown on the card. |
| Title over 80 characters is cut at publish | **Removed.** The card shows the problem and you decide. |
| Missing required specifics get a guess or placeholder at publish | **Replaced** by research (4.7). Nothing invented. |
| Condition falls back to Used, then New if eBay rejects it | **Removed.** eBay's reason is shown. |
| Price estimate capped by asking prices | **Removed** (4.3). |
| Accept and decline saved once and never updated | **Removed.** Only auto-accept, always computed from the current price (4.4). |
| Lot size taken from Reese's note without question | **Kept as a proposal.** If the note, photos, and weight disagree, you pick. |
| Price edit on a live listing updates eBay instantly | **Now a button** you tap (4.4). |
| Learned "usual pricing" rule changes estimates quietly | **Kept, but shown** when it changes something. |
| Every 24 h: rules relearned from sales | **Kept.** Shown in Settings with the date. |
| Every 6 h: re-sets auto-accept on live eBay listings if price changed | **Kept**, listed in a small log in Settings. |
| Order sync every 15 min; markdown drafts every 6 days | **Kept.** Not part of this build. |
| **60-second relist poster** | **Stays on** (your decision). It only posts items that were approved. See the check in 4.11. |
| Publish cleanup deletes long sentences that contain "lot of" | **Fixed by #60** (10:30 PM Dec 9). Now a sentence is removed only if it has a weight or box size, or is the raw note itself. In the new build this cleanup runs only when drafting or Regenerate, never at publish. |
| Gemini B side-by-side card | **Removed.** It is the leftover from when you compared Gemini and Sonnet text on Jul 2. It isn't on the live page. |
| Tools: Fix sealed listings, Revise listing text, Revise package | **Kept as they are**, in the Tools menu only, once. (They are one-time batch fixers for live listings. Not part of this build.) |

### 4.11 The 60-second relist poster (look-only check)

**Your decision:** it stays on, because you assume it only posts or reposts items that were already approved. I checked this from the code (current main, cdfc4ea) and the live queue (read-only, about 10:50 PM). I did not change it.

**What puts an item in its queue:** only the "Pull" button on the /refresh page. It asks eBay for listings that **ended unsold in the last 24 hours**. It adds each new one as **pending**. Nothing adds items automatically.

**Can it post something you never approved?** The code says no, for the automatic poster:

- The 60-second poster only takes items whose status is **approved**.
- Items are approved only when someone presses **Approve** on the /refresh page. I found no automatic approval.
- When the AI rewrites a queue item's text, the item goes **back to pending** and its approval is cleared, so it can't be posted unreviewed.
- Live queue: all **178 posted** items have an approval time saved. **No item is approved and waiting.** There are 13 pending (not approved) and 6 failed.

**What it changes on eBay:** it creates a **brand-new listing** (a new eBay item number). It does not edit the old ended one. The new listing uses the rewritten ("improved") title, description, condition text, price, weight, box, and specifics, or the old listing's values if there is no rewrite. It re-uploads the photos. It also auto-fills missing required item specifics with guesses (the same behavior the new build removes in 4.7). It picks the shipping band with the shared weight-to-policy function.

**Things to know:**

- **Editing after approval is allowed.** If someone edits an approved item's text or price, it stays approved, and the poster will post the edited version. So an approved item can change after approval.
- **Approve does not record who approved.** The queue saves the time but not the name.
- **The 6 failed items were approved** (Oct 25-31). eBay rejected them: 3 for low-resolution photos, 1 for a policy word, 1 for Best Offer not allowed in that category, 1 for a "Region Code" value. They stay "failed" and are not retried by the poster.
- **The queue has no approved items right now,** so the poster has nothing to post until someone approves one of the 13 pending. The daily limit is 10, and 2 were posted today.

**Spec:** the relist poster stays as it is. The new build must not change it. If we ever want to improve it, the safe additions would be: record who approved, and drop approval when an approved item is edited.

### 4.12 Saved accept/decline and the lot field

**What you ran into:** the saved Accept and Decline lines can't be edited, and 3189's lot field can't be set without a mismatch banner.

**Accept/decline:** covered in 4.4. The saved numbers are removed. There is one auto-accept amount, computed from the current price.

**The lot field.** Today the only way to set a lot count is the "Use 3" / "Use 5" buttons in the mismatch banner, and the code (acceptLotCount, xrt-condition.js around line 1316) refuses any count that is not one of the banner's choices. So if the banner shows choices that don't include the real count, or no banner appears, you can't set it. Also, 3189's saved title now says "Lot of 8" but its saved "is lot" is false and its lot size is 1. (3189's title was changed tonight, after version 2 of this doc.)

**Spec:**

1. **One editable "Lot size" field on the card, always available.** Type a number, tap Save. It sets "is lot" (true when the number is 2 or more) and the lot size together. It is not tied to any banner.
2. **The count-mismatch check stays, but only as a Needs-attention reason** ("Note says 5, photos say 3. Which is right?"). It never blocks you from editing the lot size, and it never changes it on its own. Once you set the lot size, the reason clears.
3. **Consistency check:** if the title says "Lot of N" but the lot size isn't N, or says "Lot of" with no number, the card shows one reason in plain words. You can fix the title or the lot size. The app does not rewrite the title by itself.
4. **Quantity (how many listings' worth of stock) and lot size (items in one listing) stay separate fields,** both editable.

### 4.13 What the per-item endpoint must show

The small per-item endpoint (/api/listings/dual/3183 and similar) returns only the "listing" part of the saved record. It leaves out the record's **Actual Package override** (saved as manual\_package) and the **scale weight and shipping tier**. So tonight we could not see, from that endpoint, whether an Actual Package was saved. (The lot fields "is lot" and "lot size" are in the listing part and do come through.)

**Spec:** the read-only per-item view returns one complete "review record" with:

- Everything on the card (title, price, computed auto-accept, condition, condition text, description, included and not-included lists, photos in order).
- Weight: scale weight (raw), padding used, packed weight, and the Actual Package override (weight, box, and who saved it).
- Box and the shipping band, with the reason.
- Lot fields: is lot, lot size, quantity, and the count-mismatch check result.
- Status, approval (who and when), and the saved copy of what was sent to eBay.
- Edit history with names and times.

It is read-only. It is **not** the full backup, and it never includes secrets. It is what the fixtures (Section 6b) are built from.

## 5. The build

**Who does what (your approved split):**

1. **Buddy** writes this spec and the end-to-end checklist (Section 6), and keeps them up to date.
2. **Claude Code** (run by you on your laptop, against the awkwardk/xrt-scanner repo) builds the whole thing. It works in **one branch and one pull request**, and builds /listings2 beside the old page. The paste-ready prompt is in Section 11.
3. **Buddy** checks the finished work: reads the pull request, runs the tests, and checks the live app on a phone-width page before you use it. Then you do the checklist.
4. **You** say "merge it." Nothing is merged before that, and nothing is merged while you are launching listings.

**One build, in one place.** A new page, /listings2, next to the old page. The old page stays the default and keeps working. The new page reads the same saved listings. It does not change any saved data until you edit or list something on it.

**Parts built together** (so they are designed to fit): the card, the price rules, the offers, the text writer and rules, the single weight and box rule, the item-specifics research, the publish package and preview, the Reese approval step, and the page-level menus. They share one set of saved fields (4.1). That is the point: no part reads a number another part computes its own way.

**One small addition for testing:** the read-only per-item "review record" in 4.13, so complete saved records (including Reese's notes and the Actual Package override) can be saved as test material. The full backup is not used for this.

**Rough total build time: about 3-5 working days** for Claude Code, including the end-to-end test and its fixes. After that, about 1-2 hours of your time for the acceptance checklist on your phone, and Buddy's live check. The one thing outside our control is eBay's approval for sold-price data. It doesn't block the build; the page is correct without it.

**Switching over:** when the checklist passes and you say so, /listings2 becomes the main page. The old page stays reachable for a week as a safety net, then is removed.

## 6. The end-to-end test

### 6a. The automatic test

One test follows an item through the whole flow, using a safe copy of the app with no real eBay account and no real listings:

1. **Create the draft.** Submit an item the way Reese does (photos, scale weight, notes). The AI steps are replayed from saved real answers so the test is repeatable.
2. **Open the review card** at phone width (390 px). Check: the title shows exactly as saved; one status; the four things you check (title, price, weight and dimensions, what's offered) are on the screen; no duplicate buttons; two text sizes; three colors; no Copy buttons; no "LOT OF" prefix.
3. **Edit the price** (for example to $375). Check: the saved price is exactly what you typed; the auto-accept dollars change to 80% of it; no decline is shown or sent; nothing else changes.
4. **Preview, then publish.** Capture exactly what would go to eBay and check it field by field against the saved listing: title, price, quantity, condition number and text, description (with the closing line once), specifics, photo order, category, shipping policy, packed weight, box, auto-accept. Also check: the shipping band is worked out from the final packed weight; no auto-decline is sent; the saved listing is not rewritten by text cleanup. Check that the saved listing is **unchanged** by publishing, except for the eBay item number and the "what was sent" copy.
5. **Reload.** The card shows Listed with the link. The price and offers match.
6. **Reese flow.** As Reese, send an item to "Ready for Kendall." Check Reese can't list it. As Kendall, approve it. Check it becomes Ready. Edit it after sending: it goes back to Needs attention.
7. **Lot and weight cases.** Set a lot size directly (no banner). Change the scale weight to 8 oz, 3 lb, 8 lb, and 25 lb. Check packed weight and band follow the single rule.

It runs for every fixture below.

### 6b. The fixtures: your real drafts 3181-3193

All 13 saved drafts are test material, with the expected result for each agreed with you once. They cover:

| Draft | What it checks |
| --- | --- |
| 3183 | The model listing. Style matches Section 3. Price edit from $133 to $99.99 recomputes accept to $79.99 (not $106.40). Closing line present. |
| 3184 | A high-value single item with no sold data. The price stays at the AI's estimate. Stock-box warning does not appear. |
| 3185, 3186, 3187 | The same Cisco switch three times. Accessory comps (power cord) must not set a $17 price. Sticker mismatch and a guessed weight on 3186 produce a clear attention reason. |
| 3188 | Condition text with no "per seller notes" wording. |
| 3189 | Title now says "Lot of 8" but saved "is lot" is false and lot size is 1. The lot size can be set directly to 8, with no banner needed. A title and lot-size mismatch shows one reason. |
| 3190 | Lot of 9 phones. Price is not a single-phone price. A huge box for the weight raises a reason. |
| 3191 | Sealed lot of 5. Condition text is clean sentences, not Reese's raw note, and not doubled. No false lot-count flag. |
| 3192 | Note says 5, the real count is 3. The count flag appears and listing waits for your pick. |
| 3193 | Quantity 3 separate docks (not a lot). Price not set by a fan or cord. Title and "New Open Box" are exactly as saved. |
| 3181, 3182 | Saved too. I have not reviewed these two yet. |

Every future problem becomes a fixture the day it's found.

**Where the fixture files are.** The saved data for all 13 drafts is committed in the repo at test/fixtures/listings/3181.json to 3193.json, one file per draft. They were pulled read-only from the small per-item endpoint on Dec 9, about 11 PM Pacific, and contain listing data only: no tokens, PINs, passwords, or buyer personal data, and no photos. Claude Code cannot reach Buddy's computer or the live app's admin API, so these files are the fixture source. Each file is the endpoint's response: a "listing" part with the title, price, saved accept and decline, condition text, description, specifics, listed weight, box, shipping policy, and the lot fields.

What these files do not contain, because the per-item endpoint leaves it out: the record-level Actual Package override (manual_package), the raw scale weight, and Reese's raw notes. Where a test needs one of those, build that input from what this spec describes (Section 4.6 for weight, Section 4.12 for the lot field, Section 6b for 3192's note saying 5 when the real count is 3). Photos are not needed for the tests.

### 6c. Your checklist (phone, about an hour)

Open /listings2 on your phone, then:

1. The page fits the screen with no sideways scrolling, and each card is about one screen tall.
2. Open 3183. Is the title exactly the saved title? Does the price look right? Do weight and box look right?
3. Does "What's Offered" read like your 3183 description? Are the included items correct?
4. Change 3183's price. Do the auto-accept dollars change right away? Is there no decline line?
5. Tap "Preview what eBay gets." Is every line right?
6. Open 3192. Does it ask you to choose the count? Pick 3. Does the title, the price, and the text agree?
7. Open 3185. Is the price near a real switch price, not $17? Does it say plainly why it needs you?
8. Open 3191. Is the condition text clean, with no weights or box sizes, and written once?
9. Look for: any Copy button (should be none), any duplicate button (none), any red (none), any "LOT OF" prefix (none).
10. Change a weight. Does the packed weight follow the single rule (10 oz or less: +4 oz; 11 oz to 6 lb: +1 lb; 6 to 20 lb: +2 lb; over 20 lb: +3 lb)? Try 8 oz, 3 lb, 8 lb, and 25 lb. Does the shipping band follow the packed weight, including when you saved an Actual Package?
11. As Reese: can he tap "Ready for Kendall"? Is List off for him? As you: do you see it in "Ready for Kendall" and can you approve it or send it back?
12. Use "Preview" on an already-listed item. Does it show what was sent?
13. Open Tools. Is every link there exactly once?
14. Do **not** tap List on a real draft until step 5 looks right to you. Listing a spare test item is the last step.

## 7. Risks

- **Whole-build risk:** a big change can fail in a new way. That is why the old page stays as the default until the full test and your checklist pass, and why nothing is merged piece by piece.
- **The AI is not repeatable.** Two runs can word things differently. The test replays saved AI answers, and a separate small set of checks looks at the real writer's output against the 3183 style rules.
- **Real eBay can reject things the test can't foresee** (category rules, odd specifics). The test uses saved real eBay answers, but a real listing is the final proof. That is the last checklist step.
- **Price accuracy needs sold data we don't have.** Until eBay approves our sold-data request, prices are estimates, and the card says so. The 3183-style estimate is good but not verified.
- **Fixtures are partial for some drafts.** The small per-item endpoint doesn't include Reese's raw notes. The export (Section 5) fixes that, and I would not use the full backup.
- **A saved draft from the old page may look odd on the new page** (for example, old stored accept amounts are ignored, which is intended). The test includes all 13.
- **Your review time.** The acceptance checklist is the main cost to you. The spec keeps it to about an hour.

## 8. Questions for you

Your earlier questions are answered (poly mailer, packed weight, auto-decline, Reese, relist poster). Three small ones are left, and none blocks the build:

1. **Exactly 10 oz.** You said the cutoff is 10 oz and items under it get 4 oz. I wrote "10 oz or less" as the poly mailer range, because the original code used "10 oz and under." Is 10 oz exactly in the poly range? (If not, it gets +1 lb like the next band.)
2. **What Reese may change.** I suggested Reese can change photos, weight, box, title, condition text, description, and lot size, but not prices, offers, or Settings. Is that right?
3. **Relist poster, edit after approval.** If someone edits an approved relist item, it stays approved and the poster will post the edited version. Do you want that to drop the approval? (Optional, not part of this build.)

## 9. The drafts from today (status at about 10:50 PM)

You said you would review and list them now. This is what the live page shows now, read-only. I changed nothing.

| Draft | Status | Price now | Saved accept (old, stale) | Note |
| --- | --- | --- | --- | --- |
| 3183 | Listed | $99.99 | $106.40 | The model listing |
| 3184 | Draft | $275 | $220 | Looks fine |
| 3185, 3186, 3187 (Cisco switches) | Draft | $74.99 each | $13.67 | Prices were raised from $17.09 tonight. Saved accept is still from the old $17.09. |
| 3188 (Smith Corona) | Draft | $49.99 | $39.99 |  |
| 3189 (Stevens mics) | Draft | $55.99 | $44.79 | Title now says "Lot of 8", but saved "is lot" is false and lot size is 1 |
| 3190 (9 IP phones) | Draft | $171 | $12.79 | Price was raised from $15.99 tonight. Saved accept is still from the old price. |
| 3191, 3192, 3193 | Not on the page |  |  | Listed earlier; no longer shown on the listings page |

The stale saved accept numbers are the reason Section 4.4 removes them.

## 10. What I could not verify

- Why exactly 3183's saved description lacks the closing line, and whether the live eBay copy has it.
- Which entry point created 3183 (voice intake or processor). It used the same shared writer either way.
- Whether the Nov 14 move to the lighter Gemini model changed the AI's pricing quality. I only know the date.
- The "estimates" I quoted for the Cisco switches and phones came from earlier tonight's review. They are the AI's guesses, not sold prices.
- I haven't looked at drafts 3181 and 3182 yet.
- The page checks were done in a headless browser at 390 px with the page's scripts off. Your real phone may differ a little.

## Words used in this document

- **Auto-accept:** the offer amount at or above which eBay accepts a buyer's offer for you without asking. (Auto-decline is not used.)
- **Spec Verifier:** a second AI step that checks the item's facts with a web search.
- **Checker:** an AI step that looks at the photos for problems.
- **Audit:** an AI check of the price and text before listing.
- **Grader:** the "Kendall usually prices similar items at $X" line, based on your past prices.
- **Comps:** comparable sales or listings used to judge a price.
- **Fixture:** a saved real draft used as test material.
- **End-to-end test:** one test that follows an item from start to finish.
- **Dry run:** building the exact eBay request and checking it, without sending it.
- **Relist poster:** the tool on the /refresh page that reposts old unsold listings to eBay.
- **Specifics:** eBay's item fields such as Brand, Model, Ports.

## 11. Claude Code build prompt (paste everything in the box)

```
You are building the XRT listing page rebuild for Kendall's xrt-scanner app (repo awkwardk/xrt-scanner). Read the whole spec first and build all of it together. Do not build it one small piece at a time and test each piece alone.

SPEC: Read docs/LISTING_PAGE_SPEC.md in this repo (version 3 of the spec). This build prompt is Section 11 of that file.
Sections 3 to 6 are the target spec, the build, and the end-to-end test. Sections 4.11 to 4.13 add the relist poster findings, the lot field, and the per-item endpoint.

WHAT TO BUILD (all in one go, beside the old page):
1. New page at /listings2. The old /api/listings page stays the default and keeps working, unchanged.
2. One review card per item (phone first, 390 px): photo 1, the exact saved title (no "LOT OF n:" prefix), price with one auto-accept amount in dollars, weight and box, shipping band, "What's Offered" (condition, included, not included), one status (Ready / Needs attention with plain reasons / Ready for Kendall / Listed), and buttons: Preview what eBay gets, List on eBay, Details, Photos, "...".
3. Pricing: your (Kendall's) price always wins. New drafts are priced by the AI's own sold-price research and labeled "estimate". Asking prices and accessories never lower a price. Real sold data, if available, is only a check.
4. Offers: only AUTO-ACCEPT. It is always computed from the CURRENT price x the Settings percent (default 80%). Remove the saved accept_price and decline_price from display, save, and eBay payload. No auto-decline anywhere. No per-item "%" box; an optional per-item setting is labeled "Auto-accept at __% of price" and saved as a percent.
5. Text: the writer produces the SKU 3183 style (Overview, What's Included, Condition, Testing Notes, Specifications, then the closing line once: "Please see pictures for condition and what's included. Only the items shown are included."). No raw dictated notes, no weights, box sizes or shipping words in buyer text. Publish never rewrites text. If a rule wants a change, show a before/after the operator accepts.
6. Weight and box: ONE rule replaces the two that disagree today. Packed = scale + padding: 10 oz or less (poly mailer) +4 oz; over 10 oz to 6 lb +1 lb and round up; over 6 to 20 lb +2 lb and round up; over 20 lb +3 lb and round up. A hand-saved Actual Package is the packed weight. The SHIPPING BAND comes from the final packed weight: GA 6 lb or less, FedEx over 6 through 20 lb, Heavy Calculated over 20 lb. Box: L x W x H, height last, only the height of a stock box can be cut, +4 inches per dimension (+2 inches under 6 lb).
7. Item specifics: ask eBay for required AND recommended specifics and allowed values; fill from research; never invent values or send placeholders like "Not Specified" at publish; show "Couldn't find: ..." for the rest.
8. Lot size: one editable "Lot size" field, always settable directly. The count-mismatch check is only a Needs-attention reason, never a block, and never changes the count on its own.
9. Reese: "Ready for Kendall" approval step. Reese can't list while it is on. Settings switch "Reese can list his own Ready items" (off by default). Edits after sending return the item to Needs attention. Save who did what and when.
10. Publish is a pure send of the saved listing. Build one eBay payload from saved data. If eBay rejects something, show eBay's reason; do not silently fall back. Save a copy of exactly what was sent.
11. Read-only per-item "review record" endpoint (4.13) that includes the Actual Package override, scale weight, packed weight, lot fields, status and approval. Not the full backup.
12. Page level: one Tools menu with each link once, no duplicate buttons, no Copy buttons, Clear page only inside the Tools menu with a confirm, remove the Gemini B side-by-side card code. Three states and colors only (green Ready/Listed, amber Needs attention, gray information). Two text sizes on a phone.
13. Do NOT change the 60-second relist poster. It stays on.

BRANCH AND PR:
- One branch, one pull request, with everything above. Do not merge. Kendall decides when to merge, and nothing is merged while listings are launching.

TESTS (behavioral, not string checks):
- Fixtures: the real drafts 3181 to 3193 are committed in this repo as test/fixtures/listings/3181.json to 3193.json (see test/fixtures/listings/README.md). Use them. Do not call the live app or its admin API, and never the full backup. Where a fixture lacks something (the Actual Package override, the raw scale weight, Reese's raw notes), build that input from what the spec describes. Save the expected result for each (title, price, auto-accept, condition text, packed weight, band, status).
- Tests must run the code and check results: render the card at 390 px and check what is on it; edit a price and check the auto-accept changes; build the eBay payload and compare it field by field with the saved listing; check the saved record is unchanged by publishing.
- Do not count tests that only check that a phrase exists in server.js.
- Key fixtures: 3183 (model style; price edit 133 to 99.99 gives auto-accept 79.99, not 106.40); 3185/3186/3187 (accessory comps must not set the price; packed-weight band); 3189 (lot size set directly; title "Lot of 8" vs saved lot size 1 shows one reason); 3190 (lot of 9 priced as a lot); 3191 (clean sealed condition text, not doubled); 3192 (note says 5, real count 3, reason appears, operator picks); 3193 (quantity 3 separate docks, not a lot).

END-TO-END TEST (required, one test, whole flow):
create draft -> open review card at 390 px -> edit price -> publish DRY RUN (capture the payload, send nothing) -> check the eBay payload field by field -> reload and check Listed state.
Also: Reese flow (Ready for Kendall, approval, edit after sending), lot size set directly, weight cases 8 oz, 3 lb, 8 lb, 25 lb.

HARD RULES:
- Never touch SKUs 3099-B1 and 3100-B1.
- Never call or download /api/backup in tests or anywhere in this work.
- No live eBay publishing, revising, or posting in tests. Dry run only, with eBay calls stubbed.
- Do not merge, and do not deploy.
- Do not change the relist poster.
- Never print secrets, tokens, PINs, or passwords.
- Existing drafts are not repriced or rewritten by this build.

WHEN DONE, REPORT:
1. The pull request link.
2. A checklist result: each item in spec Section 6a and 6c, marked pass or fail, with a one-line note for any fail.
3. A before/after table for the fixtures: every field that differs between the old page and /listings2 (price, auto-accept, title, condition text, packed weight, band, status).
4. Anything in the spec you could not build, and why.
```

