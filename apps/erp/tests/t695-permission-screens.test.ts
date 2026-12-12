/**
 * T-695 - the two permission screens (person table + job table): the sentence phrases, the job table's switches and sentences, the reset window, the gates and the source rules.
 * Pure and rendered tests; the database behaviour is in `packages/domain/tests/integration/t695-permission-tables.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionRowData } from '@shareat/domain';

vi.mock('../src/app/admin/access-defaults/actions', () => ({
  toggleDefaultAction: vi.fn(),
  retireStorePositionAction: vi.fn(),
  sameForEveryStoreAction: vi.fn(),
  copyDefaultsAction: vi.fn(),
  setDefaultAllStoresAction: vi.fn(),
  applyToEveryoneAction: vi.fn(),
}));

vi.mock('../src/app/admin/users/actions', () => ({ resetPersonPermissionsAction: vi.fn(), setPersonPermissionAction: vi.fn() }));

import { permissionSentence, roleTitle } from '../src/app/admin/permissions/sentence';
import { JobTable } from '../src/app/admin/access-defaults/JobTable';
import { ResetModal, RESET_EMPTY } from '../src/app/admin/permissions/ResetModal';
import { parseResetItems } from '../src/app/admin/permissions/parse';
import { gridCapabilityGroups } from '../src/app/admin/capability-list';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const base: PermissionRowData = {
  capability: 'confirm_receipt',
  scope: 'store',
  roleGives: false,
  jobHere: false,
  jobAllStores: false,
  personHere: false,
  personAllStores: false,
  roleName: null,
  jobNames: [],
  blockedHere: false,
  blockedAllStores: false,
  blockedStoreNames: [],
  offStoreNames: [],
  onStoreNames: [],
  exceptions: [],
};
const LIPA = { storeId: 's1', storeName: 'Lipa' };
const sentence = (over: Partial<PermissionRowData>, here = LIPA) => permissionSentence({ ...base, ...over }, here);

describe('the "What it means" phrases (pinned exactly)', () => {
  it('from the job(s)', () => {
    expect(sentence({ personHere: true, jobHere: true, jobNames: ['Cashier'] })).toBe('From Cashier at Lipa');
    expect(sentence({ personHere: true, jobHere: true, jobNames: ['Cashier', 'Server'] })).toBe('From Cashier and Server at Lipa');
  });
  it('from the role', () => {
    expect(sentence({ personHere: true, roleGives: true, roleName: 'manager' })).toBe('From their role (Manager)');
    expect(roleTitle('super_admin')).toBe('Super admin');
  });
  it('given to this person', () => {
    const grant = { kind: 'grant' as const, id: 'g', storeId: 's1', reason: '', by: '', at: new Date() };
    expect(sentence({ personHere: true, exceptions: [grant] })).toBe('Given to this person at Lipa');
    expect(sentence({ personHere: true, exceptions: [{ ...grant, storeId: null }] })).toBe('Given to this person at all their stores');
  });
  it('off for this person', () => {
    expect(sentence({ blockedHere: true, jobHere: true, onStoreNames: ['Malvar'] })).toBe('Off for this person at Lipa (still on at Malvar)');
    expect(sentence({ blockedHere: true, blockedAllStores: true, jobHere: true })).toBe('Off for this person at all their stores');
    expect(sentence({ blockedHere: true, blockedAllStores: 'mixed', onStoreNames: [] })).toBe('Off for this person at Lipa');
  });
  it('not given', () => expect(sentence({})).toBe('Not given'));
  it('an organisation-level permission drops the store part', () => {
    const org = { scope: 'org' as const };
    expect(sentence({ ...org, personHere: true, exceptions: [{ kind: 'grant', id: 'g', storeId: null, reason: '', by: '', at: new Date() }] })).toBe('Given to this person');
    expect(sentence({ ...org, blockedHere: true, jobHere: true })).toBe('Off for this person');
    expect(sentence({ ...org, personHere: true, jobHere: true, jobNames: ['Cashier'] })).toBe('From Cashier');
  });
});

describe('the job table (rendered)', () => {
  const groups = gridCapabilityGroups();
  const cap = groups.flatMap((g) => g.areas.flatMap((a) => a.capabilities))[0]!.capability;
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(JobTable, {
        storeId: 's1',
        storeName: 'Lipa',
        position: { id: 'pos-1', name: 'Cashier', isCanonical: true },
        groups,
        activeDefaults: new Map([['pos-1', new Set([cap])]]),
        allStores: { storeCount: 2, onCounts: new Map() },
        overlapCounts: new Map(),
        blockedPeople: new Map(),
        openCapability: undefined,
        ...over,
      } as Parameters<typeof JobTable>[0]),
    );
  it('says what each switch means in the three plain sentences', () => {
    const html = render({ allStores: { storeCount: 2, onCounts: new Map([[cap, 2]]) } });
    expect(html).toContain('Cashiers get this at every store');
    expect(render()).toContain('Every Cashier at Lipa gets this');
    expect(render({ activeDefaults: new Map() })).toContain('Not part of this job');
  });
  it('a store-made position shows "This store only" and has no All stores switch', () => {
    const html = render({ position: { id: 'pos-1', name: 'Barista', isCanonical: false }, allStores: null });
    expect(html).toContain('This store only');
    expect(html).not.toMatch(/at all stores/);
    expect(render()).toMatch(/at all stores/);
  });
  it('every switch has a visible word and is a 44px tap', () => {
    const html = render();
    expect(html).toMatch(/role="switch"/);
    expect(html).toMatch(/min-h-11/);
  });
});

describe('the reset window (rendered)', () => {
  const row = { key: 'p|block|b', label: 'Confirm receipt', where: 'Lipa', now: 'Off' as const, after: 'On' as const };
  it('empty states are the exact sentences, and render no form', () => {
    expect(RESET_EMPTY.person).toBe('Nothing to reset — this person has only what their jobs give.');
    expect(RESET_EMPTY.job).toBe('Nothing to reset — everyone in this job has exactly the job’s permissions.');
  });
  it('the trigger words are plain and carry no arrow', () => {
    const p = renderToStaticMarkup(createElement(ResetModal, { rows: [row], hidden: {}, mode: 'person' }));
    const j = renderToStaticMarkup(createElement(ResetModal, { rows: [row], hidden: {}, mode: 'job' }));
    expect(p).toContain('Reset to job defaults');
    expect(j).toContain('Apply to everyone in this job');
    expect(p + j).not.toMatch(/[→←↑↓▸▾]|&rarr;/);
  });
  it('parseResetItems keeps well-formed "person|kind|id" values only', () => {
    const fd = new FormData();
    fd.append('item', 'p1|grant|g1');
    fd.append('item', 'p2|block|b2');
    fd.append('item', 'p3|other|x');
    fd.append('item', 'garbage');
    expect(parseResetItems(fd)).toEqual([{ personId: 'p1', kind: 'grant', id: 'g1' }, { personId: 'p2', kind: 'block', id: 'b2' }]);
  });
});

describe('the gates and the source rules (T-695 spec 8)', () => {
  it('route-capability rows are unchanged', () => {
    const text = read('src/lib/route-capability.ts');
    expect(text).toMatch(/'\/admin\/access-defaults': 'grant_capability'/);
    expect(text).toMatch(/'\/admin\/users': 'manage_users'/);
  });
  it('every new action takes the actor from the session and writes only through the domain functions', () => {
    const users = read('src/app/admin/users/actions.ts');
    const defaults = read('src/app/admin/access-defaults/actions.ts');
    for (const [name, text] of [['setPersonPermissionAction', users], ['resetPersonPermissionsAction', users], ['setDefaultAllStoresAction', defaults], ['applyToEveryoneAction', defaults]] as const) {
      const body = text.slice(text.indexOf(`export async function ${name}`));
      const end = body.indexOf('\n}\n');
      const fn = body.slice(0, end);
      expect(fn, name).toMatch(/requireActor\(/);
      expect(fn, name).not.toMatch(/personId: str\(formData, 'actor|actorPersonId/);
      expect(fn, name).not.toMatch(/accessRepo\.(grant|revoke)|personCapabilityBlocksRepo\.(insert|lift)|insertBlock|liftBlock/);
    }
    expect(users).toMatch(/setPersonPermission\(tx, actor/);
    expect(users).toMatch(/applyPermissionReset\(tx, actor/);
    expect(defaults).toMatch(/setPositionDefaultAllStores\(tx, actor/);
    expect(defaults).toMatch(/applyPermissionReset\(tx, actor/);
  });
  it('the new files carry no arrow on a button and no carriage return', () => {
    for (const rel of [
      'src/app/admin/permissions/PersonTable.tsx',
      'src/app/admin/permissions/ResetModal.tsx',
      'src/app/admin/permissions/sentence.ts',
      'src/app/admin/permissions/effective.ts',
      'src/app/admin/permissions/job-reset.ts',
      'src/app/admin/access-defaults/JobTable.tsx',
      'src/app/admin/users/[personId]/permissions.tsx',
    ]) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/\r/);
      expect(text, rel).not.toMatch(/[→←⇒▸▾]/);
    }
  });
});
