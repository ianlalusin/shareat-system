import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-721 (diner app C1) - the table join, on real PostgreSQL. docs/tasks/721-diner-table-join.md "Tests".
 * Every test names the rule it kills. Issue: refused for take-out / paid-or-voided / app off / POS off; code shape and uniqueness among LIVE codes; expiry at the rule's hours and
 * when the table closes; re-issue revokes participants and the old QR `v`; the capability. Join: seat limit = billed heads, re-join keeps its slot, full refused; the QR version;
 * the diner role reads no order line and no person; purge nulls the hashes 24 h after close; the lobby hand-off URL.
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import {
  DINER_CODE_SHAPE,
  DinerRefusal,
  checkDinerParticipant,
  issueDinerJoinCode,
  joinTableByCode,
  joinTableByQr,
  joinUrlForSeat,
  reissueDinerJoinCode,
  verifyJoinToken,
  type JoinLinkDeps,
} from '../../src/diner';
import { purgeLobbyPersonalData } from '../../src/lobby/purge';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const SECRET = 'x'.repeat(40);
const LINK: JoinLinkDeps = { secret: SECRET, baseUrl: 'https://diner.example.test' };

async function setRule(f: Fx, key: string, value: string): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', 'T-721 test')`;
}
async function appOn(f: Fx, hours?: string): Promise<void> {
  await setRule(f, 'customer.app_enabled', '1');
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`; // T-727: the store's own switch defaults off
  if (hours) await setRule(f, 'customer.join_code_hours', hours);
}
async function openTable(f: Fx, heads = 2): Promise<string> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: heads, openedAtDevice: nowIso(), lines: [] }));
  return sessionId;
}
const phone = (f: Fx, sessionId: string) => ({ storeId: f.storeId, sessionId, pairingId: null as string | null });
const issue = (f: Fx, sessionId: string) => asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, phone(f, sessionId), LINK));
const reissue = (f: Fx, sessionId: string) => asOrg(f.orgId, (tx) => reissueDinerJoinCode(tx, f.counter, phone(f, sessionId), LINK));
const who = (f: Fx, device: string) => ({ orgId: f.orgId, deviceHash: `dev-${device}`, ipHash: `ip-${device}` });
const joinCode = (f: Fx, code: string, device: string) => withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, who(f, device), code));
async function refusalOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
async function codeOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a diner refusal').toBeInstanceOf(DinerRefusal);
  return (err as DinerRefusal).code;
}
async function closeTable(sessionId: string, hoursAgo = 0): Promise<void> {
  await sql`update table_sessions set status = 'voided', voided_by = opened_by, void_reason = 'test', voided_at_device = now() - make_interval(hours => ${hoursAgo}) where id = ${sessionId}`;
}

describe('T-721 issue - who and when', () => {
  it('✅ issues a 6-character code from the alphabet, with a version 1, a QR link and the rule\'s default 2 hours [kills: wrong alphabet/length, default hours]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    expect(v.code).toMatch(DINER_CODE_SHAPE);
    expect(v.version).toBe(1);
    const hours = (v.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThanOrEqual(2);
    expect(verifyJoinToken(new URL(v.joinUrl!).searchParams.get('t'), SECRET)).toBe(v.code);
    expect((await issue(f, s)).code, 'asking twice returns the same live code').toBe(v.code);
  });

  it('the hours come from customer.join_code_hours [kills: a hard-coded life]', async () => {
    const f = await fixture();
    await appOn(f, '5');
    const v = await issue(f, await openTable(f));
    expect((v.expiresAt.getTime() - Date.now()) / 3_600_000).toBeGreaterThan(4.9);
  });

  it('✗ refused when the customer app is off (the default) [kills: rule 8 app switch]', async () => {
    const f = await fixture();
    const s = await openTable(f);
    expect(await refusalOf(issue(f, s))).toBe("Ordering from your phone isn't on at this store.");
    expect(await codeOf(issue(f, s)), 'T-805: a typed code, so a slip printing by itself can stay silent').toBe('DINER_OFF');
  });

  it('✗ refused when the store\'s POS mode is off [kills: rule 8 POS mode]', async () => {
    const f = await fixture('off');
    await appOn(f);
    await expect(issue(f, uuid())).rejects.toBeInstanceOf(RefusalError);
    expect(await sql`select 1 from diner_join_codes where org_id = ${f.orgId}`).toHaveLength(0);
  });

  it('✗ refused for a take-out order [kills: rule 1 dine-in only]', async () => {
    const f = await fixture();
    await appOn(f);
    const sessionId = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso(), lines: [] } as never));
    expect(await refusalOf(issue(f, sessionId))).toMatch(/dine-in/);
  });

  it('✗ refused for a voided (closed) table [kills: rule 1 open only]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    await closeTable(s);
    await expect(issue(f, s)).rejects.toMatchObject({ code: 'DINER_ENDED', userMessage: 'This table was voided.' }); // typed: a slip printing by itself stays silent
  });

  it('✗ a person without record_sale cannot issue, and nothing is written [kills: authorize first]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const nobody = { orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.storeId }, 'No Sale', ['serve_pos_ticket']) };
    await expect(asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, nobody, phone(f, s), LINK))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => reissueDinerJoinCode(tx, nobody, phone(f, s), LINK))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await sql`select 1 from diner_join_codes where session_id = ${s}`).toHaveLength(0);
  });

  it('a code is unique among LIVE codes of the organisation; a closed table\'s code is freed [kills: the live unique index]', async () => {
    const f = await fixture();
    await appOn(f);
    const a = await openTable(f);
    const b = await openTable(f);
    const va = await issue(f, a);
    const [dup] = await sql`select 1 where false`;
    expect(dup).toBeUndefined();
    await expect(sql`insert into diner_join_codes (org_id, store_id, session_id, code, version, issued_by, expires_at) select ${f.orgId}, ${f.storeId}, ${b}, ${va.code}, 1, opened_by, now() + interval '1 hour' from table_sessions where id = ${b}`).rejects.toMatchObject({ code: '23505' });
    await closeTable(a);
    await issue(f, b); // sweeps a's dead code
    const [row] = await sql<{ end_reason: string }[]>`select end_reason from diner_join_codes where session_id = ${a}`;
    expect(row!.end_reason).toBe('session_closed');
  });

  it('audits diner_join.issued and diner_join.reissued, without the code itself [kills: no audit / code in the log]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    await reissue(f, s);
    const rows = await sql<{ action: string; after: unknown }[]>`select action, after from audit_log where org_id = ${f.orgId} and action like 'diner_join.%' order by occurred_at, id`;
    expect(rows.map((r) => r.action)).toEqual(['diner_join.issued', 'diner_join.reissued']);
    expect(JSON.stringify(rows)).not.toContain(v.code);
  });
});

describe('T-721 join - the code, the seats, the re-issue', () => {
  it('✅ a diner joins by code (lower case and spaces tolerated) and the same device re-joining keeps its slot [kills: rule 5 re-join]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f, 1);
    const v = await issue(f, s);
    const a = await joinCode(f, ` ${v.code.toLowerCase()} `, 'a');
    expect(a).toMatchObject({ sessionId: s, storeId: f.storeId, version: 1 });
    const again = await joinCode(f, v.code, 'a');
    expect(again.participantId).toBe(a.participantId);
    expect(await sql`select 1 from diner_participants where session_id = ${s}`).toHaveLength(1);
  });

  it('✗ the seat limit is the billed heads: a third device at a 2-seat table is refused "full"; the server\'s count raises it [kills: rule 5 limit]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f, 2);
    const v = await issue(f, s);
    await joinCode(f, v.code, 'a');
    await joinCode(f, v.code, 'b');
    expect(await codeOf(joinCode(f, v.code, 'c'))).toBe('DINER_FULL');
    await sql`update table_sessions set heads_server = 3 where id = ${s}`;
    await joinCode(f, v.code, 'c');
    expect(await sql`select 1 from diner_participants where session_id = ${s}`).toHaveLength(3);
  });

  it('✗ a wrong code is "no match" [kills: lookup by anything but a live code]', async () => {
    const f = await fixture();
    await appOn(f);
    await issue(f, await openTable(f));
    expect(await codeOf(joinCode(f, 'AAAAAA', 'a'))).toBe('DINER_NO_MATCH');
    expect(await codeOf(joinCode(f, 'abc', 'a'))).toBe('DINER_NO_MATCH');
  });

  it('✗ the join is refused when the app is switched off after issue, or the store\'s POS goes off [kills: rule 8 on the diner side]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    await setRule(f, 'customer.app_enabled', '0');
    expect(await codeOf(joinCode(f, v.code, 'a'))).toBe('DINER_OFF');
    await setRule(f, 'customer.app_enabled', '1');
    await sql`update pos_stores set mode = 'off', live_from = null where store_id = ${f.storeId}`;
    expect(await codeOf(joinCode(f, v.code, 'a'))).toBe('DINER_OFF');
  });

  it('✗ a code expires at the rule\'s hours [kills: no expiry]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    await sql`update diner_join_codes set issued_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' where session_id = ${s}`;
    expect(await codeOf(joinCode(f, v.code, 'a'))).toBe('DINER_ENDED');
  });

  it('✅ a code that ran out and was made again: the same phone joins again, as a new participant; the old one is signed out (DEF-1125) [kills: the live-device unique index refusing the phone for the rest of the meal]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v1 = await issue(f, s);
    const first = await joinCode(f, v1.code, 'dev-long-meal');
    await sql`update diner_join_codes set issued_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' where session_id = ${s}`;
    const v2 = await issue(f, s);
    expect(v2.version).toBe(2);
    const again = await joinCode(f, v2.code, 'dev-long-meal');
    expect(again.participantId).not.toBe(first.participantId);
    const [old] = await sql<{ revoked: boolean }[]>`select revoked_at is not null as revoked from diner_participants where id = ${first.participantId}`;
    expect(old!.revoked).toBe(true);
  });

  it('✗ closing the table ends the code and every participant\'s later calls at once [kills: rule 3 close]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    const a = await joinCode(f, v.code, 'a');
    await withDinerPrincipal(f.orgId, (tx) => checkDinerParticipant(tx, { orgId: f.orgId, sessionId: s, participantId: a.participantId, version: 1 }));
    await closeTable(s);
    expect(await codeOf(joinCode(f, v.code, 'b'))).toBe('DINER_ENDED');
    expect(await codeOf(withDinerPrincipal(f.orgId, (tx) => checkDinerParticipant(tx, { orgId: f.orgId, sessionId: s, participantId: a.participantId, version: 1 })))).toBe('DINER_ENDED');
  });

  it('✅ re-issue: the old code is dead, version 2, participants are revoked and must re-join, the old QR says the code has ended [kills: rule 4]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v1 = await issue(f, s);
    const oldToken = verifyJoinToken(new URL(v1.joinUrl!).searchParams.get('t'), SECRET)!;
    const a = await joinCode(f, v1.code, 'a');
    const v2 = await reissue(f, s);
    expect(v2.version).toBe(2);
    expect(v2.signedOut).toBe(1);
    expect(v2.code).not.toBe(v1.code);
    expect(await codeOf(joinCode(f, v1.code, 'a'))).toBe('DINER_NO_MATCH');
    expect(await codeOf(withDinerPrincipal(f.orgId, (tx) => checkDinerParticipant(tx, { orgId: f.orgId, sessionId: s, participantId: a.participantId, version: 1 })))).toBe('DINER_ENDED');
    expect(await codeOf(withDinerPrincipal(f.orgId, (tx) => joinTableByQr(tx, who(f, 'a'), oldToken)))).toBe('DINER_ENDED');
    const newToken = verifyJoinToken(new URL(v2.joinUrl!).searchParams.get('t'), SECRET)!;
    const back = await withDinerPrincipal(f.orgId, (tx) => joinTableByQr(tx, who(f, 'a'), newToken));
    expect(back.version).toBe(2);
    expect(back.participantId).not.toBe(a.participantId);
    expect(await sql`select 1 from diner_join_codes where session_id = ${s} and ended_at is null`).toHaveLength(1);
  });

  it('a QR for a table with no live code is "ended" [kills: QR joining without a live code]', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f);
    const v = await issue(f, s);
    const token = verifyJoinToken(new URL(v.joinUrl!).searchParams.get('t'), SECRET)!;
    await closeTable(s);
    expect(await codeOf(withDinerPrincipal(f.orgId, (tx) => joinTableByQr(tx, who(f, 'a'), token)))).toBe('DINER_ENDED');
  });
});

