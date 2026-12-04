/**
 * T-667 S3 - guided set-up of a store tablet (Cashier job): `setUpStoreTablet` in packages/domain/src/pos/tablet-setup.ts.
 * docs/tasks/667 spec S3 + the amendment "a set-up tablet stays set up" (Ian, 30 Nov 2026).
 *
 * Raw SQL builds the world (the t525 fixture), so the DATABASE is the oracle. Each rule has a case that goes red when the rule is reverted
 * (the mutant named in each comment was run by hand: revert the line, watch the case fail, restore it).
 */
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError, newSessionToken, posTabletTokenHash, unpairPosTablet } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { asOrg, closeAll, fixture, sql, RATES, type Fx } from './_fixtures/t525-pos';
import { setUpStoreTablet, tabletAlreadySetUpSentence } from '../../src/pos/tablet-setup';
import { buildPosSnapshot } from '../../src/pos/snapshot';

afterAll(closeAll);

type Actor = Fx['admin'];
const setUp = (f: Fx, actor: Actor, o: { label?: string; storeId?: string; deviceToken?: string | null; replaceConfirm?: string; replacePairingId?: string | null } = {}) =>
  asOrg(f.orgId, (tx) =>
    setUpStoreTablet(tx, actor, { storeId: o.storeId ?? f.storeId, label: o.label ?? 'Counter 2', deviceToken: o.deviceToken ?? null, replacePairingId: o.replacePairingId ?? null, replaceConfirm: o.replaceConfirm ?? '' }),
  );
const liveLabel = async (f: Fx) =>
  (await sql<{ label: string }[]>`select label from pos_tablet_pairings where store_id = ${f.storeId} and revoked_at is null`)[0]?.label ?? null;
const pairingCount = async (f: Fx) => (await sql<{ n: number }[]>`select count(*)::int n from pos_tablet_pairings where org_id = ${f.orgId}`)[0]!.n;
const tills = async (f: Fx) =>
  sql<{ id: string; terminal_no: number; pairing_id: string | null }[]>`select id, terminal_no, pairing_id from pos_terminals where store_id = ${f.storeId} order by terminal_no`;
const snapshotFor = (f: Fx, pairingId: string) => asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));

async function expectRefusal(p: Promise<unknown>, sentence?: string | RegExp) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err, `expected a RefusalError, got ${String((err as Error)?.message)}`).toBeInstanceOf(RefusalError);
  if (typeof sentence === 'string') expect((err as RefusalError).userMessage).toBe(sentence);
  else if (sentence) expect((err as RefusalError).userMessage).toMatch(sentence);
}

/** The store has had its tablet removed and has no cash register at all (a store set up for the first time). */
async function storeWithNothing(f: Fx) {
  await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
  await sql`delete from pos_terminals where store_id = ${f.storeId}`;
}

describe('S3 set-up gives the tablet its cash register', () => {
  it('a store with no register: set-up creates Cash register 1, links this tablet, and the tablet can sell (its snapshot names register 1)', async () => {
    const f = await fixture();
    await storeWithNothing(f);
    const out = await setUp(f, f.manager, { label: 'Counter 1' });
    expect(out.terminalNo).toBe(1);
    const rows = await tills(f);
    expect(rows, 'mutant: the register link was skipped').toEqual([{ id: out.terminalId, terminal_no: 1, pairing_id: out.pairingId }]);
    expect((await snapshotFor(f, out.pairingId)).body.store).toMatchObject({ terminalNo: 1 });
    expect(await liveLabel(f)).toBe('Counter 1');
  });

  it('T-676 R2: a removed tablet leaves its register free, and ADDING a tablet does NOT pick that orphan up: it gets the next number', async () => {
    const f = await fixture();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    const before = await tills(f);
    const out = await setUp(f, f.manager);
    expect(out.terminalId, 'mutant: pickRegister takes the only free till').not.toBe(before[0]!.id);
    expect(out.terminalNo).toBe(2);
    expect((await tills(f)).map((t) => [t.terminal_no, t.pairing_id])).toEqual([[1, f.pairingId], [2, out.pairingId]]);
  });

  it('a replacement inherits the replaced tablet\'s register N, so the receipt series continues (same register row, no new number)', async () => {
    const f = await fixture();
    await sql`update pos_terminals set terminal_no = 3 where store_id = ${f.storeId}`;
    const before = (await tills(f))[0]!;
    const out = await setUp(f, f.manager, { label: 'Spare tablet', replacePairingId: f.pairingId, replaceConfirm: await liveLabel(f).then((l) => `  ${l!.toUpperCase()} `) });
    expect(out.terminalNo).toBe(3);
    expect(out.replaced?.id).toBe(f.pairingId);
    const after = await tills(f);
    expect(after, 'mutant: a new register was created instead of inheriting').toEqual([{ id: before.id, terminal_no: 3, pairing_id: out.pairingId }]);
    expect((await snapshotFor(f, out.pairingId)).body.store).toMatchObject({ terminalNo: 3 });
  });

  it('with a second, unused register in the store, a replacement still takes ITS OWN tablets register (not the spare, not a new number)', async () => {
    const f = await fixture();
    await sql`insert into pos_terminals (org_id, store_id, terminal_no, created_by) values (${f.orgId}, ${f.storeId}, 2, ${f.adminId})`;
    const own = (await tills(f)).find((t) => t.terminal_no === 1)!;
    const out = await setUp(f, f.manager, { label: 'Spare tablet', replacePairingId: f.pairingId, replaceConfirm: (await liveLabel(f))! });
    expect(out.terminalId, 'mutant: the replaced tablets register was not inherited').toBe(own.id);
    expect((await tills(f)).map((t) => [t.terminal_no, t.pairing_id])).toEqual([[1, out.pairingId], [2, null]]);
  });

  it('a register failure rolls EVERYTHING back: no new tablet, the old one still live', async () => {
    const f = await fixture();
    // revoke the live tablet; two free registers (1 and 99) mean "next number" = 100, which no store may have
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    await sql`insert into pos_terminals (org_id, store_id, terminal_no, created_by) values (${f.orgId}, ${f.storeId}, 99, ${f.adminId})`;
    const pairingsBefore = await pairingCount(f);
    await expectRefusal(setUp(f, f.manager), /no free cash register number/);
    expect(await pairingCount(f), 'mutant: the pairing was written outside the transaction').toBe(pairingsBefore);
    expect(await liveLabel(f)).toBeNull();
  });
});

