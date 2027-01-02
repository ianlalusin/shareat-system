# T-805: the table's QR prints by itself when a table starts, with a short link; no flavour on the receipt

**Status:** spec, 1 Jan 2027 (BOSS). Migration **0378**. Builder: Sonnet. Auditor: Sonnet (schema, printing beside a sale, the diner join link).
**Ian, 1 Jan 2027 (from the Printer page):** "add a settings for printer to auto print. after every session start it must print the customer qr like v1". Then: "take out the flavor from the receipt its not needed".

## What v1 does (goal)
Starting a session on v1 makes the table's code and prints a slip by itself, once: "Welcome,", the table, "Scan the QR code or go to", the web address, "and enter this PIN to access our smart refilling system.", the QR, the code in big letters, the store's name. It waits at most 6 seconds for the link. A reprint is by button. No switch. v1 skips sessions with no package; **v2 prints for every dine-in table** (Ian: "every session start").

## What v2 already has (reuse, build nothing twice)
- The code and signed link: `tableCodeAction` (`apps/erp/src/app/pos/table-code/actions.ts`) gives `code`, `joinUrl`, `tableLabel`, `storeName`; asking twice gives the same code.
- The tablet app already holds v1's print method `printPinSlip` (`ThermalPrinterPlugin.java`, in every build of the app): top text, QR, bottom text. `**` at the start of a line = bold; a line of exactly 6 capitals/digits = the big code. **No new app build. Do not touch `apps/pos-shell`.**
- "Print slip" in `TableCodeDialog.tsx` prints words only, no QR.
- Per cash register: `pos_terminals.receipt_copies`, `auto_print_receipt`, saved by `setTerminalPrinter` (needs `pair_pos_tablet`, audited), edited in Settings > Tablets > Edit, sent to the tablet in the snapshot's store part.

## Slice 1: the setting
1. Migration 0378: `pos_terminals.auto_print_table_code boolean not null default true` (Ian: it must print). Schema, repo, snapshot, `SnapshotPaymentPart.store.autoPrintTableCode` (absent in an old cached snapshot = true).
2. `setTerminalPrinter` takes `autoPrintTableCode`; it and `receiptCopies` become optional (absent = leave as is), same authorization, same audit row with before and after, same "nothing changed, nothing written".
3. Settings > Tablets > Edit: a second switch beside "Print automatically at payment": **"Print table QR when a table starts"**. The older form in `admin/pos-tablets/TillsSection.tsx` too, if it still shows its print switch.
4. The POS **Printer** page (`/pos/printer`), which is where Ian asked for it: a short part "Print by itself" with two switches, **Receipt at payment** and **Table QR when a table starts**, for this tablet's own cash register. It reads and saves the SAME two columns (one setting, two doors), through `setTerminalPrinter`; the register comes from the tablet's pairing, never from the form. Someone without `pair_pos_tablet` at the store sees "On" or "Off" in words, with "A manager can change this." Not shown when the browser is no paired till. Offline: shown from the snapshot, not changeable, "Connect to change this."
   Saving one switch must not change the other or the copies.

## Slice 2: the slip, with its QR
1. `SavedPrinter`/plugin types in `apps/erp/src/lib/pos-print/native.ts` get `printPinSlip`; the bridge `window.ShareatPrinter` gets `printTableCode(slip)`. `qrMode: 'native'` as v1; `qrSize` = the largest whole number up to 8 where (modules + 8) x size fits the paper (384 dots on 58 mm, 576 on 80 mm), so squares are as big as they can be and a phone reads them fast; `qrModules` = the module count from `qrcode-generator` (level M, as on screen; centres the QR), `qrImageBase64: ''`, `paperWidthMm` from the saved printer, `encoding: 'CP437'`. Connect, print, disconnect in `finally`, like `printViaPlugin`.
2. One pure function makes the slip's words, tested. Above the QR: `Welcome,` / `**<table label>` / blank / `ORDER FROM YOUR PHONE` / `Scan the QR code or go to` / `**<HOST OF joinUrl, capitals>` / `and enter this code:`. Under it: blank / `<the code>` / blank / `Valid until <time>` / `- <store name>`. The address is read from `joinUrl`, never typed into the code. "Code", not "PIN" (a PIN is a staff passcode in v2); no word about refills (a table may have no package). Every line at most 32 characters, a longer table, host or store name is cut to fit. A table name that is exactly 6 capitals/digits gets "Table " in front, or the printer would print it as the big code.
   With slice 5's short link the QR is 33 modules: 264 dots at size 8, 328 with its white border, inside 384. Test it with a real-length link, and that a long address still fits (a smaller size, never cut).
