/**
 * T-734 / T-735 - the LIVE v1 loyalty reader: read-only calls on the v1 POS / loyalty Firebase project `shareat-hub-v2`.
 *
 * The key is a PATH in `V1_POS_FIRESTORE_KEY_PATH` (a Cloud Datastore Viewer service account). Unset, or the file missing, = `null` = "no v1 loyalty reader" and nothing else changes.
 * It runs on its OWN named firebase-admin app, so it never collides with the v1 ERP app (`v1-erp-reader`) or the v2 mirror app.
 *
 * ⛔ Only `get()` on documents and collections. ⛔ The key file's contents (and any error text that could quote them) are never logged, thrown or returned.
 * The Firestore handle is injectable (`readerOver`), so every test hands in a fake and none touches Firestore.
 */
import { existsSync, readFileSync } from 'node:fs';
import { env } from '@shareat/core/env';
import { V1ErpUnavailableError, plain, type V1ErpDoc } from '../pos/v1-erp-feed';
import type { LoyaltyV1Reader } from './types';

export const V1_POS_KEY_VAR = 'V1_POS_FIRESTORE_KEY_PATH';
/** The v1 POS / loyalty project. The id is public; the key is not. */
const V1_POS_PROJECT_ID = 'shareat-hub-v2';
const APP_NAME = 'v1-pos-loyalty-reader';
const PAGE_SIZE = 500;
const READ_TIMEOUT_MS = 30_000;

type SnapLike = { id: string; data(): Record<string, unknown> };
type CollectionLike = {
  orderBy(field: string): CollectionLike;
  limit(n: number): CollectionLike;
  startAfter(...values: unknown[]): CollectionLike;
  get(): Promise<{ docs: readonly SnapLike[] }>;
};
/** The slice of Firestore this reader uses: get / list only. */
export interface LoyaltyFirestoreLike {
  doc(path: string): { get(): Promise<{ exists: boolean; id: string; data(): Record<string, unknown> | undefined }> };
  collection(path: string): CollectionLike;
  listCollections(): Promise<readonly { id: string }[]>;
}

export interface LiveLoyaltyReader {
  readonly reader: LoyaltyV1Reader;
  /** Documents Firestore has handed back so far (every page counts). */
  readCount(): number;
}

function unavailable(what: string, err: unknown): V1ErpUnavailableError {
  if (err instanceof V1ErpUnavailableError) return err;
  const code = String((err as { code?: unknown } | null)?.code ?? 'error');
  const denied = code === '7' || /permission/i.test(code);
  return new V1ErpUnavailableError(`v1 loyalty read of ${what} failed: ${code}`, denied ? 'the v1 loyalty project refused the read (permission)' : "the v1 loyalty project couldn't be reached");
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new V1ErpUnavailableError('v1 loyalty read timed out', 'the v1 loyalty project did not answer in time')), READ_TIMEOUT_MS);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const asDoc = (collectionPath: string, d: SnapLike): V1ErpDoc => ({ path: `${collectionPath}/${d.id}`, data: plain(d.data()) as Record<string, unknown> });

/** The reader over any Firestore-shaped handle. Collections are read page by page (ordered by document id) so a large one never lands in one call. */
export function readerOver(db: LoyaltyFirestoreLike, pageSize = PAGE_SIZE): LiveLoyaltyReader {
  let reads = 0;
  async function all(collectionPath: string): Promise<V1ErpDoc[]> {
    const out: V1ErpDoc[] = [];
    try {
      let last: SnapLike | undefined;
      for (;;) {
        let q = db.collection(collectionPath).orderBy('__name__').limit(pageSize);
        if (last) q = q.startAfter(last.id);
        const snap = await withTimeout(q.get());
        reads += snap.docs.length;
        for (const d of snap.docs) out.push(asDoc(collectionPath, d));
        if (snap.docs.length < pageSize) return out;
        last = snap.docs[snap.docs.length - 1];
      }
    } catch (err) {
      throw unavailable(collectionPath, err);
    }
  }
  const reader: LoyaltyV1Reader = {
    rewards: () => all('loyaltyRewards'),
    members: () => all('customers'),
    legacyMembers: () => all('legacyLoyaltyCustomers'),
    redemptions: () => all('loyaltyRedemptions'),
    ledgerOf: (phone) => all(`customers/${phone}/pointsLedger`),
    async secretOf(phone) {
      const path = `customers/${phone}/secrets/auth`;
      try {
        const snap = await withTimeout(db.doc(path).get());
        reads += 1;
        return snap.exists ? { path, data: plain(snap.data() ?? {}) as Record<string, unknown> } : null;
      } catch (err) {
        throw unavailable('customers/*/secrets/auth', err);
      }
    },
    async logs() {
      let names: string[];
      try {
        names = (await withTimeout(db.listCollections())).map((c) => c.id).filter((id) => id.startsWith('loyaltyLogs'));
      } catch (err) {
        throw unavailable('the collection list', err);
      }
      const out: V1ErpDoc[] = [];
      for (const n of names.sort()) out.push(...(await all(n)));
      return out;
    },
  };
  return { reader, readCount: () => reads };
}

/**
 * The live reader, or null when `V1_POS_FIRESTORE_KEY_PATH` is unset or the file is not there (the caller then refuses, naming the variable). A file that is there but unreadable
 * is also null - never a crash, never an echo of its content.
 */
export function liveLoyaltyReader(keyPath: string | undefined = env().V1_POS_FIRESTORE_KEY_PATH): LiveLoyaltyReader | null {
  if (!keyPath || !existsSync(keyPath)) return null;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(readFileSync(keyPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  // The handle is made on first read (firebase-admin is imported lazily, like the ERP reader).
  let dbPromise: Promise<LoyaltyFirestoreLike> | null = null;
  const lazy = (): Promise<LoyaltyFirestoreLike> => {
    dbPromise ??= (async () => {
      const { getApps, initializeApp, cert, getApp } = await import('firebase-admin/app');
      const { getFirestore } = await import('firebase-admin/firestore');
      const app = getApps().find((a) => a.name === APP_NAME) ? getApp(APP_NAME) : initializeApp({ credential: cert(json as never), projectId: V1_POS_PROJECT_ID }, APP_NAME);
      return getFirestore(app) as unknown as LoyaltyFirestoreLike;
    })();
    return dbPromise;
  };
  const deferred: LoyaltyFirestoreLike = {
    doc: (path) => ({ get: async () => (await lazy()).doc(path).get() }),
    collection: (path) => lazyCollection(lazy, path),
    listCollections: async () => (await lazy()).listCollections(),
  };
  return readerOver(deferred);
}

/** A query builder that records its calls and runs them on the real handle once `get()` is called. */
function lazyCollection(lazy: () => Promise<LoyaltyFirestoreLike>, path: string): CollectionLike {
  const steps: ((c: CollectionLike) => CollectionLike)[] = [];
  const q: CollectionLike = {
    orderBy: (f) => (steps.push((c) => c.orderBy(f)), q),
    limit: (n) => (steps.push((c) => c.limit(n)), q),
    startAfter: (...v) => (steps.push((c) => c.startAfter(...v)), q),
    get: async () => steps.reduce((c, s) => s(c), (await lazy()).collection(path)).get(),
  };
  return q;
}
