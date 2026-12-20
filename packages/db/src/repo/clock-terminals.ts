/** The only place SQL is written for clock terminals. T-159. */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { clockTerminals } from '../../schema/clock-terminals';
import { posTabletPairings } from '../../schema/pos-tablet-pairings';

export interface ClockTerminalRow {
  id: string;
  orgId: string;
  storeId: string;
  label: string;
  firebaseUid: string;
  provisionedBy: string | null;
  provisionedAt: Date;
  activatedAt: Date | null;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokeReason: string | null;
  /** T-766 S2: the tablet (`pos_tablet_pairings.id`) this terminal belongs to, or null for a terminal set up by the pasted token. */
  pairingId: string | null;
}

export async function insertTerminal(
  tx: Tx,
  input: { id: string; orgId: string; storeId: string; label: string; firebaseUid: string; provisionedBy: string; pairingId?: string | null },
): Promise<ClockTerminalRow> {
  const [row] = await tx.insert(clockTerminals).values(input).returning();
  return row as ClockTerminalRow;
}

/**
 * T-659 S2: which organisation a LIVE clock terminal belongs to, from its id and the store its token names. Read through the auth door (`resolveClockTerminal`), because the face
 * clock's "who is this" call arrives from a tablet that has proved only its own Firebase identity: the org is not yet known and must never be taken from the request.
 * A revoked terminal, an unknown id or a store that is not the terminal's own reads as nothing.
 */
export async function findLiveOrg(tx: Tx, id: string, storeId: string): Promise<{ orgId: string } | undefined> {
  const [row] = await tx
    .select({ orgId: clockTerminals.orgId })
    .from(clockTerminals)
    .where(and(eq(clockTerminals.id, id), eq(clockTerminals.storeId, storeId), isNull(clockTerminals.revokedAt)))
    .limit(1);
  return row;
}

/** T-659 S4 (M8): every terminal id of an org, revoked ones too (a revoked tablet can still have left objects in its intake folder). */
export async function listIdsForOrg(tx: Tx, orgId: string): Promise<string[]> {
  const rows = await tx.select({ id: clockTerminals.id }).from(clockTerminals).where(eq(clockTerminals.orgId, orgId));
  return rows.map((r) => r.id);
}

export async function getTerminal(tx: Tx, id: string): Promise<ClockTerminalRow | undefined> {
  const [row] = await tx.select().from(clockTerminals).where(eq(clockTerminals.id, id)).limit(1);
  return row as ClockTerminalRow | undefined;
}

/** Live terminals for a store — provisioned, not revoked. Activation is a separate question. */
export async function listForStore(tx: Tx, storeId: string): Promise<ClockTerminalRow[]> {
  const rows = await tx
    .select()
    .from(clockTerminals)
    .where(and(eq(clockTerminals.storeId, storeId), isNull(clockTerminals.revokedAt)))
    .orderBy(asc(clockTerminals.label));
  return rows as ClockTerminalRow[];
}

export async function markActivated(tx: Tx, id: string, at: Date): Promise<ClockTerminalRow> {
  const [row] = await tx
    .update(clockTerminals)
    .set({ activatedAt: at, updatedAt: new Date() })
    .where(eq(clockTerminals.id, id))
    .returning();
  return row as ClockTerminalRow;
}

export async function markRevoked(
  tx: Tx,
  input: { id: string; at: Date; by: string; reason: string },
): Promise<ClockTerminalRow> {
  const [row] = await tx
    .update(clockTerminals)
    .set({ revokedAt: input.at, revokedBy: input.by, revokeReason: input.reason, updatedAt: new Date() })
    .where(eq(clockTerminals.id, input.id))
    .returning();
  return row as ClockTerminalRow;
}

/**
 * Stamped by the ingestor on every batch. A terminal silent for a day is an operational signal.
 * T-766 S2 (the 30-day rule): when the terminal belongs to a linked tablet, the tablet's pairing is stamped in the same call (same transaction), so a clock-only tablet in daily use never goes
 * dead by the 30-day idle rule. The pairing is found through the terminal's own row, never taken from the caller.
 */
export async function touchLastSeen(tx: Tx, id: string, at: Date): Promise<void> {
  await tx.update(clockTerminals).set({ lastSeenAt: at }).where(eq(clockTerminals.id, id));
  await tx
    .update(posTabletPairings)
    .set({ lastUsedAt: sql`now()` })
    .where(and(isNull(posTabletPairings.revokedAt), sql`${posTabletPairings.id} = (select ${clockTerminals.pairingId} from ${clockTerminals} where ${clockTerminals.id} = ${id})`));
}

/** T-766 S2: the LIVE (not revoked) terminal of one tablet, or nothing. At most one exists (partial unique index, migration 0354). */
export async function getLiveByPairing(tx: Tx, orgId: string, pairingId: string): Promise<ClockTerminalRow | undefined> {
  const [row] = await tx
    .select()
    .from(clockTerminals)
    .where(and(eq(clockTerminals.orgId, orgId), eq(clockTerminals.pairingId, pairingId), isNull(clockTerminals.revokedAt)))
    .limit(1);
  return row as ClockTerminalRow | undefined;
}

/** T-766 S2: which of these tablets have a live clock terminal (for the Tablets page's switch). */
export async function listLiveByPairings(tx: Tx, orgId: string, pairingIds: readonly string[]): Promise<ClockTerminalRow[]> {
  if (pairingIds.length === 0) return [];
  const rows = await tx
    .select()
    .from(clockTerminals)
    .where(and(eq(clockTerminals.orgId, orgId), inArray(clockTerminals.pairingId, [...pairingIds]), isNull(clockTerminals.revokedAt)));
  return rows as ClockTerminalRow[];
}

/** T-766 S2: a tablet's rename reaches its live terminal. Returns the terminal's old name, or null when there is none (or it already has that name). */
export async function renameLiveForPairing(tx: Tx, orgId: string, pairingId: string, label: string): Promise<{ id: string; storeId: string; before: string } | null> {
  const live = await getLiveByPairing(tx, orgId, pairingId);
  if (!live || live.label === label) return null;
  await tx.update(clockTerminals).set({ label, updatedAt: new Date() }).where(eq(clockTerminals.id, live.id));
  return { id: live.id, storeId: live.storeId, before: live.label };
}

/**
 * T-766 S2 (the daily job): every LIVE terminal of the org whose tablet is dead - removed, or not used for `idleDays` days (the database's clock). Rows are returned with the reason to give.
 */
export async function listOfDeadTablets(tx: Tx, orgId: string, idleDays: number): Promise<{ terminal: ClockTerminalRow; reason: string }[]> {
  const rows = await tx
    .select({
      terminal: clockTerminals,
      removed: sql<boolean>`(${posTabletPairings.revokedAt} is not null)`,
    })
    .from(clockTerminals)
    .innerJoin(posTabletPairings, and(eq(posTabletPairings.orgId, clockTerminals.orgId), eq(posTabletPairings.id, clockTerminals.pairingId)))
    .where(
      and(
        eq(clockTerminals.orgId, orgId),
        isNull(clockTerminals.revokedAt),
        sql`(${posTabletPairings.revokedAt} is not null or coalesce(${posTabletPairings.lastUsedAt}, ${posTabletPairings.pairedAt}) <= now() - make_interval(days => ${idleDays}))`,
      ),
    );
  return rows.map((r) => ({ terminal: r.terminal as ClockTerminalRow, reason: r.removed ? 'Tablet removed' : `Tablet unused ${idleDays} days` }));
}
