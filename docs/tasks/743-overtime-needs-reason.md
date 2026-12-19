# T-743 — Overtime pays only when filed by hand with a reason

> **Status:** live — PR #592 (050bd714f), 18 Dec 2026 (bible row 563).

**Rule (Ian, 18 Dec 2026):** overtime is paid ONLY when a manager files it by hand with a written reason. Overtime the system computes on its own never pays.

## What changed
- `recordAdjustment`: `overtime_approved` with minutes above 0 needs a reason, trimmed, 5 to 200 characters. Refusal sentence: "Write why this overtime is paid, for example the errand or task." The trimmed reason is stored. 0 ("none paid") needs none. The reason is a rule (`ATTENDANCE_OVERTIME_RULES.reason`) beside the minutes rule, so the form and the server say the same thing.
- `/attendance/[dayId]` overtime form: required Reason field; the minutes box is no longer pre-filled with the clock's pending minutes; the pending minutes are a hint ("Clock shows N min past the shift. Not paid unless you file it here."); flash "Overtime filed. Paid by the next run."; the filed reason shows on the card (`DayReviewDetail.overtimeReason`).
- Existing tests that filed overtime without a reason now pass one. New tests: domain (refused: none, blank, short, 201 chars; 0 accepted; stored trimmed; supersede) and an ERP DOM test of the form.

## Left as-is, pending Ian
The payroll cap `min(approved, pending)` is untouched (`packages/domain/src/payroll`).

## Known edge
The form requires a reason even for 0 ("none paid"); the domain does not. Say if 0 should not need one on the screen either.

## Follow-up
A DB CHECK that `reason` is present when `kind = 'overtime_approved'` and `approved_ot_minutes > 0`, in a later migration (none in this slice).
