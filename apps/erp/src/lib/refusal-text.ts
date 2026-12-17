/**
 * T-255 - the ONE place an error's "code:" prefix is stripped. A dependency-free leaf: no domain, db or logger import,
 * so `errorMessage()` (server) and the POS refusal notice (client bundle) share it without the client pulling in server code.
 */

/** Any leading `word:` (an action name, `authorize:`, a code) - what `errorMessage()` shows a person. */
export function stripErrorPrefix(raw: string): string {
  return raw.replace(/^[a-zA-Z][A-Za-z0-9_]*:\s*/, '');
}

/** Only an UPPER_CASE code (`POS_EVENT_REFUSED:`), so a lower-case "pos: line served" keeps its words. */
export function stripUppercaseCode(raw: string): string {
  return raw.replace(/^[A-Z0-9_]+:\s*/, '');
}
