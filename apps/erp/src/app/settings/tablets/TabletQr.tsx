'use client';

/**
 * T-766 S1 - draws the link QR as plain SVG (the encoder is `qrcode-generator`, already in this app for the clock token). Error level L (the string is short, so the modules stay large
 * and a tablet camera reads them from across a desk), a 4-module quiet zone, up to 480 px wide and never wider than its box. Black on white is the QR's own colour pair, not a design token.
 * The string lives in the caller's memory only: nothing here stores, logs or re-renders it anywhere but this SVG.
 */
import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

const QUIET = 4;

export function TabletQr({ value, label }: { value: string; label: string }) {
  const { size, cells } = useMemo(() => {
    const qr = qrcode(0, 'L');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    const dark: { r: number; c: number }[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push({ r, c });
    return { size: n + QUIET * 2, cells: dark };
  }, [value]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="aspect-square w-full max-w-[480px] bg-white" role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      {cells.map(({ r, c }) => (
        <rect key={`${r}-${c}`} x={c + QUIET} y={r + QUIET} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}
