/**
 * T-689 S1 - marking the control a refused save names.
 *
 * A form that saves a whole record in one go (one Edit button, one Save) can be refused for ONE field. The refusal carries the id of
 * that control (the flash `field`, T-387 S4). After the record reopens with the typed values, this marks it (`aria-invalid`, the
 * Input/Select red border reads that), points `aria-describedby` at the dialog's alert line, and returns it so the caller can focus
 * it. Typing in it, or Cancel, takes the mark off again.
 *
 * Structural types only (no `HTMLFormElement` import), so the behaviour is tested in node without a DOM.
 */
export const ERROR_MARK_ATTR = 'data-error-mark';

export interface MarkableControl {
  id: string;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
}

export interface MarkableForm {
  elements: ArrayLike<MarkableControl>;
}

function controlsOf(form: MarkableForm): MarkableControl[] {
  return Array.from(form.elements);
}

/** Marks the control whose id is `fieldId` and returns it; null when the form has no such control (nothing is marked). */
export function markErrorField(form: MarkableForm, fieldId: string, describedBy?: string): MarkableControl | null {
  clearErrorMarks(form);
  const el = controlsOf(form).find((c) => c.id === fieldId);
  if (!el) return null;
  el.setAttribute('aria-invalid', 'true');
  el.setAttribute(ERROR_MARK_ATTR, 'true');
  if (describedBy) el.setAttribute('aria-describedby', describedBy);
  return el;
}

/** Takes every mark this module put on (only those: a control that was invalid for its own reasons keeps its state). */
export function clearErrorMarks(form: MarkableForm): void {
  for (const c of controlsOf(form)) {
    if (c.getAttribute(ERROR_MARK_ATTR) !== 'true') continue;
    c.removeAttribute('aria-invalid');
    c.removeAttribute(ERROR_MARK_ATTR);
    c.removeAttribute('aria-describedby');
  }
}
