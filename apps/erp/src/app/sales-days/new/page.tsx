import { notFound } from 'next/navigation';
import { toBusinessDate } from '@shareat/core/datetime';
import { isAfterV1DayFeed, V1_DAY_FEED_LAST_DATE, V1_DAY_FEED_STOPPED_SENTENCE } from '@shareat/domain';
import { listStores, listChannels, listStoreMoneyAccounts, getStoreLink } from '../lib';
import { requirePageAccess } from '@/lib/page-access';
import { createSalesDayAction, importSalesDayAction } from '../actions';
import { SalesDayForm } from '../SalesDayForm';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { SALES_DAY_CREATE_RULES, SALES_DAY_IMPORT_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { PageDescription } from '@/components/shell/PageDescription';
import { Button, FlashBanner, Input } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'New sales day — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
}

const LABEL = 'text-xs font-medium text-neutral-500 dark:text-neutral-400';

export default async function NewSalesDayPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);

  const { actor, refusal } = await requirePageAccess('/sales-days/new');
  if (refusal) return refusal;
  const orgId = actor.orgId;
  const stores = await listStores(orgId);
  const storeId = sp.store && stores.some((s) => s.id === sp.store) ? sp.store : stores[0]?.id;

  // T-375 S3 (R13): the store's link is its switch. Linked: Import from POS, no figure is typed. Unlinked: the typed form.
  const link = storeId ? await getStoreLink(orgId, storeId) : null;

  const channels = storeId && !link ? await listChannels(orgId, storeId) : [];
  const activeChannels = channels.filter((c) => c.isActive);
  // T-369 S3 (DEF-291): store-scoped IN THE QUERY, with the same `storeId` the hidden input and the
  // channel listing use. `create.ts`'s tender resolver still refuses a foreign wallet at save time.
  const wallets = storeId && !link ? await listStoreMoneyAccounts(orgId, storeId) : [];

  // T-551: the v1 day feed ends on V1_DAY_FEED_LAST_DATE, so the import date cannot start on, or reach, a later day.
  const today = toBusinessDate();
  const feedStopped = isAfterV1DayFeed(today);

  const carry = new URLSearchParams();
  if (storeId) carry.set('store', storeId);

  return (
    <Page density="table">
      <div>
        <a data-screen-return
          href={`/sales-days?${carry.toString()}`}
          className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}
        >
          All sales days
        </a>
        <h1 className="mt-1 text-2xl font-semibold">New sales day</h1>
        <PageDescription>
          {link ? (
            <>
              This store&apos;s sales come from POS. <strong>Nothing posts to the ledger until the imported day is
              verified.</strong> Verifying is what counts the revenue.
            </>
          ) : (
            <>
              Saved as a draft. <strong>Nothing posts to the ledger until it is verified.</strong> Verifying
              is what counts the revenue.
            </>
          )}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} fieldLabels={{ store: 'Store' }} />

      {stores.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          This organisation has no stores yet.
        </p>
      ) : (
        <>
          {stores.length > 1 && (
            <FilterRow submitLabel="Switch store">
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Store</span>
                {/* text-sm is load-bearing: it used to inherit from the POST form's ancestor
                    className; FilterRow hides that ancestry from the touch-target census, so
                    removing this changes the modelled control size. */}
                <select
                  id="store"
                  name="store"
                  defaultValue={storeId}
                  aria-invalid={sp.field === 'store' ? 'true' : undefined}
                  className="min-h-11 rounded-[10px] border border-field-border bg-field px-4 py-2 text-sm aria-invalid:border-2 aria-invalid:border-danger"
                >
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </label>
            </FilterRow>
          )}

          {link ? (
            <CheckedForm rules={SALES_DAY_IMPORT_RULES} action={importSalesDayAction} className="space-y-4 text-sm">
              <input type="hidden" name="storeId" value={storeId} />
              <section className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  {/* T-589 B8 G6: with the store switcher above, the store is named once; this field then only names the POS store. */}
                  <span className={LABEL}>{stores.length > 1 ? 'POS store' : 'Store'}</span>
                  <p className="rounded border border-neutral-300 bg-neutral-50 px-2 py-1 dark:border-neutral-700 dark:bg-neutral-900">
                    {stores.length > 1 ? (
                      link.posStoreName
                    ) : (
                      <>
                        {stores.find((s) => s.id === storeId)?.name} ({stores.find((s) => s.id === storeId)?.code}) · POS:{' '}
                        {link.posStoreName}
                      </>
                    )}
                  </p>
                </div>
                <Field label="Business date" rule={SALES_DAY_IMPORT_RULES.businessDate}>
                  <Input
                    type="date"
                    {...nativeAttrs(SALES_DAY_IMPORT_RULES.businessDate)}
                    max={V1_DAY_FEED_LAST_DATE}
                    defaultValue={feedStopped ? V1_DAY_FEED_LAST_DATE : today}
                  />
                </Field>
              </section>
              {feedStopped && <p className="font-semibold text-neutral-800 dark:text-neutral-200">{V1_DAY_FEED_STOPPED_SENTENCE}</p>}
              <p className="text-neutral-600 dark:text-neutral-400">
                The figures are read from POS, never typed. Importing a date again while it is still open or
                submitted brings in whatever POS says now.
              </p>
              <Button type="submit" variant="primary">
                Import from POS
              </Button>
            </CheckedForm>
          ) : (
            <>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">Typed — this store isn&apos;t linked to POS yet.</p>
              <CheckedForm rules={SALES_DAY_CREATE_RULES} action={createSalesDayAction} className="space-y-4 text-sm">
                {/* ⭐ No orgId and no "acting as" — both come from the session now (T-138). */}
                <input type="hidden" name="storeId" value={storeId} />
                <SalesDayForm
                  storeLabel={stores.length > 1 ? undefined : `${stores.find((s) => s.id === storeId)?.name} (${stores.find((s) => s.id === storeId)?.code})`}
                  businessDate={toBusinessDate()}
                  dateEditable
                  dateField={
                    <Field label="Business date" rule={SALES_DAY_CREATE_RULES.businessDate}>
                      <Input type="date" {...nativeAttrs(SALES_DAY_CREATE_RULES.businessDate)} defaultValue={toBusinessDate()} />
                    </Field>
                  }
                  channels={activeChannels}
                  wallets={wallets}
                  submitLabel="Save draft"
                  draft={{ personId: actor.personId, storeId: storeId ?? '' }}
                />
              </CheckedForm>
            </>
          )}
        </>
      )}
    </Page>
  );
}

function Field({ label, rule, children }: { label: string; rule: FieldRule; children: React.ReactNode }) {
  // T-440: the label keeps its look; the live helper line sits OUTSIDE it (never part of the accessible name).
  return (
    <div>
      <label className="flex flex-col gap-1">
        <span className={LABEL}>{label}</span>
        {children}
      </label>
      <FieldCheck rule={rule} />
    </div>
  );
}
