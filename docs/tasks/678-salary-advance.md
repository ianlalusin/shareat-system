# T-678 — Salary advance: cashier asks, manager approves, cash out, payroll takes it back

Ian, 4 Dec 2026: "cashier must have access to cash request, salary adcance, expense, receipts, deliveries on erp" → "yes write
salary advance as a task".

## What exists (origin/main 2243d69, research 4 Dec)
- Cash requests, expenses (+ receipt upload), deliveries, receipt confirmation: already in the Cashier position defaults
  (`CANONICAL_POSITION_DEFAULTS.Cashier`, packages/domain/src/people/position-defaults.ts:85-108; migration 0152 backfill). No work.
- Salary advance: NO screen and NO capability. The receivable (account 1230) and payroll's automatic recovery exist
  (packages/domain/src/payroll/index.ts:640, T-189), but the only ways to create a 1230 balance today are shortages, charges,
  owner "recover from pay" and cash-request shortages. docs/CAPABILITY-GAPS.md "Salary-advance policy": v1 has
  `/manager/settings/salary-advance`, v2 none.

## Scope (to spec IN PLAN MODE first — read v1 as requirements, §1.2d)
1. Study v1: `ERP-rebuild` salary-advance request flow and `/manager/settings/salary-advance` policy (limits, cut-offs,
   eligibility, how many open at once, how it is repaid). Count live v1 data (how many advances/month, typical amounts).
2. Request: any staff (Cashier included, via a new position-grantable capability, e.g. `request_salary_advance`) asks for an
   amount with a reason, for themself. Plain status line: Waiting / Approved / Paid out / Being repaid / Repaid / Refused.
3. Decide: manager at the store (or admin) approves or refuses, with the policy checks shown (limit, open advances, pay due).
4. Pay out: cash from the till/custody or a money account, posted per docs/POSTING-PATTERNS.md (look it up, do not decide):
   Dr 1230 staff receivable / Cr cash. Audited who/when.
5. Repay: payroll deducts on the next run(s) through the existing 1230 recovery; the request shows what is left.
6. Policy settings (standing rule: no hard-coded business values): max amount (or % of pay), max open advances, number of
   pay runs to repay — DB + ERP settings screen + capability + audit.
Out of scope: loans (`/loans` is a different thing), interest, changes to payroll beyond reading the 1230 balance.
Tests: staff without the capability gets ✗; over-limit refused; payout posts the right journal; payroll recovers it;
refused/withdrawn requests post nothing.
Status: recorded, not started. Likely a migration (next free at time of writing: 0311, after T-676's 0310).

## Cashier defaults — Ian, 4 Dec: "default all these to on to a cashier posuition"
- The new salary-advance request capability goes into `CANONICAL_POSITION_DEFAULTS.Cashier` (new stores) AND is backfilled ON
  for every existing store's Cashier position default, in this task's migration.
- The same migration re-ticks, for every existing store's Cashier default, any of these that are missing (insert-if-absent, never
  removes anything; audited as a system backfill): `create_expense`, `edit_own_expense`, `receive_delivery`, `confirm_receipt`.
  Grants materialise to current Cashiers the same way 0152 did. Admin can still untick afterwards in Admin > Access defaults.

## v1 research (4 Dec, ERP-rebuild read-only)
- v1 has NO request/approval: a store user records the advance as the cash leaves (/operation/salary-advance, editor.tsx:177;
  salary-advance.actions.ts). Types: salary_advance | repayment | charge. For ANOTHER person only (self-dealing blocked :231-249).
  Void = manager/admin; no statuses. Cash source per split: till, office safe, released cash request, online (managers).
- Journal: OUT cash account(s) / IN staff_advance__{staffId}. Payroll recovers automatically, last in the waterfall,
  min(balance, remaining net pay), optional manager per-period cap (compute.ts:800-826). Leavers blocked until balance 0.
- Policy (/manager/settings/salary-advance, settings-schema.ts:24-62): allowed types, max per day, max balance per staff,
  allowed weekdays, default repayment cash account — all default null (no limit). No %-of-pay, no max-open, no tenure.
  Violations: admin silent, manager override with reason (audited), cashier blocked.
- v1 weaknesses to beat: no request/approval, backdating bypasses caps, stale combined-balance cap (race), edits overwrite with
  no before/after, payroll recovery invisible in the advance history, "Zero Balance" fakes cash into the till.
- Collections to count: stores/{s}/salaryAdvances, journal sourceType 'salary_advance', accounts staff_advance__*,
  payrollStaffPayouts.payslip.advanceApplied, staffIdentities.combinedBalance.

## v2 research (4 Dec, origin/main 2243d69)
- Posting pattern already ruled: docs/POSTING-PATTERNS.md:513-540 `salary_advance.disbursement` Dr 1230 (party employee) / Cr 1110
  (or the chosen money account). Repayment in v2 = payroll Dr 6100 … Cr 1230. Do NOT route through 1120 (cash-request float).
