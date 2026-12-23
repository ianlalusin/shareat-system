import 'server-only';
import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { siteRepo, withSitePrincipal } from '@shareat/db';
import {
  isStoreLiveOnDate,
  listSiteStores,
  loadSitePackagesFeed,
  loadSiteShopMenu,
  quoteSiteOrder,
  type SiteFulfilment,
  type SiteQuoteLineInput,
} from '@shareat/domain';
import { RefusalError } from '@shareat/domain/refusal-leaf';
import { BodyTooLarge, json, readJsonObject } from '../lobby/http';
import { readSiteOrgId } from './config';
import { siteCorsHeaders } from './cors';
import { siteQuoteAllowed, siteReadAllowed } from './rate-limit';

/**
 * T-778 WO-3 — thin, cookie-free, read-only public HTTP handlers for `/api/site/*`.
 *
 * Every database read runs inside `withSitePrincipal(orgId, ...)` (`shareat_site`, migrations
 * 0360 + 0362), never as staff. Every reply carries `Cache-Control: no-store` and exact-origin
 * CORS headers from `SITE_ALLOWED_ORIGINS` (never `*`, no credentials).
 */

const GET_METHODS = 'GET, OPTIONS';
const POST_METHODS = 'POST, OPTIONS';

const SITE_SENTENCES = {
  unavailable: 'Online ordering is temporarily unavailable. Please try again later.',
  rateLimited: 'Too many requests. Please wait a minute and try again.',
  tooLarge: 'That request is too large.',
  badInput: 'Please check your order details and try again.',
  storeMissing: 'Choose a branch first.',
  storeNotFound: 'That branch is not available for online ordering.',
  unexpected: 'Something went wrong. Please try again in a moment.',
} as const;

function reply(req: Request, methods: string, status: number, body: Record<string, unknown>): Response {
  return json(status, body, siteCorsHeaders(req, methods));
}

function failReply(req: Request, methods: string, status: number, error: string): Response {
  return reply(req, methods, status, { ok: false, error });
}

function storeParamOf(req: Request): string | null {
  const url = new URL(req.url);
  const raw = (url.searchParams.get('store') ?? url.searchParams.get('storeId') ?? '').trim();
  return raw.length > 0 && raw.length <= 64 ? raw : null;
}

async function resolveLiveStore(orgId: string, storeRef: string) {
  const store = await withSitePrincipal(orgId, {}, (tx) => siteRepo.getLiveStoreByRef(tx, storeRef));
  if (!store) return null;
  if (!isStoreLiveOnDate(store.liveFrom, toBusinessDate(new Date()))) return null;
  return store;
}

async function guarded(req: Request, methods: string, route: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      return failReply(req, methods, 413, SITE_SENTENCES.tooLarge);
    }
    if (err instanceof RefusalError) {
      return failReply(req, methods, 422, err.userMessage);
    }
    logger.error({ route, err }, 'site read route failed');
    return failReply(req, methods, 500, SITE_SENTENCES.unexpected);
  }
}

export async function handleSiteStores(req: Request): Promise<Response> {
  return guarded(req, GET_METHODS, 'site.stores', async () => {
    if (!siteReadAllowed(req)) return failReply(req, GET_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, GET_METHODS, 503, SITE_SENTENCES.unavailable);

    const stores = await withSitePrincipal(orgId, {}, (tx) => listSiteStores(tx));
    return reply(req, GET_METHODS, 200, { ok: true, stores });
  });
}

export async function handleSiteMenu(req: Request): Promise<Response> {
  return guarded(req, GET_METHODS, 'site.menu', async () => {
    if (!siteReadAllowed(req)) return failReply(req, GET_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, GET_METHODS, 503, SITE_SENTENCES.unavailable);

    const ref = storeParamOf(req);
    if (!ref) return failReply(req, GET_METHODS, 400, SITE_SENTENCES.storeMissing);

    const store = await resolveLiveStore(orgId, ref);
    if (!store) return failReply(req, GET_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const menu = await withSitePrincipal(orgId, { storeId: store.storeId }, (tx) =>
      loadSiteShopMenu(tx, orgId, store),
    );
    if (!menu.open) {
      return reply(req, GET_METHODS, 200, {
        ok: true,
        open: false,
        storeId: menu.storeId,
        storeCode: menu.storeCode,
        storeName: menu.storeName,
        currency: menu.currency,
        categories: [],
        items: [],
        config: menu.config,
      });
    }
    return reply(req, GET_METHODS, 200, { ...menu });
  });
}

export async function handleSitePackages(req: Request): Promise<Response> {
  return guarded(req, GET_METHODS, 'site.packages', async () => {
    if (!siteReadAllowed(req)) return failReply(req, GET_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, GET_METHODS, 503, SITE_SENTENCES.unavailable);

    const ref = storeParamOf(req);
    if (!ref) return failReply(req, GET_METHODS, 400, SITE_SENTENCES.storeMissing);

    const store = await resolveLiveStore(orgId, ref);
    if (!store) return failReply(req, GET_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const feed = await withSitePrincipal(orgId, { storeId: store.storeId }, (tx) =>
      loadSitePackagesFeed(tx, orgId, store),
    );
    return reply(req, GET_METHODS, 200, { ...feed });
  });
}

function parseQuoteLines(raw: unknown): SiteQuoteLineInput[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SiteQuoteLineInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    if (typeof obj.menuItemId !== 'string' || typeof obj.variantId !== 'string' || typeof obj.quantity !== 'number') {
      return null;
    }
    let optionValueIds: string[] | undefined;
    if (obj.optionValueIds !== undefined) {
      if (!Array.isArray(obj.optionValueIds) || obj.optionValueIds.some((v) => typeof v !== 'string')) {
        return null;
      }
      optionValueIds = obj.optionValueIds as string[];
    }
    out.push({
      menuItemId: obj.menuItemId,
      variantId: obj.variantId,
      quantity: obj.quantity,
      ...(optionValueIds ? { optionValueIds } : {}),
    });
  }
  return out;
}

export async function handleSiteQuote(req: Request): Promise<Response> {
  return guarded(req, POST_METHODS, 'site.quote', async () => {
    if (!siteQuoteAllowed(req)) return failReply(req, POST_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, POST_METHODS, 503, SITE_SENTENCES.unavailable);

    const body = await readJsonObject(req);
    if (!body) return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);

    const rawRef = typeof body.store === 'string' ? body.store.trim() : typeof body.storeId === 'string' ? body.storeId.trim() : '';
    if (!rawRef || rawRef.length > 64) return failReply(req, POST_METHODS, 400, SITE_SENTENCES.storeMissing);

    const lines = parseQuoteLines(body.lines);
    if (!lines) return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);

    const fulfilment = body.fulfilment as SiteFulfilment;
    const geoLat = typeof body.geoLat === 'number' ? body.geoLat : body.geoLat === null || body.geoLat === undefined ? null : NaN;
    const geoLng = typeof body.geoLng === 'number' ? body.geoLng : body.geoLng === null || body.geoLng === undefined ? null : NaN;
    if ((geoLat !== null && !Number.isFinite(geoLat)) || (geoLng !== null && !Number.isFinite(geoLng))) {
      return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);
    }

    const store = await resolveLiveStore(orgId, rawRef);
    if (!store) return failReply(req, POST_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const quote = await withSitePrincipal(orgId, { storeId: store.storeId }, (tx) =>
      quoteSiteOrder(tx, orgId, store, { fulfilment, lines, geoLat, geoLng }),
    );
    return reply(req, POST_METHODS, 200, { ...quote });
  });
}
