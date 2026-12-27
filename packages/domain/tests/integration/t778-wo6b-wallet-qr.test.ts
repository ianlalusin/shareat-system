/**
 * T-778 WO-6b - the wallet's QR picture: who may upload, save and read it, what the sweep keeps, and the signed link on the customer's order page, on real PostgreSQL.
 * MUTANT INDEX: the wallet check dropped for the QR; the link returned for any status; the QR left out of the file reference list; the link logged.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { closeDb, RefusalError } from '@shareat/db';
import { logger } from '@shareat/core/logger';
import {
  canReadFile,
  canUploadFile,
  getOnlineSettings,
  getSiteOrderStatus,
  inMemoryDriver,
  setOnlineSettings,
  setStorageDriver,
  sweepOrphanedFiles,
  uploadFile,
  type OnlineSettings,
} from '@shareat/domain';
import { asOrg, fixture, sql, type Fx } from './_fixtures/t525-pos';
import { codeToken, onlineShop, phoneNo, placed, SECRET, type Shop } from './_fixtures/site-order';

const PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
);

let driver = inMemoryDriver();
beforeEach(() => {
  driver = inMemoryDriver();
  setStorageDriver(driver);
});
afterAll(async () => {
  setStorageDriver(null);
  vi.restoreAllMocks();
  await closeDb();
  await sql.end({ timeout: 5 });
});

type Values = Partial<Record<keyof OnlineSettings, unknown>>;
type Who = Fx['admin'];

const load = (f: Fx, who: Who = f.admin) => asOrg(f.orgId, (tx) => getOnlineSettings(tx, who, { storeId: f.storeId }));
async function save(f: Fx, who: Who, edits: Values, o: { original?: Values; lockedWallet?: boolean } = {}) {
  const original: Values = o.original ?? (await load(f, who));
  const values: Values = { ...original, ...edits };
  if (o.lockedWallet) {
    delete values.walletName;
    delete values.walletNumber;
    delete values.walletQrFileId;
  }
  return asOrg(f.orgId, (tx) => setOnlineSettings(tx, who, { storeId: f.storeId, values, original }));
}
const upload = async (f: Fx, who: Who = f.admin, storeId: string | null = f.storeId, purpose: 'site_wallet_qr' | 'menu_item_photo' = 'site_wallet_qr') =>
  (await asOrg(f.orgId, (tx) => uploadFile(tx, who, { purpose, storeId, contentType: 'image/png', bytes: PNG }))).fileId;

const linkedTo = async (id: string) => (await sql<{ linked_to: string | null }[]>`select linked_to from stored_files where id = ${id}`)[0]?.linked_to;
const fileExists = async (id: string) => (await sql`select 1 from stored_files where id = ${id}`).length === 1;
const qrOf = async (orgId: string) => (await sql<{ wallet_qr_file_id: string | null }[]>`select wallet_qr_file_id from site_store_settings where org_id = ${orgId}`)[0]?.wallet_qr_file_id;
const audits = (orgId: string) => sql<{ before: Record<string, unknown>; after: Record<string, unknown> }[]>`
  select before, after from audit_log where org_id = ${orgId} and action = 'online_ordering.settings_set' order by occurred_at, id`;
const age = (orgId: string) => sql`update stored_files set uploaded_at = now() - interval '3 days' where org_id = ${orgId}`;
async function sentence(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
const GONE = 'That photo is no longer available - pick it again.';

describe('T-778 WO-6b - the wallet QR: upload, read and save', () => {
  it('only an admin at that store may upload it; a manager, staff and a missing store are refused', async () => {
    const f = await fixture();
    const can = (who: Who, storeId: string | null) => asOrg(f.orgId, (tx) => canUploadFile(tx, who, 'site_wallet_qr', storeId));
    expect(await can(f.admin, f.storeId)).toBe(true);
    expect(await can(f.manager, f.storeId)).toBe(false);
    expect(await can(f.counter, f.storeId)).toBe(false);
    expect(await can(f.admin, null)).toBe(false);
    for (const who of [f.manager, f.counter]) await expect(upload(f, who)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(upload(f, f.admin, null)).rejects.toBeInstanceOf(RefusalError);
    expect((await sql`select 1 from stored_files where org_id = ${f.orgId}`)).toHaveLength(0);
  });

  it('a manager of the store may open the saved picture; staff and another store\'s manager may not', async () => {
    const f = await fixture();
    const id = await upload(f);
    await save(f, f.admin, { walletQrFileId: id });
    const may = (who: Who) => asOrg(f.orgId, (tx) => canReadFile(tx, who, id));
    expect(await may(f.manager)).toBe(true);
    expect(await may(f.managerOther)).toBe(false);
    expect(await may(f.counter)).toBe(false);
  });

  it('a save that only changes the QR claims the file, and the audit row holds file ids only', async () => {
    const f = await fixture();
    await save(f, f.admin, { walletName: 'Test Wallet', walletNumber: '0917-000-4321' });
    const id = await upload(f);
    expect(await save(f, f.admin, { walletQrFileId: id })).toEqual({ outcome: 'changed' });
    expect(await qrOf(f.orgId)).toBe(id);
    expect(await linkedTo(id)).toBe(f.storeId);
    expect((await audits(f.orgId)).at(-1)).toEqual({ before: { walletQrFileId: '' }, after: { walletQrFileId: id } });
    expect((await load(f)).walletQrFileId).toBe(id);
    expect(await save(f, f.admin, {})).toEqual({ outcome: 'unchanged' });
  });

  it('a manager may not add, change or remove the QR, and may save the rest without posting it', async () => {
    const f = await fixture();
    const first = await upload(f);
    await save(f, f.admin, { walletQrFileId: first });
    const other = await upload(f);
    for (const walletQrFileId of [other, '']) {
      await expect(save(f, f.manager, { walletQrFileId, prepMinutes: '50' })).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await qrOf(f.orgId)).toBe(first);
    expect(await linkedTo(first)).toBe(f.storeId);
    expect(await save(f, f.manager, { prepMinutes: '50' }, { lockedWallet: true })).toEqual({ outcome: 'changed' });
    expect(await qrOf(f.orgId)).toBe(first);
  });

  it('a manager adding a first QR is refused', async () => {
    const f = await fixture();
    const id = await upload(f);
    await expect(save(f, f.manager, { walletQrFileId: id })).rejects.toBeInstanceOf(AuthorizationError);
    expect(await linkedTo(id)).toBeNull();
  });

  it('refuses a file of another store, another purpose, another person or an unknown id, and writes nothing', async () => {
    const f = await fixture();
    const elsewhere = await upload(f, f.admin, f.store2Id);
    const photo = await upload(f, f.admin, null, 'menu_item_photo');
    for (const walletQrFileId of [elsewhere, photo, randomUUID(), 'not-an-id']) {
      expect(await sentence(save(f, f.admin, { walletQrFileId, prepMinutes: '50' }))).toBe(GONE);
    }
    expect(await qrOf(f.orgId)).toBeUndefined();
    expect(await audits(f.orgId)).toHaveLength(0);
  });

  it('a replaced or removed picture is released to the sweep; the saved one survives the sweep even with no link [kills: QR left out of the reference list]', async () => {
    const f = await fixture();
    const first = await upload(f);
    await save(f, f.admin, { walletQrFileId: first });
    const second = await upload(f);
    await save(f, f.admin, { walletQrFileId: second });
    expect(await linkedTo(first)).toBeNull();
    await sql`update stored_files set linked_to = null where id = ${second}`;
    await age(f.orgId);
    expect(await sweepOrphanedFiles(f.orgId)).toMatchObject({ candidates: 1, removed: 1, referencedUnlinked: 1, failed: [] });
    expect(await fileExists(first)).toBe(false);
    expect(await fileExists(second)).toBe(true);

    await save(f, f.admin, { walletQrFileId: '' });
    expect(await qrOf(f.orgId)).toBeNull();
    await sweepOrphanedFiles(f.orgId);
    expect(await fileExists(second)).toBe(false);
  });

  it('two people changing the QR at once: one wins, the other is told to reload and their file stays unclaimed', async () => {
    const f = await fixture();
    await save(f, f.admin, { prepMinutes: '40' });
    const original = await load(f);
    const ids = [await upload(f), await upload(f)];
    const results = await Promise.allSettled(ids.map((walletQrFileId) => save(f, f.admin, { walletQrFileId }, { original })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as RefusalError).userMessage).toBe('Someone changed this. Reload the page.');
    const winner = (await qrOf(f.orgId))!;
    expect(await linkedTo(winner)).toBe(f.storeId);
    expect(await linkedTo(ids.find((x) => x !== winner)!)).toBeNull();
  });
});

async function giveQr(fx: Shop): Promise<string> {
  const id = randomUUID();
  const path = `orgs/${fx.orgId}/stores/${fx.storeId}/site_wallet_qr/${id}.png`;
  await driver.put({ path, bytes: PNG, contentType: 'image/png' });
  await sql`insert into stored_files (id, org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by, linked_to)
            values (${id}, ${fx.orgId}, ${fx.storeId}, 'site_wallet_qr', ${path}, 'image/png', ${PNG.length}, 'x', ${fx.personId}, ${fx.storeId})`;
  await sql`update site_store_settings set wallet_qr_file_id = ${id} where org_id = ${fx.orgId} and store_id = ${fx.storeId}`;
  return path;
}
const walletOrder = async (fx: Shop) => placed(fx, { checkoutToken: codeToken(phoneNo()), payMethod: 'wallet' });
const status = (fx: Shop, orderId: string, token: unknown) => getSiteOrderStatus({ orgId: fx.orgId, secret: SECRET, orderId, token, sessionToken: undefined });
const WALLET = { name: 'Test Wallet', number: '09000000000' };

describe('T-778 WO-6b - the QR link on the order page', () => {
  it('the owner gets a signed link good for 120 seconds while payment is awaited, and nothing logs it [kills: the link logged]', async () => {
    const fx = await onlineShop('wo6b-link');
    const path = await giveQr(fx);
    const out = await walletOrder(fx);
    const sign = vi.spyOn(driver, 'signedUrl');
    const logs = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level));
    const answer = await status(fx, out.orderId, out.publicToken);
    expect(answer.paymentWallet).toEqual({ ...WALLET, qrUrl: expect.stringContaining('memory://') });
    expect(sign).toHaveBeenCalledWith(path, 120);
    const logged = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
    expect(logged).not.toContain('memory://');
    expect(logged).not.toContain(path);
    logs.forEach((spy) => spy.mockRestore());
  });

  it('gives none after confirmation or expiry, and a stranger learns nothing [kills: the link returned for any status]', async () => {
    const fx = await onlineShop('wo6b-status');
    await giveQr(fx);
    const out = await walletOrder(fx);
    const sign = vi.spyOn(driver, 'signedUrl');
    for (const stored of ['placed', 'accepted', 'completed', 'cancelled', 'rejected', 'expired']) {
      await sql`update site_orders set status = ${stored} where id = ${out.orderId}`;
      expect((await status(fx, out.orderId, out.publicToken)).paymentWallet, stored).toBeNull();
    }
    await sql`update site_orders set status = 'awaiting_payment', created_at = now() - interval '30 days' where id = ${out.orderId}`;
    expect((await status(fx, out.orderId, out.publicToken)).paymentWallet).toBeNull();
    await sql`update site_orders set created_at = now() where id = ${out.orderId}`;
    await expect(status(fx, out.orderId, 'someone-else')).rejects.toMatchObject({ status: 404 });
    expect(sign).not.toHaveBeenCalled();
  });

  it('gives no wallet and no link while the wallet name or number is empty, though the picture is saved', async () => {
    const fx = await onlineShop('wo6b-empty');
    await giveQr(fx);
    const out = await walletOrder(fx);
    const sign = vi.spyOn(driver, 'signedUrl');
    await sql`update site_store_settings set wallet_number = null where org_id = ${fx.orgId}`;
    expect((await status(fx, out.orderId, out.publicToken)).paymentWallet).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });

  it('with no QR, or a storage failure, the rest of the answer still arrives and qrUrl is null', async () => {
    const fx = await onlineShop('wo6b-fail');
    const out = await walletOrder(fx);
    expect((await status(fx, out.orderId, out.publicToken)).paymentWallet).toEqual({ ...WALLET, qrUrl: null });
    await giveQr(fx);
    vi.spyOn(driver, 'signedUrl').mockRejectedValue(new Error('storage is down'));
    const answer = await status(fx, out.orderId, out.publicToken);
    expect(answer).toMatchObject({ ok: true, status: 'awaiting_payment', paymentWallet: { ...WALLET, qrUrl: null } });
  });
});
