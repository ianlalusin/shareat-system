import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * T-727 (diner app C6) - the ERP controls, on real PostgreSQL. docs/tasks/727-diner-erp-controls.md "Tests". NOT run on the builder PC (no Postgres); CI runs it.
 * Every test names the rule it kills. Per-store switch (rule 1), the one griller charge (3), banners (5), table codes (6), and the capability ✗ for every ✅.
 * MUTANT INDEX: storeAllowsDiner not consulted at issue / join; setStoreDinerApp unaudited; findActiveGriller + the unique index removed; checkBannerClick's https rule removed;
 * listActiveForStore not filtering by store or active; the diner role granted diner_banners / stored_files; endCodeAndSignOut not revoking participants; authorize removed from any action.
 */
vi.mock('../../src/files', async (orig) => {
  const real = await orig<typeof import('../../src/files')>();
  return { ...real, signFileRead: vi.fn(async (i: { storagePath: string; expiresInSeconds: number }) => ({ url: `https://signed.example.test/${i.storagePath}?exp=${i.expiresInSeconds}` })) };
});

import { sql as dsql } from 'drizzle-orm';
import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import {
  createDinerBanner,
  deactivateDinerBanner,
  endDinerJoinCode,
  issueDinerJoinCode,
  joinTableByCode,
  listDinerCodes,
  loadDinerBanners,
  setStoreDinerApp,
  updateDinerBanner,
  type JoinLinkDeps,
} from '../../src/diner';
import { DINER_BANNER_SIGNED_SECONDS } from '../../src/diner/banners';
import { updateChargeOption, createChargeOption, setChargeOptionStatus } from '../../src/pos/charge-options';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const LINK: JoinLinkDeps = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };

async function setRule(f: Fx, key: string, value: string): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', 'T-727 test')`;
}
const orgOn = (f: Fx) => setRule(f, 'customer.app_enabled', '1');
const storeSwitch = (f: Fx, on: boolean) => sql`update pos_stores set diner_app_enabled = ${on} where org_id = ${f.orgId} and store_id = ${f.storeId}`;
async function openTable(f: Fx): Promise<string> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [] } as never));
  return sessionId;
}
const phone = (f: Fx, sessionId: string) => ({ storeId: f.storeId, sessionId, pairingId: null as string | null });
const issue = (f: Fx, sessionId: string) => asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, phone(f, sessionId), LINK));
const who = (f: Fx, d: string) => ({ orgId: f.orgId, deviceHash: `dev-${d}`, ipHash: `ip-${d}` });
const joinCode = (f: Fx, code: string, d: string) => withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, who(f, d), code));
async function refusalOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
async function auditCount(f: Fx, action: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = ${action}`;
  return r!.n;
}
/** A person with the everyday grants only: no manage_customer_app. */
const nobody = async (f: Fx, name = 'No Customer App') => ({ orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.storeId }, name, ['record_sale']) });
async function imageOf(f: Fx, store: string = f.storeId, purpose = 'diner_banner'): Promise<string> {
  const [r] = await sql<{ id: string }[]>`
    insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
    values (${f.orgId}, ${store}, ${purpose}, ${`orgs/${f.orgId}/t727/${uuid()}.png`}, 'image/png', 1000, ${uuid()}, ${f.adminId}) returning id`;
  return r!.id;
}
const addBanner = async (f: Fx, o: Record<string, unknown> = {}) =>
  (await asOrg(f.orgId, async (tx) => createDinerBanner(tx, f.admin, { storeId: f.storeId, storedFileId: await imageOf(f), clickBehavior: 'close', ...o }))).id;

describe('T-727 rule 1 - the per-store switch', () => {
  it('✗ org switch ON, store switch OFF: issue is refused with the one DINER_OFF sentence [kills: store switch not consulted at issue]', async () => {
    const f = await fixture();
    await orgOn(f);
    const s = await openTable(f);
    expect(await refusalOf(issue(f, s))).toBe("Ordering from your phone isn't on at this store.");
  });

  it('✗ store switch ON, org switch OFF: issue is refused [kills: the org master ignored]', async () => {
    const f = await fixture();
    await storeSwitch(f, true);
    const s = await openTable(f);
    expect(await refusalOf(issue(f, s))).toBe("Ordering from your phone isn't on at this store.");
  });

  it('✗ both on but POS mode off: refused [kills: POS mode dropped from the helper]', async () => {
    const f = await fixture('off');
    await orgOn(f);
    await storeSwitch(f, true);
    await expect(issue(f, uuid())).rejects.toBeInstanceOf(RefusalError);
  });

  it('✅ both on: a code issues; switching the store off then refuses the JOIN with that code [kills: store switch not consulted at join]', async () => {
    const f = await fixture();
    await orgOn(f);
    await storeSwitch(f, true);
    const s = await openTable(f);
    const v = await issue(f, s);
    await expect(joinCode(f, v.code, 'a')).resolves.toBeTruthy();
    await storeSwitch(f, false);
    await expect(joinCode(f, v.code, 'b')).rejects.toBeTruthy();
  });

  it('setStoreDinerApp changes the flag and is audited once; a repeat writes nothing [kills: unaudited / noisy switch]', async () => {
    const f = await fixture();
    const r = await asOrg(f.orgId, (tx) => setStoreDinerApp(tx, f.admin, { storeId: f.storeId, enabled: true }));
    expect(r.outcome).toBe('changed');
    expect(await auditCount(f, 'diner_app.store_set')).toBe(1);
    const again = await asOrg(f.orgId, (tx) => setStoreDinerApp(tx, f.admin, { storeId: f.storeId, enabled: true }));
    expect(again.outcome).toBe('unchanged');
    expect(await auditCount(f, 'diner_app.store_set')).toBe(1);
    const [row] = await sql<{ diner_app_enabled: boolean }[]>`select diner_app_enabled from pos_stores where org_id = ${f.orgId} and store_id = ${f.storeId}`;
    expect(row!.diner_app_enabled).toBe(true);
  });

  it('✗ a non-boolean switch value is refused [kills: truthy coercion]', async () => {
    const f = await fixture();
    await expect(asOrg(f.orgId, (tx) => setStoreDinerApp(tx, f.admin, { storeId: f.storeId, enabled: 'on' }))).rejects.toBeInstanceOf(RefusalError);
  });
});

describe('T-727 rule 3 - the one griller charge', () => {
  it('a second ACTIVE griller is refused with the sentence naming the first; retiring the first frees it [kills: findActiveGriller + the unique index]', async () => {
    const f = await fixture();
    const mk = async (name: string) => (await asOrg(f.orgId, (tx) => createChargeOption(tx, f.admin, { name, amount: '150.00', perUnit: false }))) as unknown as { id: string };
    const a = await mk('Griller A');
    const b = await mk('Griller B');
    const mark = (id: string) => asOrg(f.orgId, (tx) => updateChargeOption(tx, f.admin, { chargeOptionId: id, amount: '150.00', isGriller: true }));
    await mark(a.id);
    expect(await refusalOf(mark(b.id))).toMatch(/already the griller charge/);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from charge_options where org_id = ${f.orgId} and is_griller and status = 'active'`;
    expect(n!.n).toBe(1);
    await asOrg(f.orgId, (tx) => setChargeOptionStatus(tx, f.admin, { chargeOptionId: a.id, status: 'retired' }));
    await mark(b.id);
    const [m] = await sql<{ n: number }[]>`select count(*)::int n from charge_options where org_id = ${f.orgId} and is_griller and status = 'active'`;
    expect(m!.n).toBe(1);
  });
});

