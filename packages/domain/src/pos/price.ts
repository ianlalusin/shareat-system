/**
 * T-524 R7 - `priceSession`, the ONE arithmetic function of the POS v2 bill (docs/tasks/524-pos-v2-domain.md R7). Pure: no database, no clock,
 * no rate of its own. The caller reads the two percents (as basis points, business rules `tax.vat_percent` and `pos.senior_pwd_discount_percent`:
 * 12% = 1200n, 20% = 2000n) and passes them in; completeSale and getSessionBill both call this, so the figure the till shows is the figure
 * the server writes.
 *
 * Money is integer centavos inside (bigint, never a float). Each discount is rounded half-up ONCE, from the exact fraction:
 *   senior / PWD on a VAT org : VAT removed = G - G x 10000 / (10000 + vatBp)      = G x vatBp / (10000 + vatBp)
 *                               discount   = (G - VAT removed) x scBp / 10000      = G x scBp  / (10000 + vatBp)   (VAT removed is NOT rounded first)
 *   senior / PWD, non-VAT org : VAT removed = 0 ; discount = G x scBp / 10000
 *   percent (preset / custom) : G x value / 100        fixed : sum over the covered units of min(value, that unit's price)
 * Why the VAT is NOT rounded before the 20% is taken (audit F11): the statute takes 20% of the VAT-free price, and that price is the exact fraction G x 10000 / (10000 + vatBp);
 * rounding the VAT first would round twice and can move the discount by a centavo, so both figures are rounded half-up ONCE, each from the exact fraction.
 * G is the gross of the units the discount covers. On a bundle line ("up to N" heads, qty 1 at the bundle amount) a unit is a HEAD and
 * its price is the bundle amount allocated exactly over N heads (the extra centavo to the earliest heads); discounts take heads in
 * creation order, so two seniors are two different heads.
 *
 * T-734 loyalty rewards (docs/tasks/734-loyalty-c8.md S4, v1 tax.ts:176-186): a reward is a BILL-LEVEL discount taken AFTER the line discounts, each one compounding on what is still owed.
 * Fixed: its pesos, never more than what is owed. Percent: the percent of what is owed, half-up to the centavo. It never digs into the VAT-exempt senior/PWD share (the VAT split must stay
 * exact), so it is capped at the vatable part left. `total` is AFTER it; `discountTotal` is the line discounts only; subtotal - discountTotal - loyaltyDiscount = total.
 *
 * T-627 store charges (leftover, an extra griller; docs/tasks/627-pos-charges.md): each active charge is qty x unit amount, exact centavos. They are added AFTER discounts and
 * VAT, sit OUTSIDE the VAT base, are never discounted and never part of the senior/PWD base (as v1): `total` and `vat` do not move, `amountDue = total + chargeTotal`.
 *
 * T-776 percent charges (docs/tasks/776-percent-charges.md): a percent of `total` (after every discount and reward), half-up to the centavo. Every percent uses that one base,
 * so charges never compound and their order does not matter.
 */
import { allocate, fromCentavos, money, toCentavos, type Money } from '@shareat/core/money';

