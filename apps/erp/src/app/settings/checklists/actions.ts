'use server';

/** T-779 / WO-16 - request adapter for the list editor. The domain checks the right and every field. */
import { revalidatePath } from 'next/cache';
import { saveChecklistTemplate, type SaveChecklistTemplateInput } from '@shareat/domain';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../../lib/session';
import type { ActionResult } from '../../checklists/use-send';
import { withOrgPrincipal } from '../../expenses/lib';

export async function saveChecklistAction(input: SaveChecklistTemplateInput): Promise<ActionResult> {
  const actor = await requireActor('/settings/checklists');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => saveChecklistTemplate(tx, actor, input));
    revalidatePath('/settings/checklists');
    revalidatePath('/checklists', 'layout');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
