# WO-36 note circles: working list (31 Dec 2026)

Status: batch 3 done. The guard (`t767-no-long-muted-paragraphs`) now sees `text-neutral-300..600` greys and includes `staff`. Count today: **136 long grey paragraphs in 77 files** (down from 160 → 154 → 136). Page titles and status messages left alone for BOSS (T-802).

## Done

| Page | Paragraph | Result |
|---|---|---|
| `inventory/production/page.tsx` (slicing record) | The slicer is paid per kg... | circle after "Who sliced"; empty dropdown reads "No slicer yet" |
| `sales-days/[id]/page.tsx` | Asks POS what it says about this day now... | circle after "Check POS" button |
| `sales-days/[id]/page.tsx` | Brings in whatever POS says now... | circle after "Re-import" button |
| `sales-days/[id]/page.tsx` | Orders that were not rung through POS... | circle after "Platform sales" heading |
| `sales-days/[id]/page.tsx` | Hands the day on for checking... / Verify & post comes after... | circle after "Submit" heading |
| `attendance/[dayId]/page.tsx` | This sets the start the day is PAID from... | circle after "Paid from" heading; "Currently ..." stays |
| `attendance/[dayId]/page.tsx` | Approving an early out pays to the scheduled end... | circle after "Paid until" heading; "Currently ..." stays |
| `attendance/[dayId]/page.tsx` | A slicer day pays nothing from the daily rate... | circle after "Worked as" heading; "Currently ..." stays |
| `attendance/[dayId]/page.tsx` | A half day pays half the daily rate... | circle after "Half day" heading; "Currently ..." stays |
| `attendance/[dayId]/page.tsx` | Verifying is the only thing that can make a flagged day payable... | circle after "Verify" button |
| `admin/stores/[id]/page.tsx` | The store code cannot be changed... | circle after "About this store" (`id` on `<span>`) |
| `admin/stores/[id]/page.tsx` | A Receiving room never counts... / To go back to one room... | circle after "How this store keeps stock" (`id` on `<span>`) |
| `settings/pos-link/page.tsx` | One list for the whole company... | circle after "Payment options (all stores)" inside `<summary>` |
| `settings/pos-link/page.tsx` | Make each tender's POS name exactly what POS shows. | circle after "How POS's payment methods land" heading; empty line shortened |
| `staff/page.tsx` | The six standard positions are shared... | circle after "Positions" heading |
| `staff/page.tsx` | An administrator approves a void... | circle after "Administrator PINs" heading |
| `staff/[employmentId]/page.tsx` | Too many wrong PINs typed for this Employee ID... | circle after "Clear" button |
| `staff/[employmentId]/page.tsx` | Switch off only for staff who are not covered... | circle after "Deduct from this person's pay" legend |
| `admin/users/[personId]/page.tsx` | Appointing an admin needs the Super admin role... | circle after "Role" heading |
| `admin/users/[personId]/page.tsx` | To act at a store, a person needs both... | circle after "Store access" heading |
| `admin/users/[personId]/page.tsx` | How this person gets in. Unlinking signs them out... | circle after "Sign-in accounts" heading |
| `admin/users/[personId]/page.tsx` | Paste the account ID from the sign-in system... | `note` on "Link an email account" `Field` |
| `ap/invoices/[id]/page.tsx` | Quantity and unit price are in the unit the supplier billed... | circle after "What was on this bill" heading |
| `ap/invoices/[id]/page.tsx` | Verifying confirms the paper is genuine... | circle after "What verifying will post" heading |
| `ap/invoices/[id]/page.tsx` | Check the paper against what was entered... | circle after "Verify this invoice" heading; "You cannot verify an invoice you logged yourself." stays |
| `settings/sales-channels/page.tsx` | Not offered on new sales days... | circle after "Retired" heading |
| `remittance/page.tsx` | How often the money is carried... / Going over the ceiling... | combined circle after "Cash policy for {policy.name}" heading |
| `commissary/catalogue/page.tsx` | A store may only order from a commissary... | circle after "Stores linked to this commissary" heading |
| `commissary/catalogue/page.tsx` | Only an active, purchasable item can be offered... | circle after "What this commissary offers" heading |
| `commissary/catalogue/page.tsx` | Which of the store's own items a commissary line becomes... | circle after "Item map" heading |
| `commissary/orders/page.tsx` | Only one order per commissary can be open... | circle after "New order from {store.name}" heading |
| `commissary/orders/[id]/page.tsx` | Sign for what actually arrived... | circle after "Confirm receipt" heading |
| `commissary/orders/[id]/page.tsx` | Accepting copies every asked quantity... | circle after "Accept this order?" heading |
| `commissary/orders/[id]/page.tsx` | Out of something? Set that line to 0... | circle after "Propose a substitution or an addition" heading |
| `commissary/orders/[id]/page.tsx` | Proposals, decisions and rejections are written here... | circle after "Thread" heading |

## Files with long grey paragraphs (count = ceiling)

