import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql as dsql } from 'drizzle-orm';

/**
 * The `x-pos-signals` fingerprints of the 3-second state poll (`readPosState`), on real PostgreSQL:
 * who sees which fingerprint (capability), the throttled `pos_seen_at` heartbeat, that each change of a pending order / service call / lobby entry / birthday request /
 * feedback alert moves its fingerprint, that a failing signal read is isolated in a SAVEPOINT (the state poll still answers, with no signals), and how many statements a poll costs.
 */
const CTL = vi.hoisted(() => ({ failFeedback: false }));
vi.mock('@shareat/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...real,
    dinerFeedbackRepo: {
      ...real.dinerFeedbackRepo,
      // A REAL failed statement (division by zero), so the transaction is genuinely aborted unless a savepoint contains it.
      countOpenAlerts: async (tx: never, ...rest: never[]) => {
        if (CTL.failFeedback) await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(dsql`select 1/0`);
        return (real.dinerFeedbackRepo.countOpenAlerts as (...a: unknown[]) => Promise<number>)(tx, ...rest);
      },
    },
  };
});

import { withDinerPrincipal } from '@shareat/db';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';
import { issueDinerJoinCode, joinTableByCode } from '../../src/diner';
import { openStand, readPosState } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, sql, uuid, actorOf, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const LINK = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };
let f: Fx;
let manager: ReturnType<typeof actorOf>;
let nobody: ReturnType<typeof actorOf>;
let table: { sessionId: string; participantId: string };
let n = 0;

beforeAll(async () => {
  f = await fixture();
  manager = f.manager;
  nobody = actorOf(f.orgId, await makeStaff(f, 'Nora Nobody', ['serve_pos_ticket']));
  await sql`insert into lobby_stores (org_id, store_id, enabled, paused, max_live_entries, birthday_enabled, pos_seen_at) values (${f.orgId}, ${f.storeId}, true, false, 60, true, null)`;
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'pos poll signals test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [] } as never));
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  const joined = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `dev-${sessionId}`, ipHash: 'ip' }, issued.code));
  table = { sessionId, participantId: joined.participantId };
});
beforeEach(() => {
  CTL.failFeedback = false;
});

/** The version the screen holds after a first read, so the next read is the cheap 304 path. */
async function versionOf(): Promise<number> {
  const r = await readPosState(f.counter, { storeId: f.storeId, since: -1 });
  if (r.status !== 'ok') throw new Error('expected a body');
  return r.body.stateVersion;
}
async function sig(who: { orgId: string; personId: string }, touchLobby = true) {
  const r = await readPosState(who, { storeId: f.storeId, since: await versionOf(), touchLobby });
  expect(r.status).toBe('not_modified');
  return r.status === 'forbidden' ? undefined : r.signals;
}
const seenAt = async () => (await sql<{ t: Date | null }[]>`select pos_seen_at t from lobby_stores where store_id = ${f.storeId}`)[0]!.t;
const entry = async (o: { status?: string; ageHours?: number } = {}) => {
  const created = new Date(Date.now() - (o.ageHours ?? 0) * 3600e3);
  const [r] = await sql<{ id: string }[]>`
    insert into lobby_entries (org_id, store_id, source, code, display_name, party_size, status, device_hash, ip_hash, client_request_id, created_at, called_at)
    values (${f.orgId}, ${f.storeId}, 'lobby', ${String(1000 + ((n += 7) % 9000))}, 'Ana', 3, ${o.status ?? 'waiting'}, ${`d${n}`}, 'ip', ${`r${n}`}, ${created}, ${o.status === 'called' ? created : null}) returning id`;
  return r!.id;
};

describe('who sees which fingerprint', () => {
  it('a cashier on the paired tablet gets p, l and b; no f (a staff role has no manage_diner_feedback) [kills: signals without a capability check]', async () => {
    const s = await sig(f.counter);
    expect(s).toBeDefined();
    expect(s).toHaveProperty('p');
    expect(s).toHaveProperty('l');
    expect(s).toHaveProperty('b');
    expect(s).not.toHaveProperty('f');
  });

  it('a server-only person (refill, no record_sale) gets p but never the lobby or birthday fingerprints, even on the tablet [kills: l and b without record_sale]', async () => {
    const s = await sig(f.kitchen);
    expect(s).toHaveProperty('p');
    expect(s).not.toHaveProperty('l');
    expect(s).not.toHaveProperty('b');
    expect(s).not.toHaveProperty('f');
  });

  it('a person with none of the capabilities gets an empty fingerprint set [kills: p for everyone]', async () => {
    expect(await sig(nobody)).toEqual({});
  });

  it('a manager (manage_diner_feedback) gets f, a number [kills: f without its capability]', async () => {
    const s = await sig(manager, false);
    expect(typeof s?.f).toBe('number');
  });

  it('an unpaired session (touchLobby false) gets no l and no b, and writes NO heartbeat [kills: heartbeat for a phone or a browser]', async () => {
    await sql`update lobby_stores set pos_seen_at = null where store_id = ${f.storeId}`;
    const s = await sig(f.counter, false);
    expect(s).toHaveProperty('p');
    expect(s).not.toHaveProperty('l');
    expect(s).not.toHaveProperty('b');
    expect(await seenAt()).toBeNull();
  });
});

