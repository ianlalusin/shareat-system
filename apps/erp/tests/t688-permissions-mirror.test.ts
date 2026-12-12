/**
 * T-688 R7 / T-695 - the person's Permissions table and the job table (rebuilt Access defaults) are ONE list. Ian, 5 Dec 2026: "make sure all global permissions are mirrored 1 is to 1 to profile
 * permissions"; 10 Dec 2026: "two permission screens with one look".
 *
 * Rendered, not assumed: `JobTable` and `PersonTable` are both rendered with a fixture and the capabilities, titles and area labels are pulled out of the markup IN ORDER and compared with the
 * one shared list (`admin/capability-list.ts`). The source guard also requires both screens to get the list from that module and neither to keep a second one. The NEGATIVE legs prove the
 * comparison bites: drop a permission, swap two, rename one - each is reported.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { capabilityTitle } from '@shareat/auth';

vi.mock('../src/app/admin/access-defaults/actions', () => ({
  toggleDefaultAction: vi.fn(),
  retireStorePositionAction: vi.fn(),
  sameForEveryStoreAction: vi.fn(),
  copyDefaultsAction: vi.fn(),
  setDefaultAllStoresAction: vi.fn(),
  applyToEveryoneAction: vi.fn(),
}));

import { JobTable } from '../src/app/admin/access-defaults/JobTable';
import { PersonTable, type PersonTableRow } from '../src/app/admin/permissions/PersonTable';
import { areaTitle, gridCapabilityGroups } from '../src/app/admin/capability-list';
import { blockedCellKey } from '../src/app/admin/access-defaults/lib';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const groups = gridCapabilityGroups();
const flat = groups.flatMap((g) => g.areas.flatMap((a) => a.capabilities.map((c) => ({ capability: c.capability, group: areaTitle(g.scope, a.label) }))));
const POSITION = { id: 'pos-1', name: 'Cashier', isCanonical: true };

const jobHtml = (extra: Partial<Parameters<typeof JobTable>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(JobTable, {
      storeId: 's1',
      storeName: 'Lipa',
      position: POSITION,
      groups,
      activeDefaults: new Map(),
      allStores: { storeCount: 2, onCounts: new Map() },
      overlapCounts: new Map(),
      blockedPeople: new Map(),
      openCapability: undefined,
      ...extra,
    }),
  );
const personRows: PersonTableRow[] = flat.map((f) => ({
  capability: f.capability,
  label: capabilityTitle(f.capability),
  group: f.group,
  scope: 'store',
  personHere: false,
  personAllStores: false,
  jobHere: false,
  jobAllStores: false,
  changed: false,
  sentence: 'Not given',
}));
const personHtml = (rows: PersonTableRow[] = personRows) =>
  renderToStaticMarkup(createElement(PersonTable, { personId: 'p1', storeId: 's1', rows, action: vi.fn(), blockedBecause: null }));

const caps = (html: string) => [...html.matchAll(/data-capability="([a-z_0-9]+)"/g)].map((m) => m[1]!);
const titles = (html: string) => [...html.matchAll(/data-capability="[a-z_0-9]+"[^>]*><span role="cell" class="text-sm font-medium">([^<]+)</g)].map((m) => m[1]!);
const areas = (html: string) => [...html.matchAll(/<summary[^>]*><span>([^<]+)<\/span><span class="text-xs font-normal text-muted">/g)].map((m) => m[1]!);

function differences(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(`#${i}: job=${a[i] ?? '(none)'} person=${b[i] ?? '(none)'}`);
  return out;
}

describe('R7 - the person table is the job table: same set, same names, same groups, same order', () => {
  const job = jobHtml();
  const person = personHtml();
  it('both lists are non-trivial and equal the shared list (set and order)', () => {
    expect(caps(job).length).toBeGreaterThan(50);
    expect(caps(job)).toEqual(flat.map((f) => f.capability));
    expect(differences(caps(job), caps(person))).toEqual([]);
  });
  it('same titles', () => {
    expect(differences(titles(job), titles(person))).toEqual([]);
    expect(titles(job).length).toBe(caps(job).length);
  });
  it('same groups (area labels) in the same order', () => {
    expect(areas(job).length).toBeGreaterThan(3);
    expect(differences(areas(job), areas(person))).toEqual([]);
  });
});

describe('R7 - the comparison bites (negative legs)', () => {
  const list = caps(jobHtml());
  it('a dropped permission is reported', () => expect(differences(list, list.filter((_, i) => i !== 5)).length).toBeGreaterThan(0));
  it('two swapped permissions are reported', () => {
    const swapped = [...list];
    [swapped[3], swapped[4]] = [swapped[4]!, swapped[3]!];
    expect(differences(list, swapped).length).toBeGreaterThan(0);
  });
  it('a person table missing a row is reported', () => {
    expect(differences(list, caps(personHtml(personRows.filter((_, i) => i !== 7)))).length).toBeGreaterThan(0);
  });
  it('a renamed permission is reported', () => {
    expect(differences(titles(jobHtml()), titles(personHtml(personRows.map((r, i) => (i === 2 ? { ...r, label: `${r.label} (renamed)` } : r))))).length).toBeGreaterThan(0);
  });
});

describe('R7 - one shared source, no second list (source guard)', () => {
  it('the person section, the job table and the page all get the list from admin/capability-list.ts', () => {
    expect(read('src/app/admin/permissions/effective.ts')).toMatch(/from '\.\.\/capability-list'/);
    expect(read('src/app/admin/users/[personId]/permissions.tsx')).toMatch(/permissions\/effective/);
    expect(read('src/app/admin/access-defaults/lib.ts')).toMatch(/gridCapabilityGroups[^;]*from '\.\.\/capability-list'/);
    expect(read('src/app/admin/capability-list.ts')).toMatch(/export function gridCapabilityGroups/);
  });
  it('no screen builds its own list from the offerable set or the capability catalogue', () => {
    for (const rel of ['src/app/admin/permissions/effective.ts', 'src/app/admin/permissions/PersonTable.tsx', 'src/app/admin/users/[personId]/permissions.tsx', 'src/app/admin/access-defaults/JobTable.tsx', 'src/app/admin/access-defaults/page.tsx']) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/OFFERABLE_TO_POSITIONS/);
      expect(text, rel).not.toMatch(/\bCAPABILITIES\b/);
    }
    expect(read('src/app/admin/access-defaults/lib.ts')).not.toMatch(/OFFERABLE_TO_POSITIONS\.filter/);
  });
});

describe('L8 - a block shows on both screens (rendered, not assumed)', () => {
  const cap = flat[0]!.capability;
  it('the person table marks the row changed and says it is off for this person', () => {
    const html = personHtml(personRows.map((r, i) => (i === 0 ? { ...r, changed: true, sentence: 'Off for this person at Lipa' } : r)));
    expect(html).toMatch(/Off for this person at Lipa/);
    expect(html).toMatch(/>changed</);
    expect(personHtml()).not.toMatch(/>changed</);
  });
  it('the job table draws "1 person blocked" under the default that has a block', () => {
    const html = jobHtml({ activeDefaults: new Map([['pos-1', new Set([cap])]]), blockedPeople: new Map([[blockedCellKey('pos-1', cap), [{ personId: 'p1', displayName: 'Cora Cashier' }]]]) });
    expect(html).toMatch(/1 person blocked/);
  });
});
