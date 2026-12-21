import { beforeEach, describe, expect, it, vi } from 'vitest';

const can = vi.fn();
vi.mock('@shareat/auth', () => ({ can: (...a: unknown[]) => can(...a) }));
vi.mock('../../apps/erp/src/app/expenses/lib', () => ({ withOrgPrincipal: vi.fn() }));
vi.mock('../../apps/erp/src/lib/action-capability', () => ({
  ACTION_CAPABILITY: {
    str: 'record_supplier_invoice',
    any: ['edit_own_expense', 'edit_any_expense'],
    all: { allOf: ['create_expense', 'approve_expense'] },
    open: null,
  },
}));

import { canAct } from '../../apps/erp/src/lib/action-access';

const tx = {} as never;
const actor = {} as never;
const run = (key: string, storeId?: string) => canAct(tx, actor, key as never, storeId);

beforeEach(() => can.mockReset());

describe('canAct', () => {
  it('a string requirement asks can() and returns its answer', async () => {
    can.mockResolvedValue(true);
    expect(await run('str')).toBe(true);
    can.mockResolvedValue(false);
    expect(await run('str')).toBe(false);
  });
  it('ANY-OF: true if one holds, false if none', async () => {
    can.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await run('any')).toBe(true);
    can.mockReset().mockResolvedValue(false);
    expect(await run('any')).toBe(false);
  });
  it('allOf: one missing -> false; all held -> true', async () => {
    can.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await run('all')).toBe(false);
    can.mockReset().mockResolvedValue(true);
    expect(await run('all')).toBe(true);
    expect(can).toHaveBeenCalledTimes(2);
  });
  it('null is open; an unknown key fails closed without calling can()', async () => {
    expect(await run('open')).toBe(true);
    expect(await run('nope')).toBe(false);
    expect(can).not.toHaveBeenCalled();
  });
  it('passes the store as { storeId }, or {} when absent', async () => {
    can.mockResolvedValue(true);
    await run('str', 'store-1');
    expect(can).toHaveBeenLastCalledWith(tx, actor, 'record_supplier_invoice', { storeId: 'store-1' });
    await run('str');
    expect(can).toHaveBeenLastCalledWith(tx, actor, 'record_supplier_invoice', {});
  });
});
