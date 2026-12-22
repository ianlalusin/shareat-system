import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COUNT_DURATION_MINUTES,
  MAX_COUNT_DURATION_MINUTES,
  formatCountTimeLeft,
  isCountExpired,
  isFrozenBySessions,
  resolveCountExpiry,
} from '../../packages/domain/src/stock/count-workflow';

const root = path.resolve(__dirname, '..', '..');

describe('physical count freeze timer (24h default, auto-cancel & unfreeze)', () => {
  const start = new Date('2026-12-22T08:00:00Z');

  it('defaults to 24 hours and enforces 1 min .. 48h bounds', () => {
    expect(DEFAULT_COUNT_DURATION_MINUTES).toBe(24 * 60);
    expect(MAX_COUNT_DURATION_MINUTES).toBe(48 * 60);

    const def = resolveCountExpiry(start);
    expect(def.ok).toBe(true);
    if (def.ok) expect(def.expiresAt.toISOString()).toBe('2026-12-23T08:00:00.000Z');

    const custom = resolveCountExpiry(start, 90);
    expect(custom.ok).toBe(true);
    if (custom.ok) expect(custom.expiresAt.toISOString()).toBe('2026-12-22T09:30:00.000Z');

    expect(resolveCountExpiry(start, 0).ok).toBe(false);
    expect(resolveCountExpiry(start, -15).ok).toBe(false);
    expect(resolveCountExpiry(start, 48 * 60 + 1).ok).toBe(false);
    expect(resolveCountExpiry(start, Number.NaN).ok).toBe(false);
  });

  it('treats expired freezing sessions as unfrozen and formats remaining time clearly', () => {
    const expires = new Date('2026-12-22T10:30:00Z');
    const before = new Date('2026-12-22T08:45:00Z');
    const after = new Date('2026-12-22T10:30:00Z');

    expect(isCountExpired({ status: 'open', expiresAt: expires }, before)).toBe(false);
    expect(isCountExpired({ status: 'open', expiresAt: expires }, after)).toBe(true);
    expect(isCountExpired({ status: 'closed', expiresAt: expires }, after)).toBe(false);
    expect(isCountExpired({ status: 'open', expiresAt: null }, after)).toBe(false);

    expect(isFrozenBySessions([{ status: 'counting', expiresAt: expires, locationIds: ['room-1'] }], 'room-1', before)).toBe(true);
    expect(isFrozenBySessions([{ status: 'counting', expiresAt: expires, locationIds: ['room-1'] }], 'room-1', after)).toBe(false);

    expect(formatCountTimeLeft(expires, before)).toBe('1h 45m left');
    expect(formatCountTimeLeft(expires, new Date('2026-12-22T10:18:00Z'))).toBe('12m left');
    expect(formatCountTimeLeft(expires, after)).toBe('Expired — room unfrozen');
    expect(formatCountTimeLeft(null, before)).toBeNull();
  });

  it('updates both freeze triggers in migration 0357 while preserving DEF-142 own-count exemption', () => {
    const journal = JSON.parse(readFileSync(path.join(root, 'packages/db/migrations/meta/_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries.some((e) => e.idx === 357 && e.tag === '0357_count_session_timer')).toBe(true);

    const sql = readFileSync(path.join(root, 'packages/db/migrations/0357_count_session_timer.sql'), 'utf8');
    expect(sql).toContain('ADD COLUMN "expires_at" timestamp with time zone');
    expect(sql).toContain('count_session_locations_one_active');
    expect(sql).toContain('stock_movements_check_not_frozen');
    expect(sql).toContain('DEF-142');
    expect((sql.match(/s\."expires_at" IS NULL OR s\."expires_at" > now\(\)/g) ?? []).length).toBe(3);
  });

  it('renders EmptyState illustrations uniformly at md (120x90) regardless of size prop', () => {
    const src = readFileSync(path.join(root, 'apps/erp/src/components/ui/EmptyState.tsx'), 'utf8');
    expect(src).toContain('className="h-[90px] w-[120px] text-ink"');
    expect(src).not.toContain('h-[45px] w-[60px]');
  });
});