- Payroll recovers 1230 ONLY under a deduction agreement (T-519, packages/domain/src/payroll/deduction-agreements.ts:1-63).
  Source types are a hard list + CHECK (schema/staff-deduction-agreements.ts:25-32,71) → add 'salary_advance' (migration).
  Template: recordOwnerSelfAgreement (:257-301). Cap today: min(20% of the run's gross (hard-coded :32-34, TODO move to
  business rules), per-payroll limits, agreed unpaid, live 1230). Payslip never negative; remainder carries.
- Cashier payout from 1110 lowers expected remittance automatically (bible row 145). No POS paid-out event exists; the ERP is the door.
- Cash requests do NOT fit as a type (release debits 1120, one open float per person, no type column, no payroll link) —
  reuse their approve/release skeleton, capability style, funding-account picker and till warning, in a NEW document.
- Settings pattern: T-669 refill timings (0304, refill-timings.ts, menu/refill-rules UI). Migration 0311 (0310 = T-676 #445).
- Bible §12 landmine 18: staff must not see colleagues' advances.

## BOSS draft rulings (pending Ian's two answers below)
D1 New document `salary_advances` (store-scoped, party employee), statuses: requested → approved → paid → (repaid) | refused | cancelled.
D2 Payout posts salary_advance.disbursement in one transaction with a deduction agreement (source 'salary_advance', the
   request itself is the written consent: "I agree this is taken from my pay"), so payroll recovers it with no extra step.
D3 Policy per store (T-669 pattern, manage_store_settings, audited before/after): max per advance, max owed per person
   (counts ALL of the person's 1230 balance, read inside the transaction under the person row lock — beats v1's stale cap),
   paydays to pay back. Defaults are NOT null (v1 weakness): Ian to confirm numbers.
D4 Dates are server dates (no backdating). Edits never overwrite: cancel + new. A paid advance is reversed by a reversing entry, never deleted.
D5 Capabilities: `request_salary_advance` (Cashier default on, per Ian), approval/payout under existing `approve_expense`
   at the store. Self-approval refused. Staff see only their own advances.
D6 Leavers: separation pay recovers the agreed unpaid amount (already in payroll).
Q1 (Ian) Flow: v1 lets a cashier hand cash and record it at once (no approval). Options in the message to Ian.
Q2 (Ian) Payback speed: v2 payroll takes at most 20% of gross pay per payday; v1 takes everything the pay allows.

## Ian's answers, 5 Dec — FINAL RULINGS (supersede D1/D3/Q1/Q2 above where they differ)
Q1 "Never (like old ERP)": NO approval step. The cashier (or manager) pays the cash and records it in one go.
Q2 "configurable manual input byu manager on payday": the payroll run shows each person's advance owed and an amount-to-deduct
   box the manager fills (0 up to what is owed, never making the payslip negative). Pre-filled with nothing deducted? NO —
   pre-filled with the suggestion min(owed, 20% of gross) so a hurried manager still recovers something; the manager may
   change it either way. The typed amount is saved on the run (audited who/what) and replaces the 20% rule for that person.

R1 Document `salary_advances` (store, person, amount, reason ≥8 chars, money account, recorded_by, recorded_at = server time).
   States: paid → repaid (balance 0) | voided. Posts salary_advance.disbursement (Dr 1230 party employee / Cr the money
   account, 1110 for the cashier till) + a deduction agreement (source 'salary_advance') in ONE transaction. Migration 0311
   (table + CHECK widening on staff_deduction_agreements source type; classification + RLS registries; ADR-012 §5).
R2 Who: `record_salary_advance` (new, position-grantable, Cashier default ON + backfill per Ian 4 Dec). For ANOTHER person
   only — self is refused unless admin (v1 rule). Money accounts: cashier till by any holder; office/bank accounts manager+.
R3 Store policy (T-669 pattern, manage_store_settings, audit before/after): max per advance, max owed per person (all of the
   person's 1230, read under the person row lock in the transaction), allowed weekdays. Blank = no limit (v1 default),
   with a plain "No limit set" note on the settings screen. Over a limit: cashier refused; manager may override with a reason
   (audited 'salary_advance.override'); admin too, also audited (v1 was silent — beat it).
R4 Void (manager+): only before any payroll recovered it; posts a reversing entry, closes the agreement. No edits — void + redo.
R5 Cash repayment (manager+): Dr the receiving money account / Cr 1230, never above the balance. No "zero balance" button that
   fakes cash into the till (v1 weakness); a write-off is out of scope.
R6 History per person shows advances, cash repayments AND payroll recoveries in one list (v1 weakness). Staff see only their
   own (landmine 18). Expected remittance already counts the till payout (row 145) — verify with a test, no new code.
R7 Payroll: the per-person amount box (Q2) on the run preview; saved per run+person; recovery posts as today (Dr 6100 … Cr 1230).
Tests: self refused; over-limit cashier refused / manager override audited; concurrent advances cannot both pass the owed cap;
payout posts exactly the pattern; remittance expected drops by the payout; payroll deducts the typed amount, never negative;
void after recovery refused; staff ✗ without capability; policy change audited.
Status: RULED, ready to build (one slice, migration 0311, next free bible row after T-676's 522). Queue after T-676 fixes.
