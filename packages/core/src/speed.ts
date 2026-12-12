/**
 * T-703 - request timing. One log line per page render and per server action.
 *
 * ## What is recorded, and the one rule
 * `kind` (page|action), `name` (a route pattern or the action id), `ms`, `store`, `cred`, `outcome` (ok|refused|error), `stmts`
 * (statements run) and `dbMs` (time inside database transactions). **Nothing else can be put on the line**: `speedLine()` builds it
 * from a fixed list of fields, so a person's name, a form value, a query value or a cookie has no way in (T-703 R2).
 *
 * ## Where the per-request counter lives
 * Not here. A page cannot be wrapped in an AsyncLocalStorage `run()`, so the app registers a resolver (`setSpeedResolver`) that returns
 * the probe for the current request (a React `cache` object). The db layer calls `noteStatement()` / `noteTransaction()`; with no
 * resolver or no current probe they do nothing, so a script, a test or a cron pays one property read.
 * The resolver lives on `globalThis`: the instrumentation bundle and the route bundles are separate module copies in Next.
 */
import { logger } from './logger';

export type SpeedKind = 'page' | 'action';
export type SpeedOutcome = 'ok' | 'refused' | 'error';

export interface SpeedProbe {
  kind: SpeedKind;
  name: string;
  storeId: string | null;
  cred: string | null;
  start: number;
  stmts: number;
  dbMs: number;
  outcome: SpeedOutcome;
  emitted: boolean;
}

const G = globalThis as unknown as {
  __shareat_speed_resolver?: () => SpeedProbe | undefined;
  __shareat_speed_open?: SpeedProbe[];
};

/** Probes whose line has not been written yet, so `onRequestError` (which runs outside the request's React scope) can find its request's probe. Capped. */
const OPEN_MAX = 500;
function openProbes(): SpeedProbe[] {
  return (G.__shareat_speed_open ??= []);
}
/** Register a probe whose line `emitSpeed` will write later (the app's `after()`). */
export function trackProbe(p: SpeedProbe): void {
  const open = openProbes();
  open.push(p);
  if (open.length > OPEN_MAX) open.splice(0, open.length - OPEN_MAX);
}

export function setSpeedResolver(fn: (() => SpeedProbe | undefined) | undefined): void {
  G.__shareat_speed_resolver = fn;
}

export function currentProbe(): SpeedProbe | undefined {
  return G.__shareat_speed_resolver?.();
}

/** `SPEED_LOG=0` switches the whole thing off with no deploy. */
export function speedEnabled(): boolean {
  return process.env.SPEED_LOG !== '0';
}

export function newProbe(kind: SpeedKind, name: string, storeId: string | null, cred: string | null): SpeedProbe {
  return { kind, name, storeId, cred, start: performance.now(), stmts: 0, dbMs: 0, outcome: 'ok', emitted: false };
}

/** Measuring must never break a query or replace a committed result: neither of these can throw. */
export function noteStatement(): void {
  try {
    const p = currentProbe();
    if (p) p.stmts += 1;
  } catch (err) {
    logger.debug({ err: err instanceof Error ? err.name : 'unknown' }, 'speed: noteStatement failed');
  }
}

export function noteTransaction(ms: number): void {
  try {
    const p = currentProbe();
    if (p) p.dbMs += ms;
  } catch (err) {
    logger.debug({ err: err instanceof Error ? err.name : 'unknown' }, 'speed: noteTransaction failed');
  }
}

/** Mark the outcome of the request in flight. `error` is never downgraded; `refused` beats `ok`. */
export function markOutcome(outcome: SpeedOutcome): void {
  const p = currentProbe();
  if (!p || p.outcome === 'error') return;
  if (outcome === 'ok') return;
  p.outcome = outcome;
}

const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A path with ids folded away, so `/expenses/<uuid>` and `/expenses/<uuid2>` are one route in the report. Query and hash are dropped. */
export function routeShape(path: string): string {
  const bare = (path.split('?')[0] ?? '').split('#')[0] ?? '';
  return bare
    .split('/')
    .map((seg) => (/^\d+$/.test(seg) ? '[id]' : seg.replace(UUID_G, '[id]').slice(0, 60)))
    .join('/')
    .slice(0, 160);
}

/** The ONLY constructor of a speed line. A fixed field list: nothing a caller holds can ride along. */
export function speedLine(p: SpeedProbe, ms: number): Record<string, string | number | null> {
  return {
    speed: 1,
    kind: p.kind,
    name: p.name,
    ms: Math.round(ms * 10) / 10,
    store: p.storeId,
    cred: p.cred,
    outcome: p.outcome,
    stmts: p.stmts,
    dbMs: Math.round(p.dbMs * 10) / 10,
  };
}

export function emitSpeed(p: SpeedProbe): void {
  if (p.emitted) return;
  p.emitted = true;
  const open = openProbes();
  const at = open.indexOf(p);
  if (at >= 0) open.splice(at, 1);
  logger.info(speedLine(p, performance.now() - p.start), 'speed');
}

/** A request that threw (from `onRequestError`): no probe is reachable there, so a bare line with no timing. */
/**
 * A request threw (`onRequestError`). ONE line per request: if its probe can be found (the current one, or the open probe for this route
 * and kind), mark it `error` and let the `after()` line carry it, with the real timing. Only a request with no probe (it threw before
 * the session gate, so no line is coming) gets the bare error line.
 */
export function noteRequestError(kind: SpeedKind, name: string): void {
  // Next hands us the route PATTERN (`/staff/[employmentId]`); probe names are built from the actual path, whose ids fold to `[id]`.
  const folded = name.replace(/\[\[?[^\]]+\]\]?/g, '[id]');
  const shape = routeShape(folded);
  const p =
    currentProbe() ??
    [...openProbes()]
      .reverse()
      .find((q) => q.kind === kind && q.outcome !== 'error' && (q.name === shape || q.name.startsWith(`${shape}#`)));
  if (p && !p.emitted) {
    p.outcome = 'error';
    return;
  }
  emitSpeedError(kind, folded);
}

export function emitSpeedError(kind: SpeedKind, name: string): void {
  logger.info(
    { speed: 1, kind, name: routeShape(name), ms: null, store: null, cred: null, outcome: 'error', stmts: 0, dbMs: 0 },
    'speed',
  );
}
