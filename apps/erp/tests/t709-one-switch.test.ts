import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * T-709 (Ian, 2026-12-13): "i want every on and off switch in the entire app to be toggle with red when on and gray when off".
 * Source scan of apps/erp/src. The one switch is components/ui/Switch.tsx (a button) and components/ui/SwitchField.tsx (a form field that is
 * a real checkbox drawn the same way). A control whose meaning is on or off must be one of them. Three guards:
 *   1. The colours: on = brand red, off = gray, white knob; no success green.
 *   2. No hand-drawn switch track (the 44x24 pill) outside those two files.
 *   3. A checkbox or an aria-pressed button is allowed only in the files listed below, each with the reason it is a SELECTION or a CONFIRMATION
 *      (pick which rows / stores / people, "I have checked"), never an on/off setting. A new on/off checkbox fails here: use SwitchField.
 * Mutant: put a `<Checkbox name="x" label="Sell online" />` in any page and guard 3 goes red.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '..', 'src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(tsx|ts)$/.test(name) ? [full] : [];
  });
}
const ALL = files(SRC).map((f) => ({ rel: relative(SRC, f).split(sep).join('/'), text: readFileSync(f, 'utf8') }));

/** Files that may still draw a checkbox: each is a selection or a confirmation, not an on/off setting. */
const CHECKBOX_ALLOWLIST: Record<string, string> = {
  'app/pos/_online/OnlineDialogs.tsx': 'T-778: the cashier confirms the wallet app was checked (a confirmation, not a setting)',
  'components/ui/Checkbox.tsx': 'the kit checkbox itself',
  'app/settings/customer-app/feedback/page.tsx': 'report filter: which star ratings to list (a selection, T-731)',
  'app/loyalty/RewardForm.tsx': 'T-734: tick the stores that offer a reward, and the stores that do not (a selection of stores, not a setting)',
  'app/vouchers/IssueForm.tsx': 'T-729: tick the stores a voucher batch is valid at (a selection of stores, not a setting)',
  'app/money-accounts/CopyV1.tsx': 'T-777 S0: tick which v1 accounts to copy (row selection)',
  'components/ui/SwitchField.tsx': 'the form switch IS a native checkbox, drawn as a switch',
  'components/ui/phone-table-cards.ts': 'reads a row-select checkbox when it turns a table into cards',
  'components/forms/CheckAllButtons.tsx': 'Select all / none for a group of selection boxes',
  'app/admin/permissions/ResetModal.tsx': 'pick which permissions to reset (row selection)',
  'app/ap/invoices/[id]/page.tsx': 'attestation ticks: "I have checked ..." before verifying',
  'app/ap/suppliers/[id]/AutoAllocatePaymentForm.tsx': 'pick which invoices a payment is spread over (selection)',
  'app/customers/[customerId]/AutoAllocateCollectionForm.tsx': 'pick which charges a collection is spread over (selection)',
  'app/copy-from-store/CopyFromStoreDialog.tsx': 'pick which stores to copy to (multi-select)',
  'app/expenses/recurring/page.tsx': 'confirmation: "Yes, really pay this from the cashier till"',
  'app/inventory/counts/page.tsx': 'pick which rooms to count (multi-select)',
  'app/inventory/production/recipes/recipe-form.tsx': 'pick which stores make a recipe (multi-select)',
  'app/inventory/production/[id]/page.tsx': 'pick which output lines are slicer-paid (selection)',
  'app/menu/AddItemsModal.tsx': 'tick the items to move into a category (multi-select, T-730)',
  'app/menu/DaypartsSection.tsx': 'pick the days of a menu-hours window (multi-select)',
  'app/checklists/FillForm.tsx': 'tick off each duty done (a selection, one per item)',
  'app/checklists/ReviewForm.tsx': 'pick which duties to send back (multi-select)',
  'app/menu/EditPackageWindow.tsx': 'pick which refills and flavours a package allows (multi-select)',
  'app/menu/ItemControls.tsx': 'row selection for a bulk change',
  'app/menu/items/[id]/page.tsx': 'pick which refills / option values an item allows (multi-select)',
  'app/menu/RefillControls.tsx': 'pick which flavours a refill allows (multi-select, Select all)',
  'app/payroll/separations/page.tsx': 'confirmation: "Clearance confirmed"',
  'app/pos/_lobby/ClaimDialog.tsx': 'confirmation: "I have seen the card"',
  'app/reports/store-comparison/page.tsx': 'pick which stores to compare (multi-select)',
  'app/salary-advances/page.tsx': 'pick the weekdays advances may be given (multi-select)',
  'app/staff/hire/page.tsx': 'confirmation "different person with the same name" and pick the positions',
  'app/staff/[employmentId]/page.tsx': 'pick the positions a person holds (multi-select)',
  'components/ClosedMonthOverride.tsx': 'confirmation: "I confirm this entry belongs in a closed month"',
  'components/documents/TemplateEditor.tsx': 'pick which signatures a document needs (multi-select)',
  'components/expenses/InvoiceBatchRecord.tsx': 'pick which invoice parts to include (row selection)',
};

