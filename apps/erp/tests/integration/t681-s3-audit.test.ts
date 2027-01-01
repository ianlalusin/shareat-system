import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError } from '@shareat/db';
import {
  addLineDiscount, addLines, completeSale, confirmHeads, correctHeads, decideChange, listPendingChangeKinds, listPendingChangeRequests, openStand, previewChange, removeLineDiscount, requestChange, voidUnpaidSession,
} from '../../../../packages/domain/src';
import { RATES, asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, sql, uuid, actorOf, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { insOptionOffer, insRule, newItem, newOption } from '../../../../packages/db/tests/integration/_fixtures/t401-menu';
import { clearTable } from '../../../../packages/domain/tests/integration/_fixtures/t787-clear-table';

/**
 * T-681 S3+S4 AUDIT FIX PASS on real PostgreSQL. Each test below is red without its fix. Mutants (each makes the named test red):
 *   H1  swapPackage drops a senior/PWD discount silently instead of refusing ................ "H1 a statutory discount that cannot carry REFUSES"
 *   H1b the preview (previewChange) removed / returns no notes ................................. "H1 the dropped path"
 *   H2  the carry loop ignores bundle capacity or the fixed-above-price rule ................... "H2 a bundle"
 *   H2b old line's already-removed (voided) discount is carried to the new line ................ "H2 a discount voided before the swap"
 *   M3  heads_at_request not stored / stale check removed ...................................... "M3 a request is stale"
 *   M4  swapPackage leaves the cancelled line's discounts active ............................... "M4 the cancelled line's discounts"
 *   M5  authorize(record_sale) removed from listPendingChangeRequests .......................... "M5 only the cashier lists"
 *   M1a the partial unique index dropped (race test) / M1b the domain pre-check removed ....... "M1 two asks at once" / "M1 a duplicate"
 *   L6  closePendingOfSession removed from completeSale / voidUnpaidSession .................... "L6 a table paid or voided"
 *   L7  the status guard trigger dropped ....................................................... "L7 a decided request"
 *   L8  decide: no row lock (getRequestForUpdate -> getRequest) ................................ "L8 approve against approve" / "approve against reject"
 *   L9  the request-time check for a required choice removed ................................... "L9 a package that needs a flavour"
 */
afterAll(closeAll);

const sentence = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};
const internal = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).message;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pkgItem(f: Fx, name: string, amount: string, bundleHeads: number | null = null, extra: string | null = null) {
  const it = await newItem(f, 'package', name);
  await insRule(f, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', ${null}, ${amount}, ${bundleHeads}, ${extra}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await sleep(60);
  return it;
}

async function table(f: Fx, cashier = 2) {
  const st = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  const packageLineId = uuid();
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: cashier, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId: packageLineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: cashier, addedAtDevice: nowIso() }] });
  });
  return { sessionId, packageLineId };
}
type Who = Awaited<ReturnType<typeof makeServer0240>>;
const count = (f: Fx, who: Who, sessionId: string, n: number) => asOrg(f.orgId, (tx) => confirmHeads(tx, who, { storeId: f.storeId, pairingId: null, sessionId, headsServer: n }));
const ask = (f: Fx, who: Who, sessionId: string, o: { kind: 'heads' | 'package'; heads?: number; variantId?: string; reasonKey?: string }) =>
  asOrg(f.orgId, (tx) => requestChange(tx, who, { storeId: f.storeId, sessionId, kind: o.kind, ...(o.heads !== undefined ? { heads: o.heads } : {}), ...(o.variantId ? { variantId: o.variantId } : {}), reasonKey: o.reasonKey ?? 'guest_request' }));
