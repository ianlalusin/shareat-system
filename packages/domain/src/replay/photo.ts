/**
 * T-732 R1b S1 - the proof photo of a replayed supplier invoice. docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Photos").
 *
 * v2 takes evidence ONLY as a brokered file id, so the replay COPIES the v1 photo through the upload broker; it never links the v1 URL. The bytes come from an INJECTED reader
 * (`V1PhotoReader`): the live one needs a read-only Storage role on the v1 project (open question 2, Ian) and is not built here. No test touches Storage; the reader may be absent.
 *
 * A photo that cannot be had never refuses the invoice (BOSS ruling for S1): the invoice lands WITHOUT a file and the link records why (`photo: none | dead | type | unavailable`).
 * The one photo problem that does refuse is `too_large`: an image over the app-wide 1 MB ceiling is shrunk to fit (BOSS ruling on question 4: shrink, keep no original); only if it
 * cannot be shrunk (a PNG or WebP, which the server has no encoder for, or a JPEG that will not decode) does the invoice get refused "photo too large to store".
 */
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { isImageContentType, MAX_IMAGE_BYTES, PURPOSE_LIMITS } from '../files/limits';
import { fileBytesMatchType } from '../files/magic';

export type V1PhotoRead = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly why: 'missing' | 'dead' | 'unavailable' } | { readonly ok: false; readonly why: 'too_large'; readonly bytes: number };

/** The most a v1 photo may weigh before anything is decoded (15 MB): a bigger file is refused "photo too large", never opened. */
export const MAX_V1_PHOTO_BYTES = 15 * 1024 * 1024;

/** Reads the bytes of a v1 photo from its v1 path or URL. Read-only; injected. */
export interface V1PhotoReader {
  read(ref: string): Promise<V1PhotoRead>;
}

export type PhotoMissing = 'none' | 'dead' | 'type' | 'unavailable';

export type PhotoOutcome =
  | { readonly state: 'stored'; readonly bytes: Uint8Array; readonly contentType: string; readonly sha256: string; readonly originalBytes: number }
  | { readonly state: PhotoMissing }
  | { readonly state: 'too_large'; readonly megabytes: string };

const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
/** What the shrinker aims under: the ceiling less a margin for the re-encode of the stripped bytes. */
const TARGET_BYTES = MAX_IMAGE_BYTES - 50 * 1024;
/** Longest side then JPEG quality, most generous first: stop at the first that fits. */
const LADDER: readonly (readonly [number, number])[] = [[2400, 82], [2000, 76], [1600, 70], [1280, 64], [1024, 58], [800, 52]];
/** A phone photo is 12-50 MP; refuse a bomb that declares more. */
const MAX_MEGAPIXELS = 80;
const MAX_DECODE_MB = 900;

const mb = (n: number): string => (n / 1024 / 1024).toFixed(1);

/** The EXIF orientation (1-8) of a JPEG, or 1. Pure header walk. */
function exifOrientation(b: Uint8Array): number {
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1] as number;
    const len = ((b[i + 2] as number) << 8) | (b[i + 3] as number);
    if (marker === 0xe1 && len >= 16 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10; // TIFF header
      const le = b[t] === 0x49;
      const u16 = (o: number) => (le ? (b[o] as number) | ((b[o + 1] as number) << 8) : ((b[o] as number) << 8) | (b[o + 1] as number));
      const u32 = (o: number) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
      const ifd = t + u32(t + 4);
      const n = ifd + 2 <= b.length ? u16(ifd) : 0;
      for (let e = 0; e < n; e++) {
        const at = ifd + 2 + e * 12;
        if (at + 12 > b.length) break;
        if (u16(at) === 0x0112) {
          const v = u16(at + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    if (marker === 0xda) break;
    i += 2 + len;
  }
  return 1;
}

interface Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Rotates for EXIF orientations 3, 6 and 8 (the camera-held-sideways cases; mirrored ones are left). The re-encode drops the EXIF block, so the pixels must carry the turn. */
function orient(src: Raster, orientation: number): Raster {
  if (orientation !== 3 && orientation !== 6 && orientation !== 8) return src;
  const { width: w, height: h } = src;
  const swap = orientation !== 3;
  const out = new Uint8Array(src.data.length);
  const ow = swap ? h : w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = orientation === 3 ? w - 1 - x : orientation === 6 ? h - 1 - y : y;
      const ny = orientation === 3 ? h - 1 - y : orientation === 6 ? x : w - 1 - x;
      const s = (y * w + x) * 4;
      const d = (ny * ow + nx) * 4;
      out[d] = src.data[s] as number;
      out[d + 1] = src.data[s + 1] as number;
      out[d + 2] = src.data[s + 2] as number;
      out[d + 3] = src.data[s + 3] as number;
    }
  }
  return { width: swap ? h : w, height: swap ? w : h, data: out };
}

