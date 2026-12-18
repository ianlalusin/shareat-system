'use server';

/**
 * Server actions for `/settings/customer-app`. T-727.
 *
 * ⛔ The gate is `authorize(manage_customer_app)` INSIDE each domain function (`setStoreDinerApp`, `setLobbySettings`, `createDinerBanner`, `updateDinerBanner`, `deactivateDinerBanner`,
 * `endDinerJoinCode`): a gate here would protect only this caller. These read the form, call the domain and show its sentence. The banner image goes through the shared upload path
 * (`resolveUploadedFile` -> `uploadFile`, purpose `diner_banner`, which authorizes `manage_customer_app` too), then the domain claims it.
 */
import { revalidatePath } from 'next/cache';
import { createDinerBanner, deactivateDinerBanner, endDinerJoinCode, setLobbySettings, setStoreDinerApp, setStoreReviewLink, updateDinerBanner } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { resolveUploadedFile } from '@/lib/uploaded-file';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { withOrgPrincipal } from './lib';
import { DINER_BANNER_EDIT, DINER_REVIEW_LINK_EDIT, DINER_STORE_SWITCH_EDIT, LOBBY_SETTINGS_EDIT } from './typed-forms';

const PAGE = '/settings/customer-app';
const LOBBY_KEYS = ['enabled', 'paused', 'maxLiveEntries', 'birthdayEnabled', 'claimsEnabled', 'checkinsPerIpHour', 'entryTtlHours', 'partyMax'] as const;
const LOBBY_NUMBER_KEYS: readonly string[] = ['maxLiveEntries', 'checkinsPerIpHour', 'entryTtlHours', 'partyMax'];

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** The sort-order box: blank means 0; a number is passed as a number and judged by the domain. */
function orderOf(fd: FormData): number | string {
  const raw = str(fd, 'sortOrder');
  if (raw === '') return 0;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

export async function setStoreDinerAppAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  const enabled = str(fd, 'enabled') === 'on';
  let r: { outcome: 'changed' | 'unchanged' };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) => setStoreDinerApp(tx, actor, { storeId, enabled }));
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err), typed: keepTyping(fd, DINER_STORE_SWITCH_EDIT, storeId, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, {
    ok: r.outcome === 'unchanged' ? 'Nothing changed.' : enabled ? 'The diner app is on at this store.' : 'The diner app is off at this store. Phones already joined are signed out on their next tap.',
  });
}

/** T-741 S1: save the store's lobby check-in record. One Save writes the values the user changed, or none. */
export async function setLobbySettingsAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  let r: { outcome: 'changed' | 'unchanged' };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) =>
      setLobbySettings(tx, actor, {
        storeId,
        enabled: str(fd, 'enabled') === 'on',
        paused: str(fd, 'paused') === 'on',
        maxLiveEntries: str(fd, 'maxLiveEntries'),
        birthdayEnabled: str(fd, 'birthdayEnabled') === 'on',
        claimsEnabled: str(fd, 'claimsEnabled') === 'on',
        checkinsPerIpHour: str(fd, 'checkinsPerIpHour'),
        entryTtlHours: str(fd, 'entryTtlHours'),
        partyMax: str(fd, 'partyMax'),
        // What the page showed when it loaded: the domain writes only what differs, so a stale switch cannot undo a POS Pause/Resume.
        original: Object.fromEntries(LOBBY_KEYS.flatMap((k) => (fd.has(`orig_${k}`) ? [[k, LOBBY_NUMBER_KEYS.includes(k) ? str(fd, `orig_${k}`) : str(fd, `orig_${k}`) === 'true']] : []))),
      }),
    );
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err), typed: keepTyping(fd, LOBBY_SETTINGS_EDIT, storeId, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: r.outcome === 'unchanged' ? 'Nothing changed.' : 'Lobby check-in saved.' });
}

/** T-731 ruling 4: set, change or clear the store's Google review link. */
export async function setReviewLinkAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  let r: { outcome: 'changed' | 'unchanged'; url: string | null };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) => setStoreReviewLink(tx, actor, { storeId, url: str(fd, 'url') }));
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err), typed: keepTyping(fd, DINER_REVIEW_LINK_EDIT, storeId, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: r.outcome === 'unchanged' ? 'Nothing changed.' : r.url === null ? 'The Google review link is cleared. No diner is offered one.' : 'The Google review link is saved.' });
}

export async function createBannerAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      const storedFileId = await resolveUploadedFile(tx, actor, fd, 'image', { purpose: 'diner_banner', storeId });
      return createDinerBanner(tx, actor, { storeId, storedFileId, clickBehavior: str(fd, 'clickBehavior'), linkUrl: str(fd, 'linkUrl'), sortOrder: orderOf(fd), active: str(fd, 'active') === 'on' });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: 'Banner added.' });
}

export async function updateBannerAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  const bannerId = str(fd, 'bannerId');
  let r: { outcome: 'updated' | 'unchanged' };
  try {
    r = await withOrgPrincipal(actor.orgId, async (tx) => {
      const storedFileId = await resolveUploadedFile(tx, actor, fd, 'image', { purpose: 'diner_banner', storeId });
      return updateDinerBanner(tx, actor, { storeId, bannerId, storedFileId: storedFileId ?? undefined, clickBehavior: str(fd, 'clickBehavior'), linkUrl: str(fd, 'linkUrl'), sortOrder: orderOf(fd), active: str(fd, 'active') === 'on' });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err), typed: keepTyping(fd, DINER_BANNER_EDIT, bannerId, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: r.outcome === 'unchanged' ? 'Nothing changed.' : 'Banner saved.' });
}

/** "Delete" a banner: it is set inactive and the row is kept. */
export async function deactivateBannerAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => deactivateDinerBanner(tx, actor, { storeId, bannerId: str(fd, 'bannerId') }));
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: 'Banner set inactive. Diners stop seeing it.' });
}

export async function endCodeAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  let signedOut: number;
  try {
    ({ signedOut } = await withOrgPrincipal(actor.orgId, (tx) => endDinerJoinCode(tx, actor, { storeId, codeId: str(fd, 'codeId') })));
  } catch (err) {
    return await redirectWithFlash(PAGE, { store: storeId }, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, { store: storeId }, { ok: signedOut === 0 ? 'Code ended. No phones had joined.' : `Code ended. ${signedOut} ${signedOut === 1 ? 'phone is' : 'phones are'} signed out.` });
}
