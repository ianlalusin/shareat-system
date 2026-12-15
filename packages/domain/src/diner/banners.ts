/**
 * T-727 - the diner app's promo banners (v1 "flash ads"), ERP side and diner side. docs/tasks/727-diner-erp-controls.md rule 5.
 *
 * STAFF: add, edit and set inactive, each `authorize(manage_customer_app)` at the store FIRST, then judged, then written and audited in the same transaction. The image is a
 * `stored_files` row of purpose `diner_banner` that the caller uploaded (`uploadFile`) and this module CLAIMS for the banner (`claimUpload`), so the orphan sweep leaves it.
 * "Delete" is `deactivateDinerBanner`: the row is kept. A tap either closes the banner (`close`, no link) or opens a link (`link`: https only, at most 500 characters).
 *
 * DINER: `loadDinerBanners` reads the ACTIVE banners of ONE store under the SYSTEM principal (the diner role has no grant on diner_banners or stored_files; staff face photos live in
 * stored_files) and returns each image as a short-lived signed link. The caller has already proved the phone belongs to that store's open table (`checkDinerParticipant`).
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, dinerBannersRepo, withSystemOrgPrincipal, type Tx } from '@shareat/db';
import { claimUpload, signFileRead } from '../files';
import { uuidInput, wholeNumber } from '../pos/shared';
import { gone, refuse } from '../shared/refusal';

const CAPABILITY = 'manage_customer_app' as const;

export const DINER_BANNER_LINK_MAX = 500;
/** How long a banner image link lives. The phone fetches it at once; a screenshot of the link is dead in five minutes. */
export const DINER_BANNER_SIGNED_SECONDS = 300;

export type BannerClick = 'close' | 'link';

export interface BannerInput {
  readonly clickBehavior: unknown;
  readonly linkUrl?: unknown;
  readonly sortOrder?: unknown;
  readonly active?: unknown;
}

/** The click and its link, judged. A banner that closes has no link (whatever was typed is dropped); one that opens a link needs an https link of at most 500 characters. */
export function checkBannerClick(input: { clickBehavior: unknown; linkUrl?: unknown }): { clickBehavior: BannerClick; linkUrl: string | null } {
  if (input.clickBehavior !== 'close' && input.clickBehavior !== 'link') throw refuse('diner banner: unknown click behaviour', 'Choose what a tap does: close the banner, or open a link.');
  if (input.clickBehavior === 'close') return { clickBehavior: 'close', linkUrl: null };
  const raw = typeof input.linkUrl === 'string' ? input.linkUrl.trim() : '';
  if (raw === '') throw refuse('diner banner: link missing', 'Add the link a tap opens, or choose to close the banner instead.');
  let ok = raw.length <= DINER_BANNER_LINK_MAX && /^https:\/\/[^\s]+$/.test(raw);
  if (ok) {
    try {
      ok = new URL(raw).hostname !== '';
    } catch {
      ok = false;
    }
  }
  if (!ok) throw refuse('diner banner: link is not https or too long', `The link must start with https:// and be at most ${DINER_BANNER_LINK_MAX} characters.`);
  return { clickBehavior: 'link', linkUrl: raw };
}

function sortOrderOf(raw: unknown): number {
  return wholeNumber(raw === undefined || raw === '' ? 0 : raw, { what: 'The order', min: 0, max: 1000 });
}

const shapeOf = (r: { clickBehavior: string; linkUrl: string | null; sortOrder: number; active: boolean }) => ({ click: r.clickBehavior, hasLink: r.linkUrl !== null, sortOrder: r.sortOrder, active: r.active });

/** Add a banner from an image the caller just uploaded (purpose `diner_banner`, this store). It starts active unless `active` is false. */
export async function createDinerBanner(tx: Tx, actor: Actor, input: BannerInput & { storeId: unknown; storedFileId: unknown }): Promise<{ id: string }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  if (input.storedFileId === null || input.storedFileId === undefined || input.storedFileId === '') throw refuse('diner banner: no image', 'Choose the banner image first.');
  const fileId = uuidInput(input.storedFileId, 'That image');
  const click = checkBannerClick(input);
  const sortOrder = sortOrderOf(input.sortOrder);
  const active = input.active === undefined ? true : input.active === true;
  const row = await dinerBannersRepo.insert(tx, { orgId: actor.orgId, storeId, storedFileId: fileId, clickBehavior: click.clickBehavior, linkUrl: click.linkUrl, active, sortOrder, by: actor.personId });
  await claimUpload(tx, actor, { fileId, purpose: 'diner_banner', storeId, linkTo: row.id });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_banner.created',
    storeId,
    entityId: row.id,
    before: null,
    after: shapeOf(row),
    source: 'web',
  });
  return { id: row.id };
}

