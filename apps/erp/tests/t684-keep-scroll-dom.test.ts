// @vitest-environment happy-dom
/**
 * T-684 — a save on the same page keeps the scroll; a different page still starts at the top.
 * KeepScroll is mounted as the root layout mounts it; the framework's jump to the top is simulated by scrollTo(0).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { KeepScroll } from '../src/components/forms/KeepScroll';
import { decideRestore, isActionForm } from '../src/components/forms/keep-scroll';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let y = 0;
const calls: number[] = [];
let stop: (() => void) | undefined;

beforeEach(async () => {
  y = 0;
  calls.length = 0;
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  window.scrollTo = ((_x: number, to: number) => {
    y = to;
    calls.push(to);
  }) as typeof window.scrollTo;
  window.history.replaceState({}, '', '/menu');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(KeepScroll)));
  stop = () => root.unmount();
});
afterEach(async () => {
  await act(async () => stop?.());
  document.body.replaceChildren();
  vi.useRealTimers();
});

function form(attrs: Record<string, string>): HTMLFormElement {
  const f = document.createElement('form');
  for (const [k, v] of Object.entries(attrs)) f.setAttribute(k, v);
  document.body.append(f);
  return f;
}
const SA = { action: "javascript:throw new Error('React form unexpectedly submitted.')" };
const submit = (f: HTMLFormElement) => f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
/** What the App Router does after the redirect: scroll to the top, which fires a scroll event. */
const frameworkJumps = () => {
  y = 0;
  window.dispatchEvent(new Event('scroll'));
};

describe('KeepScroll', () => {
  it('puts the scroll back after a same-path server-action redirect', () => {
    y = 900;
    submit(form(SA));
    frameworkJumps();
    expect(y).toBe(900);
  });

  it('does not restore when the redirect lands on a different path', () => {
    y = 900;
    submit(form(SA));
    window.history.pushState({}, '', '/payroll');
    frameworkJumps();
    expect(y).toBe(0);
  });

  it('does not touch a GET form (filters start at the top)', () => {
    y = 900;
    submit(form({ method: 'get', action: '/menu' }));
    frameworkJumps();
    expect(y).toBe(0);
  });

  it('keeps out of the way of a hash link and of the person scrolling', () => {
    y = 900;
    submit(form(SA));
    window.history.pushState({}, '', '/menu#top');
    frameworkJumps();
    expect(y).toBe(0);
    window.history.replaceState({}, '', '/menu');
    y = 900;
    submit(form(SA));
    window.dispatchEvent(new Event('wheel'));
    frameworkJumps();
    expect(y).toBe(0);
  });

  it('honours data-keep-scroll="off" and a page that was already at the top', () => {
    y = 900;
    submit(form({ ...SA, 'data-keep-scroll': 'off' }));
    frameworkJumps();
    expect(y).toBe(0);
    submit(form(SA)); // y is 0 now
    frameworkJumps();
    expect(calls).toEqual([]);
  });

  it('scrolls an error banner into view after restoring (R3)', async () => {
    vi.useFakeTimers();
    const banner = document.createElement('div');
    banner.setAttribute('role', 'alert');
    banner.getBoundingClientRect = () => ({ top: -500, bottom: -450 }) as DOMRect;
    const into = vi.fn();
    banner.scrollIntoView = into;
    document.body.append(banner);
    y = 900;
    submit(form(SA));
    frameworkJumps();
    expect(y).toBe(900);
    vi.advanceTimersByTime(700);
    expect(into).toHaveBeenCalled();
  });
});

describe('decisions', () => {
  const p = { pathname: '/menu', y: 500, at: 0 };
  it('restores only on a same-path jump', () => {
    expect(decideRestore(p, { pathname: '/menu', hash: '', y: 0 })).toEqual({ action: 'restore', y: 500 });
    expect(decideRestore(p, { pathname: '/menu', hash: '', y: 490 }).action).toBe('ignore');
    expect(decideRestore(p, { pathname: '/other', hash: '', y: 0 }).action).toBe('stop');
  });
  it('classifies forms', () => {
    expect(isActionForm(form({ method: 'POST', action: '/x' }))).toBe(true);
    expect(isActionForm(form({ action: '/search' }))).toBe(false);
  });
});
