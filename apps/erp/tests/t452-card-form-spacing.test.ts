import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Field, FormGrid } from '../src/components/ui/FormGrid';
import { Input } from '../src/components/ui/Input';
const read = (path: string) => readFileSync(path, 'utf8');
describe('T-452 compact card field groups', () => {
  it('offers the shared paired layout without a nested form', () => {
    // T-691: 'pairs' is an alias of the one track grid (a record card narrower than 40rem is one track, wider is 3-4).
    const html = renderToStaticMarkup(createElement(FormGrid, { layout: 'pairs' } as never, 'fields'));
    expect(html).toContain('erp-form-tracks'); expect(html).not.toContain('<form');
  });
  // T-448 merge: the hint is now a (?) HelpTip beside the label (before the control), so a neighbouring control lines up on the control row.
  it('puts help in the label row and keeps the short label separate', () => {
    const html = renderToStaticMarkup(createElement(Field, { label: 'Net deposited', hint: 'What landed in the account' }, createElement(Input, { name: 'netDeposited' })));
    expect(html).toContain('erp-field-label');
    expect(html).toContain('What landed in the account');
    expect(html.indexOf('What landed in the account')).toBeLessThan(html.indexOf('name="netDeposited"'));
    expect(html).toContain('erp-help-tip');
  });
  it('applies shared paired spacing to existing record-card groups', () => {
    expect(read('apps/erp/src/components/forms/EditableRecord.tsx')).toContain('erp-record-fields');
    const css = read('apps/erp/src/app/globals.css');
    expect(css).toContain('.erp-record-fields .erp-form-fields');
    expect(css).toContain('repeat(2, minmax(0, 1fr))');
    expect(css).toContain('@container (min-width: 24rem)');
    expect(css).toContain('form:has(.erp-form-fields)');
    expect(css).toContain('@container (max-width: 42rem)');
    expect(css).toContain('.erp-field-short .erp-field-control');
    expect(css).toContain('max-inline-size: min(100%, 8rem)');
  });
  it('pairs government fields and settlement groups', () => {
    const staff = read('apps/erp/src/app/staff/[employmentId]/page.tsx');
    expect(staff.slice(staff.indexOf('label="government numbers"'))).toContain('layout="pairs"');
    const settlement = read('apps/erp/src/app/channel-settlements/SettlementForm.tsx');
    expect((settlement.match(/<FormGrid layout="pairs">/g) ?? []).length).toBe(2); // T-511 S6d: 5 -> 2 (the payout figures, the loan pair); the deductions are their own 2/3-column container grid
    expect(settlement).toContain('label={d.label}');
    expect(settlement).toContain('hint={<>{accountLabel(d.account)}');
    expect(settlement).toContain('<SplitWorkspace formTitle="Payout details" detailsTitle="Payout check"');
  });
});
