/**
 * Server-only reads for `/settings/customer-app`. T-727.
 *
 * The page is gated by `manage_customer_app` (route-capability); the table-code list asks the domain, which authorizes again. Plain reads of the store's switch and banners go
 * through the repos; every write is a domain function that authorizes first.
 */
import type { Actor } from '@shareat/auth';
import { can } from '@shareat/auth';
import { dinerBannersRepo, posV2Repo } from '@shareat/db';
import { listDinerCodes, orgDinerAppOn, type DinerCodeView } from '@shareat/domain';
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
  readonly canManage: boolean;
}

export async function loadCustomerApp(actor: Actor, storeId: string): Promise<CustomerAppView> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const pos = await posV2Repo.getPosStore(tx, actor.orgId, storeId);
    return {
      orgOn: await orgDinerAppOn(tx, actor.orgId),
      storeOn: pos?.dinerAppEnabled ?? false,
      posMode: pos?.mode ?? 'off',
      reviewLink: pos?.googleReviewUrl ?? null,
      banners: await dinerBannersRepo.listForStore(tx, actor.orgId, storeId),
      codes: await listDinerCodes(tx, actor, { storeId }),
      canManage: await can(tx, actor, 'manage_customer_app', { storeId }),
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
