# WO-34 Button Audit — 31 December 2026

Read-only audit of every button in `apps/erp/src` against BOSS's button rule (WO-34 in `NEXT.md`):

- **Rule:** Every action button shows its word (1–2 words) with its icon in front when it has one. Main action of the view = red filled (one per view); every other action = white with a border; danger = red outline with the warning triangle; **no black filled buttons**.
- **Allowed icon-only:** close X, search magnifier, "more" (three dots), help "?", prev/next, +/- steppers, drag handle, show/hide password, theme and phone-menu buttons, and the photo box upload icon (each keeping `aria-label` and hover `title`/`data-tip`).
- **Not buttons (excluded from audit):** tabs, filter chips, switches, sort headers, disclosures, and table-row links (31 plain `<button>` elements verified as non-button controls; 12 allowed icon-only buttons verified compliant).
- **BOSS-reserved files (do not edit in WO-34):** `menu/CategoriesTab.tsx`, `menu/page.tsx`, `pos-fixes/*`, `admin/page.tsx`, `admin/lib.ts` (5 entries noted below for visibility only).

## Summary counts

| Category | Count | Handled in |
|---|---:|---|
| Shared component root causes (`Button`, `EditableRecord`, `ConfirmDestructive`, `EditDialog`, `Dialog`) | 6 | **WO-34 Batch 1** |
| Callers currently turning into round black icon-only buttons (`<Button>` / `<SubmitButton>` / `<FormModal>`) | 66 | **Fixed automatically by Batch 1** |
| Manual `icon={null}` / `triggerIcon={null}` opt-outs (excluding `FilterRow` "Show" & switches) | 235 | **WO-34 Step 3 (by menu group)** |
| Plain `<button>` action buttons outside `/pos` and `/clock` | 46 | **WO-34 Step 3 (by menu group)** |
| Allowed icon-only buttons missing hover `title` / `data-tip` | 2 | **WO-34 Step 3** |
| **Total ERP desktop/tablet audit entries listed below** | **355** | |
| `/pos` and `/clock` plain `<button>` elements (tablet 48 px surface; audited by file below) | 264 across 48 files | **WO-34 Step 4 (own batch)** |

## Batch 1 — Shared components (6)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `(all ERP pages)` | `components/ui/Button.tsx:133-155` | Secondary/ghost `<Button>` with short known label turns into round black `bg-ink` icon-only circle (`erp-icon-btn`, no visible word) | Always show word (1–2 words) with icon in front; white with border (`secondary`), red filled (`primary`), red outline + triangle (`danger`); no black filled icon-only path |
| `(all ERP pages)` | `components/forms/EditableRecord.tsx:387-395,465,469` | Locked `Edit` (`EDIT_BTN`) and `editText` (`TEXT_BTN`) buttons render black filled (`bg-ink text-canvas`) | White with border (`border-surface-border bg-surface text-ink hover:bg-canvas`), matching `Button` secondary, with pencil icon + "Edit" (or `editText`) |
| `(all ERP pages)` | `components/forms/EditableRecord.tsx:387-388,494` | Editing dialog `Cancel` button renders round black icon-only X (`erp-icon-btn bg-ink text-canvas`, no word) | White with border (`Button` secondary style), close icon + visible "Cancel" word |
| `(all ERP pages)` | `components/ui/ConfirmDestructive.tsx:70,74,119,123` | `quiet` trigger, `danger` trigger, `Cancel` (`variant="ghost"`), and confirm `SubmitButton` pass `icon={null}` to block icon-only mode | Keep `icon={null}` only on `toggle` (`role="switch"`); remove unnecessary `icon={null}` on `quiet` trigger, `Cancel` (use `variant="secondary"`), and confirm `SubmitButton` (keeps warning triangle for danger, floppy/check/etc. for quiet primary) |
| `(all ERP pages)` | `components/ui/EditDialog.tsx:55,58` | `Cancel` and `Save` pass `icon={null}` (no icon shown on Save or Cancel) | Remove `icon={null}` so `Cancel` shows close icon + "Cancel" (white bordered) and `Save` shows floppy icon + "Save" (red filled) |
| `(all ERP pages)` | `components/ui/Dialog.tsx:77` | Allowed close X button (`erp-dialog-close`) has `aria-label="Close"` but no hover `title` / `data-tip` | Keep icon-only close X, add `title="Close"` (or `data-tip="Close"`) so hover shows its name |

