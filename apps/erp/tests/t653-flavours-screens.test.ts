import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CheckAllButtons } from '../src/components/forms/CheckAllButtons';
import { capabilitiesForRoute } from '../src/lib/route-capability';
import { flavoursLedBy } from '../src/app/pos/_refills/meats';
import { refillTables } from '../src/app/pos/_refills/tables';
import { flavourCardLevels, flavourPickChoices, inheritingVariants } from '../src/app/menu/flavour-levels';

/**
 * T-653 screens. Select all / Clear on the refills form and on both flavour cards (named for what they tick), the one flavour list's page is gated by manage_menu,
 * and the refill pills lead with the table's seating flavours by VALUE ID (one list: the same row) with the name as the fallback (old per-item groups).
 * MUTANTS (each red): CheckAllButtons removed from the refills form / the flavour card; the aria names changed; the id match dropped from flavoursLedBy (id test);
 * the name fallback dropped (fallback test); seatFlavourIds not carried by refillTables; the route's capability removed.
 */
const APP = path.resolve(__dirname, '../src/app/menu');
const read = (rel: string) => readFileSync(path.join(APP, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('T-653 Select all / Clear', () => {
  it('the buttons are named for what they tick and are real buttons (not submit)', () => {
    const html = renderToStaticMarkup(createElement(CheckAllButtons, { name: 'refillItemIds', subject: 'refills for Unli Pork' }));
    expect(html).toContain('aria-label="Select all refills for Unli Pork"');
    expect(html).toContain('aria-label="Clear refills for Unli Pork"');
    expect(html.match(/type="button"/g)).toHaveLength(2);
    expect(html).not.toContain('type="submit"');
    expect(html).toContain('min-h-11'); // 44px tall, never below the 24px floor
  });

  it('the package page puts them on the refills form and on both flavour cards; Save stays a separate step', () => {
    const page = read('items/[id]/page.tsx');
    expect(page).toContain('<CheckAllButtons name="refillItemIds" subject={`refills for ${v.label ?? \'Default\'}`} />');
    expect(page).toContain('<CheckAllButtons name="optionValueIds" subject={`flavours for ${heading}`} />');
    expect(page).toContain('Flavours this package allows');
    expect(page).toContain('Flavours this refill allows');
    expect(page).toContain('Guests pick at least');
    // a refill's one flavour is fixed: the refill card has no min / max boxes
    expect(page).toMatch(/!isRefill && \(\s*<FormGrid>/);
    expect(page).toContain('flavourCardLevels(');
  });

  it('the action passes min / max through; the DOMAIN forces 1 and 1 for a refill (t653-flavours.test.ts)', () => {
    const actions = read('items/[id]/actions.ts');
    expect(actions).toContain("wholeNumber(fd, 'min'");
    expect(actions).not.toContain('REFILL_FLAVOUR_LIMITS');
  });

  it('the card edits the level where the link exists: item link -> item card, variant links -> variant cards, none -> package per variant / refill on the item', () => {
    expect(flavourCardLevels('package', true, false)).toEqual({ item: true, variants: false });
    expect(flavourCardLevels('package', false, true)).toEqual({ item: false, variants: true });
    expect(flavourCardLevels('package', false, false)).toEqual({ item: false, variants: true });
    expect(flavourCardLevels('package', true, true)).toEqual({ item: true, variants: true });
    expect(flavourCardLevels('refill', true, false)).toEqual({ item: true, variants: false });
    expect(flavourCardLevels('refill', false, true)).toEqual({ item: false, variants: true });
    expect(flavourCardLevels('refill', false, false)).toEqual({ item: true, variants: false });
  });

  it('mixed case: a variant with no link of its own inherits the item link (rule I9): its card is read-only, the item card says which sizes it changes, a refill variant card has a heading', () => {
    const variants = [{ id: 'a', label: 'Regular' }, { id: 'b', label: 'Large' }, { id: 'c', label: 'Mega' }];
    expect(inheritingVariants(true, variants, new Set(['b'])).map((v) => v.id)).toEqual(['a', 'c']);
    expect(inheritingVariants(false, variants, new Set(['b']))).toEqual([]);
    expect(inheritingVariants(true, variants, new Set(['a', 'b', 'c']))).toEqual([]);
    const page = read('items/[id]/page.tsx');
    expect(page).toContain('Uses the package&apos;s flavours');
    expect(page).toContain('Changes every size without its own flavours');
    expect(page).toContain('inherited={inheritingIds.has(v.id) ? data.flavoursForItem : null}');
    expect(page).toContain('(!isRefill || variantId !== null) && <h3');
  });
});

describe('T-653 the Flavours page', () => {
  it('is gated by manage_menu, has the preview before the merge, and starts the list on request', () => {
    expect(capabilitiesForRoute('/menu/flavours')).toEqual(['manage_menu']);
    const page = read('flavours/page.tsx');
    expect(page).toContain("requirePageAccess('/menu/flavours')");
    expect(page).toContain('Start your flavour list');
    expect(page).toContain('Use these flavours');
    expect(page).toContain('previewFlavourMerge');
    expect(page.indexOf('previewFlavourMerge')).toBeLessThan(page.indexOf('mergeFlavoursAction'));
    expect(page).toContain('ArrangeList');
    expect(page).toContain('<PageHeader');
    expect(page).not.toContain('<h1');
    expect(page).toContain('Do this when no table is being seated: tablets keep the old flavours for up to 5 minutes.');
    expect(page).toContain('Not offered at any store yet');
    const menu = read('catalogue/page.tsx');
    expect(menu).toContain('href="/menu/flavours"');
  });
});

describe('T-653 the refill pills lead with the table\'s pick', () => {
  const pills = [
    { id: 'a', name: 'Spicy' },
    { id: 'b', name: 'Garlic' },
    { id: 'c', name: 'Sweet' },
  ];
  it('by value id when both come from the one list, even when the names differ in spelling', () => {
    const out = flavoursLedBy([{ id: 'a', name: 'Spicy' }, { id: 'b', name: 'Garlic' }, { id: 'c', name: 'Sweet' }], ['spicy hot'], ['c']);
    expect(out.map((o) => `${o.flavour.name}:${o.seat}`)).toEqual(['Sweet:true', 'Spicy:false', 'Garlic:false']);
  });
  it('by name (case and spaces ignored) when there is no id match: old per-item groups', () => {
    const out = flavoursLedBy(pills, [' garlic '], []);
    expect(out.map((o) => `${o.flavour.name}:${o.seat}`)).toEqual(['Garlic:true', 'Spicy:false', 'Sweet:false']);
    expect(flavoursLedBy(pills, [], []).map((o) => o.seat)).toEqual([false, false, false]); // nothing chosen: order unchanged, nothing removed
  });
  it('the table row carries the ids the server listed', () => {
    const [t] = refillTables([{ sessionId: 's', standNumber: 3, packageVariantId: 'pv', seatFlavours: ['Sweet'], seatFlavourIds: ['c'] }]);
    expect(t).toMatchObject({ seatFlavours: ['Sweet'], seatFlavourIds: ['c'] });
    const [u] = refillTables([{ sessionId: 's', standNumber: 3, packageVariantId: 'pv' }]);
    expect(u).toMatchObject({ seatFlavours: [], seatFlavourIds: [] });
  });
});

/**
 * T-653 follow-up (audit): the package card's "Guests pick at most" starts at min(stored most, flavours ticked), so ticking 2 flavours no longer opens at 3 and fails on Save.
 * MUTANTS (each red): `Math.min(... , n)` dropped from `max` (the 2-ticked cases); the `min <= max` clamp dropped (the stored-min-3 case); the selects back on fixed 0..5 / 1..10 lists (the page pin).
 */
describe('T-653 follow-up: guests-pick defaults follow the ticked flavours', () => {
  const LIM = { min: 1, max: 3 };
  it('no stored limits: the most is min(3, ticked); the choices stop at the ticked count', () => {
    expect(flavourPickChoices(null, 2, LIM)).toMatchObject({ min: 1, max: 2, maxChoices: [1, 2], minChoices: [0, 1, 2] });
    expect(flavourPickChoices(null, 5, LIM)).toMatchObject({ min: 1, max: 3, maxChoices: [1, 2, 3, 4, 5] });
    expect(flavourPickChoices(null, 1, LIM)).toMatchObject({ min: 1, max: 1, maxChoices: [1] });
  });
  it('a stored most above the ticked count is clamped; a stored min above the most is pulled down; nothing ticked keeps 1 to 3', () => {
    expect(flavourPickChoices({ min: 1, max: 3 }, 2, LIM).max).toBe(2);
    expect(flavourPickChoices({ min: 3, max: 3 }, 2, LIM)).toMatchObject({ min: 2, max: 2 });
    expect(flavourPickChoices({ min: 1, max: 2 }, 5, LIM).max).toBe(2);
    expect(flavourPickChoices(null, 0, LIM)).toMatchObject({ min: 1, max: 3, maxChoices: [1, 2, 3] });
  });
  it('the package card builds its selects from the helper, not fixed lists', () => {
    const page = read('items/[id]/page.tsx');
    expect(page).toContain('flavourPickChoices(');
    expect(page).toContain('pick.maxChoices.map');
    expect(page).toContain('pick.minChoices.map');
    expect(page).not.toContain('[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map');
  });
});
