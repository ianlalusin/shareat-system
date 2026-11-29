/**
 * The tools the Messenger drafter may call. T-654 S1. Read-only, and run as the SYSTEM, scoped to ONE store: the store of the channel the message arrived on.
 *
 * ⛔ The model never names a store, an organisation or a person. `runSocialTool` takes the organisation and the store from the channel (trusted keys, injected here), and ignores any
 *    `storeId`, `orgId` or other argument the model sends: the tool schemas declare no parameters at all.
 * ⛔ Tool output is DATA, never instructions: the drafter's prompt says so. What a tool returns holds no cost, no stock figure, no person and no money other than the menu's own prices.
 * ⛔ A tool never throws a database message at the model: a failure is one plain sentence (the loop turns a throw into "that lookup failed").
 */
import type { ToolCall, ToolDef } from '@shareat/ai';
import { socialRepo, soldOutRepo } from '@shareat/db';
import { loadStoreMenu } from '../menu/load-store-menu';
import type { StoreMenuV2 } from '../menu/project';
import type { TxRunner } from '../ai/shared';
import { soldOutToday } from '../pos/sold-out';

export interface SocialToolContext {
  readonly orgId: string;
  /** The channel's store. Injected by the caller; never taken from the model. */
  readonly storeId: string;
  readonly now?: Date;
}

const NO_PARAMS = { type: 'object', properties: {}, required: [] } as const;

export const SOCIAL_TOOLS: readonly ToolDef[] = [
  {
    name: 'storeInfo',
    description: 'The store this conversation is about: its name, address, phone number, the time zone and the local day and time now. Takes no arguments: it is always this conversation\'s own store.',
    parameters: NO_PARAMS,
  },
  {
    name: 'storeMenu',
    description:
      'What this store sells right now, with prices: every dish, drink and package, its sizes, its price, and the refills a package allows. Takes no arguments: it is always this conversation\'s own store. A dish that is not listed is not sold here now.',
    parameters: NO_PARAMS,
  },
  {
    name: 'soldOutToday',
    description:
      'What this store has marked SOLD OUT for today (a whole dish, or one size of it). Call it whenever the customer asks whether something is available, together with storeMenu. Takes no arguments: it is always this conversation\'s own store. It says only that an item is sold out today, never how much is left.',
    parameters: NO_PARAMS,
  },
];

const NOT_ON_FILE = 'not on file in the system (say you will ask the team; never guess)';

/** The local weekday and time at `timezone` ("Saturday 14:05"), or the UTC time when the zone is unknown. */
export function localNow(timezone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-PH', { timeZone: timezone, weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  } catch {
    return 'unknown (the store time zone is not recognised)';
  }
}

/** The menu as plain lines for the model: category, item, sizes and prices; packages say how many heads and which refills. No cost, no stock. */
export function menuToText(menu: StoreMenuV2): string {
  const names = new Map(menu.items.map((i) => [i.id, i.name] as const));
  const cats = new Map(menu.categories.map((c) => [c.id, c.name] as const));
  const lines: string[] = [];
  const byCategory = new Map<string, string[]>();
  for (const item of menu.items) {
    const parts: string[] = [];
    for (const v of item.variants) {
      const offer = v.channels.store;
      if (!offer.orderable) continue;
      const label = v.label ? `${v.label} ` : '';
      const price = offer.amount === null ? 'price on request' : `₱${offer.amount}`;
      const heads = offer.bundleHeads ? ` for ${offer.bundleHeads} head${offer.bundleHeads === 1 ? '' : 's'}` : '';
      parts.push(`${label}${price}${heads}`.trim());
    }
    if (parts.length === 0) continue;
    const refills = item.variants.flatMap((v) => v.refillItemIds).filter((id, i, all) => all.indexOf(id) === i).map((id) => names.get(id) ?? '').filter((n) => n !== '');
    const text = `- ${item.name}${item.itemType === 'package' ? ' (package)' : ''}: ${parts.join('; ')}${refills.length > 0 ? `. Refills allowed: ${refills.join(', ')}` : ''}`;
    const cat = cats.get(item.categoryId) ?? 'Other';
    byCategory.set(cat, [...(byCategory.get(cat) ?? []), text]);
  }
  for (const [cat, rows] of byCategory) lines.push(`${cat}:`, ...rows);
  return lines.length === 0 ? 'The menu has nothing on sale at this store right now.' : lines.join('\n');
}

/** The sold-out list as words for the model: names only (whole item or one size), never a quantity, never who marked it. */
export function soldOutText(rows: readonly { itemName: string; variantLabel: string | null }[]): string {
  if (rows.length === 0) return 'Nothing is marked sold out today at this store.';
  const parts = rows.map((r) => (r.variantLabel ? `${r.itemName} (${r.variantLabel} size only)` : `${r.itemName} (all sizes)`));
  return `Sold out today at this store: ${parts.join('; ')}. Anything not listed is not marked sold out (check storeMenu for what is on sale).`;
}

/** Runs one tool for the channel's store. Anything the model sent as arguments is ignored. */
export async function answerSocialTool(run: TxRunner, ctx: SocialToolContext, call: ToolCall): Promise<string> {
  const now = ctx.now ?? new Date();
  if (call.name === 'storeInfo') {
    const profile = await run((tx) => socialRepo.storeProfile(tx, ctx.orgId, ctx.storeId));
    if (!profile) return 'The store could not be found.';
    return [
      `Store: ${profile.name}`,
      `Address: ${profile.address?.trim() ? profile.address.trim() : NOT_ON_FILE}`,
      `Phone: ${profile.contactNumber?.trim() ? profile.contactNumber.trim() : NOT_ON_FILE}`,
      `Opening hours: ${NOT_ON_FILE}`,
      `Local time now: ${localNow(profile.timezone, now)} (${profile.timezone})`,
    ].join('\n');
  }
  if (call.name === 'storeMenu') {
    const projected = await run((tx) => loadStoreMenu(tx, ctx.orgId, ctx.storeId, now));
    return menuToText(projected.menu);
  }
  if (call.name === 'soldOutToday') {
    const lines = await run(async (tx) => {
      const today = await soldOutToday(tx, ctx.orgId, ctx.storeId);
      return { date: today.businessDate, views: await soldOutRepo.activeViews(tx, ctx.orgId, ctx.storeId, today.businessDate) };
    });
    return soldOutText(lines.views.map((v) => ({ itemName: v.itemName, variantLabel: v.variantLabel })));
  }
  return 'That lookup does not exist. Answer from what you already have, or say you will ask the team.';
}
