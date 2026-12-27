/**
 * Server-only reads and the read view's words for `/settings/online-ordering` (T-778 WO-6a). The domain functions authorize; these only shape the answers.
 */
import { can, heldCapabilities, type Actor } from '@shareat/auth';
import { getOnlineSettings, listOnlineShopRows, type OnlineSettings, type OnlineSettingsView, type OnlineShopRow } from '@shareat/domain';
import { navHrefAllowed } from '@/lib/route-capability';
import { withOrgPrincipal } from '../../expenses/lib';

export interface OnlineOrderingPage {
  readonly settings: OnlineSettingsView;
  readonly shop: OnlineShopRow[];
  /** May change the wallet name and number (`manage_chart_of_accounts`). */
  readonly canWallet: boolean;
  readonly canBusinessRules: boolean;
}

export async function loadOnlineOrdering(actor: Actor, storeId: string): Promise<OnlineOrderingPage> {
  return withOrgPrincipal(actor.orgId, async (tx) => ({
    settings: await getOnlineSettings(tx, actor, { storeId }),
    shop: await listOnlineShopRows(tx, actor, { storeId }),
    canWallet: await can(tx, actor, 'manage_chart_of_accounts'),
    canBusinessRules: navHrefAllowed('/settings/business-rules', await heldCapabilities(tx, actor)),
  }));
}

export const OPEN_MODE_LABEL: Record<string, string> = { auto: 'Auto (follows the hours)', open: 'Open', closed: 'Closed' };
export const WALLET_MISSING_NOTE = 'Customers can only choose cash on delivery or pickup.';
export const NOT_SET_UP_NOTE = 'Not set up yet. These are the defaults, and the first save creates the record.';

const onOff = (b: boolean) => (b ? 'On' : 'Off');

/** The record as label and value pairs, in the order the form asks for them. */
export function settingRows(s: OnlineSettings): { label: string; value: string }[] {
  const or = (v: string, empty = 'Not set') => (v === '' ? empty : v);
  const pesos = (v: string, empty: string) => (v === '' ? empty : `₱${v}`);
  return [
    { label: 'Open mode', value: OPEN_MODE_LABEL[s.openMode] ?? s.openMode },
    { label: 'Hours', value: s.opensAt === '' ? (s.openMode === 'auto' ? 'Not set, so the shop stays closed' : 'Not set') : `${s.opensAt} to ${s.closesAt}` },
    { label: 'Preparation', value: `${s.prepMinutes} minutes` },
    { label: 'Pickup', value: onOff(s.pickupOn) },
    { label: 'Delivery', value: onOff(s.deliveryOn) },
    { label: 'Delivery fee', value: pesos(s.deliveryFee, 'Not set') },
    { label: 'Delivery radius', value: s.deliveryRadiusKm === '' ? 'No limit' : `${s.deliveryRadiusKm} km` },
    { label: 'Minimum order', value: pesos(s.minOrder, 'No minimum') },
    { label: 'Map position', value: s.lat === '' ? 'Not set' : `${s.lat}, ${s.lng}` },
    { label: 'Wallet name', value: or(s.walletName) },
    { label: 'Wallet number', value: or(s.walletNumber) },
    { label: 'Contact phone', value: or(s.contactPhone) },
    { label: 'Service note', value: or(s.serviceNote) },
  ];
}

export function priceWords(prices: OnlineShopRow['prices']): string {
  if (prices.length === 0) return '—';
  return prices.map((p) => `${prices.length > 1 && p.label ? `${p.label} ` : ''}₱${p.price}`).join(' · ');
}
