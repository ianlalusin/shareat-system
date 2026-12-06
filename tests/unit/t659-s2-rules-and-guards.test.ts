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

describe('firestore.rules: the face fields exist only on a face punch', () => {
  const rules = read('firebase', 'firestore.rules');
  const FACE_KEYS = ['facePasscode', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt', 'hasPhoto', 'overridePasscode'];

  it('every face key is allowed by hasOnly, and a non-face punch carrying any of them is refused', () => {
    // mutant: the `: !hasAny([...])` arm is dropped -> a card punch can smuggle a passcode or an embedding
    const hasOnly = rules.match(/hasOnly\(\s*\[([\s\S]*?)\]\)/)![1]!;
    for (const k of FACE_KEYS) expect(hasOnly, k).toContain(`'${k}'`);
    expect(rules).toMatch(/request\.resource\.data\.method == 'face'/);
    // the else-arm of the ternary IS the refusal: nothing (no `true ||`) sits between the colon and the hasAny
    expect(rules).toMatch(/\)\s*\)\s*:\s*!request\.resource\.data\.keys\(\)\.hasAny\(\[/);
    for (const k of FACE_KEYS) expect(rules.split('hasAny(')[1]!.split('])')[0], k).toContain(`'${k}'`);
  });

  it('a face punch must name a six-character passcode, and its embedding is a list of at most 1024', () => {
    expect(rules).toMatch(/facePasscode\.size\(\) == 6/);
    expect(rules).toMatch(/faceEmbedding\.size\(\) <= 1024/);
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

  it('the Firestore inbox driver deletes the passcodes and the embedding the moment an event is decided', () => {
    // mutant: markProcessed stops scrubbing -> six-digit passcodes and biometric vectors stay in Firestore for good
    for (const f of ['facePasscode', 'overridePasscode', 'faceEmbedding']) expect(driver).toMatch(new RegExp(`${f}: FieldValue\\.delete\\(\\)`));
  });

  it('the scrub list and the redaction list are the same three fields', () => {
    expect(faceClock).toMatch(/FACE_SECRET_FIELDS = \['facePasscode', 'overridePasscode', 'faceEmbedding'\]/);
  });

  it('the ingestor redacts the raw event before ANY quarantine write, in both places', () => {
    // mutant: a quarantine call uses the raw event
    expect(ingestor).toMatch(/const raw = redactFaceEvent\(rawIn\)/);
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

describe('the passcode door', () => {
  const door = read('packages', 'auth', 'src', 'clock-passcode.ts');
  it('charges a per-TERMINAL bucket, never the store\'s own sign-in bucket', () => {
    // mutant: bucket: { store: input.storeId } -> typos at the clock would spend the branch's PIN sign-in budget
    expect(door).toMatch(/bucket: \{ store: input\.storeId, staffCode: clockBucketKey\(input\.terminalId\) \}/);
    expect(door).not.toMatch(/bucket: \{ store: input\.storeId \}/);
  });
  it('has no daily stop and passes no deviceId (the miss log\'s device column is a person)', () => {
    expect(door).toMatch(/stopAutoReopenMinutes: null/);
    expect(stripLineComments(door)).not.toMatch(/deviceId/);
  });
});

describe('the "who is this" route', () => {
  const route = read('apps', 'erp', 'src', 'app', 'api', 'clock', 'face', 'begin', 'route.ts');
  it('proves the tablet from its own token BEFORE it reads the body, and never logs the passcode', () => {
    // mutant: the token check moves after request.json() / a logger call names passcode
    expect(route.indexOf('verifyTerminalIdToken(bearer)')).toBeGreaterThan(0);
    expect(route.indexOf('verifyTerminalIdToken(bearer)')).toBeLessThan(route.indexOf('request.json()'));
    expect(stripLineComments(route)).not.toMatch(/logger|console\./);
  });
  it('is never cached', () => {
    expect(route).toMatch(/dynamic = 'force-dynamic'/);
    expect(route).toMatch(/'cache-control': 'no-store'/);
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
