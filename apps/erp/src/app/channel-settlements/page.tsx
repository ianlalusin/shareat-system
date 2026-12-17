// busiest-first: exempt (field grid, not a split of cards). (T-683)
import { accountLabel } from '@/lib/account-label';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { authorize, heldCapabilities, can } from '@shareat/auth';
import { auditLogRepo } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { add, compare, money, ZERO } from '@shareat/core/money';
import Link from 'next/link';
import { requirePageAccess } from '../../lib/page-access';
import {
  setPayoutDestinationAction,
  voidSettlementAction,
} from './actions';
import {
  listActiveLoans,
  listChannels,
  listDestinationAccounts,
  listRecentSettlements,
  listWaitingDays,
  peso,
  withOrgPrincipal,
} from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { redirectWithFlash, withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { PAYOUT_DESTINATION_EDIT } from './typed-forms';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { CHANNEL_PAYOUT_DESTINATION_RULES, CHANNEL_SETTLEMENT_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { ConfirmDestructive, Field, FlashBanner, LinkRow, NumTd, RowLink, Select, Table, Td, Th } from '@/components/ui';

export const metadata = { title: 'Channel settlements — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  /** Only read to redirect an old link to `/record` (T-544); never for the banner (T-350 S4 / G4: the two collided when both used `channel`). */
  channel?: string;
  day?: string;
  /** T-350 S4 (G4) / S5 — which channel a payout-destination save was about. The ONLY thing the
   *  redirect says; everything else (was it a first set, a change, a no-op?) is derived from the
   *  audit row, never carried in the URL (T-350 S5). */
  changedChannel?: string;
}

const OK_MESSAGE: Record<string, string> = {
  posted: 'Settlement posted. The receivable it cleared is gone from the list above.',
  voided: 'Settlement reversed — every leg, including the receivable, is back where it was.',
  // T-350 S5 — no `destination` entry, on purpose. `?ok=destination` alone (or with a
  // `changedChannel` that fails verification) shows NO banner; there is no generic fallback text
  // to fall back to any more (S4's `same=1`/`changed=1` re-created the same "URL says so" hole
  // one branch over — S5's fix is that the URL says NOTHING about what happened).
};

export default async function ChannelSettlementsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  // T-544: recording is its own page now. Old bookmarks and `PlatformAgingSection`'s `?channel=` land here, so send them on with the same
  // query. Before `withFlash`, so a flash cookie waiting for this page is not spent on a redirect.
  const raw = await searchParams;
  if (raw.channel !== undefined || raw.day !== undefined) {
    return await redirectWithFlash('/channel-settlements/record', {
      ...(raw.channel !== undefined ? { channel: raw.channel } : {}),
      ...(raw.day !== undefined ? { day: raw.day } : {}),
    });
  }
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/channel-settlements');
  if (refusal) return refusal;

  const [channels, waiting, settlements, loans, accounts] = await Promise.all([
    listChannels(actor.orgId),
    listWaitingDays(actor.orgId),
    listRecentSettlements(actor.orgId),
    listActiveLoans(actor.orgId),
    listDestinationAccounts(actor.orgId),
  ]);
  // T-350 (DEF-477). Ian, 2026-09-28: admin only — gates both the unwired panel's form and the
  // wired card's Change control. `authorize()` in the domain is the real gate; this decides what
  // renders, PER CHANNEL AT ITS OWN STORE (T-350 S2 / F2 — `heldCapabilities` alone is store-blind
  // by design, per its own JSDoc, so it cannot answer "at store Y"). `heldCapabilities` is still
  // the cheap org-wide pre-check; a per-store `authorize()` call, its own real gate, narrows that
  // down per store — the same "throw → value" idiom `admin/stores/lib.ts`'s `storeDetail` already
  // uses, not a new auth helper.
  const distinctStoreIds = [...new Set(channels.map((c) => c.storeId))];
  const canSetChannelPayoutByStore = await withOrgPrincipal(actor.orgId, async (tx) => {
    const held = await heldCapabilities(tx, actor);
    if (!held.has('set_channel_payout')) return new Set<string>();
    const ok = new Set<string>();
    for (const storeId of distinctStoreIds) {
      if (await can(tx, actor, 'set_channel_payout', { storeId })) ok.add(storeId);
    }
    return ok;
  });
  const canSetChannelPayoutAt = (storeId: string) => canSetChannelPayoutByStore.has(storeId);

  // T-350 S5 — the payout banner is derived ONLY from the audit row, never from anything the URL
  // claims. The redirect after a save carries just `changedChannel=<id>`; whether that was a first
  // set, a change, or a same-account no-op (which writes no row at all) is read back here from the
  // channel's latest `set_channel_payout` row — viewer is the actor, under 10 minutes old, this
  // org, AND `changedChannel` must name a channel this page actually listed (a review finding: an
  // id for a channel nobody listed used to fall through to the first-set sentence). No qualifying
  // row (nothing written, an unlisted/forged/stale id, someone else's change, or a failed read)
  // shows NO banner; there is no generic fallback sentence to fall back to.
  let payoutBannerMessage: string | undefined;
  if (sp.ok === 'destination' && sp.changedChannel && channels.some((c) => c.id === sp.changedChannel)) {
    const changedChannelId = sp.changedChannel;
    try {
      const entry = await withOrgPrincipal(actor.orgId, (tx) =>
        auditLogRepo.latestForEntity(tx, actor.orgId, {
          entity: 'sales_channels',
          entityId: changedChannelId,
          action: 'set_channel_payout',
        }),
      );
      const TEN_MINUTES_MS = 10 * 60 * 1000;
      const fresh =
        entry !== undefined &&
        entry.actorPersonId === actor.personId &&
        Date.now() - entry.occurredAt.getTime() < TEN_MINUTES_MS;
      if (fresh) {
        const after = entry.after as { moneyAccountName?: string } | null;
        const before = entry.before as { moneyAccountId?: string | null } | null;
        const afterName = after?.moneyAccountName ?? 'the new account';
        payoutBannerMessage =
          before?.moneyAccountId == null
            ? `Payout account set. ${afterName} is where this channel's settlements bank.`
            : `Payout account changed. New settlements bank into ${afterName}.`;
      }
    } catch (err) {
      // A failed READ must not fall back to anything else — that would re-create the exact
      // unverified claim S5 exists to remove, just moved from a query param to a caught exception.
      // No banner, logged once, and the page still renders (bible §7's "loud, never silent" is for
      // the log, not for taking the whole page down over a banner).
      logger.warn({ err }, 'channel-settlements: could not verify the payout-change banner against audit_log');
    }
  }

  const okMessage = payoutBannerMessage ?? (sp.ok ? OK_MESSAGE[sp.ok] : undefined);

  const today = toBusinessDate();
  const unwired = channels.filter((c) => !c.destinationMoneyAccountId && c.isActive);
  // T-371 — re-minted, never `Number()`: a malformed balance throws here instead of summing to NaN.
  const owed = add(ZERO, ...channels.map((c) => money(c.outstanding)));
  const oldest = waiting.reduce((max, d) => Math.max(max, d.ageDays), 0);

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Channel settlements</h1>
        <PageDescription>
          Foodpanda and Grab sell today and pay days later. Record here what each platform paid: its
          gross, every deduction it made, and what actually reached the bank.
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />
      {okMessage && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
          {okMessage}
        </div>
      )}

      {/* ── ⛔ The configuration that makes everything else impossible ────────────────── */}
      {unwired.length > 0 && (
        <section className="space-y-4 rounded-lg border border-warning bg-warning-soft p-4">
          <div className="text-sm text-warning-ink">
            <strong className="font-medium">
              {unwired.length === 1 ? 'One channel has' : `${unwired.length} channels have`} nowhere
              to bank a payout.
            </strong>{' '}
            A settlement is paid into one account, so it cannot be recorded until that account is
            named. Pick the store&apos;s own wallet here. Money reaching another store&apos;s account
            is a transfer, not a setting.
          </div>
          <div className="space-y-2">
            {unwired.map((c) =>
              canSetChannelPayoutAt(c.storeId) ? (
                <CheckedForm
                  key={c.id}
                  rules={CHANNEL_PAYOUT_DESTINATION_RULES}
                  action={setPayoutDestinationAction}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input type="hidden" name="channelId" value={c.id} />
                  <span className="min-w-40 text-sm font-medium text-warning-ink">
                    {c.storeName} — {c.name}
                  </span>
                  <Field label="Payout account" rule={CHANNEL_PAYOUT_DESTINATION_RULES.moneyAccountId}>
                    <Select {...nativeAttrs(CHANNEL_PAYOUT_DESTINATION_RULES.moneyAccountId)} defaultValue="">
                      <option value="" disabled>
                        Choose an account…
                      </option>
                      {accounts
                        .filter((a) => a.storeId === c.storeId)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.custodian} · {accountLabel(a.glAccountCode)})
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <SubmitButton variant="secondary">
                    Save
                  </SubmitButton>
                </CheckedForm>
              ) : (
                // T-350: a non-holder sees the channel named, but no picker — an admin has to do this.
                <div
                  key={c.id}
                  className="flex flex-wrap items-center gap-2 text-sm text-warning-ink"
                >
                  <span className="min-w-40 font-medium">
                    {c.storeName} — {c.name}
                  </span>
                  <span className="text-xs text-warning-ink">
                    An admin must set it.
                  </span>
                </div>
              ),
            )}
          </div>
        </section>
      )}

      {/* ── What the platforms owe us ────────────────────────────────────────────────── */}
      <section className="space-y-2">
        <h2 className="font-medium">What the platforms owe us</h2>
        {channels.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            No platform owes us anything yet.
          </p>
        ) : (
          <>
            <Table
              label="What the platforms owe us"
              card={{ title: 'Channel', subtitle: 'Store', keys: ['Payout account', 'Owed'] }}
            >
              <thead>
                <tr>
                  <Th>Channel</Th>
                  <Th>Store</Th>
                  <Th>Payout account</Th>
                  <Th numeric>Owed</Th>
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => {
                  const storeAccounts = accounts.filter((a) => a.storeId === c.storeId);
                  // T-350 S2 (F1) — `accounts` is active-only (`listDestinationAccounts`), so a
                  // retired current account is absent from it. Naming it here, and never
                  // pre-selecting a real option for it, is what stops Save silently repointing
                  // to whichever account happens to render first.
                  const currentRetired =
                    c.destinationMoneyAccountId !== null &&
                    !storeAccounts.some((a) => a.id === c.destinationMoneyAccountId);
                  return (
                    <tr key={c.id}>
                      <Td className="font-medium">{c.name}</Td>
                      <Td>{c.storeCode}</Td>
                      <Td>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="text-muted">
                            {c.destinationAccountName ?? 'no payout account'}
                            {currentRetired && ' (retired)'}
                            {!c.isActive && ' · retired'}
                          </span>
                          {c.destinationMoneyAccountId && canSetChannelPayoutAt(c.storeId) && (
                            <div>
                              {storeAccounts.length === 0 ? (
                                // T-350 S2 (F6) — nothing to pick, so no picker is offered as if
                                // choosable. Same sentinel idiom as the unwired panel's own gaps.
                                <span className="text-xs text-muted">
                                  No active account at this store to change into.
                                </span>
                              ) : (
                                <EditableRecord
                                  action={setPayoutDestinationAction}
                                  label={`${c.name} payout account`}
                                  size="sm"
                                  hidden={{ channelId: c.id }}
                                  typed={typedFor(sp, PAYOUT_DESTINATION_EDIT, c.id, actor.personId)}
                                  rules={CHANNEL_PAYOUT_DESTINATION_RULES}
                                >
                                  <Field label="Payout account" rule={CHANNEL_PAYOUT_DESTINATION_RULES.moneyAccountId}>
                                    <Select
                                      {...nativeAttrs(CHANNEL_PAYOUT_DESTINATION_RULES.moneyAccountId)}
                                      defaultValue={currentRetired ? '' : c.destinationMoneyAccountId}
                                      className="w-full"
                                    >
                                      {currentRetired && (
                                        <option value="" disabled>
                                          — choose the new account —
                                        </option>
                                      )}
                                      {storeAccounts.map((a) => (
                                        <option key={a.id} value={a.id}>
                                          {a.name} ({a.custodian})
                                        </option>
                                      ))}
                                    </Select>
                                  </Field>
                                </EditableRecord>
                              )}
                            </div>
                          )}
                        </div>
                      </Td>
                      <NumTd
                        className={`font-mono ${
                          compare(money(c.outstanding), ZERO) < 0 ? 'text-warning-ink' : ''
                        }`}
                      >
                        {peso(c.outstanding)}
                      </NumTd>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              {peso(owed)} outstanding across every channel. A negative would mean more was settled
              than was ever owed.
            </p>
          </>
        )}
      </section>

      {/* ── The queue ────────────────────────────────────────────────────────────────── */}
      <section className="space-y-2">
        <h2 className="font-medium">Days waiting to be settled</h2>
        {waiting.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Nothing waiting. Only a <strong>verified</strong> sales day appears here.
          </p>
        ) : (
          <>
            <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
              <table aria-label="Days to settle" className="w-full min-w-[640px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                    <th className="px-2 py-2 font-medium">Day</th>
                    <th className="px-2 py-2 font-medium">Store</th>
                    <th className="px-2 py-2 font-medium">Channel</th>
                    <th className="px-2 py-2 text-right font-medium">Reported</th>
                    <th className="px-2 py-2 text-right font-medium">Waiting</th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {waiting.map((d) => (
                    <LinkRow
                      key={`${d.salesDayId}:${d.channelId}`}
                      className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                    >
                      <td className="px-2 py-2 whitespace-nowrap">{formatBusinessDayLong(d.businessDate)}</td>
                      <td className="px-2 py-2">{d.storeName}</td>
                      <td className="px-2 py-2">{d.channelName}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">
                        {peso(d.reportedAmount)}
                      </td>
                      {/* ⭐ Age, not only amount — ₱200 waiting 40 days is a worse finding than
                          ₱9,000 waiting since yesterday (bible row 147). */}
                      <td
                        className={`px-2 py-2 text-right tabular-nums ${
                          d.ageDays >= 14 ? 'font-medium text-warning-ink' : ''
                        }`}
                      >
                        {d.ageDays}d
                      </td>
                      <td className="px-2 py-2 text-right">
                        <RowLink
                          href={`/channel-settlements/record?channel=${d.channelId}&day=${d.salesDayId}`}
                          className="inline-flex min-h-11 items-center rounded-[12px] border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas"
                        >
                          Settle
                        </RowLink>
                      </td>
                    </LinkRow>
                  ))}
                </tbody>
              </table>
            </div>
            {oldest >= 14 && (
              <p className="text-xs text-warning-ink">
                The oldest is {oldest} days old. A platform receivable that keeps ageing is either a
                payout nobody recorded or money that never arrived — both are worth chasing before
                the month closes.
              </p>
            )}
          </>
        )}
      </section>

      {/* ── Record one ───────────────────────────────────────────────────────────────── */}
      <div className="flex justify-end">
        <Link
          href="/channel-settlements/record"
          className="inline-flex min-h-11 items-center rounded-[12px] border border-transparent bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover"
        >
          + Record settlement
        </Link>
      </div>

      {/* ── History ──────────────────────────────────────────────────────────────────── */}
      {settlements.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Recent settlements</h2>
          {/* T-740 R6: compact. Day over its settled date, channel over its reference, deductions over the loan taken from them; one line a row, the void button in the row. */}
          <Table label="Recent settlements" dense>
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Channel</Th>
                <Th numeric>Cleared</Th>
                <Th numeric>Deductions</Th>
                <Th numeric>Variance</Th>
                <Th numeric>Banked</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {settlements.map((s) => (
                <tr key={s.id} className={s.status === 'voided' ? 'opacity-50' : ''}>
                  <Td className="whitespace-nowrap">
                    {formatBusinessDayLong(s.businessDate)}
                    <div className="text-xs text-muted">settled {formatBusinessDayLong(s.settledOn)}</div>
                  </Td>
                  <Td>
                    {s.storeName} — {s.channelName}
                    {s.status === 'voided' && <span className="ml-2 border border-surface-border px-1 text-xs font-medium text-muted">Voided</span>}
                    {(s.reference || s.voidReason) && <div className="text-xs text-muted">{[s.reference, s.voidReason].filter(Boolean).join(' · ')}</div>}
                  </Td>
                  <NumTd className="font-mono">{peso(s.outstandingCleared)}</NumTd>
                  <NumTd className="font-mono">
                    {peso(s.feesTotal)}
                    {Number(s.loanDeduction) !== 0 && <div className="text-xs text-muted">loan {peso(s.loanDeduction)}</div>}
                  </NumTd>
                  <NumTd className="font-mono">
                    {Number(s.variance) !== 0 ? (
                      <span className="text-warning-ink">−{peso(s.variance)}</span>
                    ) : Number(s.settlementGain) !== 0 ? (
                      <span className="text-success">+{peso(s.settlementGain)}</span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </NumTd>
                  <NumTd className="font-mono">{peso(s.netDeposited)}</NumTd>
                  <Td className="text-right">
                    {s.status === 'posted' && (
                      <CheckedForm rules={CHANNEL_SETTLEMENT_VOID_RULES} action={voidSettlementAction} className="flex justify-end">
                        <input type="hidden" name="settlementId" value={s.id} />
                        {/* T-740: the page shows only the button; the reason is asked inside the confirm modal and the server still refuses a void without one. */}
                        <ConfirmDestructive
                          tier="admin-pin"
                          shortLabel="Void"
                          label="Void settlement"
                          consequence="Reverses this settlement. An administrator must approve with their own PIN."
                          reason={{ rule: CHANNEL_SETTLEMENT_VOID_RULES.reason }}
                        />
                      </CheckedForm>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Voiding cancels a settlement and puts the amount back on what the platform owes. To correct
            one, void it and record it again.
          </p>
        </section>
      )}
    </Page>
  );
}
