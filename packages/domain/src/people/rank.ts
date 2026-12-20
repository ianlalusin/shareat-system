/**
 * T-754 slice 3 - the rank rule for acting on another person, in one place.
 *
 * Nobody changes a person whose role outranks their own: a manager is acted on only by someone at least a store manager, an administrator
 * only by an administrator, a super admin only by someone holding super-admin authority. Account status, adding a person to another store
 * and renaming a person all read it from here; the screens ask the yes/no twin so a button is never offered that would be refused.
 */
import { holdsSuperAdminAuthority, isAdministrative, isStoreManagerOrAbove, type Actor } from '@shareat/auth';
import { accessRepo, type Tx } from '@shareat/db';
import { EmploymentError } from './index';

/** `null` when the actor may act on the person; otherwise the person's role and the actor's own, for the refusal. A staff member, or a person with no role, outranks nobody. */
async function outrankedBy(tx: Tx, actor: Actor, personId: string): Promise<{ target: string; mine: string | undefined } | null> {
  const target = (await accessRepo.activeRoleForPerson(tx, personId, actor.orgId))?.role;
  if (!target || target === 'staff') return null;
  const mine = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
  const may = target === 'super_admin' ? await holdsSuperAdminAuthority(tx, actor, mine) : target === 'admin' ? isAdministrative(mine) : isStoreManagerOrAbove(mine);
  return may ? null : { target, mine };
}

/** Throws (with the sentence the screen shows) when the person's role outranks the actor's. */
export async function assertNotOutranked(tx: Tx, actor: Actor, personId: string, context: string): Promise<void> {
  const out = await outrankedBy(tx, actor, personId);
  if (!out) return;
  throw new EmploymentError(
    `${context}: refusing - person ${personId} holds '${out.target}', which outranks '${out.mine ?? 'no role'}'`,
    `This person is ${out.target === 'manager' ? 'a manager' : 'an administrator'}, so it needs somebody at least as senior as them.`,
  );
}

/** The display twin of `assertNotOutranked`: may the actor act on this person, as far as rank goes? */
export async function canActOnRank(tx: Tx, actor: Actor, personId: string): Promise<boolean> {
  return (await outrankedBy(tx, actor, personId)) === null;
}
