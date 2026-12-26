import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-785 S4 (WO-25): Out on the stockroom phone. The phone action runs with a real stockroom sign-in; the big screen's own action runs on an identical second
 * organisation; the NEW rows of both are compared with ids and clock times taken out.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string }, session: '', cookie: '' }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../../../../tests/helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  readStockroomToken: vi.fn(async () => h.session),
  readPosTabletToken: vi.fn(async () => h.cookie),
  readSessionToken: vi.fn(async () => null),
  clearSessionCookie: vi.fn(),
  clearStockroomCookie: vi.fn(),
  setStockroomCookie: vi.fn(),
  setPosTabletCookie: vi.fn(),
}));

import { closeDb } from '@shareat/db';
import { newSessionToken, posTabletTokenHash, setPin, signInOnStockroomPhone, staffCodeToTabletEmployeeId, type Capability } from '@shareat/auth';
import { addDays, formatBusinessDayLong, parseBusinessDate } from '@shareat/core/datetime';
import { putAway, recordGoodsPurchase, setTabletStockroomEnabled, stockroomView } from '@shareat/domain';
import { captureRedirect, outcomeOf, resetJar } from '../../../../tests/helpers/flash-jar';
import { actorOf, asOrg, uid } from '../../../../packages/domain/tests/integration/_fixtures/t475-ap';
import { t785Fixture, TODAY } from '../../../../packages/domain/tests/integration/_fixtures/t785';
import { businessDateOf } from '../../../../packages/domain/src/pos/shared';
import { stockroomOutAction } from '../../src/app/stockroom/actions';
import { createTransferAction } from '../../src/app/inventory/transfers/actions';
import { saveUsageDraftAction } from '../../src/app/inventory/usage/actions';
import { recordReturnAction } from '../../src/app/inventory/returns/actions';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ALL: Capability[] = ['put_away_stock', 'transfer_stock', 'record_stock_movement', 'record_wastage', 'record_supplier_return'];
let pinSeq = 0;
const nextPin = () => String(610_000 + ((process.pid * 89 + (pinSeq += 6151)) % 380_000));

