// Turns whatever a failed request threw into one plain sentence a customer can act on.
// Server messages that are already plain ("Reservation time is in the past") pass
// through; browser/parser noise ("Unexpected token '<'", "Failed to fetch") does not.

const OFFLINE = "Couldn't reach us. Check your connection and try again.";
const TECHNICAL = /unexpected token|json|<!doctype|<html|failed to fetch|networkerror|load failed|typeerror|aborterror|undefined|\bnull\b|is not a function|cannot read/i;

export function friendlyError(e: unknown, fallback: string): string {
  if (e instanceof TypeError) return OFFLINE;
  const msg = e && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message.trim() : "";
  if (!msg || msg.length > 160 || TECHNICAL.test(msg)) return fallback;
  return msg;
}

/** Show or hide a BranchContactFallback block by id. */
export function showFallbackContact(id: string, on = true): void {
  document.getElementById(id)?.classList.toggle("hidden", !on);
}

/** The block's markup, for places that build their own panel from a string. */
export function fallbackContactHtml(id: string): string {
  const el = document.getElementById(id);
  return el ? el.innerHTML : "";
}
