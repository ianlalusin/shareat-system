/**
 * T-719 (Ian, 13 Dec 2026: "dont show on any order screen dropdown the items that dont have price yet, add a link on dropdown item missing").
 *
 * 1. A SALE lists only items that are sold wholesale at the selling store AND have a price on the customer's list; the list follows the customer.
 * 2. An internal transfer is priced by the branch price, not a list, so it is not filtered.
 * 3. The footer: "Item missing? Set up its price here" goes to the applied list's page (else /customers/price-lists) with manage_chart_of_accounts;
 *    without it the sentence says to ask a manager. Empty state names the list.
 * 4. The page passes the lists and the gate; the form data resolves the list the same way the order does (own, else default).
 * MUTANTS: no price filter -> 1a; filter ignores the customer -> 1b; footer shown ungated -> 3c; wrong link target -> 3a/3b.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', 'src', 'app');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

const PORK = { id: 'item-pork', code: 'P', name: 'Pork belly', baseUnit: 'kg' };
const RICE = { id: 'item-rice', code: 'R', name: 'Rice', baseUnit: 'kg' };
const cust = (id: string, treatment: string) => ({ id, name: `Customer ${id}`, customerGroup: 'wholesale', treatment, counterpartyStoreId: null, priceListId: null, creditLimit: null });

async function render(over: Record<string, unknown> = {}) {
  const { NewOrderForm } = await import('../src/app/trade/orders/NewOrderForm');
  return renderToStaticMarkup(
    createElement(NewOrderForm, {
      action: () => undefined,
      stores: [{ id: 'store-1', code: 'S1', name: 'Store One' }],
      storeId: 'store-1',
      customers: [cust('c1', 'external'), cust('c2', 'external')],
      items: [PORK, RICE],
      wholesaleItemIds: { 'store-1': [PORK.id, RICE.id] },
      quotes: { c1: { [PORK.id]: '300.00' }, c2: { [RICE.id]: '60.00' } },
      appliedLists: { c1: { id: 'list-a', name: 'Wholesale A' }, c2: null },
      canEditPriceList: true,
      branchPrices: {},
      today: '2026-12-13',
      ...over,
    } as never),
  ).replace(/<!-- -->/g, '');
}

describe('T-719 a sale lists only priced items', () => {
  it('1a. the item with no price on the customer’s list is not offered', async () => {
    const html = await render();
    expect(html).toContain('Pork belly (kg)</option>');
    expect(html).not.toContain('Rice (kg)</option>');
  });

  it('1b. the list follows the customer', async () => {
    const html = await render({ initialCustomerId: 'c2' });
    expect(html).toContain('Rice (kg)</option>');
    expect(html).not.toContain('Pork belly (kg)</option>');
  });

  it('1c. still needs the wholesale flag at the selling store', async () => {
    const html = await render({ wholesaleItemIds: { 'store-1': [RICE.id] } });
    expect(html).not.toContain('Pork belly (kg)</option>');
  });

  it('1d. no appliedLists prop = no price filtering (older callers)', async () => {
    const html = await render({ appliedLists: undefined });
    expect(html).toContain('Pork belly (kg)</option>');
    expect(html).toContain('Rice (kg)</option>');
  });

  it('2. an internal transfer is not filtered by price list', async () => {
    const html = await render({ customers: [cust('c1', 'internal')], quotes: {} });
    expect(html).toContain('Pork belly (kg)</option>');
    expect(html).toContain('Rice (kg)</option>');
    expect(html).not.toContain('Item missing?');
  });
});

describe('T-719 the "item missing" door', () => {
  it('3a. an editor is sent to the applied list’s page', async () => {
    const html = await render();
    expect(html).toMatch(/Item missing\?.*<a [^>]*href="\/prices\?tab=setups&amp;setup=list-a"[^>]*>Set up its price here<\/a>/);
  });

  it('3b. with no list applying, to the price-lists index; the empty state says why', async () => {
    const html = await render({ initialCustomerId: 'c2', quotes: {} });
    expect(html).toContain('href="/prices?tab=setups"');
    expect(html).toContain('No price list applies to Customer c2 yet, so no item has a price.');
  });

  it('3c. without manage_chart_of_accounts there is no link, only the ask-a-manager sentence', async () => {
    const html = await render({ canEditPriceList: false });
    expect(html).toContain('Item missing? Ask a manager to set its price.');
    expect(html).not.toContain('Set up its price here');
    expect(html).not.toContain('href="/prices?tab=setups');
  });

  it('3d. when nothing on the list is priced the empty state names the list, and the door stays', async () => {
    const html = await render({ quotes: { c1: {} } });
    expect(html).toContain('No item has a price on Wholesale A yet.');
    expect(html).toContain('Set up its price here');
  });

  it('3e. the link is a 44px nav link with no arrow', () => {
    const form = read('trade/orders/NewOrderForm.tsx');
    expect(form).toContain('className={NAV_LINK}');
    expect(form).not.toMatch(/Set up its price here\s*(→|&rarr;|›)/);
  });
});

describe('T-719 wiring', () => {
  it('4a. the page passes the applied lists and the capability gate', () => {
    const page = read('trade/orders/page.tsx');
    expect(page).toContain('appliedLists={form.appliedLists}');
    expect(page).toContain('canEditPriceList={canEditPriceList}');
    expect(page).toContain("can(tx, actor, 'manage_chart_of_accounts', {})");
  });

  it('4b. the form data applies the customer’s own list, else the default; internal customers get none', () => {
    const lib = read('trade/orders/lib.ts');
    expect(lib).toContain("c.treatment === 'internal' ? null : (c.priceListId ?? defaultList?.id ?? null)");
    expect(lib).toContain('appliedLists[c.id] = listId ?');
  });

  it('4c. the server already refuses a line no list quotes (a blank rate), so the picker and the server agree', () => {
    const trade = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'domain', 'src', 'trade', 'index.ts'), 'utf8');
    expect(trade).toContain('noQuoteSentence(why.reason'); // T-701 S3: the resolver's own words ("has no price on <List>. Add it to the list or set the list's default rule.")
  });
});
