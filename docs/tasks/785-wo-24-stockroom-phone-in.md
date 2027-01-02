# WO-24 | T-785 S3 | The stockroom phone: In | GO | before 1 February
Ian, 23 Dec 2026: "an inventory staff will have a lightweight app for inventory in this app it has room selector and in out button. when in , user can add multiple items with qty then click confirm"; "im planning to station a dedicated phone for this purpose".
Goal: one small page, `/stockroom`, on a phone that belongs to the store. It is part of the ERP, opened from a home screen icon. No app to install or update.
Branch `feat/t785-s3-stockroom-phone`, after WO-23 is merged. Migration for the switch: next free number (0365 expected).

## The phone
1. Linked once by QR like a tablet (T-766), in the same list, with a third switch **Stockroom** beside POS and Clock. Reuse the link, the cookie and the 30-day rule.
2. Signing in is Employee ID and PIN, with the lockout rules that exist. The person needs **Put goods in a room** at that store.
3. A session made on this phone opens `/stockroom` only; every other address goes back to it. The server decides, not the menu.
4. After 5 minutes without a tap it asks for the PIN again. Typed counts stay on the screen for the same person and are cleared for another.
5. A web app manifest and icon, so "Add to home screen" opens it full screen.

## The page
1. Top: the store's name, the person, **Sign out**. Then the room (remembered on this phone), then **In** and **Out**. Out is hidden until WO-25.
2. **In**: the items now waiting, name only, oldest first, each with an empty number box and its unit. No recorded number, and no hint of one.
3. Search adds an item that is not in the list (use WO-21's Combobox). It is saved as "Not on any delivery".
4. **Confirm** sends every filled line for the chosen room. Blank lines are left waiting. The confirm window repeats room, items and typed numbers.
5. The answer is per item, in the words of WO-23: done, **Count again**, or **More to come**. Lines that matched are finished even if another did not.
6. No connection: say so, keep what was typed, and let the person press Confirm again. The request id makes that safe. Say "check the internet" only when the phone is offline.
7. Big targets (at least 48px), number keyboard, one hand, readable in a dim room. Compact. Buttons of one or two words, no arrows. Follow the design-checklist skill, parts A and B.

Not: barcode, offline, counting, prices or costs anywhere on this phone.

Tests first: the switch off refuses sign-in and ends the session; a session from the phone cannot open another page or call another action; no cost and no recorded number in the page source; a lost reply then Confirm moves once; the other person never sees the first one's numbers.
Browser proof at 360 and 412 wide: a match, a short count, more to come, an extra, no connection. Then Ian's test on the real phone.
Also update: tablets page and README, kit ledgers, t687, t691, touch-target, SMOKETEST.

## Done, 26 Dec 2026
PR #702, 23820cddb, migration 0365. Also here: the third count of an item is final whatever the number (BOSS ruling; Ian may overrule), and the Waiting list shows "3 tries".
Rulings on the builder's questions: the button reads "More coming" (two-word rule) and shows on a low count only, as WO-23's table says; the three tries stay per person; after 5 idle minutes the phone stays on /stockroom until Sign out.
Owed: Ian's test on a real phone with "Add to home screen". Open: DEF-1097.
