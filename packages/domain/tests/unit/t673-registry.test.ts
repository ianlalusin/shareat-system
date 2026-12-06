import { describe, expect, it } from 'vitest';
// db-free leaf, like the T-512 / T-575 / T-576 registry tests.
import { RULE_REGISTRY, isBusinessRuleKey } from '../../src/business-rules/registry';

/**
 * T-673 S1 - the registry entry `stock.lower_at_each_sale` (Ian, 3 Dec 2026, "Count each sale live"): org-wide, unit `flag`, default OFF.
 * It takes effect only at a store whose new POS is live (T-685: the menu rules are the only usage source); the help says so.
 */
const KEY = 'stock.lower_at_each_sale';
const entry = () => (RULE_REGISTRY as Record<string, Record<string, unknown>>)[KEY];

describe('T-673 registry - stock.lower_at_each_sale', () => {
  it('is a registry key', () => {
    expect(isBusinessRuleKey(KEY)).toBe(true);
  });

  it('is a flag, default 0 (OFF), min 0, max 1, the one rules capability, the stock namespace [kills: a default of On (every store would start counting each sale on deploy)]', () => {
    expect(entry()).toMatchObject({ unit: 'flag', default: '0', min: '0', max: '1', capability: 'manage_business_rules', namespace: 'stock' });
  });

  it('the words say where it applies and that a sale is never refused for stock, and show no key name [kills: a screen that hides the scope]', () => {
    const { label, help } = entry() as { label: string; help: string };
    expect(`${label} ${help}`).not.toMatch(/stock\.|lower_at|org_id/i);
    expect(help).toMatch(/menu rules/);
    expect(help).toMatch(/new POS/);
    expect(help).toMatch(/never refused/);
  });
});
