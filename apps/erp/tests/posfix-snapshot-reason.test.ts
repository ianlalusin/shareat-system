/**
 * POS-FIX (Ian, 30 Nov 2026, Lipa test tablet): "This tablet needs the internet once to load the menu" sat for 15+ minutes with no way to read why.
 * Items 2-5: the failure explains itself, it retries every 30 s while online, the Till never crashes, the ERP has a way back to the POS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { dev, logged } = vi.hoisted(() => ({
  dev: {
    saveSnapshot: vi.fn(async () => undefined),
    touchSnapshot: vi.fn(async () => undefined),
    readSnapshot: vi.fn(async (): Promise<unknown> => null),
    resumeAbove: vi.fn(async () => undefined),
    bindPairing: vi.fn(async (_id: string) => undefined),
    listVerifiers: vi.fn(async (): Promise<unknown[]> => []),
    deleteVerifier: vi.fn(async (_p: string): Promise<void> => undefined),
  },
  logged: [] as unknown[][],
}));
vi.mock('@/lib/pos-device', () => dev);
vi.mock('@shareat/core/logger', () => ({ logger: { error: (...a: unknown[]) => logged.push(a), warn: () => undefined, info: () => undefined } }));

import { refreshSnapshot, snapshotRefusal } from '@/app/pos/_shell/snapshot-sync';
import { SnapshotBanner } from '@/app/pos/_shell/SnapshotBanner';
import { armSnapshotRetry, POS_SNAPSHOT_RETRY_MS, shouldRetrySnapshot } from '@/app/pos/_shell/snapshot-retry';
import { TILL_COULD_NOT_LOAD, TILL_NO_REGISTER, tillSentenceFor } from '@/app/pos/till/refusal';
import { backToPosVisible } from '@/lib/back-to-pos';
import { guarded } from '@/lib/pos-api';
import { RefusalError } from '@shareat/db';

const NOW = 1_800_000_000_000;
const good = { ok: true, staff: [{ personId: 'p', displayName: 'Ana', employeeId: '007', posCapabilities: ['record_sale'] }], device: { pairingId: 'pair-1', lastSeq: 0, lastTerminalSeq: 0 }, rules: null };
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;

beforeEach(() => {
  for (const f of Object.values(dev)) f.mockClear();
  dev.readSnapshot.mockResolvedValue(null);
  dev.listVerifiers.mockResolvedValue([]);
  logged.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('item 2 - the refresh says why it failed', () => {
  it('a 500 names the status and the server sentence', async () => {
    const r = await refreshSnapshot({ fetch: reply(500, { ok: false, error: 'Something went wrong on the server. Try again in a moment.' }), nowMs: NOW });
    expect(r).toEqual({ kind: 'failed', reason: 'the server answered 500 - Something went wrong on the server. Try again in a moment.' });
    expect(console.warn).toHaveBeenCalled();
  });
  it('a 409 names the status and its sentence', async () => {
    const r = await refreshSnapshot({ fetch: reply(409, { ok: false, error: 'POS is not switched on for this store.' }), nowMs: NOW });
    expect(r.kind === 'failed' && r.reason).toContain('answered 409 - POS is not switched on');
  });
  it('a 200 with the wrong shape names the field', async () => {
    const r = await refreshSnapshot({ fetch: reply(200, { ...good, device: { ...good.device, lastSeq: 'x' } }), nowMs: NOW });
    expect(r).toEqual({ kind: 'failed', reason: 'the device section has no event counter' });
    expect(snapshotRefusal({ ...good, staff: [good.staff[0], { personId: 1 }] })).toBe('staff member 2 is missing a field');
    expect(snapshotRefusal(good)).toBeNull();
  });
  it('a storage failure names the error, not the body', async () => {
    dev.saveSnapshot.mockRejectedValueOnce(Object.assign(new Error('quota'), { name: 'QuotaExceededError' }));
    const r = await refreshSnapshot({ fetch: reply(200, good), nowMs: NOW });
    expect(r).toEqual({ kind: 'failed', reason: 'this tablet could not save the menu (QuotaExceededError)' });
  });
  it('a storage failure on the first READ is a reason too, not a silent throw', async () => {
    dev.readSnapshot.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'UnknownError' }));
    const r = await refreshSnapshot({ fetch: reply(200, good), nowMs: NOW });
    expect(r).toEqual({ kind: 'failed', reason: 'this tablet could not save the menu (UnknownError)' });
  });
  it('a network error reads as unreachable', async () => {
    const r = await refreshSnapshot({ fetch: (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch, nowMs: NOW });
    expect(r).toEqual({ kind: 'failed', reason: 'the tablet could not reach the server' });
  });
  it('the banner prints the reason in small text, and nothing extra without one', () => {
    const html = renderToStaticMarkup(createElement(SnapshotBanner, { reason: 'the server answered 500' }));
    expect(html).toContain('This tablet needs the internet once to load the menu.');
    expect(html).toContain('Reason: the server answered 500');
    expect(html).toContain('text-xs');
    expect(renderToStaticMarkup(createElement(SnapshotBanner, { reason: null }))).not.toContain('Reason:');
  });
  it('the server route logs the error name and the route on an unexpected failure (and says nothing of it to the tablet)', async () => {
    const res = await guarded('/api/pos/snapshot', async () => { throw new RangeError('boom'); });
    expect(res.status).toBe(500);
    expect(logged[0]![0]).toMatchObject({ route: '/api/pos/snapshot', errorName: 'RangeError' });
    expect(JSON.stringify(await res.json())).not.toContain('boom');
  });
});

describe('item 3 - it retries every 30 s while online and unusable', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('only a paired, online, finished-and-unusable, not-unpaired tablet retries', () => {
    const base = { paired: true, online: true, usable: false, unpaired: false };
    expect(shouldRetrySnapshot(base)).toBe(true);
    expect(shouldRetrySnapshot({ ...base, usable: true })).toBe(false);
    expect(shouldRetrySnapshot({ ...base, usable: null })).toBe(false);
    expect(shouldRetrySnapshot({ ...base, online: false })).toBe(false);
    expect(shouldRetrySnapshot({ ...base, unpaired: true })).toBe(false);
    expect(shouldRetrySnapshot({ ...base, paired: false })).toBe(false);
  });
  it('runs every 30 s, at once when the connection came back, and not after stop', () => {
    const run = vi.fn();
    const stop = armSnapshotRetry(run);
    expect(POS_SNAPSHOT_RETRY_MS).toBe(30_000);
    vi.advanceTimersByTime(29_999);
    expect(run).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(120_000);
    expect(run).toHaveBeenCalledTimes(3);
    const again = vi.fn();
    armSnapshotRetry(again, { immediate: true })();
    expect(again).toHaveBeenCalledTimes(1);
  });
});

describe('item 4 - the Till turns a refusal into one sentence', () => {
  it('"not set up as a till" becomes the register sentence', () => {
    expect(tillSentenceFor(new RefusalError('x', 'This tablet is not set up as a till yet'))).toBe(TILL_NO_REGISTER);
    expect(TILL_NO_REGISTER).toBe('This tablet has no cash register yet. Ask a manager to open Settings ▸ POS tablets.');
  });
  it('another refusal keeps its own sentence; a crash becomes the generic one, never the message', () => {
    expect(tillSentenceFor(new RefusalError('x', 'Only a manager can do that.'))).toBe('Only a manager can do that.');
    expect(tillSentenceFor(new Error('relation "x" does not exist'))).toBe(TILL_COULD_NOT_LOAD);
  });
});

describe('item 5 - Back to POS', () => {
  it('with a live tablet cookie: only a person who holds record_sale / serve_pos_ticket AT the paired store', () => {
    expect(backToPosVisible({ pairedStoreId: 'S1', storesHeld: ['s1'], holdsRecordSale: true })).toBe(true);
    expect(backToPosVisible({ pairedStoreId: 'S1', storesHeld: ['S2'], holdsRecordSale: true })).toBe(false);
    expect(backToPosVisible({ pairedStoreId: 'S1', storesHeld: [], holdsRecordSale: true })).toBe(false);
  });
  it('without a tablet cookie: anyone who holds record_sale', () => {
    expect(backToPosVisible({ pairedStoreId: null, storesHeld: [], holdsRecordSale: true })).toBe(true);
    expect(backToPosVisible({ pairedStoreId: null, storesHeld: ['S1'], holdsRecordSale: false })).toBe(false);
  });
});

describe('item 5 - the way back (now the AppSwitch, Ian 3 Dec 2026)', () => {
  it('the POS segment points at /pos and is at least 44 px tall (min-h-11)', async () => {
    const { AppSwitch } = await import('@/components/shell/AppSwitch');
    const html = renderToStaticMarkup(createElement(AppSwitch, { current: 'erp' }));
    expect(html).toContain('href="/pos"');
    expect(html).toContain('>POS<');
    expect(html).toContain('min-h-11');
  });
});
