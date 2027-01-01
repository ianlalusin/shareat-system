// @vitest-environment happy-dom
/**
 * T-783: the number boxes in a real DOM - saved as the person goes, in order, never lost, and Save all waits for them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CountList, type CountListProps, type CountListRow } from '../src/components/stock-count/CountList';
import { SaveAll, type BlanksAnswer } from '../src/components/stock-count/SaveAll';
import { NumericEntryBehaviour } from '../src/components/forms/NumericEntry';
import { actionFailureSentence, OFFLINE_SENTENCE, SERVER_FAILED_SENTENCE } from '../src/lib/action-failure';
import type { SaveResult } from '../src/components/stock-count/draft-row';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let counts = 0;
let scope = '';
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  scope = `count:${++counts}`;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

const render = (node: ReactNode) => act(async () => root.render(h('div', null, h(NumericEntryBehaviour), node)));

type Send = CountListProps['send'];
const row = (itemId: string, name: string, values: string[] = ['']): CountListRow => ({ itemId, name, unit: 'kg', values });
const list = (rows: CountListRow[], send: Send, over: Partial<CountListProps> = {}) =>
  h(CountList, { scope, roomId: 'r1', roomName: 'Kitchen', rows, readAt: 1, withCost: false, mode: 'edit', send, ...over });

const box = (name: string) => host.querySelector<HTMLInputElement>(`input[aria-label="Quantity (kg) of ${name}"]`)!;
const typeIn = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const leave = (el: HTMLInputElement) =>
  act(async () => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const text = () => host.textContent ?? '';
const button = (label: string, within: ParentNode = host) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
const click = (el: HTMLElement) =>
  act(async () => {
    el.click();
  });

/** A server that answers when the test says so. */
function held() {
  const calls: { values: readonly string[]; answer: (r: SaveResult) => void }[] = [];
  const send: Send = (_item, values) => new Promise<SaveResult>((answer) => calls.push({ values, answer }));
  return { calls, send };
}

