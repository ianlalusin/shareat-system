import { can } from '@shareat/auth';
import { REASON_KINDS } from '@shareat/domain/pos/rules-leaf';
import { requirePageAccess } from '../../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { loadReasons, withOrgPrincipal } from './lib';
import { ReasonListSection } from './ReasonListSection';
import { REASON_EDIT } from './typed-forms';

export const metadata = { title: 'Reason lists — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/settings/reasons` - T-741 S3. The reasons the POS offers for a cancel, a void, an unlock, a birthday decline and a claim reject, one list each. Company-wide: every store's tablet
 * reads the same lists from its snapshot. Gate: `manage_business_rules` (route-capability); every write authorizes it again inside the domain function.
 */
export default async function ReasonsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/reasons');
  if (refusal) return refusal;
  const [rows, canManage] = await Promise.all([loadReasons(actor), withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_business_rules', {}))]);
  return (
    <Page density="table" title="Reason lists" description="The reasons the POS offers for a cancel, a void, an unlock, a birthday decline or a claim reject, and what is counted at seating.">
      <FlashBanner flash={sp} />
      {REASON_KINDS.map((kind) => {
        const own = rows.filter((r) => r.kind === kind);
        return <ReasonListSection key={kind} kind={kind} rows={own} canManage={canManage} typedOf={Object.fromEntries(own.map((r) => [r.id, typedFor(sp, REASON_EDIT, r.id, actor.personId)]))} />;
      })}
    </Page>
  );
}
