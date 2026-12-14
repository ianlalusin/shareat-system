/**
 * T-375 S1 (R7, R13, W6, W7) - linking a v2 store to its POS v1 store. `docs/tasks/375-pos-v1-day-feed.md` S1.
 *
 * A store's link row IS its switch (I10): linked, its sales days are imported from POS and never typed; unlinked,
 * it keeps today's typed path. Linking is therefore the go-live act for a store, done by an admin, store by store.
 *
 * Capability: `manage_chart_of_accounts` (admin, super admin). The mapping decides where money is booked and whose
 * custody it is, so a manager, whose custody is measured, does not set it (R7; the `set_cash_policy` reasoning).
 * `authorize()` comes FIRST (I1): a manager who names a wrong channel is told she may not, not told about the channel.
 *
 * ## Order
 * authorize -> the store row `FOR UPDATE` (R13) -> the channel and POS-store rules -> the unverified-typed-day rule
 * -> write -> audit `link_store_to_pos`.
 *
 * The store lock is what makes a typed `createSalesDay` and a link of the same store serialize (W7): the create holds
 * the store `FOR KEY SHARE` (S3), `FOR UPDATE` conflicts with it, so either the typed day commits first and the link
 * then refuses it, or the link commits first and the typed create refuses.
 *
 * Relinking updates the POS id, name, channel, tax type and "Last day on v1" (T-724), never `store_id`.
 */
