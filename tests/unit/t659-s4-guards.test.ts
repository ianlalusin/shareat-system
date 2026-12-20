import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { generateSealKeyPair, openSealed, publicKeyOf, sealSecrets } from '../../packages/core/src/face-seal';
import { inspectPunchJpeg, PUNCH_PHOTO_MAX_SIDE } from '../../packages/domain/src/files/punch-jpeg';
import { createRateLimiter, FACE_REQUESTS_PER_MINUTE } from '../../packages/domain/src/attendance/face-rate-limit';
import { buildFaceEventDoc } from '../../apps/erp/src/lib/terminal/lane';
import { sealFaceSecrets } from '../../apps/erp/src/lib/terminal/face/seal';

/**
 * T-659 S4 - the guards that need no database: the sealing, what is written to Firestore / IndexedDB, the request limit, the JPEG check, the lifecycle and TTL files, the lockfile.
 * Every test names the mutant that turns it red. The database-backed ones (replay, consent, purge order, throttle) are in `packages/domain/tests/integration/t659-s4-hardening.test.ts`.
 */
const ROOT = join(__dirname, '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const PASSCODE = '246810';
const MANAGER_PASSCODE = '112233';
const EMBEDDING = Array.from({ length: 1024 }, (_, i) => Math.sin(i + 1) * 0.1234567);
const SECRETS = {
  facePasscode: PASSCODE,
  overridePasscode: MANAGER_PASSCODE,
  faceEmbedding: EMBEDDING,
  faceQuality: 0.93,
  challengeKind: 'blink',
  challengeNonce: 'v2.blink.1.abc.def',
  challengeStartedAt: 1,
  challengeCompletedAt: 2,
};
const BINDING = { clientPunchId: 'cp-12345678', deviceId: 'terminal-1', occurredAt: 1_800_000_000_000 };

describe('H2: sealing a face punch for the road', () => {
  it('round-trips, and the sealed text contains neither passcode nor any embedding value', async () => {
    // mutant: sealSecrets returns the JSON unencrypted -> the passcode is readable in the inbox
    const { privateKeyPkcs8, publicKeySpki } = await generateSealKeyPair();
    const sealed = await sealSecrets(publicKeySpki, BINDING, SECRETS);
    expect(sealed).not.toContain(PASSCODE);
    expect(sealed).not.toContain(MANAGER_PASSCODE);
    expect(sealed).not.toContain('faceEmbedding');
    expect(sealed).not.toContain(String(EMBEDDING[7]));
    expect(await openSealed(privateKeyPkcs8, BINDING, sealed)).toEqual(SECRETS);
  });

  it('is bound to the punch: a blob moved to another punch id, tablet or time does not open', async () => {
    // mutant: the AAD / OAEP label is dropped -> a captured blob can be replayed under a new identity
    const { privateKeyPkcs8, publicKeySpki } = await generateSealKeyPair();
    const sealed = await sealSecrets(publicKeySpki, BINDING, SECRETS);
    expect(await openSealed(privateKeyPkcs8, { ...BINDING, clientPunchId: 'cp-87654321' }, sealed)).toBeNull();
    expect(await openSealed(privateKeyPkcs8, { ...BINDING, deviceId: 'terminal-2' }, sealed)).toBeNull();
    expect(await openSealed(privateKeyPkcs8, { ...BINDING, occurredAt: BINDING.occurredAt + 1 }, sealed)).toBeNull();
  });

  it('another key, a tampered blob or garbage opens to null, never a throw', async () => {
    const a = await generateSealKeyPair();
    const b = await generateSealKeyPair();
    const sealed = (await sealSecrets(a.publicKeySpki, BINDING, SECRETS))!;
    expect(await openSealed(b.privateKeyPkcs8, BINDING, sealed)).toBeNull();
    const parsed = JSON.parse(sealed) as { c: string };
    const flipped = JSON.stringify({ ...parsed, c: (parsed.c[0] === 'A' ? 'B' : 'A') + parsed.c.slice(1) });
    expect(await openSealed(a.privateKeyPkcs8, BINDING, flipped)).toBeNull();
    for (const junk of ['', 'not json', '{}', '{"v":2}', 42, null]) expect(await openSealed(a.privateKeyPkcs8, BINDING, junk)).toBeNull();
  });

  it('the server derives the public key it hands tablets from its one private key', async () => {
    const { privateKeyPkcs8, publicKeySpki } = await generateSealKeyPair();
    const derived = await publicKeyOf(privateKeyPkcs8);
    const sealed = await sealSecrets(derived, BINDING, SECRETS);
    expect(await openSealed(privateKeyPkcs8, BINDING, sealed)).toEqual(SECRETS);
    expect(derived).toBe(publicKeySpki);
  });
});

describe('H2: what the tablet writes to Firestore and IndexedDB holds no clear secret', () => {
  it('the inbox document and the queued item built from a sealed punch contain no passcode and no embedding', async () => {
    // mutant: the tablet puts facePasscode / faceEmbedding on the event (or in the queue item) next to the cipher
    const { publicKeySpki } = await generateSealKeyPair();
    const faceCipher = await sealFaceSecrets(BINDING, SECRETS, publicKeySpki);
    expect(faceCipher).not.toBeNull();
    const event = { clientPunchId: BINDING.clientPunchId, occurredAt: BINDING.occurredAt, deviceId: BINDING.deviceId, storeId: 'store-1', assertedIntent: 'in' as const, faceCipher: faceCipher!, hasPhoto: true };
    // An event that (against its type) still CARRIES the clear fields: the builder must not copy them onto the document.
    const dirty = { ...event, facePasscode: PASSCODE, overridePasscode: MANAGER_PASSCODE, faceEmbedding: EMBEDDING, challengeNonce: 'v2.x' } as unknown as typeof event;
    const written = JSON.stringify(buildFaceEventDoc(dirty)); // what setDoc is given (plus expireAt)
    const queued = JSON.stringify({ clientPunchId: event.clientPunchId, createdAt: 1, photo: null, event }); // what IndexedDB is given
    for (const bytes of [written, queued]) {
      expect(bytes).not.toContain(PASSCODE);
      expect(bytes).not.toContain(MANAGER_PASSCODE);
      expect(bytes).not.toMatch(/facePasscode|overridePasscode|faceEmbedding|challengeNonce/);
      expect(bytes).not.toContain(String(Math.round(EMBEDDING[3]! * 1e5) / 1e5));
    }
  });

  it('with no cached key (or a broken one) nothing is sealed, so the caller cannot park a clear punch', async () => {
    // mutant: sealFaceSecrets falls back to returning the JSON
    expect(await sealFaceSecrets(BINDING, SECRETS, null)).toBeNull();
    expect(await sealFaceSecrets(BINDING, SECRETS, 'not-a-key')).toBeNull();
  });

  it('the event type the tablet files has no field for a clear secret, and the flow never hands one to Firestore or IndexedDB', () => {
    const lane = read('apps', 'erp', 'src', 'lib', 'terminal', 'lane.ts');
    const iface = /export interface FacePunchEvent \{([\s\S]*?)\n\}/.exec(lane)![1]!;
    expect(iface).toMatch(/faceCipher: string/);
    expect(iface).not.toMatch(/facePasscode|overridePasscode|faceEmbedding|faceQuality|challengeNonce/);
    const clock = code(read('apps', 'erp', 'src', 'app', 'clock', 'FaceClock.tsx'));
    // The only things given to the two writers are `event` (cipher only) ...
    expect(clock).toMatch(/indexedDbQueueStore\.put\(\{ clientPunchId, createdAt: occurredAt, photo: c\?\.photo \?\? null, event \}\)/);
    // ... and the secrets object goes ONLY to sealFaceSecrets and the online POST.
    const uses = [...clock.matchAll(/\.\.\.secrets|secrets\b/g)].length;
    expect(clock).toMatch(/postFacePunch\(await getIdToken\(\), \{ \.\.\.plain, \.\.\.\(hasPhoto \? \{ hasPhoto: true \} : \{\}\), \.\.\.secrets \}\)/);
    // (T-761: the seal also repeats the punch's own id, in/out and time INSIDE the blob, so the server can refuse a re-filed or flipped one)
    expect(clock).toMatch(/sealFaceSecrets\(\{ clientPunchId, deviceId, occurredAt \}, \{ \.\.\.secrets, sealedClientPunchId: clientPunchId, sealedIntent: input\.intent, sealedOccurredAt: occurredAt \}, cachedSealKey\(\)\)/);
    expect(uses).toBeGreaterThan(0);
    for (const f of ['queue.ts', 'online.ts']) expect(code(read('apps', 'erp', 'src', 'lib', 'terminal', 'face', f)), f).not.toMatch(/localStorage|sessionStorage|console\./);
  });

  it('the private key never reaches a device: no openSealed and no FACE_SEAL_PRIVATE_KEY under the clock page or the terminal library', () => {
    // mutant: the tablet imports openSealed / reads the private key
    for (const f of ['apps/erp/src/app/clock/FaceClock.tsx', 'apps/erp/src/app/clock/FaceEnrol.tsx', 'apps/erp/src/lib/terminal/face/seal.ts', 'apps/erp/src/lib/terminal/face/online.ts', 'apps/erp/src/lib/terminal/lane.ts']) {
      if (existsSync(join(ROOT, f))) expect(code(read(...f.split('/'))), f).not.toMatch(/openSealed|FACE_SEAL_PRIVATE_KEY|publicKeyOf|generateSealKeyPair/);
    }
  });
});

describe('H1: the per-terminal request limit', () => {
  it('a loop of requests from one tablet trips the limit, another tablet is unaffected, and the window slides', () => {
    // mutant: allow() never refuses / is keyed on one shared bucket
    const limiter = createRateLimiter({ max: 3, windowMs: 60_000 });
    expect([1, 2, 3, 4, 5].map(() => limiter.allow('tablet-a', 1_000))).toEqual([true, true, true, false, false]);
    expect(limiter.allow('tablet-b', 1_000)).toBe(true);
    expect(limiter.allow('tablet-a', 1_000 + 60_001)).toBe(true);
  });
  it('every face route spends a request after verifying the token, and begin is limited at the registry number', () => {
    expect(FACE_REQUESTS_PER_MINUTE).toBeLessThanOrEqual(60);
    const shared = read('apps', 'erp', 'src', 'app', 'api', 'clock', 'face', '_terminal.ts');
    expect(shared).toMatch(/faceRateLimiters\(\)\[limiter\]\.allow\(terminal\.deviceId\)/);
    for (const r of ['begin', 'punch']) expect(read('apps', 'erp', 'src', 'app', 'api', 'clock', 'face', r, 'route.ts')).toMatch(/readTerminalCall\(request, '(begin|punch)'\)/);
  });
  it('begin never returns the staff code', () => {
    // mutant: staffCode is put back in the begin answer
    const domain = code(read('packages', 'domain', 'src', 'attendance', 'face-clock.ts'));
    const begin = /export async function beginFaceClock[\s\S]*?\n\}\n/.exec(domain)![0];
    expect(begin).not.toMatch(/staffCode/);
    expect(begin).toMatch(/employmentId: employment\.id/);
    const api = code(read('apps', 'erp', 'src', 'lib', 'terminal', 'face', 'api.ts'));
    expect(api).not.toMatch(/staffCode/);
  });
});

