import { getRefillTimings, refillTimingsAreSet } from '@shareat/domain';
import { POS_REFILL_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { EditableRecord } from '@/components/forms';
import { Banner, Button, Field, FlashBanner, FormGrid, Input, Select } from '@/components/ui';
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
  const store = sp.store ? stores.find((s) => s.id === sp.store) : stores[0];
  if (!store) return <StoreNotAvailable />;
  const { timings, isSet } = await withOrgPrincipal(actor.orgId, async (tx) => ({
    timings: await getRefillTimings(tx, actor.orgId, store.id, new Date()),
    isSet: await refillTimingsAreSet(tx, actor.orgId, store.id),
  }));
  const others = stores.filter((s) => s.id !== store.id);

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Refill rules</h1>
        <PageDescription>
          How long a table waits between refills at {store.name}. The tablet warns the cashier; it never stops them from sending. {isSet ? '' : 'Not set yet: the company defaults apply.'}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      {stores.length > 1 && (
        <FilterRow>
          <label className="text-sm">
            <span className="block text-neutral-600 dark:text-neutral-400">Store</span>
            <Select name="store" defaultValue={store.id}>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
          </label>
        </FilterRow>
      )}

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
      <p className="text-xs text-muted">
        Seconds count from when the last refill was served (0 = no waiting). A refill this many minutes in the kitchen, or a first serving this many minutes pending, lets the table ask again.
      </p>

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
          <Button type="submit" variant="secondary">
            Copy
          </Button>
        </form>
      )}
    </Page>
  );
}
