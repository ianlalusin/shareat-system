import { accountLabel } from '@/lib/account-label';
import Link from 'next/link';
import { peso } from '@/lib/format';
import { CUSTODIANS, MONEY_INSTRUMENTS } from '@shareat/db';
import { storeListScope } from '@/lib/store-scope';
import {
  createMoneyAccountAction,
  renameMoneyAccountAction,
  retireMoneyAccountAction,
} from './actions';
import {
  CUSTODIAN_LABEL,
  INSTRUMENT_LABEL,
  isV1Linked,
  listAll,
  listStores,
  loadV1Accounts,
} from './lib';
import { CopyV1 } from './CopyV1';
import { Page } from '@/components/shell/Page';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { MONEY_ACCOUNT_RENAME } from './typed-forms';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { MONEY_ACCOUNT_CREATE_RULES, MONEY_ACCOUNT_RENAME_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Banner, ConfirmDestructive, EmptyState, Field, FlashBanner, FormGrid, FormModal, Input, NumTd, Select, Table, Td, Th, DialogActions } from '@/components/ui';
import { FilterRow } from '@/components/FilterRow';
import { SubmitButton } from '@/components/feedback/SubmitButton';

export const metadata = { title: 'Money accounts — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  store?: string;
  kind?: string;
  q?: string;
  copy?: string;
}

