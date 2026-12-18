/**
 * Server-only reads for `/settings/customer-app`. T-727.
 *
 * The page is gated by `manage_customer_app` (route-capability); the table-code list asks the domain, which authorizes again. Plain reads of the store's switch and banners go
 * through the repos; every write is a domain function that authorizes first.
 */
import type { Actor } from '@shareat/auth';
import { can } from '@shareat/auth';
import { dinerBannersRepo, posV2Repo } from '@shareat/db';
import { LOBBY_SETTINGS_DEFAULTS, getLobbySettings, listDinerCodes, orgDinerAppOn, type DinerCodeView, type LobbySettingsView } from '@shareat/domain';
import { withOrgPrincipal } from '../../expenses/lib';

export { listStores, withOrgPrincipal } from '../../expenses/lib';

export type BannerRow = dinerBannersRepo.DinerBannerRow;

export interface CustomerAppView {
  /** The company-wide switch (Business rules > Customer app). */
  readonly orgOn: boolean;
  /** This store's own switch. */
  readonly storeOn: boolean;
  /** `off`, `test` or `live`; `off` when the store has no POS row. */
  readonly posMode: string;
  /** T-731: the store's Google review link, or null. */
  readonly reviewLink: string | null;
  readonly banners: BannerRow[];
  readonly codes: DinerCodeView[];
  /** T-741 S1: the store's lobby check-in record, or the defaults when it has none. */
  readonly lobby: LobbySettingsView;
  readonly canManage: boolean;
}

export async function loadCustomerApp(actor: Actor, storeId: string): Promise<CustomerAppView> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const pos = await posV2Repo.getPosStore(tx, actor.orgId, storeId);
    const canManage = await can(tx, actor, 'manage_customer_app', { storeId });
    return {
      orgOn: await orgDinerAppOn(tx, actor.orgId),
      storeOn: pos?.dinerAppEnabled ?? false,
      posMode: pos?.mode ?? 'off',
      reviewLink: pos?.googleReviewUrl ?? null,
      banners: await dinerBannersRepo.listForStore(tx, actor.orgId, storeId),
      codes: await listDinerCodes(tx, actor, { storeId }),
      lobby: canManage ? await getLobbySettings(tx, actor, { storeId }) : { ...LOBBY_SETTINGS_DEFAULTS, hasRow: false },
      canManage,
    };
  });
}

export const CLICK_LABEL: Record<string, string> = { close: 'Closes the banner', link: 'Opens a link' };

/** "Live", "Test" or "Off": the POS mode in a word a manager reads. */
export function posModeWord(mode: string): string {
  return mode === 'live' ? 'Live' : mode === 'test' ? 'Test' : 'Off';
}

/** Why the diner app is, or is not, working at this store, in one plain sentence. */
export function statusSentence(v: Pick<CustomerAppView, 'orgOn' | 'storeOn' | 'posMode'>): string {
  if (!v.orgOn) return 'Off for the whole company. Turn it on in Business rules first.';
  if (!v.storeOn) return 'Off at this store.';
  if (v.posMode !== 'test' && v.posMode !== 'live') return 'Switched on here, but the POS at this store is not running yet, so diners cannot join.';
  return 'On. Diners can join a table here.';
}

/** T-741 S1: the lobby record as the read view's label / value pairs, in screen order. */
export function lobbyRows(l: LobbySettingsView): { label: string; value: string }[] {
  const onOff = (b: boolean) => (b ? 'On' : 'Off');
  return [
    { label: 'Check-in', value: onOff(l.enabled) },
    { label: 'Paused', value: l.paused ? 'Yes' : 'No' },
    { label: 'Most waiting parties', value: String(l.maxLiveEntries) },
    { label: 'Birthday songs', value: onOff(l.birthdayEnabled) },
    { label: 'Discount claims', value: onOff(l.claimsEnabled) },
    { label: 'Check-ins from one network', value: `${l.checkinsPerIpHour} an hour` },
    { label: 'Hours a waiting party is kept', value: String(l.entryTtlHours) },
    { label: 'Largest party', value: String(l.partyMax) },
  ];
}

export const LOBBY_NO_ROW_NOTE = 'Check-in has not been set up at this store yet.';
