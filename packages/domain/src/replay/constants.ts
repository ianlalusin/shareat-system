/** The reason a landed link carries once its v1 document has changed since it landed. Red on the match page; never silently re-landed. */
export const CHANGED_IN_V1 = 'changed in v1';

/** T-732: the sentence a v1 record refused because v1 itself voided it. v2 keeps no live document for it. */
/** The flag a landed record carries (in its v1 checks) when its v1 total had a fraction of a centavo: amber on the match, never a refusal. */
export const SUB_CENTAVO_FLAG = 'flag.sub-centavo total in v1';

export const VOIDED_IN_V1 = 'voided in v1';

/** T-734 S5 (audit C1): a parked v1 loyalty record that someone has already claimed. Its points moved to the member that claimed it, so it is skipped (grey), never landed a second time. */
export const CLAIMED_IN_V1 = 'claimed in v1';

/** T-777 S7: a v1 "Initial balance" charge: the 31 December opening on 1230 already holds it, so it is skipped (grey). */
export const HELD_IN_OPENING = 'the opening balance already holds it';

/** T-777 S6: a v1 cash request that was asked, approved or refused but never handed out. */
export const NO_MONEY_IN_V1 = 'no money moved in v1';

/** T-777 S6: a landed request whose return is dated after the run's last day (amber on the match, never a refusal). */
export const RETURN_AFTER_RUN_FLAG = 'flag.return after the last day of the run';

/** T-777 WO-30: a v1 transfer that is part of its day's handover (the `remittance` kind lands it). */
export const BELONGS_TO_HANDOVER = 'belongs to the handover of its day';

/** T-777 WO-30: a handover made after the run's last day is early, not wrong. */
export const WAIT_HANDOVER = "handed over after the run's last day";

/**
 * T-732 (open question 6, ruled yes): refusals that are EXPECTED because v2 is meant not to carry the record: grey on the match page, counted and listed, never red.
 * A refusal reason is expected when it starts with one of these.
 */
export const EXPECTED_REFUSAL_PREFIXES: readonly string[] = [VOIDED_IN_V1, 're-made by a v2 job', 'belongs to the channel settlement', CLAIMED_IN_V1, HELD_IN_OPENING, NO_MONEY_IN_V1, BELONGS_TO_HANDOVER];

export function isExpectedRefusal(reason: string | null): boolean {
  return reason !== null && EXPECTED_REFUSAL_PREFIXES.some((p) => reason.startsWith(p));
}

/** The kinds the grey rule applies to (R1b). `sales_day` keeps its R1a behaviour: a voided v1 day stays a red refusal. */
export const GREY_REFUSAL_KINDS: ReadonlySet<string> = new Set(['supplier_invoice', 'expense', 'supplier_payment', 'loyalty_member', 'advance', 'advance_repayment', 'cash_request', 'remittance', 'cash_transfer']);

/** T-732 S2: ordering waits. A record refused with one of these is not wrong, it is early: the match shows it amber ("waiting for ...") instead of red. */
export const WAIT_INVOICE = 'its invoice is not replayed yet';
export const WAIT_CASH_REQUEST = 'cash request not replayed yet';
/** T-732 S3: a supplier payment waits for the expenses it settles. */
export const WAIT_EXPENSE = 'expense(s) not replayed yet';
export const WAIT_EXPENSE_POSTED = 'expense(s) not yet posted';
/** T-777 S7: a v1 repayment waits for the advance it pays back. */
export const WAIT_ADVANCE = 'salary advance not replayed yet';
/** The kind each wait is for, by sentence prefix. */
export const WAITING_REFUSALS: readonly { readonly prefix: string; readonly kind: string }[] = [
  { prefix: WAIT_INVOICE, kind: 'supplier_invoice' },
  { prefix: WAIT_CASH_REQUEST, kind: 'cash_request' },
  { prefix: WAIT_EXPENSE, kind: 'expense' },
  { prefix: WAIT_EXPENSE_POSTED, kind: 'invoice_verification' },
  { prefix: WAIT_ADVANCE, kind: 'advance' },
  { prefix: WAIT_HANDOVER, kind: 'remittance' },
];

export function waitingKindOf(reason: string | null): string | undefined {
  return reason === null ? undefined : WAITING_REFUSALS.find((w) => reason.startsWith(w.prefix))?.kind;
}
