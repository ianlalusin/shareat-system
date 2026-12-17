'use server';

/**
 * Server actions for `/settings/reasons`. T-741 S3.
 *
 * ⛔ The gate is `authorize(manage_business_rules)` INSIDE `createReasonOption` / `updateReasonOption`: a gate here would protect only this caller. These read the form, call the domain
 * and show its sentence. A reason is switched off, never deleted.
 */
import { revalidatePath } from 'next/cache';
import { createReasonOption, updateReasonOption } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { withOrgPrincipal } from './lib';
import { REASON_EDIT } from './typed-forms';

const PAGE = '/settings/reasons';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function createReasonAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const order = str(fd, 'sortOrder');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => createReasonOption(tx, actor, { kind: str(fd, 'kind'), label: str(fd, 'label'), sortOrder: order === '' ? undefined : order }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'Reason added.' });
}

export async function updateReasonAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const id = str(fd, 'reasonId');
  let r: { outcome: 'changed' | 'unchanged' };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) => updateReasonOption(tx, actor, { id, label: str(fd, 'label'), sortOrder: str(fd, 'sortOrder'), active: str(fd, 'active') === 'on' }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err), typed: keepTyping(fd, REASON_EDIT, id, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: r.outcome === 'unchanged' ? 'Nothing changed.' : 'Reason saved.' });
}
