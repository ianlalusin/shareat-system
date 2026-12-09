/**
 * T-688 R7 - the person's Permissions list and the global Access defaults grid are ONE list. Ian, 5 Dec 2026: "make sure all global permissions are mirrored 1 is to 1 to profile permissions".
 *
 * Rendered, not assumed: `DesktopGrid` and `PermissionsSection` are both rendered with a fixture and the (capability, title) pairs and the area labels are pulled out of the markup IN ORDER
 * and compared. The source guard also requires both screens to import the one shared module (`admin/capability-list.ts`) and neither to keep a second list. The NEGATIVE legs prove the
 * comparison bites: drop a permission, swap two, rename one - each is reported.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/admin/access-defaults/actions', () => ({
  toggleDefaultAction: vi.fn(),
  retireStorePositionAction: vi.fn(),
  sameForEveryStoreAction: vi.fn(),
  copyDefaultsAction: vi.fn(),
}));
vi.mock('../src/app/admin/users/actions', () => ({
  blockCapabilityAction: vi.fn(),
  unblockCapabilityAction: vi.fn(),
  setCapabilityGrantAction: vi.fn(),
}));

import { DesktopGrid } from '../src/app/admin/access-defaults/grid';
import { PermissionsSection } from '../src/app/admin/users/[personId]/permissions';
import { gridCapabilityGroups } from '../src/app/admin/capability-list';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const groups = gridCapabilityGroups();
const gridHtml = renderToStaticMarkup(
  createElement(DesktopGrid, {
    storeId: 's1',
    positions: [{ id: 'pos-1', name: 'Cashier', isCanonical: true, holderCount: 1 }],
    groups,
    activeDefaults: new Map(),
    overlapCounts: new Map(),
  }),
);
const profileHtml = renderToStaticMarkup(
  createElement(PermissionsSection, {
    personId: 'p1',
    role: 'staff',
    stores: [{ id: 's1', name: 'Lipa', inScope: true }],
    storeId: 's1',
    grants: [],
    blocks: [],
    isSelf: false,
  }),
);

/** (title, capability) in screen order, from the grid: `<span>Title</span><span class="block font-mono ...">cap</span>`. */
function gridPairs(html: string): string[] {
  return [...html.matchAll(/<span>([^<]+)<\/span><span class="block font-mono[^"]*">([a-z_0-9]+)<\/span>/g)].map((m) => `${m[2]}|${m[1]}`);
}
/** (capability, title) in screen order, from the profile: `<div role="listitem" data-capability="cap" ...><div ...><span class="text-sm">Title</span>`. */
function profilePairs(html: string): string[] {
  return [...html.matchAll(/data-capability="([a-z_0-9]+)"[^>]*>(?:<div[^>]*>)<span class="text-sm">([^<]+)<\/span>/g)].map((m) => `${m[1]}|${m[2]}`);
}
const gridAreas = (html: string) => [...html.matchAll(/<span class="font-medium">([^<]+)<\/span> · \d+/g)].map((m) => m[1]!);
const profileAreas = (html: string) => [...html.matchAll(/<summary[^>]*><span>([^<]+)<\/span><span class="text-xs font-normal/g)].map((m) => m[1]!);

/** The one comparison both the real guard and the negative legs use: returns what differs (empty = identical). */
function differences(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) if (a[i] !== b[i]) out.push(`#${i}: grid=${a[i] ?? '(none)'} profile=${b[i] ?? '(none)'}`);
  return out;
}

describe('R7 - the profile Permissions list is the Access defaults list: same set, same names, same groups, same order', () => {
  const grid = gridPairs(gridHtml);
  const profile = profilePairs(profileHtml);

  it('both lists are non-trivial (the extraction is not matching nothing)', () => {
    expect(grid.length).toBeGreaterThan(50);
    expect(profile.length).toBe(grid.length);
  });

  it('same permissions, same titles, same order', () => {
    expect(differences(grid, profile)).toEqual([]);
  });

  it('same groups (area labels) in the same order', () => {
    expect(gridAreas(gridHtml).length).toBeGreaterThan(3);
    expect(differences(gridAreas(gridHtml), profileAreas(profileHtml))).toEqual([]);
  });

  it('every row carries a state line, and the default state for a person with nothing is Off', () => {
    expect((profileHtml.match(/>Off</g) ?? []).length).toBeGreaterThanOrEqual(profile.length);
  });
});

describe('R7 - the comparison bites (negative legs)', () => {
  const grid = gridPairs(gridHtml);
  it('a dropped permission is reported', () => {
    expect(differences(grid, grid.filter((_, i) => i !== 5)).length).toBeGreaterThan(0);
  });
  it('two swapped permissions are reported', () => {
    const swapped = [...grid];
    [swapped[3], swapped[4]] = [swapped[4]!, swapped[3]!];
    expect(differences(grid, swapped).length).toBeGreaterThan(0);
  });
  it('a renamed permission is reported', () => {
    const renamed = grid.map((x, i) => (i === 2 ? `${x} (renamed)` : x));
    expect(differences(grid, renamed).length).toBeGreaterThan(0);
  });
});

describe('R7 - one shared source, no second list (source guard)', () => {
  it('the profile screen and the grid both get the list from admin/capability-list.ts', () => {
    expect(read('src/app/admin/users/[personId]/permissions.tsx')).toMatch(/from '\.\.\/\.\.\/capability-list'/);
    expect(read('src/app/admin/access-defaults/lib.ts')).toMatch(/gridCapabilityGroups[^;]*from '\.\.\/capability-list'/);
    expect(read('src/app/admin/capability-list.ts')).toMatch(/export function gridCapabilityGroups/);
  });
  it('neither screen builds its own list from the offerable set or the capability catalogue', () => {
    for (const rel of ['src/app/admin/users/[personId]/permissions.tsx', 'src/app/admin/access-defaults/grid.tsx', 'src/app/admin/access-defaults/page.tsx']) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/OFFERABLE_TO_POSITIONS/);
      expect(text, rel).not.toMatch(/\bCAPABILITIES\b/);
    }
    expect(read('src/app/admin/access-defaults/lib.ts')).not.toMatch(/OFFERABLE_TO_POSITIONS\.filter/);
  });
});

