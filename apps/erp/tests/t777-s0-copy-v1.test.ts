import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { V1AccountRow } from '@shareat/domain';

vi.mock('../src/app/money-accounts/actions', () => ({ copyV1AccountsAction: async () => {} }));
vi.mock('../src/app/money-accounts/lib', () => ({ CUSTODIAN_LABEL: { office: 'Office' }, INSTRUMENT_LABEL: { ewallet: 'E-wallet', cash: 'Cash' } }));

import { CopyV1 } from '../src/app/money-accounts/CopyV1';

const row = (key: string, over: Partial<V1AccountRow> = {}): V1AccountRow => ({
  key, name: `Name ${key}`, holder: 'Juan', custodian: 'office', instrument: 'ewallet', last4: '4567', isActive: true, linkedTo: null, suggested: 'new', ...over,
});

const html = (rows: V1AccountRow[]) =>
  renderToStaticMarkup(
    createElement(CopyV1, {
      storeId: 'store-1',
      proposal: {
        rows,
        targets: [
          { id: 'safe', name: 'Office cash', instrument: 'cash', custodian: 'office', isActive: true },
          { id: 'wallet', name: 'Office online', instrument: 'ewallet', custodian: 'office', isActive: true },
        ],
      },
    }),
  );

const box = (out: string, key: string) => new RegExp(`<input[^>]*name="take:${key}"[^>]*>`).exec(out)![0];

describe('T-777 S0 the Copy from v1 table', () => {
  it('ticks active accounts, leaves inactive ones unticked, and shows the last 4 digits', () => {
    const out = html([row('online__a'), row('online__b', { isActive: false })]);
    expect(box(out, 'online__a')).toContain('checked');
    expect(box(out, 'online__b')).not.toContain('checked');
    expect(out).toContain('…4567');
    expect(out).toContain('Inactive in v1');
  });

  it('offers only cash for a cash account and only wallets or Make new for an online one', () => {
    const cash = html([row('cash__office', { instrument: 'cash', last4: null, suggested: 'safe' })]);
    expect(cash).toContain('value="safe"');
    expect(cash).not.toContain('value="wallet"');
    expect(cash).not.toContain('Make new</option>');
    const online = html([row('online__a')]);
    expect(online).toContain('Make new</option>');
    expect(online).toContain('value="wallet"');
    expect(online).not.toContain('value="safe"');
  });

  it('shows a linked account without a choice', () => {
    const out = html([row('online__a', { linkedTo: 'wallet', suggested: 'wallet' })]);
    expect(out).not.toContain('<select');
    expect(out).toContain('name="to:online__a" value="wallet"');
  });
});
