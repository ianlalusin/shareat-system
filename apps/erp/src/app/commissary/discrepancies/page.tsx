import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { discrepancyDispositionLabel, lowStockRepo, schema } from '@shareat/db';
import { can } from '@shareat/auth';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { deferDiscrepancyAction, resolveDiscrepancyAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { PageDescription } from '@/components/shell/PageDescription';
import { Badge, Banner, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, LinkRow, NumTd, RowAction, RowLink, SwitchField, Table, Td, Th, EmptyState, SignalTip } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { COMMISSARY_DEFER_RULES, COMMISSARY_RETURN_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { DISCREPANCY_DECISION } from './typed-forms';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, monthRange, rangeInstants, readListParams } from '@/lib/list-params';

export const metadata = { title: 'Transit discrepancies — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  all?: string;
  from?: string;
  to?: string;
  page?: string;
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
  // T-737 S4: unresolved discrepancies always all show (they block a sales day); the resolved ones open on this month, 50 a page.
  const lp = readListParams(sp, [], monthRange(toBusinessDate()));
  const { fromAt, toAt } = rangeInstants(lp);

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Transit discrepancies</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const { open, resolved, people, recount = [], canResolve, canChargeStaff } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const [list, persons, recountRows, resolveAllowed, chargeAllowed] = await Promise.all([
      lowStockRepo.discrepancyList(tx, actor.orgId, storeId, { includeResolved, page: lp.page, ...(fromAt ? { fromAt } : {}), ...(toAt ? { toAt } : {}) }),
      tx
        .select({ id: schema.persons.id, name: schema.persons.displayName })
        .from(schema.persons)
        .where(eq(schema.persons.orgId, actor.orgId))
        .orderBy(asc(schema.persons.displayName)),
      lowStockRepo.branchRecountList(tx, actor.orgId, storeId),
      canAct(tx, actor, 'commissary/discrepancies/actions.ts:resolveDiscrepancyAction', storeId),
      can(tx, actor, 'charge_staff_for_discrepancy', { storeId }),
    ]);
    return { open: list.open, resolved: list.resolved, people: persons, recount: recountRows, canResolve: resolveAllowed, canChargeStaff: chargeAllowed };
  });

  const rows = [...open, ...resolved.rows];
  const blocking = open.length;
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

      <FlashBanner flash={sp} suppress={rows.some((r) => r.status !== 'resolved' && typedFor(sp, DISCREPANCY_DECISION, r.id, actor.personId) !== null)} />

      <FilterRow className="mt-4">
        <input type="hidden" name="store" value={storeId} />
        <SwitchField name="all" value="1" defaultOn={includeResolved} label="Include resolved" />
        {includeResolved ? <ListRangeFields from={lp.from} to={lp.to} q="" /> : null}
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
        <div className="mt-8"><EmptyState size="sm" illustration="truck" title={includeResolved && (lp.from || lp.to) ? 'No discrepancies in this date range, and nothing outstanding.' : 'Nothing outstanding.'} body={includeResolved && (lp.from || lp.to) ? undefined : 'A shortfall appears here by itself when a store signs for less than this store sent.'} /></div>
      ) : (
        <div className="mt-8">
          <Table label="Transit discrepancies">
            <thead>
              <tr>
                <Th>Goods</Th>
                <Th numeric>At cost</Th>
                <Th>To / order</Th>
                <Th>Status</Th>
                <Th>Decision</Th>
              </tr>
            </thead>
            {rows.map((row) => {
              // T-767 S3: a refused Decide / Defer reopens THIS row's window with what was typed (the action keeps it, keyed by the discrepancy id).
              const typed = typedFor(sp, DISCREPANCY_DECISION, row.id, actor.personId);
              const kept = typed?.kind === 'typed' ? typed.fields : null;
              const text = (name: string, fallback: string): string => {
                const v = kept?.[name];
                return typeof v === 'string' ? v : fallback;
              };
              return (
              <tbody key={row.id}>
                <LinkRow className="align-top">
                  <Td>
                    <span className="font-medium">
                      {row.quantity} {row.unit} of {row.itemName}
                    </span>
                    {row.direction === 'over' && (
                      <p className="mt-1 text-sm font-medium text-warning-ink">
                        Counted over: the store counted more than was sent. Decide what happens to the extra.
                      </p>
                    )}
                  </Td>
                  <NumTd>₱{row.value}</NumTd>
                  <Td className="text-muted">
                    To {row.branchName ?? 'a store'} · order {formatBusinessDayLong(row.orderDate)} ·{' '}
                    <RowLink href={`/commissary/orders/${row.orderId}`}>
                      view order
                    </RowLink>
                    {row.note && <p className="mt-1 italic">“{row.note}”</p>}
                  </Td>
                  <Td>
                    <Badge status={row.status} />
                    <span className="ml-2 text-xs text-muted">
                      {row.disposition ? discrepancyDispositionLabel(row.disposition) : ''}
                      {row.deferredTo ? ` until ${formatBusinessDayLong(row.deferredTo)}` : ''}
                    </span>
                  </Td>
                  <Td>
                    <ActionGate allowed={row.status !== 'resolved' && canResolve}>
                      <RowAction>
                        <FormModal
                          trigger="Decide"
                          triggerVariant="secondary"
                          triggerIcon={null}
                          triggerLabel={`Decide: ${row.quantity} ${row.unit} of ${row.itemName}`}
                          title={`Decide: ${row.quantity} ${row.unit} of ${row.itemName}`}
                          size="lg"
                          defaultOpen={typed !== null}
                        >
                        {typed !== null && <FlashBanner flash={sp} />}
                        <div className="space-y-8">
                        <form action={resolveDiscrepancyAction} className="space-y-4 text-sm">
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
                                defaultValue={text('disposition', 'extra_dispatch')}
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
                                  defaultValue={text('disposition', 'loss')}
                                  className="min-h-11 rounded-[10px] border border-field-border bg-field px-2 py-1 text-ink"
                                >
                                  <option value="loss">Loss (wastage)</option>
                                  {canChargeStaff && <option value="charge">Charge a person (advance)</option>}
                                  <option value="audit">Audit only — posts nothing</option>
                                  <option value="late_receipt">Late receipt — the rest turned up</option>
                                </select>
                                </Field>
                                {canChargeStaff && (
                                <Field label="Person, for a charge" size="M">
                                <select
                                  name="chargePersonId"
                                  defaultValue={text('chargePersonId', '')}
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
                                )}
                              </>
                            )}
                            <Field label="What happened?" size="L">
                              <Input name="note" defaultValue={text('note', '')} placeholder="What happened?" className="w-full" />
                            </Field>
                          </FormGrid>
                          <DialogActions>
                            <SubmitButton variant="primary">
                              Decide
                            </SubmitButton>
                          </DialogActions>
                        </form>

                        <CheckedForm rules={COMMISSARY_DEFER_RULES} action={deferDiscrepancyAction} className="space-y-4 text-sm">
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
                                defaultValue={text('deferredTo', today)}
                                className="mt-1 block"
                              />
                            </Field>
                          </FormGrid>
                          {/* ⚠️ v1's rule, and the whole reason defer is safe to offer: a dispute cannot
                              be pushed down the road indefinitely. The database refuses the second one. */}
                          <p className="text-xs text-neutral-500">
                            A second deferral is refused. On the date, it blocks again by itself.
                          </p>
                          <DialogActions>
                            <SubmitButton variant="secondary">
                              Defer
                            </SubmitButton>
                          </DialogActions>
                        </CheckedForm>
                        </div>
                        </FormModal>
                      </RowAction>
                    </ActionGate>
                  </Td>
                </LinkRow>
                {row.status === 'resolved' && (
                  <tr>
                    <Td colSpan={5} className="bg-canvas">
                      <div className="flex items-center text-sm text-muted">
                        <span>
                          Resolved as <strong>{row.disposition ? discrepancyDispositionLabel(row.disposition) : ''}</strong>.
                        </span>
                        <SignalTip kind="note" label="Resolved discrepancy">Correcting this is a reversal plus a new resolution, never an edit.</SignalTip>
                      </div>
                    </Td>
                  </tr>
                )}
              </tbody>
              );
            })}
          </Table>
        </div>
      )}
      {includeResolved ? <ListPager label="Resolved discrepancies" page={resolved.page} pageSize={resolved.pageSize} total={resolved.total} hrefFor={(p) => listHref('/commissary/discrepancies', { store: storeId, all: '1', from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} /> : null}

      {recount.length > 0 && (
        <section className="mt-8">
          <h2 className="text-lg font-semibold">
            Counted over at {stores.find((s) => s.id === storeId)?.name ?? 'this store'} — recount and return
          </h2>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            You counted more than was sent. Recount; if the extra goes back, say who carried it and when.
          </p>
          <div className="mt-4">
            <Table label="Counted over, recount and return">
              <thead>
                <tr>
                  <Th>Goods</Th>
                  <Th>From / order</Th>
                  {canResolve && <Th>Return</Th>}
                </tr>
              </thead>
              <tbody>
                {recount.map((r) => (
                  <LinkRow key={r.id} className="align-top">
                    <Td className="font-medium">
                      {r.quantity} {r.unit} of {r.itemName}
                    </Td>
                    <Td className="text-muted">
                      From {r.fromStoreName} · order {formatBusinessDayLong(r.orderDate)} ·{' '}
                      <RowLink href={`/commissary/orders/${r.orderId}`}>
                        view order
                      </RowLink>
                    </Td>
                    <ActionGate allowed={canResolve}>
                    <Td>
                      <RowAction className="block">
                      <CheckedForm rules={COMMISSARY_RETURN_RULES} action={resolveDiscrepancyAction} className="space-y-2 text-sm">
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
                        <SubmitButton variant="secondary">
                          Return
                        </SubmitButton>
                      </CheckedForm>
                      </RowAction>
                    </Td>
                    </ActionGate>
                  </LinkRow>
                ))}
              </tbody>
            </Table>
          </div>
        </section>
      )}
    </Page>
  );
}
