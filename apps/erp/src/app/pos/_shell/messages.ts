/** T-526 - the sentences the shell says, in one place so the tests and the screens cannot drift. */
export const POS_NEEDS_INTERNET_ONCE = 'This tablet needs the internet once to load the menu.';
export const POS_TABLET_UNPAIRED_MESSAGE = 'This tablet was un-paired. Ask a manager to pair it again.';
/** The manager-facing sentence from work order T-530a for a conflict the server reports on a sent action. */
export const POS_CONFLICT_MESSAGE = "The server already holds a different change under one of this tablet's numbers, so that change was not saved. Tell a manager.";
export const POS_WRONG_ID_OR_PIN = 'Wrong Employee ID or PIN.';
/** C-16: the person is on this tablet's staff list but has never signed in here with the internet, so there is no PIN to check offline. */
export const POS_NO_OFFLINE_PIN = 'This tablet has no offline PIN for that person yet. Sign in once with the internet.';
export const POS_PIN_PAUSED = 'Too many wrong PINs for this Employee ID. Wait 5 minutes.';
export const POS_OFFLINE_SIGN_IN_EXPIRED = 'Offline sign-in has expired. Connect to the internet and sign in.';
export const POS_STORE_ACCESS_LOST = "You no longer have access to this store's POS.";
/** T-563 R4: sales made under another store's pairing that the server will not take under this one. They stay on the tablet. */
export const posHeldSalesMessage = (n: number): string =>
  `${n} ${n === 1 ? 'sale from another store is' : 'sales from another store are'} waiting on this tablet. Pair it back to that store to send them, or ask a manager.`;
export const posHttpErrorMessage = (status: number): string => `Something went wrong (HTTP ${status}). Tell a manager.`;
/** T-601 S3: the band every /pos screen shows while the store is in TEST mode, so nobody mistakes practice for a real sale. */
export const POS_TEST_BAND = 'TEST MODE — practice only. Nothing here is a real sale.';
/** The band's sentence for a store's mode: only `test` has one. */
export const testBandText = (mode: 'off' | 'test' | 'live' | undefined): string | null => (mode === 'test' ? POS_TEST_BAND : null);
/** T-621 S1: the quiet note while a new version waits for a safe moment (outbox empty, no payment open, online). Never a modal. */
export const POS_UPDATE_HELD = 'An update is ready. It loads when the waiting sales have sent.';
