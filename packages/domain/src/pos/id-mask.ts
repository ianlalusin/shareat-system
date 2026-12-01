/**
 * The ID on the SCREEN: only the last 4 characters, the rest dots. The full ID goes to paper only, from a paired tablet.
 * Pure and dependency-free: the 'use client' receipts screen imports it directly (`@shareat/domain/pos/id-mask`).
 */
export function maskIdNumber(id: string): string {
  const t = id.trim();
  return t.length === 0 ? '' : `••••${t.slice(-4)}`;
}
