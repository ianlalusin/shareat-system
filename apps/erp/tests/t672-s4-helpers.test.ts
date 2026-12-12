/**
 * T-672 S4 - the pure rules of the Flavours and À la carte & add-ons tabs. Each case says [kills: ...] the mutant it goes red on.
 */
import { describe, expect, it } from 'vitest';
import { describeOnlineRule, previewOnlinePrice, resolveOnlineAmount, type OnlineRowLike } from '../../../packages/domain/src/menu/online-price-rule';
import { batchPreview, deltaWords, flavourSetupWords, flavourUsedWords, itemMatchesShow, listScope, ruleFromFields, stockWords } from '../src/app/menu/items-helpers';
import { onlineViewOf, type OfferRow } from '../src/app/menu/online-data';
import { needsSetup, needsSetupCount, noMenuRowProblems, rowStatus, type SetupRow } from '../src/app/menu/setup-helpers';

const row = (o: Partial<OnlineRowLike>): OnlineRowLike => ({ withdrawn: false, pricingMode: 'fixed_markup', amount: null, markupPercent: null, fixedMarkupAmount: null, ...o });

describe('S4 - the online price in words', () => {
  it('names every rule: Store + ₱50, Store − 1%, Same as store, own price, Not online [kills: a wrong sign, a missing zero check, "own price" shown as a rule]', () => {
    expect(describeOnlineRule(row({ fixedMarkupAmount: '50.00' }))).toBe('Store + ₱50');
    expect(describeOnlineRule(row({ fixedMarkupAmount: '12.50' }))).toBe('Store + ₱12.5');
    expect(describeOnlineRule(row({ fixedMarkupAmount: '-5.00' }))).toBe('Store − ₱5');
    expect(describeOnlineRule(row({ pricingMode: 'percent_markup', markupPercent: '-1.0000' }))).toBe('Store − 1%');
    expect(describeOnlineRule(row({ pricingMode: 'percent_markup', markupPercent: '7.5000' }))).toBe('Store + 7.5%');
    expect(describeOnlineRule(row({ fixedMarkupAmount: '0.00' }))).toBe('Same as store');
    expect(describeOnlineRule(row({ pricingMode: 'percent_markup', markupPercent: '0.0000' }))).toBe('Same as store');
    expect(describeOnlineRule(row({ pricingMode: 'fixed', amount: '160.00' }))).toBe('₱160 (its own price)');
    expect(describeOnlineRule(row({ withdrawn: true }))).toBe('Not online');
    expect(describeOnlineRule(null)).toBe('Not online');
  });

  it('the peso figure is the domain resolver\'s: ₱150 + 5 = 155, 100 − 1% = 99, 10.10 + 5% rounds half-up, below zero is none [kills: float arithmetic / clamping to 0 / the sign of a percent]', () => {
    expect(previewOnlinePrice('150.00', { kind: 'pesos', amount: '5' })).toBe('155.00');
    expect(previewOnlinePrice('100.00', { kind: 'percent', percent: '-1' })).toBe('99.00');
    expect(previewOnlinePrice('10.10', { kind: 'percent', percent: '5' })).toBe('10.61');
    expect(previewOnlinePrice('3.00', { kind: 'pesos', amount: '-5' })).toBeNull();
    expect(previewOnlinePrice('60.00', { kind: 'same' })).toBe('60.00');
    expect(previewOnlinePrice('60.00', { kind: 'not_online' })).toBeNull();
    expect(resolveOnlineAmount(row({ pricingMode: 'fixed', amount: '160.00' }), '150.00')).toBe('160.00');
    expect(resolveOnlineAmount(row({ fixedMarkupAmount: '5.00' }), null)).toBeNull();
  });
});

