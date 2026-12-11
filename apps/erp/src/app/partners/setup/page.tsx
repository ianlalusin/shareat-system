import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { SetupForm } from './SetupForm';

export const metadata = { title: 'Set up a partner company - Shareat System' };
export const dynamic = 'force-dynamic';

/** The first day of next month (YYYY-MM-01): the usual start of a new percentage. */
function nextMonthStart(today: string): string {
  const at = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7));
  return `${String(Math.floor(at / 12)).padStart(4, '0')}-${String((at % 12) + 1).padStart(2, '0')}-01`;
}

/**
 * `/partners/setup` (T-694, Ian 10 Dec 2026: "yes make a setup screen for franchises and licensees"). Super admin only. Fill in the company, show the plan, then confirm. Running it again on a
 * company that is already set up says so and writes nothing; on a half-set-up one it adds only what is missing.
 */
export default async function PartnerSetupPage() {
  const { refusal } = await requirePageAccess('/partners/setup');
  if (refusal) return refusal;
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Set up a partner company</h1>
        <PageDescription>
          One form for a franchise or a licensee. Show the plan first; it lists exactly what will be created and what is already there. Nothing is written until you confirm.
        </PageDescription>
      </div>
      <SetupForm nextMonthStart={nextMonthStart(toBusinessDate())} />
    </Page>
  );
}
