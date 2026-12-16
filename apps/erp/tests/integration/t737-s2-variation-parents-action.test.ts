import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-737 S2 - `searchVariationParentsAction` (the "Variation of" picker's search) is capability-gated. Runs the REAL action with the session mocked.
 * Mutants (each red, then reverted):
 *  M-a  drop the `can()` any-of -> the staff person (no item capability) gets the item list -> "refused" test red
 *  M-b  require only `approve_item` (super-admin only) -> the admin gets nothing -> "allowed" test red
 *  M-c  search without the actor's org -> "another org" test red
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
}));

import { closeDb } from '@shareat/db';
import { searchVariationParentsAction } from '../../src/app/items/actions';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function org(hint: string) {
  const code = uid(`t737va-${hint}`);
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const person = async (name: string, role: 'admin' | 'staff') => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${o!.id}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${o!.id}, ${role})`;
    return { personId: p!.id, orgId: o!.id };
  };
  const admin = await person('Admin', 'admin');
  const staff = await person('Staff', 'staff');
  await sql`
    insert into items (org_id, code, name, kind, base_unit, created_by) values
      (${o!.id}, 'KIMC-001', 'Kimchi', 'raw_material', 'kg', ${admin.personId}),
      (${o!.id}, 'KIMC-002', 'Kimchi Jar', 'retail', 'pcs', ${admin.personId})`;
  const [self] = await sql<{ id: string }[]>`select id from items where org_id = ${o!.id} and code = 'KIMC-001'`;
  return { orgId: o!.id, admin, staff, selfId: self!.id };
}

const ask = (who: { personId: string; orgId: string }, input: Parameters<typeof searchVariationParentsAction>[0]) => {
  h.actor = who;
  return searchVariationParentsAction(input);
};

describe('T-737 S2: searchVariationParentsAction is gated by an item capability', () => {
  it('a person with no item capability (staff) is refused: the empty answer, never the items', async () => {
    const w = await org('refused');
    expect(await ask(w.staff, { q: 'kimchi' })).toEqual({ options: [], more: false });
  }, 60_000);

  it('a person with manage_items (admin) gets the matches, and kind / excludeId narrow them', async () => {
    const w = await org('allowed');
    const all = await ask(w.admin, { q: 'kimchi' });
    expect(all.options.map((o) => o.code).sort()).toEqual(['KIMC-001', 'KIMC-002']);
    expect(all.more).toBe(false);
    expect((await ask(w.admin, { q: 'kimchi', kind: 'retail' })).options.map((o) => o.code)).toEqual(['KIMC-002']);
    expect((await ask(w.admin, { q: 'kimchi', excludeId: w.selfId })).options.map((o) => o.code)).toEqual(['KIMC-002']);
  }, 60_000);

  it('a blank search is the empty answer even for an admin', async () => {
    const w = await org('blank');
    expect(await ask(w.admin, { q: '   ' })).toEqual({ options: [], more: false });
  }, 60_000);

  it("an admin of another organisation never sees this organisation's items", async () => {
    const a = await org('orgA');
    const b = await org('orgB');
    await sql`delete from items where org_id = ${b.orgId}`;
    expect((await ask(b.admin, { q: 'kimchi' })).options).toEqual([]);
    expect((await ask(a.admin, { q: 'kimchi' })).options.length).toBe(2);
  }, 60_000);
});
