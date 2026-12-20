import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHALLENGE_KINDS, CHALLENGE_SENTENCE, ChallengeTracker, TUNING, pickChallengeKind, type FrameReading } from '../src/lib/terminal/face/challenge';
import { beginFaceClockRemote, localChallenge, FALLBACK_CHALLENGE_SECONDS } from '../src/lib/terminal/face/api';
import { EMBEDDING_LENGTH, readingFromMesh } from '../src/lib/terminal/face/engine';
import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE, cropAround, fitJpeg, scaleToFit } from '../src/lib/terminal/face/photo';
import { UploadError, classifyUploadError, flushQueue, type QueueStore, type QueuedFacePunch } from '../src/lib/terminal/face/queue';
import { buildFaceEventDoc, type FacePunchEvent } from '../src/lib/terminal/lane';
import { RULE_REGISTRY } from '../../../packages/domain/src/business-rules/registry';
import { EMBEDDING_DIM } from '../../../packages/domain/src/attendance/face-math';

/**
 * T-659 S2 - the clock tablet's face flow, everything that needs no camera: the challenge rules, the photo arithmetic, the offline queue, the event document, the "who is
 * this" call. Each test names the mutant that turns it red. The camera and the model are exercised in the browser check (C:/shareat/t659-*.png), and a REAL camera is still owed.
 */
const ROOT = join(__dirname, '..', '..', '..');

const frame = (over: Partial<FrameReading> = {}): FrameReading => ({ faces: 1, eyeOpenness: 0.3, yaw: 0, mouthWidth: 0.4, confidence: 0.95, ...over });
/** Feed a list of frames one second apart from t=0; returns the state after each. */
function run(kind: (typeof CHALLENGE_KINDS)[number], frames: (FrameReading | null)[], seconds = 100) {
  const t = new ChallengeTracker(kind, seconds, 0);
  return frames.map((f, i) => t.feed(f, i * 100));
}
const last = <T,>(a: T[]): T => a[a.length - 1] as T;

describe('the challenge', () => {
  it('blink: completes on the first OPEN frame after open -> shut -> open', () => {
    const open = frame();
    const shut = frame({ eyeOpenness: 0.05 });
    const states = run('blink', [open, open, open, open, shut, shut, open]);
    expect(states.slice(0, -1).every((s) => s.state === 'waiting')).toBe(true);
    expect(last(states).state).toBe('done');
  });

  it('blink: a still photo (eyes open on every frame) NEVER completes - that is the whole point of an active step', () => {
    // mutant: the blink step counts "eyes open" as done
    const states = run('blink', Array.from({ length: 60 }, () => frame()));
    expect(states.every((s) => s.state === 'waiting')).toBe(true);
  });

  it('blink: shut eyes before the person was seen looking (fewer than the open frames) do not count', () => {
    const states = run('blink', [frame(), frame({ eyeOpenness: 0.05 }), frame()]);
    expect(last(states).state).toBe('waiting');
  });

  it('turn: the RIGHT direction, then back to facing the camera - and the wrong direction never completes', () => {
    // mutant: turn_left and turn_right swapped / completes on the turned frame
    const right = [frame(), frame({ yaw: 25 }), frame({ yaw: 30 }), frame({ yaw: 4 })];
    expect(last(run('turn_right', right)).state).toBe('done');
    expect(run('turn_right', right).slice(0, 3).every((s) => s.state === 'waiting')).toBe(true); // not on the turned frames
    expect(last(run('turn_left', right)).state).toBe('waiting'); // turned the other way
    const left = [frame(), frame({ yaw: -25 }), frame({ yaw: -3 })];
    expect(last(run('turn_left', left)).state).toBe('done');
    expect(last(run('turn_right', left)).state).toBe('waiting');
  });

  it('turn: a small movement is not a turn', () => {
    expect(last(run('turn_right', [frame(), frame({ yaw: TUNING.turnDegrees - 3 }), frame()])).state).toBe('waiting');
  });

  it('smile: needs this person\'s OWN relaxed mouth first, then a clearly wider mouth for a couple of frames', () => {
    const relaxed = Array.from({ length: TUNING.mouthBaselineFrames }, () => frame({ mouthWidth: 0.4 }));
    const grin = frame({ mouthWidth: 0.4 * TUNING.smileGain + 0.02 });
    expect(last(run('smile', [...relaxed, grin])).state).toBe('waiting'); // one frame is a flicker
    expect(last(run('smile', [...relaxed, grin, grin])).state).toBe('done');
    // a permanently wide mouth (a printed smile) is its own baseline: never done
    expect(last(run('smile', Array.from({ length: 30 }, () => frame({ mouthWidth: 0.6 })))).state).toBe('waiting');
  });

  it('holds (and says why) with no face, two faces, or a guess', () => {
    const [none, two, weak] = run('blink', [null, frame({ faces: 2 }), frame({ confidence: 0.2 })]);
    expect(none).toMatchObject({ state: 'waiting' });
    expect((two as { hint: string }).hint).toMatch(/one person/i);
    expect((weak as { hint: string }).hint).toMatch(/good light/i);
  });

  it('times out after the allowed seconds, and stays failed', () => {
    // mutant: no timeout / the allowed time is a literal instead of the argument
    const t = new ChallengeTracker('blink', 8, 1000);
    expect(t.feed(frame(), 1000 + 7999).state).toBe('waiting');
    expect(t.feed(frame(), 1000 + 8001)).toEqual({ state: 'failed', reason: 'timeout' });
    expect(t.feed(frame({ eyeOpenness: 0.05 }), 1000 + 8100).state).toBe('failed');
  });

  it('every kind has a plain sentence and the kinds are the four the server stores', () => {
    expect([...CHALLENGE_KINDS]).toEqual(['blink', 'turn_left', 'turn_right', 'smile']);
    for (const k of CHALLENGE_KINDS) expect(CHALLENGE_SENTENCE[k]).toMatch(/^Look at the camera/);
  });

  it('pickChallengeKind covers all four kinds across [0, 1)', () => {
    expect([0, 0.3, 0.6, 0.99].map(pickChallengeKind)).toEqual(['blink', 'turn_left', 'turn_right', 'smile']);
  });
});

