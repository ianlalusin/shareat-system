import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * WO-18 / T-390 — Printed stock count sheet lists every active stocked item (even with zero v2 movement),
 * ordered by category then name, omitting retired/merged/service items, and remaining strictly blind.
 */
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({
    actor: h.actor,
    sessionId: 'session-1',
    credentialKind: 'pin' as const,
    storeId: null,
    expiresAt: new Date('2099-01-01'),
  })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children }: { children: unknown }) => children,
}));

import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';
import { asOrg, domain, fixture, sql, uid } from '../../../../tests/integration/t390-s3-common';
import { loadSheetItems } from '../../src/app/opening-balances/lib';
import { plain } from './t389-s2-common';

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('WO-18 / T-390 — printed stock count sheet (DB)', () => {
  it('lists active stocked items with no movement in category-then-name order, omits retired/merged/service, and prints no quantity', async () => {
    const f = await fixture('wo18-sheet');

    // Create two categories so category ordering is verified end-to-end.
    const [catBev] = await sql<{ id: string }[]>`
      insert into expense_categories (org_id, "group", category, account_code, is_system)
      values (${f.orgId}, 'COGS', ${`Beverages ${uid('cb')}`}, '5110', false)
      returning id`;
    const [catMeat] = await sql<{ id: string }[]>`
      insert into expense_categories (org_id, "group", category, account_code, is_system)
      values (${f.orgId}, 'COGS', ${`Meat ${uid('cm')}`}, '5110', false)
      returning id`;

    const mkItem = async (
      name: string,
      opts: { kind?: string; status?: string; categoryId?: string | null } = {},
    ) => {
      const [row] = await sql<{ id: string; name: string }[]>`
        insert into items (org_id, code, name, kind, base_unit, status, expense_category_id, created_by)
        values (
          ${f.orgId},
          ${testItemCode()},
          ${name},
          ${opts.kind ?? 'raw_material'},
          ${opts.kind === 'service' ? 'pcs' : 'kg'},
          ${opts.status ?? 'active'},
          ${opts.categoryId ?? null},
          ${f.adminId}
        )
        returning id, name`;
      return row!;
    };

    const unmovedMeat = await mkItem(`NeverMovedBeef-${uid('a')}`, { categoryId: catMeat!.id });
    const countedBev = await mkItem(`CountedMilkis-${uid('b')}`, { kind: 'retail', categoryId: catBev!.id });
    const retired = await mkItem(`RetiredPork-${uid('c')}`, { status: 'inactive', categoryId: catMeat!.id });
    const service = await mkItem(`StoreRentSvc-${uid('d')}`, { kind: 'service' });

    // Record a distinctive opening count quantity — the blind sheet must NEVER show it.
    await asOrg(f.orgId, (tx) =>
      domain.recordOpeningCount(tx, f.admin, {
        storeId: f.storeA,
        locationId: f.roomA,
        itemId: countedBev.id,
        quantity: '987.654',
        unitCost: '55.0000',
        costSource: 'typed',
      } as never),
    );

    const loaded = await loadSheetItems(f.orgId);
    const names = loaded.map((i) => i.name);
    expect(names).toContain(unmovedMeat.name);
    expect(names).toContain(countedBev.name);
    expect(names).not.toContain(retired.name);
    expect(names).not.toContain(service.name);
    expect(names.indexOf(countedBev.name)).toBeLessThan(names.indexOf(unmovedMeat.name));

    h.actor = f.admin;
    const CountSheetPage = (await import('../../src/app/opening-balances/stock-count/sheet/page')).default;
    const el = await CountSheetPage({
      searchParams: Promise.resolve({ store: f.storeA, room: f.roomA }),
    });
    const html = renderToStaticMarkup(el as never);
    const text = plain(html);

    expect(text).toContain(unmovedMeat.name);
    expect(text).toContain(countedBev.name);
    expect(text).not.toContain(retired.name);
    expect(text).not.toContain(service.name);
    expect(html).not.toContain('987.654');
    expect(html).not.toContain('987.65');
    expect(text).toContain('Counted by');
    expect(text).toContain('Page 1 of');
    expect(text).toContain('Found here, not listed');
  });
});
