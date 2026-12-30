/**
 * T-778 WO-6a - the ERP's door to one store's online ordering settings, and the read-only "what customers see" list.
 * `manage_online_ordering` at the store comes first. The wallet name, number and QR picture also need `manage_chart_of_accounts`: they decide where customers send money.
 */
import { authorize, type Actor } from '@shareat/auth';
import { decimal, money } from '@shareat/core/money';
import { auditLogRepo, filesRepo, menuRepo, siteSettingsRepo, type SiteOpenMode, type SiteStoreSettingsRow, type Tx } from '@shareat/db';
import { SETTINGS_ONLINE_ORDERING_RULES } from '../field-rules/settings';
import { claimUpload } from '../files';
import { uuidInput } from '../pos/shared';
import { assertFieldRules } from '../shared/field-rules-assert';
import { refuse } from '../shared/refusal';
import { buildShopMenuFromProjection, loadSiteMenuSource } from './shop-menu';

const CAPABILITY = 'manage_online_ordering' as const;
const WALLET_CAPABILITY = 'manage_chart_of_accounts' as const;

const TEXT_KEYS = ['openMode', 'opensAt', 'closesAt', 'deliveryFee', 'deliveryRadiusKm', 'minOrder', 'prepMinutes', 'lat', 'lng', 'walletName', 'walletNumber', 'contactPhone', 'serviceNote'] as const;
const SWITCH_KEYS = ['pickupOn', 'deliveryOn'] as const;
export const ONLINE_SETTINGS_KEYS = [...TEXT_KEYS, ...SWITCH_KEYS, 'walletQrFileId'] as const;
export const ONLINE_WALLET_KEYS = ['walletName', 'walletNumber', 'walletQrFileId'] as const;

type TextKey = (typeof TEXT_KEYS)[number];
export type OnlineSettingsKey = (typeof ONLINE_SETTINGS_KEYS)[number];
/** Every value as the form shows it: '' is "not set", times are HH:MM. */
export type OnlineSettings = Record<TextKey, string> & { pickupOn: boolean; deliveryOn: boolean; walletQrFileId: string };

export interface OnlineSettingsView extends OnlineSettings {
  /** False when the store has no row yet: the values are the defaults. */
  readonly hasRow: boolean;
}

export const ONLINE_SETTINGS_DEFAULTS: OnlineSettings = {
  openMode: 'auto', opensAt: '', closesAt: '', pickupOn: true, deliveryOn: false, deliveryFee: '', deliveryRadiusKm: '', minOrder: '',
  prepMinutes: '30', lat: '', lng: '', walletName: '', walletNumber: '', contactPhone: '', serviceNote: '', walletQrFileId: '',
};

const isWallet = (k: OnlineSettingsKey): boolean => (ONLINE_WALLET_KEYS as readonly string[]).includes(k);

function fromRow(r: SiteStoreSettingsRow): OnlineSettings {
  return {
    openMode: r.openMode,
    opensAt: r.opensAt?.slice(0, 5) ?? '',
    closesAt: r.closesAt?.slice(0, 5) ?? '',
    pickupOn: r.pickupOn,
    deliveryOn: r.deliveryOn,
    deliveryFee: r.deliveryFee ?? '',
    deliveryRadiusKm: r.deliveryRadiusKm ?? '',
    minOrder: r.minOrder ?? '',
    prepMinutes: String(r.prepMinutes),
    lat: r.lat ?? '',
    lng: r.lng ?? '',
    walletName: r.walletName ?? '',
    walletNumber: r.walletNumber ?? '',
    contactPhone: r.contactPhone ?? '',
    serviceNote: r.serviceNote ?? '',
    walletQrFileId: r.walletQrFileId ?? '',
  };
}

export async function getOnlineSettings(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<OnlineSettingsView> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const row = await siteSettingsRepo.getSettings(tx, actor.orgId, storeId);
  return row ? { ...fromRow(row), hasRow: true } : { ...ONLINE_SETTINGS_DEFAULTS, hasRow: false };
}

/** A posted form turns line breaks into CR LF; the stored text does not. */
const lines = (v: unknown): string => String(v).replace(/\r\n/g, '\n');

export const ONLINE_SETTINGS_STALE = 'Someone changed this. Reload the page.';
const stale = () => refuse('setOnlineSettings: the form is older than the row.', ONLINE_SETTINGS_STALE);

