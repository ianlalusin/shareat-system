/**
 * T-707 - pull the v1 ERP's typed Grab/Foodpanda daily totals into a v2 sales day, as part of the POS day import.
 *
 * Two halves, so the import never holds a lock across the Firestore read:
 *   1. `readV1Day` - runs BEFORE any lock, never throws: a v1 that cannot be read is a `failed` read with a plain reason.
 *   2. `applyV1Platform` - runs after the POS part of the day is written (same transaction), through the one platform writer
 *      (`writePlatformRows`, platform.ts), for the linked channels that have NO row on the v2 day yet.
 *
 * Rules (Ian, 13 Dec 2026, option A):
 *  - ⛔ Never overwrite what staff typed in v2: a channel that already has a row (an amount, or "no sales") is KEPT, and said.
 *  - A verified, voided or typed-in (legacy_typed) day takes no platform pull: it is skipped and said.
 *  - A missing v1 day writes nothing and says "no v1 ERP day".
 *  - A v1 channel that is not mapped is ignored. A channel with neither an amount nor "no sales" is skipped (v1 has not typed it).
 *  - A reader failure must not fail the POS import: the POS part saves and the result says "Grab/Foodpanda totals not pulled: <reason>".
 */
import { posV1Repo, salesDaysRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { formatMoney, money, moneyFromLegacyFloat, ZERO } from '@shareat/core/money';
import { logger } from '@shareat/core/logger';
import { RefusalError } from '../shared/refusal';
import { safeHumanDate } from './create-block';
import { writePlatformRows, type PlatformRowInput } from './platform';
import { V1ErpUnavailableError, type V1ErpReader, type V1ErpSalesDay } from '../pos/v1-erp-feed';

/** What the import tells the person about the platform pull. Absent from an import's answer when the feature is off for the store. */
export interface PlatformPullResult {
  readonly status: 'pulled' | 'nothing' | 'skipped' | 'failed';
  /** Channel names written from v1 (an amount, or "no sales"). */
  readonly pulled: readonly string[];
  /** Channel names that already had a row on the v2 day and were left alone. */
  readonly kept: readonly string[];
  /** One plain line for the flash / page / sweep. */
  readonly message: string;
}

export type V1DayRead = { readonly kind: 'ok'; readonly day: V1ErpSalesDay | null } | { readonly kind: 'failed'; readonly reason: string };

/** T-720: the store has its v1 ERP store id but no channel was ever saved, so the pull is silent no more: the import says what to do. */
export const PLATFORM_NOT_MAPPED: PlatformPullResult = {
  status: 'skipped',
  pulled: [],
  kept: [],
  message: 'Grab/Foodpanda totals not pulled: pick which channel each old ERP channel goes to in Settings → Old POS link, then Save.',
};

export type V1PullSetup =
  | { readonly kind: 'ready'; readonly v1StoreId: string; readonly channels: { v1ChannelId: string; salesChannelId: string }[]; readonly reader: V1ErpReader }
  /** a v1 store id and a reader, but no mapped channel (T-720) */
  | { readonly kind: 'unmapped' };

/** The store's mapping; null when the pull is off for it (no v1 store id, or no reader); `unmapped` when it is on but no channel is mapped. */
export async function loadV1PullSetup(
  tx: Tx,
  orgId: string,
  link: { readonly v1ErpStoreId: string | null },
  storeId: string,
  reader: V1ErpReader | null,
): Promise<V1PullSetup | null> {
  if (!reader || !link.v1ErpStoreId) return null;
  const channels = await posV1Repo.listV1ErpChannelLinks(tx, orgId, storeId);
  if (channels.length === 0) return { kind: 'unmapped' };
  return { kind: 'ready', v1StoreId: link.v1ErpStoreId, channels: channels.map((c) => ({ v1ChannelId: c.v1ChannelId, salesChannelId: c.salesChannelId })), reader };
}

/** Reads the v1 day. Never throws: a failure is a plain reason. Call it holding no row lock. */
export async function readV1Day(reader: V1ErpReader, v1StoreId: string, businessDate: string): Promise<V1DayRead> {
  try {
    return { kind: 'ok', day: await reader.salesDay(v1StoreId, businessDate) };
  } catch (err) {
    const reason = err instanceof V1ErpUnavailableError ? err.userMessage : "the v1 ERP couldn't be read";
    logger.warn({ v1StoreId, businessDate, err: err instanceof Error ? err.message : String(err) }, 'v1 ERP platform read failed');
    return { kind: 'failed', reason };
  }
}

export function platformNotPulled(reason: string): PlatformPullResult {
  return { status: 'failed', pulled: [], kept: [], message: `Grab/Foodpanda totals not pulled: ${reason}.` };
}

/** v1's float pesos -> the rows the platform writer takes. Pure. */
export function buildPlatformRows(
  day: V1ErpSalesDay,
  mapping: readonly { v1ChannelId: string; salesChannelId: string }[],
): PlatformRowInput[] {
  const rows: PlatformRowInput[] = [];
  for (const m of mapping) {
    const raw = day.breakdown[m.v1ChannelId];
    const marked = day.noSales.includes(m.v1ChannelId);
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      // An amount wins over a stray "no sales" mark: the amount is what v1 typed.
      rows.push({ channelId: m.salesChannelId, amount: moneyFromLegacyFloat(raw).value, noSales: false });
    } else if (marked) {
      rows.push({ channelId: m.salesChannelId, amount: ZERO, noSales: true });
    }
    // neither: v1 typed nothing for it; negative or non-finite amounts are not copied.
  }
  return rows;
}

