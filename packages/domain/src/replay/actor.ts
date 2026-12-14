/**
 * T-725 R0 - the "v1 replay" principal. docs/tasks/725-replay-harness.md rule 3.
 *
 * Everything the replay creates is created by ONE dedicated person, so a screen shows "v1 replay (system)" as its author and a wipe can prove a row is the
 * replay's (`created_by` is this person). It is an ordinary `person`-kind row with NO credential (it can sign in nowhere) holding the `manager` role over every
 * active store: the same rights a store manager has, so every v2 rule, refusal, posting and audit applies to it as it does to a person. No admin role (that would
 * change who counts as the organisation's administrator), and a terminal-kind person cannot hold a role at all.
 *
 * Found by name, created on first use, its role and store scope topped up on every run (a store opened since the last run gets its scope row).
 */
import { assignRole, type Actor } from '@shareat/auth';
import { accessRepo, personsRepo, v1ReplayRepo, type Tx } from '@shareat/db';

export const REPLAY_ACTOR_NAME = 'v1 replay (system)';

export async function ensureReplayActor(tx: Tx, orgId: string, grantedBy: string): Promise<Actor> {
  const existing = await v1ReplayRepo.findPersonIdByName(tx, orgId, REPLAY_ACTOR_NAME);
  const personId = existing ?? (await personsRepo.insertPerson(tx, { orgId, displayName: REPLAY_ACTOR_NAME })).id;
  if (!(await accessRepo.activeRoleForPerson(tx, personId, orgId))) {
    await assignRole(tx, { personId, orgId, role: 'manager', grantedBy });
  }
  for (const storeId of await accessRepo.activeStoreIdsForOrg(tx, orgId)) {
    if (!(await accessRepo.personHasStoreScope(tx, personId, storeId))) {
      await accessRepo.grantStoreScope(tx, { personId, storeId, grantedBy, source: 'manual' });
    }
  }
  return { personId, orgId };
}
