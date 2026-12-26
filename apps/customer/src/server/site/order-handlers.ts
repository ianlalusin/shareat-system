import 'server-only';
import { logger } from '@shareat/core/logger';
import { pgErrorOf } from '@shareat/db/pg-error';
import { getSiteOrderStatus, listMySiteOrders, placeSiteOrder, RefusalError } from '@shareat/domain';
import { BodyTooLarge, readJsonObject } from '../lobby/http';
import { readSiteOrderSecret, readSiteOrgId } from './config';
import { failReply, parseQuoteLines, reply, SITE_SENTENCES, storeRefOf } from './handlers';
import { siteOrderAllowed, siteQuoteAllowed, siteReadAllowed } from './rate-limit';

/**
 * T-778 WO-4 - the three public order routes. Tokens travel in the body. An error is logged as its class and SQLSTATE only: a database error
 * message carries the query's values, which here are a person's details.
 */
const METHODS = 'POST, OPTIONS';

const PRICE_CHANGED = 'Prices changed. Please check your new total.';

interface Ctx {
  readonly orgId: string;
  readonly secret: string;
  readonly body: Record<string, unknown>;
}

async function orderPost(req: Request, route: string, allowed: (req: Request) => boolean, run: (ctx: Ctx) => Promise<Response>): Promise<Response> {
  try {
    if (!allowed(req)) return failReply(req, METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    const secret = readSiteOrderSecret();
    if (!orgId || !secret) return failReply(req, METHODS, 503, SITE_SENTENCES.unavailable);
    const body = await readJsonObject(req);
    if (!body) return failReply(req, METHODS, 400, SITE_SENTENCES.badInput);
    return await run({ orgId, secret, body });
  } catch (err) {
    if (err instanceof BodyTooLarge) return failReply(req, METHODS, 413, SITE_SENTENCES.tooLarge);
    if (err instanceof RefusalError) return failReply(req, METHODS, (err as { status?: number }).status ?? 422, err.userMessage);
    logger.error({ route, error: err instanceof Error ? err.name : 'unknown', sqlstate: pgErrorOf(err)?.code }, 'site order route failed');
    return failReply(req, METHODS, 500, SITE_SENTENCES.unexpected);
  }
}

/** The named text fields (absent or null = ''), or null when one is not text. */
function textFields<K extends string>(body: Record<string, unknown>, keys: readonly K[]): Record<K, string> | null {
  const out = {} as Record<K, string>;
  for (const key of keys) {
    const value = body[key] ?? '';
    if (typeof value !== 'string') return null;
    out[key] = value;
  }
  return out;
}

const pinOf = (value: unknown): number | null | undefined =>
  value === null || value === undefined ? null : typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export async function handleSiteOrder(req: Request): Promise<Response> {
  return orderPost(req, 'site.order', siteQuoteAllowed, async ({ orgId, secret, body }) => {
    const text = textFields(body, ['name', 'phone', 'email', 'fulfilment', 'address', 'addressNotes', 'notes', 'payMethod']);
    const lines = parseQuoteLines(body.lines);
    const geoLat = pinOf(body.geoLat);
    const geoLng = pinOf(body.geoLng);
    const total = body.total ?? null;
    if (!text || !lines || geoLat === undefined || geoLng === undefined || (total !== null && typeof total !== 'string' && typeof total !== 'number')) {
      return failReply(req, METHODS, 400, SITE_SENTENCES.badInput);
    }
    const named = body.store ?? body.storeId;
    const asked = storeRefOf(typeof named === 'string' ? named : '');
    if ('error' in asked) return failReply(req, METHODS, 400, asked.error);

    const out = await placeSiteOrder({
      ...text,
      orgId,
      secret,
      checkoutToken: body.checkoutToken,
      store: asked.ref,
      geoLat,
      geoLng,
      lines,
      shownTotal: typeof total === 'number' ? total.toFixed(2) : total,
      admitAddress: (limit) => siteOrderAllowed(req, limit),
    });
    if (out.kind === 'price_changed') return reply(req, METHODS, 409, { ok: false, error: PRICE_CHANGED, quote: out.quote });
    const { kind: _kind, ...placed } = out;
    return reply(req, METHODS, 200, { ok: true, ...placed });
  });
}

export async function handleSiteOrderStatus(req: Request): Promise<Response> {
  return orderPost(req, 'site.order-status', siteReadAllowed, async ({ orgId, secret, body }) => {
    const orderId = typeof body.orderId === 'string' ? body.orderId : '';
    const out = await getSiteOrderStatus({ orgId, secret, orderId, token: body.token, sessionToken: body.sessionToken });
    return reply(req, METHODS, 200, { ...out });
  });
}

export async function handleSiteMyOrders(req: Request): Promise<Response> {
  return orderPost(req, 'site.my-orders', siteReadAllowed, async ({ orgId, secret, body }) => {
    const named = body.store ?? body.storeId;
    const asked = storeRefOf(typeof named === 'string' ? named : '');
    if ('error' in asked) return failReply(req, METHODS, 400, asked.error);
    const out = await listMySiteOrders({ orgId, secret, sessionToken: body.sessionToken, store: asked.ref });
    return reply(req, METHODS, 200, { ...out });
  });
}
