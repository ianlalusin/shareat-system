/**
 * T-760 S-16: the two sentences the set-up page can send a visitor to the sign-in page with. A page cannot set the signed flash cookie (only an action or a route can), so the page says WHICH
 * sentence with a closed word in the address (`?why=`), and the sign-in page looks the sentence up here. Nothing the address carries is ever shown as text.
 */
/** ⚠️ Ratified wording (T-232 §2.4). Absent, expired, malformed and tampered all say this one thing, because they all need the same action from the person reading it. */
export const SETUP_WINDOW_CLOSED = 'Your setup window has closed. Sign in again to continue.';
export const SETUP_ALREADY_DONE = 'This system is already set up.';

export const SETUP_WHY_SENTENCES: Readonly<Record<string, string>> = {
  'setup-closed': SETUP_WINDOW_CLOSED,
  'setup-done': SETUP_ALREADY_DONE,
};