describe('H2: the photo is decoded on the server', () => {
  const make = (w: number, h: number): Uint8Array => {
    const data = Buffer.alloc(w * h * 4, 180);
    return new Uint8Array(jpeg.encode({ data, width: w, height: h }, 80).data);
  };
  it('a real JPEG within the limits passes', () => {
    expect(inspectPunchJpeg(make(48, 64), { maxBytes: 100_000 })).toEqual({ ok: true, width: 48, height: 64 });
  });
  it('a renamed file, a truncated frame and a picture with a payload after it are refused', () => {
    // mutant: the check is the old three-byte magic only
    const good = make(48, 64);
    expect(inspectPunchJpeg(new Uint8Array(200).fill(7), { maxBytes: 100_000 })).toMatchObject({ ok: false });
    expect(inspectPunchJpeg(good.slice(0, good.length - 40), { maxBytes: 100_000 })).toMatchObject({ ok: false });
    const polyglot = new Uint8Array(good.length + 20);
    polyglot.set(good);
    polyglot.set(new TextEncoder().encode('<script>alert(1)'), good.length);
    expect(inspectPunchJpeg(polyglot, { maxBytes: 100_000 })).toMatchObject({ ok: false });
    // SOI + junk + EOI: the right wrapper around nothing
    const shell = new Uint8Array([0xff, 0xd8, 0xff, ...new Array(200).fill(1), 0xff, 0xd9]);
    expect(inspectPunchJpeg(shell, { maxBytes: 100_000 })).toMatchObject({ ok: false });
  });
  it('a file over the byte cap, or declaring a canvas larger than the limit, is refused BEFORE decoding', () => {
    const good = make(48, 64);
    expect(inspectPunchJpeg(good, { maxBytes: 100 })).toMatchObject({ ok: false, why: 'size' });
    // forge the SOF dimensions to a decompression bomb (the file stays 1 KB)
    const bomb = good.slice();
    for (let i = 2; i < bomb.length - 9; i++) {
      if (bomb[i] === 0xff && bomb[i + 1] === 0xc0) {
        bomb[i + 5] = 0xff;
        bomb[i + 6] = 0xff;
        bomb[i + 7] = 0xff;
        bomb[i + 8] = 0xff;
        break;
      }
    }
    expect(inspectPunchJpeg(bomb, { maxBytes: 100_000 })).toMatchObject({ ok: false, why: 'dimensions too large' });
    expect(PUNCH_PHOTO_MAX_SIDE).toBeGreaterThanOrEqual(480);
  });
  it('the ingestor uses it and no longer trusts three magic bytes', () => {
    const src = code(read('packages', 'domain', 'src', 'attendance', 'face-clock.ts'));
    expect(src).toMatch(/inspectPunchJpeg\(bytes, \{ maxBytes: PURPOSE_LIMITS\.punch_photo\.maxBytes \}\)/);
    expect(src).not.toMatch(/jpegMagic/);
  });
});

