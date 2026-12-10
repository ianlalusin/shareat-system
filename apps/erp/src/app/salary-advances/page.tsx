import { randomUUID } from 'node:crypto';
import { listAdvanceablePeople, listSalaryAdvanceHistory, listStoreSalaryAdvances, readSalaryAdvancePolicy, type AdvanceHistoryRow } from '@shareat/domain';
import { ZERO, compare, formatMoney } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { withFlash } from '@/lib/flash';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { FilterRow } from '@/components/FilterRow';
import { Badge, Banner, Button, Checkbox, ConfirmDestructive, DataTable, Field, FlashBanner, FormGrid, FormModal, Input, Select, type DataColumn } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { NAV_LINK } from '@/components/action-link';
import { SALARY_ADVANCE_POLICY_RULES, SALARY_ADVANCE_RECORD_RULES, SALARY_ADVANCE_REPAY_RULES, SALARY_ADVANCE_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { advanceStoresFor, payFromAccounts, peso, withOrgPrincipal } from './lib';
import { recordAdvanceAction, repayAdvanceAction, savePolicyAction, voidAdvanceAction } from './actions';

export const metadata = { title: 'Salary advances - Shareat System' };
export const dynamic = 'force-dynamic';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const RAW_BOX = 'w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink';
const CARD = 'space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800';

/**
 * `/salary-advances`. T-678 (Ian, 5 Dec 2026: no approval step; the cashier or manager pays the cash and records it in one go; payroll takes it back).
 * One page, one store at a time (`?store=`): the record form for anyone holding `record_salary_advance`; for manager rights the store's list, cash repayments, voids and a person's history
 * (`?person=`); for `manage_store_settings` the store's limits. Staff never see a colleague's advances. The domain judges every write again.
 */
export default async function SalaryAdvancesPage({ searchParams }: { searchParams: Promise<{ store?: string; person?: string; ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/salary-advances');
  if (refusal) return refusal;

  const stores = await advanceStoresFor(actor);
  if (stores.length === 0) return <StoreNotAvailable />;
  const store = sp.store ? stores.find((s) => s.id === sp.store) : stores[0];
  if (!store) return <StoreNotAvailable />;

  const data = await withOrgPrincipal(actor.orgId, async (tx) => ({
    people: store.canRecord ? await listAdvanceablePeople(tx, actor, store.id) : [],
    policy: store.canRecord || store.canPolicy ? await readSalaryAdvancePolicy(tx, actor, store.id) : null,
    list: store.isManager ? await listStoreSalaryAdvances(tx, actor, store.id, 50) : [],
    history: sp.person && (store.isManager || sp.person === actor.personId) ? await listSalaryAdvanceHistory(tx, actor, { personId: sp.person, storeId: store.id }) : null,
  }));
  const accounts = store.canRecord ? await payFromAccounts(actor, store.id, store.isManager) : [];
  const till = accounts.find((a) => a.isTill);
  const requestId = randomUUID();
  const defaultAccountId = till?.id ?? accounts[0]?.id ?? '';
  const maxPerAdvanceText = data.policy?.maxPerAdvance ? String(data.policy.maxPerAdvance) : '';
  const maxOwedText = data.policy?.maxOwed ? String(data.policy.maxOwed) : '';
  const dayOn: boolean[] = DAYS.map((_, i) => data.policy?.allowedWeekdays?.includes(i) ?? false);
  const policy = data.policy;
  const limitWords: string[] = [];
  if (policy?.maxPerAdvance) limitWords.push(`at most ${formatMoney(policy.maxPerAdvance)} for one advance`);
  if (policy?.maxOwed) limitWords.push(`a person may owe at most ${formatMoney(policy.maxOwed)} in all`);
  if (policy?.allowedWeekdays) limitWords.push(`only on ${policy.allowedWeekdays.map((d) => DAYS[d]).join(', ')}`);

  const listColumns: DataColumn<(typeof data.list)[number]>[] = [
    { key: 'when', header: 'Paid out', cell: (r) => toBusinessDate(new Date(r.recordedAt)), sortValue: (r) => new Date(r.recordedAt).getTime() },
    { key: 'person', header: 'Person', cell: (r) => <a className={NAV_LINK} href={`/salary-advances?store=${store.id}&person=${r.personId}`}>{r.personName}</a>, searchText: (r) => r.personName },
    { key: 'amount', header: 'Amount', numeric: true, cell: (r) => peso(Number(r.amount)), sortValue: (r) => Number(r.amount) },
    { key: 'reason', header: 'Reason', cell: (r) => r.reason },
    { key: 'by', header: 'Paid by', cell: (r) => r.recordedByName },
    { key: 'status', header: 'Status', phoneRight: true, filter: 'values', cell: (r) => (r.status === 'voided' ? <Badge tone="closed" label="Voided" /> : <Badge tone="info" label="Paid out" />), filterValue: (r) => (r.status === 'voided' ? 'Voided' : 'Paid out') },
  ];
  const historyColumns: DataColumn<AdvanceHistoryRow>[] = [
    { key: 'date', header: 'Date', cell: (r) => r.date, sortValue: (r) => r.date },
    { key: 'what', header: 'What happened', cell: (r) => r.label },
    { key: 'amount', header: 'Amount', numeric: true, cell: (r) => peso(Number(r.amount)), sortValue: (r) => Number(r.amount) },
    { key: 'status', header: 'Status', phoneRight: true, cell: (r) => (r.status ? <Badge tone={r.status === 'Repaid' ? 'success' : r.status === 'Voided' ? 'closed' : 'info'} label={r.status} /> : ''), searchText: (r) => r.status ?? '' },
    { key: 'left', header: 'Still owed', numeric: true, cell: (r) => (r.left ? peso(Number(r.left)) : ''), sortable: false },
    { key: 'reason', header: 'Reason', cell: (r) => <>{r.reason ?? ''}{r.overrideReason ? <span className="block text-xs text-warning-ink">Went past a limit: {r.overrideReason}</span> : null}</> },
    {
      key: 'void', header: '', phoneBare: true, sortable: false, searchable: false,
      cell: (r) =>
        store.isManager && r.advanceId && r.status === 'Paid out' ? (
          <CheckedForm rules={SALARY_ADVANCE_VOID_RULES} action={voidAdvanceAction} className="space-y-2">
            <input type="hidden" name="storeId" value={store.id} />
            <input type="hidden" name="personId" value={sp.person ?? ''} />
            <input type="hidden" name="advanceId" value={r.advanceId} />
            <Field label="Why void it?" rule={SALARY_ADVANCE_VOID_RULES.reason}>
              <Input {...nativeAttrs(SALARY_ADVANCE_VOID_RULES.reason)} className="w-full" />
            </Field>
            <ConfirmDestructive tier="confirm" label="Void advance" consequence="This puts the cash back on the books and stops it being taken from pay. It only works while nothing has been paid back yet." />
          </CheckedForm>
        ) : null,
    },
  ];

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Salary advances</h1>
        <PageDescription>
          Cash handed to a colleague against their pay at {store.name}. Record it as you hand it over: there is no approval step. It is taken back from their pay, and the manager decides how much on payday.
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

      {store.canRecord && (
        <CheckedForm rules={SALARY_ADVANCE_RECORD_RULES} action={recordAdvanceAction} className={CARD} data-record-advance>
          <h2 className="text-sm font-medium">Record an advance</h2>
          <input type="hidden" name="storeId" value={store.id} />
          <input type="hidden" name="requestId" value={requestId} />
          <FormGrid layout="fields">
            <Field label="Who gets the cash" width="name" rule={SALARY_ADVANCE_RECORD_RULES.personId}>
              <Select {...nativeAttrs(SALARY_ADVANCE_RECORD_RULES.personId)} defaultValue="" className="w-full">
                <option value="" disabled>
                  Choose…
                </option>
                {data.people.map((p) => (
                  <option key={p.personId} value={p.personId}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Amount" width="short" rule={SALARY_ADVANCE_RECORD_RULES.amount}>
              {/* raw <input>: t343-s5-5v-number-boxes.test.ts scans the source for this tag */}
              <input {...nativeAttrs(SALARY_ADVANCE_RECORD_RULES.amount)} placeholder="0.00" className={RAW_BOX} />
            </Field>
            <Field label="What it is for" width="name" rule={SALARY_ADVANCE_RECORD_RULES.reason} hint="At least 8 letters. Written in the agreement the person is agreeing to: this is taken from their pay.">
              <Input {...nativeAttrs(SALARY_ADVANCE_RECORD_RULES.reason)} placeholder="Medicine for a child, rent..." className="w-full" />
            </Field>
            <Field label="Pay from" width="name" rule={SALARY_ADVANCE_RECORD_RULES.moneyAccountId}>
              <Select {...nativeAttrs(SALARY_ADVANCE_RECORD_RULES.moneyAccountId)} defaultValue={defaultAccountId} className="w-full">
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            {store.isManager && (
              <Field label="Why go past a limit (only if needed)" width="name" hint="Only a manager can go past the store's limits. Write why. It is saved and shown to the owner.">
                <Input name="overrideReason" placeholder="Leave empty unless the store has a limit you need to pass" className="w-full" />
              </Field>
            )}
          </FormGrid>
          <p className="text-xs text-muted">
            {limitWords.length > 0 ? `Store limits: ${limitWords.join('; ')}.` : 'No limit set for this store.'} You cannot record an advance for yourself.
          </p>
          <Button type="submit" variant="primary">
            Record advance
          </Button>
        </CheckedForm>
      )}

      {store.isManager && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Advances at this store</h2>
          <DataTable label="Salary advances at this store" columns={listColumns} rows={data.list} rowKey={(r) => r.id} emptyWords="No advances recorded here yet." noun="advances" />
        </section>
      )}

      {data.history && sp.person && (
        <section className={CARD} data-advance-history>
          <h2 className="text-sm font-medium">{sp.person === actor.personId ? 'Your advances' : 'This person’s advances'}</h2>
          <p className="text-sm">
            Still owed on advances: <strong>{peso(Number(data.history.owed))}</strong>
          </p>
          <DataTable label="Advance history" columns={historyColumns} rows={data.history.rows} rowKey={(r) => `${r.kind}-${r.date}-${r.amount}-${r.advanceId ?? ''}-${r.label}`} emptyWords="No advances for this person." noun="entries" pagePrefix="hist" />
          {store.isManager && compare(data.history.owed, ZERO) > 0 && (
            <CheckedForm rules={SALARY_ADVANCE_REPAY_RULES} action={repayAdvanceAction} className="space-y-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <input type="hidden" name="storeId" value={store.id} />
              <input type="hidden" name="personId" value={sp.person} />
              <input type="hidden" name="requestId" value={randomUUID()} />
              <h3 className="text-sm font-medium">They pay some back in cash</h3>
              <FormGrid layout="fields">
                <Field label="Amount paid back" width="short" rule={SALARY_ADVANCE_REPAY_RULES.amount}>
                  <input {...nativeAttrs(SALARY_ADVANCE_REPAY_RULES.amount)} placeholder="0.00" className={RAW_BOX} />
                </Field>
                <Field label="Put the cash in" width="name" rule={SALARY_ADVANCE_REPAY_RULES.moneyAccountId}>
                  <Select {...nativeAttrs(SALARY_ADVANCE_REPAY_RULES.moneyAccountId)} defaultValue={defaultAccountId} className="w-full">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
              <Button type="submit" variant="secondary" icon={null}>
                Record repayment
              </Button>
            </CheckedForm>
          )}
        </section>
      )}

      {store.canPolicy && policy && (
        <section className={CARD} data-advance-policy>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Limits for this store</h2>
            {/* One Edit for the whole card: the three limits are saved together or not at all. */}
            <FormModal trigger="Edit limits" title="Limits for this store" size="md">
              <CheckedForm rules={SALARY_ADVANCE_POLICY_RULES} action={savePolicyAction} className="space-y-4">
                <input type="hidden" name="storeId" value={store.id} />
                <FormGrid layout="fields">
                  <Field label="Most for one advance" width="short" rule={SALARY_ADVANCE_POLICY_RULES.maxPerAdvance} hint="Leave empty for no limit.">
                    <input {...nativeAttrs(SALARY_ADVANCE_POLICY_RULES.maxPerAdvance)} defaultValue={maxPerAdvanceText} placeholder="No limit" className={RAW_BOX} />
                  </Field>
                  <Field label="Most a person may owe in all" width="short" rule={SALARY_ADVANCE_POLICY_RULES.maxOwed} hint="Counts everything they owe the store, not only advances. Leave empty for no limit.">
                    <input {...nativeAttrs(SALARY_ADVANCE_POLICY_RULES.maxOwed)} defaultValue={maxOwedText} placeholder="No limit" className={RAW_BOX} />
                  </Field>
                </FormGrid>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Days advances may be given</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {DAYS.map((d, i) => (
                      <Checkbox key={d} label={d} name="weekday" value={i} defaultChecked={dayOn[i]} />
                    ))}
                  </div>
                  <p className="text-xs text-muted">Tick none for any day.</p>
                </fieldset>
                <Button type="submit" variant="secondary" icon={null}>
                  Save limits
                </Button>
              </CheckedForm>
            </FormModal>
          </div>
          <dl className="grid gap-2 sm:grid-cols-3">
            {[
              ['Most for one advance', policy.maxPerAdvance ? formatMoney(policy.maxPerAdvance) : null],
              ['Most a person may owe', policy.maxOwed ? formatMoney(policy.maxOwed) : null],
            ].map(([label, value]) => (
              <div key={label} className="rounded-[10px] bg-canvas px-3 py-2">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className={value ? 'font-semibold tabular-nums' : 'text-sm text-muted'}>{value ?? 'No limit'}</dd>
              </div>
            ))}
            <div className="rounded-[10px] bg-canvas px-3 py-2">
              <dt className="text-xs text-muted">Days allowed</dt>
              <dd className="mt-1 flex flex-wrap gap-1" aria-label={dayOn.some(Boolean) ? DAYS.filter((_, i) => dayOn[i]).join(', ') : 'Any day'}>
                {dayOn.some(Boolean) ? (
                  DAYS.map((d, i) => (
                    <span key={d} aria-hidden="true" className={`rounded-md px-1.5 py-0.5 text-xs font-medium ${dayOn[i] ? 'bg-ink text-canvas' : 'border border-surface-border text-muted'}`}>
                      {d.slice(0, 3)}
                    </span>
                  ))
                ) : (
                  <span className="text-sm text-muted">Any day</span>
                )}
              </dd>
            </div>
          </dl>
          {!policy.set && <Banner tone="info">No limit set. Anyone who can record advances can give any amount on any day.</Banner>}
        </section>
      )}
    </Page>
  );
}
