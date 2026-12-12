import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../src/logger';
import {
  currentProbe, emitSpeed, emitSpeedError, markOutcome, newProbe, noteStatement, noteTransaction,
  routeShape, setSpeedResolver, speedLine, type SpeedProbe,
} from '../src/speed';

/** T-703 R2/R3/R6 - one fixed-shape line per page or action; refusals marked; no payload or name can ride along. */
const FIELDS = ['speed', 'kind', 'name', 'ms', 'store', 'cred', 'outcome', 'stmts', 'dbMs'].sort();

function withProbe(p: SpeedProbe) {
  setSpeedResolver(() => p);
  return p;
}
function spyInfo() {
  return vi.spyOn(logger, 'info').mockImplementation(() => undefined);
}

describe('T-703 speed line', () => {
  afterEach(() => {
    setSpeedResolver(undefined);
    vi.restoreAllMocks();
  });

  it('logs ONE line for a page with kind, name, ms, store, outcome and the query counters', () => {
    const info = spyInfo();
    const p = withProbe(newProbe('page', '/expenses', 'store-1', 'pin'));
    noteStatement(); noteStatement(); noteStatement();
    noteTransaction(12.34);
    emitSpeed(p);
    expect(info).toHaveBeenCalledTimes(1);
    const line = info.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(FIELDS);
    expect(line).toMatchObject({ speed: 1, kind: 'page', name: '/expenses', store: 'store-1', cred: 'pin', outcome: 'ok', stmts: 3, dbMs: 12.3 });
    expect(typeof line.ms).toBe('number');
  });

  it('logs an action the same way, and only once however many times it is asked', () => {
    const info = spyInfo();
    const p = newProbe('action', '/admin/stores#abc123', null, 'firebase');
    emitSpeed(p); emitSpeed(p);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ kind: 'action', name: '/admin/stores#abc123', store: null });
  });

  it('a refused action says refused, and refused is not overwritten by ok, and error is not downgraded', () => {
    const p = withProbe(newProbe('action', '/x', null, null));
    markOutcome('refused');
    markOutcome('ok');
    expect(p.outcome).toBe('refused');
    markOutcome('error');
    markOutcome('refused');
    expect(p.outcome).toBe('error');
  });

  it('cannot carry a name or a payload: extra keys on the probe never reach the line', () => {
    const p = newProbe('action', '/payroll', null, null) as SpeedProbe & Record<string, unknown>;
    p.personName = 'Juan dela Cruz';
    p.payload = { amount: '1234.50', note: 'Maria Santos' };
    p.cookie = 'shareat_session=secret';
    const line = speedLine(p, 5);
    expect(Object.keys(line).sort()).toEqual(FIELDS);
    expect(JSON.stringify(line)).not.toMatch(/Juan|Maria|1234|secret/);
  });

  it('routeShape folds ids and drops the query, so a name in the query string never becomes part of the route', () => {
    expect(routeShape('/expenses/3f2b8c1e-1111-4222-8333-444455556666/edit?who=Juan%20dela%20Cruz')).toBe('/expenses/[id]/edit');
    expect(routeShape('/a/12345/b#frag')).toBe('/a/[id]/b');
    expect(routeShape('/a/3f2b8c1e-1111-4222-8333-444455556666')).toBe('/a/[id]');
    expect(routeShape('/a/ref-3f2b8c1e-1111-4222-8333-444455556666-3f2b8c1e-1111-4222-8333-444455556666')).toBe('/a/ref-[id]-[id]');
    // the same shape twice must fold twice (a stateful /g regex would fail the second call)
    expect(routeShape('/a/3f2b8c1e-1111-4222-8333-444455556666')).toBe('/a/[id]');
  });

  it('routeShape caps a segment at 60 and the whole path at 160', () => {
    expect(routeShape('/' + 'a'.repeat(100))).toBe('/' + 'a'.repeat(60));
    const long = Array.from({ length: 30 }, () => 'b'.repeat(20)).join('/');
    expect(routeShape('/' + long)).toHaveLength(160);
  });

  it('counters are inert with no probe in flight', () => {
    expect(currentProbe()).toBeUndefined();
    expect(() => { noteStatement(); noteTransaction(5); markOutcome('refused'); }).not.toThrow();
  });

  it('an error that threw logs one bare error line with no timing', () => {
    const info = spyInfo();
    emitSpeedError('action', '/admin/stores?x=Juan');
    expect(info).toHaveBeenCalledTimes(1);
    const line = info.mock.calls[0]![0] as Record<string, unknown>;
    expect(line).toMatchObject({ kind: 'action', name: '/admin/stores', outcome: 'error', ms: null });
    expect(Object.keys(line).sort()).toEqual(FIELDS);
  });

  it('a speed-probe error can never escape the counters (a throwing resolver must not kill a query or replace a result)', () => {
    setSpeedResolver(() => { throw new Error('probe broke'); });
    expect(() => noteStatement()).not.toThrow();
    expect(() => noteTransaction(5)).not.toThrow();
  });
});
