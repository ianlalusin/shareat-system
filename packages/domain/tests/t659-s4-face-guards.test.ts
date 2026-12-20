import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_PUNCH_ID_PATTERN, faceEventErrors, FACE_SECRET_FIELDS, openFaceEvent, redactFaceEvent } from '../src/attendance/face-clock';
import { RULE_REGISTRY } from '../src/business-rules/registry';
import { generateSealKeyPair, sealSecrets } from '@shareat/core/face-seal';

/** T-659 S4 - source and pure-function guards in the domain (no database). Each test names the mutant that turns it red. */
const SRC = join(__dirname, '..', 'src');
const read = (...p: string[]) => readFileSync(join(SRC, ...p), 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const good = { clientPunchId: 'abcd1234-ef56', facePasscode: '123456' };

describe('L10: the clientPunchId pattern is checked in faceEventErrors', () => {
  it('refuses an id that is too short, too long, or has characters the photo path would not survive', () => {
    // mutant: the pattern check is dropped -> an id like "../../x" reaches the photo path derivation
    expect(faceEventErrors(good)).toBeNull();
    for (const bad of ['short', 'x'.repeat(65), '../../etc/passwd', 'has space 12345', 'semi;colon-1234', '', 42, undefined]) {
      expect(faceEventErrors({ ...good, clientPunchId: bad as unknown }), String(bad)).toMatch(/clientPunchId/);
    }
    expect(CLIENT_PUNCH_ID_PATTERN.test('0123456789abcdef0123456789abcdef0123')).toBe(true);
  });
  it('the pattern is the one the storage rule enforces on the file name', () => {
    const rules = readFileSync(join(__dirname, '..', '..', '..', 'firebase', 'storage.rules'), 'utf8');
    expect(rules).toContain("fileName.matches('[0-9A-Za-z-]{8,64}[.]jpg')");
    expect(CLIENT_PUNCH_ID_PATTERN.source).toBe('^[0-9A-Za-z-]{8,64}$');
  });
});

describe('L11: the match threshold cannot be set below 50 until the model is calibrated', () => {
  it('the registry minimum is 50', () => {
    // mutant: min goes back to 30
    expect(RULE_REGISTRY['attendance.face_match_threshold'].min).toBe('50');
    expect(RULE_REGISTRY['attendance.face_match_threshold'].default).toBe('60');
  });
});

describe('H2: the relay accepts only sealed secrets', () => {
  const base = { clientPunchId: 'abcd1234-ef56', deviceId: 'terminal-1', occurredAt: 1_800_000_000_000, method: 'face', credentialKind: 'face', credentialRef: 'face', assertedIntent: 'in', storeId: 's' };

  it('a relay event carrying a CLEAR passcode, override passcode or embedding is refused outright', async () => {
    // mutant: openFaceEvent lets the clear fields through on the relay path
    const { privateKeyPkcs8 } = await generateSealKeyPair();
    for (const extra of [{ facePasscode: '123456' }, { overridePasscode: '123456' }, { faceEmbedding: [0.1] }]) {
      const r = await openFaceEvent({ ...base, faceCipher: 'x', ...extra }, 'relay', { privateKey: privateKeyPkcs8 });
      expect(r.kind).toBe('bad');
    }
    expect((await openFaceEvent({ ...base }, 'relay', { privateKey: privateKeyPkcs8 })).kind).toBe('bad');
  });

  it('a sealed event opens with the key, its secrets are merged in, and the blob cannot override the plaintext identity', async () => {
    const { privateKeyPkcs8, publicKeySpki } = await generateSealKeyPair();
    const faceCipher = await sealSecrets(publicKeySpki, { clientPunchId: base.clientPunchId, deviceId: base.deviceId, occurredAt: base.occurredAt }, { facePasscode: '123456', employeeId: '7', sealedClientPunchId: base.clientPunchId, sealedIntent: base.assertedIntent, sealedOccurredAt: base.occurredAt, deviceId: 'EVIL', assertedIntent: 'out', challengeKind: 'blink' });
    const r = await openFaceEvent({ ...base, faceCipher }, 'relay', { privateKey: privateKeyPkcs8 });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.event.facePasscode).toBe('123456');
    expect(r.event.challengeKind).toBe('blink');
    expect(r.event.deviceId).toBe('terminal-1');
    expect(r.event.assertedIntent).toBe('in');
    expect(r.event).not.toHaveProperty('faceCipher');
  });

  it('a blob moved to another punch does not open; no server key means DEFER (leave it unprocessed), never quarantine', async () => {
    const { privateKeyPkcs8, publicKeySpki } = await generateSealKeyPair();
    const faceCipher = await sealSecrets(publicKeySpki, { clientPunchId: base.clientPunchId, deviceId: base.deviceId, occurredAt: base.occurredAt }, { facePasscode: '123456' });
    expect((await openFaceEvent({ ...base, clientPunchId: 'zzzz9999-ef56', faceCipher }, 'relay', { privateKey: privateKeyPkcs8 })).kind).toBe('bad');
    expect((await openFaceEvent({ ...base, faceCipher }, 'relay', { privateKey: null })).kind).toBe('defer');
  });

  it('online, the request body is passed through untouched (nothing is parked, so nothing is sealed)', async () => {
    const r = await openFaceEvent({ ...base, facePasscode: '123456' }, 'online');
    expect(r.kind).toBe('ok');
  });

  it('redaction drops the sealed blob as well as the clear fields (a quarantine row must hold none)', () => {
    expect([...FACE_SECRET_FIELDS]).toEqual(['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceCipher']);
    const out = redactFaceEvent({ ...base, faceCipher: 'blob', facePasscode: '123456', faceEmbedding: [1] }) as Record<string, unknown>;
    for (const k of FACE_SECRET_FIELDS) expect(out).not.toHaveProperty(k);
  });
});

