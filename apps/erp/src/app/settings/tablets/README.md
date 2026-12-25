# /settings/tablets — the Tablets page (T-667 S5)

One page for everything about a store's tablets: its tablets as a table (**No.**, **Name**, **POS** switch, **Last used**, **Edit** = name + printer paper together, **Remove**), **Who can sign in here**
(Employee ID, PIN status, Issue PIN, manager-PIN lock) and **Add tablet** (T-766 S1: the page shows a QR for 5 minutes, the tablet scans it with **Scan code**, the manager types the 4 digits the tablet shows and presses **Approve**). `/tablet-setup` (a manager signs in on the tablet) stays as a fallback.
Cash registers and earlier tablets sit under Advanced; clock-in tablets are listed read-only with a link to `/attendance/terminals` until S8.

- Gate: `pair_pos_tablet`, store-scoped; the staff list is read through the staff loader (`rosterForStore`: `enrol_staff` or `manage_attendance`), so a
  viewer who may see a store's tablets but not its staff gets one line instead of the people.
- Add tablet: `link-actions.ts` (`createTabletLinkRequest`, `tabletLinkView`, `approveTabletLink`, `declineTabletLink`; audited `tablet_link.requested`, `pos_tablet.paired` (via qr), `tablet_link.declined`). The QR string lives only in the panel's memory; the match code is never sent to the page. 3 wrong codes cancel the request; a second device presenting the same code marks it contested (Approve off).
- POS switch: `setTabletPosAction` (`setTabletPosEnabled`, audited `pos_tablet.pos_set`); off = cashier sign-in and every `/api/pos` route refuse that tablet and its cashier is signed out.
- Writes: Edit (`editTabletAction`: `renameStoreTablet` + `setTerminalPrinter` in one transaction, audited `pos_tablet.renamed`), Remove (`unpairPosTabletAction`, retype), Issue PIN (`issuePinAction` with
  `returnTo=/settings/tablets`), Clear the lock (`clearLockAction`, `manage_users`), Printer paper (`setTillPrinterAction`).
- `/settings/pos-tablet` and `/admin/pos-tablets` are gated permanent redirects here.
- Words: tablet, cash register, Employee ID, PIN, Manager PIN. Never terminal, till, pair or approval login on screen (guarded by t667-s5-tablets-page).

- T-766 S2: the Clock column. A switch per tablet (`setTabletClockAction` -> `switchClockOn` / `switchClockOff`, `provision_clock_terminal` at the tablet's store: administrators; a manager sees it disabled with the reason) and the same switch in the approve panel (off by default; the approval and the switch are one transaction). A tablet with its Clock on opens `/clock` and signs in by itself (`POST /api/clock/device-token`, the tablet cookie is the proof); the clock-in tablets listed under the table are only those not linked to a tablet. Edit also renames the clock terminal; Remove also revokes it.

- T-785 S3: the Stockroom column and approve-panel switch (`setTabletStockroomAction` -> `setTabletStockroomEnabled`, `pair_pos_tablet`, audited `pos_tablet.stockroom_set`; off by default). On = [`/stockroom`](../../stockroom/README.md) takes Employee ID + PIN on that device. Off or Remove ends its sign-in at once.