describe('the engine arithmetic', () => {
  /** A 468-point mesh with the landmarks the reading uses placed by hand. */
  function mesh(over: { eyeGap?: number; z33?: number; z263?: number; mouth?: number } = {}): number[][] {
    const m: number[][] = Array.from({ length: 468 }, () => [0, 0, 0]);
    const eye = (idx: [number, number, number, number, number, number], x0: number, gap: number) => {
      m[idx[0]] = [x0, 100, 0];
      m[idx[3]] = [x0 + 30, 100, 0];
      m[idx[1]] = [x0 + 10, 100 - gap / 2, 0];
      m[idx[2]] = [x0 + 20, 100 - gap / 2, 0];
      m[idx[5]] = [x0 + 10, 100 + gap / 2, 0];
      m[idx[4]] = [x0 + 20, 100 + gap / 2, 0];
    };
    eye([33, 160, 158, 133, 153, 144], 100, over.eyeGap ?? 9);
    eye([362, 385, 387, 263, 373, 380], 200, over.eyeGap ?? 9);
    m[33] = [100, 100, over.z33 ?? 0];
    m[263] = [230, 100, over.z263 ?? 0];
    m[234] = [60, 150, 0];
    m[454] = [260, 150, 0];
    m[61] = [130, 190, 0];
    m[291] = [130 + (over.mouth ?? 60), 190, 0];
    return m;
  }

  it('eyes: open reads high, shut reads low', () => {
    expect(readingFromMesh(mesh({ eyeGap: 9 }), 1, 1).eyeOpenness).toBeGreaterThan(TUNING.eyeOpen);
    expect(readingFromMesh(mesh({ eyeGap: 1 }), 1, 1).eyeOpenness).toBeLessThan(TUNING.eyeClosed);
  });

  it('head turn: the person\'s right eye (index 33) moving away from the camera = a positive (right) turn; the other way is negative', () => {
    // mutant: the sign flipped
    expect(readingFromMesh(mesh({ z33: 60, z263: 0 }), 1, 1).yaw).toBeGreaterThan(TUNING.turnDegrees);
    expect(readingFromMesh(mesh({ z33: 0, z263: 60 }), 1, 1).yaw).toBeLessThan(-TUNING.turnDegrees);
    expect(Math.abs(readingFromMesh(mesh(), 1, 1).yaw)).toBeLessThan(TUNING.facingDegrees);
  });

  it('mouth width is relative to the face, so it does not change when the person moves closer', () => {
    const a = readingFromMesh(mesh({ mouth: 60 }), 1, 1).mouthWidth;
    expect(a).toBeCloseTo(60 / 200, 5);
    expect(readingFromMesh(mesh({ mouth: 80 }), 1, 1).mouthWidth).toBeGreaterThan(a);
  });

  it('a short mesh is no reading at all (confidence 0), never a crash', () => {
    expect(readingFromMesh([[0, 0, 0]], 0.9, 1).confidence).toBe(0);
  });

  it('the embedding length the tablet accepts is the length the server and the DB expect', () => {
    expect(EMBEDDING_LENGTH).toBe(EMBEDDING_DIM);
  });
});

