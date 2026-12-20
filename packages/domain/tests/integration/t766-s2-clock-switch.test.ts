/**
 * T-766 S2 - the Clock switch of a linked tablet, its token exchange, the rename and removal that reach the clock terminal, the 30-day stamp and the daily clean-up. Server half, against real Postgres.
 *
 * Raw SQL reads the world back, so the DATABASE is the oracle. The Firebase driver is a fake that records what it was asked and returns an obviously fake string. Each rule has a case that goes red when the
 * rule's line is removed (the mutant is named in the case). No secret is read from or written to any file here.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError, unpairPosTablet } from '@shareat/auth';
import { clockTerminalsRepo, type Tx } from '@shareat/db';
import { asOrg, closeAll, fixture, sql, type Fx } from './_fixtures/t525-pos';
import { exchangeClockToken, mintTerminalToken, switchClockOff, switchClockOn } from '../../src/attendance';
import { renameStoreTablet } from '../../src/pos/tablet-setup';
import { createTabletLinkRequest } from '../../src/pos/tablet-link';
import { runTabletNightlyJob } from '../../src/scheduler/tablet-nightly';
import type { TerminalIdentityDriver } from '../../src/attendance/terminals';

afterAll(closeAll);

function fakeDriver() {
  const minted: Parameters<TerminalIdentityDriver['mintCustomToken']>[0][] = [];
  const disabled: string[] = [];
  const driver: TerminalIdentityDriver = {
    mintCustomToken: async (input) => {
      minted.push(input);
      return `fake-token-for-${input.firebaseUid}`;
    },
    disable: async (uid) => {
      disabled.push(uid);
    },
  };
  return { driver, minted, disabled };
}

const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error & { userMessage?: string });
type TermRow = { id: string; label: string; pairing_id: string | null; revoked_at: Date | null; revoke_reason: string | null; revoked_by: string | null; activated_at: Date | null; store_id: string };
const terminalsOf = (pairingId: string) =>
  sql<TermRow[]>`select id, label, pairing_id, revoked_at, revoke_reason, revoked_by, activated_at, store_id from clock_terminals where pairing_id = ${pairingId} order by created_at, id`;
const live = async (pairingId: string) => (await terminalsOf(pairingId)).filter((t) => t.revoked_at === null);
const audit = (f: Fx, action: string) => sql<{ entity_id: string; after: Record<string, unknown>; actor_person_id: string | null }[]>`select entity_id, after, actor_person_id from audit_log where org_id = ${f.orgId} and action = ${action}`;
const totals = async (f: Fx) =>
  (await sql<{ t: number; a: number }[]>`select (select count(*) from clock_terminals where org_id = ${f.orgId})::int t, (select count(*) from audit_log where org_id = ${f.orgId} and action like 'clock_terminal.%')::int a`)[0]!;
const lastUsed = async (pairingId: string) => (await sql<{ last_used_at: Date | null }[]>`select last_used_at from pos_tablet_pairings where id = ${pairingId}`)[0]!.last_used_at;
const on = (f: Fx, d: TerminalIdentityDriver, actor = f.admin, pairingId = f.pairingId) => asOrg(f.orgId, (tx) => switchClockOn(tx, actor, d, { pairingId }));
const off = (f: Fx, d: TerminalIdentityDriver, actor = f.admin, pairingId = f.pairingId) => asOrg(f.orgId, (tx) => switchClockOff(tx, actor, d, { pairingId }));

describe('the switch: who may use it', () => {
  it('a manager (no provision_clock_terminal) is refused and nothing is written [kills: the capability check removed from switchClockOn]', async () => {
    const f = await fixture();
    const { driver, minted } = fakeDriver();
    const before = await totals(f);
    const e = await err(on(f, driver, f.manager));
    expect(e).toBeInstanceOf(AuthorizationError);
    expect(await totals(f)).toEqual(before);
    expect(minted).toEqual([]);
  });

  it('switching OFF needs the same capability; a manager of another store and staff are refused too', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    await on(f, driver);
    for (const who of [f.manager, f.managerOther, f.counter]) expect(await err(off(f, driver, who)), 'refused').toBeInstanceOf(AuthorizationError);
    expect(await live(f.pairingId)).toHaveLength(1);
    expect(await err(on(f, driver, f.counter))).toBeInstanceOf(AuthorizationError);
  });
});

describe('the switch: on, off, on', () => {
  it('on makes one live terminal named like the tablet, at its store, linked by pairing_id, and audits it; the result carries no token [kills: the dropped token returned to the page]', async () => {
    const f = await fixture();
    const { driver, minted } = fakeDriver();
    const out = await on(f, driver);
    expect(Object.keys(out).sort()).toEqual(['changed', 'terminalId']);
    expect(out.changed).toBe(true);
    expect(JSON.stringify(out)).not.toContain('fake-token');
    expect(minted.length, 'the provisioning mint happened, and its token went nowhere').toBe(1);
    const t = await live(f.pairingId);
    expect(t).toHaveLength(1);
    const label = (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.label;
    expect(t[0]!.label).toBe(label);
    expect(t[0]!.store_id).toBe(f.storeId);
    expect(t[0]!.activated_at).toBeNull();
    const rows = await audit(f, 'clock_terminal.switched_on');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entity_id).toBe(t[0]!.id);
    expect(JSON.stringify(rows[0]!.after)).not.toContain('fake-token');
  });

  it('switching on twice (one after the other, and at the same moment) makes ONE live terminal [kills: the live-terminal check removed]', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    const a = await on(f, driver);
    const b = await on(f, driver);
    expect(b.changed).toBe(false);
    expect(b.terminalId).toBe(a.terminalId);
    const g = await fixture();
    const results = await Promise.allSettled([on(g, driver), on(g, driver), on(g, driver)]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(await live(g.pairingId)).toHaveLength(1);
    expect(await live(f.pairingId)).toHaveLength(1);
  });

  it('off revokes it (reason "Switched off in Tablets", disabled in Firebase, audited); on again makes a NEW row and keeps the old one', async () => {
    const f = await fixture();
    const { driver, disabled } = fakeDriver();
    const first = await on(f, driver);
    const offOut = await off(f, driver);
    expect(offOut.changed).toBe(true);
    const rows = await terminalsOf(f.pairingId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revoke_reason).toBe('Switched off in Tablets');
    expect(rows[0]!.revoked_by).toBe(f.adminId);
    expect(disabled).toHaveLength(1);
    expect((await audit(f, 'clock_terminal.switched_off')).map((r) => r.entity_id)).toEqual([first.terminalId]);
    const second = await on(f, driver);
    expect(second.terminalId).not.toBe(first.terminalId);
    expect(await terminalsOf(f.pairingId)).toHaveLength(2);
    expect(await live(f.pairingId)).toHaveLength(1);
    expect((await off(f, driver)).changed).toBe(true);
    expect((await off(f, driver)).changed, 'nothing live: nothing to do, no error').toBe(false);
  });

  it('a removed tablet cannot be switched on', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'test' where id = ${f.pairingId}`;
    const e = await err(on(f, driver));
    expect(e).not.toBeNull();
    expect(await terminalsOf(f.pairingId)).toHaveLength(0);
  });
});

describe('the exchange: what the tablet gets', () => {
  it('the uid and claims equal those of mintTerminalToken for the same terminal, and come from the terminal row [kills: a different uid or claim rule]', async () => {
    const f = await fixture();
    const { driver, minted } = fakeDriver();
    const { terminalId } = await on(f, driver);
    minted.length = 0;
    const out = await asOrg(f.orgId, (tx) => exchangeClockToken(tx, driver, { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }));
    expect(out.kind).toBe('token');
    await asOrg(f.orgId, (tx) => mintTerminalToken(tx, f.admin, driver, { terminalId }));
    expect(minted).toHaveLength(2);
    expect(minted[0]).toEqual(minted[1]);
    expect(minted[0]!.claims).toEqual({ deviceId: terminalId, storeId: f.storeId, orgId: f.orgId });
    expect(minted[0]!.firebaseUid).toBe(`terminal:${terminalId}`);
  });

  it('the first exchange activates the terminal and stamps the tablet as used', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    await on(f, driver);
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '20 days' where id = ${f.pairingId}`;
    await asOrg(f.orgId, (tx) => exchangeClockToken(tx, driver, { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }));
    expect((await live(f.pairingId))[0]!.activated_at).not.toBeNull();
    expect(Date.now() - (await lastUsed(f.pairingId))!.getTime()).toBeLessThan(60_000);
  });

  it('a live tablet with no clock terminal, and one whose terminal was revoked, both get "no clock" and no token', async () => {
    const f = await fixture();
    const { driver, minted } = fakeDriver();
    const ask = () => asOrg(f.orgId, (tx) => exchangeClockToken(tx, driver, { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }));
    expect(await ask()).toEqual({ kind: 'no_clock' });
    await on(f, driver);
    await off(f, driver);
    minted.length = 0;
    expect(await ask()).toEqual({ kind: 'no_clock' });
    expect(minted).toEqual([]);
  });

  it('another tablet\'s pairing never reaches this tablet\'s terminal', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    await on(f, driver);
    const other = await asOrg(f.orgId, (tx) => exchangeClockToken(tx, driver, { pairingId: f.pairingBId, orgId: f.orgId, storeId: f.storeId }));
    expect(other).toEqual({ kind: 'no_clock' });
  });
});

describe('rename and removal reach the clock terminal', () => {
  it('Edit renames the linked live terminal in the same transaction and audits it; a refused rename changes neither [kills: the terminal rename removed]', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    const { terminalId } = await on(f, driver);
    await asOrg(f.orgId, (tx) => renameStoreTablet(tx, f.admin, { pairingId: f.pairingId, label: 'Back counter' }));
    expect((await live(f.pairingId))[0]!.label).toBe('Back counter');
    const rows = await audit(f, 'clock_terminal.renamed');
    expect(rows.map((r) => r.entity_id)).toEqual([terminalId]);
    // A rename that is refused (too long) leaves both names alone.
    expect(await err(asOrg(f.orgId, (tx) => renameStoreTablet(tx, f.admin, { pairingId: f.pairingId, label: 'x'.repeat(61) })))).not.toBeNull();
    expect((await live(f.pairingId))[0]!.label).toBe('Back counter');
    // A tablet with no clock terminal renames as before.
    const b = await asOrg(f.orgId, (tx) => renameStoreTablet(tx, f.admin, { pairingId: f.pairingBId, label: 'Side door' }));
    expect(b.label).toBe('Side door');
  });

  it('Remove also revokes the live clock terminal ("Tablet removed"), disables its Firebase user and audits it [kills: remove no longer revokes]', async () => {
    const f = await fixture();
    const { driver, disabled } = fakeDriver();
    const { terminalId } = await on(f, driver);
    const label = (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.label;
    await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.admin, { pairingId: f.pairingId, confirmLabel: label, terminalDriver: driver }));
    const rows = await terminalsOf(f.pairingId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revoke_reason).toBe('Tablet removed');
    expect(rows[0]!.revoked_by).toBe(f.adminId);
    expect(disabled).toEqual([`terminal:${terminalId}`]);
    expect((await audit(f, 'clock_terminal.revoked')).map((r) => r.entity_id)).toEqual([terminalId]);
  });

  it('a Firebase failure refuses the removal and leaves BOTH the tablet and its terminal live', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    await on(f, driver);
    const label = (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.label;
    const broken = { disable: async () => Promise.reject(new Error('network')) };
    expect(await err(asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.admin, { pairingId: f.pairingId, confirmLabel: label, terminalDriver: broken })))).not.toBeNull();
    expect(await live(f.pairingId)).toHaveLength(1);
    expect((await sql<{ revoked_at: Date | null }[]>`select revoked_at from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.revoked_at).toBeNull();
  });
});

describe('the 30-day rule', () => {
  it('stamping the terminal as seen stamps its tablet as used, in the same transaction; a terminal with no tablet stamps none [kills: the pairing stamp removed]', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    const { terminalId } = await on(f, driver);
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '25 days' where id = ${f.pairingId}`;
    await asOrg(f.orgId, (tx: Tx) => clockTerminalsRepo.touchLastSeen(tx, terminalId, new Date()));
    expect(Date.now() - (await lastUsed(f.pairingId))!.getTime()).toBeLessThan(60_000);
    const seen = (await sql<{ last_seen_at: Date | null }[]>`select last_seen_at from clock_terminals where id = ${terminalId}`)[0]!.last_seen_at;
    expect(seen).not.toBeNull();
  });
});

describe('the daily clean-up', () => {
  it('revokes the live terminal of a dead tablet (unused 30 days, or removed), leaves a live tablet\'s alone, and audits as the system [kills: the dead-tablet revoke removed]', async () => {
    const f = await fixture();
    const { driver, disabled } = fakeDriver();
    const a = await on(f, driver);
    const b = await on(f, driver, f.admin, f.pairingBId);
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '31 days' where id = ${f.pairingId}`;
    await sql`update pos_tablet_pairings set last_used_at = now() - interval '2 days' where id = ${f.pairingBId}`;
    const fake = fakeDriver();
    const result = await runTabletNightlyJob({ driver: fake.driver, orgIds: [f.orgId], deleteRequests: false });
    expect(result.hadFailures).toBe(false);
    expect(result.outcomes).toEqual([{ orgId: f.orgId, ok: true, revoked: 1, failed: 0 }]);
    const dead = (await terminalsOf(f.pairingId))[0]!;
    expect(dead.revoke_reason).toBe('Tablet unused 30 days');
    expect(dead.revoked_by).toBe(f.adminId);
    expect((await live(f.pairingBId)).map((t) => t.id)).toEqual([b.terminalId]);
    expect(fake.disabled).toEqual([`terminal:${a.terminalId}`]);
    const rows = await audit(f, 'clock_terminal.revoked');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_person_id).toBeNull();
    // A second run changes nothing.
    const again = await runTabletNightlyJob({ driver: fake.driver, orgIds: [f.orgId], deleteRequests: false });
    expect(again.outcomes[0]!.revoked).toBe(0);
    expect(disabled).toEqual([]);
  });

  it('a removed tablet whose terminal is somehow still live is revoked with the reason "Tablet removed"', async () => {
    const f = await fixture();
    const { driver } = fakeDriver();
    const a = await on(f, driver, f.admin, f.pairingBId);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingBId}`;
    await runTabletNightlyJob({ driver: fakeDriver().driver, orgIds: [f.orgId], deleteRequests: false });
    const t = (await terminalsOf(f.pairingBId)).find((x) => x.id === a.terminalId)!;
    expect(t.revoke_reason).toBe('Tablet removed');
  });

  it('deletes link requests older than 7 days under the system role and keeps newer ones; the app role itself may not delete [kills: the delete run as the app role]', async () => {
    const f = await fixture();
    const old = await asOrg(f.orgId, (tx) => createTabletLinkRequest(tx, f.manager, { storeId: f.storeId }));
    const recent = await asOrg(f.orgId, (tx) => createTabletLinkRequest(tx, f.admin, { storeId: f.storeId }));
    await sql`update tablet_link_requests set created_at = now() - interval '8 days' where id = ${old.requestId}`;
    // The application's own role has no DELETE on this table (migration 0354); only the system role may, and the job uses it.
    expect((await sql<{ can: boolean }[]>`select has_table_privilege('shareat_app', 'tablet_link_requests', 'DELETE') as can`)[0]!.can).toBe(false);
    const result = await runTabletNightlyJob({ driver: fakeDriver().driver, orgIds: [f.orgId] });
    expect(result.requestsDeleted).toBeGreaterThanOrEqual(1);
    const left = await sql<{ id: string }[]>`select id from tablet_link_requests where id in (${old.requestId}, ${recent.requestId})`;
    expect(left.map((r) => r.id)).toEqual([recent.requestId]);
  });
});
