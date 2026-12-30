# T-792 | Sales set aside for a manager (DEF-1117, DEF-1114), the Remittance label (DEF-1112), super admin store access (DEF-1084)

## Why
When the server refuses something a tablet did offline, the tablet tells the cashier "... was refused. A manager will see it." and drops its copy. The event is kept in `pos_events` as quarantined, and `listPosQuarantine`, `replayQuarantinedEvent` and `discardQuarantinedEvent` (packages/domain/src/pos/inbox.ts) are finished and tested, but no screen calls them. So nobody sees a refused sale. It must be on a screen before the stores go live.

## Slice 1 - "Set aside" on /pos-fixes (DEF-1117)
- New `apps/erp/src/app/pos-fixes/SetAside.tsx`, shown right after `WaitingApprovals`, built the way that component is (same kit parts, same result handling, same empty behaviour). The page reads `listPosQuarantine` in the transaction it already opens.
- One row per event, oldest first: when it happened (device time), what it was (plain noun), who did it ("Not on the staff list" when there is no person), the amount when a sale carries one, and why it was refused. A table on desktop and tablet, stacked rows on a phone.
- The nouns and the plain reason already exist as `REFUSED_KIND_NOUN` and `plainRefusalReason` in `apps/erp/src/app/pos/_orders/project.ts`. Reuse them; do not copy. If importing that file here would pull the POS client into this page, move the two into a small shared file and import it from both.
- NEVER send the payload to the browser: it can hold senior/PWD names and ID numbers. The page maps each row on the server to exactly the fields listed above. A test proves a payload with `seniors` reaches neither the props nor the HTML.
- Two buttons per row: "Try again" and "Discard". Discard opens a small dialog that asks for a reason (1 to 200 characters, required) and says the record is kept but the sale will not be counted. Try again needs no reason. No arrows on buttons. Full name in title and aria-label.
- Two new actions in `apps/erp/src/app/pos-fixes/actions.ts`, same shape as the ones there: signed-in person, the domain function, the refusal comes back as a result and never throws. `replayQuarantinedEvent` answers `{ replayed: false, error }` for some refusals and THROWS for a refused sale: both must show the plain sentence, and the row must stay in the list. No rule in the action: the domain authorizes the store.
- After Try again or Discard works, the row leaves the list.
- Page description: add set-aside sales in a few words.
- If some place counts the waiting approvals to draw attention to this page (Home tile, menu badge), add the set-aside count there too. If there is none, say so in the report; do not build one.

## Slice 2 - the same count on /admin (DEF-1114)
- `apps/erp/src/app/admin/lib.ts`: new `salesSetAside: number | null` in the attention block, read the way `approvalsWaiting` is (across active stores, null when the reader fails, never 0). Reader: `posV2Repo.listQuarantinedEvents`.
- `apps/erp/src/app/admin/page.tsx`: a row under the approvals row, "POS sales set aside for a manager", link to /pos-fixes.

## Slice 3 - "Remitted" only when nothing is still owed (DEF-1112)
- `remittanceStateOf` (packages/domain/src/remittance/index.ts) compares the day's total settled with its total due, so a drawer expense typed after the handover hides what a wallet still owes. It must read `owed`, which `EndDayReport` already carries per account: nothing due and nothing settled = nothing_owed (as now); nothing settled = unremitted (as now); `owed` at or below zero = remitted; anything else = partially_remitted. Make `owed` required on the parameter. Change no amount, no query, nothing else on the page.
- Integration test, red first: a drawer and a wallet each owe money; the drawer and only part of the wallet are handed over; an expense is then paid from the drawer on the same day, so that total settled is at least total due while the wallet still owes: the day reads partially_remitted. Every existing case in t777-wo32-drawer-below-zero stays as it is. Also an old allocation with no account that covers the whole day still reads remitted.

## Slice 4 - a person made super admin later gets the stores too (DEF-1084, second half)
- `assignRole` (packages/auth/src/roles.ts): the store fan-out that runs for `admin` also runs for `super_admin`, the same loop and `source: 'fan_out'`. `authorize()` gets no bypass and is not touched. Manager and staff still get nothing.
- Correct the comment above it and the sentence in docs/decisions/CAPABILITY-MATRIX.md section C.2 ("Assigning the admin role materialises ...") to say admin or super admin.
- Integration tests in packages/auth/tests/integration/roles.test.ts, red first: a super admin gets a scope row for every ACTIVE store and none for an inactive one; an admin promoted to super admin keeps a hand-given ('manual') row as manual; the audit count is right.
- Do not add anything for people who are already super admin, and do not change what happens when the role is taken away. If you find that taking the role away leaves the store rows, only say so in the report.

## Not
No change to the tablet, the outbox, the inbox rules, any amount, any query in remittance, or any other page. No bulk buttons. No sound, no push message.
