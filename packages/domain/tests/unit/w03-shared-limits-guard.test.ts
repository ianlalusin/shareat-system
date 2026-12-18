import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * W-03 / W-10 / W-15 (wiring audit 2026-12-14) - one source per hard-coded limit. A static scan: the literals below were
 * moved into `lobby-limits.ts` and `core/pin-rules.ts`; if one reappears in the file that used to hold it, that file has
 * grown a second copy again. Narrow on purpose: only these files and these literals.
 */
const root = resolve(__dirname, '..', '..', '..', '..');
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8');

const GUARDS: { file: string; why: string; banned: RegExp[] }[] = [
  { file: 'packages/domain/src/lobby/checkin.ts', why: 'lobby limits live in lobby-limits.ts', banned: [/LOBBY_[A-Z_]+\s*=\s*\d/, /MAX_LINES\s*=\s*\d/] },
  { file: 'packages/domain/src/lobby/refusal.ts', why: 'name / note / party limits live in lobby-limits.ts', banned: [/LOBBY_(NAME|NOTE|PARTY)_[A-Z]+\s*=\s*\d/] },
  { file: 'apps/customer/src/app/lobby/lobby-view.ts', why: 'form limits come from @shareat/core/lobby-limits', banned: [/LOBBY_[A-Z_]+\s*=\s*\d/] },
  { file: 'apps/customer/src/server/lobby/cookie.ts', why: 'cookie life is the store setting entry_ttl_hours (T-741 S2)', banned: [/3\s*\*\s*60\s*\*\s*60/] },
  { file: 'apps/customer/src/server/lobby/rate-limit.ts', why: 'read limit is in lobby-limits.ts', banned: [/LOBBY_READ_[A-Z_]+\s*=\s*\d/] },
  { file: 'apps/erp/src/app/pos/_shell/SwitchCashierDialog.tsx', why: 'ID and PIN lengths are in core/pin-rules.ts', banned: [/(ID|PIN)_DIGITS\s*=\s*\d/] },
  { file: 'apps/erp/src/app/pos/_shell/constants.ts', why: 'PIN lockout is in core/pin-rules.ts', banned: [/POS_PIN_MISS_LIMIT\s*=\s*\d/, /POS_PIN_PAUSE_MS\s*=\s*5\s*\*/] },
  { file: 'packages/db/src/repo/pin-attempts.ts', why: 'staff-code lockout is in core/pin-rules.ts', banned: [/STAFF_CODE_[A-Z_]+\s*=\s*\d/] },
  { file: 'apps/erp/src/app/pos/_printer/PrinterScreen.tsx', why: 'use BUSINESS_TIMEZONE from @shareat/core/datetime', banned: [/Asia\/Manila/] },
];

describe('W-03/W-10/W-15 shared limits: no second copy', () => {
  for (const g of GUARDS) {
    it(`${g.file} - ${g.why}`, () => {
      const src = read(g.file);
      for (const re of g.banned) expect(src, String(re)).not.toMatch(re);
    });
  }

  it('the values themselves are unchanged', async () => {
    const lim = await import('../../../core/src/lobby-limits');
    expect([lim.LOBBY_POS_STALE_MINUTES, lim.LOBBY_CODE_ATTEMPTS, lim.LOBBY_READ_LIMIT, lim.LOBBY_READ_WINDOW_MS]).toEqual([5, 5, 60, 60_000]);
    // T-741 S2: the per-network limit, the wait limit and the largest party are per-store settings now; only the database ceiling stays here.
    expect(lim.LOBBY_PARTY_CEILING).toBe(30);
    const pin = await import('../../../core/src/pin-rules');
    expect([pin.PIN_DIGITS, pin.TABLET_EMPLOYEE_ID_MAX_DIGITS, pin.STAFF_CODE_MISS_THRESHOLD, pin.STAFF_CODE_MISS_WINDOW_SECONDS, pin.STAFF_CODE_LOCK_COOLDOWN_SECONDS]).toEqual([6, 3, 5, 300, 300]);
  });
});
