/**
 * T-732 R1b S2 - the LIVE v1 proof-photo reader: Firebase Storage of the OLD ERP project, read-only, through the service account in `CAPTURE_ERP_SA_KEY_FILE` (the same key the capture reader uses).
 * LOCAL ONLY, like the capture reader: the key lives on Ian's machine, so on a server without it `liveV1PhotoReader()` returns undefined and every invoice lands without a photo, flagged.
 *
 * Never throws and never leaks key material. A 403 (the account has no Storage Object Viewer on the bucket - Ian has not granted it yet, 16 Dec probe) or any other "cannot read" is
 * `unavailable`: the invoice lands WITHOUT a photo and says so. A 404 is `missing`. Nothing is written anywhere in v1; only `download()` is called. No test touches this file's live path.
 *
 * The v1 photo reference is read ONLY as an object path inside the v1 ERP bucket (see `parsePhotoRef`); a reference to any other host or bucket is not read.
 */
import { MAX_V1_PHOTO_BYTES, type V1PhotoRead, type V1PhotoReader } from './photo';

/** The v1 ERP project's default bucket (probe 16 Dec 2026). */
export const V1_ERP_BUCKET = 'studio-7300228488-a394e.firebasestorage.app';

/**
 * The object path a v1 photo reference names INSIDE the v1 ERP bucket, or null. Pure. This reader never fetches an arbitrary URL, host or bucket: a reference is accepted only as
 * a bare object path, or as a gs:// / firebasestorage / storage.googleapis reference that names EXACTLY the v1 ERP bucket (it reduces to the same object path). Any other host or bucket,
 * any other URL, a path with a `..` segment, a backslash or a control character is null. A query string or fragment (a download token) is dropped, never used.
 */