3. No `joinUrl` (link not set up): the words-only slip of today prints (`slipLines`), no QR.
4. "Print slip" in the Table code window prints this same slip. In a browser it stays the print dialog with the words.
5. **One print job at a time.** A receipt, a kitchen ticket and a table slip can now be asked for together, and each job connects and disconnects the one printer, which would cut another job off. All jobs of the native path (`printViaPlugin` and the new one) go through one queue in `native.ts`; a failed job never blocks the next, a job that does not answer is given up after 60 seconds and prints nothing late, and each caller still gets its own result.

## Slice 3: printing by itself
1. Where: once, in the shell, where the server's answers arrive (`setResultsHandler` in `_shell/PosShell.tsx`), so every way of starting a table is covered without touching it: Seat a party, a lobby party, a reservation. The handler is a SINGLE slot: call the new function from INSIDE the existing handler, never register a second one (it would silently replace the refusal notices). When a `stand.opened` of this tablet comes back `applied` or `duplicate` (both mean the server holds the table; a resend after a lost answer is a `duplicate`), and the session is dine-in (not take-out; `conflict`, `quarantined` and `retry` print nothing): if the switch is on, ask `tableCodeAction`, then print. The logic lives in its own small module.
   Not while signed out, and not under an offline sign-in (events keep going out on the device cookie then, but this action needs the person's own session): nothing prints by itself. An answer that is a redirect (`isNavigating`) prints nothing and says nothing. Never log the code or the link.
2. Only inside the tablet app (the printer plugin is there). Never open a browser's print dialog by itself.
3. Once per table: remember the session id on the tablet (`getMeta`/`setMeta`, the last 200, as the outage print does) BEFORE printing. A resent answer, a reload, or a changed package or guest count never prints a second slip.
4. Started offline: the code needs the server, so it prints when the event is accepted. If the table was started more than 15 minutes before that, it does not print by itself (no burst of old slips); the Table code window prints it. A named constant with its reason.
5. It never holds up the cashier: the window closes as today, and the order is already saved. The link is not waited for longer than 6 seconds.
6. Silent when the diner app is off for the store or the company, or the table is already paid or voided (nothing to hand over). To tell that apart, the action's answer carries a plain marker (`noSlip`) for those refusals, not a comparison of sentences. Any other failure shows the shell's notice: the printer's own reason if there is one, then "The table QR did not print. Open Table code to print it."
7. No printer chosen in the app: the same notice with "No printer chosen yet. Open the Printer screen and pick one."

## Slice 4: no flavour on the receipt (own commit)
- The saved item name carries the chosen options at its end (`lineName` in `packages/domain/src/pos/order.ts`: `Item - size + Garlic, Spicy`, then maybe ` (up to N)` or ` (extra head)`; a guest added later makes a third shape, `Pkg + Garlic (up to 4) - extra head`, `order.ts` near line 499: handle all three). Take the FLAVOURS out of the customer's receipt: the one printed at payment, the screen receipt, a reprint, the office's copy and the refund slip.
- A flavour = an option whose group has the role `flavours`, or an old group matched by the existing `OLD_FLAVOUR_GROUP` pattern (`menu/flavours.ts`; share it, no copy). Sizes and every other option (paid extras) stay, and so does a flavour any store has ever priced: they explain the price.
- One pure helper in the domain, `receiptLineName(name, flavourNames)`: takes the flavours out of the trailing option list only, keeps the other options and the bracket at the end, and returns the name untouched when the list does not match (an option renamed since). An item whose own name holds " + " is not cut.
- The server works it out from the line's `option_value_ids` (retired options included) and sends it beside `name`: `getSessionBill` gives each line `receiptName`, the tablet's receipt view uses it (absent in a cached body = `name`); `receipt-paper.ts` and the refund slip use the same helper. Nothing saved changes: `receipt_lines.name`, the kitchen ticket, the outage ticket, the order list and the bill on the Pay screen keep the flavour.
- No new query per line: one read for all option ids of the bill.

## Slice 5: a shorter link in the QR (own commit; do this one BEFORE slice 2)
Ian, 1 Jan 2027: "see if we can shorted the url for faster read on qr". Today's link carries two long ids, a version, an expiry and a signature: 200 characters, 57 x 57 squares. The database already knows all of that from the table's 6-character code.
- New token: `<the 6-character code><8 characters of signature>`, 14 characters from `DINER_CODE_ALPHABET`. The signature = the first 40 bits of HMAC-SHA256 over `diner-join-qr2:<code>` with `DINER_JOIN_SECRET`, five bits a character. Compared in constant time. Link: `{DINER_BASE_URL}/join?t=<token>`, about 47 characters, 33 x 33 squares.
- The address stays `/join?t=`: no new page, and the in-app scanner, the lobby hand-off and the report scrubbing stay as they are.
- `joinUrlFor`, `signJoinToken`, `verifyJoinToken` change to this format; the old format is REMOVED, not kept beside it (nobody uses v2 live yet, a slip lives hours). `verifyJoinToken` returns the code or null, refuses anything that is not exactly 14 characters of the alphabet, never throws. `joinTableByQr` finds the LIVE code by its text (`findLiveCodeByText`) and goes through the same `admit`.
- Keep every protection: a link with a right signature is never refused for other people's wrong tries nor by the pause on typed codes; a forged one counts as a wrong try; the code's life, the closed table, the seat limit and the store's switches are still judged by the database in `admit`. The per-table limit key becomes the code (keyed, as now). A typed code still needs no signature and keeps its own limits.
- A new code ends the old one, so an old slip finds no live code: answer the existing "This table's code has ended. Ask your server for a new slip." Remove the "old QR" refusal only if nothing can reach it any more.
- Never log the token or the code. Update `docs/tasks/721-diner-table-join.md` rule 2, `docs/ops/README.md` if it describes the link, and the folder READMEs.
- The typed code alone already lets a phone in, so the QR gives nothing more than the slip itself does.

## Tests (first, each seen failing for the right reason)
- Setting: default on; a save changes only what it names; refused without `pair_pos_tablet`; one audit row; nothing written when the same; the Printer page's switch and the Settings switch read the same value; a cashier sees words, not a switch.
- Slip: 58 and 80 mm, no line over 32, the code alone on its line, the 6-capital table name, no link = words only; the plugin gets the exact values above; connect and disconnect once each.
- Queue: two jobs at the same moment run one after the other; the first failing does not stop the second.
- Auto: applied dine-in prints once; a `duplicate` answer after a lost one prints once; one batch with a refused event AND an opened table gives both the notice and the slip; take-out, switch off, `retry`/`conflict`/`quarantined`, signed out, offline sign-in, browser, the same answer twice, after a reload, older than 15 minutes: nothing; app off: silent; printer failure: the notice, and the order stays saved; lobby and reservation both print.
- Link: signs and verifies; every one-character change, a wrong length, lower case, the old format and another secret are refused; length and modules of a real-length link pinned (33); ended, reissued, closed, full and switched-off tables answer as before; a genuine link still joins while typed codes are paused; a forged one counts; the lobby hand-off link still opens.
- Receipt: flavour gone from payment, reprint, office copy, refund; size and a paid extra stay; bundle and extra head names; totals and the saved row identical; the kitchen ticket still has it.

## Out of scope
A darkness setting and v1's four QR print modes (v1's own default is used; add if the store's printer prints it badly); printing from a server's phone; the "Printer ready" label (asked separately).

## Not provable here
The paper itself: one real table start on the store's tablet and printer, and a phone scan of that QR.
