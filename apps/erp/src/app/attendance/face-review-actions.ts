'use server';

/**
 * Server actions for the camera clock-ins a manager checks on `/attendance`. T-659 S3.
 *
 * ⛔ No rule is decided here. `approveFacePunch` / `rejectFacePunch` authorize `manage_attendance` at the punch's own store, refuse the reviewer's own punch, refuse a frozen
 * day, record the decision, audit it and (for a reject) recompute the day through the existing `adjudicateDay`. A check here would protect one caller. One action per decision,
 * so the form never chooses which one was made.
 */
import { approveFacePunch, rejectFacePunch } from '@shareat/domain';
import { requireActor } from '../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { withOrgPrincipal } from './lib';
import { REJECT_REASONS } from './face-review-reasons';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function approveFacePunchAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const storeId = str(formData, 'storeId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => approveFacePunch(tx, actor, { punchFaceId: str(formData, 'punchFaceId') }));
  } catch (err) {
    return await redirectWithFlash('/attendance', { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/attendance', { store: storeId }, { ok: 'Clock-in approved.' });
}

export async function rejectFacePunchAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const storeId = str(formData, 'storeId');
  const reason = (REJECT_REASONS as Record<string, string>)[str(formData, 'reason')] ?? '';
  try {
    await withOrgPrincipal(actor.orgId, (tx) => rejectFacePunch(tx, actor, { punchFaceId: str(formData, 'punchFaceId'), reason }));
  } catch (err) {
    return await redirectWithFlash('/attendance', { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/attendance', { store: storeId }, { ok: 'Clock-in rejected: it will not count for pay.' });
}
