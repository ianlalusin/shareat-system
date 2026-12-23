# WO-12 | T-777 S9 | Remittance page: negative days and Top up | GO
Goal: a day the drawer paid out more than it took in stops looking like money still owed, and the page says when the drawer is below its float, with one button to fix it.
Branch: `antigravity-12-drawer-top-up`.
Read: docs/tasks/777-replay-r1c.md section 10; apps/erp/src/app/remittance/{page.tsx,split-days.ts,lib.ts}; packages/db/src/repo/remittance.ts (`endDayReports`, `tillFloorPosition`); apps/erp/src/app/money-transfers/{page.tsx,actions.ts}.
Change:
1. `split-days.ts` + page: a day with `owed` below 0 leaves "Not yet remitted" and shows in the other list with the words "Drawer paid out ₱X more than it took in".
2. Page: when the store has a float and `floatPosition` is below it, one line: "The drawer is ₱X below its float." with a **Top up** button (full name on hover: "Top up the drawer from the office").
3. The button opens the normal transfer form at /money-transfers with from = the store's office cash account, to = the drawer, amount = X and today, read from the address and checked again on the server. Shown only to a person who may transfer funds at that store.
Not: no new record, table, posting or link between a transfer and a day. No change to `createRemittance`, `allocate.ts`, any repo SQL or the transfer action.
Tests first: split-days (negative, zero, positive); the page shows the line and button only below float; no button without `transfer_funds`; an address with another store's account, or a bad amount, opens an empty form.
Run: remittance and money-transfers tests, button-labels-short, t687, t691, touch-target (action-link-sweep), `npx.cmd tsc --noEmit -p apps/erp`.
