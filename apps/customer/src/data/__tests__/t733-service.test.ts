import { describe, expect, it } from 'vitest';
import { stepOf } from '../../lib/order-steps';
import { createFixtureCustomerData } from '../fixture-data';

describe('T-733 customer service', () => {
  it('stepOf maps statuses to the three steps, none for dead orders', () => {
    expect(stepOf('waiting')).toBe(0);
    expect(stepOf('preparing')).toBe(1);
    expect(stepOf('partly_served')).toBe(1);
    expect(stepOf('served')).toBe(2);
    expect(stepOf('declined')).toBeNull();
  });
  it('fixture: an unknown session is refused, not thrown', async () => {
    const d = createFixtureCustomerData();
    const a = await d.callStaff('nope', 'c1', 'other');
    expect(a.ok).toBe(false);
  });
});
