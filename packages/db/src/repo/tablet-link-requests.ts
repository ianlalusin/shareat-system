/**
 * The only place SQL is written for `tablet_link_requests` (T-766 S1, migration 0354).
 *
 * Two doors. The CLAIM and the POLL run on the auth door (`authTransaction`, no org yet - the tablet has no session): they find a request by the keyed hash of the secret the tablet
 * holds (`claim`, `markContested`, `findByDeviceDigest`). Everything else runs under the org principal and names the org. Nothing here deletes.
 * No function returns `code_digest` or `device_digest`; `match_code` is returned ONLY to the poll's own device (`findByDeviceDigest`) and to the approve step's comparison (`getForUpdate`).
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { tabletLinkRequests, type TabletLinkDecision } from '../../schema/tablet-link-requests';

export interface RequestRow {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly claimedAt: Date | null;
  readonly deviceNote: string | null;
  readonly contestedAt: Date | null;
  readonly wrongCodes: number;
  readonly decision: TabletLinkDecision | null;
  readonly pairingId: string | null;
  /** On the DATABASE's clock: claimed and still inside the approve window. */
  readonly approveWindowOpen: boolean;
  /** On the DATABASE's clock: the QR itself is still inside its own window. */
  readonly codeWindowOpen: boolean;
}

const cols = (approveSeconds: number) => ({
  id: tabletLinkRequests.id,
  orgId: tabletLinkRequests.orgId,
  storeId: tabletLinkRequests.storeId,
  createdBy: tabletLinkRequests.createdBy,
  createdAt: tabletLinkRequests.createdAt,
  expiresAt: tabletLinkRequests.expiresAt,
  claimedAt: tabletLinkRequests.claimedAt,
  deviceNote: tabletLinkRequests.deviceNote,
  contestedAt: tabletLinkRequests.contestedAt,
  wrongCodes: tabletLinkRequests.wrongCodes,
  decision: tabletLinkRequests.decision,
  pairingId: tabletLinkRequests.pairingId,
  approveWindowOpen: sql<boolean>`(${tabletLinkRequests.claimedAt} is not null and now() <= ${tabletLinkRequests.claimedAt} + make_interval(secs => ${approveSeconds}))`,
  codeWindowOpen: sql<boolean>`(now() < ${tabletLinkRequests.expiresAt})`,
});

/** A new request. Expires `codeSeconds` after now (the database's clock). */
export async function insert(tx: Tx, input: { orgId: string; storeId: string; codeDigest: string; createdBy: string; codeSeconds: number }): Promise<{ id: string }> {
  const [row] = await tx
    .insert(tabletLinkRequests)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      codeDigest: input.codeDigest,
      createdBy: input.createdBy,
      expiresAt: sql`now() + make_interval(secs => ${input.codeSeconds})`,
    })
    .returning({ id: tabletLinkRequests.id });
  return { id: row!.id }; // ! is safe: a successful insert .returning() always yields its row
}

/** A person's OPEN requests at a store (not decided), `FOR UPDATE`: a new request cancels them. */
export async function listOpenForCreatorForUpdate(tx: Tx, orgId: string, storeId: string, createdBy: string): Promise<{ id: string }[]> {
  return tx
    .select({ id: tabletLinkRequests.id })
    .from(tabletLinkRequests)
    .where(and(eq(tabletLinkRequests.orgId, orgId), eq(tabletLinkRequests.storeId, storeId), eq(tabletLinkRequests.createdBy, createdBy), isNull(tabletLinkRequests.decidedAt)))
    .for('update');
}

/** One request, for the manager's page (no digest, no match code). Read-only; the caller authorizes at `storeId`. */
export async function getById(tx: Tx, orgId: string, id: string, approveSeconds: number): Promise<RequestRow | undefined> {
  const [row] = await tx.select(cols(approveSeconds)).from(tabletLinkRequests).where(and(eq(tabletLinkRequests.orgId, orgId), eq(tabletLinkRequests.id, id))).limit(1);
  return row;
}

/** The approve step: the row `FOR UPDATE`, with the match code to compare. Never returned to a page. */
export async function getForUpdate(tx: Tx, orgId: string, id: string, approveSeconds: number): Promise<(RequestRow & { matchCode: string | null; deviceDigest: string | null }) | undefined> {
  const [row] = await tx
    .select({ ...cols(approveSeconds), matchCode: tabletLinkRequests.matchCode, deviceDigest: tabletLinkRequests.deviceDigest })
    .from(tabletLinkRequests)
    .where(and(eq(tabletLinkRequests.orgId, orgId), eq(tabletLinkRequests.id, id)))
    .limit(1)
    .for('update');
  return row;
}

/** A wrong match code was typed: counts it and returns the new count. */
export async function addWrongCode(tx: Tx, orgId: string, id: string): Promise<number> {
  const [row] = await tx
    .update(tabletLinkRequests)
    .set({ wrongCodes: sql`${tabletLinkRequests.wrongCodes} + 1` })
    .where(and(eq(tabletLinkRequests.orgId, orgId), eq(tabletLinkRequests.id, id)))
    .returning({ n: tabletLinkRequests.wrongCodes });
  return row!.n; // ! is safe: the caller holds the row FOR UPDATE
}

