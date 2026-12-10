/**
 * The terminal's own short queue of face punches, in IndexedDB. T-659 S2. Spec: C:/shareat/659-spec.md S2.3.
 *
 * WHY THIS EXISTS (and why it is the one queue the terminal is allowed). A punch is a Firestore document, and Firestore queues those offline by itself. A PHOTO is not:
 * the Storage SDK has no offline queue. The rule is that the photo must be in the private bucket BEFORE the event reaches the server, or the server would record the punch,
 * look for the picture, and find nothing. So one item holds both, and `flushQueue` sends them in order: upload the photo, then file the event (which Firestore queues
 * durably from there). The event carries the embedding and the challenge facts, never the photo bytes.
 *
 * ORDER. Oldest first, and it stops at the first network failure: a later punch must not overtake an earlier one (the intent of the earlier one decides the later).
 * A PERMANENT photo failure (the rules refuse it, the file is bad) does not hold the punch: the event is filed without `hasPhoto`, and the server records it with no photo.
 * A punch is never dropped by this module. `flushQueue` is pure orchestration over injected pieces, so every rule above is a unit test with fakes.
 */
import type { FacePunchEvent } from '../lane';

export interface QueuedFacePunch {
  clientPunchId: string;
  /** When the punch was made on the device: also the order. */
  createdAt: number;
  /** The selfie, or null when none could be made (camera down: a manager override) or it could not be made small enough. */
  photo: Blob | null;
  event: FacePunchEvent;
}

export interface QueueStore {
  put(item: QueuedFacePunch): Promise<void>;
  /** Oldest first. */
  list(): Promise<QueuedFacePunch[]>;
  remove(clientPunchId: string): Promise<void>;
}

/** Why an upload failed: the network (retry later, keep the order) or the item itself (give the photo up, keep the punch). */
export type UploadFailure = 'network' | 'permanent';

export interface FlushDeps {
  store: QueueStore;
  /** Upload the selfie to `orgs/.../punch-photos/{deviceId}/{clientPunchId}.jpg`. Resolves, or rejects with an {@link UploadError}. */
  uploadPhoto(clientPunchId: string, photo: Blob): Promise<void>;
  /** File the event in Firestore (`writeFacePunch`). Called once the photo is safe; not awaited past the local durable write. */
  fileEvent(event: FacePunchEvent): void;
  online(): boolean;
}

export class UploadError extends Error {
  constructor(
    readonly kind: UploadFailure,
    message: string,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

/** Storage error codes that mean "try again later" rather than "this file will never go". */
const NETWORK_CODES = new Set(['storage/retry-limit-exceeded', 'storage/unknown', 'storage/canceled', 'storage/server-file-wrong-size']);

/** Sort a Storage SDK failure into the two kinds. Offline always reads as network. */
export function classifyUploadError(err: unknown, online: boolean): UploadFailure {
  if (!online) return 'network';
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  return NETWORK_CODES.has(code) || code === '' ? 'network' : 'permanent';
}

export interface FlushReport {
  filed: string[];
  /** Filed WITHOUT their photo because it could not be uploaded for good. */
  filedWithoutPhoto: string[];
  /** Still waiting (network). */
  left: number;
}

export async function flushQueue(deps: FlushDeps): Promise<FlushReport> {
  const report: FlushReport = { filed: [], filedWithoutPhoto: [], left: 0 };
  const items = await deps.store.list();
  let blocked = false;
  for (const item of items) {
    if (blocked || !deps.online()) {
      blocked = true;
      report.left++;
      continue;
    }
    let event = item.event;
    if (item.photo) {
      try {
        await deps.uploadPhoto(item.clientPunchId, item.photo);
      } catch (err) {
        const kind = err instanceof UploadError ? err.kind : classifyUploadError(err, deps.online());
        if (kind === 'network') {
          blocked = true;
          report.left++;
          continue;
        }
        // The photo will never go: the punch still must.
        event = { ...event, hasPhoto: false };
        report.filedWithoutPhoto.push(item.clientPunchId);
      }
    }
    deps.fileEvent(event);
    await deps.store.remove(item.clientPunchId);
    report.filed.push(item.clientPunchId);
  }
  return report;
}

// ---------------------------------------------------------------------------------------------------------------------
// The IndexedDB store
// ---------------------------------------------------------------------------------------------------------------------
const DB_NAME = 'shareat-clock-face';
const STORE = 'punches';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'clientPunchId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB would not open'));
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = work(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB write failed'));
        };
      }),
  );
}

/** The real store: one object store keyed by clientPunchId (so a re-queue of the same punch overwrites, never duplicates). */
export const indexedDbQueueStore: QueueStore = {
  async put(item) {
    await run('readwrite', (s) => s.put(item));
  },
  async list() {
    const all = await run<QueuedFacePunch[]>('readonly', (s) => s.getAll() as IDBRequest<QueuedFacePunch[]>);
    return all.sort((a, b) => a.createdAt - b.createdAt);
  },
  async remove(id) {
    await run('readwrite', (s) => s.delete(id));
  },
};
