import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError } from '@shareat/db';
import { addLineDiscount, addLines, confirmHeads, decideChange, listPendingChangeRequests, openStand, readPosState, requestChange, serveLine } from '../../../../packages/domain/src';
import { RATES, asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, sql, uuid, actorOf, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { insRule, newItem } from '../../../../packages/db/tests/integration/_fixtures/t401-menu';

/**
 * T-681 S3 + S4 on real PostgreSQL: a server's "Request change" (guest count / package) and the cashier's decision.
 * Mutants (each makes a named test below red):
 *   M1 the partial unique index dropped / the domain pre-check removed ........ "one pending request per kind per table"
 *   M2 reject also applies the change ......................................... "reject changes nothing"
 *   M3 approve of a guest count writes only headsCashier, or skips correctHeads . "approve a guest count"
 *   M4 swapPackage deletes the old line, or drops the discount copy ........... "package change keeps ..."
 *   M5 swapPackage prices from the request time instead of now ................ "... bills at the price at APPROVAL"
 *   M6 authorize(request_pos_refill) / authorize(record_sale) removed ......... "capabilities"
 *   M7 audit calls removed .................................................... "audit rows"
 * (the audit pass's own mutants M1a/M1b, M3-M5, H1-H2, L6-L9 live in t681-s3-audit.test.ts)
 */
afterAll(closeAll);

const sentence = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};

async function dinner(f: Fx, amount = '599.00') {
  const it = await newItem(f, 'package', 'Dinner Grill');
  await insRule(f, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', ${null}, ${amount}, ${null}, ${null}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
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
const server = async (f: Fx) => makeServer0240(f);
const count = (f: Fx, who: Awaited<ReturnType<typeof makeServer0240>>, sessionId: string, n: number) => asOrg(f.orgId, (tx) => confirmHeads(tx, who, { storeId: f.storeId, pairingId: null, sessionId, headsServer: n }));
const ask = (f: Fx, who: Awaited<ReturnType<typeof makeServer0240>>, sessionId: string, o: { kind: 'heads' | 'package'; heads?: number; variantId?: string; reasonKey?: string; reasonNote?: string }) =>
  asOrg(f.orgId, (tx) => requestChange(tx, who, { storeId: f.storeId, sessionId, kind: o.kind, ...(o.heads !== undefined ? { heads: o.heads } : {}), ...(o.variantId ? { variantId: o.variantId } : {}), reasonKey: o.reasonKey ?? 'guest_request', ...(o.reasonNote ? { reasonNote: o.reasonNote } : {}) }));
const decide = (f: Fx, who: Fx['counter'], requestId: string, decision: 'approve' | 'reject') => asOrg(f.orgId, (tx) => decideChange(tx, who, { storeId: f.storeId, requestId, decision }));
const heads = (sessionId: string) => sql<{ heads_server: number | null; heads_cashier: number }[]>`select heads_server, heads_cashier from table_sessions where id = ${sessionId}`.then((r) => r[0]!);
const pkgLines = (sessionId: string) => sql<{ id: string; qty: number; unit_price: string; kitchen_status: string; cancelled_qty: number; menu_item_variant_id: string }[]>`
  select id, qty, unit_price::text, kitchen_status, cancelled_qty, menu_item_variant_id from table_session_lines where session_id = ${sessionId} and kind = 'package' order by added_at`;
const request = (id: string) => sql<{ status: string; decided_by: string | null; decided_at: Date | null }[]>`select status, decided_by, decided_at from pos_change_requests where id = ${id}`.then((r) => r[0]!);
const audits = (action: string, entityId: string) => sql<{ actor_person_id: string | null; before: unknown; after: unknown }[]>`select actor_person_id, before, after from audit_log where action = ${action} and entity_id = ${entityId} order by id`;

describe('one pending request per kind per table', () => {
  it('a second pending request of the same kind is refused in words; the other kind is allowed; the database holds the same rule; a decided request frees the slot', async () => {
    const f = await fixture();
    const sv = await server(f);
    const pkg2 = await dinner(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 }))).toBe('A guest-count change is already waiting for the cashier on this table.'); // [M1]
    const b = await ask(f, sv, t.sessionId, { kind: 'package', variantId: pkg2.variantId });
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'package', variantId: pkg2.variantId }))).toBe('A package change is already waiting for the cashier on this table.');
    // the database alone refuses it (the domain pre-check bypassed) [M1]
    await expect(sql`insert into pos_change_requests (org_id, store_id, session_id, kind, requested_heads, reason_key, requested_by, heads_at_request) values (${f.orgId}, ${f.storeId}, ${t.sessionId}, 'heads', 9, 'guest_request', ${f.counterId}, 2)`).rejects.toThrow(/pos_change_requests_one_pending_unique/);
    await decide(f, f.counter, a.requestId, 'reject');
    const again = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 6 });
    expect(again.requestId).not.toBe(a.requestId);
    expect(b.wrote).toBe(true);
  });

  it('the shape rules: a closed table, an uncounted table, a same-as-now value, an unknown or missing reason are all refused', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 3);
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 }))).toMatch(/Count the guests first/);
    await count(f, sv, t.sessionId, 3);
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 3 }))).toBe('This table already has 3 guests.');
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 4, reasonKey: 'because' }))).toBe('Choose a reason.');
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 4, reasonKey: 'other' }))).toMatch(/Write a short note/);
    await sql`update table_sessions set status = 'voided', voided_by = ${f.adminId}, void_reason = 'test void' where id = ${t.sessionId}`;
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 }))).toBe('This table was voided.');
  });
});

