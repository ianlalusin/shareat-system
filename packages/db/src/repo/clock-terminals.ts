/** The only place SQL is written for clock terminals. T-159. */
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../client';
import { clockTerminals } from '../../schema/clock-terminals';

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
}

export async function insertTerminal(
  tx: Tx,
  input: { id: string; orgId: string; storeId: string; label: string; firebaseUid: string; provisionedBy: string },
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

/** Stamped by the ingestor on every batch. A terminal silent for a day is an operational signal. */
export async function touchLastSeen(tx: Tx, id: string, at: Date): Promise<void> {
  await tx.update(clockTerminals).set({ lastSeenAt: at }).where(eq(clockTerminals.id, id));
}
