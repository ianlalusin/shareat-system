'use client';

/**
 * T-782: for a window with more than one form. A submit sends only its own form, so a refusal lost what was typed in the others. Their values ride
 * along as `__also_<name>`: no action reads that name (a Reject reason must never be saved as an approval note); only `keepTyping` does.
 * Without scripts nothing is added and only the sent form is kept.
 */
import { useEffect, useRef, type ReactNode } from 'react';

export function KeepSiblingForms({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    // Reading a sibling fires `formdata` again, which must add nothing.
    let busy = false;
    const add = (e: Event) => {
      if (busy) return;
      busy = true;
      try {
        for (const form of Array.from(box.querySelectorAll('form'))) {
          if (form === e.target) continue;
          for (const el of Array.from(form.elements)) {
            const c = el as HTMLInputElement;
            if (!c.name || c.name.startsWith('$') || c.disabled || /^(submit|button|reset|file)$/.test(c.type)) continue;
            if ((c.type === 'checkbox' || c.type === 'radio') && !c.checked) continue;
            (e as FormDataEvent).formData.append(`__also_${c.name}`, c.value);
          }
        }
      } finally {
        busy = false;
      }
    };
    box.addEventListener('formdata', add);
    return () => box.removeEventListener('formdata', add);
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
