import type postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { advisoryLocksRepo, type Tx } from '@shareat/db';

/**
 * DEF-943: prove a writer takes the inter-store pair lock FIRST. A plain taker holds the pair lock (and nothing else) in its own transaction; the
 * writer starts beside it and must PARK on that advisory lock. The moment it is parked, its backend is asked what it already holds: nothing may be
 * granted yet (no advisory lock, no row lock, which is what an account draw or loan-row lock would show as). So a writer that skips the lock never
 * parks (the call throws), and one that takes a draw or loan lock before the pair lock parks holding it (the call throws).
 *
 * `probe` replaces the "holds nothing" check for a writer that legitimately writes before its pair locks (the verify cascade flips the invoice first): it runs while
 * the writer is parked and asserts what must NOT be held yet (for example a draw lock on an account, tried from a third connection with `for update nowait`).
 *
 * Then the taker commits, the writer runs to the end, and its result is returned for the caller to judge ("both end correct").
 */
export async function pairFirst<T>(
  asOrg: <R>(orgId: string, fn: (tx: Tx) => Promise<R>) => Promise<R>,
  orgId: string,
  stores: readonly [string, string],
  writer: (tx: Tx) => Promise<T>,
  { sql, timeoutMs = 8000, probe }: { sql: postgres.Sql; timeoutMs?: number; probe?: () => Promise<void> },
): Promise<T> {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const taker = asOrg(orgId, async (tx) => {
    await advisoryLocksRepo.lockInterStorePair(tx, stores[1], stores[0]); // the pair named the other way round: the key is unordered
    held.resolve();
    await release.promise;
  });
  taker.catch(() => held.resolve());
  await held.promise;

  const pid = Promise.withResolvers<number>();
  let finished = false;
  const run = asOrg(orgId, async (tx) => {
    const rows = (await tx.execute(dsql`select pg_backend_pid() as pid`)) as unknown as { pid: number }[];
    pid.resolve(Number(rows[0]?.pid));
    return writer(tx);
  }).finally(() => {
    finished = true;
  });
  run.catch(() => undefined);

  let parked = false;
  let holding: string[] = [];
  try {
    const backend = await Promise.race([pid.promise, run.then(() => 0, () => 0)]);
    const deadline = Date.now() + timeoutMs;
    while (backend && !finished && !parked && Date.now() < deadline) {
      const hit = await sql<{ pid: number }[]>`
        select pid from pg_stat_activity where pid = ${backend} and wait_event_type = 'Lock' and wait_event = 'advisory'`;
      parked = hit.length > 0;
      if (!parked) await new Promise((r) => setTimeout(r, 20));
    }
    if (parked && probe) await probe();
    else if (parked) {
      const rows = await sql<{ locktype: string }[]>`
        select locktype from pg_locks where pid = ${backend} and granted and locktype in ('advisory', 'transactionid')`;
      holding = rows.map((r) => r.locktype);
    }
  } finally {
    release.resolve();
  }
  await taker;
  const result = await run;
  if (!parked) throw new Error('pairFirst: the writer never waited on the store-pair lock while another transaction held it, so it does not take it.');
  if (holding.length > 0) {
    throw new Error(`pairFirst: the writer already held ${holding.join(' + ')} when it parked on the store-pair lock, so it took another lock before the pair lock.`);
  }
  return result;
}