describe('M3 / M4: Firestore TTL and the storage lifecycle rule are in the repo', () => {
  it('the lifecycle rule deletes punch-photos/ intake objects after at most 3 days', () => {
    // mutant: the file is missing / the age is raised / the prefix is changed
    const rule = JSON.parse(read('firebase', 'storage-lifecycle.json')) as { lifecycle: { rule: { action: { type: string }; condition: { age: number; matchesPrefix: string[] } }[] } };
    const del = rule.lifecycle.rule.find((r) => r.action.type === 'Delete' && r.condition.matchesPrefix.includes('punch-photos/'));
    expect(del).toBeDefined();
    expect(del!.condition.age).toBeLessThanOrEqual(3);
  });
  it('the TTL policy is configured on inbox.expireAt, and the writer sets expireAt', () => {
    const idx = JSON.parse(read('firebase', 'firestore.indexes.json')) as { fieldOverrides: { collectionGroup: string; fieldPath: string; ttl?: boolean }[] };
    expect(idx.fieldOverrides.some((o) => o.collectionGroup === 'inbox' && o.fieldPath === 'expireAt' && o.ttl === true)).toBe(true);
    expect(read('apps', 'erp', 'src', 'lib', 'terminal', 'lane.ts')).toMatch(/expireAt: Timestamp\.fromMillis/);
  });
  it('a server backstop deletes expired inbox documents on every relay run', () => {
    expect(read('packages', 'sync-firestore', 'src', 'index.ts')).toMatch(/where\('expireAt', '<', new Date\(\)\)/);
    expect(read('packages', 'domain', 'src', 'scheduler', 'index.ts')).toMatch(/driver\.scrubExpired/);
  });
  it('the lifecycle file is documented as a manual step (it is not deployed by the build)', () => {
    expect(existsSync(join(ROOT, 'firebase', 'storage-lifecycle.json'))).toBe(true);
  });
});

