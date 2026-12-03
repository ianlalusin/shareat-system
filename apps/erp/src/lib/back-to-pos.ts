/**
 * POS-FIX (Ian, 30 Nov 2026: "once you get to the ERP page there is no way back to the POS page") - who sees the "Back to POS" link in the ERP sidebar.
 *
 * - A request that carries a LIVE tablet cookie: a person who holds `record_sale` or `serve_pos_ticket` AT THE PAIRED STORE (the tablet's store, not any store).
 * - Any other browser: anyone who holds `record_sale`.
 * Presentation only, like every sidebar link: /pos gates itself.
 */
export function backToPosVisible(i: { pairedStoreId: string | null; storesHeld: readonly string[]; holdsRecordSale: boolean }): boolean {
  if (i.pairedStoreId) return i.storesHeld.some((id) => id.toLowerCase() === i.pairedStoreId!.toLowerCase());
  return i.holdsRecordSale;
}
