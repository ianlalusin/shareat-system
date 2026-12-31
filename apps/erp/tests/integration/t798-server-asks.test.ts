import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError } from '@shareat/db';
import { addLines, applyPosEvents, cancelLine, addLineDiscount, cancelLineRemaining, confirmHeads, decideChange, openStand, pendingOrdersOf, previewChange, requestChange, serveLine, voidUnpaidSession } from '../../../../packages/domain/src';
import { RATES, actorOf, asOrg, closeAll, ev, fixture, makeServer0240, makeStaff, newStand, nowIso, signedIn, sql, uuid, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { checkPendingOrders } from '../../src/app/pos/_orders/pending';

afterAll(closeAll);

const sentence = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};
const base = (f: Fx) => ({ storeId: f.storeId, pairingId: f.pairingId });

async function table(f: Fx, o: { dish?: boolean } = {}) {
  const st = await newStand(f);
  const sessionId = uuid();
  const packageLineId = uuid();
  const porkLineId = uuid();
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, { ...base(f), sessionId, lines: [
      { lineId: packageLineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() },
      ...(o.dish ? [{ lineId: porkLineId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty: 1, addedAtDevice: nowIso() }] : []),
    ] });
  });
  return { sessionId, packageLineId, porkLineId, standId: st.id };
}
const lineStatus = (id: string) => sql<{ kitchen_status: string }[]>`select kitchen_status from table_session_lines where id = ${id}`.then((r) => r[0]!.kitchen_status);
const session = (id: string) => sql<{ status: string; heads_cashier: number }[]>`select status, heads_cashier from table_sessions where id = ${id}`.then((r) => r[0]!);
const voidIt = (f: Fx, sessionId: string) => asOrg(f.orgId, (tx) => voidUnpaidSession(tx, f.counter, { ...base(f), sessionId, reason: 'Customer left', voidedAtDevice: nowIso(), offline: false }));

describe('heads.set from an old tablet', () => {
  it('is refused and set aside, and the next event of the same batch is applied', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId);
    const t = await table(f);
    const porkLineId = uuid();
    const r = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [
      ev(1, 'heads.set', f.counterId, { sessionId: t.sessionId, headsCashier: 5 }),
      ev(2, 'lines.added', f.counterId, { sessionId: t.sessionId, lines: [{ lineId: porkLineId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty: 1, addedAtDevice: nowIso() }] }),
    ] }, RATES);
    expect(r.results.map((x) => x.status)).toEqual(['quarantined', 'applied']);
    expect(r.results[0]!.error).toBe('POS_EVENT_REFUSED: Guests are changed by a request from the Server tab.');
    expect((await session(t.sessionId)).heads_cashier).toBe(2);
    expect(await lineStatus(porkLineId)).toBe('queued');
  });

  it('is authorized before it is refused: a person with no record_sale gets the not-allowed answer', async () => {
    const f = await fixture();
    await signedIn(f, f.kitchenId);
    const t = await table(f);
    const r = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [ev(1, 'heads.set', f.kitchenId, { sessionId: t.sessionId, headsCashier: 5 })] }, RATES);
    expect(r.results[0]!.error).toMatch(/^POS_EVENT_NOT_ALLOWED: /);
  });
});

describe('the till cannot cancel a package line', () => {
  it('refuses the package and still cancels an a la carte line', async () => {
    const f = await fixture();
    const t = await table(f, { dish: true });
    const cancel = (lineId: string) => asOrg(f.orgId, (tx) => cancelLine(tx, f.counter, { ...base(f), lineId, reason: 'Wrong item' }));
    expect(await sentence(cancel(t.packageLineId))).toBe('A server asks for a package change on the Server tab.');
    expect(await lineStatus(t.packageLineId)).toBe('queued');
    expect(await cancel(t.porkLineId)).toEqual({ wrote: true });
  });

  it('the kitchen is told the same, not sent to the till', async () => {
    const f = await fixture();
    const t = await table(f);
    expect(await sentence(asOrg(f.orgId, (tx) => cancelLineRemaining(tx, f.kitchen, { ...base(f), lineId: t.packageLineId, reason: 'Wrong item' })))).toBe('A server asks for a package change on the Server tab.');
  });
});