describe('H2 / M6 / M7: the ingestor and the clock path keep their promises in source', () => {
  const faceClock = code(read('attendance', 'face-clock.ts'));
  const ingestor = code(read('sync', 'ingestor.ts'));
  const online = code(read('attendance', 'face-online.ts'));
  const scheduler = code(read('scheduler', 'index.ts'));

  it("'matched' needs an EARNED server nonce, and the nonce is claimed against the unique index", () => {
    // mutant: the `nonceEarned` condition is dropped / claimNonce is skipped
    expect(faceClock).toMatch(/verdict\.verdict === 'matched' && !\(kind !== null && nonceEarned\)/);
    expect(faceClock).toMatch(/attendanceFaceRepo\.claimNonce\(/);
    expect(faceClock).toMatch(/first && fresh && input\.via === 'online'/);
  });
  it('the nonce signature covers the person and the passcode (a nonce carried by another person does not verify)', () => {
    const creds = code(readFileSync(join(__dirname, '..', '..', 'auth', 'src', 'credentials.ts'), 'utf8'));
    expect(creds).toMatch(/c\.personId, pinLookupHash\(c\.orgId, c\.passcode\)/);
  });
  it('the relay writes back only "recorded" and never decides a deferred event', () => {
    // mutant: the verdict word is written back / a deferred doc is stamped processed
    expect(scheduler).toMatch(/faceVerdict: 'recorded' as const/);
    expect(scheduler).toMatch(/report\.deferred\[clientPunchId\] !== undefined\) continue/);
    expect(scheduler).not.toMatch(/faceVerdict: report\.faceVerdicts/);
  });
  it('a throttle pause defers; only a definite wrong code quarantines (and online it is told, not parked)', () => {
    expect(faceClock).toMatch(/err\.throttled\) return \{ ok: false, retry: true/);
    // a throttle pause goes to deferFace, which returns a 'deferred' outcome (the 24h cap aside) and never quarantines a fresh event ...
    expect(ingestor).toMatch(/if \(pass\.retry\) return deferFace\(/);
    expect(ingestor).toMatch(/return \{ kind: 'deferred', clientPunchId, detail \};\s*\}/);
    // ... while only a definite wrong code (no retry flag) reaches the quarantine, after the retry and online branches
    // (T-761: between the online branch and the final quarantine sit the claimed-ID cases: the daily ceiling and an offline wrong PIN; each is still a quarantine, never a retry)
    expect(ingestor).toMatch(/if \(pass\.retry\) return deferFace\([^\n]*\s+(?:\/\/[^\n]*\s+)*if \(faceVia === 'online'\)[^\n]*\s+if \(pass\.ceiling\)[^\n]*\s+(?:\/\/[^\n]*\s+)*if \(pass\.pinWrong[^\n]*\s+return quarantineAnd\(tx, raw, clientPunchId, 'unknown_credential'/);
    expect(ingestor).toMatch(/if \(faceVia === 'online'\) return \{ kind: 'refused'/);
  });
  it('consent is checked at ingest and, without it, no embedding and no photo are kept', () => {
    expect(faceClock).toMatch(/hasLiveConsent\(tx, input\.orgId, input\.personId\)/);
    expect(faceClock).toMatch(/const embedding = consented && Array\.isArray/);
    expect(faceClock).toMatch(/if \(!consented\) \{[\s\S]*?storage\.remove\(punchPhotoIntakePath/);
  });
  it('the online punch takes deviceId and storeId from the verified token, never from the body, and fixes method/credential', () => {
    // mutant: BODY_KEYS includes deviceId / storeId / method
    const keys = /const BODY_KEYS = \[([^\]]*)\]/.exec(online)![1]!;
    for (const k of ['deviceId', 'storeId', 'method', 'credentialKind', 'credentialRef']) expect(keys).not.toContain(k);
    expect(online).toMatch(/deviceId: input\.terminalId, storeId: input\.storeId, method: 'face'/);
  });
});
