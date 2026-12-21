/**
 * Server-only helpers for `/settings/face-clock`. T-659 S3. The reads go through the domain (`listClockModes`, `faceTrialReport`), which skips every store the viewer may not change
 * settings for and lists a store with no attendance policy yet (mode null); nothing here returns a name, a photo, a score or a vector.
 */
import { can } from '@shareat/auth';
import { currentFaceNotice, faceTrialReport, listClockModes, type ClockModeRow, type FaceTrialWeek } from '@shareat/domain';
import { withOrgPrincipal } from '../../expenses/lib';

export { listStores, withOrgPrincipal } from '../../expenses/lib';
export type { ClockModeRow, FaceTrialWeek };

type Actor = { orgId: string; personId: string };
type StoreRef = { id: string; name: string };

export async function loadClockModes(actor: Actor, stores: readonly StoreRef[]): Promise<ClockModeRow[]> {
  return withOrgPrincipal(actor.orgId, (tx) => listClockModes(tx, actor, stores));
}

export async function loadTrial(actor: Actor, stores: readonly StoreRef[]): Promise<FaceTrialWeek[]> {
  return withOrgPrincipal(actor.orgId, (tx) => faceTrialReport(tx, actor, { stores, weeks: 4 }));
}

/**
 * The privacy notice in force (null when none was ever published) and whether this viewer may publish a new version. `publishFaceNotice` authorizes `manage_business_rules`
 * (RULE_ADMIN_CAPABILITY) itself: `canPublish` only decides whether the form is drawn, it is never the gate.
 */
export async function loadFaceNotice(actor: Actor): Promise<{ notice: { version: number; body: string } | null; canPublish: boolean }> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const n = await currentFaceNotice(tx, actor.orgId);
    return { notice: n ? { version: n.version, body: n.body } : null, canPublish: await can(tx, actor, 'manage_business_rules') };
  });
}

/** One decimal at most, never a long fraction: 3.3, 12, 0. */
export function percent(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  const p = Math.round((part / whole) * 1000) / 10;
  return `${p}%`;
}

/** "Mon 1 Dec" for the Monday that starts a week (YYYY-MM-DD in, Manila business date: no time-zone arithmetic). */
export function weekLabel(weekStart: string): string {
  const [y, m, d] = weekStart.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
