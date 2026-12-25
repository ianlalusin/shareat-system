import { redirect } from 'next/navigation';
import { resolveStockroomPhone, STOCKROOM_OFF, AuthorizationError } from '@shareat/auth';
import { storesRepo } from '@shareat/db';
import { readPosTabletToken, readStockroomToken } from '../../lib/session';
import { withOrgPrincipal } from '../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Banner } from '@/components/ui';
import { stockroomSignOutAction } from './actions';
import { stockroomSession, viewFor } from './lib';
import { Stockroom } from './Stockroom';

/**
 * `/stockroom`, T-785 S3 (WO-24): the stockroom phone. Only a linked phone whose Stockroom switch is on sees more than a sentence; only its own stockroom sign-in sees the list.
 */
export const dynamic = 'force-dynamic';

async function leave() {
  'use server';
  await stockroomSignOutAction();
  redirect('/stockroom');
}

export default async function StockroomPage() {
  const phone = await resolveStockroomPhone(null, await readPosTabletToken());
  if (!phone) {
    const stale = (await readStockroomToken()) !== null;
    return (
      <main className="mx-auto max-w-md space-y-4 p-4">
        <Banner full tone="warning">{STOCKROOM_OFF}</Banner>
        {stale ? (
          <form action={leave}>
            <SubmitButton variant="secondary" className="min-h-12 w-full justify-center">
              Sign out
            </SubmitButton>
          </form>
        ) : null}
      </main>
    );
  }
  const store = await withOrgPrincipal(phone.orgId, (tx) => storesRepo.getById(tx, phone.orgId, phone.storeId));
  const session = await stockroomSession();
  let view = null;
  if (session) {
    try {
      view = await viewFor(session);
    } catch (err) {
      // The right was taken away since sign-in: the sign-in form again, which says so.
      if (!(err instanceof AuthorizationError)) throw err;
    }
  }
  return <Stockroom storeName={store?.name ?? ''} initial={view} />;
}
