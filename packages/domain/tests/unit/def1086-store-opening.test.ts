import { describe, expect, it } from 'vitest';
import { STORE_OPENING_TYPED_ACCOUNTS, checkStoreOpeningAccount } from '../../src/cutover/store-opening';

describe('DEF-1086 per-store opening account allow-list (unit)', () => {
  it('allows only store-scoped money, prepaids, assets, and AP/AR/loan/inter-store accounts', () => {
    for (const code of ['1110', '1120', '1130', '1140', '1210', '1230', '1250', '1400', '1510', '2110', '2150', '2400']) {
      expect(STORE_OPENING_TYPED_ACCOUNTS.has(code)).toBe(true);
      expect(checkStoreOpeningAccount(code)).toBeNull();
    }
  });

  it('refuses inventory codes (valued from count), 3900, 1590, 2120, 1340', () => {
    expect(checkStoreOpeningAccount('1310')).toMatch(/count/i);
    expect(checkStoreOpeningAccount('1320')).toMatch(/count/i);
    expect(checkStoreOpeningAccount('1330')).toMatch(/count/i);
    expect(checkStoreOpeningAccount('3900')).toMatch(/3900/);
    expect(checkStoreOpeningAccount('1590')).toMatch(/1590|net book value/i);
    expect(checkStoreOpeningAccount('2120')).toMatch(/2120/);
    expect(checkStoreOpeningAccount('1340')).toMatch(/1340/);
  });

  it('refuses company-wide equity, tax, revenue, and expense accounts', () => {
    for (const code of ['3100', '3200', '3300', '2210', '2310', '4100', '4500', '5100', '6100', '7350']) {
      expect(STORE_OPENING_TYPED_ACCOUNTS.has(code)).toBe(false);
      expect(checkStoreOpeningAccount(code)).toMatch(/store's own/i);
    }
  });
});
