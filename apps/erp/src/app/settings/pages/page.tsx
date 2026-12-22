import { EditableRecord } from '@/components/forms';
import { Page } from '@/components/shell/Page';
import { Badge, FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { requirePageAccess } from '../../../lib/page-access';
import { setStaffPageSwitchAction } from './actions';
import { loadStaffPageSwitches } from './lib';
import { StaffPageSwitchPair } from './StaffPageSwitchPair';
import { STAFF_PAGE_EDIT } from './typed-forms';

const AUDIENCE_LINE = { everyone: 'Everyone', managers: 'Managers and admins', admins: 'Admins only' } as const;

export const metadata = { title: 'Staff pages — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
  warning?: string;
  notice?: string;
  field?: string;
}

/**
 * `/settings/pages` — admin switches to turn selected ERP pages on or off for non-admin staff.
 *
 * Two hierarchical switches per page, Managers and Staff (Staff on means Managers on). A page turned off for a role is hidden from its sidebar, dashboard tiles
 * and links, and direct URLs, exports and server actions refuse it. Admins (`admin` and `super_admin`) always keep access. Changes are stored as
 * `business_rule_values` flag rows (one per switch) and audited as `business_rule.changed`.
 */
export default async function StaffPagesSettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/pages');
  if (refusal) return refusal;

  const switches = await loadStaffPageSwitches(actor);

  return (
    <Page
      density="narrow"
      title="Staff pages"
      description="Choose who sees each page. Admins always see every page."
    >
      <FlashBanner flash={sp} />

      <div className="space-y-4">
        {switches.map((sw) => (
          <section key={sw.key} className="space-y-2 rounded-lg border border-surface-border p-4">
            <h2 className="flex flex-wrap items-center gap-2 font-medium">
              <span>{sw.label}</span>
              <Badge tone={sw.audience === 'everyone' ? 'success' : 'closed'} label={AUDIENCE_LINE[sw.audience]} />
            </h2>
            <p className="text-sm text-muted">{sw.description}</p>
            <EditableRecord action={setStaffPageSwitchAction} label={`${sw.label} page switch`} hidden={{ route: sw.route }} typed={typedFor(sp, STAFF_PAGE_EDIT, sw.key, actor.personId)} quiet>
              <StaffPageSwitchPair label={sw.label} managersOn={sw.managers} staffOn={sw.staff} />
            </EditableRecord>
          </section>
        ))}
      </div>

      <p className="text-sm text-muted">
        <a
          href="/settings/business-rules?tab=pages"
          className="inline-flex min-h-11 items-center underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          Change history in Business rules
        </a>
      </p>
    </Page>
  );
}
