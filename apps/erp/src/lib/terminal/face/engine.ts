/**
 * The on-device face engine: `@vladmandic/human` (MIT, pinned 3.3.6), its models served from OUR OWN origin (`/models/human/`, no CDN at run time, so the clock works with the
 * network pulled). T-659 S2. It does three jobs and nothing else: find the face, read it into the numbers the challenge needs (`FrameReading`), and compute the selfie's embedding.
 * It matches NOTHING: bible s5.3 keeps face templates off devices, so the embedding goes to the server, which compares it.
 *
 * Loaded ONCE per clock page session (`loadFaceEngine`), then warmed up, so the first real frame is not the slow one (target: under 3 s from passcode to capture).
 * Models used: blazeface (find), facemesh (landmarks: eyes, mouth, head turn), faceres (the 1024-number embedding). Human's antispoof / liveness models are NOT loaded in S2:
 * the random active challenge is the liveness check, and a second opinion that can wrongly refuse a real face at the till is added only if the Lipa trial shows spoof attempts.
 *
 * This file imports the library and the DOM, so it is client-only and is exercised in the browser check; the arithmetic that needs no camera (`readingFromMesh`) is exported and unit-tested.
 */
import type { FrameReading } from './challenge';

/** Where the models live. `apps/erp/public/models/human/`, copied from the pinned package (see its README there). */
export const MODEL_BASE_PATH = '/models/human/';
/** The embedding length of `faceres`. The server's EMBEDDING_DIM and the DB CHECK say the same number; a different length is refused here rather than sent. */
export const EMBEDDING_LENGTH = 1024;

type Pt = readonly number[];

const dist = (a: Pt, b: Pt): number => Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));

/** Eye aspect ratio from six mesh points: (|p2-p6| + |p3-p5|) / (2 |p1-p4|). Open is about 0.25 to 0.35, shut under 0.15. */
function eyeAspect(mesh: readonly Pt[], idx: readonly [number, number, number, number, number, number]): number {
  const p = idx.map((i) => mesh[i] as Pt);
  const width = dist(p[0] as Pt, p[3] as Pt);
  return width === 0 ? 0 : (dist(p[1] as Pt, p[5] as Pt) + dist(p[2] as Pt, p[4] as Pt)) / (2 * width);
}

/**
 * Turns a 468-point face mesh into the reading the challenge consumes. PURE.
 *  - eyes: MediaPipe indices, both eyes averaged.
 *  - mouth: corner to corner (61, 291) over cheek to cheek (234, 454).
 *  - head turn: the depth difference between the two outer eye corners (33, 263) over their width, as an angle. Index 33 is the PERSON's right eye (the camera sees it on
 *    the image's left), and a smaller z is nearer the camera: when the person turns to their right, that eye moves away, z33 - z263 grows, and the angle is positive.
 *    ⚠️ This sign is derived from the mesh geometry, not yet watched on a turning head: the real-camera check (Lipa tablet) is owed. It lives in this one expression.
 */
export function readingFromMesh(mesh: readonly Pt[], confidence: number, faces: number): FrameReading {
  if (mesh.length < 468) return { faces, eyeOpenness: 0, yaw: 0, mouthWidth: 0, confidence: 0 };
  const left = eyeAspect(mesh, [33, 160, 158, 133, 153, 144]);
  const right = eyeAspect(mesh, [362, 385, 387, 263, 373, 380]);
  const faceWidth = dist(mesh[234] as Pt, mesh[454] as Pt);
  const mouth = faceWidth === 0 ? 0 : dist(mesh[61] as Pt, mesh[291] as Pt) / faceWidth;
  const dx = (mesh[263]?.[0] ?? 0) - (mesh[33]?.[0] ?? 0);
  const dz = (mesh[33]?.[2] ?? 0) - (mesh[263]?.[2] ?? 0);
  const yaw = (Math.atan2(dz, Math.abs(dx) || 1) * 180) / Math.PI;
  return { faces, eyeOpenness: (left + right) / 2, yaw, mouthWidth: mouth, confidence };
}

export interface FaceEngine {
  /** One look at the current video frame. `null` = no face found. Cheap: no embedding. */
  read(video: HTMLVideoElement): Promise<FrameReading | null>;
  /** The selfie's embedding and the face box, on the SAME frame, or null when no readable face. Slow-ish (the 7 MB model): called once, on the capture frame. */
  describe(video: HTMLVideoElement): Promise<{ embedding: number[]; quality: number; box: [number, number, number, number] } | null>;
  dispose(): void;
}

const MIN_FACE_FRACTION = 0.22; // the face must be at least this share of the frame's width, or it is too far away to recognise

export async function loadFaceEngine(): Promise<FaceEngine> {
  const { Human } = await import('@vladmandic/human');
  const human = new Human({
    modelBasePath: MODEL_BASE_PATH,
    backend: 'webgl',
    debug: false,
    async: true,
    cacheSensitivity: 0,
    filter: { enabled: true, equalization: false, flip: false },
    face: {
      enabled: true,
      detector: { rotation: false, maxDetected: 2, minConfidence: 0.5, return: false },
      mesh: { enabled: true },
      iris: { enabled: false },
      description: { enabled: false },
      emotion: { enabled: false },
      antispoof: { enabled: false },
      liveness: { enabled: false },
    },
    body: { enabled: false },
    hand: { enabled: false },
    object: { enabled: false },
    gesture: { enabled: false },
    segmentation: { enabled: false },
  });
  await human.load();
  // Warm BOTH paths at load: the per-frame one and the embedding one. Measured cold, the first embedding took 5.3 s (the 7 MB model compiling its GPU programs on first use),
  // which would land on the first person's capture; warmed here it is paid before anyone is standing at the tablet.
  await human.warmup();
  await human.warmup({ face: { description: { enabled: true } } });

  return {
    async read(video) {
      const result = await human.detect(video);
      const faces = result.face ?? [];
      const f = faces[0];
      if (!f) return null;
      const wide = (f.box?.[2] ?? 0) / (video.videoWidth || 1);
      const confidence = wide < MIN_FACE_FRACTION ? 0 : Math.min(f.boxScore ?? 0, f.faceScore ?? 1);
      return readingFromMesh((f.mesh ?? []) as unknown as Pt[], confidence, faces.length);
    },
    async describe(video) {
      const result = await human.detect(video, { face: { description: { enabled: true } } });
      const f = result.face?.[0];
      if (!f || !f.embedding || f.embedding.length !== EMBEDDING_LENGTH) return null;
      return { embedding: Array.from(f.embedding), quality: Math.max(0, Math.min(1, f.score ?? 0)), box: f.box as [number, number, number, number] };
    },
    dispose() {
      // Human holds GPU memory; there is no teardown API beyond letting the instance go. Dropping the references is the whole job.
    },
  };
}
