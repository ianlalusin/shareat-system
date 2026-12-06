'use server';

/**
 * The one action on `/settings/face-clock`: switch a store between the scanner and the camera. T-659 S3.
 *
 * ⛔ Nothing is decided here. `setClockMode` authorizes `manage_store_settings` at the store, refuses an unknown mode or a store already in that mode, writes the new policy
 * version through `supersedeConfig` and audits `attendance.clock_mode_changed`. A switch is only ever made on this screen (Ian: Lipa is switched on a screen, never by a migration).
 */
import { setClockMode } from '@shareat/domain';
import type { ClockMode } from '@shareat/db/schema';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { withOrgPrincipal } from './lib';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function setClockModeAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const storeId = str(formData, 'storeId');
  const mode = str(formData, 'mode') as ClockMode;
  let ok: string;
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => setClockMode(tx, actor, { storeId, mode }));
    ok =
      r.mode === 'face'
        ? 'This store now clocks in with the camera. The tablets switch within a couple of minutes, and the scanner still works beside it.'
        : 'This store is back on the scanner. The tablets switch within a couple of minutes.';
  } catch (err) {
    return await redirectWithFlash('/settings/face-clock', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/settings/face-clock', {}, { ok });
}