/** Box-average downscale so the longest side is `maxSide` (a no-op when it already is). */
function downscale(src: Raster, maxSide: number): Raster {
  const longest = Math.max(src.width, src.height);
  if (longest <= maxSide) return src;
  const f = maxSide / longest;
  const w = Math.max(1, Math.round(src.width * f));
  const h = Math.max(1, Math.round(src.height * f));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * src.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * src.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const s = (yy * src.width + xx) * 4;
          r += src.data[s] as number;
          g += src.data[s + 1] as number;
          b += src.data[s + 2] as number;
          n += 1;
        }
      }
      const d = (y * w + x) * 4;
      out[d] = Math.round(r / n);
      out[d + 1] = Math.round(g / n);
      out[d + 2] = Math.round(b / n);
      out[d + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Re-encodes a JPEG under the app-wide 1 MB image ceiling: decode (under a memory and size ceiling), turn it upright, then step down the longest side and the quality until it fits.
 * Pure JS (`jpeg-js`, already a dependency of this package). Returns null when the bytes will not decode or no step fits. The original is never kept.
 */
export function shrinkJpegToFit(bytes: Uint8Array, targetBytes: number = TARGET_BYTES): Uint8Array | null {
  let raster: Raster;
  try {
    const img = jpeg.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: MAX_MEGAPIXELS,
      maxMemoryUsageInMB: MAX_DECODE_MB,
    });
    raster = orient({ width: img.width, height: img.height, data: img.data }, exifOrientation(bytes));
  } catch {
    return null;
  }
  for (const [side, quality] of LADDER) {
    const scaled = downscale(raster, side);
    const out = jpeg.encode({ width: scaled.width, height: scaled.height, data: scaled.data }, quality).data;
    if (out.length <= targetBytes) return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  return null;
}

/** Reads and prepares one v1 photo for the broker. Never throws: every way it can fail is a named outcome. */
export async function preparePhoto(reader: V1PhotoReader | undefined, ref: string | null): Promise<PhotoOutcome> {
  if (!ref) return { state: 'none' };
  if (!reader) return { state: 'unavailable' };
  let read: V1PhotoRead;
  try {
    read = await reader.read(ref);
  } catch {
    return { state: 'dead' };
  }
  if (!read.ok && read.why === 'too_large') return { state: 'too_large', megabytes: mb(read.bytes) };
  if (!read.ok) return { state: read.why === 'missing' ? 'none' : read.why === 'unavailable' ? 'unavailable' : 'dead' };
  const original = read.bytes;
  if (original.length === 0) return { state: 'dead' };
  if (original.length > MAX_V1_PHOTO_BYTES) return { state: 'too_large', megabytes: mb(original.length) }; // before any decode
  // The declared type is not trusted: the first bytes decide, as the broker does.
  const contentType = TYPES.find((t) => fileBytesMatchType(t, original));
  if (!contentType) return { state: 'type' };
  const sha256 = createHash('sha256').update(original).digest('hex');
  let bytes = original;
  if (isImageContentType(contentType) && bytes.length > MAX_IMAGE_BYTES) {
    const shrunk = contentType === 'image/jpeg' ? shrinkJpegToFit(bytes) : null;
    if (!shrunk) return { state: 'too_large', megabytes: mb(original.length) };
    bytes = shrunk;
  }
  if (bytes.length > PURPOSE_LIMITS.receipt_photo.maxBytes) return { state: 'too_large', megabytes: mb(original.length) };
  return { state: 'stored', bytes, contentType, sha256, originalBytes: original.length };
}
