// @vitest-environment happy-dom
/**
 * T-663 (POS masked errors, audit sweep 16 Dec) - one test per fixed row, each proving a DISTINCT sentence (it fails if the cause is collapsed back).
 *   C-02 submitPosEvent   C-04 refusalNotices + POS_CONFLICT_MESSAGE   C-06 pollPosState (5xx / 403)   C-08/C-09 PaymentPanel load-failed
 *   C-10/C-18 printer reasons   C-12 line-approval / sold-out statuses   C-17 upload 413 / 5xx
 * (C-03 paySale is in t528-payment-logic; C-14/C-15 in t663-pos-terminal-sign-in; C-16 in t526-offline-switch.)
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { submitPosEvent, POS_ENQUEUE_FAILED } from '@/app/pos/_orders/payloads';
import { refusalNotices, type OrdersView } from '@/app/pos/_orders/project';
import { POS_CONFLICT_MESSAGE, POS_STORE_ACCESS_LOST } from '@/app/pos/_shell/messages';
import { initialPosState, pollPosState } from '@/app/pos/_shell/pos-state';
import { PaymentPanel, BILL_LOAD_FAILED, type PaymentPanelProps } from '@/app/pos/_payment/PaymentPanel';
import { NO_PAIRING_BOUND_MESSAGE } from '@/lib/pos-device/outbox';
import { printerErrorMessage, PRINTER_OUT_OF_PAPER } from '@/lib/pos-print/native';
import { resolveApproval, APPROVAL_UNREACHABLE } from '@/app/pos/_shell/line-approval';
import { postSoldOut } from '@/app/pos/_shell/sold-out-client';
import { statusSentence, SIGNED_OUT_SENTENCE, TOO_LARGE_SENTENCE } from '@/lib/http-failure';
import { SERVER_FAILED_SENTENCE } from '@/lib/action-failure';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const reply = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? '<html>proxy</html>' : JSON.stringify(body), { status, headers: body === undefined ? {} : { 'content-type': 'application/json' } });

describe('C-02: a failed save to the outbox', () => {
  const event = { kind: 'heads.set', personId: 'p', occurredAtDevice: 'x', payload: {} } as never;
  it('an unpaired tablet is told to connect once; any other cause keeps the save sentence; both are logged', async () => {
    const drain = vi.fn();
    const unpaired = await submitPosEvent({ enqueue: async () => { throw new Error(NO_PAIRING_BOUND_MESSAGE); }, requestDrain: drain }, event);
    expect(unpaired).toEqual({ ok: false, message: NO_PAIRING_BOUND_MESSAGE });
    const other = await submitPosEvent({ enqueue: async () => { throw new Error('QuotaExceededError'); }, requestDrain: drain }, event);
    expect(other).toEqual({ ok: false, message: POS_ENQUEUE_FAILED });
    expect(console.error).toHaveBeenCalledTimes(2);
    expect(drain).not.toHaveBeenCalled();
  });
});

describe('C-04: a refused change says why, and the conflict sentence is true', () => {
  const view = { tiles: [], sessions: {} } as unknown as OrdersView;
  it('keeps the server reason; with none it keeps the old line', () => {
    const sent = [{ seq: 3, kind: 'line.cancelled', payload: {} }] as never;
    expect(refusalNotices(sent, [{ seq: 3, status: 'quarantined', error: 'pos: line served' }], view)).toEqual(['A change was refused (pos: line served). A manager will see it.']);
    expect(refusalNotices(sent, [{ seq: 3, status: 'quarantined' }], view)).toEqual(['A change was refused. A manager will see it.']);
  });
  it('the conflict sentence no longer says the sale number was reused', () => {
    expect(POS_CONFLICT_MESSAGE).not.toMatch(/reused/i);
    expect(POS_CONFLICT_MESSAGE).toMatch(/not saved/i);
  });
});

describe('C-06: the state poll tells a 5xx and a 403 apart from being offline', () => {
  const poll = (res: Response, state = initialPosState) => pollPosState({ fetch: (async () => res) as typeof fetch, storeId: 's', visibilityState: () => 'visible' }, state);
  it('a 500 that carries the server {error} is an answer: online, no failure streak, the server sentence', async () => {
    const next = await poll(reply(500, { error: 'The price list could not be read.' }));
    expect(next).toMatchObject({ online: true, failures: 0, serverError: 'The price list could not be read.' });
  });
  it('a 502 with a proxy page (no {error}) is still a failed poll', async () => {
    const next = await poll(reply(502));
    expect(next.serverError).toBeUndefined();
    expect(next.failures).toBe(1);
  });
  it('a 403 keeps its own sentence: the server one when it gave one, else the store-access line', async () => {
    expect((await poll(reply(403, { error: 'This till is closed to you.' }))).forbiddenMessage).toBe('This till is closed to you.');
    const bare = await poll(reply(403, {}));
    expect(bare.forbidden).toBe(true);
    expect(bare.forbiddenMessage ?? POS_STORE_ACCESS_LOST).toBe(POS_STORE_ACCESS_LOST);
  });
});

describe('C-08/C-09: a table that did not load is not an empty table', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = vi.fn();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  const mount = async (over: Partial<PaymentPanelProps>) =>
    act(async () =>
      root.render(
        createElement(PaymentPanel, {
          sessionId: 's', label: 'Stand 7', heads: 2, isTakeOut: false, bill: { lines: [], problem: null, notices: [], needsExtraFor: [] }, presets: [], tenders: [{ id: 't', name: 'Cash', kind: 'cash' }],
          rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, vatRegistered: true, terminalNo: 1, storeName: 'S', cashierName: 'J', personId: 'p', online: true,
          layout: { width: 58, font: 'normal' }, copies: 1, autoPrint: false, deps: { reserveTerminalSeq: async () => 1, newId: () => 'i', enqueue: async (e: unknown) => e as never, requestDrain: () => undefined, print: async () => 'printed' as const },
          sendEvent: async () => null, newId: () => 'i', onBack: () => undefined, onPaid: () => undefined, ...over,
        } as PaymentPanelProps),
      ),
    );
  it('load failed + no lines: the load-failed line with Retry, never "nothing on this table"', async () => {
    const retry = vi.fn();
    await mount({ loadFailed: true, onRetryLoad: retry });
    expect(host.textContent).toContain(BILL_LOAD_FAILED);
    expect(host.textContent).not.toContain('nothing on this table');
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')!;
    await act(async () => btn.click());
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it('a table that LOADED and is empty is not called a load failure', async () => {
    await mount({ loadFailed: false });
    expect(host.textContent).not.toContain(BILL_LOAD_FAILED);
  });
});

describe('C-10/C-18: the printer reason survives', () => {
  it('paper-out has its own sentence; an unreachable printer keeps the Bluetooth one; another refusal keeps its reason', () => {
    expect(printerErrorMessage(new Error('Printer is out of paper'))).toBe(PRINTER_OUT_OF_PAPER);
    expect(PRINTER_OUT_OF_PAPER).toBe('Printer is out of paper.');
    expect(printerErrorMessage(new Error('socket closed'))).toMatch(/Can't reach the printer/);
    expect(printerErrorMessage(new Error('cover open'))).toContain('cover open');
  });
});

describe('C-12: the status tells 401 / 403 / 413 / 5xx apart', () => {
  it('statusSentence', () => {
    expect(statusSentence(401)).toBe(SIGNED_OUT_SENTENCE);
    expect(statusSentence(413)).toBe(TOO_LARGE_SENTENCE);
    expect(statusSentence(503)).toBe(SERVER_FAILED_SENTENCE);
    expect(new Set([statusSentence(401), statusSentence(403), statusSentence(413), statusSentence(500)]).size).toBe(4);
    expect(statusSentence(404)).toBeNull();
  });
  it('line approval: a 401, a 500 and a thrown fetch are three different sentences', async () => {
    const ask = (f: () => Promise<Response>) => resolveApproval({ mode: 'pin', pin: '1234', action: 'line.cancelled', targetId: 't', fetch: f as typeof fetch });
    expect(await ask(async () => reply(401, {}))).toEqual({ error: SIGNED_OUT_SENTENCE });
    expect(await ask(async () => reply(500, {}))).toEqual({ error: SERVER_FAILED_SENTENCE });
    expect(await ask(async () => { throw new TypeError('Failed to fetch'); })).toEqual({ error: APPROVAL_UNREACHABLE });
    expect(await ask(async () => reply(403, { error: 'Wrong manager PIN.' }))).toEqual({ error: 'Wrong manager PIN.' });
  });
  it('sold out: 401 / 500 are told apart from a thrown fetch', async () => {
    const post = (f: () => Promise<Response>) => postSoldOut(f as typeof fetch, { menuItemId: 'm', variantId: null, soldOut: true });
    expect(await post(async () => reply(401, {}))).toEqual({ ok: false, error: SIGNED_OUT_SENTENCE });
    expect(await post(async () => reply(500))).toEqual({ ok: false, error: SERVER_FAILED_SENTENCE });
    const thrown = await post(async () => { throw new TypeError('Failed to fetch'); });
    expect(thrown).toMatchObject({ ok: false });
    expect((thrown as { error: string }).error).not.toBe(SIGNED_OUT_SENTENCE);
    expect((thrown as { error: string }).error).not.toBe(SERVER_FAILED_SENTENCE);
  });
});

describe('C-17: upload-xhr - a 413 is a size sentence and a 5xx a server sentence, never "session ended"', () => {
  class FakeXhr {
    static last: FakeXhr;
    status = 0;
    responseText = '';
    responseURL = 'http://localhost/files/upload';
    responseType = '';
    upload: { onprogress: unknown } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: unknown;
    ontimeout: unknown;
    onabort: unknown;
    constructor() {
      FakeXhr.last = this;
    }
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {}
  }
  const send = async (status: number, text: string) => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const { sendFile } = await import('@/components/upload/upload-xhr');
    const p = sendFile(new File(['x'], 'a.jpg', { type: 'image/jpeg' }), 'proof', null, () => undefined);
    Object.assign(FakeXhr.last, { status, responseText: text });
    FakeXhr.last.onload!();
    return p.then(() => null, (e: Error) => e.message);
  };
  afterEach(() => vi.unstubAllGlobals());
  it('413 (proxy page, not JSON)', async () => expect(await send(413, '<html>too big</html>')).toBe(TOO_LARGE_SENTENCE));
  it('502 (proxy page, not JSON)', async () => expect(await send(502, '<html>bad gateway</html>')).toBe(SERVER_FAILED_SENTENCE));
  it('401 is still the sign-in sentence', async () => expect(await send(401, '{}')).toMatch(/session ended/i));
});
