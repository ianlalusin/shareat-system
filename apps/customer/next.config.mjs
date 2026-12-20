import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Two build modes (T-417 ruling 3): default = server build (`next start`);
// BUILD_TARGET=capacitor = static export to out/ for the Android APK.
const cap = process.env.BUILD_TARGET === 'capacitor';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // @shareat/core, @shareat/db and @shareat/domain are TypeScript source: compile them with the app.
  // postgres and pino stay external (T-455 S3: the lobby route handlers are the only code that reaches them).
  transpilePackages: ['@shareat/core', '@shareat/db', '@shareat/domain'],
  serverExternalPackages: ['postgres', 'pino'],
  trailingSlash: cap,
  images: { unoptimized: cap },
  ...(cap ? { output: 'export' } : {}),
  // T-756 (audit S-10, DEF-1048): the ERP's four browser-safety headers (DEF-845), server build only: a static export cannot serve headers.
  // No CSP yet (it needs testing against the inline scripts); HSTS without `includeSubDomains` or preload.
  ...(cap
    ? {}
    : {
        poweredByHeader: false,
        async headers() {
          return [
            {
              source: '/(.*)',
              headers: [
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
              ],
            },
          ];
        },
      }),
  typescript: { ignoreBuildErrors: false },
  // Resolve from the monorepo root so Turbopack does not warn about a foreign lockfile.
  turbopack: { root: join(here, '..', '..') },
};

export default nextConfig;
