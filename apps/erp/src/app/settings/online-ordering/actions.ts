'use server';

/** `/settings/online-ordering` (T-778 WO-6a). The gates are inside `setOnlineSettings`; this reads the form and shows its sentence. */
import { revalidatePath } from 'next/cache';
import { ONLINE_SETTINGS_KEYS, ONLINE_SETTINGS_STALE, ONLINE_WALLET_KEYS, setOnlineSettings, type OnlineSettingsKey } from '@shareat/domain';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { resolveUploadedFile } from '@/lib/uploaded-file';
import { requireActor } from '../../../lib/session';
import { withOrgPrincipal } from '../../expenses/lib';
import { ONLINE_ORDERING_EDIT } from './typed-forms';

const PAGE = '/settings/online-ordering';
const SWITCHES: readonly OnlineSettingsKey[] = ['pickupOn', 'deliveryOn'];

const str = (fd: FormData, key: string): string => String(fd.get(key) ?? '');

export async function setOnlineSettingsAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  const values: Partial<Record<OnlineSettingsKey, unknown>> = {};
  const original: Partial<Record<OnlineSettingsKey, unknown>> = {};
  for (const k of ONLINE_SETTINGS_KEYS) {
    const isSwitch = SWITCHES.includes(k);
    // A locked wallet box is not posted at all, which the domain reads as "leave it".
    if (isSwitch) values[k] = fd.get(k) === 'on';
    else if (fd.has(k) || !(ONLINE_WALLET_KEYS as readonly string[]).includes(k)) values[k] = str(fd, k);
    if (fd.has(`orig_${k}`)) original[k] = isSwitch ? str(fd, `orig_${k}`) === 'true' : str(fd, `orig_${k}`);
  }
  if (fd.get('walletQrRemoved') === '1') values.walletQrFileId = '';
  let outcome: 'changed' | 'unchanged';
  try {
    ({ outcome } = await withOrgPrincipal(actor.orgId, async (tx) => {
      // Without JavaScript the picture arrives as a file in the same post.
      const picked = await resolveUploadedFile(tx, actor, fd, 'walletQr', { purpose: 'site_wallet_qr', storeId });
      if (picked) values.walletQrFileId = picked;
      return setOnlineSettings(tx, actor, { storeId, values, original });
    }));
  } catch (err) {
    const error = errorMessage(err);
    // The photo box posts hidden inputs, which the form's list of changed boxes leaves out: add them so a refusal keeps the picked picture.
    const changed = fd.get('__changed');
    if (typeof changed === 'string') fd.set('__changed', [changed, ...['walletQrFileId', 'walletQrRemoved'].filter((k) => fd.has(k))].join(','));
    return await redirectWithFlash(PAGE, { store: storeId }, { error, typed: keepTyping(fd, ONLINE_ORDERING_EDIT, storeId, { actorId: actor.personId, stale: error === ONLINE_SETTINGS_STALE }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: outcome === 'unchanged' ? 'Nothing changed.' : 'Online ordering saved.' });
}
