import { describe, expect, it, vi } from 'vitest';
import type { DrainReport } from '@/lib/pos-device';
import { makePosSend } from './drain-send';
import { isStuck, settleDrain, storageFaultText, stuckBannerText, stuckFromReport } from './send-stuck';
import { statusPillLabel, statusPillShort } from './status-pill';
import { showUnsentWarning } from './unsent-total';

const report = (r: Partial<DrainReport> & Pick<DrainReport, 'stopped'>): DrainReport => ({ sent: 0, removed: 0, conflicts: [], stateVersion: null, heldOrigins: [], ...r });
const pillOf = (r: DrainReport, pending = 3, online = true) =>
  statusPillLabel({ online, sending: false, pending, offlineForMs: 0, stuck: isStuck(pending, stuckFromReport(r)) });

describe('DEF-985: a send that stopped for good reason does not read "Online"', () => {
  it.each([
    ['400', 400], ['403', 403], ['409', 409], ['413', 413], ['500', 500], ['503', 503],
  ])('http %s leaves the warning pill', (_n, status) => {
    expect(pillOf(report({ stopped: 'http', status }))).toBe('Not sending · 3 waiting');
  });
  it('a retry answer leaves the warning pill', () => {
    expect(pillOf(report({ stopped: 'retry' }))).toBe('Not sending · 3 waiting');
  });
  it('empty stays Online; nothing waiting stays Online', () => {
    expect(pillOf(report({ stopped: 'empty' }))).toBe('Online');
    expect(pillOf(report({ stopped: 'http', status: 400 }), 0)).toBe('Online');
  });
  it('a network stop never reads as stuck; offline keeps its own offline wording', () => {
    expect(stuckFromReport(report({ stopped: 'network' }))).toBeNull();
    expect(pillOf(report({ stopped: 'network' }), 2, false)).toBe('Offline 0m · 2 waiting to send');
  });
  it('401 keeps its own un-paired handling', () => {
    expect(stuckFromReport(report({ stopped: 'http', status: 401 }))).toBeNull();
  });
  it('the short pill says so too', () => {
    expect(statusPillShort({ online: true, sending: true, pending: 2, offlineForMs: 0, stuck: true })).toBe('Not sending');
  });
});

describe('DEF-985: the banner', () => {
  it('names the count and the server sentence, without a doubled full stop', () => {
    const s = stuckFromReport(report({ stopped: 'http', status: 409, message: 'POS is not switched on for this store.' }))!;
    expect(stuckBannerText(3, s)).toBe('3 sales not sent: POS is not switched on for this store. Tell a manager.');
    expect(stuckBannerText(1, s)).toMatch(/^1 sale not sent:/);
  });
  it('without a server sentence it gives the code, and never blames the internet', () => {
    const s = stuckFromReport(report({ stopped: 'http', status: 502 }))!;
    expect(stuckBannerText(2, s)).toBe('2 sales not sent: the server refused them (code 502). Tell a manager.');
    for (const r of [report({ stopped: 'http', status: 500 }), report({ stopped: 'retry', message: 'Try later' }), report({ stopped: 'retry' })]) {
      expect(stuckBannerText(2, stuckFromReport(r)!).toLowerCase()).not.toContain('internet');
    }
  });
  it('a retry carries its own sentence', () => {
    expect(stuckBannerText(2, stuckFromReport(report({ stopped: 'retry', message: 'Busy.' }))!)).toBe('2 sales not sent: Busy. Tell a manager.');
  });
});

describe('DEF-985: the unsent-total warning online', () => {
  const base = { unsentCentavos: 500_000n, warnCentavos: 100_000 };
  it('shows online only when stuck', () => {
    expect(showUnsentWarning({ ...base, online: true })).toBe(false);
    expect(showUnsentWarning({ ...base, online: true, stuck: true })).toBe(true);
    expect(showUnsentWarning({ ...base, online: false })).toBe(true);
  });
});

describe('DEF-985: a drain that throws is caught', () => {
  it('returns the screen sentence and the error, never rejects', async () => {
    const out = await settleDrain(() => Promise.reject(new Error('QuotaExceededError')));
    expect(out).toMatchObject({ fault: "Sales can't be saved on this tablet: QuotaExceededError. Tell a manager." });
    expect(storageFaultText('odd')).toBe("Sales can't be saved on this tablet: odd. Tell a manager.");
  });
  it('passes a normal report through', async () => {
    const r = report({ stopped: 'empty' });
    expect(await settleDrain(() => Promise.resolve(r))).toEqual({ report: r });
  });
});

describe('DEF-985: the send keeps the server sentence', () => {
  const ev = [{ seq: 1, pairingId: 'p1' }] as never;
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('reads `error` and `code`', async () => {
    expect(await makePosSend(answer(409, { ok: false, error: 'POS is not switched on for this store.' }))(ev)).toEqual({ kind: 'http', status: 409, message: 'POS is not switched on for this store.' });
    expect(await makePosSend(answer(409, { error: 'X', code: 'POS_PAIRING_MISMATCH' }))(ev)).toEqual({ kind: 'http', status: 409, code: 'POS_PAIRING_MISMATCH', message: 'X' });
  });
  it('a body that is not JSON gives status only', async () => {
    expect(await makePosSend(answer(502, '<html>bad gateway</html>'))(ev)).toEqual({ kind: 'http', status: 502 });
  });
});
