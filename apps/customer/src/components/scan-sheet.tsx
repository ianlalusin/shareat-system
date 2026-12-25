'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Strip } from '@/components/ui';
import { tokenFromScan } from '@/lib/qr-token';
import { useSheetA11y } from '@/lib/use-sheet-a11y';
import { backdropHandlers } from '@shareat/core/backdrop';

/** The browser's built-in barcode reader (Chrome and Android). Not in TypeScript's DOM types yet, so the little we use is written out here. No library. */
interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorCtor = new (options: { formats: string[] }) => Detector;
const detectorCtor = (): DetectorCtor | null => (typeof window === 'undefined' ? null : ((window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector ?? null));

/**
 * T-738 rule 5 - "Scan QR", one tap below the PIN boxes. Opens the phone camera in a sheet and reads the table QR with the browser's own reader; a phone without it is told to use its normal
 * camera app (the table QR is a link that opens this app and seats the diner). Nothing is stored; the video stops when the sheet closes.
 */
export function ScanSheet({ onToken, onClose }: { onToken: (token: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useSheetA11y(dialogRef, onClose);

  useEffect(() => {
    const Ctor = detectorCtor();
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) {
      setProblem('This phone cannot scan inside the app. Open your camera app and point it at the QR on your table.');
      return;
    }
    let stream: MediaStream | null = null;
    let alive = true;
    const reader = new Ctor({ formats: ['qr_code'] });
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then(async (s) => {
        if (!alive) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        const el = video.current;
        if (!el) return;
        el.srcObject = s;
        await el.play();
        const tick = async () => {
          if (!alive) return;
          try {
            const found = await reader.detect(el);
            const token = found.length > 0 ? tokenFromScan(found[0]!.rawValue) : null;
            if (token) return onToken(token);
            if (found.length > 0) setProblem('That is not a Shareat table code. Try the QR on your table.');
          } catch {
            /* a frame that cannot be read is skipped */
          }
          window.setTimeout(() => void tick(), 300);
        };
        void tick();
      })
      .catch(() => setProblem('The camera is blocked. Allow it for this page, or type the PIN instead.'));
    return () => {
      alive = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onToken]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="motion-backdrop fixed inset-0 z-30 flex items-end justify-center bg-foreground/50"
      {...backdropHandlers(onClose)}
    >
      <div ref={dialogRef} className="motion-sheet w-full max-w-md rounded-t-3xl bg-card p-4 text-card-foreground" role="dialog" aria-modal="true" aria-label="Scan the table QR">
        <p className="font-display text-xl font-bold">Scan the table QR</p>
        <video ref={video} playsInline muted className="mt-4 aspect-square w-full rounded-2xl bg-foreground object-cover" />
        {problem ? <Strip tone="warn" className="mt-4">{problem}</Strip> : null}
        <Button variant="secondary" className="mt-4 w-full" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>,
    document.body,
  );
}
