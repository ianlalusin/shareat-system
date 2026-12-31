/**
 * T-795 - one item, sold by the piece and by the pack. Pure and client-safe (export `@shareat/domain/pack`): the order form,
 * the delivery form, the price screens and the domain read the same words and the same two prices.
 * Stock is always in the item's base unit; a pack is never a second stock figure.
 */
import { divideRoundHalfUp, pow10, textOf } from '../shared/exact-decimal';

/** The containers of `PURCHASE_UNITS`; the same list is in CHECK `trade_order_lines_pack_unit_check`. */
export const PACK_UNITS = ['box', 'pack', 'case', 'sack', 'tray', 'dozen'] as const;
export type PackUnit = (typeof PACK_UNITS)[number];

export interface Pack {
  unit: PackUnit;
  /** Base units in one pack, a plain decimal with no trailing zeros. */
  size: string;
}

export function isPackUnit(unit: string | null | undefined): unit is PackUnit {
  return (PACK_UNITS as readonly string[]).includes(unit ?? '');
}

/** '6.000000' -> '6', '2.500' -> '2.5'. Text that is not a plain decimal is returned as typed. */
export function plainNumber(value: string): string {
  return /^-?\d+\.\d+$/.test(value) ? value.replace(/\.?0+$/, '') : value;
}

/** The item's pack: a container buying unit with a size that a line can store (above 0, at most 3 decimals). */
export function packOf(item: { purchaseUnit: string | null; purchaseFactor: string | null }): Pack | null {
  if (!isPackUnit(item.purchaseUnit) || item.purchaseFactor === null) return null;
  const size = plainNumber(item.purchaseFactor);
  return /^\d+(\.\d{1,3})?$/.test(size) && /[1-9]/.test(size) ? { unit: item.purchaseUnit, size } : null;
}

export interface PriceRule {
  pricingMode: 'fixed' | 'fixed_markup' | 'percent_markup';
  rate: string | null;
  markupAmount: string | null;
  markupPercent: string | null;
}

export interface BothPrices {
  piece: string;
  pack: string | null;
  /** A discount rule that works out below zero. */
  below: boolean;
}

interface Fraction {
  n: bigint;
  d: bigint;
}

function fraction(value: string): Fraction {
  const m = /^\s*(-?)(\d+)(?:\.(\d+))?\s*$/.exec(value);
  if (!m) throw new Error(`pricesOfRule: ${JSON.stringify(value)} is not a plain decimal.`);
  const frac = m[3] ?? '';
  const n = BigInt(`${m[2]}${frac}`);
  return { n: m[1] === '-' ? -n : n, d: pow10(frac.length) };
}
const plus = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const times = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.n, d: a.d * b.d });
const over = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d, d: a.d * b.n });
const centavos = (f: Fraction): bigint => divideRoundHalfUp(f.n * 100n, f.d);

/**
 * The piece price and the pack price of one rule, each rounded half-up to the centavo ONCE, from the exact figure.
 * `perPack`: the row's fixed price or + amount is for one pack (cost + % gives the same two prices either way).
 * Null: a cost rule with no cost, or a rule with no figure.
 */
export function pricesOfRule(rule: PriceRule, cost: string | undefined, pack: Pack | null, perPack: boolean): BothPrices | null {
  const figure = rule.pricingMode === 'fixed' ? rule.rate : rule.pricingMode === 'fixed_markup' ? rule.markupAmount : rule.markupPercent;
  if (figure === null || (rule.pricingMode !== 'fixed' && cost === undefined)) return null;
  const size = pack ? fraction(pack.size) : null;
  const inPack = perPack && size !== null;
  let piece: Fraction;
  let whole: Fraction | null;
  if (rule.pricingMode === 'percent_markup') {
    piece = over(times(fraction(cost!), plus({ n: 100n, d: 1n }, fraction(figure))), { n: 100n, d: 1n });
    whole = size && times(piece, size);
  } else if (rule.pricingMode === 'fixed_markup' && inPack) {
    whole = plus(times(fraction(cost!), size), fraction(figure));
    piece = over(whole, size);
  } else if (rule.pricingMode === 'fixed' && inPack) {
    whole = fraction(figure);
    piece = over(whole, size);
  } else {
    piece = rule.pricingMode === 'fixed' ? fraction(figure) : plus(fraction(cost!), fraction(figure));
    whole = size && times(piece, size);
  }
  const p = centavos(piece);
  const w = whole ? centavos(whole) : null;
  return { piece: textOf(p, 2), pack: w === null ? null : textOf(w, 2), below: p < 0n || (w !== null && w < 0n) };
}

/** amount x part / whole, half-up to the centavo once. `amount` is pesos with up to 2 decimals. */
export function shareOfAmount(amount: string, part: string, whole: string): string {
  return textOf(centavos(over(times(fraction(amount), fraction(part)), fraction(whole))), 2);
}

/** Base units -> the count of packs ('24' of '6' -> '4'). */
export function packsIn(quantity: string, size: string): string {
  const r = over(fraction(quantity), fraction(size));
  return plainNumber(textOf(divideRoundHalfUp(r.n * 1000n, r.d), 3));
}

/** Count of packs x size, as base units; null when it is not a plain number above 0. */
export function piecesIn(packs: string, size: string): string | null {
  if (!/^\s*\d+(\.\d+)?\s*$/.test(packs) || !/^\d+(\.\d+)?$/.test(size)) return null;
  const r = times(fraction(packs), fraction(size));
  return r.n > 0n ? plainNumber(textOf(divideRoundHalfUp(r.n * 1000n, r.d), 3)) : null;
}

const PLURAL: Record<PackUnit, string> = { box: 'boxes', pack: 'packs', case: 'cases', sack: 'sacks', tray: 'trays', dozen: 'dozen' };

/** 'pack', 4 -> 'packs'. */
export function unitWord(unit: string, count: string): string {
  return Number(count) === 1 || !isPackUnit(unit) ? unit : PLURAL[unit];
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** '1 pack = 6 pcs' */
export function packRecordText(unit: string, size: string, baseUnit: string): string {
  return `1 ${unit} = ${plainNumber(size)} ${baseUnit}`;
}

/** The two choices of an order line: 'Pack (6 pcs)' and 'Pcs'. */
export function packChoiceLabels(pack: Pack, baseUnit: string): { pack: string; piece: string } {
  return { pack: `${capital(pack.unit)} (${pack.size} ${baseUnit})`, piece: capital(baseUnit) };
}

/** A line sold by the pack: '4 packs (24 pcs)'. `quantity` is in the base unit. */
export function packQuantityText(quantity: string, packSize: string, packUnit: string, baseUnit: string): string {
  const packs = packsIn(quantity, packSize);
  return `${packs} ${unitWord(packUnit, packs)} (${plainNumber(quantity)} ${baseUnit})`;
}
