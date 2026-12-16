import { describe, expect, it, vi } from 'vitest';

/**
 * T-731 S3/S4 - the POS Feedback tab and the report's filter, pure parts. The rules (who may list or acknowledge, the report's filters and averages) run on PostgreSQL in
 * packages/domain/tests/integration/t731-diner-feedback.test.ts.
 * MUTANT INDEX: the Feedback tab shown without manage_diner_feedback; the badge reading another count; the route not gated by the capability; the report filter trusting a store the person does not hold.
 */
vi.mock('server-only', () => ({}));
vi.mock('@/lib/held-stores', () => ({ heldStoresFor: vi.fn() }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: vi.fn() }));

import { navHrefAllowed, ROUTE_CAPABILITY } from '../src/lib/route-capability';
import { tabCount, visibleTabs } from '../src/app/pos/_shell/tabs';
import { filterOf, queryOf } from '../src/app/settings/customer-app/feedback/lib';

describe('T-731 POS Feedback tab', () => {
  it('shows only to someone who holds manage_diner_feedback [kills: tab for a cashier]', () => {
    expect(ROUTE_CAPABILITY['/pos/feedback']).toBe('manage_diner_feedback');
    const manager = visibleTabs(new Set(['record_sale', 'manage_diner_feedback'])).map((t) => t.key);
    const cashier = visibleTabs(new Set(['record_sale'])).map((t) => t.key);
    expect(manager).toContain('feedback');
    expect(cashier).not.toContain('feedback');
    expect(navHrefAllowed('/pos/feedback', new Set(['record_sale']))).toBe(false);
  });

  it('the badge is the waiting-alert count, nothing when unknown [kills: wrong badge]', () => {
    expect(tabCount('feedback', null, null, 3)).toBe(3);
    expect(tabCount('feedback', null, 5, null)).toBeNull();
    expect(tabCount('lobby', null, 5, 9)).toBe(5);
  });
});

describe('T-731 report filter', () => {
  const stores = [{ id: 'a' }, { id: 'b' }];
  it('defaults to the viewing store, a bad store falls back, all means every HELD store [kills: a store the person does not hold]', () => {
    expect(filterOf({}, stores, 'b').storeIds).toEqual(['b']);
    expect(filterOf({ store: 'zzz' }, stores, undefined).storeIds).toEqual(['a', 'b']);
    expect(filterOf({ store: 'all' }, stores, 'a').storeIds).toEqual(['a', 'b']);
    expect(filterOf({ store: 'a' }, stores, 'b').storeIds).toEqual(['a']);
  });

  it('stars are whole 1-5 only and the query string round-trips [kills: junk stars, a link that differs from the screen]', () => {
    const f = filterOf({ store: 'a', from: '2026-01-01', to: '2026-01-31', stars: ['5', '1', 'x', '9', '1'] }, stores, 'a');
    expect(f.stars).toEqual([1, 5]);
    const again = filterOf(Object.fromEntries([...new URLSearchParams(queryOf(f))].filter(([k]) => k !== 'stars')) as never, stores, 'a');
    expect(again).toMatchObject({ store: 'a', from: '2026-01-01', to: '2026-01-31' });
    expect(queryOf(f)).toBe('store=a&from=2026-01-01&to=2026-01-31&stars=1&stars=5');
  });
});
