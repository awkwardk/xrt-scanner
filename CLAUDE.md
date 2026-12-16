# CLAUDE.md for xrt-scanner

## What this is
XRT Floor Scanner: a Node/Express eBay resale listing tool on Render. Live eBay listings are real money, so nothing changes a live listing without a confirm.

## Test commands (run all before you report; these are the CI steps in .github/workflows/tests.yml, Node 22)
- `npm install` and `npx playwright install --with-deps chromium`
- `npm test` (unit tests, `node xrt-test-suite.js server.js`)
- `npm run test:ui` (old phone UI, Playwright)
- `node --test test/listings2.test.js test/listings2-e2e.test.js test/weight-paths.test.js test/listings2-round4.test.js test/listings2-round4-e2e.test.js test/listings2-round4c.test.js test/listings2-round5.test.js test/listings2-round5-e2e.test.js test/listings2-round5b-e2e.test.js test/pricing-engine.test.js test/pricing-engine-e2e.test.js test/intel.test.js test/workflow-fixes.test.js test/dec14-fixes.test.js test/promoted-report.test.js`
- `npx playwright test --config=playwright.listings2.config.js --trace off`
- `npx playwright test --config=playwright.listings2-round4.config.js --trace off`
- `npx playwright test --config=playwright.listings2-round5.config.js --trace off`
- `npx playwright test --config=playwright.pricing.config.js --trace off`
- `npx playwright test --config=playwright.workflow.config.js --trace off`
- `npx playwright test --config=playwright.dec14.config.js --trace off`
- `npm run test:listings2` runs the node test files and all six Playwright configs (listings2, round4, round5, pricing, workflow, dec14) together.
- Known failures: 3 old phone-suite photo tests that need ffmpeg. They aren't regressions. Don't delete them to get green.
- Tests use the fake eBay in test/fake-ebay.js and the fixtures in test/fixtures/listings/. Never call real eBay or the live app from tests.

## Docs first
Before building or fixing anything that touches an outside platform (eBay Trading API / Sell APIs, Render, Google APIs, etc.), read that platform's current official documentation for the calls and fields involved and build to it. If the docs conflict with the code or the prompt, don't guess; report it. In the report, list the doc pages checked (title + URL) and any conflicts.

## Hard rules
- Never merge, deploy, or push to main. Work on the branch you were given and open or update its PR. Only Kendall merges.
- Protected SKUs 3099-B1 and 3100-B1 are refused on every edit, photo, price, publish and revise path. Reuse an existing check; don't add a new list or new structure for them.
  - On eBay paths, use the server's `l2Protected(sku)` (it calls `packageRevisePolicy.isProtectedSku` in xrt-package-revise.js). It matches 3099, 3099-B1, 3100 and 3100-B1, and it is the check the /listings2 routes, Update on eBay and the old publish use.
  - `boxEditBlocked(record, sku)` is a separate, narrower check used only for local draft box recalculation. It matches only the exact strings 3099-B1 and 3100-B1, so don't rely on it for eBay paths.
  - Some modules keep their own copy (xrt-seller-ops.js `protectedItemSku`, xrt-condition-fix.js, xrt-text-revise.js). Wire a new path to one of these; don't write a new one.
- No live eBay listing changes without a confirm showing old -> new. Any action that can change several live listings shows "This will change N live eBay listings." first, with N from the real list, and the server refuses it without confirmed:true.
- Never call or download /api/backup.
- Don't remove, skip or weaken existing tests to get green. If a requested behavior change makes an old test wrong, list it as "changed on purpose" with the reason.
- Reuse existing mechanisms before adding new settings, lists or structure.

## Before you report: bug hunt (required)
- Review the full branch diff against main as a skeptical reviewer (a fresh read-only reviewer subagent is better).
- Run the app end to end, not just unit tests: start the server, use the changed pages and workflows in the browser tests, and check what the user actually sees.
- Parse-check every inline page script you touched and load those pages in the browser tests with no console errors.
- For each changed button or route, trace click -> server response -> message shown for Yes, Cancel, success, error and empty results. Watch for double-parsed responses (e.g. .json() twice), wrong alerts, missing awaits, unhandled rejections, wrong counts.
- Check every path that touches eBay against the official docs, and confirm 3099-B1 and 3100-B1 are refused everywhere.
- Fix what you find, add a test for each fix, rerun all suites.

## Report
Items table; docs checked + conflicts; changes; bug-hunt list (file:line + test) or "none found"; test counts per suite; existing tests changed on purpose; CI link; commit hash; not merged; decisions; build start and end times (UTC).