describe('void and pay with an unserved package', () => {
  it('a table whose package alone is unserved is voided, and the package line is cancelled with it', async () => {
    const f = await fixture();
    const t = await table(f);
    expect(await voidIt(f, t.sessionId)).toEqual({ wrote: true });
    expect((await session(t.sessionId)).status).toBe('voided');
    expect(await lineStatus(t.packageLineId)).toBe('cancelled');
  });

  it('with an unserved dish as well the void is refused, and only the dish is named', async () => {
    const f = await fixture();
    const t = await table(f, { dish: true });
    expect(await sentence(voidIt(f, t.sessionId))).toBe('1 order is not served yet: Pork belly. Serve or cancel it first.');
    expect((await session(t.sessionId)).status).toBe('open');
  });

  it('pay still waits for the package: the list the till asks for at Finish holds it, and the till stops', async () => {
    const f = await fixture();
    const t = await table(f);
    const pending = await asOrg(f.orgId, (tx) => pendingOrdersOf(tx, f.counter, { storeId: f.storeId, sessionId: t.sessionId }));
    const answer = (async () => new Response(JSON.stringify({ pending }))) as unknown as typeof fetch;
    const ask = { storeId: f.storeId, sessionId: t.sessionId, fetch: answer };
    expect(await checkPendingOrders(ask)).toEqual({ kind: 'stopped', sentence: '1 order is not served yet: Unli Grill. Serve it first.' });
    expect(await checkPendingOrders({ ...ask, forVoid: true })).toEqual({ kind: 'clear' });
  });
});

describe('who approves a request', () => {
  /** A cashier who also holds the server's right, as a cashier does by default. */
  const cashier = async (f: Fx, name = 'Cass Both') => actorOf(f.orgId, await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, name, ['record_sale', 'request_pos_refill']));
  const counted = async (f: Fx) => {
    const sv = await makeServer0240(f);
    const t = await table(f);
    await asOrg(f.orgId, (tx) => confirmHeads(tx, sv, { storeId: f.storeId, pairingId: null, sessionId: t.sessionId, headsServer: 2 }));
    return t;
  };
  const ask = (f: Fx, who: Fx['counter'], sessionId: string) => asOrg(f.orgId, (tx) => requestChange(tx, who, { storeId: f.storeId, sessionId, kind: 'heads', heads: 4, reasonKey: 'guest_request' }));
  const decide = (f: Fx, who: Fx['counter'], requestId: string, decision: 'approve' | 'reject') => asOrg(f.orgId, (tx) => decideChange(tx, who, { storeId: f.storeId, requestId, decision }));
  const OWN = 'You asked for this change. Another cashier or a manager approves it.';

  it('a cashier cannot approve their own request, and the preview says so first; another cashier approves it', async () => {
    const f = await fixture();
    const t = await counted(f);
    const own = await cashier(f);
    const r = await ask(f, own, t.sessionId);
    expect(await asOrg(f.orgId, (tx) => previewChange(tx, own, { storeId: f.storeId, requestId: r.requestId }))).toEqual({ blocked: OWN, notes: [], needsManager: false });
    expect(await sentence(decide(f, own, r.requestId, 'approve'))).toBe(OWN);
    expect((await session(t.sessionId)).heads_cashier).toBe(2);
    expect(await decide(f, f.counter, r.requestId, 'approve')).toEqual({ wrote: true });
    expect((await session(t.sessionId)).heads_cashier).toBe(4);
  });

  it('a manager (approve_pos_correction) may approve their own request', async () => {
    const f = await fixture();
    const t = await counted(f);
    const r = await ask(f, f.manager, t.sessionId);
    expect(await asOrg(f.orgId, (tx) => previewChange(tx, f.manager, { storeId: f.storeId, requestId: r.requestId }))).toEqual({ blocked: null, notes: [], needsManager: false });
    expect(await decide(f, f.manager, r.requestId, 'approve')).toEqual({ wrote: true });
  });

  it('rejecting your own request is allowed', async () => {
    const f = await fixture();
    const t = await counted(f);
    const own = await cashier(f);
    const r = await ask(f, own, t.sessionId);
    expect(await decide(f, own, r.requestId, 'reject')).toEqual({ wrote: true });
  });
});

