/**
 * T-671 S4 (v1: the kitchen screen beeps when a new ticket arrives) - the pure part, and the one browser call.
 * `newTicketLineIds` says which lines of a poll are NEW to this screen: the very first poll is never new (opening the screen must not beep for the whole board), a line the
 * screen has already seen is never new (a refresh, a part-serve and the clock tick all keep the same line id), and a line the cook just recalled is not new to them (`quiet`).
 * `beep` plays a short tone; a browser lets sound start only after the person has tapped the page once, so `soundReady` says whether that has happened and the screen shows
 * "Tap to turn on sound" until it does.
 */
export function newTicketLineIds(seen: ReadonlySet<string> | null, lineIds: readonly string[], quiet: ReadonlySet<string> = new Set()): string[] {
  if (seen === null) return [];
  return lineIds.filter((id) => !seen.has(id) && !quiet.has(id));
}

interface Osc {
  type: string;
  frequency: { setValueAtTime: (v: number, t: number) => void };
  connect: (n: unknown) => void;
  start: (t: number) => void;
  stop: (t: number) => void;
}
interface Gain {
  gain: { setValueAtTime: (v: number, t: number) => void; exponentialRampToValueAtTime: (v: number, t: number) => void };
  connect: (n: unknown) => void;
}
interface Ctx {
  state: string;
  resume: () => Promise<void>;
  currentTime: number;
  destination: unknown;
  createOscillator: () => Osc;
  createGain: () => Gain;
}

export interface NewTicketSound {
  /** True once the audio context is running (a tap, or an earlier tap on this page). */
  ready: () => boolean;
  /** Try to start the audio context (call it from a tap, and once on mount: a page already tapped starts at once). Never throws; no audio support = silent. */
  turnOn: () => Promise<boolean>;
  /** A short two-note beep. Does nothing until the context is running. */
  beep: () => boolean;
}

/** One per Kitchen screen: the state lives in the closure, so a new screen starts clean and nothing here needs a test-only reset. */
export function createSound(): NewTicketSound {
  let audio: Ctx | null = null;
  let ready = false;
  return {
    ready: () => ready,
    async turnOn() {
      try {
        const g = globalThis as unknown as { AudioContext?: new () => Ctx; webkitAudioContext?: new () => Ctx };
        const Ctor = g.AudioContext ?? g.webkitAudioContext;
        if (!Ctor) return false;
        audio ??= new Ctor();
        if (audio.state === 'suspended') await audio.resume();
        ready = audio.state === 'running';
      } catch {
        ready = false;
      }
      return ready;
    },
    beep() {
      if (!ready || !audio) return false;
      try {
        const t = audio.currentTime;
        const gain = audio.createGain();
        gain.connect(audio.destination);
        gain.gain.setValueAtTime(0.25, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
        const osc = audio.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, t);
        osc.frequency.setValueAtTime(1175, t + 0.15);
        osc.connect(gain);
        osc.start(t);
        osc.stop(t + 0.36);
        return true;
      } catch {
        return false;
      }
    },
  };
}
