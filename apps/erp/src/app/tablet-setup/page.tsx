import Link from 'next/link';
import { headers } from 'next/headers';
import { resolvePosTabletState } from '@shareat/auth';
import { lobbyRepo } from '@shareat/db';
import { previewTabletSetup, tabletAlreadySetUpSentence } from '@shareat/domain';
import { requirePageAccess } from '../../lib/page-access';
import { readPosTabletToken } from '../../lib/session';
import { withFlash } from '../../lib/flash';
import { withOrgPrincipal } from '../expenses/lib';
import { staffStoresFor } from '../staff/lib';
import { appCheckOf } from './app-check';
import { TabletSetupForm, type SetUpStoreOption } from './TabletSetupForm';
import { Page } from '@/components/shell/Page';
import { Banner, FlashBanner } from '@/components/ui';

export const metadata = { title: 'Set up this tablet — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/tablet-setup`. T-667 S3 (Ian, 30 Nov 2026): the guided set-up, done ON the tablet.
 *
 * ⛔ A set-up tablet stays set up (Ian, 30 Nov 2026: "when a tablet is set up hide the set up tablet screen. needs unpair the tablet to release
 * it and re set up"). The device cookie is read FIRST; if it names a live tablet the page shows one sentence and NO form - even for an admin
 * signed in by email. `setUpTabletAction` / `setUpStoreTablet` refuse the same way on the server, so a forged POST fails too.
 * Otherwise it needs a session (else `/sign-in?next=/tablet-setup`) and the capability `pair_pos_tablet` at one store or more.
 */
export default async function TabletSetupPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);

  const token = await readPosTabletToken();
  const state = token ? await resolvePosTabletState(null, token) : null;
  if (state?.kind === 'live') {
    const storeName = await withOrgPrincipal(state.pairing.orgId, (tx) => lobbyRepo.getStoreName(tx, state.pairing.orgId, state.pairing.storeId));
    return (
      <Page density="narrow" title="This tablet is set up">
        <p className="text-sm">{tabletAlreadySetUpSentence(storeName ?? 'a store', state.pairing.label)}</p>
        <Link href="/sign-in" className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2">
          Back to sign in
        </Link>
      </Page>
    );
  }

  const { actor, refusal } = await requirePageAccess('/tablet-setup');
  if (refusal) return refusal;

  const stores = await staffStoresFor(actor, ['pair_pos_tablet']);
  const options: SetUpStoreOption[] = [];
  for (const s of stores) {
    const p = await withOrgPrincipal(actor.orgId, (tx) => previewTabletSetup(tx, actor, { storeId: s.id }));
    options.push({ id: s.id, name: s.name, liveTablets: p.liveTablets, newRegisterNo: p.newRegisterNo });
  }
  const appCheck = appCheckOf((await headers()).get('user-agent'));

  return (
    <Page density="narrow" title="Set up this tablet" description="Choose the store and a name. After this, staff sign in on this tablet with their Employee ID and PIN.">
      <FlashBanner full flash={sp} />
      {options.length === 0 ? (
        <Banner full tone="warning">You do not manage any store, so you cannot set up a tablet.</Banner>
      ) : (
        <TabletSetupForm stores={options} appCheck={appCheck} />
      )}
    </Page>
  );
}
