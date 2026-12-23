import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COUNT_EXPIRED_REASON } from '../../packages/domain/src/stock/count-expiry';
import { COUNT_TIME_WARNING_MS, formatCountTimeLeft, isFrozenBySessions, wasCancelledByTimeLimit } from '../../packages/domain/src/stock/count-workflow';
import { RULE_REGISTRY } from '../../packages/domain/src/business-rules/registry';

const root = path.resolve(__dirname, '..', '..');
const read = (...p: string[]) => readFileSync(path.join(root, ...p), 'utf8');

describe('physical count time limit - what the screen shows (every decision is made in SQL, see the integration test)', () => {
  const expires = new Date('2026-12-22T10:30:00Z');

  it('formats the time left', () => {
    expect(formatCountTimeLeft(expires, new Date('2026-12-22T08:45:00Z'))).toBe('1h 45m left');
    expect(formatCountTimeLeft(expires, new Date('2026-12-22T10:18:00Z'))).toBe('12m left');
    expect(formatCountTimeLeft(expires, new Date('2026-12-22T09:30:00Z'))).toBe('1h left');
    expect(formatCountTimeLeft(expires, expires)).toBe('Time limit reached');
    expect(formatCountTimeLeft(null)).toBeNull();
    expect(COUNT_TIME_WARNING_MS).toBe(60 * 60_000);
  });

  it('tells a time-limit cancel from a person cancelling early', () => {
    expect(wasCancelledByTimeLimit({ status: 'cancelled', expiresAt: expires, closedAt: new Date('2026-12-22T10:33:00Z') })).toBe(true);
    expect(wasCancelledByTimeLimit({ status: 'cancelled', expiresAt: expires, closedAt: new Date('2026-12-22T09:00:00Z') })).toBe(false);
    expect(wasCancelledByTimeLimit({ status: 'closed', expiresAt: expires, closedAt: new Date('2026-12-22T11:00:00Z') })).toBe(false);
    expect(wasCancelledByTimeLimit({ status: 'cancelled', expiresAt: null, closedAt: new Date('2026-12-22T11:00:00Z') })).toBe(false);
  });

  it('a room is frozen by an in-progress count unless the DATABASE says it is expired', () => {
    expect(isFrozenBySessions([{ status: 'counting', expired: false, locationIds: ['r1'] }], 'r1')).toBe(true);
    expect(isFrozenBySessions([{ status: 'counting', expired: true, locationIds: ['r1'] }], 'r1')).toBe(false);
    expect(isFrozenBySessions([{ status: 'cancelled', expired: false, locationIds: ['r1'] }], 'r1')).toBe(false);
  });

  it('the refusal sentence is the one Ian asked for', () => {
    expect(COUNT_EXPIRED_REASON).toBe('This count ran past its time limit and was cancelled. Start a new count.');
  });
});

describe('physical count time limit - the limits are business rules, not constants', () => {
  it('both rules are registered in hours with their starting values', () => {
    expect(RULE_REGISTRY['stock.count_time_limit_default_hours']).toMatchObject({ unit: 'hours', default: '24', namespace: 'stock' });
    expect(RULE_REGISTRY['stock.count_time_limit_max_hours']).toMatchObject({ unit: 'hours', default: '48', namespace: 'stock' });
  });

  it('no hard-coded 24 / 48 hours are left in the workflow, the action or the form', () => {
    const files = [
      read('packages/domain/src/stock/count-workflow.ts'),
      read('apps/erp/src/app/inventory/counts/actions.ts'),
      read('apps/erp/src/app/inventory/counts/page.tsx'),
    ].join('\n');
    expect(files).not.toMatch(/max=\{48\}|defaultValue=\{24\}|24 \* 60|48 \* 60|DEFAULT_COUNT_DURATION|MAX_COUNT_DURATION|COUNT_DURATION_PRESET/);
  });

  it('the deadline is computed by the database and "expired" is decided in SQL, never by the app clock', () => {
    const repo = read('packages/db/src/repo/count-sessions.ts');
    expect(repo).toMatch(/now\(\) \+ make_interval\(mins =>/);
    expect(repo).toMatch(/expiresAt\} <= now\(\)/);
    const workflow = read('packages/domain/src/stock/count-workflow.ts');
    expect(workflow).not.toMatch(/isCountExpired/);
    expect(workflow).not.toMatch(/resolveCountExpiry/);
  });
});

describe('migration 0357 (a supplement to the integration test: the SQL really ran there)', () => {
  it('is journalled and both freeze triggers read the expiry', () => {
    const journal = JSON.parse(read('packages/db/migrations/meta/_journal.json')) as { entries: Array<{ idx: number; tag: string }> };
    expect(journal.entries.some((e) => e.idx === 357 && e.tag === '0357_count_session_timer')).toBe(true);
    const sql = read('packages/db/migrations/0357_count_session_timer.sql');
    expect(sql).toContain('ADD COLUMN "expires_at" timestamp with time zone');
    expect(sql).toContain('DEF-142');
    expect(sql).toMatch(/count_session_locations_one_active[\s\S]*expires_at/);
    expect(sql).toMatch(/stock_movements_check_not_frozen[\s\S]*expires_at/);
  });
});
