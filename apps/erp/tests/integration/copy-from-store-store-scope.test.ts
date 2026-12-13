/**
 * Copy from another store, through the REAL server action (session mocked, the T-390 idiom): the action loads the TARGET
 * store from the database and checks the admin PIN against it. Bug: it loaded the target with the org-level `store` entity
 * (no store of its own), so the store-scoped capability (manage_store_settings / set_menu_price) refused with "Pick a store first".
 * Fix: the `target_store` entity - a store is its own store. Mutant: point the action back at 'store' -> this file goes red.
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
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));

import { closeDb } from '@shareat/db';
import { hashPin, pinLookupHash } from '@shareat/auth';
import { createKitchenStation } from '@shareat/domain';
import { captureRedirect, outcomeOf, resetJar } from '../helpers/flash-jar';
import { asOrg, cast, sql } from '../../../../packages/domain/tests/integration/_fixtures/t401-s2-menu';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('copyFromStoreAction: the target store scopes the capability and the PIN check', () => {
  it('an administrator scoped to both stores copies kitchen stations A -> B with their PIN; a wrong PIN copies nothing', async () => {
    const c = await cast('copy-scope');
    const pin = String(300000 + Math.floor(Math.random() * 600000));
    await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
      values (${c.admin.personId}, 'pin', ${c.storeA}, ${await hashPin(pin)}, ${pinLookupHash(c.orgId, pin)})`;
    await asOrg(c.orgId, (tx) => createKitchenStation(tx, c.admin, { storeId: c.storeA, name: 'Grill' }));
    const stationsAtB = async () => (await sql<{ name: string }[]>`select name from kitchen_stations where store_id = ${c.storeB}`).map((r) => r.name);

    const { copyFromStoreAction } = await import('../../src/app/copy-from-store/actions');
    const run = async (adminPin: string) => {
      const fd = new FormData();
      fd.set('kind', 'kitchen');
      fd.set('storeId', c.storeA);
      fd.set('sourceStoreId', c.storeA);
      fd.append('targetStoreId', c.storeB);
      fd.set('adminPin', adminPin);
      resetJar();
      h.actor = c.admin;
      return outcomeOf(await captureRedirect(() => copyFromStoreAction(fd)));
    };

    const wrong = await run(pin === '300000' ? '300001' : '300000');
    expect(wrong.flash.error, 'a wrong PIN is refused for the PIN, not for a missing store').toBeTruthy();
    expect(wrong.flash.error).not.toMatch(/Pick a store first/);
    expect(await stationsAtB()).toEqual([]);

    const ok = await run(pin);
    expect(ok.flash.error, 'no refusal').toBeUndefined();
    expect(ok.flash.ok).toMatch(/1 added/);
    expect(await stationsAtB()).toEqual(['Grill']);
  });
});
