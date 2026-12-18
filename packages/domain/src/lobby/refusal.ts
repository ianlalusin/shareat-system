/**
 * T-455 S2 - the typed lobby refusals. A refusal carries a machine `code` (for tests, logs and the screens) and ONE plain sentence.
 * Section 4.1 (S2 ruling 2): a diner is never told WHICH limit stopped them, so every limit, closed-store and no-code refusal reads
 * the same sentence; only the `code` differs. No database wording ever reaches `userMessage`.
 */
import { RefusalError, refuse } from '../shared/refusal';
import { LOBBY_NAME_MAX, LOBBY_NOTE_MAX, LOBBY_PARTY_MIN } from '@shareat/core/lobby-limits';

export const LOBBY_REFUSAL_CODES = [
  'LOBBY_BAD_INPUT',
  'LOBBY_ORDER_AHEAD_OFF',
  'LOBBY_IP_LIMIT',
  'LOBBY_FULL',
  'LOBBY_PAUSED',
  'LOBBY_DISABLED',
  'LOBBY_POS_STALE',
  'LOBBY_NO_CODE',
  'LOBBY_NOT_FOUND',
  'LOBBY_ENTRY_CLOSED',
  'LOBBY_SEAT_NEEDS_SESSION',
  'LOBBY_BIRTHDAY_EXISTS',
  'LOBBY_BIRTHDAY_CLOSED',
  'LOBBY_BIRTHDAY_NEEDS_TIME',
  'LOBBY_BIRTHDAY_OFF',
  'LOBBY_CLAIM_FULL',
  'LOBBY_CLAIM_OFF',
  'LOBBY_CLAIM_CLOSED',
  'LOBBY_CLAIM_NEEDS_SEAT',
  'LOBBY_CLAIM_NEEDS_CARD',
  'LOBBY_CLAIM_DUPLICATE',
  'LOBBY_CLAIM_DINER_TAKEN',
  'LOBBY_CLAIM_DINER_RANGE',
] as const;
export type LobbyRefusalCode = (typeof LOBBY_REFUSAL_CODES)[number];

export class LobbyRefusal extends RefusalError {
  readonly code: LobbyRefusalCode;
  constructor(code: LobbyRefusalCode, message: string, userMessage: string) {
    super(message, userMessage);
    this.name = 'LobbyRefusal';
    this.code = code;
  }
}

/** What a diner reads when any limit, switch or the code lottery stops a check-in. The same for all of them. */
const COUNTER_SENTENCE = 'Please check in at the counter.';

const SENTENCES: Record<LobbyRefusalCode, string> = {
  LOBBY_BAD_INPUT: 'Please check the name, party size and order, then try again.',
  // W-06: an old installed app may still send order-ahead lines; refuse loudly so the diner knows to order at the counter, never drop them silently.
  LOBBY_ORDER_AHEAD_OFF: 'Ordering ahead is not available. Please order at the counter when you are seated.',
  LOBBY_IP_LIMIT: COUNTER_SENTENCE,
  LOBBY_FULL: COUNTER_SENTENCE,
  LOBBY_PAUSED: COUNTER_SENTENCE,
  LOBBY_DISABLED: COUNTER_SENTENCE,
  LOBBY_POS_STALE: COUNTER_SENTENCE,
  LOBBY_NO_CODE: COUNTER_SENTENCE,
  LOBBY_NOT_FOUND: 'We could not find that place in line.',
  LOBBY_ENTRY_CLOSED: 'That place in line is already closed.',
  LOBBY_SEAT_NEEDS_SESSION: 'Start the table session first, then pick the stand and seat the party.',
  // T-455 S6a: the birthday-song request. Each is its own sentence (none is the counter sentence); none names a limit or a table.
  LOBBY_BIRTHDAY_EXISTS: 'A birthday song has already been requested for your table.',
  LOBBY_BIRTHDAY_CLOSED: 'That birthday song request can no longer be changed.',
  LOBBY_BIRTHDAY_NEEDS_TIME: 'Please pick a time for the birthday song first.',
  LOBBY_BIRTHDAY_OFF: 'Birthday song requests are not available right now.',
  // T-455 S7a: the senior / PWD discount claim. Each is its own sentence; none names a limit, a table size or an ID number (and none uses the word the tests ban for database wording).
  LOBBY_CLAIM_FULL: 'No more discount claims can be added for your table.',
  LOBBY_CLAIM_OFF: 'Discount claims are not available right now.',
  LOBBY_CLAIM_CLOSED: 'That discount claim can no longer be changed.',
  LOBBY_CLAIM_NEEDS_SEAT: 'The party must be seated at this table before the discount can be approved.',
  LOBBY_CLAIM_NEEDS_CARD: 'Please check the card first, then tick that you have seen it.',
  LOBBY_CLAIM_DUPLICATE: 'That ID has already been entered for your table.',
  LOBBY_CLAIM_DINER_TAKEN: 'This senior / PWD diner is already linked to another claim on this table.',
  LOBBY_CLAIM_DINER_RANGE: 'Choose a diner who is seated at this table.', // the real refusal is lobbyDinerRangeRefusal, which names the table's diner count
};

