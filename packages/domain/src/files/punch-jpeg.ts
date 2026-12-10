/**
 * The server's own look at a clock tablet's selfie before it is stored (T-659 S4, BOSS ruling H2: "the photo is decoded server-side, real JPEG, size, before storing").
 * The tablet is a device we provisioned, but its bytes are still an upload: a renamed file, a polyglot with a payload after the picture, a decompression bomb (a 100 KB file that
 * declares 60 000 x 60 000 pixels) or a truncated frame must not become a stored object a reviewer's browser later opens.
 *
 * What it does: reads the header first (SOF dimensions) and refuses an oversized canvas BEFORE decoding; requires the Start/End-of-Image markers with NOTHING after the end;
 * then runs a real pixel decode (`jpeg-js`, pure JS, no native code) under a hard memory ceiling. Anything that does not decode is rejected. The original bytes are kept (no
 * re-encode: that would only degrade the picture); the caller stores them only when this returns ok.
 */
import jpeg from 'jpeg-js';

/** The longest side the tablet may send. The tablet aims at 480 px (`photo.ts`); a margin above that, never a megapixel photo. */
export const PUNCH_PHOTO_MAX_SIDE = 640;
/** Hard ceiling for the decoder's working memory. A 640 px frame needs about 1.2 MB of pixels. */
const DECODE_MEMORY_MB = 16;

export type PunchJpegVerdict = { ok: true; width: number; height: number } | { ok: false; why: string };

/** The declared size from the first start-of-frame marker, or null when the stream has none. Pure header walk, no decode. */
function declaredSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] as number;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = ((b[i + 2] as number) << 8) | (b[i + 3] as number);
    if (len < 2) return null;
    // SOF0..SOF15 except DHT (c4), JPG (c8) and DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = ((b[i + 5] as number) << 8) | (b[i + 6] as number);
      const width = ((b[i + 7] as number) << 8) | (b[i + 8] as number);
      return { width, height };
    }
    if (marker === 0xda) return null; // the scan began and no frame header was seen
    i += 2 + len;
  }
  return null;
}

export function inspectPunchJpeg(bytes: Uint8Array, opts: { maxBytes: number }): PunchJpegVerdict {
  if (bytes.length < 100 || bytes.length > opts.maxBytes) return { ok: false, why: 'size' };
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) return { ok: false, why: 'not a JPEG' };
  // The last two bytes must be End-of-Image: bytes after it are a payload riding on a picture.
  if (!(bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9)) return { ok: false, why: 'does not end at the end of the image' };
  const size = declaredSize(bytes);
  if (!size || size.width < 1 || size.height < 1) return { ok: false, why: 'no readable frame header' };
  if (Math.max(size.width, size.height) > PUNCH_PHOTO_MAX_SIDE) return { ok: false, why: 'dimensions too large' };
  try {
    const img = jpeg.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      useTArray: true,
      formatAsRGBA: false,
      maxMemoryUsageInMB: DECODE_MEMORY_MB,
      maxResolutionInMP: 1,
      tolerantDecoding: false,
    });
    if (img.width !== size.width || img.height !== size.height || img.data.length < img.width * img.height * 3) return { ok: false, why: 'decode disagrees with the header' };
    return { ok: true, width: img.width, height: img.height };
  } catch {
    return { ok: false, why: 'does not decode' };
  }
}
