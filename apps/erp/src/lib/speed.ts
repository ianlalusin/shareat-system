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
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';
import { requestMemo } from './request-memo';

/**
 * T-704 S0 - where the probe lives.
 * React's server `cache()` memoizes only while a render is in progress, and a server action's body runs outside one: `box()` there
 * returns a NEW object on every call, so every statement an action ran was counted onto a probe nobody held (production: 112 of 112
 * action lines read `stmts:0,dbMs:0`). So the probe is ALSO filed under Next's own per-request store, the object
 * `workUnitAsyncStorage.getStore()` returns. Next builds that RequestStore once per request and hands the same object to the action
 * (`executeActionAndPrepareForRender`: `workUnitAsyncStorage.run(requestStore, action)`) and to the page render that follows it
 * (`generateFlight(ctx, requestStore, ...)`); reading it is synchronous, which the database layer's per-statement resolver needs.
 * A WeakMap, so an entry goes with its request. The React-cache box stays the first lookup, so a page render behaves as before.
 */
const box = requestMemo((): { probe: SpeedProbe | null } => ({ probe: null }));
const byRequest = new WeakMap<object, SpeedProbe>();

function requestKey(): object | undefined {
  try {
    const store = workUnitAsyncStorage.getStore();
    return store && store.type === 'request' ? store : undefined;
  } catch {
    return undefined; // timing must never throw into a request
  }
}

function lookupProbe(): SpeedProbe | undefined {
  try {
    const fromBox = box().probe;
    if (fromBox) return fromBox;
    const key = requestKey();
    return key ? byRequest.get(key) : undefined;
  } catch {
    return undefined;
  }
}

setSpeedResolver(lookupProbe);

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
    const held = lookupProbe();
    if (held) return held;
    const h = await headers();
    const actionId = h.get('next-action');
    const kind: SpeedKind = actionId ? 'action' : 'page';
    const where = routeShape(returnTo ?? pathOf(actionId ? h.get('referer') : (h.get('next-url') ?? h.get('referer'))));
    const name = actionId ? `${where}#${actionId.slice(0, 12)}` : where;
    const probe = newProbe(kind, name, null, null);
    slot.probe = probe;
    const key = requestKey();
    if (key) byRequest.set(key, probe);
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
