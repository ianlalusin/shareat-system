/**
 * T-667 S3 - which app is this? Read from the `User-Agent`: the SharEat POS app (and the ERP app) append `ShareatShell/pos` or
 * `ShareatShell/erp` (T-667 S1). ⛔ Advisory ONLY: it chooses which sentence and which button the screen shows. It is never an input to
 * any authorization or to the set-up write (a browser can send any user agent), so nothing here can grant or refuse anything.
 */
export type AppCheck = 'pos' | 'erp' | 'browser';

export function appCheckOf(userAgent: string | null | undefined): AppCheck {
  const ua = userAgent ?? '';
  if (/ShareatShell\/pos\b/.test(ua)) return 'pos';
  if (/ShareatShell\/erp\b/.test(ua)) return 'erp';
  return 'browser';
}

export const APP_CHECK_LINE: Readonly<Record<AppCheck, string>> = {
  pos: 'You are in the SharEat POS app.',
  erp: 'This is the ERP app. Open SharEat POS to set up this tablet.',
  browser: 'This is a web browser. If you continue, THIS browser becomes a store tablet.',
};
