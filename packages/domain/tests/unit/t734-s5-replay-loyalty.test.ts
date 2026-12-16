import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import type { Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows } from '../../src/replay/match-rows';
import { derivedUuid, heldPoints, legacyPhoneId, msOf, parseLedgerEntry, parseLog, parseMember, parseRedemption, parseReward } from '../../src/replay/loyalty-v1';
import { replayRun, wipeReplay, type ReplayPorts } from '../../src/replay/run';
import { CHANGED_IN_V1, isExpectedRefusal } from '../../src/replay/constants';
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS } from '../../src/replay/kinds';
import { isOrgKind, type OrgReplayKind, type V1Doc } from '../../src/replay/types';

/** T-734 S5: the v1 loyalty documents read as plain checks, the match in points, and the harness running an org-wide kind with in-memory ports. */

/** A whole bcrypt hash: $2b$, cost 10, 22 characters of salt and 31 of hash. */
const BCRYPT = '$2b$10$' + 'a'.repeat(22) + 'b'.repeat(31);

describe('T-734 S5 v1 documents', () => {
  it('a reward: whole-number cost, fixed or percent, allow- and opt-out lists, 0 / null cap = unlimited', () => {
    const ok = parseReward({ name: ' 50 off ', pointsCost: 60, type: 'fixed', value: 50, applicableStoreIds: ['a'], disabledStoreIds: ['b'], maxClaimsPerStore: 0 });
    expect(ok).toMatchObject({ ok: true, value: { name: '50 off', pointsCost: 60, kind: 'fixed', value: '50.00', maxPerVisit: 1, maxClaimsPerStore: null, active: true, applicableStoreIds: ['a'], disabledStoreIds: ['b'] } });
    expect(parseReward({ name: 'x', pointsCost: 60.5, type: 'fixed', value: 1 })).toMatchObject({ ok: false });
    expect(parseReward({ name: 'x', pointsCost: 60, type: 'percent', value: 101 })).toMatchObject({ ok: false });
    expect(parseReward({ name: 'x', pointsCost: 60, type: 'bogof', value: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('bogof') });
    expect(parseReward({ name: 'x', pointsCost: 60, type: 'fixed', value: 1, isActive: false })).toMatchObject({ ok: true, value: { active: false } });
  });

  it('a member: the doc id is the phone; a whole non-negative balance; only a bcrypt hash is kept; a parked record has no hash', () => {
    const m = parseMember('0917 123 4567', { name: 'Mia', pointsBalance: 12, passwordHash: BCRYPT, bday: '1990-05-06T00:00:00Z' }, false);
    expect(m).toMatchObject({ ok: true, value: { phone: '+639171234567', balance: 12, birthday: '1990-05-06' } });
    expect(m.ok && m.value.bcryptHash).toMatch(/^\$2b\$/);
    expect(parseMember('09171234567', { passwordHash: 'plain', pointsBalance: 1 }, false)).toMatchObject({ ok: true, value: { bcryptHash: null } });
    expect(parseMember('09171234567', { passwordHash: BCRYPT, pointsBalance: 1, status: 'parked' }, true)).toMatchObject({ ok: true, value: { bcryptHash: null } });
    expect(parseMember('abc', {}, false)).toMatchObject({ ok: false });
    // The real customer doc: createdAt/updatedAt Timestamps, storeVisits, visitCount are ignored; email may be null.
    const real = { address: 'Lipa', bday: '1990-05-06', createdAt: { _seconds: 1, _nanoseconds: 0 }, email: null, name: 'Mia', phone: '09171234567', pointsBalance: 40, storeVisits: { S1: 2 }, updatedAt: { _seconds: 2, _nanoseconds: 0 }, visitCount: 3 };
    expect(parseMember('09171234567', real, false)).toMatchObject({ ok: true, value: { name: 'Mia', email: null, address: 'Lipa', birthday: '1990-05-06', balance: 40, bcryptHash: null } });
    // A parked record: keyed by id; the phone is the id when it looks like one, else a legacyIds entry, else refused; no pointsBalance is refused, never guessed.
    const parked = { altNames: [], createdAtMs: 1, emails: ['m@x.ph'], firstVisitMs: 1, id: 'L1', lastVisitMs: 2, ledgerRows: 4, legacyIds: ['L-9', '0917 123 4567'], legacyPoints: 90, name: 'Old Mia', newPoints: 45, source: 'legacy', status: 'parked', updatedAtMs: 3, warnings: [] };
    expect(legacyPhoneId('L1', parked)).toBe('0917 123 4567');
    expect(legacyPhoneId('09171234567', parked)).toBe('09171234567');
    // Ruling (v1 legacy claim transfers newPoints only): a parked record lands with balance = newPoints; legacyPoints and any pointsBalance are ignored; no newPoints = 0.
    expect(parseMember(legacyPhoneId('L1', parked), { ...parked, pointsBalance: 7 }, true)).toMatchObject({ ok: true, value: { balance: 45 } });
    const { newPoints: _np, ...noNew } = parked;
    expect(parseMember(legacyPhoneId('L1', noNew), noNew, true)).toMatchObject({ ok: true, value: { balance: 0 } });
    expect(parseMember(legacyPhoneId('L1', parked), { ...parked, newPoints: 1.5 }, true)).toMatchObject({ ok: false, reason: expect.stringContaining('newPoints') });
    expect(parseMember(legacyPhoneId('L1', parked), { ...parked, newPoints: -2 }, true)).toMatchObject({ ok: false });
    expect(parseMember(legacyPhoneId('L1', parked), parked, true)).toMatchObject({ ok: true, value: { phone: '+639171234567', email: 'm@x.ph', balance: 45, bcryptHash: null } });
    expect(parseMember(legacyPhoneId('L1', { ...parked, legacyIds: ['L-9'] }), { ...parked, newPoints: 1, legacyIds: ['L-9'] }, true)).toMatchObject({ ok: false, reason: expect.stringContaining('no phone') });
    expect(parseMember('09171234567', { pointsBalance: 1.5 }, false)).toMatchObject({ ok: false });
    expect(parseMember('09171234567', { pointsBalance: -1 }, false)).toMatchObject({ ok: false });
  });

  it('a parked record that was CLAIMED in v1 is skipped (grey), never landed again; only "parked" lands [kills: a claimed record replaying its newPoints a second time]', () => {
    const parked = { id: 'L1', name: 'Old Mia', legacyIds: ['0917 123 4567'], newPoints: 45, status: 'parked' };
    expect(parseMember('09171234567', parked, true)).toMatchObject({ ok: true, value: { balance: 45 } });
    const claimed = parseMember('09171234567', { ...parked, status: 'claimed', claimedPhone: '09171234567' }, true);
    expect(claimed).toMatchObject({ ok: false, reason: expect.stringMatching(/^claimed in v1/) });
    expect(isExpectedRefusal(claimed.ok ? null : claimed.reason)).toBe(true);
    // Nothing else is read as parked: a missing or odd status is refused, not guessed.
    expect(parseMember('09171234567', { ...parked, status: 'unclaimed' }, true)).toMatchObject({ ok: false, reason: expect.stringContaining('unclaimed') });
    expect(parseMember('09171234567', { ...parked, status: undefined }, true)).toMatchObject({ ok: false });
    // A live customer has no status and is untouched by the rule.
    expect(parseMember('09171234567', { pointsBalance: 3, status: 'claimed' }, false)).toMatchObject({ ok: true, value: { balance: 3 } });
  });

  it('numbers are real whole numbers inside int4: "1e3", "0x10", a string, 3e9, -1 and 1.5 are refused with a reason, never retried [kills: a numeric string or an overflow reaching Postgres]', () => {
    for (const bad of ['1e3', '0x10', '12', 3e9, 2_147_483_648, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseMember('09171234567', { pointsBalance: bad }, false), `member ${String(bad)}`).toMatchObject({ ok: false, reason: expect.stringContaining('pointsBalance') });
      expect(parseMember('09171234567', { newPoints: bad, status: 'parked' }, true), `parked ${String(bad)}`).toMatchObject({ ok: false });
      expect(parseReward({ name: 'x', pointsCost: bad, type: 'fixed', value: 1 }), `reward ${String(bad)}`).toMatchObject({ ok: false });
      expect(parseRedemption('c', { code: 'ABCDEF', phone: '09171234567', rewardId: 'rw', pointsCost: bad, status: 'cancelled', createdAtClientMs: 1, expiresAtMs: 2 }, new Date()), `code ${String(bad)}`).toMatchObject({ ok: false });
    }
    for (const bad of ['1e3', '0x10', '5', 3e9, 1.5]) expect(parseLedgerEntry({ type: 'earn', points: bad }), `ledger ${String(bad)}`).toMatchObject({ ok: false });
    expect(parseLedgerEntry({ type: 'earn_reversal', points: -3, requestedPoints: '5', shortfall: '2' })).toMatchObject({ ok: true, value: { shortfall: 0 } });
    expect(parseMember('09171234567', { pointsBalance: 2_147_483_647 }, false)).toMatchObject({ ok: true, value: { balance: 2_147_483_647 } });
    expect(parseReward({ name: 'x', pointsCost: 1, type: 'fixed', value: '50' })).toMatchObject({ ok: false });
    expect(parseReward({ name: 'x', pointsCost: 1, type: 'fixed', value: 1e12 })).toMatchObject({ ok: false });
  });

  it('only a whole bcrypt hash is carried: $2a/b/x/y, two cost digits, 53 characters; a short or odd one is dropped [kills: a prefix-only check]', () => {
    const hashOf = (h: string) => parseMember('09171234567', { pointsBalance: 1, passwordHash: h }, false);
    for (const prefix of ['$2a$10$', '$2b$12$', '$2x$10$', '$2y$04$']) expect(hashOf(prefix + 'a'.repeat(53)), prefix).toMatchObject({ ok: true, value: { bcryptHash: prefix + 'a'.repeat(53) } });
    for (const bad of ['$2b$10$' + 'a'.repeat(52), '$2b$10$' + 'a'.repeat(54), '$2b$1$' + 'a'.repeat(53), '$2c$10$' + 'a'.repeat(53), '$2b$10$' + 'a'.repeat(52) + '!', '$2b$']) {
      expect(hashOf(bad), bad).toMatchObject({ ok: true, value: { bcryptHash: null } });
    }
  });

  it('a ledger entry: v1 type to v2 kind, sign by kind (never trusted from the document), a take-back keeps its shortfall', () => {
    expect(parseLedgerEntry({ type: 'earn', points: 5 })).toMatchObject({ ok: true, value: { kind: 'earn', points: 5 } });
    expect(parseLedgerEntry({ type: 'redeem', points: 60 })).toMatchObject({ ok: true, value: { kind: 'redeem', points: -60 } });
    expect(parseLedgerEntry({ type: 'redeem', points: -60 })).toMatchObject({ ok: true, value: { points: -60 } });
    expect(parseLedgerEntry({ type: 'redeem_refund', points: 60 })).toMatchObject({ ok: true, value: { kind: 'return_redeem', points: 60 } });
    expect(parseLedgerEntry({ type: 'earn_reversal', points: -3, requestedPoints: 5 })).toMatchObject({ ok: true, value: { kind: 'reverse_earn', points: -3, shortfall: 2 } });
    expect(parseLedgerEntry({ type: 'earn_reversal', points: 0, requestedPoints: 5 })).toMatchObject({ ok: true, value: { points: 0, shortfall: 5 } });
    expect(parseLedgerEntry({ type: 'earn_reversal', points: 0 })).toMatchObject({ ok: false });
    expect(parseLedgerEntry({ type: 'transfer_out', points: 9 })).toMatchObject({ ok: true, value: { kind: 'transfer_out', points: -9 } });
    expect(parseLedgerEntry({ type: 'earn', points: 0 })).toMatchObject({ ok: false });
    expect(parseLedgerEntry({ type: 'mystery', points: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('mystery') });
    expect(parseLedgerEntry({ type: 'earn', points: 1.5 })).toMatchObject({ ok: false });
    // The real v1 entry: `amount` is the bill's pesos, never read as points; createdAt is a Timestamp.
    const real = { amount: 1250, createdAt: { _seconds: 10, _nanoseconds: 0 }, createdByUid: 'u', points: 12, receiptId: 'RC', sessionId: 'SS', storeId: 'S1', storeName: 'Lipa', type: 'earn' };
    expect(parseLedgerEntry(real)).toMatchObject({ ok: true, value: { kind: 'earn', points: 12, atMs: 10_000, receiptId: 'RC', sessionId: 'SS', storeId: 'S1' } });
    expect(parseLedgerEntry({ ...real, points: undefined })).toMatchObject({ ok: false });
  });

  it('a code: active and unexpired is held, active and expired released, applied with a receipt is paid; held points follow v1 pointsReserved', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const base = { code: 'abcdef', phone: '09171234567', rewardId: 'rw', pointsCost: 60, createdAtClientMs: now.getTime() - 1000, appliedStoreId: 'S1', appliedSessionId: 'SS' };
    const held = parseRedemption('c', { ...base, status: 'active', expiresAtMs: now.getTime() + 1000 }, now);
    expect(held).toMatchObject({ ok: true, value: { code: 'ABCDEF', status: 'held', phone: '+639171234567', storeId: 'S1' } });
    expect(parseRedemption('c', { ...base, status: 'active', expiresAtMs: now.getTime() - 1 }, now)).toMatchObject({ ok: true, value: { status: 'released' } });
    const paid = parseRedemption('c', { ...base, status: 'applied', expiresAtMs: now.getTime() - 1, appliedAtMs: now.getTime(), appliedReceiptId: 'RC' }, now);
    expect(paid).toMatchObject({ ok: true, value: { status: 'applied', receiptId: 'RC' } });
    const unpaid = parseRedemption('c', { ...base, status: 'applied', expiresAtMs: now.getTime() + 5, appliedAtMs: now.getTime() }, now);
    expect(held.ok && heldPoints(held.value)).toBe(60);
    expect(paid.ok && heldPoints(paid.value)).toBe(0);
    expect(unpaid.ok && heldPoints(unpaid.value)).toBe(60);
    expect(parseRedemption('c', { ...base, status: 'applied', expiresAtMs: 1, appliedAtMs: 1, refundedAtMs: 2 }, now)).toMatchObject({ ok: true, value: { status: 'released' } });
    expect(parseRedemption('c', { ...base, code: 'ABCDE0', status: 'active', expiresAtMs: 1 }, now)).toMatchObject({ ok: false });
    expect(parseRedemption('c', { ...base, status: 'weird', expiresAtMs: 1 }, now)).toMatchObject({ ok: false });
  });

  it('a log: a failure is recognised by its type name; createdAt reads a Firestore Timestamp (toMillis, {_seconds,_nanoseconds}) or ISO', () => {
    const base = { actorUid: 'u', amount: null, customerName: 'Mia', logId: 'l', phone: '09171234567', points: null, sessionId: 's', source: 'pos', storeId: 'S1', storeName: 'Lipa' };
    expect(parseLog('l', { ...base, type: 'login_failed', createdAt: { _seconds: 5, _nanoseconds: 250_000_000 } })).toMatchObject({ ok: true, value: { failure: true, atMs: 5250, phone: '+639171234567' } });
    expect(parseLog('l', { ...base, type: 'login', createdAt: { toMillis: () => 7 } })).toMatchObject({ ok: true, value: { failure: false, atMs: 7 } });
    expect(parseLog('l', { ...base, type: 'login', createdAt: '2026-12-16T00:00:00Z' })).toMatchObject({ ok: true, value: { atMs: Date.UTC(2026, 11, 16) } });
    expect(parseLog('l', { ...base, createdAt: { _seconds: 1 } })).toMatchObject({ ok: false });
    expect(msOf({ _seconds: 2 })).toBe(2000);
    expect(msOf('2026-12-16T00:00:00Z')).toBe(Date.UTC(2026, 11, 16));
  });

  it('a derived uuid is stable, shaped like a uuid, and differs by namespace and text', () => {
    const a = derivedUuid('session', 'S1');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(derivedUuid('session', 'S1')).toBe(a);
    expect(derivedUuid('receipt', 'S1')).not.toBe(a);
    expect(derivedUuid('session', 'S2')).not.toBe(a);
  });
});

describe('T-734 S5 the registry', () => {
  it('registers the five loyalty kinds as ORG-WIDE points kinds in order; the default kinds stay sales_day only', () => {
    const names = ['loyalty_reward', 'loyalty_member', 'loyalty_ledger', 'loyalty_redemption', 'loyalty_log'];
    const kinds = names.map((n) => REPLAY_KINDS[n]!);
    expect(kinds.every((k) => k && isOrgKind(k) && k.unit === 'points')).toBe(true);
    expect(kinds.map((k) => k.order)).toEqual([1, 2, 3, 4, 5]);
    expect(kinds.filter((k) => (k as OrgReplayKind).mutable).map((k) => k.kind)).toEqual(['loyalty_reward', 'loyalty_member', 'loyalty_redemption']);
    expect([...DEFAULT_REPLAY_KINDS]).toEqual(['sales_day']);
  });
});

const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'p', v1Hash: 'h', state: 'landed', v2Table: 't', v2Id: 'i', reason: null, v1Amount: '0.00', createdAt: new Date(), ...o }) as V1ReplayLinkRow;

