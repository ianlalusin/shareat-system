import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { sql as dsql } from 'drizzle-orm';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
process.env.DATABASE_URL = url;
process.env.DATABASE_POOL_MAX = '1'; // one connection: concurrent requests must WAIT for it, the case that used to land on the wrong probe

import { withOrgPrincipal } from '../../src/rls/principal';
import { closeDb, getSql } from '../../src/client';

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
    expect(p.stmts).toBe(3); // the principal statement and the two selects (BEGIN/COMMIT are not drizzle queries)
    expect(p.dbMs).toBeGreaterThanOrEqual(20);
  });

  it('with no probe in flight nothing is counted and nothing throws', async () => {
    setSpeedResolver(undefined);
    await expect(withOrgPrincipal(ORG, (tx) => tx.execute(dsql`select 1`))).resolves.toBeDefined();
  });

  it('two concurrent requests on a one-connection pool each get only their own statements (call-site counting, not socket-context)', async () => {
    const als = new AsyncLocalStorage<ReturnType<typeof newProbe>>();
    setSpeedResolver(() => als.getStore());
    const a = newProbe('page', '/a', null, null);
    const b = newProbe('page', '/b', null, null);
    await Promise.all([
      als.run(a, () => withOrgPrincipal(ORG, async (tx) => { await tx.execute(dsql`select pg_sleep(0.05)`); })),
      als.run(b, () => withOrgPrincipal(ORG, async (tx) => { await tx.execute(dsql`select 1`); await tx.execute(dsql`select 2`); await tx.execute(dsql`select 3`); })),
    ]);
    expect(a.stmts).toBe(2); // principal + sleep
    expect(b.stmts).toBe(4); // principal + three selects
  });

  it('a throwing probe cannot replace the result of a committed transaction', async () => {
    setSpeedResolver(() => { throw new Error('probe broke'); });
    await expect(withOrgPrincipal(ORG, async (tx) => { await tx.execute(dsql`select 1`); return 'committed'; })).resolves.toBe('committed');
  });

  it('a database error carries no SQL text and no bound values, so logging { err } cannot leak personal data (DEF: debug option)', async () => {
    let caught: unknown;
    try {
      await getSql()`select ${'Juan dela Cruz'}::text from t703_no_such_table`;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const keys = Object.keys(caught as object);
    expect(keys).not.toContain('query');
    expect(keys).not.toContain('parameters');
    expect(keys).not.toContain('args');
    const serialised = JSON.stringify(pino.stdSerializers.err(caught as Error));
    expect(serialised).not.toMatch(/Juan/);
    expect(serialised).not.toMatch(/select /i);
  });
});
