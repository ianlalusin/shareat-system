/**
 * T-721 - the cashier / server side of the diner table join: issue the table code of an open dine-in table, and re-issue it ("New code").
 * docs/tasks/721-diner-table-join.md rules 1-5, 8.
 *
 * Every function: authorize `record_sale` at the store FIRST, then the store's POS switch (test or live), then the customer-app switch, then the table. One live code per
 * session (the database holds it); issuing again returns the live code unchanged, re-issuing ends it and makes version + 1, which signs every phone of the old version out.
 * Audited `diner_join.issued` / `diner_join.reissued` in the same transaction: ids, version, expiry and counts - never the code itself.
 */
import { randomInt } from 'node:crypto';
import { authorize, type Actor } from '@shareat/auth';
import { dinerJoinRepo, posV2Repo, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { standLabel } from '../pos/stand-label';
import { isUniqueViolation, lockOpenSession } from '../pos/order';
import { audit, requireContext, uuidInput } from '../pos/shared';
import { loadRuleBook } from '../business-rules/rules';
import { RefusalError, refuse } from '../shared/refusal';
import { DINER_CODE_ALPHABET, DINER_CODE_ATTEMPTS, DINER_CODE_LENGTH } from './constants';
import { DinerRefusal, dinerRefusal } from './refusal';
import { joinUrlFor, type JoinLinkDeps } from './qr';
import { storeAllowsDiner } from './switches';

export interface IssuedDinerCode {
  readonly storeId: string;
  readonly sessionId: string;
  readonly code: string;
  readonly version: number;
  readonly expiresAt: Date;
  /** The join link the QR carries; null when DINER_JOIN_SECRET / DINER_BASE_URL are not configured (the code still works by typing). */
  readonly joinUrl: string | null;
  readonly tableLabel: string;
  readonly storeName: string;
}

export interface DinerCodeInput {
  readonly storeId: string;
  readonly sessionId: string;
  /** The paired tablet's pairing id, or null from a phone browser. */
  readonly pairingId: string | null;
}

/** The two customer rules on today's business date. */
export async function readCustomerRules(tx: Tx, orgId: string, onDate: string = toBusinessDate()): Promise<{ appEnabled: boolean; joinCodeHours: number }> {
  const book = await loadRuleBook(tx, orgId, ['customer.app_enabled', 'customer.join_code_hours']);
  return { appEnabled: book.valueOn('customer.app_enabled', onDate).flag(), joinCodeHours: book.valueOn('customer.join_code_hours', onDate).hours() };
}

export function newDinerCode(): string {
  let out = '';
  for (let i = 0; i < DINER_CODE_LENGTH; i++) out += DINER_CODE_ALPHABET[randomInt(DINER_CODE_ALPHABET.length)];
  return out;
}

/** The shared gate. Returns the locked open session, the store's name and the rules. A refusal is a plain sentence. */
async function gate(tx: Tx, actor: Actor, input: DinerCodeInput) {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const storeId = uuidInput(input.storeId, 'The store id');
  const sessionId = uuidInput(input.sessionId, 'The table id');
  await requireContext(tx, actor, storeId, input.pairingId, true);
  const rules = await readCustomerRules(tx, actor.orgId);
  const store = await dinerJoinRepo.getStoreForDiner(tx, actor.orgId, storeId); // the staff role reads the same columns
  // T-727 rule 1: the org switch AND the store's switch AND the POS mode, through the one shared helper.
  if (!rules.appEnabled || !store || !storeAllowsDiner(store)) throw dinerRefusal('DINER_OFF', 'customer app or store switch off');
  const session = await lockOpenSession(tx, actor.orgId, storeId, sessionId).catch((err: unknown) => {
    // typed, so a slip printing by itself can tell a table that is already closed from a fault; the sentence stays the same
    throw err instanceof RefusalError ? new DinerRefusal('DINER_ENDED', err.message, err.userMessage) : err;
  });
  if (session.mode !== 'dine_in' || session.standId === null) throw refuse('diner: code on a take-out order', 'Only an open dine-in table has a table code.');
  const stand = await posV2Repo.getStand(tx, actor.orgId, storeId, session.standId);
  return { storeId, sessionId, session, rules, storeName: store.name, tableLabel: standLabel({ number: stand?.number, name: stand?.name }) };
}

async function insertFresh(tx: Tx, actor: Actor, g: { storeId: string; sessionId: string; rules: { joinCodeHours: number } }, version: number, pairingId: string | null) {
  for (let attempt = 0; attempt < DINER_CODE_ATTEMPTS; attempt++) {
    const code = newDinerCode();
    try {
      // A savepoint, so a collision with a live code of the organisation does not abort the caller's transaction.
      return await tx.transaction((sp) =>
        dinerJoinRepo.insertCode(sp, { orgId: actor.orgId, storeId: g.storeId, sessionId: g.sessionId, code, version, issuedBy: actor.personId, issuedOnPairingId: pairingId, lifeHours: g.rules.joinCodeHours }),
      );
    } catch (err) {
      if (isUniqueViolation(err, 'diner_join_codes_live_code_key')) continue;
      throw err;
    }
  }
  throw refuse('diner: no free code after retries', 'Could not make a table code just now. Try again.');
}

const viewOf = (g: { storeId: string; sessionId: string; storeName: string; tableLabel: string }, row: { code: string; version: number; expiresAt: Date }, link: JoinLinkDeps): IssuedDinerCode => ({
  storeId: g.storeId,
  sessionId: g.sessionId,
  code: row.code,
  version: row.version,
  expiresAt: row.expiresAt,
  joinUrl: joinUrlFor(row, link),
  tableLabel: g.tableLabel,
  storeName: g.storeName,
});

/** The table's live code, made if there is none (the "Table code" button). Asking twice returns the same code. */
export async function issueDinerJoinCode(tx: Tx, actor: Actor, input: DinerCodeInput, link: JoinLinkDeps): Promise<IssuedDinerCode> {
  const g = await gate(tx, actor, input);
  await dinerJoinRepo.endDeadCodes(tx, actor.orgId);
  const live = await dinerJoinRepo.getLiveCodeOfSession(tx, actor.orgId, g.sessionId);
  if (live) return viewOf(g, live, link);
  await endCodeAndSignOut(tx, actor.orgId, g.sessionId, null); // DEF-1125: phones of a code that ran out are dead already; left live, the one-live-row-per-device index refuses them the new code
  const version = (await dinerJoinRepo.maxVersionOfSession(tx, actor.orgId, g.sessionId)) + 1;
  const row = await insertFresh(tx, actor, g, version, input.pairingId);
  const at = new Date();
  await audit(tx, actor, 'diner_join.issued', { storeId: g.storeId, entityId: row.id, pairingId: input.pairingId, at, after: { sessionId: g.sessionId, version, expiresAt: row.expiresAt.toISOString() } });
  return viewOf(g, row, link);
}

/**
 * THE way a live code ends and its phones are signed out (T-727 rule 6: "reuse the path re-issue already uses; no second copy"). Re-issue calls it with reason 'reissued'; the ERP
 * Table codes page calls it with 'cleared'. With no live code (`code` null) it only signs the phones out. Returns how many phones were signed out.
 */
export async function endCodeAndSignOut(tx: Tx, orgId: string, sessionId: string, code: { id: string; reason: 'reissued' | 'cleared' } | null): Promise<number> {
  if (code) await dinerJoinRepo.endCode(tx, orgId, code.id, code.reason);
  return dinerJoinRepo.revokeParticipants(tx, orgId, sessionId);
}

/** "New code": ends the live code, makes version + 1 and signs out every phone that joined under the old one. */
export async function reissueDinerJoinCode(tx: Tx, actor: Actor, input: DinerCodeInput, link: JoinLinkDeps): Promise<IssuedDinerCode & { signedOut: number }> {
  const g = await gate(tx, actor, input);
  await dinerJoinRepo.endDeadCodes(tx, actor.orgId);
  const live = await dinerJoinRepo.getLiveCodeOfSession(tx, actor.orgId, g.sessionId);
  const signedOut = await endCodeAndSignOut(tx, actor.orgId, g.sessionId, live ? { id: live.id, reason: 'reissued' } : null);
  const version = (await dinerJoinRepo.maxVersionOfSession(tx, actor.orgId, g.sessionId)) + 1;
  const row = await insertFresh(tx, actor, g, version, input.pairingId);
  const at = new Date();
  await audit(tx, actor, 'diner_join.reissued', {
    storeId: g.storeId,
    entityId: row.id,
    pairingId: input.pairingId,
    at,
    before: live ? { version: live.version } : null,
    after: { sessionId: g.sessionId, version, expiresAt: row.expiresAt.toISOString(), signedOut },
  });
  return { ...viewOf(g, row, link), signedOut };
}

/**
 * The lobby hand-off (DEF-1019): the join link of a table a lobby party was just seated at, or null when the app is off, the table is not open dine-in on the server yet, or the
 * link is not configured. It NEVER refuses: a seat must not fail because a phone link could not be made. Runs under the seating cashier's own `record_sale`.
 */
export async function joinUrlForSeat(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }, link: JoinLinkDeps): Promise<string | null> {
  try {
    const sp = await tx.transaction((inner) => issueDinerJoinCode(inner, actor, { storeId: input.storeId, sessionId: input.sessionId, pairingId: null }, link));
    return sp.joinUrl;
  } catch (err) {
    if (err instanceof DinerRefusal) return null;
    if (err && typeof err === 'object' && 'userMessage' in err) return null; // a plain refusal (off, not found, wrong mode): no link
    throw err;
  }
}

export { dinerRefusal };
