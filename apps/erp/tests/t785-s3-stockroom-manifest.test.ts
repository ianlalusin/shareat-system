import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { metadata } from '../src/app/stockroom/layout';

/** T-785 S3: the home screen icon opens the stockroom full screen. */
const PUBLIC = join(__dirname, '..', 'public');

describe('/stockroom as a home screen app', () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC, 'stockroom.webmanifest'), 'utf8')) as { start_url: string; scope: string; display: string; icons: { src: string; sizes: string }[] };

  it('the page names the manifest, which opens /stockroom standalone with icons that exist', () => {
    expect(metadata.manifest).toBe('/stockroom.webmanifest');
    expect([manifest.start_url, manifest.scope, manifest.display]).toEqual(['/stockroom', '/stockroom', 'standalone']);
    expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512']);
    for (const i of manifest.icons) expect(existsSync(join(PUBLIC, i.src)), i.src).toBe(true);
  });
});
