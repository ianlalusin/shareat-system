// busiest-first: exempt (field grid inside a row, not a split of cards). (T-683)
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import Link from 'next/link';
import { REISSUE_INTERVALS } from '@shareat/db/schema';
import { compare, money, toCentavos, ZERO } from '@shareat/core/money';
import { requirePageAccess } from '@/lib/page-access';
import { removeBudgetAction, setBudgetAction } from './actions';
import {
  INTERVAL_LABEL,
  currentPeriodKey,
  listBudgets,
  listStores,
  listUncapped,
  periodLabel,
  periodOptions,
  peso,
  withOrgPrincipal,
} from './lib';
import { heldStoreIdsOrAll } from '@/lib/held-stores';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { FilterRow } from '@/components/FilterRow';
import { PageTitle } from '@/components/shell/PageTitle';
import { withFlash } from '@/lib/flash';
import { typedFor, type TypedView } from '@/lib/keep-typing';
import { BUDGET_CAP_EDIT } from './typed-forms';
import { accountLabel } from '@/lib/account-label';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { BUDGET_CAP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Banner, ConfirmDestructive, DisclosureCard, Field, FlashBanner, FormGrid, Input, NumTd, Select, SignalTip, SwitchField, Table, Td, Th, EmptyNote } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Budgets — Shareat System' };
export const dynamic = 'force-dynamic';

const BLOCK_NOTE = 'Refuses an expense that goes over this cap. Off: it only warns. Works for one month or Monthly.';

const GROUP_LABEL: Record<string, string> = {
  COGS: 'Cost of goods',
  OPEX: 'Operating expenses',
  CAPEX: 'Equipment and assets',
  PERSONAL: 'Owner personal',
};

/** T-599 S6: rows gathered under their group, in the order each group first appears. */
function inGroups<T>(rows: readonly T[], groupOf: (r: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const g = groupOf(r);
    const list = map.get(g);
    if (list) list.push(r);
    else map.set(g, [r]);
  }
  return [...map.entries()];
}

/**
 * T-215 — the expense envelope, per store, per category, per period.
 *
 * ⛔ **Nothing here is stored except the cap itself.** Consumed and remaining are a `sum()` over
 * `expenses` every time this page loads. v1 keeps a `consumedAmount` counter and a `remainingAmount`
 * beside it, and needs neither: the first drifts (it is AR's `outstandingAmount` shape, measured
 * wrong on 13.3% of live rows) and the second is arithmetic on the first.
 *
 * A cap only warns (T-175) unless it is set to "Block when over" (T-808).
 */
interface SearchParams {
  store?: string;
  period?: string;
  ok?: string;
  error?: string;
  warning?: string;
  notice?: string;
}

