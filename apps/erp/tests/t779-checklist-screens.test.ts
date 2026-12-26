/** T-779 / WO-16 - the checklist screens' own logic: the order and words of the day's list. */
import { describe, expect, it } from 'vitest';
import { buildDayRows, panelFor, type DaySource } from '../src/app/checklists/view';

const tpl = (id: string, shift: 'opening' | 'mid' | 'closing', name: string, positionId: string | null = null, sortOrder = 0) => ({ id, shift, name, positionId, sortOrder });
const rep = (templateId: string, status: 'submitted' | 'sent_back' | 'accepted', submittedBy = 'p1') => ({
  report: { id: `r-${templateId}`, templateId, status, submittedBy, submittedAt: new Date('2026-12-26T01:00:00Z') },
});

const source = (over: Partial<DaySource> = {}): DaySource => ({
  due: [],
  reports: [],
  templates: [],
  positions: [{ id: 'pos', name: 'Cashier' }],
  people: [{ id: 'p1', displayName: 'Ana' }],
  ...over,
});

describe('buildDayRows', () => {
  it('shows Missing first, then Sent back, Sent, Accepted, each by shift opening, mid, closing', () => {
    const templates = [tpl('acc', 'opening', 'A'), tpl('sent', 'opening', 'B'), tpl('back', 'opening', 'C'), tpl('m-close', 'closing', 'D'), tpl('m-open', 'opening', 'E'), tpl('m-mid', 'mid', 'F')];
    const rows = buildDayRows(
      source({
        templates,
        due: templates.map((t) => t.id),
        reports: [rep('acc', 'accepted'), rep('sent', 'submitted'), rep('back', 'sent_back')],
      }),
    );
    expect(rows.map((r) => r.templateId)).toEqual(['m-open', 'm-mid', 'm-close', 'back', 'sent', 'acc']);
    expect(rows.map((r) => r.state.label)).toEqual(['Missing', 'Missing', 'Missing', 'Sent back', 'Sent', 'Accepted']);
  });

  it('names the position, or Anyone, and who sent it and when', () => {
    const rows = buildDayRows(source({ templates: [tpl('a', 'mid', 'X', 'pos'), tpl('b', 'mid', 'Y')], due: ['a', 'b'], reports: [rep('b', 'submitted')] }));
    expect(rows.find((r) => r.templateId === 'a')).toMatchObject({ position: 'Cashier', by: null, at: null });
    expect(rows.find((r) => r.templateId === 'b')).toMatchObject({ position: 'Anyone', by: 'Ana' });
    expect(rows.find((r) => r.templateId === 'b')!.at).not.toBeNull();
  });

  it('keeps a report that was sent although its list is no longer due that day', () => {
    const rows = buildDayRows(source({ templates: [tpl('gone', 'closing', 'Old')], due: [], reports: [rep('gone', 'submitted')] }));
    expect(rows.map((r) => [r.templateId, r.state.label])).toEqual([['gone', 'Sent']]);
  });
});

describe('panelFor: which controls a record shows', () => {
  const panel = (status: 'submitted' | 'sent_back' | 'accepted' | null, canSend: boolean, canReview: boolean, dayOpen = true) =>
    panelFor({ status, canSend, canReview, dayOpen });

  it('nothing sent: only somebody who may send, on a day still open, gets the tick list', () => {
    expect(panel(null, true, false)).toBe('fill');
    expect(panel(null, false, true)).toBe('read');
    expect(panel(null, true, true, false)).toBe('read');
  });

  it('a sent report: a reviewer gets Accept and Send back, the sender only reads', () => {
    expect(panel('submitted', true, false)).toBe('read');
    expect(panel('submitted', false, true)).toBe('review');
  });

  it('a sent-back report: whoever may send fixes it, whatever the day', () => {
    expect(panel('sent_back', true, true, false)).toBe('fix');
    expect(panel('sent_back', false, true)).toBe('read');
  });

  it('an accepted report has no controls', () => {
    expect(panel('accepted', true, true)).toBe('read');
  });
});
