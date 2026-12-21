# T-755 — POS events: who may be named, and which tablet may carry (audit S-04, DEF-1042)

**Status (21 Dec 2026):** S1 and S2 shipped, PR #610. **Earlier:** specced 19 Dec 2026 (BOSS); design reviewed and approved by AUDIT the same day, its four amendments are folded in below. **Model:** Sonnet builder.
**Migration:** none. **POS rule:** nothing a cashier sees or does changes in an honest flow (v1 parity, Ian 5 Dec).

## The gap (facts, origin/main)
- `/api/pos/events` is authenticated by the tablet's pairing cookie only (`apps/erp/src/app/api/pos/events/route.ts`). An event names its
  person in `personId`; nothing binds it to one sign-in (`apps/erp/src/lib/pos-device/types.ts:29-37`).
- `checkPerson` (`packages/domain/src/pos/inbox.ts`) accepts the name when `posV2Repo.hasPinSessionOnPairing`
  (`packages/db/src/repo/pos-v2.ts:1114-1139`) finds ANY PIN session of that person on that pairing issued in the 7 days before the event,
  unless it ended as `revoked`. A session that was signed out days ago still vouches. That width exists for the offline switch
  (`apps/erp/src/app/pos/_shell/offline-switch.ts`): an offline sign-in is checked on the tablet and the server never hears of it.
- A named manager self-approves: `gateLineAction` (`packages/domain/src/pos/line-approval.ts`) passes when the event's own person holds
  `approve_pos_correction`.
- A batch may say it was made on ANY pairing of the same store, live or revoked (`getPairingOfStore`, `pos-v2.ts:182`). So a live tablet B can
  post into tablet A's `(pairing, seq)` slots, and A's real events then conflict.

