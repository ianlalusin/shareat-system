// @vitest-environment happy-dom
/**
 * T-671 S1 - head count like v1 (Ian, 2 Dec 2026: "Yes, exactly like v1"): the bill is locked until a server has counted the heads; a manager may unlock with a reason.
 * Client side: the Pay button is off with the plain sentence, the manager-unlock control shows, and the lock follows the table's own `needsHeads` (the snapshot), so it holds offline too.
 * (The server's refusal and the unlock itself are in packages/domain/tests/integration/t524-pos-domain.test.ts, the T-671 S1 block.)
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UnlockHeadsDialog } from '@/app/pos/_orders/OrderDialogs';
import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { HEADS_LOCK_NOTE, HEADS_UNLOCK_OFFLINE } from '@/app/pos/_orders/payloads';
import { projectOrders } from '@/app/pos/_orders/project';
import { IDS, SNAPSHOT, id } from './helpers/t527-menu';

/** What `reasonsOf(snapshot, 'heads_unlock')` hands the dialog (T-741 S3): the company's list, then "Other". */
const UNLOCK_REASONS = ['Server is busy', 'Server cannot count', 'Count already agreed', 'Other'];
const NOW = new Date('2026-11-21T09:00:00.000Z');
const S = id(100);
const stand = (headsServer: number | null) => ({ openStands: [{ sessionId: S, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer, openedAtDevice: '2026-11-21T08:00:00.000Z' }], sessions: {} });
const body = (headsServer: number | null) => ({ [S]: { session: { id: S, mode: 'dine_in', standId: IDS.stand5, status: 'open', headsCashier: 2, headsServer }, lines: [{ id: id(200), kind: 'package', name: 'Unli Grill', qty: 2, unitPrice: '499.00', kitchenStatus: 'served', servedQty: 2, cancelledQty: 0, note: null, optionNames: [], addedAtDevice: '2026-11-21T08:00:00.000Z', menuItemId: null, bundleHeads: null, discounts: [] }] } });

function view(o: { headsServer: number | null; package?: boolean; unlock?: { note: string | null } }) {
  const server = stand(o.headsServer);
  const p = projectOrders({ ...server, sessions: body(o.headsServer) } as never, [], SNAPSHOT as never);
  // The projection decides needsHeads from the package name; a la carte has none.
  const tiles = o.package === false ? p.tiles.map((t) => ({ ...t, needsHeads: false })) : p.tiles;
  return renderToStaticMarkup(
    createElement(OrdersView, {
      readOnly: false, tiles, sessions: p.sessions, selectedSessionId: S, nowMs: NOW.getTime(),
      onSeat: () => undefined, onTakeOut: () => undefined, onSelect: () => undefined, onHeads: () => undefined, onAddItems: () => undefined, onCancelLine: () => undefined,
      onPay: () => undefined,
      ...(o.unlock ? { unlockHeads: { onUnlock: () => undefined, note: o.unlock.note } } : {}),
    }),
  );
}
const payDisabled = (html: string) => /<button[^>]*disabled=""[^>]*>\s*Pay\s*</.test(html);

describe('T-671 S1 the till locks the bill until the heads are counted', () => {
  it('a dine-in package table with no server count: Pay is off and the plain sentence is shown [kills: dropping the lock]', () => {
    const html = view({ headsServer: null });
    expect(HEADS_LOCK_NOTE).toBe('Waiting for the server to confirm the head count.');
    expect(html).toContain(HEADS_LOCK_NOTE);
    expect(payDisabled(html)).toBe(true);
  });
  it('once a server has counted, the note goes and Pay is on', () => {
    const html = view({ headsServer: 2 });
    expect(html).not.toContain(HEADS_LOCK_NOTE);
    expect(payDisabled(html)).toBe(false);
  });
  it('a table with no package (a la carte) waits for nobody', () => {
    const html = view({ headsServer: null, package: false });
    expect(html).not.toContain(HEADS_LOCK_NOTE);
    expect(payDisabled(html)).toBe(false);
  });
  it('the Manager unlock control shows only while locked; offline it is drawn off and says why', () => {
    expect(view({ headsServer: null })).not.toContain('Manager unlock');
    const on = view({ headsServer: null, unlock: { note: null } });
    expect(on).toContain('Manager unlock');
    expect(/<button[^>]*disabled=""[^>]*>\s*Manager unlock/.test(on)).toBe(false);
    const off = view({ headsServer: null, unlock: { note: HEADS_UNLOCK_OFFLINE } });
    expect(off).toContain(HEADS_UNLOCK_OFFLINE);
    expect(/<button[^>]*disabled=""[^>]*>\s*Manager unlock/.test(off)).toBe(true);
    expect(view({ headsServer: 2, unlock: { note: null } })).not.toContain('Manager unlock');
  });
  it('the unlock dialog asks for a reason from a short list, and a PIN only when the person cannot approve', () => {
    const d = (needsPin: boolean) => renderToStaticMarkup(createElement(UnlockHeadsDialog, { label: 'Stand 5', reasons: UNLOCK_REASONS, needsPin, onClose: () => undefined, onConfirm: async () => null }));
    for (const r of UNLOCK_REASONS) expect(d(true)).toContain(r);
    expect(d(true)).toContain('Unlock the bill for Stand 5?');
    expect(d(true)).toContain('type="password"');
    expect(d(false)).not.toContain('type="password"');
  });
});