describe('T-783 a box saves by itself', () => {
  it('after about a second of no typing, or on leaving; Saving then Saved; the count follows', async () => {
    const s = held();
    await render(list([row('a', 'Pork'), row('b', 'Beef')], s.send));
    expect(text()).toContain('Counted 0 of 2');
    await typeIn(box('Pork'), '5');
    await wait(900);
    expect(s.calls).toHaveLength(0);
    await wait(200);
    expect(s.calls.map((c) => c.values)).toEqual([['5']]);
    expect(text()).toContain('Saving');
    await act(async () => s.calls[0]!.answer({ ok: true, at: 2 }));
    expect(text()).toContain('Saved');
    expect(text()).toContain('Counted 1 of 2');
    await typeIn(box('Beef'), '0');
    await leave(box('Beef'));
    expect(s.calls[1]!.values).toEqual(['0']);
  });

  it('a slow old answer never overwrites a newer number: one save at a time, the last one sends the latest', async () => {
    const s = held();
    await render(list([row('a', 'Pork')], s.send));
    await typeIn(box('Pork'), '1');
    await leave(box('Pork'));
    await typeIn(box('Pork'), '12');
    await leave(box('Pork'));
    expect(s.calls, 'the newer number waits for the older save').toHaveLength(1);
    await act(async () => s.calls[0]!.answer({ ok: true, at: 2 }));
    expect(box('Pork').value).toBe('12');
    expect(s.calls.map((c) => c.values[0])).toEqual(['1', '12']);
    await act(async () => s.calls[1]!.answer({ ok: true, at: 3 }));
    expect(box('Pork').value).toBe('12');
  });

  it('a failed save keeps the typing and says why; it is tried again when the person edits', async () => {
    const send = vi.fn<Send>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ok: true, at: 2 });
    await render(list([row('a', 'Pork')], send));
    await typeIn(box('Pork'), '7');
    await leave(box('Pork'));
    expect(box('Pork').value).toBe('7');
    expect(text()).toContain(SERVER_FAILED_SENTENCE);
    await leave(box('Pork'));
    await wait(5000);
    expect(send, 'no retry loop').toHaveBeenCalledTimes(1);
    await typeIn(box('Pork'), '8');
    await leave(box('Pork'));
    expect(send).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain(SERVER_FAILED_SENTENCE);
  });

  it('blames the internet only when the device is offline', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(actionFailureSentence(new Error('x'))).toBe(OFFLINE_SENTENCE);
    onLine.mockReturnValue(true);
    expect(actionFailureSentence(new Error('x'))).toBe(SERVER_FAILED_SENTENCE);
    onLine.mockRestore();
  });

  it('the thousands comma the app adds on focus is not a change, and is not sent', async () => {
    const send = vi.fn<Send>().mockResolvedValue({ ok: true, at: 2 });
    await render(list([row('a', 'Pork', ['1250.000'])], send));
    await act(async () => box('Pork').focus());
    expect(box('Pork').value).toBe('1,250.000');
    await leave(box('Pork'));
    await wait(1100);
    expect(send).not.toHaveBeenCalled();
    await typeIn(box('Pork'), '1,300');
    await leave(box('Pork'));
    expect(send.mock.calls[0]![1]).toEqual(['1300']);
  });

  it('a lost answer: typing the old number back still sends it', async () => {
    const send = vi.fn<Send>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ok: true, at: 2 });
    await render(list([row('a', 'Pork', ['3'])], send));
    await typeIn(box('Pork'), '9');
    await leave(box('Pork'));
    await typeIn(box('Pork'), '3');
    await leave(box('Pork'));
    expect(send.mock.calls.map((c) => c[1])).toEqual([['9'], ['3']]);
    expect(send.mock.calls[1]![2], 'the server may hold 9: everything counts as changed').toEqual([true]);
  });

  it('typed back while a refused save is in the air: no endless Saving', async () => {
    const s = held();
    await render(list([row('a', 'Pork', ['3'])], s.send));
    await typeIn(box('Pork'), '9');
    await leave(box('Pork'));
    await typeIn(box('Pork'), '3');
    await act(async () => s.calls[0]!.answer({ ok: false, reason: 'No.' }));
    expect(text()).not.toContain('Saving');
    expect(s.calls).toHaveLength(1);
  });

  it('a deleted line keeps the typed cost in its box and says a quantity is needed; the retyped quantity takes the cost with it', async () => {
    const send = vi
      .fn<Send>()
      .mockResolvedValueOnce({ ok: true, at: 2, emptied: [1] })
      .mockResolvedValueOnce({ ok: false, reason: 'Type the quantity too.' })
      .mockResolvedValue({ ok: true, at: 3 });
    await render(list([row('a', 'Pork', ['2', '100'])], send, { withCost: true }));
    await typeIn(box('Pork'), '');
    await leave(box('Pork'));
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Cost per kg of Pork"]')!.value).toBe('100');
    expect(text()).toContain('Type the quantity too.');
    await typeIn(box('Pork'), '5');
    await leave(box('Pork'));
    expect(send.mock.calls[2]![1]).toEqual(['5', '100']);
    expect(send.mock.calls[2]![2]).toEqual([true, true]);
  });

  it('once locked, a box shows what the server holds, not typing that was never saved', async () => {
    const send = vi.fn<Send>().mockResolvedValue({ ok: false, reason: 'Locked.' });
    await render(list([row('a', 'Pork', ['1.000'])], send));
    await typeIn(box('Pork'), '7');
    await leave(box('Pork'));
    await render(list([row('a', 'Pork', ['1.000'])], send, { mode: 'locked', readAt: 5 }));
    expect(box('Pork').value).toBe('1.000');
    expect(text()).not.toContain('Locked.');
  });

  it('a failed save survives a room change, and a newer page read does not replace it', async () => {
    const send = vi.fn<Send>().mockResolvedValue({ ok: false, reason: 'That room is closed.' });
    await render(list([row('a', 'Pork')], send));
    await typeIn(box('Pork'), '7');
    await leave(box('Pork'));
    await render(null);
    await render(list([row('a', 'Pork', ['3.000'])], send, { readAt: Date.now() + 1000 }));
    expect(box('Pork').value).toBe('7');
    expect(text()).toContain('That room is closed.');
  });

  it('a clean box takes what a newer page read holds', async () => {
    const send = vi.fn<Send>();
    await render(list([row('a', 'Pork', ['1.000'])], send));
    await render(list([row('a', 'Pork', ['9.000'])], send, { readAt: 5 }));
    expect(box('Pork').value).toBe('9.000');
  });

  it('search and Blank only filter in the browser and keep the typing; Enter goes to the next shown box', async () => {
    const s = held();
    await render(list([row('a', 'Pork'), row('b', 'Beef'), row('c', 'Salt', ['2.000'])], s.send));
    await typeIn(box('Pork'), '4');
    const shown = () => [...host.querySelectorAll('li[data-count-row]')].filter((li) => !li.hasAttribute('hidden')).map((li) => li.querySelector('[data-count-name]')!.textContent);
    await typeIn(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'bee');
    expect(shown()).toEqual(['Beef']);
    await typeIn(host.querySelector<HTMLInputElement>('input[type="search"]')!, '');
    expect(box('Pork').value).toBe('4');
    await click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    expect(shown(), 'Salt is counted; Pork is not saved yet, so it is still blank').toEqual(['Pork', 'Beef']);
    await act(async () => box('Pork').focus());
    await act(async () => {
      box('Pork').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(document.activeElement).toBe(box('Beef'));
  });

  it('locked boxes are read-only', async () => {
    await render(list([row('a', 'Pork', ['1.000'])], vi.fn<Send>(), { mode: 'locked' }));
    expect(box('Pork').readOnly).toBe(true);
  });
});

