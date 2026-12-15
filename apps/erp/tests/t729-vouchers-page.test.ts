/** T-729 S3 - the Vouchers screens are gated by manage_vouchers (sub-pages and the CSV route included), and every write goes through the domain, which checks it again. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesForRoute } from '../src/lib/route-capability';

const read = (p: string) => readFileSync(resolve(__dirname, '..', 'src', p), 'utf8');

describe('T-729 S3 /vouchers', () => {
  it.each(['/vouchers', '/vouchers/abc', '/vouchers/abc/print', '/vouchers/abc/export'])('%s needs manage_vouchers', (route) => {
    expect(capabilitiesForRoute(route)).toEqual(['manage_vouchers']);
  });

  it('every action calls a domain function that authorizes manage_vouchers first; none writes SQL itself', () => {
    const src = read('app/vouchers/actions.ts');
    for (const fn of ['issueVoucherBatch', 'cancelVoucher(', 'cancelVoucherBatch']) expect(src).toContain(fn);
    expect(src).not.toMatch(/\bsql`|\.execute\(/);
    const domain = read('../../../packages/domain/src/vouchers/issue.ts');
    expect(domain.match(/authorize\(tx, actor, 'manage_vouchers'/g)?.length).toBe(3);
  });

  it('the CSV route reads through the domain (which checks the capability) and answers 403 on a refusal', () => {
    const src = read('app/vouchers/[batchId]/export/route.ts');
    expect(src).toContain('loadVoucherBatch');
    expect(src).toContain('status: 403');
  });
});
