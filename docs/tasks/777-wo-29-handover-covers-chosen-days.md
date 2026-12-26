# WO-29 (T-777): a handover says which days it covers (DEF-1102)

Live app, money code. No migration, no table change. Branch `fix/t777-wo29-handover-days`, from main after WO-28. A read-only audit before merge.

## The fault
`createRemittance` compares the cash handed over with EVERY verified day still owed up to the handover date (`allocateFifo`: variance = handed over less all that is owed). So handing over Monday's cash while Tuesday and Wednesday are verified and waiting records a shortage of Tuesday plus Wednesday. A shortage is always charged to a person (bible row 253), and it stays open after those days are handed over (DEF-509).
It is the usual case, not a rare one: at Lipa, 1 Oct to 26 Dec, one or more other verified days were waiting at 59 of 84 handovers (old system, read-only count).
The written rule stays (rows 144, 146, 157): oldest day first, one handover may settle several days, a shortage lands on the last day covered. What is missing is a way to say "this is for the days through Monday".

## Build
1. **Domain** (`packages/domain/src/remittance/index.ts`): `CreateRemittanceInput.settleThrough?: string | null`, a business date. Null = every owed day up to `remittedOn`, as today. When given: `settleable` keeps only days on or before it, and everything after (caps, float rule, FIFO, variance, locks) works on that list unchanged. Refuse, before anything is written, in plain words: a date after `remittedOn`; a date that leaves nothing owed. When the amount is over what the chosen days owe and later verified days are also owed, the refusal adds "or choose a later day".
2. **Charge** (`resolveRemittanceVariance`): it caps the charge at what is still owed on days up to `remittedOn`. Cap it at days up to the VARIANCE's own date instead. Otherwise, after Monday's shortage is paid in cash, charging it would close part of Tuesday against that person. Same for its settlement rows.
3. **Screen** (`apps/erp/src/app/remittance`): in Record handover, a select "Covers" above the amounts, only when two or more verified days are owed. Choices, oldest first: "Through Mon, 21 Dec (1 day, ₱…)", "Through Tue, 22 Dec (2 days, ₱…)", with the running total owed. Default: the last one (today's behaviour). No client script. The value is re-checked in the domain, never trusted. A refused form keeps the choice. Update the dialog's description to match, in two sentences at most.
4. The success line already names the days settled: keep it.

## Tests (first; show each failing before the change)
- Three verified days at 10,000: hand over 10,000 through day 1: day 1 settled, NO variance row, days 2 and 3 still owed. Then 20,000 with no choice: both settled, no variance.
- Through day 1 with 9,000: short 1,000 dated day 1. Charge it: 1,000 to the person, day 1 closed, days 2 and 3 untouched.
- The same short 1,000 paid in cash by a second handover through day 1, then the charge: refused, "already remitted in cash", days 2 and 3 untouched.
- No choice: every existing remittance test passes unchanged. None of them may be edited.
- A float store: through day 1 with day 1's figure is allowed; one centavo more is refused.
- Refused: a date after the handover date; a date with nothing owed; and nothing is written.
- An older owed day is always included (through day 2 pays day 1 first).
- A person without `accept_remittance` is refused.
- Two handovers of the same day at the same time: one lands, the other is refused.
- Screen: no select with one owed day; choices, order and totals with three; the choice is kept after a refusal.
Then every test that names remittance, the t316, t366, t692 and t726 files, and the design ratchets.

## Docs
DEF-1102 in the register (fixed). `docs/ask-erp-manual.md`: two lines under Remittance. The remittance READMEs if they describe the rule.

## Left out
Choosing single days out of order (oldest first is Ian's rule). DEF-1103 (a day whose drawer is below zero): waits for Ian's answer. DEF-509.

## Changed after the audit (BOSS, 26 Dec 2026)
- While a later verified day is owed, more than the chosen days owe is refused, declared as an overage or not. Declared, the later day's cash could be booked as income and then charged to staff as a shortage.
- Every "Covers" choice posts its own date, the last one too, and a single owed day posts its date in a hidden field. A day verified while the form is open is not added unseen. A handover date before the chosen day is refused in words.
- WO-30: the one January day handed over for more than it owed needs its later days replayed after it, or lands refused with both figures.