describe('reject changes nothing', () => {
  it('heads, lines and discounts stay exactly as they were; the request is rejected with who and when; a replay is a no-op, the opposite decision is refused; audited', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 4);
    const before = { h: await heads(t.sessionId), l: await pkgLines(t.sessionId) };
    const r = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 9, reasonKey: 'other', reasonNote: 'Big family arrived' });
    expect(await decide(f, f.counter, r.requestId, 'reject')).toEqual({ wrote: true });
    expect({ h: await heads(t.sessionId), l: await pkgLines(t.sessionId) }).toEqual(before); // [M2]
    const row = await request(r.requestId);
    expect(row).toMatchObject({ status: 'rejected', decided_by: f.counterId });
    expect(row.decided_at).not.toBeNull();
    expect(await decide(f, f.counter, r.requestId, 'reject')).toEqual({ wrote: false });
    expect(await sentence(decide(f, f.counter, r.requestId, 'approve'))).toBe('That request was already rejected.');
    expect(await audits('pos.change_rejected', r.requestId)).toHaveLength(1);
  });
});

describe('approve a guest count (S2 correctHeads path)', () => {
  it('raises and lowers the billed heads through correctHeads; both counts move; the package line follows; the request is approved with who/when', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 6);
    const down = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 3, reasonKey: 'guest_left' });
    expect(await decide(f, f.counter, down.requestId, 'approve')).toEqual({ wrote: true });
    expect(await heads(t.sessionId)).toEqual({ heads_server: 3, heads_cashier: 3 }); // [M3]
    const live = (await pkgLines(t.sessionId)).filter((l) => l.kitchen_status !== 'cancelled');
    expect(live.reduce((n, l) => n + l.qty, 0)).toBe(3);
    expect(await request(down.requestId)).toMatchObject({ status: 'approved', decided_by: f.counterId });
    const up = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 8, reasonKey: 'additional_guest' });
    await decide(f, f.counter, up.requestId, 'approve');
    expect(await heads(t.sessionId)).toEqual({ heads_server: 8, heads_cashier: 8 });
    expect((await pkgLines(t.sessionId)).filter((l) => l.kitchen_status !== 'cancelled').reduce((n, l) => n + l.qty, 0)).toBe(8);
    expect(await decide(f, f.counter, up.requestId, 'approve')).toEqual({ wrote: false }); // replay
    const hc = await audits('pos.heads_changed', t.sessionId);
    expect(hc.at(-1)!.after).toMatchObject({ correction: true, billed: 8, correctedBy: f.counterId, reason: 'Server request: Additional Guest Arrived' });
  });

  it('a table paid or voided meanwhile cannot be approved (the request stays pending, reject still works)', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const r = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 5 });
    await sql`update table_sessions set status = 'voided', voided_by = ${f.adminId}, void_reason = 'test void' where id = ${t.sessionId}`;
    expect(await sentence(decide(f, f.counter, r.requestId, 'approve'))).toBe('This table was voided.');
    expect((await request(r.requestId)).status).toBe('pending');
    expect(await decide(f, f.counter, r.requestId, 'reject')).toEqual({ wrote: true });
  });
});

