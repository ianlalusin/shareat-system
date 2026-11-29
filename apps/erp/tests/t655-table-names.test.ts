/**
 * T-655 - table names: ONE label helper, every screen and slip uses it, and the pages moved. Pure and source-scan tests (the database half is
 * packages/domain/tests/integration/t655-table-names.test.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { standLabel, standLabelFromShort, standShortLabel } from '../../../packages/domain/src/pos/stand-label';
import { buildKitchenCards } from '../src/app/pos/_kitchen/cards';
import { buildRefillRows } from '../src/app/pos/_refills/queue';
import { refillTables } from '../src/app/pos/_refills/tables';
import { headsRows } from '../src/app/pos/_refills/heads';
import { standNameProblem } from '../../../packages/domain/src/pos/stand-label';
import { CONSTRAINT_MESSAGES } from '../src/lib/constraint-messages';
import { seatStandChoices } from '../src/app/pos/_orders/project';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e === 'node_modules' || e === '.next') continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e) && !/\.test\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

describe('T-655 the label helper', () => {
  it('is the name when set, else "Stand N"; no number is Take-out; blank counts as no name', () => {
    expect(standLabel({ number: 7, name: 'Garden 1' })).toBe('Garden 1');
    expect(standLabel({ number: 7, name: '  Garden 1 ' })).toBe('Garden 1');
    expect(standLabel({ number: 7, name: null })).toBe('Stand 7');
    expect(standLabel({ number: 7, name: '   ' })).toBe('Stand 7');
    expect(standLabel({ number: 7 })).toBe('Stand 7');
    expect(standLabel({ number: null })).toBe('Take-out');
  });
  it('the short form (slips, lobby) is the name or the bare number, and reads back as a full label', () => {
    expect(standShortLabel({ number: 7, name: 'Garden 1' })).toBe('Garden 1');
    expect(standShortLabel({ number: 7, name: null })).toBe('7');
    expect(standShortLabel({ number: null })).toBeNull();
    expect(standLabelFromShort('7')).toBe('Stand 7'); // what the lobby stored before names existed
    expect(standLabelFromShort('Garden 1')).toBe('Garden 1');
  });
  it('a source scan: no hand-built "Stand N" label is left outside the helper', () => {
    const hits: string[] = [];
    for (const dir of ['apps/erp/src', 'packages/domain/src', 'packages/db/src']) {
      for (const f of walk(join(ROOT, dir))) {
        if (f.replace(/\\/g, '/').endsWith('packages/domain/src/pos/stand-label.ts')) continue;
        const text = readFileSync(f, 'utf8');
        if (/Stand \$\{|`Stand |['"]Stand ['"]/.test(text)) hits.push(f.replace(ROOT, ''));
      }
    }
    expect(hits).toEqual([]);
  });
});

describe('T-655 the screens use the name', () => {
  const ticket = (standNumber: number | null, standName?: string | null) => ({
    lineId: 'l1', sessionId: 's1', standNumber, standName, sessionMode: 'dine_in', kind: 'refill', name: 'Rice', qty: 1, note: null, stationId: null, addedAtDevice: '2026-11-29T10:00:00Z',
  });
  it('kitchen card title and refill row', () => {
    expect(buildKitchenCards([ticket(7, 'Garden 1')], { stations: [], nowMs: Date.parse('2026-11-29T10:05:00Z') })[0]!.title).toBe('Garden 1');
    expect(buildKitchenCards([ticket(7)], { stations: [], nowMs: Date.parse('2026-11-29T10:05:00Z') })[0]!.title).toBe('Stand 7');
    expect(buildRefillRows([ticket(7, 'Garden 1')], Date.parse('2026-11-29T10:05:00Z'))[0]!.standLabel).toBe('Garden 1');
    expect(buildRefillRows([ticket(null)], Date.parse('2026-11-29T10:05:00Z'))[0]!.standLabel).toBe('Take-out');
  });
  it('refill picker and heads rows', () => {
    const t = refillTables([{ sessionId: 's1', standNumber: 7, standName: 'Garden 1', packageVariantId: 'v1' }]);
    expect(t[0]!.label).toBe('Garden 1');
    expect(headsRows([{ sessionId: 's1', standNumber: 7, standName: 'Garden 1', headsCashier: 2, headsServer: null }])[0]!.label).toBe('Garden 1');
    expect(headsRows([{ sessionId: 's1', standNumber: 7, headsCashier: 2, headsServer: null }])[0]!.label).toBe('Stand 7');
  });
  it('the seat dialog stand choices carry the name, in number order', () => {
    expect(seatStandChoices([{ id: 'b', number: 9, name: 'Bar' }, { id: 'a', number: 7 }], [])).toEqual([
      { id: 'a', number: 7, name: null, inUse: false },
      { id: 'b', number: 9, name: 'Bar', inUse: false },
    ]);
  });
  it('the receipt table label and the Orders tile label go through the helper (source scan of Orders.tsx and OrdersView.tsx)', () => {
    expect(read('apps/erp/src/app/pos/_orders/Orders.tsx')).toMatch(/standLabel\(\{ number: t\?\.standNumber, name: t\?\.standName \}\)/);
    expect(read('apps/erp/src/app/pos/_orders/OrdersView.tsx')).toMatch(/standLabelOf\(\{ number: t\.standNumber, name: t\.standName \}\)/);
    expect(read('packages/domain/src/pos/sale.ts')).toMatch(/table: standLabel\(\{ number: r\.standNumber, name: r\.standName \}\)/);
  });
});

describe('T-655 where the sections live', () => {
  const pages = (): string[] => walk(join(ROOT, 'apps/erp/src/app')).filter((f) => /[\\/]page\.tsx$/.test(f) || /SellingSection\.tsx$/.test(f));
  const importers = (name: string): string[] =>
    pages()
      .filter((f) => new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from`).test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(ROOT, '').replace(/\\/g, '/'));
  it('each section is imported by exactly one page', () => {
    expect(importers('TablesSection')).toEqual(['/apps/erp/src/app/admin/stores/[id]/SellingSection.tsx']);
    expect(importers('DiscountsSection')).toEqual(['/apps/erp/src/app/admin/stores/[id]/SellingSection.tsx']);
    expect(importers('ChargesSection')).toEqual(['/apps/erp/src/app/admin/stores/[id]/SellingSection.tsx']);
    expect(importers('TillsSection')).toEqual(['/apps/erp/src/app/settings/pos-tablet/page.tsx']);
    expect(importers('ApprovalLoginsSection')).toEqual(['/apps/erp/src/app/settings/pos-tablet/page.tsx']);
  });
  it('the store page renders the Selling area; the old URL is a permanent redirect with no section', () => {
    expect(read('apps/erp/src/app/admin/stores/[id]/page.tsx')).toMatch(/<SellingSection /);
    const old = read('apps/erp/src/app/admin/pos-tablets/page.tsx');
    expect(old).toMatch(/permanentRedirect\('\/settings\/pos-tablet'\)/);
    expect(old).not.toMatch(/Section/);
  });
  it('the actions send the person to the page the section is on', () => {
    const a = read('apps/erp/src/app/admin/pos-tablets/actions.ts');
    const body = (name: string): string => a.slice(a.indexOf(`export async function ${name}`)).split('\nexport async function ')[0]!;
    for (const n of ['addTablesAction', 'retireTableAction', 'renameTableAction', 'savePresetAction', 'retirePresetAction', 'setStoreChargeAction']) {
      expect(body(n), n).toMatch(/storePage\(storeId\)/);
      expect(body(n), n).not.toMatch(/TABLET_PAGE/);
    }
    for (const n of ['registerTabletAction', 'revokeTabletAction', 'clearLockAction']) expect(body(n), n).toMatch(/TABLET_PAGE/);
  });
  it('the Tables section has a Name box with the field rules and Clear name; the hub has one POS tablets row and a Tables, discounts and charges row', () => {
    const t = read('apps/erp/src/app/admin/pos-tablets/TablesSection.tsx');
    expect(t).toMatch(/nativeAttrs\(POS_STAND_NAME_RULES\.name\)/);
    expect(t).toMatch(/Clear name/);
    const hub = read('apps/erp/src/app/settings/page.tsx');
    expect(hub).toMatch(/href="\/settings\/pos-tablet"[\s\S]{0,80}title="POS tablets"/);
    expect(hub).toMatch(/title="Tables, discounts and charges"/);
    expect(hub).not.toMatch(/POS tablet approvals/);
    expect(hub).not.toMatch(/\/admin\/pos-tablets/);
  });
});

describe('T-655 PR #401 audit fixes', () => {
  it('no POS screen builds a label with String(...standNumber) (only as the fallback after standShortLabel); the refill labels and picker use standShortLabel', () => {
    const hits: string[] = [];
    for (const f of walk(join(ROOT, 'apps/erp/src/app/pos'))) {
      const text = readFileSync(f, 'utf8');
      const bare = text.split('\n').filter((l) => l.includes('String(') && l.includes('standNumber') && !l.includes('standShortLabel('));
      if (bare.length > 0) hits.push(f.replace(ROOT, ''));
    }
    expect(hits).toEqual([]);
    const short = 'standShortLabel({ number: t.standNumber, name: t.standName })';
    expect(read('apps/erp/src/app/pos/_refills/Refills.tsx')).toContain(short);
    const row = read('apps/erp/src/app/pos/_refills/RefillStandRow.tsx');
    expect(row).toContain(short);
    expect(row).toContain('truncate');
    expect(row).toContain('title={t.label}');
  });
  it('the picker row carries the name', () => {
    expect(refillTables([{ sessionId: 's1', standNumber: 7, standName: 'Garden 1', packageVariantId: 'v1' }])[0]!.standName).toBe('Garden 1');
  });
  it('a name that is all digits, or starts with "Stand ", is refused', () => {
    expect(standNameProblem('5')).toBe('Use a name with letters, like Garden 1.');
    expect(standNameProblem('Stand Garden')).not.toBeNull();
    expect(standNameProblem('stand 3')).not.toBeNull();
    expect(standNameProblem('Garden 1')).toBeNull();
    expect(standNameProblem('Standing Bar')).toBeNull();
  });
  it('a concurrent duplicate rename gets a sentence, not a dump', () => {
    expect(CONSTRAINT_MESSAGES['pos_stands_store_active_name_key']).toBe('Another table here already has that name.');
  });
  it('the pos-tablet page: approval-login history is "Earlier approval logins"; approval sections follow provision_clock_terminal', () => {
    const sec = read('apps/erp/src/app/settings/pos-tablet/ApprovalLoginsSection.tsx');
    expect(sec).toContain('Earlier approval logins (');
    expect(sec).not.toContain('Earlier tablets');
    const page = read('apps/erp/src/app/settings/pos-tablet/page.tsx');
    expect(page).toContain('for (const s of approvalStores) approvalByStore.set');
    expect(page).toContain('approvalOnly.map');
  });
});
