import Link from 'next/link';
import { authorize, heldCapabilities, can } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { compare, money, negate, subtract, ZERO } from '@shareat/core/money';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { listStoreIds, storePageScope } from '../../lib/store-scope';
import { listActingPersons } from '../expenses/lib';
import {
  createRemittanceAction,
  resolveVarianceAction,
  reverseRemittanceAction,
  setCashPolicyAction,
} from './actions';
import {
  CADENCE_LABEL,
  STATE_LABEL,
  cashCustodyFindings,
  cashierAccounts,
  endDays,
  officeAccounts,
  openVarianceCountForOrg,
  openVariances,
  peso,
  recentRemittances,
  storeCashPolicy,
  tillFloorPosition,
  today,
  withOrgPrincipal,
} from './lib';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { CASH_POLICY_EDIT, HANDOVER_COVERS } from './typed-forms';
import { coverChoices, isNegativeOwedDay, splitDays } from './split-days';
import { CheckedForm, EditableRecord, FieldCheck, RecordSummary } from '@/components/forms';
import { CASH_POLICY_RULES, REMITTANCE_RECORD_RULES, REMITTANCE_REVERSE_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { AttentionDisclosure, Badge, ConfirmDestructive, DataTable, FlashBanner, FormGrid, Field as GridField, Input, Select, FormModal, DialogActions, SignalTip, type DataColumn, EmptyNote } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';

export const metadata = { title: 'Remittance — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  store?: string;
}

/** The two cash-policy facts, shown to every viewer; editing them needs set_cash_policy. */
function cashPolicySummary(policy: { remittanceCadence: string; unremittedCeiling: string | null }) {
  return [
    { label: 'Remittance cadence', value: CADENCE_LABEL[policy.remittanceCadence as keyof typeof CADENCE_LABEL] ?? policy.remittanceCadence },
    { label: 'Un-remitted ceiling', value: policy.unremittedCeiling ? peso(policy.unremittedCeiling) : null },
  ];
}

export default async function RemittancePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/remittance', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor } = scope;
  const storeId = scope.storeId; // T-711: ?store= or the top bar's store (storePageScope reads both)
  // The org-wide "more at other stores" count is for a viewer who is not store-limited; a store-limited manager sees only their own.
  const orgWide = (await listStoreIds(actor, '/remittance')) === undefined;

  if (!storeId) {
    return (
      <Page density="table">
        <h1 className="text-2xl font-semibold">Remittance</h1>
        <PageDescription>No stores yet.</PageDescription>
      </Page>
    );
  }

  const todayDate = today();
  const [days, floor, cashier, office, recent, variances, orgVarianceCount, people, findings, policy] = await Promise.all([
    endDays(actor.orgId, storeId, todayDate),
    tillFloorPosition(actor.orgId, storeId, todayDate),
    cashierAccounts(actor.orgId, storeId),
    officeAccounts(actor.orgId, storeId),
    recentRemittances(actor.orgId, storeId),
    openVariances(actor.orgId, storeId),
    orgWide ? openVarianceCountForOrg(actor.orgId) : Promise.resolve(0),
    listActingPersons(actor.orgId, storeId),
    cashCustodyFindings(actor.orgId, storeId),
    storeCashPolicy(actor.orgId, storeId),
  ]);

  const owing = days.filter((d) => compare(money(d.owed), ZERO) > 0);
  const remittable = owing.filter((d) => d.remittable);
  const totalRemittable = remittable.reduce((s, d) => s + Number(d.owed), 0);
  const heldBack = owing.filter((d) => !d.remittable);
  const handoverFormRenders = remittable.length > 0 && cashier.length > 0 && office.length > 0;

  const covers = coverChoices(remittable);
  const keptCovers = typedFor(sp, HANDOVER_COVERS, storeId, actor.personId);
  const keptThrough = keptCovers?.kind === 'typed' ? keptCovers.fields.settleThrough : undefined;
  const coversValue = (covers.find((c) => c.value === keptThrough) ?? covers.at(-1))?.value;

  // T-324: a declared overage writes a POSITIVE variance, same as any other — the heading below
  // has to speak to both signs, not just the short case it was written for.
  const varianceShortCount = variances.filter((v) => compare(money(v.amount), ZERO) < 0).length;
  const varianceOverCount = variances.length - varianceShortCount;

  // T-366 S3 audit finding 5 — both Charge and Recognise-as-income authorise the SAME capability
  // (`resolveRemittanceVariance` gates on `accept_remittance` regardless of action), so ONE
  // `authorize()` probe at the page's own `storeId` is the real narrowing — the same idiom
  // `channel-settlements/page.tsx` and `customers/[customerId]/page.tsx` use, not a new auth
  // helper. `authorize()` in the domain stays the real gate; this only decides what renders.
  // ⚠️ This single boolean is valid ONLY because `variances` (from `openVariances` above) is
  // itself scoped to this same `storeId` (Ian's ruling, round 2 — `listVariances` filters by
  // store, so every row shown is guaranteed to be at it). It is NOT a per-row check — if that
  // guarantee ever broke (a future caller passing an unscoped list, a join regression), a variance
  // from a DIFFERENT store could silently get this store's answer. The invariant below catches
  // that rather than trusting it silently.
  const { canResolveVariances, canSetCashPolicy, canReverse, canTransferFunds } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const held = await heldCapabilities(tx, actor);
    const resolve = held.has('accept_remittance') ? await can(tx, actor, 'accept_remittance', { storeId }) : false;
    const transfer = held.has('transfer_funds') ? await can(tx, actor, 'transfer_funds', { storeId }) : false;
    const cashPolicy = await canAct(tx, actor, 'remittance/actions.ts:setCashPolicyAction', storeId);
    const reverse = await canAct(tx, actor, 'remittance/actions.ts:reverseRemittanceAction', storeId);
    return { canResolveVariances: resolve, canSetCashPolicy: cashPolicy, canReverse: reverse, canTransferFunds: transfer };
  });
  // T-366 S3 audit round 3 finding 3 — cheap invariant backing the comment above: if any variance
  // shown disagrees with the page's own store, `listVariances`' scoping did not hold, and this
  // falls back to refusing every control rather than trusting a single-store answer for a
  // multi-store list.
  const variancesAreStoreScoped = variances.every((v) => v.storeId === storeId);
  if (!variancesAreStoreScoped) {
    logger.error(
      { orgId: actor.orgId, storeId, otherStores: [...new Set(variances.map((v) => v.storeId))] },
      'remittance page: openVariances returned a variance from another store — refusing every control',
    );
  }

  const floatShortfall =
    floor.floatTarget !== null && compare(money(floor.floatPosition), money(floor.floatTarget)) < 0
      ? subtract(money(floor.floatTarget), money(floor.floatPosition))
      : null;
  const officeCash = office.find((a) => a.instrument === 'cash') ?? null;
  const drawerCash = cashier.find((a) => a.floatTarget !== null) ?? cashier.find((a) => a.instrument === 'cash') ?? null;
  const topUpHref =
    floatShortfall && canTransferFunds && officeCash && drawerCash
      ? `/money-transfers?${new URLSearchParams({
          store: storeId,
          from: officeCash.id,
          to: drawerCash.id,
          amount: floatShortfall,
          date: todayDate,
        }).toString()}`
      : null;

  const { notRemitted, remittedNewestFirst } = splitDays(days);
  const STATE_TONE = { nothing_owed: 'closed', unremitted: 'warning', partially_remitted: 'progress', remitted: 'success' } as const;
  const dayColumns: DataColumn<(typeof days)[number]>[] = [
    {
      key: 'date',
      header: 'Date',
      sortValue: (d) => d.businessDate,
      cell: (d) => (
        <span className="whitespace-nowrap">
          {formatBusinessDayLong(d.businessDate)}
          {!d.remittable && <span className="ml-2"><Badge tone="closed" label={d.salesDayStatus ? `day ${d.salesDayStatus}` : 'no sales day'} /></span>}
        </span>
      ),
    },
    { key: 'movement', header: 'Cashier movement', numeric: true, sortValue: (d) => Number(d.movement), cell: (d) => <span className="font-mono">{peso(d.movement)}</span> },
    { key: 'settled', header: 'Settled', numeric: true, sortValue: (d) => Number(d.allocated), cell: (d) => <span className="font-mono">{peso(d.allocated)}</span> },
    {
      key: 'owed',
      header: 'Still owed',
      numeric: true,
      sortValue: (d) => Number(d.owed),
      cell: (d) => {
        if (isNegativeOwedDay(d.owed)) return <span className="text-muted">Drawer paid out {peso(negate(money(d.owed)))} more than it took in</span>;
        const short = d.shortAccounts;
        return (
          <span className="inline-block">
            {(short.length === 0 || compare(money(d.owed), ZERO) !== 0) && <span className="font-mono">{peso(d.owed)}</span>}
            {short.map((a, i) => (
              <span key={i} className="block text-muted">{a.name ?? 'Drawer'} paid out {peso(a.amount)} more than it took in</span>
            ))}
          </span>
        );
      },
    },
    {
      key: 'state',
      header: 'State',
      phoneRight: true,
      filter: 'values',
      filterValue: (d) => (isNegativeOwedDay(d.owed) ? (STATE_LABEL.nothing_owed ?? 'Nothing owed') : (STATE_LABEL[d.state] ?? d.state)),
      cell: (d) => {
        const st = isNegativeOwedDay(d.owed) ? 'nothing_owed' : d.state;
        return <Badge tone={STATE_TONE[st]} label={STATE_LABEL[st] ?? st} />;
      },
    },
  ];

  const handoverAction = handoverFormRenders ? (
    <FormModal
      trigger="Record handover"
      title="Record a handover"
      size="lg"
      description="It settles the oldest days first, up to the day chosen under Covers when that is offered, and a shortfall on those days is an open item on the last of them, charged to nobody until someone says who. If an account hands over more than it still owes for every waiting day, such as cash from a day still waiting to be verified, declare the excess beside that amount (the balance shown is what an account holds, not what it owes)."
    >
      <CheckedForm rules={REMITTANCE_RECORD_RULES} action={createRemittanceAction} className="space-y-4">
        <input type="hidden" name="storeId" value={storeId} />

        {covers.length === 1 && <input type="hidden" name="settleThrough" value={coversValue} />}
        {covers.length > 1 && (
          <FormGrid>
            <GridField size="M" label={<span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Covers</span>}>
              <Select key={coversValue} name="settleThrough" defaultValue={coversValue} className="w-full">
                {covers.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </GridField>
          </FormGrid>
        )}

        <div className="space-y-4">
          {cashier.map((a, i) => (
            <FormGrid key={a.id}>
              <input type="hidden" name="lineAccountId" value={a.id} />
              <Field label={a.name} hint={`Holds ${peso(a.balance)}`}>
                <input
                  name={`lineAmount_${i}`}
                  inputMode="decimal"
                  placeholder="0.00"
                  className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                />
              </Field>
              <Field
                label="Declared overage"
                hint="Only the amount over what this account still owes — not a copy of the figure above"
              >
                <input
                  name={`lineOverage_${i}`}
                  inputMode="decimal"
                  placeholder="0.00"
                  className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
                />
              </Field>
              {/* ⚠️ Defaults to the office account of the SAME KIND. Cash handed into a bank
                  account is a deposit, not a remittance, and letting the first office account
                  alphabetically win made "BDO — office" the default for the till. */}
              <Field label="Lands in">
                <Select
                  name={`lineTo_${i}`}
                  defaultValue={
                    office.find((o) => o.instrument === a.instrument)?.id ?? office[0]?.id
                  }
                  className="w-full"
                >
                  {office.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
          ))}
        </div>

        <FormGrid>
          <Field label="Date" rule={REMITTANCE_RECORD_RULES.remittedOn}>
            <Input
              {...nativeAttrs(REMITTANCE_RECORD_RULES.remittedOn)}
              type="date"
              defaultValue={todayDate}
              className="w-full"
            />
          </Field>
          <Field label="Reference" rule={REMITTANCE_RECORD_RULES.reference}>
            <Input {...nativeAttrs(REMITTANCE_RECORD_RULES.reference)} className="w-full" />
          </Field>
        </FormGrid>
        <Field label="Notes">
          <Input name="notes" className="w-full" />
        </Field>

        <DialogActions>
          <SubmitButton pendingLabel="Saving…">Record handover</SubmitButton>
        </DialogActions>
      </CheckedForm>
    </FormModal>
  ) : undefined;

  return (
    <Page
      density="table"
      title="Remittance"
      description={
        <>
          What the cashier holds, day by day, and the handover that clears it. A day is owed{' '}
          <strong>everything the cashier touched</strong> — sales, collections and returns in;
          expenses paid from the till, cash requests and advances out. Each account counts by itself,
          so a drawer below zero does not lower what a wallet owes. One handover can settle several
          days.
        </>
      }
      actions={handoverAction}
    >
      <FlashBanner flash={sp} />

      {/*
        ⭐ T-152 — the ceiling, the cadence, and DEF-082's float.

        These sit ABOVE the variances deliberately. A variance is money already found missing; these
        are money still sitting somewhere it should not be, which is the condition a variance grows
        out of. Row 129: "the pile becomes visible and unignorable to the person who can clear it,
        never a blocked till" — so nothing here stops a handover, a sale, or a verification.
      */}
      {findings.length > 0 && (
        <AttentionDisclosure id="custody-findings" count={findings.length} what={`cash-custody ${findings.length === 1 ? 'finding' : 'findings'}`}>
        <section className="space-y-2 rounded-lg border border-warning bg-warning-soft p-4">
          <div className="text-sm font-medium text-warning-ink">
            {findings.length} cash-custody {findings.length === 1 ? 'finding' : 'findings'}
          </div>
          <ul className="space-y-2">
            {findings.map((f) => (
              <li
                key={f.key}
                className="border-t border-warning pt-2 text-sm text-warning-ink"
              >
                {f.detail}
                {f.status === 'acknowledged' && (
                  // ⚠️ Acknowledged is not resolved: it is still counted, and it visibly ages.
                  <span className="ml-2 rounded bg-surface px-2 py-0.5 text-xs">
                    accepted for now
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
        </AttentionDisclosure>
      )}

      {/*
        ⭐ OPEN VARIANCES FIRST, AND THAT ORDER IS THE POINT (bible row 147).

        Ian: "it won't block — but it must be flagged and dedicate a separated table so it won't
        hide from sight like v1 does." It does not block the next handover; it simply cannot be
        got past without being seen.
      */}
      {/* T-366 S3 audit round 3 finding 1 (bible row 147) — the section renders whenever there is
          ANYTHING unresolved in the org, even 0 at the CURRENT store, so a variance elsewhere is
          counted and visible, never hidden by the store picker. Rows and controls stay
          store-scoped either way (finding 5). */}
      {/* T-675 (Ian, 4 Dec 2026): the card folds into a compact "!" button so it never covers the days. Nothing typed is kept by these forms, so it starts closed. */}
      {(variances.length > 0 || orgVarianceCount > 0) && (
        <AttentionDisclosure id="variances" count={Math.max(variances.length, orgVarianceCount)} what={`unresolved remittance ${Math.max(variances.length, orgVarianceCount) === 1 ? 'variance' : 'variances'}${variances.length === 0 ? ' at other stores' : ''}`}>
        <section className="space-y-4 rounded-lg border border-warning bg-warning-soft p-4">
          <div className="text-sm text-warning-ink">
            <strong className="font-medium">
              {variances.length} unresolved remittance{' '}
              {variances.length === 1 ? 'variance' : 'variances'} here
              {orgVarianceCount > variances.length &&
                ` · ${orgVarianceCount - variances.length} more at other stores`}
              .
            </strong>{' '}
            {variances.length > 0 &&
              (varianceShortCount > 0 && varianceOverCount > 0
                ? 'Money that was counted and signed for did not arrive, or arrived in excess of it.'
                : varianceOverCount > 0
                  ? 'Money arrived in excess of what was counted and signed for.'
                  : 'Money that was counted and signed for did not arrive.')}{' '}
            This is about <strong>who held the cash</strong>, not about counting. The daily counts
            already agree, so the date below is where the difference showed up, not who was
            holding it.
          </div>
          {variances.map((v) => (
            <form
              key={v.id}
              action={resolveVarianceAction}
              className="space-y-4 border-t border-warning pt-2"
            >
              <input type="hidden" name="varianceId" value={v.id} />
              <input type="hidden" name="storeId" value={storeId} />
              <div className="mr-2 text-sm text-warning-ink">
                <span className="font-mono tabular-nums">
                  {compare(money(v.amount), ZERO) < 0 ? 'Short ' : 'Over '}
                  {peso(Math.abs(Number(v.amount)))}
                </span>
                <span className="ml-2 text-xs">on {formatBusinessDayLong(v.businessDate)}</span>
              </div>
              {/* T-366 S2/S3: a SHORTAGE is always charged to a person (Amendment A1 — there is
                  no write-off); an OVERAGE shows only the manager-confirmed recognise-as-income
                  action (S3, Q3 — never automatic at handover). T-366 S3 audit finding 5: neither
                  control renders for a viewer who does not hold accept_remittance at the page's
                  OWN store — resolveRemittanceVariance gates both actions on it, and showing the
                  form to a non-holder only to have the server refuse it is the same gap the
                  customer write-off/void section had. `canResolveVariances` is a single, page-level
                  boolean (not per-row) — see its own comment above for why that is safe here, and
                  `variancesAreStoreScoped` for the fallback if it ever were not. */}
              {!canResolveVariances || !variancesAreStoreScoped ? (
                <span className="text-xs text-warning-ink">
                  You don&rsquo;t have permission to resolve this variance.
                </span>
              ) : compare(money(v.amount), ZERO) < 0 ? (
                <>
                  <FormGrid>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-warning-ink">
                      Charge to
                    </span>
                    <Select name="personId" defaultValue="" className="w-full">
                      <option value="">Nobody yet…</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.displayName}
                        </option>
                      ))}
                    </Select>
                  </label>
                  {/* R5: shown only when the handover came from more than one account — with one
                      there is nothing to choose. */}
                  {v.fromAccounts.length > 1 && (
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-warning-ink">
                        Comes out of
                      </span>
                      <Select name="fromMoneyAccountId" defaultValue="" className="w-full">
                        <option value="">Choose an account…</option>
                        {v.fromAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.balance !== null ? `${a.name} — ${peso(a.balance)}` : a.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-warning-ink">
                      Reason
                    </span>
                    <Input name="reason" className="w-full" />
                  </label>
                  </FormGrid>
                  <SubmitButton variant="secondary" className="text-xs" name="action" value="charge">
                    Charge
                  </SubmitButton>
                </>
              ) : (
                <>
                  <FormGrid>
                  {/* R5: shown only when the handover came from more than one account. */}
                  {v.fromAccounts.length > 1 && (
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-warning-ink">
                        Came into
                      </span>
                      <Select name="fromMoneyAccountId" defaultValue="" className="w-full">
                        <option value="">Choose an account…</option>
                        {v.fromAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.balance !== null ? `${a.name} — ${peso(a.balance)}` : a.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-warning-ink">
                      Note (optional)
                    </span>
                    <Input name="reason" className="w-full" />
                  </label>
                  </FormGrid>
                  <SubmitButton variant="secondary" icon={null} className="text-xs" name="action" value="recognise_income" title="Recognise income (as other income)" aria-label="Recognise income (as other income)">Recognise income</SubmitButton>
                </>
              )}
            </form>
          ))}
        </section>
        </AttentionDisclosure>
      )}

      {floatShortfall && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-warning-soft p-4 text-sm text-warning-ink">
          <span>The drawer is {peso(floatShortfall)} below its float.</span>
          {topUpHref && (
            <Link
              href={topUpHref}
              title="Top up the drawer from the office"
              aria-label="Top up the drawer from the office"
              className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-surface-border bg-surface px-4 py-2 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              Top up
            </Link>
          )}
        </div>
      )}

      {/* ── The end-day reports ──────────────────────────────────────────────────────── */}
      <section className="space-y-4">
        <h2 className="font-medium">End-day reports</h2>
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">Not yet remitted</h3>
            <span className="text-sm text-muted">
              Ready to remit:{' '}
              <span className="font-mono font-medium tabular-nums">{peso(totalRemittable)}</span>
            </span>
          </div>
          {days.length === 0 ? (
            <EmptyNote>Nothing has moved through the cashier yet.</EmptyNote>
          ) : (
            <DataTable label="Not yet remitted" columns={dayColumns} rows={notRemitted} rowKey={(d) => d.businessDate} emptyWords="Every day is remitted." noun="days" pagePrefix="owed" />
          )}
        </div>

        {/* ⚠️ Named rather than hidden: a day with money in it that cannot yet be SETTLED is a
            thing somebody has to act on — verify the sales day — and silently excluding it from
            the total would leave them wondering where the money went. ⛔ Not settleable is not
            the same as not handable-over (T-324): the cash behind it can be declared as an
            overage and handed over today; only the verify-then-settle step waits. */}
        {heldBack.length > 0 && (
          <p className="text-xs text-warning-ink">
            {heldBack.length} day{heldBack.length === 1 ? '' : 's'} holding{' '}
            {peso(heldBack.reduce((s, d) => s + Number(d.owed), 0))} cannot be settled yet — the
            sales day has to be verified first, because that is the signed count behind it.
            {/* ⛔ Only true when the handover form below actually renders (spec §2: when every
                owing day is unverified, T-319's refusal fires first and there is nothing to
                declare an overage on yet — verifying is the only next step). */}
            {handoverFormRenders && (
              <>
                {' '}
                The cash itself can still be handed over today: declare it as an overage using
                Record handover above.
              </>
            )}
          </p>
        )}
      </section>

      {/* ── History ──────────────────────────────────────────────────────────────────── */}
      {recent.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Recent handovers</h2>
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table className="w-full min-w-[620px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Reference</th>
                  <th className="px-4 py-2 font-medium">State</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr
                    key={r.id}
                    className={`border-b border-neutral-100 last:border-0 dark:border-neutral-900 ${
                      r.status === 'reversed' ? 'opacity-50' : ''
                    }`}
                  >
                    <td className="px-4 py-2 whitespace-nowrap">{formatBusinessDayLong(r.remittedOn)}</td>
                    <td className="px-4 py-2">{r.reference ?? '—'}</td>
                    <td className="px-4 py-2 text-xs">
                      {r.status === 'reversed' ? `Reversed — ${r.reverseReason}` : 'Posted'}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {r.status === 'posted' && canReverse && (
                        <CheckedForm rules={REMITTANCE_REVERSE_RULES} action={reverseRemittanceAction} className="flex justify-end gap-1">
                          <input type="hidden" name="remittanceId" value={r.id} />
                          <input type="hidden" name="storeId" value={storeId} />
                          <ConfirmDestructive
                            tier="admin-pin"
                            label="Reverse remittance"
                            consequence="Reverses this remittance; the days it settled are owed again. An administrator must approve with their own PIN."
                            reason={{ rule: REMITTANCE_REVERSE_RULES.reason }}
                          />
                        </CheckedForm>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Reversing cancels a handover. Nothing is deleted, and the days become owed again.
          </p>
        </section>
      )}

      {/*
        ⭐ T-152 — the policy that governs everything above it, edited beside what it governs.

        ⚠️ This lives here rather than on a store-settings screen because v2 has no store-admin
        screen at all — named as a capability gap (docs/CAPABILITY-GAPS.md, 2026-08-29) rather than
        absorbed silently. Two fields beside the position they bound is right for two fields; it is
        not a pattern to repeat for the third.
      */}
      {policy && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div>
            <h2 className="text-sm font-medium">
              Cash policy for {policy.name}
              <SignalTip kind="note" label={`Cash policy for ${policy.name}`}>
                <span className="block">How often the money is carried to the office, and how much may pile up before that becomes urgent.</span>
                <span className="block">The till is still counted and handed over daily whatever this says.</span>
                <span className="block">Going over the ceiling never blocks a sale or a handover. It shows a warning at the top of this page.</span>
              </SignalTip>
            </h2>
          </div>
          {/* The summary is read-only information any viewer of the page may see; only the edit control needs set_cash_policy. */}
          {!canSetCashPolicy && <RecordSummary rows={cashPolicySummary(policy)} />}
          <ActionGate allowed={canSetCashPolicy}>
          <EditableRecord action={setCashPolicyAction} label="cash policy"
            summary={cashPolicySummary(policy)}
            hidden={{ storeId }} typed={typedFor(sp, CASH_POLICY_EDIT, storeId, actor.personId)} rules={CASH_POLICY_RULES}>
<FormGrid>
            {/* ⚠️ Both fields carry a hint so the control row lines up. With only one hinted, the
                select and the text input sat at different heights under `items-end`. */}
            <Field label="Remittance cadence" hint="How often the money is carried in.">
              <Select
                name="remittanceCadence"
                defaultValue={policy.remittanceCadence}
                className="w-full"
              >
                {Object.entries(CADENCE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Un-remitted ceiling"
              hint="Required for any cadence but daily. Leave blank only when remitting daily."
              rule={CASH_POLICY_RULES.unremittedCeiling}
            >
              <Input
                {...nativeAttrs(CASH_POLICY_RULES.unremittedCeiling)}
                defaultValue={policy.unremittedCeiling ?? ''}
                placeholder="e.g. 20000.00"
                className="w-full"
              />
            </Field>
</FormGrid>
          </EditableRecord>
          </ActionGate>
        </section>
      )}
      {/* T-675: the remitted days sit at the bottom so the days still owed are always the first thing seen. */}
      {days.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Remitted and closed days</h2>
          <DataTable label="Remitted and closed days" columns={dayColumns} rows={remittedNewestFirst} rowKey={(d) => d.businessDate} emptyWords="No day has been remitted yet." noun="days" pagePrefix="remitted" />
        </section>
      )}
    </Page>
  );
}

function Field({ label, hint, rule, className, children }: { label: React.ReactNode; hint?: string; rule?: FieldRule; className?: string; children: React.ReactNode }) {
  const body = (
    <>      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && <span className="text-xs text-neutral-500 dark:text-neutral-400">{hint}</span>}
    
    </>
  );
  // T-440: a ruled field keeps its label and puts the live helper line OUTSIDE it (never part of the accessible name).
  if (!rule) return <label className="flex flex-col gap-1">{body}</label>;
  return (
    <div className={className}>
      <label className="flex flex-col gap-1">{body}</label>
      <FieldCheck rule={rule} />
    </div>
  );
}