export default async function MoneyAccountsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads." T-764: the top bar's choice (one store, or "All stores") decides which
  // stores' accounts show; the gate and the viewer's stores are inside `storeListScope`, and there is no second store filter on this page.
  const scope = await storeListScope('/money-accounts', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeIds, storeId } = scope;
  const [stores, accounts, may] = await Promise.all([
    listStores(actor.orgId),
    listAll(actor.orgId, storeIds),
    actionsAllowed(actor, [
      'money-accounts/actions.ts:createMoneyAccountAction',
      'money-accounts/actions.ts:renameMoneyAccountAction',
      'money-accounts/actions.ts:retireMoneyAccountAction',
      'money-accounts/actions.ts:copyV1AccountsAction',
    ]),
  ]);
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const copyStoreId = may['money-accounts/actions.ts:copyV1AccountsAction'] && storeId && (await isV1Linked(actor.orgId, storeId)) ? storeId : undefined;
  const proposal = copyStoreId && sp.copy === 'v1' ? await loadV1Accounts(actor, copyStoreId) : undefined;

  const active = accounts.filter((a) => a.isActive);
  const retired = accounts.filter((a) => !a.isActive);

  const kindFilter =
    sp.kind && (MONEY_INSTRUMENTS as readonly string[]).includes(sp.kind) ? sp.kind : '';
  const query = (sp.q ?? '').trim().toLowerCase();
  const filtered = accounts.filter((a) => {
    const store = storeById.get(a.storeId);
    if (kindFilter && a.instrument !== kindFilter) return false;
    if (!query) return true;
    return [a.name, a.notes, store?.name, store?.code, accountLabel(a.glAccountCode)]
      .filter((value): value is string => Boolean(value))
      .some((value) => value.toLowerCase().includes(query));
  });
  const grouped = new Map<string, typeof filtered>();
  for (const account of filtered) {
    const rows = grouped.get(account.name) ?? [];
    rows.push(account);
    grouped.set(account.name, rows);
  }
  const groups = [...grouped.entries()].sort(([nameA, rowsA], [nameB, rowsB]) => {
    const foundation = Number(rowsB.some((a) => a.isFoundation)) - Number(rowsA.some((a) => a.isFoundation));
    return foundation || nameA.localeCompare(nameB);
  });

  const addAccountAction = (
      <FormModal
        trigger="+ Money account"
        triggerLabel="Money account (add one)"
        title="Add a money account"
        description={
          <>
            <strong>Admin only.</strong> A money account is an account in the books, not a setting.
          </>
        }
        size="md"
      >
        <CheckedForm rules={MONEY_ACCOUNT_CREATE_RULES} action={createMoneyAccountAction} className="space-y-4">
          <FormGrid layout="fields">
            <Field label="Name" width="name" hint="What staff call it — “GCash — cashier”, “BDO — office”" rule={MONEY_ACCOUNT_CREATE_RULES.name}>
              <Input {...nativeAttrs(MONEY_ACCOUNT_CREATE_RULES.name)} placeholder="GCash — cashier" className="w-full" />
            </Field>
            {storeId ? (
              <input type="hidden" name="storeId" value={storeId} />
            ) : (
              <p className="text-sm text-muted">Pick one store in the top bar to add.</p>
            )}
            <Field label="Kind" width="code">
              <Select name="instrument" defaultValue="ewallet" className="w-full">
                {MONEY_INSTRUMENTS.map((i) => (
                  <option key={i} value={i}>
                    {INSTRUMENT_LABEL[i] ?? i}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Held by"
              width="code"
              hint="A staff float belongs to one person. Each line shows whose it is."
            >
              <Select name="custodian" defaultValue="cashier" className="w-full">
                {CUSTODIANS.map((c) => (
                  <option key={c} value={c}>
                    {CUSTODIAN_LABEL[c] ?? c}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Notes" width="long">
              <Input name="notes" className="w-full" />
            </Field>
          </FormGrid>

          {/* ⭐ No GL-code field, deliberately. The books account is DERIVED from kind + holder —
              putting the chart of accounts in a form is how a typo becomes a wallet that reports
              as cash. */}
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            The books account is chosen for you from the kind and the holder.
          </p>

          <DialogActions>
            <SubmitButton pendingLabel="Saving…" disabled={!storeId} title={storeId ? undefined : 'Pick one store in the top bar to add.'}>Save</SubmitButton>
          </DialogActions>
        </CheckedForm>
      </FormModal>
  );

  const DESCRIPTION = (
    <>
      Every place money sits (a drawer, a safe, each e-wallet and bank account) and{' '}
      <strong>who holds it</strong>. Five are marked <em>always present</em>: every store has
      them from the day it opens and cannot close them while it trades, but you can rename them.{' '}
      <Link href="/money-transfers" className="underline underline-offset-2">
        Move money between them
      </Link>
      .
    </>
  );

  return (
    <Page
      density="table"
      title="Money accounts"
      description={DESCRIPTION}
      actions={may['money-accounts/actions.ts:createMoneyAccountAction'] ? addAccountAction : undefined}
    >

      <FlashBanner flash={sp} />

      {copyStoreId && !proposal && (
        <Link href="/money-accounts?copy=v1" title="Copy from v1" className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas">
          Copy v1
        </Link>
      )}
      {proposal && copyStoreId && <CopyV1 storeId={copyStoreId} proposal={proposal} />}

      {active.length === 0 && (
        <Banner tone="warning">
          <strong className="font-medium">No money accounts yet.</strong> Until a store has at
          least one, online money cannot be recorded at all — an online payment and a day&apos;s
          online sales both have to say <em>which</em> account they moved.
        </Banner>
      )}

      {accounts.length > 0 && (
        <>
          <FilterRow>
            <label className="text-sm">
              <span className="block text-muted">Kind</span>
              <Select name="kind" defaultValue={kindFilter} className="mt-1">
                <option value="">All kinds</option>
                {MONEY_INSTRUMENTS.map((instrument) => (
                  <option key={instrument} value={instrument}>
                    {INSTRUMENT_LABEL[instrument] ?? instrument}
                  </option>
                ))}
              </Select>
            </label>
            <label className="min-w-48 flex-1 text-sm">
              <span className="block text-muted">Search</span>
              <Input name="q" defaultValue={sp.q ?? ''} placeholder="Account, store or books account" className="mt-1 w-full" />
            </label>
          </FilterRow>

          <p className="text-xs text-muted">
            {filtered.length} of {accounts.length} accounts · {active.length} active · {retired.length} retired
          </p>

          {filtered.length === 0 ? (
            <EmptyState
              illustration="magnifier"
              title="No accounts match"
              body="Clear the store, kind or search filter to see the rest of the register."
            />
          ) : (
            <div className="space-y-4">
              {groups.map(([name, rows]) => (
                <section key={name} className="space-y-2">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <h2 className="text-sm font-semibold">{name}</h2>
                    {rows.some((a) => a.isFoundation) && (
                      <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                        Always present
                      </span>
                    )}
                    <span className="text-xs text-muted">
                      {rows.length} {rows.length === 1 ? 'store' : 'stores'}
                    </span>
                  </div>
                  <Table card={{ title: 'Store', subtitle: 'Held by', keys: ['Limit'] }}>
                    <thead>
                      <tr>
                        <Th>Store</Th>
                        <Th>Held by</Th>
                        <Th>Books</Th>
                        <Th numeric>Limit</Th>
                        <Th className="w-20" />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((a) => {
                        const store = storeById.get(a.storeId);
                        return (
                          <tr key={a.id} className={a.isActive ? undefined : 'opacity-60'}>
                            <Td>
                              <span className="font-mono text-xs">{store?.code ?? '—'}</span>
                              <span className="block text-xs text-muted">{store?.name ?? 'Unknown store'}</span>
                              {!a.isActive && (
                                <span className="mt-1 inline-flex rounded-full bg-closed-soft px-2 py-0.5 text-xs font-medium text-closed">
                                  Retired
                                </span>
                              )}
                              {a.notes && <span className="mt-1 block text-xs text-muted">{a.notes}</span>}
                            </Td>
                            <Td>
                              <CustodianBadge custodian={a.custodian} />
                            </Td>
                            <Td className="text-xs text-muted">{accountLabel(a.glAccountCode)}</Td>
                            <NumTd>{a.custodian === 'cashier' ? peso(a.overdraftLimit) : '—'}</NumTd>
                            <Td className="text-right whitespace-nowrap">
                              <div data-card-ignore className="flex items-center justify-end gap-1">
                              <ActionGate allowed={a.isActive && a.isFoundation && may['money-accounts/actions.ts:renameMoneyAccountAction']}>
                                <EditableRecord
                                  action={renameMoneyAccountAction}
                                  label={a.name}
                                  hidden={{ moneyAccountId: a.id }}
                                  typed={typedFor(sp, MONEY_ACCOUNT_RENAME, a.id, actor.personId)}
                                  rules={MONEY_ACCOUNT_RENAME_RULES}
                                >
                                  <FormGrid layout="fields">
                                    <Field label="Name" width="name" rule={MONEY_ACCOUNT_RENAME_RULES.name}>
                                      <Input {...nativeAttrs(MONEY_ACCOUNT_RENAME_RULES.name)} defaultValue={a.name} className="w-full" />
                                    </Field>
                                    {a.custodian === 'cashier' && (
                                      <Field
                                        label="May go to −"
                                        width="short"
                                        rule={MONEY_ACCOUNT_RENAME_RULES.overdraftLimit}
                                        hint="How far below zero this drawer may go before a withdrawal is refused. Enter a positive number; 0 means it may never go below zero."
                                      >
                                        <Input {...nativeAttrs(MONEY_ACCOUNT_RENAME_RULES.overdraftLimit)} defaultValue={a.overdraftLimit} className="w-full" />
                                      </Field>
                                    )}
                                  </FormGrid>
                                </EditableRecord>
                              </ActionGate>
                              <ActionGate allowed={a.isActive && !a.isFoundation && may['money-accounts/actions.ts:retireMoneyAccountAction']}>
                                <form action={retireMoneyAccountAction}>
                                  <input type="hidden" name="moneyAccountId" value={a.id} />
                                  <ConfirmDestructive
                                    tier="retype"
                                    label="Retire money account"
                                    shortLabel="Retire"
                                    showLabel
                                    consequence="Retires this money account."
                                    expectedName={a.name}
                                  />
                                </form>
                              </ActionGate>
                              </div>
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  );
}

function CustodianBadge({ custodian }: { custodian: string }) {
  const cls =
    custodian === 'cashier'
      ? 'bg-info-soft text-info'
      : custodian === 'office'
        ? 'bg-success-soft text-success'
        : 'bg-warning-soft text-warning-ink';
  return (
    <span className={`rounded px-2 py-0.5 text-xs font-medium ${cls}`}>
      {CUSTODIAN_LABEL[custodian] ?? custodian}
    </span>
  );
}