const decide = (f: Fx, who: Fx['counter'], requestId: string, decision: 'approve' | 'reject') => asOrg(f.orgId, (tx) => decideChange(tx, who, { storeId: f.storeId, requestId, decision }));
const preview = (f: Fx, requestId: string) => asOrg(f.orgId, (tx) => previewChange(tx, f.counter, { storeId: f.storeId, requestId }));
const request = (id: string) => sql<{ status: string; decided_by: string | null; heads_at_request: number }[]>`select status, decided_by, heads_at_request from pos_change_requests where id = ${id}`.then((r) => r[0]!);
const lines = (sessionId: string) => sql<{ id: string; qty: number; bundle_heads: number | null; unit_price: string; kitchen_status: string; cancelled_qty: number; name: string }[]>`
  select id, qty, bundle_heads, unit_price::text, kitchen_status, cancelled_qty, name from table_session_lines where session_id = ${sessionId} and kind = 'package' order by added_at, id`;
const discounts = (sessionId: string) => sql<{ line_id: string; kind: string; qty: number; value_type: string; value: string; status: string }[]>`
  select d.session_line_id as line_id, d.kind, d.qty, d.value_type, d.value::text, d.status from table_session_line_discounts d join table_session_lines l on l.id = d.session_line_id where l.session_id = ${sessionId} order by d.applied_at_device, d.id`;

type Disc = { kind: 'senior' | 'pwd' | 'preset' | 'custom'; diner?: number; presetId?: string; valueType?: 'percent' | 'fixed'; value?: string; qty?: number };
async function discount(f: Fx, lineId: string, d: Disc): Promise<string> {
  const discountId = uuid();
  await asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, discountId, lineId, kind: d.kind, qty: d.qty ?? 1, ...(d.diner ? { dinerNo: d.diner } : {}), ...(d.presetId ? { presetId: d.presetId } : {}), ...(d.valueType ? { valueType: d.valueType, value: d.value } : {}), appliedAtDevice: nowIso() }, RATES));
  await sleep(8); // applied_at_device orders the carry
  return discountId;
}

