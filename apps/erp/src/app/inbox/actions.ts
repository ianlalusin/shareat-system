'use server';

/**
 * Server actions for the inbox. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md).
 *
 * ⛔ No rule is re-implemented here. Every domain function this calls begins with `authorize(... 'reply_social_messages')` at the CONVERSATION'S OWN store (read from the database, never from
 * the form), then checks the field, and owns every sentence. A Graph error comes back as one plain sentence and nothing is stored as sent.
 *
 * Each action does its work inside the `try`, and redirects AFTER it.
 */
import { revalidatePath } from 'next/cache';
import { discardDraft, resolvePendingSend, sendReply, setConversationDone, type TxRunner } from '@shareat/domain';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withOrgPrincipal } from '../expenses/lib';

const LIST = '/inbox';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === 'string' ? v.trim() : '';
}
/** The conversation's own page, or the list when the id is not an id (a path is built only from a real uuid). */
function pageOf(id: string): string {
  return UUID.test(id) ? `${LIST}/${id.toLowerCase()}` : LIST;
}

export async function sendReplyAction(fd: FormData): Promise<void> {
  const actor = await requireActor(LIST);
  const id = str(fd, 'conversation');
  const run: TxRunner = (fn) => withOrgPrincipal(actor.orgId, fn);
  try {
    // the raw (untrimmed) text goes to the domain, which trims and checks it
    await sendReply(run, actor, { conversationId: id, body: String(fd.get('body') ?? '') });
  } catch (err) {
    return await redirectWithFlash(pageOf(id), {}, { error: errorMessage(err) });
  }
  revalidatePath(LIST);
  return await redirectWithFlash(pageOf(id), {}, { ok: 'Sent.' });
}

export async function discardDraftAction(fd: FormData): Promise<void> {
  const actor = await requireActor(LIST);
  const id = str(fd, 'conversationId');
  let discarded: boolean;
  try {
    ({ discarded } = await withOrgPrincipal(actor.orgId, (tx) => discardDraft(tx, actor, { conversationId: id })));
  } catch (err) {
    return await redirectWithFlash(pageOf(id), {}, { error: errorMessage(err) });
  }
  revalidatePath(LIST);
  return await redirectWithFlash(pageOf(id), {}, { ok: discarded ? 'The draft is discarded.' : 'There was no draft to discard.' });
}

/** A person settles a reply stuck pending: `outcome` is `sent` (it reached Facebook) or `not_sent`. The domain checks the capability at the conversation's own store. */
export async function resolvePendingAction(fd: FormData): Promise<void> {
  const actor = await requireActor(LIST);
  const id = str(fd, 'conversationId');
  const raw = str(fd, 'outcome');
  if (raw !== 'sent' && raw !== 'not_sent') return await redirectWithFlash(pageOf(id), {}, { error: 'Choose whether the reply reached Facebook or not.' });
  const outcome: 'sent' | 'not_sent' = raw;
  try {
    await withOrgPrincipal(actor.orgId, (tx) => resolvePendingSend(tx, actor, { conversationId: id, outcome }));
  } catch (err) {
    return await redirectWithFlash(pageOf(id), {}, { error: errorMessage(err) });
  }
  revalidatePath(LIST);
  return await redirectWithFlash(pageOf(id), {}, { ok: outcome === 'sent' ? 'Recorded as sent.' : 'Recorded as not sent. You can send it again.' });
}

export async function setDoneAction(fd: FormData): Promise<void> {
  const actor = await requireActor(LIST);
  const id = str(fd, 'conversationId');
  const done = str(fd, 'done') === '1';
  try {
    await withOrgPrincipal(actor.orgId, (tx) => setConversationDone(tx, actor, { conversationId: id, done }));
  } catch (err) {
    return await redirectWithFlash(pageOf(id), {}, { error: errorMessage(err) });
  }
  revalidatePath(LIST);
  return await redirectWithFlash(done ? LIST : pageOf(id), {}, { ok: done ? 'Marked done.' : 'Reopened.' });
}
