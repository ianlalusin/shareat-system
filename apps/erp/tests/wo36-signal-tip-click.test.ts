// @vitest-environment happy-dom
/**
 * WO-36 batch 2: a click on the OPEN text of a SignalTip must not run the default action of the <summary> (fold the card) or the
 * <label> (jump to / tick the field) that holds it. A link inside the text still works.
 */
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SignalTip } from '../src/components/ui/SignalTip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(wrapper: 'summary' | 'label'): HTMLElement {
  const tip = h(SignalTip, {
    kind: 'note',
    label: 'Test',
    children: [h('span', { key: 'p', id: 'plain' }, 'Some long text. '), h('a', { key: 'l', id: 'lnk', href: '#x' }, 'a link')],
  });
  act(() => root.render(h(wrapper === 'summary' ? 'details' : 'div', null, h(wrapper, null, 'Title', tip))));
  const btn = host.querySelector('button[aria-label^="Note"]') as HTMLButtonElement;
  act(() => btn.click());
  return host;
}

function click(el: Element): MouseEvent {
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

describe('SignalTip open text inside a summary or a label', () => {
  it('summary: a click on the text is not a fold click', () => {
    mount('summary');
    expect(click(host.querySelector('#plain')!).defaultPrevented).toBe(true);
  });
  it('label: a click on the text does not reach the field', () => {
    mount('label');
    expect(click(host.querySelector('#plain')!).defaultPrevented).toBe(true);
  });
  it('a link inside the text keeps its default action', () => {
    mount('summary');
    expect(click(host.querySelector('#lnk')!).defaultPrevented).toBe(false);
  });
});
