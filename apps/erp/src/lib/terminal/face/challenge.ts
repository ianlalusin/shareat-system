/**
 * The liveness challenge: one random step the person must do before the camera takes the picture. T-659 S2. Spec: C:/shareat/659-spec.md S2.2.
 * PURE: it is fed one reading per camera frame and says waiting / done / failed. No camera, no model, no clock of its own, so every rule here is a plain unit test.
 *
 * WHY A RANDOM ACTIVE STEP. A passive check alone is beaten by a printed photo or a phone replaying a video (v1's blink check had that hole). A step chosen at random
 * when the person types their passcode cannot be pre-recorded. It is one step, in plain words, and the capture fires on the frame where it completes: there is no shutter.
 *
 * HOW EACH STEP COMPLETES (the frame it fires on is a GOOD frame: facing the camera, eyes open):
 *  - blink      : eyes seen open for a few frames, then closed, then open again. Fires on the first open frame after the blink.
 *  - turn_left / turn_right : head turned clearly the right way, then back to facing the camera. Fires on the facing frame.
 *  - smile      : the mouth widens clearly past this person's own relaxed mouth. Fires on the smiling frame.
 * "Left" and "right" are the PERSON'S left and right, as they would say them. The camera shows a mirror image; the reading's `yaw` is already the person's: positive = they turned
 * to their right. (The engine adapter owns that sign convention; a real-camera check at Lipa is still owed for it.)
 *
 * The numbers below are a vision heuristic, not a business rule: they say how an eye or a head looks in a frame, not what the business tolerates (the time allowed is the
 * `attendance.face_challenge_seconds` rule, passed in).
 */
export const CHALLENGE_KINDS = ['blink', 'turn_left', 'turn_right', 'smile'] as const;
export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

/** The plain sentence shown while waiting. */
export const CHALLENGE_SENTENCE: Record<ChallengeKind, string> = {
  blink: 'Look at the camera and blink',
  turn_left: 'Look at the camera, then turn your head to your left',
  turn_right: 'Look at the camera, then turn your head to your right',
  smile: 'Look at the camera and smile',
};

/** One camera frame, reduced to what the challenge needs. `null` from the engine means no face in the frame. */
export interface FrameReading {
  /** How many faces the detector found. Anything but 1 holds the challenge. */
  faces: number;
  /** Eye openness, 0 (shut) to about 0.4 (wide): the mean of both eyes' aspect ratio. */
  eyeOpenness: number;
  /** Head turn in degrees, from the PERSON's point of view: positive = turned to their right, negative = to their left. */
  yaw: number;
  /** Mouth width relative to face width. Compared with this person's own relaxed mouth, never to a fixed number. */
  mouthWidth: number;
  /** Detector confidence for this face, 0 to 1. */
  confidence: number;
}

export const TUNING = {
  /** Eyes count as open above this ratio, closed below the lower one (a gap, so flicker does not flip it). */
  eyeOpen: 0.22,
  eyeClosed: 0.16,
  /** Frames the eyes must be seen open before a blink counts (the person is looking at us, not just arriving). */
  openFramesBeforeBlink: 3,
  /** A head turn counts past this many degrees; "facing the camera" is inside the smaller one. */
  turnDegrees: 18,
  facingDegrees: 9,
  /** A smile counts when the mouth is this much wider than the person's own relaxed mouth, for this many frames in a row. */
  smileGain: 1.14,
  smileFrames: 2,
  /** Frames used to learn the relaxed mouth before a smile can count. */
  mouthBaselineFrames: 4,
  /** Below this the detector is guessing: the frame is ignored, and a capture is never taken on it. */
  minConfidence: 0.6,
} as const;

export type ChallengeState =
  | { state: 'waiting'; hint: string | null }
  | { state: 'done'; at: number }
  | { state: 'failed'; reason: 'timeout' };

/**
 * One challenge attempt. Construct it when the camera opens, `feed` it every frame, and capture on the frame that returns `done`.
 * `secondsAllowed` is the business rule; the clock is the caller's (`nowMs`), so a test drives it.
 */
export class ChallengeTracker {
  private readonly startedAt: number;
  private openFrames = 0;
  private sawClosed = false;
  private turned = false;
  private smileRun = 0;
  private mouthSamples: number[] = [];
  private finished: ChallengeState | null = null;

  constructor(
    readonly kind: ChallengeKind,
    private readonly secondsAllowed: number,
    startedAtMs: number,
  ) {
    this.startedAt = startedAtMs;
  }

  get startedAtMs(): number {
    return this.startedAt;
  }

  feed(frame: FrameReading | null, nowMs: number): ChallengeState {
    if (this.finished) return this.finished;
    if (nowMs - this.startedAt > this.secondsAllowed * 1000) return (this.finished = { state: 'failed', reason: 'timeout' });
    if (!frame || frame.faces === 0) return { state: 'waiting', hint: 'Look at the camera' };
    if (frame.faces > 1) return { state: 'waiting', hint: 'Only one person in the picture, please' };
    if (frame.confidence < TUNING.minConfidence) return { state: 'waiting', hint: 'Face the camera in good light' };

    const done = this.step(frame);
    if (done) return (this.finished = { state: 'done', at: nowMs });
    return { state: 'waiting', hint: null };
  }

  private step(f: FrameReading): boolean {
    const facing = Math.abs(f.yaw) <= TUNING.facingDegrees;
    switch (this.kind) {
      case 'blink': {
        if (f.eyeOpenness >= TUNING.eyeOpen) {
          if (this.sawClosed) return true; // open again after a blink: the frame to capture
          this.openFrames++;
        } else if (f.eyeOpenness <= TUNING.eyeClosed && this.openFrames >= TUNING.openFramesBeforeBlink) {
          this.sawClosed = true;
        }
        return false;
      }
      case 'turn_left':
      case 'turn_right': {
        const sign = this.kind === 'turn_right' ? 1 : -1;
        if (f.yaw * sign >= TUNING.turnDegrees) this.turned = true;
        // Back to facing the camera AFTER the turn: a turned head is a poor frame to recognise a face on.
        return this.turned && facing && f.eyeOpenness >= TUNING.eyeClosed;
      }
      case 'smile': {
        if (this.mouthSamples.length < TUNING.mouthBaselineFrames) {
          if (facing) this.mouthSamples.push(f.mouthWidth);
          return false;
        }
        const relaxed = this.mouthSamples.reduce((a, b) => a + b, 0) / this.mouthSamples.length;
        this.smileRun = facing && f.mouthWidth >= relaxed * TUNING.smileGain ? this.smileRun + 1 : 0;
        return this.smileRun >= TUNING.smileFrames && f.eyeOpenness >= TUNING.eyeClosed;
      }
    }
  }
}

/** A challenge kind chosen on the device (offline only; online the server picks and signs it). `random` in [0, 1) is injected so a test controls it. */
export function pickChallengeKind(random: number): ChallengeKind {
  return CHALLENGE_KINDS[Math.min(CHALLENGE_KINDS.length - 1, Math.floor(random * CHALLENGE_KINDS.length))] as ChallengeKind;
}