// T-688 audit L8 - the same two real components, rendered WITH a block: the profile row says so and offers Unblock, and the grid draws "1 person blocked" under that default.
import { blockedCellKey } from '../src/app/admin/access-defaults/lib';

describe('L8 - a block shows on both screens (rendered, not assumed)', () => {
  const cap = groups.flatMap((g) => g.areas.flatMap((a) => a.capabilities))[0]!.capability;
  it('the profile marks the blocked permission and offers Unblock', () => {
    const html = renderToStaticMarkup(
      createElement(PermissionsSection, {
        personId: 'p1',
        role: 'staff',
        stores: [{ id: 's1', name: 'Lipa', inScope: true }],
        storeId: 's1',
        grants: [],
        blocks: [{ id: 'b1', capability: cap, storeId: 's1', reason: 'Handled the till badly', blockedByName: 'Ann Admin', blockedAt: new Date('2026-12-05T00:00:00Z') }],
        isSelf: false,
      }),
    );
    expect(html).toMatch(/Blocked for this person/);
    expect(html).toMatch(/Handled the till badly/);
    expect(html).toMatch(/Unblock/);
    expect(profileHtml).not.toMatch(/Blocked for this person/);
  });
  it('the Access defaults grid draws "1 person blocked" under the default that has a block', () => {
    const html = renderToStaticMarkup(
      createElement(DesktopGrid, {
        storeId: 's1',
        positions: [{ id: 'pos-1', name: 'Cashier', isCanonical: true, holderCount: 1 }],
        groups,
        activeDefaults: new Map([['pos-1', new Set([cap])]]),
        overlapCounts: new Map(),
        blockedPeople: new Map([[blockedCellKey('pos-1', cap), [{ personId: 'p1', displayName: 'Cora Cashier' }]]]),
      }),
    );
    expect(html).toMatch(/1 person blocked/);
  });
});