export function parsePhotoRef(ref: string, bucket: string = V1_ERP_BUCKET): { bucket: string; object: string } | null {
  const r = ref.trim();
  if (r === '') return null;
  let object: string;
  const gs = /^gs:\/\/([^/]+)\/([^?#]+)/.exec(r);
  const api = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?#]+)/.exec(r);
  const gcs = /^https:\/\/storage\.googleapis\.com\/([^/]+)\/([^?#]+)/.exec(r);
  const m = gs ?? api ?? gcs;
  if (m) {
    if (m[1] !== bucket || !m[2]) return null; // another bucket: not ours to read
    try {
      object = gs ? m[2] : decodeURIComponent(m[2]);
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//')) {
    return null; // some other scheme or host: not ours to fetch
  } else {
    object = (r.split(/[?#]/)[0] ?? '').replace(/^\/+/, '');
  }
  const bad = object === '' || object.includes('\\') || [...object].some((ch) => ch.charCodeAt(0) < 32) || object.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
  return bad ? null : { bucket, object };
}

/** What a Storage failure means for the invoice. 404 = the file is gone; anything else (403 and the rest) = we cannot read it, say so. */
export function classifyStorageFailure(err: unknown): 'missing' | 'unavailable' {
  const code = (err as { code?: unknown; statusCode?: unknown } | null)?.code ?? (err as { statusCode?: unknown } | null)?.statusCode;
  return code === 404 || code === '404' ? 'missing' : 'unavailable';
}

/** The minimal slice of a Storage bucket the reader uses, so a test can stand in for it. */
export interface StorageBucketLike {
  file(object: string): { download(): Promise<[Buffer]>; getMetadata?(): Promise<readonly [{ size?: number | string }, ...unknown[]]> };
}

export function readerOver(bucketFor: (name: string) => StorageBucketLike, defaultBucket: string = V1_ERP_BUCKET): V1PhotoReader {
  return {
    async read(ref: string): Promise<V1PhotoRead> {
      const parsed = parsePhotoRef(ref, defaultBucket);
      if (!parsed) return { ok: false, why: 'missing' };
      try {
        const file = bucketFor(parsed.bucket).file(parsed.object);
        // The size is read first, so an oversize file is never downloaded, let alone decoded.
        const size = file.getMetadata ? Number((await file.getMetadata())[0]?.size ?? 0) : 0;
        if (size > MAX_V1_PHOTO_BYTES) return { ok: false, why: 'too_large', bytes: size };
        const [bytes] = await file.download();
        return { ok: true, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
      } catch (err) {
        return { ok: false, why: classifyStorageFailure(err) };
      }
    },
  };
}

/** The live reader, or undefined when this machine has no `CAPTURE_ERP_SA_KEY_FILE` (then every invoice lands without a photo and says so). */
export async function liveV1PhotoReader(envSource: Readonly<Record<string, string | undefined>> = process.env): Promise<V1PhotoReader | undefined> {
  const storage = await liveStorage(envSource);
  return storage.kind === 'ok' ? readerOver((name) => storage.storage.bucket(name)) : undefined;
}

type LiveStorage = { kind: 'ok'; storage: { bucket(name: string): StorageBucketLike & ProbeBucketLike } } | { kind: 'no_key' } | { kind: 'bad_key' };

async function liveStorage(envSource: Readonly<Record<string, string | undefined>>): Promise<LiveStorage> {
  const file = envSource['CAPTURE_ERP_SA_KEY_FILE'];
  if (!file || file.trim() === '') return { kind: 'no_key' };
  try {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { getApps, initializeApp, cert } = await import('firebase-admin/app');
    const { getStorage } = await import('firebase-admin/storage');
    const raw = JSON.parse(readFileSync(resolve(file), 'utf8')) as { project_id: string; client_email: string; private_key: string };
    const NAME = 'shareat-replay-photos-erp';
    const app = getApps().find((a) => a.name === NAME) ?? initializeApp({ credential: cert({ projectId: raw.project_id, clientEmail: raw.client_email, privateKey: raw.private_key }), projectId: raw.project_id }, NAME);
    return { kind: 'ok', storage: getStorage(app) as unknown as { bucket(name: string): StorageBucketLike & ProbeBucketLike } };
  } catch {
    // Never echo the error: it can carry a snippet of the key file.
    return { kind: 'bad_key' };
  }
}

/** The slice of a bucket the probe needs: list one object. */
export interface ProbeBucketLike {
  getFiles(opts: { maxResults: number; autoPaginate: false }): Promise<readonly [ReadonlyArray<{ getMetadata(): Promise<readonly [{ size?: number | string }, ...unknown[]]> }>, ...unknown[]]>;
}

export interface PhotoProbeResult {
  readonly state: 'ok' | 'no_key' | 'bad_key' | 'forbidden' | 'missing' | 'unavailable' | 'timeout';
}

/** One real read (the metadata of one object) through the bucket, so "readable" is proved, never assumed from an env var. A stand-in bucket is injectable for tests. */
export async function probePhotoRead(bucket: ProbeBucketLike, timeoutMs = PROBE_TIMEOUT_MS): Promise<PhotoProbeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PhotoProbeResult>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'timeout' }), timeoutMs);
  });
  try {
    return await Promise.race([readOne(bucket), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The preflight page waits on the probe, so a storage that never answers must not hang it. */
const PROBE_TIMEOUT_MS = 5000;

async function readOne(bucket: ProbeBucketLike): Promise<PhotoProbeResult> {
  try {
    const [files] = await bucket.getFiles({ maxResults: 1, autoPaginate: false });
    const first = files[0];
    if (!first) return { state: 'missing' }; // the bucket answered but holds no object to read
    await first.getMetadata();
    return { state: 'ok' };
  } catch (err) {
    const code = (err as { code?: unknown; statusCode?: unknown } | null)?.code ?? (err as { statusCode?: unknown } | null)?.statusCode;
    if (code === 403 || code === '403' || code === 401 || code === '401') return { state: 'forbidden' };
    if (code === 404 || code === '404') return { state: 'missing' };
    return { state: 'unavailable' };
  }
}

/** The live probe against the v1 ERP bucket. Never throws, never echoes key material. */
export async function liveV1PhotoProbe(envSource: Readonly<Record<string, string | undefined>> = process.env): Promise<PhotoProbeResult> {
  const live = await liveStorage(envSource);
  if (live.kind !== 'ok') return { state: live.kind };
  return probePhotoRead(live.storage.bucket(V1_ERP_BUCKET));
}
