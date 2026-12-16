/**
 * T-734 S4 follow-up - the till's own (instant) print shows the points earned and the balance after, the same numbers a reprint of the saved receipt shows.
 * The till prints before the server has seen the sale, so it works them out from the card's balance it was shown: earned = floor(amount due / (pesos per point x 100)) when the store earns;
 * balance after = balance now - what the rewards spend + earned. Each case names the mutant it kills.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loyaltyOfView } from '@/app/pos/_payment/logic';
import { projectBill } from '@/app/pos/_payment/bill';
import type { PricedSession } from '@shareat/domain/pos/price';
import type { SessionBody } from '@/app/pos/_orders/project';

const priced = (amountDue: string, loyalty: { redemptionId: string; amount: string }[] = []) => ({ amountDue, loyalty }) as unknown as PricedSession;
const card = { name: 'Mia Member', balance: 100, pesosPerPoint: 10, earning: true, spends: 0 };

describe('loyaltyOfView', () => {
  it('1,000 due at 10 pesos a point earns 100 and the balance goes 100 -> 200 [kills: points left off the till print]', () => {
    expect(loyaltyOfView({ rewards: [], memberName: 'Mia Member', points: card }, priced('1000.00'))).toMatchObject({ memberName: 'Mia Member', pointsEarned: 100, balanceAfter: 200 });
  });
  it('a 60-point reward is taken off the balance and the 50 pesos it gave is not earned on: 950 due -> 95 earned, 100 - 60 + 95 = 135 [kills: balance ignoring the spent points]', () => {
    const v = loyaltyOfView({ rewards: [{ redemptionId: 'r1', name: '50 off' }], memberName: 'Mia', points: { ...card, spends: 60 } }, priced('950.00', [{ redemptionId: 'r1', amount: '50.00' }]));
    expect(v.rewards).toEqual([{ name: '50 off', amount: '50.00' }]);
    expect(v).toMatchObject({ pointsEarned: 95, balanceAfter: 135 });
  });
  it('a store with loyalty switched off earns nothing but still shows the balance after the spend [kills: earning while off]', () => {
    expect(loyaltyOfView({ rewards: [], points: { ...card, earning: false, spends: 20 } }, priced('1000.00'))).toMatchObject({ pointsEarned: 0, balanceAfter: 80 });
  });
  it('a bill under one point earns 0', () => {
    expect(loyaltyOfView({ rewards: [], points: card }, priced('9.99'))).toMatchObject({ pointsEarned: 0, balanceAfter: 100 });
  });
});

describe('the bill carries the card to the payment panel', () => {
  const body = {
    session: { id: 's1', mode: 'dine_in', standId: null, status: 'open', headsCashier: 1, headsServer: null },
    lines: [],
    loyalty: {
      card: { memberId: 'm1', name: 'Mia Member', maskedPhone: '09*****1234', linkedBy: 'cashier', earnOnly: true },
      rewards: [{ redemptionId: 'r1', rewardName: '50 off', pointsCost: 60, kind: 'fixed', value: '50', amount: '50.00' }],
      points: { balance: 100, pesosPerPoint: 10, earning: true },
    },
  } as unknown as SessionBody;
  it('projectBill hands over the balance, the rate and the points the rewards spend [kills: the panel never seeing the card]', () => {
    const b = projectBill({ sessionId: 's1', view: undefined, body, pending: [], menu: null, presets: [] });
    expect(b.loyaltyCard).toEqual({ name: 'Mia Member', balance: 100, pesosPerPoint: 10, earning: true, spends: 60 });
  });
  it('the Finish button passes it into the receipt [kills: wiring dropped]', () => {
    const src = readFileSync(resolve(__dirname, '../src/app/pos/_payment/PaymentPanel.tsx'), 'utf8');
    expect(src).toMatch(/p\.bill\.loyaltyCard/);
    expect(src).toMatch(/pesosPerPoint: p\.bill\.loyaltyCard\.pesosPerPoint/);
  });
});
