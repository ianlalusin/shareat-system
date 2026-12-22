/**
 * Regression test: the committed Plus Jakarta Sans body WOFF2 in both ERP and Customer must map
 * the Philippine Peso sign (₱, U+20B1) and core Latin/currency glyphs to real (non-zero) glyph IDs.
 * Zero-dependency parser using Node's built-in brotli decompressor.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const WOFF2_KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post',
  'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea',
  'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
  'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
  'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
  'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
  'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

function readUIntBase128(buf: Buffer, offset: number): [number, number] {
  let acc = 0;
  let off = offset;
  for (let i = 0; i < 5; i++) {
    const b = buf[off++]!;
    acc = (acc << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return [acc, off];
  }
  throw new Error('Invalid UIntBase128 in WOFF2 table directory');
}

function readWoff2Cmap(buf: Buffer): Buffer {
  if (buf.toString('ascii', 0, 4) !== 'wOF2') {
    throw new Error('File is not a WOFF2 font (missing wOF2 magic)');
  }
  const numTables = buf.readUInt16BE(12);
  const totalCompressedSize = buf.readUInt32BE(20);
  let off = 48;
  let streamOffset = 0;
  let cmapOff = -1;
  let cmapLen = 0;

  for (let i = 0; i < numTables; i++) {
    const flags = buf[off++]!;
    const tagIdx = flags & 0x3f;
    let tag: string;
    if (tagIdx === 63) {
      tag = buf.toString('ascii', off, off + 4);
      off += 4;
    } else {
      tag = WOFF2_KNOWN_TAGS[tagIdx]!;
    }
    const [origLen, o1] = readUIntBase128(buf, off);
    off = o1;
    const xformVer = (flags >> 6) & 0x03;
    const isGlyfLoca = tag === 'glyf' || tag === 'loca';
    let storedLen = origLen;
    if ((isGlyfLoca && xformVer !== 3) || (!isGlyfLoca && xformVer !== 0)) {
      const [xLen, o2] = readUIntBase128(buf, off);
      off = o2;
      storedLen = xLen;
    }
    if (tag === 'cmap') {
      cmapOff = streamOffset;
      cmapLen = storedLen;
    }
    streamOffset += storedLen;
  }

  if (cmapOff < 0) throw new Error('WOFF2 font is missing cmap table');
  const decompressed = brotliDecompressSync(buf.subarray(off, off + totalCompressedSize));
  return decompressed.subarray(cmapOff, cmapOff + cmapLen);
}

/** Returns the mapped glyph ID (> 0) for `targetCp`, or 0 if unmapped / mapped to `.notdef`. */
function glyphIdForCodepoint(buf: Buffer, targetCp: number): number {
  const cmap = readWoff2Cmap(buf);
  const numSubtables = cmap.readUInt16BE(2);

  for (let i = 0; i < numSubtables; i++) {
    const platformId = cmap.readUInt16BE(4 + i * 8);
    const encodingId = cmap.readUInt16BE(4 + i * 8 + 2);
    // Only inspect Unicode cmap subtables (platform 0, or Windows Unicode BMP/full 3/1 and 3/10)
    const isUnicode = platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;

    const subOff = cmap.readUInt32BE(4 + i * 8 + 4);
    const format = cmap.readUInt16BE(subOff);

    if (format === 4 && targetCp <= 0xffff) {
      const segCount = cmap.readUInt16BE(subOff + 6) / 2;
      const endCodes = subOff + 14;
      const startCodes = endCodes + segCount * 2 + 2;
      const idDeltas = startCodes + segCount * 2;
      const idRangeOffsets = idDeltas + segCount * 2;

      for (let s = 0; s < segCount; s++) {
        const end = cmap.readUInt16BE(endCodes + s * 2);
        const start = cmap.readUInt16BE(startCodes + s * 2);
        if (targetCp < start || targetCp > end || start === 0xffff) continue;

        const idDelta = cmap.readInt16BE(idDeltas + s * 2);
        const idRangeOffPos = idRangeOffsets + s * 2;
        const idRangeOffset = cmap.readUInt16BE(idRangeOffPos);

        if (idRangeOffset === 0) {
          const gid = (targetCp + idDelta) & 0xffff;
          if (gid !== 0) return gid;
        } else {
          const glyphIdPos = idRangeOffPos + idRangeOffset + (targetCp - start) * 2;
          const rawGid = cmap.readUInt16BE(glyphIdPos);
          if (rawGid !== 0) {
            const gid = (rawGid + idDelta) & 0xffff;
            if (gid !== 0) return gid;
          }
        }
      }
    } else if (format === 12) {
      const nGroups = cmap.readUInt32BE(subOff + 12);
      for (let g = 0; g < nGroups; g++) {
        const groupOff = subOff + 16 + g * 12;
        const start = cmap.readUInt32BE(groupOff);
        const end = cmap.readUInt32BE(groupOff + 4);
        const startGlyphId = cmap.readUInt32BE(groupOff + 8);
        if (targetCp >= start && targetCp <= end) {
          const gid = startGlyphId + (targetCp - start);
          if (gid !== 0) return gid;
        }
      }
    }
  }

  return 0;
}

const REQUIRED_CODEPOINTS: Array<[string, number]> = [
  ['₱ (Philippine Peso)', 0x20b1],
  ['A', 0x0041],
  ['0', 0x0030],
  ['9', 0x0039],
  ['Ñ', 0x00d1],
  ['ñ', 0x00f1],
  ['€', 0x20ac],
];

const ERP_BODY_FONT = join(root, 'apps', 'erp', 'src', 'app', 'fonts', 'plus-jakarta-sans-latin-peso-wght-normal.woff2');
const CUSTOMER_BODY_FONT = join(root, 'apps', 'customer', 'src', 'app', 'fonts', 'plus-jakarta-sans-latin-peso-wght-normal.woff2');
const ERP_DISPLAY_FONT = join(root, 'apps', 'erp', 'src', 'app', 'fonts', 'baloo-2-latin-wght-normal.woff2');

describe('Plus Jakarta Sans body font — Philippine Peso (U+20B1) glyph coverage', () => {
  it('non-vacuity: Baloo 2 Latin display font maps A to a real glyph and does not map ₱', () => {
    const baloo = readFileSync(ERP_DISPLAY_FONT);
    expect(glyphIdForCodepoint(baloo, 0x0041)).toBeGreaterThan(0);
    expect(glyphIdForCodepoint(baloo, 0x20b1)).toBe(0);
  });

  it('ERP and Customer body fonts exist, are byte-identical WOFF2 files, and map ₱ plus core Latin/currency glyphs', () => {
    expect(existsSync(ERP_BODY_FONT), `missing ${ERP_BODY_FONT}`).toBe(true);
    expect(existsSync(CUSTOMER_BODY_FONT), `missing ${CUSTOMER_BODY_FONT}`).toBe(true);

    const erpBytes = readFileSync(ERP_BODY_FONT);
    const customerBytes = readFileSync(CUSTOMER_BODY_FONT);
    expect(erpBytes.subarray(0, 4).toString('ascii')).toBe('wOF2');
    expect(erpBytes.equals(customerBytes)).toBe(true);

    for (const [label, cp] of REQUIRED_CODEPOINTS) {
      expect(glyphIdForCodepoint(erpBytes, cp), `${label} (U+${cp.toString(16).toUpperCase()}) must map to a non-zero glyph`).toBeGreaterThan(0);
    }
  });
});
