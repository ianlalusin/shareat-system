import 'server-only';
import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { siteRepo, withSitePrincipal } from '@shareat/db';
import {
  isStoreLiveOnDate,
  listSiteStores,
  priceQuoteFromShopMenu,
  RefusalError,
  signSiteMenuPhoto,
  sitePackagesFeedOf,
  siteShopMenuAt,
  siteStoreCoords,
  type SiteFulfilment,
  type SiteQuoteLineInput,
} from '@shareat/domain';
import { BodyTooLarge, json, readJsonObject } from '../lobby/http';
import { readSiteOrgId } from './config';
import { siteCorsHeaders } from './cors';
import { cachedMenuSource } from './menu-cache';
import { sitePhotoAllowed, siteQuoteAllowed, siteReadAllowed } from './rate-limit';

/**
 * T-778 WO-3 — thin, cookie-free, read-only public HTTP handlers for `/api/site/*`.
 *
 * Every database read runs inside `withSitePrincipal(orgId, ...)` (`shareat_site`, migrations
 * 0360 + 0362), never as staff. Every reply carries `Cache-Control: no-store` and exact-origin
 * CORS headers from `SITE_ALLOWED_ORIGINS` (never `*`, no credentials).
 */

const GET_METHODS = 'GET, OPTIONS';
const POST_METHODS = 'POST, OPTIONS';

export const SITE_SENTENCES = {
  unavailable: 'Online ordering is temporarily unavailable. Please try again later.',
  rateLimited: 'Too many requests. Please wait a minute and try again.',
  tooLarge: 'That request is too large.',
  badInput: 'Please check your order details and try again.',
  storeMissing: 'Choose a branch first.',
  storeNotFound: 'That branch is not available for online ordering.',
  unexpected: 'Something went wrong. Please try again in a moment.',
} as const;

export function reply(req: Request, methods: string, status: number, body: Record<string, unknown>): Response {
  return json(status, body, siteCorsHeaders(req, methods));
}

export function failReply(req: Request, methods: string, status: number, error: string): Response {
  return reply(req, methods, status, { ok: false, error });
}

const CONTROL_CHARS = /\p{Cc}/u;

/** The branch asked for, or the sentence to refuse it with. */
export function storeRefOf(raw: string): { ref: string } | { error: string } {
  if (CONTROL_CHARS.test(raw)) return { error: SITE_SENTENCES.badInput };
  const ref = raw.trim();
  return ref.length > 0 && ref.length <= 64 ? { ref } : { error: SITE_SENTENCES.storeMissing };
}

function storeParamOf(req: Request): ReturnType<typeof storeRefOf> {
  const url = new URL(req.url);
  return storeRefOf(url.searchParams.get('store') ?? url.searchParams.get('storeId') ?? '');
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

    const asked = storeParamOf(req);
    if ('error' in asked) return failReply(req, GET_METHODS, 400, asked.error);

    const store = await resolveLiveStore(orgId, asked.ref);
    if (!store) return failReply(req, GET_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const menu = await siteShopMenuAt(store, new Date(), () => cachedMenuSource(orgId, store.storeId));
    return reply(req, GET_METHODS, 200, { ...menu });
  });
}

/** T-778 WO-9b: dish photo redirect signed for 120s. Anything short of a full yes is one uniform 404. */
export async function handleSiteMenuPhoto(req: Request): Promise<Response> {
  return guarded(req, GET_METHODS, 'site.menu-photo', async () => {
    if (!sitePhotoAllowed(req)) return failReply(req, GET_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, GET_METHODS, 503, SITE_SENTENCES.unavailable);

    const notFound = () => new Response('', { status: 404, headers: { ...siteCorsHeaders(req, GET_METHODS), 'cache-control': 'no-store' } });
    const asked = storeParamOf(req);
    if ('error' in asked) return notFound();
    const itemId = new URL(req.url).searchParams.get('item') ?? '';
    if (!itemId) return notFound();

    const store = await resolveLiveStore(orgId, asked.ref);
    if (!store) return notFound();

    const signed = await signSiteMenuPhoto(orgId, store, itemId, () => cachedMenuSource(orgId, store.storeId));
    if (!signed) return notFound();
    return new Response('', {
      status: 302,
      headers: {
        ...siteCorsHeaders(req, GET_METHODS),
        location: signed.url,
        'cache-control': `private, max-age=${Math.max(0, signed.expiresInSeconds - 10)}`,
      },
    });
  });
}

export async function handleSitePackages(req: Request): Promise<Response> {
  return guarded(req, GET_METHODS, 'site.packages', async () => {
    if (!siteReadAllowed(req)) return failReply(req, GET_METHODS, 429, SITE_SENTENCES.rateLimited);
    const orgId = readSiteOrgId();
    if (!orgId) return failReply(req, GET_METHODS, 503, SITE_SENTENCES.unavailable);

    const asked = storeParamOf(req);
    if ('error' in asked) return failReply(req, GET_METHODS, 400, asked.error);

    const store = await resolveLiveStore(orgId, asked.ref);
    if (!store) return failReply(req, GET_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const { projected } = await cachedMenuSource(orgId, store.storeId);
    const feed = sitePackagesFeedOf(store, projected);
    return reply(req, GET_METHODS, 200, { ...feed });
  });
}

export function parseQuoteLines(raw: unknown): SiteQuoteLineInput[] | null {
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

    const named = body.store ?? body.storeId ?? '';
    const wrongType = [body.store, body.storeId].some((v) => v !== undefined && typeof v !== 'string');
    if (wrongType || typeof named !== 'string' || typeof body.fulfilment !== 'string') {
      return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);
    }
    const asked = storeRefOf(named);
    if ('error' in asked) return failReply(req, POST_METHODS, 400, asked.error);

    const lines = parseQuoteLines(body.lines);
    if (!lines) return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);

    const fulfilment = body.fulfilment as SiteFulfilment;
    const geoLat = typeof body.geoLat === 'number' ? body.geoLat : body.geoLat === null || body.geoLat === undefined ? null : NaN;
    const geoLng = typeof body.geoLng === 'number' ? body.geoLng : body.geoLng === null || body.geoLng === undefined ? null : NaN;
    if ((geoLat !== null && !Number.isFinite(geoLat)) || (geoLng !== null && !Number.isFinite(geoLng))) {
      return failReply(req, POST_METHODS, 400, SITE_SENTENCES.badInput);
    }

    const store = await resolveLiveStore(orgId, asked.ref);
    if (!store) return failReply(req, POST_METHODS, 404, SITE_SENTENCES.storeNotFound);

    const menu = await siteShopMenuAt(store, new Date(), () => cachedMenuSource(orgId, store.storeId));
    const quote = priceQuoteFromShopMenu(menu, siteStoreCoords(store), { fulfilment, lines, geoLat, geoLng });
    return reply(req, POST_METHODS, 200, { ...quote });
  });
}
