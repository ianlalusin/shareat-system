/**
 * T-732 R1b S2 - the LIVE v1 proof-photo reader: Firebase Storage of the OLD ERP project, read-only, through the service account in `CAPTURE_ERP_SA_KEY_FILE` (the same key the capture reader uses).
 * LOCAL ONLY, like the capture reader: the key lives on Ian's machine, so on a server without it `liveV1PhotoReader()` returns undefined and every invoice lands without a photo, flagged.
 *
 * Never throws and never leaks key material. A 403 (the account has no Storage Object Viewer on the bucket - Ian has not granted it yet, 16 Dec probe) or any other "cannot read" is
 * `unavailable`: the invoice lands WITHOUT a photo and says so. A 404 is `missing`. Nothing is written anywhere in v1; only `download()` is called. No test touches this file's live path.
 *
 * The v1 photo reference is a gs:// path, a firebasestorage download URL (`.../v0/b/<bucket>/o/<url-encoded path>?alt=media&token=...`), a storage.googleapis.com URL, or a bare object path.
 */
import type { V1PhotoRead, V1PhotoReader } from './photo';

/** The v1 ERP project's default bucket (probe 16 Dec 2026). */
export const V1_ERP_BUCKET = 'studio-7300228488-a394e.firebasestorage.app';

/** The bucket and object path a v1 photo reference names, or null when it is not one this reader can read. Pure. */
export function parsePhotoRef(ref: string, defaultBucket: string = V1_ERP_BUCKET): { bucket: string; object: string } | null {
  const r = ref.trim();
  if (r === '') return null;
  const gs = /^gs:\/\/([^/]+)\/(.+)$/.exec(r);
  if (gs) return { bucket: gs[1]!, object: gs[2]! };
  const api = /^https?:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?#]+)/.exec(r);
  if (api) {
    try {
      return { bucket: api[1]!, object: decodeURIComponent(api[2]!) };
    } catch {
      return null;
    }
  }
  const gcs = /^https?:\/\/storage\.googleapis\.com\/([^/]+)\/([^?#]+)/.exec(r);
  if (gcs) {
    try {
      return { bucket: gcs[1]!, object: decodeURIComponent(gcs[2]!) };
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(r)) return null; // some other host: not ours to fetch
  return { bucket: defaultBucket, object: r.replace(/^\/+/, '') };
}

/** What a Storage failure means for the invoice. 404 = the file is gone; anything else (403 and the rest) = we cannot read it, say so. */
export function classifyStorageFailure(err: unknown): 'missing' | 'unavailable' {
  const code = (err as { code?: unknown; statusCode?: unknown } | null)?.code ?? (err as { statusCode?: unknown } | null)?.statusCode;
  return code === 404 || code === '404' ? 'missing' : 'unavailable';
}

/** The minimal slice of a Storage bucket the reader uses, so a test can stand in for it. */
export interface StorageBucketLike {
  file(object: string): { download(): Promise<[Buffer]> };
}

export function readerOver(bucketFor: (name: string) => StorageBucketLike, defaultBucket: string = V1_ERP_BUCKET): V1PhotoReader {
  return {
    async read(ref: string): Promise<V1PhotoRead> {
      const parsed = parsePhotoRef(ref, defaultBucket);
      if (!parsed) return { ok: false, why: 'missing' };
      try {
        const [bytes] = await bucketFor(parsed.bucket).file(parsed.object).download();
        return { ok: true, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
      } catch (err) {
        return { ok: false, why: classifyStorageFailure(err) };
      }
    },
  };
}

/** The live reader, or undefined when this machine has no `CAPTURE_ERP_SA_KEY_FILE` (then every invoice lands without a photo and says so). */
export async function liveV1PhotoReader(envSource: Readonly<Record<string, string | undefined>> = process.env): Promise<V1PhotoReader | undefined> {
  const file = envSource['CAPTURE_ERP_SA_KEY_FILE'];
  if (!file || file.trim() === '') return undefined;
  try {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { getApps, initializeApp, cert } = await import('firebase-admin/app');
    const { getStorage } = await import('firebase-admin/storage');
    const raw = JSON.parse(readFileSync(resolve(file), 'utf8')) as { project_id: string; client_email: string; private_key: string };
    const NAME = 'shareat-replay-photos-erp';
    const app = getApps().find((a) => a.name === NAME) ?? initializeApp({ credential: cert({ projectId: raw.project_id, clientEmail: raw.client_email, privateKey: raw.private_key }), projectId: raw.project_id }, NAME);
    const storage = getStorage(app);
    return readerOver((name) => storage.bucket(name));
  } catch {
    // Never echo the error: it can carry a snippet of the key file.
    return undefined;
  }
}
