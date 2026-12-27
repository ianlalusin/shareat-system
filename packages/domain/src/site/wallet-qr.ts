/**
 * T-778 WO-6b - the wallet's QR picture on a customer's order page: a short-lived signed link, minted per request.
 *
 * The website role holds nothing on `stored_files`, so there are two steps with two principals: the caller checks, as that role, that the order is this person's,
 * awaits payment and the store has a picture; this signs, as the system principal, the file behind that store's settings row alone. The link is never stored or logged.
 */
import { siteSettingsRepo, withSystemOrgPrincipal } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import { resolveStorageDriver } from '../files/driver';
import { storageFaultReason } from '../files/storage-fault';

/** Long enough to load one image, too short to share. */
export const WALLET_QR_LINK_SECONDS = 120;

/** Null when there is no picture or storage fails: the order page still answers. */
export async function signSiteWalletQr(orgId: string, storeId: string): Promise<string | null> {
  try {
    const path = await withSystemOrgPrincipal(orgId, (tx) => siteSettingsRepo.walletQrPath(tx, orgId, storeId));
    return path ? await resolveStorageDriver().signedUrl(path, WALLET_QR_LINK_SECONDS) : null;
  } catch (err) {
    logger.error({ kind: 'fault', errorName: err instanceof Error ? err.name : typeof err, storage: storageFaultReason(err) }, 'site: could not sign the wallet QR');
    return null;
  }
}
