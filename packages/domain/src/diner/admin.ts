/**
 * T-727 - the ERP controls for the diner app, store side: the store's on/off switch and the live table codes. docs/tasks/727-diner-erp-controls.md rules 1, 6.
 *
 * Every function: `authorize(manage_customer_app)` at the store FIRST, then the input is judged, then the write, audited in the same transaction. Nothing here re-implements a
 * join rule: ending a code goes through `endCodeAndSignOut`, the same path re-issue uses.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, dinerJoinRepo, posStoreModeRepo, type Tx } from '@shareat/db';
import { standLabel } from '../pos/stand-label';
import { uuidInput } from '../pos/shared';
import { gone, refuse } from '../shared/refusal';
import { endCodeAndSignOut } from './issue';

const CAPABILITY = 'manage_customer_app' as const;

/** Switch the diner app on or off at ONE store. The org master switch (a business rule) and the POS mode still apply on top (see `dinerAppOnForStore`). A repeat writes nothing. */
export async function setStoreDinerApp(tx: Tx, actor: Actor, input: { storeId: unknown; enabled: unknown }): Promise<{ outcome: 'changed' | 'unchanged'; enabled: boolean }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  if (typeof input.enabled !== 'boolean') throw refuse('diner: store switch is not a boolean', 'Choose on or off.');
  const enabled = input.enabled;
  const { row } = await posStoreModeRepo.ensureOffRow(tx, { orgId: actor.orgId, storeId, changedBy: actor.personId });
  if (row.dinerAppEnabled === enabled) return { outcome: 'unchanged', enabled };
  await posStoreModeRepo.setDinerAppEnabled(tx, actor.orgId, storeId, { enabled, changedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_app.store_set',
    storeId,
    entityId: row.id,
    before: { enabled: row.dinerAppEnabled },
    after: { enabled },
    source: 'web',
  });
  return { outcome: 'changed', enabled };
}

export interface DinerCodeView {
  readonly id: string;
  readonly tableLabel: string;
  readonly code: string;
  readonly issuedByName: string | null;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly phones: number;
}

/** The store's live table codes. Gated like the writes: a person who may not end a code may not read the codes either (a live code lets anyone with a phone join that table). */
export async function listDinerCodes(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<DinerCodeView[]> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const rows = await dinerJoinRepo.listLiveCodesForStore(tx, actor.orgId, storeId);
  return rows.map((r) => ({
    id: r.id,
    tableLabel: standLabel({ number: r.tableNumber, name: r.tableName }),
    code: r.code,
    issuedByName: r.issuedByName,
    issuedAt: r.issuedAt,
    expiresAt: r.expiresAt,
    phones: r.phones,
  }));
}

/** "End code": the live code stops working now and every phone that joined it is signed out. Audited `diner_join.cleared` (ids and counts, never the code). */
export async function endDinerJoinCode(tx: Tx, actor: Actor, input: { storeId: unknown; codeId: unknown }): Promise<{ signedOut: number }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const codeId = uuidInput(input.codeId, 'That table code');
  const live = await dinerJoinRepo.getLiveCodeForStoreById(tx, actor.orgId, storeId, codeId);
  if (!live) throw gone(`diner: code ${codeId} is not live at store ${storeId}`, 'table code');
  const signedOut = await endCodeAndSignOut(tx, actor.orgId, live.sessionId, { id: live.id, reason: 'cleared' });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_join.cleared',
    storeId,
    entityId: live.id,
    before: { version: live.version },
    after: { sessionId: live.sessionId, version: live.version, signedOut },
    source: 'web',
  });
  return { signedOut };
}
