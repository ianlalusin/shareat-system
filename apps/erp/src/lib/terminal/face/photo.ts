/**
 * The selfie that goes to the private bucket: cropped round the face (so the picture shows the person, not the room behind them), at most 480 px on its long side and at
 * most 100 KB as a JPEG. T-659 S2. The arithmetic (`cropAround`, `scaleToFit`, `fitJpeg`) is pure and unit-tested; `captureFaceJpeg` is the thin canvas wrapper.
 * The device keeps no gallery and has no file input anywhere in this flow: the only way a picture exists is the camera frame that completed the challenge.
 */
export const PHOTO_MAX_SIDE = 480;
export const PHOTO_MAX_BYTES = 100 * 1024;
/** JPEG qualities tried from best to smallest until one fits. */
export const QUALITY_STEPS = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25] as const;
/** How much of the frame round the face box is kept: 60% extra on each side (hair, shoulders, a hint of the setting). */
const MARGIN = 0.6;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A square-ish crop round a face box, clamped to the frame. `box` is [x, y, width, height] in frame pixels. */
export function cropAround(box: readonly [number, number, number, number], frameW: number, frameH: number): Rect {
  const [bx, by, bw, bh] = box;
  const side = Math.max(bw, bh) * (1 + MARGIN * 2);
  const w = Math.min(frameW, side);
  const h = Math.min(frameH, side);
  const x = Math.max(0, Math.min(frameW - w, bx + bw / 2 - w / 2));
  const y = Math.max(0, Math.min(frameH - h, by + bh / 2 - h / 2));
  return { x, y, w, h };
}

/** The size that fits `max` on the long side, keeping the aspect ratio. Never scales up. */
export function scaleToFit(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** The best quality whose JPEG is within `maxBytes`, or null when even the smallest is too big. `encode` is the canvas in the browser and a stub in a test. */
export async function fitJpeg(encode: (quality: number) => Promise<Blob | null>, maxBytes: number): Promise<Blob | null> {
  for (const q of QUALITY_STEPS) {
    const blob = await encode(q);
    if (blob && blob.size > 0 && blob.size <= maxBytes) return blob;
  }
  return null;
}

/** Draw the face crop of the CURRENT video frame to a canvas and encode it. Null when it cannot be made small enough (the caller then sends the punch without a photo). */
export async function captureFaceJpeg(video: HTMLVideoElement, faceBox: readonly [number, number, number, number]): Promise<Blob | null> {
  const crop = cropAround(faceBox, video.videoWidth, video.videoHeight);
  const size = scaleToFit(crop.w, crop.h, PHOTO_MAX_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, size.w, size.h);
  return fitJpeg((q) => new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', q)), PHOTO_MAX_BYTES);
}
