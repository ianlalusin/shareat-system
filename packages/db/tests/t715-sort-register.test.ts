import { describe, expect, it } from 'vitest';
import { sortRegister, type CustomerSort } from '../src/repo/customers';

/**
 * T-715 - the five orders of the customer register. Pure: no database.
 * MUTANTS: owed sorted ascending -> `owed` test; no-order customers not put last -> `last_order` test; tie not broken by name -> `orders` test.
 */
const row = (name: string, balance: string, orderCount: number, lastOrderDate: string | null, added: string) => ({
  name,
  balance,
  orderCount,
  lastOrderDate,
  createdAt: new Date(added),
});
const ROWS = [
  row('Bravo', '1500.00', 2, '2026-12-01', '2026-01-03'),
  row('alpha', '0.00', 9, null, '2026-03-01'),
  row('Charlie', '20000.50', 2, '2026-12-10', '2026-02-01'),
  row('Delta', '-50.00', 0, '2025-06-30', '2026-04-01'),
];
const order = (s: CustomerSort) => sortRegister(ROWS, s).map((r) => r.name);

describe('sortRegister', () => {
  it('name: A to Z, ignoring case', () => expect(order('name')).toEqual(['alpha', 'Bravo', 'Charlie', 'Delta']));
  it('owed: highest first (a credit balance last)', () => expect(order('owed')).toEqual(['Charlie', 'Bravo', 'alpha', 'Delta']));
  it('orders: most first, a tie falls back to the name', () => expect(order('orders')).toEqual(['alpha', 'Bravo', 'Charlie', 'Delta']));
  it('last_order: most recent first, a customer with no order last', () => expect(order('last_order')).toEqual(['Charlie', 'Bravo', 'Delta', 'alpha']));
  it('newest: most recently added first', () => expect(order('newest')).toEqual(['Delta', 'alpha', 'Charlie', 'Bravo']));
  it('does not change the list it is given', () => {
    const before = ROWS.map((r) => r.name);
    sortRegister(ROWS, 'owed');
    expect(ROWS.map((r) => r.name)).toEqual(before);
  });
});
