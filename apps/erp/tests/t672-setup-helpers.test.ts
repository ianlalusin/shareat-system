/**
 * T-672 S1 - the two pure rules of the one-page menu. Every code and every ordering rule has a case, and each says [kills: ...] the mutant it goes red on.
 */
import { describe, expect, it } from 'vitest';
import { clampLimits, customersWillSee, hiddenLine, isReady, needsSetup, needsSetupCount, problemCount, rowStatus, willSeeLines, type RefillHere, type SetupRow, type WillSeeItem } from '../src/app/menu/setup-helpers';

const item = (id: string, name: string, sortOrder: number, refillIsSide = false): WillSeeItem => ({ id, name, sortOrder, refillIsSide });
const ITEMS = [item('a1', 'Pork', 30), item('z1', 'Chicken', 10), item('m1', 'Beef', 20), item('r1', 'Rice', 40, true), item('c1', 'Cheese', 5, true), item('x1', 'Seafood', 50)];

describe('customersWillSee', () => {
  it('lists only the refills the package lists, meats and sides apart [kills: listing every refill / mixing sides into meats]', () => {
    const w = customersWillSee({ refillItemIds: ['z1', 'a1', 'r1'] }, ITEMS);
    expect(w.meats).toEqual(['Chicken', 'Pork']);
    expect(w.sides).toEqual(['Rice']);
  });
  it('orders by the arranged sort order, not by id or by the list given [kills: id order / input order]', () => {
    expect(customersWillSee({ refillItemIds: ['z1', 'a1', 'm1'] }, ITEMS).meats).toEqual(['Chicken', 'Beef', 'Pork']);
    expect(customersWillSee({ refillItemIds: ['r1', 'c1'] }, ITEMS).sides).toEqual(['Cheese', 'Rice']);
  });
  it('a sort-order tie falls back to the name [kills: unstable ties]', () => {
    const t = [item('b', 'Zeta', 1), item('a', 'Alpha', 1)];
    expect(customersWillSee({ refillItemIds: ['b', 'a'] }, t).meats).toEqual(['Alpha', 'Zeta']);
  });
  it('an id that is not an item is left out, and nothing listed means nothing shown [kills: a crash / a phantom name]', () => {
    expect(customersWillSee({ refillItemIds: ['nope'] }, ITEMS)).toEqual({ meats: [], sides: [] });
    expect(customersWillSee({ refillItemIds: [] }, ITEMS)).toEqual({ meats: [], sides: [] });
  });
});

describe('willSeeLines', () => {
  it('names the meats, then the other refills [kills: swapped lines]', () => {
    expect(willSeeLines({ meats: ['Pork', 'Chicken'], sides: ['Rice', 'Cheese'] })).toEqual({ headline: 'Pork, Chicken', other: 'Other refills: Rice, Cheese' });
  });
  it('says "No meat refills" when there is no meat, and omits the second line when there are no sides [kills: an empty headline / a dangling "Other refills:"]', () => {
    expect(willSeeLines({ meats: [], sides: ['Rice'] })).toEqual({ headline: 'No meat refills', other: 'Other refills: Rice' });
    expect(willSeeLines({ meats: ['Pork'], sides: [] })).toEqual({ headline: 'Pork', other: null });
  });
});

const CTX = (refills: [string, RefillHere][] = []) => ({ storeId: 'S1', storeName: 'Lipa', refills: new Map(refills) });
const READY_PKG: SetupRow = { itemId: 'P1', itemType: 'package', on: true, onStoreChannel: true, hasStation: true, missingRule: false, categoryRetired: false, refillItemIds: ['a1'], flavoursTicked: 2, hoursWithoutPrice: [] };
const OK_REFILL: [string, RefillHere] = ['a1', { name: 'Chicken', on: true, hasStation: true }];
const codes = (row: SetupRow, ctx = CTX([OK_REFILL])) => needsSetup(row, ctx).map((p) => p.code);