## Auto-fixed by Batch 1 — Buttons currently turning into black icon circles (66)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/admin/access-defaults` | `app/admin/access-defaults/page.tsx:206` | Round black icon-only (`copy`) for `<SubmitButton variant="secondary">Copy</SubmitButton>` | White bordered button with `copy` icon + "Copy" |
| `/admin/pos-tablets` | `app/admin/pos-tablets/TablesSection.tsx:46` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/admin/stores/[id]` | `app/admin/stores/[id]/page.tsx:380` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/admin/users/[personId]` | `app/admin/users/[personId]/InviteForms.tsx:94` | Round black icon-only (`plus`) for `<SubmitButton variant="secondary">New link</SubmitButton>` | White bordered button with `plus` icon + "New link" |
| `/admin/users/[personId]` | `app/admin/users/[personId]/page.tsx:214` | Round black icon-only (`plus`) for `<SubmitButton variant="secondary">Add</SubmitButton>` | White bordered button with `plus` icon + "Add" |
| `/ap/invoices/[id]` | `app/ap/invoices/[id]/page.tsx:714` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/ap/vat` | `app/ap/vat/page.tsx:61` | Round black icon-only (`eye`) for `<Button variant="secondary">Show</Button>` | White bordered button with `eye` icon + "Show" |
| `/attendance/lane` | `app/attendance/lane/page.tsx:393` | Round black icon-only (`refresh`) for `<SubmitButton variant="secondary">Retry</SubmitButton>` | White bordered button with `refresh` icon + "Retry" |
| `/attendance/leave` | `app/attendance/leave/CertificateView.tsx:16` | Round black icon-only (`eye`) for `<Button variant="secondary">View certificate</Button>` | White bordered button with `eye` icon + "View certificate" |
| `/attendance/leave` | `app/attendance/leave/page.tsx:344` | Round black icon-only (`close`) for `<SubmitButton variant="secondary">Cancel</SubmitButton>` | White bordered button with `close` icon + "Cancel" |
| `/attendance/leave` | `app/attendance/leave/page.tsx:372` | Round black icon-only (`eye`) for `<Button variant="secondary">Show</Button>` | White bordered button with `eye` icon + "Show" |
| `/attendance/[dayId]` | `app/attendance/[dayId]/page.tsx:305` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/attendance/[dayId]` | `app/attendance/[dayId]/page.tsx:375` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/attendance/[dayId]` | `app/attendance/[dayId]/page.tsx:408` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/budgets` | `app/budgets/page.tsx:386` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/channel-settlements` | `app/channel-settlements/page.tsx:208` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/channel-settlements/review` | `app/channel-settlements/review/page.tsx:133` | Round black icon-only (`eye`) for `<Button variant="secondary">Show</Button>` | White bordered button with `eye` icon + "Show" |
| `/clock` | `app/clock/FaceClock.tsx:511` | Round black icon-only (`close`) for `<Button variant="secondary">Cancel</Button>` | White bordered button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceClock.tsx:539` | Round black icon-only (`close`) for `<Button variant="secondary">Cancel</Button>` | White bordered button with `close` icon + "Cancel" |
| `/commissary/orders/[id]` | `app/commissary/orders/[id]/page.tsx:496` | Round black icon-only (`book`) for `<SubmitButton variant="secondary">Post</SubmitButton>` | White bordered button with `book` icon + "Post" |
| `/commissary/orders/[id]` | `app/commissary/orders/[id]/page.tsx:670` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/commissary/orders/[id]` | `app/commissary/orders/[id]/page.tsx:683` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/documents/templates` | `app/documents/templates/page.tsx:160` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/findings` | `app/findings/page.tsx:143` | Round black icon-only (`eye`) for `<Button variant="secondary">Show</Button>` | White bordered button with `eye` icon + "Show" |
| `/inventory/deliveries` | `app/inventory/deliveries/NewDeliveryForm.tsx:224` | Round black icon-only (`plus`) for `<Button variant="secondary">+ Add line</Button>` | White bordered button with `plus` icon + "+ Add line" |
| `/inventory/low-stock` | `app/inventory/low-stock/page.tsx:276` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/inventory/production/[id]` | `app/inventory/production/[id]/page.tsx:119` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/inventory/transfers` | `app/inventory/transfers/page.tsx:226` | Round black icon-only (`receive`) for `<SubmitButton variant="secondary">Receive</SubmitButton>` | White bordered button with `receive` icon + "Receive" |
| `/inventory/usage` | `app/inventory/usage/NewUsageForm.tsx:150` | Round black icon-only (`plus`) for `<Button variant="secondary">+ Add line</Button>` | White bordered button with `plus` icon + "+ Add line" |
| `/items` | `app/items/page.tsx:597` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/items/[id]` | `app/items/[id]/page.tsx:481` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/loans/[id]` | `app/loans/[id]/page.tsx:302` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/menu` | `app/menu/EditPackageWindow.tsx:59` | Round black icon-only (`edit`) for `<Button variant="secondary">Edit</Button>` | White bordered button with `edit` icon + "Edit" |
| `/menu` | `app/menu/EditPackageWindow.tsx:432` | Round black icon-only (`copy`) for `<Button variant="secondary">Copy</Button>` | White bordered button with `copy` icon + "Copy" |
| `/menu/flavours` | `app/menu/flavours/page.tsx:92` | Round black icon-only (`plus`) for `<SubmitButton variant="secondary">Add flavour</SubmitButton>` | White bordered button with `plus` icon + "Add flavour" |
| `/menu/flavours` | `app/menu/flavours/page.tsx:146` | Round black icon-only (`edit`) for `<SubmitButton variant="secondary">Rename</SubmitButton>` | White bordered button with `edit` icon + "Rename" |
| `/menu/refill-rules` | `app/menu/refill-rules/page.tsx:104` | Round black icon-only (`copy`) for `<SubmitButton variant="secondary">Copy</SubmitButton>` | White bordered button with `copy` icon + "Copy" |
| `/menu` | `app/menu/RefillControls.tsx:89` | Round black icon-only (`edit`) for `<Button variant="secondary">Edit</Button>` | White bordered button with `edit` icon + "Edit" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:97` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:169` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:238` | Round black icon-only (`thumbsUp`) for `<SubmitButton variant="secondary">Approve</SubmitButton>` | White bordered button with `thumbsUp` icon + "Approve" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:290` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/payroll/separations` | `app/payroll/separations/page.tsx:131` | Round black icon-only (`eye`) for `<Button variant="secondary">Preview</Button>` | White bordered button with `eye` icon + "Preview" |
| `/payroll/statutory-payments/new` | `app/payroll/statutory-payments/new/page.tsx:121` | Round black icon-only (`eye`) for `<Button variant="secondary">Show stores</Button>` | White bordered button with `eye` icon + "Show stores" |
| `/payroll/statutory-payments` | `app/payroll/statutory-payments/page.tsx:86` | Round black icon-only (`filter`) for `<Button variant="secondary">Filter</Button>` | White bordered button with `filter` icon + "Filter" |
| `/payroll/thirteenth-month` | `app/payroll/thirteenth-month/page.tsx:99` | Round black icon-only (`eye`) for `<Button variant="secondary">Preview</Button>` | White bordered button with `eye` icon + "Preview" |
| `/prices` | `app/prices/page.tsx:344` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/sales-days/[id]` | `app/sales-days/[id]/page.tsx:383` | Round black icon-only (`book`) for `<SubmitButton variant="secondary">Post correction</SubmitButton>` | White bordered button with `book` icon + "Post correction" |
| `/settings/ai-hub` | `app/settings/ai-hub/KeyEditor.tsx:24` | Round black icon-only (`edit`) for `<Button variant="secondary">Edit</Button>` | White bordered button with `edit` icon + "Edit" |
| `/settings/ai-hub` | `app/settings/ai-hub/KeyEditor.tsx:38` | Round black icon-only (`close`) for `<Button variant="secondary">Cancel</Button>` | White bordered button with `close` icon + "Cancel" |
| `/settings/social` | `app/settings/social/ChannelForms.tsx:91` | Round black icon-only (`edit`) for `<Button variant="secondary">Edit</Button>` | White bordered button with `edit` icon + "Edit" |
| `/settings/social` | `app/settings/social/ChannelForms.tsx:115` | Round black icon-only (`close`) for `<Button variant="secondary">Cancel</Button>` | White bordered button with `close` icon + "Cancel" |
| `/settings/tablets` | `app/settings/tablets/StoreCard.tsx:190` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/staff` | `app/staff/page.tsx:196` | Round black icon-only (`save`) for `<SubmitButton variant="secondary">Save</SubmitButton>` | White bordered button with `save` icon + "Save" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:504` | Round black icon-only (`trash`) for `<SubmitButton variant="secondary">Remove signature</SubmitButton>` | White bordered button with `trash` icon + "Remove signature" |
| `/till` | `app/till/page.tsx:238` | Round black icon-only (`lock`) for `<SubmitButton variant="secondary">Close shift</SubmitButton>` | White bordered button with `lock` icon + "Close shift" |
| `/trade/orders` | `app/trade/orders/NewOrderForm.tsx:177` | Round black icon-only (`plus`) for `<Button variant="secondary">+ Add line</Button>` | White bordered button with `plus` icon + "+ Add line" |
| `(shared component)` | `components/ask-erp/AskErpLauncher.tsx:212` | Round black icon-only (`close`) for `<Button variant="ghost">Close</Button>` | Ghost button with `close` icon + "Close" |
| `(shared component)` | `components/dashboard/RangeForm.tsx:55` | Round black icon-only (`filter`) for `<Button variant="secondary">Apply</Button>` | White bordered button with `filter` icon + "Apply" |
| `/attendance/leave` | `app/attendance/leave/page.tsx:199` | Round black icon-only (`plus`) for `<FormModal trigger="Record leave" triggerVariant="canRequestLeave ? 'secondary' : 'primary'">` | White bordered button with `plus` icon + "Record leave" |
| `/menu` | `app/menu/DaypartsSection.tsx:104` | Round black icon-only (`edit`) for `<FormModal trigger="Edit" triggerVariant="secondary">` | White bordered button with `edit` icon + "Edit" |
| `/menu` | `app/menu/HoursTab.tsx:30` | Round black icon-only (`edit`) for `<FormModal trigger="Edit" triggerVariant="secondary">` | White bordered button with `edit` icon + "Edit" |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:236` | Round black icon-only (`plus`) for `<FormModal trigger="+ Add variant" triggerVariant="secondary">` | White bordered button with `plus` icon + "+ Add variant" |
| `/settings/tablets` | `app/settings/tablets/StoreCard.tsx:98` | Round black icon-only (`edit`) for `<FormModal trigger="Edit" triggerVariant="secondary">` | White bordered button with `edit` icon + "Edit" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:246` | Round black icon-only (`edit`) for `<FormModal trigger="Edit name" triggerVariant="ghost">` | Ghost button with `edit` icon + "Edit name" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:290` | Round black icon-only (`edit`) for `<FormModal trigger="Edit positions" triggerVariant="ghost">` | Ghost button with `edit` icon + "Edit positions" |

