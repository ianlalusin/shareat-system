/**
 * T-663 S-16 - why the POS store list is missing, as a reason word plus one sentence for the screen.
 * 'not_configured' (no URL/key set), 'refused' (POS answered 401/403: wrong key), 'unreachable' (everything else).
 */
export type PosStoreListReason = 'not_configured' | 'refused' | 'unreachable';

export const POS_STORE_LIST_SENTENCES: Record<PosStoreListReason, string> = {
  not_configured: "POS isn't connected to this system yet, so its stores can't be listed. Enter the POS store's id and name below; ask whoever set up POS if you don't have them.",
  refused: "POS refused this system's link key, so its stores can't be listed. Ask the office to check the POS link key. You can still enter the POS store's id and name below.",
  unreachable: "POS couldn't be reached just now, so its stores can't be listed. Try again in a minute, or enter the POS store's id and name below.",
};

/** Reads the reason off the typed POS errors by name and kind, so this file imports nothing server-only. */
export function posStoreListReasonOf(err: unknown): PosStoreListReason {
  const e = err as { name?: unknown; kind?: unknown } | null;
  if (e?.name === 'PosNotConfiguredError') return 'not_configured';
  if (e?.name === 'PosUnreachableError' && e.kind === 'refused') return 'refused';
  return 'unreachable';
}
