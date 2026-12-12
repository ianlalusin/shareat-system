import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { afterAll, describe, expect, it } from 'vitest';
import { sql as dsql } from 'drizzle-orm';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
process.env.DATABASE_URL = url;

import { withOrgPrincipal } from '../../src/rls/principal';
import { closeDb } from '../../src/client';

/** T-703 R3 - the db layer feeds the request's probe: statements run and time inside the transaction. */
const ORG = '3f2b8c1e-1111-4222-8333-444455556666';

afterAll(async () => {
  setSpeedResolver(undefined);
  await closeDb();
});

describe('T-703 db counters', () => {
  it('a withOrgPrincipal transaction counts its statements and its time on the current probe', async () => {
    const p = newProbe('page', '/t', null, null);
    setSpeedResolver(() => p);
    await withOrgPrincipal(ORG, async (tx) => {
      await tx.execute(dsql`select 1`);
      await tx.execute(dsql`select pg_sleep(0.02)`);
    });
    expect(p.stmts).toBeGreaterThanOrEqual(4); // begin, principal, two selects (commit may count as a fifth)
    expect(p.dbMs).toBeGreaterThanOrEqual(20);
  });

  it('with no probe in flight nothing is counted and nothing throws', async () => {
    setSpeedResolver(undefined);
    await expect(withOrgPrincipal(ORG, (tx) => tx.execute(dsql`select 1`))).resolves.toBeDefined();
  });
});