describe('S4 - the online view of a row (what the cell draws)', () => {
  const V = 'v1';
  const offer = (o: Partial<OfferRow> & { channel: 'store' | 'online' }): OfferRow =>
    ({ id: 'o', variantId: V, daypartId: null, effectiveFrom: new Date(), withdrawn: false, pricingMode: 'fixed', amount: null, bundleHeads: null, extraHeadAmount: null, markupPercent: null, fixedMarkupAmount: null, basis: null, ...o }) as OfferRow;
  const basis = { withdrawn: false, pricingMode: 'fixed', amount: '150.00', bundleHeads: null, extraHeadAmount: null, markupPercent: null, fixedMarkupAmount: null } as const;
  it('a peso rule shows its words, its amount and the signed figure the window starts from [kills: figure dropped / amount taken from the wrong basis]', () => {
    const v = onlineViewOf([offer({ channel: 'online', pricingMode: 'fixed_markup', fixedMarkupAmount: '5.00', basis })], V, [{ daypartId: null, amount: '150.00' }]);
    expect(v).toEqual({ text: 'Store + ₱5', amount: '155.00', kind: 'pesos', figure: '5' });
  });
  it('a variant with no online row is "Not online" with no amount; another variant\'s row is ignored [kills: matching any variant]', () => {
    expect(onlineViewOf([offer({ channel: 'online', variantId: 'other', pricingMode: 'fixed_markup', fixedMarkupAmount: '5.00', basis })], V, [{ daypartId: null, amount: '150.00' }])).toMatchObject({ text: 'Not online', amount: null, kind: 'none' });
  });
  it('the row shown is the one for the first menu hour [kills: always the first online row]', () => {
    const d1 = 'dp1';
    const d2 = 'dp2';
    const v = onlineViewOf(
      [offer({ channel: 'online', daypartId: d2, pricingMode: 'fixed_markup', fixedMarkupAmount: '9.00', basis }), offer({ channel: 'online', daypartId: d1, pricingMode: 'percent_markup', markupPercent: '-1.0000', basis })],
      V,
      [{ daypartId: d1, amount: '150.00' }, { daypartId: d2, amount: '150.00' }],
    );
    expect(v.text).toBe('Store − 1%');
    expect(v.figure).toBe('-1');
  });
});

describe('S4 - the list\'s scope: wholesale never clutters it', () => {
  it('direct rule: retail stock is listed; wholesale-ONLY is never listed [kills: listing wholesale / dropping the wholesale-only test]', () => {
    expect(listScope({ mode: 'direct', stock: { sellableRetail: true, sellableWholesale: false } })).toEqual({ listed: true, notSoldHere: false });
    expect(listScope({ mode: 'direct', stock: { sellableRetail: true, sellableWholesale: true } })).toEqual({ listed: true, notSoldHere: false });
    expect(listScope({ mode: 'direct', stock: { sellableRetail: false, sellableWholesale: true } })).toEqual({ listed: false, why: 'wholesale_only' });
  });
  it('direct rule, stock sold neither way: ALWAYS listed (T-696 R5: an unticked row is switched off and must stay reachable), flagged not-sold-here [kills: dropping an off unticked row so the "Not sold here" chip is empty / flagging a fine one]', () => {
    expect(listScope({ mode: 'direct', stock: { sellableRetail: false, sellableWholesale: false } })).toEqual({ listed: true, notSoldHere: true });
    expect(listScope({ mode: 'direct', stock: { sellableRetail: true, sellableWholesale: false } }).listed).toBe(true);
  });
  it('a recipe dish is listed; no rule yet is listed (and flagged elsewhere); no_stock is not [kills: dropping recipe dishes]', () => {
    expect(listScope({ mode: 'recipe' })).toEqual({ listed: true, notSoldHere: false });
    expect(listScope(null)).toEqual({ listed: true, notSoldHere: false });
    expect(listScope({ mode: 'no_stock' })).toEqual({ listed: false, why: 'no_stock' });
  });
  it('not_sold_here is a needs-setup line that points at the STOCK item [kills: the code missing / the fix link on the menu item]', () => {
    const base: SetupRow = { itemId: 'm1', itemType: 'a_la_carte', on: true, onStoreChannel: true, hasStation: true, missingRule: false, categoryRetired: false, refillItemIds: [], flavoursTicked: 0, hoursWithoutPrice: [], notSoldHere: { stockItemId: 'stock9' } };
    const p = needsSetup(base, { storeId: 'S1', storeName: 'Lipa', refills: new Map() });
    expect(p.map((x) => x.code)).toEqual(['not_sold_here']);
    expect(p[0]!.words).toBe('Not marked Sold à la carte at Lipa. Fix it on the stock item.');
    expect(p[0]!.fixHref).toBe('/items/stock9');
    expect(needsSetup({ ...base, notSoldHere: null }, { storeId: 'S1', storeName: 'Lipa', refills: new Map() })).toEqual([]);
  });
});

