import type { CapacitorConfig } from '@capacitor/cli';

// T-532 S2: a remote-URL shell. The ERP serves the screens; the APK is rebuilt only when native code changes.
// T-661: the same source builds two apps. SHELL_TARGET (set at `cap sync` time) picks which: pos (default) or erp.
// POS_SHELL_MODE=emulator (also at `cap sync` time) points the TEST build at the dev server on the host PC.
const TARGETS = {
  pos: { appId: 'net.shareat.erppos', appName: 'SharEat POS', path: '/pos' },
  erp: { appId: 'net.shareat.erp2', appName: 'SharEat ERP', path: '/' },
} as const;

const target = process.env.SHELL_TARGET ?? 'pos';
if (!(target in TARGETS)) throw new Error(`Unknown SHELL_TARGET "${target}" (expected pos or erp)`);
const t = TARGETS[target as keyof typeof TARGETS];
const emulator = process.env.POS_SHELL_MODE === 'emulator';

const config: CapacitorConfig = {
  appId: t.appId,
  appName: t.appName,
  webDir: 'www',
  // T-667 S1: the page can tell which app it runs in ("ShareatShell/pos" or "ShareatShell/erp"); advisory only, never authorization.
  appendUserAgent: `ShareatShell/${target}`,
  server: emulator
    ? { url: `http://10.0.2.2:9008${t.path}`, cleartext: true, allowNavigation: ['10.0.2.2'] }
    : { url: `https://erp2.shareat.net${t.path === '/' ? '' : t.path}`, allowNavigation: ['erp2.shareat.net'] },
};

export default config;
