/**
 * T-777 S0 - the Money accounts screen's Copy from v1: the button, the table it opens and the Save, over a real database with a fake v1 reader.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string }, v1StoreId: '' }));

vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ actions, children }: { actions?: unknown; children: unknown }) => [actions, children] }));
vi.mock('@shareat/domain', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  liveV1ErpDocLister: () => ({
    list: async (path: string) =>
      path === `stores/${h.v1StoreId}/paymentAccounts`
        ? [{ path: `${path}/w1`, data: { accountName: 'Juan', providerName: 'Maya', accountNumber: '09170001234', owner: 'office', accountCategory: 'e_wallet' } }]
        : [],
  }),
}));

import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
import { actor, captureRedirect, closeAfterAll, outcomeOf, person, resetJar, sql, uid } from './t389-s3-common';

closeAfterAll();

async function setup() {
  const code = uid('t777web');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('S')}, 'Lipa') returning id`;
  const storeId = store!.id;
  const adminId = await person(orgId, 'Admin', 'admin', [storeId]);
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  h.v1StoreId = uid('V1');
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
    values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${h.v1StoreId}, ${adminId})`;
  h.actor = actor(orgId, adminId);
  resetJar();
  return { orgId, storeId };
}

async function render(params: Record<string, string>) {
  const { default: Page } = await import('../../src/app/money-accounts/page');
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve(params) })) as never);
}

describe('T-777 S0 Copy from v1 on Money accounts', () => {
  it('offers the button for a linked store, shows the table without the full number, and Save writes the links', async () => {
    const { orgId, storeId } = await setup();
    expect(await render({ store: storeId })).toContain('Copy v1');
    expect(await render({ store: 'all' })).not.toContain('Copy v1');

    const table = await render({ store: storeId, copy: 'v1' });
    expect(table).toContain('name="take:online__w1"');
    expect(table).toContain('…1234');
    expect(table).not.toContain('09170001234');

    const fd = new FormData();
    fd.set('storeId', storeId);
    for (const key of ['cash__office', 'online__w1']) fd.append('key', key);
    const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and name = 'Office cash'`;
    fd.set('take:online__w1', 'on');
    fd.set('to:online__w1', 'new');
    fd.set('to:cash__office', safe!.id);
    const { copyV1AccountsAction } = await import('../../src/app/money-accounts/actions');
    const out = outcomeOf(await captureRedirect(() => copyV1AccountsAction(fd)));
    expect(out.flash.error).toBeUndefined();
    const links = await sql<{ v1_id: string }[]>`select v1_id from v1_master_links where org_id = ${orgId} and entity = 'money_account' order by v1_id`;
    expect(links.map((l) => l.v1_id)).toEqual(['online__w1', 'w1']);
  });
});
