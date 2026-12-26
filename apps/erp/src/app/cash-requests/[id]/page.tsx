// busiest-first: state-driven: only the next-step card (Decide, Hand cash, Close) is open, so it is first. (T-683)
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { compare, money, ZERO } from '@shareat/core/money';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { canReadAtStore } from '@/lib/can-read-at-store';
import { actionsAllowed } from '@/lib/action-access';
import { cancelAction, decideAction, releaseAction, settleAction } from '../actions';
import {
  CASH_REQUEST_CAPABILITIES,
  STATUS_LABEL,
  statusOf,
  getDetail,
  listActivePersons,
  listStores,
  moneyAccounts,
  peso,
  today,
  withOrgPrincipal,
} from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, FieldCheck } from '@/components/forms';
import {
  CASH_REQUEST_APPROVE_RULES,
  CASH_REQUEST_REFUSE_RULES,
  CASH_REQUEST_RELEASE_RULES,
  CASH_REQUEST_SETTLE_RULES,
  nativeAttrs,
  type FieldRule,
} from '@shareat/domain/field-rules';
import { DetailLayout } from '@/components/shell/DetailLayout';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FlashBanner, FormModal, Input, Select, DialogActions, Field, FormGrid } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Cash request — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

export default async function CashRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/cash-requests/${id}`);
  if (refusal) return refusal;

  const req = await getDetail(actor.orgId, id);
  // T-577 (DEF-834): a request outside the viewer's stores is the same not-found as a forged id.
  if (!req || !(await withOrgPrincipal(actor.orgId, (tx) => canReadAtStore(tx, actor, req.storeId, CASH_REQUEST_CAPABILITIES)))) notFound();

  const [accounts, stores, persons] = await Promise.all([
    moneyAccounts(actor.orgId, req.storeId),
    listStores(actor.orgId),
    listActivePersons(actor.orgId),
  ]);
  const store = stores.find((s) => s.id === req.storeId);
  const holder = persons.find((p) => p.id === req.requestedFor);

  const outstanding = money(req.float.outstanding);
  const may = await actionsAllowed(
    actor,
    ['cash-requests/actions.ts:decideAction', 'cash-requests/actions.ts:releaseAction', 'cash-requests/actions.ts:settleAction', 'cash-requests/actions.ts:cancelAction'],
    req.storeId,
  );
  const canDecide = req.status === 'requested' && may['cash-requests/actions.ts:decideAction'];
  const canRelease = req.status === 'approved' && may['cash-requests/actions.ts:releaseAction'];
  const status = statusOf(req);
  const canSettle = req.status === 'released' && may['cash-requests/actions.ts:settleAction'] && status === 'released';
  const canCancel = (req.status === 'requested' || req.status === 'approved') && may['cash-requests/actions.ts:cancelAction'];

  return (
    <Page view="detail" density="table">
      <div>
        <Link data-screen-return href="/cash-requests" className={NAV_LINK}>
          Cash requests
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">{req.purpose}</h1>
        <PageDescription>
          {holder?.displayName ?? 'Unknown holder'} · {store?.name ?? '—'} ·{' '}
          {STATUS_LABEL[status] ?? status} · asked {formatBusinessDayLong(req.requestedOn)}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <DetailLayout
        summary={
          /* ── The float ──────────────────────────────────────────────────────────────── */
          <section className="space-y-4">
            {/* ⚠️ `min-[1440px]:grid-cols-1`: `sm` is a VIEWPORT query, so without it these FIVE
                tiles stay five-across inside a 320px rail — 58px each, the worst of the six.
                T-240 §3.5. */}
            <div className="grid gap-4 sm:grid-cols-5 min-[1440px]:grid-cols-1">
              <Figure label="Released" value={peso(req.float.released)} />
              <Figure label="Spent" value={peso(req.float.spent)} />
              <Figure label="Returned" value={peso(req.float.returned)} />
              <Figure label="Short" value={peso(req.float.short)} />
              <Figure label="Still out" value={peso(req.float.outstanding)} emphasis />
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-500">
              <strong>Still out</strong> is the cash the holder still has. The other four show what
              happened to the money.{' '}
              {req.isSettled && req.float.released !== '0.00' && (
                <>
                  It has reached <strong>zero</strong>, so the request is closed.
                </>
              )}
            </p>
          </section>
        }
      >

      {/* ── Decide ───────────────────────────────────────────────────────────────────── */}
      {canDecide && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Decide</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Asked for <strong>{peso(req.requestedAmount)}</strong>. Approving is{' '}
              <strong>not</strong> handing over: the money moves when you hand it over, and this
              decision cannot be changed once it is made.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <CheckedForm rules={CASH_REQUEST_APPROVE_RULES} action={decideAction} className="space-y-4">
              <input type="hidden" name="requestId" value={req.id} />
              <input type="hidden" name="decision" value="approve" />
              <Field
                label="Approve for"
                hint="May differ from what was asked — less is common, more is allowed."
                rule={CASH_REQUEST_APPROVE_RULES.amount}
              >
                <input
                  {...nativeAttrs(CASH_REQUEST_APPROVE_RULES.amount)}
                  defaultValue={req.requestedAmount}
                  className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                />
              </Field>
              <SubmitButton variant="primary">
                Approve
              </SubmitButton>
            </CheckedForm>

            <CheckedForm rules={CASH_REQUEST_REFUSE_RULES} action={decideAction} className="space-y-4">
              <input type="hidden" name="requestId" value={req.id} />
              <input type="hidden" name="decision" value="reject" />
              <Field label="Refuse, because" hint="A refusal without a reason is not recorded." rule={CASH_REQUEST_REFUSE_RULES.reason}>
                <Input {...nativeAttrs(CASH_REQUEST_REFUSE_RULES.reason)} className="w-full" />
              </Field>
              <SubmitButton variant="secondary">
                Refuse
              </SubmitButton>
            </CheckedForm>
          </div>
        </section>
      )}

      {/* ── Release ──────────────────────────────────────────────────────────────────── */}
      {canRelease && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Hand the cash over</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Approved for <strong>{peso(req.approvedAmount ?? '0')}</strong>. This is the step that
              moves the money: it leaves the account below and is charged to{' '}
              {holder?.displayName ?? 'the holder'}.
            </p>
          </div>
          <FormModal trigger="Hand over" triggerIcon={null} triggerLabel="Hand over cash" title="Hand the cash over" size="md">
            <CheckedForm rules={CASH_REQUEST_RELEASE_RULES} action={releaseAction} className="space-y-4">
              <input type="hidden" name="requestId" value={req.id} />
              <FormGrid>
                <Field label="Amount" size="S" rule={CASH_REQUEST_RELEASE_RULES.amount}>
                  <input
                    {...nativeAttrs(CASH_REQUEST_RELEASE_RULES.amount)}
                    defaultValue={req.approvedAmount ?? ''}
                    className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                  />
                </Field>
                <Field label="From" size="M" hint="Balances shown are the current balances." rule={CASH_REQUEST_RELEASE_RULES.fromMoneyAccountId}>
                  <Select {...nativeAttrs(CASH_REQUEST_RELEASE_RULES.fromMoneyAccountId)} defaultValue="" className="w-full">
                    <option value="" disabled>
                      Choose…
                    </option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} — {peso(a.balance)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="On" size="S" rule={CASH_REQUEST_RELEASE_RULES.on}>
                  <Input {...nativeAttrs(CASH_REQUEST_RELEASE_RULES.on)} type="date" defaultValue={today()} className="w-full" />
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Release
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
      )}

      {/* ── Settle ───────────────────────────────────────────────────────────────────── */}
      {canSettle && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Close this request</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              <strong>{peso(req.float.outstanding)}</strong> is still out.{' '}
              {/* ⚠️ Says where the spending goes, because the absence of a field here looks like an
                  omission. Expenses paid from a float already credit 1120; recording them twice is
                  the mistake this sentence exists to prevent. */}
              Money <em>spent</em> is not entered here. Record it as an expense paid from this
              request and the amount still out goes down by itself. This form is for what comes{' '}
              <strong>back</strong>, and what does not.
            </p>
          </div>
          <FormModal trigger="Close" triggerIcon={null} triggerLabel="Close this request" title="Close this request" size="lg">
            <CheckedForm rules={CASH_REQUEST_SETTLE_RULES} action={settleAction} className="space-y-4">
              <input type="hidden" name="requestId" value={req.id} />
              {/* DEF-885: minted per render, so a double click is a replay of ONE settlement and a second identical return is not. */}
              <input type="hidden" name="settleId" value={crypto.randomUUID()} />
              <FormGrid>
                <Field label="Returned" size="S" hint="Cash physically handed back. Leave blank if none." rule={CASH_REQUEST_SETTLE_RULES.returnedAmount}>
                  <input {...nativeAttrs(CASH_REQUEST_SETTLE_RULES.returnedAmount)} className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink" />
                </Field>
                <Field label="Into" size="M" hint="Where the returned cash landed.">
                  <Select name="toMoneyAccountId" defaultValue="" className="w-full">
                    <option value="">—</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} — {peso(a.balance)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  size="S"
                  label="Short"
                  hint="Money not accounted for. It is owed back by the holder, not written off."
                  rule={CASH_REQUEST_SETTLE_RULES.shortAmount}
                >
                  <input {...nativeAttrs(CASH_REQUEST_SETTLE_RULES.shortAmount)} className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink" />
                </Field>
                <Field label="Short because" size="M" hint="Required if anything is short.">
                  <Input name="shortReason" className="w-full" />
                </Field>
                <Field label="On" size="S" rule={CASH_REQUEST_SETTLE_RULES.on}>
                  <Input {...nativeAttrs(CASH_REQUEST_SETTLE_RULES.on)} type="date" defaultValue={today()} className="w-full" />
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Record
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
      )}

      {/* ── Withdraw ─────────────────────────────────────────────────────────────────── */}
      {canCancel && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Withdraw</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              No longer needed. No money has moved, so there is nothing to undo. Any approval is
              cleared.
            </p>
          </div>
          <form action={cancelAction} className="flex flex-wrap items-end gap-4">
            <input type="hidden" name="requestId" value={req.id} />
            <Field label="Because" hint="Optional.">
              <Input name="reason" className="w-full" />
            </Field>
            <SubmitButton variant="danger">
              Withdraw
            </SubmitButton>
          </form>
        </section>
      )}

      {/* ── What happened ────────────────────────────────────────────────────────────── */}
      <section className="space-y-2 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <h2 className="font-medium">Trail</h2>
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          <Row label="Asked for" value={`${peso(req.requestedAmount)} on ${formatBusinessDayLong(req.requestedOn)}`} />
          <Row
            label="Decision"
            value={
              req.decidedOn
                ? req.status === 'rejected'
                  ? `Refused on ${formatBusinessDayLong(req.decidedOn)}: ${req.rejectReason ?? ''}`
                  : `Approved for ${peso(req.approvedAmount ?? '0')} on ${formatBusinessDayLong(req.decidedOn)}`
                : '—'
            }
          />
          <Row
            label="Released"
            value={
              req.releasedOn
                ? `${peso(req.float.released)} on ${formatBusinessDayLong(req.releasedOn)} from ${
                    accounts.find((a) => a.id === req.releasedFromMoneyAccountId)?.name ?? '—'
                  }`
                : '—'
            }
          />
          <Row
            label="Outstanding"
            value={compare(outstanding, ZERO) > 0 ? `${peso(outstanding)} still with the holder` : 'Nothing'}
          />
          {req.notes && <Row label="Notes" value={req.notes} />}
        </dl>
      </section>
      </DetailLayout>
    </Page>
  );
}

function Figure({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="text-xs text-neutral-500 dark:text-neutral-400">{label}</div>
      <div className={`font-mono tabular-nums ${emphasis ? 'text-lg font-medium' : 'text-lg'}`}>
        {value}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="mb-1 sm:mb-0">{value}</dd>
    </>
  );
}