describe('the photo', () => {
  it('crops round the face with margin, stays inside the frame, and never scales up', () => {
    const c = cropAround([300, 200, 100, 100], 640, 480);
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.y).toBeGreaterThanOrEqual(0);
    expect(c.x + c.w).toBeLessThanOrEqual(640);
    expect(c.y + c.h).toBeLessThanOrEqual(480);
    expect(c.w).toBeGreaterThan(100);
    expect(cropAround([0, 0, 600, 480], 640, 480)).toMatchObject({ x: 0, y: 0, w: 640, h: 480 });
    expect(scaleToFit(240, 240, PHOTO_MAX_SIDE)).toEqual({ w: 240, h: 240 });
    expect(scaleToFit(960, 720, PHOTO_MAX_SIDE)).toEqual({ w: 480, h: 360 });
  });

  it('fitJpeg picks the best quality that fits 100 KB, and null when none does', async () => {
    // mutant: the byte cap is ignored / the first quality is always taken
    const sizes: Record<number, number> = { 0.85: 300_000, 0.75: 150_000, 0.65: 98_000, 0.55: 60_000 };
    const tried: number[] = [];
    const enc = async (q: number) => {
      tried.push(q);
      return new Blob([new Uint8Array(sizes[q] ?? 20_000)]);
    };
    const b = await fitJpeg(enc, PHOTO_MAX_BYTES);
    expect(b?.size).toBe(98_000);
    expect(tried).toEqual([0.85, 0.75, 0.65]);
    expect(await fitJpeg(async () => new Blob([new Uint8Array(500_000)]), PHOTO_MAX_BYTES)).toBeNull();
    expect(PHOTO_MAX_BYTES).toBe(100 * 1024);
    expect(PHOTO_MAX_SIDE).toBe(480);
  });
});

