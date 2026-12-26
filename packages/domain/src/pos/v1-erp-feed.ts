/**
 * T-707 - the v1 ERP's typed platform totals (Grab, Foodpanda), read READ-ONLY from the v1 ERP's Firestore.
 *
 * Ian (13 Dec 2026): "grab and foodpanda sales goes to erpv1 how can that be copied too by same button? So we can replay all sales from v1 apps
 * to v2". Ruling, option A: the live ERP reads the v1 ERP's Firestore with a service-account key (Datastore Viewer role only) whose PATH is
 * `V1_ERP_FIRESTORE_KEY_PATH`. Absent = the feature is off and the POS import is exactly what it was.
 *
 * What v1 keeps (verified in the v1 ERP): per store per day `stores/{v1StoreId}/salesDays/{YYYY-MM-DD}` with `salesChannelBreakdown` (typed
 * pesos per v1 channel id, or null) and `noSalesChannelIds` (channels marked "no sales" that day); the store doc `stores/{v1StoreId}` lists
 * `salesChannels: [{channelId, name, isActive, isRemittedDaily?}]`. The legacy `grabSales` / `foodpandaSales` fields are always null: ignored.
 *
 * ⛔ Read-only: this file only ever calls `.get()`. ⛔ The key file's contents are never logged, thrown or returned.
 * The interface exists so every test injects a fake reader; no test touches Firestore.
 */
import { readFileSync } from 'node:fs';
import { businessDayRange, parseBusinessDate } from '@shareat/core/datetime';
import { env } from '@shareat/core/env';
import { RefusalError } from '../shared/refusal';

/** One v1 channel of a v1 store. */
export interface V1ErpChannel {
  readonly channelId: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly isRemittedDaily: boolean;
}

/** One v1 day's typed platform figures. `breakdown` is keyed by v1 channel id; `noSales` lists the channels marked "no sales". */
export interface V1ErpSalesDay {
  readonly breakdown: Record<string, number | null>;
  readonly noSales: string[];
}

export interface V1ErpReader {
  /** The v1 day, or null when v1 has no document for that store and date. Throws `V1ErpUnavailableError` when v1 cannot be read. */
  salesDay(v1StoreId: string, businessDate: string): Promise<V1ErpSalesDay | null>;
  /** The v1 store's channels (empty when the store doc has none). Throws `V1ErpUnavailableError` when v1 cannot be read. */
  storeChannels(v1StoreId: string): Promise<V1ErpChannel[]>;
}

/** v1 could not be read: not set up, the key was refused, or the network failed. `userMessage` is a plain reason for the screen. */
export class V1ErpUnavailableError extends RefusalError {
  constructor(raw: string, reason: string) {
    super(raw, reason);
    this.name = 'V1ErpUnavailableError';
  }
}

/** v1's Firebase project (NOT the POS project). The id is public; the key is not. */
const V1_ERP_PROJECT_ID = 'studio-7300228488-a394e';
const APP_NAME = 'v1-erp-reader';
const READ_TIMEOUT_MS = 15_000;

/** Why a read failed, in words a person can act on. Never includes a message that could carry the key. */
function plainReason(err: unknown): string {
  const code = String((err as { code?: unknown } | null)?.code ?? '');
  if (code === '7' || /permission/i.test(code) || /PERMISSION_DENIED/.test(String((err as Error | null)?.message ?? ''))) {
    return 'the v1 ERP refused the read (permission)';
  }
  if (err instanceof V1ErpUnavailableError) return err.userMessage;
  return "the v1 ERP couldn't be reached";
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new V1ErpUnavailableError('v1 ERP read timed out', 'the v1 ERP did not answer in time')), READ_TIMEOUT_MS);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

type QueryLike = {
  where(field: unknown, op: '>=' | '<=' | '<', value: string | Date): QueryLike;
  orderBy(field: string, direction: 'asc' | 'desc'): QueryLike;
  limit(n: number): QueryLike;
  get(): Promise<{ docs: { id: string; ref: { path: string }; data(): Record<string, unknown> }[] }>;
};
type FirestoreLike = {
  doc(path: string): { get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }> };
  collection(path: string): QueryLike;
  collectionGroup(id: string): QueryLike;
};

let cached: { path: string; db: FirestoreLike } | null = null;