/** Edit one banner: the tap, the link, the order, on or off and, when `storedFileId` is given, a new image (claimed; the old one stays for the audit trail and the sweep). */
export async function updateDinerBanner(
  tx: Tx,
  actor: Actor,
  input: BannerInput & { storeId: unknown; bannerId: unknown; storedFileId?: unknown },
): Promise<{ outcome: 'updated' | 'unchanged' }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const bannerId = uuidInput(input.bannerId, 'That banner');
  const before = await dinerBannersRepo.getForStore(tx, actor.orgId, storeId, bannerId, true);
  if (!before) throw gone(`diner banner: ${bannerId} not at store ${storeId}`, 'banner');
  const click = checkBannerClick(input);
  const sortOrder = sortOrderOf(input.sortOrder);
  const active = input.active === true;
  const newFileId = input.storedFileId === undefined || input.storedFileId === '' ? null : uuidInput(input.storedFileId, 'That image');
  const same = before.clickBehavior === click.clickBehavior && before.linkUrl === click.linkUrl && before.sortOrder === sortOrder && before.active === active && newFileId === null;
  if (same) return { outcome: 'unchanged' };
  await dinerBannersRepo.update(tx, actor.orgId, storeId, bannerId, { clickBehavior: click.clickBehavior, linkUrl: click.linkUrl, sortOrder, active, ...(newFileId ? { storedFileId: newFileId } : {}), by: actor.personId });
  if (newFileId) await claimUpload(tx, actor, { fileId: newFileId, purpose: 'diner_banner', storeId, linkTo: bannerId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_banner.updated',
    storeId,
    entityId: bannerId,
    before: shapeOf(before),
    after: { ...shapeOf({ clickBehavior: click.clickBehavior, linkUrl: click.linkUrl, sortOrder, active }), imageReplaced: newFileId !== null },
    source: 'web',
  });
  return { outcome: 'updated' };
}

/** "Delete" a banner: it is set inactive and the row is kept. A repeat writes nothing. */
export async function deactivateDinerBanner(tx: Tx, actor: Actor, input: { storeId: unknown; bannerId: unknown }): Promise<{ outcome: 'deactivated' | 'unchanged' }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const bannerId = uuidInput(input.bannerId, 'That banner');
  const before = await dinerBannersRepo.getForStore(tx, actor.orgId, storeId, bannerId, true);
  if (!before) throw gone(`diner banner: ${bannerId} not at store ${storeId}`, 'banner');
  if (!before.active) return { outcome: 'unchanged' };
  await dinerBannersRepo.update(tx, actor.orgId, storeId, bannerId, { active: false, by: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_banner.deactivated',
    storeId,
    entityId: bannerId,
    before: shapeOf(before),
    after: { ...shapeOf(before), active: false },
    source: 'web',
  });
  return { outcome: 'deactivated' };
}

export interface DinerBannerView {
  readonly id: string;
  /** A signed link, good for `DINER_BANNER_SIGNED_SECONDS`. Never stored, never logged. */
  readonly imageUrl: string;
  readonly clickBehavior: BannerClick;
  readonly linkUrl: string | null;
}

/**
 * The active banners of one store for a diner's phone, each image a short-lived signed link. The signing happens AFTER the database transaction ends (a slow signing call must not
 * hold a pooled connection). The system principal reads diner_banners rows of THIS org and store only; the caller passes the store of the phone's own table.
 */
export async function loadDinerBanners(input: { orgId: string; storeId: string }): Promise<DinerBannerView[]> {
  const rows = await withSystemOrgPrincipal(input.orgId, (tx) => dinerBannersRepo.listActiveForStore(tx, input.orgId, input.storeId));
  const out: DinerBannerView[] = [];
  for (const r of rows) {
    const { url } = await signFileRead({ storagePath: r.storagePath, contentType: r.contentType, expiresInSeconds: DINER_BANNER_SIGNED_SECONDS });
    out.push({ id: r.id, imageUrl: url, clickBehavior: r.clickBehavior, linkUrl: r.linkUrl });
  }
  return out;
}