/** `detail` goes to the log message only (never to the diner). It must carry no name, phone or ID number. */
export function lobbyRefusal(code: LobbyRefusalCode, detail?: string): LobbyRefusal {
  const sentence = SENTENCES[code];
  const r = refuse(detail ? `${code}: ${detail}` : code, sentence);
  return new LobbyRefusal(code, r.message, r.userMessage);
}

/** W-08: a claim for a diner number above the heads seated at the table. The sentence carries the table's real diner count (a number only: no name, ID or UUID). */
export function lobbyDinerRangeRefusal(heads: number): LobbyRefusal {
  const n = Math.trunc(heads);
  const r = refuse(`LOBBY_CLAIM_DINER_RANGE: diner above ${n} heads`, n === 1 ? 'This table has 1 diner. Choose diner 1.' : `This table has ${n} diners. Choose a diner from 1 to ${n}.`);
  return new LobbyRefusal('LOBBY_CLAIM_DINER_RANGE', r.message, r.userMessage);
}

/** Why the lobby line is closed, as the reason text. Kept here, not in checkin.ts: t455 requires every checkin.ts export to take `tx`. */
export const LOBBY_CLOSED_RAW = { LOBBY_DISABLED: 'store switched off', LOBBY_PAUSED: 'store paused', LOBBY_POS_STALE: 'pos not seen' } as const;
/** THE rule for "the line is open": switched on, not paused, the POS seen lately. null = open; otherwise the reason. The check-in refuses with it and the customer app's store screen reads it, so the two can never disagree. */
export function lobbyClosedCode(store: { enabled: boolean; paused: boolean; posFresh: boolean } | null | undefined): keyof typeof LOBBY_CLOSED_RAW | null {
  if (!store || !store.enabled) return 'LOBBY_DISABLED';
  if (store.paused) return 'LOBBY_PAUSED';
  if (!store.posFresh) return 'LOBBY_POS_STALE';
  return null;
}

// One source: ./limits. Re-exported so existing imports from './refusal' keep working.
export { LOBBY_NAME_MAX, LOBBY_NOTE_MAX, LOBBY_PARTY_MIN };

/** Shared by the diner check-in and the cashier's park: the name, party size (1 to the store's `partyMax`) and note, trimmed and bounded. Refuses LOBBY_BAD_INPUT. */
export function cleanParty(input: { displayName: unknown; partySize: unknown; note?: unknown }, partyMax: number): { displayName: string; partySize: number; note: string | null } {
  const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (name.length < 1 || name.length > LOBBY_NAME_MAX) throw lobbyRefusal('LOBBY_BAD_INPUT', 'name length');
  const size = input.partySize;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < LOBBY_PARTY_MIN || size > partyMax) {
    throw lobbyRefusal('LOBBY_BAD_INPUT', 'party size');
  }
  let note: string | null = null;
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== 'string') throw lobbyRefusal('LOBBY_BAD_INPUT', 'note type');
    const t = input.note.trim();
    if (t.length > LOBBY_NOTE_MAX) throw lobbyRefusal('LOBBY_BAD_INPUT', 'note length');
    note = t.length > 0 ? t : null;
  }
  return { displayName: name, partySize: size, note };
}
