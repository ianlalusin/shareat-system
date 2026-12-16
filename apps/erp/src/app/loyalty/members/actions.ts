'use server';

/**
 * Server actions for `/loyalty/members`. T-734 S2. The gates (`view_loyalty_members`, `adjust_loyalty_points`) and every refusal sentence live in the domain; an action reads the
 * form, calls once in one transaction and redirects AFTER its `try`. The temporary password is returned to the screen that asked and never written to the address or the flash.
 */
import { authorize } from '@shareat/auth';
import { adjustPoints, assertFieldRules, deleteLoyaltyMember, loadLoyaltyMember, resetMemberPassword, searchLoyaltyMembers, type MemberListItem } from '@shareat/domain';
import { LOYALTY_ADJUST_RULES } from '@shareat/domain/field-rules';
import { revalidatePath } from 'next/cache';
import { retypeMatches } from '../../../lib/retype';
import { retypeRefusalError } from '../../../lib/destructive';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { withActorPrincipal } from '../../expenses/lib';

const PAGE = '/loyalty/members';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export type SearchResult = { readonly ok: true; readonly rows: MemberListItem[] } | { readonly ok: false; readonly error: string };

/** The member search, called by the screen as a POST so the phone number never goes in the address. */
export async function searchMembersAction(q: string): Promise<SearchResult> {
  const actor = await requireActor(PAGE);
  try {
    return { ok: true, rows: await withActorPrincipal(actor.orgId, actor.personId, (tx) => searchLoyaltyMembers(tx, actor, String(q ?? ''))) };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function adjustPointsAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const memberId = str(fd, 'memberId');
  const here = `${PAGE}/${memberId}`;
  let balance: number;
  try {
    ({ balance } = await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      await authorize(tx, actor, 'adjust_loyalty_points', {});
      const checked = assertFieldRules(LOYALTY_ADJUST_RULES, fd);
      return adjustPoints(tx, actor, { memberId, points: Number(checked.points), reason: checked.reason ?? '' });
    }));
  } catch (err) {
    return await redirectWithFlash(here, {}, { error: errorMessage(err) });
  }
  revalidatePath(here);
  return await redirectWithFlash(here, {}, { ok: `Points are changed. The balance is now ${balance.toLocaleString('en-PH')}.` });
}

export type ResetResult = { readonly ok: true; readonly temporaryPassword: string } | { readonly ok: false; readonly error: string };

/** Called from a button on the member page. Returns the password to that page only; it is shown once. */
export async function resetPasswordAction(memberId: string): Promise<ResetResult> {
  const actor = await requireActor(PAGE);
  try {
    const { temporaryPassword } = await withActorPrincipal(actor.orgId, actor.personId, (tx) => resetMemberPassword(tx, actor, String(memberId)));
    return { ok: true, temporaryPassword };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function deleteMemberAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const memberId = str(fd, 'memberId');
  try {
    await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      // Tier R: the name to retype comes from the database, never from the form.
      const member = await loadLoyaltyMember(tx, actor, memberId);
      if (!member) throw retypeRefusalError('this member');
      if (!retypeMatches(str(fd, 'confirmName'), member.name)) throw retypeRefusalError(member.name);
      await deleteLoyaltyMember(tx, actor, memberId);
    });
  } catch (err) {
    return await redirectWithFlash(`${PAGE}/${memberId}`, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'The member is deleted. Their name, phone and sign-in are gone. The points history stays as numbers only.' });
}
