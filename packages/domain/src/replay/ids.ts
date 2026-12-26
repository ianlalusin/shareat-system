/** The replay's deterministic v2 ids: uuid v5 of a name that carries the org and the v1 path, so the same v1 record always has the same id. */
import { createHash } from 'node:crypto';

const NAMESPACE = '7c0a5e3a-5b6e-4a43-9a52-1f3d2b8f6e11';

/** The most wipes of one v1 record the replay will step over (each wipe leaves a voided or reversed v2 row behind, and the next run needs a fresh id). */
export const MAX_WIPE_GENERATIONS = 50;

/** RFC 4122 uuid v5. */
export function replayUuid(name: string): string {
  const ns = Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(ns).update(name, 'utf8').digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const hex = h.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The first id whose v2 row is not spent (voided or reversed), or null after too many wipes. */
export async function unspentReplayId(name: string, spent: (id: string) => Promise<boolean>): Promise<string | null> {
  for (let generation = 0; generation <= MAX_WIPE_GENERATIONS; generation += 1) {
    const id = replayUuid(generation === 0 ? name : `${name}|g${generation}`);
    if (!(await spent(id))) return id;
  }
  return null;
}
