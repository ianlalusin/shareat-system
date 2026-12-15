/**
 * T-728 S4 - a QR code as one SVG path. `qrcode-generator` (already an ERP dependency) builds the module matrix on the server; every dark
 * module becomes one unit square in a single `<path>`, so a sheet of 200 labels stays small and prints sharp at any size.
 */
import qrcode from 'qrcode-generator';

/** The quiet zone a scanner needs around the code, in modules (the QR spec says 4; 2 is read by every phone and handheld and keeps a small label usable). */
export const QR_QUIET = 2;

export function qrSvg(text: string): { viewBox: string; d: string } {
  // Error level 'M', auto size (type 0): an item code is 8 characters, so this is the smallest version, and it survives a scuffed label.
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return { viewBox: `${-QR_QUIET} ${-QR_QUIET} ${n + QR_QUIET * 2} ${n + QR_QUIET * 2}`, d };
}
