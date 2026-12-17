/**
 * T-713 (Ian, 13 Dec 2026: "where do i make invoice of wholesellers i must have a door from customer profile").
 *
 * 1. The customer profile shows "New wholesale order" (-> /trade/orders?new=1&customer=<id>) only when the viewer holds `approve_buyer`
 *    (what createTradeOrder authorizes) at the viewing store. Source scan, the pattern the t711 / t384 guards use for page controls.
 * 2. /trade/orders opens the modal on `?new=1` and hands `?customer=` to the form; the form preselects it only when it is a listed customer.
 * 3. (Ian: "always show only items available for sold to customer tag on") a SALE lists only items sold wholesale at the SELLING store;
 *    an internal transfer lists them all.
 * 4. The Order date / Reference pair is two shared Fields (label above control), not a Field beside a bare label.
 * MUTANTS: link without the gate -> 1b; preselect not validated -> 2c; sale list unfiltered -> 3a; transfer filtered -> 3b.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', 'src', 'app');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

const PORK = { id: 'item-pork', code: 'P', name: 'Pork belly', baseUnit: 'kg' };
const BENTO = { id: 'item-bento', code: 'B', name: 'Bento box', baseUnit: 'pc' };
const cust = (id: string, treatment: string) => ({ id, name: `Customer ${id}`, customerGroup: 'wholesale', treatment, counterpartyStoreId: null, priceListId: null, creditLimit: null });

async function render(over: Record<string, unknown> = {}) {
  const { NewOrderForm } = await import('../src/app/trade/orders/NewOrderForm');
  return renderToStaticMarkup(
    createElement(NewOrderForm, {
      action: () => undefined,
      stores: [{ id: 'store-1', code: 'S1', name: 'Store One' }, { id: 'store-2', code: 'S2', name: 'Store Two' }],
      storeId: 'store-1',
      customers: [cust('c1', 'external'), cust('c2', 'external')],
      items: [PORK, BENTO],
      wholesaleItemIds: { 'store-1': [PORK.id], 'store-2': [] },
      quotes: {},
      branchPrices: {},
      today: '2026-12-13',
      ...over,
    } as never),
  );
}

describe('T-713 the customer profile door', () => {
  const profile = read('customers/[customerId]/page.tsx');

  it('1a. links to a new trade order for THIS customer', () => {
    expect(profile).toContain('href={`/trade/orders?new=1&customer=${customerId}`}');
    expect(profile).toContain('New wholesale order');
  });

  it('1b. the button sits behind approve_buyer at the viewing store', () => {
    expect(profile).toMatch(/can\(tx, actor, 'approve_buyer', \{ storeId: tradeStoreId \}\)/);
    const gate = profile.indexOf('{canStartTradeOrder && (');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(profile.indexOf('New wholesale order'));
  });
});

describe('T-713 /trade/orders opens on the door', () => {
  const page = read('trade/orders/page.tsx');
  it('2a. ?new=1 opens the modal and ?customer= reaches the form', () => {
    expect(page).toContain("defaultOpen={sp.new === '1'}");
    expect(page).toContain('initialCustomerId={sp.customer}');
  });

  it('2b. the form preselects a listed customer', async () => {
    expect(await render({ initialCustomerId: 'c2' })).toMatch(/<option value="c2" selected/);
  });

  it('2c. an id that is not a listed customer is ignored (first customer stays)', async () => {
    expect(await render({ initialCustomerId: 'nope' })).toMatch(/<option value="c1" selected/);
  });
});

describe('T-713 only wholesale items on a sale', () => {
  it('3a. a sale lists the wholesale item and not the other', async () => {
    const html = await render();
    expect(html).toContain('Pork belly');
    expect(html).not.toContain('Bento box');
  });

  it('3b. an internal transfer lists every item', async () => {
    const html = await render({ customers: [cust('c1', 'internal')] });
    expect(html).toContain('Pork belly');
    expect(html).toContain('Bento box');
  });

  it('3c. the list follows the selling store, and an empty one says so', async () => {
    const html = (await render({ storeId: 'store-2' })).replace(/<!-- -->/g, '');
    expect(html).not.toContain('Pork belly (kg)</option>');
    expect(html).toContain('No item is sold wholesale at Store Two yet.');
  });
});

describe('T-713 Order date and Reference are one aligned pair', () => {
  it('4a. Reference is a shared Field, so its label wears the same style as Order date', async () => {
    const html = await render();
    const label = (name: string) => html.match(new RegExp(`<span class="erp-field-label[^"]*">${name}`));
    expect(label('Order date')).not.toBeNull();
    expect(label('Reference \\(optional\\)')).not.toBeNull();
  });
});

describe('T-713 the customer profile says which price list prices the customer', () => {
  const profile = read('customers/[customerId]/page.tsx');
  it('5a. own list, else "Default list: <name>", else the typed-on-each-order sentence; each name links to the list', () => {
    expect(profile).toContain('href={`/prices?tab=setups&setup=${ownList.id}`}');
    expect(profile).toContain('Default list:');
    expect(profile).toContain('No price list &mdash; rates are typed on each order');
    expect(profile).toContain('href={`/prices?tab=setups&setup=${defaultList.id}`}');
  });

  it('5b. ONE Edit (EditableRecord) with a blank "Use the default list" choice, shown only with manage_chart_of_accounts', () => {
    expect(profile.match(/<EditableRecord action=\{setCustomerPriceListAction\}/g)).toHaveLength(1);
    expect(profile).toContain('<option value="">Use the default list');
    expect(profile).toContain("can(tx, actor, 'manage_chart_of_accounts', {})");
    expect(profile).toContain('{canEditPriceList && (');
  });
});