/** Files that may still use aria-pressed: a choice among options, a filter chip, a tile, or a toolbar toggle, none of them an On/Off setting. */
const PRESSED_ALLOWLIST: Record<string, string> = {
  'app/pos/_online/Online.tsx': 'Waiting / Preparing / Ready filter chips',
  'app/pos/_online/OnlineDialogs.tsx': 'pick the wallet the money arrived on',
  'app/admin/permissions/PersonTable.tsx': 'All / Changed only filter chips',
  'app/stockroom/Stockroom.tsx': 'pick the mode, In or Out',
  'app/stockroom/Out.tsx': 'pick what the goods are for',
  'app/inventory/locations/RoomPresets.tsx': 'pick one room preset',
  'app/pos/receipts/CorrectPayment.tsx': 'pick one payment / tender',
  'app/pos/receipts/RefundReceipt.tsx': 'pick which payment a refund comes out of',
  'app/pos/_kitchen/Kitchen.tsx': 'Recently served view button (a view, not a setting)',
  'app/pos/_kitchen/KitchenDialogs.tsx': 'pick a quantity / a reason',
  'app/pos/_kitchen/StationChips.tsx': 'pick the kitchen station',
  'app/pos/_lobby/BirthdayPrompt.tsx': 'pick now or later',
  'app/pos/_lobby/BirthdaySongButton.tsx': 'play / stop the song (an action)',
  'app/pos/_lobby/ClaimDialog.tsx': 'pick the diner',
  'app/pos/_orders/MenuPicker.tsx': 'pick a variant, a choice, a category',
  'app/pos/_orders/OrderDialogs.tsx': 'pick a stand or a reason',
  'app/pos/_orders/OrdersView.tsx': 'pick an order tile',
  'app/pos/_payment/ChargeSheet.tsx': 'pick a charge',
  'app/pos/_payment/DiscountSheet.tsx': 'pick a discount, a type, a diner',
  'app/pos/_payment/PaymentPanel.tsx': 'Use deposit / the active payment row (an action on the bill)',
  'app/pos/_refills/RefillSheet.tsx': 'pick which refills and flavours to send',
  'app/pos/_reservations/Reservations.tsx': 'pick a tender or refund / keep',
  'app/pos/_shell/SwitchCashierDialog.tsx': 'pick Employee ID or PIN',
  'app/pos/_till/ConvertSection.tsx': 'pick a tender',
  'app/settings/tablets/StaffList.tsx': 'staff filter chips',
  'components/documents/DocumentEditor.tsx': 'bold / italic style toolbar',
  'components/documents/TemplateEditor.tsx': 'Edit / Preview',
  'components/ui/PagedTable.tsx': 'filter chips and sort buttons',
};