describe('package change keeps discounts and voids, bills at the price at APPROVAL (v1 bugs B1, B2 fixed)', () => {
  const senior = (f: Fx, sessionId: string, lineId: string) =>
    asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, discountId: uuid(), lineId, kind: 'senior', qty: 1, dinerNo: 1, appliedAtDevice: nowIso() }, RATES));

  it('the old line is CANCELLED not deleted, its senior discount row stays and is re-applied to the new line, the new line is priced NOW (not at request time), add-ons are untouched', async () => {
    const f = await fixture();
    const sv = await server(f);
    const pkg2 = await dinner(f, '599.00');
    const t = await table(f, 3);
    await count(f, sv, t.sessionId, 3);
    await senior(f, t.sessionId, t.packageLineId);
    const addOn = uuid();
    await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, lines: [{ lineId: addOn, menuItemId: f.menu.pork.itemId, qty: 2, addedAtDevice: nowIso() }] }));
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: pkg2.variantId, reasonKey: 'item_unavailable' });
    // the price moves AFTER the request and BEFORE the approval: the new package bills at the price of the approval [M5]
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${pkg2.variantId}, 'store', ${null}, '650.00', ${null}, ${null}, false, ${f.personId})`;
    await new Promise((res) => setTimeout(res, 30));
    expect(await decide(f, f.counter, r.requestId, 'approve')).toEqual({ wrote: true });

    const lines = await pkgLines(t.sessionId);
    expect(lines).toHaveLength(2); // [M4] the old line still exists
    const old = lines.find((l) => l.id === t.packageLineId)!;
    expect(old).toMatchObject({ kitchen_status: 'cancelled', cancelled_qty: 3 });
    const fresh = lines.find((l) => l.id !== t.packageLineId)!;
    expect(fresh).toMatchObject({ qty: 3, unit_price: '650.00', menu_item_variant_id: pkg2.variantId, kitchen_status: 'queued' });
    const disc = await sql<{ session_line_id: string; kind: string; qty: number; diner_no: number; status: string }[]>`select session_line_id, kind, qty, diner_no, status from table_session_line_discounts where session_line_id in (${t.packageLineId}, ${fresh.id}) order by session_line_id`;
    expect(disc.map((d) => [d.session_line_id === fresh.id ? 'new' : 'old', d.kind, d.qty, d.diner_no, d.status]).sort()).toEqual([['new', 'senior', 1, 1, 'active'], ['old', 'senior', 1, 1, 'removed']]); // [M4] audit M4: the cancelled line's discount comes off it (history, not live)
    const [add] = await sql<{ kitchen_status: string; qty: number }[]>`select kitchen_status, qty from table_session_lines where id = ${addOn}`;
    expect(add).toEqual({ kitchen_status: 'queued', qty: 2 });
    expect((await request(r.requestId)).status).toBe('approved');
    const pa = await audits('pos.package_change_approved', t.sessionId);
    expect(pa).toHaveLength(1);
    expect(pa[0]!.after).toMatchObject({ heads: 3, requestId: r.requestId, approvedBy: f.counterId, discountsCarried: [{ kind: 'senior', qty: 1 }] });
  });

  it('a package that went off sale between the ask and the approval is refused in words and the table keeps its old package (one transaction); the request stays pending', async () => {
    const f = await fixture();
    const sv = await server(f);
    const pkg2 = await dinner(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: pkg2.variantId });
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${pkg2.variantId}, 'store', ${null}, ${null}, ${null}, ${null}, true, ${f.personId})`;
    await new Promise((res) => setTimeout(res, 30));
    expect(await sentence(decide(f, f.counter, r.requestId, 'approve'))).toMatch(/not on sale/);
    const lines = await pkgLines(t.sessionId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: t.packageLineId, kitchen_status: 'queued', cancelled_qty: 0 });
    expect((await request(r.requestId)).status).toBe('pending');
  });

  it('a served package cannot be swapped; the same package is refused; a plain second package is still refused (ONE_PACKAGE)', async () => {
    const f = await fixture();
    const sv = await server(f);
    const pkg2 = await dinner(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    expect(await sentence(ask(f, sv, t.sessionId, { kind: 'package', variantId: f.menu.unli.variantId }))).toBe('This table is already on that package.');
    const r = await ask(f, sv, t.sessionId, { kind: 'package', variantId: pkg2.variantId });
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, lineId: t.packageLineId, servedAtDevice: nowIso() }));
    expect(await sentence(decide(f, f.counter, r.requestId, 'approve'))).toMatch(/already served/);
    expect((await pkgLines(t.sessionId))).toHaveLength(1);
    expect(await sentence(asOrg(f.orgId, (tx) => addLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: t.sessionId, lines: [{ lineId: uuid(), menuItemId: pkg2.itemId, variantId: pkg2.variantId, qty: 2, addedAtDevice: nowIso() }] })))).toMatch(/already has a package/);
  });
});

