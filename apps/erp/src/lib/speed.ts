/**
 * T-703 - the app side of request timing (`@shareat/core/speed` holds the line format and the counters).
 *
 * ## Where it hooks, and why there
 * `requireSession()` is the first thing every page and every action calls (no-client-supplied-actor holds that closed), so ONE call
 * there times all of them - no edit in 147 action files. Next 16 has no per-action hook: `instrumentation.ts` offers `register` and
 * `onRequestError` only (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md`).
 * The end of the request is `after()` (runs once the response is sent), so `ms` is "session gate to response finished".
 *
 * The per-request probe is a React `cache` object: one per request, visible from the page, the layout, and `withOrgPrincipal`'s
 * transaction timer in `@shareat/db`. No database write, one log line.
 */
import { after } from 'next/server';
import { headers } from 'next/headers';
import { logger } from '@shareat/core/logger';
import {
  emitSpeed, markOutcome, newProbe, routeShape, setSpeedResolver, speedEnabled, trackProbe,
  type SpeedKind, type SpeedProbe,
} from '@shareat/core/speed';
import { requestMemo } from './request-memo';

const box = requestMemo((): { probe: SpeedProbe | null } => ({ probe: null }));
setSpeedResolver(() => box().probe ?? undefined);

/** `/x/y?q=1` -> `/x/y`; anything that is not a path (or is another origin's) -> `?`. */
function pathOf(raw: string | null): string {
  if (!raw) return '?';
  try {
    return new URL(raw, 'http://local').pathname;
  } catch (err) {
    logger.debug({ err: err instanceof Error ? err.name : 'unknown' }, 'speed: unreadable path');
    return '?';
  }
}

/** Begin timing this request. Idempotent: the first call in a request wins. Never throws into the caller. */
export async function beginSpeed(returnTo?: string): Promise<SpeedProbe | null> {
  if (!speedEnabled()) return null;
  try {
    const slot = box();
    if (slot.probe) return slot.probe;
    const h = await headers();
    const actionId = h.get('next-action');
    const kind: SpeedKind = actionId ? 'action' : 'page';
    const where = routeShape(returnTo ?? pathOf(actionId ? h.get('referer') : (h.get('next-url') ?? h.get('referer'))));
    const name = actionId ? `${where}#${actionId.slice(0, 12)}` : where;
    const probe = newProbe(kind, name, null, null);
    slot.probe = probe;
    trackProbe(probe);
    after(() => emitSpeed(probe));
    return probe;
  } catch (err) {
    // Outside a request (a unit test, a script) there are no headers and no after(): timing is simply off.
    logger.debug({ err: err instanceof Error ? err.name : 'unknown' }, 'speed: not in a request');
    return null;
  }
}

export function speedWho(probe: SpeedProbe | null, who: { storeId: string | null; cred: string }): void {
  if (!probe) return;
  probe.storeId = who.storeId;
  probe.cred = who.cred;
}

export { markOutcome };