export interface PriceDiscountInput {
  readonly discountId: string;
  readonly kind: 'senior' | 'pwd' | 'preset' | 'custom';
  readonly valueType: 'percent' | 'fixed';
  /** A decimal string: a percent (0-100] or a peso amount per unit. */
  readonly value: string;
  /** Units covered (heads, on a bundle line). */
  readonly qty: number;
}
export interface PriceLineInput {
  readonly lineId: string;
  readonly qty: number;
  readonly unitPrice: string;
  /** null or 1: an ordinary per-unit line. N > 1: a "(up to N)" bundle line (qty 1, unitPrice = the bundle amount). */
  readonly bundleHeads: number | null;
  /** ACTIVE discounts only, in creation order. */
  readonly discounts: readonly PriceDiscountInput[];
}
export interface PriceChargeInput {
  readonly chargeId: string;
  /** A decimal string: the peso amount of ONE unit (or of the whole charge when it is once per bill, qty 1). */
  readonly unitAmount: string;
  readonly qty: number;
  /** T-776: set on a percent charge (a decimal string, over 0 and at most 100); `unitAmount` and `qty` are then not read. */
  readonly percent?: string | null;
}
/** T-734: a loyalty reward on the bill, as the code was made (the snapshot of the reward: kind and value never change after the code exists). `value`: pesos for fixed, a percent for percent. */
export interface PriceLoyaltyInput {
  readonly redemptionId: string;
  readonly kind: 'fixed' | 'percent';
  readonly value: string;
}
export interface PriceSnapshot {
  /** organizations.tax_type = 'vat' */
  readonly vatRegistered: boolean;
  readonly vatPercentBasisPoints: bigint;
  readonly scPwdPercentBasisPoints: bigint;
  /** NON-cancelled lines only. */
  readonly lines: readonly PriceLineInput[];
  /** T-627: the ACTIVE store charges, in creation order. Absent = none. */
  readonly charges?: readonly PriceChargeInput[];
  /** T-734: the loyalty rewards applied to the table, in the order they were applied. Absent = none. */
  readonly loyalty?: readonly PriceLoyaltyInput[];
}
export interface PricedCharge {
  readonly chargeId: string;
  /** qty x unit amount, or the percent of `total`. */
  readonly amount: Money;
}
export interface PricedDiscount {
  readonly discountId: string;
  /** The covered units' gross: what the statutory record's gross_amount takes. */
  readonly coveredGross: Money;
  /** '0.00' except senior/PWD on a VAT org. */
  readonly vatRemoved: Money;
  readonly discountAmount: Money;
}
/** T-734 */
export interface PricedLoyalty {
  readonly redemptionId: string;
  readonly amount: Money;
}
export interface PricedLine {
  readonly lineId: string;
  readonly gross: Money;
  readonly discountTotal: Money;
  readonly net: Money;
  readonly discounts: PricedDiscount[];
}
/** The VAT split the receipt prints (T-528b). Not stored: only printed. Non-VAT org: all '0.00' except vatExemptSales (the senior/PWD covered gross, v1's "SC/PWD SALES"). */
export interface PricedVat {
  readonly vatableSales: Money;
  readonly vatExemptSales: Money;
  readonly vatAmount: Money;
  readonly vatRemovedForScPwd: Money;
}
export interface PricedSession {
  readonly lines: PricedLine[];
  readonly subtotal: Money;
  readonly discountTotal: Money;
  /** The goods: subtotal - discounts - loyalty rewards. Store charges are NOT in it (they sit outside the VAT base). */
  readonly total: Money;
  /** T-734: what the loyalty rewards took off, after the line discounts (not in `discountTotal`). '0.00' when none. */
  readonly loyaltyDiscount: Money;
  readonly loyalty: PricedLoyalty[];
  readonly vat: PricedVat;
  /** T-627 */
  readonly charges: PricedCharge[];
  readonly chargeTotal: Money;
  /** total + chargeTotal: what the customer pays. */
  readonly amountDue: Money;
}

/** n / d rounded half-up, n >= 0, d > 0. */
function halfUp(n: bigint, d: bigint): bigint {
  return (2n * n + d) / (2n * d);
}

/** A decimal string as { n, scale }: value = n / 10^scale. */
function scaled(v: string): { n: bigint; scale: bigint } {
  const [whole = '0', frac = ''] = v.trim().split('.');
  return { n: BigInt(whole + frac), scale: BigInt(frac.length) };
}

function percentCents(baseCents: bigint, percent: string): bigint {
  const v = scaled(percent);
  return halfUp(baseCents * v.n, 100n * 10n ** v.scale);
}

/** T-776: the peso a percent charge makes on a bill whose `total` is `base`. */
export const percentChargeAmount = (base: string, percent: string): Money => fromCentavos(percentCents(toCentavos(money(base)), percent));

/** T-776: "Service charge 10%", "Service charge 12.5%"; an amount charge is its name. */
export function chargeLabel(name: string, percent?: string | null): string {
  if (!percent) return name;
  return `${name} ${percent.includes('.') ? percent.replace(/0+$/, '').replace(/\.$/, '') : percent}%`;
}

function unitShares(line: PriceLineInput): bigint[] {
  const gross = money(BigInt(line.qty) * toCentavos(money(line.unitPrice)));
  if (line.bundleHeads !== null && line.bundleHeads > 1) return allocate(gross, line.bundleHeads).map(toCentavos);
  return Array.from({ length: line.qty }, () => toCentavos(money(line.unitPrice)));
}