describe('T-805 the short link answers as the long one did', () => {
  const byQr = (f: Fx, code: string, device: string) => withDinerPrincipal(f.orgId, (tx) => joinTableByQr(tx, who(f, device), code));

  it('full, switched off and run-out tables are refused through a genuine link', async () => {
    const f = await fixture();
    await appOn(f);
    const s = await openTable(f, 1);
    const v = await issue(f, s);
    const code = verifyJoinToken(new URL(v.joinUrl!).searchParams.get('t'), SECRET)!;
    await byQr(f, code, 'a');
    expect(await codeOf(byQr(f, code, 'b'))).toBe('DINER_FULL');
    await setRule(f, 'customer.app_enabled', '0');
    expect(await codeOf(byQr(f, code, 'a'))).toBe('DINER_OFF');
    await setRule(f, 'customer.app_enabled', '1');
    await sql`update diner_join_codes set issued_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' where session_id = ${s}`;
    expect(await codeOf(byQr(f, code, 'a'))).toBe('DINER_ENDED');
  });
});

describe('T-721 the diner role and the purge', () => {
  it('the diner role reads no order line, no person and no sale, and cannot write the books [kills: a wide grant]', async () => {
    const f = await fixture();
    await appOn(f);
    const { sql: dsql } = await import('drizzle-orm');
    const run = async (text: string): Promise<string | undefined> => {
      try {
        await withDinerPrincipal(f.orgId, (tx) => tx.transaction((sp) => sp.execute(dsql.raw(text))));
        return undefined;
      } catch (e) {
        const err = e as { code?: string; cause?: { code?: string } };
        return err.code ?? err.cause?.code;
      }
    };
    for (const t of ['table_session_lines', 'persons', 'pos_sales_receipts', 'audit_log', 'stored_files']) expect(await run(`select * from ${t} limit 1`), t).toBe('42501');
    expect(await run('select opened_by from table_sessions limit 1'), 'opener column').toBe('42501');
    expect(await run('delete from diner_participants'), 'delete').toBe('42501');
    expect(await run(`update table_sessions set heads_cashier = 9`), 'update session').toBe('42501');
    expect(await run('select id, status from table_sessions limit 1')).toBeUndefined();
  });

  it('purge nulls the device and address hashes 24 h after the table closes, keeps the rows, and leaves an open or fresh table alone [kills: rule 9]', async () => {
    const f = await fixture();
    await appOn(f);
    const old = await openTable(f);
    const fresh = await openTable(f);
    const open = await openTable(f);
    for (const s of [old, fresh, open]) await joinCode(f, (await issue(f, s)).code, 'a');
    await closeTable(old, 25);
    await closeTable(fresh, 1);
    const out = await asOrg(f.orgId, (tx) => purgeLobbyPersonalData(tx, f.orgId));
    expect(out.dinerParticipantsPurged).toBe(1);
    const rows = await sql<{ session_id: string; device_hash: string | null; ip_hash: string | null; purged_at: Date | null }[]>`select session_id, device_hash, ip_hash, purged_at from diner_participants where org_id = ${f.orgId}`;
    expect(rows).toHaveLength(3);
    const of = (s: string) => rows.find((r) => r.session_id === s)!;
    expect(of(old)).toMatchObject({ device_hash: null, ip_hash: null });
    expect(of(old).purged_at).not.toBeNull();
    expect(of(fresh).device_hash).not.toBeNull();
    expect(of(open).device_hash).not.toBeNull();
    expect((await asOrg(f.orgId, (tx) => purgeLobbyPersonalData(tx, f.orgId))).dinerParticipantsPurged).toBe(0);
  });
});

