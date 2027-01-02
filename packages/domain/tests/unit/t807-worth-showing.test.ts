import { describe, expect, it } from 'vitest';
import { isLeftOut, isNewModel, type ShownRow } from '../../src/ai/worth-showing';

const FIRST = new Date('2027-01-02T00:00:00Z');
const LATER = new Date('2027-01-09T00:00:00Z');
const row = (model: string, over: Partial<ShownRow> = {}): ShownRow => ({
  provider: 'anthropic',
  model,
  active: false,
  lastTestOk: null,
  centsIn: null,
  family: 'opus',
  releasedAt: new Date('2026-06-01T00:00:00Z'),
  foundAt: FIRST,
  retiredAt: null,
  ...over,
});
const newer = { releasedAt: new Date('2026-12-01T00:00:00Z') };
const google = (model: string, over: Partial<ShownRow> = {}) => row(model, { provider: 'google', family: null, releasedAt: null, ...over });

describe('T-807 which stored models "Not in use" leaves out', () => {
  it('with a family: shown only when newer than every other of that family [kills: old models on offer]', () => {
    const old = row('claude-opus-7');
    const latest = row('claude-opus-8', newer);
    const rows = [old, latest, row('claude-sonnet-9', { family: 'sonnet', releasedAt: new Date('2027-01-01T00:00:00Z') })];
    expect(isLeftOut(old, rows)).toBe(true);
    expect(isLeftOut(latest, rows)).toBe(false);
  });

  it('an equal or unknown date is not shown; a retired row with no date does not count [kills: a guess at which is newer]', () => {
    const a = row('claude-opus-7', newer);
    expect(isLeftOut(a, [a, row('claude-opus-8', newer)])).toBe(true);
    expect(isLeftOut(a, [a, row('claude-opus-8', { releasedAt: null })])).toBe(true);
    const undated = row('claude-opus-9', { releasedAt: null });
    expect(isLeftOut(undated, [undated])).toBe(true);
    expect(isLeftOut(a, [a, row('claude-opus-5', { releasedAt: null, retiredAt: FIRST })])).toBe(false);
  });

  it('without a family: a -latest id, or one found after the first read [kills: the whole first read on offer]', () => {
    const plain = google('gemini-4-argon');
    const alias = google('gemini-pro-latest');
    const later = google('gemini-5-xenon', { foundAt: LATER });
    const rows = [plain, alias, later];
    expect(rows.map((r) => isLeftOut(r, rows))).toEqual([true, false, false]);
    expect(isLeftOut(plain, [plain, row('claude-opus-7', { foundAt: new Date('2026-01-01T00:00:00Z') })])).toBe(true);
  });

  it('switched on, ever tested, priced by hand or in the code list is always shown [kills: a model in use hidden]', () => {
    for (const over of [{ active: true }, { lastTestOk: false }, { lastTestOk: true }, { centsIn: 5 }]) {
      const r = google('gemini-4-argon', over);
      expect(isLeftOut(r, [r])).toBe(false);
    }
    const coded = row('claude-opus-5-6', { releasedAt: null });
    expect(isLeftOut(coded, [coded])).toBe(false);
  });

  it('a model the code dropped is left out while off, tested or not [kills: gemini 2.5 back on offer]', () => {
    const off = google('gemini-2.5-flash', { lastTestOk: true, centsIn: 5 });
    expect(isLeftOut(off, [off])).toBe(true);
    const onIt = google('gemini-2.5-flash', { active: true });
    expect(isLeftOut(onIt, [onIt])).toBe(false);
  });

  it('"New" is a model found after the first read, for 30 days [kills: a whole first list marked New]', () => {
    const first = google('gemini-pro-latest');
    const later = google('gemini-5-xenon', { foundAt: LATER });
    const rows = [first, later];
    expect(isNewModel(first, rows, LATER)).toBe(false);
    expect(isNewModel(later, rows, LATER)).toBe(true);
    expect(isNewModel(later, rows, new Date('2027-02-09T00:00:00Z'))).toBe(false);
  });
});
