/**
 * UIUX Dec-19 S2 - the pure half of "find a page": the sidebar search and the recent-pages list.
 *
 * ⛔ Dependency-free on purpose (like `sidebar-state.ts`): no React, no `next/*`, so the unit test imports it cold
 * and the client file that uses it stays thin. It never sees the full `GROUPS` list, only what the caller passes
 * (`SidebarNav` passes `visibleGroups`, already filtered to what this person may open), so it cannot widen the nav.
 */

interface FindLink {
  readonly href: string;
  readonly label: string;
}
interface FindGroup {
  readonly label: string;
  readonly links: readonly FindLink[];
}

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A link fits when its label or its group's label contains what was typed, or when every typed word starts a
 * word of the label or group ("sal d" finds "Sales days"). Groups with no fitting link are dropped; extra group
 * fields (the icon) ride along untouched. A blank query keeps everything.
 */
export function matchLinks<G extends FindGroup>(groups: readonly G[], query: string): G[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...groups];
  const typed = words(q);
  const out: G[] = [];
  for (const group of groups) {
    const groupLabel = group.label.toLowerCase();
    const links = group.links.filter((link) => {
      const label = link.label.toLowerCase();
      if (label.includes(q) || groupLabel.includes(q)) return true;
      const pool = words(`${link.label} ${group.label}`);
      return typed.length > 0 && typed.every((t) => pool.some((w) => w.startsWith(t)));
    });
    if (links.length > 0) out.push({ ...group, links });
  }
  return out;
}

/** The newest href first, any older copy removed, at most `max` kept. Returns a new list. */
export function pushRecent(list: readonly string[], href: string, max: number): string[] {
  return [href, ...list.filter((h) => h !== href)].slice(0, max);
}

/** The stored list, or `[]` for anything that is not a JSON array of strings (a hand-edited or corrupted value). */
export function parseRecent(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : [];
  } catch {
    return [];
  }
}

/** One list per signed-in person: `scope` is the `orgId:personId` string `ScreenState` already uses. */
export function recentStorageKey(scope: string): string {
  return `shareat_recent_nav:${scope}`;
}
