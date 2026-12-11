> **Status:** AWAITING AUDIT 11 Dec 2026 (code on branch feat/t698-admin-bypass, not merged). Spec ready 10 Dec 2026 (BOSS). No migration. Bible §13 row 534.
> **Builder's findings:** (R3) `decision_reason` of a booked day is null today (only a rejection sets it; the review-shape CHECK allows a value on a booked line; `markUnbooked` clears it), so it carries `"[Admin bypass] <reason>"` with no migration. (R2) the difference is read from the in-transaction preview AFTER the sales correction; a refusal rolls the correction back. The modal cannot show that figure before booking, so it shows the file-vs-staff difference and says the books check ₱0.00 on booking. If no earlier day is open any more when the bypass runs, the day books as a normal approval and no reason or out-of-order audit is kept.

# T-698 — "Admin bypass": book a later channel-settlement day before earlier days are decided

## Ian's words (10 Dec 2026, ERP-UI-UX-BATCH-INSTRUCTIONS.md item 1b)
Admin-only bypass, visible label exactly **"Admin bypass"**, lets an administrator book a later day while earlier days of the channel are still undecided. Written reason, saved, shown to the owner (same discipline as the salary-advance "why go past a limit" override). Audited. Follow POSTING-PATTERNS.md.

## Facts (origin/main 2e7bbd32; specs/research/698-settlement-admin-bypass.md — re-check lines)
- Block: domain settlement-intake/day-checks.ts ~153, code `earlier_day_open`; counts repo settlement-intake.ts ~564/574; re-checked inside the approve transaction approve.ts ~54-57. Refusal: "An earlier day of this channel has not been booked or rejected yet. Decide the earlier days first." Screen label words.ts ~53 "Waiting for earlier days".
- WHY it exists (design doc channel-settlement-upload.md ~101, Decision 9): the settlement clears against the channel's WHOLE 1220 balance (`outstanding`, channel-settlements/index.ts ~407-415), so booking out of order can put a gap on the wrong day, as a silent gain/loss on 7100 (POSTING-PATTERNS.md ~1360-1383). Order never changes per-line amounts (fees, money banked, the period-charge carrier day).
- Booking = approveDay (approve.ts ~34): blockers, correctPlatformSales, preview, recordChannelSettlement, markBooked.
- `override_period_lock`: org scope, super ✅ admin ✅ manager ✗ staff ✗ — the only admin-only override.
- Salary-advance pattern: salary_advances.override_reason (≥ 8 chars), shown "Went past a limit: <reason>", audit `salary_advance.override` with after.reason.
- Existing reason column on the staged day: settlement_day_lines.decision_reason (~184).

## Rulings (BOSS, 10 Dec)
R1. **Capability: reuse `override_period_lock`** (admin + super only, already the "admin overrides an ordering/period rule" capability). No new capability, so no matrix row; add the T-698 use to its matrix note.
R2. **Safety rule (keeps Decision 9's purpose; Ian confirmed 10 Dec: "keep the ₱0 limit"):** the bypass skips ONLY the `earlier_day_open` blocker, and only when the day BALANCES on its own: after its own correction, the preview's settlement difference for this day is exactly zero (money compare via @shareat/core/money, never Number()). A non-zero difference → refuse: "This day does not balance on its own (difference ₱X). Booking it before the earlier days would put that gap on the wrong day. Decide the earlier days first." Every other blocker still applies (missing file, rejected, etc.).
R3. **Reason:** required, trimmed, ≥ 8 chars ("Give a reason of at least 8 characters."). Stored in the EXISTING `settlement_day_lines.decision_reason` as `"[Admin bypass] " + reason` (no migration). If that column already holds a value for booked days in the current code path, keep it and append " · [Admin bypass] …" — read the code first and say which.
R4. **Shown to the owner:** on the review page and in the day detail, a booked day booked by bypass shows "Booked before earlier days: <reason> — <admin name>, <date>" (muted line, like the salary-advance one).
R5. **Audit:** new catalogue action `settlement_day.booked_out_of_order` (category 'money', severity 'high', scope 'store' if the day has a store else 'org', entity 'settlement_day_lines', task 'T-698'; after = {reason, skippedEarlierDayIds, differenceZero: true}) written in the SAME transaction as the booking, alongside the normal booking audit. Bump catalogue ceilings in BOTH t402 and t453.
R6. **Posting:** unchanged — the existing recordChannelSettlement path; no new posting pattern. Add one POSTING-PATTERNS.md example "channel_settlement.admin_bypass_balanced_day" (same lines as channelsettlement.plain, with a note that the bypass is allowed only at zero difference) so the rule is looked up, not re-decided. Verify against real Postgres in the integration test (journal lines asserted).
R7. **UI:** on a day blocked ONLY by `earlier_day_open`, a viewer holding override_period_lock sees a secondary button "Admin bypass" next to the normal (disabled) Book. It opens a FormModal (T-691 action row) with: the earlier undecided days listed (date + state), the day's difference (must read ₱0.00), the Reason field (FormGrid size L), primary "Book this day now". Hidden for everyone else — and the domain re-checks (hiding is never the control).
R8. **Domain shape:** `approveDay(tx, actor, {…, adminBypass?: {reason}})`. When adminBypass is set: authorize override_period_lock first; compute blockers; refuse if any blocker other than earlier_day_open; refuse per R2 if the difference ≠ 0; then the normal booking + R3 + R5. Without adminBypass behaviour is byte-for-byte today's.

## Tests (each red without its fix; list mutants)
1. Manager / staff with a direct POST adminBypass → refused (override_period_lock ✗ fires); admin and super allowed.
2. Day blocked by earlier_day_open AND another blocker → bypass refused with the other blocker's text.
3. Non-zero difference → refused with R2 text; nothing written (no journal, no markBooked, no audit).
4. Zero difference → booked; journal lines = channelsettlement.plain shape; decision_reason has the "[Admin bypass] " prefix; one settlement_day.booked_out_of_order audit with skippedEarlierDayIds.
5. Reason < 8 → refused.
6. Afterwards the earlier days book normally and their own gaps land on their own days (the bypassed day's balance is unaffected).
7. Without adminBypass the old refusal text is unchanged (existing t511 tests stay green, unedited).
8. Screen: button shown only to override_period_lock holders and only for an earlier_day_open-only block; modal lists the earlier days.
Mutants (minimum): authorize skipped; difference check skipped; other blockers also skipped; audit row dropped; reason not saved; bypass path used when adminBypass absent.

## Gates and Done
tsc -p apps/erp (+ temp tsconfig); FULL unit; census write; guards; integration: packages/domain settlement-intake + channel-settlements groups and apps/erp channel-settlements tests on a fresh _test DB. Screenshots 1280 + 390: the blocked day with "Admin bypass", the modal, the booked day showing the reason. Bible §13 row: next free at build time (BOSS rulings above, Ian's 10 Dec words). Branch feat/t698-admin-bypass; copy this spec into docs/tasks/698-settlement-admin-bypass.md; bundle; ≤ 10-line report.

## Out of scope
Bypassing any other blocker; booking a day that does not balance; changing how the gap is computed; a new reason column (only if R3's read shows decision_reason cannot carry it — then STOP and report for a migration number).