describe('S3 who may set a tablet up (capability pair_pos_tablet, store-scoped; every ✅ has its ✗)', () => {
  it('✅ the store\'s manager and an admin may', async () => {
    const a = await fixture();
    await storeWithNothing(a);
    await expect(setUp(a, a.manager)).resolves.toMatchObject({ terminalNo: 1 });
    const b = await fixture();
    await storeWithNothing(b);
    await expect(setUp(b, b.admin)).resolves.toMatchObject({ terminalNo: 1 });
  });

  it('✗ a manager of ANOTHER store and a counter staff member are refused, and nothing is written', async () => {
    const f = await fixture();
    const before = await pairingCount(f);
    for (const who of [f.managerOther, f.counter]) {
      const err = await setUp(f, who, { replacePairingId: f.pairingId, replaceConfirm: await liveLabel(f) as string }).then(() => null, (e: unknown) => e);
      expect(err, 'mutant: set-up did not check the capability at the store').toBeInstanceOf(AuthorizationError);
    }
    expect(await pairingCount(f)).toBe(before);
    expect(await liveLabel(f)).not.toBeNull();
  });

  it('✗ the refusal comes BEFORE the replace check: another store\'s manager is never told the live tablet\'s name', async () => {
    const f = await fixture();
    // wrong confirm on purpose: the retype sentence would name the tablet; an authorization refusal must win
    const err = await setUp(f, f.managerOther, { replacePairingId: f.pairingId, replaceConfirm: 'wrong' }).then(() => null, (e: unknown) => e);
    expect(err, 'mutant: authorize moved after the retype check').toBeInstanceOf(AuthorizationError);
    expect(String((err as Error).message)).not.toContain(String(await liveLabel(f)));
  });
});

describe('S3 replacing a live tablet needs its name retyped', () => {
  it('a wrong or empty retype writes nothing; the right one (case and spaces ignored) replaces it', async () => {
    const f = await fixture();
    const live = (await liveLabel(f))!;
    const before = await pairingCount(f);
    for (const bad of ['', 'Malvar counter', `${live}x`]) {
      await expectRefusal(setUp(f, f.manager, { replacePairingId: f.pairingId, replaceConfirm: bad }), `Type the tablet's name exactly ("${live}") to replace it.`); // mutant: any retype accepted
    }
    expect(await pairingCount(f)).toBe(before);
    expect(await liveLabel(f)).toBe(live);
    await expect(setUp(f, f.manager, { label: 'Next', replacePairingId: f.pairingId, replaceConfirm: `  ${live.toUpperCase()}  ` })).resolves.toMatchObject({ replaced: { id: f.pairingId } });
    expect(await liveLabel(f)).toBe('Next');
  });
});

describe('S3 a set-up tablet stays set up (Ian, 30 Nov 2026)', () => {
  it('a browser whose cookie names a LIVE tablet is refused with the sentence, even for an admin; nothing is written', async () => {
    const f = await fixture();
    const before = await pairingCount(f);
    const err = await setUp(f, f.admin, { deviceToken: f.pairingToken, replacePairingId: f.pairingId, replaceConfirm: await liveLabel(f) as string }).then(() => null, (e: unknown) => e);
    expect(err, 'mutant: the live-cookie check was skipped').toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toBe(tabletAlreadySetUpSentence(f.storeName, (await liveLabel(f))!));
    expect((err as RefusalError).userMessage).toMatch(/remove it on the Tablets page \(any device\) first/);
    expect(await pairingCount(f)).toBe(before);
  });

  it('a REMOVED tablet\'s cookie is dead: set-up is offered again (after Remove, the tablet may be set up)', async () => {
    const f = await fixture();
    const label = (await liveLabel(f))!;
    await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.admin, { pairingId: f.pairingId, confirmLabel: label }));
    await expect(setUp(f, f.admin, { deviceToken: f.pairingToken })).resolves.toMatchObject({ terminalNo: 2 });
  });

  it('an old revoked cookie, an unknown cookie and no cookie never block set-up', async () => {
    const f = await fixture();
    await storeWithNothing(f);
    await expect(setUp(f, f.manager, { deviceToken: f.pairingRevokedToken })).resolves.toBeTruthy();
    const g = await fixture();
    await storeWithNothing(g);
    await expect(setUp(g, g.manager, { deviceToken: newSessionToken() })).resolves.toBeTruthy();
    expect(posTabletTokenHash(newSessionToken())).toBeTruthy();
  });
});
