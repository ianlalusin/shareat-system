# /settings/tablets — the Tablets page (T-667 S5)

One page for everything about a store's tablets: its tablets (name, job, cash register + printer paper, last used, state), **Who can sign in here**
(Employee ID, PIN status, Issue PIN, manager-PIN lock) and **Add a tablet** (three static steps; set-up is done on the tablet at `/tablet-setup`).
Cash registers and earlier tablets sit under Advanced; clock-in tablets are listed read-only with a link to `/attendance/terminals` until S8.

- Gate: `pair_pos_tablet`, store-scoped; the staff list is read through the staff loader (`rosterForStore`: `enrol_staff` or `manage_attendance`), so a
  viewer who may see a store's tablets but not its staff gets one line instead of the people.
- Writes: Rename (`renameStoreTablet`, audited `pos_tablet.renamed`), Remove (`unpairPosTabletAction`, retype), Issue PIN (`issuePinAction` with
  `returnTo=/settings/tablets`), Clear the lock (`clearLockAction`, `manage_users`), Printer paper (`setTillPrinterAction`).
- `/settings/pos-tablet` and `/admin/pos-tablets` are gated permanent redirects here.
- Words: tablet, cash register, Employee ID, PIN, Manager PIN. Never terminal, till, pair or approval login on screen (guarded by t667-s5-tablets-page).
