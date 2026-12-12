import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitSpeed, newProbe, trackProbe } from '@shareat/core/speed';
import { logger } from '@shareat/core/logger';
import { onRequestError } from '../src/instrumentation';

/** T-703 audit 5/6 - a request that threw is ONE line (outcome error); SPEED_LOG=0 writes no onRequestError line. */
const ctx = { routeType: 'render', routePath: '/expenses/[id]' };
const req = { path: '/expenses/3f2b8c1e-1111-4222-8333-444455556666?who=Juan' };

describe('T-703 onRequestError', () => {
  beforeEach(() => vi.stubEnv('NEXT_RUNTIME', 'nodejs'));
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('a request with a probe: error is marked on it, and the after() line is the only line', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const p = newProbe('page', '/expenses/[id]', 's1', 'pin');
    trackProbe(p);
    await onRequestError(new Error('boom Juan'), req, ctx);
    expect(info).not.toHaveBeenCalled(); // onRequestError wrote nothing itself
    emitSpeed(p); // what after() does
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ kind: 'page', name: '/expenses/[id]', outcome: 'error', store: 's1' });
  });

  it('an action marks its own probe (name carries #actionId)', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const p = newProbe('action', '/payroll#abc123', null, null);
    trackProbe(p);
    await onRequestError(new Error('x'), req, { routeType: 'action', routePath: '/payroll' });
    emitSpeed(p);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ kind: 'action', outcome: 'error' });
  });

  it('a dynamic segment with any name matches the probe (folded to [id]): one line, outcome error, no bare line', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const p = newProbe('page', '/staff/[id]', 's1', 'pin');
    trackProbe(p);
    await onRequestError(new Error('x'), { path: '/staff/3f2b8c1e-1111-4222-8333-444455556666' }, { routeType: 'render', routePath: '/staff/[personId]' });
    expect(info).not.toHaveBeenCalled();
    emitSpeed(p);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ name: '/staff/[id]', outcome: 'error' });
  });

  it('two open probes on one route + two errors mark both (an errored probe is skipped)', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const a = newProbe('page', '/ledger/[id]', null, null);
    const b = newProbe('page', '/ledger/[id]', null, null);
    trackProbe(a);
    trackProbe(b);
    const c = { routeType: 'render', routePath: '/ledger/[entryId]' };
    await onRequestError(new Error('1'), req, c);
    await onRequestError(new Error('2'), req, c);
    expect(info).not.toHaveBeenCalled();
    expect([a.outcome, b.outcome]).toEqual(['error', 'error']);
  });

  it('a request that threw before any probe: one bare error line', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await onRequestError(new Error('x'), req, { routeType: 'render', routePath: '/never-seen' });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ name: '/never-seen', outcome: 'error', ms: null });
  });

  it('SPEED_LOG=0: no line at all', async () => {
    vi.stubEnv('SPEED_LOG', '0');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await onRequestError(new Error('x'), req, { routeType: 'render', routePath: '/never-seen-2' });
    expect(info).not.toHaveBeenCalled();
  });
});
