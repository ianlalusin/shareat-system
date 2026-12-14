/**
 * T-725 R0 - the "v1 replay" principal. docs/tasks/725-replay-harness.md rule 3.
 *
 * Everything the replay creates is created by ONE dedicated person, so a screen shows "v1 replay (system)" as its author and a wipe can prove a row is the
 * replay's (`created_by` is this person). It is an ordinary `person`-kind row with NO credential (it can sign in nowhere) holding the `manager` role over every
 * active store: the same rights a store manager has, so every v2 rule, refusal, posting and audit applies to it as it does to a person. No admin role (that would
 * change who counts as the organisation's administrator), and a terminal-kind person cannot hold a role at all.
 *
 * ⭐ Identified by the STORED id (`v1_replay_settings.actor_person_id`), never by display name: a name can be typed by anyone who can enrol or rename a person, and that
 * person would get manager on every store and have their real days voided by a wipe. Created on first use (person + settings row in one transaction), its role and
 * store scope topped up on every run (a store opened since the last run gets its scope row). Before every run or wipe it is checked to be still credential-less.
 */
import { assignRole, type Actor } from '@shareat/auth';
import { accessRepo, personsRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import { internalFault, refuse } from '../shared/refusal';

export const REPLAY_ACTOR_NAME = 'v1 replay (system)';

export async function ensureReplayActor(tx: Tx, orgId: string, grantedBy: string): Promise<Actor> {
  let personId = await v1ReplayRepo.getActorPersonId(tx, orgId);
  if (!personId) {
    const made = await personsRepo.insertPerson(tx, { orgId, displayName: REPLAY_ACTOR_NAME });
    // Lost a race with a concurrent first run: its row wins; our person stays an inert, role-less row.
    personId = (await v1ReplayRepo.insertActorIfAbsent(tx, orgId, made.id)) ? made.id : await v1ReplayRepo.getActorPersonId(tx, orgId);
    if (!personId) throw internalFault('replay actor row vanished after insert');
  }
  const facts = await v1ReplayRepo.actorSignInFacts(tx, orgId, personId);
  if (!facts.usable) {
    throw refuse(`replay actor ${personId} is not an active person`, 'The replay account has been archived or deactivated, so nothing can run or be wiped. Ask the developer to look at it before trying again.');
  }
  if (facts.liveCredentials > 0 || facts.liveSessions > 0) {
    throw refuse(`replay actor ${personId} has a login credential or live session`, 'The replay account can sign in (it has a PIN, a login or an open session), so it is not safe to run or wipe. It must have none. Ask the developer to remove them.');
  }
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
