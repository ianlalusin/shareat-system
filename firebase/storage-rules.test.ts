/**
 * T-659 S2 - the private bucket's one exception: a provisioned terminal CREATES its own face-punch photo, and nothing can read it back.
 * ⚠️ Needs the Storage emulator (port 9199, add `storage` to `--only` and to firebase.json emulators). Java and the emulators are NOT installed on the machine this slice was built on, so
 * this file was written and NOT run there; `tests/unit/t659-s2-rules-and-guards.test.ts` proves the rules TEXT instead.
 */
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { getBytes, ref, uploadBytes } from 'firebase/storage';
import { afterAll, beforeAll, describe, it } from 'vitest';

let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'shareat-rules', storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 } });
});
afterAll(async () => env?.cleanup());

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const terminal = (deviceId: string) => env.authenticatedContext(`terminal:${deviceId}`, { deviceId, storeId: 'store-lipa' }).storage();
const person = () => env.authenticatedContext('person:alice').storage();

describe('T-659 S2 - punch photos', () => {
  it('a terminal creates a JPEG under ITS OWN device id', async () => {
    await assertSucceeds(uploadBytes(ref(terminal('dev-1'), 'punch-photos/dev-1/cp-12345678.jpg'), jpeg, { contentType: 'image/jpeg' }));
  });
  it('a terminal cannot write into another terminal\'s folder, and a person cannot write at all', async () => {
    await assertFails(uploadBytes(ref(terminal('dev-1'), 'punch-photos/dev-2/cp-12345678.jpg'), jpeg, { contentType: 'image/jpeg' }));
    await assertFails(uploadBytes(ref(person(), 'punch-photos/dev-1/cp-12345678.jpg'), jpeg, { contentType: 'image/jpeg' }));
  });
  it('only a JPEG within the size cap', async () => {
    await assertFails(uploadBytes(ref(terminal('dev-1'), 'punch-photos/dev-1/cp-12345679.jpg'), jpeg, { contentType: 'image/png' }));
    await assertFails(uploadBytes(ref(terminal('dev-1'), 'punch-photos/dev-1/cp-12345680.jpg'), new Uint8Array(200 * 1024), { contentType: 'image/jpeg' }));
  });
  it('nobody reads it back, its own terminal included, and it cannot be replaced', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => uploadBytes(ref(ctx.storage(), 'punch-photos/dev-1/cp-seeded01.jpg'), jpeg, { contentType: 'image/jpeg' }));
    await assertFails(getBytes(ref(terminal('dev-1'), 'punch-photos/dev-1/cp-seeded01.jpg')));
    await assertFails(uploadBytes(ref(terminal('dev-1'), 'punch-photos/dev-1/cp-seeded01.jpg'), jpeg, { contentType: 'image/jpeg' }));
  });
  it('the rest of the bucket is still closed to a terminal', async () => {
    await assertFails(uploadBytes(ref(terminal('dev-1'), 'orgs/x/receipts/a.jpg'), jpeg, { contentType: 'image/jpeg' }));
  });
});
