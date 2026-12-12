import { notFound } from 'next/navigation';
import { requirePageAccess } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { KitDemo } from './KitDemo';

export const metadata = { title: 'UI kit - Shareat System' };
export const dynamic = 'force-dynamic';

/** T-674 S0: every piece of the one-look kit on one page, for a person to look at in both themes (toggle the theme from the top bar). Development only. */
export default async function DevKitPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  const { refusal } = await requirePageAccess('/dev/kit');
  if (refusal) return refusal;
  return (
    <Page density="table" className="space-y-4">
      <KitDemo />
    </Page>
  );
}
