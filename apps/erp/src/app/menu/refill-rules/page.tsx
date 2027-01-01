import { getRefillTimings, refillTimingsAreSet } from '@shareat/domain';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { POS_REFILL_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { PageTitle } from '@/components/shell/PageTitle';
import { EditableRecord } from '@/components/forms';
import { Banner, Field, FlashBanner, FormGrid, Input, Select, SignalTip } from '@/components/ui';
import { staffStoresFor } from '../../staff/lib';
import { withOrgPrincipal } from '../lib';
import { copyRefillRulesAction, saveRefillRulesAction } from './actions';
import { REFILL_RULES_EDIT } from './typed-forms';

export const metadata = { title: 'Refill rules - Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/menu/refill-rules`. T-669 S2 (Ian, 30 Nov 2026: refill pacing is a setting and all three values are STORE SCOPED). One store at a time, chosen by `?store=<id>`
 * from the stores where the actor holds `manage_store_settings` (the picker rule of /menu/hours and /kitchen). Three numbers and "Copy from another store".
 * The tablet warns on them (T-670); this screen only stores them. The domain gates every write again.
 */
export default async function RefillRulesPage({ searchParams }: { searchParams: Promise<{ store?: string; ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/menu/refill-rules');
  if (refusal) return refusal;

  const stores = await staffStoresFor(actor, ['manage_store_settings']);
  if (stores.length === 0) {
    return (
      <Page density="table">
        <h1 className="text-2xl font-semibold">Refill rules</h1>
        <Banner tone="warning">You do not manage any store settings, so there are no refill rules for you to set.</Banner>
      </Page>
    );
  }
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const viewing = vs.storeId;
  const store = stores.find((s) => s.id === viewing);
  if (!store) return <StoreNotAvailable />;
  const { timings, isSet } = await withOrgPrincipal(actor.orgId, async (tx) => ({
    timings: await getRefillTimings(tx, actor.orgId, store.id, new Date()),
    isSet: await refillTimingsAreSet(tx, actor.orgId, store.id),
  }));
  const others = stores.filter((s) => s.id !== store.id);

  return (
    <Page density="table">
      <div>
        <PageTitle note="How long a table waits between refills at this store. The tablet warns the cashier; it never stops them from sending.">
          Refill rules
        </PageTitle>
        <PageDescription>
          {store.name}.{isSet ? '' : ' Not set yet: the company defaults apply.'}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <EditableRecord
        action={saveRefillRulesAction}
        label={`refill rules at ${store.name}`}
        hidden={{ storeId: store.id }}
        rules={POS_REFILL_RULES}
        typed={typedFor(sp, REFILL_RULES_EDIT, store.id, actor.personId)}
        editText="Edit"
        summary={[
          { label: 'Seconds between refills', value: String(timings.cooldownSeconds) },
          { label: 'Minutes in the kitchen', value: String(timings.kitchenMinutes) },
          { label: 'Minutes for the first serving', value: String(timings.firstServingMinutes) },
        ]}
      >
        <FormGrid layout="fields">
          <Field label="Seconds between refills" width="short" rule={POS_REFILL_RULES.cooldownSeconds}>
            <Input {...nativeAttrs(POS_REFILL_RULES.cooldownSeconds)} inputMode="numeric" defaultValue={String(timings.cooldownSeconds)} />
          </Field>
          <Field label="Minutes in the kitchen" width="short" rule={POS_REFILL_RULES.kitchenMinutes}>
            <Input {...nativeAttrs(POS_REFILL_RULES.kitchenMinutes)} inputMode="numeric" defaultValue={String(timings.kitchenMinutes)} />
          </Field>
          <Field label="Minutes for the first serving" width="short" rule={POS_REFILL_RULES.firstServingMinutes}>
            <Input {...nativeAttrs(POS_REFILL_RULES.firstServingMinutes)} inputMode="numeric" defaultValue={String(timings.firstServingMinutes)} />
          </Field>
        </FormGrid>
      </EditableRecord>
      <SignalTip kind="help" label="Refill timings">
        Seconds count from when the last refill was served (0 = no waiting). A refill this many minutes in the kitchen, or a first serving this many minutes pending, lets the table ask again.
      </SignalTip>

      {others.length > 0 && (
        <form action={copyRefillRulesAction} className="flex flex-wrap items-end gap-2 text-sm">
          <input type="hidden" name="storeId" value={store.id} />
          <label>
            <span className="block text-neutral-600 dark:text-neutral-400">Copy from another store</span>
            <Select name="sourceStoreId">
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
          </label>
          <SubmitButton variant="secondary">
            Copy
          </SubmitButton>
        </form>
      )}
    </Page>
  );
}
