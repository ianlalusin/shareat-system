/**
 * T-526 R3 - one snapshot refresh on the paired tablet. A 200 saves it, moves the counters above the server's, and drops verifiers of people
 * who left the staff list; a 304 only stamps the fetch time; any failure keeps the cached copy exactly as it was (A6: never blank it).
 */
import { bindPairing, resumeAbove, saveSnapshot, touchSnapshot, readSnapshot, type CachedSnapshot } from '@/lib/pos-device';
import { fetchWithTimeout } from './poll-gate';
import { expireRevokedVerifiers, type SnapshotStaff } from './verifier-expiry';

export interface SnapshotBody {
  staff: SnapshotStaff[];
  device: { pairingId: string; lastSeq: number; lastTerminalSeq: number };
  rules?: unknown;
  [k: string]: unknown;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPairingId = (v: unknown): v is string => typeof v === 'string' && v !== '';

/**
 * POS-FIX: WHY a 200 body is not the shape the shell reads, in plain words (no values, nothing secret), or null when it is. A tablet that
 * says only "failed" cannot be diagnosed from across town; this names the field.
 */
export function snapshotRefusal(b: unknown): string | null {
  const x = b as Partial<SnapshotBody> | null;
  if (!x || typeof x !== 'object') return 'the reply was not a menu';
  if (!('rules' in x)) return 'the reply has no store rules';
  const device = x.device as Partial<SnapshotBody['device']> | undefined;
  if (!device || typeof device !== 'object') return 'the reply has no device section';
  if (!isPairingId(device.pairingId)) return 'the device section has no pairing id';
  if (!isCount(device.lastSeq)) return 'the device section has no event counter';
  if (!isCount(device.lastTerminalSeq)) return 'the device section has no receipt counter';
  if (!Array.isArray(x.staff)) return 'the reply has no staff list';
  const bad = x.staff.findIndex((m) => !(!!m && isStr(m.personId) && isStr(m.employeeId) && isStr(m.displayName) && Array.isArray(m.posCapabilities)));
  if (bad >= 0) return `staff member ${bad + 1} is missing a field`;
  return null;
}

/**
 * A 200 whose body is not the shape the shell reads (a proxy error page, a half-written reply) must not replace a good cache or move the
 * counters: staff is a list of people with string ids and a capability list, device carries numeric counters, and `rules` is present.
 */
export function isSnapshotBody(b: unknown): b is SnapshotBody {
  return snapshotRefusal(b) === null;
}

/**
 * T-559 R3: when the menu next changes. A 304 stores the `x-next-change-at` header on the cache (the menu inside the body is not re-sent), so that value wins;
 * else the one the menu carries; else null.
 */
export function snapshotNextChangeAt(s: CachedSnapshot | null): string | null {
  if (!s) return null;
  if (s.nextChangeAt) return s.nextChangeAt;
  const menu = (s.body as { menu?: { nextChangeAt?: unknown } } | null)?.menu;
  return typeof menu?.nextChangeAt === 'string' ? menu.nextChangeAt : null;
}

/** `reason` is set on a failure: plain words for the banner (an http status, the field that was wrong, or the storage error's name). Never a secret. */
export type RefreshResult = { kind: 'updated' | 'not_modified' | 'unpaired'; reason?: undefined } | { kind: 'failed'; reason: string };

/** The server's own `error` sentence when it refused with JSON (e.g. "This tablet has no till number yet."), as " - sentence"; else ''. */
async function serverSentence(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { error?: unknown };
    return typeof j?.error === 'string' ? ` - ${j.error.slice(0, 160)}` : '';
  } catch (err) {
    console.error('[pos snapshot] the error body was not readable', err);
    return '';
  }
}

function fail(reason: string): RefreshResult {
  console.warn(`[pos] menu refresh failed: ${reason}`);
  return { kind: 'failed', reason };
}

export async function refreshSnapshot(deps: { fetch: typeof fetch; nowMs: number }): Promise<RefreshResult> {
  try {
    // POS-FIX: the cache read is INSIDE the try. Outside it, a WebView whose IndexedDB refuses to open threw out of here, the caller never
    // learned the refresh had ended, and the tablet sat silent with no reason at all.
    const cached = await readSnapshot();
    const headers = new Headers();
    if (cached?.etag) headers.set('if-none-match', cached.etag);
    const res = await fetchWithTimeout(deps.fetch)('/api/pos/snapshot', { credentials: 'same-origin', headers });
    if (res.status === 304) {
      // T-559 R3: a boundary that changed nothing visible still moves the next-change time; without it the shell's timer would be dead.
      const next = res.headers.get('x-next-change-at');
      if (next && Number.isFinite(Date.parse(next))) await touchSnapshot(deps.nowMs, next);
      else await touchSnapshot(deps.nowMs);
      return { kind: 'not_modified' };
    }
    if (res.status === 401) return { kind: 'unpaired' };
    if (res.status !== 200) return fail(`the server answered ${res.status}${await serverSentence(res)}`);
    const body: unknown = await res.json();
    if (!isSnapshotBody(body)) return fail(snapshotRefusal(body) ?? 'the reply was not a menu');
    // T-609: expire FIRST. A delete that fails then fails the refresh before the new etag is saved, so the next refresh gets a 200
    // again and retries; saving first meant the retry came back 304 and the revoked verifier stayed on the tablet.
    await expireRevokedVerifiers(body.staff);
    await saveSnapshot({ body, etag: res.headers.get('etag') ?? '', fetchedAtMs: deps.nowMs });
    await resumeAbove({ lastSeq: body.device.lastSeq, lastTerminalSeq: body.device.lastTerminalSeq });
    await bindPairing(body.device.pairingId); // T-563: every event queued from now on is made under this pairing
    return { kind: 'updated' };
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    return fail(name === 'TypeError' || name === 'TimeoutError' || name === 'AbortError' ? 'the tablet could not reach the server' : `this tablet could not save the menu (${name})`);
  }
}

/**
 * POS-FIX: the shell's cache read after a refresh. A read error is NOT "no snapshot": the caller keeps the menu it already holds (A6) and only records why.
 */
export async function readSnapshotOrKeep(read: () => Promise<CachedSnapshot | null>): Promise<{ kept: false; snap: CachedSnapshot | null } | { kept: true; reason: string }> {
  try {
    return { kept: false, snap: await read() };
  } catch (err) {
    return { kept: true, reason: `this tablet could not read its saved menu (${err instanceof Error ? err.name : 'Error'})` };
  }
}
