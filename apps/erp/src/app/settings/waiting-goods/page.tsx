import { storePageScope } from '@/lib/store-scope';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { EmptyState, Field, FlashBanner, FormGrid, Input } from '@/components/ui';
import { SETTINGS_WAITING_HOURS_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { setReceivingAlertHoursAction } from './actions';
import { alertHours } from './lib';

export const metadata = { title: 'Waiting goods — Shareat System' };
export const dynamic = 'force-dynamic';

const DESCRIPTION = 'Goods wait in Receiving until they are counted into a room. After this many hours the manager is told.';

export default async function WaitingGoodsSettingsPage({ searchParams }: { searchParams: Promise<{ store?: string; ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/settings/waiting-goods', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="space-y-4" title="Waiting goods" description={DESCRIPTION}>
        <EmptyState illustration="store" title="No stores yet" body="Create a store under Stores first." />
      </Page>
    );
  }
  const hours = await alertHours(actor.orgId, storeId);

  return (
    <Page density="table" className="space-y-4" title="Waiting goods" description={DESCRIPTION}>
      <FlashBanner flash={sp} />
      <CheckedForm rules={SETTINGS_WAITING_HOURS_RULES} action={setReceivingAlertHoursAction} className="space-y-4">
        <input type="hidden" name="storeId" value={storeId} />
        <FormGrid>
          <Field label="Hours" rule={SETTINGS_WAITING_HOURS_RULES.hours}>
            <Input {...nativeAttrs(SETTINGS_WAITING_HOURS_RULES.hours)} key={hours} defaultValue={hours ?? 2} inputMode="numeric" />
          </Field>
        </FormGrid>
        <SubmitButton variant="primary">Save</SubmitButton>
      </CheckedForm>
    </Page>
  );
}