export function priceSession(snapshot: PriceSnapshot): PricedSession {
  const vatBp = snapshot.vatPercentBasisPoints;
  const scBp = snapshot.scPwdPercentBasisPoints;
  let exempt = 0n; // senior/PWD covered share, VAT-exclusive (gross on a non-VAT org)
  let removed = 0n; // VAT taken off the senior/PWD shares
  let coveredNet = 0n; // what the senior/PWD shares still cost after VAT and the percent
  const lines: PricedLine[] = snapshot.lines.map((line) => {
    const shares = unitShares(line);
    const gross = shares.reduce((a, s) => a + s, 0n);
    let cursor = 0;
    const discounts = line.discounts.map((d): PricedDiscount => {
      const covered = shares.slice(cursor, cursor + d.qty);
      cursor += d.qty;
      const g = covered.reduce((a, s) => a + s, 0n);
      let vat = 0n;
      let amount: bigint;
      if (d.kind === 'senior' || d.kind === 'pwd') {
        if (snapshot.vatRegistered) {
          vat = halfUp(g * vatBp, 10000n + vatBp);
          amount = halfUp(g * scBp, 10000n + vatBp);
        } else {
          amount = halfUp(g * scBp, 10000n);
        }
        exempt += g - vat;
        removed += vat;
        coveredNet += g - vat - amount;
      } else if (d.valueType === 'percent') {
        const v = scaled(d.value);
        amount = halfUp(g * v.n, 100n * 10n ** v.scale);
      } else {
        const each = toCentavos(money(d.value));
        amount = covered.reduce((a, s) => a + (s < each ? s : each), 0n);
      }
      return { discountId: d.discountId, coveredGross: fromCentavos(g), vatRemoved: fromCentavos(vat), discountAmount: fromCentavos(amount) };
    });
    const discountTotal = discounts.reduce((a, d) => a + toCentavos(d.vatRemoved) + toCentavos(d.discountAmount), 0n);
    return { lineId: line.lineId, gross: fromCentavos(gross), discountTotal: fromCentavos(discountTotal), net: fromCentavos(gross - discountTotal), discounts };
  });
  const subtotal = lines.reduce((a, l) => a + toCentavos(l.gross), 0n);
  const discountTotal = lines.reduce((a, l) => a + toCentavos(l.discountTotal), 0n);
  const totalBeforeLoyalty = subtotal - discountTotal;
  // T-734: rewards, compounding after the line discounts; never into the VAT-exempt share (so the vatable part below never goes negative).
  let vatableLeft = totalBeforeLoyalty - coveredNet;
  let loyaltyTotal = 0n;
  const loyalty: PricedLoyalty[] = (snapshot.loyalty ?? []).map((l) => {
    const owed = totalBeforeLoyalty - loyaltyTotal;
    let want: bigint;
    if (l.kind === 'fixed') {
      want = toCentavos(money(l.value));
    } else {
      const v = scaled(l.value);
      want = halfUp(owed * v.n, 100n * 10n ** v.scale);
    }
    const amount = want < owed ? want : owed;
    const capped = amount < vatableLeft ? amount : vatableLeft;
    const taken = capped > 0n ? capped : 0n;
    vatableLeft -= taken;
    loyaltyTotal += taken;
    return { redemptionId: l.redemptionId, amount: fromCentavos(taken) };
  });
  const total = totalBeforeLoyalty - loyaltyTotal;
  // vatable + VAT = restNet exactly, so the identity holds to the centavo with nothing left over.
  const restNet = total - coveredNet;
  const vatAmount = snapshot.vatRegistered ? halfUp(restNet * vatBp, 10000n + vatBp) : 0n;
  const vat: PricedVat = snapshot.vatRegistered
    ? { vatableSales: fromCentavos(restNet - vatAmount), vatExemptSales: fromCentavos(exempt), vatAmount: fromCentavos(vatAmount), vatRemovedForScPwd: fromCentavos(removed) }
    : { vatableSales: fromCentavos(0n), vatExemptSales: fromCentavos(exempt), vatAmount: fromCentavos(0n), vatRemovedForScPwd: fromCentavos(0n) };
  const charges: PricedCharge[] = (snapshot.charges ?? []).map((c) => ({
    chargeId: c.chargeId,
    amount: fromCentavos(c.percent ? percentCents(total, c.percent) : BigInt(c.qty) * toCentavos(money(c.unitAmount))),
  }));
  const chargeTotal = charges.reduce((a, c) => a + toCentavos(c.amount), 0n);
  return {
    lines, subtotal: fromCentavos(subtotal), discountTotal: fromCentavos(discountTotal), total: fromCentavos(total), loyaltyDiscount: fromCentavos(loyaltyTotal), loyalty, vat,
    charges, chargeTotal: fromCentavos(chargeTotal), amountDue: fromCentavos(total + chargeTotal),
  };
}