describe('H1 / H2: the discounts of a package swap', () => {
  it('H1 a statutory discount that cannot carry REFUSES the approval in words; nothing changes; the preview says the same before she taps Yes', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const free = await pkgItem(f, 'Free Tasting', '0.00'); // a free line takes no discount, so a senior cannot ride along
    const t = await table(f, 3);
    await count(f, sv, t.sessionId, 3);
    await discount(f, t.packageLineId, { kind: 'senior', diner: 1 });
    await discount(f, t.packageLineId, { kind: 'pwd', diner: 2 });
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: free.variantId });
    const expected = 'The new package cannot keep the senior/PWD discount for 2 guests — change the package or the count first.';
    expect(await sentence(decide(f, f.counter, r.requestId, 'approve'))).toBe(expected); // [H1]
    expect(await preview(f, r.requestId)).toEqual({ blocked: expected, notes: [], needsManager: false }); // [H1b]
    const ls = await lines(t.sessionId);
    expect(ls).toHaveLength(1);
    expect(ls[0]).toMatchObject({ id: t.packageLineId, kitchen_status: 'queued', cancelled_qty: 0 });
    expect((await discounts(t.sessionId)).map((d) => [d.kind, d.status])).toEqual([['senior', 'active'], ['pwd', 'active']]);
    expect((await request(r.requestId)).status).toBe('pending');
  });

  it('H1 the dropped path: other kinds may drop, and the cashier reads a plain line of what drops BEFORE confirming; the senior carries; the old rows are history', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const cheap = await pkgItem(f, 'Cheap Set', '99.00'); // 99 a head: a 150 peso discount cannot be taken
    const t = await table(f, 3);
    await count(f, sv, t.sessionId, 3);
    await discount(f, t.packageLineId, { kind: 'senior', diner: 1 });
    await discount(f, t.packageLineId, { kind: 'custom', valueType: 'fixed', value: '150' });
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: cheap.variantId });
    expect(await preview(f, r.requestId)).toEqual({ blocked: null, notes: ['The custom discount on 1 guest will be dropped: the new package cannot take it.'], needsManager: false }); // [H1b]
    expect((await request(r.requestId)).status).toBe('pending'); // the preview wrote nothing
    expect((await lines(t.sessionId))).toHaveLength(1);
    expect(await decide(f, f.counter, r.requestId, 'approve')).toEqual({ wrote: true });
    const ls = await lines(t.sessionId);
    const fresh = ls.find((l) => l.id !== t.packageLineId)!;
    const ds = await discounts(t.sessionId);
    expect(ds.filter((d) => d.status === 'active').map((d) => [d.line_id === fresh.id ? 'new' : 'old', d.kind])).toEqual([['new', 'senior']]);
    expect(ds.filter((d) => d.status === 'removed').map((d) => d.kind).sort()).toEqual(['custom', 'senior']); // old line: both removed, kept as history
    const [pa] = await sql<{ after: { discountsDropped: { kind: string; qty: number }[] } }[]>`select after from audit_log where action = 'pos.package_change_approved' and entity_id = ${t.sessionId}`;
    expect(pa!.after.discountsDropped).toMatchObject([{ kind: 'custom', qty: 1 }]);
  });

  it('H2 a bundle "up to 4" package with an extra-head line: senior + PWD + preset + custom % fill the bundle; the fixed 150 cannot sit on a 100 peso extra head and drops', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const bundle = await pkgItem(f, 'Family Bundle', '500.00', 4, '100.00');
    const t = await table(f, 6);
    await count(f, sv, t.sessionId, 6);
    await discount(f, t.packageLineId, { kind: 'senior', diner: 1 });
    await discount(f, t.packageLineId, { kind: 'pwd', diner: 2 });
    await discount(f, t.packageLineId, { kind: 'preset', presetId: f.emp10 });
    await discount(f, t.packageLineId, { kind: 'custom', valueType: 'percent', value: '20' });
    await discount(f, t.packageLineId, { kind: 'custom', valueType: 'fixed', value: '150' });
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: bundle.variantId });
    expect((await preview(f, r.requestId)).notes).toEqual(['The custom discount on 1 guest will be dropped: the new package cannot take it.']);
    await decide(f, f.counter, r.requestId, 'approve');
    const live = (await lines(t.sessionId)).filter((l) => l.id !== t.packageLineId);
    const b = live.find((l) => l.bundle_heads === 4)!;
    const extra = live.find((l) => l.bundle_heads === null)!;
    expect(b).toMatchObject({ qty: 1, unit_price: '500.00' });
    expect(extra).toMatchObject({ qty: 2, unit_price: '100.00', name: 'Family Bundle (extra head)' }); // 6 heads = 4 in the bundle + 2 extra
    const active = (await discounts(t.sessionId)).filter((d) => d.status === 'active');
    expect(active.filter((d) => d.line_id === b.id).map((d) => d.kind + (d.value_type === 'fixed' ? ':fixed' : '')).sort()).toEqual(['custom', 'preset', 'pwd', 'senior']); // [H2] 4 units = the bundle's capacity
    expect(active.filter((d) => d.line_id === extra.id)).toEqual([]);
    expect(active.some((d) => d.value_type === 'fixed')).toBe(false); // the fixed 150 never reaches a 100 peso line
  });

  it('H2 a discount voided before the swap stays voided on the old line and is NOT carried; the live one is', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const dinner = await pkgItem(f, 'Dinner Grill', '599.00');
    const t = await table(f, 3);
    await count(f, sv, t.sessionId, 3);
    const gone = await discount(f, t.packageLineId, { kind: 'senior', diner: 1 });
    await discount(f, t.packageLineId, { kind: 'senior', diner: 2 });
    await asOrg(f.orgId, (tx) => removeLineDiscount(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, discountId: gone, removedAtDevice: nowIso() }));
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: dinner.variantId });
    await decide(f, f.counter, r.requestId, 'approve');
    const fresh = (await lines(t.sessionId)).find((l) => l.id !== t.packageLineId)!;
    const ds = await discounts(t.sessionId);
    expect(ds.filter((d) => d.line_id === fresh.id).map((d) => [d.kind, d.qty, d.status])).toEqual([['senior', 1, 'active']]); // [H2b] one carried, not two
    expect(ds.filter((d) => d.status === 'active')).toHaveLength(1);
  });

  it("M4 the cancelled line's discounts come off it (status removed), so no guest is discounted on the old line and the new one", async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const dinner = await pkgItem(f, 'Dinner Grill', '599.00');
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    await discount(f, t.packageLineId, { kind: 'senior', diner: 1 });
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: dinner.variantId });
    await decide(f, f.counter, r.requestId, 'approve');
    const ds = await discounts(t.sessionId);
    const onOld = ds.filter((d) => d.line_id === t.packageLineId);
    expect(onOld).toHaveLength(1);
    expect(onOld[0]!.status).toBe('removed'); // [M4]
    const [{ n }] = await sql<[{ n: string }]>`select count(*)::text n from table_session_line_discounts d join table_session_lines l on l.id = d.session_line_id where l.session_id = ${t.sessionId} and d.status = 'active' and l.cancelled_qty >= l.qty`;
    expect(Number(n)).toBe(0); // no active discount rides on a cancelled line: a discount report cannot count it twice
  });
});

