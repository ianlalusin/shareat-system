import { describe, expect, it } from 'vitest';
import { BillRequest } from '../../components/bill-request';
import { CALL_REASONS, serviceLine } from '../../components/service-panel';
import { createFixtureCustomerData } from '../fixture-data';
import type { ServiceRequest } from '../types';

describe('T-738 S3 diner bill request (sample app)', () => {
  const join = async () => {
    const d = createFixtureCustomerData();
    const s = await d.joinByPin('482915', 'dev-1');
    if (!s.ok) throw new Error('join failed');
    return { d, id: s.value.sessionId };
  };

  it('one open request per table: a second ask answers alreadyRequested; the state shows it [kills: two open requests]', async () => {
    const { d, id } = await join();
    const a = await d.requestBill(id, 'b1');
    expect(a.ok && a.value).toMatchObject({ alreadyRequested: false, request: { kind: 'bill_request', status: 'open' } });
    const b = await d.requestBill(id, 'b2');
    expect(b.ok && b.value).toMatchObject({ alreadyRequested: true, request: { id: 'b1' } });
    const s = await d.getServiceState(id);
    expect(s.ok && s.value.billRequest).toMatchObject({ id: 'b1', status: 'open' });
  });

  it('cancel ends it and the table can ask again [kills: cancel not clearing the state]', async () => {
    const { d, id } = await join();
    await d.requestBill(id, 'b1');
    const c = await d.cancelBillRequest(id, 'b1');
    expect(c.ok && c.value.status).toBe('cancelled');
    const s = await d.getServiceState(id);
    expect(s.ok && s.value.billRequest).toBeNull();
    const again = await d.requestBill(id, 'b3');
    expect(again.ok && again.value.alreadyRequested).toBe(false);
  });

  it('an unknown table is refused, not thrown; "Bill out" is not a Call-staff reason; the screen has one component [kills: bill_out kept]', async () => {
    const d = createFixtureCustomerData();
    expect((await d.requestBill('nope', 'x')).ok).toBe(false);
    expect((await d.cancelBillRequest('nope', 'x')).ok).toBe(false);
    expect(CALL_REASONS.map((r) => r.code)).toEqual(['water', 'utensils', 'other']);
    expect(typeof BillRequest).toBe('function');
  });

  it('the words the phone uses for a bill request: only the request and its state, no staff steps [kills: workflow copy on the diner screen]', () => {
    const r = (status: ServiceRequest['status']): ServiceRequest => ({ id: 'x', kind: 'bill_request', reason: null, status, placedAt: 0, declineReason: null });
    expect(serviceLine(r('open'))).toBe('Bill requested');
    expect(serviceLine(r('paid'))).toBe('Paid');
    for (const status of ['open', 'paid', 'cancelled', 'closed'] as const) expect(serviceLine(r(status))).not.toMatch(/server|cashier|leftover|check|charge/i);
  });
});
