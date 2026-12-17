'use client';

/**
 * W-05: the paper width and font of a receipt come from THIS tablet's saved printer (`app.printer`, set on the Printer screen), never from the ERP terminal.
 * Reads through the one existing reader, `loadSavedPrinter`. No printer saved yet: 58 mm, normal font (what the plugin would be told too).
 */
import { useEffect, useState } from 'react';
import { loadSavedPrinter, type SavedPrinter } from './native';
import type { PrintLayout } from './types';

export const layoutOfDevice = (saved: Pick<SavedPrinter, 'widthMm' | 'font'> | null): PrintLayout => ({ width: saved?.widthMm === 80 ? 80 : 58, font: saved?.font === 'small' ? 'small' : 'normal' });

/** The tablet's layout; the default until the saved printer has been read. */
export function useDeviceLayout(): PrintLayout {
  const [saved, setSaved] = useState<SavedPrinter | null>(null);
  useEffect(() => {
    let live = true;
    void loadSavedPrinter().then((p) => live && setSaved(p), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  return layoutOfDevice(saved);
}
