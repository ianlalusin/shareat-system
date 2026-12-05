/**
 * T-667 S5 - renaming a tablet from the Tablets page (`renameStoreTablet`), and the S3 audit LOW (set-up locks the STORE row first).
 * Raw SQL builds the world (the t525 fixture), so the DATABASE is the oracle. Each rule has a case that goes red when the rule is reverted
 * (the mutant named in each comment was run by hand: revert the line, watch the case fail, restore it).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { asOrg, closeAll, fixture, sql, type Fx } from './_fixtures/t525-pos';
import { renameStoreTablet, setUpStoreTablet } from '../../src/pos/tablet-setup';

afterAll(closeAll);

type Actor = Fx['admin'];
const rename = (f: Fx, actor: Actor, pairingId: string, label: string) => asOrg(f.orgId, (tx) => renameStoreTablet(tx, actor, { pairingId, label }));
const labelOf = async (id: string) => (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${id}`)[0]?.label;
const renamedAudits = (f: Fx) => sql<{ entity_id: string; before: { label: string }; after: { label: string } }[]>`
  select entity_id, before, after from audit_log where org_id = ${f.orgId} and action = 'pos_tablet.renamed'`;

async function expectRefusal(p: Promise<unknown>, sentence: RegExp) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  expect((err as RefusalError).userMessage).toMatch(sentence);
}

describe('S5 rename a tablet', () => {
  it('✅ the store\'s manager and an admin rename it; one audit row says from what to what; the tablet stays the same row (same cookie, same register)', async () => {
    const f = await fixture();
    const regBefore = await sql<{ id: string; pairing_id: string }[]>`select id, pairing_id from pos_terminals where store_id = ${f.storeId}`;
    await rename(f, f.manager, f.pairingId, '  Counter   2 ');
    expect(await labelOf(f.pairingId)).toBe('Counter 2'); // trimmed and collapsed
    await rename(f, f.admin, f.pairingId, 'Front counter');
    expect(await labelOf(f.pairingId)).toBe('Front counter');
    const audits = await renamedAudits(f);
    expect(audits, 'mutant: no audit row').toHaveLength(2);
    expect(audits[0]!.entity_id).toBe(f.pairingId);
    expect(audits.map((a) => a.after.label).sort()).toEqual(['Counter 2', 'Front counter']);
    expect(await sql`select id, pairing_id from pos_terminals where store_id = ${f.storeId}`).toEqual(regBefore);
  });

  it('✗ a manager of ANOTHER store and a counter staff member are refused, and the name does not change', async () => {
    const f = await fixture();
    const was = (await labelOf(f.pairingId))!;
    for (const who of [f.managerOther, f.counter]) {
      const err = await rename(f, who, f.pairingId, 'Hacked').then(() => null, (e: unknown) => e);
      expect(err, 'mutant: rename did not authorize at the tablet\'s own store').toBeInstanceOf(AuthorizationError);
    }
    expect(await labelOf(f.pairingId)).toBe(was);
    expect(await renamedAudits(f)).toHaveLength(0);
  });

  it('✗ a removed tablet cannot be renamed; an unknown id is "not set up any more"', async () => {
    const f = await fixture();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    const was = (await labelOf(f.pairingId))!;
    await expectRefusal(rename(f, f.manager, f.pairingId, 'Back again'), /not set up any more/);
    await expectRefusal(rename(f, f.manager, '00000000-0000-4000-8000-000000000000', 'Nope'), /not set up any more/);
    expect(await labelOf(f.pairingId)).toBe(was);
  });

  it('the name is 1 to 60 characters; a blank or long one writes nothing', async () => {
    const f = await fixture();
    const was = (await labelOf(f.pairingId))!;
    await expectRefusal(rename(f, f.manager, f.pairingId, '   '), /1 to 60 characters/);
    await expectRefusal(rename(f, f.manager, f.pairingId, 'x'.repeat(61)), /1 to 60 characters/);
    expect(await labelOf(f.pairingId)).toBe(was);
    await rename(f, f.manager, f.pairingId, 'x'.repeat(60));
    expect(await labelOf(f.pairingId)).toBe('x'.repeat(60));
  });
});

describe('S3 audit LOW - setUpStoreTablet locks the store row first', () => {
  it('T-676: two set-ups of one store at the same moment with the SAME name: one wins, the other is told the name is taken (never a raw database error)', async () => {
    const f = await fixture();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    const go = (label: string) => asOrg(f.orgId, (tx) => setUpStoreTablet(tx, f.manager, { storeId: f.storeId, label, deviceToken: null, replaceConfirm: '' }));
    const settled = await Promise.allSettled([go('Counter A'), go('Counter A')]);
    const lost = settled.filter((s) => s.status === 'rejected') as PromiseRejectedResult[];
    expect(settled.filter((s) => s.status === 'fulfilled'), 'mutant: no store lock - both pass the name check, and one dies on the unique index').toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0]!.reason as RefusalError).userMessage).toMatch(/already has a tablet called "Counter A"/);
    expect(await sql`select 1 from pos_tablet_pairings where store_id = ${f.storeId} and revoked_at is null`).toHaveLength(1);
  });

  it('the source order is the contract: the store lock comes before the replaced-tablet read', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'pos', 'tablet-setup.ts'), 'utf8');
    const lock = src.indexOf('lockStoreForUpdate(');
    const read = src.indexOf('listLiveForStoreForUpdate(');
    expect(lock, 'the lock is taken').toBeGreaterThan(-1);
    expect(lock, 'mutant: lock moved after the read').toBeLessThan(read);
  });
});
