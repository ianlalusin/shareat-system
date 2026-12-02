/**
 * T-529 R2 (row 447) - the Heads control on a server's phone: each open dine-in table with the count the server can confirm. T-671 S1 (Ian: "Yes, exactly like v1"):
 * the pad starts BLANK - the server counts the table without seeing the cashier's number - so `current` is the server's own count once one is confirmed, else null.
 * The bounds are the domain's (1 to 200), written as a pattern so no comparison on a string-derived number is needed.
 */
import { standLabel } from '@shareat/domain/pos/stand-label';

export interface HeadsSource {
  sessionId: string;
  standNumber: number | null;
  /** T-655: the table's optional name. */
  standName?: string | null;
  mode?: string;
  headsCashier: number;
  headsServer: number | null;
}
export interface HeadsRow {
  sessionId: string;
  standNumber: number;
  label: string;
  /** The server's confirmed count, or null while nobody has counted (the pad shows blank, never the cashier's number). */
  current: number | null;
  confirmed: boolean;
}

export function headsRows(rows: readonly HeadsSource[]): HeadsRow[] {
  return rows
    .flatMap((r) =>
      r.mode === 'take_out' || r.standNumber === null
        ? []
        : [{ sessionId: r.sessionId, standNumber: r.standNumber, label: standLabel({ number: r.standNumber, name: r.standName }), current: r.headsServer, confirmed: r.headsServer !== null }],
    )
    .sort((a, b) => a.standNumber - b.standNumber);
}

/** What the server typed, as a count: a whole number from 1 to 200, else null (Confirm stays off). */
export const typedHeads = (text: string): number | null => (/^(?:[1-9][0-9]?|1[0-9][0-9]|200)$/.test(text) ? Number(text) : null);
