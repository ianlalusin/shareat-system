/** T-729 S4 - the POS "Voucher" button: online only, one auto-focused box, Enter submits, the server's sentence is shown, and the rules stay in the domain. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(__dirname, '..', 'src', p), 'utf8');

describe('T-729 S4 POS voucher', () => {
  const action = read('app/pos/vouchers/actions.ts');
  const dialogs = read('app/pos/_orders/OrderDialogs.tsx');
  const view = read('app/pos/_orders/OrdersView.tsx');
  const orders = read('app/pos/_orders/Orders.tsx');

  it('the action calls the domain redeemVoucher once and returns a refusal as a result, never a throw', () => {
    expect(action).toContain('redeemVoucher(tx, actor');
    expect(action).toMatch(/catch \(err\) \{\s*return \{ ok: false, error: actionErrorMessage\(err, 'redeemVoucherAction'\) \};/);
    expect(action).not.toMatch(/\bsql`|\.execute\(|vouchersRepo/);
  });

  it('the dialog focuses its one box, submits on Enter, and keeps the refusal on screen', () => {
    const from = dialogs.indexOf('export function VoucherDialog');
    const dialog = dialogs.slice(from, dialogs.indexOf('\nexport ', from + 10) > 0 ? dialogs.indexOf('\nexport ', from + 10) : undefined);
    expect(dialog).toContain('autoFocus');
    expect(dialog).toMatch(/e\.key === 'Enter'/);
    expect(dialog).toContain('role="alert"');
    expect((dialog.match(/<input/g) ?? []).length).toBe(1);
  });

  it('the Voucher button is drawn off, with the reason, when the tablet is offline; the bill is never paid', () => {
    expect(view).toMatch(/onVoucher && tile\.paid !== true/);
    expect(view).toContain('voucherNote');
    expect(orders).toContain('note: pos.online ? null : VOUCHER_OFFLINE');
  });
});