describe('T-783 Save all', () => {
  const withButton = (send: Send, preview: () => Promise<BlanksAnswer>, commit: (keys: string[]) => Promise<BlanksAnswer>) =>
    list([row('a', 'Pork'), row('b', 'Beef')], send, {
      actions: h(SaveAll, { scope, preview, commit, children: 'This locks the count.' }),
    });

  it('waits for a pending save, then lists the blanks and sends the confirmed list', async () => {
    const s = held();
    const preview = vi.fn(async (): Promise<BlanksAnswer> => ({ ok: true, counted: 1, blanks: [{ key: 'b', label: 'Beef' }] }));
    const commit = vi.fn(async (): Promise<BlanksAnswer> => ({ ok: true }));
    await render(withButton(s.send, preview, commit));
    await typeIn(box('Pork'), '5');
    await click(button('Save all'));
    expect(s.calls).toHaveLength(1);
    expect(preview, 'nothing is asked while a box is still saving').not.toHaveBeenCalled();
    await act(async () => s.calls[0]!.answer({ ok: true, at: 2 }));
    expect(preview).toHaveBeenCalledTimes(1);
    const dialog = host.querySelector('dialog')!;
    expect(dialog.textContent).toContain('1 counted.');
    expect(dialog.querySelector('ul[aria-label="Saved as 0"]')!.textContent).toBe('Beef');
    await click(button('Save all', dialog));
    expect(commit).toHaveBeenCalledWith(['b']);
  });

  it('stops at a box that still fails, and names it', async () => {
    const preview = vi.fn();
    await render(withButton(vi.fn<Send>().mockResolvedValue({ ok: false, reason: 'No.' }), preview, vi.fn()));
    await typeIn(box('Pork'), '5');
    await click(button('Save all'));
    expect(preview).not.toHaveBeenCalled();
    expect(text()).toContain('Not saved yet: Pork (Kitchen).');
  });

  it('a changed list is shown again with the reason, and the new list is what gets confirmed', async () => {
    const preview = vi.fn(async (): Promise<BlanksAnswer> => ({ ok: true, counted: 0, blanks: [] }));
    const commit = vi
      .fn<(keys: string[]) => Promise<BlanksAnswer>>()
      .mockResolvedValueOnce({ ok: false, reason: 'The list of blank items changed. Check it again.', counted: 0, blanks: [{ key: 'a', label: 'Pork' }] })
      .mockResolvedValue({ ok: true });
    await render(withButton(vi.fn<Send>(), preview, commit));
    await click(button('Save all'));
    const dialog = host.querySelector('dialog')!;
    await click(button('Save all', dialog));
    expect(dialog.textContent).toContain('list of blank items changed');
    expect(dialog.textContent).toContain('Pork');
    await click(button('Save all', dialog));
    expect(commit).toHaveBeenLastCalledWith(['a']);
  });
});

