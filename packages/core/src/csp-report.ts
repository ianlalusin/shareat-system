import { logger } from './logger';

/**
 * T-772 - CSP Report-Only violations, cleaned for the server log. Browsers send them unauthenticated, so everything here treats the body as hostile:
 * it is size-capped, parsed without ever throwing, and cut down to fields that carry no personal data. A join link carries a bearer token in `?t=`, so a
 * page or source URL keeps its PATH only; a blocked URL keeps scheme + host; a script sample is at most 40 characters and never a URL.
 */
export const CSP_REPORT_MAX_BYTES = 16 * 1024;
export const CSP_REPORTS_PER_MINUTE = 120;
export const CSP_MAX_VIOLATIONS_PER_REQUEST = 20;
const CSP_TYPES = new Set(['application/csp-report', 'application/reports+json']);

export interface CspViolation {
  directive: string;
  blocked: string;
  page: string;
  source: string;
  line?: number;
  column?: number;
  disposition?: 'report' | 'enforce';
  sample?: string;
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);

function parsedUrl(s: string): URL | null {
  try {
    return new URL(s);
  } catch {
    return null;
  }
}
/** The URL's path, no host, query or fragment. */
const pathOnly = (s: string): string => parsedUrl(s)?.pathname.slice(0, 200) ?? '';
/** Origin + path, no query or fragment (non-URL text such as `inline` is dropped). */
const originAndPath = (s: string): string => {
  const u = parsedUrl(s);
  return u && u.host ? `${u.protocol}//${u.host}${u.pathname}`.slice(0, 200) : '';
};
/** A keyword the browser sent (`inline`, `eval`, `wasm-eval`, `data`, `blob`, `self`) stays as sent; a URL is cut to scheme + host. */
function blockedOf(s: string): string {
  if (/^[a-z][a-z-]{0,20}$/.test(s)) return s;
  const u = parsedUrl(s);
  return u ? (u.host ? `${u.protocol}//${u.host}` : u.protocol.slice(0, -1)).slice(0, 100) : '';
}

function violationOf(r: Raw, fallbackPage: string): CspViolation | null {
  const dir = str(r['effective-directive'] || r.effectiveDirective || r['violated-directive'] || r.violatedDirective)
    .split(/\s/)[0]!
    .toLowerCase();
  if (!/^[a-z][a-z-]{0,39}$/.test(dir)) return null;
  const sampleRaw = str(r['script-sample'] || r.sample).slice(0, 40);
  const disposition = str(r.disposition);
  const line = num(r['line-number'] ?? r.lineNumber);
  const column = num(r['column-number'] ?? r.columnNumber);
  return {
    directive: dir,
    blocked: blockedOf(str(r['blocked-uri'] ?? r.blockedURL)),
    page: pathOnly(str(r['document-uri'] || r.documentURL) || fallbackPage),
    source: originAndPath(str(r['source-file'] ?? r.sourceFile)),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(disposition === 'report' || disposition === 'enforce' ? { disposition } : {}),
    ...(sampleRaw && !/^[a-z][a-z0-9+.-]*:\/\//i.test(sampleRaw) ? { sample: sampleRaw } : {}),
  };
}

/** Both report formats (legacy `report-uri` and the Reporting API's `report-to`); never throws; at most 20 violations. */
export function parseCspReports(contentType: string, body: string): CspViolation[] {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return [];
  }
  const out: CspViolation[] = [];
  const add = (r: unknown, page: string) => {
    if (out.length >= CSP_MAX_VIOLATIONS_PER_REQUEST || !isRaw(r)) return;
    const v = violationOf(r, page);
    if (v) out.push(v);
  };
  if (type === 'application/csp-report') {
    if (isRaw(json)) add(json['csp-report'], '');
  } else if (type === 'application/reports+json' && Array.isArray(json)) {
    for (const rep of json) if (isRaw(rep) && rep.type === 'csp-violation') add(rep.body, str(rep.url));
  }
  return out;
}

/**
 * The whole route: 415 for another content type, 413 for a body over 16 KB (counted on real bytes), then one `warn` line per violation (event `csp.violation`) while
 * `allow()` says yes - past the limit the rest are dropped silently. Always 204 otherwise. No raw body, address, cookie or user agent is ever logged.
 */
export async function handleCspReport(req: Request, app: 'erp' | 'customer', allow: () => boolean): Promise<Response> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!CSP_TYPES.has(type)) return new Response(null, { status: 415 });
  if (Number(req.headers.get('content-length')) > CSP_REPORT_MAX_BYTES) return new Response(null, { status: 413 });
  let text = '';
  if (req.body) {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CSP_REPORT_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    text = new TextDecoder().decode(Buffer.concat(chunks));
  }
  for (const v of parseCspReports(type, text)) {
    if (!allow()) break;
    logger.warn({ event: 'csp.violation', surface: app, ...v }, 'csp violation');
  }
  return new Response(null, { status: 204 });
}
