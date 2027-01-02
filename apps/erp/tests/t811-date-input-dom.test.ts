// @vitest-environment happy-dom
import { createElement, act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Input } from '@/components/ui/Input';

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

describe('T-811 S1 - Input type="date" (DateInput)', () => {
  it('keeps Input.tsx without "use client"', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'ui', 'Input.tsx'), 'utf8');
    expect(src).not.toMatch(/^\s*['"]use client['"]/m);
  });

  it('shows YYYY-MM-DD as mm/dd/yyyy and sends YYYY-MM-DD in the hidden form input', async () => {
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
          createElement(Input, { type: 'date', name: 'dueDate', defaultValue: '2027-01-02' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const hidden = host.querySelector<HTMLInputElement>('input[type="hidden"][name="dueDate"]')!;
    expect(text).toBeTruthy();
    expect(text.placeholder).toBe('mm/dd/yyyy');
    expect(text.value).toBe('01/02/2027');
    expect(hidden.value).toBe('2027-01-02');

    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.get('dueDate')).toBe('2027-01-02');
  });

  it('converts typed 1/2/2027 to 01/02/2027 on blur and sends 2027-01-02', async () => {
    const onChange = vi.fn();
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
          createElement(Input, { type: 'date', name: 'd', onChange: (e) => onChange(e.target.value) }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    await setInputValue(text, '1/2/2027');
    await act(async () => {
      text.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      text.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(text.value).toBe('01/02/2027');
    expect(onChange).toHaveBeenCalledWith('2027-01-02');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual(['2027-01-02']);
  });

  it('blocks submit on wrong text, marks invalid, shows exact error, and keeps the text', async () => {
    const submitted = vi.fn((e: Event) => e.preventDefault());
    await act(async () =>
      root.render(
        createElement(
          'form',
          { onSubmit: submitted },
          createElement(Input, { type: 'date', name: 'd' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    await setInputValue(text, '13/1/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).not.toHaveBeenCalled();
    expect(text.value).toBe('13/1/2027');
    expect(text.getAttribute('aria-invalid')).toBe('true');
    expect(host.textContent).toContain('Use mm/dd/yyyy, for example 01/02/2027');
  });

  it('converts on Enter before submit and sends YYYY-MM-DD', async () => {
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
          createElement(Input, { type: 'date', name: 'd' }),
          createElement('button', { type: 'submit' }, 'Save'),
        ),
      ),
    );
    const text = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    await setInputValue(text, '1/2/27');
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(text.value).toBe('01/02/2027');
    expect(host.querySelector<HTMLInputElement>('input[type="hidden"][name="d"]')!.value).toBe('2027-01-02');
  });

  it('enforces min and max bounds and keeps optional empty valid', async () => {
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
    // Empty optional box is allowed
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual(['']);

    // Out of range blocks submit
    await setInputValue(text, '01/05/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toHaveLength(1);
    expect(text.getAttribute('aria-invalid')).toBe('true');

    // In range submits
    await setInputValue(text, '01/15/2027');
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(submitted).toEqual(['', '2027-01-15']);
  });

  it('syncs controlled value and native calendar picker changes', async () => {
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
    const picker = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(text.value).toBe('03/04/2027');
    await setInputValue(picker, '2027-05-06');
    expect(text.value).toBe('05/06/2027');
    expect(host.querySelector('output')!.textContent).toBe('2027-05-06');
  });
});