describe('S4 - Fix links never point at the page you are on', () => {
  const ctx = { storeId: 'S1', storeName: 'Lipa', refills: new Map() };
  const ALC: SetupRow = { itemId: 'm1', itemType: 'a_la_carte', on: true, onStoreChannel: true, hasStation: true, missingRule: false, categoryRetired: false, refillItemIds: [], flavoursTicked: 0, hoursWithoutPrice: [] };
  it('an a-la-carte item without a station, a store price or an hour price is fixed on its own item page [kills: the link back to the items tab]', () => {
    expect(needsSetup({ ...ALC, hasStation: false }, ctx)[0]!.fixHref).toBe('/menu/items/m1');
    expect(needsSetup({ ...ALC, onStoreChannel: false }, ctx)[0]!.fixHref).toBe('/menu/items/m1');
    expect(needsSetup({ ...ALC, hoursWithoutPrice: ['Dinner'] }, ctx)[0]!.fixHref).toBe('/menu/items/m1');
  });
});

describe('S4 - chips', () => {
  const r = { on: true, isAddon: false, soldOut: false, status: 'ready' as const, notSoldHere: false, virtual: null as object | null };
  it('each chip keeps exactly its rows [kills: a chip that shows everything / the wrong field]', () => {
    expect(itemMatchesShow({ ...r, isAddon: true }, 'addons')).toBe(true);
    expect(itemMatchesShow(r, 'addons')).toBe(false);
    expect(itemMatchesShow({ ...r, status: 'needs_setup' }, 'needs')).toBe(true);
    expect(itemMatchesShow(r, 'needs')).toBe(false);
    expect(itemMatchesShow({ ...r, soldOut: true }, 'soldout')).toBe(true);
    expect(itemMatchesShow(r, 'soldout')).toBe(false);
    expect(itemMatchesShow({ ...r, on: false }, 'off')).toBe(true);
    expect(itemMatchesShow(r, 'off')).toBe(false);
    expect(itemMatchesShow({ ...r, on: false, soldOut: true }, 'all')).toBe(true);
  });
  it('T-696 R5: a row whose stock item is not sold here is OUT of the default list and every chip but Needs setup / Off, and IN the "Not sold here" chip [kills: the default list showing unticked rows / the chip showing sold rows]', () => {
    const unticked = { ...r, on: false, status: 'off' as const, notSoldHere: true };
    expect(itemMatchesShow(unticked, 'all')).toBe(false);
    expect(itemMatchesShow(unticked, 'addons')).toBe(false);
    expect(itemMatchesShow({ ...unticked, soldOut: true }, 'soldout')).toBe(false);
    expect(itemMatchesShow(unticked, 'notsold')).toBe(true);
    expect(itemMatchesShow(unticked, 'off')).toBe(true);
    expect(itemMatchesShow({ ...unticked, on: true, status: 'needs_setup' }, 'needs')).toBe(true);
    expect(itemMatchesShow(r, 'notsold')).toBe(false);
  });
  it('T-696 R4: a "Not on the menu yet" row shows in All and Needs setup, never under Off or Not sold here [kills: the Off chip including virtual rows]', () => {
    const v = { ...r, on: false, status: 'needs_setup' as const, virtual: { stockItemId: 's1' } };
    expect(itemMatchesShow(v, 'all')).toBe(true);
    expect(itemMatchesShow(v, 'needs')).toBe(true);
    expect(itemMatchesShow(v, 'off')).toBe(false);
    expect(itemMatchesShow(v, 'notsold')).toBe(false);
    expect(itemMatchesShow({ ...v, notSoldHere: true }, 'notsold')).toBe(false);
  });
  it('T-696 R4: no_menu_row makes an OFF row "Needs setup" and is counted by the tab badge [kills: needsSetupCount ignoring virtual rows / rowStatus saying Off]', () => {
    const p = noMenuRowProblems();
    expect(p.map((x) => x.code)).toEqual(['no_menu_row']);
    expect(p[0]!.words).toContain('Not on the menu yet');
    expect(p[0]!.fixHref).toBeNull(); // the row carries its own Add button; a link to the tab you are on did nothing
    expect(rowStatus(false, p)).toBe('needs_setup');
    expect(rowStatus(false, [])).toBe('off');
    expect(needsSetupCount([{ on: false, problems: p }, { on: false, problems: [] }, { on: true, problems: [] }])).toBe(1);
  });
});

