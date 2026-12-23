import 'server-only';
/**
 * T-778 WO-3 — shared cross-origin (CORS) helper for `/api/site/*` (reused by WO-4).
 *
 * The public website lives on another origin (e.g. `https://shareat.net`). Cross-origin replies
 * (including `OPTIONS` preflights) are allowed ONLY for exact origins listed in
 * `SITE_ALLOWED_ORIGINS` (comma-separated). An empty setting allows NO cross-origin requests.
 * Wildcard `*` is never emitted even if placed in the env var, and credentials are never allowed.
 */

export function parseAllowedOrigins(raw: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const u = new URL(trimmed);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.origin === trimmed) {
        out.add(u.origin);
      }
    } catch {
      // Malformed entry ignored (fail closed).
    }
  }
  return out;
}

export function matchAllowedOrigin(
  req: Request,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const origin = (req.headers.get('origin') ?? '').trim();
  if (!origin || origin === '*') return null;
  const allowed = parseAllowedOrigins(env.SITE_ALLOWED_ORIGINS);
  return allowed.has(origin) ? origin : null;
}

/** Response headers for any `/api/site/*` reply. Emits `Access-Control-Allow-Origin` ONLY for exact listed origins. */
export function siteCorsHeaders(
  req: Request,
  methods: string,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const origin = matchAllowedOrigin(req, env);
  if (!origin) {
    return { vary: 'Origin' };
  }
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': methods,
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

/** Answer a CORS preflight (`OPTIONS`): 204 for exact listed origins, 403 without ACAO otherwise. */
export function handleSitePreflight(
  req: Request,
  methods: string,
  env: Record<string, string | undefined> = process.env,
): Response {
  const origin = matchAllowedOrigin(req, env);
  if (!origin) {
    return new Response(null, {
      status: 403,
      headers: { 'cache-control': 'no-store', vary: 'Origin' },
    });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'cache-control': 'no-store',
      ...siteCorsHeaders(req, methods, env),
    },
  });
}

/** Factory for Next.js `OPTIONS` route handlers on `/api/site/*` (reused by WO-4). */
export function makeSitePreflight(methods: string): (req: Request) => Response {
  return (req: Request) => handleSitePreflight(req, methods);
}
