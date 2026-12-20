'use client';

/**
 * T-766 S1 - the tablet's camera for "Scan code". Back camera first, Flip camera, Cancel. Reads the QR with the browser's own `BarcodeDetector` when it has one, otherwise decodes frames
 * with the bundled `jsqr` (so it does not depend on the WebView). Pattern: apps/customer's ScanSheet and the clock's camera handling (an app may not import another app's files).
 *
 * ⛔ Every camera track is stopped on a read, on Cancel, on Flip (before the next opens), on unmount and when the page is hidden. The scanned string is passed straight to `onCode` and is
 * NEVER stored here (no state, storage, history, clipboard or console); anything that is not a tablet code by its prefix is ignored with one sentence.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { TABLET_SETUP_HREF } from './tablet-copy';

const PREFIX = 'shareat-tablet:';
const FRAME_MS = 250;
const MAX_SIDE = 640;

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorCtor = new (options: { formats: string[] }) => Detector;
const detectorCtor = (): DetectorCtor | null => (typeof window === 'undefined' ? null : ((window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector ?? null));

export function CodeScanner({ onCode, onCancel }: { onCode: (scanned: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [problem, setProblem] = useState<string | null>(null);
  const [noCamera, setNoCamera] = useState(false);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  useEffect(() => {
    alive.current = true;
    const onHide = () => {
      if (document.visibilityState === 'hidden') stop();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', stop);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setNoCamera(true);
      return;
    }
    let timer: number | undefined;
    let cancelled = false;
    stop();
    void (async () => {
      let s: MediaStream;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing } }, audio: false });
      } catch {
        if (!cancelled) setNoCamera(true);
        return;
      }
      if (cancelled || !alive.current) return s.getTracks().forEach((t) => t.stop());
      stream.current = s;
      const el = video.current;
      if (!el) return stop();
      el.srcObject = s;
      try {
        await el.play();
      } catch {
        /* a play() refused until the user taps: the frames below still wait for it */
      }
      const Native = detectorCtor();
      const reader = Native ? new Native({ formats: ['qr_code'] }) : null;
      const decode = reader ? null : (await import('jsqr')).default;
      const tick = async () => {
        if (cancelled || !alive.current || !stream.current) return;
        let value: string | null = null;
        try {
          if (reader) {
            value = (await reader.detect(el))[0]?.rawValue ?? null;
          } else if (decode && el.videoWidth > 0) {
            const scale = Math.min(1, MAX_SIDE / Math.max(el.videoWidth, el.videoHeight));
            const w = Math.max(1, Math.round(el.videoWidth * scale));
            const h = Math.max(1, Math.round(el.videoHeight * scale));
            const c = (canvas.current ??= document.createElement('canvas'));
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(el, 0, 0, w, h);
              value = decode(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null;
            }
          }
        } catch {
          value = null; // a frame that cannot be read is skipped
        }
        if (value !== null) {
          if (value.startsWith(PREFIX)) {
            stop();
            onCode(value);
            return;
          }
          setProblem('That is not a tablet code. Scan the code shown on the Tablets page.');
        }
        timer = window.setTimeout(() => void tick(), FRAME_MS);
      };
      void tick();
    })();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      stop();
    };
  }, [facing, onCode, stop]);

  if (noCamera) {
    return (
      <div className="space-y-2">
        <p role="status" className="text-sm font-semibold text-warning-ink">
          The camera is not available. Allow it for this app, or set this tablet up by signing in.
        </p>
        <a href={TABLET_SETUP_HREF} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2">
          Set up by signing in
        </a>
        <Button variant="secondary" icon={null} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <video ref={video} playsInline muted className="aspect-square w-full bg-ink object-cover" aria-label="Camera" />
      {problem ? (
        <p role="status" className="text-sm font-semibold text-warning-ink">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" icon={null} onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}>
          Flip camera
        </Button>
        <Button variant="secondary" icon={null} onClick={() => { stop(); onCancel(); }}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