describe('S4 - the rule a person typed', () => {
  it('+ and − become the figure\'s sign; pesos and percent stay apart [kills: the sign ignored / units swapped]', () => {
    expect(ruleFromFields({ kind: 'pesos', sign: '+', value: '5' })).toEqual({ ok: true, rule: { kind: 'pesos', amount: '5' } });
    expect(ruleFromFields({ kind: 'pesos', sign: '-', value: '5' })).toEqual({ ok: true, rule: { kind: 'pesos', amount: '-5' } });
    expect(ruleFromFields({ kind: 'percent', sign: '-', value: '2.5' })).toEqual({ ok: true, rule: { kind: 'percent', percent: '-2.5' } });
    expect(ruleFromFields({ kind: 'same', sign: '+', value: '' })).toEqual({ ok: true, rule: { kind: 'same' } });
    expect(ruleFromFields({ kind: 'not_online', sign: '+', value: '' })).toEqual({ ok: true, rule: { kind: 'not_online' } });
  });
  it('a blank or non-number is a sentence, never a silent 0 [kills: blank read as 0 / "+5" or "-5" typed in the box accepted twice]', () => {
    expect(ruleFromFields({ kind: 'pesos', sign: '+', value: '' })).toEqual({ ok: false, error: 'Type how many pesos to add or take off.' });
    expect(ruleFromFields({ kind: 'percent', sign: '+', value: '  ' })).toEqual({ ok: false, error: 'Type how many percent to add or take off.' });
    const bad = ruleFromFields({ kind: 'pesos', sign: '+', value: '-5' });
    expect(bad.ok).toBe(false);
    expect(ruleFromFields({ kind: 'pesos', sign: '+', value: '1,000' })).toEqual({ ok: true, rule: { kind: 'pesos', amount: '1000' } });
  });
});

describe('S4b - the batch preview', () => {
  const rows = [
    { id: 'a', name: 'Coke', storeAmount: '150.00' },
    { id: 'b', name: 'Water', storeAmount: '40.50' },
  ];
  it('"Coke ₱150 → ₱155 online" for each ticked row [kills: the arrow line without the new price / using one price for all]', () => {
    expect(batchPreview(rows, { kind: 'pesos', amount: '5' })).toEqual([
      { id: 'a', text: 'Coke ₱150 → ₱155 online', problem: false },
      { id: 'b', text: 'Water ₱40.50 → ₱45.50 online', problem: false },
    ]);
  });
  it('a row with no store price, or one a rule would take below zero, is marked a problem [kills: letting Apply through on a refused row]', () => {
    expect(batchPreview([{ id: 'x', name: 'Tea', storeAmount: null }], { kind: 'same' })).toEqual([{ id: 'x', text: 'Tea: no store price here', problem: true }]);
    expect(batchPreview([{ id: 'c', name: 'Candy', storeAmount: '3.00' }], { kind: 'pesos', amount: '-5' })[0]).toMatchObject({ problem: true });
    expect(batchPreview([{ id: 'x', name: 'Tea', storeAmount: null }], { kind: 'not_online' })[0]).toMatchObject({ text: 'Tea → not online', problem: false });
  });
});