describe('T-721 lobby hand-off (DEF-1019)', () => {
  it('the seat hand-off link is the table\'s join link when the app is on, and null when it is off or the table is unknown [kills: handoff_url null]', async () => {
    const f = await fixture();
    const s = await openTable(f);
    const input = { storeId: f.storeId, sessionId: s };
    expect(await asOrg(f.orgId, (tx) => joinUrlForSeat(tx, f.counter, input, LINK)), 'app off').toBeNull();
    await appOn(f);
    const url = await asOrg(f.orgId, (tx) => joinUrlForSeat(tx, f.counter, input, LINK));
    const code = verifyJoinToken(new URL(url!).searchParams.get('t'), SECRET)!;
    const opened = await withDinerPrincipal(f.orgId, (tx) => joinTableByQr(tx, who(f, 'a'), code));
    expect(opened.sessionId, 'the hand-off link opens the table').toBe(s);
    expect(await asOrg(f.orgId, (tx) => joinUrlForSeat(tx, f.counter, { storeId: f.storeId, sessionId: uuid() }, LINK)), 'unknown table').toBeNull();
    expect(await asOrg(f.orgId, (tx) => joinUrlForSeat(tx, f.counter, input, { secret: null, baseUrl: null })), 'no link configured').toBeNull();
  });
});

