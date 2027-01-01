/** T-807 - the shared world for its integration tests: a made-up organisation with a super admin, and fake providers (no network, ever). */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import { saveProviderKey, type TxRunner } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

export const sql = postgres(url, { max: 6 });
let seq = 0;
const uniq = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

export async function closeWorld(): Promise<void> {
  await closeDb();
  await sql.end({ timeout: 5 });
}

export const KEYS = {
  openai: 'sk-test-OOOO0123456789abcdefghijklmnopqrst-O1O2',
  google: 'AIzaSyGGGG0123456789abcdefghijklmnopqr-G1G2',
  anthropic: 'sk-ant-api03-AAAA0123456789abcdefghijklmnopqrstuv-A1A2',
} as const;
export type P = keyof typeof KEYS;
export const MASTER = { masterKey: Buffer.alloc(32, 7) };

export async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
export const runnerFor = (orgId: string): TxRunner => <T,>(fn: (tx: Tx) => Promise<T>) => asOrg(orgId, fn);

export interface Fx {
  orgId: string;
  sup: Actor;
  admin: Actor;
  manager: Actor;
}

export async function fixture(tag: string, keys: readonly P[] = ['anthropic']): Promise<Fx> {
  const code = uniq(`t807-${tag}`);
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Test Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const person = async (name: string, role: string): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    return { personId: p!.id, orgId };
  };
  const f = { orgId, sup: await person('Sue Super', 'super_admin'), admin: await person('Adam Admin', 'admin'), manager: await person('Mia Manager', 'manager') };
  for (const provider of keys) await asOrg(orgId, (tx) => saveProviderKey(tx, f.sup, { provider, key: KEYS[provider] }, MASTER));
  return f;
}
