/** T-805 slice 3 - the table code action marks the refusals a slip printing by itself stays silent about: the diner app is off, or the table is already closed. */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ code: null as string | null }));
vi.mock('@/lib/session', () => ({ requireActor: async () => ({ orgId: 'org', personId: 'me' }) }));
vi.mock('@/lib/pos-api', () => ({ tabletPairing: async () => null }));
vi.mock('@/lib/constraint-messages', () => ({ actionErrorMessage: () => 'A sentence.' }));
vi.mock('@/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('@/app/pos/_shell/action-store', () => ({ actionStore: async () => ({ storeId: 'store-1' }) }));
vi.mock('@shareat/domain', () => {
  class DinerRefusal extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  }
  const refuse = async () => {
    throw h.code ? new DinerRefusal(h.code) : new Error('other');
  };
  return { DinerRefusal, issueDinerJoinCode: refuse, reissueDinerJoinCode: refuse };
});

import { tableCodeAction } from '@/app/pos/table-code/actions';

describe('tableCodeAction', () => {
  it('app off and a closed table carry the marker; any other refusal or failure does not', async () => {
    for (const code of ['DINER_OFF', 'DINER_ENDED']) {
      h.code = code;
      expect(await tableCodeAction({ storeId: 'store-1', sessionId: 's' })).toEqual({ ok: false, error: 'A sentence.', noSlip: true });
    }
    for (const code of ['DINER_TOO_MANY', null]) {
      h.code = code;
      expect(await tableCodeAction({ storeId: 'store-1', sessionId: 's' })).toEqual({ ok: false, error: 'A sentence.' });
    }
  });
});
