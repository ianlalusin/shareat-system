import { formatBusinessDateTime } from '@shareat/core/datetime';
import { posTabletPairingsRepo } from '@shareat/db';
import { requirePageAccess } from '../../../lib/page-access';
import { withFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';
import { staffStoresFor } from '../../staff/lib';
import { ApprovalLoginsSection } from './ApprovalLoginsSection';
import { pairPosTabletAction, unpairPosTabletAction } from './actions';
import { PendingSalesFence } from './PendingSalesFence';
import { loadPosTablets, loadTills } from '../../admin/pos-tablets/lib';
import { TillsSection } from '../../admin/pos-tablets/TillsSection';
import Link from 'next/link';
import { Page } from '@/components/shell/Page';
import { Banner, Button, ConfirmDestructive, FlashBanner, Input } from '@/components/ui';

export const metadata = { title: 'POS tablets — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  ok?: string;
  error?: string;
}

const when = (d: Date | null): string => (d ? formatBusinessDateTime(d) : 'never');

/**
 * `/settings/pos-tablet`. T-464 (Ian, 2026-10-22).
 *
 * Pair a store's POS tablet once; after that staff sign in there with Employee ID + PIN. A manager of the store, or an admin, pairs and
 * un-pairs it (`pair_pos_tablet`, store-scoped). Pairing is done ON the tablet, signed in with email: this browser becomes the store's
 * tablet and the manager is signed out. Un-pairing works from any device, which is how a lost tablet is cut off.
 *
 * One live tablet per store: pairing a new one replaces the old one, and the screen says so before the button. The page lists only
 * stores where the viewer holds the capability; the write checks it again at the store it resolves.
 */
export default async function PosTabletPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/pos-tablet');
  if (refusal) return refusal;

  const stores = await staffStoresFor(actor, ['pair_pos_tablet']);
  const rows = await withOrgPrincipal(actor.orgId, (tx) =>
    posTabletPairingsRepo.listForStores(
      tx,
      actor.orgId,
      stores.map((s) => s.id),
    ),
  );

  // T-546: each store's tills, for the stores this person may pair at (the read authorizes at the store itself).
  const tillsByStore = new Map<string, Awaited<ReturnType<typeof loadTills>>>();
  for (const s of stores) tillsByStore.set(s.id, await loadTills(actor, s.id));
  // T-655: the approval logins (was /admin/pos-tablets) show for a store only when the viewer holds provision_clock_terminal there (an admin does; a manager does not).
  const approvalStores = await staffStoresFor(actor, ['provision_clock_terminal']);
  const approvalByStore = new Map<string, Awaited<ReturnType<typeof loadPosTablets>>>();
  for (const s of approvalStores) approvalByStore.set(s.id, await loadPosTablets(actor, s.id));
  const pairingIds = new Set(stores.map((s) => s.id));
  const approvalOnly = approvalStores.filter((s) => !pairingIds.has(s.id));
  // One tab per store; the chosen store rides in ?store= so a tab is a link that survives a reload.
  const tabs = [...stores, ...approvalOnly];
  const current = tabs.find((s) => s.id === sp.store) ?? tabs[0];

  return (
    <Page
      density="table"
      title="POS tablets"
      description={
        <>
          Pair a store&apos;s counter tablet once; after that, staff sign in on it with their Employee ID and PIN only. To pair, open this page
          on the tablet itself. Approval logins and cash registers are here too. Tables, discounts and charges are on each store&apos;s own page.
        </>
      }
    >

      <FlashBanner flash={sp} />

      {stores.length === 0 && approvalStores.length === 0 && (
        <Banner tone="warning">You do not manage any store, so there is no tablet here for you to pair.</Banner>
      )}

      {tabs.length > 1 && (
        <nav aria-label="Store" className="flex flex-wrap gap-2">
          {tabs.map((s) => (
            <Link
              key={s.id}
              href={`/settings/pos-tablet?store=${s.id}`}
              aria-current={s.id === current?.id ? 'page' : undefined}
              className={`inline-flex min-h-11 items-center rounded-lg border px-4 text-sm ${
                s.id === current?.id
                  ? 'border-neutral-900 bg-neutral-900 font-semibold text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
                  : 'border-neutral-200 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900'
              }`}
            >
              {s.name}
            </Link>
          ))}
        </nav>
      )}

      {stores.filter((s) => s.id === current?.id).map((s) => {
        const mine = rows.filter((r) => r.storeId === s.id);
        const live = mine.find((r) => !r.revokedAt);
        const past = mine.filter((r) => r.revokedAt);
        const tills = tillsByStore.get(s.id);
        return (
          <div key={s.id} className="space-y-4">
            <section className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
              <h2 className="font-medium">{s.name}</h2>

              {live ? (
                <div className="space-y-2 text-sm">
                  <p>
                    <strong>{live.label}</strong> is this store&apos;s POS tablet.
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Paired by {live.pairedByName} on {when(live.pairedAt)}. Last used {when(live.lastUsedAt)}.
                  </p>
                  <form action={unpairPosTabletAction} className="space-y-2">
                    <PendingSalesFence>
                      <input type="hidden" name="pairingId" value={live.id} />
                      <ConfirmDestructive
                        tier="retype"
                        label="Un-pair tablet"
                        consequence="Signs this tablet out at once and puts it back to the email sign-in. Nothing is deleted."
                        expectedName={live.label}
                      />
                    </PendingSalesFence>
                  </form>
                </div>
              ) : (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">No tablet is paired yet.</p>
              )}

              <form action={pairPosTabletAction} className="space-y-3 text-sm">
                <PendingSalesFence>
                  <h3 className="font-medium">{live ? 'Pair a different tablet' : 'Pair this tablet'}</h3>
                  <input type="hidden" name="storeId" value={s.id} />
                  {live && (
                    <Banner tone="warning">
                      This replaces the current POS tablet &lsquo;{live.label}&rsquo;. It is signed out and stops working.
                    </Banner>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Name for this tablet</span>
                    <Input name="label" placeholder="Front counter" />
                  </label>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    You will be signed out here, and this browser becomes the {s.name} tablet.
                  </p>
                  <Button type="submit" variant="primary">
                    Pair this tablet
                  </Button>
                </PendingSalesFence>
              </form>

              {past.length > 0 && (
                <details className="text-xs text-neutral-500 dark:text-neutral-400">
                  <summary className="inline-flex min-h-6 cursor-pointer items-center">Earlier tablets ({past.length})</summary>
                  <ul className="mt-2 space-y-1">
                    {past.map((r) => (
                      <li key={r.id}>
                        {r.label} — paired by {r.pairedByName} on {when(r.pairedAt)}, last used {when(r.lastUsedAt)}, ended {when(r.revokedAt)}.
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
            {approvalByStore.get(s.id) ? <ApprovalLoginsSection store={s} data={approvalByStore.get(s.id)!} /> : null}
            {tills ? <TillsSection store={s} tills={tills} returnTo={`/settings/pos-tablet?store=${s.id}`} /> : null}
          </div>
        );
      })}
      {approvalOnly.filter((s) => s.id === current?.id).map((s) => (
        <div key={s.id} className="space-y-4">
          <ApprovalLoginsSection store={s} data={approvalByStore.get(s.id)!} />
        </div>
      ))}
    </Page>
  );
}