describe('two tablets seat one table at the same moment', () => {
  it('one is seated, the other is refused in words', async () => {
    const f = await fixture();
    const st = await newStand(f);
    const seat = () => asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId: uuid(), mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() }));
    const out = await Promise.allSettled([seat(), seat()]);
    expect(out.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = out.find((o) => o.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(RefusalError);
    expect((refused.reason as RefusalError).userMessage).toMatch(/already in use/);
  });
});

/** A table seated for 3 that the server then counted as 4, with no package yet: what a stale or offline tablet adds a package to. */
async function counted4(f: Fx) {
  const sv = await makeServer0240(f);
  const st = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: st.id, headsCashier: 3, openedAtDevice: nowIso() });
    await confirmHeads(tx, sv, { storeId: f.storeId, pairingId: null, sessionId, headsServer: 4 });
  });
  return sessionId;
}
const packageLines = (sessionId: string) =>
  sql<{ id: string; qty: number; bundle_heads: number | null; unit_price: string }[]>`select id, qty, bundle_heads, unit_price::text from table_session_lines where session_id = ${sessionId} and kind = 'package' and kitchen_status <> 'cancelled' order by qty desc, id`;
const covered = async (sessionId: string) => (await packageLines(sessionId)).reduce((a, l) => a + (l.bundle_heads ?? l.qty), 0);
const addPackage = (f: Fx, sessionId: string, lineId: string, qty: number, at = nowIso()) =>
  asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base(f), sessionId, lines: [{ lineId, menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty, addedAtDevice: at }] }));
const senior = (f: Fx, lineId: string, dinerNo: number) =>
  asOrg(f.orgId, (tx) => addLineDiscount(tx, f.counter, { ...base(f), discountId: uuid(), lineId, kind: 'senior', qty: 1, dinerNo, appliedAtDevice: nowIso() }, { readRules: RATES.readRules }));

