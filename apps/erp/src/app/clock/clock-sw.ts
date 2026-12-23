/**
 * T-774 - the page's side of `public/clock-sw.js`. Production only (dev files are not hashed). Every failure is swallowed: the clock must work without a worker.
 * ⛔ `navigator.serviceWorker.ready` is never used: it follows the URL the document was first loaded at, which may be a POS or sign-in page.
 */

/** Must equal the constants in `public/clock-sw.js` (a test pins them). */
export const CLOCK_SW_PREFIX = 'shareat-clock-';
export const CLOCK_SW_SHELL_KEY = '/clock-shell';
export const CLOCK_SW_ACTIVATE = 'clock-activate-now';
export const CLOCK_SW_PRECACHE = 'clock-precache';

export interface ClockGateInput {
  /** Firestore punches not yet acknowledged; null = not known yet. */
  pendingPunches: number | null;
  /** Face punches in the tablet's own queue; null = could not be read. */
  facePhotos: number | null;
  online: boolean;
  /** Nobody has touched the screen for a while and no punch is half done. */
  idle: boolean;
}

export const mayActivateClockUpdate = (i: ClockGateInput): boolean => i.pendingPunches === 0 && i.facePhotos === 0 && i.online && i.idle;

export async function tryClockUpdate(state: Omit<ClockGateInput, 'facePhotos'>, deps: { facePhotos: () => Promise<number>; activate: () => Promise<void> }): Promise<void> {
  const facePhotos = await deps.facePhotos().catch(() => null);
  if (mayActivateClockUpdate({ ...state, facePhotos })) await deps.activate();
}

const supported = () => process.env.NODE_ENV === 'production' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

function sendLoadedFiles(reg: ServiceWorkerRegistration): void {
  const urls = performance
    .getEntriesByType('resource')
    .map((e) => e.name)
    .filter((n) => n.startsWith(`${location.origin}/_next/static/`));
  reg.active?.postMessage({ type: CLOCK_SW_PRECACHE, urls });
}

export async function registerClockServiceWorker(): Promise<void> {
  if (!supported()) return;
  try {
    const reg = await navigator.serviceWorker.register(`/clock-sw.js?v=${process.env.NEXT_PUBLIC_POS_SW_VERSION ?? 'dev'}`, { scope: '/clock', updateViaCache: 'none' });
    if (reg.active) return sendLoadedFiles(reg);
    const first = reg.installing ?? reg.waiting;
    first?.addEventListener('statechange', () => {
      if (first.state === 'activated') sendLoadedFiles(reg);
    });
  } catch (err) {
    console.error('[clock sw] the offline worker did not register', err instanceof Error ? err.name : 'unknown');
  }
}

/** Saves anything loaded since (the camera code arrives late) and retries whatever failed before. */
export async function refreshClockPrecache(): Promise<void> {
  if (!supported() || !navigator.onLine) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/clock');
    if (reg) sendLoadedFiles(reg);
  } catch {
    // the next round tries again
  }
}

/** Lets a waiting worker take over, then reloads once. Call only through `tryClockUpdate`. */
export async function activateClockUpdate(): Promise<void> {
  if (!supported()) return;
  try {
    const sw = navigator.serviceWorker;
    const reg = await sw.getRegistration('/clock');
    if (!reg?.waiting || !sw.controller) return;
    sw.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    reg.waiting.postMessage({ type: CLOCK_SW_ACTIVATE });
  } catch {
    // the old code keeps running; the next check tries again
  }
}
