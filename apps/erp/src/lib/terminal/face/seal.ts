/**
 * The tablet's side of sealing an offline face punch (T-659 S4, BOSS H2). The pure crypto is `@shareat/core/face-seal` (WebCrypto, the same code the server opens it with); this file
 * only caches the server's PUBLIC key so a tablet that is offline right now can still seal a punch. The key is fetched while online (`online.ts`) and kept in `localStorage`: a public
 * key is not a secret, and losing it only means the tablet fetches it again.
 *
 * ⛔ If there is no cached key, or WebCrypto fails, the punch is NOT parked in the clear to be "sent later": the caller tells the person to ask a manager. A clear passcode or embedding
 * in IndexedDB or a Firestore document is exactly what this ruling closed.
 */
import { sealSecrets, type SealBinding } from '@shareat/core/face-seal';

const KEY_STORAGE = 'shareat.clock.face-seal-key.v1';

export function cachedSealKey(storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): string | null {
  try {
    return storage?.getItem(KEY_STORAGE) ?? null;
  } catch {
    return null;
  }
}

export function cacheSealKey(publicKey: string, storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): void {
  try {
    storage?.setItem(KEY_STORAGE, publicKey);
  } catch {
    // A full or blocked store only means the key is fetched again next time.
  }
}

/** What the sealed blob carries: everything a thief of the tablet or the inbox must not be able to read or replay. */
export interface FaceSecrets {
  facePasscode: string;
  overridePasscode?: string;
  /** T-761: the claimed Employee ID and the manager's own, sealed with the PINs. */
  employeeId?: string;
  overrideEmployeeId?: string;
  /** T-761: the punch's own id, in/out intent and device time, repeated INSIDE the seal so the server can refuse a blob re-filed under another event, flipped in/out or moved in time. */
  sealedClientPunchId?: string;
  sealedIntent?: string;
  sealedOccurredAt?: number;
  faceEmbedding?: number[];
  faceQuality?: number;
  challengeKind?: string;
  challengeNonce?: string;
  challengeStartedAt?: number;
  challengeCompletedAt?: number;
}

/** Seal the secrets for `binding`. Returns null when there is no key or sealing failed: the caller must refuse to park the punch. */
export async function sealFaceSecrets(binding: SealBinding, secrets: FaceSecrets, publicKey: string | null = cachedSealKey()): Promise<string | null> {
  if (!publicKey) return null;
  try {
    // Embedding rounded to 5 decimals: the match does not care, and it keeps the blob small enough for a Firestore document.
    const rounded = secrets.faceEmbedding ? { ...secrets, faceEmbedding: secrets.faceEmbedding.map((x) => Math.round(x * 1e5) / 1e5) } : secrets;
    return await sealSecrets(publicKey, binding, rounded);
  } catch {
    return null;
  }
}
