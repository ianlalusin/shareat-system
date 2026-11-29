/**
 * T-655: the ONE place a table's label is built. A table has a number (1-999, never changes) and an optional name ("Garden 1").
 * The tablet, the kitchen slips, the refill rows, the receipt and the Receipts list all call this, so a named table reads the same everywhere.
 * Pure and dependency-free: the tablet bundle imports it directly (`@shareat/domain/pos/stand-label`).
 */
export interface StandLabelInput {
  /** The table number, or null / undefined for take-out. */
  readonly number: number | null | undefined;
  /** The optional name; blank counts as none. */
  readonly name?: string | null | undefined;
}

export const TAKE_OUT_LABEL = 'Take-out';
/** The longest a table name may be: the `pos_stands_name_check` CHECK says the same. */
export const STAND_NAME_MAX = 20;

/** The name when set, else `Stand {number}`; no number at all is take-out. */
export function standLabel(s: StandLabelInput): string {
  if (s.number === null || s.number === undefined) return TAKE_OUT_LABEL;
  const name = typeof s.name === 'string' ? s.name.trim() : '';
  return name !== '' ? name : `Stand ${s.number}`;
}

/** The short form a printed slip and the lobby store: the name when set, else just the number ("TABLE: 5", "TABLE: Garden 1"). Take-out has none (null). */
export function standShortLabel(s: StandLabelInput): string | null {
  if (s.number === null || s.number === undefined) return null;
  const name = typeof s.name === 'string' ? s.name.trim() : '';
  return name !== '' ? name : String(s.number);
}

/** The sentence when a typed name could be mistaken for a table number or the default "Stand N" label, else null. A short form that is all digits reads back as a number; one starting "Stand " is stripped by the refill list. */
export function standNameProblem(name: string): string | null {
  const t = name.trim();
  if (/^\d+$/.test(t)) return 'Use a name with letters, like Garden 1.';
  if (/^stand\s/i.test(t)) return 'Do not start a name with "Stand". Use a name like Garden 1.';
  return null;
}

/** Turns a stored short form back into the full label: a bare number (what the lobby stored before names existed) reads "Stand 7"; anything else is a name and reads as it is. */
export function standLabelFromShort(short: string): string {
  const t = short.trim();
  return /^\d{1,3}$/.test(t) ? `Stand ${t}` : t;
}
