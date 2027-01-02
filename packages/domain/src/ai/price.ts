/** T-807 - what a model's tokens are counted at: the typed price, else the price in code, else a stand-in, so the monthly cap holds when no provider tells us a price. */
import { catalogueModel, type ModelPrice } from '@shareat/ai';

export interface PriceRow {
  readonly provider: string;
  readonly model: string;
  readonly centsIn: number | null;
  readonly centsOut: number | null;
  readonly replacesModel: string | null;
}

export interface Priced extends ModelPrice {
  readonly source: 'typed' | 'listed' | 'standin';
}

/** For a model a person switches on: dearer than any model we list. */
export const STAND_IN = { centsPerMillionIn: 1000, centsPerMillionOut: 5000 } as const;
/** A model that replaced another by itself is counted at this many times the nearest real price up its chain, once, never at STAND_IN: that would use up the cap with nobody watching. */
const REPLACED_FACTOR = 3;
const MAX_CENTS = 100_000;

/** The typed price, else the price in code. Null when neither is known. */
function realPrice(row: PriceRow): Priced | null {
  if (row.centsIn !== null && row.centsOut !== null) return { centsPerMillionIn: row.centsIn, centsPerMillionOut: row.centsOut, source: 'typed' };
  const listed = catalogueModel(row.provider, row.model);
  return listed ? { centsPerMillionIn: listed.centsPerMillionIn, centsPerMillionOut: listed.centsPerMillionOut, source: 'listed' } : null;
}

export function priceOf(row: PriceRow, rows: readonly PriceRow[]): Priced {
  const own = realPrice(row);
  if (own) return own;
  const seen = new Set([row.model]);
  for (let old = row.replacesModel; old !== null && !seen.has(old); ) {
    seen.add(old);
    const oldRow = rows.find((r) => r.provider === row.provider && r.model === old) ?? bareRow(row.provider, old);
    const base = realPrice(oldRow);
    if (base) {
      return {
        centsPerMillionIn: Math.min(base.centsPerMillionIn * REPLACED_FACTOR, MAX_CENTS),
        centsPerMillionOut: Math.min(base.centsPerMillionOut * REPLACED_FACTOR, MAX_CENTS),
        source: 'standin',
      };
    }
    old = oldRow.replacesModel;
  }
  return { ...STAND_IN, source: 'standin' };
}

/** A model nothing is stored about. */
export function bareRow(provider: string, model: string): PriceRow {
  return { provider, model, centsIn: null, centsOut: null, replacesModel: null };
}
