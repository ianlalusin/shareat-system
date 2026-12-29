# DEF-1109 — Keep picked photo on refused save in other forms

## Audit
Checked all 11 `PhotoUpload` call sites outside `components/upload/`:
- `settings/online-ordering/SettingsSection.tsx` — already passes `kept` (WO-6b)
- `settings/customer-app/BannersSection.tsx` — inside `EditableRecord` (`DINER_BANNER_EDIT`), **missing `kept`** and missing `imageFileId` / `imageRemoved` in `DINER_BANNER_EDIT`
- All other 9 sites (`ap/page.tsx`, `attendance/leave/page.tsx`, `checklists/FillForm.tsx`, `customers/[customerId]/AutoAllocateCollectionForm.tsx`, `inventory/deliveries/NewDeliveryForm.tsx`, `menu/items/[id]/page.tsx`, `staff/[employmentId]/DeductionAgreementsSection.tsx`, `staff/[employmentId]/page.tsx`, `trade/orders/[id]/page.tsx`) do not use `typedFor` / `keepTyping` / `EditableRecord`.

## Files touched
- `apps/erp/src/app/settings/customer-app/typed-forms.ts` — add `imageFileId`, `imageRemoved` to `DINER_BANNER_EDIT`
- `apps/erp/src/app/settings/customer-app/BannersSection.tsx` — pass `kept` from `typed` into `PhotoUpload`
- `apps/erp/tests/def1109-banner-photo-kept.test.ts` — unit test for `DINER_BANNER_EDIT` + `BannersSection`
