// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/data/http-member', () => ({
  historyWords: () => '',
  rewardValueText: () => '',
  untilText: () => '',
  memberApi: {
    card: async () => ({ ok: false, status: 401, reason: 'Signed out' }),
    consent: async () => ({ ok: true, value: { version: '1', text: 'Terms' } }),
    signIn: async () => ({ ok: false, status: 401, reason: 'Nope' }),
    signUp: async () => ({ ok: false, status: 400, reason: 'Nope' }),
    setPassword: async () => ({ ok: false, status: 400, reason: 'Nope' }),
  },
}));

import AccountPage from '../page';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('customer menu h1 and account tablist a11y', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('menu page renders an sr-only h1 landmark before the category tabs', () => {
    const src = readFileSync(join(import.meta.dirname, '..', '..', 'menu', 'page.tsx'), 'utf8');
    expect(src).toContain('<h1 className="sr-only">Menu</h1>');
    expect(src.indexOf('<h1 className="sr-only">Menu</h1>')).toBeLessThan(src.indexOf('role="tablist"'));
  });

  it('account tablist supports ARIA attributes and Arrow/Home/End keyboard navigation', async () => {
    await act(async () => {
      root.render(h(AccountPage));
      await Promise.resolve();
      await Promise.resolve();
    });

    const list = host.querySelector('[role="tablist"]');
    expect(list?.getAttribute('aria-label')).toBe('Account mode');
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    const [signin, signup] = tabs as [HTMLButtonElement, HTMLButtonElement];
    const panel = host.querySelector('[role="tabpanel"]');

    expect(signin.getAttribute('aria-selected')).toBe('true');
    expect(signin.tabIndex).toBe(0);
    expect(signin.getAttribute('aria-controls')).toBe('account-panel');
    expect(signup.getAttribute('aria-selected')).toBe('false');
    expect(signup.tabIndex).toBe(-1);
    expect(panel?.id).toBe('account-panel');
    expect(panel?.getAttribute('aria-labelledby')).toBe('account-tab-signin');

    const key = async (el: HTMLButtonElement, name: string) => {
      await act(async () => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      });
    };

    signin.focus();
    await key(signin, 'ArrowRight');
    expect(signup.getAttribute('aria-selected')).toBe('true');
    expect(signup.tabIndex).toBe(0);
    expect(signin.tabIndex).toBe(-1);
    expect(panel?.getAttribute('aria-labelledby')).toBe('account-tab-signup');
    expect(document.activeElement).toBe(signup);

    await key(signup, 'ArrowLeft');
    expect(signin.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(signin);

    await key(signin, 'End');
    expect(signup.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(signup);

    await key(signup, 'Home');
    expect(signin.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(signin);
  });
});
