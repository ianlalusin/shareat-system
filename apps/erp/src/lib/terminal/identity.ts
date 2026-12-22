/**
 * T-774 S2 - which terminal this signed-in tablet last proved to be, so a restart with no network can still open the clock after the one-hour ID token has expired.
 * ⛔ THIS GRANTS NOTHING. The saved ids only choose which mirrors to show and what a queued punch says about itself; they are never sent as proof of anything.
 * Firestore and Storage rules still judge the real token when the punch is sent.
 */
export interface TerminalIdentity {
  uid: string;
  deviceId: string;
  storeId: string;
}

const KEY = 'shareat.clock.identity.v1';

export function saveTerminalIdentity(identity: TerminalIdentity): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // storage is blocked: the next offline restart says so on screen
  }
}

/** The saved record, only when it belongs to the user who is signed in now. */
export function savedTerminalIdentity(uid: string): TerminalIdentity | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<TerminalIdentity> | null;
    return v && v.uid === uid && typeof v.deviceId === 'string' && v.deviceId && typeof v.storeId === 'string' && v.storeId ? { uid, deviceId: v.deviceId, storeId: v.storeId } : null;
  } catch {
    return null;
  }
}

export function clearTerminalIdentity(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // storage is blocked: nothing was saved either
  }
}
