/**
 * T-778 WO-6a: `/prices` offers an online price only on an a la carte item and on the choices one uses. An old online price on a package is not shown.
 * MUTANT: the channels not narrowed by item type, or the choice column not narrowed by the items that use it.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { cast, ensureRoute, rawItem, rawOption, rawRule,render, sql, type Cast } from './t401-s4-common';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', async () => (await import('./t401-s4-common')).sessionMock());
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

const PAGE = () => import('../../src/app/prices/page');

async function offered(c: Cast, type: 'a_la_carte' | 'package', name: string) {
  const it = await rawItem(c, type, name);
  await rawRule(c, it.variantId);
  await ensureRoute(c, c.storeA, it.itemId);
  for (const channel of ['store', 'online']) {
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, withdrawn, created_by)
              values (${c.orgId}, ${c.storeA}, ${it.variantId}, ${channel}, ${channel === 'store' ? '100.00' : '117.00'}, false, ${c.admin.personId})`;
  }
  return it;
}

describe('/prices online prices', () => {
  it('a package alone in its category has no Online column, switch or old online figure', async () => {
    const c = await cast('t778-pk');
    await offered(c, 'package', 'Unli Feast');
    const html = await render(PAGE, c.admin, { search: { tab: 'menu', store: c.storeA } });
    expect(html).toContain('Unli Feast');
    expect(html).not.toContain('Sell online');
    expect(html).not.toContain('117.00');
  });

  it('an a la carte item keeps its online column and figure (on/off switch moved to /menu)', async () => {
    const c = await cast('t778-al');
    await offered(c, 'a_la_carte', 'Iced Tea');
    const html = await render(PAGE, c.admin, { search: { tab: 'menu', store: c.storeA } });
    expect(html).not.toContain('Sell online');
    expect(html).toContain('117.00');
  });

  it("an a la carte item's choice has an online price; a flavour used only by a package has none [kills: the choice column not narrowed by the items that use it]", async () => {
    const c = await cast('t778-ch');
    const dish = await offered(c, 'a_la_carte', 'Iced Tea');
    const feast = await offered(c, 'package', 'Unli Feast');
    const choice = await rawOption(c);
    const flavour = await rawOption(c);
    for (const [option, item, delta] of [[choice, dish, '13.00'], [flavour, feast, '19.00']] as const) {
      await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, created_by) values (${c.orgId}, ${option.groupId}, ${item.itemId}, ${c.admin.personId})`;
      await sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, price_delta, withdrawn, created_by)
                values (${c.orgId}, ${c.storeA}, ${option.valueId}, 'online', ${delta}, false, ${c.admin.personId})`;
    }
    const html = await render(PAGE, c.admin, { search: { tab: 'menu', store: c.storeA } });
    expect(html).toContain('13.00');
    expect(html).not.toContain('19.00');
  });
});
