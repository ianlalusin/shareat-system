/**
 * T-670 S3 - refill pacing WARNINGS at the POS (v1's customer-app rules, advisory here). Ian, 1 Dec 2026: "Warn staff, let them send."
 * Nothing in this file blocks anything or writes anything. Pure and DB-free: the Refills tab runs it on the tablet with the table's facts and the store's timings.
 *   per meat   - within the cooldown after its last SERVE        -> "Pork was served 40 s ago"
 *   per meat   - its last refill is still in the kitchen (<= 10)  -> "Pork is still in the kitchen (6 min)"
 *   per table  - the first serving (package line) is not out yet  -> "First serving not out yet (12 min)"
 */

export interface RefillTimingsLike {
  cooldownSeconds: number;
  kitchenMinutes: number;
  firstServingMinutes: number;
}

/** What the server knows about one table's pacing (ISO instants). `meats` is keyed by the refill item id. */
export interface RefillPacing {
  /** When the table's first package line was added; null when unknown. */
  packageAddedAt: string | null;
  /** When any package line of the table was first served; null while nothing is out. */
  packageServedAt: string | null;
  meats: Readonly<Record<string, { lastServedAt: string | null; inKitchenSince: string | null }>>;
}

const sentenceAge = (ms: number): string => (ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min`);

/** The first-serving warning for a table, or null. Within `firstServingMinutes` of the package being sent and not yet served. */
export function firstServingWarning(p: RefillPacing | undefined, timings: RefillTimingsLike, nowMs: number): string | null {
  if (!p || p.packageServedAt !== null || p.packageAddedAt === null) return null;
  const age = nowMs - Date.parse(p.packageAddedAt);
  return age >= 0 && age < timings.firstServingMinutes * 60_000 ? `First serving not out yet (${sentenceAge(age)})` : null;
}

/** The warnings for one meat (usually none or one): still in the kitchen is shown in preference to a cooldown, as the more useful of the two. */
export function meatWarnings(name: string, p: RefillPacing | undefined, itemId: string, timings: RefillTimingsLike, nowMs: number): string[] {
  const m = p?.meats[itemId];
  if (!m) return [];
  const out: string[] = [];
  if (m.inKitchenSince !== null) {
    const age = nowMs - Date.parse(m.inKitchenSince);
    if (age >= 0 && age < timings.kitchenMinutes * 60_000) out.push(`${name} is still in the kitchen (${sentenceAge(age)})`);
  }
  if (out.length === 0 && m.lastServedAt !== null) {
    const age = nowMs - Date.parse(m.lastServedAt);
    if (age >= 0 && age < timings.cooldownSeconds * 1000) out.push(`${name} was served ${sentenceAge(age)} ago`);
  }
  return out;
}

/**
 * T-723: the same three gates as the warnings above, as a WAIT. For a diner they are HARD (a phone cannot override), for staff they stay advisory. Returns how many milliseconds
 * until the table may ask for this meat, or 0 when it may now. The longest of the three that apply wins (the diner is told once, truthfully).
 */
export function refillWaitMs(p: RefillPacing | undefined, itemId: string, timings: RefillTimingsLike, nowMs: number): number {
  let wait = 0;
  if (p && p.packageServedAt === null && p.packageAddedAt !== null) {
    const age = nowMs - Date.parse(p.packageAddedAt);
    if (age >= 0) wait = Math.max(wait, timings.firstServingMinutes * 60_000 - age);
  }
  const m = p?.meats[itemId];
  if (m?.inKitchenSince) wait = Math.max(wait, timings.kitchenMinutes * 60_000 - (nowMs - Date.parse(m.inKitchenSince)));
  if (m?.lastServedAt) wait = Math.max(wait, timings.cooldownSeconds * 1000 - (nowMs - Date.parse(m.lastServedAt)));
  return Math.max(0, wait);
}

/** One package or refill line of an open table, as the repo reads it. */
export interface PacingRow {
  sessionId: string;
  kind: string;
  menuItemId: string;
  qty: number;
  servedQty: number;
  cancelledQty: number;
  addedAtDevice: Date | string;
  servedAtDevice: Date | string | null;
}

const ms = (d: Date | string): number => (d instanceof Date ? d.getTime() : Date.parse(d));
const iso = (n: number): string => new Date(n).toISOString();

/**
 * Folds the rows into one `RefillPacing` per table: the package's first send and first serve, and per refill item when it was last served and since when its
 * refill is still waiting in the kitchen (the oldest line with something left to serve).
 */
export function foldRefillPacing(rows: readonly PacingRow[]): Map<string, RefillPacing> {
  const sessions = new Map<string, { added: number | null; served: number | null; meats: Map<string, { last: number | null; since: number | null }> }>();
  for (const r of rows) {
    const s = sessions.get(r.sessionId) ?? { added: null, served: null, meats: new Map() };
    sessions.set(r.sessionId, s);
    const added = ms(r.addedAtDevice);
    const served = r.servedAtDevice === null || r.servedQty <= 0 ? null : ms(r.servedAtDevice);
    if (r.kind === 'package') {
      s.added = s.added === null ? added : Math.min(s.added, added);
      if (served !== null) s.served = s.served === null ? served : Math.min(s.served, served);
    } else if (r.kind === 'refill') {
      const m = s.meats.get(r.menuItemId) ?? { last: null, since: null };
      s.meats.set(r.menuItemId, m);
      if (served !== null) m.last = m.last === null ? served : Math.max(m.last, served);
      if (r.qty - r.servedQty - r.cancelledQty > 0) m.since = m.since === null ? added : Math.min(m.since, added);
    }
  }
  const out = new Map<string, RefillPacing>();
  for (const [id, s] of sessions) {
    out.set(id, {
      packageAddedAt: s.added === null ? null : iso(s.added),
      packageServedAt: s.served === null ? null : iso(s.served),
      meats: Object.fromEntries([...s.meats].map(([item, m]) => [item, { lastServedAt: m.last === null ? null : iso(m.last), inKitchenSince: m.since === null ? null : iso(m.since) }])),
    });
  }
  return out;
}