const CHECKBOX = /type=["']checkbox["']|<Checkbox\b/;

describe('T-709: one switch, red on, gray off', () => {
  it('Switch.tsx: on is brand red, off is gray, the knob is white, no success green', () => {
    const s = read('components/ui/Switch.tsx');
    expect(s).toContain("'border-brand bg-brand'");
    expect(s).toContain("'border-ink/40 bg-ink/40'"); // token gray: the kit forbids stock hue utilities (ui-token-discipline)
    expect(s).toContain('bg-white');
    expect(s).not.toMatch(/success/);
    expect(s).toContain('role="switch"');
    expect(s).toContain('aria-checked={on}');
    expect(s).toContain('min-h-11');
  });

  it('SwitchField.tsx: a native checkbox that turns brand red when checked and gray when not', () => {
    const s = read('components/ui/SwitchField.tsx');
    expect(s).toContain('type="checkbox"');
    expect(s).toContain('role="switch"');
    expect(s).toContain('peer-checked:bg-brand');
    expect(s).toContain('peer-checked:border-brand');
    expect(s).toContain('bg-ink/40');
    expect(s).not.toMatch(/use client/);
    expect(s).toContain('min-h-11');
    expect(s).not.toMatch(/success/);
  });

  it('no hand-drawn switch track outside the two switch files', () => {
    const offenders = ALL.filter((f) => /inline-block h-\d+ w-\d+ [^'"`]*rounded-full/.test(f.text) && !['components/ui/Switch.tsx', 'components/ui/SwitchField.tsx'].includes(f.rel)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it('checkboxes only where it is a selection or a confirmation (allowlist, each with a reason)', () => {
    const using = ALL.filter((f) => CHECKBOX.test(f.text) || /input\[type="checkbox"\]/.test(f.text)).map((f) => f.rel);
    const unlisted = using.filter((f) => !(f in CHECKBOX_ALLOWLIST));
    expect(unlisted, 'a new on/off setting must be a <SwitchField>, not a checkbox; list a file here only if it is a selection or a confirmation').toEqual([]);
    const stale = Object.keys(CHECKBOX_ALLOWLIST).filter((f) => !using.includes(f));
    expect(stale, 'no longer draws a checkbox: drop it from the list').toEqual([]);
    for (const [f, why] of Object.entries(CHECKBOX_ALLOWLIST)) expect(why.trim().length, f).toBeGreaterThan(10);
  });

  it('no aria-pressed button that says On / Off, and aria-pressed only in the listed files', () => {
    const using = ALL.filter((f) => f.text.includes('aria-pressed=')).map((f) => f.rel);
    expect(using.filter((f) => !(f in PRESSED_ALLOWLIST)), 'an on/off setting is a <Switch>, not a pressed button').toEqual([]);
    expect(Object.keys(PRESSED_ALLOWLIST).filter((f) => !using.includes(f)), 'no longer uses aria-pressed: drop it from the list').toEqual([]);
    for (const f of ALL) {
      for (const m of f.text.matchAll(/aria-pressed=/g)) {
        const near = f.text.slice(m.index ?? 0, (m.index ?? 0) + 700);
        const label = /\?\s*['"]On['"]\s*:\s*['"]Off['"]|>\s*(On|Off)\s*</.exec(near);
        expect(label, `${f.rel}: a pressed button labelled On/Off`).toBeNull();
      }
    }
  });

  it('the converted screens use the switch', () => {
    expect(read('app/admin/access-defaults/grid.tsx')).toContain('<Switch ');
    expect(read('app/admin/access-defaults/JobTable.tsx')).toContain('<Switch ');
    expect(read('app/admin/pos-tablets/ChargeOptionsSection.tsx')).toContain('<SwitchField name="perUnit"');
    expect(read('components/shell/FreezeHeaderToggle.tsx')).toContain('<Switch');
    expect(read('app/copy-from-store/CopyFromStoreDialog.tsx')).toContain('<SwitchField');
    expect(read('app/prices/page.tsx')).toContain('<SwitchTrack on={on} />');
    expect(read('app/menu/KitchenTab.tsx')).toContain('<SwitchField name="printOnOutage"');
    expect(read('app/settings/tablets/StoreCard.tsx')).toContain('<SwitchField name="autoPrintReceipt"');
    expect(read('app/admin/pos-tablets/TillsSection.tsx')).toContain('<SwitchField name="autoPrintReceipt"');
  });
});
