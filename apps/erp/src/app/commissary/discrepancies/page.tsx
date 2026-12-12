import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { discrepancyDispositionLabel, lowStockRepo, schema } from '@shareat/db';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { deferDiscrepancyAction, resolveDiscrepancyAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { PageDescription } from '@/components/shell/PageDescription';
import { ACTION_LINK } from '@/components/action-link';
import { Banner, Button, DialogActions, Field, FlashBanner, FormGrid, Input, Select } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { COMMISSARY_DEFER_RULES, COMMISSARY_RETURN_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Transit discrepancies — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  all?: string;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  deferred: 'Deferred',
  resolved: 'Resolved',
};

export default async function DiscrepanciesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-617: the route gate, then only the stores where one of its words is held (a store outside that list is one sentence, never a fallback).
  const scope = await storePageScope('/commissary/discrepancies', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;
  const includeResolved = sp.all === '1';

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Transit discrepancies</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const { rows, people, recount = [] } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const [list, persons, recountRows] = await Promise.all([
      lowStockRepo.discrepancyList(tx, actor.orgId, storeId, includeResolved),
      tx
        .select({ id: schema.persons.id, name: schema.persons.displayName })
        .from(schema.persons)
        .where(eq(schema.persons.orgId, actor.orgId))
        .orderBy(asc(schema.persons.displayName)),
      lowStockRepo.branchRecountList(tx, actor.orgId, storeId),
    ]);
    return { rows: list, people: persons, recount: recountRows };
  });

  const blocking = rows.filter((r) => r.status !== 'resolved').length;
  // **The BUSINESS date, not `toISOString()`.** Manila is UTC+8, so at 2am local a UTC
  // slice offers YESTERDAY — and a manager deferring "to today" would get a date already past,
  // which blocks again immediately and burns their one allowed deferral. Caught on this
  // screen's first run at 01:50 Manila.
  const today = toBusinessDate();

  return (
    <Page density="table" className="">
      <h1 className="text-2xl font-semibold">Transit discrepancies</h1>
      <PageDescription className="mt-1">
        Goods that left this store and did not arrive stay counted as stock on the way, at cost, until somebody says
        what happened to them. A store that counted <em>more</em> than was sent is listed here too. If that is
        you, the section below lets you recount and return the extra.
      </PageDescription>

      <FlashBanner flash={sp} />

      <FilterRow className="mt-4">
        <label className="text-sm">
          <span className="block text-neutral-600 dark:text-neutral-400">Store</span>
          <Select name="store" defaultValue={storeId} className="mt-1">
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="all" value="1" defaultChecked={includeResolved} />
          Include resolved
        </label>
      </FilterRow>

      {/*
        ⭐ v1's reason, kept because it is exactly right: *forces resolution before revenue can be
        understated further.* A commissary whose dispatched goods are unaccounted for has a wrong
        cost of sales, and every day opened on top of that makes it worse and harder to unpick.
      */}
      {blocking > 0 && (
        <Banner tone="warning">
          <strong>
            {blocking} unresolved discrepanc{blocking === 1 ? 'y' : 'ies'} — this store cannot open a
            new sales day
          </strong>
          <p className="mt-1">
            Deciding what happened lifts the block. Choosing <em>Audit only</em> does not — it
            records that somebody looked and chose to wait, which is a decision to wait, not a
            resolution.
          </p>
        </Banner>
      )}

      {rows.length === 0 ? (
        <p className="mt-8 text-sm text-neutral-600 dark:text-neutral-400">
          Nothing outstanding. A shortfall appears here by itself when a store signs for less than this store sent.
        </p>
      ) : (
        <div className="mt-8 space-y-4">
          {rows.map((row) => (
            <article
              key={row.id}
              className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-medium">
                  {row.quantity} {row.unit} of {row.itemName}
                  <span className="ml-2 text-sm font-normal text-neutral-500">
                    ₱{row.value} at cost
                  </span>
                </h2>
                <span className="text-xs text-neutral-500">
                  {STATUS_LABEL[row.status] ?? row.status}
                  {row.disposition ? ` · ${discrepancyDispositionLabel(row.disposition)}` : ''}
                  {row.deferredTo ? ` until ${formatBusinessDayLong(row.deferredTo)}` : ''}
                </span>
              </div>
              {row.direction === 'over' && (
                <p className="mt-1 text-sm font-medium text-warning-ink">
                  Counted over: the store counted more than was sent. Decide what happens to the extra.
                </p>
              )}
              <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                To {row.branchName ?? 'a store'} · order {formatBusinessDayLong(row.orderDate)} ·{' '}
                <Link href={`/commissary/orders/${row.orderId}`} className="underline underline-offset-4">
                  view order
                </Link>
              </p>
              {row.note && <p className="mt-1 text-sm italic text-neutral-600">“{row.note}”</p>}

              {row.status === 'resolved' ? (
                <p className="mt-2 text-sm text-neutral-500">
                  Resolved as <strong>{row.disposition ? discrepancyDispositionLabel(row.disposition) : ''}</strong>. Correcting this is a reversal
                  plus a new resolution, never an edit.
                </p>
              ) : (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <form action={resolveDiscrepancyAction} className="space-y-2 text-sm">
                    <input type="hidden" name="id" value={row.id} />
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="resolvedOn" value={today} />
                    <FormGrid>
                      {row.direction === 'over' ? (
                        // ⭐ T-372 S6b: an over-receipt is never a loss or a charge — the goods were never on either
                        // store's books. The domain refuses those too; this only decides what is OFFERED.
                        <Field label="What to do" size="M">
                        <select
                          name="disposition"
                          defaultValue="extra_dispatch"
                          className="min-h-11 rounded-[10px] border border-field-border bg-field px-2 py-1 text-ink"
                        >
                          <option value="extra_dispatch">{discrepancyDispositionLabel('extra_dispatch')}</option>
                          <option value="return">{discrepancyDispositionLabel('return')} — note required</option>
                          <option value="audit">Audit only — posts nothing</option>
                        </select>
                        </Field>
                      ) : (
                        <>
                          <Field label="What to do" size="M">
                          <select
                            name="disposition"
                            defaultValue="loss"
                            className="min-h-11 rounded-[10px] border border-field-border bg-field px-2 py-1 text-ink"
                          >
                            <option value="loss">Loss (wastage)</option>
                            <option value="charge">Charge a person (advance)</option>
                            <option value="audit">Audit only — posts nothing</option>
                            <option value="late_receipt">Late receipt — the rest turned up</option>
                          </select>
                          </Field>
                          <Field label="Person, for a charge" size="M">
                          <select
                            name="chargePersonId"
                            defaultValue=""
                            className="min-h-11 rounded-[10px] border border-field-border bg-field px-2 py-1 text-ink"
                          >
                            <option value="">(person, for a charge)</option>
                            {people.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          </Field>
                        </>
                      )}
                      <Field label="What happened?" size="L">
                        <Input name="note" placeholder="What happened?" className="w-full" />
                      </Field>
                    </FormGrid>
                    <DialogActions>
                      <Button type="submit" variant="primary">
                        Decide
                      </Button>
                    </DialogActions>
                  </form>

                  <CheckedForm rules={COMMISSARY_DEFER_RULES} action={deferDiscrepancyAction} className="space-y-2 text-sm">
                    <input type="hidden" name="id" value={row.id} />
                    <input type="hidden" name="storeId" value={storeId} />
                    <FormGrid>
                      <Field
                        size="M"
                        label={
                          <span className="text-neutral-600 dark:text-neutral-400">
                            Or decide later — <strong>once</strong>
                          </span>
                        }
                        rule={COMMISSARY_DEFER_RULES.deferredTo}
                      >
                        <Input
                          type="date"
                          {...nativeAttrs(COMMISSARY_DEFER_RULES.deferredTo)}
                          defaultValue={today}
                          className="mt-1 block"
                        />
                      </Field>
                    </FormGrid>
                    {/* ⚠️ v1's rule, and the whole reason defer is safe to offer: a dispute cannot
                        be pushed down the road indefinitely. The database refuses the second one. */}
                    <p className="text-xs text-neutral-500">
                      A second deferral is refused. On the date, it blocks again by itself.
                    </p>
                    <Button type="submit" variant="secondary">
                      Defer
                    </Button>
                  </CheckedForm>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {recount.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">
            Counted over at {stores.find((s) => s.id === storeId)?.name ?? 'this store'} — recount and return
          </h2>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            You counted more than was sent. Recount; if the extra goes back, say who carried it and when.
          </p>
          <div className="mt-4 space-y-4">
            {recount.map((r) => (
              <article key={r.id} className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
                <h3 className="font-medium">
                  {r.quantity} {r.unit} of {r.itemName}
                </h3>
                <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                  From {r.fromStoreName} · order {formatBusinessDayLong(r.orderDate)} ·{' '}
                  <Link href={`/commissary/orders/${r.orderId}`} className={ACTION_LINK}>
                    view order
                  </Link>
                </p>
                <CheckedForm rules={COMMISSARY_RETURN_RULES} action={resolveDiscrepancyAction} className="mt-4 space-y-2 text-sm">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="storeId" value={storeId} />
                  <input type="hidden" name="resolvedOn" value={today} />
                  <input type="hidden" name="disposition" value="return" />
                  <FormGrid>
                    <Field size="L" label="Note" rule={COMMISSARY_RETURN_RULES.note}>
                      <Input
                        {...nativeAttrs(COMMISSARY_RETURN_RULES.note)}
                        placeholder="Who carried it back and when, or that you recounted"
                        className="w-full"
                      />
                    </Field>
                  </FormGrid>
                  <Button type="submit" variant="secondary">
                    Return
                  </Button>
                </CheckedForm>
              </article>
            ))}
          </div>
        </section>
      )}
    </Page>
  );
}
