import { describe, expect, it } from 'vitest';
import { priceOf, STAND_IN, type PriceRow } from '../../src/ai/price';

/** T-807 S4: the price a call is counted at. Typed, else the code's, else a stand-in dear enough that the monthly cap stays safe. */
const row = (model: string, over: Partial<PriceRow> = {}): PriceRow => ({ provider: 'anthropic', model, centsIn: null, centsOut: null, replacesModel: null, ...over });
const cents = (p: { centsPerMillionIn: number; centsPerMillionOut: number; source: string }) => [p.centsPerMillionIn, p.centsPerMillionOut, p.source];

describe('T-807 priceOf', () => {
  it('a typed price wins over the code and over a stand-in [kills: a typed price ignored]', () => {
    expect(cents(priceOf(row('claude-haiku-5-5', { centsIn: 30, centsOut: 90 }), []))).toEqual([30, 90, 'typed']);
    expect(cents(priceOf(row('claude-haiku-9', { centsIn: 1, centsOut: 2, replacesModel: 'claude-haiku-5-5' }), []))).toEqual([1, 2, 'typed']);
  });

  it('a model the code lists costs the code price [kills: a stand-in on a known model]', () => {
    expect(cents(priceOf(row('claude-haiku-5-5'), []))).toEqual([10, 50, 'listed']);
  });

  it('an unknown model costs the stand-in, 1000 in and 5000 out [kills: a model costing nothing, or skipped]', () => {
    expect(STAND_IN).toEqual({ centsPerMillionIn: 1000, centsPerMillionOut: 5000 });
    expect(cents(priceOf(row('claude-haiku-9'), []))).toEqual([1000, 5000, 'standin']);
  });

  it('a model that replaced another by itself costs three times the old price, never the stand-in [kills: the cap used up in a day with nobody watching]', () => {
    expect(cents(priceOf(row('claude-haiku-9', { replacesModel: 'claude-haiku-5-5' }), []))).toEqual([30, 150, 'standin']);
    const old = row('claude-haiku-8', { centsIn: 20, centsOut: 100 });
    expect(cents(priceOf(row('claude-haiku-9', { replacesModel: 'claude-haiku-8' }), [old]))).toEqual([60, 300, 'standin']);
  });

  it('a chain is counted at 3x the nearest real price, once: never 3x a stand-in, never 9x [kills: a compounding price]', () => {
    const mid = row('claude-haiku-7', { replacesModel: 'claude-haiku-5-5' });
    expect(cents(priceOf(row('claude-haiku-8', { replacesModel: 'claude-haiku-7' }), [mid]))).toEqual([30, 150, 'standin']);
    const typed = row('claude-haiku-7', { centsIn: 20, centsOut: 100, replacesModel: 'claude-haiku-5-5' });
    expect(cents(priceOf(row('claude-haiku-8', { replacesModel: 'claude-haiku-7' }), [typed]))).toEqual([60, 300, 'standin']);
    expect(cents(priceOf(row('claude-haiku-9', { replacesModel: 'claude-unknown' }), []))).toEqual([1000, 5000, 'standin']);
  });

  it('a loop of replacements ends at the stand-in [kills: a stack overflow]', () => {
    const a = row('claude-a', { replacesModel: 'claude-b' });
    const b = row('claude-b', { replacesModel: 'claude-a' });
    expect(cents(priceOf(a, [a, b]))).toEqual([1000, 5000, 'standin']);
  });
});
