# T-663 — Stop blaming the internet for every error (C-13 / DEF-997, DEF-973)

Status: SPEC (BOSS, 11 Dec 2026). Replaces the 9 Dec stub (kept at specs/research/663-stub-2026-12-09.md).
No migration. No new capability. Build after T-687 S5-S14 (Ian's order, 10 Dec q1). Sonnet builder.
Two slices, one PR each.

## The problem, in one line
A screen that calls a server action and gets anything but a result back shows
"That did not send. Check the internet and try again." — for a crash, an expired session,
an out-of-date page, a deadlock, a timeout. Staff then fix their Wi-Fi instead of telling a manager.

## What is already right (do NOT rebuild)
- Server side: `apps/erp/src/lib/constraint-messages.ts` `errorMessage(err)` already turns refusals
  (`RefusalError`, `packages/db/src/refusal.ts`), mapped constraints and P0001 text into sentences, and logs
  raw database errors. Actions that return `{ ok: false, error }` are fine.
- `apps/erp/src/lib/stale-action.ts`: `isStaleActionError` + `STALE_ACTION_SENTENCE` (page from before a deploy).
- POS outbox refusals are already told on every tab (T-527, `PosShell.tsx`). The 30 Nov audit's
  "postJson + send-queue banner" slice is OBSOLETE: `postJson` no longer exists. Do not recreate it.

## Census (origin/main, 11 Dec)
- The masking sites are `catch` arms that set `NO_CONNECTION` (or similar) whatever failed:
  pos/_kitchen/Kitchen.tsx, _kitchen/RecentlyServed.tsx, _orders/ApprovalQueue.tsx (receives `online`, ignores it),
  _refills/ChangeSheet.tsx, _refills/PhoneAddons.tsx, _refills/RefillSheet.tsx, _refills/Refills.tsx,
  _till/ConvertSection.tsx, _till/TillPanel.tsx, receipts/{WalletChecks,RefundReceipt,ReceiptTable,CorrectPayment}.tsx,
  _reservations/Reservations.tsx:189, _lobby/{Lobby,ClaimDialog,BirthdayPrompt}.tsx + _lobby/seat.ts:73, clock/page.tsx:202.
  The builder re-greps (`catch` after an awaited `*Action(`, and /internet|did not send|did not save/i); the list is a floor.
- Leave alone: wording that is TRUE because it is shown from an `online` flag, not from a catch
  (`KITCHEN_OFFLINE_NOTE`, `REFILLS_PHONE_OFFLINE_NOTE`, `HEADS_*_OFFLINE`, `SEAT_NEEDS_INTERNET`, `LOBBY_NEEDS_INTERNET`
  when `!online`, the "has not loaded its price list / store list yet" banners, `reservations/logic.ts` manager line).

## Rulings
R1. ONE client helper, new file `apps/erp/src/lib/action-failure.ts`:
`export function actionFailureSentence(err: unknown, online?: boolean): string`. First match wins:
1. `isStaleActionError(err)` -> `STALE_ACTION_SENTENCE`.
2. Offline: `online === false`, or `navigator.onLine === false`, or a fetch-level failure
   (`TypeError` whose message matches /fetch|network|load failed/i) -> `OFFLINE_SENTENCE` =
   'That did not send. Check the internet and try again.'
3. Anything else -> `SERVER_FAILED_SENTENCE` =
   'Something went wrong on our side. Try again; if it keeps happening, tell a manager.'
The sentences are exported constants; no screen keeps its own copy. The helper calls
`console.error('[action failed]', err)` once. Screens that hold an `online` value pass it.
The existing PhoneAddons/RefillSheet inline test (`e.message` unless /fetch|network/) is replaced by the helper:
a thrown error's raw message is NOT shown (production masks it anyway; in dev it can leak SQL).

R2. Expired session / navigation. Before writing code, read `node_modules/next/dist/docs` on Server Actions with
`redirect()` called from a client component, and write in the task doc (one paragraph) what the awaited
promise does on this Next version when the action redirects to sign-in. Then:
- a thrown Next control-flow error (redirect / notFound) is re-thrown, never shown (use `unstable_rethrow`
  from 'next/navigation' if the docs say it works on the client; else match `digest` starting 'NEXT_REDIRECT' / 'NEXT_HTTP_ERROR_FALLBACK');
- a result that is `undefined` (navigation under way) is not an error: export `isNavigating(result)`; the screen shows nothing.
A test for each.

R3. A refusal the action RETURNS (`{ ok: false, error }`) is shown exactly as today. Unchanged everywhere.

R4. (S2) An action that can THROW past its own catch is the real cause behind R1 step 3. Every exported action in
`apps/erp/src/app/pos/**/actions.ts` ends in the house pattern
`try { ... } catch (err) { rethrow Next control flow; return { ok: false, error: errorMessage(err) } }`.
`pos/lobby/actions.ts` (16 exports, 3 catch sites) is the worst; kitchen, receipts, refills too. ERP (non-POS) actions
already follow it; the guard (R6) proves it for all `app/**/actions.ts`, with a named allow-list for actions whose
result type has no error arm (each with a one-line reason).

R5. (S2) Always log. A server-side catch that turns a non-database error into a sentence logs it first:
`logger.error({ err }, '<action name> failed')` (database errors are already logged inside `errorMessage`).
No silent catches: `catch {}` / `catch { /* comment */ }` without a log line is refused by the guard (R6), except a
named allow-list of at most 5, each with a one-line reason.

R6. Guards (unit tests, in the style of the no-arrows guard):
- S1 `apps/erp/tests/t663-no-internet-blame.test.ts`: /check (the|your) internet/i appears in `apps/erp/src` only in
  `lib/action-failure.ts` and the named offline-flag constants above (allow-list by file + constant name).
- S1 `apps/erp/tests/t663-action-catch.test.ts`: every `catch` arm / `.catch(` that follows an awaited `*Action(` call in a
  `.tsx` under `apps/erp/src/app` calls `actionFailureSentence`. Baseline 0 after S1.
- S2 `tests/unit/t663-silent-catch.test.ts`: R4 + R5 scan over `packages/*/src` and `apps/erp/src/app/**/actions.ts`;
  baseline = count after S2's fixes, ratchet down only.

R7. (S2) Database error classes inside `errorMessage` step 4 (raw still logged), replacing `DATABASE_ERROR_FALLBACK` only for:
- `40001`, `40P01` -> 'Someone else changed this at the same moment. Try again.'
- `57014` -> 'That took too long and was stopped. Try again; if it keeps happening, tell a manager.'
- SQLSTATE class `08`, and `57P01`, `57P02`, `57P03` -> 'The server lost its database connection. Try again in a minute.'
- `42501` -> 'You are not allowed to change that here.'
Everything else keeps `DATABASE_ERROR_FALLBACK`. One table test row per code. Mapped constraints and P0001 keep winning (steps 1-3 unchanged).

R8. (S2) DEF-973, Meta secret that cannot be opened -> silent 401. `openWebhookSecrets`
(`packages/domain/src/social/channels.ts`, the empty `catch` ~L251) logs
`logger.warn({ channelId }, 'social: channel secret unreadable')` (channel id only; never org data or ciphertext) and returns
the unreadable channel ids next to the map, so the T-664 webhook-health panel on /settings/social shows
"This page's saved secret cannot be read. Reconnect the page." Test: bad ciphertext -> warn line + panel outcome.

## Slices
- S1 (client, UI only): R1, R2, R3, first two R6 guards; sweep every masking catch. Screenshots 390 + 1280 of Kitchen,
  ChangeSheet and one receipts dialog forced into each branch (offline, server failed, stale) — throwaway _test DB,
  seed pattern `shareat-coord/reports/screenshot-seed-pattern.ts.txt`.
- S2 (server): R4, R5, third R6 guard, R7, R8.

## Mutants (each must fail a test, then be restored)
helper returns the offline sentence for a thrown non-network error; helper ignores `online === false`; a stale-action
error gets the generic sentence; a redirect is shown as an error; an `undefined` result is shown as an error; one POS action
left without its catch passes the S2 guard; `40001` falls through to the generic fallback; an unreadable secret is silent.

## Defects
Register DEF-997 (C-13) and DEF-973 in `docs/DEFECTS-REGISTER.md`, "fixed by T-663 S1" / "S2". The rest of the 30 Nov
reserved range (DEF-965..DEF-1008) was never written into the repo: do not invent entries; BOSS frees the range at wrap-up.

## Gates
Typecheck the whole repo; unit suite; integration packages/domain + apps/erp; the guards; mutants killed. CI is the merge gate.

## Done means
One PR per slice, CI green, Sonnet audit MERGE-OK. After S1 merges, BOSS drops the "interim internet rule" line from briefs
(the guard enforces it instead).

## R9 (BOSS, 12 Dec, Ian's speed plan via ADVISOR): instant feedback on every button
Every button that runs a server action shows a pending state at once (disabled, "Saving..." style label or spinner per the kit's existing pending pattern) and cannot be pressed twice while pending. Same sweep as R1 over action callers; a guard test lists any form/button that calls an action without the kit's pending wiring. Reuse the kit (`useAnswer`, Button `pending`/`disabled`); do not add a second pattern.

## Build notes (S1, builder, 16 Dec)

### R2 - what the awaited promise does when an action redirects (Next 16.3.2, read in `node_modules/next/dist`)
`next/dist/docs/01-app/02-guides/server-actions.md` says a redirect "navigates the router". The client reducer (`client/components/router-reducer/reducers/server-action-reducer.js`, ~L241-258) does not resolve the
awaited promise with the redirect: it REJECTS it with a redirect error (`createRedirectErrorForAction`, digest `NEXT_REDIRECT;...`) so the `RedirectBoundary` handles it, and starts the navigation itself. So in a `catch` the
redirect arrives as an ordinary thrown error and must pass straight through. `unstable_rethrow` exists for the browser (`client/components/unstable-rethrow.browser.js`, it checks the same digest), but dozens of screen tests mock
`next/navigation` without it, so the helper matches the documented digest prefix instead (`lib/next-control-flow.ts`: `NEXT_REDIRECT`, `NEXT_HTTP_ERROR_FALLBACK`). Where an action's `actionResult` is undefined (an internal redirect with no
result) the awaited value is `undefined`: `isNavigating(r)` is checked right after each converted await and the screen shows nothing.

### Census 16 Dec (origin/main 00d32e9f1), vs the 11 Dec list
Masking catches that blamed the internet, before: Kitchen (3), RecentlyServed, ApprovalQueue (2), ChangeSheet (2), PhoneAddons (2), RefillSheet, Refills, ConvertSection (2), TillPanel, CorrectPayment, ReceiptTable (2), RefundReceipt,
WalletChecks, Reservations, Lobby `act`, ClaimDialog, BirthdayPrompt (2), `seat.ts` tryLink, `clock/page.tsx` pairing = 29 catch arms. NEW since 11 Dec, not on the spec list: Orders.tsx (unlock / correct heads, 2), TableCodeDialog (2),
TickTable (own `offlineOrFailedSentence`), UploadForm, EmailSignInForm + TerminalSignInForm ("Could not reach the server"), EditDialog + InlineCell ("That did not save"), AskErpLauncher ("check the connection"), ReceiptTable reprint. After: 0.
Left alone on purpose (not a catch after an action, or true by an `online` flag): `line-approval.ts` APPROVAL_UNREACHABLE (a fetch wrapper that never throws, says "could not reach the server"), Lobby/Orders/PaymentPanel
`e.message` catches around local event builders, TemplateEditor ("This could not be saved"), and every `*_NEEDS_INTERNET` / `*_OFFLINE` constant shown from an `online` flag.

## Build notes (S2, builder, 16 Dec)
- R4: the five `pos/**/actions.ts` files (35 exports) now put the store lookup and the pairing read INSIDE the `try`, and end in `catch (err) { return { ok: false, error: actionErrorMessage(err, '<name>') } }`
  (Lobby's 16 exports through `atStore`, Table code through `run`; the guard follows a call to a file-local wrapper). `actionErrorMessage` (constraint-messages.ts) re-throws a Next redirect, logs
  `<name> failed` for an error that is neither a refusal nor a database error, then `errorMessage`. `requireActor` stays outside: it redirects, nothing to catch.
- R5: logged (were silent): ap/index.ts, commissary/catalogue.ts, social/drafter.ts, social/channels.ts (R8), and the ReceiptTable client reprint. Allow-list (5, reasons in the guard): privacy.ts, v1-feed.ts, snapshot.ts,
  grab-payouts.ts, etl/run.ts. Baseline 4 left (platform probes in scripts: purge.ts x2 chmod, master-data/sheets.ts x2). The other `app/**/actions.ts` scan is a ratchet at 3 (actions with no `catch` at all).
- R7: table in `constraint-messages.ts` `databaseClassMessage`, one test row per code in `apps/erp/tests/t663-s2-database-classes.test.ts`.
- R8: `openWebhookSecrets` returns `{ secrets, unreadable }` + warn log (channel id only); `receiveWebhook` records `secret_unreadable`; the T-664 panel text is "This page's saved secret cannot be read. Reconnect the page."

## Build notes (R9, builder, 16 Dec)
- The spec's names are not kit exports: `useAnswer` is three private copies in `app/menu/*Controls.tsx` and `Button` has no `pending` prop. The kit's real pending pattern is `SubmitButton` (`useFormStatus`); R9 reuses it, no second pattern.
- `SubmitButton` now takes any `ButtonVariant`, `name`, `value`, `aria-label`, and children as words (a string or strings side by side: `Pay {name}`). `ConfirmDestructive`'s confirming press is a `SubmitButton` ("Working…"); `Switch` reads the form status (so it is now a client component); `EditableRecord`'s Save is `RecordSave` (form status). Together these cover about 80 delete/retire forms and every record Save.
- A codemod turned every `<Button type="submit">` inside a `<form action={fn}>` / `<CheckedForm action={fn}>` into `<SubmitButton>` (about 280 buttons in 130 files); 4 raw `<button type="submit">` (balance-sheet x3, PinSignInPanel) and SalesDayForm's Save were converted by hand. While pending, a Delete/Post/Pay button now says "Saving…" (or "Working…" for the confirming press) because that is the kit's default; pass `pendingLabel` to change it.
- Left without a pending state, named in `apps/erp/tests/t663-pending-wiring.test.ts` with a reason each: the `formAction` button (items/page.tsx), three Receive buttons that sit outside their form (`form="..."`: commissary order, delivery, trade order; `useFormStatus` cannot see a button outside its form), customers/page.tsx Confirm and settings/expense-categories Retire/Reinstate (their measured size / ACTION_LINK use is pinned by `action-link-sweep`), one hidden drag-reorder form (ai-hub). Client files that await an action keep their own busy flag, or are named with a proof (Kitchen is optimistic: the line leaves the board at once and a ref refuses a second press).
- The `onSubmit` forms (sign-in, clock, imports) already bind `disabled={busy|pending}`; the guard's third part reads that. Limits of the guard: part 3 passes a file on one busy-bound control; a raw `<button type="submit">` next to a `SubmitButton` passes.
- Census: `touch-target-baseline.json` total went 2210 -> 1924 (the converted buttons are no longer plain `<Button>` candidates; `SubmitButton` renders the same kit `Button`, min-h-11). Written with `CENSUS_WRITE=1` on `action-link-sweep` only. Needs BOSS's nod.