describe('M3: a stale request', () => {
  it('M3 a request is stale once the billed heads moved: approving is refused in words, the request stays pending and can be rejected; heads_at_request is stored', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const dinner = await pkgItem(f, 'Dinner Grill', '599.00');
    const t = await table(f, 3);
    await count(f, sv, t.sessionId, 3);
    const pkgAsk = await ask(f, sv, t.sessionId, { kind: 'package', variantId: dinner.variantId });
    const headsAsk = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 });
    expect((await request(pkgAsk.requestId)).heads_at_request).toBe(3);
    await decide(f, f.counter, headsAsk.requestId, 'approve'); // the table is now 5 guests
    const stale = 'This table was changed after the request — ask again.';
    expect(await sentence(decide(f, f.counter, pkgAsk.requestId, 'approve'))).toBe(stale); // [M3]
    expect((await preview(f, pkgAsk.requestId)).blocked).toBe(stale);
    expect((await request(pkgAsk.requestId)).status).toBe('pending');
    expect((await lines(t.sessionId)).filter((l) => l.cancelled_qty < l.qty).every((l) => l.name.startsWith('Unli'))).toBe(true); // still the old package
    expect(await decide(f, f.counter, pkgAsk.requestId, 'reject')).toEqual({ wrote: true });
    // and a heads request goes stale the same way
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 7 });
    await asOrg(f.orgId, (tx) => correctHeads(tx, f.counter, { storeId: f.storeId, pairingId: null, sessionId: t.sessionId, heads: 4, reason: 'Recount of the table by the manager' }));
    expect(await sentence(decide(f, f.counter, a.requestId, 'approve'))).toBe(stale);
  });
});

describe('M5: the cashier list', () => {
  it('M5 only the cashier lists the full requests; a server gets the badge list; package names are right for several tables at once', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const dinner = await pkgItem(f, 'Dinner Grill', '599.00');
    const t1 = await table(f, 2);
    const t2 = await table(f, 3);
    await count(f, sv, t1.sessionId, 2);
    await count(f, sv, t2.sessionId, 3);
    await ask(f, sv, t1.sessionId, { kind: 'package', variantId: dinner.variantId });
    await ask(f, sv, t2.sessionId, { kind: 'package', variantId: dinner.variantId });
    await ask(f, sv, t2.sessionId, { kind: 'heads', heads: 4 });
    await expect(asOrg(f.orgId, (tx) => listPendingChangeRequests(tx, sv, { storeId: f.storeId }))).rejects.toThrow(); // [M5] a server cannot read the cashier's list
    const list = await asOrg(f.orgId, (tx) => listPendingChangeRequests(tx, f.counter, { storeId: f.storeId }));
    expect(list).toHaveLength(3);
    const pk = list.filter((r) => r.kind === 'package');
    expect(pk.map((r) => [r.sessionId, r.currentPackageName, r.requestedPackageName]).sort()).toEqual([[t1.sessionId, 'Unli Grill', 'Dinner Grill'], [t2.sessionId, 'Unli Grill', 'Dinner Grill']].sort());
    const badges = await asOrg(f.orgId, (tx) => listPendingChangeKinds(tx, sv, { storeId: f.storeId }));
    expect(badges).toHaveLength(3);
    expect(Object.keys(badges[0]!).sort()).toEqual(['kind', 'sessionId']);
    const nobody = actorOf(f.orgId, await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'No Rights', ['serve_pos_ticket']));
    await expect(asOrg(f.orgId, (tx) => listPendingChangeKinds(tx, nobody, { storeId: f.storeId }))).rejects.toThrow();
  });
});

