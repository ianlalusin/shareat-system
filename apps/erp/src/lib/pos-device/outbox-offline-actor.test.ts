/**
 * T-755 S2 (audit S-04) - an event made under an offline sign-in carries `offlineActor: true`, stored on its outbox row when it is QUEUED (never recomputed at send
 * time); an event made under a normal sign-in carries no field. The server's own refusal sentence for a held pairing reaches the screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeIdb } from '../../../tests/helpers/fake-idb';
import { makePosSend } from '@/app/pos/_shell/drain-send';
import { nextHeldMessage } from '@/app/pos/_shell/held-sales';
import { makeShellEnqueue, queueOf, withOfflineFlag } from '@/app/pos/_shell/offline-flag';
import { posHeldSalesMessage } from '@/app/pos/_shell/messages';
import { openDeviceDb } from './db';
import { bindPairing } from './meta';
import { drain, enqueue, listPending } from './outbox';
import { POS_PAIRING_MISMATCH, type NewPosEvent, type PosEvent, type SendOutcome } from './types';

vi.setConfig({ testTimeout: 60_000 });

const event = (over: Partial<NewPosEvent> = {}): NewPosEvent => ({ kind: 'lines.added', personId: 'person-1', occurredAtDevice: '2026-11-07T10:00:00.000Z', payload: { lineId: 'line-1' }, ...over });

beforeEach(async () => {
  vi.stubGlobal('indexedDB', createFakeIdb({ commitDelayMs: 2 }));
  const db = await openDeviceDb();
  db.close();
  await bindPairing('P1');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('T-755 S2 - the flag on the queued row', () => {
  it('an event queued with offlineActor keeps it on the stored row; one without has no field at all', async () => {
    const a = await enqueue(event({ offlineActor: true }));
    const b = await enqueue(event());
    expect(a.offlineActor).toBe(true);
    expect('offlineActor' in b).toBe(false);
    const rows = await listPending(10);
    expect(rows[0]!.offlineActor).toBe(true);
    expect('offlineActor' in rows[1]!).toBe(false);
  });

  it('withOfflineFlag marks only an offline event and never touches an online one', () => {
    const e = event();
    expect(withOfflineFlag(false, e)).toBe(e);
    expect(withOfflineFlag(true, e)).toEqual({ ...e, offlineActor: true });
  });

  it('an event queued under an offline cashier keeps the flag after an ONLINE sign-in happens before the send; events queued after it have none', async () => {
    let offline = true;
    const queue = makeShellEnqueue(() => offline);
    await queue(event({ payload: { lineId: 'made-offline' } }));
    offline = false; // the manager signs in online; the outbox still holds the first event
    await queue(event({ payload: { lineId: 'made-online' } }));

    const sent: unknown[] = [];
    const doFetch = (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { events: { seq: number }[] };
      sent.push(...body.events);
      return new Response(JSON.stringify({ ok: true, stateVersion: 1, results: body.events.map((e) => ({ seq: e.seq, status: 'applied' })) }), { status: 200 });
    }) as unknown as typeof fetch;
    const report = await drain(makePosSend(doFetch));
    expect(report.removed).toBe(2);
    const wire = sent as (PosEvent & { payload: { lineId: string } })[];
    expect(wire.find((e) => e.payload.lineId === 'made-offline')!.offlineActor).toBe(true);
    expect('offlineActor' in wire.find((e) => e.payload.lineId === 'made-online')!).toBe(false);
  });

  it('a screen queues through the shell\'s function when it has one, else the plain queue', async () => {
    const calls: NewPosEvent[] = [];
    const shell = async (e: NewPosEvent) => {
      calls.push(e);
      return { ...e, seq: 1 } as PosEvent;
    };
    await queueOf({ enqueue: shell })(event());
    expect(calls).toHaveLength(1);
    expect(queueOf({})).toBe(enqueue);
  });
});

describe('T-755 S2 - the held-sales sentence is the server\'s own', () => {
  const live = 'These sales were made on another tablet that is still set up at this store, so this tablet cannot send them. A manager can remove or replace the old tablet in Settings, then they can be sent.';
  const notSuccessor = 'These sales were made on a tablet that was replaced before this one was set up, so this tablet cannot send them. Ask a manager to check the tablets set up at this store.';

  async function drainRefused(message: string | undefined): Promise<ReturnType<typeof drain>> {
    const db = await openDeviceDb();
    db.close();
    await enqueue(event());
    const send = async (): Promise<SendOutcome> => ({ kind: 'http', status: 409, code: POS_PAIRING_MISMATCH, ...(message === undefined ? {} : { message }) });
    return drain(send);
  }

  it.each([[live], [notSuccessor]])('a 409 POS_PAIRING_MISMATCH keeps its sentence on the drain report and the banner shows it', async (sentence) => {
    const report = await drainRefused(sentence);
    expect(report.heldOrigins).toEqual(['P1']);
    expect(report.heldMessage).toBe(sentence);
    const shown = posHeldSalesMessage(1, nextHeldMessage(null, report));
    expect(shown).toContain(sentence);
    expect(shown).not.toContain('Pair it back');
  });

  it('with no server sentence the hard-coded one is the fallback', async () => {
    const report = await drainRefused(undefined);
    expect('heldMessage' in report).toBe(false);
    expect(posHeldSalesMessage(2, nextHeldMessage(null, report))).toBe('2 sales from another store are waiting on this tablet. Pair it back to that store to send them, or ask a manager.');
  });

  it('nextHeldMessage: a drain that reached the end forgets a released refusal; one that stopped early keeps it', () => {
    expect(nextHeldMessage('old', { stopped: 'empty' })).toBeNull();
    expect(nextHeldMessage('old', { stopped: 'network' })).toBe('old');
    expect(nextHeldMessage('old', { stopped: 'network', heldMessage: 'new' })).toBe('new');
  });
});
