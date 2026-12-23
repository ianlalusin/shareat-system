import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import Link from 'next/link';
import { add, compare, money, ZERO } from '@shareat/core/money';
import { storeListScope } from '@/lib/store-scope';
import type { PickerOption } from '../../components/two-way-picker';
import { voidMoneyTransferAction } from './actions';
import { RecordTransferForm } from './RecordTransferForm';
import { hasTransferPrefillQuery, resolveTransferPrefill } from './prefill';
import { SettleBetweenStoresForm, type SettlePairOption } from './SettleBetweenStoresForm';
import { listAccountBalances, listSettlementPairs, listStores, listTransfersPage, listTransferableAccounts, peso } from './lib';
import { withOrgPrincipal } from '../expenses/lib';
import { canAct } from '@/lib/action-access';
import { Page } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Badge, Banner, ConfirmDestructive, FlashBanner, FormModal, NumTd, Table, Td, Th } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { TRANSFER_VOID_RULES } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox } from '@/components/SearchBox';
import { clearSearchHref } from '@/lib/search';
import { listHref, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';

export const metadata = { title: 'Money transfers — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
  warning?: string;
  q?: string;
  /** T-737: the page of the transfers list (50 a page). */
  page?: string;
  /** T-777 S9: optional top-up prefill checked server-side against `usable` and store scope. */
  from?: string;
  to?: string;
  amount?: string;
  date?: string;
}

export default async function MoneyTransfersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads." T-764: the top bar's choice (one store, or "All stores") decides which stores'
  // balances and transfers show; the gate and the viewer's stores are inside `storeListScope`.
  const scope = await storeListScope('/money-transfers', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeIds, all: allStores } = scope;
  // T-645 / T-737: search the transfers list by the two accounts and the reference, in the database, a page at a time.
  const { q, page } = readListParams(sp);
  const [stores, accounts, transfers] = await Promise.all([
    listStores(actor.orgId),
    listAccountBalances(actor.orgId, storeIds),
    listTransfersPage(actor.orgId, storeIds, { q, page }),
  ]);
  // Balances are read once; the usable set is those at stores where the viewer may move money.
  // A store-limited viewer's balances are already narrowed; the movable set is read on its own (a transfer_funds store may not be a reports store).
  const usable = await listTransferableAccounts(actor, storeIds ? undefined : accounts);
  // T-369 S9: the pairs of stores where one owes the other, only where this person holds `transfer_funds` at both.
  const settlementPairs = await listSettlementPairs(actor, usable);
  const storeById = new Map(stores.map((s) => [s.id, s]));
  // Reverse is shown per row, at that row's store (the domain checks transfer_funds there before the PIN).
  const mayVoidAt = new Set<string>();
  await withOrgPrincipal(actor.orgId, async (tx) => {
    for (const sid of new Set(transfers.rows.map((r) => r.storeId))) {
      if (await canAct(tx, actor, 'money-transfers/actions.ts:voidMoneyTransferAction', sid)) mayVoidAt.add(sid);
    }
  });
  const today = toBusinessDate();

  // ⭐ Grouped by store because names REPEAT across stores — "Office safe" exists at every
  // branch — and a flat list showed two identical labels holding different money, which made the
  // picker genuinely unusable.
  //
  // ⚠️ The grouping is for disambiguation, NOT a same-store restriction: office-to-office across
  // stores is allowed (bible row 152). The rule that matters there is about the CUSTODIAN, not
  // the store, so the domain enforces it and says why rather than the picker hiding options.
  const overdrawn = accounts.filter((a) => compare(money(a.balance), ZERO) < 0);

  const byStore = stores
    .map((s) => ({ store: s, accounts: usable.filter((a) => a.storeId === s.id) }))
    .filter((g) => g.accounts.length > 0);

  // T-568: the balance register is a store × account matrix, not 48 loose cards.
  const accountNames = [...new Set(accounts.map((a) => a.name))].sort((a, b) => {
    const order = ['Cashier cash', 'Cashier online', 'Office cash', 'Office online', 'Staff float'];
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const balanceStores = stores
    .map((s) => ({ store: s, rows: accounts.filter((a) => a.storeId === s.id) }))
    .filter((g) => g.rows.length > 0);
  const balanceFor = (rows: typeof accounts, name: string) =>
    rows.filter((a) => a.name === name).reduce((total, a) => add(total, money(a.balance)), ZERO);

  // ⭐ Built server-side, WITH `peso` already applied — a plain function cannot cross the
  // server/client boundary as a prop, so `RecordTransferForm` (a client component, for
  // `TwoWayPicker`'s From/To state) receives finished labels, never the formatter itself.
  const accountOptions: PickerOption[] = byStore.flatMap((g) =>
    g.accounts.map((a) => ({
      id: a.id,
      label: `${a.name} — ${peso(a.balance)}`,
      groupLabel: `${g.store.name} (${g.store.code})`,
    })),
  );

  // ⭐ Finished labels, server-side (a plain function cannot cross to the client form). "Lipa owes Malvar ₱650.00".
  const storeName = (id: string) => storeById.get(id)?.name ?? '—';
  const settleOptions: SettlePairOption[] = settlementPairs.map((p) => {
    const accountOption = (a: (typeof usable)[number]) => ({ id: a.id, label: `${a.name} — ${peso(a.balance)}` });
    return {
      label: `${storeName(p.debtorStoreId)} owes ${storeName(p.creditorStoreId)} ${peso(p.owed)}`,
      owed: p.owed,
      from: p.fromAccounts.map(accountOption),
      to: p.toAccounts.map(accountOption),
    };
  });
  // Generated per render: the form submits it back, so a double click is a replay of ONE settlement.
  const settlementId = crypto.randomUUID();
  // DEF-778: the same for the ordinary transfer form - a fresh id per render, so only a re-send of THIS render is a replay.
  const requestId = crypto.randomUUID();
  const wantsTransferForm = hasTransferPrefillQuery(sp);
  const transferPrefill = wantsTransferForm ? resolveTransferPrefill(sp, { usable, storeIds, today }) : null;

  const transferActions = usable.length > 0 ? (
    <>
      <FormModal
        trigger="+ Record transfer"
        title="Record a transfer"
        size="md"
        defaultOpen={wantsTransferForm}
        description={
          <>
            A retired account cannot be either end, and{' '}
            <strong>between stores money moves office to office only</strong> — a store remits to
            its own office first, and only office money can fund another store. An office safe
            cannot send more than it holds; a cashier drawer can, and says so, because the till
            holds the day&apos;s takings before they are verified.
          </>
        }
      >
        <RecordTransferForm options={accountOptions} requestId={requestId} today={today} initial={transferPrefill} />
      </FormModal>
      {settleOptions.length > 0 && (
        <FormModal
          trigger="Settle"
          triggerIcon={null}
          triggerLabel="Settle between stores"
          triggerVariant="secondary"
          title="Settle between stores"
          size="md"
          description={
            <>
              When one store has paid for another, the two stores carry a balance. Paying it back here moves the cash
              <strong> and</strong> clears the balance in one entry — an ordinary transfer back would grow both balances
              instead. Money moves office to office, and no more than what is owed.
            </>
          }
        >
          <div className="space-y-4">
            <SettleBetweenStoresForm
              pairs={settleOptions}
              mustChoose={allStores}
              settlementId={settlementId}
              today={today}
            />
          </div>
        </FormModal>
      )}
    </>
  ) : undefined;

  const DESCRIPTION = (
    <>
      Moving money between the places it already sits — drawer to safe, safe to drawer, cash
      to wallet, wallet to bank. Money never appears or disappears here; it only changes
      hands.{' '}
      <Link href="/money-accounts" className="underline underline-offset-2">
        Manage the accounts themselves
      </Link>
      .
    </>
  );

  return (
    <Page
      density="table"
      title="Money transfers"
      description={DESCRIPTION}
      actions={transferActions}
    >

      <FlashBanner flash={sp} />

      {/* ⭐ OVERDRAWN ACCOUNTS — derived on every load, never a stored flag, so it cannot linger
          after the money arrives or go missing when it does not. Bible row 154. */}
      {overdrawn.length > 0 && (
        <Banner tone="warning">
          <strong className="font-medium">
            {overdrawn.length === 1 ? 'One account is' : `${overdrawn.length} accounts are`} below
            zero in the books.
          </strong>{' '}
          {overdrawn.map((a) => `${a.name} (${peso(a.balance)})`).join(', ')}.
          <div className="mt-1 text-xs">
            For a <strong>cashier</strong> drawer this is expected while the day&apos;s sales are
            unverified — the cash is in the till before the sales are verified. Verify the sales day
            and it should clear. If it does not, or if the account is an office safe or a staff
            float, the money is genuinely missing and needs counting.
          </div>
        </Banner>
      )}

      {usable.length === 0 && (
        <Banner tone="warning">You can&apos;t move money at any store.</Banner>
      )}

      {usable.length > 0 && usable.length < 2 && (
        <Banner tone="warning">
          <strong className="font-medium">A transfer needs two accounts.</strong> Add them on{' '}
          <Link href="/money-accounts" className={NAV_LINK}>
            money accounts
          </Link>{' '}
          first — a transfer has to name where the money left and where it landed.
        </Banner>
      )}

      {/* ── What is where ────────────────────────────────────────────────────────────── */}
      {accounts.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">What is where, right now</h2>
            <span className="text-xs text-muted">
              {balanceStores.length} stores · {accountNames.length} account types
            </span>
          </div>

          <div className="hidden md:block">
            <Table>
              <thead>
                <tr>
                  <Th>Store</Th>
                  {accountNames.map((name) => (
                    <Th key={name} numeric>
                      {name}
                    </Th>
                  ))}
                  <Th numeric>Total</Th>
                </tr>
              </thead>
              <tbody>
                {balanceStores.map(({ store, rows }) => {
                  const total = rows.reduce((sum, a) => add(sum, money(a.balance)), ZERO);
                  return (
                    <tr key={store.id}>
                      <Td>
                        <span className="font-mono text-xs">{store.code}</span>
                        <span className="block text-xs text-muted">{store.name}</span>
                      </Td>
                      {accountNames.map((name) => {
                        const has = rows.some((a) => a.name === name);
                        const balance = balanceFor(rows, name);
                        return (
                          <NumTd
                            key={name}
                            className={compare(balance, ZERO) < 0 ? 'text-warning-ink' : undefined}
                          >
                            {has ? peso(balance) : '—'}
                          </NumTd>
                        );
                      })}
                      <NumTd className="font-semibold">{peso(total)}</NumTd>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <Td className="font-semibold">All stores</Td>
                  {accountNames.map((name) => (
                    <NumTd key={name} className="font-semibold">
                      {peso(balanceFor(accounts, name))}
                    </NumTd>
                  ))}
                  <NumTd className="font-semibold">
                    {peso(accounts.reduce((sum, a) => add(sum, money(a.balance)), ZERO))}
                  </NumTd>
                </tr>
              </tfoot>
            </Table>
          </div>

          <ul className="space-y-2 md:hidden">
            {balanceStores.map(({ store, rows }) => {
              const total = rows.reduce((sum, a) => add(sum, money(a.balance)), ZERO);
              return (
                <li key={store.id} className="rounded-[20px] border border-surface-border bg-surface p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold">{store.name}</span>
                    <span className="font-mono text-xs text-muted">{store.code}</span>
                  </div>
                  <dl className="mt-4 space-y-2 text-sm">
                    {accountNames.map((name) => {
                      if (!rows.some((a) => a.name === name)) return null;
                      const balance = balanceFor(rows, name);
                      return (
                        <div key={name} className="flex items-baseline justify-between gap-2">
                          <dt className="text-muted">{name}</dt>
                          <dd
                            className={`font-mono tabular-nums ${
                              compare(balance, ZERO) < 0 ? 'text-warning-ink' : ''
                            }`}
                          >
                            {peso(balance)}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                  <div className="mt-4 flex items-baseline justify-between border-t border-surface-border pt-2 text-sm font-semibold">
                    <span>Store total</span>
                    <span className="font-mono tabular-nums">{peso(total)}</span>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Every figure above is summed from the journal on this request; there is no balance column. */}
        </section>
      )}

      {/* ── History ──────────────────────────────────────────────────────────────────── */}
      {(transfers.total > 0 || q) && (
        <section className="space-y-2">
          <h2 className="font-medium">Transfers</h2>
          <FilterRow submitLabel="Search">
            <SearchBox q={q} placeholder="Account or reference…" />
          </FilterRow>
          {transfers.total === 0 ? (
            <NoMatches q={q} clearHref={clearSearchHref('/money-transfers', {})} />
          ) : (
          <div className="relative overflow-x-auto border border-neutral-200 dark:border-neutral-800">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">From</th>
                  <th className="px-4 py-2 font-medium">To</th>
                  <th className="px-4 py-2 text-right font-medium">Left</th>
                  <th className="px-4 py-2 text-right font-medium">Arrived</th>
                  <th className="px-4 py-2 text-right font-medium">Fee</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {transfers.rows.map((t) => (
                  <tr
                    key={t.id}
                    className={`border-b border-neutral-100 last:border-0 dark:border-neutral-900 ${
                      t.status === 'voided' ? 'opacity-50' : ''
                    }`}
                  >
                    <td className="px-4 py-2 whitespace-nowrap">{formatBusinessDayLong(t.transferDate)}</td>
                    <td className="px-4 py-2">{t.fromName}</td>
                    <td className="px-4 py-2">
                      {t.toName}
                      {t.settles && (
                        <Badge tone="info" label="Settlement" className="ml-2" />
                      )}
                      {t.status === 'voided' && (
                        <Badge tone="closed" label="Reversed" className="ml-2" />
                      )}
                      {t.reference && (
                        <div className="text-xs text-neutral-500 dark:text-neutral-400">
                          {t.reference}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {peso(t.amountOut)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {peso(t.amountIn)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {compare(money(t.fee), ZERO) > 0 ? (
                        <span className="text-warning-ink">{peso(t.fee)}</span>
                      ) : (
                        <span className="text-neutral-500 dark:text-neutral-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {t.status === 'posted' && t.inRemittance && (
                        // DEF-875: a handover's transfer is undone by reversing the handover, never on its own.
                        <span className="text-xs text-neutral-500 dark:text-neutral-400">Part of a remittance. Reverse the remittance instead.</span>
                      )}
                      {t.status === 'posted' && !t.inRemittance && mayVoidAt.has(t.storeId) && (
                        <CheckedForm rules={TRANSFER_VOID_RULES} action={voidMoneyTransferAction} className="flex justify-end gap-1">
                          <input type="hidden" name="moneyTransferId" value={t.id} />
                          {/* T-740: a reversal without a reason is a gap, so the reason is asked inside the confirm modal. */}
                          <ConfirmDestructive
                            tier="admin-pin"
                            label="Reverse money transfer"
                            shortLabel="Reverse"
                            showLabel
                            consequence="Reverses this money transfer. An administrator must approve with their own PIN."
                            reason={{ rule: TRANSFER_VOID_RULES.reason }}
                          />
                        </CheckedForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          <ListPager label="Transfers" page={transfers.page} pageSize={transfers.pageSize} total={transfers.total} hrefFor={(p) => listHref('/money-transfers', { q }, p)} />
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Reversing cancels a transfer but never deletes it. Both entries stay in the books.
          </p>
        </section>
      )}
    </Page>
  );
}