export default async function BudgetsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/budgets');
  if (refusal) return refusal;
  const orgId = actor.orgId;

  // T-577: only stores where the viewer holds manage_expense_budgets (org-wide roles: all). A forged ?store= for another store falls back to the first allowed one.
  const storeIds = await withOrgPrincipal(orgId, (tx) => heldStoreIdsOrAll(tx, actor, ['manage_expense_budgets']));
  const stores = (await listStores(orgId)).filter((s) => !storeIds || storeIds.includes(s.id));
  // T-771 S1: the top-bar store, or one honest sentence when this viewer does not hold this page's word there.
  const vs = await viewingStoreFor(actor, sp.store, stores);
  if ('refusal' in vs) return vs.refusal;
  const storeId = vs.storeId;
  const periods = periodOptions();
  const periodKey = sp.period && /^\d{6}$/.test(sp.period) ? sp.period : currentPeriodKey();

  const [budgets, uncapped] = storeId
    ? await Promise.all([listBudgets(orgId, storeId, periodKey), listUncapped(orgId, storeId, periodKey)])
    : [[], []];

  const totalCapped = budgets.reduce((t, b) => t + Number(b.amount), 0);
  const totalSpent = budgets.reduce((t, b) => t + Number(b.consumed), 0);

  return (
    <Page density="table">
      <div>
        <PageTitle note={<>
          What a store may spend per category, per period. A cap set to <strong>block</strong> refuses
          an expense that goes over it; the others only warn, on{' '}
          <Link href="/expenses/new" className="inline-flex min-h-6 items-center underline underline-offset-2">
            new expense
          </Link>
          .
        </>}>
          Budgets
        </PageTitle>
      </div>

      {/* The error keeps its "Refused:" lead; warning and notice go through FlashBanner. */}
      {sp.error && (
        <Banner tone="error">
          <strong className="font-medium">Refused:</strong> {sp.error}
        </Banner>
      )}
      <FlashBanner flash={{ warning: sp.warning, notice: sp.notice }} />

      {stores.length === 0 ? (
        <Banner tone="warning">
          This organization has no store yet, so there is nothing to cap. Add one under{' '}
          <Link href="/admin/stores" className={NAV_LINK}>
            stores
          </Link>
          .
        </Banner>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-surface-border pb-4">
            <FilterRow>
              <input type="hidden" name="store" value={storeId} />
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Period</span>
                <Select name="period" defaultValue={periodKey}>
                  {periods.map((p) => (
                    <option key={p} value={p}>
                      {periodLabel(p)}
                    </option>
                  ))}
                </Select>
              </label>
            </FilterRow>
            <div className="flex flex-wrap items-baseline gap-x-4 text-sm tabular-nums">
              <span className="text-xs text-muted">Capped</span>
              <span className="font-semibold">{peso(totalCapped.toFixed(2))}</span>
              <span className="text-muted">·</span>
              <span className="text-xs text-muted">Spent</span>
              <span className="font-medium">{peso(totalSpent.toFixed(2))}</span>
            </div>
          </div>

          {budgets.length > 0 && (
          <section aria-label={`Caps for ${periodLabel(periodKey)}`} className="space-y-2">
            {(
              <div className="space-y-4">
                {inGroups(budgets, (b) => b.categoryGroup).map(([group, groupBudgets]) => (
                <div key={group} className="space-y-2">
                <h3 className="text-sm font-semibold text-neutral-600 dark:text-neutral-400">{GROUP_LABEL[group] ?? group}</h3>
                <Table label={`Caps: ${GROUP_LABEL[group] ?? group}`}>
                  <thead>
                    <tr>
                      <Th>Category</Th>
                      <Th numeric>Spent</Th>
                      <Th numeric>Cap</Th>
                      <Th numeric>Left</Th>
                      <Th>Used</Th>
                    </tr>
                  </thead>
                {groupBudgets.map((b) => {
                  // T-371 C4/R4: the decisions are made on re-minted database values, never a float — `capped` on the
                  // brand, the amber threshold ("past 90%") as consumed × 10 > cap × 9 in exact centavos. `pct` is only
                  // the bar's width.
                  const cap = money(b.amount);
                  const capped = compare(cap, ZERO) > 0;
                  const nearCap = capped && toCentavos(money(b.consumed)) * 10n > toCentavos(cap) * 9n;
                  const pct = capped ? Math.min(100, (Number(b.consumed) / Number(b.amount)) * 100) : 0;
                  return (
                    <tbody key={b.id}>
                      <tr>
                        <Td className="font-medium">
                          {b.categoryLabel}
                          <span className="ml-2 text-xs font-normal text-muted">
                            {b.accountCode ? accountLabel(b.accountCode) : 'no account set'}
                          </span>
                          <span className="ml-2 text-xs font-semibold">{b.blockOver ? 'Blocks' : 'Warns only'}</span>
                        </Td>
                        <NumTd>{peso(b.consumed)}</NumTd>
                        <NumTd>{peso(b.amount)}</NumTd>
                        <NumTd className={b.overBudget ? 'font-semibold text-danger' : 'font-semibold'}>{peso(b.remaining)}</NumTd>
                        <Td className="min-w-24">
                          {/* ⚠️ The bar tops out at 100% while the FIGURE goes negative. A bar
                              that keeps growing off the row tells you less than a number that says
                              −₱750, and the number is the thing anyone acts on. */}
                          <div className="h-2 w-full overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
                            <div
                              className={`h-full ${b.overBudget ? 'border border-danger bg-danger-surface' : nearCap ? 'bg-warning' : 'bg-success'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </Td>
                      </tr>
                      <tr>
                        <Td colSpan={5} className="space-y-2 !border-t-0 !pt-0">
                      {b.overBudget && (
                        <p className="text-xs text-danger">
                          Over by {peso((Number(b.consumed) - Number(b.amount)).toFixed(2))}.
                          {!b.blockOver && ' Nothing was refused; expenses still post.'}
                        </p>
                      )}
                      {b.autoReissue && b.reissueInterval && (
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          ↻ {INTERVAL_LABEL[b.reissueInterval] ?? b.reissueInterval}
                          {b.lastResetAt && ` · this round began ${formatBusinessDateTime(b.lastResetAt, { dateStyle: 'long' })}`}
                          {b.reissuedFromId && ' · renewed automatically'}
                        </p>
                      )}

                      {/* T-389: a reopened (or too-long-to-keep) cap must be visible, so its <details> opens. */}
                      <details open={typedFor(sp, BUDGET_CAP_EDIT, b.categoryId, actor.personId) !== null}>
                        <summary className="flex min-h-11 cursor-pointer items-center text-sm text-neutral-600 dark:text-neutral-400">
                          Change or remove cap
                        </summary>
                        <div className="mt-2 flex flex-wrap items-start gap-2">
                          <CapForm
                            storeId={storeId}
                            periodKey={periodKey}
                            categoryId={b.categoryId}
                            defaultAmount={b.amount}
                            defaultAutoReissue={b.autoReissue}
                            defaultInterval={b.reissueInterval}
                            defaultBlockOver={b.blockOver}
                            typed={typedFor(sp, BUDGET_CAP_EDIT, b.categoryId, actor.personId)}
                          />
                          <form action={removeBudgetAction}>
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="periodKey" value={periodKey} />
                            <input type="hidden" name="budgetId" value={b.id} />
                            <ConfirmDestructive
                              tier="retype"
                              label="Remove cap"
                              consequence="Removes this cap. The category then has no limit, which is not the same as a cap of zero."
                              expectedName={b.categoryLabel}
                            />
                          </form>
                        </div>
                      </details>
                        </Td>
                      </tr>
                    </tbody>
                  );
                })}
                </Table>
                </div>
                ))}
              </div>
            )}
          </section>
          )}

          <section className="space-y-2">
            <h2 className="font-medium">Categories with no cap</h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              A category listed here has no limit. A cap of 0.00 means spend nothing in that
              category.
            </p>
            {uncapped.length === 0 ? (
              <EmptyNote>Every category has a cap.</EmptyNote>
            ) : (
              <div className="space-y-2">
                {inGroups(uncapped, (c) => c.group).map(([group, rows]) => (
                  <DisclosureCard key={group} id={`nocap-${group}`} title={GROUP_LABEL[group] ?? group} action={null} meta={`${rows.length} without a cap`}>
                    <Table label={`Categories with no cap: ${GROUP_LABEL[group] ?? group}`}>
                      <thead>
                        <tr>
                          <Th>Category (open to set a cap)</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((c) => (
                          <tr key={c.id}>
                            <Td>
                              <details>
                                <summary className="flex min-h-11 cursor-pointer items-center text-sm">{c.label}</summary>
                                <div className="pb-2">
                                  <CapForm storeId={storeId} periodKey={periodKey} categoryId={c.id} />
                                </div>
                              </details>
                            </Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </DisclosureCard>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </Page>
  );
}

/**
 * One cap, four fields — which is why there is no detail page.
 *
 * ⚠️ The interval select is always rendered rather than revealed by the checkbox: a server
 * component cannot react to a tick, and hiding it behind JavaScript would make the field invisible
 * to anyone the JS has not loaded for. The ACTION drops the interval when the box is unticked, so
 * the database never sees the combination it refuses.
 */
function CapForm({
  storeId,
  periodKey,
  categoryId,
  defaultAmount,
  defaultAutoReissue,
  defaultInterval,
  defaultBlockOver,
  typed,
}: {
  storeId: string;
  periodKey: string;
  categoryId: string;
  defaultAmount?: string;
  defaultAutoReissue?: boolean;
  defaultInterval?: string | null;
  defaultBlockOver?: boolean;
  /** T-389: the typing of a refused save of THIS cap, or the too-long notice. */
  typed?: TypedView | null;
}) {
  const hidden = { storeId, periodKey, categoryId };
  // An existing cap is locked until Edit (T-384 L1); a category with no cap yet is an add form and ends in Save.
  // The fields are written out in BOTH branches on purpose: the live-check guard (T-440 G2) requires each control to sit
  // lexically inside the form that owns its rule set, so one shared `fields` constant would be invisible to it.
  if (defaultAmount !== undefined) {
    return (
      <EditableRecord action={setBudgetAction} label="cap" hidden={hidden} typed={typed ?? null} rules={BUDGET_CAP_RULES}>
      <FormGrid>
        <Field label="Cap" rule={BUDGET_CAP_RULES.amount}>
          <Input
            {...nativeAttrs(BUDGET_CAP_RULES.amount)}
            defaultValue={defaultAmount ?? ''}
            placeholder="0.00"
            className="w-full text-right"
          />
        </Field>
        <SwitchField name="autoReissue" defaultOn={defaultAutoReissue ?? false} label="Renew automatically" />
        <div className="erp-form-field erp-fs-S min-w-0">
          <SwitchField name="blockOver" defaultOn={defaultBlockOver ?? false} label="Block when over" />
          <SignalTip kind="note" label="Block when over">{BLOCK_NOTE}</SignalTip>
        </div>
        <Field label="How often">
          <Select name="reissueInterval" defaultValue={defaultInterval ?? 'monthly'} className="w-full">
            {REISSUE_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {INTERVAL_LABEL[i] ?? i}
              </option>
            ))}
          </Select>
        </Field>
      </FormGrid>

      </EditableRecord>
    );
  }
  return (
    <CheckedForm rules={BUDGET_CAP_RULES} action={setBudgetAction}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="periodKey" value={periodKey} />
      <input type="hidden" name="categoryId" value={categoryId} />
      <FormGrid>
        <Field label="Cap" rule={BUDGET_CAP_RULES.amount}>
          <Input
            {...nativeAttrs(BUDGET_CAP_RULES.amount)}
            placeholder="0.00"
            className="w-full text-right"
          />
        </Field>
        <SwitchField name="autoReissue" label="Renew automatically" />
        <div className="erp-form-field erp-fs-S min-w-0">
          <SwitchField name="blockOver" defaultOn label="Block when over" />
          <SignalTip kind="note" label="Block when over">{BLOCK_NOTE}</SignalTip>
        </div>
        <Field label="How often">
          <Select name="reissueInterval" defaultValue="monthly" className="w-full">
            {REISSUE_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {INTERVAL_LABEL[i] ?? i}
              </option>
            ))}
          </Select>
        </Field>
      </FormGrid>

      <SubmitButton className="mt-4" variant="secondary" pendingLabel="Saving…">
        Save
      </SubmitButton>
    </CheckedForm>
  );
}
