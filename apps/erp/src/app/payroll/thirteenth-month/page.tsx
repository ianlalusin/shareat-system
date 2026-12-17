import { toBusinessDate } from '@shareat/core/datetime';
import { viewingStoreId } from '@/lib/viewing-store';
import { requirePageAccess, StoreNotAvailable } from '../../../lib/page-access';
import { compare, money, ZERO } from '@shareat/core/money';
import { post13thMonthRunAction, void13thMonthRunAction } from './actions';
import { parseYearParam } from './year';
import { cashAccountsFor, payrollStoresFor, payoutsFor, peso, preview, runsFor } from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { CheckedForm } from '@/components/forms';
import { PAYROLL_VOID_RULES } from '@shareat/domain/field-rules';
import { Badge, Banner, Button, ConfirmDestructive, FlashBanner, Input, Select, Table, Td, Th } from '@/components/ui';

export const metadata = { title: '13th-month pay — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  year?: string;
  ok?: string;
  error?: string;
}

/**
 * `/payroll/thirteenth-month`. T-191.
 *
 * ⭐ The input is a YEAR, not a period — that is the whole reason this is a separate page from
 * `/payroll` rather than a section on it. See `docs/tasks/191-thirteenth-month-pay.md` §2.4.
 */
export default async function ThirteenthMonthPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/payroll/thirteenth-month');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const stores = await payrollStoresFor(actor);
  if (stores.length === 0) return <StoreNotAvailable />;
  // T-435: a requested store the actor does not hold is one sentence — never a fallback to another store.
  if (sp.store && !stores.some((s) => s.id === sp.store)) return <StoreNotAvailable />;
  const storeId = await viewingStoreId(sp.store, stores); // T-711: ?store= or the top bar's store
  const parsedYear = parseYearParam(sp.year, Number(toBusinessDate().slice(0, 4)));
  if ('error' in parsedYear) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">13th-month pay</h1>
        <Banner tone="error">{parsedYear.error}</Banner>
      </Page>
    );
  }
  const { year } = parsedYear;

  if (!storeId) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">13th-month pay</h1>
        <PageDescription>No store is set up yet.</PageDescription>
      </Page>
    );
  }

  const [{ preview: pv, error: previewError }, runs, accounts] = await Promise.all([
    preview(actor.orgId, actor, { storeId, year }),
    runsFor(actor, storeId),
    cashAccountsFor(actor, storeId),
  ]);

  const latest = runs[0];
  const latestPayouts = latest ? await payoutsFor(actor, latest.id) : [];

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">13th-month pay</h1>
        <PageDescription>
          Total basic pay each person earned in <b>{year}</b>, divided by 12, from the payroll already posted.
          Anyone with no posted basic pay for the year is left out.{' '}
          <b>The 2026 figures are not final here</b>, because this system only started in October 2026. Work out
          the real 2026 payout outside the system.
        </PageDescription>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-4">
        <input type="hidden" name="store" value={storeId} />
        <label className="flex min-w-0 flex-1 basis-28 flex-col gap-1">
          <span className={LABEL}>Year</span>
          <input name="year" type="number" step={1} defaultValue={year} className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink" />
        </label>
        <Button type="submit" variant="secondary">
          Preview
        </Button>
      </form>

      <FlashBanner flash={sp} />
      {previewError && <Banner tone="error">{previewError}</Banner>}

      {pv && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium">{year}</h2>
            <span className="text-xs text-neutral-500">
              {pv.payouts.length} {pv.payouts.length === 1 ? 'payout' : 'payouts'} · gross {peso(Number(pv.totalGross))} · net{' '}
              {peso(Number(pv.totalNet))}
            </span>
          </div>

          {pv.payouts.length === 0 ? (
            <p className="rounded border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-500 dark:border-neutral-700">
              Nobody has posted basic pay for {year} at this store yet.
            </p>
          ) : (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[42rem] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-neutral-500">
                    <th className="py-1 pr-4 font-medium">Person</th>
                    <th className="py-1 pr-4 text-right font-medium">Basic pay earned</th>
                    <th className="py-1 pr-4 text-right font-medium">Gross (÷12)</th>
                    <th className="py-1 pr-4 text-right font-medium">Advance</th>
                    <th className="py-1 text-right font-medium">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {pv.payouts.map((p) => (
                    <tr key={p.employmentId} className="border-t border-neutral-200 dark:border-neutral-800">
                      <td className="py-2 pr-4">{p.personName}</td>
                      <td className="py-2 pr-4 text-right font-mono tabular-nums text-neutral-500">
                        {peso(Number(p.basicPayEarned))}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono tabular-nums">{peso(Number(p.grossPay))}</td>
                      <td className="py-2 pr-4 text-right font-mono tabular-nums text-warning-ink">
                        {compare(money(p.advanceRecovered), ZERO) > 0 ? `−${peso(Number(p.advanceRecovered))}` : '—'}
                      </td>
                      <td className="py-2 text-right font-mono font-medium tabular-nums">
                        {peso(Number(p.netPay))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pv.payouts.length > 0 && (
            <form
              action={post13thMonthRunAction}
              className="flex flex-wrap items-end gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800"
            >
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="year" value={year} />
              <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                <span className={LABEL}>Pay from</span>
                <Select name="moneyAccountId" className="w-full">
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </label>
              <Input name="notes" placeholder="Notes (optional)" className="min-w-0 flex-1 basis-48" />
              <SubmitButton variant="primary">Post {pv.payouts.length} {pv.payouts.length === 1 ? 'payout' : 'payouts'}</SubmitButton>
            </form>
          )}
        </section>
      )}

      <section className="space-y-4">
        <h2 className="text-sm font-medium">Runs</h2>
        {runs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-500 dark:border-neutral-700">
            No 13th-month run yet at this store.
          </p>
        ) : (
          <Table label="13th-month runs">
            <thead>
              <tr>
                <Th>Year</Th>
                <Th>Status</Th>
                <Th>Note</Th>
              </tr>
            </thead>
            {runs.map((run) => {
              const showPayouts = run.id === latest?.id && latestPayouts.length > 0;
              return (
                <tbody key={run.id}>
                  <tr>
                    <Td className="font-medium tabular-nums">{run.year}</Td>
                    <Td>
                      <Badge status={run.status} />
                    </Td>
                    <Td className="text-xs text-muted">{run.voidReason ? `Voided: ${run.voidReason}` : '—'}</Td>
                  </tr>
                  {(showPayouts || run.status === 'posted') && (
                    <tr>
                      <Td colSpan={3} className="space-y-2 !border-t-0 !pt-0">
                        {showPayouts && (
                          <ul className="text-xs text-neutral-600 dark:text-neutral-400">
                            {latestPayouts.map((p) => (
                              <li key={p.id}>
                                {p.personName} — net <span className="font-mono">{peso(Number(p.netPay))}</span>
                                {compare(money(p.advanceRecovered), ZERO) > 0 && ` (advance −${peso(Number(p.advanceRecovered))})`}
                              </li>
                            ))}
                          </ul>
                        )}
                        {run.status === 'posted' && (
                          <CheckedForm rules={PAYROLL_VOID_RULES} action={void13thMonthRunAction} className="flex flex-wrap items-end gap-2">
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="year" value={run.year} />
                            <input type="hidden" name="runId" value={run.id} />
                            <ConfirmDestructive
                              tier="admin-pin"
                              label="Void 13th-month run"
                              shortLabel="Void"
                              showLabel
                              consequence="Voids this 13th-month run and reverses its entries. An administrator must approve with their own PIN." reason={{ rule: PAYROLL_VOID_RULES.reason }}
                            />
                            <span className="text-xs text-neutral-500">
                              Reverses the entries, so the year is payable again.
                            </span>
                          </CheckedForm>
                        )}
                      </Td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </Table>
        )}
      </section>
    </Page>
  );
}

const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';