describe('T-734 S5 the match in points', () => {
  const orgKinds = new Set(['loyalty_member']);
  const units = { loyalty_member: 'points' as const };
  const base = { storeNames: new Map<string, string>(), units, orgKinds };

  it('compares whole points exactly and shows integers, never pesos', () => {
    const links = [link({ kind: 'loyalty_member', storeId: null, businessDate: null, v1Amount: '1980.00' }), link({ kind: 'loyalty_member', storeId: null, businessDate: null, v1Amount: '20.00', v1Path: 'q' })];
    const eq = buildMatchRows({ ...base, links, v2: [{ kind: 'loyalty_member', storeId: null, businessDate: null, count: 2, amount: '2000' }] });
    expect(eq).toHaveLength(1);
    expect(eq[0]).toMatchObject({ unit: 'points', storeId: null, businessDate: '', v1Amount: '2000', v2Amount: '2000', difference: '0', state: 'green' });
    const off = buildMatchRows({ ...base, links, v2: [{ kind: 'loyalty_member', storeId: null, businessDate: null, count: 2, amount: '1999' }] });
    expect(off[0]).toMatchObject({ v2Amount: '1999', difference: '-1', state: 'red' });
  });

  it('is red with a refused record, red with a changed one; AMBER when equal but a v1_sync row was needed, and red once the ledger is known complete', () => {
    const v2 = [{ kind: 'loyalty_member', storeId: null, businessDate: null, count: 1, amount: '5', synced: 1 }];
    const ok = [link({ kind: 'loyalty_member', storeId: null, businessDate: null, v1Amount: '5.00' })];
    expect(buildMatchRows({ ...base, links: ok, v2 })[0]!.state).toBe('amber');
    expect(buildMatchRows({ ...base, links: ok, v2, ledgerComplete: true })[0]!.state).toBe('red');
    expect(buildMatchRows({ ...base, links: ok, v2: [{ ...v2[0]!, synced: 0 }] })[0]!.state).toBe('green');
    expect(buildMatchRows({ ...base, links: [link({ ...ok[0], state: 'refused', v2Table: null, v2Id: null, reason: 'no' })], v2: [{ ...v2[0]!, synced: 0, count: 0, amount: '0' }] })[0]!.state).toBe('red');
    expect(buildMatchRows({ ...base, links: [link({ ...ok[0], reason: CHANGED_IN_V1 })], v2: [{ ...v2[0]!, synced: 0 }] })[0]!.state).toBe('red');
  });

  it('a claimed parked record is grey: counted as expected, never red, and not in the v1 figure [kills: a skipped claimed record turning the match red]', () => {
    const ok = link({ kind: 'loyalty_member', storeId: null, businessDate: null, v1Amount: '5.00' });
    const claimed = link({ kind: 'loyalty_member', storeId: null, businessDate: null, v1Path: 'c', state: 'refused', v2Table: null, v2Id: null, v1Amount: null, reason: 'claimed in v1: its points already went to the member who claimed it' });
    const rows = buildMatchRows({ ...base, links: [ok, claimed], v2: [{ kind: 'loyalty_member', storeId: null, businessDate: null, count: 1, amount: '5', synced: 0 }] });
    expect(rows[0]).toMatchObject({ v1Count: 1, v2Count: 1, state: 'green', refused: 0 });
  });

  it('leaves pesos alone: a store kind keeps centavos and still needs a store and a date', () => {
    const rows = buildMatchRows({ storeNames: new Map([['s1', 'Lipa']]), links: [link({ v1Amount: '10.50' }), link({ storeId: null, v1Path: 'x' })], v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '10.50' }] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ unit: 'php', storeName: 'Lipa', v1Amount: '10.50', v2Amount: '10.50', state: 'green' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The harness running an org-wide kind, with in-memory ports
// ---------------------------------------------------------------------------------------------------------------------
const ORG = 'org1';
const ACTOR = { personId: 'replay', orgId: ORG };

function makeOrgPorts(docs: () => V1Doc[], opts: { updateRefuses?: boolean } = {}) {
  const links = new Map<string, V1ReplayLinkRow>();
  const calls: string[] = [];
  let n = 0;
  const kind: OrgReplayKind = {
    kind: 'loyalty_member',
    label: 'Members',
    order: 2,
    scope: 'org',
    unit: 'points',
    mutable: true,
    listOrg: async () => docs(),
    v1Amount: (d) => money(`${Number(d.data['points'] ?? 0)}.00`),
    land: async (_tx, _a, doc, _c, meta) => {
      calls.push(`land:${doc.path}:${meta.linkId}`);
      if (doc.data['bad']) return { refused: 'bad record' };
      return { v2Table: 'loyalty_members', v2Id: `m${++n}` };
    },
    update: async (_tx, _a, doc) => {
      calls.push(`update:${doc.path}`);
      return opts.updateRefuses ? { refused: 'cannot' } : 'updated';
    },
    settle: async () => {
      calls.push('settle');
      return { settled: 0, notes: [] };
    },
    v2Org: async () => ({ count: 0, amount: '0', synced: 0 }),
    wipeGuard: async () => null,
    wipe: async (_tx, _a, l) => {
      calls.push(`wipe:${l.v1Path}`);
      return 'wiped';
    },
  };
  const key = (k: string, p: string) => `${k}|${p}`;
  const ports = {
    inTx: async <T,>(_o: string, fn: (tx: Tx) => Promise<T>) => fn({} as Tx),
    prepare: async () => ({ actor: ACTOR, stores: [{ storeId: 's1', name: 'Lipa', v1StoreId: 'V1' }, { storeId: 's2', name: 'Malvar', v1StoreId: 'V2' }] }),
    // A store whose last day on v1 is long past must NOT cut an org-wide kind.
    lastDay: async () => '2000-01-01',
    repo: {
      insertRun: async () => ({ id: 'run' }),
      finishRun: async () => undefined,
      getLink: async (_t: Tx, _o: string, k: string, p: string) => links.get(key(k, p)),
      insertLink: async (_t: Tx, _o: string, k: string, p: string, f: Record<string, unknown>) => {
        const id = (f['id'] as string | undefined) ?? `L${links.size + 1}`;
        links.set(key(k, p), { id, orgId: _o, kind: k, v1Path: p, createdAt: new Date(), reason: null, ...f } as unknown as V1ReplayLinkRow);
        return { id };
      },
      rewriteLink: async (_t: Tx, _o: string, id: string, f: Record<string, unknown>) => {
        for (const [k, v] of links) if (v.id === id) links.set(k, { ...v, ...f, id } as unknown as V1ReplayLinkRow);
      },
      setLinkReason: async (_t: Tx, _o: string, id: string, reason: string | null) => {
        for (const [k, v] of links) if (v.id === id) links.set(k, { ...v, reason });
      },
      deleteLink: async (_t: Tx, _o: string, id: string) => {
        for (const [k, v] of links) if (v.id === id) links.delete(k);
      },
      listLinks: async (_t: Tx, _o: string, i: { kinds?: readonly string[]; storeIds?: readonly string[]; from?: string; to?: string }) => {
        calls.push(`list:${JSON.stringify(i)}`);
        return [...links.values()].filter((l) => !i.kinds || i.kinds.includes(l.kind));
      },
    },
    auditWipe: async () => undefined,
    lister: { list: async () => [] },
    kinds: { loyalty_member: kind },
    ctx: {},
  } as unknown as ReplayPorts;
  return { ports, links, calls };
}
const run = (kinds = ['loyalty_member']) => ({ orgId: ORG, operatorId: 'admin', kinds, from: '2026-12-01', to: '2026-12-02' });
const doc = (id: string, data: Record<string, unknown> = {}): V1Doc => ({ path: `customers/h:${id}`, data: { points: 1, ...data } });

describe('T-734 S5 the harness runs an org-wide kind', () => {
  it('runs ONCE (not per store), ignores a store\'s last day, writes links with no store and no date, stamps the link id on the landing, then settles', async () => {
    const { ports, links, calls } = makeOrgPorts(() => [doc('a'), doc('b', { bad: true })]);
    const r = await replayRun(run(), ports);
    expect(r).toMatchObject({ status: 'succeeded', counts: { seen: 2, landed: 1, refused: 1 } });
    const all = [...links.values()];
    expect(all.every((l) => l.storeId === null && l.businessDate === null)).toBe(true);
    const landed = all.find((l) => l.state === 'landed')!;
    expect(calls.find((c) => c.startsWith('land:customers/h:a:'))).toBe(`land:customers/h:a:${landed.id}`);
    expect(calls[calls.length - 1]).toBe('settle');
    expect(calls.filter((c) => c.startsWith('land:')).length).toBe(2); // two records, once each - not 2 x 2 stores
  });

  it('a changed document of a mutable kind is updated in place (link rewritten with the new hash, not red); a re-run of the unchanged does nothing', async () => {
    let data: Record<string, unknown> = { points: 1 };
    const { ports, links, calls } = makeOrgPorts(() => [{ path: 'customers/h:a', data }]);
    await replayRun(run(), ports);
    const first = links.get('loyalty_member|customers/h:a')!;
    await replayRun(run(), ports);
    expect(calls.filter((c) => c.startsWith('update:'))).toHaveLength(0);
    data = { points: 7 };
    const r = await replayRun(run(), ports);
    expect(r.counts).toMatchObject({ landed: 1, changedInV1: 0, refused: 0 });
    expect(calls.filter((c) => c.startsWith('update:'))).toHaveLength(1);
    const after = links.get('loyalty_member|customers/h:a')!;
    expect(after.v1Hash).not.toBe(first.v1Hash);
    expect(after.v1Amount).toBe('7.00');
    expect(after.reason).toBeNull();
    expect(after.v2Id).toBe(first.v2Id);
  });

  it('a change that cannot be applied is flagged "changed in v1" (red) and counted; the v2 record is kept', async () => {
    let data: Record<string, unknown> = { points: 1 };
    const { ports, links } = makeOrgPorts(() => [{ path: 'customers/h:a', data }], { updateRefuses: true });
    await replayRun(run(), ports);
    data = { points: 2 };
    const r = await replayRun(run(), ports);
    expect(r.counts.changedInV1).toBe(1);
    expect(links.get('loyalty_member|customers/h:a')!.reason).toBe(CHANGED_IN_V1);
  });

  it('wipe selects an org-wide kind\'s links by kind alone (not by the command\'s dates or stores) and removes them', async () => {
    const { ports, links, calls } = makeOrgPorts(() => [doc('a')]);
    await replayRun(run(), ports);
    const w = await wipeReplay(run(), ports);
    expect(w.counts.wiped).toBe(1);
    expect(links.size).toBe(0);
    const listed = calls.filter((c) => c.startsWith('list:')).pop()!;
    expect(listed).toBe('list:{"kinds":["loyalty_member"]}');
  });

  it('a guard that says no stops the whole kind with one sentence and removes nothing', async () => {
    const { ports, links } = makeOrgPorts(() => [doc('a')]);
    await replayRun(run(), ports);
    (ports.kinds['loyalty_member'] as OrgReplayKind & { wipeGuard: () => Promise<string | null> }).wipeGuard = async () => 'v2 holds its own rows';
    const w = await wipeReplay(run(), ports);
    expect(w.status).toBe('failed');
    expect(w.counts.errorNotes.join(' ')).toContain('v2 holds its own rows');
    expect(w.counts.wiped).toBe(0);
    expect(links.size).toBe(1);
  });
});