import { auditLogRepo, posV1Repo, salesDaysRepo, type Tx } from '@shareat/db';
import { POS_V1_TAX_TYPES, type PosV1TaxType } from '@shareat/db/schema';
import { authorize, type Actor } from '@shareat/auth';
import type { BusinessDate } from '@shareat/core/datetime';
import { gone, humanDate, refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { SETTINGS_POS_LINK_RULES } from '../field-rules/settings';

const CAPABILITY = 'manage_chart_of_accounts' as const;

export interface LinkStoreToPosInput {
  readonly storeId: string;
  /** POS's own store id (the bridge's `storeId`), never the v2 store id. */
  readonly posStoreId: string;
  readonly posStoreName: string;
  /** The v2 channel POS's sales land in: this store's, remitted daily, active. */
  readonly salesChannelId: string;
  readonly posTaxType: PosV1TaxType;
  /**
   * T-724: the store's "Last day on v1" (`YYYY-MM-DD`), after which its sales are no longer copied from or sent to the old POS. null/blank = still on v1, no end.
   * Absent (undefined) leaves a relinked store's saved date as it is; the linked store's Edit always sends it.
   */
  readonly v1LastDay?: string | null;
}

export async function linkStoreToPos(tx: Tx, actor: Actor, input: LinkStoreToPosInput): Promise<{ linkId: string }> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });

  // T-440: what each box needs (and the sentence) is ONE rule set shared with the POS link screen (field-rules/settings.ts).
  const fields = assertFieldRules(SETTINGS_POS_LINK_RULES, {
    posStoreId: input.posStoreId,
    posStoreName: input.posStoreName,
    salesChannelId: input.salesChannelId,
    posTaxType: input.posTaxType,
    v1LastDay: input.v1LastDay ?? '',
  });
  const v1LastDay = input.v1LastDay === undefined ? undefined : fields.v1LastDay;
  const posStoreId = fields.posStoreId ?? '';
  const posStoreName = fields.posStoreName ?? '';
  if (!(POS_V1_TAX_TYPES as readonly string[]).includes(input.posTaxType)) {
    throw refuse(`linkStoreToPos: unknown tax type ${String(input.posTaxType)}`, "Choose the tax type shown in the POS store's settings.");
  }

  // R13: the store row, FOR UPDATE, before anything else is read.
  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!store) throw gone(`linkStoreToPos: store ${input.storeId} not in org`, 'store');

  // Then the channel row (consistent order: store, channel), so a concurrent channel edit cannot flip it between
  // the checks below and the write.
  await posV1Repo.lockChannelForUpdate(tx, actor.orgId, input.salesChannelId);
  const channel = await salesDaysRepo.channelById(tx, actor.orgId, input.salesChannelId);
  if (!channel) throw gone(`linkStoreToPos: channel ${input.salesChannelId} not in org`, 'sales channel');
  if (channel.storeId !== input.storeId) {
    throw refuse('linkStoreToPos: channel belongs to another store', 'That sales channel belongs to a different store.');
  }
  if (!channel.isRemittedDaily) {
    throw refuse(
      'linkStoreToPos: channel is not remitted daily',
      "POS's sales are paid at the till, so they need a channel whose money is remitted daily.",
    );
  }
  if (!channel.isActive) {
    throw refuse('linkStoreToPos: channel is retired', 'That sales channel is retired. Choose one that is active.');
  }

  const elsewhere = await posV1Repo.getLinkByPosStoreId(tx, actor.orgId, posStoreId);
  if (elsewhere && elsewhere.storeId !== input.storeId && elsewhere.unlinkedAt) {
    // T-382 R8 (REV-1): an unlinked store keeps its POS id, so another store cannot take it (the same sales would be
    // booked twice). Told by name, with the way out.
    throw refuse(
      `linkStoreToPos: pos store ${posStoreId} is held by unlinked store ${elsewhere.storeId}`,
      `That POS store is still held by ${elsewhere.storeName}, which was unlinked. Link ${elsewhere.storeName} to its own POS store first.`,
    );
  }
  if (elsewhere && elsewhere.storeId !== input.storeId) {
    throw refuse(
      `linkStoreToPos: pos store ${posStoreId} already linked to store ${elsewhere.storeId}`,
      `That POS store is already linked to ${elsewhere.storeName}.`,
    );
  }

  // T-382 R10 (DEF-607): sales ever imported from this POS store for ANOTHER store stay there: linking it elsewhere
  // would book the same sales twice. Any feed counts, live link or not. Same transaction, after the store lock.
  const imported = await posV1Repo.otherStoreImportedFromPos(tx, actor.orgId, posStoreId, input.storeId);
  if (imported) {
    throw refuse(
      `linkStoreToPos: pos store ${posStoreId} already has sales imported for store ${imported.storeId}`,
      `That POS store's sales were already imported for ${imported.storeName}, so it can't be linked to another store.`,
    );
  }

  // W6: no typed day may be left half-way on a linked store.
  const typed = await posV1Repo.unverifiedTypedDates(tx, actor.orgId, input.storeId);
  if (typed.length > 0) {
    const dates = typed.map((d) => humanDate(d as BusinessDate)).join(', ');
    throw refuse(
      `linkStoreToPos: ${typed.length} unverified typed sales day(s) on store ${input.storeId}`,
      `${store.name} still has typed sales days that aren't verified (${dates}). Verify or withdraw them before linking it to POS.`,
    );
  }

  const before = await posV1Repo.getLinkByStoreForUpdate(tx, actor.orgId, input.storeId);
  let linkId: string;
  try {
  if (before) {
    await posV1Repo.updateLink(tx, actor.orgId, input.storeId, {
      posStoreId,
      posStoreName,
      salesChannelId: input.salesChannelId,
      posTaxType: input.posTaxType,
      v1LastDay,
      updatedBy: actor.personId,
    });
    linkId = before.id;
  } else {
    ({ id: linkId } = await posV1Repo.insertLink(tx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      posStoreId,
      posStoreName,
      salesChannelId: input.salesChannelId,
      posTaxType: input.posTaxType,
      v1LastDay: v1LastDay ?? null,
      createdBy: actor.personId,
    }));
  }
  } catch (err) {
    // POS ids are linked by ONE org globally. RLS hides another org's link from the pre-read above, so the unique
    // index is the only thing that can see it (and the only thing that catches a race). The sentence names no org
    // and no store.
    if (isPosStoreIdTaken(err)) {
      throw refuse(`linkStoreToPos: pos store ${posStoreId} is already linked`, 'That POS store is already linked to another store.');
    }
    throw err;
  }

  // `source: 'web'`: the admin screen is this function's only caller today; a second front-end must pass its own.
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'link_store_to_pos',
    storeId: input.storeId,
    entityId: linkId,
    before: before
      ? {
          posStoreId: before.posStoreId,
          posStoreName: before.posStoreName,
          salesChannelId: before.salesChannelId,
          posTaxType: before.posTaxType,
          v1LastDay: before.v1LastDay,
          unlinkedAt: before.unlinkedAt ? before.unlinkedAt.toISOString() : null,
          unlinkReason: before.unlinkReason,
        }
      : null,
    after: { storeId: input.storeId, posStoreId, posStoreName, salesChannelId: input.salesChannelId, posTaxType: input.posTaxType, v1LastDay: v1LastDay === undefined ? (before?.v1LastDay ?? null) : v1LastDay },
    source: 'web',
  });

  return { linkId };
}

