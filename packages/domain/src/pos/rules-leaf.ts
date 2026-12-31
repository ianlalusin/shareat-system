/**
 * POS wiring sweep (17 Dec 2026) - the few POS rules the server owns AND the tablet screens must show the same way. A db-free leaf (imports nothing), so a
 * `'use client'` screen can import it; the domain files import it back, so each rule has ONE copy.
 */

/** v1's five fixed reasons for a table change request (request-change-dialog.tsx:29-35), in v1's order. */
export const CHANGE_REASON_LABELS = {
  guest_request: 'Guest Request',
  guest_left: 'Guest Left',
  additional_guest: 'Additional Guest Arrived',
  item_unavailable: 'Item Unavailable',
  other: 'Other',
} as const;
export type ChangeReasonKey = keyof typeof CHANGE_REASON_LABELS;

/**
 * T-741 S2: the most people one reservation or table can hold is the business rule `pos.party_size_max` (per org, 1 to this ceiling, default this). A bigger party is refused, never cut down (Ian, 17 Dec 2026).
 * This 200 is NOT the limit: it is the FORMAT ceiling, the top of every heads / diner_no database CHECK, so a rule can never be set above what the database holds. It is also what a tablet
 * with an older cached snapshot (no `partySizeMax` in it) falls back to. The limit in force always comes from the rule.
 */
export const PARTY_SIZE_CEILING = 200;
export const partySizeMaxSentence = (n: number): string => `A reservation can hold at most ${n} people. Split it into two bookings.`;

/** The machine code on the refusal "this close would cover more than 2 days", so the Till screen keys on the code and not on the wording. */
export const CLOSE_TOO_MANY_DAYS_CODE = 'POS_CLOSE_TOO_MANY_DAYS';

/**
 * T-741 S3 - the six company reason lists the POS offers (table `reason_options`, screen /settings/reasons). The list a reason belongs to, the title the screen shows, and which lists also
 * take a typed "Other" (the four cancel / void / unlock lists). birthday_decline and claim_reject never take free text: a claim reject sentence is read by the diner. The database CHECK holds the same six keys.
 */
export const REASON_KINDS = ['line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock', 'birthday_decline', 'claim_reject', 'seating_count'] as const;
export type ReasonKindKey = (typeof REASON_KINDS)[number];
export const REASON_LIST_TITLES: Record<ReasonKindKey, string> = {
  line_cancel: 'Cancel a line',
  table_void: 'Void a table',
  kitchen_cancel: 'Kitchen cancel',
  heads_unlock: 'Unlock a bill',
  birthday_decline: 'Decline a birthday song',
  claim_reject: 'Reject a discount claim',
  seating_count: 'Seating counts',
};
/** T-775: what is counted at seating (Rice, Cheese...) is the seating_count list: at most this many on. */
export const SEATING_COUNTS_MAX = 4;
export const SEATING_COUNT_QTY_MAX = 999;
export const SEATING_NOTE_MAX = 200;
export const CUSTOMER_NAME_MAX = 60;
export const CUSTOMER_TIN_MAX = 20;
export const CUSTOMER_ADDRESS_MAX = 200;
export interface SeatingCount {
  label: string;
  qty: number;
}
/** v1's words for the kitchen: "Rice: 4, Cheese: 4". Empty when there are no counts. */
export const seatingCountsText = (counts: readonly SeatingCount[] | null | undefined): string => (counts ?? []).map((c) => `${c.label}: ${c.qty}`).join(', ');
/** The lists that also offer a typed "Other". "Other" is a constant here, never a stored row. */
export const REASON_TYPED_KINDS: readonly ReasonKindKey[] = ['line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock'];
export const REASON_OTHER = 'Other';
/** The lists where the last active reason cannot be switched off (the cashier has no typed way out). */
export const REASON_KEEP_ONE_KINDS: readonly ReasonKindKey[] = ['birthday_decline', 'claim_reject'];
/** One reason as the tablet holds it in the snapshot (`body.reasons`). */
export interface SnapshotReason {
  id: string;
  kind: ReasonKindKey;
  label: string;
}

/** T-787: what a dine-in table still waits for: lines with something left to serve, and phone orders not yet confirmed or declined. */
export interface PendingOrders {
  readonly lines: readonly { readonly id: string; readonly name: string; readonly isPackage?: true }[];
  readonly phoneOrders: number;
}
const PENDING_NAMES_MAX = 3;
/** T-798: a VOID does not wait for a package (the void cancels it with the table); paying still does. */
export const pendingForVoid = (p: PendingOrders): PendingOrders => ({ ...p, lines: p.lines.filter((l) => !l.isPackage) });
/** T-787 (Ian, 24 Dec 2026): why the table cannot be paid or voided yet, or null. The server's refusal and the till's note are this one sentence. */
export function pendingOrdersSentence({ lines, phoneOrders }: PendingOrders): string | null {
  const out: string[] = [];
  if (lines.length > 0) {
    const one = lines.length === 1;
    const more = lines.length - PENDING_NAMES_MAX;
    const names = lines.slice(0, PENDING_NAMES_MAX).map((l) => l.name).join(', ') + (more > 0 ? ` and ${more} more` : '');
    out.push(`${lines.length} ${one ? 'order is' : 'orders are'} not served yet: ${names}. ${lines.every((l) => l.isPackage) ? 'Serve' : 'Serve or cancel'} ${one ? 'it' : 'them'} first.`);
  }
  if (phoneOrders > 0) out.push('A phone order is waiting. Confirm or decline it first.');
  return out.length > 0 ? out.join(' ') : null;
}

/** T-778: a website wallet order is sold only after staff confirmed the money. */
export const walletUnconfirmed = (o: { payMethod: string; paymentConfirmed: boolean }): boolean => o.payMethod === 'wallet' && !o.paymentConfirmed;

/** T-778: what the online channel sells. The server's line rule and the till's picker both read these. */
export const soldOnlineItem = (item: { itemType: string; soldALaCarte: boolean }): boolean => item.itemType === 'a_la_carte' && item.soldALaCarte;
export const soldOnlineOffer = (offer: { orderable: boolean; amount?: string | null; notOffered?: string }): boolean =>
  offer.orderable ? offer.amount !== null : offer.notOffered === 'outside_hours';
export const onlineChoicesSuffice = (groups: readonly { minSelections: number; values: readonly { channels: { online: { orderable: boolean } } }[] }[]): boolean =>
  groups.every((g) => g.values.filter((v) => v.channels.online.orderable).length >= g.minSelections);
