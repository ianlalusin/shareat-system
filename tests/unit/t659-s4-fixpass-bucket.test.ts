import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** T-659 S4 fix pass, ruling 1: the tablet uploads to the bucket the SERVER names, never the public default. */
const getStorage = vi.fn((_app: unknown, _url?: string) => ({ maxUploadRetryTime: 0, maxOperationRetryTime: 0 }));
vi.mock('firebase/app', () => ({ initializeApp: () => ({ name: 'shareat-clock-terminal' }), getApp: () => ({}), getApps: () => [] }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({}), connectAuthEmulator: () => undefined }));
vi.mock('firebase/firestore', () => ({ initializeFirestore: () => ({}), persistentLocalCache: () => ({}), connectFirestoreEmulator: () => undefined }));
vi.mock('firebase/storage', () => ({ getStorage: (a: unknown, u?: string) => getStorage(a, u) }));

import { terminalStorage } from '../../apps/erp/src/lib/terminal/firebase';
import { resolvePhotoBucket } from '../../apps/erp/src/lib/terminal/face/photo-bucket';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('T-659 S4 fix 1 - private photo bucket', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'shareat-test';
    getStorage.mockClear();
  });

  it('terminalStorage opens the bucket it is given, with the 20 s limits (mutant: getStorage(app) with the public default)', () => {
    const s = terminalStorage('private-bucket');
    expect(getStorage).toHaveBeenCalledTimes(1);
    expect(getStorage.mock.calls[0]![1]).toBe('gs://private-bucket');
    expect(s.maxUploadRetryTime).toBe(20_000);
    expect(s.maxOperationRetryTime).toBe(20_000);
  });

  it('the page passes no bucket when it is blank or equals the public one', () => {
    expect(resolvePhotoBucket(undefined, 'pub')).toBeNull();
    expect(resolvePhotoBucket('', 'pub')).toBeNull();
    expect(resolvePhotoBucket('  ', 'pub')).toBeNull();
    expect(resolvePhotoBucket('pub', 'pub')).toBeNull();
    expect(resolvePhotoBucket('priv', 'pub')).toBe('priv');
    expect(resolvePhotoBucket('priv', undefined)).toBe('priv');
  });

  it('the server layout reads the private env and hands it to the page; the client never reads it from NEXT_PUBLIC_*', () => {
    const layout = read('apps/erp/src/app/clock/layout.tsx');
    expect(layout).toMatch(/env\(\)\.FIREBASE_STORAGE_BUCKET/);
    expect(layout).not.toMatch(/'use client'/);
    const face = read('apps/erp/src/app/clock/FaceClock.tsx');
    expect(face).not.toMatch(/terminalStorage\(\)/);
    expect(face.match(/terminalStorage\(photoBucket!?\)/g)).toHaveLength(2);
    expect(face).toContain('PHOTO_CAPTURE_OFF_LINE');
    expect(read('apps/erp/src/app/clock/page.tsx')).toMatch(/photoBucket=\{photoBucket\}/);
  });
});
