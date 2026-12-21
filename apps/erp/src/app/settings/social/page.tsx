import { headers } from 'next/headers';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { canCopyAppSecrets, describeWebhookDelivery, listSocialChannels, recentWebhookDeliveries, socialSecretsReady, type SocialChannelView } from '@shareat/domain';
import { storeListScope } from '../../../lib/store-scope';
import { withFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';
import { ConnectChannelForm, EditChannelForm } from './ChannelForms';
import { purgeMessagesAction, setChannelStatusAction } from './actions';
import { Page } from '@/components/shell/Page';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Banner, Card, ConfirmDestructive, FlashBanner, EmptyNote, SignalTip } from '@/components/ui';

export const metadata = { title: 'Inbox pages — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/settings/social`. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md). Admin only (`manage_social_channels`).
 *
 * The Facebook pages the Messenger inbox answers for, each tied to one store. ⛔ This page never receives a token or a secret: the read model has none, and each connected page shows
 * "set" for the three secrets. The webhook address is what the admin pastes into Meta (with the verify token they chose); the setup notes are docs/runbooks/meta-messenger-setup.md.
 */
export default async function SocialSettingsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; store?: string }> }) {
  const sp = await withFlash(searchParams);
  // T-771 S2: the connected pages follow the top bar (one store, or All stores). The webhook, deliveries and the Connect form stay organisation-wide.
  const scope = await storeListScope('/settings/social', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const [allChannels, copySecrets] = await Promise.all([
    withOrgPrincipal(actor.orgId, (tx) => listSocialChannels(tx, actor)),
    withOrgPrincipal(actor.orgId, (tx) => canCopyAppSecrets(tx, actor)),
  ]);
  const heldIds = new Set(scope.stores.map((s) => s.id));
  const channels = allChannels.filter((c) => (storeId ? c.storeId === storeId : heldIds.has(c.storeId)));
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'your-erp-address';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  const webhookUrl = `${proto}://${host}/api/meta/webhook`;
  const deliveries = recentWebhookDeliveries();

  return (
    <Page
      density="table"
      className="space-y-8"
      title="Inbox pages"
      description="The Facebook pages whose Messenger messages arrive in the Inbox, and the store each one answers for. Nothing is ever sent without a person pressing Send."
    >
      <FlashBanner flash={sp} />
      {!socialSecretsReady() && (
        <Banner tone="warning">
          <strong>The server has no usable encryption key yet</strong>, so page secrets cannot be saved or used. Ask whoever runs the server to set <code>AI_KEYS_MASTER_KEY</code> (the same key the AI hub uses), then try again.
        </Banner>
      )}

      <section className="space-y-4" aria-labelledby="webhook-h">
        <div className="flex items-center">
          <h2 id="webhook-h" className="text-lg font-semibold">
          Webhook address
        </h2>
          <SignalTip kind="help" label="Webhook address">Paste this address into the Messenger settings of your Meta app, with the verify token you chose for the page, and subscribe to the field <code>messages</code>.</SignalTip>
        </div>
        <p className="break-all rounded-xl border border-surface-border bg-surface-muted p-4 font-mono text-sm">{webhookUrl}</p>
      </section>

      <section className="space-y-4" aria-labelledby="deliveries-h">
        <h2 id="deliveries-h" className="text-lg font-semibold">
          Recent deliveries from Facebook
        </h2>
        {deliveries.length === 0 ? (
          <EmptyNote>Nothing has arrived from Facebook since the server last started. If you sent a test message, check the webhook subscription in Meta.</EmptyNote>
        ) : (
          <Card>
            <ul className="divide-y divide-surface-border text-sm">
              {deliveries.map((d, i) => (
                <li key={i} className="flex flex-wrap gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
                  <span className="text-muted">{formatBusinessDateTime(d.at, { dateStyle: 'medium', timeStyle: 'medium' })}</span>
                  <span>{describeWebhookDelivery(d)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <section className="space-y-4" aria-labelledby="pages-h">
        <h2 id="pages-h" className="text-lg font-semibold">
          Connected pages
        </h2>
        {channels.length === 0 ? (
          <EmptyNote>No page is connected yet. Connect one below.</EmptyNote>
        ) : (
          <div className="space-y-4">
            {channels.map((c) => (
              <ChannelCard key={c.id} c={c} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4" aria-labelledby="connect-h">
        <div className="flex items-center">
          <h2 id="connect-h" className="text-lg font-semibold">
          Connect a page
        </h2>
          <SignalTip kind="help" label="Connect a page">The secrets are encrypted before they are saved and are never shown again. When another page already works, only the page's own id and token are asked: the app secret and verify token are copied from it. To change one later, press Edit on the page and type the new value.</SignalTip>
        </div>
        <Card>
          <ConnectChannelForm storeId={storeId} storeName={scope.stores.find((s) => s.id === storeId)?.name} copySecrets={copySecrets} />
        </Card>
      </section>

      <section className="space-y-4" aria-labelledby="retention-h">
        <div className="flex items-center">
          <h2 id="retention-h" className="text-lg font-semibold">
          Old messages
        </h2>
          <SignalTip kind="help" label="Old messages">Customer messages are kept for the number of days set in Business rules (Customer messages). This button deletes the older ones now, and any conversation left empty.</SignalTip>
        </div>
        <form action={purgeMessagesAction}>
          <ConfirmDestructive
            tier="confirm"
            quiet
            label="Purge old messages now"
            shortLabel="Purge"
            consequence="Messages older than the retention period are deleted for good, and so are conversations left with no messages. This cannot be undone."
          />
        </form>
      </section>
    </Page>
  );
}

function ChannelCard({ c }: { c: SocialChannelView }) {
  const paused = c.status === 'paused';
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-medium">{c.pageName}</h3>
        <Badge tone={paused ? 'closed' : 'success'} label={paused ? 'Paused' : 'Active'} />
        <span className="text-sm text-muted">
          Answers for {c.storeName} · page id {c.externalPageId}
        </span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        <li>Page token: set ✓</li>
        <li>App secret: set ✓</li>
        <li>Verify token: set ✓</li>
      </ul>
      <div className="flex flex-wrap items-start gap-2">
        <form action={setChannelStatusAction}>
          <input type="hidden" name="channelId" value={c.id} />
          <input type="hidden" name="status" value={paused ? 'active' : 'paused'} />
          <SubmitButton variant="secondary" icon={null} pendingLabel="Saving…">
            {paused ? 'Resume' : 'Pause'}
          </SubmitButton>
        </form>
        <EditChannelForm channelId={c.id} pageName={c.pageName} />
      </div>
    </Card>
  );
}
