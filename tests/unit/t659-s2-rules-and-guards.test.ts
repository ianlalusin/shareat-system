import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-659 S2 - the guards that read source and rules text (no emulator, no database): the photo path is create-only and unreadable by a device, the face fields exist only on a face
 * punch, the secrets are scrubbed from Firestore and never stored in the quarantine, the passcode door is per tablet, and the replay check comes before the passcode check.
 * Each test names the mutant that turns it red.
 *
 * ⚠️ These prove the rules TEXT. The rules RUNNING is proved by the emulator suite (`firebase/rules.test.ts` + `firebase/storage-rules.test.ts`), which needs Java and the Firebase
 * emulators; neither is on this machine, so those two files were written and NOT run here (the slice report says so).
 */
const ROOT = join(__dirname, '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const stripLineComments = (s: string) => s.replace(/^\s*\/\/.*$/gm, '');

describe('storage.rules: a terminal can CREATE its own punch photo and nothing can READ it', () => {
  const rules = stripLineComments(read('firebase', 'storage.rules'));
  const block = /match \/punch-photos\/\{terminalId\}\/\{fileName\} \{([\s\S]*?)\n    \}/.exec(rules)?.[1] ?? '';

  it('the punch-photos match exists and is keyed on the terminal id segment', () => {
    expect(block).not.toBe('');
  });

  it('create needs a signed-in terminal whose OWN deviceId is the path segment, a JPEG, a size cap, and a plain file name', () => {
    // mutant: the deviceId == terminalId line is dropped -> any terminal (or any signed-in person) writes into another tablet's folder
    expect(block).toMatch(/allow create:/);
    // mutant: `resource == null` is dropped -> a terminal overwrites (replaces) an existing punch photo
    expect(block).toMatch(/allow create:\s*if resource == null\b/);
    expect(block).toMatch(/'deviceId' in request\.auth\.token/);
    expect(block).toMatch(/request\.auth\.token\.deviceId == terminalId/);
    expect(block).toMatch(/request\.resource\.contentType == 'image\/jpeg'/);
    expect(block).toMatch(/request\.resource\.size <= 150 \* 1024/);
    expect(block).toMatch(/fileName\.matches\(/);
  });

  it('read, update and delete are refused on that path, and there is no other allow in it', () => {
    // mutant: `allow read` (or `allow get, list`) added for the terminal "so it can check its upload"
    const allows = (block.match(/allow\s[^;]*;/g) ?? []).map((a) => a.replace(/\s+/g, ' '));
    expect(allows.filter((a) => !/^allow create:/.test(a))).toEqual(['allow read, update, delete: if false;']);
    expect(block).not.toMatch(/allow\s+(read|get|list)[^;]*if\s+(?!false)/);
  });

  it('no rule at all matches the org path the photo is moved to, so no device can touch it', () => {
    // mutant: a match on /orgs/... is added with a terminal read
    expect(rules).not.toMatch(/match \/orgs\//);
  });

  it('the catch-all stays deny-all and is last', () => {
    const all = (rules.match(/allow\s[^;]*;/g) ?? []).map((a) => a.replace(/\s+/g, ' '));
    expect(all[all.length - 1]).toBe('allow read, write: if false;');
  });
});

describe('firestore.rules: the face fields exist only on a face punch, and a face punch holds ONLY ciphertext (S4)', () => {
  const rules = read('firebase', 'firestore.rules');
  const FACE_KEYS = ['faceCipher', 'hasPhoto', 'expireAt'];
  const CLEAR_KEYS = ['facePasscode', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt', 'overridePasscode'];

  it('every face key is allowed by hasOnly, and a non-face punch carrying any of them is refused', () => {
    // mutant: the `: !hasAny([...])` arm is dropped -> a card punch can smuggle a sealed blob or an expiry
    const hasOnly = rules.match(/hasOnly\(\s*\[([\s\S]*?)\]\)/)![1]!;
    for (const k of FACE_KEYS) expect(hasOnly, k).toContain(`'${k}'`);
    expect(rules).toMatch(/request\.resource\.data\.method == 'face'/);
    expect(rules).toMatch(/\)\s*\)\s*:\s*!request\.resource\.data\.keys\(\)\.hasAny\(\[/);
    for (const k of FACE_KEYS) expect(rules.split('hasAny(')[1]!.split('])')[0], k).toContain(`'${k}'`);
  });

  it('H2: NO clear passcode, override passcode, embedding or challenge fact is an allowed key (they live only inside faceCipher)', () => {
    // mutant: facePasscode (or faceEmbedding ...) is put back into hasOnly -> a clear secret can sit in a Firestore document again
    const hasOnly = rules.match(/hasOnly\(\s*\[([\s\S]*?)\]\)/)![1]!.replace(/\/\/.*$/gm, '');
    for (const k of CLEAR_KEYS) expect(hasOnly, k).not.toContain(`'${k}'`);
  });

  it('a face punch must carry a bounded sealed blob and an expireAt no more than 30 days out (the TTL policy reads it)', () => {
    // mutant: the expireAt clause is dropped -> a face document never expires
    expect(rules).toMatch(/faceCipher is string/);
    expect(rules).toMatch(/faceCipher\.size\(\) <= 100000/);
    expect(rules).toMatch(/expireAt is timestamp/);
    expect(rules).toMatch(/expireAt <= request\.time \+ duration\.value\(30, 'd'\)/);
  });

  it('the device still cannot write a verdict: faceVerdict is not an allowed client key', () => {
    // mutant: faceVerdict added to hasOnly -> a tablet could stamp "matched" on its own punch
    expect(rules.match(/hasOnly\(\s*\[([\s\S]*?)\]\)/)![1]!).not.toContain('faceVerdict');
  });
});

describe('the secrets on a face event never stay anywhere', () => {
  const driver = read('packages', 'sync-firestore', 'src', 'index.ts');
  const faceClock = read('packages', 'domain', 'src', 'attendance', 'face-clock.ts');
  const ingestor = read('packages', 'domain', 'src', 'sync', 'ingestor.ts');

  it('the Firestore inbox driver deletes the sealed blob (and any legacy clear field) the moment an event is decided', () => {
    // mutant: markProcessed stops scrubbing -> ciphertext of a biometric stays in Firestore for good
    for (const f of ['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceCipher']) expect(driver).toMatch(new RegExp(`${f}: FieldValue\\.delete\\(\\)`));
  });

  it('the scrub list and the redaction list are the same four fields', () => {
    expect(faceClock).toMatch(/FACE_SECRET_FIELDS = \['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceCipher'\]/);
  });

  it('the ingestor redacts the raw event before ANY quarantine write, in both places', () => {
    // mutant: a quarantine call uses the raw event
    // (T-761: `let`, because once a sealed blob is opened the redacted copy gains the claimed Employee ID, which is not a secret)
    expect(ingestor).toMatch(/let raw = redactFaceEvent\(rawIn\)/);
    expect(ingestor).toMatch(/raw: redactFaceEvent\(raw\)/);
    expect(stripLineComments(ingestor)).not.toMatch(/rawEvent: rawIn/);
  });

  it('a replay is answered BEFORE the passcode is verified (a re-delivery must not charge the throttle)', () => {
    // mutant: the order of the two lines is swapped
    const replay = ingestor.indexOf('findByClientPunchId(tx, clientPunchId)');
    const verify = ingestor.indexOf('resolveFacePasscodes(tx');
    expect(replay).toBeGreaterThan(0);
    expect(verify).toBeGreaterThan(replay);
  });

  it('the ingestor takes the photo from the path it derives itself, never from a field of the event', () => {
    // mutant: attachPhoto reads e.photoPath / event.storagePath
    expect(faceClock).toMatch(/punchPhotoIntakePath\(input\.terminalId, input\.clientPunchId\)/);
    expect(stripLineComments(faceClock)).not.toMatch(/e\.photoPath|event\.photoPath|e\.storagePath/);
  });
});

describe('the passcode door (S4: the store bucket first, then the tablet)', () => {
  const door = read('packages', 'auth', 'src', 'clock-passcode.ts');
  it('the PIN-only legacy path (sealed events queued before T-761) still charges the STORE bucket first and the per-TERMINAL bucket inside it', () => {
    // mutant: the outer store charge is removed -> a stolen tablet token guesses the six-digit space at its own (per-tablet) pace
    const legacy = door.slice(door.indexOf('async function verifyClockPinOnlyLegacy'));
    expect(legacy).toMatch(/runChargedPinLookup\(tx, \{ orgId, bucket: \{ store: input\.storeId \} \}, \(\) =>/);
    expect(legacy).toMatch(/bucket: \{ store: input\.storeId, staffCode: clockBucketKey\(input\.terminalId\) \}/);
    // (the pre-charge peek also names the terminal bucket, so the order is judged on the CHARGE calls, not the first mention)
    expect(legacy.indexOf('bucket: { store: input.storeId } }')).toBeLessThan(legacy.indexOf('bucket: { store: input.storeId, staffCode: clockBucketKey(input.terminalId) } }'));
  });
  it('the Employee ID + PIN door charges the daily ceiling, then the tablet, then the claimed ID, and NEVER the store-wide bucket', () => {
    // mutant: the ID door charges the store bucket again (a stolen tablet could then pause the whole store) or drops one of the three
    const idDoor = door.slice(door.indexOf('async function verifyClockIdAndPin'), door.indexOf('async function verifyClockPinOnlyLegacy'));
    const charges = [...idDoor.matchAll(/runChargedPinLookup\(\s*tx,\s*\{ orgId, bucket: \{ store: input\.storeId(, staffCode: [A-Za-z.()]+)? \} \}/g)].map((m) => m[1] ?? '(store)');
    expect(charges).toEqual([', staffCode: dayKey', ', staffCode: clockBucketKey(input.terminalId)', ', staffCode: idKey']);
  });
  it('the tablet bucket has a daily cap, auto-lifts after a day, and a success never clears its misses; no deviceId is passed', () => {
    // mutant: keepCounterOnSuccess is dropped -> one legitimate clock-in resets a guesser
    expect(door).toMatch(/dailyMissBudget: CLOCK_TERMINAL_DAILY_MISS_CAP/);
    expect(door).toMatch(/stopAutoReopenMinutes: CLOCK_TERMINAL_STOP_MINUTES/);
    expect(door).toMatch(/keepCounterOnSuccess: true/);
    expect(stripLineComments(door)).not.toMatch(/deviceId/);
  });
});

describe('the "who is this" route', () => {
  const route = read('apps', 'erp', 'src', 'app', 'api', 'clock', 'face', 'begin', 'route.ts');
  const shared = read('apps', 'erp', 'src', 'app', 'api', 'clock', 'face', '_terminal.ts');
  it('proves the tablet from its own token BEFORE it reads the body, spends one request, and never logs a passcode', () => {
    // mutant: the token check moves after the body is read / a logger call names passcode
    expect(shared.indexOf('verifyTerminalIdToken(bearer)')).toBeGreaterThan(0);
    expect(shared.indexOf('verifyTerminalIdToken(bearer)')).toBeLessThan(shared.indexOf('request.text()'));
    expect(shared.indexOf('.allow(terminal.deviceId)')).toBeGreaterThan(shared.indexOf('verifyTerminalIdToken(bearer)'));
    expect(stripLineComments(route + shared)).not.toMatch(/logger|console\./);
  });
  it('is never cached', () => {
    expect(route).toMatch(/dynamic = 'force-dynamic'/);
    expect(shared).toMatch(/'cache-control': 'no-store'/);
  });
});

describe('the clock page', () => {
  const page = read('apps', 'erp', 'src', 'app', 'clock', 'page.tsx');
  it('shows the face panel only when the mirrored clock mode says face, and keeps the scanner box (a scanner punch is accepted in either mode)', () => {
    // mutant: the scan form is removed in face mode -> Lipa loses its fingerprint reader for the trial
    expect(page).toMatch(/const faceMode = config\?\.clockMode === 'face'/);
    expect(page).toMatch(/\{faceMode && \(/);
    expect(page).toMatch(/onSubmit=\{submitScan\}/);
  });
});
