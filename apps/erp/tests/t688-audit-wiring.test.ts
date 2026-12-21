import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-688 audit M2 - the WIRING of the store into the places that hide a tab or close a page (source guard: the behaviour itself is proved in the integration tests
 * t688-audit-pos / t688-audit-reads). Kills: the /pos layout asking `heldCapabilities` with no store; the Orders redirect and `storeRefused` forgetting the store.
 */
const read = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

describe('M2 - the store reaches the block checks', () => {
  it('the /pos layout reads the pairing first and asks heldCapabilities at the paired store', () => {
    const layout = read('src/app/pos/layout.tsx');
    expect(layout).toMatch(/heldCapabilities\(tx, actor, atStoreId\)/);
    expect(layout.indexOf('resolvePosTablet(tx, tabletToken)')).toBeLessThan(layout.indexOf('heldCapabilities(tx, actor, atStoreId)'));
  });
  it('the Orders landing and the other-tab picker pass the requested store', () => {
    expect(read('src/app/pos/page.tsx')).toMatch(/firstOtherPosTab\(actor, storeId\)/);
    expect(read('src/app/pos/lib.ts')).toMatch(/heldCapabilities\(tx, actor, atStoreId\)/);
  });
  it('storeRefused refuses a store where the person is blocked, and the three read helpers consult blockedAtStore', () => {
    expect(read('src/app/pos/lib.ts')).toMatch(/isBlockedFor\(tx, actor\.orgId, actor\.personId, capability, storeId\)/);
    expect(read('src/lib/can-read-at-store.ts')).toMatch(/return !\(await blockedAtStore\(tx, actor, storeId, capabilities\)\)/);
    expect(read('src/lib/held-stores.ts')).toMatch(/blockedAtStore/);
    expect(read('src/lib/store-scope.tsx')).toMatch(/heldStoresIncludingClosed\(/);
    expect(read('src/lib/held-stores.ts')).toMatch(/export async function heldStoresIncludingClosed(?:(?!\nexport )[\s\S])*?blockedAtStore\(/);
  });
});