export async function applyV1Platform(
  tx: Tx,
  actor: Actor,
  day: { id: string; storeId: string; businessDate: string; status: string; source: string },
  mapping: readonly { v1ChannelId: string; salesChannelId: string }[],
  read: V1DayRead,
): Promise<PlatformPullResult> {
  if (read.kind === 'failed') return platformNotPulled(read.reason);
  const when = safeHumanDate(day.businessDate);
  if (day.status !== 'open' && day.status !== 'submitted') {
    return { status: 'skipped', pulled: [], kept: [], message: `Grab/Foodpanda totals not pulled: ${when} is ${day.status}.` };
  }
  if (day.source === 'legacy_typed') {
    return { status: 'skipped', pulled: [], kept: [], message: `Grab/Foodpanda totals not pulled: ${when} was typed in, so its platform sales are entered with it.` };
  }
  if (!read.day) {
    return { status: 'nothing', pulled: [], kept: [], message: `No v1 ERP day for ${when}, so no Grab/Foodpanda totals were pulled.` };
  }

  const wanted = buildPlatformRows(read.day, mapping);
  const names = new Map((await salesDaysRepo.listChannels(tx, actor.orgId, day.storeId)).map((c) => [c.id, c.name]));
  const nameOf = (id: string) => names.get(id) ?? 'A platform channel';
  const existing = new Set((await salesDaysRepo.getChannelRowsFor(tx, day.id, wanted.map((r) => r.channelId))).map((r) => r.channelId));
  const kept = wanted.filter((r) => existing.has(r.channelId)).map((r) => nameOf(r.channelId));
  const toWrite = wanted.filter((r) => !existing.has(r.channelId));
  if (toWrite.length === 0) {
    return {
      status: 'nothing',
      pulled: [],
      kept,
      message: kept.length > 0 ? `Grab/Foodpanda totals already typed here (${kept.join(', ')}) were kept; nothing was pulled.` : `The v1 ERP has no Grab/Foodpanda totals for ${when}.`,
    };
  }
  try {
    await writePlatformRows(tx, actor, day, toWrite);
  } catch (err) {
    // The writer validates every row before it writes any, so a refusal leaves the transaction clean: the POS part stands.
    if (err instanceof RefusalError) return platformNotPulled(err.userMessage.replace(/\.$/, ''));
    throw err;
  }
  const pulled = toWrite.map((r) => nameOf(r.channelId));
  const parts = toWrite.map((r) => `${nameOf(r.channelId)} ${r.noSales ? 'no sales' : formatMoney(money(r.amount))}`);
  return {
    status: 'pulled',
    pulled,
    kept,
    message: `Pulled from the v1 ERP: ${parts.join(', ')}.${kept.length > 0 ? ` Kept what was typed here: ${kept.join(', ')}.` : ''}`,
  };
}