describe('a package is billed at the billed guests', () => {
  it('cashier 3, server counted 4: an event that says 3 bills 4, the sent line stays, and sending it again changes nothing', async () => {
    const f = await fixture();
    const sessionId = await counted4(f);
    const lineId = uuid();
    const at = nowIso();
    expect(await addPackage(f, sessionId, lineId, 3, at)).toEqual({ wrote: true });
    const lines = await packageLines(sessionId);
    expect(lines.map((l) => [l.qty, l.unit_price])).toEqual([[3, '449.00'], [1, '449.00']]);
    expect(lines[0]!.id).toBe(lineId);
    expect(await addPackage(f, sessionId, lineId, 3, at)).toEqual({ wrote: false });
    expect(await packageLines(sessionId)).toEqual(lines);
    expect(await senior(f, lineId, 1)).toEqual({ wrote: true });
  });

  it('a package sent for more than the count is left as it is', async () => {
    const f = await fixture();
    const sessionId = await counted4(f);
    await addPackage(f, sessionId, uuid(), 5);
    expect((await packageLines(sessionId)).map((l) => l.qty)).toEqual([5]);
  });

  it('a bundle with an extra-head price: the guests above it are billed as extra heads, once', async () => {
    const f = await fixture();
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
              values (${f.orgId}, ${f.storeId}, ${f.menu.unli.variantId}, 'store', ${null}, 800, 2, 200, false, ${f.personId})`;
    const sessionId = await counted4(f);
    const lineId = uuid();
    const at = nowIso();
    await addPackage(f, sessionId, lineId, 3, at);
    expect(await covered(sessionId)).toBe(4);
    const lines = await packageLines(sessionId);
    expect(lines.filter((l) => l.bundle_heads === null).map((l) => [l.qty, l.unit_price])).toEqual([[1, '200.00'], [1, '200.00']]);
    expect(await addPackage(f, sessionId, lineId, 3, at)).toEqual({ wrote: false });
    expect(await packageLines(sessionId)).toEqual(lines);
  });
});

describe('the cashier is told what approving a guest change removes', () => {
  const ask = async (f: Fx, heads: number) => {
    const sv = await makeServer0240(f);
    const t = await table(f);
    await asOrg(f.orgId, (tx) => confirmHeads(tx, sv, { storeId: f.storeId, pairingId: null, sessionId: t.sessionId, headsServer: 2 }));
    const r = await asOrg(f.orgId, (tx) => requestChange(tx, sv, { storeId: f.storeId, sessionId: t.sessionId, kind: 'heads', heads, reasonKey: 'guest_request' }));
    return { ...t, requestId: r.requestId };
  };
  const preview = (f: Fx, requestId: string) => asOrg(f.orgId, (tx) => previewChange(tx, f.counter, { storeId: f.storeId, requestId }));
  const written = (sessionId: string) =>
    sql`select (select json_agg(l order by l.id) from table_session_lines l where l.session_id = s.id) lines, (select json_agg(d order by d.id) from table_session_line_discounts d join table_session_lines l on l.id = d.session_line_id where l.session_id = s.id) discounts, s.heads_cashier, s.heads_server from table_sessions s where s.id = ${sessionId}`;

  it('a senior discount on an unserved package: the note says it goes, and nothing is written', async () => {
    const f = await fixture();
    const t = await ask(f, 4);
    await senior(f, t.packageLineId, 1);
    await senior(f, t.packageLineId, 2);
    const before = await written(t.sessionId);
    expect(await preview(f, t.requestId)).toEqual({ blocked: null, notes: ['The senior discount for 2 guests will be removed: the package line is made again. Add it again after.'], needsManager: false });
    expect(await written(t.sessionId)).toEqual(before);
  });

  it('no discount, no note', async () => {
    const f = await fixture();
    const t = await ask(f, 4);
    expect(await preview(f, t.requestId)).toEqual({ blocked: null, notes: [], needsManager: false });
  });

  it('a served package going down asks for a manager', async () => {
    const f = await fixture();
    const t = await ask(f, 1);
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: null, lineId: t.packageLineId, servedAtDevice: nowIso() }));
    expect(await preview(f, t.requestId)).toEqual({ blocked: null, notes: ['The package was already served. A manager approves a lower guest count.'], needsManager: true });
  });
});

describe('void with a package', () => {
  it('a part-served package does not stop an online void', async () => {
    const f = await fixture();
    const t = await table(f);
    // a part-served dine-in package is a row from before T-800: one Serve now takes the whole order
    await sql`update table_session_lines set served_qty = 1, served_at_device = now(), served_by = ${f.kitchenId} where id = ${t.packageLineId}`;
    expect(await voidIt(f, t.sessionId)).toEqual({ wrote: true });
    expect((await session(t.sessionId)).status).toBe('voided');
  });

  it('an offline void of a table with an unserved package is recorded', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId);
    const t = await table(f);
    const r = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [ev(1, 'session.voided', f.counterId, { sessionId: t.sessionId, reason: 'Customer left', voidedAtDevice: nowIso(), offline: true })] }, RATES);
    expect(r.results.map((x) => x.status)).toEqual(['applied']);
    expect((await session(t.sessionId)).status).toBe('voided');
  });
});