describe('the offline queue', () => {
  const ev = (id: string): FacePunchEvent => ({ clientPunchId: id, occurredAt: 1, deviceId: 'd', storeId: 's', assertedIntent: 'in', faceCipher: '{"v":1}', hasPhoto: true });
  function harness(items: QueuedFacePunch[]) {
    const left = [...items];
    const log: string[] = [];
    const store: QueueStore = {
      async put(i) {
        left.push(i);
      },
      async list() {
        return [...left].sort((a, b) => a.createdAt - b.createdAt);
      },
      async remove(id) {
        left.splice(left.findIndex((i) => i.clientPunchId === id), 1);
      },
    };
    return { left, log, store };
  }
  const item = (id: string, createdAt: number, photo = true): QueuedFacePunch => ({ clientPunchId: id, createdAt, photo: photo ? new Blob(['x']) : null, event: ev(id) });

  it('uploads the photo BEFORE filing the event, in the order the punches were made', async () => {
    // mutant: the event is filed first / newest first
    const h = harness([item('b', 2), item('a', 1)]);
    await flushQueue({
      store: h.store,
      online: () => true,
      uploadPhoto: async (id) => void h.log.push(`photo:${id}`),
      fileEvent: (e) => void h.log.push(`event:${e.clientPunchId}`),
    });
    expect(h.log).toEqual(['photo:a', 'event:a', 'photo:b', 'event:b']);
    expect(h.left).toHaveLength(0);
  });

  it('offline: nothing is sent, nothing is lost', async () => {
    const h = harness([item('a', 1), item('b', 2)]);
    const r = await flushQueue({ store: h.store, online: () => false, uploadPhoto: async () => void h.log.push('x'), fileEvent: () => void h.log.push('y') });
    expect(r).toMatchObject({ filed: [], left: 2 });
    expect(h.log).toEqual([]);
    expect(h.left).toHaveLength(2);
  });

  it('a network failure stops the queue at that item so a later punch never overtakes an earlier one', async () => {
    const h = harness([item('a', 1), item('b', 2), item('c', 3)]);
    const r = await flushQueue({
      store: h.store,
      online: () => true,
      uploadPhoto: async (id) => {
        if (id === 'b') throw new UploadError('network', 'down');
      },
      fileEvent: (e) => void h.log.push(e.clientPunchId),
    });
    expect(h.log).toEqual(['a']);
    expect(r.left).toBe(2);
    expect(h.left.map((i) => i.clientPunchId)).toEqual(['b', 'c']);
  });

  it('a PERMANENT photo failure files the punch WITHOUT its photo: the punch is never dropped', async () => {
    // mutant: a refused photo blocks (or drops) the punch
    const h = harness([item('a', 1)]);
    const filed: FacePunchEvent[] = [];
    const r = await flushQueue({
      store: h.store,
      online: () => true,
      uploadPhoto: async () => {
        throw new UploadError('permanent', 'storage/unauthorized');
      },
      fileEvent: (e) => void filed.push(e),
    });
    expect(filed).toHaveLength(1);
    expect(filed[0]!.hasPhoto).toBe(false);
    expect(r.filedWithoutPhoto).toEqual(['a']);
    expect(h.left).toHaveLength(0);
  });

  it('a punch with no photo (a manager override) files at once, with no upload', async () => {
    const h = harness([item('a', 1, false)]);
    let uploads = 0;
    await flushQueue({ store: h.store, online: () => true, uploadPhoto: async () => void uploads++, fileEvent: (e) => void h.log.push(e.clientPunchId) });
    expect(uploads).toBe(0);
    expect(h.log).toEqual(['a']);
  });

  it('classifies upload failures: offline and flaky = network; a rules refusal = permanent', () => {
    expect(classifyUploadError({ code: 'storage/unauthorized' }, true)).toBe('permanent');
    expect(classifyUploadError({ code: 'storage/unauthorized' }, false)).toBe('network');
    expect(classifyUploadError({ code: 'storage/retry-limit-exceeded' }, true)).toBe('network');
    expect(classifyUploadError(new Error('boom'), true)).toBe('network');
  });
});

