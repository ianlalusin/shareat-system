/**
 * T-775 - the seating details a table carries: the kitchen's counts and note, and a business customer's name, TIN and address. docs/tasks/775-pos-seating-details.md.
 * Every one is optional here: an event queued by an older tablet has none, and requiring a take-out name is the screen's rule, never this one's (a sale would be lost).
 */
import { POS_SEATING_RULES } from '../field-rules/pos';
import { assertFieldRules } from '../shared/field-rules-assert';
import { refuse } from '../shared/refusal';
import { SEATING_COUNT_QTY_MAX, SEATING_COUNTS_MAX, type SeatingCount } from './rules-leaf';

export interface SeatingText {
  seatingNote: string | null;
  customerName: string | null;
  customerTin: string | null;
  customerAddress: string | null;
}
export interface SeatingInput {
  seatingNote?: string;
  seatingCounts?: SeatingCount[];
  customerName?: string;
  customerTin?: string;
  customerAddress?: string;
}

export function cleanSeatingText(input: SeatingInput): SeatingText {
  const v = assertFieldRules(POS_SEATING_RULES, {
    seatingNote: input.seatingNote ?? '',
    customerName: input.customerName ?? '',
    customerTin: input.customerTin ?? '',
    customerAddress: input.customerAddress ?? '',
  });
  return { seatingNote: v.seatingNote ?? null, customerName: v.customerName ?? null, customerTin: v.customerTin ?? null, customerAddress: v.customerAddress ?? null };
}

export function cleanSeatingCounts(counts: readonly SeatingCount[] | undefined): SeatingCount[] | null {
  if (!counts || counts.length === 0) return null;
  const bad = () => refuse('pos: bad seating counts', 'The seating counts could not be read.');
  if (counts.length > SEATING_COUNTS_MAX) throw bad();
  return counts.map((c) => {
    const label = typeof c.label === 'string' ? c.label.trim() : '';
    if (label === '' || label.length > 80 || !Number.isInteger(c.qty) || c.qty < 0 || c.qty > SEATING_COUNT_QTY_MAX) throw bad();
    return { label, qty: c.qty };
  });
}