## Rulings (BOSS, security default; Ian or AUDIT may amend)
1. **Carry-over only from a replaced tablet, only by its successor.** A batch whose `madeOn` pairing differs from the cookie's pairing is
   accepted only when (a) the `madeOn` pairing is REVOKED, and (b) the cookie's pairing was created at or after that `revokedAt`.
   A browser's outbox only ever moves to a pairing made after its old one was given up (`pairPosTablet` revokes the held or replaced
   pairing in the same transaction), so honest carry-over always passes. Anything else answers the existing 409 `POS_PAIRING_MISMATCH`
   (events stay on the tablet), with a sentence a manager can act on when the origin is still live: remove or replace the old tablet entry.
   - Both timestamps must be the database's own `now()`; a pairing made in the same transaction as the revocation must pass (compare
     with `>=`, and prove it with a test that re-pairs in one transaction and then carries over). If either column is stamped by the app
     clock today, say so and stop: that is a ruling, not a builder's choice.
   - **Ruling 1a (BOSS, 19 Dec, after the S1 builder's finding).** `paired_at` is the database clock (column default); `revoked_at` was
     the app clock (`revoke()` in `packages/db/src/repo/pos-tablet-pairings.ts` set `new Date()`). `revoke()` now sets `sql\`now()\``, the
     house pattern (`repo/access.ts`). Both are then the transaction's start time, so a same-transaction replace gives equal stamps and `>=`
     passes. The column the rule reads is `paired_at` (there is no `created_at`). No tolerance is added. Known limit: a pairing revoked
     BEFORE this change carries an app-clock stamp a few milliseconds after its successor's `paired_at`, so a carry-over from it would be
     refused; a replaced tablet sends its queue as soon as it is paired, so none should be waiting.
   - **Ruling 1b: the quarantine replay keeps today's rule.** The successor rule guards what a tablet's cookie CLAIMS. A replay claims
     nothing: the row is already stored under the pairing it arrived on, the live pairing is looked up by the server, and a manager
     holding `approve_pos_correction` starts it. `replayQuarantined` is not changed; a test pins that a carried row still replays.
   - Every accepted carried batch keeps its `pos_events.carried_over` audit row (it exists today; a test must pin it).
   - **Known limit (AUDIT item 2):** the rule is tied to time, not to the device. A NEW tablet paired in that store after A was revoked
     can still carry into A's slots, for events dated before A's revocation. It is audited. Tying it to the exact predecessor needs a
     column and a migration and would refuse an honest re-pair of a tablet whose old entry was already removed, so it is not done here.
2. **A sign-out ends the vouching, unless the event says it was made under an offline sign-in.** New optional envelope field
   `offlineActor: true`, set by the shell for every event made while the acting person came from the offline switch.
   - Without the flag: a PIN session vouches only if it was not ended as `signed_out` before the event (keep the existing clock slack,
     `POS_SIGNIN_CLOCK_SLACK_MS`, on both sides; `superseded` and expired sessions still vouch, because a tablet that lost its connection
     keeps selling under them).
   - **Backdating (AUDIT item 1, must).** The event's time is chosen by the device, so an unflagged event can be dated just before the
     target's sign-out. Therefore: when an unflagged event is vouched only by a session that ended (`signed_out` or `superseded`) and the
     event REACHES the server more than `POS_SIGNIN_CLOCK_SLACK_MS` after that `ended_at`, it is still accepted, but it gets the same
     treatment as a flagged event: one audit row per batch and person, new action `pos_events.after_sign_out` (store, pairing, person,
     count, first and last seq, the session's end reason), and its own person never satisfies `gateLineAction`. Neither route is silent.
     For a quarantine replay, "reaches the server" is the moment the event first arrived, as `checkPerson` already takes it.
   - With the flag: today's 7-day rule stands, and the server (i) writes ONE audit row per batch and person, new action
     `pos_events.offline_actor` (store, pairing, person, count, first and last seq), and (ii) never lets that event's own person satisfy
     `gateLineAction` by holding `approve_pos_correction`: it needs the signed approval token, or falls to the existing offline path that
     writes `pos.line_action_unapproved`.
3. **Known limit, stated plainly.** Whoever can craft requests from the tablet can still set the flag and name someone who signed in there
   in the last 7 days. After this task that is always audited and never self-approving. Closing it fully needs a proof made from the PIN at
   the offline sign-in; that belongs with T-761 (the mirrored PIN verifier). Add: `// shortcut: offlineActor is a claim, not a proof; upgrade with T-761's verifier`.

## Slices (order matters: tablets hold queued events and a cached shell)
- **S1 (server only):** ruling 1. Tests beside `apps/erp/tests/integration/t563-pos-pairing-boundary.test.ts`: live other tablet refused
  (409, nothing stored, slots untouched); revoked origin + successor accepted; revoked origin + a tablet older than the revocation refused.
- **S2 (shell + server, records only, refuses nothing new):** the shell sets `offlineActor`; the parser accepts the optional boolean (an
  absent field is false; an old cached shell must keep working); the audit row; the `gateLineAction` change. First find where the shell
  builds an event and where the acting person comes from (`shareat_pos_offline_actor` in sessionStorage); report it. Tests beside
  `t525-pos-inbox` and `t576-line-action-pin`.
- **S3 (server enforcement of ruling 2's first bullet):** ships no sooner than 10 days after S2 is live (7-day window plus the 3-day clock
  allowance), so no honest event from a pre-S2 shell is still queued. One predicate in `hasPinSessionOnPairing`. Tests: signed out before
  the event = refused with the existing sentence; signed out after = accepted; superseded = accepted; flagged = accepted and audited;
  dated before a sign-out (or a supersede) but arriving after it, outside the slack = accepted, `pos_events.after_sign_out` written, and a
  line action in it is NOT self-approved; the same event arriving inside the slack = accepted with no audit row.
  BOSS schedules S3; the S2 builder does not build it.

## Every refusal test asserts
The person-facing sentence, that no `pos_events` row and no domain row was written, and the audit rows. Each new rule gets a fail-before
by mutation (remove the rule, the test goes red).

## Gates
`npx tsc --noEmit -p apps/erp`; the touched integration files plus `t525-pos-inbox`, `t563-pos-pairing-boundary`, `t576-line-action-pin`,
`t572-senior-id-scrub`; the shell's unit tests (`outbox.test.ts`, `outbox-pairing.test.ts`); audit catalogue ceilings (`t402-s1b`, `t453`).

## Done outputs
Per slice: branch `fix/t755-s<N>-…`, one commit, register row DEF-1042 (`fixed` only when S3 is live; until then `partly fixed`), the
fail-before lines, what was not run. AUDIT keeps S-04 open as "partly fixed, LOW residual" after S3 and closes it with T-761.
Not in scope: showing the two new audit actions on a store manager's attention list (follow-up T-762, so the rows are seen, not only stored); a PIN-derived proof (T-761), any change to the offline switch itself, any new setting.
