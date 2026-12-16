'use server';

/**
 * T-731 S3 - the POS Feedback tab's Server Actions. Online only.
 * ⛔ No rule here: `countFeedbackAlerts` and `acknowledgeFeedbackAlert` authorize `manage_diner_feedback` at the store and own every refusal sentence. The store is `actionStore(...)`:
 * on a paired tablet the pairing's store wins. A refusal comes back as a RESULT, never a thrown error.
 */
import { acknowledgeFeedbackAlert, countFeedbackAlerts } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos/feedback';
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export type FeedbackResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

/** How many low-star alerts wait at the store (the tab's badge). */
export async function feedbackAlertCountAction(input: { storeId: string }): Promise<FeedbackResult<{ count: number }>> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, isRecord(input) ? input.storeId : undefined);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => countFeedbackAlerts(tx, actor, { storeId: store.storeId }));
    return { ok: true, count: r.count };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'feedbackAlertCountAction') };
  }
}

/** A manager acknowledges one alert. */
export async function acknowledgeFeedbackAlertAction(input: { storeId: string; feedbackId: string }): Promise<FeedbackResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, isRecord(input) ? input.storeId : undefined);
    if ('error' in store) return { ok: false, error: store.error };
    await withOrgPrincipal(actor.orgId, (tx) => acknowledgeFeedbackAlert(tx, actor, { storeId: store.storeId, feedbackId: isRecord(input) ? input.feedbackId : undefined }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'acknowledgeFeedbackAlertAction') };
  }
}
