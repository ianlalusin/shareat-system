// @vitest-environment happy-dom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listPhoneRequestsAction: vi.fn(),
  listPhoneServiceAction: vi.fn(),
  recentlyServedAction: vi.fn(),
}));

vi.mock('../src/app/pos/refills/actions', () => ({
  acknowledgePhoneCallAction: vi.fn(),
  closePhoneBillRequestAction: vi.fn(),
  confirmPhoneGrillerAction: vi.fn(),
  confirmPhoneRequestAction: vi.fn(),
  declinePhoneGrillerAction: vi.fn(),
  declinePhoneRequestAction: vi.fn(),
  listPhoneRequestsAction: mocks.listPhoneRequestsAction,
  listPhoneServiceAction: mocks.listPhoneServiceAction,
}));

vi.mock('../src/app/pos/kitchen/actions', () => ({
  recentlyServedAction: mocks.recentlyServedAction,
}));

vi.mock('../src/app/pos/_payment/GrillerConfirm', () => ({
  GrillerConfirm: () => null,
}));

vi.mock('../src/lib/action-failure', () => ({
  actionFailureSentence: () => 'Failed',
  isNavigating: () => false,
}));

import { PhoneRequests } from '../src/app/pos/_orders/PhoneRequests';
import { RecentlyServed } from '../src/app/pos/_kitchen/RecentlyServed';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

describe('POS polling overlap guards', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  it('PhoneRequests serialises a version bump arriving during an in-flight poll without dropping it', async () => {
    const firstReq = deferred<{ ok: true; rows: [] }>();
    const firstSvc = deferred<{ ok: true; rows: []; grillerAmount: null }>();
    const secondReq = deferred<{ ok: true; rows: [] }>();
    const secondSvc = deferred<{ ok: true; rows: []; grillerAmount: null }>();

    mocks.listPhoneRequestsAction.mockReturnValueOnce(firstReq.promise).mockReturnValueOnce(secondReq.promise);
    mocks.listPhoneServiceAction.mockReturnValueOnce(firstSvc.promise).mockReturnValueOnce(secondSvc.promise);

    await act(async () => {
      root.render(h(PhoneRequests, { storeId: 's1', online: true, version: 1 }));
      await flush();
    });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(1);

    // Bump version while the first fetch is still pending: must NOT start a second concurrent fetch yet.
    await act(async () => {
      root.render(h(PhoneRequests, { storeId: 's1', online: true, version: 2 }));
      await flush();
    });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(1);

    // Resolving the first fetch triggers the single queued follow-up fetch.
    await act(async () => {
      firstReq.resolve({ ok: true, rows: [] });
      firstSvc.resolve({ ok: true, rows: [], grillerAmount: null });
      await flush();
    });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(2);

    await act(async () => {
      secondReq.resolve({ ok: true, rows: [] });
      secondSvc.resolve({ ok: true, rows: [], grillerAmount: null });
      await flush();
    });
    expect(mocks.listPhoneRequestsAction).toHaveBeenCalledTimes(2);
  });

  it('RecentlyServed skips overlapping visibilitychange polls while a fetch is in flight', async () => {
    const first = deferred<{ ok: true; tickets: [] }>();
    mocks.recentlyServedAction.mockReturnValueOnce(first.promise);

    await act(async () => {
      root.render(h(RecentlyServed, { storeId: 's1' }));
      await flush();
    });
    expect(mocks.recentlyServedAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
    });
    expect(mocks.recentlyServedAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ ok: true, tickets: [] });
      await flush();
    });
    expect(mocks.recentlyServedAction).toHaveBeenCalledTimes(1);
  });
});