/** Decides a still-undecided request. True when this call decided it. */
export async function decide(tx: Tx, orgId: string, id: string, input: { decision: TabletLinkDecision; decidedBy: string; pairingId?: string | null }): Promise<boolean> {
  const rows = await tx
    .update(tabletLinkRequests)
    .set({ decision: input.decision, decidedBy: input.decidedBy, decidedAt: sql`now()`, pairingId: input.pairingId ?? null })
    .where(and(eq(tabletLinkRequests.orgId, orgId), eq(tabletLinkRequests.id, id), isNull(tabletLinkRequests.decidedAt)))
    .returning({ id: tabletLinkRequests.id });
  return rows.length === 1;
}

// ---- the auth door: no org, no session. The secret the tablet holds is the proof. ----

/**
 * ⭐ FIRST CLAIM WINS, atomically: one UPDATE that matches only an unclaimed, undecided, unexpired request whose QR secret hashes to `codeDigest`. Returns the request's org and store
 * (for the audit trail) when THIS call won; undefined when it did not (unknown, wrong secret, expired, already claimed or decided - the caller cannot tell which).
 */
export async function claim(
  tx: Tx,
  input: { id: string; codeDigest: string; deviceDigest: string; matchCode: string; deviceNote: string },
): Promise<{ orgId: string; storeId: string } | undefined> {
  const [row] = await tx
    .update(tabletLinkRequests)
    .set({ claimedAt: sql`now()`, deviceDigest: input.deviceDigest, matchCode: input.matchCode, deviceNote: input.deviceNote })
    .where(
      and(
        eq(tabletLinkRequests.id, input.id),
        eq(tabletLinkRequests.codeDigest, input.codeDigest),
        isNull(tabletLinkRequests.claimedAt),
        isNull(tabletLinkRequests.decidedAt),
        sql`${tabletLinkRequests.expiresAt} > now()`,
      ),
    )
    .returning({ orgId: tabletLinkRequests.orgId, storeId: tabletLinkRequests.storeId, createdBy: tabletLinkRequests.createdBy });
  return row ? { orgId: row.orgId, storeId: row.storeId } : undefined;
}

/**
 * A SECOND device presented a code that is already claimed (and not yet decided): the request is marked contested, so Approve is off and the first tablet is told. Needs the QR
 * secret's digest too, so nobody can contest a request by its id alone. Returns the org and store for ANY such presentation (the 2nd, 3rd... device all hear "already used"), and `fresh`
 * is true only for the call that marked it, so the audit row is written once.
 */
export async function markContested(tx: Tx, input: { id: string; codeDigest: string }): Promise<{ orgId: string; storeId: string; fresh: boolean } | undefined> {
  const [row] = await tx
    .update(tabletLinkRequests)
    .set({ contestedAt: sql`coalesce(${tabletLinkRequests.contestedAt}, now())` })
    .where(
      and(
        eq(tabletLinkRequests.id, input.id),
        eq(tabletLinkRequests.codeDigest, input.codeDigest),
        sql`${tabletLinkRequests.claimedAt} is not null`,
        isNull(tabletLinkRequests.decidedAt),
      ),
    )
    .returning({ orgId: tabletLinkRequests.orgId, storeId: tabletLinkRequests.storeId, fresh: sql<boolean>`(${tabletLinkRequests.contestedAt} = now())` });
  return row;
}

export interface DeviceRequest {
  readonly id: string;
  readonly orgId: string;
  readonly matchCode: string;
  readonly contested: boolean;
  readonly decision: TabletLinkDecision | null;
  readonly approveWindowOpen: boolean;
}

/** The poll: the request THIS tablet claimed, found by the keyed hash of its own cookie. Includes the tablet's own match code (it is shown on this tablet only). */
export async function findByDeviceDigest(tx: Tx, deviceDigest: string, approveSeconds: number): Promise<DeviceRequest | undefined> {
  const [row] = await tx
    .select({
      id: tabletLinkRequests.id,
      orgId: tabletLinkRequests.orgId,
      matchCode: tabletLinkRequests.matchCode,
      contestedAt: tabletLinkRequests.contestedAt,
      decision: tabletLinkRequests.decision,
      approveWindowOpen: sql<boolean>`(${tabletLinkRequests.claimedAt} is not null and now() <= ${tabletLinkRequests.claimedAt} + make_interval(secs => ${approveSeconds}))`,
    })
    .from(tabletLinkRequests)
    .where(eq(tabletLinkRequests.deviceDigest, deviceDigest))
    .limit(1);
  if (!row || row.matchCode === null) return undefined;
  return { id: row.id, orgId: row.orgId, matchCode: row.matchCode, contested: row.contestedAt !== null, decision: row.decision, approveWindowOpen: row.approveWindowOpen };
}

/**
 * T-766 S2 (the daily job): delete link requests older than `days` days, in EVERY org, whatever their state. ⛔ Runs only under the SYSTEM role (`systemTransaction`): the app role has no
 * DELETE grant on this table, and that is right. A request holds only keyed hashes and a 4-digit code that stopped working minutes after it was made. Returns how many were deleted.
 */
export async function deleteOlderThan(tx: Tx, days: number): Promise<number> {
  const rows = await tx.delete(tabletLinkRequests).where(sql`${tabletLinkRequests.createdAt} < now() - make_interval(days => ${days})`).returning({ id: tabletLinkRequests.id });
  return rows.length;
}
