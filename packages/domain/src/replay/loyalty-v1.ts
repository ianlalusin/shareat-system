/**
 * T-734 S5 - what a v1 loyalty document says, as plain checks (pure: no database, no clock). docs/tasks/734-loyalty-c8.md "S5 - Replay kinds", facts F1, F7, F10, F17-F18 and the S0 answers (e).
 *
 * The field names are the REAL ones from a read-only survey of the live documents in shareat-hub-v2 (16 Dec 2026; three documents per collection, so any field outside that list is optional):
 * rewards, customers/{phone}, customers/{phone}/pointsLedger/*, loyaltyRedemptions, legacyLoyaltyCustomers, loyaltyLogs. Anything this file cannot read is REFUSED with a sentence naming the field,
 * never guessed, so the first live run shows the difference on the match page instead of landing a wrong number.
 */
import { createHash } from 'node:crypto';
import { normalizePhone } from '../loyalty/codes';
import { CLAIMED_IN_V1 } from './constants';

type Data = Readonly<Record<string, unknown>>;

export const LOYALTY_REPLAY_KINDS = ['loyalty_reward', 'loyalty_member', 'loyalty_ledger', 'loyalty_redemption', 'loyalty_log'] as const;

/** A v1 login-failure log row older than this is not archived (ruling 15: kept 90 days only). */
export const LOG_FAILURE_KEEP_DAYS = 90;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
/** A real JS number only: a string such as "1e3" or "0x10" is never read as a number. */
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Largest value of a Postgres int4 column (points, counts, sort order). A bigger number is refused here, deterministically, instead of failing in the database on every run. */
export const INT4_MAX = 2_147_483_647;
/** A whole number inside the int4 range (either sign), else null. */
const int4 = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isInteger(n) && Math.abs(n) <= INT4_MAX ? n : null;
};

/** Milliseconds since the epoch from a number (ms), an ISO string, a Firestore Timestamp (`toMillis()`), or its plain form `{_seconds, _nanoseconds}` / `{seconds, nanoseconds}`. */
export function msOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  if (v && typeof v === 'object') {
    const o = v as { toMillis?: unknown; _seconds?: unknown; seconds?: unknown; _nanoseconds?: unknown; nanoseconds?: unknown };
    if (typeof o.toMillis === 'function') {
      const t = (o.toMillis as () => unknown).call(v);
      return typeof t === 'number' && Number.isFinite(t) ? t : null;
    }
    const sec = typeof o._seconds === 'number' ? o._seconds : typeof o.seconds === 'number' ? o.seconds : null;
    if (sec === null) return null;
    const ns = typeof o._nanoseconds === 'number' ? o._nanoseconds : typeof o.nanoseconds === 'number' ? o.nanoseconds : 0;
    return sec * 1000 + Math.floor(ns / 1e6);
  }
  return null;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);

