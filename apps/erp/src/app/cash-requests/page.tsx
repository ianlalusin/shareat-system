import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { requirePageAccess } from '@/lib/page-access';
import { actionsAllowed } from '@/lib/action-access';
import { ActionGate } from '@/components/ActionGate';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { createRequestAction } from './actions';
import {
  STATUS_LABEL,
  cashRequestStoreIds,
  listActivePersons,
  listRegister,
  listStores,
  openRegister,
  peso,
  today,
} from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { CASH_REQUEST_CREATE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, FlashBanner, Field, FormGrid, FormModal, Input, LinkRow, RowLink, Select, statusTone, DialogActions, EmptyNote, Table, Th, Td, NumTd } from '@/components/ui';
import { withFlash } from '@/lib/flash';

export const metadata = { title: 'Cash requests — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  from?: string;
  to?: string;
  page?: string;
}

export default async function CashRequestsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/cash-requests');
  if (refusal) return refusal;

  // T-577 (DEF-834): only the viewer's stores' requests (undefined = every store, e.g. an admin).
  const storeIds = await cashRequestStoreIds(actor);
  // T-737 S4: the register opens on this month, 50 a page from the database. The figures below come from every OPEN request, whatever its date.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, [], month);
  const [allStores, persons, found, openRequests] = await Promise.all([
    listStores(actor.orgId),
    listActivePersons(actor.orgId),
    listRegister(actor.orgId, storeIds, { page: lp.page, ...(lp.from ? { from: lp.from } : {}), ...(lp.to ? { to: lp.to } : {}) }),
    openRegister(actor.orgId, storeIds),
  ]);
  const requests = found.rows;
  const stores = allStores.filter((s) => !storeIds || storeIds.includes(s.id));
  // T-771 S4: the form's store is the top bar's, never a pick inside the form.
  const vs = await viewingStoreFor(actor, undefined, stores);
  if ('refusal' in vs) return vs.refusal;
  const { storeId } = vs;
  const may = await actionsAllowed(actor, ['cash-requests/actions.ts:createRequestAction'], storeId);
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const personById = new Map(persons.map((p) => [p.id, p]));

  // ⭐ Floats still in someone's hands. This is the number that must not hide behind a filter —
  // an unsettled float is money the business owns and cannot see, and the whole document exists
  // to make it visible.
  const open = openRequests.filter((r) => r.status === 'released');
  const outstanding = open.reduce((sum, r) => sum + Number(r.float.outstanding), 0);
  const waiting = openRequests.filter((r) => r.status === 'requested');

  return (
    <Page density="table">
      <PageHeader title="Cash requests" description={<>
            Money handed to a person for an errand, then spent and accounted for.{' '}
            <strong>A request closes when the cash handed out is fully accounted for</strong>, not when
            someone marks it done.
          </>} actions={
        <ActionGate allowed={may['cash-requests/actions.ts:createRequestAction']}>
        <FormModal trigger="+ New request" triggerLabel="New request: ask for cash" title="Ask for cash" size="md"
          description="This records the ask only. No money moves until it is approved and handed over.">
          <CheckedForm rules={CASH_REQUEST_CREATE_RULES} action={createRequestAction} className="space-y-4">
            <FormGrid>
              <input type="hidden" name="storeId" value={storeId} />
              <Field
                size="M"
                label="Who holds the money"
                hint="The person the money is charged to. Any shortage is charged to them by name."
                rule={CASH_REQUEST_CREATE_RULES.requestedFor}
              >
                <Select id="requested-for" {...nativeAttrs(CASH_REQUEST_CREATE_RULES.requestedFor)} defaultValue="" invalid={sp.field === 'requested-for'} className="w-full">
                  <option value="" disabled>
                    Choose…
                  </option>
                  {persons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="What it is for" size="M" rule={CASH_REQUEST_CREATE_RULES.purpose}>
                <Input
                  {...nativeAttrs(CASH_REQUEST_CREATE_RULES.purpose)}
                  placeholder="Market run, permit fee…"
                  className="w-full"
                />
              </Field>
              <Field label="Amount" size="S" rule={CASH_REQUEST_CREATE_RULES.amount}>
                {/* raw <input>: t343-s5-5v-number-boxes.test.ts scans the source for this tag */}
                <input
                  {...nativeAttrs(CASH_REQUEST_CREATE_RULES.amount)}
                  className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                />
              </Field>
              <Field label="Date" size="S" rule={CASH_REQUEST_CREATE_RULES.on}>
                <Input {...nativeAttrs(CASH_REQUEST_CREATE_RULES.on)} type="date" defaultValue={today()} className="w-full" />
              </Field>
              <Field label="Notes" size="M" hint="Optional.">
                <Input name="notes" className="w-full" />
              </Field>
            </FormGrid>
            <p className="mt-2 text-sm text-muted">For: <strong>{stores.find((s) => s.id === storeId)?.name}</strong></p>
            <DialogActions>
              <SubmitButton variant="primary">
                Submit request
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
        </FormModal>
        </ActionGate>
      } />

      <FlashBanner flash={sp} fieldLabels={{ store: 'Store', 'requested-for': 'Who holds the money' }} />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <div className="text-xs text-neutral-500 dark:text-neutral-400">
            Cash still held by staff, across {open.length} {open.length === 1 ? 'request' : 'requests'}
          </div>
          <div className="font-mono text-lg tabular-nums">{peso(outstanding)}</div>
        </div>
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <div className="text-xs text-neutral-500 dark:text-neutral-400">Waiting on a decision</div>
          <div className="font-mono text-lg tabular-nums">{waiting.length}</div>
        </div>
      </div>

      {/* ── The register ─────────────────────────────────────────────────────────────── */}
      <FilterRow>
        <ListRangeFields from={lp.from} to={lp.to} q="" />
      </FilterRow>

      {requests.length > 0 ? (
        <Table label="Cash requests" className="min-w-[900px]">
          <thead>
            <tr>
              <Th>Purpose</Th>
              <Th>Holder</Th>
              <Th>Store</Th>
              <Th numeric>Asked</Th>
              <Th numeric>Released</Th>
              <Th numeric>Spent</Th>
              <Th numeric>Still out</Th>
              <Th>State</Th>
            </tr>
          </thead>
          <tbody>
            {requests.map((r) => {
              const dormant =
                r.status === 'rejected' ||
                r.status === 'cancelled' ||
                r.status === 'liquidated';
              return (
                <LinkRow key={r.id} className={dormant ? 'opacity-60' : ''}>
                  <Td>
                    <RowLink href={`/cash-requests/${r.id}`}>
                      {r.purpose}
                    </RowLink>
                    <div className="text-xs text-neutral-500 dark:text-neutral-400">
                      {formatBusinessDayLong(r.requestedOn)}
                    </div>
                  </Td>
                  <Td>
                    {personById.get(r.requestedFor)?.displayName ?? '—'}
                  </Td>
                  <Td>{storeById.get(r.storeId)?.code ?? '—'}</Td>
                  <NumTd className="font-mono">
                    {peso(r.requestedAmount)}
                    {/* ⚠️ Approved may differ from asked, deliberately — approving less is the
                        common case and approving more is allowed. Hiding the difference would
                        make the approval look decorative. */}
                    {r.approvedAmount && r.approvedAmount !== r.requestedAmount && (
                      <div className="text-xs text-neutral-500 dark:text-neutral-400">
                        approved {peso(r.approvedAmount)}
                      </div>
                    )}
                  </NumTd>
                  <NumTd className="font-mono">
                    {peso(r.float.released)}
                  </NumTd>
                  <NumTd className="font-mono">
                    {peso(r.float.spent)}
                  </NumTd>
                  <NumTd className="font-mono">
                    {peso(r.float.outstanding)}
                  </NumTd>
                  <Td>
                    <Badge tone={statusTone(r.status)} label={STATUS_LABEL[r.status] ?? r.status} />
                  </Td>
                </LinkRow>
              );
            })}
          </tbody>
        </Table>
      ) : (
        <EmptyNote>No cash requests in this range. Widen the dates, or clear them to see every month.</EmptyNote>
      )}
      <ListPager label="Cash requests" page={found.page} pageSize={found.pageSize} total={found.total} hrefFor={(p) => listHref('/cash-requests', { from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />
    </Page>
  );
}

