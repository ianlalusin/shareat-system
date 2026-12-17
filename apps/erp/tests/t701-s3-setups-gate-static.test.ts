/**
 * T-701 S3 - the Price setups tab follows the widened /prices gate (set_menu_price OR manage_price_lists):
 * a person with only manage_price_lists gets the page AND the Branch + Price setups tabs, never Menu; a person with only set_menu_price gets Menu only.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRICE_TABS, pickPriceTab, type PriceTabKey } from '../src/app/prices/tabs';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', 'src', rel), 'utf8').replace(/\r\n/g, '\n');

/** Mirrors the page's loop: an org tab asks once; a store tab asks per store. */
const tabsFor = (held: readonly string[]): PriceTabKey[] => PRICE_TABS.filter((t) => held.includes(t.capability)).map((t) => t.key);

describe('T-701 S3: the setups tab and the widened page gate', () => {
  it('the setups tab is org-wide and needs manage_price_lists', () => {
    expect(PRICE_TABS.find((t) => t.key === 'setups')).toMatchObject({ capability: 'manage_price_lists', scope: 'org' });
  });
  it('the page gate admits manage_price_lists alone', () => {
    const rc = read('lib/route-capability.ts');
    expect(rc).toContain("'/prices': ['set_menu_price', 'manage_price_lists']");
    expect(rc.replace("'manage_price_lists'", '')).not.toContain("'/prices': ['set_menu_price', 'manage_price_lists']"); // mutant
  });
  it('a manage_price_lists-only person sees Branch and Price setups, and lands on Branch, never Menu', () => {
    const tabs = tabsFor(['manage_price_lists']);
    expect(tabs).toEqual(['branch', 'setups']);
    expect(pickPriceTab('setups', tabs)).toBe('setups');
    expect(pickPriceTab('menu', tabs)).toBe('branch');
    expect(pickPriceTab(undefined, tabs)).toBe('branch');
  });
  it('a set_menu_price-only person never sees Price setups, even if they ask for it', () => {
    const tabs = tabsFor(['set_menu_price']);
    expect(tabs).toEqual(['menu']);
    expect(pickPriceTab('setups', tabs)).toBe('menu');
  });
  it('the page draws the setups tab only for an allowed pick', () => {
    const page = read('app/prices/page.tsx');
    expect(page).toContain("pickPriceTab(sp.tab, allowedTabs) === 'setups'");
    expect(page).toContain("tab === 'setups' && setups");
  });
});
