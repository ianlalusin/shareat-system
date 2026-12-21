import type { ReactNode } from 'react';

/**
 * Hides unauthorized action controls completely (no placeholder text or refusal card).
 * Presentation only — the Server Action / domain service remains the real gate via `authorize()`.
 */
export function ActionGate({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  return allowed ? <>{children}</> : null;
}
