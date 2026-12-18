/**
 * POS wiring sweep (17 Dec 2026, AUDIT W-04 / W-09 / W-11 / W-12 / W-13): each rule has ONE source, and a screen no longer keeps its own copy.
 * Each case fails if the copy comes back (a source scan) or if the single source stops doing its job (a real call).
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHANGE_REASON_LABELS, CLOSE_TOO_MANY_DAYS_CODE } from '@shareat/domain/pos/rules-leaf';
import { CHANGE_REASONS } from '@/app/pos/_refills/ChangeSheet';
import { guarded } from '@/lib/pos-api';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

describe('W-04 one list of change-request reasons', () => {
  it('the sheet lists exactly the domain reasons, in the domain order, and keeps no copy of the wording [kills: a second literal list]', () => {
    expect(CHANGE_REASONS).toEqual(Object.entries(CHANGE_REASON_LABELS).map(([key, label]) => ({ key, label })));
    expect(read('apps/erp/src/app/pos/_refills/ChangeSheet.tsx')).not.toMatch(/Guest Request|Additional Guest Arrived|Item Unavailable/);
    expect(read('packages/domain/src/pos/change-requests.ts')).not.toMatch(/guest_request:/);
  });
});

describe('W-09 the 2-day Z limit is keyed on the refusal code', () => {
  it('the domain refusal travels as a 409 with its code, the sentence untouched; a refusal with no code carries none [kills: matching on the wording]', async () => {
    const { CloseTooManyDaysRefusal, MORE_THAN_TWO_DAYS } = await import('@shareat/domain');
    const res = await guarded('t', async () => {
      throw new CloseTooManyDaysRefusal();
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: MORE_THAN_TWO_DAYS, code: CLOSE_TOO_MANY_DAYS_CODE });
    const { refuse } = await import('@shareat/db');
    const plain = await guarded('t', async () => {
      throw refuse('raw', 'Something plain.');
    });
    expect(await plain.json()).toEqual({ ok: false, error: 'Something plain.' });
  });

  it('the Till panel holds no copy of the sentence and reads the code', () => {
    const panel = read('apps/erp/src/app/pos/_till/TillPanel.tsx');
    expect(panel).not.toMatch(/more than 2 days/);
    expect(panel).toContain('answer.code === CLOSE_TOO_MANY_DAYS_CODE');
  });
});

describe('W-11 each Till door follows its own server gate', () => {
  it('Resend asks the capability (as resendV1Bridge does); Close day by day asks the role through the SAME function closeBacklog uses; no copy of the role test [kills: one flag for both doors]', () => {
    const page = read('apps/erp/src/app/pos/till/page.tsx');
    expect(page).not.toContain('isStoreManagerOrAbove');
    expect(page).toContain("const canResend = await can(tx, actor, 'approve_pos_correction', at)");
    expect(page).toContain('const canCloseBacklog = await mayCloseBacklog(tx, actor)');
    const dc = read('packages/domain/src/pos/day-close.ts');
    expect(dc).toContain('if (!(await mayCloseBacklog(tx, actor))) throw refuse(');
    expect(dc.match(/isStoreManagerOrAbove\(/g)).toHaveLength(1);
    expect(dc).toMatch(/resendV1Bridge[\s\S]{0,400}authorize\(tx, actor, 'approve_pos_correction'/);
  });
});

describe('one copy of 200 guests', () => {
  it('the order cap and the seat dialog cap ceiling is PARTY_SIZE_CEILING, the limit is the rule pos.party_size_max [kills: a second literal 200]', () => {
    expect(read('packages/domain/src/pos/order.ts')).toContain('readPartySizeMax(tx, orgId, toBusinessDate(new Date()))');
    expect(read('apps/erp/src/app/pos/_orders/payloads.ts')).toContain('export const HEADS_MAX = PARTY_SIZE_CEILING');
  });
});

describe('W-12 one "the lobby is open" rule', () => {
  it('the customer store screen asks the domain helper and keeps no flag test of its own [kills: sw.paused copy]', () => {
    const handlers = read('apps/customer/src/server/lobby/handlers.ts');
    expect(handlers).toContain('lobbyClosedCode(sw) !== null');
    expect(handlers).not.toMatch(/sw\.(enabled|paused|posFresh)/);
    expect(read('packages/domain/src/lobby/checkin.ts')).toContain('lobbyClosedCode(store)');
  });

  it('the helper: open only when switched on, not paused and the POS was seen lately; otherwise the same reason the check-in refuses with', async () => {
    const { lobbyClosedCode } = await import('@shareat/domain');
    const on = { enabled: true, paused: false, posFresh: true };
    expect(lobbyClosedCode(on)).toBeNull();
    expect(lobbyClosedCode(undefined)).toBe('LOBBY_DISABLED');
    expect(lobbyClosedCode({ ...on, enabled: false })).toBe('LOBBY_DISABLED');
    expect(lobbyClosedCode({ ...on, paused: true })).toBe('LOBBY_PAUSED');
    expect(lobbyClosedCode({ ...on, posFresh: false })).toBe('LOBBY_POS_STALE');
  });
});

describe('W-13 the unused X-reading door is gone', () => {
  it('the route file is deleted and nothing in the apps or packages calls /api/pos/x-reading', () => {
    expect(existsSync(join(ROOT, 'apps/erp/src/app/api/pos/x-reading/route.ts'))).toBe(false);
    const files = ['apps/erp/src/app/pos/_till/TillView.tsx', 'apps/erp/src/app/pos/till/page.tsx', 'apps/erp/src/lib/pos-api.ts', 'apps/erp/src/proxy.ts'];
    for (const f of files) expect(read(f), f).not.toContain('api/pos/x-reading');
  });
});
