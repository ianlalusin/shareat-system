/** The reason a landed link carries once its v1 document has changed since it landed. Red on the match page; never silently re-landed. */
export const CHANGED_IN_V1 = 'changed in v1';

/** T-732: the sentence a v1 record refused because v1 itself voided it. v2 keeps no live document for it. */
export const VOIDED_IN_V1 = 'voided in v1';

/**
 * T-732 (open question 6, ruled yes): refusals that are EXPECTED because v2 is meant not to carry the record: grey on the match page, counted and listed, never red.
 * A refusal reason is expected when it starts with one of these.
 */
export const EXPECTED_REFUSAL_PREFIXES: readonly string[] = [VOIDED_IN_V1, 're-made by a v2 job', 'belongs to the channel settlement'];

export function isExpectedRefusal(reason: string | null): boolean {
  return reason !== null && EXPECTED_REFUSAL_PREFIXES.some((p) => reason.startsWith(p));
}

/** The kinds the grey rule applies to (R1b). `sales_day` keeps its R1a behaviour: a voided v1 day stays a red refusal. */
export const GREY_REFUSAL_KINDS: ReadonlySet<string> = new Set(['supplier_invoice', 'expense', 'supplier_payment']);