describe('M1: one pending request per kind per table', () => {
  it('M1 two asks at once for the same kind: exactly one wins, the other gets the "already waiting" sentence, one pending row', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const results = await Promise.allSettled([ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 }), ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(RefusalError);
    expect((lost.reason as RefusalError).userMessage).toBe('A guest-count change is already waiting for the cashier on this table.');
    const [{ n }] = await sql<[{ n: string }]>`select count(*)::text n from pos_change_requests where session_id = ${t.sessionId} and status = 'pending'`;
    expect(Number(n)).toBe(1);
  });

  it('M1 a duplicate with the SAME value is refused by the domain pre-check first (its own reason), and the database index alone refuses it too', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    const second = ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    expect(await sentence(second)).toBe('A guest-count change is already waiting for the cashier on this table.');
    expect(await internal(ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 }))).toBe('pos: change already pending'); // [M1b] the pre-check, not the index's "(race)" path
    await expect(sql`insert into pos_change_requests (org_id, store_id, session_id, kind, requested_heads, reason_key, requested_by, heads_at_request) values (${f.orgId}, ${f.storeId}, ${t.sessionId}, 'heads', 4, 'guest_request', ${f.counterId}, 2)`).rejects.toThrow(/pos_change_requests_one_pending_unique/); // [M1a]
  });
});

describe('L6: no request dangles', () => {
  const pay = (f: Fx, sessionId: string, lineId: string, gross: string) =>
    asOrg(f.orgId, (tx) => completeSale(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, receiptId: uuid(), terminalNo: 1, terminalSeq: Math.floor(Math.random() * 1e6) + 1, issuedAtDevice: nowIso(), offline: false, device: { subtotal: gross, discountTotal: '0.00', total: gross, lines: [{ lineId, gross, discountTotal: '0.00', net: gross }] }, payments: [{ tenderId: f.cash, amount: gross, toCheck: false }], seniors: [] } as unknown as Parameters<typeof completeSale>[2], RATES));

  it('L6 a table paid or voided closes its waiting requests in the same transaction (status closed, by whoever paid or voided); the cashier list and badges drop them', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const dinner = await pkgItem(f, 'Dinner Grill', '599.00');
    const paid = await table(f, 2);
    const voided = await table(f, 2);
    for (const t of [paid, voided]) await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, paid.sessionId, { kind: 'heads', heads: 4 });
    const b = await ask(f, sv, paid.sessionId, { kind: 'package', variantId: dinner.variantId });
    const c = await ask(f, sv, voided.sessionId, { kind: 'heads', heads: 3 });
    expect(await pay(f, paid.sessionId, paid.packageLineId, '898.00')).toMatchObject({ wrote: true });
    await clearTable(sql, voided.sessionId);
    await asOrg(f.orgId, (tx) => voidUnpaidSession(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: voided.sessionId, reason: 'walked out', voidedAtDevice: nowIso(), offline: false }));
    for (const id of [a.requestId, b.requestId, c.requestId]) expect(await request(id)).toMatchObject({ status: 'closed', decided_by: f.counterId }); // [L6]
    expect(await asOrg(f.orgId, (tx) => listPendingChangeRequests(tx, f.counter, { storeId: f.storeId }))).toEqual([]);
    expect(await asOrg(f.orgId, (tx) => listPendingChangeKinds(tx, sv, { storeId: f.storeId }))).toEqual([]);
    expect(await sentence(decide(f, f.counter, b.requestId, 'approve'))).toBe('That request was already closed.'); // paid meanwhile, package kind
    expect(await sentence(decide(f, f.counter, c.requestId, 'reject'))).toBe('That request was already closed.');
  });
});