function isPosStoreIdTaken(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 4; i++, e = (e as { cause?: unknown }).cause) {
    const x = e as { code?: string; constraint_name?: string };
    if (x.code === '23505' && x.constraint_name === 'pos_v1_store_links_pos_store_id_unique') return true;
  }
  return false;
}

const UNLINK_CAPABILITY = 'unlink_store_from_pos' as const;
const MAX_REASON = 500;

export interface UnlinkStoreFromPosInput {
  readonly storeId: string;
  readonly reason: string;
}

/**
 * T-382 R11 - the guarded unlink. Super-admin only (`unlink_store_from_pos`), with a reason, audited. A SOFT unlink: three
 * columns on the link row; no sales day, tender, channel, feed, correction or journal entry changes (I2). Days already
 * imported stay as they are; the 0185/0187 lock freezes them.
 *
 * Order: authorize FIRST (I1) -> trim and check the reason -> the store `FOR UPDATE` (a concurrent import holds it
 * `FOR KEY SHARE` from its fetch to its commit, so the two serialize: R5) -> the live link `FOR UPDATE` -> R3 (no
 * unverified imported day) -> unlink -> audit. Takes no day lock (I4, REV-8).
 */
export async function unlinkStoreFromPos(
  tx: Tx,
  actor: Actor,
  input: UnlinkStoreFromPosInput,
): Promise<{ linkId: string; importedDays: number }> {
  await authorize(tx, actor, UNLINK_CAPABILITY, {});

  const reason = (input.reason ?? '').trim();
  if (!reason) throw refuse('unlinkStoreFromPos: reason is blank', 'Say why this store is being unlinked.');
  if (reason.length > MAX_REASON) throw refuse('unlinkStoreFromPos: reason is too long', `Keep the reason under ${MAX_REASON} characters.`);

  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!store) throw gone(`unlinkStoreFromPos: store ${input.storeId} not in org`, 'store');

  const link = await posV1Repo.getLinkByStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!link || link.unlinkedAt) {
    throw refuse(`unlinkStoreFromPos: store ${input.storeId} has no live POS link`, `${store.name} isn't linked to POS.`);
  }

  // R3: an imported day still open or submitted would need a re-import that can no longer run.
  const unverified = await posV1Repo.unverifiedFeedDates(tx, actor.orgId, input.storeId);
  if (unverified.length > 0) {
    const dates = unverified.map((d) => humanDate(d as BusinessDate)).join(', ');
    throw refuse(
      `unlinkStoreFromPos: ${unverified.length} unverified imported sales day(s) on store ${input.storeId}`,
      `${store.name} has imported sales days that aren't verified yet (${dates}). Verify or withdraw them before unlinking it.`,
    );
  }

  const done = await posV1Repo.unlink(tx, actor.orgId, input.storeId, { unlinkedBy: actor.personId, reason });
  if (!done) throw refuse(`unlinkStoreFromPos: store ${input.storeId} lost its live link under the lock`, `${store.name} isn't linked to POS.`);
  const importedDays = await posV1Repo.countVerifiedFeedDays(tx, actor.orgId, input.storeId);

  // R12: no figures and no day ids; the days do not change.
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'unlink_store_from_pos',
    storeId: input.storeId,
    entityId: link.id,
    before: {
      storeId: input.storeId,
      posStoreId: link.posStoreId,
      posStoreName: link.posStoreName,
      salesChannelId: link.salesChannelId,
      posTaxType: link.posTaxType,
    },
    after: { unlinkedAt: new Date().toISOString(), unlinkReason: reason },
    source: 'web',
  });

  return { linkId: link.id, importedDays };
}
