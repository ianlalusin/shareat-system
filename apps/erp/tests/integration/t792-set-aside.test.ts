/** T-792 S1 - the two /pos-fixes actions on a set-aside event, against real PostgreSQL: a refusal is a result with its plain sentence, and the row stays. */
import { afterAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ actor: { personId: '', orgId: '' } }));
vi.mock('../../src/lib/session', () => ({ requireActor: async () => state.actor }));

import { applyPosEvents, listPosQuarantine } from '../../../../packages/domain/src/pos';
import { asOrg, closeAll, eventsOf, fixture, plainDay, seniorDay, signedIn, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { discardSetAsideFixAction, replaySetAsideFixAction } from '../../src/app/pos-fixes/actions';

afterAll(closeAll);

const NO_PIN = 'That person has not signed in with a PIN on this tablet in the last week.';

const send = (f: Fx, events: ReturnType<typeof plainDay>['events']) => applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events });
const open = (f: Fx) => asOrg(f.orgId, (tx) => listPosQuarantine(tx, f.manager, { storeId: f.storeId }));

describe('T-792 - Try again and Discard', () => {
  it('a refused sale throws in the domain: the manager gets the plain sentence and the row stays; once the cause is gone, the day replays and leaves the list', async () => {
    const f = await fixture();
    state.actor = f.manager;
    expect((await send(f, plainDay(f).events)).results.map((r) => r.status)).toEqual(['quarantined', 'quarantined', 'quarantined']);
    const rows = await open(f);
    const sale = rows.find((r) => r.kind === 'sale.completed')!;

    expect(await replaySetAsideFixAction({ storeId: f.storeId, eventId: sale.id })).toEqual({ ok: false, error: NO_PIN });
    expect(await open(f)).toHaveLength(3);

    await signedIn(f, f.counterId);
    for (const row of rows) expect(await replaySetAsideFixAction({ storeId: f.storeId, eventId: row.id })).toEqual({ ok: true });
    expect(await open(f)).toHaveLength(0);
  });

  it('a senior sale answers with why it cannot be replayed; discard needs a reason and keeps the row', async () => {
    const f = await fixture();
    state.actor = f.manager;
    await send(f, seniorDay(f).events);
    const sale = (await open(f)).find((r) => r.kind === 'sale.completed')!;
    const eventId = sale.id;

    const answer = await replaySetAsideFixAction({ storeId: f.storeId, eventId });
    expect(answer).toMatchObject({ ok: false, error: expect.stringContaining('This sale had a senior or PWD discount.') });
    expect(await discardSetAsideFixAction({ storeId: f.storeId, eventId, reason: '   ' })).toEqual({ ok: false, error: 'Give a reason of 1 to 200 characters.' });
    expect(await open(f)).toHaveLength(4);

    expect(await discardSetAsideFixAction({ storeId: f.storeId, eventId, reason: 'Rung again' })).toEqual({ ok: true });
    expect(await open(f)).toHaveLength(3);
    expect((await eventsOf(f)).find((r) => r.id === eventId)).toMatchObject({ status: 'quarantined', resolution: 'discarded' });
  });

  it("another store's manager is refused by the domain, as a result, and nothing changes", async () => {
    const f = await fixture();
    state.actor = f.managerOther;
    await send(f, plainDay(f).events);
    const eventId = (await open({ ...f }))[0]!.id;
    await signedIn(f, f.counterId); // the event itself would now replay: only the store check refuses it
    for (const out of [await replaySetAsideFixAction({ storeId: f.storeId, eventId }), await discardSetAsideFixAction({ storeId: f.storeId, eventId, reason: 'x' })]) {
      expect(out.ok).toBe(false);
    }
    expect(await open(f)).toHaveLength(3);
  });
});
