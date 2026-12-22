import { EditableRecord } from '@/components/forms';
import { Page } from '@/components/shell/Page';
import { Badge, FlashBanner, SwitchField } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { requirePageAccess } from '../../../lib/page-access';
import { setStaffPageSwitchAction } from './actions';
import { loadStaffPageSwitches } from './lib';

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
 * When turned off, the page is hidden from the sidebar, dashboard tiles, and links, and direct URLs, exports, and server actions refuse
 * non-admin users. Admins (`admin` and `super_admin`) keep full access. Changes are stored as `business_rule_values` flag rows and audited
 * as `business_rule.changed`.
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
      description="Turn selected pages on or off for non-admin staff. Pages turned off stay visible to admins only."
    >
      <FlashBanner flash={sp} />

      <div className="space-y-3">
        {switches.map((sw) => (
          <section key={sw.key} className="space-y-2 rounded-lg border border-surface-border p-4">
            <h2 className="flex flex-wrap items-center gap-2 font-medium">
              <span>{sw.label}</span>
              <Badge tone={sw.visibleToStaff ? 'success' : 'closed'} label={sw.visibleToStaff ? 'Visible to staff' : 'Admins only'} />
            </h2>
            <p className="text-sm text-muted">{sw.description}</p>
            <EditableRecord action={setStaffPageSwitchAction} label={`${sw.label} page switch`} hidden={{ route: sw.route }} typed={null} quiet>
              <SwitchField name="enabled" defaultOn={sw.visibleToStaff} label={`Show ${sw.label} page to non-admin staff`} />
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
