import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  RefusalError: class extends Error {
    constructor(message: string, readonly userMessage: string, readonly status?: number) {
      super(message);
    }
  },
  placeSiteOrder: vi.fn(),
  getSiteOrderStatus: vi.fn(),
  listMySiteOrders: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@shareat/db', () => ({ withSitePrincipal: vi.fn(), siteRepo: {}, RefusalError: mocks.RefusalError }));
vi.mock('@shareat/core/logger', () => ({ logger: { error: mocks.error, warn: mocks.error, info: mocks.error, debug: mocks.error } }));
vi.mock('@shareat/domain', () => ({
  RefusalError: mocks.RefusalError,
  placeSiteOrder: mocks.placeSiteOrder,
  getSiteOrderStatus: mocks.getSiteOrderStatus,
  listMySiteOrders: mocks.listMySiteOrders,
}));

import { buildV2OrderPayload, cartTotalCentavos } from '../../apps/website/src/lib/shop-data';
import { handleSiteOrder } from '../../apps/customer/src/server/site/order-handlers';
import { siteRateLimitTestControl } from '../../apps/customer/src/server/site/rate-limit';

beforeEach(() => {
  vi.clearAllMocks();
  siteRateLimitTestControl.reset();
  process.env.LOBBY_ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  process.env.SITE_CHECKOUT_TOKEN_SECRET = 'contract-test-secret-of-thirty-two-chars';
  process.env.SITE_ALLOWED_ORIGINS = 'https://shareat.net';
  mocks.placeSiteOrder.mockResolvedValue({
    kind: 'placed',
    orderId: '99999999-9999-4999-8999-999999999999',
    publicToken: 'pt',
    status: 'placed',
    total: '510.00',
    sessionToken: 'st',
  });
});

describe('T-778 WO-9b — website order body contract against the real v2 handler', () => {
  it('buildV2OrderPayload is accepted verbatim by handleSiteOrder with exact centavo total', async () => {
    const items = [
      {
        productId: '22222222-2222-4222-8222-222222222222',
        variantId: '33333333-3333-4333-8333-333333333333',
        unitPrice: 215,
        unitPriceText: '215.00',
        qty: 2,
        modifiers: [{ valueId: '44444444-4444-4444-8444-444444444444', priceDelta: 15, priceDeltaText: '15.00' }],
      },
    ];
    const body = buildV2OrderPayload({
      storeCode: 'LIPA',
      checkoutToken: 'tok.sig',
      name: 'Customer',
      phone: '',
      email: '',
      fulfilment: 'delivery',
      address: '123 St',
      addressNotes: 'Gate',
      notes: 'No spice',
      geoLat: 13.94,
      geoLng: 121.14,
      payMethod: 'cod',
      items,
      totalCentavos: cartTotalCentavos(items, '50.00'),
    });

    const req = new Request('https://order.example/api/site/order', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.42', origin: 'https://shareat.net' },
      body: JSON.stringify(body),
    });

    const res = await handleSiteOrder(req);
    expect(res.status).toBe(200);
    expect(mocks.placeSiteOrder).toHaveBeenCalledTimes(1);
    expect(mocks.placeSiteOrder.mock.calls[0]![0]).toMatchObject({
      store: 'LIPA',
      checkoutToken: 'tok.sig',
      name: 'Customer',
      phone: '',
      email: '',
      fulfilment: 'delivery',
      address: '123 St',
      addressNotes: 'Gate',
      notes: 'No spice',
      geoLat: 13.94,
      geoLng: 121.14,
      payMethod: 'cod',
      shownTotal: '510.00',
      lines: [
        {
          menuItemId: '22222222-2222-4222-8222-222222222222',
          variantId: '33333333-3333-4333-8333-333333333333',
          quantity: 2,
          optionValueIds: ['44444444-4444-4444-8444-444444444444'],
        },
      ],
    });
  });
});
