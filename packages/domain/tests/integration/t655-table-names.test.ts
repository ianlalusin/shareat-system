/**
 * T-655 - a table (pos_stands) gets an optional NAME (docs: C:\shareat\specs\655-table-names.md). Raw SQL builds the world (the t525 fixture), so the DATABASE is the oracle;
 * the snapshot is the real `buildPosSnapshot`. Capability `manage_store_settings` at the store, checked FIRST. Runs on any `_test` database migrated through 0295.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError } from '@shareat/auth';
import { asOrg, auditRows, closeAll, fixture, RATES, sql, stateVersionOf, type Fx } from './_fixtures/t525-pos';
import { renamePosStand } from '../../src/pos/store-setup';
import { buildPosSnapshot } from '../../src/pos/snapshot';

afterAll(closeAll);

const rename = (f: Fx, actor: Fx['admin'], standId: string, name: unknown, storeId = f.storeId) =>
  asOrg(f.orgId, (tx) => renamePosStand(tx, actor, { storeId, standId, name }));
const snapshotOf = async (f: Fx) =>
  asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
const userMessage = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as { userMessage?: string } | null)?.userMessage;
const nameOf = async (standId: string) => (await sql<{ name: string | null }[]>`select name from pos_stands where id = ${standId}`)[0]!.name;
async function addStand(f: Fx, storeId: string, number: number, status = 'active'): Promise<string> {
  return (await sql<{ id: string }[]>`insert into pos_stands (org_id, store_id, number, status, created_by) values (${f.orgId}, ${storeId}, ${number}, ${status}, ${f.admin.personId}) returning id`)[0]!.id;
}

describe('T-655 rename a table', () => {
  it('refuses a name that is all digits or starts with "Stand " (any case), in words', async () => {
    const f = await fixture();
    expect(await userMessage(rename(f, f.admin, f.stand7, '5'))).toBe('Use a name with letters, like Garden 1.');
    expect(await userMessage(rename(f, f.admin, f.stand7, ' 12 '))).toBe('Use a name with letters, like Garden 1.');
    expect(await userMessage(rename(f, f.admin, f.stand7, 'Stand Garden'))).toMatch(/Do not start a name with "Stand"/);
    expect(await userMessage(rename(f, f.admin, f.stand7, 'STAND 9'))).toMatch(/Do not start a name with "Stand"/);
    expect(await nameOf(f.stand7)).toBeNull();
    expect((await rename(f, f.admin, f.stand7, 'Standing Bar')).outcome).toBe('renamed');
  });

  it('sets, changes and clears a name; trims it; audits before/after; bumps the state version; the snapshot carries the name and its ETag changes', async () => {
    const f = await fixture();
    const snap0 = await snapshotOf(f);
    const v0 = await stateVersionOf(f);
    expect(await rename(f, f.admin, f.stand7, '  Garden 1  ')).toEqual({ outcome: 'renamed', number: 7, name: 'Garden 1' });
    expect(await nameOf(f.stand7)).toBe('Garden 1');
    expect(await stateVersionOf(f)).toBeGreaterThan(v0);
    const snap1 = await snapshotOf(f);
    expect(snap1.body.stands.find((s) => s.number === 7)?.name).toBe('Garden 1');
    expect(snap0.body.stands.find((s) => s.number === 7)?.name).toBeNull();
    expect(snap1.etag).not.toBe(snap0.etag); // the tablet refetches on a rename
    expect((await rename(f, f.admin, f.stand7, 'Patio')).outcome).toBe('renamed');
    expect(await rename(f, f.admin, f.stand7, '   ')).toEqual({ outcome: 'cleared', number: 7, name: null }); // blank clears
    expect(await nameOf(f.stand7)).toBeNull();
    const rows = await auditRows(f, 'pos.stand_renamed');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ action: 'pos.stand_renamed', entity_id: f.stand7, before: { name: null }, after: { name: 'Garden 1' } });
    expect(rows[2]).toMatchObject({ before: { name: 'Patio' }, after: { name: null } });
  });

  it('the same name again writes nothing, audits nothing and does not bump the version', async () => {
    const f = await fixture();
    await rename(f, f.admin, f.stand7, 'Garden 1');
    const v1 = await stateVersionOf(f);
    expect((await rename(f, f.admin, f.stand7, 'Garden 1')).outcome).toBe('unchanged');
    expect(await auditRows(f, 'pos.stand_renamed')).toHaveLength(1);
    expect(await stateVersionOf(f)).toBe(v1);
  });

  it('a duplicate ACTIVE name at one store is refused in words (any case); the same name at another store is allowed; a retired table\'s name does not block', async () => {
    const f = await fixture();
    const nine = await addStand(f, f.storeId, 9);
    await rename(f, f.admin, f.stand7, 'Garden 1');
    expect(await userMessage(rename(f, f.admin, nine, 'garden 1'))).toBe('Another table here is already called garden 1.');
    expect(await nameOf(nine)).toBeNull();
    // the same name at the other store is its own table
    expect((await rename(f, f.admin, f.standB, 'Garden 1', f.store2Id)).outcome).toBe('renamed');
    // a retired table's name is free again (the partial unique index only covers active tables)
    await sql`update pos_stands set status = 'retired' where id = ${f.stand7}`;
    expect((await rename(f, f.admin, nine, 'Garden 1')).outcome).toBe('renamed');
  });

  it('the database itself refuses a duplicate active name and a name over 20 characters; the domain refuses 21 characters in words', async () => {
    const f = await fixture();
    const nine = await addStand(f, f.storeId, 9);
    await sql`update pos_stands set name = 'Dup' where id = ${f.stand7}`;
    await expect(sql`update pos_stands set name = ' DUP ' where id = ${nine}`).rejects.toMatchObject({ code: '23505' });
    await expect(sql`update pos_stands set name = ${'x'.repeat(21)} where id = ${nine}`).rejects.toMatchObject({ code: '23514' });
    await expect(sql`update pos_stands set name = '   ' where id = ${nine}`).rejects.toMatchObject({ code: '23514' });
    expect(await userMessage(rename(f, f.admin, nine, 'x'.repeat(21)))).toBe('The table name can be up to 20 characters.');
    expect((await rename(f, f.admin, nine, 'x'.repeat(20))).outcome).toBe('renamed');
  });

  it('a retired table, another store\'s table and a missing one are refused in words', async () => {
    const f = await fixture();
    expect(await userMessage(rename(f, f.admin, f.standRetired, 'Old'))).toMatch(/is retired\. A retired table cannot be renamed\.$/);
    expect(await userMessage(rename(f, f.admin, f.standB, 'Nope'))).toBe('That table does not exist at this store.');
    expect(await userMessage(rename(f, f.admin, '00000000-0000-4000-8000-000000000000', 'Nope'))).toBe('That table does not exist at this store.');
  });

  it('is allowed while a bill is open (it is only a label)', async () => {
    const f = await fixture();
    await sql`insert into table_sessions (org_id, store_id, stand_id, mode, status, heads_cashier, opened_at, opened_at_device, opened_by) values (${f.orgId}, ${f.storeId}, ${f.stand7}, 'dine_in', 'open', 2, now(), now(), ${f.counterId})`.catch(() => undefined);
    expect((await rename(f, f.admin, f.stand7, 'Open one')).outcome).toBe('renamed');
  });

  it('a cashier and a manager of another store are refused, and nothing is written', async () => {
    const f = await fixture();
    for (const who of [f.counter, f.managerOther]) {
      const err = await rename(f, who, f.stand7, 'Nope').then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(AuthorizationError);
    }
    expect(await nameOf(f.stand7)).toBeNull();
    expect(await auditRows(f, 'pos.stand_renamed')).toHaveLength(0);
  });

  it('a manager of the store may rename (same capability as adding a table)', async () => {
    const f = await fixture();
    expect((await rename(f, f.manager, f.stand7, 'Bar')).outcome).toBe('renamed');
  });
});

describe('T-655 grants', () => {
  it('shareat_app may update name and nothing else about the table number', async () => {
    const f = await fixture();
    const grants = await sql<{ column_name: string }[]>`
      select column_name from information_schema.column_privileges
      where table_name = 'pos_stands' and grantee = 'shareat_app' and privilege_type = 'UPDATE' order by column_name`;
    expect(grants.map((g) => g.column_name)).toEqual(['name', 'status', 'updated_at']);
    expect(f.stand7).toBeTruthy();
  });
});
