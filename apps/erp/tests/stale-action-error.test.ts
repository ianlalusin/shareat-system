// @vitest-environment happy-dom
/**
 * A page opened before a deploy posts an old Server Action id: the error page must say the page is out of date and offer Reload, not "Something went wrong".
 * Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ErrorBoundary from '../src/app/error';
import GlobalError from '../src/app/global-error';
import { isStaleActionError, STALE_ACTION_SENTENCE } from '../src/lib/stale-action';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stale = () => new Error('Failed to find Server Action "abc123". This request might be from an older or newer deployment.\nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action');
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
const text = () => document.body.textContent ?? '';
const btn = (name: string) => Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === name);

describe('stale server action error', () => {
  it('recognises the server message, the error name, and not an ordinary error [kills: matching every error]', () => {
    expect(isStaleActionError(stale())).toBe(true);
    expect(isStaleActionError(Object.assign(new Error('x'), { name: 'UnrecognizedActionError' }))).toBe(true);
    expect(isStaleActionError(new Error('Server action not found.'))).toBe(true);
    expect(isStaleActionError(new Error('Something broke'))).toBe(false);
    expect(isStaleActionError(null)).toBe(false);
  });

  it('error.tsx: a stale action shows the reload sentence and a Reload button that reloads; no "Try again" [kills: generic sentence, no reload]', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await act(async () => root.render(createElement(ErrorBoundary as never, { error: stale(), retry: vi.fn() })));
    expect(text()).toContain(STALE_ACTION_SENTENCE);
    expect(text()).not.toContain('The page could not load');
    expect(btn('Try again')).toBeUndefined();
    await act(async () => btn('Reload')!.click());
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('error.tsx: any other error keeps the generic page [kills: always the stale page]', async () => {
    await act(async () => root.render(createElement(ErrorBoundary as never, { error: new Error('boom'), retry: vi.fn() })));
    expect(text()).toContain('Something went wrong');
    expect(btn('Try again')).toBeDefined();
    expect(text()).not.toContain(STALE_ACTION_SENTENCE);
  });

  it('global-error.tsx: a stale action shows the same sentence and Reload', async () => {
    await act(async () => root.render(createElement(GlobalError as never, { error: stale(), retry: vi.fn() })));
    expect(text()).toContain(STALE_ACTION_SENTENCE);
    expect(btn('Reload')).toBeDefined();
  });
});
