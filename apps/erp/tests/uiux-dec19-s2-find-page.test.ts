/**
 * UIUX Dec-19 S2 - find a page: sidebar search, Ctrl+K, recent pages (docs/tasks/uiux-dec19-shell-polish.md).
 *
 * The matching and recent-list rules are pure (`nav-find.ts`, dependency-free like `sidebar-state.ts`), so they are
 * tested directly. The component wiring is pinned by source scans (the unit project runs in node, no DOM).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchLinks, parseRecent, pushRecent, recentStorageKey } from '../src/components/shell/nav-find';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => readFileSync(resolve(here, '..', 'src', ...p), 'utf8');

const GROUPS = [
  {
    label: 'Daily',
    icon: 'daily',
    links: [
      { href: '/', label: 'Dashboard' },
      { href: '/sales-days', label: 'Sales days' },
      { href: '/expenses', label: 'Expenses' },
    ],
  },
  {
    label: 'Reports',
    icon: 'reports',
    links: [
      { href: '/reports/trial-balance', label: 'Trial balance' },
      { href: '/reports/sales-by-day', label: 'Daily sales' },
    ],
  },
];
const hrefs = (g: typeof GROUPS) => g.flatMap((x) => x.links.map((l) => l.href));

describe('matchLinks', () => {
  it('an empty or blank query returns every group untouched', () => {
    expect(matchLinks(GROUPS, '')).toEqual(GROUPS);
    expect(matchLinks(GROUPS, '   ')).toEqual(GROUPS);
  });

  it('matches a label, case-insensitively, and keeps the group icon', () => {
    const out = matchLinks(GROUPS, 'TRIAL');
    expect(hrefs(out)).toEqual(['/reports/trial-balance']);
    expect(out[0]!.icon).toBe('reports');
  });

  it('matches the group label: every link of that group', () => {
    expect(hrefs(matchLinks(GROUPS, 'reports'))).toEqual(['/reports/trial-balance', '/reports/sales-by-day']);
  });

  it('matches each word start, so "sal d" finds "Sales days"', () => {
    expect(hrefs(matchLinks(GROUPS, 'sal d'))).toContain('/sales-days');
    expect(hrefs(matchLinks(GROUPS, 'tri bal'))).toEqual(['/reports/trial-balance']);
  });

  it('a word start is not a middle-of-word hit for the multi-word rule', () => {
    expect(hrefs(matchLinks(GROUPS, 'ale ay'))).not.toContain('/sales-days');
  });

  it('a group with no match is dropped; no match at all returns none', () => {
    expect(matchLinks(GROUPS, 'expen').map((g) => g.label)).toEqual(['Daily']);
    expect(matchLinks(GROUPS, 'zzzz')).toEqual([]);
  });

  it('never widens the list it is given: only links passed in can come out', () => {
    const only = [{ label: 'Daily', icon: 'daily', links: [{ href: '/expenses', label: 'Expenses' }] }];
    expect(matchLinks(only, 'sales')).toEqual([]);
  });
});

describe('pushRecent', () => {
  it('puts the newest first and drops the older copy of the same href', () => {
    expect(pushRecent(['/a', '/b', '/c'], '/c', 4)).toEqual(['/c', '/a', '/b']);
  });

  it('caps the list', () => {
    expect(pushRecent(['/a', '/b', '/c', '/d'], '/e', 4)).toEqual(['/e', '/a', '/b', '/c']);
  });

  it('does not change the list it was given', () => {
    const before = ['/a', '/b'];
    pushRecent(before, '/c', 4);
    expect(before).toEqual(['/a', '/b']);
  });
});

describe('parseRecent and the storage key', () => {
  it('reads a stored list of strings', () => {
    expect(parseRecent('["/a","/b"]')).toEqual(['/a', '/b']);
  });

  it.each([null, '', 'not json', '{"a":1}', '[1,2]', '["/a",2]', '"/a"'])('ignores malformed storage %j', (raw) => {
    expect(parseRecent(raw)).toEqual([]);
  });

  it('the key carries the same org:person scope as ScreenState', () => {
    expect(recentStorageKey('org1:person1')).toBe('shareat_recent_nav:org1:person1');
    const shell = read('components', 'shell', 'AppShell.tsx');
    expect(shell).toMatch(/<ScreenState scope=\{`\$\{session\.actor\.orgId\}:\$\{session\.actor\.personId\}`\}/);
    expect(shell).toMatch(/<Sidebar [^>]*scope=\{`\$\{session\.actor\.orgId\}:\$\{session\.actor\.personId\}`\}/);
  });
});

describe('SidebarNav wiring', () => {
  const nav = read('components', 'shell', 'SidebarNav.tsx');

  it('has the box: type=search, labelled and placeholdered "Find a page", 44px, hidden on the rail', () => {
    expect(nav).toContain('type="search"');
    expect(nav).toContain('aria-label="Find a page"');
    expect(nav).toContain('placeholder="Find a page"');
    expect(nav).toMatch(/min-h-11/);
    expect(nav).toContain('shell-sidebar-expanded-only');
  });

  it('shows the Ctrl K hint from md up only, and "No page matches" when nothing fits', () => {
    expect(nav).toMatch(/hidden md:inline[^"]*"[^>]*>\{shortcutHint\}</);
    expect(nav).toContain("useState('Ctrl K')");
    expect(nav).toMatch(/role="status"[^>]*>No page matches/);
  });

  it('the search reads only visibleGroups, never the raw GROUPS list, for its results', () => {
    expect(nav.match(/matchLinks\(([^,)]+),/g)).toEqual(['matchLinks(visibleGroups,']);
    expect(nav).not.toMatch(/matchLinks\(\s*GROUPS/);
  });

  it('Enter opens the first match, Escape clears, ArrowDown moves into the results', () => {
    expect(nav).toContain("e.key === 'Enter'");
    expect(nav).toContain('router.push(');
    expect(nav).toContain("e.key === 'Escape'");
    expect(nav).toContain("e.key === 'ArrowDown'");
  });

  it('records recent pages under the scope, as a Recent group shown first and only when the box is empty', () => {
    expect(nav).toContain('recentStorageKey(');
    expect(nav).toContain("RECENT_LABEL = 'Recent'");
    expect(nav).toMatch(/label: RECENT_LABEL, icon: 'daily'/);
    expect(nav).toContain('localStorage');
  });
});

describe('Ctrl+K in Sidebar', () => {
  const sidebar = read('components', 'shell', 'Sidebar.tsx');

  it('listens for Ctrl or Cmd K, ignores an open dialog, opens the drawer on a phone, expands a rail', () => {
    expect(sidebar).toMatch(/e\.ctrlKey \|\| e\.metaKey/);
    expect(sidebar).toMatch(/key\.toLowerCase\(\) !== 'k'/);
    expect(sidebar).toContain("document.querySelector('dialog[open]')");
    expect(sidebar).toContain('openDrawer()');
    expect(sidebar).toContain('expandFromRail(false)');
    // the shortcut expands for this visit only; the saved preference is written only when `remember` is true
    expect(sidebar).toMatch(/if \(remember\) writeSidebarStateCookie\('expanded'\)/);
    expect(sidebar).toContain('data-find-input');
  });
});