describe('capabilities', () => {
  it('a person without request_pos_refill cannot ask; a server (no record_sale) and the kitchen cannot approve or reject; the request is untouched', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const nobody = actorOf(f.orgId, await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'No Rights', ['serve_pos_ticket']));
    await expect(ask(f, nobody, t.sessionId, { kind: 'heads', heads: 4 })).rejects.toThrow(); // [M6]
    const r = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    await expect(decide(f, sv, r.requestId, 'approve')).rejects.toThrow(); // [M6] the asker cannot approve their own request
    await expect(decide(f, sv, r.requestId, 'reject')).rejects.toThrow();
    await expect(decide(f, f.kitchen, r.requestId, 'approve')).rejects.toThrow();
    expect((await request(r.requestId)).status).toBe('pending');
    expect(await heads(t.sessionId)).toEqual({ heads_server: 2, heads_cashier: 2 });
  });

  it('another store\'s cashier cannot decide this store\'s request', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const r = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4 });
    await expect(asOrg(f.orgId, (tx) => decideChange(tx, f.managerOther, { storeId: f.storeId, requestId: r.requestId, decision: 'approve' }))).rejects.toThrow();
    expect((await request(r.requestId)).status).toBe('pending');
  });
});

describe('audit rows and the snapshot', () => {
  it('requested, approved and rejected each leave an audit row naming who; the state poll shows the cashier the list and a server only the badge', async () => {
    const f = await fixture();
    const sv = await server(f);
    const t = await table(f, 2);
    await count(f, sv, t.sessionId, 2);
    const a = await ask(f, sv, t.sessionId, { kind: 'heads', heads: 4, reasonKey: 'additional_guest' });
    const req = await audits('pos.change_requested', a.requestId);
    expect(req).toHaveLength(1); // [M7]
    expect(req[0]!.actor_person_id).toBe(sv.personId);
    expect(req[0]!.after).toMatchObject({ kind: 'heads', currentHeads: 2, requestedHeads: 4, reason: 'additional_guest' });

    const list = await asOrg(f.orgId, (tx) => listPendingChangeRequests(tx, f.counter, { storeId: f.storeId }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: a.requestId, kind: 'heads', requestedHeads: 4, billedHeads: 2, reasonLabel: 'Additional Guest Arrived' });

    const forCashier = await readPosState(f.counter, { storeId: f.storeId, since: -1 });
    const forServer = await readPosState(sv, { storeId: f.storeId, since: -1 });
    expect(forCashier.status === 'ok' && forCashier.body.changeRequests).toHaveLength(1);
    expect(forCashier.status === 'ok' && (forCashier.body.changeRequests![0] as { requestedByName?: string }).requestedByName).toBe('Sam Server');
    expect(forServer.status === 'ok' && forServer.body.changeRequests).toEqual([{ sessionId: t.sessionId, kind: 'heads' }]);

    await decide(f, f.counter, a.requestId, 'approve');
    const ap = await audits('pos.change_approved', a.requestId);
    expect(ap).toHaveLength(1);
    expect(ap[0]!.actor_person_id).toBe(f.counterId);
    expect(ap[0]!.after).toMatchObject({ status: 'approved', kind: 'heads', afterBilled: 4 });
    const after = await readPosState(f.counter, { storeId: f.storeId, since: -1 });
    expect(after.status === 'ok' && after.body.changeRequests).toEqual([]);
  });
});
