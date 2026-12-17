import { notFound } from 'next/navigation';
import { authorize, can as canDo } from '@shareat/auth';
import { salesDaysRepo, journalRepo, posV1Repo } from '@shareat/db';
import { packageCapExcess, unpostedUsageDraftCount, isAfterV1LastDay, v1LastDaySentence } from '@shareat/domain';
import { add, compare, formatMoney, money, ZERO } from '@shareat/core/money';
import { addDays, formatBusinessDateTime, formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { listStores, listActingPersons, getStoreLink } from '../lib';
import { requirePageAccess } from '@/lib/page-access';
import { canReadAtStore } from '@/lib/can-read-at-store';
import { postPosCorrectionAction, recheckPosDayAction, reimportSalesDayAction, editSalesDayAction, submitSalesDayAction, verifySalesDayAction, voidSalesDayAction } from '../actions';
import { withOrgPrincipal } from '../../expenses/lib';
import { canOverrideClosedMonth } from '../../expenses/reimbursements/lib';
import { closedMonthOf, closedMonths } from '../../../lib/period-override';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { ClosedMonthOverride } from '@/components/ClosedMonthOverride';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { personName } from '@/lib/person-name';
import { accountLabel, accountCodeAndName } from '@/lib/account-label';

import { typedFor } from '@/lib/keep-typing';
import { PLATFORM_SALES_EDIT, SALES_DAY_NOTE_EDIT } from '../typed-forms';
import { DraftMark, DraftMemory, DraftSettle } from '../DraftMemory';
import { CheckedForm, EditableRecord, FieldCheck, RuleCheck } from '@/components/forms';
import { SALES_DAY_CORRECTION_RULES, SALES_DAY_EDIT_RULES, SALES_DAY_VOID_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';
import { Badge, Banner, ConfirmDestructive, FlashBanner, FormGrid, Input, SwitchField, Textarea } from '@/components/ui';

export const metadata = { title: 'Sales day — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
}

export default async function SalesDayDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);

  const { actor, refusal } = await requirePageAccess(`/sales-days/${id}`);
  if (refusal) return refusal;
  const orgId = actor.orgId;

  const day = await withOrgPrincipal(orgId, (tx) => salesDaysRepo.getById(tx, orgId, id));
  // T-577 (DEF-834): a sales day outside the viewer's stores is the same not-found as a forged id. The page's own actions are submit/verify.
  if (!day || !(await withOrgPrincipal(orgId, (tx) => canReadAtStore(tx, actor, day.storeId, ['submit_sales_day', 'verify_sales_day'])))) notFound();

  const [channels, stores] = await Promise.all([
    withOrgPrincipal(orgId, (tx) => salesDaysRepo.getChannelsForDay(tx, day.id)),
    listStores(orgId),
  ]);

  // Shown whenever an entry EXISTS, not only while verified — a void is a REVERSAL and both
  // entries stand, so hiding them on void would make the page contradict its own void copy.
  const entryId = day.journalEntryId;
  const { lines, reversalId, reversalLines } = entryId
    ? await withOrgPrincipal(orgId, async (tx) => {
        const original = await journalRepo.findLinesForEntryWithAccountCodes(tx, entryId);
        const reversal = await journalRepo.findReversalOfEntry(tx, orgId, entryId);
        return {
          lines: original,
          reversalId: reversal?.id ?? null,
          reversalLines: reversal ? await journalRepo.findLinesForEntryWithAccountCodes(tx, reversal.id) : [],
        };
      })
    : { lines: [], reversalId: null, reversalLines: [] };

  // T-369 S3 (DEF-479): what this viewer may DO to the day, probed with the real `authorize()` so a
  // control renders only where it can be used (bible row 262). The domain re-checks on submit. An open
  // day is edited under `submit_sales_day`, a submitted one under `verify_sales_day`; a void needs
  // `void_sales_day`.
  const can = await withOrgPrincipal(orgId, async (tx) => {
    const probe = (capability: 'submit_sales_day' | 'verify_sales_day' | 'void_sales_day' | 'verify_own_sales_day') =>
      canDo(tx, actor, capability, { storeId: day.storeId });
    return {
      edit: await probe(day.status === 'submitted' ? 'verify_sales_day' : 'submit_sales_day'),
      void: await probe('void_sales_day'),
      verify: await probe('verify_sales_day'),
      // T-385 S3: the submitter may verify their own day only with verify_own_sales_day (super-admin). A probe of the
      // same capability the domain checks; the domain still refuses a forged post.
      ownBlocked:
        day.status === 'submitted' && day.submittedBy === actor.personId && !(await probe('verify_own_sales_day')),
    };
  });
  const unverified = day.status === 'open' || day.status === 'submitted';

  // T-487 (DEF-779): a submitted day whose month has since been closed can only be posted by an administrator, with a reason.
  // The override fields are OFFERED only to a holder of `override_period_lock` and only when the day's own date is in a CLOSED
  // month; `verifySalesDay` / `postEntry` are what enforce it.
  const canOverride = day.status === 'submitted' && can.verify ? await canOverrideClosedMonth(actor) : false;
  const closedMonth = canOverride ? closedMonthOf(await closedMonths(orgId), day.businessDate) : undefined;

  // T-401 S6 (Ian 15 Oct; A11): a WARNING, never a block - how many of this store's usage drafts dated the day BEFORE THE SALES DAY BEING VIEWED still wait for a manager.
  // Shown only to someone who can post them; the count is the domain's own read.
  const unpostedUsage = await withOrgPrincipal(orgId, async (tx) =>
    (await canDo(tx, actor, 'post_usage', { storeId: day.storeId }))
      ? unpostedUsageDraftCount(tx, actor, { storeId: day.storeId, businessDate: addDays(parseBusinessDate(day.businessDate), -1) })
      : 0,
  );

  // T-375 S3: where the figures came from. A feed day is imported (and re-imported while unverified); a typed day
  // belongs to a store that was not linked to POS when it was typed, and is the only kind that is edited by hand.
  const isFeedDay = day.source === 'pos_v1_day_feed';
  // T-531: a day derived from the POS receipts at the Z. Never typed and never re-imported: it changes only by a void and a new close.
  const isPosReceiptsDay = day.source === 'pos_receipts';
  const storeLink = await getStoreLink(orgId, day.storeId);
  // T-724: a day after the store's "Last day on v1" is not re-imported from POS (null = no end).
  const v1LastDay = storeLink?.v1LastDay ?? null;
  const feedStopped = isAfterV1LastDay(day.businessDate, v1LastDay);
  // W1: POS's package figure can exceed the day's sales; the difference is not booked. Computed from the stored
  // feed on read (no column).
  const capExcess =
    isFeedDay && day.posV1DayFeedId
      ? packageCapExcess(
          (await withOrgPrincipal(orgId, (tx) => posV1Repo.getFeedById(tx, orgId, day.posV1DayFeedId!)))?.payload,
          money(day.unliSales),
        )
      : ZERO;

  // T-375 S4 (R8): platform sales are the one thing typed on a feed day - the store's NON-remitted channels, while the
  // day is unverified. A remitted channel comes from POS and is never offered here.
  const platformChannels =
    (isFeedDay || isPosReceiptsDay) && unverified && can.edit
      ? (await withOrgPrincipal(orgId, (tx) => salesDaysRepo.listChannels(tx, orgId, day.storeId, { activeOnly: true }))).filter(
          (c) => !c.isRemittedDaily,
        )
      : [];

  // T-375 S6 (R10): a verified feed day's corrections, and whether POS has changed it since it was posted. The drift
  // is the same question the posDayFeedDrift finding asks (one repo function), so the two can never disagree.
  const corrections =
    isFeedDay
      ? await withOrgPrincipal(orgId, (tx) => posV1Repo.listCorrectionsForDay(tx, orgId, day.id))
      : [];
  // The picker pool is this store's people; the names this page cites (who created, submitted, verified, voided, posted a correction) are kept.
  const persons = await listActingPersons(orgId, day.storeId, [day.createdBy, day.submittedBy, day.verifiedBy, day.voidedBy, ...corrections.map((c) => c.postedBy)]);
  const drift =
    isFeedDay && day.status === 'verified'
      ? (await withOrgPrincipal(orgId, (tx) => posV1Repo.feedDrift(tx, orgId, day.id)))[0]
      : undefined;

  const storeName = stores.find((s) => s.id === day.storeId)?.name ?? day.storeId;

  const carry = new URLSearchParams();
  if (sp.store) carry.set('store', sp.store);

  // T-371 C4: summed and compared as Money (exact centavos), never as floats.
  const discountsTotal = add(money(day.seniorDiscount), money(day.pwdDiscount), money(day.otherDiscount), money(day.loyaltyDiscount)); // T-734: a loyalty reward (4910) is a discount
  const nonRemitted = channels.filter((c) => !c.isRemittedDaily);
  const nonRemittedTotal = add(ZERO, ...nonRemitted.map((c) => money(c.amount)));
  const isPositive = (v: string) => compare(money(v), ZERO) > 0;

  // ⭐ Only the DOCUMENT is named here. Who is acting comes from the session (T-138) — this used
  // to carry an actingPersonId, which is what made the submit/verify segregation unenforceable.
  const hiddenIds = (
    <>
      <input type="hidden" name="storeId" value={sp.store ?? ''} />
      <input type="hidden" name="salesDayId" value={day.id} />
    </>
  );

    const hasPlatformRows = channels.some((r) => platformChannels.some((c) => c.id === r.channelId));
  return (
    <Page view="detail" sectioned density="table">
      <div className="flex items-start justify-between gap-4">
        <div>
          <a data-screen-return
            href={`/sales-days?${carry.toString()}`}
            className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}
          >
            All sales days
          </a>
          <h1 className="mt-1 text-2xl font-semibold">{formatBusinessDayLong(day.businessDate)}</h1>
          <PageDescription>
            {storeName} ·{' '}
            {isFeedDay
              ? `Imported from POS at ${day.posSourcedAt ? formatBusinessDateTime(day.posSourcedAt) : 'an unknown time'}`
              : isPosReceiptsDay
                ? 'Closed on the POS (Z reading)'
                : 'Typed — store not linked to the old POS'}
          </PageDescription>
        </div>
        <div className="text-right">
          <Badge status={day.status} />
          <p className="mt-2 text-2xl font-semibold tabular-nums">{formatMoney(money(day.totalSales))}</p>
        </div>
      </div>

      <FlashBanner flash={sp} />
      <DraftSettle personId={actor.personId} storeId={day.storeId} businessDate={day.businessDate} hadError={Boolean(sp.error)} />

      {day.status !== 'verified' && day.status !== 'voided' && (
        <Banner tone="warning">
          <strong>This day&apos;s revenue is not counted yet.</strong> Nothing is posted to the ledger
          until it is verified, and no newer day can be created for this store meanwhile.
        </Banner>
      )}

      {unpostedUsage > 0 && (
        <Banner tone="warning">
          <strong>Yesterday&apos;s usage not posted.</strong> {unpostedUsage} usage {unpostedUsage === 1 ? 'draft is' : 'drafts are'} still waiting for
          a manager. Check each line against what POS says was sold, then post it. If nobody does, a draft made from POS sales is posted at
          the expected quantity at 2:00 p.m. the next day. This does not stop the day from being submitted or verified.{' '}
          <a href={`/inventory/usage?store=${day.storeId}`} className={NAV_LINK}>
            Open the usage queue
          </a>
        </Banner>
      )}

      {compare(capExcess, ZERO) > 0 && (
        <div className="rounded-lg border border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
          POS&apos;s package figure was {formatMoney(capExcess)} higher than the day&apos;s sales; the difference is not
          booked.
        </div>
      )}

      <section className="grid gap-4 md:grid-cols-2">
        <Panel title="Revenue">
          <Row label="Unlimited" value={formatMoney(money(day.unliSales))} />
          <Row label="À la carte" value={formatMoney(money(day.alaCarteSales))} />
          <Row label="Total" value={formatMoney(money(day.totalSales))} strong />
        </Panel>

        <Panel title="Tender">
          <Row label="Cash" value={formatMoney(money(day.cashCollected))} />
          <Row label="Online" value={formatMoney(money(day.onlineCollected))} />
          {isPositive(day.creditSales) && (
            <Row label="Credit / on account" value={formatMoney(money(day.creditSales))} />
          )}
          {compare(nonRemittedTotal, ZERO) > 0 && (
            <Row label="Non-remitted channels" value={formatMoney(nonRemittedTotal)} />
          )}
          <Row label="Discounts" value={formatMoney(discountsTotal)} />
          <Row label="Comps" value={formatMoney(money(day.comps))} />
          {isPositive(day.refunds) && <Row label="Refunds (POS)" value={formatMoney(money(day.refunds))} />}
          {isPositive(day.depositsApplied) && <Row label="Deposits applied (POS)" value={formatMoney(money(day.depositsApplied))} />}
          {isPositive(day.otherCharges) && (
            <Row label="Other charges" value={formatMoney(money(day.otherCharges))} />
          )}
          {/* ⭐ A float — neither revenue nor AP. Fills here, empties through payroll, and never
              reaches the P&L (bible row 135). */}
          {isPositive(day.serviceCharge) && (
            <Row label="Service charge (held for staff)" value={formatMoney(money(day.serviceCharge))} />
          )}
        </Panel>

        <Panel title="Discounts, itemised">
          {/* Separate because RR 5-2017 requires the breakout — statutory, not reporting taste. */}
          <Row label="Senior" value={formatMoney(money(day.seniorDiscount))} />
          <Row label="PWD" value={formatMoney(money(day.pwdDiscount))} />
          <Row label="Other" value={formatMoney(money(day.otherDiscount))} />
          {isPositive(day.loyaltyDiscount) && <Row label="Loyalty reward (POS)" value={formatMoney(money(day.loyaltyDiscount))} />}
        </Panel>

        <Panel title="Trail">
          <Row label="Created by" value={personName(persons, day.createdBy)} />
          <Row label="Submitted by" value={personName(persons, day.submittedBy)} />
          <Row label="Verified by" value={personName(persons, day.verifiedBy)} />
          {day.note && <Row label="Note" value={day.note} />}
          {day.status === 'voided' && (
            <>
              <Row label="Voided by" value={personName(persons, day.voidedBy)} />
              <Row label="Void reason" value={day.voidReason ?? '—'} />
            </>
          )}
        </Panel>
      </section>

      {channels.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Channels</h2>
          <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table className="w-full min-w-[520px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Channel</th>
                  <th className="px-4 py-2 font-medium">Remittance</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2">{c.channelName}</td>
                    <td className="px-4 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                      {c.isRemittedDaily ? 'reaches the till' : `settles later → ${accountLabel(c.receivableAccountCode)}`}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {/* ⭐ "confirmed no sales" is a different claim from a blank, and from a zero. */}
                      {c.noSales ? (
                        <span className="text-xs italic text-neutral-500 dark:text-neutral-400">
                          confirmed no sales
                        </span>
                      ) : (
                        formatMoney(money(c.amount))
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {entryId && (
        <section className="space-y-4">
          <div className="space-y-2">
            <h2 className="font-medium">
              Ledger entry{' '}
              <span className="font-mono text-xs text-neutral-500 dark:text-neutral-400">{entryId}</span>
            </h2>
            <LedgerTable lines={lines} />
          </div>
          {reversalId && (
            <div className="space-y-2">
              <h2 className="font-medium">
                Reversing entry{' '}
                <span className="font-mono text-xs text-neutral-500 dark:text-neutral-400">{reversalId}</span>
              </h2>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                The void posted this. <strong>Both entries stand</strong> — the ledger records what
                happened and what undid it.
              </p>
              <LedgerTable lines={reversalLines} />
            </div>
          )}
        </section>
      )}

      {isFeedDay && day.status === 'verified' && (corrections.length > 0 || drift) && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <h2 className="font-medium">Corrections</h2>
          {corrections.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-neutral-200 text-left dark:border-neutral-800">
                    <th className="px-4 py-2 font-medium">Dated</th>
                    <th className="px-4 py-2 font-medium">Reason</th>
                    <th className="px-4 py-2 font-medium">Posted by</th>
                    <th className="px-4 py-2 font-medium">Entry</th>
                  </tr>
                </thead>
                <tbody>
                  {corrections.map((c) => (
                    <tr key={c.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                      <td className="px-4 py-2">{formatBusinessDayLong(c.entryDate)}</td>
                      <td className="px-4 py-2">{c.reason}</td>
                      <td className="px-4 py-2">{personName(persons, c.postedBy)}</td>
                      <td className="px-4 py-2 font-mono text-xs text-neutral-500 dark:text-neutral-400">{c.journalEntryId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {drift && (
            <p className="text-neutral-700 dark:text-neutral-300">
              POS now reports {formatMoney(money(drift.paidNow))} paid for this day; it was {formatMoney(money(drift.paidThen))} when the
              day was posted. The ledger still holds the old figures.
            </p>
          )}
          {drift && can.verify && (
            <CheckedForm rules={SALES_DAY_CORRECTION_RULES} action={postPosCorrectionAction} className="flex flex-wrap items-end gap-4">
              {hiddenIds}
              <input type="hidden" name="feedId" value={drift.latestFeedId} />
              <Field label="Dated" rule={SALES_DAY_CORRECTION_RULES.entryDate}>
                <Input
                  type="date"
                  {...nativeAttrs(SALES_DAY_CORRECTION_RULES.entryDate)}
                  defaultValue={toBusinessDate().localeCompare(day.businessDate) < 0 ? day.businessDate : toBusinessDate()}
                />
              </Field>
              <Field label="Reason" rule={SALES_DAY_CORRECTION_RULES.reason} className="min-w-[16rem] flex-1">
                <Input {...nativeAttrs(SALES_DAY_CORRECTION_RULES.reason)} placeholder="What changed in POS?" />
              </Field>
              <SubmitButton variant="secondary">
                Post correction
              </SubmitButton>
            </CheckedForm>
          )}
        </section>
      )}

      {isFeedDay && day.status !== 'voided' && can.verify && storeLink && (
        <form action={recheckPosDayAction} className="space-y-2 text-sm">
          {hiddenIds}
          <SubmitButton variant="secondary" icon={null} title="Check POS again" aria-label="Check POS again">Check POS</SubmitButton>
          <p className="text-neutral-600 dark:text-neutral-400">
            Asks POS what it says about this day now and stores the answer. Nothing is posted by checking.
          </p>
        </form>
      )}

      {/* T-724 (was T-551): a day dated after the store's last day on v1 cannot be re-imported; say so instead of offering it. */}
      {unverified && can.edit && isFeedDay && feedStopped && v1LastDay && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{v1LastDaySentence(v1LastDay)}</p>
      )}

      {unverified && can.edit && isFeedDay && !feedStopped && (
        <form action={reimportSalesDayAction} className="space-y-2 text-sm">
          {hiddenIds}
          <SubmitButton variant="secondary" icon={null} title="Re-import from POS" aria-label="Re-import from POS">Re-import</SubmitButton>
          <p className="text-neutral-600 dark:text-neutral-400">
            Brings in whatever POS says now. Platform sales you entered stay as they are.
          </p>
        </form>
      )}

      {unverified && can.edit && !isFeedDay && !isPosReceiptsDay && !storeLink && (
        <div>
          <a
            href={`/sales-days/${day.id}/edit?${carry.toString()}`}
            className="inline-flex min-h-11 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
          >
            Edit this day
          </a>
        </div>
      )}

      {unverified && can.edit && (
        <EditableRecord
          action={editSalesDayAction}
          label="note"
          editText="Edit note"
          hidden={{ storeId: sp.store ?? '', salesDayId: day.id, noteOnly: '1' }}
          typed={typedFor(sp, SALES_DAY_NOTE_EDIT, day.id, actor.personId)}
          rules={SALES_DAY_EDIT_RULES}
        >
          <FormGrid>
            <Field label="Note" rule={SALES_DAY_EDIT_RULES.note}>
              <Textarea {...nativeAttrs(SALES_DAY_EDIT_RULES.note)} defaultValue={day.note ?? ''} rows={2} className="w-full" />
            </Field>
          </FormGrid>
        </EditableRecord>
      )}

      {platformChannels.length > 0 && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <h2 className="font-medium">Platform sales</h2>
          <p className="text-neutral-600 dark:text-neutral-400">
            Orders that were not rung through POS. They are added to this day when it is verified. Leave a box blank for
            none, or tick &quot;no sales&quot; to confirm there were none.
          </p>
          {(() => {
            // T-504 (one Save): the Platform boxes are part of the day's ONE save. `platform=1` tells the action to read the boxes as
            // platform rows; the domain writes them in the same transaction as everything else the edit carries.
            const facts = { channels: platformChannels.map((c) => ({ id: c.id, name: c.name })) };
            const platformFields = (
              <>
                <DraftMemory personId={actor.personId} storeId={day.storeId} businessDate={day.businessDate} />
                <FormGrid>
                  {platformChannels.map((c) => {
                    const row = channels.find((r) => r.channelId === c.id);
                    return (
                      <div key={c.id} className="min-w-0 space-y-1">
                        <label htmlFor={`channel_${c.id}`} className="block">
                          {c.name}
                        </label>
                        <Input
                          id={`channel_${c.id}`}
                          name={`channel_${c.id}`}
                          inputMode="decimal"
                          defaultValue={row && !row.noSales ? row.amount : ''}
                          className="w-full text-right tabular-nums"
                        />
                        <span className="text-neutral-600 dark:text-neutral-400">
                          <SwitchField name={`nosales_${c.id}`} defaultOn={row?.noSales ?? false} label={`No sales: ${c.name}`} text="No sales" />
                        </span>
                      </div>
                    );
                  })}
                </FormGrid>
                <RuleCheck id="salesDay.channels.tickedOrTyped" facts={facts} />
                <RuleCheck id="salesDay.channels.blankHint" facts={facts} />
              </>
            );
            return hasPlatformRows ? (
              <EditableRecord
                key={platformChannels.map((c) => { const r = channels.find((x) => x.channelId === c.id); return `${c.id}:${r?.amount ?? ''}:${r?.noSales ? 1 : 0}`; }).join('|')}
                action={editSalesDayAction}
                label="platform sales"
                hidden={{ storeId: sp.store ?? '', salesDayId: day.id, platform: '1' }}
                typed={typedFor(sp, PLATFORM_SALES_EDIT, day.id, actor.personId)}
                rules={SALES_DAY_EDIT_RULES}
              >
                {platformFields}
              </EditableRecord>
            ) : (
              <CheckedForm rules={SALES_DAY_EDIT_RULES} action={editSalesDayAction} className="space-y-4">
                <input type="hidden" name="storeId" value={sp.store ?? ''} />
                <input type="hidden" name="salesDayId" value={day.id} />
                <input type="hidden" name="platform" value="1" />
                {platformFields}
                <SubmitButton variant="primary">
                  Save
                </SubmitButton>
              </CheckedForm>
            );
          })()}
        </section>
      )}

      {isPosReceiptsDay && day.status !== 'voided' && can.void && (
        <p className="rounded-lg border border-surface-border p-4 text-sm text-neutral-700 dark:text-neutral-300">
          A sales day from the POS can&apos;t be voided. Correct it with a refund or a platform correction.
        </p>
      )}

      {unverified && !isPosReceiptsDay && can.void && (
        <CheckedForm rules={SALES_DAY_VOID_RULES} action={voidSalesDayAction} className="space-y-4 rounded-lg border border-danger p-4 text-sm">
          {hiddenIds}
          <h2 className="font-medium text-danger">Withdraw this unverified day</h2>
          <p className="text-neutral-600 dark:text-neutral-400">
            Nothing was posted for this day, so <strong>nothing is reversed</strong> — it is simply
            taken off the books. Anything else attached to it (recorded wastage, a
            counted handover) has to be undone first. A reason is required. A manager can enter this
            date again afterwards.
          </p>
          <div className="flex flex-wrap gap-2">
            <Field label={<span className="sr-only">Reason</span>} rule={SALES_DAY_VOID_RULES.reason} className="min-w-[12rem] flex-1">
              <Input {...nativeAttrs(SALES_DAY_VOID_RULES.reason)} placeholder="Why is this being withdrawn?" />
            </Field>
            <ConfirmDestructive
              tier="confirm"
              showLabel
              label="Withdraw day"
              consequence="Takes this unverified day off the books. Nothing was posted, so nothing is reversed. A manager can enter this date again afterwards."
            />
          </div>
        </CheckedForm>
      )}

      {day.status === 'verified' && !isPosReceiptsDay && can.void && (
        <CheckedForm rules={SALES_DAY_VOID_RULES} action={voidSalesDayAction} className="space-y-4 rounded-lg border border-danger p-4 text-sm">
          {hiddenIds}
          <h2 className="font-medium text-danger">Void (reverses the posting)</h2>
          <p className="text-neutral-600 dark:text-neutral-400">
            A verified day is voided by <strong>reversing</strong> its entry — the original stays
            visible and both sides remain in the ledger. A reason is required.
          </p>
          <div className="flex flex-wrap gap-2">
            <Field label={<span className="sr-only">Reason</span>} rule={SALES_DAY_VOID_RULES.reason} className="min-w-[12rem] flex-1">
              <Input {...nativeAttrs(SALES_DAY_VOID_RULES.reason)} placeholder="Why is this being voided?" />
            </Field>
            <ConfirmDestructive
              tier="admin-pin"
              label="Void sales day"
              shortLabel="Void"
              showLabel
              consequence="Reverses this verified day's posting. An administrator must approve with their own PIN."
            />
          </div>
        </CheckedForm>
      )}
      {/* busiest-first: exempt (Ian 10 Dec: action at the bottom so the day is read before posting) */}
      <section className="grid gap-4 md:grid-cols-2">
        {day.status === 'open' && (
          <form action={submitSalesDayAction} className="space-y-4 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
            {hiddenIds}
            <DraftMark personId={actor.personId} storeId={day.storeId} businessDate={day.businessDate} />
            <h2 className="font-medium">Submit</h2>
            <p className="text-neutral-600 dark:text-neutral-400">
              Hands the day on for checking. <strong>Its revenue is still not counted.</strong> Submitting
              is not verifying.
            </p>
            <p className="text-neutral-600 dark:text-neutral-400">
              Verify &amp; post comes after this, on the submitted day.
            </p>
            <SubmitButton variant="primary">
              Submit
            </SubmitButton>
          </form>
        )}

        {day.status === 'submitted' && can.verify && can.ownBlocked && (
          <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
            <h2 className="font-medium">Verification</h2>
            <p className="mt-1 text-neutral-600 dark:text-neutral-400">You submitted this day, so someone else has to verify it.</p>
          </div>
        )}

        {day.status === 'submitted' && can.verify && !can.ownBlocked && (
          <form action={verifySalesDayAction} className="flex flex-col justify-between gap-4 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
            {hiddenIds}
            <div>
              <h2 className="font-medium">Verify &amp; post</h2>
              <p className="mt-1 text-neutral-600 dark:text-neutral-400">
                <strong>This is what counts the revenue.</strong> The entry is dated{' '}
                {formatBusinessDayLong(day.businessDate)}, not today.
              </p>
            </div>
            {closedMonth && (
              <>
                <input type="hidden" name="salesDayDate" value={day.businessDate} />
                <ClosedMonthOverride closedMonths={[closedMonth]} dateFieldName="salesDayDate" initialDate={day.businessDate} />
              </>
            )}
            <SubmitButton variant="primary">
              Verify &amp; post
            </SubmitButton>
          </form>
        )}
      </section>

    </Page>
  );
}

type EntryLine = Awaited<ReturnType<typeof journalRepo.findLinesForEntryWithAccountCodes>>[number];

function LedgerTable({ lines }: { lines: EntryLine[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
            <th className="px-4 py-2 font-medium">#</th>
            <th className="px-4 py-2 font-medium">Account</th>
            <th className="px-4 py-2 font-medium">Party</th>
            <th className="px-4 py-2 text-right font-medium">Debit</th>
            <th className="px-4 py-2 text-right font-medium">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.lineNo} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
              <td className="px-4 py-2 text-neutral-500 dark:text-neutral-400">{l.lineNo}</td>
              <td className="px-4 py-2">{accountCodeAndName(l.accountCode)}</td>
              <td className="px-4 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                {l.partyType ? `${l.partyType}:${l.partyId}` : '—'}
              </td>
              {/* Blank, not ₱0.00 — compared numerically because Postgres returns "0.00". */}
              <td className="px-4 py-2 text-right tabular-nums">
                {Number(l.debit) === 0 ? '' : formatMoney(money(l.debit))}
              </td>
              <td className="px-4 py-2 text-right tabular-nums">
                {Number(l.credit) === 0 ? '' : formatMoney(money(l.credit))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      <h2 className="mb-2 font-medium">{title}</h2>
      <dl className="space-y-2">{children}</dl>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? 'border-t border-neutral-200 pt-2 font-medium dark:border-neutral-800' : ''}`}>
      <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </div>
  );
}

function Field({ label, rule, className, children }: { label: React.ReactNode; rule: FieldRule; className?: string; children: React.ReactNode }) {
  // T-440: the label keeps its look; the live helper line sits OUTSIDE it (never part of the accessible name).
  return (
    <div className={className}>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</span>
        {children}
      </label>
      <FieldCheck rule={rule} />
    </div>
  );
}
