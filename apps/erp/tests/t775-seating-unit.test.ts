/**
 * T-775 - seating details on the tablet: the following counts, the events, the projection, the kitchen card and paper, the receipt. No database, no DOM.
 */
import { describe, expect, it, vi } from 'vitest';
import { money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { buildKitchenCards, type KitchenTicket } from '../src/app/pos/_kitchen/cards';
import { printOutageForEvent } from '../src/app/pos/_kitchen/outage-print';
import { printUnprinted } from '../src/app/pos/_kitchen/outage-replay';
import { seatEvent, sessionDetailsEvent, takeOutEvent } from '../src/app/pos/_orders/payloads';
import { projectOrders } from '../src/app/pos/_orders/project';
import { countsOf, seatingCountLabels, takeOutHint } from '../src/app/pos/_orders/seating';
import { seatTableEvent } from '../src/app/pos/_reservations/logic';
import { formatKitchenTicket, formatReceipt } from '@/lib/pos-print';
import type { ReceiptView } from '@/lib/pos-print/types';
import type { PosEvent } from '@/lib/pos-device';
import { IDS, MENU, NOW_ISO, PERSON, id } from './helpers/t527-menu';
import { fakeMeta, menuWithPrint } from './helpers/t529-fixtures';

const NOW = new Date(NOW_ISO);
const TODAY = toBusinessDate(NOW);
let n = 900;
const newId = () => id(++n);
const COUNTS = [{ label: 'Rice', qty: 4 }, { label: 'Cheese', qty: 3 }];
const LAYOUT = { width: 80, font: 'normal' } as const;

describe('counts follow the heads until the cashier changes one, each on its own', () => {
  it('starts at the heads and follows them', () => {
    expect(countsOf(['Rice', 'Cheese'], 4, {})).toEqual([{ label: 'Rice', qty: 4 }, { label: 'Cheese', qty: 4 }]);
    expect(countsOf(['Rice', 'Cheese'], 6, {})).toEqual([{ label: 'Rice', qty: 6 }, { label: 'Cheese', qty: 6 }]);
  });
  it('a touched one stays, the other keeps following', () => {
    expect(countsOf(['Rice', 'Cheese'], 6, { Cheese: 0 })).toEqual([{ label: 'Rice', qty: 6 }, { label: 'Cheese', qty: 0 }]);
  });
  it('the labels are the snapshot list, at most four, none when the store has none', () => {
    const reasons = ['a', 'b', 'c', 'd', 'e'].map((l, i) => ({ id: id(i + 1), kind: 'seating_count' as const, label: l }));
    expect(seatingCountLabels({ reasons })).toEqual(['a', 'b', 'c', 'd']);
    expect(seatingCountLabels({ reasons: [] })).toEqual([]);
    expect(seatingCountLabels(null)).toEqual([]);
  });
});

describe('take-out needs a name on the screen', () => {
  it('says why Send is off, and nothing once a name is typed', () => {
    expect(takeOutHint(0, '')).toBe('Pick at least one item first.');
    expect(takeOutHint(1, '   ')).toBe('Enter a name first.');
    expect(takeOutHint(1, 'Ana')).toBeNull();
  });
});

const base = () => ({ personId: PERSON, menu: MENU, now: NOW, newId, cart: [] as never[] });

describe('the events', () => {
  it('a seat carries the counts and the typed details; blank ones are left out', () => {
    const e = seatEvent({ ...base(), standId: IDS.stand4, heads: 4, seating: { counts: COUNTS, note: ' No onions ', name: 'Acme', tin: '', address: '  ' } });
    expect(e.payload).toMatchObject({ seatingCounts: COUNTS, seatingNote: 'No onions', customerName: 'Acme' });
    expect(e.payload).not.toHaveProperty('customerTin');
    expect(e.payload).not.toHaveProperty('customerAddress');
  });
  it('a seat with nothing changed and no counts sends exactly the old keys', () => {
    const e = seatEvent({ ...base(), standId: IDS.stand4, heads: 2 });
    expect(Object.keys(e.payload).sort()).toEqual(['headsCashier', 'lines', 'mode', 'openedAtDevice', 'sessionId', 'standId']);
  });
  it('a take-out sends the name as the customer too', () => {
    const e = takeOutEvent({ ...base(), cart: [{ itemId: IDS.cola, variantId: IDS.colaV, qty: 1 }] as never[], name: 'Ana' });
    expect(e.payload).toMatchObject({ customerName: 'Ana' });
    expect((e.payload as { lines: { note?: string }[] }).lines[0]!.note).toBe('For: Ana');
  });
  it('an edit sends only what it was given; an empty text still clears', () => {
    const e = sessionDetailsEvent({ personId: PERSON, sessionId: id(5), note: '', name: ' B ', now: NOW });
    expect(e).toMatchObject({ kind: 'session.details_set' });
    expect(e.payload).toEqual({ sessionId: id(5), seatingNote: '', customerName: 'B', atDevice: NOW_ISO });
  });
  it('a reservation seat carries the name and counts equal to the party', () => {
    const e = seatTableEvent({ personId: PERSON, now: NOW, sessionId: 's', standId: 'st', heads: 5, customerName: 'Santos', countLabels: ['Rice'] });
    expect(e.payload).toMatchObject({ customerName: 'Santos', seatingCounts: [{ label: 'Rice', qty: 5 }] });
  });
});

const pend = (seq: number, e: { kind: string; payload: Record<string, unknown> }): PosEvent => ({ ...e, seq, personId: PERSON, occurredAtDevice: NOW_ISO }) as unknown as PosEvent;

describe('no text ends in half an emoji', () => {
  const EMOJI = '\u{1F600}';
  const over = (max: number) => 'x'.repeat(max - 1) + EMOJI;
  const cut = (max: number) => 'x'.repeat(max - 1);
  it('on a seat, across the 60 and 200 limits and the TIN', () => {
    const e = seatEvent({ ...base(), standId: IDS.stand4, heads: 2, seating: { note: over(200), name: over(60), tin: over(20), address: over(200) } });
    expect(e.payload).toMatchObject({ seatingNote: cut(200), customerName: cut(60), customerTin: cut(20), customerAddress: cut(200) });
  });
  it('on a take-out, in the name and the kitchen note', () => {
    const e = takeOutEvent({ ...base(), cart: [{ itemId: IDS.cola, variantId: IDS.colaV, qty: 1 }] as never[], name: over(40) });
    expect(e.payload).toMatchObject({ customerName: cut(40) });
    expect((e.payload as { lines: { note?: string }[] }).lines[0]!.note).toBe(`For: ${cut(40)}`);
  });
  it('on a reservation seat', () => {
    const e = seatTableEvent({ personId: PERSON, now: NOW, sessionId: 's', standId: 'st', heads: 2, customerName: over(60) });
    expect(e.payload).toMatchObject({ customerName: cut(60) });
  });
  it('on a lobby seat, where the sheet has already cut the name in half', () => {
    const e = seatEvent({ ...base(), standId: IDS.stand4, heads: 2, seating: { name: over(60).slice(0, 60) } });
    expect(e.payload).toMatchObject({ customerName: cut(60) });
  });
  it('on an edit, and a whole emoji inside the limit is kept', () => {
    const e = sessionDetailsEvent({ personId: PERSON, sessionId: id(5), note: over(200), name: `Ana ${EMOJI}`, now: NOW });
    expect(e.payload).toMatchObject({ seatingNote: cut(200), customerName: `Ana ${EMOJI}` });
  });
});

describe('the offline projection', () => {
  it('shows a queued seat and a queued edit before sync', () => {
    const seat = seatEvent({ ...base(), standId: IDS.stand4, heads: 4, seating: { counts: COUNTS, note: 'n', name: 'Acme', tin: '1', address: 'a' } });
    const sessionId = (seat.payload as { sessionId: string }).sessionId;
    const empty = { openStands: [], sessions: {} };
    const tile = () => projectOrders(empty, [pend(1, seat)], null).tiles[0]!;
    expect(tile()).toMatchObject({ seatingCounts: COUNTS, seatingNote: 'n', customerName: 'Acme', customerTin: '1', customerAddress: 'a' });
    const edit = sessionDetailsEvent({ personId: PERSON, sessionId, note: '', name: 'New', tin: '1', address: 'a', now: NOW });
    expect(projectOrders(empty, [pend(1, seat), pend(2, edit)], null).tiles[0]).toMatchObject({ seatingNote: null, customerName: 'New', seatingCounts: COUNTS });
  });
  it('leaves alone what a queued edit does not carry', () => {
    const seat = seatEvent({ ...base(), standId: IDS.stand4, heads: 2, seating: { name: 'Acme', tin: '1', address: 'a' } });
    const sessionId = (seat.payload as { sessionId: string }).sessionId;
    const edit = sessionDetailsEvent({ personId: PERSON, sessionId, note: 'n', now: NOW });
    expect(projectOrders({ openStands: [], sessions: {} }, [pend(1, seat), pend(2, edit)], null).tiles[0]).toMatchObject({ seatingNote: 'n', customerName: 'Acme', customerTin: '1', customerAddress: 'a' });
  });
});

describe('the kitchen', () => {
  const ticket = (lineId: string, seating: KitchenTicket['seating']): KitchenTicket => ({ lineId, sessionId: 's', standNumber: 1, sessionMode: 'dine_in', kind: 'item', name: 'Pork', qty: 1, note: null, stationId: null, addedAtDevice: NOW_ISO, seating });
  it('a card with a first-ticket line shows counts and note; without, nothing', () => {
    const card = (t: KitchenTicket[]) => buildKitchenCards(t, { stations: [], nowMs: NOW.getTime() })[0]!;
    expect(card([ticket('a', { counts: COUNTS, note: 'No onions' })]).seating).toEqual(['Rice: 4, Cheese: 3', 'No onions']);
    expect(card([ticket('a', null)])).not.toHaveProperty('seating');
  });
  it('the printed ticket carries them under the time, and is unchanged without', () => {
    const view = { stationName: 'Grill', tableLabel: '1', ticketNo: 'K-1-1', sentAtLocal: TODAY, items: [{ name: 'Pork', qty: 1, note: null }], offline: true };
    const plain = formatKitchenTicket(view, LAYOUT);
    const with_ = formatKitchenTicket({ ...view, seating: ['Rice: 4', 'No onions'] }, LAYOUT);
    expect(with_).toEqual(expect.arrayContaining(['Rice: 4', 'No onions']));
    expect(with_.filter((l) => l !== 'Rice: 4' && l !== 'No onions')).toEqual(plain);
  });

  const deps = (over: Record<string, unknown> = {}) => {
    const printed: string[][] = [];
    return {
      printed,
      d: {
        online: false, menu: menuWithPrint({}), stands: [], terminalNo: 1, layout: LAYOUT, copies: 1, sentAtLocal: TODAY, tableLabels: {},
        printLines: vi.fn(async (l: string[]) => (printed.push(l), 'printed' as const)), ...fakeMeta(), ...over,
      },
    };
  };
  const line = (at: string) => ({ lineId: id(++n), menuItemId: id(1), qty: 1, addedAtDevice: at });
  it('prints them on the first ticket of a queued seat', async () => {
    const { d, printed } = deps();
    await printOutageForEvent(d as never, { kind: 'stand.opened', payload: { sessionId: 's', mode: 'take_out', lines: [line(NOW_ISO)], seatingCounts: COUNTS, seatingNote: 'No onions' } });
    expect(printed.join('\n')).toContain('Rice: 4, Cheese: 3');
    expect(printed.join('\n')).toContain('No onions');
  });
  it('a later order of that table prints none', async () => {
    const { d, printed } = deps({ seating: { s: { counts: COUNTS, note: null, firstAt: '2026-11-07T09:00:00.000Z' } } });
    await printOutageForEvent(d as never, { kind: 'lines.added', payload: { sessionId: 's', lines: [line(NOW_ISO)] } });
    expect(printed.join('\n')).not.toContain('Rice');
  });
  it('a table seated with no items prints them on its first order, and only that one', async () => {
    const { d, printed } = deps();
    const later = '2026-11-07T10:31:00.000Z';
    await printUnprinted(d as never, [
      { seq: 1, kind: 'stand.opened', payload: { sessionId: 's', mode: 'dine_in', lines: [], seatingCounts: COUNTS } },
      { seq: 2, kind: 'lines.added', payload: { sessionId: 's', lines: [line(NOW_ISO)] } },
      { seq: 3, kind: 'lines.added', payload: { sessionId: 's', lines: [line(later)] } },
    ]);
    expect(printed.join('\n').match(/Rice: 4/g)).toHaveLength(1);
  });
});

describe('the receipt', () => {
  const view: ReceiptView = {
    header: { businessName: 'S', addressLines: [], tin: null, vatRegistered: false, test: false },
    receiptNo: 'T1', issuedAtLocal: TODAY, tableLabel: '1', heads: 2, cashierName: 'C', lines: [], subtotal: money('0'), discountTotal: money('0'), total: money('0'), tenders: [], change: money('0'),
    diners: [], footerLines: [], offline: false, reprint: false, vat: null,
  };
  it('prints name, TIN and address after the cashier when present', () => {
    const out = formatReceipt({ ...view, customer: { name: 'Acme Trading', tin: '123', address: '12 Mabini' } }, LAYOUT);
    const at = (s: string) => out.findIndex((l) => l.startsWith(s));
    expect(at('SOLD TO:')).toBe(at('CASHIER:') + 1);
    expect(at('TIN:')).toBe(at('CASHIER:') + 2);
    expect(at('ADDRESS:')).toBe(at('CASHIER:') + 3);
    expect(out.join('\n')).not.toMatch(/official/i);
  });
  it('is unchanged without them, and prints only what there is', () => {
    expect(formatReceipt({ ...view, customer: { name: null, tin: null, address: null } }, LAYOUT)).toEqual(formatReceipt(view, LAYOUT));
    const out = formatReceipt({ ...view, customer: { name: 'Ana', tin: null, address: null } }, LAYOUT).join('\n');
    expect(out).toContain('Ana');
    expect(out).not.toContain('TIN:');
  });
});