## Step 3 — Allowed icon-only buttons missing hover title/data-tip (2)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `(shared component)` | `components/forms/ChipListField.tsx:70` | Allowed chip remove X (`×`) has `aria-label=`Remove ${c.text}`` but no hover `title`/`data-tip` | Keep icon-only X and add hover `title` / `data-tip` matching `aria-label` |
| `(shared component)` | `components/forms/ChipListField.tsx:79` | Allowed chip remove X (`×`) has `aria-label=`Remove ${t}`` but no hover `title`/`data-tip` | Keep icon-only X and add hover `title` / `data-tip` matching `aria-label` |

## Step 3 — Plain <button> actions to move to Button (Daily / Other) (11)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/dev/kit` | `app/dev/kit/KitDemo.tsx:115` | plain `<button>` with hand-rolled styling: "Edit" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/dev/kit` | `app/dev/kit/KitDemo.tsx:129` | plain `<button>` with hand-rolled styling: "Copy price to other stores" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/dev/kit` | `app/dev/kit/KitDemo.tsx:180` | plain `<button>` with hand-rolled styling: "{ticked === 0 ? 'Tick 2 rows' : 'Untick'}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/pos-fixes` | `app/pos-fixes/DaysNotSent.tsx:71` | plain `<button>` with hand-rolled styling: "{busy === d.businessDate ? 'Sending…' : '}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon [LEAVE TO BOSS] |
| `/pos-fixes` | `app/pos-fixes/WaitingApprovals.tsx:94` | plain `<button>` with hand-rolled styling: "Approve" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon [LEAVE TO BOSS] |
| `/pos-fixes` | `app/pos-fixes/WaitingApprovals.tsx:97` | plain `<button>` with hand-rolled styling: "Decline" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon [LEAVE TO BOSS] |
| `/pos-fixes` | `app/pos-fixes/WaitingApprovals.tsx:123` | plain `<button>` with hand-rolled styling: "Cancel" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon [LEAVE TO BOSS] |
| `/pos-fixes` | `app/pos-fixes/WaitingApprovals.tsx:126` | plain `<button>` with hand-rolled styling: "{busy ? 'Saving…' : declining ? 'Decline'}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon [LEAVE TO BOSS] |
| `/sales-days` | `app/sales-days/DraftMemory.tsx:196` | plain `<button>` with hand-rolled styling: "Discard" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/sales-days/receipts` | `app/sales-days/receipts/PosReceiptsTable.tsx:224` | plain `<button>` with hand-rolled styling: "{printing ? 'Printing…' : 'Reprint'}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/tablet-setup` | `app/tablet-setup/TabletSetupForm.tsx:53` | plain `<button>` with hand-rolled styling: "Use this browser anyway" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Plain <button> actions to move to Button (Inventory) (2)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/inventory/locations` | `app/inventory/locations/RoomPresets.tsx:54` | plain `<button>` with hand-rolled styling: "Clear" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/items` | `app/items/VariationParentPicker.tsx:63` | plain `<button>` with hand-rolled styling: "Change" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Plain <button> actions to move to Button (Menu) (10)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/menu/arrange` | `app/menu/arrange/ArrangeList.tsx:152` | plain `<button>` with hand-rolled styling: "Up" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu/arrange` | `app/menu/arrange/ArrangeList.tsx:155` | plain `<button>` with hand-rolled styling: "Down" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/EditPackageWindow.tsx:594` | plain `<button>` with hand-rolled styling: "{here.label}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/FlavourControls.tsx:181` | plain `<button>` with hand-rolled styling: "Move up" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/FlavourControls.tsx:184` | plain `<button>` with hand-rolled styling: "Move down" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/ItemControls.tsx:384` | plain `<button>` with hand-rolled styling: "{all ? `Clear ${category}` : `Select all }" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/KitchenControls.tsx:54` | plain `<button>` with hand-rolled styling: "Clear" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/PackageControls.tsx:235` | plain `<button>` with hand-rolled styling: "{`Copy price to ${o.name}`}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/PackageControls.tsx:241` | plain `<button>` with hand-rolled styling: "Move up" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/menu` | `app/menu/PackageControls.tsx:244` | plain `<button>` with hand-rolled styling: "Move down" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Plain <button> actions to move to Button (Settings) (2)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/settings/expense-categories` | `app/settings/expense-categories/page.tsx:230` | plain `<button>` with hand-rolled styling: "{s.isActive ? 'Retire' : 'Reinstate'}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `/settings/expense-categories` | `app/settings/expense-categories/page.tsx:421` | plain `<button>` with hand-rolled styling: "Reinstate" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Plain <button> actions to move to Button (Shared) (20)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `(shared component)` | `components/ask-erp/AskErpLauncher.tsx:169` | plain `<button>` with hand-rolled styling: "{atDefault ? 'Ask ERP about sales, expens} {atDefault ? <span className="rounded-lg }" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/forms/CheckAllButtons.tsx:33` | plain `<button>` with hand-rolled styling: "Select all" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/forms/CheckAllButtons.tsx:36` | plain `<button>` with hand-rolled styling: "Clear" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/forms/ChipListField.tsx:111` | plain `<button>` with hand-rolled styling: "Add" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/shell/Sidebar.tsx:163` | plain `<button>` with hand-rolled styling: "{signOutLabel(signedInAs)}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/shell/Sidebar.tsx:171` | plain icon-only `<button>` (outside allowed list): "signOutLabel(signedInAs)" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/shell/TopBar.tsx:55` | plain `<button>` with hand-rolled styling: "{signOutLabel(signedInAs)}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/SignaturePad.tsx:105` | plain `<button>` with hand-rolled styling: "View" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/SignaturePad.tsx:139` | plain `<button>` with hand-rolled styling: "Clear" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/SignaturePad.tsx:142` | plain `<button>` with black/dark fill: "{pending ? 'Saving…' : 'Save signature'}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/SignaturePad.tsx:154` | plain `<button>` with hand-rolled styling: "Retry" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:268` | plain `<button>` with hand-rolled styling: "{active.size > 0 ? `Filter · ${active.siz}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:274` | plain `<button>` with hand-rolled styling: "{`Sort: ${sortWord}`}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:286` | plain `<button>` with hand-rolled styling: "{q !== '' ? 'Clear search' : 'Clear filte}" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:365` | plain `<button>` with hand-rolled styling: "Previous" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:368` | plain `<button>` with hand-rolled styling: "Next" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/ui/PagedTable.tsx:383` | plain `<button>` with hand-rolled styling: "Clear filters" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/upload/Lightbox.tsx:86` | plain `<button>` with hand-rolled styling: "Replace" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/upload/Lightbox.tsx:91` | plain `<button>` with hand-rolled styling: "Remove" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |
| `(shared component)` | `components/upload/Lightbox.tsx:95` | plain `<button>` with hand-rolled styling: "Close" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Plain <button> actions to move to Button (Trade) (1)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/customers` | `app/customers/page.tsx:324` | plain `<button>` with hand-rolled styling: "Confirm" | Use shared `<Button>` (white bordered secondary, or primary/danger by role) with visible word + icon |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Admin) (15)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/admin/access-defaults` | `app/admin/access-defaults/page.tsx:180` | `<SubmitButton variant="secondary" icon={null}>Copy all</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `copy` icon + "Copy all" |
| `/admin/permissions` | `app/admin/permissions/PersonTable.tsx:173` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/admin/permissions` | `app/admin/permissions/PersonTable.tsx:176` | `<Button variant="primary" icon={null}>Save</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:62` | `<Button variant="secondary" icon={null}>Select all</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:65` | `<Button variant="secondary" icon={null}>Select none</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:93` | `<SubmitButton variant="primary" icon={null}>{`Reset ${n} permission${n === 1 ? '' : '}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:104` | `<Button variant="secondary" icon={null}>Select all</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:107` | `<Button variant="secondary" icon={null}>Select none</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:135` | `<SubmitButton variant="primary" icon={null}>{`Reset ${n} permission${n === 1 ? '' : '}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/pos-tablets` | `app/admin/pos-tablets/TillsSection.tsx:67` | `<SubmitButton variant="secondary" icon={null}>Set tablet</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/stores/[id]` | `app/admin/stores/[id]/page.tsx:424` | `<SubmitButton variant="primary" icon={null}>Confirm</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `check` icon + "Confirm" |
| `/admin/users/[personId]` | `app/admin/users/[personId]/page.tsx:128` | `<SubmitButton variant="secondary" icon={null}>Clear cap</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/admin/permissions` | `app/admin/permissions/ResetModal.tsx:44` | `<FormModal trigger="mode === 'person' ? 'Reset to job defaults' : 'Apply to everyone in this job'" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/admin/pos-tablets` | `app/admin/pos-tablets/DiscountsSection.tsx:96` | `<FormModal trigger="Change" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `edit` icon + "Change" |
| `/admin/pos-tablets` | `app/admin/pos-tablets/TablesSection.tsx:89` | `<FormModal trigger="Retire" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Daily / Other) (25)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/checklists` | `app/checklists/ReviewForm.tsx:69` | `<Button variant="secondary" icon={null}>Send back</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `send` icon + "Send back" |
| `/copy-from-store` | `app/copy-from-store/CopyFromStoreDialog.tsx:125` | `<Button variant="writes ? 'secondary' : 'primary'" icon={null}>{pending ? 'Checking...' : 'Preview'}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/findings` | `app/findings/page.tsx:330` | `<SubmitButton variant="secondary" icon={null}>Accept</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/findings` | `app/findings/page.tsx:411` | `<SubmitButton variant="secondary" icon={null}>Create month</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Create month" |
| `/inbox/[id]` | `app/inbox/[id]/page.tsx:52` | `<SubmitButton variant="secondary" icon={null}>{head.status === 'done' ? 'Reopen' : 'Mar}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inbox/[id]` | `app/inbox/[id]/page.tsx:96` | `<SubmitButton variant="secondary" icon={null}>Reached</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/loyalty/members` | `app/loyalty/members/AdjustForm.tsx:22` | `<SubmitButton variant="primary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/loyalty/members` | `app/loyalty/members/MemberSearch.tsx:57` | `<Button variant="secondary" icon={null}>Search</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `search` icon + "Search" |
| `/loyalty/members` | `app/loyalty/members/ResetPassword.tsx:17` | `<Button variant="secondary" icon={null}>Reset password</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/loyalty` | `app/loyalty/page.tsx:66` | `<SubmitButton variant="secondary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save" |
| `/loyalty` | `app/loyalty/RewardForm.tsx:67` | `<SubmitButton variant="primary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/replay` | `app/replay/page.tsx:150` | `<SubmitButton variant="secondary" icon={null}>Set aside</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/replay` | `app/replay/page.tsx:194` | `<SubmitButton variant="secondary" icon={null}>Check now</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/replay` | `app/replay/page.tsx:232` | `<SubmitButton variant="secondary" icon={null}>{verifyOldBills ? 'Turn off' : 'Turn on'}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/sales-days/[id]` | `app/sales-days/[id]/page.tsx:394` | `<SubmitButton variant="secondary" icon={null}>Check POS</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/sales-days/[id]` | `app/sales-days/[id]/page.tsx:409` | `<SubmitButton variant="secondary" icon={null}>Re-import</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/setup` | `app/setup/page.tsx:149` | `<SubmitButton variant="primary" icon={null}>Create</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `plus` icon + "Create" |
| `/sign-in` | `app/sign-in/CodeScanner.tsx:133` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/sign-in` | `app/sign-in/CodeScanner.tsx:149` | `<Button variant="secondary" icon={null}>Flip camera</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/sign-in` | `app/sign-in/CodeScanner.tsx:152` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/sign-in` | `app/sign-in/TabletLinkPanel.tsx:92` | `<Button variant="primary" icon={null}>Scan code</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/vouchers` | `app/vouchers/IssueForm.tsx:56` | `<SubmitButton variant="primary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/copy-from-store` | `app/copy-from-store/CopyFromStoreDialog.tsx:49` | `<FormModal trigger="Copy from" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `copy` icon + "Copy from" |
| `/loyalty/members` | `app/loyalty/members/AdjustForm.tsx:10` | `<FormModal trigger="Adjust points" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/money-transfers` | `app/money-transfers/page.tsx:151` | `<FormModal trigger="Settle" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Franchise) (5)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/franchise` | `app/franchise/LookForms.tsx:66` | `<Button variant="secondary" icon={null}>View sales</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "View sales" |
| `/franchise` | `app/franchise/LookForms.tsx:88` | `<Button variant="secondary" icon={null}>View stock</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "View stock" |
| `/licensees` | `app/licensees/page.tsx:160` | `<SubmitButton variant="secondary" icon={null}>Save day</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save day" |
| `/licensees/sales` | `app/licensees/sales/SalesLookForm.tsx:44` | `<Button variant="secondary" icon={null}>View sales</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "View sales" |
| `/partners/setup` | `app/partners/setup/SetupForm.tsx:129` | `<Button variant="secondary" icon={null}>Show plan</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "Show plan" |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Inventory) (27)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/inventory/counts/[id]` | `app/inventory/counts/[id]/page.tsx:196` | `<SubmitButton variant="danger" icon={null}>Cancel count</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inventory/locations` | `app/inventory/locations/page.tsx:289` | `<SubmitButton variant="secondary" icon={null}>Reactivate</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inventory/locations` | `app/inventory/locations/page.tsx:310` | `<SubmitButton variant="secondary" icon={null}>Make default</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `star` icon + "Make default" |
| `/inventory/production/slicer-pay` | `app/inventory/production/slicer-pay/page.tsx:87` | `<Button variant="secondary" icon={null}>Show</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "Show" |
| `/inventory/production/[id]` | `app/inventory/production/[id]/page.tsx:157` | `<SubmitButton variant="secondary" icon={null}>Take back</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inventory/returns` | `app/inventory/returns/page.tsx:226` | `<SubmitButton variant="primary" icon={null}>Return</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inventory/transfers` | `app/inventory/transfers/page.tsx:217` | `<SubmitButton variant="secondary" icon={null}>Dispatch</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/inventory/usage/[id]` | `app/inventory/usage/[id]/page.tsx:135` | `<SubmitButton variant="danger" icon={null}>Delete draft</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: danger button with `trash` icon + "Delete draft" |
| `/items/import` | `app/items/import/ImportFlow.tsx:30` | `<Button variant="secondary" icon={null}>Check file</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/items` | `app/items/page.tsx:431` | `<SubmitButton variant="secondary" icon={null}>Keep this</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `check` icon + "Keep this" |
| `/items` | `app/items/page.tsx:441` | `<SubmitButton variant="ghost" icon={null}>Not duplicates</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Out.tsx:121` | `<Button variant="r.key === reason ? 'primary' : 'secondary'" icon={null}>{r.label}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Out.tsx:221` | `<Button variant="primary" icon={null}>Confirm</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `check` icon + "Confirm" |
| `/stockroom` | `app/stockroom/parts.tsx:84` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/stockroom` | `app/stockroom/parts.tsx:87` | `<Button variant="primary" icon={null}>Confirm</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `check` icon + "Confirm" |
| `/stockroom` | `app/stockroom/Stockroom.tsx:150` | `<Button variant="secondary" icon={null}>Sign out</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:217` | `<Button variant="secondary" icon={null}>Sign out</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:236` | `<Button variant="showOut ? 'secondary' : 'primary'" icon={null}>In</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:240` | `<Button variant="showOut ? 'primary' : 'secondary'" icon={null}>Out</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:266` | `<Button variant="secondary" icon={null}>Count again</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:279` | `<Button variant="secondary" icon={null}>More coming</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/stockroom` | `app/stockroom/Stockroom.tsx:311` | `<Button variant="primary" icon={null}>Confirm</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `check` icon + "Confirm" |
| `/wastage/[id]` | `app/wastage/[id]/page.tsx:189` | `<SubmitButton variant="secondary" icon={null}>Dispute</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/commissary/discrepancies` | `app/commissary/discrepancies/page.tsx:169` | `<FormModal trigger="Decide" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/inventory/production/slicer-pay` | `app/inventory/production/slicer-pay/page.tsx:143` | `<FormModal trigger="Set rate" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/inventory/returns` | `app/inventory/returns/page.tsx:199` | `<FormModal trigger="Return" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/items` | `app/items/page.tsx:536` | `<FormModal trigger="Decide" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Menu) (41)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/menu` | `app/menu/AddItemsModal.tsx:86` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu` | `app/menu/AddItemsModal.tsx:103` | `<Button variant="secondary" icon={null}>Add items</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Add items" |
| `/menu/arrange` | `app/menu/arrange/ArrangeList.tsx:170` | `<SubmitButton variant="secondary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save" |
| `/menu` | `app/menu/EditPackageWindow.tsx:285` | `<Button variant="secondary" icon={null}>{note ? 'Close' : 'Cancel'}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/FlavourControls.tsx:119` | `<Button variant="secondary" icon={null}>Rename</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `edit` icon + "Rename" |
| `/menu` | `app/menu/FlavourControls.tsx:136` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu` | `app/menu/FlavourControls.tsx:227` | `<Button variant="secondary" icon={null}>Add flavour</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Add flavour" |
| `/menu` | `app/menu/FlavourControls.tsx:243` | `<Button variant="primary" icon={null}>Start your flavour list</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:118` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu` | `app/menu/ItemControls.tsx:236` | `<Button variant="secondary" icon={null}>Add to the menu</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Add to the menu" |
| `/menu` | `app/menu/ItemControls.tsx:252` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu` | `app/menu/ItemControls.tsx:255` | `<Button variant="secondary" icon={null}>{pending ? 'Adding...' : 'Add to the menu}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:417` | `<Button variant="primary" icon={null}>Move</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:476` | `<Button variant="primary" icon={null}>Set</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:562` | `<Button variant="primary" icon={null}>Apply</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `filter` icon + "Apply" |
| `/menu` | `app/menu/ItemControls.tsx:566` | `<Button variant="secondary" icon={null}>Clear ticks</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:602` | `<Button variant="primary" icon={null}>Actions</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/ItemControls.tsx:605` | `<Button variant="secondary" icon={null}>Clear</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:363` | `<SubmitButton variant="secondary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save" |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:532` | `<SubmitButton variant="secondary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save" |
| `/menu` | `app/menu/KitchenControls.tsx:51` | `<Button variant="secondary" icon={null}>{pending ? 'Moving…' : 'Move'}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/RefillControls.tsx:48` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu` | `app/menu/RefillControls.tsx:51` | `<Button variant="primary" icon={null}>Change to meat</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `edit` icon + "Change to meat" |
| `/menu` | `app/menu/RefillControls.tsx:133` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:104` | `<SubmitButton variant="secondary" icon={null}>Available again</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:343` | `<SubmitButton variant="secondary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save" |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:356` | `<SubmitButton variant="ghost" icon={null}>Switch off</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/menu` | `app/menu/DaypartsSection.tsx:77` | `<FormModal trigger="Add hours" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "Add hours" |
| `/menu` | `app/menu/HoursTab.tsx:61` | `<FormModal trigger="Add hours" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "Add hours" |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:287` | `<FormModal trigger="Stock rule" triggerVariant="rules.length === 0 ? 'primary' : 'secondary'" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:550` | `<FormModal trigger="Existing group" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:582` | `<FormModal trigger="+ New group" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "+ New group" |
| `/menu/items/[id]` | `app/menu/items/[id]/page.tsx:684` | `<FormModal trigger="+ Add choice" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: ghost button with `plus` icon + "+ Add choice" |
| `/menu` | `app/menu/KitchenTab.tsx:70` | `<FormModal trigger="Add station" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "Add station" |
| `/menu/requests` | `app/menu/requests/page.tsx:178` | `<FormModal trigger="Decide" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:221` | `<FormModal trigger="<>               <SwitchTrack on />               <span className="text-xs font-semibold">On</span>             </>" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:248` | `<FormModal trigger="Change prices" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `edit` icon + "Change prices" |
| `/menu/stores/[storeId]` | `app/menu/stores/[storeId]/page.tsx:253` | `<FormModal trigger="<>               <SwitchTrack on={false} />               <span className="text-xs font-semibold">Off</span>             </>" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/prices` | `app/prices/CostPricingModal.tsx:49` | `<FormModal trigger="trigger" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/prices` | `app/prices/page.tsx:632` | `<FormModal trigger="trigger" triggerVariant="triggerVariant" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/prices` | `app/prices/page.tsx:1122` | `<FormModal trigger="figure" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Money) (21)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/ap/suppliers/[id]` | `app/ap/suppliers/[id]/AutoAllocatePaymentForm.tsx:325` | `<Button variant="secondary" icon={null}>{pending ? 'Allocating…' : 'Auto-allocate}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:164` | `<SubmitButton variant="secondary" icon={null}>Book charge</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:368` | `<SubmitButton variant="primary" icon={null}>Reverse</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:417` | `<SubmitButton variant="primary" icon={null}>Record</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `plus` icon + "Record" |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:482` | `<SubmitButton variant="primary" icon={null}>Book day</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:519` | `<SubmitButton variant="primary" icon={null}>Approve</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `thumbsUp` icon + "Approve" |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:527` | `<SubmitButton variant="primary" icon={null}>Approve</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `thumbsUp` icon + "Approve" |
| `/channel-settlements` | `app/channel-settlements/SettlementForm.tsx:495` | `<SubmitButton variant="primary" icon={null}>Post settlement</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `book` icon + "Post settlement" |
| `/opening-balances/balance-sheet` | `app/opening-balances/balance-sheet/page.tsx:236` | `<SubmitButton variant="primary" icon={null}>Value count</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/opening-balances/balance-sheet` | `app/opening-balances/balance-sheet/page.tsx:268` | `<SubmitButton variant="primary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/opening-balances/balance-sheet` | `app/opening-balances/balance-sheet/page.tsx:333` | `<SubmitButton variant="primary" icon={null}>Confirm</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `check` icon + "Confirm" |
| `/opening-balances` | `app/opening-balances/page.tsx:281` | `<SubmitButton variant="secondary" icon={null}>Confirm</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `check` icon + "Confirm" |
| `/opening-balances` | `app/opening-balances/page.tsx:299` | `<SubmitButton variant="secondary" icon={null}>Confirm</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `check` icon + "Confirm" |
| `/opening-balances/stock-count` | `app/opening-balances/stock-count/page.tsx:111` | `<SubmitButton variant="secondary" icon={null}>Unlock</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/remittance` | `app/remittance/page.tsx:483` | `<SubmitButton variant="secondary" icon={null}>Recognise income</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/till` | `app/till/page.tsx:316` | `<SubmitButton variant="secondary" icon={null}>Charge</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/cash-requests/[id]` | `app/cash-requests/[id]/page.tsx:182` | `<FormModal trigger="Hand over" triggerVariant="primary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/cash-requests/[id]` | `app/cash-requests/[id]/page.tsx:234` | `<FormModal trigger="Close" triggerVariant="primary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: primary button with `close` icon + "Close" |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:357` | `<FormModal trigger="Reverse" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:384` | `<FormModal trigger="Other store" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/channel-settlements/review` | `app/channel-settlements/review/DayDetail.tsx:449` | `<FormModal trigger="Admin bypass" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (POS & Clock (Step 4)) (31)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/clock` | `app/clock/FaceClock.tsx:166` | `<Button variant="secondary" icon={null}>Use PIN</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceClock.tsx:505` | `<Button variant="secondary" icon={null}>Use PIN</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceClock.tsx:532` | `<Button variant="primary" icon={null}>Use PIN</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:253` | `<Button variant="secondary" icon={null}>Back</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:292` | `<Button variant="primary" icon={null}>{p.enrolled ? 'Re-enrol' : 'Enrol'}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:296` | `<Button variant="secondary" icon={null}>Remove face</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `trash` icon + "Remove face" |
| `/clock` | `app/clock/FaceEnrol.tsx:312` | `<Button variant="secondary" icon={null}>Done</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:334` | `<Button variant="primary" icon={null}>I have read this</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:337` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceEnrol.tsx:357` | `<Button variant="secondary" icon={null}>Back to the notice</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:382` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceEnrol.tsx:405` | `<Button variant="primary" icon={null}>Try again</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:408` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceEnrol.tsx:422` | `<Button variant="primary" icon={null}>Try again</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:425` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceEnrol.tsx:439` | `<Button variant="primary" icon={null}>Start the pictures again</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:451` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/FaceEnrol.tsx:471` | `<Button variant="r.reason === reason ? 'primary' : 'secondary'" icon={null}>{reason}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:491` | `<Button variant="primary" icon={null}>Yes, remove</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/clock` | `app/clock/FaceEnrol.tsx:496` | `<Button variant="primary" icon={null}>Remove face</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `trash` icon + "Remove face" |
| `/clock` | `app/clock/FaceEnrol.tsx:500` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/clock` | `app/clock/Keypad.tsx:85` | `<Button variant="primary" icon={null}>{okLabel}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/pos` | `app/pos/_printer/PrinterScreen.tsx:97` | `<Button variant="secondary" icon={null}>Refresh list</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `refresh` icon + "Refresh list" |
| `/pos` | `app/pos/_printer/PrinterScreen.tsx:115` | `<Button variant="secondary" icon={null}>Print test slip</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `print` icon + "Print test slip" |
| `/pos` | `app/pos/_shell/PosShell.tsx:254` | `<Button variant="secondary" icon={null}>Sign in again</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/pos` | `app/pos/_shell/PosShell.tsx:269` | `<Button variant="secondary" icon={null}>Switch cashier</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/pos` | `app/pos/_shell/PosShell.tsx:368` | `<Button variant="secondary" icon={null}>OK</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/pos` | `app/pos/_shell/PosShell.tsx:379` | `<Button variant="secondary" icon={null}>Print</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `print` icon + "Print" |
| `/pos` | `app/pos/_shell/PosShell.tsx:382` | `<Button variant="secondary" icon={null}>Close</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Close" |
| `/pos` | `app/pos/_shell/PosShell.tsx:391` | `<Button variant="secondary" icon={null}>OK</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/pos` | `app/pos/_shell/SwitchCashierDialog.tsx:83` | `<Button variant="primary" icon={null}>Sign in</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (People) (30)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/attendance` | `app/attendance/FaceReviewSection.tsx:55` | `<SubmitButton variant="primary" icon={null}>Approve</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `thumbsUp` icon + "Approve" |
| `/attendance` | `app/attendance/FaceReviewSection.tsx:74` | `<SubmitButton variant="secondary" icon={null}>Reject</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/attendance/lane` | `app/attendance/lane/page.tsx:418` | `<SubmitButton variant="danger" icon={null}>Discard</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/attendance` | `app/attendance/page.tsx:120` | `<Button variant="primary" icon={null}>Show</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `eye` icon + "Show" |
| `/attendance/terminals` | `app/attendance/terminals/RepairButton.tsx:51` | `<Button variant="secondary" icon={null}>{pending ? 'Making token…' : 'Re-pair'}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/attendance/[dayId]` | `app/attendance/[dayId]/page.tsx:346` | `<SubmitButton variant="day.shortDecision === 'approved' ? 'primary' : 'secondary'" icon={null}>Approve</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: day.shortDecision === 'approved' ? 'primary' : 'secondary' button with `thumbsUp` icon + "Approve" |
| `/payroll` | `app/payroll/page.tsx:154` | `<Button variant="secondary" icon={null}>Preview</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `eye` icon + "Preview" |
| `/payroll` | `app/payroll/page.tsx:423` | `<Button variant="secondary" icon={null}>Update preview</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Update preview" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:103` | `<SubmitButton variant="secondary" icon={null}>Discard</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/payroll/rates` | `app/payroll/rates/page.tsx:176` | `<SubmitButton variant="secondary" icon={null}>Discard</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/payroll/rates` | `app/payroll/rates/page.tsx:244` | `<SubmitButton variant="secondary" icon={null}>Discard</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/payroll/rates` | `app/payroll/rates/StatutoryRateForm.tsx:94` | `<SubmitButton variant="primary" icon={null}>Save</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save" |
| `/salary-advances` | `app/salary-advances/page.tsx:187` | `<SubmitButton variant="secondary" icon={null}>Record repayment</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Record repayment" |
| `/salary-advances` | `app/salary-advances/page.tsx:220` | `<SubmitButton variant="secondary" icon={null}>Save limits</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `save` icon + "Save limits" |
| `/staff` | `app/staff/IssueAdminPinConfirm.tsx:65` | `<Button variant="ghost" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: ghost button with `close` icon + "Cancel" |
| `/staff` | `app/staff/IssueAdminPinConfirm.tsx:68` | `<Button variant="primary" icon={null}>Yes, {hasPin ? 're-issue' : 'issue'} PIN</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/staff` | `app/staff/page.tsx:246` | `<SubmitButton variant="secondary" icon={null}>{a.hasPin ? 'Re-issue PIN' : 'Issue PIN'}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/staff` | `app/staff/PinSignInPanel.tsx:31` | `<SubmitButton variant="primary" icon={null}>Reopen PIN sign-in</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/staff/[employmentId]` | `app/staff/[employmentId]/DeductionAgreementsSection.tsx:62` | `<SubmitButton variant="primary" icon={null}>Record agreement</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `plus` icon + "Record agreement" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/DeductionAgreementsSection.tsx:111` | `<SubmitButton variant="secondary" icon={null}>Cancel agreement</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:211` | `<SubmitButton variant="secondary" icon={null}>Clear</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/attendance/leave` | `app/attendance/leave/page.tsx:421` | `<FormModal trigger="Decide" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/attendance/leave` | `app/attendance/leave/page.tsx:499` | `<FormModal trigger="Void" triggerVariant="danger" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/payroll/rates` | `app/payroll/rates/page.tsx:72` | `<FormModal trigger="+ Add row" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "+ Add row" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:119` | `<FormModal trigger="+ Add table" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "+ Add table" |
| `/payroll/rates` | `app/payroll/rates/page.tsx:197` | `<FormModal trigger="+ Add wage" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: secondary button with `plus` icon + "+ Add wage" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/DeductionAgreementsSection.tsx:32` | `<FormModal trigger="Record agreement" triggerVariant="primary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: primary button with `plus` icon + "Record agreement" |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:170` | `<FormModal trigger="livePin ? 'Re-issue PIN' : 'Issue PIN'" triggerVariant="livePin ? 'secondary' : 'primary'" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:446` | `<FormModal trigger="Suspend" triggerVariant="danger" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/staff/[employmentId]` | `app/staff/[employmentId]/page.tsx:534` | `<FormModal trigger="End employment" triggerVariant="danger" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Reports) (2)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/reports/pos-reconciliation` | `app/reports/pos-reconciliation/page.tsx:98` | `<SubmitButton variant="secondary" icon={null}>Check POS</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/reports/dual-run/[store]/[week]` | `app/reports/dual-run/[store]/[week]/page.tsx:227` | `<FormModal trigger="Decide" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Settings) (25)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/documents/templates` | `app/documents/templates/page.tsx:142` | `<SubmitButton variant="secondary" icon={null}>Restore</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/FallbackOrder.tsx:121` | `<SubmitButton variant="secondary" icon={null}>Test</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/FallbackOrder.tsx:128` | `<SubmitButton variant="secondary" icon={null}>Switch off</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/FallbackOrder.tsx:151` | `<SubmitButton variant="secondary" icon={null}>{label}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/KnowledgeSection.tsx:20` | `<SubmitButton variant="secondary" icon={null}>{word}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/KnowledgeSection.tsx:81` | `<SubmitButton variant="secondary" icon={null}>Approve</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `thumbsUp` icon + "Approve" |
| `/settings/ai-hub` | `app/settings/ai-hub/KnowledgeSection.tsx:134` | `<SubmitButton variant="primary" icon={null}>Save draft</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `save` icon + "Save draft" |
| `/settings/ai-hub` | `app/settings/ai-hub/page.tsx:217` | `<SubmitButton variant="secondary" icon={null}>Remove key</SubmitButton>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `trash` icon + "Remove key" |
| `/settings/ai-hub` | `app/settings/ai-hub/page.tsx:276` | `<SubmitButton variant="secondary" icon={null}>Test</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/ai-hub` | `app/settings/ai-hub/page.tsx:284` | `<SubmitButton variant="secondary" icon={null}>Switch on</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/checklists` | `app/settings/checklists/ChecklistEditor.tsx:165` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/settings/checklists` | `app/settings/checklists/ChecklistEditor.tsx:215` | `<Button variant="secondary" icon={null}>Up</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/checklists` | `app/settings/checklists/ChecklistEditor.tsx:218` | `<Button variant="secondary" icon={null}>Down</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/checklists` | `app/settings/checklists/ChecklistEditor.tsx:221` | `<Button variant="secondary" icon={null}>Retire</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/checklists` | `app/settings/checklists/ChecklistEditor.tsx:227` | `<Button variant="secondary" icon={null}>Add item</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Add item" |
| `/settings/sales-channels` | `app/settings/sales-channels/page.tsx:345` | `<SubmitButton variant="secondary" icon={null}>Move</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/social` | `app/settings/social/page.tsx:152` | `<SubmitButton variant="secondary" icon={null}>{paused ? 'Resume' : 'Pause'}</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/tablets` | `app/settings/tablets/AddTablet.tsx:137` | `<Button variant="secondary" icon={null}>Add tablet</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `plus` icon + "Add tablet" |
| `/settings/tablets` | `app/settings/tablets/AddTablet.tsx:154` | `<Button variant="secondary" icon={null}>Cancel</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `close` icon + "Cancel" |
| `/settings/tablets` | `app/settings/tablets/AddTablet.tsx:189` | `<Button variant="primary" icon={null}>Approve</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `thumbsUp` icon + "Approve" |
| `/settings/tablets` | `app/settings/tablets/AddTablet.tsx:192` | `<Button variant="secondary" icon={null}>Decline</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/settings/expense-categories` | `app/settings/expense-categories/page.tsx:237` | `<FormModal trigger="+ Sub-category" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: ghost button with `plus` icon + "+ Sub-category" |
| `/settings/expense-categories` | `app/settings/expense-categories/page.tsx:389` | `<FormModal trigger="+ Sub-category" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: ghost button with `plus` icon + "+ Sub-category" |
| `/settings/pos-link` | `app/settings/pos-link/page.tsx:933` | `<FormModal trigger="<>           <SwitchTrack on={false} />           <span className="text-xs font-semibold">Off</span>         </>" triggerVariant="ghost" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |
| `/settings/sales-channels` | `app/settings/sales-channels/page.tsx:126` | `<FormModal trigger="Add channel" triggerVariant="primary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove `triggerIcon={null}`: primary button with `plus` icon + "Add channel" |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Shared) (10)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `(shared component)` | `components/ask-erp/AskErpLauncher.tsx:224` | `<Button variant="secondary" icon={null}>{ex}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/ask-erp/AskErpLauncher.tsx:294` | `<SubmitButton variant="primary" icon={null}>Ask</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/documents/TemplateEditor.tsx:116` | `<Button variant="preview ? 'secondary' : 'primary'" icon={null}>Write</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/documents/TemplateEditor.tsx:119` | `<Button variant="preview ? 'primary' : 'secondary'" icon={null}>Preview</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: preview ? 'primary' : 'secondary' button with `eye` icon + "Preview" |
| `(shared component)` | `components/documents/TemplateEditor.tsx:135` | `<Button variant="secondary" icon={null}>Print or save as PDF</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: secondary button with `print` icon + "Print or save as PDF" |
| `(shared component)` | `components/FilterRow.tsx:46` | `<Button variant="secondary" icon={null}>{submitLabel}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/PrintButton.tsx:8` | `<Button variant="primary" icon={null}>Print</Button>` (manual icon={null} opt-out) | Remove `icon={null}`: primary button with `print` icon + "Print" |
| `(shared component)` | `components/stock-count/SaveAll.tsx:121` | `<Button variant="secondary" icon={null}>Back</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/ui/BulkBar.tsx:32` | `<Button variant="ghost" icon={null}>Clear</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `(shared component)` | `components/ui/BulkBar.tsx:35` | `<Button variant="primary" icon={null}>{busy ? 'Working...' : actionLabel}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |

## Step 3 — Redundant icon={null} / triggerIcon={null} (Trade) (3)

| Page | File:line | What it shows now | What it should show |
|---|---|---|---|
| `/customers/[customerId]` | `app/customers/[customerId]/AutoAllocateCollectionForm.tsx:255` | `<Button variant="secondary" icon={null}>{pending ? 'Allocating…' : 'Auto-allocate}</Button>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/customers/[customerId]` | `app/customers/[customerId]/page.tsx:306` | `<SubmitButton variant="secondary" icon={null}>Reactivate</SubmitButton>` (manual icon={null} opt-out) | Remove redundant `icon={null}` (label has no icon mapping, keeps words) |
| `/trade/returns` | `app/trade/returns/page.tsx:189` | `<FormModal trigger="Return" triggerVariant="secondary" triggerIcon={null}>` (manual triggerIcon={null}) | Remove redundant `triggerIcon={null}` (label has no icon mapping, keeps words) |

## Step 4 — `/pos` and `/clock` tablet buttons (264 plain `<button>` elements in 48 files)

Deferred to WO-34 Step 4 (dedicated tablet-size batch, 48 px tap targets, `data-erp-size="free"`). Many are keypad digits, category/menu tiles, or toggle chips (`aria-pressed`) rather than standard form actions; each file will be audited individually in Step 4.

| Page | File | Plain `<button>` count | Dark `bg-ink` active/fill | Icon-only (no text) | Lines |
|---|---|---:|---:|---:|---|
| `/clock` | `app/clock/Keypad.tsx` | 4 | 0 | 0 | 70, 74, 77, 80 |
| `/pos` | `app/pos/_feedback/FeedbackAlerts.tsx` | 1 | 0 | 0 | 82 |
| `/pos` | `app/pos/_kitchen/Kitchen.tsx` | 2 | 0 | 0 | 198, 202 |
| `/pos` | `app/pos/_kitchen/KitchenBoard.tsx` | 3 | 0 | 0 | 72, 75, 85 |
| `/pos` | `app/pos/_kitchen/KitchenDialogs.tsx` | 7 | 0 | 0 | 35, 42, 46, 51, 54, 88, 96 |
| `/pos` | `app/pos/_kitchen/outage-jobs.tsx` | 1 | 0 | 0 | 82 |
| `/pos` | `app/pos/_kitchen/StationChips.tsx` | 1 | 1 | 0 | 52 |
| `/pos` | `app/pos/_lobby/BirthdayPrompt.tsx` | 10 | 0 | 0 | 192, 200, 203, 211, 224, 228, 236, 239, … |
| `/pos` | `app/pos/_lobby/BirthdaySongButton.tsx` | 1 | 0 | 0 | 39 |
| `/pos` | `app/pos/_lobby/ClaimDialog.tsx` | 5 | 1 | 0 | 117, 124, 128, 138, 144 |
| `/pos` | `app/pos/_lobby/ClaimsStrip.tsx` | 1 | 0 | 0 | 57 |
| `/pos` | `app/pos/_lobby/Lobby.tsx` | 17 | 0 | 0 | 249, 253, 269, 274, 285, 322, 325, 331, … |
| `/pos` | `app/pos/_online/Online.tsx` | 2 | 0 | 0 | 87, 109 |
| `/pos` | `app/pos/_online/OnlineDialogs.tsx` | 3 | 1 | 0 | 51, 60, 89 |
| `/pos` | `app/pos/_orders/ApprovalQueue.tsx` | 4 | 0 | 0 | 92, 95, 102, 105 |
| `/pos` | `app/pos/_orders/ItemsSoFar.tsx` | 3 | 0 | 0 | 46, 49, 54 |
| `/pos` | `app/pos/_orders/MenuPicker.tsx` | 8 | 1 | 0 | 83, 103, 114, 118, 130, 133, 229, 244 |
| `/pos` | `app/pos/_orders/OrderDialogs.tsx` | 28 | 1 | 0 | 95, 187, 196, 218, 222, 230, 234, 239, … |
| `/pos` | `app/pos/_orders/Orders.tsx` | 2 | 0 | 0 | 394, 410 |
| `/pos` | `app/pos/_orders/OrdersView.tsx` | 18 | 0 | 0 | 96, 125, 168, 232, 236, 244, 252, 273, … |
| `/pos` | `app/pos/_orders/PhoneRequests.tsx` | 10 | 0 | 0 | 156, 165, 172, 178, 184, 187, 234, 237, … |
| `/pos` | `app/pos/_orders/TableCodeDialog.tsx` | 5 | 0 | 0 | 117, 120, 127, 130, 133 |
| `/pos` | `app/pos/_payment/AmountPad.tsx` | 3 | 0 | 0 | 19, 23, 27 |
| `/pos` | `app/pos/_payment/ChargeSheet.tsx` | 5 | 0 | 0 | 90, 103, 109, 132, 136 |
| `/pos` | `app/pos/_payment/DiscountSheet.tsx` | 11 | 1 | 0 | 97, 108, 114, 117, 120, 134, 146, 149, … |
| `/pos` | `app/pos/_payment/GrillerConfirm.tsx` | 2 | 0 | 0 | 44, 47 |
| `/pos` | `app/pos/_payment/PaymentPanel.tsx` | 18 | 0 | 2 | 130, 163, 540, 543, 574, 598, 670, 682, … |
| `/pos` | `app/pos/_payment/ReceiptScreen.tsx` | 2 | 0 | 0 | 29, 32 |
| `/pos` | `app/pos/_printer/PrinterScreen.tsx` | 3 | 0 | 0 | 93, 104, 109 |
| `/pos` | `app/pos/_refills/ChangeSheet.tsx` | 7 | 0 | 0 | 78, 85, 95, 101, 114, 126, 137 |
| `/pos` | `app/pos/_refills/CountSheet.tsx` | 6 | 0 | 0 | 28, 37, 41, 44, 47, 51 |
| `/pos` | `app/pos/_refills/PhoneAddons.tsx` | 2 | 0 | 0 | 91, 106 |
| `/pos` | `app/pos/_refills/Refills.tsx` | 4 | 0 | 0 | 121, 144, 147, 150 |
| `/pos` | `app/pos/_refills/RefillSheet.tsx` | 7 | 3 | 0 | 114, 122, 139, 161, 196, 200, 219 |
| `/pos` | `app/pos/_reservations/Reservations.tsx` | 14 | 0 | 0 | 228, 254, 259, 264, 269, 274, 304, 316, … |
| `/pos` | `app/pos/_shell/Keypad.tsx` | 4 | 0 | 0 | 15, 19, 22, 25 |
| `/pos` | `app/pos/_shell/LineApprovalField.tsx` | 1 | 0 | 0 | 49 |
| `/pos` | `app/pos/_shell/PosShell.tsx` | 3 | 0 | 0 | 276, 294, 298 |
| `/pos` | `app/pos/_shell/RemoteApproval.tsx` | 2 | 0 | 0 | 116, 121 |
| `/pos` | `app/pos/_shell/SoldOutControl.tsx` | 3 | 0 | 0 | 52, 63, 68 |
| `/pos` | `app/pos/_shell/SwitchCashierDialog.tsx` | 2 | 0 | 0 | 74, 77 |
| `/pos` | `app/pos/_till/ConvertSection.tsx` | 4 | 0 | 0 | 122, 135, 150, 184 |
| `/pos` | `app/pos/_till/TillPanel.tsx` | 9 | 0 | 0 | 196, 229, 260, 265, 270, 322, 328, 349, … |
| `/pos/receipts` | `app/pos/receipts/CorrectPayment.tsx` | 4 | 0 | 0 | 132, 143, 154, 183 |
| `/pos/receipts` | `app/pos/receipts/FindReceipt.tsx` | 1 | 0 | 0 | 18 |
| `/pos/receipts` | `app/pos/receipts/ReceiptTable.tsx` | 2 | 0 | 0 | 83, 155 |
| `/pos/receipts` | `app/pos/receipts/RefundReceipt.tsx` | 7 | 0 | 0 | 187, 196, 199, 218, 224, 254, 287 |
| `/pos/receipts` | `app/pos/receipts/WalletChecks.tsx` | 2 | 0 | 0 | 93, 106 |

