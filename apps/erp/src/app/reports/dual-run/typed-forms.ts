/**
 * T-767 S2b: the "Decide" window under a dual-run compare line. The record is the LINE (`kind:lineKey`, squeezed into the characters the flash cookie accepts and
 * 80 long at most), so a refusal reopens that line's window only. Shared by the action (`keepTyping`) and the page (`typedFor`).
 * Not a `'use server'` file, so the page and the action can import one definition.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const DUAL_RUN_DISPOSITION = defineTypedForm({
  form: 'reports.dualRunDisposition',
  fields: ['class', 'ref', 'note'],
});

/** The typed-slot record of one compare line. */
export const dispositionRecord = (kind: string, lineKey: string): string => `${kind}:${lineKey}`.replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 80);
