/** T-526 R3 - the words in the top bar's status pill. Pure. */

/** '45m', '1h 29m': the pill clock, also the Orders tile time seated. */
export function offlineFor(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function statusPillLabel(s: { online: boolean; sending: boolean; pending: number; offlineForMs: number; signedOut?: boolean; stuck?: boolean }): string {
  if (s.signedOut) return 'Signed out';
  // DEF-985: online, but the last send was refused and sales are waiting. Wins over "Sending…" so the pill does not flicker back to a calm word every 10 s.
  if (s.online && s.stuck) return `Not sending · ${s.pending} waiting`;
  if (s.online) return s.sending ? 'Sending…' : 'Online';
  return `Offline ${offlineFor(s.offlineForMs)}${s.pending > 0 ? ` · ${s.pending} waiting to send` : ''}`;
}

/**
 * The phone's short pill: the same states in a few characters, so the top bar stays one row at 390 wide. Offline keeps the elapsed time (T-527
 * Addendum fix 2); the waiting count is what gives way (the long pill, from sm up, still carries it).
 */
export function statusPillShort(s: { online: boolean; sending: boolean; pending: number; offlineForMs: number; signedOut?: boolean; stuck?: boolean }): string {
  if (s.signedOut) return 'Signed out';
  if (s.online && s.stuck) return 'Not sending';
  if (s.online) return s.sending ? 'Sending…' : 'Online';
  return `Offline ${offlineFor(s.offlineForMs)}`;
}