/** A store with 10 kg Pork and 5 kg Kimchi counted into the kitchen, and a signed-in stockroom phone. */
async function world(hint: string, grants: Capability[] = ALL) {
  const f = await t785Fixture(sql, hint);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const dryId = await f.room(f.storeId, 'Dry store', 'normal', 'storage', false);
  const person = async (name: string, caps: Capability[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid(name)}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
    for (const g of caps) await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, ${g}, ${f.adminId}, 'grant')`;
    return p!.id;
  };
  const staffId = await person('Stock', grants);
  await sql`insert into employments (org_id, person_id, store_id, staff_code, employment_status, started_on) values (${f.orgId}, ${staffId}, ${f.storeId}, 'SE-007', 'regular', '2026-01-01')`;
  const pin = nextPin();
  await asOrg(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: staffId, storeId: f.storeId, pin }));
  const staff = actorOf(f.orgId, staffId);

  const delivery = await asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY, proofFileId: f.receiptId, bill: null,
      lines: [f.porkId, f.sidesId].map((itemId, i) => ({ itemId, orderedQuantity: i ? '5' : '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null })),
    }),
  );
  const counter = actorOf(f.orgId, await person('Counter', ['put_away_stock']));
  await asOrg(f.orgId, (tx) =>
    putAway(tx, counter, { requestId: crypto.randomUUID(), storeId: f.storeId, roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '10' }, { itemId: f.sidesId, quantity: '5' }] }),
  );

  const cookie = newSessionToken();
  const [pairing] = await sql<{ id: string }[]>`insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${f.orgId}, ${f.storeId}, ${uid('Phone')}, ${posTabletTokenHash(cookie)}, ${f.adminId}) returning id`;
  await asOrg(f.orgId, (tx) => setTabletStockroomEnabled(tx, f.admin, { pairingId: pairing!.id, enabled: true }));
  const signedIn = await signInOnStockroomPhone(null, { cookieToken: cookie, staffCode: staffCodeToTabletEmployeeId('SE-007')!, pin });

  const names = await sql<{ id: string; name: string }[]>`select id, name from items where org_id = ${f.orgId}`;
  const porkName = names.find((n) => n.id === f.porkId)!.name;
  const use = () => Object.assign(h, { actor: staff, session: signedIn.token, cookie });
  return { ...f, dryId, staff, porkName, counter, deliveryId: (delivery as { deliveryId: string }).deliveryId, use };
}
type World = Awaited<ReturnType<typeof world>>;

const NEW_ROWS = {
  stock_movements: 'select t.* from stock_movements t where t.org_id = $1',
  stock_transfers: 'select t.* from stock_transfers t where t.org_id = $1',
  stock_transfer_lines: 'select t.* from stock_transfer_lines t join stock_transfers p on p.id = t.transfer_id where p.org_id = $1',
  stock_usage_records: 'select t.* from stock_usage_records t where t.org_id = $1',
  stock_usage_lines: 'select t.* from stock_usage_lines t join stock_usage_records p on p.id = t.record_id where p.org_id = $1',
  supplier_returns: 'select t.* from supplier_returns t where t.org_id = $1',
  supplier_return_lines: 'select t.* from supplier_return_lines t join supplier_returns p on p.id = t.return_id where p.org_id = $1',
  journal_entries: 'select t.* from journal_entries t where t.org_id = $1',
  journal_lines: 'select t.* from journal_lines t join journal_entries p on p.id = t.entry_id where p.org_id = $1',
} as const;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const SKIP = /^(id|hash|prev_hash|row_hash)$|_at$/;

/** The rows `go` adds, comparable between two organisations. */
async function written(f: World, go: () => Promise<unknown>): Promise<Record<string, string[]>> {
  const read = async (q: string) => Array.from(await sql.unsafe<Record<string, unknown>[]>(q, [f.orgId]));
  const before = new Map<string, Set<string>>();
  for (const [name, q] of Object.entries(NEW_ROWS)) before.set(name, new Set((await read(q)).map((r) => String(r.id))));
  await go();
  const labels = new Map<string, string>();
  for (const r of await sql<{ id: string; label: string }[]>`
    select id, name as label from stock_locations where org_id = ${f.orgId}
    union all select id, split_part(name, '-', 1) from items where org_id = ${f.orgId}
    union all select id, code from accounts where org_id = ${f.orgId}`) labels.set(r.id, r.label);
  labels.set(f.staff.personId, 'who');
  labels.set(f.supplierId, 'supplier');
  labels.set(f.deliveryId, 'delivery');
  const [supplier] = await sql<{ name: string }[]>`select name from suppliers where id = ${f.supplierId}`;
  const out: Record<string, string[]> = {};
  for (const [name, q] of Object.entries(NEW_ROWS)) {
    out[name] = (await read(q))
      .filter((r) => !before.get(name)!.has(String(r.id)))
      .map((r) =>
        JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !SKIP.test(k)).sort(([a], [b]) => a.localeCompare(b))))
          .replace(UUID, (id) => labels.get(id) ?? '#')
          .replaceAll(supplier!.name, 'SUPPLIER'),
      )
      .sort();
  }
  return out;
}

const pork = (f: World, quantity: string) => [{ itemId: f.porkId, quantity }];
type Ask = Parameters<typeof stockroomOutAction>[0];
const phone = (f: World, ask: Partial<Ask> & Pick<Ask, 'reason'>) => {
  f.use();
  return stockroomOutAction({ requestId: crypto.randomUUID(), roomId: f.kitchenId, lines: pork(f, '3'), ...ask } as Ask);
};
const message = async (p: ReturnType<typeof phone>) => {
  const r = await p;
  return r.ok ? r.done : r.locked ? 'locked' : r.message;
};
const view = (f: World) => asOrg(f.orgId, (tx) => stockroomView(tx, f.staff, { storeId: f.storeId }));
const bigScreen = async (f: World, action: (fd: FormData) => Promise<void>, fields: Record<string, string>) => {
  f.use();
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  resetJar();
  const redirected = await captureRedirect(() => action(fd)).catch(() => null);
  if (redirected) expect(outcomeOf(redirected).flash.error).toBeUndefined();
};
const count = async (f: World, table: string) => Number((await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where org_id = $1`, [f.orgId]))[0]!.n);

