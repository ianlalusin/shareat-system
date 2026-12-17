import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { checkMigrationWhen } from '../../scripts/check-migration-when.mjs';

/** A new migration whose `when` is not above the base's newest is silently skipped by drizzle in production. */
const base = [
  { tag: '0001_a', when: 1000 },
  { tag: '0002_b', when: 2000 },
];

describe('checkMigrationWhen', () => {
  it('new entry after the base max is ok', () => {
    const r = checkMigrationWhen({ head: [...base, { tag: '0003_c', when: 2001 }], base });
    expect(r.ok).toBe(true);
  });
  it('new entry below the base max fails and names the tag and the base newest', () => {
    const r = checkMigrationWhen({ head: [...base, { tag: '0003_c', when: 1500 }], base });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual([{ tag: '0003_c', when: 1500 }]);
    expect(r.baseMax).toBe(2000);
    expect(r.baseNewestTag).toBe('0002_b');
  });
  it('equal to the base max also fails (drizzle needs strictly greater)', () => {
    expect(checkMigrationWhen({ head: [...base, { tag: '0003_c', when: 2000 }], base }).ok).toBe(false);
  });
  it('no new entries is ok', () => {
    expect(checkMigrationWhen({ head: base, base }).ok).toBe(true);
  });
  it('an entry whose when changed but tag is the same is not new', () => {
    expect(checkMigrationWhen({ head: [{ tag: '0001_a', when: 5 }, base[1]], base }).ok).toBe(true);
  });
  it('a stale merge base does not hide the tip: max comes from the newer of both', () => {
    const r = checkMigrationWhen({ head: [...base, { tag: '0003_c', when: 1500 }], base, mergeBase: [base[0]] });
    expect(r.ok).toBe(false);
  });
});
