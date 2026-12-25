/**
 * DEF-233 / T-246 — `/clock`, the wall-mounted kiosk, authenticates through Firebase entirely
 * separately from the ERP's `__session` cookie, so a manager holding an ERP session in the same
 * browser could otherwise see the full ERP sidebar/topbar on the kiosk. `AppShell` is a Server
 * Component and Next 16 does not support reading the current pathname from one
 * (`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/use-pathname.md`) — this is
 * the framework's supported answer: tag the request here, read the tag in `AppShell` via
 * `headers()`.
 *
 * T-785 S3: a browser holding a stockroom sign-in opens `/stockroom` only. This is the redirect; the refusal is `resolveActor`, which rejects that session on every page and action.
 *
 * ⚠️ **`middleware.ts` is deprecated in this Next version (16.3.2, installed) and renamed to
 * `proxy.ts`** — same capability, `middleware.md` says so verbatim. Do not rename this file back.
 *
 * ⛔ `{ request: { headers: requestHeaders } }`, never `{ headers: requestHeaders }` — the wrapped
 * form is what reaches a Server Component's `headers()`; the bare form instead exposes the header
 * to the CLIENT (`proxy.md`, "Setting Headers").
 */
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { KIOSK_HEADER } from './components/shell/kiosk';

const STOCKROOM = '/stockroom';
const KIOSK_TREES = ['/clock', '/pos', STOCKROOM];
const under = (path: string, tree: string) => path === tree || path.startsWith(`${tree}/`);

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const onStockroomPhone = request.cookies.has('__Host-shareat_stockroom') || request.cookies.has('shareat_stockroom');
  if (onStockroomPhone && !under(path, STOCKROOM)) {
    // A server action posts to the address of its page, so a write anywhere else is refused outright.
    if (request.method !== 'GET' && request.method !== 'HEAD') return new NextResponse('This phone opens the stockroom only.', { status: 403 });
    return NextResponse.redirect(new URL(STOCKROOM, request.url));
  }
  if (!KIOSK_TREES.some((tree) => under(path, tree))) return NextResponse.next();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(KIOSK_HEADER, '1');
  return NextResponse.next({ request: { headers: requestHeaders } });
}

// ⛔ Statically analysed at build time — cannot be built from a shared constant or a loop
// (middleware.md / proxy.md: "matcher values need to be constants"). The kiosk trees always run it (T-526 R1: `/pos`; the API doors under `/api/pos` are not matched).
// ⛔ The two wide entries match ONLY a request carrying a stockroom cookie, so nobody else's request or upload passes through the proxy.
export const config = {
  matcher: [
    '/clock',
    '/clock/:path*',
    '/pos',
    '/pos/:path*',
    '/stockroom',
    '/stockroom/:path*',
    { source: '/((?!_next/|api/|.*\\..*).*)', has: [{ type: 'cookie', key: '__Host-shareat_stockroom' }] },
    { source: '/((?!_next/|api/|.*\\..*).*)', has: [{ type: 'cookie', key: 'shareat_stockroom' }] },
  ],
};
