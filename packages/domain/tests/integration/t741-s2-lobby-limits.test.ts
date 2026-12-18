import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-741 S2 - the lobby limits are per-store settings and the reservation party cap is a business rule, on real PostgreSQL. docs/tasks/741-erp-doors-lobby-limits-reasons.md S2 "Tests".
 * MUTANT INDEX: the network limit read from a constant (store B follows store A); the wait limit read from a constant; the party max read from a constant or from another store; the snapshot missing partySizeMax;
 * the reservation cap fixed at 200; the rule's ceiling above 200; a manager allowed to set the rule.
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { setBusinessRule } from '@shareat/domain';
import { checkIn, getMyEntry, type CheckInInput } from '../../src/lobby/checkin';
import { setLobbySettings } from '../../src/lobby/settings';
import { listLobby, listLobbyEntries, parkWalkIn } from '../../src/lobby/staff';
import { createReservation } from '../../src/pos/reservations';
import { buildPosSnapshot } from '../../src/pos/snapshot';
import { asOrg, closeAll, fixture, nowIso, RATES, sql, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const BASE = { enabled: true, paused: false, maxLiveEntries: 60, birthdayEnabled: true, claimsEnabled: true, checkinsPerIpHour: 5, entryTtlHours: 3, partyMax: 30 };
/** Opens the store's lobby with the given limits and stamps the POS as seen. */
async function open(f: Fx, storeId: string, o: Record<string, unknown> = {}): Promise<void> {
  await asOrg(f.orgId, (tx) => setLobbySettings(tx, f.admin, { storeId, ...BASE, ...o }));
  await sql`update lobby_stores set pos_seen_at = now() where org_id = ${f.orgId} and store_id = ${storeId}`;
}
const dev = () => `dev-${uuid()}`;
const input = (f: Fx, storeId: string, o: Partial<CheckInInput> = {}): CheckInInput => ({ orgId: f.orgId, storeId, deviceHash: dev(), ipHash: 'ip-shared', displayName: 'Ana', partySize: 2, clientRequestId: uuid(), ...o });
const refusalCode = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e, 'expected a refusal').toBeTruthy();
  return (e as { code: string }).code;
};

describe('T-741 S2 - lobby limits are per store', () => {
  it('store A at checkins_per_ip_hour=2 refuses the 3rd check-in from one network; store B (default 5) accepts the 3rd', async () => {
    const f = await fixture();
    await open(f, f.storeId, { checkinsPerIpHour: 2 });
    await open(f, f.store2Id);
    for (let i = 0; i < 2; i++) expect((await asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.storeId)))).created).toBe(true);
    expect(await refusalCode(asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.storeId))))).toBe('LOBBY_IP_LIMIT');
    for (let i = 0; i < 3; i++) expect((await asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.store2Id)))).created).toBe(true);
  });

  it('with entry_ttl_hours=1 an entry 61 minutes old is expired on read; store B (3 h) keeps its 61-minute-old entry', async () => {
    const f = await fixture();
    await open(f, f.storeId, { entryTtlHours: 1 });
    await open(f, f.store2Id);
    const a = input(f, f.storeId);
    const b = input(f, f.store2Id);
    await asOrg(f.orgId, (tx) => checkIn(tx, a));
    await asOrg(f.orgId, (tx) => checkIn(tx, b));
    await sql`update lobby_entries set created_at = now() - interval '61 minutes' where org_id = ${f.orgId} and device_hash in (${a.deviceHash}, ${b.deviceHash})`;
    const key = (i: CheckInInput) => ({ orgId: i.orgId, storeId: i.storeId, deviceHash: i.deviceHash });
    expect((await asOrg(f.orgId, (tx) => getMyEntry(tx, key(a))))!.status).toBe('expired');
    expect((await asOrg(f.orgId, (tx) => getMyEntry(tx, key(b))))!.status).toBe('waiting');
  });

  it('with party_max=10 a party of 11 is refused (bad input) and 10 is accepted; the POS list says partyMax 10; a walk-in of 11 is refused too; another store is still 30', async () => {
    const f = await fixture();
    await open(f, f.storeId, { partyMax: 10 });
    await open(f, f.store2Id);
    expect(await refusalCode(asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.storeId, { partySize: 11 }))))).toBe('LOBBY_BAD_INPUT');
    expect((await asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.storeId, { partySize: 10 })))).created).toBe(true);
    expect((await asOrg(f.orgId, (tx) => listLobby(tx, f.counter, { storeId: f.storeId }))).partyMax).toBe(10);
    expect(await refusalCode(asOrg(f.orgId, (tx) => parkWalkIn(tx, f.counter, { storeId: f.storeId, displayName: 'Walk', partySize: 11 })))).toBe('LOBBY_BAD_INPUT');
    expect((await asOrg(f.orgId, (tx) => checkIn(tx, input(f, f.store2Id, { partySize: 30 })))).created).toBe(true);
    expect((await asOrg(f.orgId, (tx) => listLobby(tx, f.admin, { storeId: f.store2Id }))).partyMax).toBe(30);
    expect((await asOrg(f.orgId, (tx) => listLobbyEntries(tx, f.counter, f.storeId))).length).toBe(1);
  });
});

