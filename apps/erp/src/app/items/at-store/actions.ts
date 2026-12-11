'use server';

/**
 * T-696 - the one server action of "Items at this store": one tick, one store. A thin adapter: `manage_items`, the held store, `set_menu_price` on an
 * a la carte untick and every item rule are checked INSIDE `setItemTickAtStore`, so a direct POST is refused exactly like the screen. It never throws to the
 * browser: a refusal comes back as one sentence the row shows.
 */
import { revalidatePath } from 'next/cache';
import { setItemTickAtStore } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../lib';
import { TICK_FLAGS, type TickFlag } from './rows';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TickActionResult =
  | { ok: true; changed: boolean; message: string | null; switchedOff: number }
  | { ok: false; sentence: string };

export async function setItemTickAction(input: { storeId: string; itemId: string; flag: TickFlag; on: boolean }): Promise<TickActionResult> {
  const actor = await requireActor('/items/at-store');
  const { storeId, itemId, flag, on } = input;
  if (!UUID.test(String(storeId)) || !UUID.test(String(itemId)) || !TICK_FLAGS.includes(flag) || typeof on !== 'boolean') {
    return { ok: false, sentence: 'Reload the page and try again.' };
  }
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => setItemTickAtStore(tx, actor, { storeId, itemId, flag, on }));
    revalidatePath('/items/at-store');
    return { ok: true, changed: r.changed, message: r.message, switchedOff: r.switchedOff };
  } catch (err) {
    return { ok: false, sentence: errorMessage(err) };
  }
}
