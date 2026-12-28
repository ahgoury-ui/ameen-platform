# 0102 — The widget and the consoles are tested in a real browser

Date: 2026-12-28. Work package: WP14, part A2.

**Context.** The screens had tests of their logic and none that saw a page. What a person meets (a word cut off, a table over its neighbour, a keyboard that goes nowhere, Arabic from left to right) is made by the browser and shows in no unit test.

**Decision.** `npm run test:browser` starts the demo server and drives an installed Chrome, Edge or Chromium through sign-in, wizard, knowledge, comparing, models and the widget, in English and in Arabic. It is a stage of `npm run verify`, and a job of its own in GitHub.

- **No new dependency.** The browser is spoken to in its own debugging protocol over the WebSocket that Node has. What the tests need of it (open, find, click, type, ask, picture) is a few hundred lines in `tools/browser`. Playwright or Puppeteer would bring a package that follows the browsers' versions and wants to download one, and this repository runs no install script.
- **As a person does it.** A thing is found by its role and its name and pressed by a real mouse or key event at a place where nothing covers it. A button without a name, or one behind another box, fails the test.
- **Every page is looked at**, in English and Arabic, wide and in part as narrow as a phone: text cut off, overlapping or torn apart, a page wider than its window, buttons too small to press, wrong direction, fields without a name, ids given twice, "undefined". Every error in the browser's console, every failed request and every breach of the content security policy fails the test too. The rules have a test of their own with planted faults, because a rule that finds nothing looks like a page without faults.
- **Rules and not pictures to compare.** Fonts differ between machines, so stored pictures would differ on each and be accepted unread. `BROWSER_PICTURES` keeps pictures for a person to look at.
- **SKIP is not PASS.** Without a browser the stage says `SKIP  browser: nothing was tested`. `REQUIRE_BROWSER=1` makes that a failure, and GitHub sets it.
- **The browser is started with an empty profile** in the temporary directory, ended by its own process and removed. It never touches the profile of whoever runs the tests.
- **`--no-sandbox` in CI on Linux only.** The runner offers no user namespaces to it, and it opens only pages of this test.

**Found by it.** Chrome does not let a frame from another site take the keyboard by itself, so the page that opens the chat now hands it over. A browser test holds this; no other could.

**Limits.** Chrome and its relatives only: not Firefox, not Safari, no phone. No screen reader is run; names, roles and the place of the keyboard are checked, and a person still has to listen. After a click, a field has five seconds to get the keyboard, because a slow machine needs time to give it to a frame; a field that loses it for a moment and has it again is therefore not noticed. The rules judge layout and not beauty, nor whether the Arabic reads well. The reader of pictures is a stand-in here, because the real one needs its models; its own tests are elsewhere. The model is the mock one. A run that is killed can leave its browser running without a window, and its empty profile (`ameen-browser-*`) in the temporary directory.