describe('T-783 Blank only follows the count', () => {
  const shown = () => [...host.querySelectorAll('li[data-count-row]')].filter((li) => !li.hasAttribute('hidden')).map((li) => li.querySelector('[data-count-name]')!.textContent);
  const blankOnly = () => click(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  const search = (value: string) => typeIn(host.querySelector<HTMLInputElement>('input[type="search"]')!, value);
  const focus = (el: HTMLElement) => act(async () => el.focus());
  const blur = (el: HTMLElement) => act(async () => el.blur());
  const saves = () => vi.fn<Send>().mockResolvedValue({ ok: true, at: 2 });
  const enter = async (el: HTMLInputElement, value: string) => {
    await focus(el);
    await typeIn(el, value);
    await blur(el);
  };

  it('a row leaves the list by itself once it is saved and the person has left it', async () => {
    await render(list([row('a', 'Pork'), row('b', 'Beef')], saves()));
    await blankOnly();
    await enter(box('Pork'), '5');
    expect(shown()).toEqual(['Beef']);
  });

  it('stays while the cursor is in it, after the timer saved; more typing goes into the same box', async () => {
    const send = saves();
    await render(list([row('a', 'Pork'), row('b', 'Beef')], send));
    await blankOnly();
    await focus(box('Pork'));
    await typeIn(box('Pork'), '12');
    await wait(1100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(['Pork', 'Beef']);
    await typeIn(box('Pork'), '12.5');
    await blur(box('Pork'));
    expect(send.mock.calls[1]![1]).toEqual(['12.5']);
    expect(shown()).toEqual(['Beef']);
  });

  it('stays while its save is in the air and when the save is refused', async () => {
    const s = held();
    await render(list([row('a', 'Pork'), row('b', 'Beef')], s.send));
    await blankOnly();
    await enter(box('Pork'), '5');
    expect(shown()).toEqual(['Pork', 'Beef']);
    await act(async () => s.calls[0]!.answer({ ok: false, reason: 'No.' }));
    await enter(box('Beef'), '2');
    await act(async () => s.calls[1]!.answer({ ok: true, at: 2 }));
    expect(shown(), 'Beef saved and left; Pork was refused').toEqual(['Pork']);
  });

  it('moving from Qty to Cost never hides the row', async () => {
    await render(list([row('a', 'Pork', ['', ''])], saves(), { withCost: true }));
    await blankOnly();
    await focus(box('Pork'));
    await typeIn(box('Pork'), '3');
    await wait(1100);
    const cost = host.querySelector<HTMLInputElement>('input[aria-label="Cost per kg of Pork"]')!;
    await focus(cost);
    expect(shown()).toEqual(['Pork']);
    await blur(cost);
    expect(shown()).toEqual([]);
  });

  it('a count cleared back to blank comes back', async () => {
    await render(list([row('a', 'Pork', ['2.000'])], saves()));
    await blankOnly();
    expect(shown()).toEqual([]);
    await search('pork');
    await enter(box('Pork'), '');
    await search('');
    expect(shown()).toEqual(['Pork']);
  });

  it('search finds a counted item with Blank only on, it can be corrected, and clearing the search hides it again', async () => {
    const send = saves();
    await render(list([row('a', 'Pork'), row('c', 'Salt', ['2.000'])], send));
    await blankOnly();
    await search('sal');
    expect(shown()).toEqual(['Salt']);
    await enter(box('Salt'), '3');
    expect(send.mock.calls[0]![1]).toEqual(['3']);
    expect(shown(), 'nothing hides while searching').toEqual(['Salt']);
    await search('');
    expect(shown()).toEqual(['Pork']);
  });

  it('when the last one is counted it says so', async () => {
    await render(list([row('a', 'Pork')], saves()));
    await blankOnly();
    expect(text()).not.toContain('Every item is counted.');
    await enter(box('Pork'), '1');
    expect(text()).toContain('Every item is counted.');
    expect(text()).not.toContain('No items match.');
    await search('zzz');
    expect(text()).toContain('No items match.');
  });
});
