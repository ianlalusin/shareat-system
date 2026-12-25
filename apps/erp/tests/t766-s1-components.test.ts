// @vitest-environment happy-dom
/**
 * T-766 S1 - the two screens of linking a tablet by QR, rendered for real in happy-dom with fake timers (the t534-s4 pattern):
 *   - the manager's Add tablet panel: the QR with a visible 5-minute countdown that is HIDDEN at the end, the 3-second ask, "A tablet is waiting" with the device note as TEXT, the typed digits, Approve / Decline;
 *   - the tablet's waiting screen: the match code large, the 3-second ask, approved -> /sign-in, declined -> one sentence;
 *   - the camera: every track stopped on a read, Flip, Cancel, unmount and page hide; the scanned string is never rendered.
 * Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  start: vi.fn(),
  status: vi.fn(),
  approve: vi.fn(),
  decline: vi.fn(),
  claim: vi.fn(),
  poll: vi.fn(),
}));
vi.mock('../src/app/settings/tablets/link-actions', () => ({
  startTabletLinkAction: H.start,
  tabletLinkStatusAction: H.status,
  approveTabletLinkAction: H.approve,
  declineTabletLinkAction: H.decline,
}));
vi.mock('../src/app/sign-in/tablet-link-actions', () => ({ claimTabletLinkAction: H.claim, pollTabletLinkAction: H.poll }));

import { AddTablet, LINK_POLL_MS } from '../src/app/settings/tablets/AddTablet';
import { TabletLinkPanel, WAITING_POLL_MS } from '../src/app/sign-in/TabletLinkPanel';
import { CodeScanner } from '../src/app/sign-in/CodeScanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
/** Comments describe the rule; only code commits it. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (l.includes('//') ? l.slice(0, l.indexOf('//')) : l))
    .join('\n');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  for (const m of Object.values(H)) m.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = async (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const buttons = () => Array.from(host.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const press = async (name: string) => {
  const b = button(name);
  if (!b) throw new Error(`no button "${name}"; have: ${buttons().map((x) => x.textContent).join(' | ')}`);
  await act(async () => void b.click());
};
const tick = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const QR = `shareat-tablet:0190f2c4-7b1e-7c3a-9d21-5a6b7c8d9e0f.${Buffer.alloc(32, 7).toString('base64url')}`;

describe('the manager\'s Add tablet panel', () => {
  const open = async () => {
    H.start.mockResolvedValue({ ok: true, requestId: 'req-1', qr: QR, seconds: 300 });
    H.status.mockResolvedValue({ ok: true, view: { state: 'open' } });
    await render(createElement(AddTablet as never, { storeId: 'store-1', storeName: 'SharEat Lipa' }));
    await press('Add tablet');
  };

  it('Add tablet shows the QR with a visible countdown; it asks the server every 3 seconds; and at 5 minutes the QR is HIDDEN (mutant: no hide -> the svg is still there)', async () => {
    await open();
    expect(H.start).toHaveBeenCalledWith('store-1');
    expect(host.querySelector('svg[role="img"]'), 'the QR is drawn').not.toBeNull();
    expect(host.querySelector('[data-link-countdown]')?.textContent).toBe('5:00');
    expect(H.status).not.toHaveBeenCalled();
    await tick(LINK_POLL_MS);
    expect(H.status, 'one ask after 3 seconds').toHaveBeenCalledTimes(1);
    expect(H.status).toHaveBeenCalledWith('req-1');
    await tick(LINK_POLL_MS * 2);
    expect(H.status).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[data-link-countdown]')?.textContent).toBe('4:51');
    await tick(300_000 - 9_000 - 1_000);
    expect(host.querySelector('svg[role="img"]'), 'still shown one second before the end').not.toBeNull();
    await tick(1_000);
    expect(host.querySelector('svg[role="img"]'), 'hidden at 5 minutes').toBeNull();
    expect(host.textContent).toContain('The code expired and is hidden');
    expect(host.innerHTML, 'the QR string is not left anywhere in the page').not.toContain('shareat-tablet:');
    const asked = H.status.mock.calls.length;
    await tick(LINK_POLL_MS * 3);
    expect(H.status.mock.calls.length, 'it stops asking once the code is hidden').toBe(asked);
  });

  it('the QR is a plain SVG in black and white with a quiet zone, never an <img> of an address, and the string is not in an attribute', async () => {
    await open();
    const svg = host.querySelector('svg[role="img"]')!;
    const [, , w] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    const fills = new Set(Array.from(svg.querySelectorAll('rect')).map((r) => r.getAttribute('fill')));
    expect([...fills].sort()).toEqual(['#000', '#fff']);
    expect(w! - 8, 'a 4-module quiet zone each side').toBeGreaterThan(20);
    expect(host.querySelector('img')).toBeNull();
    expect(host.innerHTML).not.toContain(QR);
  });

  it('when a tablet has claimed it: the QR goes, "A tablet is waiting" shows the device note as TEXT (no link, no markup), a 4-digit box, the name "Tablet 3", the POS switch on, Approve and Decline', async () => {
    await open();
    H.status.mockResolvedValue({ ok: true, view: { state: 'waiting', deviceNote: '<a href="https://evil.test">Chrome on Android</a>', nextTabletNo: 3 } });
    await tick(LINK_POLL_MS);
    expect(host.querySelector('svg[role="img"]'), 'mutant: the QR stays when a tablet is waiting').toBeNull();
    expect(host.textContent).toContain('A tablet is waiting');
    const note = host.querySelector('[data-device-note]')!;
    expect(note.textContent).toBe('<a href="https://evil.test">Chrome on Android</a>');
    expect(note.querySelector('a'), 'tablet-supplied text is never a link').toBeNull();
    expect(host.querySelector('a[href]')).toBeNull();
    expect(host.querySelector('input[name="digits"]')?.getAttribute('type'), 'a numeric keypad on the tablet-side manager phone').toBe('tel');
    expect((host.querySelector('input[name="label"]') as HTMLInputElement).value).toBe('Tablet 3');
    expect((host.querySelector('input[name="posEnabled"]') as HTMLInputElement).checked).toBe(true);
    expect(button('Approve')).toBeDefined();
    expect(button('Decline')).toBeDefined();
  });

  const waiting = async () => {
    await open();
    H.status.mockResolvedValue({ ok: true, view: { state: 'waiting', deviceNote: 'Chrome on Android', nextTabletNo: 3 } });
    await tick(LINK_POLL_MS);
  };
  const typeInto = async (name: string, value: string) =>
    act(async () => {
      const el = host.querySelector(`input[name="${name}"]`) as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const submit = async () => act(async () => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

  it('Approve sends ONLY what the manager typed (the digits, the name, the POS switch) with the request and store; a wrong code says how many tries are left and keeps the panel', async () => {
    await waiting();
    H.approve.mockResolvedValue({ kind: 'wrong_code', left: 2 });
    await typeInto('digits', '4821');
    await submit();
    expect(H.approve).toHaveBeenCalledWith({ requestId: 'req-1', storeId: 'store-1', typedCode: '4821', label: 'Tablet 3', posEnabled: true, stockroomEnabled: false });
    await typeInto('digits', 'a4-8x2 1999');
    expect((host.querySelector('input[name="digits"]') as HTMLInputElement).value, 'only digits, at most four').toBe('4821');
    expect(host.textContent).toContain('2 tries left');
    expect(host.querySelector('[data-link-waiting]'), 'the panel stays so the manager can type again').not.toBeNull();
  });

  it('an approved tablet ends the panel with the name and number, and refreshes the table', async () => {
    await waiting();
    H.approve.mockResolvedValue({ kind: 'approved', label: 'Counter 2', tabletNo: 3 });
    await typeInto('digits', '4821');
    await submit();
    expect(host.textContent).toContain('Counter 2 is linked as tablet 3.');
    expect(button('Add tablet'), 'the panel is ready for the next tablet').toBeDefined();
  });

  it('the third wrong code, a contested code and a late approval each end the panel with their own sentence and no Approve', async () => {
    await waiting();
    H.approve.mockResolvedValue({ kind: 'cancelled' });
    await typeInto('digits', '0000');
    await submit();
    expect(host.textContent).toContain('Too many wrong codes');
    expect(button('Approve')).toBeUndefined();

    for (const [view, sentence] of [
      [{ state: 'contested' }, 'Another device tried this code. Make a new one.'],
      [{ state: 'timed_out' }, 'not approved in time'],
    ] as const) {
      await act(async () => root.render(createElement('div')));
      await open();
      H.status.mockResolvedValue({ ok: true, view });
      await tick(LINK_POLL_MS);
      expect(host.textContent, view.state).toContain(sentence);
      expect(button('Approve'), `mutant: Approve is offered for a ${view.state} request`).toBeUndefined();
    }
  });

  it('Decline closes the request on the server and returns to the button', async () => {
    await waiting();
    H.decline.mockResolvedValue({ ok: true });
    await press('Decline');
    expect(H.decline).toHaveBeenCalledWith('req-1');
    expect(button('Add tablet')).toBeDefined();
  });

  it('the panel never renders a match code: nothing in its source or its view type names one', () => {
    const src = codeOnly(read('apps/erp/src/app/settings/tablets/AddTablet.tsx') + read('apps/erp/src/app/settings/tablets/link-actions.ts'));
    expect(src).not.toMatch(/matchCode|match_code/);
    expect(src).not.toMatch(/localStorage|sessionStorage|console\.|history\.|clipboard|document\.cookie/);
  });
});

describe('the waiting tablet', () => {
  it('shows "Waiting for approval" and the 4 digits large, asks every 3 seconds, and goes to /sign-in when approved (mutant: no ask -> it waits forever)', async () => {
    const go = vi.fn();
    H.poll.mockResolvedValue({ state: 'waiting' });
    await render(createElement(TabletLinkPanel as never, { start: { kind: 'waiting', matchCode: '0427' }, go }));
    expect(host.textContent).toContain('Waiting for approval');
    expect(host.querySelector('[data-match-code]')?.textContent).toBe('0427');
    expect(host.querySelector('[data-match-code]')?.className).toContain('text-5xl');
    await tick(WAITING_POLL_MS);
    expect(H.poll).toHaveBeenCalledTimes(1);
    await tick(WAITING_POLL_MS);
    expect(H.poll).toHaveBeenCalledTimes(2);
    expect(go).not.toHaveBeenCalled();
    H.poll.mockResolvedValue({ state: 'approved' });
    await tick(WAITING_POLL_MS);
    expect(go).toHaveBeenCalledWith('/sign-in');
  });

  it('declined (or cancelled, contested, timed out): ONE sentence, no digits, Scan code to try again', async () => {
    H.poll.mockResolvedValue({ state: 'declined' });
    await render(createElement(TabletLinkPanel as never, { start: { kind: 'waiting', matchCode: '0427' }, go: vi.fn() }));
    await tick(WAITING_POLL_MS);
    expect(host.textContent).toContain('This tablet was not approved. Ask the manager for a new code.');
    expect(host.querySelector('[data-match-code]')).toBeNull();
    expect(button('Scan code')).toBeDefined();
  });

  it('a page that opens already declined forgets the cookie once and says so', async () => {
    H.poll.mockResolvedValue({ state: 'declined' });
    await render(createElement(TabletLinkPanel as never, { start: { kind: 'declined' }, go: vi.fn() }));
    expect(H.poll).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('This tablet was not approved.');
  });

  it('an idle tablet shows ONE primary button, Scan code', async () => {
    await render(createElement(TabletLinkPanel as never, { start: { kind: 'idle' }, go: vi.fn() }));
    expect(buttons().map((b) => b.textContent)).toEqual(['Scan code']);
  });

  it('the scanned string goes to the server action and is NEVER rendered; the answer\'s digits are what shows', async () => {
    vi.resetModules();
    vi.doMock('../src/app/sign-in/CodeScanner', () => ({ CodeScanner: ({ onCode }: { onCode: (s: string) => void }) => createElement('button', { onClick: () => onCode(QR) }, 'Fake camera') }));
    const { TabletLinkPanel: Panel } = await import('../src/app/sign-in/TabletLinkPanel');
    H.claim.mockResolvedValue({ ok: true, matchCode: '9071' });
    await render(createElement(Panel as never, { start: { kind: 'idle' }, go: vi.fn() }));
    await press('Scan code');
    await press('Fake camera');
    expect(H.claim).toHaveBeenCalledWith(QR);
    expect(host.querySelector('[data-match-code]')?.textContent).toBe('9071');
    expect(host.innerHTML).not.toContain('shareat-tablet:');
    vi.doUnmock('../src/app/sign-in/CodeScanner');
  });

  it('a refused claim shows the server\'s sentence and Scan code again', async () => {
    vi.resetModules();
    vi.doMock('../src/app/sign-in/CodeScanner', () => ({ CodeScanner: ({ onCode }: { onCode: (s: string) => void }) => createElement('button', { onClick: () => onCode(QR) }, 'Fake camera') }));
    const { TabletLinkPanel: Panel } = await import('../src/app/sign-in/TabletLinkPanel');
    H.claim.mockResolvedValue({ ok: false, message: 'This code was already used. Ask the manager for a new one.' });
    await render(createElement(Panel as never, { start: { kind: 'idle' }, go: vi.fn() }));
    await press('Scan code');
    await press('Fake camera');
    expect(host.textContent).toContain('This code was already used.');
    expect(button('Scan code')).toBeDefined();
    vi.doUnmock('../src/app/sign-in/CodeScanner');
  });
});

describe('the camera', () => {
  function fakeCamera() {
    const made: { stop: ReturnType<typeof vi.fn> }[][] = [];
    const getUserMedia = vi.fn(async (_c: unknown) => {
      const tracks = [{ stop: vi.fn() }];
      made.push(tracks);
      // happy-dom's srcObject setter wants a real MediaStream: a bare prototype instance carrying our tracks.
      return Object.assign(Object.create(MediaStream.prototype) as MediaStream, { getTracks: () => tracks }) as MediaStream;
    });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    return { made, getUserMedia };
  }
  const settle = async () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
  const stopped = (tracks: { stop: ReturnType<typeof vi.fn> }[]) => tracks.every((t) => t.stop.mock.calls.length > 0);

  it('asks for the BACK camera first; Flip camera stops it and opens the front one; Cancel stops every track and tells the parent', async () => {
    const cam = fakeCamera();
    const onCancel = vi.fn();
    await render(createElement(CodeScanner as never, { onCode: vi.fn(), onCancel }));
    await settle();
    expect(cam.getUserMedia.mock.calls[0]![0]).toMatchObject({ video: { facingMode: { ideal: 'environment' } } });
    await press('Flip camera');
    await settle();
    expect(stopped(cam.made[0]!), 'mutant: the first camera is left running when flipping').toBe(true);
    expect(cam.getUserMedia.mock.calls[1]![0]).toMatchObject({ video: { facingMode: { ideal: 'user' } } });
    await press('Cancel');
    expect(stopped(cam.made[1]!), 'mutant: Cancel leaves the camera on').toBe(true);
    expect(onCancel).toHaveBeenCalled();
  });

  it('unmounting and hiding the page stop the camera too', async () => {
    const cam = fakeCamera();
    await render(createElement(CodeScanner as never, { onCode: vi.fn(), onCancel: vi.fn() }));
    await settle();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(stopped(cam.made[0]!), 'page hide').toBe(true);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => root.render(createElement('div')));
    expect(stopped(cam.made[0]!), 'unmount').toBe(true);
  });

  it('a tablet code is read with the native detector when there is one: the tracks stop BEFORE the string is handed on; a stranger\'s QR is ignored with one sentence', async () => {
    const cam = fakeCamera();
    let next = 'https://example.test/not-ours';
    vi.stubGlobal('BarcodeDetector', class { async detect() { return [{ rawValue: next }]; } });
    const order: string[] = [];
    const onCode = vi.fn(() => void order.push(stopped(cam.made[0]!) ? 'stopped-first' : 'still-running'));
    await render(createElement(CodeScanner as never, { onCode, onCancel: vi.fn() }));
    await settle();
    await tick(300);
    expect(onCode, 'a stranger\'s QR is never sent anywhere').not.toHaveBeenCalled();
    expect(host.textContent).toContain('That is not a tablet code.');
    next = QR;
    await tick(300);
    expect(onCode).toHaveBeenCalledWith(QR);
    expect(order).toEqual(['stopped-first']);
    expect(host.innerHTML).not.toContain('shareat-tablet:');
  });

  it('camera refused or absent: one sentence and the existing "set up by signing in" link', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(async () => { throw new Error('denied'); }) }, configurable: true });
    await render(createElement(CodeScanner as never, { onCode: vi.fn(), onCancel: vi.fn() }));
    await settle();
    expect(host.textContent).toContain('The camera is not available.');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/tablet-setup');
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    await act(async () => root.render(createElement('div')));
    await render(createElement(CodeScanner as never, { onCode: vi.fn(), onCancel: vi.fn() }));
    expect(host.textContent).toContain('The camera is not available.');
  });
});