| File | Count | Decision |
|---|---|---|
| `franchise/LookForms.tsx` | 1 | not yet classified |
| `inbox/[id]/page.tsx` | 1 | not yet classified |
| `licensees/sales/SalesLookForm.tsx` | 1 | not yet classified |
| `menu/EditPackageWindow.tsx` | 1 | not yet classified |
| `menu/ItemControls.tsx` | 1 | not yet classified |
| `partners/setup/SetupForm.tsx` | 1 | not yet classified |
| `prices/page.tsx` | 3 | not yet classified |
| `reports/dual-run/pack/page.tsx` | 2 | not yet classified |
| `admin/access-defaults/page.tsx` | 3 | not yet classified |
| `admin/pos-tablets/ChargeOptionsSection.tsx` | 1 | not yet classified |
| `admin/pos-tablets/ChargesSection.tsx` | 1 | not yet classified |
| `admin/pos-tablets/DiscountsSection.tsx` | 1 | not yet classified |
| `admin/pos-tablets/TablesSection.tsx` | 1 | not yet classified |
| `admin/pos-tablets/TillsSection.tsx` | 1 | not yet classified |
| `admin/stores/[id]/page.tsx` | 1 | batch 2 swept; remaining is reopen consequence (stays) |
| `admin/users/page.tsx` | 1 | not yet classified |
| `admin/users/[personId]/page.tsx` | 1 | batch 3 swept; remaining is empty-stores/sign-in notice (stays) |
| `ap/invoices/[id]/page.tsx` | 1 | batch 3 swept; remaining is reverse-payment consequence (stays) |
| `attendance/lane/page.tsx` | 2 | not yet classified |
| `attendance/leave/page.tsx` | 1 | not yet classified |
| `attendance/terminals/page.tsx` | 2 | not yet classified |
| `attendance/[dayId]/page.tsx` | 3 | batch 2 swept; remaining are manager choices / void consequence (stay) |
| `budgets/page.tsx` | 1 | not yet classified |
| `cash-requests/[id]/page.tsx` | 5 | checked in batch 3; remaining are dynamic amounts / withdraw consequences (stay) |
| `channel-settlements/page.tsx` | 2 | not yet classified |
| `channel-settlements/SettlementForm.tsx` | 1 | not yet classified |
| `commissary/catalogue/page.tsx` | 1 | batch 3 swept; remaining is empty-state / not-commissary notice (stays) |
| `commissary/discrepancies/page.tsx` | 1 | not yet classified |
| `commissary/orders/page.tsx` | 3 | batch 3 swept; remaining are unlinked/empty/not-ready notices (stay) |
| `commissary/orders/[id]/page.tsx` | 0 | batch 3 swept (4 → 0) |
| `customers/page.tsx` | 1 | not yet classified |
| `customers/[customerId]/page.tsx` | 2 | not yet classified |
| `documents/[id]/print/page.tsx` | 1 | not yet classified |
| `error.tsx` | 1 | not yet classified |
| `expenses/recurring/page.tsx` | 1 | not yet classified |
| `expenses/[id]/page.tsx` | 4 | not yet classified |
| `findings/page.tsx` | 2 | not yet classified |
| `fixed-assets/[id]/page.tsx` | 2 | not yet classified |
| `inventory/counts/page.tsx` | 1 | not yet classified |
| `inventory/counts/[id]/page.tsx` | 1 | not yet classified |
| `inventory/deliveries/inbound/[shipmentId]/page.tsx` | 2 | not yet classified |
| `inventory/deliveries/NewDeliveryForm.tsx` | 1 | not yet classified |
| `inventory/deliveries/[id]/page.tsx` | 1 | not yet classified |
| `inventory/production/page.tsx` | 1 | not yet classified |
| `inventory/returns/page.tsx` | 1 | not yet classified |
| `inventory/usage/page.tsx` | 1 | not yet classified |
| `inventory/usage/[id]/page.tsx` | 1 | not yet classified |
| `items/page.tsx` | 1 | not yet classified |
| `items/[id]/page.tsx` | 12 | not yet classified |
| `liabilities/[id]/page.tsx` | 3 | not yet classified |
| `loans/[id]/page.tsx` | 4 | not yet classified |
| `money-transfers/page.tsx` | 1 | not yet classified |
| `money-transfers/RecordTransferForm.tsx` | 1 | not yet classified |
| `not-found.tsx` | 1 | not yet classified |
| `opening-balances/balance-sheet/page.tsx` | 3 | not yet classified |
| `owners/[id]/page.tsx` | 3 | not yet classified |
| `payroll/statutory-payments/new/page.tsx` | 1 | not yet classified |
| `payroll/statutory-payments/[id]/page.tsx` | 1 | not yet classified |
| `prepaid/[id]/page.tsx` | 1 | not yet classified |
| `remittance/page.tsx` | 1 | batch 3 swept; remaining is reverse-handover consequence (stays) |
| `reports/service-speed/page.tsx` | 2 | not yet classified |
| `sales-days/new/page.tsx` | 1 | not yet classified |
| `sales-days/[id]/page.tsx` | 5 | batch 2 swept; remaining are void/reversal/drift/POS notices (stay) |
| `settings/attendance/page.tsx` | 1 | not yet classified |
| `settings/organization/page.tsx` | 1 | not yet classified |
| `settings/pos-link/page.tsx` | 4 | batch 2 swept; remaining are blocking/unlink/missing-account/offline (stay) |
| `settings/sales-channels/page.tsx` | 3 | batch 3 swept; remaining are account/blocking/payout notices (stay) |
| `settings/wastage-monitor/page.tsx` | 1 | not yet classified |
| `setup/page.tsx` | 2 | not yet classified |
| `staff/[employmentId]/credentials/page.tsx` | 1 | `staff` added to guard in batch 2; not yet swept |
| `staff/[employmentId]/page.tsx` | 3 | batch 2 swept; remaining are PIN warning/name split/end consequences (stay) |
| `staff/hire/page.tsx` | 2 | `staff` added to guard in batch 2; not yet swept |
| `till/page.tsx` | 2 | not yet classified |
| `trade/orders/NewOrderForm.tsx` | 1 | not yet classified |
| `trade/orders/[id]/page.tsx` | 1 | not yet classified |
| `trade/returns/page.tsx` | 1 | not yet classified |
| `wastage/page.tsx` | 1 | not yet classified |
| `wastage/[id]/page.tsx` | 2 | not yet classified |
