'use server';

/**
 * Server actions for `/daily-review`. T-717 S1. One action: "Mark seen" - the findings acknowledgement (30 days). It changes nothing about the record.
 * The gate (`view_daily_review` at the hit's store, and the record screen's own scope) is inside `acknowledgeDailyHit`, not here.
 */
import { acknowledgeDailyHit, assertFieldRules, isReviewDay } from '@shareat/domain';
import { DAILY_REVIEW_ACK_RULES } from '@shareat/domain/field-rules';
import { requireActor } from '../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { viewerScope, withOrgPrincipal } from './lib';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function acknowledgeDailyHitAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const date = str(formData, 'date');
  const key = str(formData, 'key');
  const note = str(formData, 'note');
  const nav = isReviewDay(date) ? { date } : {};
  if (!note) return await redirectWithFlash('/daily-review', nav, { error: 'Write a short note on why this is fine, then mark it seen.' });
  try {
    assertFieldRules(DAILY_REVIEW_ACK_RULES, formData);
    const scope = await viewerScope(actor);
    await withOrgPrincipal(actor.orgId, (tx) => acknowledgeDailyHit(tx, actor, { businessDay: date, key, note, ...scope }));
  } catch (err) {
    return await redirectWithFlash('/daily-review', nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/daily-review', nav, { ok: 'Marked as seen for 30 days. The record is unchanged.' });
}