for (const kind of ['used', 'waste'] as const) {
  const reason = kind === 'waste' ? { wastageReason: 'spoilage' } : {};
  const right: Capability = kind === 'waste' ? 'record_wastage' : 'record_stock_movement';
  const sentence = kind === 'waste' ? "can't record wastage" : "can't";

  describe(kind === 'waste' ? 'Waste' : 'Used', () => {
    it('writes what the Usage page writes: a draft that has moved nothing', async () => {
      const [a, b] = [await world(`${kind}big`), await world(`${kind}phone`)];
      const usedOn = await asOrg(a.orgId, (tx) => businessDateOf(tx, a.orgId, a.storeId, undefined));
      const big = await written(a, () =>
        bigScreen(a, saveUsageDraftAction, { storeId: a.storeId, kind: kind === 'waste' ? 'wastage' : 'usage', locationId: a.kitchenId, usedOn, reasonCode: reason.wastageReason ?? '', departmentId: '', itemId: a.porkId, quantity: '3' }),
      );
      const mine = await written(b, async () => expect(await message(phone(b, { reason: kind, ...reason }))).toBe('Sent to the manager'));
      expect(big.stock_usage_records).toHaveLength(1);
      expect(big.stock_movements).toEqual([]);
      expect(mine).toEqual(big);
    });

    it('is shown and allowed only with its right', async () => {
      const f = await world(`${kind}right`, ALL.filter((c) => c !== right));
      expect((await view(f)).out[kind]).toBe(false);
      expect(await message(phone(f, { reason: kind, ...reason, lines: pork(f, '11') }))).toContain(sentence);
      expect(await count(f, 'stock_usage_records')).toBe(0);
    });

    it('refuses more than the room holds, and a storage room', async () => {
      const f = await world(`${kind}much`);
      expect(await message(phone(f, { reason: kind, ...reason, lines: pork(f, '11') }))).toBe(`Only 10 kg of ${f.porkName} is in Kitchen.`);
      await message(phone(f, { reason: 'move', toRoomId: f.dryId }));
      expect(await message(phone(f, { reason: kind, ...reason, roomId: f.dryId, lines: pork(f, '1') }))).toBe('Move it to the kitchen first.');
      expect(await count(f, 'stock_usage_records')).toBe(0);
    });

    it('a retry records one draft', async () => {
      const f = await world(`${kind}retry`);
      const ask = { reason: kind, ...reason, requestId: crypto.randomUUID() } as const;
      expect(await message(phone(f, ask))).toBe('Sent to the manager');
      expect(await message(phone(f, ask))).toBe('Sent to the manager');
      expect(await count(f, 'stock_usage_records')).toBe(1);
    });

    it('at 01:30 Manila is dated with the business day, not the calendar day', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${addDays(parseBusinessDate(TODAY), 1)}T01:30:00+08:00`) });
      try {
        const f = await world(`${kind}night`);
        expect(await message(phone(f, { reason: kind, ...reason }))).toBe('Sent to the manager');
        expect((await sql`select used_on::text as d from stock_usage_records where org_id = ${f.orgId}`)[0]!.d).toBe(TODAY);
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses a room of another store', async () => {
      const [f, other] = [await world(`${kind}store`), await world(`${kind}other`)];
      expect(await message(phone(f, { reason: kind, ...reason, roomId: other.kitchenId }))).toBe('Pick a room to take them from.');
      expect(await count(f, 'stock_usage_records')).toBe(0);
    });
  });
}

/** The delivery line of Pork on the fixture's delivery. */
const porkLine = async (f: World) =>
  (await sql<{ id: string; location_id: string }[]>`select id, location_id from delivery_lines where delivery_id = ${f.deliveryId} and item_id = ${f.porkId}`)[0]!;
const back = (f: World, over: Record<string, unknown> = {}) => ({ reason: 'return' as const, supplierId: f.supplierId, deliveryId: f.deliveryId, why: 'Spoiled on arrival', ...over });

describe('Return', () => {
  it('writes what the Supplier returns page writes', async () => {
    const [a, b] = [await world('rtbig'), await world('rtphone')];
    const line = await porkLine(a);
    const big = await written(a, () =>
      bigScreen(a, recordReturnAction, { storeId: a.storeId, supplierId: a.supplierId, deliveryId: a.deliveryId, deliveryLineId: line.id, itemId: a.porkId, itemKind: 'raw_material', locationId: a.kitchenId, quantity: '3', reason: 'Spoiled on arrival' }),
    );
    const lineOfB = await porkLine(b);
    const mine = await written(b, async () => expect(await message(phone(b, back(b)))).toBe('Done'));
    expect(big.supplier_returns).toHaveLength(1);
    expect(big.journal_lines).not.toEqual([]);
    const same = (rows: Record<string, string[]>, lineId: string) => JSON.stringify(rows).replaceAll(lineId, 'LINE');
    expect(mine.supplier_return_lines).toHaveLength(1);
    expect((await sql`select delivery_line_id from supplier_return_lines l join supplier_returns r on r.id = l.return_id where r.org_id = ${b.orgId}`)[0]!.delivery_line_id).toBe(lineOfB.id);
    expect(same(mine, lineOfB.id)).toBe(same(big, line.id));
  });

  it('offers the delivery with its items, only with Record a supplier return', async () => {
    const f = await world('rtoffer');
    const [d] = (await view(f)).deliveries;
    expect(d).toMatchObject({ deliveryId: f.deliveryId, supplierId: f.supplierId });
    expect([...d!.itemIds].sort()).toEqual([f.porkId, f.sidesId].sort());
    const g = await world('rtright', ALL.filter((c) => c !== 'record_supplier_return'));
    expect((await view(g)).out.return).toBe(false);
    expect((await view(g)).deliveries).toEqual([]);
    expect(await message(phone(g, back(g, { lines: pork(g, '11') })))).toContain("can't");
    expect(await count(g, 'supplier_returns')).toBe(0);
  });

  it('refuses more than the room holds, and no reason', async () => {
    const f = await world('rtmuch');
    expect(await message(phone(f, back(f, { lines: pork(f, '11') })))).toBe(`Only 10 kg of ${f.porkName} is in Kitchen.`);
    expect(await message(phone(f, back(f, { why: '  ' })))).toBe('A return needs a reason.');
    expect(await count(f, 'supplier_returns')).toBe(0);
  });

  it('a retry records one return', async () => {
    const f = await world('rtretry');
    const ask = back(f, { requestId: crypto.randomUUID() });
    expect(await message(phone(f, ask))).toBe('Done');
    expect(await message(phone(f, ask))).toBe('Done');
    expect(await count(f, 'supplier_returns')).toBe(1);
  });

  it('refuses a delivery or a room of another store', async () => {
    const [f, other] = [await world('rtstore'), await world('rtother')];
    expect(await message(phone(f, back(f, { deliveryId: other.deliveryId })))).toBe('Pick the supplier and the delivery.');
    expect(await message(phone(f, back(f, { roomId: other.kitchenId })))).toBe('Pick a room to take them from.');
    expect(await count(f, 'supplier_returns')).toBe(0);
  });
});

describe('Move', () => {
  it('writes what the Transfers page writes', async () => {
    const [a, b] = [await world('mvbig'), await world('mvphone')];
    const big = await written(a, () => bigScreen(a, createTransferAction, { storeId: a.storeId, fromLocationId: a.kitchenId, toLocationId: a.dryId, itemId: a.porkId, quantity: '3', mode: 'immediate', note: '' }));
    const mine = await written(b, async () => expect(await message(phone(b, { reason: 'move', toRoomId: b.dryId }))).toBe('Done'));
    expect(big.stock_transfers).toHaveLength(1);
    expect(mine).toEqual(big);
  });

  it('is shown and allowed only with Move stock between rooms', async () => {
    const f = await world('mvright', ['put_away_stock']);
    expect((await view(f)).out.move).toBe(false);
    expect(await message(phone(f, { reason: 'move', toRoomId: f.dryId, lines: pork(f, '11') }))).toContain("can't move stock");
    expect(await count(f, 'stock_transfers')).toBe(2); // the count into the kitchen made two
  });

  it('refuses more than the room holds, naming the amount', async () => {
    const f = await world('mvmuch');
    expect(await message(phone(f, { reason: 'move', toRoomId: f.dryId, lines: pork(f, '10.5') }))).toBe(`Only 10 kg of ${f.porkName} is in Kitchen.`);
    expect(await count(f, 'stock_transfers')).toBe(2);
  });

  it('a retry after a lost reply moves once; the same id with other figures is refused', async () => {
    const f = await world('mvretry');
    const ask = { reason: 'move', toRoomId: f.dryId, requestId: crypto.randomUUID(), lines: pork(f, '8') } as const;
    expect(await message(phone(f, ask))).toBe('Done');
    expect(await message(phone(f, ask))).toBe('Done');
    expect(await message(phone(f, { ...ask, lines: pork(f, '1') }))).toBe('This was already sent with different figures. Reload and try again.');
    expect(await count(f, 'stock_transfers')).toBe(3);
  });

  it('refuses a room of another store, and Receiving', async () => {
    const [f, other] = [await world('mvstore'), await world('mvother')];
    expect(await message(phone(f, { reason: 'move', toRoomId: other.kitchenId }))).toBe('Pick a room to move them to.');
    expect(await message(phone(f, { reason: 'move', roomId: other.kitchenId, toRoomId: f.dryId }))).toBe('Pick a room to take them from.');
    expect(await message(phone(f, { reason: 'move', roomId: f.receivingId, toRoomId: f.dryId }))).toBe('Pick a room to take them from.');
    expect(await message(phone(f, { reason: 'move', toRoomId: f.receivingId }))).toBe('Pick a room to move them to.');
    expect(await count(f, 'stock_transfers')).toBe(2);
  });
});

/** A second delivery of the same supplier, counted into the kitchen unless `count` is false. */
async function deliver(f: World, referenceNo: string | null, count = true) {
  const made = await asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo, deliveredOn: TODAY, proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: '5', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
    }),
  );
  if (count) await asOrg(f.orgId, (tx) => putAway(tx, f.counter, { requestId: crypto.randomUUID(), storeId: f.storeId, roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '5' }] }));
  return (made as { deliveryId: string }).deliveryId;
}

describe('the deliveries offered for a return', () => {
  it('two of one supplier on one day are told apart by the reference, else the time recorded, newest first', async () => {
    const f = await world('lbl');
    const second = await deliver(f, '1234');
    await sql`update deliveries set created_at = ${`${TODAY}T01:30:00+08:00`} where id = ${f.deliveryId}`;
    await sql`update deliveries set created_at = ${`${TODAY}T14:00:00+08:00`} where id = ${second}`;
    const labels = (await view(f)).deliveries.map((d) => d.label);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toBe(`${formatBusinessDayLong(TODAY)}, ref 1234`);
    expect(labels[1]!.startsWith(`${formatBusinessDayLong(TODAY)}, `)).toBe(true);
    expect(labels[1]).toMatch(/, 1:30\sAM$/i);
  });

  it('offers at most the newest 20 of each supplier', async () => {
    const f = await world('cap');
    const other = await f.supplier();
    const copy = async (supplierId: string, from: number, to: number) => {
      const made = await sql<{ id: string }[]>`
        insert into deliveries (org_id, store_id, kind, supplier_id, delivered_on, proof_file_id, status, created_by, received_at, received_by)
        select org_id, store_id, kind, ${supplierId}, delivered_on - n::int, proof_file_id, status, created_by, received_at, received_by
        from deliveries cross join generate_series(${from}::int, ${to}::int) n where id = ${f.deliveryId}
        returning id`;
      for (const d of made) {
        await sql`
          insert into delivery_lines (delivery_id, line_no, item_id, ordered_quantity, received_quantity, purchase_unit, conversion_factor, unit_cost)
          select ${d.id}, '1', ${f.porkId}, 1, 1, 'kg', 1, 100`;
      }
      return made.map((d) => d.id);
    };
    const older = await copy(f.supplierId, 1, 20);
    const theirs = await copy(other, 30, 30);
    const offered = (await view(f)).deliveries;
    const ours = offered.filter((d) => d.supplierId === f.supplierId).map((d) => d.deliveryId);
    const oldest = (await sql<{ id: string }[]>`select id from deliveries where id = any(${older}) order by delivered_on limit 1`)[0]!.id;
    expect(ours).toHaveLength(20);
    expect(ours).not.toContain(oldest);
    expect(offered.map((d) => d.deliveryId)).toContain(theirs[0]);
  });

  it('a delivery still waiting for its count names no figure to someone who did not record it', async () => {
    const f = await world('hid');
    const waiting = await deliver(f, null, false);
    expect(await message(phone(f, back(f, { deliveryId: waiting, lines: pork(f, '6') })))).toBe('These goods are still in Receiving. Put them in a room first.');
  });
});

describe('Return of an item on two delivery lines', () => {
  it('takes one line at a time, and says the most before anything is written', async () => {
    const f = await world('two');
    const line = await porkLine(f);
    await sql`update delivery_lines set ordered_quantity = 6, received_quantity = 6 where id = ${line.id}`;
    const [copy] = await sql<{ id: string }[]>`
      insert into delivery_lines (delivery_id, line_no, item_id, ordered_quantity, received_quantity, purchase_unit, conversion_factor, unit_cost, location_id)
      select delivery_id, '3', item_id, 6, 6, purchase_unit, conversion_factor, unit_cost, location_id from delivery_lines where id = ${line.id}
      returning id`;
    expect(await message(phone(f, back(f, { lines: pork(f, '10') })))).toBe(`Only 6 kg of ${f.porkName} can go back in one return from this delivery. Return the rest after it.`);
    expect(await count(f, 'supplier_returns')).toBe(0);
    expect(await message(phone(f, back(f, { lines: pork(f, '6') })))).toBe('Done');
    expect(await message(phone(f, back(f, { lines: pork(f, '4') })))).toBe('Done');
    const used = await sql<{ id: string; q: string }[]>`
      select l.delivery_line_id as id, l.quantity::float8::text as q from supplier_return_lines l join supplier_returns r on r.id = l.return_id where r.org_id = ${f.orgId}`;
    expect(Object.fromEntries(used.map((u) => [u.id, u.q]))).toEqual({ [line.id]: '6', [copy!.id]: '4' });
  });

  it('with one line of the item left, says the plain total', async () => {
    const f = await world('one');
    await sql`update delivery_lines set ordered_quantity = 2, received_quantity = 2 where id = ${(await porkLine(f)).id}`;
    expect(await message(phone(f, back(f, { lines: pork(f, '3') })))).toBe(`Only 2 kg of ${f.porkName} can still go back from this delivery.`);
    expect(await count(f, 'supplier_returns')).toBe(0);
  });
});

/** A store B of the SAME organisation with its own stocked kitchen; the phone's person may act in both. */
async function withStoreB(f: World) {
  await sql`update stores set stock_model = 'multi_room' where id = ${f.store2Id}`;
  await sql`insert into person_store_scope (person_id, store_id) values (${f.staff.personId}, ${f.store2Id}), (${f.counter.personId}, ${f.store2Id}), (${f.adminId}, ${f.store2Id}) on conflict do nothing`;
  await f.room(f.store2Id, 'Receiving B', 'receiving', 'storage', false);
  const kitchenB = await f.room(f.store2Id, 'Kitchen B', 'normal', 'operating', true);
  const proofFileId = await f.file(f.store2Id);
  await asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.store2Id, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY, proofFileId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
    }),
  );
  await asOrg(f.orgId, (tx) => putAway(tx, f.counter, { requestId: crypto.randomUUID(), storeId: f.store2Id, roomId: kitchenB, lines: [{ itemId: f.porkId, quantity: '10' }] }));
  return kitchenB;
}

describe('a second store of the same organisation', () => {
  it('neither gives goods to the phone nor takes them from it', async () => {
    const f = await world('same');
    const kitchenB = await withStoreB(f);
    const FROM = 'Pick a room to take them from.';
    const rows = async () => [await count(f, 'stock_movements'), await count(f, 'stock_usage_records'), await count(f, 'supplier_returns')];
    const before = await rows();
    expect(await message(phone(f, { reason: 'move', roomId: kitchenB, toRoomId: f.dryId }))).toBe(FROM);
    expect(await message(phone(f, { reason: 'used', roomId: kitchenB }))).toBe(FROM);
    expect(await message(phone(f, { reason: 'waste', wastageReason: 'spoilage', roomId: kitchenB }))).toBe(FROM);
    expect(await message(phone(f, back(f, { roomId: kitchenB })))).toBe(FROM);
    expect(await message(phone(f, { reason: 'move', toRoomId: kitchenB }))).toBe('Pick a room to move them to.');
    expect(await rows()).toEqual(before);
  });
});

describe('two sends of one request at the same moment', () => {
  it('records once', async () => {
    const f = await world('race');
    const ask = { reason: 'move', toRoomId: f.dryId, requestId: crypto.randomUUID() } as const;
    let both!: Promise<string[]>;
    // The stock rows are held here, so both sends are inside at once before either can finish.
    await sql.begin(async (hold) => {
      await hold`select 1 from stock_movements where item_id = ${f.porkId} and location_id = ${f.kitchenId} for update`;
      both = Promise.all([message(phone(f, ask)), message(phone(f, ask))]);
      await new Promise((r) => setTimeout(r, 1500));
    });
    expect(await both).toEqual(['Done', 'Done']);
    expect(await count(f, 'stock_transfers')).toBe(3);
  });
});
