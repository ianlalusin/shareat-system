// @vitest-environment happy-dom
import { createElement, act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Input } from '@/components/ui/Input';
import { NumericEntryBehaviour } from '@/components/forms/NumericEntry';
import { EditableRecord, formChangedNames, runEditableAction } from '@/components/forms/EditableRecord';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const setInputValue = async (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

const blur = async (el: HTMLInputElement) => {
  await act(async () => {
    el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
};

describe('T-811 S1 Round 2 - Input type="date" (DateInput)', () => {
  it('keeps the slashes inside the whole app, where NumericEntry cleans every number box [kills: 1/2/2027 becomes 122027]', async () => {
    await act(async () => root.render(createElement('div', null, createElement(NumericEntryBehaviour), createElement(Input, { type: 'date', name: 'd' }))));
    const box = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      box.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, '1/2/2027');
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '7' }));
    });
    expect(box.value).toBe('1/2/2027');
    await act(async () => box.blur());
    expect([box.value, host.querySelector<HTMLInputElement>('input[type="date"]')!.value]).toEqual(['01/02/2027', '2027-01-02']);
  });

  it('keeps Input.tsx without "use client"', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'ui', 'Input.tsx'), 'utf8');
    expect(src).not.toMatch(/^\s*['"]use client['"]/m);
  });

  it('uses a visually hidden native date input (no type="hidden") and puts label id on the text box', async () => {
    const submitted: FormData[] = [];
    await act(async () =>
      root.render(
        createElement(
          'form',
          {
            onSubmit: (e: Event) => {
              e.preventDefault();
              submitted.push(new FormData(e.currentTarget as HTMLFormElement));
            },
          },
          createElement(Input, { id: 'due-id', type: 'date', name: 'dueDate', defaultValue: '2027-01-02' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    expect(host.querySelector('input[type="hidden"]')).toBeNull();
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const native = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(text.id).toBe('due-id');
    expect(text.getAttribute('name')).toBeNull();
    expect(native.getAttribute('name')).toBe('dueDate');
    expect(native.value).toBe('2027-01-02');
    expect(text.value).toBe('01/02/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted[0]!.get('dueDate')).toBe('2027-01-02');
  });

  it('in a real EditableRecord: change a date, form counts as changed and sends YYYY-MM-DD; after refusal typed date is back', async () => {
    const sent: FormData[] = [];
    const action = async (fd: FormData) => {
      sent.push(fd);
    };
    await act(async () =>
      root.render(
        createElement(
          EditableRecord,
          {
            action,
            label: 'Lease',
            hidden: { id: 'r1' },
            typed: null, children: null,
          },
          createElement(Input, { type: 'date', name: 'startDate', defaultValue: '2027-01-02' }),
        ),
      ),
    );
    const editBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === 'Edit Lease')!;
    await act(async () => editBtn.click());
    const form = host.querySelector('form')!;
    const text = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(formChangedNames(form)).toEqual([]);

    await setInputValue(text, '02/03/2027');
    await blur(text);
    const changed = formChangedNames(form);
    expect(changed).toEqual(['startDate']);

    await runEditableAction(action, new FormData(form), () => undefined, changed);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.get('startDate')).toBe('2027-02-03');
    expect(sent[0]!.get('__changed')).toBe('startDate');

    // Reopen after a refusal with typed view
    await act(async () =>
      root.render(
        createElement(
          EditableRecord,
          {
            action,
            label: 'Lease',
            hidden: { id: 'r1' },
            typed: { kind: 'typed', fields: { startDate: '2027-04-05' }, hint: undefined }, children: null,
          },
          createElement(Input, { type: 'date', name: 'startDate', defaultValue: '2027-01-02' }),
        ),
      ),
    );
    const reopenedText = host.querySelector<HTMLInputElement>('form input[type="text"]')!;
    const reopenedNative = host.querySelector<HTMLInputElement>('form input[type="date"]')!;
    expect(reopenedNative.value).toBe('2027-04-05');
    expect(reopenedText.value).toBe('04/05/2027');
  });

  it('controlled box: typing 1/2/2027 one letter at a time never rewrites text and parent never sees 2020', async () => {
    const seen: string[] = [];
    function Controlled() {
      const [val, setVal] = useState('');
      return createElement(
        'div',
        null,
        createElement(Input, {
          type: 'date',
          name: 'c',
          value: val,
          onChange: (e) => {
            seen.push(e.target.value);
            setVal(e.target.value);
          },
        }),
        createElement('output', null, val),
      );
    }
    await act(async () => root.render(createElement(Controlled)));
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    let typed = '';
    for (const ch of '1/2/2027') {
      typed += ch;
      await setInputValue(text, typed);
      expect(text.value).toBe(typed);
    }
    expect(seen.some((v) => v.startsWith('2020'))).toBe(false);
    expect(host.querySelector('output')!.textContent).toBe('2027-01-02');
    await blur(text);
    expect(text.value).toBe('01/02/2027');
  });

  it('controlled box: replacing a good date with 13/45/2027 sets parent to "" and keeps the text', async () => {
    function Controlled() {
      const [val, setVal] = useState('2027-01-02');
      return createElement(
        'div',
        null,
        createElement(Input, { type: 'date', name: 'c', value: val, onChange: (e) => setVal(e.target.value) }),
        createElement('output', null, val),
      );
    }
    await act(async () => root.render(createElement(Controlled)));
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(text.value).toBe('01/02/2027');
    await setInputValue(text, '13/45/2027');
    expect(host.querySelector('output')!.textContent).toBe('');
    expect(text.value).toBe('13/45/2027');
    // No red message before leaving the box
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await blur(text);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Use mm/dd/yyyy, for example 01/02/2027');
  });

  it('form.reset() brings back the first date in the text', async () => {
    await act(async () =>
      root.render(
        createElement(
          'form',
          null,
          createElement(Input, { type: 'date', name: 'd', defaultValue: '2027-01-02' }),
        ),
      ),
    );
    const form = host.querySelector('form')!;
    const text = form.querySelector<HTMLInputElement>('input[type="text"]')!;
    await setInputValue(text, '03/04/2027');
    expect(text.value).toBe('03/04/2027');
    await act(async () => {
      form.reset();
      await Promise.resolve();
    });
    expect(text.value).toBe('01/02/2027');
  });

  it('follows a date the page itself changed, unless the person typed in the box [kills: an old date beside a new report]', async () => {
    const page = (d: string) => createElement('form', null, createElement(Input, { type: 'date', name: 'from', defaultValue: d }));
    const show = (d: string) => act(async () => root.render(page(d)));
    await show('2027-01-02');
    host.querySelector<HTMLInputElement>('input[type="date"]')!.value = '2026-12-01'; // the browser moves an untouched native box to its new default, without an event
    await show('2026-12-01');
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const native = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect([text.value, native.value]).toEqual(['12/01/2026', '2026-12-01']);
    await setInputValue(text, '3/4/2027');
    await show('2026-11-01');
    expect([text.value, native.value]).toEqual(['3/4/2027', '2027-03-04']);
  });

  it('a switched-off fieldset and a button that skips the checks do not stop the form', async () => {
    let sent = 0;
    const onSubmit = (e: Event) => {
      e.preventDefault();
      sent += 1;
    };
    const form = (off: boolean) =>
      act(async () =>
        root.render(
          createElement('form', { onSubmit, noValidate: true }, createElement('fieldset', { disabled: off }, createElement(Input, { type: 'date', name: 'd', required: true })), createElement('button', { type: 'submit' }, 'Save'), createElement('button', { type: 'submit', formNoValidate: true }, 'Preview')),
        ),
      );
    const press = (word: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === word)!.click());
    await form(false);
    await press('Save');
    expect(sent, 'an empty required date still stops Save').toBe(0);
    await press('Preview');
    expect(sent).toBe(1);
    await form(true);
    await press('Save');
    expect(sent).toBe(2);
  });

  it('a <form> with two boxes of the same name sends both dates', async () => {
    const submitted: FormData[] = [];
    await act(async () =>
      root.render(
        createElement(
          'form',
          {
            onSubmit: (e: Event) => {
              e.preventDefault();
              submitted.push(new FormData(e.currentTarget as HTMLFormElement));
            },
          },
          createElement(Input, { type: 'date', name: 'day', defaultValue: '2027-01-02' }),
          createElement(Input, { type: 'date', name: 'day', defaultValue: '2027-03-04' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.getAll('day')).toEqual(['2027-01-02', '2027-03-04']);
  });

  it('picking in the calendar updates the text', async () => {
    function Controlled() {
      const [val, setVal] = useState('2027-03-04');
      return createElement(
        'div',
        null,
        createElement(Input, { type: 'date', name: 'c', value: val, onChange: (e) => setVal(e.target.value) }),
        createElement('output', null, val),
      );
    }
    await act(async () => root.render(createElement(Controlled)));
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const native = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(text.value).toBe('03/04/2027');
    await setInputValue(native, '2027-05-06');
    expect(text.value).toBe('05/06/2027');
    expect(host.querySelector('output')!.textContent).toBe('2027-05-06');
  });

  it('blocks submit on wrong text, converts 2-digit year on Enter, and enforces min/max', async () => {
    const submitted: string[] = [];
    await act(async () =>
      root.render(
        createElement(
          'form',
          {
            onSubmit: (e: Event) => {
              e.preventDefault();
              submitted.push(String(new FormData(e.currentTarget as HTMLFormElement).get('d')));
            },
          },
          createElement(Input, { type: 'date', name: 'd', min: '2027-01-10', max: '2027-01-20' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const native = host.querySelector<HTMLInputElement>('input[type="date"]')!;

    // Wrong text blocks submit
    await setInputValue(text, '13/1/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual([]);
    expect(text.value).toBe('13/1/2027');
    expect(text.getAttribute('aria-invalid')).toBe('true');
    expect(host.textContent).toContain('Use mm/dd/yyyy, for example 01/02/2027');

    // Out of range blocks submit
    await setInputValue(text, '01/05/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual([]);
    expect(text.getAttribute('aria-invalid')).toBe('true');

    // 2-digit year converts on Enter
    await setInputValue(text, '1/15/27');
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(text.value).toBe('01/15/2027');
    expect(native.value).toBe('2027-01-15');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual(['2027-01-15']);
  });
});