describe('T-727 rule 5 - banners', () => {
  it('create, edit and "delete" (inactive, row kept) are each audited [kills: a missing audit; a hard delete]', async () => {
    const f = await fixture();
    const id = await addBanner(f, { clickBehavior: 'link', linkUrl: 'https://shareat.net/promo', sortOrder: 2 });
    expect(await auditCount(f, 'diner_banner.created')).toBe(1);
    await asOrg(f.orgId, (tx) => updateDinerBanner(tx, f.admin, { storeId: f.storeId, bannerId: id, clickBehavior: 'close', sortOrder: 1, active: true }));
    expect(await auditCount(f, 'diner_banner.updated')).toBe(1);
    const r = await asOrg(f.orgId, (tx) => deactivateDinerBanner(tx, f.admin, { storeId: f.storeId, bannerId: id }));
    expect(r.outcome).toBe('deactivated');
    expect(await auditCount(f, 'diner_banner.deactivated')).toBe(1);
    const [row] = await sql<{ active: boolean; link_url: string | null }[]>`select active, link_url from diner_banners where id = ${id}`;
    expect(row).toEqual({ active: false, link_url: null });
  });

  it('✗ http link, missing link and a banner with no image are refused and write nothing [kills: https rule; link-required rule; image-required rule]', async () => {
    const f = await fixture();
    const bad = (o: Record<string, unknown>) => asOrg(f.orgId, async (tx) => createDinerBanner(tx, f.admin, { storeId: f.storeId, storedFileId: await imageOf(f), clickBehavior: 'link', ...o }));
    await expect(bad({ linkUrl: 'http://example.com' })).rejects.toBeInstanceOf(RefusalError);
    await expect(bad({ linkUrl: '' })).rejects.toBeInstanceOf(RefusalError);
    await expect(asOrg(f.orgId, (tx) => createDinerBanner(tx, f.admin, { storeId: f.storeId, storedFileId: null, clickBehavior: 'close' }))).rejects.toBeInstanceOf(RefusalError);
    expect(await sql`select 1 from diner_banners where org_id = ${f.orgId}`).toHaveLength(0);
  });

  it('a diner sees only ITS store\'s ACTIVE banners, as signed links that expire [kills: store / active filter; unsigned or non-expiring links]', async () => {
    const f = await fixture();
    const mine = await addBanner(f);
    const hidden = await addBanner(f);
    await asOrg(f.orgId, (tx) => deactivateDinerBanner(tx, f.admin, { storeId: f.storeId, bannerId: hidden }));
    const otherImg = await imageOf(f, f.store2Id);
    await asOrg(f.orgId, (tx) => createDinerBanner(tx, f.admin, { storeId: f.store2Id, storedFileId: otherImg, clickBehavior: 'close' }));
    const got = await loadDinerBanners({ orgId: f.orgId, storeId: f.storeId });
    expect(got.map((b) => b.id)).toEqual([mine]);
    expect(got[0]!.imageUrl).toContain(`exp=${DINER_BANNER_SIGNED_SECONDS}`);
    expect(DINER_BANNER_SIGNED_SECONDS).toBeLessThanOrEqual(300);
  });

  it('✗ a file of another purpose cannot be shown as a banner [kills: the purpose join]', async () => {
    const f = await fixture();
    const face = await imageOf(f, f.storeId, 'receipt_photo');
    await sql`insert into diner_banners (org_id, store_id, stored_file_id, click_behavior, active, sort_order, created_by, updated_by) values (${f.orgId}, ${f.storeId}, ${face}, 'close', true, 0, ${f.adminId}, ${f.adminId})`;
    expect(await loadDinerBanners({ orgId: f.orgId, storeId: f.storeId })).toHaveLength(0);
  });

  it('✗ the diner role has NO grant on diner_banners or stored_files [kills: a grant to shareat_diner]', async () => {
    const f = await fixture();
    for (const t of ['diner_banners', 'stored_files']) {
      const err = await withDinerPrincipal(f.orgId, (tx) => tx.execute(dsql.raw(`select 1 from ${t} limit 1`))).then(() => null, (e: unknown) => e);
      expect(err, t).not.toBeNull();
      const e = err as Error & { cause?: Error };
      expect(`${e.message} ${e.cause?.message ?? ""}`).toMatch(/permission denied/);
    }
  });
});

