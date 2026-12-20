import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { getConversationView } from '@shareat/domain';
import { requirePageAccess } from '../../../lib/page-access';
import { withFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';
import { discardDraftAction, resolvePendingAction, setDoneAction } from '../actions';
import { customerLabel, windowLabel } from '../lib';
import { InboxLive } from '../InboxLive';
import { ReplyForm } from '../ReplyForm';
import { Page } from '@/components/shell/Page';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, ConfirmDestructive, FlashBanner, SignalTip } from '@/components/ui';

export const metadata = { title: 'Conversation — Shareat System' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `/inbox/[id]`. T-654 S1. One conversation: the messages, the AI draft in an editable box with Send and Discard, Mark done / Reopen. The domain checks `reply_social_messages` at the
 * conversation's own store before anything is returned, so another store's conversation is refused here too.
 */
export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { actor, refusal } = await requirePageAccess('/inbox');
  if (refusal) return refusal;
  const view = await withOrgPrincipal(actor.orgId, (tx) => getConversationView(tx, actor, id.toLowerCase()));
  const { head } = view;
  const when = (d: Date) => formatBusinessDateTime(d, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Page
      view="detail"
      sectioned
      density="table"
      className="space-y-4"
      title={customerLabel(head.displayName, head.externalUserId)}
      description={
        <>
          {head.pageName} · {head.storeName} <Badge tone={view.windowOpen ? 'success' : 'closed'} label={windowLabel(view.windowOpen, view.msLeft)} />
        </>
      }
      actions={
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <form action={setDoneAction}>
            <input type="hidden" name="conversationId" value={head.id} />
            <input type="hidden" name="done" value={head.status === 'done' ? '0' : '1'} />
            <SubmitButton variant="secondary" icon={null} pendingLabel="Saving…">
              {head.status === 'done' ? 'Reopen' : 'Mark done'}
            </SubmitButton>
          </form>
          <Link data-screen-return href="/inbox" className="inline-flex min-h-11 items-center underline underline-offset-4">
            Inbox
          </Link>
        </div>
      }
    >
      <FlashBanner flash={sp} />
      <InboxLive />
      <ol className="space-y-2" aria-label="Messages">
        {view.messages
          .filter((m) => m.kind === 'message')
          .map((m) => (
            <li key={m.id} className={m.direction === 'out' ? 'flex justify-end' : 'flex justify-start'}>
              <div className={`max-w-[85%] rounded-2xl px-4 py-2 ${m.direction === 'out' ? 'bg-brand text-white' : 'border border-surface-border bg-surface-muted'}`}>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                <p className={`mt-1 text-xs ${m.direction === 'out' ? 'text-white/80' : 'text-muted'}`}>
                  {m.direction === 'out' ? `${m.sentByName ?? 'Staff'} · ` : ''}
                  {m.sendStatus === 'pending' ? 'Sending, not confirmed yet' : when(m.sentAt ?? m.createdAt)}
                </p>
              </div>
            </li>
          ))}
      </ol>

      <section className="space-y-4" aria-labelledby="reply-h">
        <h2 id="reply-h" className="text-lg font-semibold">
          Reply
        </h2>
        {view.hasPendingSend && !view.pendingSendSettleable && (
          <p className="text-sm text-muted" role="status">
            Sending…
          </p>
        )}
        {view.hasPendingSend && view.pendingSendSettleable && (
          <div className="space-y-4 rounded-lg border border-surface-border p-4" role="group" aria-label="Unconfirmed reply">
            <p className="text-sm">We could not confirm this reply reached Facebook. Check the chat on Facebook, then mark it below.</p>
            <div className="flex flex-wrap items-center gap-4">
              <form action={resolvePendingAction}>
                <input type="hidden" name="conversationId" value={head.id} />
                <input type="hidden" name="outcome" value="sent" />
                <SubmitButton title="Reached (it reached Facebook)" aria-label="Reached (it reached Facebook)" variant="secondary" icon={null} pendingLabel="Saving…">
                  Reached
                </SubmitButton>
              </form>
              <form action={resolvePendingAction}>
                <input type="hidden" name="conversationId" value={head.id} />
                <input type="hidden" name="outcome" value="not_sent" />
                <ConfirmDestructive tier="confirm" quiet label="Not reached on Facebook" shortLabel="Not reached" consequence="The reply is recorded as not sent, and you can send it again. If it did reach the customer, they will get it twice." />
              </form>
            </div>
          </div>
        )}
        {view.draft === null && view.draftNote !== null && <p className="text-sm text-muted">{view.draftNote}</p>}
        {view.draft !== null && (
          <div className="flex items-center text-sm text-muted">
            <span>The AI drafted this reply.</span>
            <SignalTip kind="warning" label="AI draft">Check the facts, edit it, then press Send; or discard it.</SignalTip>
          </div>
        )}
        <ReplyForm conversationId={head.id} draft={view.draft?.body ?? ''} blockedReason={view.sendBlockedReason} />
        {view.draft !== null && (
          <form action={discardDraftAction}>
            <input type="hidden" name="conversationId" value={head.id} />
            <ConfirmDestructive tier="confirm" quiet label="Discard draft" consequence="The AI's draft is deleted. Anything you typed in the box above is not saved either." />
          </form>
        )}
      </section>
    </Page>
  );
}
