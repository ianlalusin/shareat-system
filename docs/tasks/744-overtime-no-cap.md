# T-744 — Pay the overtime the manager files (no clock cap)

> **Status:** live — T-744 #593, T-744b #598, T-744c #599, 19 Dec 2026 (bible rows 564, 566).

**Ruling — Ian, 19 Dec 2026 (option 1A):** overtime a manager files by hand, with a reason (T-743), is paid
**in full**, even when it is more than the clock shows (errands, off-site work). The clock's minutes
(`attendance_days.pendingOtMinutes`) are only a hint. No old no-reason overtime rows exist in v2, so there is no
backfill. No migration. No new capability.

## Change

1. `packages/domain/src/payroll/index.ts` — `otMinutes` is `d.approvedOtMinutes ?? 0` (was `Math.min(approved, pending)`).
   `unapprovedOtMinutes` keeps `max(0, pending - approved)`: it is a "the clock showed more than was filed" count,
   shown on the pay-run preview, and no money reads it. The banner wording now says so.
2. `packages/domain/src/attendance/adjustments.ts` + `field-rules/attendance.ts` — `overtime_approved` minutes are
   0..720 (12 hours; Ian 19 Dec: fixed, not a business setting). Over it: "Overtime can be at most 12 hours in one day."
   Audit NIT N2: with 0 minutes the reason is stored `null` unless a trimmed non-empty one was given (then trimmed, capped at 200).
   Audit NIT N3: the reason is required only when minutes > 0 — the rule marks it `optional` (a rule cannot see the other box) and the
   domain refuses a blank/short reason above 0 with the T-743 sentence.
3. `apps/erp/src/app/attendance/[dayId]/page.tsx` — the Overtime card shows on every attended day. With no clock overtime: heading
   "Overtime", hint "Clock shows no time past the shift. File errand or off-site time here with a reason."
4. `apps/erp/src/app/attendance/page.tsx` — the list shows filed minutes even when the clock showed none.
   `apps/erp/src/app/payroll/page.tsx` — banner no longer says the overtime is "awaiting approval"; it says it is on the clock and not filed.

## Tests

- `packages/domain/tests/integration/payroll.test.ts` — filed 120 vs clock 30 pays 120; filed 60 vs clock 0 pays 60; nobody decided pays 0.
  Two tests that asserted the cap were rewritten (names say T-744 / no cap).
- `packages/domain/tests/integration/attendance-review.test.ts` — 721 refused with the sentence, 720 ok; 0 with "  " stores null; 0 with " x " stores "x";
  OT filed on a day whose clock shows none.

## T-744b — no overtime filing on slicer days (Ian, 19 Dec 2026, ruling 1A)

Slicers earn NO overtime. Payroll already never paid it on a slicer day (`regularDays = workedAs !== 'slicer'`); filing now matches:
`recordAdjustment` refuses an `overtime_approved` above 0 on a day whose effective `workedAs` is `slicer` — "Slicer days do not earn overtime."
(0 stays allowed so a stale filing can be cleared). The ERP day page shows that one line instead of the Overtime form.
The 720-minute (12-hour) daily ceiling stays a fixed constant — **Ian 19 Dec: fixed, not a business setting.**
Tests: `attendance-review.test.ts` (slicer day 60 refused, regular 60 ok, slicer 0 ok); ERP `attendance-day-overtime-slicer.test.tsx`.

## T-744c — changing a day to slicer clears its overtime filing (audit NIT on #595, 19 Dec 2026)

If overtime was filed first and the day was later changed to slicer (a `worked_as` decision), the live `overtime_approved` row stayed:
the `/attendance` roster still showed "Xh approved", the form was hidden so it could not be cleared, and switching back to regular revived it and it paid.

`recordAdjustment` now, when a `worked_as` decision sets `slicer` and the day has a live `overtime_approved` with minutes > 0, supersedes it **in the same
transaction** with an `overtime_approved` of 0, reason `Cleared: day changed to slicer.` (`SLICER_CLEARED_OT_REASON`), decided by the same manager/session — an
ordinary adjustment row, so the audit trail is the normal one and the 90 stays visible as superseded history. Switching back to regular does **not** revive it:
the 0 row is the live one. A slicer change on a day with no filing writes no overtime row.

Tests: `t635-s2-worked-as.test.ts` — 90 filed on a regular day → slicer → live OT 0 with that reason, history kept → regular → still 0; and slicer on a day with no OT writes none.
