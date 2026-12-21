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
  // T-756 (audit S-10, DEF-1048): the ERP's browser-safety headers (DEF-845), server build only: a static export cannot serve headers.
  // CSP is Report-Only first (tighter than ERP: no WASM eval); HSTS without `includeSubDomains` or preload.
  ...(cap
    ? {}
    : {
        poweredByHeader: false,
        async headers() {
          const customerCspReportOnly = [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https:",
            "font-src 'self' data:",
            "connect-src 'self' https:",
            "worker-src 'self' blob:",
            "media-src 'self'",
            "frame-ancestors 'none'",
            "object-src 'none'",
            "base-uri 'self'",
            // T-772: violations go to /api/diner/csp-report (the app log).
            'report-uri /api/diner/csp-report',
            'report-to csp',
          ].join('; ');
          return [
            {
              source: '/(.*)',
              headers: [
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
                { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
                { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
                { key: 'Content-Security-Policy-Report-Only', value: customerCspReportOnly },
                { key: 'Reporting-Endpoints', value: 'csp="/api/diner/csp-report"' },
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
