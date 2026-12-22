import { notFound } from 'next/navigation';
import { storePageScope } from '@/lib/store-scope';
import { toBusinessDate } from '@shareat/core/datetime';
import { isAfterV1LastDay, v1LastDaySentence } from '@shareat/domain';
import { listChannels, listStoreMoneyAccounts, getStoreLink } from '../lib';
import { createSalesDayAction, importSalesDayAction } from '../actions';
import { SalesDayForm } from '../SalesDayForm';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { SALES_DAY_CREATE_RULES, SALES_DAY_IMPORT_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { FlashBanner, Input } from '@/components/ui';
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

  // T-771 S1: the page shows the top-bar store, or says it cannot (stores = where this viewer holds the route's word).
  const scope = await storePageScope('/sales-days/new', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  const orgId = actor.orgId;

  // T-375 S3 (R13): the store's link is its switch. Linked: Import from POS, no figure is typed. Unlinked: the typed form.
  const [link, may] = await Promise.all([
    storeId ? getStoreLink(orgId, storeId) : Promise.resolve(null),
    storeId
      ? actionsAllowed(actor, ['sales-days/actions.ts:importSalesDayAction', 'sales-days/actions.ts:createSalesDayAction'], storeId)
      : Promise.resolve({ 'sales-days/actions.ts:importSalesDayAction': false, 'sales-days/actions.ts:createSalesDayAction': false }),
  ]);

  const channels = storeId && !link ? await listChannels(orgId, storeId) : [];
  const activeChannels = channels.filter((c) => c.isActive);
  // T-369 S3 (DEF-291): store-scoped IN THE QUERY, with the same `storeId` the hidden input and the
  // channel listing use. `create.ts`'s tender resolver still refuses a foreign wallet at save time.
  const wallets = storeId && !link ? await listStoreMoneyAccounts(orgId, storeId) : [];

  // T-724: the v1 day feed ends on the store's "Last day on v1" (null = no end), so the import date cannot start on, or reach, a later day.
  const today = toBusinessDate();
  const v1LastDay = link?.v1LastDay ?? null;
  const feedStopped = isAfterV1LastDay(today, v1LastDay);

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
          {/* A viewer who may only verify (not submit) would otherwise see a blank body; say why. */}
          {!(link ? may['sales-days/actions.ts:importSalesDayAction'] : may['sales-days/actions.ts:createSalesDayAction']) && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">You can&apos;t start a sales day at {stores.find((s) => s.id === storeId)?.name ?? 'this store'}.</p>
          )}
          {link ? (
            <ActionGate allowed={may['sales-days/actions.ts:importSalesDayAction']}>
            <CheckedForm rules={SALES_DAY_IMPORT_RULES} action={importSalesDayAction} className="space-y-4 text-sm">
              <input type="hidden" name="storeId" value={storeId} />
              <section className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  {/* T-711: the store is the top bar's, so this names it once, with the POS store it reads from. */}
                  <span className={LABEL}>Store</span>
                  <p className="rounded border border-neutral-300 bg-neutral-50 px-2 py-1 dark:border-neutral-700 dark:bg-neutral-900">
                    {stores.find((s) => s.id === storeId)?.name} ({stores.find((s) => s.id === storeId)?.code}) · POS: {link.posStoreName}
                  </p>
                </div>
                <Field label="Business date" rule={SALES_DAY_IMPORT_RULES.businessDate}>
                  <Input
                    type="date"
                    {...nativeAttrs(SALES_DAY_IMPORT_RULES.businessDate)}
                    max={v1LastDay ?? undefined}
                    defaultValue={feedStopped && v1LastDay ? v1LastDay : today}
                  />
                </Field>
              </section>
              {feedStopped && v1LastDay && <p className="font-semibold text-neutral-800 dark:text-neutral-200">{v1LastDaySentence(v1LastDay)}</p>}
              <p className="text-neutral-600 dark:text-neutral-400">
                The figures are read from POS, never typed. Importing a date again while it is still open or
                submitted brings in whatever POS says now.
              </p>
              <SubmitButton variant="primary" title="Import from POS" aria-label="Import from POS">Import</SubmitButton>
            </CheckedForm>
            </ActionGate>
          ) : (
            <ActionGate allowed={may['sales-days/actions.ts:createSalesDayAction']}>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">Typed — this store isn&apos;t linked to POS yet.</p>
              <CheckedForm rules={SALES_DAY_CREATE_RULES} action={createSalesDayAction} className="space-y-4 text-sm">
                {/* ⭐ No orgId and no "acting as" — both come from the session now (T-138). */}
                <input type="hidden" name="storeId" value={storeId} />
                <SalesDayForm
                  storeLabel={`${stores.find((s) => s.id === storeId)?.name} (${stores.find((s) => s.id === storeId)?.code})`}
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
            </ActionGate>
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
