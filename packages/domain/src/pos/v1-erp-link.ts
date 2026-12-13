/**
 * T-707 - saving a linked store's v1 ERP settings: the v1 ERP store id (where its typed Grab/Foodpanda totals live) and which v1 channel is which
 * v2 platform channel. One Save, one audit row. Capability: `manage_chart_of_accounts`, the one that edits the POS link itself (it decides which
 * channel a sale lands in, so it is not a manager's setting). `authorize()` comes first.
 *
 * Order: authorize -> the store row `FOR UPDATE` (the link's own lock order, store-link.ts) -> the live link -> the id -> each channel -> write -> audit.
 * `updated_at` of the link is NOT bumped (see `setV1ErpStoreId`): the POS import compares it to detect a changed link, and nothing here changes what POS imports.
 */
import { auditLogRepo, posV1Repo, salesDaysRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { gone, refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { SETTINGS_V1_ERP_LINK_RULES } from '../field-rules/settings';

const CAPABILITY = 'manage_chart_of_accounts' as const;
const MAX_ID = 200;

export interface SaveV1ErpLinkInput {
  readonly storeId: string;
  /** The v1 ERP's store id; blank or null clears it (and the whole mapping). */
  readonly v1ErpStoreId: string | null;
  /** v1 channel id -> v2 NON-remitted channel of this store. Only mapped rows; a v1 channel left out is unmapped. */
  readonly channels: readonly { readonly v1ChannelId: string; readonly salesChannelId: string }[];
}

export async function saveV1ErpLink(tx: Tx, actor: Actor, input: SaveV1ErpLinkInput): Promise<{ linkId: string }> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });

  // The one rule set the screen shows live (field-rules/settings.ts), judged here after the gate.
  assertFieldRules(SETTINGS_V1_ERP_LINK_RULES, { v1ErpStoreId: input.v1ErpStoreId ?? '' });
  const v1Id = (input.v1ErpStoreId ?? '').trim();
  if (v1Id.length > MAX_ID || /[\/\s]/.test(v1Id)) {
    throw refuse('saveV1ErpLink: malformed v1 ERP store id', "That isn't a v1 ERP store id. Copy it exactly from the v1 ERP, with no spaces or slashes.");
  }

  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!store) throw gone(`saveV1ErpLink: store ${input.storeId} not in org`, 'store');
  const link = await posV1Repo.getLinkByStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!link || link.unlinkedAt) {
    throw refuse(`saveV1ErpLink: store ${input.storeId} has no live POS link`, `${store.name} isn't linked to POS, so it has no v1 ERP settings. Link it first.`);
  }

  if (v1Id === '' && input.channels.length > 0) {
    throw refuse('saveV1ErpLink: channels without a v1 store id', 'Enter the v1 ERP store id before mapping its channels.');
  }
  if (v1Id !== '') {
    const holder = await posV1Repo.getLinkByV1ErpStoreId(tx, actor.orgId, v1Id);
    if (holder && holder.storeId !== input.storeId) {
      throw refuse(`saveV1ErpLink: v1 ERP store ${v1Id} is held by store ${holder.storeId}`, 'That v1 ERP store is already set on another store.');
    }
  }

  const seen = new Set<string>();
  const seenTargets = new Set<string>();
  for (const c of input.channels) {
    const v1ChannelId = c.v1ChannelId.trim();
    if (v1ChannelId === '' || v1ChannelId.length > MAX_ID) {
      throw refuse('saveV1ErpLink: blank v1 channel id', 'A v1 channel is missing its id. Reload the page and try again.');
    }
    if (seen.has(v1ChannelId)) throw refuse(`saveV1ErpLink: v1 channel ${v1ChannelId} twice`, 'A v1 channel appears twice. One row per channel.');
    seen.add(v1ChannelId);
    if (seenTargets.has(c.salesChannelId)) {
      throw refuse(`saveV1ErpLink: v2 channel ${c.salesChannelId} mapped twice`, 'Two v1 channels point at the same channel here. Each channel here takes one v1 channel.');
    }
    seenTargets.add(c.salesChannelId);
    const ch = await salesDaysRepo.channelById(tx, actor.orgId, c.salesChannelId);
    if (!ch) throw gone(`saveV1ErpLink: channel ${c.salesChannelId} not in org`, 'sales channel');
    if (ch.storeId !== input.storeId) throw refuse('saveV1ErpLink: channel belongs to another store', 'That sales channel belongs to a different store.');
    if (ch.isRemittedDaily || ch.id === link.salesChannelId) {
      throw refuse(`saveV1ErpLink: channel "${ch.name}" is remitted daily`, `${ch.name} is paid at the till, so its sales come from POS. Choose a platform channel such as Grab or Foodpanda.`);
    }
    if (!ch.isActive) throw refuse(`saveV1ErpLink: channel "${ch.name}" is retired`, `${ch.name} is retired. Choose one that is active.`);
  }

  const before = {
    v1ErpStoreId: link.v1ErpStoreId,
    channels: (await posV1Repo.listV1ErpChannelLinks(tx, actor.orgId, input.storeId)).map((r) => ({ v1ChannelId: r.v1ChannelId, salesChannelId: r.salesChannelId })),
  };
  const channels = input.channels.map((c) => ({ v1ChannelId: c.v1ChannelId.trim(), salesChannelId: c.salesChannelId }));
  try {
    await posV1Repo.setV1ErpStoreId(tx, actor.orgId, input.storeId, v1Id === '' ? null : v1Id);
    await posV1Repo.replaceV1ErpChannelLinks(tx, actor.orgId, input.storeId, actor.personId, channels);
  } catch (err) {
    for (let e: unknown = err, i = 0; e && i < 4; i++, e = (e as { cause?: unknown }).cause) {
      if ((e as { code?: string }).code === '23505') {
        throw refuse('saveV1ErpLink: unique violation', 'That v1 ERP store is already set on another store.');
      }
    }
    throw err;
  }

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'v1_erp_link.saved',
    storeId: input.storeId,
    entityId: link.id,
    before,
    after: { v1ErpStoreId: v1Id === '' ? null : v1Id, channels },
    source: 'web',
  });
  return { linkId: link.id };
}
