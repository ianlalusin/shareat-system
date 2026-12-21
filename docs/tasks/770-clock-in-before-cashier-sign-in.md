# T-770 — a cashier cannot sign in to the POS unless clocked in

**Status (21 Dec 2026):** PLAN ONLY. The spec is written after the wrap-up (bible row 598). Nothing is built.

## Goal
A cashier cannot sign in to the POS unless they are clocked in.

## Ian's words (21 Dec 2026)
"put on plan not to build now, cashier cant log in when hes not clocked in"

## Ian's answers (21 Dec 2026, asked by BOSS; bible row at wrap-up)
1. **Which clock-in counts: this tablet's store.** The cashier must be clocked in TODAY at the store the POS tablet is linked to (it matches bible row 599: a tablet belongs to its linked store).
2. **Override: a manager on duty, with PIN and a reason.** It lets the cashier in once, for that sign-in. It is audited and shows on the Daily review.
3. **Offline: allow and flag.** The sign-in goes ahead marked "clock-in not checked (offline)". Once the tablet is back online the check runs, and any cashier with no clock-in shows on the Daily review. Sales never stop because of the internet.

Status: still PLAN ONLY ("put on plan not to build now"). The spec is written in plan mode when Ian asks for the build.
