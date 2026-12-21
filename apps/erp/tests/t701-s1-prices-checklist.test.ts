/**
 * T-701 S1 - nothing on the old /menu/prices screen may be lost in the move to /prices (Menu tab). A checklist: every control of the old screen,
 * named, and proven present in the new page source / actions. Same-function mutants: remove one control from the source and the check must turn false.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickPriceTab, PRICE_TABS } from '../src/app/prices/tabs';
import { marginOf } from '../src/app/prices/margin';

const APP = resolve(__dirname, '..', 'src', 'app');
const read = (rel: string) => readFileSync(resolve(APP, rel), 'utf8').replace(/\r\n/g, '\n');
const page = read('prices/page.tsx');
const actions = read('prices/actions.ts');
const bundled = `${page}\n${actions}`;

const CHECKLIST: { control: string; terms: string[] }[] = [
  { control: 'set a price (store and online channels)', terms: ['setPriceAction', "['store', 'online']"] },
  { control: 'future-dated price (effectiveFrom, Manila time)', terms: ["'effectiveFrom'", 'manilaInstant'] },
  { control: 'cancel a scheduled price', terms: ['cancelScheduledPriceAction', 'cancelScheduledOffer'] },
  { control: 'withdraw a channel', terms: ['withdrawPriceAction', 'withdrawMenuOffer'] },
  { control: 'Sell online switch', terms: ['Sell online', 'SwitchTrack'] },
  { control: '+/- percent over the store price', terms: ['percent_markup', 'over the store price'] },
  { control: '+/- pesos over the store price', terms: ['fixed_markup', 'fixedMarkupAmount'] },
  { control: 'bundles (guests and extra head)', terms: ['bundleHeads', 'extraHeadAmount'] },
  { control: 'daypart pairing (When)', terms: ['daypartId', 'pair_menu_dayparts'] },
  { control: 'copy prices from another store', terms: ['<CopyFromStoreDialog key={store.id} kind="prices"'] },
  { control: 'option prices (set, withdraw, cancel scheduled)', terms: ['setOptionPriceAction', 'cancelScheduledOptionPriceAction'] },
  { control: 'search box', terms: ['<SearchBox'] },
  { control: 'link to what the store sells, and the menu hours', terms: ['/menu/stores/', 'tab=hours'] },
];
const present = (s: string, terms: string[]): boolean => terms.every((t) => s.includes(t));

describe('T-701 S1: every control of the old /menu/prices is on /prices', () => {
  for (const c of CHECKLIST) {
    it(`has: ${c.control}`, () => {
      expect(present(bundled, c.terms)).toBe(true);
    });
    it(`mutant: with "${c.terms[0]}" removed, "${c.control}" is reported missing`, () => {
      expect(present(bundled.split(c.terms[0] ?? '').join('REMOVED'), c.terms)).toBe(false);
    });
  }
  it('every action the old screen exported is still exported', () => {
    for (const a of ['setPriceAction', 'withdrawPriceAction', 'cancelScheduledPriceAction', 'setOptionPriceAction', 'cancelScheduledOptionPriceAction']) {
      expect(actions).toContain("export async function " + a + "(");
    }
  });
  it('the old route only redirects, keeping the query string', () => {
    const old = read('menu/prices/page.tsx');
    expect(old).toContain("redirectWithFlash('/prices'");
    expect(old).toContain("tab: 'menu'");
    expect(old).not.toContain('setPriceAction');
  });
  it('the page shows Cost and Margin columns', () => {
    expect(page).toContain('Cost');
    expect(page).toContain('Margin');
    expect(page).toContain('No cost yet');
  });
});

describe('T-701 S1: tabs and margin', () => {
  it('the Menu tab needs set_menu_price (R8)', () => {
    expect(PRICE_TABS.find((t) => t.key === 'menu')?.capability).toBe('set_menu_price');
  });
  it('an asked-for tab the person may not use falls back; none allowed gives none', () => {
    expect(pickPriceTab('menu', ['menu'])).toBe('menu');
    expect(pickPriceTab('branch', ['menu'])).toBe('menu');
    expect(pickPriceTab(undefined, [])).toBeUndefined();
  });
  it('margin is price minus cost, percent of the price; missing figure gives null', () => {
    expect(marginOf('100.00', '40.00')).toEqual({ amount: '60.00', percent: '60.0', negative: false });
    expect(marginOf('30.00', '40.00')).toEqual({ amount: '-10.00', percent: '-33.3', negative: true });
    expect(marginOf('100.00', null)).toBeNull();
    expect(marginOf(null, '40.00')).toBeNull();
    expect(marginOf('0', '5')).toBeNull();
  });
});
