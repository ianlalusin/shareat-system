// @vitest-environment happy-dom
import { createElement, act, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useSheetA11y } from '@/lib/use-sheet-a11y';

/** Escape closes a modal sheet, focus moves in, Tab wraps inside, and focus goes back to the opener (the Call staff / Add griller / item sheets). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Sheet({ onClose }: { onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useSheetA11y(ref, onClose);
  return createPortal(
    createElement('div', { ref, role: 'dialog', 'aria-modal': 'true', id: 'sheet' },
      createElement('input', { id: 'first', type: 'radio' }),
      createElement('button', { id: 'cancel' }, 'Cancel'),
      createElement('button', { id: 'last' }, 'Call'),
    ),
    document.body,
  );
}
function Host(): ReactNode {
  const [open, setOpen] = useState(false);
  return createElement('div', null,
    createElement('button', { id: 'opener', onClick: () => setOpen(true) }, 'Call staff'),
    open ? createElement(Sheet, { onClose: () => setOpen(false) }) : null,
  );
}

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});
async function openSheet() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Host)));
  const opener = document.getElementById('opener') as HTMLButtonElement;
  opener.focus();
  await act(async () => opener.click());
  return opener;
}
const press = (key: string, shiftKey = false) => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })));

describe('useSheetA11y', () => {
  it('moves focus into the sheet on open [kills: focus left behind the dim layer]', async () => {
    await openSheet();
    expect(document.activeElement?.id).toBe('first');
  });
  it('closes on Escape [kills: no Escape handler]', async () => {
    await openSheet();
    await press('Escape');
    expect(document.getElementById('sheet')).toBeNull();
  });
  it('wraps Tab forward from the last control and Shift+Tab back from the first [kills: focus escapes the sheet]', async () => {
    await openSheet();
    (document.getElementById('last') as HTMLElement).focus();
    await press('Tab');
    expect(document.activeElement?.id).toBe('first');
    await press('Tab', true);
    expect(document.activeElement?.id).toBe('last');
  });
  it('returns focus to the opener on close [kills: focus lost to <body>]', async () => {
    const opener = await openSheet();
    await press('Escape');
    expect(document.activeElement).toBe(opener);
  });
});
