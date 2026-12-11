import { listLicensees } from '@shareat/domain';
import { addDays, toBusinessDate, type BusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { withActorPrincipal } from '../../expenses/lib';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { LicenseeSalesLookForm } from './SalesLookForm';

export const metadata = { title: 'Licensee sales - Shareat System' };
export const dynamic = 'force-dynamic';

/** `/licensees/sales` (T-693). Read-only look at a licensee company's daily sales; nothing else of theirs is reachable from here. */
export default async function LicenseeSalesPage() {
  const { actor, refusal } = await requirePageAccess('/licensees/sales');
  if (refusal) return refusal;
  const licensees = await withActorPrincipal(actor.orgId, actor.personId, (tx) => listLicensees(tx, actor));
  const chosen = licensees[0];
  const today = toBusinessDate();
  let from: string = addDays(today, -6);
  if (chosen) from = [from, chosen.salesVisibleFrom].sort()[1] ?? from;
  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Licensee sales</h1>
        <PageDescription>Look at a licensee company&apos;s sales day by day. Nothing is shown until you press the button.</PageDescription>
      </div>
      {chosen ? (
        <LicenseeSalesLookForm choices={licensees.map((l) => ({ id: l.licenseeOrgId, name: l.name }))} selected={chosen.licenseeOrgId} from={from} to={today as BusinessDate} />
      ) : (
        <p className="text-sm text-muted">Your company has no licensee to look at.</p>
      )}
    </Page>
  );
}
