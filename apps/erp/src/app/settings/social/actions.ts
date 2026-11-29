'use server';

/**
 * Server actions for `/settings/social`. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md).
 *
 * ⛔ No rule is re-implemented here. Every domain function this calls begins with `authorize(... 'manage_social_channels')` and only then checks a field, and owns every sentence.
 * ⛔ THE SECRETS: the page token, the app secret and the verify token go straight to the domain and are kept nowhere else. A refused save puts only the refusal sentence in the flash:
 * a secret is never kept for retyping (not in `keepTyping`, not in the address, not in a log), and no sentence repeats one.
 *
 * Each action does its work inside the `try`, and redirects AFTER it: a redirect throws, and inside the `try` it would be shown as an error.
 */
import { revalidatePath } from 'next/cache';
import { connectSocialChannel, editSocialChannel, purgeOldMessages, setSocialChannelStatus } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';

const ROUTE = '/settings/social';

function str(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

export async function connectChannelAction(fd: FormData): Promise<void> {
  const actor = await requireActor(ROUTE);
  try {
    // the domain owns the transactions: it must not hold one open across the call to Facebook
    await connectSocialChannel((fn) => withOrgPrincipal(actor.orgId, fn), actor, {
      storeId: str(fd, 'storeId'),
      pageId: str(fd, 'pageId'),
      pageName: str(fd, 'pageName'),
      pageToken: String(fd.get('pageToken') ?? ''),
      appSecret: String(fd.get('appSecret') ?? ''),
      verifyToken: String(fd.get('verifyToken') ?? ''),
    });
  } catch (err) {
    return await redirectWithFlash(ROUTE, {}, { error: errorMessage(err) });
  }
  revalidatePath(ROUTE);
  return await redirectWithFlash(ROUTE, {}, { ok: 'The page is connected. Its secrets are encrypted and will not be shown again. Now paste the webhook address and the same verify token into Meta (the setup notes say where).' });
}

export async function editChannelAction(fd: FormData): Promise<void> {
  const actor = await requireActor(ROUTE);
  let replaced: string[];
  try {
    ({ replaced } = await editSocialChannel((fn) => withOrgPrincipal(actor.orgId, fn), actor, {
      channelId: str(fd, 'channel'),
      pageName: str(fd, 'pageName'),
      pageToken: String(fd.get('pageToken') ?? ''),
      appSecret: String(fd.get('appSecret') ?? ''),
      verifyToken: String(fd.get('verifyToken') ?? ''),
    }));
  } catch (err) {
    return await redirectWithFlash(ROUTE, {}, { error: errorMessage(err) });
  }
  revalidatePath(ROUTE);
  return await redirectWithFlash(ROUTE, {}, { ok: replaced.length > 0 ? 'The page is saved and the new secrets are encrypted. The old ones are gone.' : 'The page is saved.' });
}

export async function setChannelStatusAction(fd: FormData): Promise<void> {
  const actor = await requireActor(ROUTE);
  const status = str(fd, 'status');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => setSocialChannelStatus(tx, actor, { channelId: str(fd, 'channelId'), status }));
  } catch (err) {
    return await redirectWithFlash(ROUTE, {}, { error: errorMessage(err) });
  }
  revalidatePath(ROUTE);
  return await redirectWithFlash(ROUTE, {}, { ok: status === 'paused' ? 'The page is paused: new messages are ignored and nothing is drafted or sent until you resume it.' : 'The page is active again.' });
}

export async function purgeMessagesAction(): Promise<void> {
  const actor = await requireActor(ROUTE);
  let r: { messages: number; conversations: number; days: number };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) => purgeOldMessages(tx, actor));
  } catch (err) {
    return await redirectWithFlash(ROUTE, {}, { error: errorMessage(err) });
  }
  revalidatePath(ROUTE);
  return await redirectWithFlash(ROUTE, {}, { ok: `Deleted ${r.messages} message${r.messages === 1 ? '' : 's'} older than ${r.days} days and ${r.conversations} empty conversation${r.conversations === 1 ? '' : 's'}.` });
}
