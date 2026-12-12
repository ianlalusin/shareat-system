/**
 * T-672 S3 - the refill rules of needsSetup (pure). Each case says [kills: ...] the mutant it goes red on.
 */
import { describe, expect, it } from 'vitest';
import { isReady, needsSetup, type SetupRow } from '../src/app/menu/setup-helpers';

const CTX = { storeId: 'S1', storeName: 'Lipa', refills: new Map() };
const REFILL: SetupRow = { itemId: 'r1', itemType: 'refill', on: true, onStoreChannel: true, hasStation: true, missingRule: false, categoryRetired: false, refillItemIds: [], flavoursTicked: 0, refillIsSide: false, hoursWithoutPrice: [] };

describe('S3 - refills (pure)', () => {
  it('a meat refill with no flavour link is a PLAIN refill: info only, the row stays Ready [kills: making plain a real problem / dropping the info line]', () => {
    const p = needsSetup(REFILL, CTX);
    expect(p.map((x) => x.code)).toEqual(['no_flavours_ticked']);
    expect(p[0]!.info).toBe(true);
    expect(p[0]!.words).toContain('plain refill');
    expect(isReady(p)).toBe(true);
  });
  it('a side never gets the flavour line, and a meat with flavours does not [kills: flagging sides / flagging ticked meats]', () => {
    expect(needsSetup({ ...REFILL, refillIsSide: true }, CTX)).toEqual([]);
    expect(needsSetup({ ...REFILL, flavoursTicked: 3 }, CTX)).toEqual([]);
  });
  it('a refill with no station needs setup and links to the Refills tab; a free refill never needs a price here [kills: no_station dropped / no_price_here on a refill]', () => {
    const p = needsSetup({ ...REFILL, hasStation: false, onStoreChannel: false, flavoursTicked: 2 }, CTX);
    expect(p.map((x) => x.code)).toEqual(['no_station']);
    expect(p[0]!.fixHref).toBe('/menu?store=S1&tab=refills&edit=r1'); // opens the refill's own Edit window: a bare tab link is the page you are on
    expect(isReady(p)).toBe(false);
  });
  it('the plain-refill line links to that refill\'s Edit window [kills: wrong fix link]', () => {
    expect(needsSetup(REFILL, CTX)[0]!.fixHref).toBe('/menu?store=S1&tab=refills&edit=r1');
  });
});
