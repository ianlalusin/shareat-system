/**
 * T-721 - which CustomerData the diner screens use. PRODUCTION NEVER USES THE FIXTURE (DEF-1026): a production build always gets the real server layer, and a screen with no real
 * data yet answers "Not available yet" rather than showing made-up prices. Outside production the sample fixture stays the default (a phone-sized walk-through with no server);
 * NEXT_PUBLIC_DINER_LIVE=1 swaps in the real layer for a test against a lane database.
 */
export type CustomerSource = 'fixture' | 'http';

export function chooseCustomerSource(env: { NODE_ENV?: string; NEXT_PUBLIC_DINER_LIVE?: string }): CustomerSource {
  if (env.NODE_ENV === 'production') return 'http';
  return env.NEXT_PUBLIC_DINER_LIVE === '1' ? 'http' : 'fixture';
}

export const customerSource = (): CustomerSource =>
  chooseCustomerSource({ NODE_ENV: process.env.NODE_ENV, NEXT_PUBLIC_DINER_LIVE: process.env.NEXT_PUBLIC_DINER_LIVE });
