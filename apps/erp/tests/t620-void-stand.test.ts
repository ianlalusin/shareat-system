// @vitest-environment happy-dom
/**
 * T-620 - void an unpaid stand from the /pos till (docs/tasks/620-pos-void-unpaid-stand.md). Client side only; the server (`session.voided`) is T-524/T-525.
 *   - the event is the server's spec, field for field;
 *   - a queued void takes the table off the open list at once and frees the stand;
 *   - T-671 S2 (Ian: "Like v1: reason only"): ANY cashier voids a whole table with a reason - no PIN anywhere, the same online or offline; the reason is one of a short list.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VoidStandDialog } from '@/app/pos/_orders/OrderDialogs';
import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { voidSessionEvent } from '@/app/pos/_orders/payloads';
import { projectOrders, seatStandChoices } from '@/app/pos/_orders/project';
import { IDS, SNAPSHOT, id, PERSON } from './helpers/t527-menu';

const NOW = new Date('2026-11-21T09:00:00.000Z');
const S = id(100);
const SERVER = { openStands: [{ sessionId: S, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer: null, openedAtDevice: '2026-11-21T08:00:00.000Z' }], sessions: {} };

describe('T-620 the event', () => {
  it('is the server spec field for field and carries NO approval PIN, online or offline [kills: sending a PIN]', () => {
    expect(voidSessionEvent({ personId: PERSON, sessionId: S, reason: 'Customer left', now: NOW, offline: false })).toStrictEqual({
      kind: 'session.voided',
      personId: PERSON,
      occurredAtDevice: NOW.toISOString(),
      payload: { sessionId: S, reason: 'Customer left', voidedAtDevice: NOW.toISOString(), offline: false },
    });
    expect(voidSessionEvent({ personId: PERSON, sessionId: S, reason: 'Test', now: NOW, offline: true }).payload).toStrictEqual({ sessionId: S, reason: 'Test', voidedAtDevice: NOW.toISOString(), offline: true });
  });
});

describe('T-620 the projection', () => {
  const queued = (kind: string) => [{ seq: 5, kind, personId: PERSON, occurredAtDevice: NOW.toISOString(), payload: { sessionId: S } }] as never;
  it('a queued void takes the table off the open list and frees its stand', () => {
    const before = projectOrders(SERVER as never, [], SNAPSHOT as never);
    expect(before.tiles.map((t) => t.sessionId)).toEqual([S]);
    expect(seatStandChoices(SNAPSHOT.stands, before.tiles).find((c) => c.id === IDS.stand5)?.inUse).toBe(true);
    const after = projectOrders(SERVER as never, queued('session.voided'), SNAPSHOT as never);
    expect(after.tiles).toEqual([]);
    expect(after.sessions[S]).toBeUndefined();
    expect(seatStandChoices(SNAPSHOT.stands, after.tiles).find((c) => c.id === IDS.stand5)?.inUse).toBe(false);
  });
  it('an unrelated queued event leaves the table where it was', () => {
    expect(projectOrders(SERVER as never, queued('heads.set'), SNAPSHOT as never).tiles.map((t) => t.sessionId)).toEqual([S]);
  });
});

/** What `reasonsOf(snapshot, 'table_void')` hands the dialog (T-741 S3): the company's list, then "Other". */
const VOID_REASONS = ['Customer left', 'Wrong table', 'Test', 'Other'];

describe('T-620 / T-671 S2 the void dialog and button', () => {
  const dialog = () => renderToStaticMarkup(createElement(VoidStandDialog, { label: 'Stand 5', reasons: VOID_REASONS, onClose: () => undefined, onConfirm: async () => null }));
  it('names the table, says it cannot be undone, offers the four reasons and has NO PIN box [kills: a PIN field on the void dialog]', () => {
    const html = dialog();
    expect(html).toContain('Void Stand 5?');
    expect(html).toContain('This cannot be undone.');
    for (const r of VOID_REASONS) expect(html).toContain(r);
    expect(html).not.toContain('Manager PIN');
    expect(html).not.toContain('type="password"');
  });

  const view = (o: { voidTable?: { onVoid: () => void; blockedNote: string | null }; paid?: boolean; readOnly?: boolean }) => {
    const p = projectOrders(SERVER as never, o.paid ? ([{ seq: 1, kind: 'sale.completed', personId: PERSON, occurredAtDevice: NOW.toISOString(), payload: { sessionId: S } }] as never) : [], SNAPSHOT as never);
    return renderToStaticMarkup(createElement(OrdersView, { readOnly: o.readOnly ?? false, tiles: p.tiles, sessions: p.sessions, selectedSessionId: S, nowMs: NOW.getTime(), onSeat: () => undefined, onTakeOut: () => undefined, onSelect: () => undefined, onHeads: () => undefined, onAddItems: () => undefined, onCancelLine: () => undefined, ...(o.voidTable ? { voidTable: o.voidTable } : {}) }));
  };
  it('the panel offers Void table on an unpaid table, enabled (a cashier needs no manager)', () => {
    const open = view({ voidTable: { onVoid: () => undefined, blockedNote: null } });
    expect(open).toContain('Void table');
    expect(/<button[^>]*disabled=""[^>]*>[ ]*Void table/.test(open)).toBe(false);
  });
  it('no Void table on a paid table, on a phone (read only), or when the till gives no void', () => {
    expect(view({ voidTable: { onVoid: () => undefined, blockedNote: null }, paid: true })).not.toContain('Void table');
    expect(view({ voidTable: { onVoid: () => undefined, blockedNote: null }, readOnly: true })).not.toContain('Void table');
    expect(view({})).not.toContain('Void table');
  });
});
