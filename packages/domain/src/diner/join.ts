/**
 * T-721 - the diner's side of the table join: a phone presents a typed code or a QR and is admitted to the table, or refused in one plain sentence.
 * docs/tasks/721-diner-table-join.md rules 1-8. Runs on the transaction of `withDinerPrincipal` (the NOLOGIN role `shareat_diner`, migration 0323): it can read only the store
 * name, an open table's label and head count, the live code, the participants and the rule that switches the app on - and write only its own participant row.
 *
 * Order of the checks, so a stranger learns nothing a slip holder does not already know: the code must match a LIVE code (else DINER_NO_MATCH, which the route counts as a wrong
 * try); then the store's switches (DINER_OFF); then the table must still be open dine-in and the code inside its life (DINER_ENDED); then the seat limit (DINER_FULL).
 * Admission takes one advisory lock per table, so two phones cannot both take the last seat.
 */
import { dinerJoinRepo, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';
import { standLabel } from '../pos/stand-label';
import { billedHeads } from '../pos/shared';
import { DINER_CODE_SHAPE } from './constants';
import { dinerRefusal } from './refusal';
import type { JoinTokenPayload } from './qr';

export interface JoinedTable {
  readonly orgId: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly version: number;
  readonly tableLabel: string;
  /** When the code (and so this phone's cookie) ends; the route caps its signed cookie at this. */
  readonly expiresAt: Date;
}

export interface JoinWho {
  readonly orgId: string;
  /** HMAC of the device cookie. */
  readonly deviceHash: string;
  /** HMAC of the client address bucket. */
  readonly ipHash: string;
}

const POS_ON = new Set(['test', 'live']);

/** The text a diner typed, as a code: trimmed, upper-cased; null when it cannot be one (so it is never looked up). */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim().toUpperCase();
  return DINER_CODE_SHAPE.test(t) ? t : null;
}

async function appIsOn(tx: Tx, orgId: string): Promise<boolean> {
  const book = await loadRuleBook(tx, orgId, ['customer.app_enabled']);
  return book.valueOn('customer.app_enabled', toBusinessDate()).flag();
}

async function admit(tx: Tx, who: JoinWho, row: dinerJoinRepo.TableOfCode): Promise<JoinedTable> {
  const store = await dinerJoinRepo.getStoreForDiner(tx, who.orgId, row.storeId);
  if (!store || !POS_ON.has(store.posMode ?? 'off') || !(await appIsOn(tx, who.orgId))) throw dinerRefusal('DINER_OFF', 'customer app or pos switch off');
  if (row.sessionStatus !== 'open' || row.sessionMode !== 'dine_in' || row.standId === null || !row.inLife) throw dinerRefusal('DINER_ENDED', 'table closed or code expired');

  await dinerJoinRepo.lockSessionJoin(tx, row.sessionId);
  const stand = await dinerJoinRepo.getStandForDiner(tx, who.orgId, row.storeId, row.standId);
  const tableLabel = standLabel({ number: stand?.number, name: stand?.name });
  const base = { orgId: who.orgId, storeId: row.storeId, storeName: store.name, sessionId: row.sessionId, version: row.version, tableLabel, expiresAt: row.expiresAt };

  const mine = await dinerJoinRepo.findParticipantByDevice(tx, who.orgId, row.sessionId, who.deviceHash);
  if (mine && mine.joinVersion === row.version) {
    await dinerJoinRepo.touchIp(tx, who.orgId, mine.id, who.ipHash); // a device that joins again keeps its slot
    return { ...base, participantId: mine.id };
  }
  const seats = billedHeads(row.headsCashier, row.headsServer);
  if ((await dinerJoinRepo.countLiveParticipants(tx, who.orgId, row.sessionId, row.version)) >= seats) throw dinerRefusal('DINER_FULL', 'seat limit');
  const participantId = await dinerJoinRepo.insertParticipant(tx, { orgId: who.orgId, storeId: row.storeId, sessionId: row.sessionId, joinVersion: row.version, deviceHash: who.deviceHash, ipHash: who.ipHash });
  return { ...base, participantId };
}

/** The six-character code typed on the pad. A code that is not a live code is DINER_NO_MATCH (a wrong try). */
export async function joinTableByCode(tx: Tx, who: JoinWho, rawCode: unknown): Promise<JoinedTable> {
  const code = cleanCode(rawCode);
  if (!code) throw dinerRefusal('DINER_NO_MATCH', 'not a code shape');
  const row = await dinerJoinRepo.findLiveCodeByText(tx, who.orgId, code);
  if (!row) throw dinerRefusal('DINER_NO_MATCH', 'no live code');
  return admit(tx, who, row);
}

/** A scanned link whose signature the route has already verified. The link must carry the table's CURRENT version ("Use the latest slip."). */
export async function joinTableByQr(tx: Tx, who: JoinWho, payload: JoinTokenPayload): Promise<JoinedTable> {
  const row = await dinerJoinRepo.findLiveCodeOfSession(tx, who.orgId, payload.s, payload.i);
  if (!row) throw dinerRefusal('DINER_ENDED', 'no live code for the linked table');
  if (row.version !== payload.v) throw dinerRefusal('DINER_OLD_QR', 'link version is not current');
  return admit(tx, who, row);
}

/**
 * Every later diner call re-checks (rule 6 and the spec's cookie paragraph): the participant is not revoked, joined under the table's CURRENT version, the table is still open
 * and the code has not ended or run out. Any failure is DINER_ENDED: the phone goes back to the join screen.
 */
export async function checkDinerParticipant(tx: Tx, a: { orgId: string; sessionId: string; participantId: string; version: number }): Promise<{ storeId: string; storeName: string; tableLabel: string }> {
  const p = await dinerJoinRepo.getParticipant(tx, a.orgId, a.participantId);
  if (!p || p.revoked || p.sessionId !== a.sessionId || p.joinVersion !== a.version) throw dinerRefusal('DINER_ENDED', 'participant revoked or stale');
  const row = await dinerJoinRepo.findLiveCodeOfSessionById(tx, a.orgId, a.sessionId);
  if (!row || row.version !== a.version || !row.inLife || row.sessionStatus !== 'open' || row.sessionMode !== 'dine_in' || row.standId === null) throw dinerRefusal('DINER_ENDED', 'code ended');
  const store = await dinerJoinRepo.getStoreForDiner(tx, a.orgId, row.storeId);
  if (!store || !POS_ON.has(store.posMode ?? 'off') || !(await appIsOn(tx, a.orgId))) throw dinerRefusal('DINER_OFF', 'customer app or pos switch off');
  const stand = await dinerJoinRepo.getStandForDiner(tx, a.orgId, row.storeId, row.standId);
  return { storeId: row.storeId, storeName: store.name, tableLabel: standLabel({ number: stand?.number, name: stand?.name }) };
}
