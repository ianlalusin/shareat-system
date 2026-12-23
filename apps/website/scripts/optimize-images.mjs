#!/usr/bin/env node
// Generates every optimised image the site serves from public/ (WP-S1).
//   npm run optimize:images
// Idempotent: a job is skipped when its output exists and is newer than its
// source, or (for PNG → WebP jobs whose source has already been deleted) when
// the output exists and the source is gone. In-place resizes are skipped once
// the file is already at or under the target width.
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

// libvips holds source files open on Windows; with its cache on, rewriting or
// deleting a file sharp has read fails. Inputs are also passed as buffers.
sharp.cache(false);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const ICON_SRC = join(ROOT, "assets/logo/shareat logo 2024.png");
const LOCKUP_SRC = join(ROOT, "assets/logo/panaflex.jpg");
const CREAM = "#FBF4E4";
const WHITE = "#FFFFFF";

const rel = (p) => relative(ROOT, p).replaceAll("\\", "/");
const kb = (p) => `${(statSync(p).size / 1024).toFixed(1)} KB`;
let written = 0;
let skipped = 0;

function isFresh(src, out) {
  return existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs;
}

function skip(out, why) {
  skipped++;
  console.log(`skip   ${rel(out)} (${why})`);
}

function done(out) {
  written++;
  console.log(`wrote  ${rel(out)} ${kb(out)}`);
}

// Square icon from the icon-only mark: whole canvas scaled down, centred, no distortion.
function iconPipeline(size, background) {
  let img = sharp(ICON_SRC).resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } });
  if (background) img = img.flatten({ background });
  return img.png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 });
}

async function icon(outName, size, background) {
  const out = join(PUBLIC, outName);
  // Size check too: logo-icon.png pre-exists as a 3000px copy that may be newer than the source.
  if (isFresh(ICON_SRC, out) && (await sharp(out).metadata()).width === size) return skip(out, "up to date");
  await iconPipeline(size, background).toFile(out);
  done(out);
}

// favicon.ico: a single 32×32 PNG wrapped in an ICO container (PNG-in-ICO is
// supported by every current browser). sharp cannot write .ico itself.
async function faviconIco() {
  const out = join(PUBLIC, "favicon.ico");
  if (isFresh(ICON_SRC, out)) return skip(out, "up to date");
  const png = await iconPipeline(32).toBuffer();
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // image count
  header.writeUInt8(32, 6); // width
  header.writeUInt8(32, 7); // height
  header.writeUInt8(0, 8); // palette colours
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // colour planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14); // image size
  header.writeUInt32LE(22, 18); // image offset
  writeFileSync(out, Buffer.concat([header, png]));
  done(out);
}

async function ogDefault() {
  const out = join(PUBLIC, "og-default.jpg");
  if (isFresh(LOCKUP_SRC, out)) return skip(out, "up to date");
  const lockup = await sharp(LOCKUP_SRC).resize(1000, 520, { fit: "inside" }).toBuffer();
  await sharp({ create: { width: 1200, height: 630, channels: 3, background: CREAM } })
    .composite([{ input: lockup, gravity: "center" }])
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(out);
  done(out);
}

// Resize a JPEG in place (same name) to a maximum width.
async function resizeInPlace(name, width) {
  const file = join(PUBLIC, name);
  const input = readFileSync(file);
  const meta = await sharp(input).metadata();
  if (meta.width <= width) return skip(file, `already ${meta.width}px wide`);
  const buf = await sharp(input).resize({ width }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  writeFileSync(file, buf);
  done(file);
}

// PNG → WebP at display size, then delete the PNG it replaced.
async function toWebp(name, maxWidth, quality) {
  const src = join(PUBLIC, name);
  const out = src.replace(/\.png$/, ".webp");
  if (!existsSync(src)) {
    if (existsSync(out)) return skip(out, "source already replaced");
    throw new Error(`missing source and output: ${rel(src)}`);
  }
  if (!isFresh(src, out)) {
    await sharp(readFileSync(src)).resize({ width: maxWidth, withoutEnlargement: true }).webp({ quality, effort: 6 }).toFile(out);
    done(out);
  } else {
    skip(out, "up to date");
  }
  unlinkSync(src);
  console.log(`delete ${rel(src)}`);
}

// Responsive width variants (WP-S1b): <base>-<w>w.webp siblings of an existing
// 1200 px WebP, same quality. The 1200 px file stays the largest candidate.
async function variants(name, widths, quality = 80) {
  const src = join(PUBLIC, name);
  if (!existsSync(src)) throw new Error(`missing variant source: ${rel(src)}`);
  for (const w of widths) {
    const out = src.replace(/\.webp$/, `-${w}w.webp`);
    if (isFresh(src, out)) {
      skip(out, "up to date");
      continue;
    }
    await sharp(readFileSync(src)).resize({ width: w, withoutEnlargement: true }).webp({ quality, effort: 6 }).toFile(out);
    done(out);
  }
}

// 2a — favicon and icon set
await faviconIco();
await icon("favicon-32.png", 32);
await icon("apple-touch-icon.png", 180, WHITE);
await icon("icon-192.png", 192);
await icon("icon-512.png", 512);
await icon("logo-icon.png", 256);
await icon("logo-icon-512.png", 512);

// 2b — share image and brand lockups
await ogDefault();
await resizeInPlace("logo-horizontal.jpg", 1600);
await resizeInPlace("logo-stacked.jpg", 1200);

// 2c — heavy PNGs → WebP
for (const n of [1, 2, 3, 4, 5]) await toWebp(`menu/takeout/${n}.png`, 1200, 80);
await toWebp("banners/more-sharelebrations.png", 1800, 80);
for (const name of [
  "promos/10plus2.png",
  "promos/10plus2-mechanics.png",
  "promos/barkada-bundle.png",
  "promos/squad-bundle.png",
  "promos/1.png",
  "promos/2.png",
  "promos/5.png",
  "promos/mothers-day-2026.png",
]) {
  await toWebp(name, 1200, 80);
}

// WP-S1b — responsive variants (not for the unused promos/1, promos/2, mothers-day-2026)
for (const n of [1, 2, 3, 4, 5]) await variants(`menu/takeout/${n}.webp`, [480, 800]);
// Christmas set posters (1080 px masters in public/takeout) → small versions for the set cards.
for (const n of [1, 2, 3, 4, 5]) await variants(`takeout/xmas-set-${n}.webp`, [480, 800]);
for (const name of [
  "promos/10plus2.webp",
  "promos/10plus2-mechanics.webp",
  "promos/barkada-bundle.webp",
  "promos/squad-bundle.webp",
  "promos/5.webp",
]) {
  await variants(name, [480, 800]);
}

console.log(`\n${written} written, ${skipped} skipped`);
