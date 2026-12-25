'use server';

/** `/settings/waiting-goods`. The gate is inside `setReceivingAlertHours`. */
import { revalidatePath } from 'next/cache';
import { can } from '@shareat/auth';
import { assertFieldRules, setReceivingAlertHours } from '@shareat/domain';
import { SETTINGS_WAITING_HOURS_RULES } from '@shareat/domain/field-rules';
import { redirectWithFlash } from '@/lib/flash';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../../lib/session';
import { withOrgPrincipal } from '../../expenses/lib';

const PAGE = '/settings/waiting-goods';

export async function setReceivingAlertHoursAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = String(fd.get('storeId') ?? '');
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'manage_store_settings', { storeId })) assertFieldRules(SETTINGS_WAITING_HOURS_RULES, fd);
      await setReceivingAlertHours(tx, actor, { storeId, hours: String(fd.get('hours') ?? '') });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: 'Saved.' });
}