describe('L7: a decided request never changes', () => {
  it('L7 the database refuses approved -> rejected, a decided row back to pending, and pending -> anything but approved/rejected/closed', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    await decide(f, f.counter, a.requestId, 'approve');
    await expect(sql`update pos_change_requests set status = 'rejected' where id = ${a.requestId}`).rejects.toThrow(/already approved/); // [L7]
    await expect(sql`update pos_change_requests set status = 'pending', decided_by = null, decided_at = null where id = ${a.requestId}`).rejects.toThrow(/already approved/);
    const b = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 6 });
    await expect(sql`update pos_change_requests set status = 'pending' where id = ${b.requestId}`).rejects.toThrow(/can only be approved, rejected or closed/);
    await expect(sql`update pos_change_requests set status = 'closed', decided_by = ${f.counterId}, decided_at = now() where id = ${b.requestId}`).resolves.toBeDefined();
  });
});

describe('L8: races between cashiers', () => {
  it('L8 approve against approve: one applies, the other is a replay no-op; the heads move once; one audit row', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 });
    const rs = await Promise.all([decide(f, f.counter, a.requestId, 'approve'), decide(f, f.counter, a.requestId, 'approve')]);
    expect(rs.map((r) => r.wrote).sort()).toEqual([false, true]);
    const [{ n }] = await sql<[{ n: string }]>`select count(*)::text n from audit_log where action = 'pos.change_approved' and entity_id = ${a.requestId}`;
    expect(Number(n)).toBe(1);
    const live = (await lines(t.sessionId)).filter((l) => l.kitchen_status !== 'cancelled');
    expect(live.reduce((s, l) => s + l.qty, 0)).toBe(5);
  });

  it('L8 approve against reject: exactly one wins and the table agrees with the winner', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 });
    const rs = await Promise.allSettled([decide(f, f.counter, a.requestId, 'approve'), decide(f, f.counter, a.requestId, 'reject')]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const loser = rs.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toBeInstanceOf(RefusalError);
    const row = await request(a.requestId);
    expect(['approved', 'rejected']).toContain(row.status);
    expect((loser.reason as RefusalError).userMessage).toBe(`That request was already ${row.status}.`);
    const [h] = await sql<{ heads_server: number; heads_cashier: number }[]>`select heads_server, heads_cashier from table_sessions where id = ${t.sessionId}`;
    expect(h).toEqual(row.status === 'approved' ? { heads_server: 5, heads_cashier: 5 } : { heads_server: 2, heads_cashier: 2 });
  });
});

describe('L9: a package that needs a choice the table never made', () => {
  it('L9 a package with a required flavour group the old package lacked is refused at REQUEST time, in words; a package without one is fine', async () => {
    const f = await fixture();
    const sv = await makeServer0240(f);
    const plain = await pkgItem(f, 'Plain Set', '599.00');
    const needs = await pkgItem(f, 'Flavoured Set', '650.00');
    const { groupId, valueId } = await newOption(f); // min 1, max 1, single
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, sort_order, created_by) values (${f.orgId}, ${groupId}, ${needs.itemId}, 0, ${f.personId})`;
    await insOptionOffer(f, valueId, 0);
    await sleep(60);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const msg = await sentence(ask(f, sv, t.sessionId, { kind: 'package', variantId: needs.variantId }));
    expect(msg).toMatch(/^Flavoured Set needs a Grp-[\w-]+ choice that this table has not made\./); // [L9]
    const [{ n }] = await sql<[{ n: string }]>`select count(*)::text n from pos_change_requests where session_id = ${t.sessionId}`;
    expect(Number(n)).toBe(0);
    expect((await ask(f, sv, t.sessionId, { kind: 'package', variantId: plain.variantId })).wrote).toBe(true);
  });
});
