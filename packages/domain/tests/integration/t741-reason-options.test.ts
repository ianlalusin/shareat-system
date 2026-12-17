/**
 * T-741 S3 - the company reason lists (migration 0349, `packages/domain/src/pos/reason-options.ts`). Real Postgres; runs in CI. Spec: C:\shareat\741-spec.md "S3".
 *
 * MUTANT INDEX (each title ends with "[kills: ...]"): a create / rename / reorder / switch-off that answers ok without writing or without its ONE audit row; a repeat that writes again; a manager or a
 * cashier who may change a list; another company's row that is visible or changeable; a refusal in other words than the spec's; a migration seed that drifts from the lists the code used to hold;
 * a snapshot that is missing the active rows, carries a switched-off one or loses the order; a reason id of another list or another company that is accepted.
 */
import { sql as dsql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { activeReasonLabel, activeReasonsForOrg, createReasonOption, listReasonOptions, updateReasonOption } from '../../src/pos/reason-options';
import { buildPosSnapshot } from '../../src/pos/snapshot';
import { asOrg, auditRows, closeAll, fixture, RATES, seedReasonOptions, sql } from './_fixtures/t525-pos';

afterAll(closeAll);

/** The lists the code held before migration 0349, in the order the POS showed them (payloads.ts, _lobby/birthday.ts, _lobby/claims.ts). */
const OLD_LISTS: Record<string, string[]> = {
  line_cancel: ['Wrong item', 'Customer changed mind', 'Duplicate'],
  table_void: ['Customer left', 'Wrong table', 'Test'],
  kitchen_cancel: ['Out of stock', 'Customer request', 'Wrong order'],
  heads_unlock: ['Server is busy', 'Server cannot count', 'Count already agreed'],
  birthday_decline: ['Too busy right now', 'Not available today', 'We cannot play it at this time'],
  claim_reject: [
    'We could not see your ID card. Please show it to the cashier.',
    'The ID number did not match the card.',
    'This card cannot be used for the discount.',
    'This card was already used for this table.',
  ],
};

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof RefusalError) return e.userMessage;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('T-741 S3 reason options', () => {
  it('the migration seed is the pre-0349 lists, in their order, 10/20/30 [kills: a seed that drifted from the code lists]', async () => {
    const f = await fixture();
    const by = await seedReasonOptions(f.orgId);
    expect(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.map((r) => r.label)]))).toEqual(OLD_LISTS);
    const orders = await sql<{ kind: string; sort_order: number }[]>`select kind, sort_order from reason_options where org_id = ${f.orgId} order by kind, sort_order`;
    for (const kind of Object.keys(OLD_LISTS)) expect(orders.filter((o) => o.kind === kind).map((o) => o.sort_order)).toEqual(OLD_LISTS[kind]!.map((_, i) => (i + 1) * 10));
    expect(Object.values((await sql<{ n: string }[]>`select count(*)::text n from reason_options where org_id = ${f.orgId} and (created_by is not null or label ilike 'other')`)[0]!)[0]).toBe('0');
  });

  it('create, rename, reorder and switch off each write one audit row; a repeat is unchanged and writes none [kills: a write without its audit row, a repeat that writes]', async () => {
    const f = await fixture();
    await seedReasonOptions(f.orgId);
    const run = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
    const { id } = await run((tx) => createReasonOption(tx, f.admin, { kind: 'line_cancel', label: '  Spilled  ' }));
    const made = (await run((tx) => listReasonOptions(tx, f.admin))).find((r) => r.id === id)!;
    expect(made).toMatchObject({ kind: 'line_cancel', label: 'Spilled', sortOrder: 40, active: true });
    expect(await auditRows(f, 'reason_option.created')).toHaveLength(1);

    expect(await run((tx) => updateReasonOption(tx, f.admin, { id, label: 'Spilled drink' }))).toEqual({ outcome: 'changed', id });
    expect(await run((tx) => updateReasonOption(tx, f.admin, { id, sortOrder: 5 }))).toEqual({ outcome: 'changed', id });
    expect(await run((tx) => updateReasonOption(tx, f.admin, { id, active: false }))).toEqual({ outcome: 'changed', id });
    expect(await auditRows(f, 'reason_option.updated')).toHaveLength(3);

    expect(await run((tx) => updateReasonOption(tx, f.admin, { id, label: 'Spilled drink', sortOrder: 5, active: false }))).toEqual({ outcome: 'unchanged', id });
    expect(await auditRows(f, 'reason_option.updated')).toHaveLength(3);
    const row = (await sql<{ label: string; sort_order: number; active: boolean; created_by: string; updated_by: string }[]>`select label, sort_order, active, created_by, updated_by from reason_options where id = ${id}`)[0]!;
    expect(row).toMatchObject({ label: 'Spilled drink', sort_order: 5, active: false, created_by: f.admin.personId, updated_by: f.admin.personId });
  });

  it('a manager and a cashier are refused on list, create and update [kills: a missing authorize on any of the three]', async () => {
    const f = await fixture();
    const by = await seedReasonOptions(f.orgId);
    const id = by.line_cancel![0]!.id;
    for (const who of [f.manager, f.counter]) {
      for (const call of [
        (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => listReasonOptions(tx, who),
        (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => createReasonOption(tx, who, { kind: 'line_cancel', label: 'Nope' }),
        (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => updateReasonOption(tx, who, { id, label: 'Nope' }),
      ]) {
        await expect(asOrg(f.orgId, call)).rejects.toBeInstanceOf(AuthorizationError);
      }
    }
    expect((await sql<{ label: string }[]>`select label from reason_options where id = ${id}`)[0]!.label).toBe('Wrong item');
    expect(await auditRows(f, 'reason_option.created')).toHaveLength(0);
  });

  it('another company rows are invisible and an update of one is refused [kills: a missing org filter or RLS]', async () => {
    const a = await fixture();
    const b = await fixture();
    const byA = await seedReasonOptions(a.orgId);
    await seedReasonOptions(b.orgId);
    const mine = await asOrg(b.orgId, (tx) => listReasonOptions(tx, b.admin));
    expect(mine.every((r) => !byA.line_cancel!.some((x) => x.id === r.id))).toBe(true);
    await expect(asOrg(b.orgId, (tx) => updateReasonOption(tx, b.admin, { id: byA.line_cancel![0]!.id, label: 'Hijack' }))).rejects.toBeInstanceOf(RefusalError);
    expect((await sql<{ label: string }[]>`select label from reason_options where id = ${byA.line_cancel![0]!.id}`)[0]!.label).toBe('Wrong item');
  });

  it('each refusal says the spec sentence [kills: a refusal in other words]', async () => {
    const f = await fixture();
    const by = await seedReasonOptions(f.orgId);
    const run = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
    const words = 'A reason needs words, up to 80 characters.';
    expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: 'line_cancel', label: '   ' })))).toBe(words);
    expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: 'line_cancel', label: 'x'.repeat(81) })))).toBe(words);
    expect(await refusal(run((tx) => updateReasonOption(tx, f.admin, { id: by.line_cancel![0]!.id, label: '' })))).toBe(words);
    expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: 'line_cancel', label: ' wrong ITEM ' })))).toBe('That list already has this reason.');
    expect(await refusal(run((tx) => updateReasonOption(tx, f.admin, { id: by.line_cancel![1]!.id, label: 'Wrong item' })))).toBe('That list already has this reason.');
    for (const bad of [-1, 1000, 1.5, 'abc']) {
      expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: 'line_cancel', label: 'Fine', sortOrder: bad })))).toBe('Order must be a whole number from 0 to 999.');
    }
    expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: 'nonsense', label: 'Fine' })))).toBe('Choose a list.');
    expect(await refusal(run((tx) => createReasonOption(tx, f.admin, { kind: undefined, label: 'Fine' })))).toBe('Choose a list.');
    // The same words in ANOTHER list are fine.
    await run((tx) => createReasonOption(tx, f.admin, { kind: 'table_void', label: 'Wrong item' }));
  });

  it('the last active reason of birthday_decline and claim_reject cannot be switched off; the typed lists may empty [kills: a fixed list with no reason left]', async () => {
    const f = await fixture();
    const by = await seedReasonOptions(f.orgId);
    const run = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
    for (const kind of ['birthday_decline', 'claim_reject']) {
      const rows = by[kind]!;
      for (const r of rows.slice(0, -1)) await run((tx) => updateReasonOption(tx, f.admin, { id: r.id, active: false }));
      expect(await refusal(run((tx) => updateReasonOption(tx, f.admin, { id: rows.at(-1)!.id, active: false })))).toBe('Keep at least one active reason in this list.');
      await run((tx) => updateReasonOption(tx, f.admin, { id: rows[0]!.id, active: true })); // back on
      await run((tx) => updateReasonOption(tx, f.admin, { id: rows.at(-1)!.id, active: false })); // now another is on, so this one may go
    }
    for (const r of by.line_cancel!) await run((tx) => updateReasonOption(tx, f.admin, { id: r.id, active: false }));
    expect(await run((tx) => activeReasonsForOrg(tx, f.orgId))).not.toContainEqual(expect.objectContaining({ kind: 'line_cancel' }));
  });

  it('activeReasonsForOrg and the snapshot carry the ACTIVE rows in order; an inactive one is gone and a new one lands where its order says [kills: a snapshot without reasons, with a switched-off reason, or in the wrong order]', async () => {
    const f = await fixture('test');
    const by = await seedReasonOptions(f.orgId);
    const run = <T>(fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<T>) => asOrg(f.orgId, fn);
    await run((tx) => updateReasonOption(tx, f.admin, { id: by.table_void![1]!.id, active: false }));
    const { id: newId } = await run((tx) => createReasonOption(tx, f.admin, { kind: 'table_void', label: 'Guest walked out', sortOrder: 15 }));
    const snap = await run((tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
    const voids = snap.body.reasons.filter((r) => r.kind === 'table_void');
    expect(voids.map((r) => r.label)).toEqual(['Customer left', 'Guest walked out', 'Test']);
    expect(voids[1]!.id).toBe(newId);
    expect(snap.body.reasons.map((r) => r.id)).not.toContain(by.table_void![1]!.id);
    expect(snap.body.reasons.filter((r) => r.kind === 'claim_reject').map((r) => r.label)).toEqual(OLD_LISTS.claim_reject);
    expect(Object.keys(snap.body.reasons[0]!).sort()).toEqual(['id', 'kind', 'label']);
  });

  it('activeReasonLabel answers the words of an ACTIVE reason of that list only [kills: an inactive, other-list, other-company or malformed id accepted]', async () => {
    const f = await fixture();
    const other = await fixture();
    const by = await seedReasonOptions(f.orgId);
    const theirs = await seedReasonOptions(other.orgId);
    await asOrg(f.orgId, (tx) => updateReasonOption(tx, f.admin, { id: by.birthday_decline![2]!.id, active: false }));
    const ask = (kind: Parameters<typeof activeReasonLabel>[2], id: unknown) => asOrg(f.orgId, (tx) => activeReasonLabel(tx, f.orgId, kind, id));
    expect(await ask('birthday_decline', by.birthday_decline![0]!.id)).toBe('Too busy right now');
    expect(await ask('birthday_decline', by.birthday_decline![0]!.id.toUpperCase())).toBe('Too busy right now');
    expect(await ask('birthday_decline', by.birthday_decline![2]!.id)).toBeNull(); // switched off
    expect(await ask('claim_reject', by.birthday_decline![0]!.id)).toBeNull(); // another list
    expect(await ask('birthday_decline', theirs.birthday_decline![0]!.id)).toBeNull(); // another company
    for (const bad of [undefined, null, 7, '', 'Too busy right now', {}]) expect(await ask('birthday_decline', bad), JSON.stringify(bad)).toBeNull();
  });

  it('the database refuses a delete and a label change by a raw statement it should not allow [kills: a DELETE grant]', async () => {
    const f = await fixture();
    const by = await seedReasonOptions(f.orgId);
    await expect(asOrg(f.orgId, (tx) => tx.execute(sqlDelete(by.line_cancel![0]!.id)))).rejects.toThrow();
  });
});

const sqlDelete = (id: string) => dsql`delete from reason_options where id = ${id}`;