function switchInput(raw: unknown): boolean {
  if (typeof raw !== 'boolean') throw refuse('setOnlineSettings: a switch is not a boolean', 'Choose on or off.');
  return raw;
}

/** The typed values, judged and written the way the database returns them, so "50" equals the stored "50.00". */
function parse(values: Partial<Record<OnlineSettingsKey, unknown>>): OnlineSettings {
  const v = assertFieldRules(SETTINGS_ONLINE_ORDERING_RULES, Object.fromEntries(TEXT_KEYS.map((k) => [k, lines(values[k] ?? '')])));
  const s = (k: TextKey): string => v[k] ?? '';
  const fixed = (k: TextKey, places: number): string => (s(k) === '' ? '' : Number(s(k)).toFixed(places));
  const cash = (k: TextKey): string => (s(k) === '' ? '' : String(money(s(k))));
  return {
    openMode: s('openMode'),
    opensAt: s('opensAt'),
    closesAt: s('closesAt'),
    pickupOn: switchInput(values.pickupOn),
    deliveryOn: switchInput(values.deliveryOn),
    deliveryFee: cash('deliveryFee'),
    deliveryRadiusKm: fixed('deliveryRadiusKm', 2),
    minOrder: cash('minOrder'),
    prepMinutes: String(Number(s('prepMinutes'))),
    lat: fixed('lat', 6),
    lng: fixed('lng', 6),
    walletName: s('walletName'),
    walletNumber: s('walletNumber'),
    contactPhone: s('contactPhone'),
    serviceNote: s('serviceNote'),
    walletQrFileId: String(values.walletQrFileId ?? ''),
  };
}

/** Said in plain words before a database CHECK would. */
function assertTogether(n: OnlineSettings): void {
  const no = (why: string, say: string) => refuse(`setOnlineSettings: ${why}`, say);
  if ((n.opensAt === '') !== (n.closesAt === '')) throw no('one time only', 'Type both the opening and the closing time, or leave both empty.');
  if (n.opensAt !== '' && n.opensAt === n.closesAt) throw no('equal times', 'The opening and closing time cannot be the same.');
  if ((n.lat === '') !== (n.lng === '')) throw no('one coordinate only', 'Type both the latitude and the longitude, or leave both empty.');
  if (n.deliveryRadiusKm !== '' && n.lat === '') throw no('radius without a map position', 'A delivery radius needs the map position. Type the latitude and longitude.');
  if (n.deliveryOn && n.deliveryFee === '') throw no('delivery without a fee', 'Type a delivery fee before you turn delivery on.');
}

const orNull = (v: string): string | null => (v === '' ? null : v);
const num = <S extends `${number},${number}`>(v: string, shape: S) => (v === '' ? null : decimal(v, shape));

function toColumns(n: OnlineSettings, keys: readonly OnlineSettingsKey[]): siteSettingsRepo.SiteSettingsPatch {
  const all: Required<Pick<siteSettingsRepo.SiteSettingsPatch, OnlineSettingsKey>> = {
    openMode: n.openMode as SiteOpenMode,
    opensAt: orNull(n.opensAt),
    closesAt: orNull(n.closesAt),
    pickupOn: n.pickupOn,
    deliveryOn: n.deliveryOn,
    deliveryFee: num(n.deliveryFee, '14,2'),
    deliveryRadiusKm: num(n.deliveryRadiusKm, '6,2'),
    minOrder: num(n.minOrder, '14,2'),
    prepMinutes: Number(n.prepMinutes),
    lat: num(n.lat, '9,6'),
    lng: num(n.lng, '9,6'),
    walletName: orNull(n.walletName),
    walletNumber: orNull(n.walletNumber),
    contactPhone: orNull(n.contactPhone),
    serviceNote: orNull(n.serviceNote),
    walletQrFileId: orNull(n.walletQrFileId),
  };
  return Object.fromEntries(keys.map((k) => [k, all[k]]));
}

/** The wallet name and number never reach the log. The QR's row holds file ids, which say nothing about the wallet. */
const forAudit = (n: OnlineSettings, keys: readonly OnlineSettingsKey[]): Record<string, unknown> => Object.fromEntries(keys.map((k) => [k, isWallet(k) && k !== 'walletQrFileId' ? 'changed' : n[k]]));