describe('T-727 rule 6 - table codes', () => {
  it('End code revokes the participants, stops the code and is audited diner_join.cleared [kills: endCodeAndSignOut; the audit row]', async () => {
    const f = await fixture();
    await orgOn(f);
    await storeSwitch(f, true);
    const v = await issue(f, await openTable(f));
    await joinCode(f, v.code, 'a');
    const codes = await asOrg(f.orgId, (tx) => listDinerCodes(tx, f.admin, { storeId: f.storeId }));
    expect(codes).toHaveLength(1);
    const r = await asOrg(f.orgId, (tx) => endDinerJoinCode(tx, f.admin, { storeId: f.storeId, codeId: codes[0]!.id }));
    expect(r.signedOut).toBe(1);
    expect(await auditCount(f, 'diner_join.cleared')).toBe(1);
    await expect(joinCode(f, v.code, 'b')).rejects.toBeTruthy();
    expect(await asOrg(f.orgId, (tx) => listDinerCodes(tx, f.admin, { storeId: f.storeId }))).toHaveLength(0);
    const [p] = await sql<{ n: number }[]>`select count(*)::int n from diner_participants where org_id = ${f.orgId} and revoked_at is null`;
    expect(p!.n).toBe(0);
  });

  it('✗ a code that is not live at this store is "gone" [kills: the store scoping in getLiveCodeForStoreById]', async () => {
    const f = await fixture();
    await expect(asOrg(f.orgId, (tx) => endDinerJoinCode(tx, f.admin, { storeId: f.storeId, codeId: uuid() }))).rejects.toBeInstanceOf(RefusalError);
  });
});

describe('T-727 capability manage_customer_app - every ✅ has its ✗', () => {
  it('a person without it is refused by every new action, and nothing is written [kills: authorize removed from any of them]', async () => {
    const f = await fixture();
    const n = await nobody(f);
    const id = await addBanner(f);
    const codeId = uuid();
    const run = (fn: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<unknown>) => expect(asOrg(f.orgId, fn)).rejects.toBeInstanceOf(AuthorizationError);
    await run((tx) => setStoreDinerApp(tx, n, { storeId: f.storeId, enabled: true }));
    await run(async (tx) => createDinerBanner(tx, n, { storeId: f.storeId, storedFileId: await imageOf(f), clickBehavior: 'close' }));
    await run((tx) => updateDinerBanner(tx, n, { storeId: f.storeId, bannerId: id, clickBehavior: 'close', active: true }));
    await run((tx) => deactivateDinerBanner(tx, n, { storeId: f.storeId, bannerId: id }));
    await run((tx) => listDinerCodes(tx, n, { storeId: f.storeId }));
    await run((tx) => endDinerJoinCode(tx, n, { storeId: f.storeId, codeId }));
    expect(await auditCount(f, 'diner_app.store_set')).toBe(0);
    expect(await auditCount(f, 'diner_banner.deactivated')).toBe(0);
    const [b] = await sql<{ active: boolean }[]>`select active from diner_banners where id = ${id}`;
    expect(b!.active).toBe(true);
  });

  it('a manager of the store does not hold it by role; the admin does [kills: the matrix cell widened]', async () => {
    const f = await fixture();
    await expect(asOrg(f.orgId, (tx) => setStoreDinerApp(tx, f.manager, { storeId: f.storeId, enabled: true }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => setStoreDinerApp(tx, f.admin, { storeId: f.storeId, enabled: true }))).resolves.toBeTruthy();
  });
});
