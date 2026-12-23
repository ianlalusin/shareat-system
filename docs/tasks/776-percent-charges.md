# T-776 — A store charge can be a percent (T-671 S9)

> **Status:** SPEC READY 23 Dec 2026 (BOSS). Migration 0359 (after T-775's 0358). Sonnet builder; Sonnet audit (money).
> Ian, 2 Dec 2026: copy v1. v1: `POS/src/lib/tax.ts` (percent maths), `components/admin/collections/UniversalChargeEditDialog.tsx` (setup).

## v1's rules
- A charge is `fixed` (pesos) or `percent` (0 to 100).
- v1 lets a percent apply to `subtotal` or `total` (`tax.ts:213`). The two differ only when VAT is added on top of the price. v2's POS prices always include VAT (`price.ts` header), so they are the same number: **one base, no choice on screen: `total`, the goods after every discount and reward, before charges.** Example: goods 1,000.00, discount 100.00, service charge 10% = 90.00, due 990.00.
- Charges come after discounts, are never discounted, and never sit in the senior/PWD base.

## Build
- `charge_options` and its per-store mirror `pos_charge_presets` gain `value_type` ('amount' | 'percent', default 'amount') and `percent` numeric(5,2) null. CHECK: an amount row has an amount and no percent; a percent row has a percent above 0 and at most 100, and `per_unit` false. The mirror trigger (0287) carries the new columns. `pos_session_charges` copies them when the charge is added, so later edits never move an open bill; `pos_sales_receipt_charges` keeps the percent beside the final peso amount.
- `amount` is NOT NULL and > 0 today: choose the smallest safe change and say why in the migration header. Existing rows must not change.
- `priceSession` (`packages/domain/src/pos/price.ts`) is the ONE place the maths lives, used online and offline. A percent charge = base x percent, exact centavos, round half up as the discounts in the same file do. **Charges never compound:** every percent uses the same base, whatever their order. The amount moves when lines, heads or discounts change before payment.
- The posting to the ledger does not change: only the peso amount reaches it. Prove that with a test; if anything in posting reads `unit_amount x qty`, STOP and report.
- ERP setup (`ChargeOptionsSection.tsx`): Peso or Percent choice, then the value. POS charge sheet and receipt show "Service charge 10%" with its peso amount.
- A custom (typed) charge stays pesos only, as today. The griller charge must stay an amount; refuse a percent griller.
- Refunds: check how a partial refund treats charges today and keep that rule with the stored peso amount.

## Rollout and limits
- No percent charge is created until every till runs this version: an older till prices it 0.00.
- A charge that is the staff's service charge (RA 11360, bible rows 134 and 135) must not be created as a POS charge yet: POS charges post to 4500 and it belongs to 2160.
- A charge never changes kind (peso or percent), and a percent charge is on a bill at most once.

## Tests (red first)
Amount rows price exactly as before (golden cases untouched); percent with discounts, senior/PWD, package plus add-ons, zero lines; two percents do not compound; rounding at .005; the same bill online and offline to the centavo; the preset edited after it was added leaves the open bill alone; receipt and reprint; ledger lines; DB CHECKs; a person without the setup capability is refused.
