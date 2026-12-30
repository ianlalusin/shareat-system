/**
 * T-778 - the online ordering form through the REAL server action (session mocked): an admin, a manager whose wallet boxes are locked, both switches off, a
 * refused save, the wallet QR, and a second save after a note of several lines, on real PostgreSQL.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({ requireActor: vi.fn(async () => h.actor) }));

import { closeDb } from '@shareat/db';
import { getOnlineSettings, inMemoryDriver, setStorageDriver, type OnlineSettings } from '@shareat/domain';
import { captureRedirect, currentJar, outcomeOf, resetJar } from '../helpers/flash-jar';
import { decodeFlash } from '../../src/lib/flash';
import { asOrg, fixture, sql, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { setOnlineSettingsAction } from '../../src/app/settings/online-ordering/actions';

setStorageDriver(inMemoryDriver());
afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

const PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
);
const SWITCHES = ['pickupOn', 'deliveryOn'];
const WALLET = ['walletName', 'walletNumber', 'walletQrFileId'];

type Edits = Partial<Record<keyof OnlineSettings, string | boolean>>;

/** The post a browser makes: the loaded values as hidden `orig_` inputs, a switch posted only when on, and a locked box not posted at all. */
async function post(f: Fx, who: Fx['admin'], edits: Edits, o: { locked?: boolean; extra?: Record<string, string | Blob> } = {}) {
  const { hasRow: _hasRow, ...loaded } = await asOrg(f.orgId, (tx) => getOnlineSettings(tx, who, { storeId: f.storeId }));
  const next: Record<string, string | boolean> = { ...loaded, ...edits };
  const fd = new FormData();
  fd.set('storeId', f.storeId);
  for (const [k, v] of Object.entries(loaded)) fd.set(`orig_${k}`, String(v));
  for (const [k, v] of Object.entries(next)) {
    if (o.locked && WALLET.includes(k)) continue;
    if (k === 'walletQrFileId' && !('walletQrFileId' in edits)) continue;
    if (SWITCHES.includes(k)) {
      if (v) fd.set(k, 'on');
    } else fd.set(k, String(v).replace(/\n/g, '\r\n'));
  }
  for (const [k, v] of Object.entries(o.extra ?? {})) fd.set(k, v);
  h.actor = who;
  resetJar();
  return outcomeOf(await captureRedirect(() => setOnlineSettingsAction(fd)));
}
const row = async (f: Fx) =>
  (await sql<Record<string, unknown>[]>`select pickup_on, delivery_on, delivery_fee, prep_minutes, wallet_name, wallet_number, wallet_qr_file_id, service_note from site_store_settings where org_id = ${f.orgId}`)[0];

describe('setOnlineSettingsAction', () => {
  it('an admin saves the wallet and the rest; an identical second post says Nothing changed', async () => {
    const f = await fixture();
    const first = await post(f, f.admin, { walletName: 'Test Wallet', walletNumber: '09000000000', prepMinutes: '45' });
    expect(first.flash.ok).toBe('Online ordering saved.');
    expect(await row(f)).toMatchObject({ wallet_name: 'Test Wallet', wallet_number: '09000000000', prep_minutes: 45, pickup_on: true });
    expect((await post(f, f.admin, {})).flash.ok).toBe('Nothing changed.');
  });

  it('a manager whose wallet boxes are not posted saves the rest and keeps the wallet', async () => {
    const f = await fixture();
    await post(f, f.admin, { walletName: 'Test Wallet', walletNumber: '09000000000' });
    const out = await post(f, f.manager, { prepMinutes: '50' }, { locked: true });
    expect(out.flash.ok).toBe('Online ordering saved.');
    expect(await row(f)).toMatchObject({ wallet_name: 'Test Wallet', wallet_number: '09000000000', prep_minutes: 50 });
  });

  it('both switches off are saved as off', async () => {
    const f = await fixture();
    await post(f, f.admin, { deliveryOn: true, deliveryFee: '50' });
    expect((await post(f, f.admin, { pickupOn: false, deliveryOn: false })).flash.ok).toBe('Online ordering saved.');
    expect(await row(f)).toMatchObject({ pickup_on: false, delivery_on: false });
  });

  it('a refused save says why and writes nothing', async () => {
    const f = await fixture();
    const out = await post(f, f.admin, { deliveryOn: true, prepMinutes: '55' });
    expect(out.flash.error).toBe('Type a delivery fee before you turn delivery on.');
    expect(out.flash.ok).toBeUndefined();
    expect(await row(f)).toBeUndefined();
  });

  it('a refused save keeps the picked QR for the form to post again', async () => {
    const f = await fixture();
    const id = '0190a000-0000-7000-8000-000000000001';
    const out = await post(f, f.admin, { deliveryOn: true }, { extra: { __changed: 'deliveryOn', walletQrFileId: id } });
    expect(out.flash.error).toBeTruthy();
    const payload = decodeFlash(currentJar().get('shareat_flash')!.value);
    expect(JSON.stringify(payload)).toContain(id);
  });

  it('a note of several lines with a map position and radius is not called stale on the next save', async () => {
    const f = await fixture();
    const first = await post(f, f.admin, { lat: '14.5', lng: '121', deliveryRadiusKm: '5', serviceNote: 'First line\nSecond line\nThird line' });
    expect(first.flash.ok).toBe('Online ordering saved.');
    expect(await row(f)).toMatchObject({ service_note: 'First line\nSecond line\nThird line' });
    const second = await post(f, f.admin, { prepMinutes: '35' });
    expect(second.flash.error).toBeUndefined();
    expect(second.flash.ok).toBe('Online ordering saved.');
  });

  it('the QR: a file posted without JavaScript is saved, Removed takes it off, and a manager posting Removed is refused', async () => {
    const f = await fixture();
    const file = new File([PNG], 'qr.png', { type: 'image/png' });
    expect((await post(f, f.admin, {}, { extra: { walletQr: file } })).flash.ok).toBe('Online ordering saved.');
    const saved = (await row(f))!.wallet_qr_file_id;
    expect(saved).toBeTruthy();

    const refused = await post(f, f.manager, {}, { locked: true, extra: { walletQrRemoved: '1' } });
    expect(refused.flash.error).toBeTruthy();
    expect((await row(f))!.wallet_qr_file_id).toBe(saved);

    expect((await post(f, f.admin, {}, { extra: { walletQrRemoved: '1' } })).flash.ok).toBe('Online ordering saved.');
    expect((await row(f))!.wallet_qr_file_id).toBeNull();
  });
});
