import { formatMoney, money } from '@shareat/core/money';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { storeListScope } from '@/lib/store-scope';
import { SchedulerStatus } from '../../components/scheduler-status';
import { runDepreciationAction } from './actions';
import {
  CATEGORY_LABEL,
  INTERVAL_LABEL,
  currentPeriod,
  listRegister,
  listStores,
  readPolicyForDisplay,
} from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { Badge, Banner, Button, ConfirmDestructive, FlashBanner, LinkRow, RowLink, Select, Input, EmptyState } from '@/components/ui';

export const metadata = { title: 'Fixed assets — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  status?: string;
  review?: string;
  error?: string;
  ran?: string;
  failed?: string;
}

export default async function FixedAssetsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);

  // ⭐ The org comes from the SESSION, not the URL — the same rule every screen built after
  // T-138 follows, and the one the two reports pages still do not (DEF-064).
  // T-771 S3: the store is the top bar's (`?store=` wins for one load); the route gate is inside `storeListScope`.
  const scope = await storeListScope('/fixed-assets', sp.store);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if ('refusal' in scope) return scope.refusal;
  const { actor } = scope;
  const stores = await listStores(actor.orgId);

  const storeId = scope.storeId;
  const status =
    sp.status === 'active' || sp.status === 'disposed' || sp.status === 'pending_valuation'
      ? sp.status
      : undefined;
  const needsReviewOnly = sp.review === '1';

  const [rows, policy, may] = await Promise.all([
    listRegister(actor.orgId, { storeId, status, needsReviewOnly }),
    readPolicyForDisplay(actor.orgId),
    actionsAllowed(actor, ['fixed-assets/actions.ts:createAssetAction', 'fixed-assets/actions.ts:runDepreciationAction']),
  ]);
  const storeById = new Map(stores.map((s) => [s.id, s]));

  const carry = new URLSearchParams();
  if (storeId) carry.set('store', storeId);

  const reviewCount = rows.filter((r) => r.needsReview).length;
  const totalCost = rows.reduce((a, r) => a + Number(r.cost ?? 0), 0);
  const totalAccumulated = rows.reduce((a, r) => a + Number(r.accumulated), 0);
  const totalBook = rows.reduce((a, r) => a + Number(r.bookValue), 0);
  // T-346 S2 (DEF-427), §3.6 — held assets sit on the books at cost, depreciating nothing, so
  // their cost is worth calling out as its own group rather than blending into the grand total.
  const heldRows = rows.filter((r) => r.status === 'active' && r.inServiceOn === null);
  const heldCost = heldRows.reduce((a, r) => a + Number(r.cost ?? 0), 0);

  return (
    <Page density="table">
      <PageHeader title="Fixed assets" description={<>
            Everything the business owns that lasts: what it cost and what it is worth now.
          </>} actions={may['fixed-assets/actions.ts:createAssetAction'] ? (
          <a
            href={`/fixed-assets/new?${carry.toString()}`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
          >
            Add asset
          </a>
        ) : undefined} />

      <FlashBanner flash={sp} />
      {/* ⚠️ A run that failed must not LOOK like a run that worked. The first version of this
          banner was always green, and the message "1 failed: ... no fiscal period covers
          2026-06-30" was rendered in success colours — which is the precise shade of reporting
          that let v1's two dead months go unnoticed. */}
      {sp.ran &&
        (Number(sp.failed ?? '0') > 0 ? (
          <Banner tone="warning">
            <strong className="font-medium">Depreciation run finished with failures.</strong>{' '}
            {sp.ran}
          </Banner>
        ) : (
          <Banner tone="success">Depreciation run: {sp.ran}</Banner>
        ))}

      {/* ⭐ Is anybody keeping these books? Reads scheduler_runs, not the ledger — a run that
          posts nothing looks exactly like a run that never happened. This is the surface that
          would have caught DEF-044 on day one (T-140). */}
      <SchedulerStatus orgId={actor.orgId} job="depreciation" label="Depreciation" meanwhile="Until it is switched on, press Run depreciation each month." />

      {reviewCount > 0 && !needsReviewOnly && (
        <Banner tone="warning">
          <strong className="font-medium">
            {reviewCount} asset{reviewCount === 1 ? '' : 's'} still carry default terms nobody has
            confirmed.
          </strong>{' '}
          They were added automatically from an expense, so their life and scrap value are a
          guess.{' '}
          <a
            href={`/fixed-assets?${new URLSearchParams({ ...Object.fromEntries(carry), review: '1' }).toString()}`}
            className="underline hover:no-underline"
          >
            Review them
          </a>
        </Banner>
      )}

      {/* ⭐ The run. Safe to press twice — every period is idempotent on (asset, period), so a
          second press posts nothing and a missed month is caught up by pressing it again. That is
          the whole DEF-044 answer, and the button says so because a user who believes it is safe
          is a user who runs it. */}
      <ActionGate allowed={may['fixed-assets/actions.ts:runDepreciationAction']}>
        <form
          action={runDepreciationAction}
          className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900"
        >
          <input type="hidden" name="filterStore" value={storeId ?? ''} />
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Run depreciation through
            </span>
            <Input type="month" name="through" defaultValue={currentPeriod()} />
          </label>
          <ConfirmDestructive
            tier="confirm"
            quiet
            label="Run depreciation"
            consequence="Posts depreciation for every asset up to the month you chose. Months already posted are skipped."
          />
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Safe to run more than once — periods already posted are skipped, and a month that was
            missed is caught up by running it again.
          </p>
        </form>
      </ActionGate>

      <form
        method="GET"
        action="/fixed-assets"
        className="flex flex-wrap items-end gap-4 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm dark:border-neutral-800 dark:bg-neutral-900"
      >
        <Picker
          name="status"
          label="Status"
          value={status ?? ''}
          options={[
            { v: '', t: 'All' },
            { v: 'active', t: 'Active' },
            { v: 'disposed', t: 'Disposed' },
            { v: 'pending_valuation', t: 'Pending valuation' },
          ]}
        />
        <Picker
          name="review"
          label="Review"
          value={needsReviewOnly ? '1' : ''}
          options={[
            { v: '', t: 'All' },
            { v: '1', t: 'Needs review' },
          ]}
        />
        <Button type="submit" variant="primary">
          Apply
        </Button>
      </form>

      {rows.length === 0 ? (
        <EmptyState size="sm" illustration="magnifier" title="No assets match this filter." />
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full min-w-[860px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-2 py-2 font-medium">Asset</th>
                <th className="px-2 py-2 font-medium">Category</th>
                <th className="px-2 py-2 font-medium">Store</th>
                <th className="px-2 py-2 font-medium">Acquired</th>
                <th className="px-2 py-2 text-right font-medium">Cost</th>
                <th className="px-2 py-2 text-right font-medium">Accumulated</th>
                <th className="px-2 py-2 text-right font-medium">Book value</th>
                <th className="px-2 py-2 font-medium">Life</th>
                <th className="px-2 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <LinkRow
                  key={r.id}
                  className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                >
                  <td className="px-2 py-2">
                    <RowLink href={`/fixed-assets/${r.id}?${carry.toString()}`}>
                      {r.name}
                    </RowLink>
                    {r.needsReview && <Badge tone="warning" label="Needs review" className="ml-2" />}
                    {r.status === 'active' && r.inServiceOn === null && (
                      <Badge tone="warning" label="Not yet in service" className="ml-2" />
                    )}
                  </td>
                  <td className="px-2 py-2">{CATEGORY_LABEL[r.category] ?? r.category}</td>
                  <td className="px-2 py-2">{storeById.get(r.storeId)?.code ?? '—'}</td>
                  <td className="px-2 py-2 text-xs">{r.acquiredOn ? formatBusinessDayLong(r.acquiredOn) : '—'}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {r.cost ? formatMoney(money(r.cost)) : '—'}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-neutral-600 dark:text-neutral-400">
                    {formatMoney(money(r.accumulated))}
                  </td>
                  <td className="px-2 py-2 text-right font-medium tabular-nums">
                    {formatMoney(money(r.bookValue))}
                  </td>
                  <td className="px-2 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                    {r.usefulLifeMonths} mo · {INTERVAL_LABEL[r.interval] ?? r.interval}
                  </td>
                  <td className="px-2 py-2">
                    <Badge status={r.status} />
                  </td>
                </LinkRow>
              ))}
            </tbody>
            <tfoot>
              {heldRows.length > 0 && (
                <tr className="border-t border-neutral-200 bg-warning-soft text-warning-ink dark:border-neutral-800">
                  <td className="px-2 py-2" colSpan={4}>
                    Not yet in service — {heldRows.length} asset{heldRows.length === 1 ? '' : 's'}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {formatMoney(money(heldCost.toFixed(2)))}
                  </td>
                  <td className="px-2 py-2" colSpan={4} />
                </tr>
              )}
              <tr className="border-t border-neutral-200 bg-neutral-50 font-medium dark:border-neutral-800 dark:bg-neutral-900">
                <td className="px-2 py-2" colSpan={4}>
                  {rows.length} asset{rows.length === 1 ? '' : 's'}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {formatMoney(money(totalCost.toFixed(2)))}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {formatMoney(money(totalAccumulated.toFixed(2)))}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {formatMoney(money(totalBook.toFixed(2)))}
                </td>
                <td className="px-2 py-2" colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        Today is {formatBusinessDayLong(toBusinessDate())}. A purchase of{' '}
        {policy ? formatMoney(money(policy.capitalizationThreshold)) : '₱5,000.00 (the standard amount)'} or more
        is recorded as an asset.
      </p>
    </Page>
  );
}

function Picker({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value: string;
  options: { v: string; t: string }[];
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</span>
      <Select name={name} defaultValue={value}>
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.t}
          </option>
        ))}
      </Select>
    </label>
  );
}
