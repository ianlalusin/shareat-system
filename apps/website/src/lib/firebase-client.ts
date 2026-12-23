// Browser-side Firebase init for the shareat-website project.
// Config comes from PUBLIC_* env vars (Astro inlines these into the client
// bundle). The Firebase web apiKey is not a secret; App Check + Firestore
// rules are what gate access. See SETUP.md for the required .env keys.

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  getToken,
  type AppCheck,
} from "firebase/app-check";

const firebaseConfig = {
  apiKey: import.meta.env.PUBLIC_FIREBASE_API_KEY,
  authDomain: import.meta.env.PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.PUBLIC_FIREBASE_APP_ID,
};

let app: FirebaseApp | null = null;
let appCheck: AppCheck | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!app) {
    app = getApps()[0] ?? initializeApp(firebaseConfig);
  }
  return app;
}

export function getAppCheckInstance(): AppCheck {
  if (!appCheck) {
    appCheck = initializeAppCheck(getFirebaseApp(), {
      provider: new ReCaptchaV3Provider(import.meta.env.PUBLIC_RECAPTCHA_V3_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  }
  return appCheck;
}

// Header object carrying an App Check token. Returns {} if a token can't be
// minted so the caller still makes the request (the function will 401).
// Pass forceRefresh=true to bypass the SDK cache and mint a brand-new token —
// used to recover from a stale/expired token that the server rejected.
//
// Optional bounded wait ({ boundedWaitMs }), used ONLY by the general chat
// widget: when a blocker stops the reCAPTCHA script outright, getToken() never
// settles (the SDK's script loader has no error or timeout path). After
// boundedWaitMs we give up and send no token (the chat server then treats the
// visitor as unverified), and further bounded calls skip the wait for
// APP_CHECK_WAIT.backoffMs, or until the late token arrives (a slow browser is
// verified again at once). Without the option the behaviour is the original
// one: wait for getToken however long it takes, no skip. Shop, checkout, OTP,
// reservations and order chat rely on that. Exported so tests can shorten the
// backoff; nothing else writes it.
export type AppCheckWaitOptions = { boundedWaitMs?: number };
export const APP_CHECK_WAIT = { backoffMs: 60000 };
let skipTokenUntil = 0;

export async function appCheckHeader(
  forceRefresh = false,
  opts: AppCheckWaitOptions = {},
): Promise<Record<string, string>> {
  const waitMs = opts.boundedWaitMs;
  if (!(typeof waitMs === "number" && waitMs > 0)) {
    try {
      const { token } = await getToken(getAppCheckInstance(), forceRefresh);
      return { "X-Firebase-AppCheck": token };
    } catch {
      return {};
    }
  }

  if (Date.now() < skipTokenUntil) return {};
  const TIMED_OUT = Symbol("timeout");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = getToken(getAppCheckInstance(), forceRefresh);
    const result = await Promise.race([
      pending,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), waitMs);
      }),
    ]);
    if (result === TIMED_OUT) {
      skipTokenUntil = Date.now() + APP_CHECK_WAIT.backoffMs;
      // Merely slow, not blocked: once the token arrives, stop skipping.
      pending.then(
        () => {
          skipTokenUntil = 0;
        },
        () => {},
      );
      return {};
    }
    return { "X-Firebase-AppCheck": result.token };
  } catch {
    return {};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Plain fetch for the PUBLIC read endpoints (reservation-locations, chat-locations,
// storefront-stores, storefront-catalog). These carry no App Check gate since WP-S2c,
// so calling them must NOT touch getAppCheckInstance() — that is what keeps reCAPTCHA
// (346 KB, loaded twice) off the page until a visitor actually starts a form.
export function publicFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { method: "GET", ...init });
}

// fetch() wrapper that attaches an App Check token and, if the server rejects it
// with 401 (commonly a stale/expired token), forces a fresh token and retries
// once. Centralises App Check handling for all /api/* calls.
export async function appCheckedFetch(
  input: string,
  init: RequestInit = {},
  opts: AppCheckWaitOptions = {},
): Promise<Response> {
  const call = async (forceRefresh: boolean) => {
    const headers = { ...(init.headers || {}), ...(await appCheckHeader(forceRefresh, opts)) };
    return fetch(input, { ...init, headers });
  };
  const res = await call(false);
  if (res.status !== 401) return res;
  return call(true);
}
