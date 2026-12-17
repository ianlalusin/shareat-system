import { describe, expect, it } from 'vitest';
import { stepOf4 } from '../../lib/order-steps';
import { createFixtureCustomerData } from '../fixture-data';

describe('T-733 customer service', () => {
  it('stepOf4 maps statuses to the four steps, none for dead orders', () => {
    expect(stepOf4('waiting')).toBe(0);
    expect(stepOf4('preparing')).toBe(1);
    expect(stepOf4('partly_served')).toBe(2);
    expect(stepOf4('served')).toBe(3);
    expect(stepOf4('declined')).toBeNull();
  });
  it('fixture: an unknown session is refused, not thrown', async () => {
    const d = createFixtureCustomerData();
    const a = await d.callStaff('nope', 'c1', 'other');
    expect(a.ok).toBe(false);
  });
});