describe('the event document the tablet files', () => {
  const base: FacePunchEvent = { clientPunchId: 'cp-1', occurredAt: 5, deviceId: 'dev', storeId: 'store', assertedIntent: 'in', faceCipher: '{"v":1}' };
  const rules = readFileSync(join(ROOT, 'firebase', 'firestore.rules'), 'utf8');
  const hasOnly = rules.match(/hasOnly\(\s*\[([\s\S]*?)\]\)/)![1]!.match(/'([A-Za-z]+)'/g)!.map((s) => s.replace(/'/g, ''));

  it('carries the five keys the create rule requires, credentialKind "face", and NEVER the photo bytes', () => {
    const d = buildFaceEventDoc({ ...base, hasPhoto: true });
    for (const k of ['clientPunchId', 'occurredAt', 'deviceId', 'storeId', 'method', 'assertedIntent', 'credentialKind', 'credentialRef']) expect(d).toHaveProperty(k);
    expect(d.method).toBe('face');
    expect(d.credentialKind).toBe('face');
    expect(JSON.stringify(d)).not.toMatch(/blob|base64|data:image/i);
  });

  it('every key it can carry (plus the expiry the writer adds) is one the Firestore create rule allows (a key the rule refuses loses the punch)', () => {
    // mutant: a new field added to the event but not to hasOnly([...])
    const full = { ...buildFaceEventDoc({ ...base, hasPhoto: true, workedAs: 'slicer' }), expireAt: 'ts' };
    for (const k of Object.keys(full)) expect(hasOnly, k).toContain(k);
  });

  it('H2: the document holds NO clear passcode, embedding, quality or challenge fact: only the sealed blob', () => {
    // mutant: buildFaceEventDoc copies facePasscode / faceEmbedding back onto the document
    const d = buildFaceEventDoc({ ...base, hasPhoto: true });
    for (const k of ['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt']) expect(d, k).not.toHaveProperty(k);
    expect(d.faceCipher).toBe('{"v":1}');
  });

  it('leaves an unset optional field OUT (Firestore refuses undefined)', () => {
    const d = buildFaceEventDoc(base);
    expect(Object.keys(d).sort()).toEqual(['assertedIntent', 'clientPunchId', 'credentialKind', 'credentialRef', 'deviceId', 'faceCipher', 'method', 'occurredAt', 'storeId']);
  });
});

describe('"who is this"', () => {
  const answer = { ok: true, firstName: 'Ana', employmentId: 'emp-1', enrolled: true, challenge: { kind: 'blink', nonce: 'v1.x', seconds: 8 } };
  const fetcher = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('ok, refused (a wrong passcode says so and is NOT carried on), and offline (no network / a server fault carries on)', async () => {
    // mutant: a refusal is treated as offline -> a wrong passcode would still open the camera and queue a punch
    expect(await beginFaceClockRemote('t', '12', '123456', fetcher(200, answer))).toMatchObject({ kind: 'ok', answer: { firstName: 'Ana' } });
    expect(await beginFaceClockRemote('t', '12', '123456', fetcher(401, { ok: false, message: 'That passcode did not work.' }))).toEqual({ kind: 'refused', message: 'That passcode did not work.' });
    expect(await beginFaceClockRemote('t', '12', '123456', fetcher(500, { ok: false }))).toEqual({ kind: 'offline' });
    expect(await beginFaceClockRemote('t', '12', '123456', (async () => Promise.reject(new TypeError('network'))) as unknown as typeof fetch)).toEqual({ kind: 'offline' });
  });

  it('sends the passcode in the body with the terminal token, never in the URL', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    await beginFaceClockRemote('TOKEN', '12', '987654', (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify(answer), { status: 200 });
    }) as unknown as typeof fetch);
    expect(seen!.url).toBe('/api/clock/face/begin');
    expect(seen!.url).not.toContain('987654');
    expect((seen!.init.headers as Record<string, string>).authorization).toBe('Bearer TOKEN');
    expect(JSON.parse(String(seen!.init.body))).toEqual({ employeeId: '12', passcode: '987654' });
  });

  it('the offline challenge is picked on the device with an UNSIGNED nonce, and its time is the registry default', () => {
    // mutant: the fallback seconds drift from the rule's default
    const c = localChallenge(0.1, 1234);
    expect(c.nonce.startsWith('local.')).toBe(true);
    expect(c.seconds).toBe(FALLBACK_CHALLENGE_SECONDS);
    expect(String(FALLBACK_CHALLENGE_SECONDS)).toBe(RULE_REGISTRY['attendance.face_challenge_seconds'].default);
  });
});

describe('the flow has no way to pick a picture', () => {
  const files = ['src/app/clock/FaceClock.tsx', 'src/lib/terminal/face/engine.ts', 'src/lib/terminal/face/photo.ts', 'src/lib/terminal/face/queue.ts'].map((f) => [f, readFileSync(join(__dirname, '..', f), 'utf8')] as const);
  it('no file input, no capture attribute, no gallery picker anywhere in the face flow', () => {
    // mutant: an <input type="file"> is added
    for (const [f, src] of files) {
      expect(src, f).not.toMatch(/type=["']file["']|showOpenFilePicker|<input[^>]*accept=|capture=["']/);
    }
  });
  it('the models are served from our own origin: no CDN URL in the face flow', () => {
    for (const [f, src] of files) expect(src, f).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });
  it('the keypad keys are at least 44 px (64 px here) and the result lines carry no score', () => {
    const page = files[0]![1];
    // T-761: the keypad lives in its own module now
    expect(readFileSync(join(__dirname, '..', 'src/app/clock/Keypad.tsx'), 'utf8')).toMatch(/min-h-16/);
    // (comments may say the word; the rendered strings and code may not)
    const code = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/score|similarity/i);
  });
});
