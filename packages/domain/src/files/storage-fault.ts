/**
 * T-663 S-11 / S-18 - why a storage call failed, as a SAFE word for a log line or a sentence: never the error's text (it can name a path, a bucket or a key), never an id.
 *   not_found   the object is gone (a 404, "does not exist")
 *   credentials the service account or key was refused or is missing (401/403, "permission", "credential")
 *   bucket      the bucket itself is missing or misnamed (a 404 on the bucket, "bucket ... does not exist")
 *   network     the storage service could not be reached (DNS, reset, timeout, 5xx)
 *   unknown     none of the above
 */
export type StorageFaultReason = 'not_found' | 'bucket' | 'credentials' | 'network' | 'unknown';

export function storageFaultReason(err: unknown): StorageFaultReason {
  const rawCode = (err as { code?: unknown } | null)?.code;
  const code = typeof rawCode === 'number' || typeof rawCode === 'string' ? String(rawCode) : '';
  const message = err instanceof Error ? err.message : '';
  if (/(specified bucket|no such bucket|bucket (does not exist|not found|name))/i.test(message)) return 'bucket';
  if (code === '401' || code === '403' || /(credential|permission|forbidden|unauthori[sz]ed|invalid_grant|private key|access denied|default credentials)/i.test(message)) return 'credentials';
  if (code === '404' || code === 'ENOENT' || /(does not exist|no such object|not found)/i.test(message)) return 'not_found';
  if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|5\d\d)$/.test(code) || /(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|timed out|timeout)/i.test(message)) return 'network';
  return 'unknown';
}