describe('S4b - batch preview: who needs a super admin, and the extra-guest price', () => {
  it('a row this person cannot price is a problem that says so [kills: Apply allowed on a row the domain refuses]', () => {
    expect(batchPreview([{ id: 'd', name: 'Combo', storeAmount: '200.00', needsSuperAdmin: true }], { kind: 'pesos', amount: '5' })[0]).toMatchObject({ problem: true, text: expect.stringContaining('needs a super admin') });
  });
  it('a rule that takes the EXTRA-guest price below zero is a problem even when the main price is fine [kills: the preview ignoring extraHeadAmount]', () => {
    expect(batchPreview([{ id: 'b', name: 'Bundle', storeAmount: '100.00', extraHeadAmount: '3.00' }], { kind: 'pesos', amount: '-5' })[0]).toMatchObject({ problem: true });
    expect(batchPreview([{ id: 'b', name: 'Bundle', storeAmount: '100.00', extraHeadAmount: '3.00' }], { kind: 'pesos', amount: '-2' })[0]).toMatchObject({ problem: false });
  });
});

describe('S4 - stock and flavour words', () => {
  it('stock: a dash when untracked, whole numbers plain, fractions to 2 places [kills: 0 shown for untracked]', () => {
    expect(stockWords(null)).toBe('—');
    expect(stockWords('24.000000')).toBe('24');
    expect(stockWords('2.5')).toBe('2.5');
    expect(stockWords('0')).toBe('0');
    expect(stockWords('1.23456')).toBe('1.23');
    expect(stockWords('12', 'kg')).toBe('12 kg');
    expect(stockWords('48.000000', 'pcs')).toBe('48 pcs');
    expect(stockWords('0', 'kg')).toBe('0 kg');
    expect(stockWords(null, 'kg')).toBe('—');
  });
  it('used by N refills / packages [kills: singular/plural / the empty sentence]', () => {
    expect(flavourUsedWords(0, 0)).toBe('Not used by any refill or package');
    expect(flavourUsedWords(3, 2)).toBe('Used by 3 refills · 2 packages');
    expect(flavourUsedWords(1, 0)).toBe('Used by 1 refill');
    expect(flavourUsedWords(0, 1)).toBe('Used by 1 package');
  });
  it('needs setup: ticked on a package that is on here but OFF here, naming at most three [kills: flagging a flavour that is on / flagging with no package]', () => {
    expect(flavourSetupWords('Lipa', true, ['Pork'])).toBeNull();
    expect(flavourSetupWords('Lipa', false, [])).toBeNull();
    expect(flavourSetupWords('Lipa', false, ['Pork'])).toBe('Off at Lipa, but Pork ticks it. Switch it on here, or untick it on the package.');
    expect(flavourSetupWords('Lipa', false, ['A', 'B', 'C', 'D', 'E'])).toContain('A, B, C and 2 more tick it');
  });
  it('the price change reads +₱10, −₱5, no change, or a dash when off [kills: the sign]', () => {
    expect(deltaWords('10.00')).toBe('+₱10');
    expect(deltaWords('-5.00')).toBe('−₱5');
    expect(deltaWords('0.00')).toBe('no change');
    expect(deltaWords('2.50')).toBe('+₱2.50');
    expect(deltaWords(null)).toBe('—');
  });
});
