/** T-778 WO-33 - one org failing never stops the next, and its database message never leaves the job. */
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ clear: vi.fn(), audit: vi.fn() }));

vi.mock('@shareat/db', () => ({
  siteOrdersRepo: { clearOldOrderContacts: mocks.clear },
  auditLogRepo: { appendSystem: mocks.audit },
  withSystemOrgPrincipal: (_orgId: string, work: (tx: unknown) => unknown) => work({}),
}));
vi.mock('../../packages/domain/src/scheduler/index', () => ({ listOrgsToRun: async () => [{ id: 'a' }, { id: 'b' }] }));
vi.mock('../../packages/domain/src/business-rules/rules', () => ({ ruleValue: async () => ({ days: () => 90 }) }));

import { runSiteOrderContactClearJob } from '../../packages/domain/src/site/clear-contacts';

describe('runSiteOrderContactClearJob', () => {
  it('goes on to the next org after one fails, and reports the error class and SQLSTATE only', async () => {
    mocks.clear.mockImplementation(async (_tx, orgId: string) => {
      if (orgId === 'a') throw Object.assign(new Error('Failing row contains (Zebedee Quill)'), { code: '23514' });
      return 3;
    });

    const out = await runSiteOrderContactClearJob();

    expect(out).toEqual({ outcomes: [{ orgId: 'a', ok: false, error: 'Error (SQLSTATE 23514)' }, { orgId: 'b', ok: true, cleared: 3 }], hadFailures: true });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });
});