describe('needsSetup', () => {
  it('a package with everything is ready and lists nothing [kills: a code that always fires]', () => {
    expect(codes(READY_PKG)).toEqual([]);
    expect(isReady(needsSetup(READY_PKG, CTX([OK_REFILL])))).toBe(true);
  });
  it('no_price_here: on, but only online [kills: dropped code / firing for an item that is off or on the tablet]', () => {
    expect(codes({ ...READY_PKG, onStoreChannel: false })).toEqual(['no_price_here']);
    expect(codes({ ...READY_PKG, on: false, onStoreChannel: false })).toEqual([]);
    expect(codes({ ...READY_PKG, itemType: 'refill', onStoreChannel: false, refillItemIds: [], flavoursTicked: 0 })).toEqual([]);
  });
  it('no_station: names the store and links to the fix [kills: dropped code / wrong store name]', () => {
    const p = needsSetup({ ...READY_PKG, hasStation: false }, CTX([OK_REFILL]));
    expect(p.map((x) => x.code)).toEqual(['no_station']);
    expect(p[0]!.words).toContain('Lipa');
    expect(p[0]!.fixHref).toBe('/menu?store=S1&tab=packages&edit=P1');
  });
  it('no_stock_rule [kills: dropped code]', () => {
    expect(codes({ ...READY_PKG, missingRule: true })).toEqual(['no_stock_rule']);
  });
  it('category_retired [kills: dropped code]', () => {
    expect(codes({ ...READY_PKG, categoryRetired: true })).toEqual(['category_retired']);
  });
  it('no_refills_linked: a package with none ticked, never an a-la-carte item [kills: dropped code / firing for non-packages]', () => {
    expect(codes({ ...READY_PKG, refillItemIds: [] }, CTX())).toEqual(['no_refills_linked']);
    expect(codes({ ...READY_PKG, itemType: 'a_la_carte', refillItemIds: [], flavoursTicked: 0 }, CTX())).toEqual([]);
  });
  it('refill_not_here: a linked refill that is off, or has no station, is NAMED; a healthy one is silent [kills: dropped code / naming the wrong refill / flagging a good refill]', () => {
    const ctx = CTX([
      ['a1', { name: 'Chicken', on: true, hasStation: false }],
      ['m1', { name: 'Beef', on: false, hasStation: true }],
      ['z1', { name: 'Pork', on: true, hasStation: true }],
    ]);
    const p = needsSetup({ ...READY_PKG, refillItemIds: ['a1', 'm1', 'z1'] }, ctx);
    expect(p.map((x) => x.code)).toEqual(['refill_not_here', 'refill_not_here']);
    expect(p[0]!.words).toBe('Chicken has no kitchen station at Lipa, so it is hidden from the tablet.');
    expect(p[1]!.words).toContain('Beef is not on at Lipa');
  });
  it('no_flavours_ticked is information only: listed, but the row stays Ready [kills: dropped code / counting it as a problem]', () => {
    const p = needsSetup({ ...READY_PKG, flavoursTicked: 0 }, CTX([OK_REFILL]));
    expect(p.map((x) => x.code)).toEqual(['no_flavours_ticked']);
    expect(p[0]!.info).toBe(true);
    expect(isReady(p)).toBe(true);
    expect(problemCount(p)).toBe(0);
  });
  it('no_hours_price: names the hours with no price [kills: dropped code / dropping the hour names]', () => {
    const p = needsSetup({ ...READY_PKG, hoursWithoutPrice: ['Dinner'] }, CTX([OK_REFILL]));
    expect(p.map((x) => x.code)).toEqual(['no_hours_price']);
    expect(p[0]!.words).toContain('Dinner');
  });
  it('the order is the order of the fixing: price, station, rule, category, refills, flavours, hours [kills: reshuffled list]', () => {
    const all: SetupRow = { ...READY_PKG, onStoreChannel: false, hasStation: false, missingRule: true, categoryRetired: true, refillItemIds: [], flavoursTicked: 0, hoursWithoutPrice: ['Lunch'] };
    expect(codes(all, CTX())).toEqual(['no_price_here', 'no_station', 'no_stock_rule', 'category_retired', 'no_refills_linked', 'no_flavours_ticked', 'no_hours_price']);
  });
  it('every problem has words and a link [kills: an empty sentence / a dead link]', () => {
    const all: SetupRow = { ...READY_PKG, onStoreChannel: false, hasStation: false, missingRule: true, categoryRetired: true, refillItemIds: ['a1'], flavoursTicked: 0, hoursWithoutPrice: ['Lunch'] };
    for (const p of needsSetup(all, CTX([['a1', { name: 'Chicken', on: false, hasStation: false }]]))) {
      expect(p.words.length).toBeGreaterThan(10);
      expect(p.fixHref?.startsWith('/menu')).toBe(true);
    }
  });
});

describe('status and counts', () => {
  const bad = needsSetup({ ...READY_PKG, hasStation: false }, CTX([OK_REFILL]));
  it('off beats everything; on with problems needs setup; on and clean is ready [kills: wrong precedence]', () => {
    expect(rowStatus(false, bad)).toBe('off');
    expect(rowStatus(true, bad)).toBe('needs_setup');
    expect(rowStatus(true, [])).toBe('ready');
  });
  it('the tab count is rows that are ON and not ready: an off row and an info-only row are not counted [kills: counting off rows / counting info lines]', () => {
    const info = needsSetup({ ...READY_PKG, flavoursTicked: 0 }, CTX([OK_REFILL]));
    expect(needsSetupCount([{ on: true, problems: bad }, { on: false, problems: bad }, { on: true, problems: info }, { on: true, problems: [] }])).toBe(1);
  });
  it('problemCount counts the lines that stop it [kills: counting info]', () => {
    expect(problemCount(needsSetup({ ...READY_PKG, hasStation: false, missingRule: true, flavoursTicked: 0 }, CTX([OK_REFILL])))).toBe(2);
  });
});

describe('audit fixes (pure)', () => {
  it('the no-flavours words say what really happens: no flavour at the package start, refills keep each meat\'s own [kills: the old "guests are not asked" wording]', () => {
    const p = needsSetup({ ...READY_PKG, flavoursTicked: 0 }, CTX([OK_REFILL]));
    expect(p[0]!.words).toBe("No flavours ticked: the package asks for no flavour, and refills offer each meat's own flavours.");
  });
  it('a linked package (even one whose link lists every flavour) is not "no flavours" [kills: counting zero value rows as none]', () => {
    expect(needsSetup({ ...READY_PKG, flavoursTicked: 7 }, CTX([OK_REFILL]))).toEqual([]);
  });
  it('clampLimits starts a package at 1 to 3 and keeps it inside the number ticked [kills: limits above the count / min 0 start]', () => {
    expect(clampLimits(null, null, 7)).toEqual({ min: 1, max: 3 });
    expect(clampLimits(null, null, 1)).toEqual({ min: 1, max: 1 });
    expect(clampLimits(2, 5, 4)).toEqual({ min: 2, max: 4 });
    expect(clampLimits(0, 2, 3)).toEqual({ min: 0, max: 2 });
  });
  it('hiddenLine names each hidden refill and why, and is null when nothing is hidden [kills: reason dropped]', () => {
    expect(hiddenLine('Lipa', [])).toBeNull();
    expect(hiddenLine('Lipa', [{ name: 'Chicken', kind: 'no_station' }, { name: 'Rice', kind: 'off' }])).toBe('Hidden at Lipa: Chicken (no kitchen station), Rice (not on)');
  });
});
