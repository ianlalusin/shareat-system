'use server';

/**
 * The one action on `/settings/face-clock`: switch a store between the scanner and the camera. T-659 S3.
 *
 * ⛔ Nothing is decided here. `setClockMode` authorizes `manage_store_settings` at the store, refuses an unknown mode or a store already in that mode, writes the new policy
 * version through `supersedeConfig` and audits `attendance.clock_mode_changed`. A switch is only ever made on this screen (Ian: Lipa is switched on a screen, never by a migration).
 */
import { can } from '@shareat/auth';
import { assertFieldRules, publishFaceNotice, setClockMode } from '@shareat/domain';
import { ATTENDANCE_FACE_NOTICE_RULES } from '@shareat/domain/field-rules';
import type { ClockMode } from '@shareat/db/schema';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { withOrgPrincipal } from './lib';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * T-659 S4: publish the privacy notice as the next version. `publishFaceNotice` authorizes the administrator capability (`manage_business_rules`), refuses an empty or over-long body,
 * numbers the version, and audits `attendance.face_notice_published`. Earlier versions are kept: consents point at the version they acknowledged.
 */
export async function publishFaceNoticeAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    // T-440 S9: the field check is judged only once the actor holds the gate (publishFaceNotice authorizes the same capability and stays the authority).
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'manage_business_rules', {})) assertFieldRules(ATTENDANCE_FACE_NOTICE_RULES, formData);
    });
  } catch (err) {
    return await redirectWithFlash('/settings/face-clock', {}, { error: errorMessage(err) });
  }
  // Not `str()`: only the ends are trimmed (by the domain); the line breaks inside the notice are the author's.
  const raw = formData.get('body');
  const body = typeof raw === 'string' ? raw : '';
  let ok: string;
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => publishFaceNotice(tx, actor, { body }));
    ok = `Privacy notice version ${r.version} is published. It is shown to staff from their next enrolment.`;
  } catch (err) {
    return await redirectWithFlash('/settings/face-clock', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/settings/face-clock', {}, { ok });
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
