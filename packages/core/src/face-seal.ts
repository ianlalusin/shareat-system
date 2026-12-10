/**
 * Sealing a face punch's secrets for the road (T-659 S4, BOSS ruling H2). ISOMORPHIC: it uses only WebCrypto (`globalThis.crypto.subtle`), which the clock tablet's browser and
 * the Node server both provide, so the tablet and the server run the SAME code and a test round-trips it without a browser.
 *
 * WHY. A face punch carries the staff passcode, a manager's passcode (an override) and the selfie's embedding. Online they go straight to a server route over TLS; but a tablet
 * that is offline must park the punch until it syncs, and where it parks it (IndexedDB on the tablet, then a Firestore inbox document) is NOT a place a clear passcode or a
 * biometric may sit: anyone who can read the inbox, or a stolen tablet's browser profile, could replay or harvest them. So offline, the tablet SEALS the secrets to a server public key and
 * stores only ciphertext. Only the server holds the private key.
 *
 * HOW (hybrid, because RSA-OAEP alone cannot carry a 1024-float embedding): a fresh AES-256-GCM key encrypts the JSON; that key is wrapped with RSA-OAEP (SHA-256). BOTH layers are
 * bound to the punch: the AES-GCM additional data AND the RSA-OAEP label are the same string, \`clientPunchId|deviceId|occurredAt\`. A sealed blob moved onto another punch, another
 * tablet or another time therefore fails to open (the tag check fails): it cannot be replayed under a new identity.
 * Wire shape: a JSON string \`{"v":1,"k":"<base64 wrapped key>","iv":"<base64>","c":"<base64 ciphertext+tag>"}\`.
 *
 * ⛔ The private key never reaches a device or a client bundle. This module's \`openSealed\` is imported by the server only (a guard test scans \`apps/erp/src/lib/terminal\` and the
 * clock page for it).
 */

/** What is bound into a seal. All three come from the plaintext part of the event, so the server recomputes the same string. */
export interface SealBinding {
  clientPunchId: string;
  deviceId: string;
  occurredAt: number;
}

export const SEAL_VERSION = 1;
const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;

/** The additional-data / label string. */
export function sealAad(b: SealBinding): Uint8Array {
  return new TextEncoder().encode(`${b.clientPunchId}|${b.deviceId}|${b.occurredAt}`);
}

const subtle = (): SubtleCrypto => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto is not available here');
  return s;
};

// Base64 without Buffer (the tablet has none). Chunked so a long ciphertext does not blow the argument limit of fromCharCode.
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A fresh server key pair, exported as base64 (PKCS#8 private, SPKI public). Used by the one-off key script and by tests. */
export async function generateSealKeyPair(): Promise<{ privateKeyPkcs8: string; publicKeySpki: string }> {
  const pair = await subtle().generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  const priv = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
  const pub = new Uint8Array(await subtle().exportKey('spki', pair.publicKey));
  return { privateKeyPkcs8: toBase64(priv), publicKeySpki: toBase64(pub) };
}

/** The public half of a private key, as base64 SPKI: so the server needs ONE secret and derives what it hands to tablets. */
export async function publicKeyOf(privateKeyPkcs8: string): Promise<string> {
  const priv = await subtle().importKey('pkcs8', fromBase64(privateKeyPkcs8) as BufferSource, RSA, true, ['decrypt']);
  const jwk = await subtle().exportKey('jwk', priv);
  const pub = await subtle().importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RSA-OAEP-256', ext: true }, RSA, true, ['encrypt']);
  return toBase64(new Uint8Array(await subtle().exportKey('spki', pub)));
}

/** Seal `secrets` for the server. Runs on the tablet (or in a test). Throws when WebCrypto or the key is unusable: the caller must then NOT store the secrets in the clear. */
export async function sealSecrets(publicKeySpki: string, binding: SealBinding, secrets: unknown): Promise<string> {
  const aad = sealAad(binding);
  const pub = await subtle().importKey('spki', fromBase64(publicKeySpki) as BufferSource, RSA, false, ['encrypt']);
  const aes = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(secrets));
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource }, aes, plain as BufferSource));
  const rawKey = new Uint8Array(await subtle().exportKey('raw', aes));
  const wrapped = new Uint8Array(await subtle().encrypt({ name: 'RSA-OAEP', label: aad as BufferSource }, pub, rawKey as BufferSource));
  return JSON.stringify({ v: SEAL_VERSION, k: toBase64(wrapped), iv: toBase64(iv), c: toBase64(cipher) });
}

/** Open a sealed blob. SERVER ONLY. Returns the secrets, or null for anything that does not open (wrong key, wrong binding, tampered, malformed): never a throw about why. */
export async function openSealed(privateKeyPkcs8: string, binding: SealBinding, sealed: unknown): Promise<unknown | null> {
  try {
    if (typeof sealed !== 'string' || sealed.length > 400_000) return null;
    const parsed = JSON.parse(sealed) as { v?: unknown; k?: unknown; iv?: unknown; c?: unknown };
    if (parsed.v !== SEAL_VERSION || typeof parsed.k !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.c !== 'string') return null;
    const aad = sealAad(binding);
    const priv = await subtle().importKey('pkcs8', fromBase64(privateKeyPkcs8) as BufferSource, RSA, false, ['decrypt']);
    const rawKey = new Uint8Array(await subtle().decrypt({ name: 'RSA-OAEP', label: aad as BufferSource }, priv, fromBase64(parsed.k) as BufferSource));
    const aes = await subtle().importKey('raw', rawKey as BufferSource, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromBase64(parsed.iv) as BufferSource, additionalData: aad as BufferSource }, aes, fromBase64(parsed.c) as BufferSource);
    return JSON.parse(new TextDecoder().decode(plain)) as unknown;
  } catch {
    return null;
  }
}