describe('the pos_seen_at heartbeat is throttled', () => {
  it('two reads within 30 s write once; a stale stamp is refreshed [kills: a heartbeat on every request]', async () => {
    await sql`update lobby_stores set pos_seen_at = null where store_id = ${f.storeId}`;
    await sig(f.counter);
    const first = await seenAt();
    expect(first).not.toBeNull();
    await new Promise((r) => setTimeout(r, 25));
    await sig(f.counter);
    expect((await seenAt())!.getTime(), 'the second read inside 30 s leaves the stamp alone').toBe(first!.getTime());
    await sql`update lobby_stores set pos_seen_at = now() - interval '31 seconds' where store_id = ${f.storeId}`;
    await sig(f.counter);
    expect(Date.now() - (await seenAt())!.getTime(), 'a stale stamp is refreshed').toBeLessThan(5000);
  });
});

describe('a change moves the fingerprint', () => {
  it('a pending phone order moves p; a service call moves p [kills: p blind to either]', async () => {
    const p0 = (await sig(f.counter))!.p;
    await sql`insert into diner_order_requests (org_id, store_id, session_id, participant_id, kind, status, lines, expires_at) values (${f.orgId}, ${f.storeId}, ${table.sessionId}, ${table.participantId}, 'addon', 'pending', '[{}]'::jsonb, now() + interval '5 minutes')`;
    const p1 = (await sig(f.counter))!.p;
    expect(p1).not.toBe(p0);
    await sql`insert into diner_service_requests (org_id, store_id, session_id, participant_id, kind, status) values (${f.orgId}, ${f.storeId}, ${table.sessionId}, ${table.participantId}, 'griller', 'open')`;
    expect((await sig(f.counter))!.p).not.toBe(p1);
  });

  it('a new lobby entry moves l, and calling it moves l again [kills: l blind to entries]', async () => {
    const l0 = (await sig(f.counter))!.l;
    const id = await entry();
    const l1 = (await sig(f.counter))!.l;
    expect(l1).not.toBe(l0);
    await sql`update lobby_entries set status = 'called', called_at = now() where id = ${id}`;
    expect((await sig(f.counter))!.l).not.toBe(l1);
  });

  it('an open birthday request moves b; one on an entry older than the window is not counted [kills: b blind to requests, an unbounded scan]', async () => {
    const b0 = (await sig(f.counter))!.b;
    const id = await entry();
    await sql`insert into lobby_birthday_requests (org_id, entry_id, celebrant_name, status) values (${f.orgId}, ${id}, 'Ben', 'requested')`;
    const b1 = (await sig(f.counter))!.b;
    expect(b1).not.toBe(b0);
    const old = await entry({ ageHours: 48 });
    await sql`insert into lobby_birthday_requests (org_id, entry_id, celebrant_name, status) values (${f.orgId}, ${old}, 'Old', 'requested')`;
    expect((await sig(f.counter))!.b, 'a 48 h old entry is outside the 36 h window').toBe(b1);
  });

  it('an open feedback alert moves f [kills: f blind to alerts]', async () => {
    const f0 = (await sig(manager, false))!.f;
    await sql`insert into diner_feedback (org_id, store_id, session_id, participant_id, rating, alert) values (${f.orgId}, ${f.storeId}, ${table.sessionId}, ${table.participantId}, 1, true)`;
    expect((await sig(manager, false))!.f).toBe((f0 ?? 0) + 1);
  });
});

describe('a failing signal read never breaks the state poll', () => {
  it('the body still comes back and there are no signals; the next poll has them again [kills: no savepoint: a failed statement aborts the transaction and the poll 500s]', async () => {
    CTL.failFeedback = true;
    const full = await readPosState(manager, { storeId: f.storeId, since: -1 });
    expect(full.status).toBe('ok');
    if (full.status === 'ok') {
      expect(full.signals).toBeUndefined();
      expect(full.body.stateVersion).toBeGreaterThanOrEqual(0);
      expect(full.body.openStands).not.toBeNull();
    }
    const quiet = await readPosState(manager, { storeId: f.storeId, since: (full.status === 'ok' ? full.body.stateVersion : 0) });
    expect(quiet.status).toBe('not_modified');
    if (quiet.status === 'not_modified') expect(quiet.signals).toBeUndefined();
    CTL.failFeedback = false;
    const again = await readPosState(manager, { storeId: f.storeId, since: -1 });
    expect(again.status === 'ok' && again.signals !== undefined).toBe(true);
  });
});

describe('what a poll costs', () => {
  it('statements per 3-second poll (304 path) for a cashier on the tablet', async () => {
    const version = await versionOf();
    const probe = newProbe('action', 'pos-state-test', null, null);
    setSpeedResolver(() => probe);
    try {
      await readPosState(f.counter, { storeId: f.storeId, since: version, touchLobby: true });
    } finally {
      setSpeedResolver(undefined);
    }
    console.log(`POS_POLL_STATEMENTS_304=${probe.stmts}`);
    expect(probe.stmts).toBeLessThanOrEqual(Number(process.env.POS_POLL_MAX_STMTS ?? 14));
  });
});