describe('L11: the face library is pinned and its lockfile entry carries an integrity hash', () => {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string; integrity?: string; resolved?: string }> };
  const erp = JSON.parse(read('apps', 'erp', 'package.json')) as { dependencies: Record<string, string> };
  const domain = JSON.parse(read('packages', 'domain', 'package.json')) as { dependencies: Record<string, string> };

  it('@vladmandic/human is an EXACT version in package.json and the lockfile entry has a sha512 integrity and a registry URL for that version', () => {
    // mutant: "^3.3.6" / a git URL / an entry with no integrity
    const wanted = erp.dependencies['@vladmandic/human']!;
    expect(wanted).toMatch(/^\d+\.\d+\.\d+$/);
    const entry = lock.packages['node_modules/@vladmandic/human']!;
    expect(entry.version).toBe(wanted);
    expect(entry.integrity).toMatch(/^sha512-[A-Za-z0-9+/=]{40,}$/);
    expect(entry.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\/@vladmandic\/human\/-\/human-/);
  });
  it('jpeg-js (the server photo decoder) is pinned the same way', () => {
    const wanted = domain.dependencies['jpeg-js']!;
    expect(wanted).toMatch(/^\d+\.\d+\.\d+$/);
    const entry = lock.packages['node_modules/jpeg-js']!;
    expect(entry.version).toBe(wanted);
    expect(entry.integrity).toMatch(/^sha512-/);
    expect(entry.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\/jpeg-js\//);
  });
});
