/**
 * T-732 R1b S2 - the replay's one setting: "Verify old bills" (Ian, 16 Dec 2026, ruling Q1 = (b)). OFF by default.
 * ON: the replay actor, and only it, may mark a replayed supplier bill verified when v1 shows it verified (see `verifyByReplay`). OFF: those bills stay pending and their expenses land as drafts.
 * Gated like the rest of the replay (`run_legacy_replay`, role-only admin); every change writes an audit row naming who changed it and from what.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import { ensureReplayActor } from './actor';

export async function readVerifyOldBills(tx: Tx, actor: Actor): Promise<boolean> {
  await authorize(tx, actor, 'run_legacy_replay');
  return v1ReplayRepo.getVerifyOldBills(tx, actor.orgId);
}

export async function setVerifyOldBills(tx: Tx, actor: Actor, on: boolean): Promise<{ changed: boolean }> {
  await authorize(tx, actor, 'run_legacy_replay');
  // The settings row is made with the replay actor, so make sure both exist before the switch is moved.
  await ensureReplayActor(tx, actor.orgId, actor.personId);
  const before = await v1ReplayRepo.setVerifyOldBills(tx, actor.orgId, on);
  const changed = before !== on;
  if (changed) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.verify_old_bills_changed',
      storeId: null,
      entityId: actor.orgId,
      before: { verifyOldBills: before ?? false },
      after: { verifyOldBills: on },
      source: 'web',
    });
  }
  return { changed };
}