/** A v4-shaped uuid derived from text, so a v1 session or receipt id (a Firestore id, not a uuid) always lands on the same uuid. */
export function derivedUuid(namespace: string, text: string): string {
  const h = createHash('sha256').update(`shareat:v1:${namespace}:${text}`).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

export const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

// ---------------------------------------------------------------------------------------------------------------------
// Rewards (F7)
// ---------------------------------------------------------------------------------------------------------------------
export interface V1Reward {
  readonly name: string;
  readonly description: string | null;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  /** Pesos or percent with two decimals. */
  readonly value: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly maxPerVisit: number;
  readonly maxClaimsPerStore: number | null;
  readonly applicableStoreIds: readonly string[];
  readonly disabledStoreIds: readonly string[];
}

export function parseReward(data: Data): Parsed<V1Reward> {
  const name = str(data['name']);
  if (!name || name.length > 80) return bad('the reward has no name (or one over 80 characters)');
  const cost = int4(data['pointsCost']);
  if (cost === null || cost <= 0) return bad('pointsCost is not a whole number above 0 (or is too large)');
  const type = str(data['type']);
  if (type !== 'fixed' && type !== 'percent') return bad(`the reward type "${String(data['type'])}" is not fixed or percent`);
  const value = num(data['value']);
  if (value === null || value <= 0 || value > 9_999_999_999) return bad('the reward value is not a number above 0 (or is too large)');
  if (type === 'percent' && value > 100) return bad('a percent reward above 100%');
  const perVisit = data['maxPerVisit'] === undefined || data['maxPerVisit'] === null ? 1 : int4(data['maxPerVisit']);
  if (perVisit === null || perVisit < 1) return bad('maxPerVisit is not a whole number from 1');
  const cap = data['maxClaimsPerStore'] === undefined || data['maxClaimsPerStore'] === null ? 0 : int4(data['maxClaimsPerStore']);
  if (cap === null || cap < 0) return bad('maxClaimsPerStore is not a whole number');
  const sort = int4(data['sortOrder']);
  return {
    ok: true,
    value: {
      name,
      description: str(data['description'])?.slice(0, 500) ?? null,
      pointsCost: cost,
      kind: type,
      value: value.toFixed(2),
      active: data['isActive'] !== false,
      sortOrder: sort ?? 0,
      maxPerVisit: perVisit,
      maxClaimsPerStore: cap === 0 ? null : cap,
      applicableStoreIds: strings(data['applicableStoreIds']),
      disabledStoreIds: strings(data['disabledStoreIds']),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Members (F1) and the 106 parked records
// ---------------------------------------------------------------------------------------------------------------------
export interface V1Member {
  /** `+63...`. Never logged. */
  readonly phone: string;
  readonly name: string;
  readonly email: string | null;
  readonly address: string | null;
  readonly birthday: string | null;
  /** A bcrypt hash, carried over for one accepted sign-in; null for a parked record or one with no password. */
  readonly bcryptHash: string | null;
  /** Whole points, never negative. */
  readonly balance: number;
}

/**
 * The phone of a parked `legacyLoyaltyCustomers` record: the doc id when it is a phone, else the first of its `legacyIds` that is one. When nothing in the record is a phone this returns the id
 * itself, so `parseMember` then refuses with "no phone".
 */
export function legacyPhoneId(id: string, data: Data): string {
  if (normalizePhone(id)) return id;
  const alt = strings(data['legacyIds']).find((x) => normalizePhone(x) !== null);
  return alt ?? id;
}

/** A whole bcrypt hash: `$2a|b|x|y$`, two cost digits, then 53 characters (22 of salt, 31 of hash). Anything shorter or odder is not a hash the v1 sign-in could ever have checked. */
const BCRYPT = /^\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export function parseMember(id: string, data: Data, legacy: boolean): Parsed<V1Member> {
  // v1 keeps `status: "parked" | "claimed"` on a parked record (POS src/lib/server/legacy-loyalty.ts:54). A claim leaves newPoints on the record but moves the points to the claimer, so a claimed
  // record landing too would count them twice (audit C1): it is skipped. Only a parked one lands; anything else is not read.
  if (legacy) {
    const status = str(data['status']);
    if (status === 'claimed') return bad(`${CLAIMED_IN_V1}: its points already went to the member who claimed it, so it is not landed again`);
    if (status !== 'parked') return bad(`the parked record's status "${status ?? 'none'}" is not parked or claimed`);
  }
  const phone = normalizePhone(id);
  if (!phone) return bad(legacy ? 'the parked record has no phone (its id and legacyIds are not a Philippine mobile number)' : 'the v1 id is not a Philippine mobile number');
  const name = (str(data['name']) ?? 'Member').slice(0, 120);
  // A parked record has no pointsBalance. What v1's own legacy claim transfers to the claimer is newPoints ONLY (v1 POS src/lib/server/legacy-loyalty.ts:252,326); legacyPoints is never
  // transferred, so it is never read. A parked record with no newPoints transfers nothing: balance 0. A newPoints that is not a whole number >= 0 is refused.
  const field = legacy ? 'newPoints' : 'pointsBalance';
  const rawBal = data[field] === undefined || data[field] === null ? 0 : int4(data[field]);
  if (rawBal === null) return bad(`${field} is not a whole number (or is too large)`);
  if (rawBal < 0) return bad(`${field} is below 0`);
  const bday = str(data['bday']);
  // The caller puts the hash of customers/{phone}/secrets/auth in `passwordHash` (the legacy field on the customer doc itself is the fallback); a parked record has none.
  const hash = legacy ? null : str(data['passwordHash']);
  return {
    ok: true,
    value: {
      phone,
      name,
      email: (str(data['email']) ?? strings(data['emails'])[0] ?? null)?.slice(0, 160) ?? null,
      address: str(data['address'])?.slice(0, 300) ?? null,
      birthday: bday && /^\d{4}-\d{2}-\d{2}/.test(bday) ? bday.slice(0, 10) : null,
      bcryptHash: hash && BCRYPT.test(hash) ? hash : null,
      balance: rawBal,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The points ledger (F17, S0 answer (e)): earn, earn_reversal, redeem, redeem_refund, transfer_in, transfer_out
// ---------------------------------------------------------------------------------------------------------------------
export type V1LedgerKind = 'earn' | 'reverse_earn' | 'redeem' | 'return_redeem' | 'transfer_in' | 'transfer_out';

export interface V1LedgerEntry {
  readonly kind: V1LedgerKind;
  /** Signed as v2 stores it: earn, return_redeem, transfer_in positive; redeem, transfer_out and a take-back negative. */
  readonly points: number;
  readonly shortfall: number;
  readonly atMs: number | null;
  readonly receiptId: string | null;
  readonly sessionId: string | null;
  readonly storeId: string | null;
}

const LEDGER_TYPES: Readonly<Record<string, V1LedgerKind>> = {
  earn: 'earn',
  earn_reversal: 'reverse_earn',
  redeem: 'redeem',
  redeem_refund: 'return_redeem',
  transfer_in: 'transfer_in',
  transfer_out: 'transfer_out',
};

export function parseLedgerEntry(data: Data): Parsed<V1LedgerEntry> {
  const type = str(data['type']);
  const kind = type ? LEDGER_TYPES[type] : undefined;
  if (!kind) return bad(`the v1 ledger entry type "${type ?? 'none'}" is not one the replay knows`);
  // `amount` on a v1 ledger entry is the bill's pesos, never the points: only `points` is read.
  const raw = int4(data['points']);
  if (raw === null) return bad('the entry has no whole number of points (or it is too large)');
  const magnitude = Math.abs(raw);
  let shortfall = 0;
  if (kind === 'reverse_earn') {
    const requested = int4(data['requestedPoints']);
    const given = int4(data['shortfall']);
    shortfall = given !== null && given >= 0 ? given : requested !== null ? Math.max(0, requested - magnitude) : 0;
    if (magnitude === 0 && shortfall === 0) return bad('a take-back of 0 points with no shortfall changes nothing');
  } else if (magnitude === 0) {
    return bad('the entry is 0 points');
  }
  const sign = kind === 'earn' || kind === 'return_redeem' || kind === 'transfer_in' ? 1 : -1;
  return {
    ok: true,
    value: {
      kind,
      points: sign * magnitude === 0 ? 0 : sign * magnitude,
      shortfall,
      atMs: msOf(data['createdAt']),
      receiptId: str(data['receiptId']),
      sessionId: str(data['sessionId']),
      storeId: str(data['storeId']),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Redemptions (F10)
// ---------------------------------------------------------------------------------------------------------------------
export interface V1Redemption {
  readonly code: string;
  readonly phone: string;
  readonly rewardId: string;
  readonly pointsCost: number;
  readonly status: 'held' | 'applied' | 'released' | 'cancelled';
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly appliedAt: Date | null;
  readonly storeId: string | null;
  readonly sessionId: string;
  /** v1's receipt id: present once the bill was paid. */
  readonly receiptId: string | null;
  readonly refunded: boolean;
}

const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export function parseRedemption(id: string, data: Data, now: Date): Parsed<V1Redemption> {
  const code = (str(data['code']) ?? '').toUpperCase();
  if (!CODE.test(code)) return bad('the code is not 6 characters of the loyalty alphabet');
  const phone = normalizePhone(str(data['phone']) ?? '');
  if (!phone) return bad('the redemption has no valid member phone');
  const rewardId = str(data['rewardId']);
  if (!rewardId) return bad('the redemption names no reward');
  const cost = int4(data['pointsCost']);
  if (cost === null || cost <= 0) return bad('pointsCost is not a whole number above 0 (or is too large)');
  const created = msOf(data['createdAtClientMs'] ?? data['createdAt']);
  const expires = msOf(data['expiresAtMs']);
  if (created === null || expires === null) return bad('the redemption has no created or expiry time');
  const appliedMs = msOf(data['appliedAtMs']);
  const receiptId = str(data['appliedReceiptId']);
  const refunded = msOf(data['refundedAtMs']) !== null;
  const v1 = str(data['status']);
  let status: V1Redemption['status'];
  if (v1 === 'active') status = expires > now.getTime() ? 'held' : 'released';
  else if (v1 === 'applied') status = refunded ? 'released' : 'applied';
  else if (v1 === 'expired') status = 'released';
  else if (v1 === 'cancelled') status = 'cancelled';
  else return bad(`the redemption status "${v1 ?? 'none'}" is not active, applied, expired or cancelled`);
  if (status === 'applied' && appliedMs === null) return bad('an applied code has no applied time');
  return {
    ok: true,
    value: {
      code,
      phone,
      rewardId,
      pointsCost: cost,
      status,
      createdAt: new Date(created),
      expiresAt: new Date(expires),
      appliedAt: appliedMs === null ? null : new Date(appliedMs),
      storeId: str(data['appliedStoreId']),
      sessionId: str(data['appliedSessionId']) ?? str(data['id']) ?? id,
      receiptId,
      refunded,
    },
  };
}

/** The points a v1 redemption still holds, by v1's own rule (active and not expired, or applied and not yet paid). Used for the match amount. */
export function heldPoints(r: V1Redemption): number {
  return r.status === 'held' || (r.status === 'applied' && r.receiptId === null) ? r.pointsCost : 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Logs (F18)
// ---------------------------------------------------------------------------------------------------------------------
export interface V1Log {
  readonly type: string;
  readonly atMs: number | null;
  readonly failure: boolean;
  /** `+63...` or null (never logged, never stored). */
  readonly phone: string | null;
}

export function parseLog(id: string, data: Data): Parsed<V1Log> {
  const type = str(data['type']);
  if (!type) return bad('the log row has no type');
  const failure = /fail|wrong|invalid|denied/i.test(type);
  return { ok: true, value: { type: type.slice(0, 60), atMs: msOf(data['createdAt']), failure, phone: normalizePhone(str(data['phone']) ?? '') } };
}