async function firestore(keyPath: string): Promise<FirestoreLike> {
  if (cached && cached.path === keyPath) return cached.db;
  const { getApps, initializeApp, cert, getApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  let app = getApps().find((a) => a.name === APP_NAME);
  if (!app) {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(readFileSync(keyPath, 'utf8')) as Record<string, unknown>;
    } catch {
      // Never echo the file's content or the parse error (it can quote the file).
      throw new V1ErpUnavailableError('v1 ERP key file unreadable', "the v1 ERP key file can't be read on this server");
    }
    app = initializeApp({ credential: cert(json as never), projectId: V1_ERP_PROJECT_ID }, APP_NAME);
  } else {
    app = getApp(APP_NAME);
  }
  const db = getFirestore(app) as unknown as FirestoreLike;
  cached = { path: keyPath, db };
  return db;
}

function asNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The live reader, or null when `V1_ERP_FIRESTORE_KEY_PATH` is unset (the feature is off). */
export function liveV1ErpReader(): V1ErpReader | null {
  const keyPath = env().V1_ERP_FIRESTORE_KEY_PATH;
  if (!keyPath) return null;
  const read = async (path: string) => {
    try {
      const db = await firestore(keyPath);
      return await withTimeout(db.doc(path).get());
    } catch (err) {
      if (err instanceof V1ErpUnavailableError) throw err;
      throw new V1ErpUnavailableError(`v1 ERP read of ${path} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
    }
  };
  return {
    async salesDay(v1StoreId, businessDate) {
      const snap = await read(`stores/${v1StoreId}/salesDays/${businessDate}`);
      if (!snap.exists) return null;
      const data = snap.data() ?? {};
      const raw = (data.salesChannelBreakdown ?? {}) as Record<string, unknown>;
      const breakdown: Record<string, number | null> = {};
      for (const [k, v] of Object.entries(raw)) breakdown[k] = asNumberOrNull(v);
      const noSales = Array.isArray(data.noSalesChannelIds) ? data.noSalesChannelIds.filter((x): x is string => typeof x === 'string') : [];
      return { breakdown, noSales };
    },
    async storeChannels(v1StoreId) {
      const snap = await read(`stores/${v1StoreId}`);
      const list = snap.exists ? (snap.data()?.salesChannels as unknown) : undefined;
      if (!Array.isArray(list)) return [];
      const out: V1ErpChannel[] = [];
      for (const c of list as Record<string, unknown>[]) {
        if (typeof c?.channelId !== 'string' || c.channelId === '') continue;
        out.push({
          channelId: c.channelId,
          name: typeof c.name === 'string' ? c.name : c.channelId,
          isActive: c.isActive !== false,
          isRemittedDaily: c.isRemittedDaily === true,
        });
      }
      return out;
    },
  };
}

/** One v1 document as the replay sees it: its full path and its fields, Firestore timestamps turned into milliseconds so the content hash is stable. */
export interface V1ErpDoc {
  readonly path: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** T-725: lists the documents of one v1 collection whose ids fall in [fromId, toId]. Read-only: only `.get()`. */
export interface V1ErpDocLister {
  list(collectionPath: string, fromId: string, toId: string): Promise<V1ErpDoc[]>;
  /** T-732: the documents of one collection whose FIELD `field` is in [from, to] (expenses, receipts: auto-ids, so the id cannot be ranged). Read-only. */
  listByField?(collectionPath: string, field: string, from: string, to: string): Promise<V1ErpDoc[]>;
  /** T-777: the documents of one collection whose TIMESTAMP `field` falls on a Manila day in [fromDay, toDay]. Read-only. */
  listByTime?(collectionPath: string, field: string, fromDay: string, toDay: string): Promise<V1ErpDoc[]>;
  /** T-732: the STORED TYPE of `field` on the newest and oldest documents of the collection (`scope: 'group'` = a collection group) (a range query with text bounds finds nothing when the field is a Firestore Timestamp). 'empty' = no document carries the field. Read-only. */
  sampleFieldType?(collectionPath: string, field: string, scope?: 'collection' | 'group'): Promise<'string' | 'timestamp' | 'number' | 'other' | 'empty'>;
  /** T-732: the same over a collection GROUP (`paymentsIndex`); a document's `path` is its full path. Read-only. */
  listGroup?(collectionGroup: string, field: string, from: string, to: string): Promise<V1ErpDoc[]>;
}

/** The instants of the Manila days [fromDay, toDay]: start included, end excluded. */
export function v1TimeRange(fromDay: string, toDay: string): { start: Date; end: Date } {
  return { start: businessDayRange(parseBusinessDate(fromDay)).start, end: businessDayRange(parseBusinessDate(toDay)).end };
}

/** Firestore Timestamp -> milliseconds, recursively, so `JSON` and the content hash see plain values. */
export function plain(v: unknown): unknown {
  if (v && typeof v === 'object') {
    const t = v as { toMillis?: unknown };
    if (typeof t.toMillis === 'function') return (t.toMillis as () => number).call(v);
    if (Array.isArray(v)) return v.map(plain);
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

/** The live lister (T-725), or null when `V1_ERP_FIRESTORE_KEY_PATH` is unset (the replay cannot read v1). Same key, same read-only door as `liveV1ErpReader`. */
export function liveV1ErpDocLister(): V1ErpDocLister | null {
  const keyPath = env().V1_ERP_FIRESTORE_KEY_PATH;
  if (!keyPath) return null;
  return {
    async list(collectionPath, fromId, toId) {
      try {
        const db = await firestore(keyPath);
        const { FieldPath } = await import('firebase-admin/firestore');
        const id = FieldPath.documentId();
        const snap = await withTimeout(db.collection(collectionPath).where(id, '>=', fromId).where(id, '<=', toId).get());
        return snap.docs.map((d) => ({ path: `${collectionPath}/${d.id}`, data: plain(d.data()) as Record<string, unknown> }));
      } catch (err) {
        if (err instanceof V1ErpUnavailableError) throw err;
        throw new V1ErpUnavailableError(`v1 ERP list of ${collectionPath} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
      }
    },
    async listByField(collectionPath, field, from, to) {
      try {
        const db = await firestore(keyPath);
        const snap = await withTimeout(db.collection(collectionPath).where(field, '>=', from).where(field, '<=', to).get());
        return snap.docs.map((d) => ({ path: `${collectionPath}/${d.id}`, data: plain(d.data()) as Record<string, unknown> }));
      } catch (err) {
        if (err instanceof V1ErpUnavailableError) throw err;
        throw new V1ErpUnavailableError(`v1 ERP list of ${collectionPath} by ${field} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
      }
    },
    async listByTime(collectionPath, field, fromDay, toDay) {
      try {
        const db = await firestore(keyPath);
        const { start, end } = v1TimeRange(fromDay, toDay);
        const snap = await withTimeout(db.collection(collectionPath).where(field, '>=', start).where(field, '<', end).get());
        return snap.docs.map((d) => ({ path: `${collectionPath}/${d.id}`, data: plain(d.data()) as Record<string, unknown> }));
      } catch (err) {
        if (err instanceof V1ErpUnavailableError) throw err;
        throw new V1ErpUnavailableError(`v1 ERP list of ${collectionPath} by ${field} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
      }
    },
    async sampleFieldType(collectionPath, field, scope = 'collection') {
      try {
        const db = await firestore(keyPath);
        // Both ends: a collection that was migrated half-way holds one type at one end and another at the other.
        const kindOf = (v: unknown): 'string' | 'timestamp' | 'number' | 'other' => (typeof v === 'string' ? 'string' : typeof v === 'number' ? 'number' : v && typeof v === 'object' && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? 'timestamp' : 'other');
        const source = scope === 'group' ? db.collectionGroup(collectionPath) : db.collection(collectionPath);
        const newest = (await withTimeout(source.orderBy(field, 'desc').limit(1).get())).docs[0];
        const oldest = (await withTimeout(source.orderBy(field, 'asc').limit(1).get())).docs[0];
        if (!newest && !oldest) return 'empty';
        const types = new Set([newest, oldest].filter((d): d is NonNullable<typeof d> => Boolean(d)).map((d) => kindOf(d.data()[field])));
        return types.size === 1 ? [...types][0]! : 'other';
      } catch (err) {
        if (err instanceof V1ErpUnavailableError) throw err;
        throw new V1ErpUnavailableError(`v1 ERP sample of ${collectionPath} by ${field} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
      }
    },
    async listGroup(collectionGroup, field, from, to) {
      try {
        const db = await firestore(keyPath);
        const snap = await withTimeout(db.collectionGroup(collectionGroup).where(field, '>=', from).where(field, '<=', to).get());
        return snap.docs.map((d) => ({ path: d.ref.path, data: plain(d.data()) as Record<string, unknown> }));
      } catch (err) {
        if (err instanceof V1ErpUnavailableError) throw err;
        throw new V1ErpUnavailableError(`v1 ERP group list of ${collectionGroup} by ${field} failed: ${(err as { code?: unknown } | null)?.code ?? 'error'}`, plainReason(err));
      }
    },
  };
}
