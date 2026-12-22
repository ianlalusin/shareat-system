import Link from 'next/link';
import { notFound } from 'next/navigation';
import { compare, money, ZERO } from '@shareat/core/money';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { recordInScope } from '@/lib/store-scope';
import {
  closeMonthAction,
  contributionAction,
  drawingAction,
} from '../actions';
import {
  TREATMENT_LABEL,
  getDetail,
  listActivePersons,
  listStores,
  moneyAccounts,
  peso,
  today,
} from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { DetailLayout } from '@/components/shell/DetailLayout';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { monthName } from '@/lib/format';
import { ConfirmDestructive, Field, FlashBanner, FormGrid, FormModal, Input, Select, DialogActions, Table, Th, Td, NumTd } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import {
  OWNERS_CLOSE_MONTH_RULES,
  OWNERS_CONTRIBUTION_RULES,
  OWNERS_DRAWING_RULES,
  nativeAttrs,
} from '@shareat/domain/field-rules';
import { SettleForm } from './SettleForm';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Owner — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
}

export default async function OwnerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/owners/${id}`);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const owner = await getDetail(actor.orgId, id);
  if (!owner || !(await recordInScope(actor, '/owners', owner.storeId))) notFound();
  // T-488: minted per render and submitted back, so a double click is a replay of ONE posting and a second genuine
  // transaction on the same day carries its own id (the entry is keyed on it, never on the figures).
  const requestId = crypto.randomUUID();

  const [accounts, stores, persons, may] = await Promise.all([
    moneyAccounts(actor.orgId, owner.storeId),
    listStores(actor.orgId),
    listActivePersons(actor.orgId),
    actionsAllowed(
      actor,
      [
        'owners/actions.ts:settleAction',
        'owners/actions.ts:settleCash',
        'owners/actions.ts:settleApprove',
        'owners/actions.ts:drawingAction',
        'owners/actions.ts:contributionAction',
        'owners/actions.ts:closeMonthAction',
      ],
      owner.storeId,
    ),
  ]);
  const store = stores.find((s) => s.id === owner.storeId);
  const who = persons.find((p) => p.id === owner.personId);
  // T-371 — decided on the (14,2) brand, not `Number(x) > 0`: the repo hands back a fixed two-place string, re-minted here.
  const owes = compare(money(owner.position.receivable), ZERO) > 0;

  return (
    <Page view="detail" density="table">
      <div>
        <Link data-screen-return href="/owners" className={NAV_LINK}>
          Owners
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">{who?.displayName ?? 'Unknown owner'}</h1>
        <PageDescription>
          {owner.role ?? '—'} · {store?.name ?? '—'} ·{' '}
          {owner.drawingLimit
            ? `${peso(owner.drawingLimit)} ${owner.drawingLimitPeriod} limit`
            : 'no drawing limit'}{' '}
          · {TREATMENT_LABEL[owner.personalExpenseTreatment]}
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <DetailLayout
        summary={
          /* ── The position ───────────────────────────────────────────────────────────── */
          <section className="space-y-4">
            {/* ⚠️ `min-[1440px]:grid-cols-1`: `sm` is a VIEWPORT query, so without it these four
                tiles stay four-across inside a 320px rail. T-240 §3.5. */}
            <div className="grid gap-4 sm:grid-cols-4 min-[1440px]:grid-cols-1">
              <Figure label="Contributed" value={peso(owner.position.contributed)} />
              <Figure label="Drawn" value={peso(owner.position.drawn)} />
              <Figure label="Net equity" value={peso(owner.position.net)} emphasis />
              <Figure label="Still owes us" value={peso(owner.position.receivable)} />
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-500">
              <strong>Net</strong> is contributed minus drawn.{' '}
              <strong>Still owes us</strong> is kept separate: a personal expense the business
              expects back is not part of net.
              {owner.aged && (
                <>
                  {' '}
                  Oldest unsettled charge: {formatBusinessDayLong(owner.aged.oldestOn)},{' '}
                  <strong>{owner.aged.daysOutstanding} days</strong>.
                </>
              )}
            </p>
          </section>
        }
      >
      {/* ── Settle what is owed ──────────────────────────────────────────────────────── */}
      <ActionGate allowed={owes && may['owners/actions.ts:settleAction']}>
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Settle {peso(owner.position.receivable)}</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              There are three ways to settle, and they are not the same. Only <strong>cash back</strong>{' '}
              actually returns the money. Recovering from pay turns it into a salary advance, so it
              still counts against the drawing limit. Writing it off turns it into a drawing.
            </p>
          </div>
          <FormModal trigger="Settle" title="Settle what this owner owes" size="lg">
            <SettleForm
              ownerId={owner.id}
              requestId={requestId}
              defaultAmount={owner.position.receivable}
              today={today()}
              accounts={accounts.map((a) => ({ id: a.id, label: `${a.name} — ${peso(a.balance)}` }))}
              canCash={may['owners/actions.ts:settleCash']}
              canApprove={may['owners/actions.ts:settleApprove']}
            />
          </FormModal>
        </section>
      </ActionGate>

      {/* busiest-first: Drawing out (monthly) before Capital in (rare) (T-683). */}
      {(may['owners/actions.ts:drawingAction'] || may['owners/actions.ts:contributionAction']) && (
      <div className="grid gap-4 sm:grid-cols-2">
        <ActionGate allowed={may['owners/actions.ts:drawingAction']}>
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Drawing out</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Money the owner takes. Equity goes down.
              {owner.drawingLimit && (
                <>
                  {' '}
                  Anything above {peso(owner.drawingLimit)} {owner.drawingLimitPeriod} is refused.
                  Unrepaid personal expenses count towards it.
                </>
              )}
            </p>
          </div>
          <FormModal trigger="Drawing out" title="Record a drawing" size="md">
            <CheckedForm rules={OWNERS_DRAWING_RULES} action={drawingAction} className="space-y-4">
              <input type="hidden" name="ownerId" value={owner.id} />
              <input type="hidden" name="requestId" value={requestId} />
              <Field label="Amount" rule={OWNERS_DRAWING_RULES.amount}>
                <Input {...nativeAttrs(OWNERS_DRAWING_RULES.amount)} className="w-full" />
              </Field>
              <Field label="From" rule={OWNERS_DRAWING_RULES.fromMoneyAccountId}>
                <Select {...nativeAttrs(OWNERS_DRAWING_RULES.fromMoneyAccountId)} defaultValue="" className="w-full">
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
              <Field label="On" rule={OWNERS_DRAWING_RULES.on}>
                <Input type="date" {...nativeAttrs(OWNERS_DRAWING_RULES.on)} defaultValue={today()} className="w-full" />
              </Field>
              <DialogActions>
                <SubmitButton variant="primary">
                  Record drawing
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
        </ActionGate>

        <ActionGate allowed={may['owners/actions.ts:contributionAction']}>
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="font-medium">Capital in</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Money the owner puts into the business. Equity goes up.
            </p>
          </div>
          <FormModal trigger="Capital in" title="Record capital in" size="md">
            <CheckedForm rules={OWNERS_CONTRIBUTION_RULES} action={contributionAction} className="space-y-4">
              <input type="hidden" name="ownerId" value={owner.id} />
              <input type="hidden" name="requestId" value={requestId} />
              <Field label="Amount" rule={OWNERS_CONTRIBUTION_RULES.amount}>
                <Input {...nativeAttrs(OWNERS_CONTRIBUTION_RULES.amount)} className="w-full" />
              </Field>
              <Field label="Into" rule={OWNERS_CONTRIBUTION_RULES.intoMoneyAccountId}>
                <Select {...nativeAttrs(OWNERS_CONTRIBUTION_RULES.intoMoneyAccountId)} defaultValue="" className="w-full">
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
              <Field label="On" rule={OWNERS_CONTRIBUTION_RULES.on}>
                <Input type="date" {...nativeAttrs(OWNERS_CONTRIBUTION_RULES.on)} defaultValue={today()} className="w-full" />
              </Field>
              <DialogActions>
                <SubmitButton variant="primary">
                  Record contribution
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </section>
        </ActionGate>
      </div>
      )}

      {/* ── The monthly close ────────────────────────────────────────────────────────── */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div>
          <h2 className="font-medium">Monthly drawings close</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Agree what this owner drew in a month and close it. <strong>Closing locks the month</strong>:
            no more drawings can be dated into it. If your figure differs from the books, the
            difference is <strong>added to the books</strong> and needs a reason.
          </p>
        </div>

        {owner.closableMonth ? (
          <ActionGate allowed={may['owners/actions.ts:closeMonthAction']}>
          <FormModal trigger="Close month" title="Close the month" size="md">
            <CheckedForm rules={OWNERS_CLOSE_MONTH_RULES} action={closeMonthAction} className="space-y-4">
              <input type="hidden" name="ownerId" value={owner.id} />
              <input type="hidden" name="month" value={owner.closableMonth} />
              <FormGrid>
                <Field label="Month" size="S">
                  <Input
                    disabled
                    value={owner.closableMonth.slice(0, 7)}
                    className={`w-full opacity-70`}
                  />
                </Field>
                <Field
                  size="S"
                  label="Agreed amount"
                  hint={`The books say ${peso(owner.closableAmount)}. Leave it as is to agree.`}
                  rule={OWNERS_CLOSE_MONTH_RULES.acknowledgedAmount}
                >
                  <Input
                    {...nativeAttrs(OWNERS_CLOSE_MONTH_RULES.acknowledgedAmount)}
                    defaultValue={owner.closableAmount}
                    className="w-full"
                  />
                </Field>
                <Field label="On" size="S" rule={OWNERS_CLOSE_MONTH_RULES.on}>
                  <Input type="date" {...nativeAttrs(OWNERS_CLOSE_MONTH_RULES.on)} defaultValue={today()} className="w-full" />
                </Field>
                <Field label="Difference because" size="L" hint="Required only if your figure differs.">
                  <Input name="adjustmentReason" className="w-full" />
                </Field>
              </FormGrid>
              <DialogActions>
                <ConfirmDestructive
                  tier="confirm"
                  quiet
                  label="Close month"
                  consequence={`Closing ${monthName(owner.closableMonth)} locks it: a drawing dated into it is refused afterwards. A difference from the ledger is posted to the books.`}
                />
              </DialogActions>
            </CheckedForm>
          </FormModal>
          </ActionGate>
        ) : (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Last month is already closed for this owner.
          </p>
        )}

        {owner.closes.length > 0 && (
          <Table className="min-w-[560px]">
            <thead>
              <tr>
                <Th>Month</Th>
                <Th numeric>Agreed</Th>
                <Th numeric>Adjustment</Th>
                <Th>Closed</Th>
              </tr>
            </thead>
            <tbody>
              {owner.closes.map((c) => (
                <tr key={c.id}>
                  <Td className="font-mono">{monthName(c.periodMonth)}</Td>
                  <NumTd className="font-mono">
                    {peso(c.acknowledgedAmount)}
                  </NumTd>
                  <NumTd className="font-mono">
                    {c.adjustmentAmount ? (
                      <>
                        {peso(c.adjustmentAmount)}
                        <div className="text-xs font-sans text-neutral-500 dark:text-neutral-400">
                          {c.adjustmentReason}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </NumTd>
                  <Td className="text-xs">{formatBusinessDayLong(c.closedOn)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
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