/**
 * `original` is what the form loaded; if the locked row no longer matches it, nothing is written. A wallet key left out of `values` keeps the stored value
 * (a locked box is not posted).
 */
export async function setOnlineSettings(
  tx: Tx,
  actor: Actor,
  input: { storeId: unknown; values: Partial<Record<OnlineSettingsKey, unknown>>; original: Partial<Record<OnlineSettingsKey, unknown>> },
): Promise<{ outcome: 'changed' | 'unchanged' }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const typed = parse(input.values);
  const row = await siteSettingsRepo.getSettings(tx, actor.orgId, storeId, true);
  const current = row ? fromRow(row) : ONLINE_SETTINGS_DEFAULTS;
  if (ONLINE_SETTINGS_KEYS.some((k) => input.original[k] === undefined || lines(input.original[k]) !== lines(current[k]))) throw stale();
  const next: OnlineSettings = { ...typed };
  for (const k of ONLINE_WALLET_KEYS) if (input.values[k] === undefined) next[k] = current[k];
  const changed = ONLINE_SETTINGS_KEYS.filter((k) => lines(next[k]) !== lines(current[k]));
  if (changed.length === 0) return { outcome: 'unchanged' };
  if (changed.some(isWallet)) await authorize(tx, actor, WALLET_CAPABILITY);
  assertTogether(next);
  if (changed.includes('walletQrFileId')) {
    if (next.walletQrFileId) await claimUpload(tx, actor, { fileId: next.walletQrFileId, purpose: 'site_wallet_qr', storeId, linkTo: storeId });
    if (current.walletQrFileId) await filesRepo.releaseFile(tx, actor.orgId, current.walletQrFileId);
  }
  const patch = toColumns(next, changed);
  if (row) await siteSettingsRepo.updateSettings(tx, actor.orgId, storeId, actor.personId, patch);
  else if (!(await siteSettingsRepo.insertSettings(tx, actor.orgId, storeId, actor.personId, patch))) throw stale();
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'online_ordering.settings_set',
    storeId,
    entityId: storeId,
    before: forAudit(current, changed),
    after: forAudit(next, changed),
    source: 'web',
  });
  return { outcome: 'changed' };
}

export interface OnlineShopRow {
  readonly itemId: string;
  readonly name: string;
  /** One per variant priced online now. */
  readonly prices: readonly { readonly label: string | null; readonly price: string }[];
  readonly on: boolean;
  /** Why it is off, or "Sold out today" on an item that is on. */
  readonly reason: string | null;
}

/** Every active a la carte item against this store's online shop menu right now, whether or not the shop is open. */
export async function listOnlineShopRows(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<OnlineShopRow[]> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const source = await loadSiteMenuSource(tx, actor.orgId, storeId);
  const shop = new Map(buildShopMenuFromProjection(source.projected, source.marks, source.photos).items.map((i) => [i.id, i]));
  const sold = new Map(source.projected.menu.items.map((i) => [i.id, i]));
  const catalog = await menuRepo.catalogOfOrg(tx, actor.orgId);
  const liveCategories = new Set(catalog.categories.filter((c) => c.status === 'active').map((c) => c.id));

  return catalog.items
    .filter((i) => i.itemType === 'a_la_carte' && i.status === 'active' && liveCategories.has(i.categoryId))
    .map((i): OnlineShopRow => {
      const listed = shop.get(i.id);
      if (listed) {
        return { itemId: i.id, name: i.name, prices: listed.variants.map((v) => ({ label: v.label, price: v.price })), on: true, reason: listed.soldOut ? 'Sold out today' : null };
      }
      const here = sold.get(i.id);
      const offers = here?.variants.map((v) => ({ label: v.label, offer: v.channels.online })) ?? [];
      const prices = offers.flatMap((v) => (v.offer.orderable && v.offer.amount !== null ? [{ label: v.label, price: v.offer.amount }] : []));
      const reason = !here
        ? 'Not sold at this store'
        : !here.soldALaCarte
          ? 'Only sold inside a package'
          : prices.length === 0
            ? offers.some((v) => !v.offer.orderable && v.offer.notOffered === 'outside_hours')
              ? 'Not sold at this hour'
              : 'No online price'
            : here.stationId === null
              ? 'No kitchen station'
              : 'A required choice has no online option';
      return { itemId: i.id, name: i.name, prices, on: false, reason };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