describe('T-741 S2 - the rule pos.party_size_max', () => {
  const today = () => toBusinessDate(new Date());
  // DEF-1036: the snapshot reads rules at the BUSINESS date (day starts 04:00) but setBusinessRule stamps the calendar date, so between 00:00 and 04:00 Manila a rule set "today" is not yet in force in the snapshot. Pin the snapshot clock to 12:00 Manila today so the test does not depend on the time of day.
  const noonManila = () => new Date(`${today()}T12:00:00+08:00`);
  const setRule = (f: Fx, who: Fx['admin'], value: string) => asOrg(f.orgId, (tx) => setBusinessRule(tx, who, { key: 'pos.party_size_max', value, effectiveFrom: today(), reason: 'Smaller dining room' } as never));
  const reserve = (f: Fx, partySize: number) =>
    asOrg(f.orgId, (tx) => createReservation(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, reservationId: uuid(), customerName: 'Santos', phone: '', partySize, reservedFor: new Date(Date.now() + 3600e3), createdAtDevice: nowIso() }));
  const sentence = async (p: Promise<unknown>): Promise<string> => {
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(RefusalError);
    return (e as RefusalError).userMessage;
  };

  it('at 50: a reservation of 50 is accepted, 51 is refused with the exact sentence, and the snapshot carries 50; before the rule is set it carries 200', async () => {
    const f = await fixture();
    const snap = () => asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, { ...RATES, now: noonManila }));
    expect((await snap()).body.rules.partySizeMax).toBe(200);
    await expect(reserve(f, 200)).resolves.toMatchObject({ wrote: true });
    await setRule(f, f.admin, '50');
    await expect(reserve(f, 50)).resolves.toMatchObject({ wrote: true });
    expect(await sentence(reserve(f, 51))).toBe('A reservation can hold at most 50 people. Split it into two bookings.');
    expect((await snap()).body.rules.partySizeMax).toBe(50);
  });

  it('setBusinessRule refuses 201 and 0; a manager is refused (AuthorizationError) and nothing is written', async () => {
    const f = await fixture();
    await expect(setRule(f, f.admin, '201')).rejects.toBeInstanceOf(RefusalError);
    await expect(setRule(f, f.admin, '0')).rejects.toBeInstanceOf(RefusalError);
    await expect(setRule(f, f.manager, '50')).rejects.toBeInstanceOf(AuthorizationError);
    expect((await sql<{ n: number }[]>`select count(*)::int n from business_rule_values where org_id = ${f.orgId} and key = 'pos.party_size_max'`)[0]!.n).toBe(0);
  });
});
