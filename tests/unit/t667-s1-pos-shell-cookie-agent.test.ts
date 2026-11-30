/** T-667 S1 — the POS shell keeps its cookie (flush on pause and stop) and names itself in the user agent. Source scan, no Android toolchain. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const shell = path.resolve(__dirname, '..', '..', 'apps', 'pos-shell');
const read = (p: string) => readFileSync(path.join(shell, p), 'utf8').replace(/\r\n/g, '\n');
const java = read('android/app/src/main/java/net/shareat/erppos/MainActivity.java');

/** The body of one lifecycle method. */
function body(name: string): string {
  const start = java.indexOf(`public void ${name}() {`);
  const m = start < 0 ? null : /^([\s\S]*?)\n {4}\}/.exec(java.slice(start + `public void ${name}() {`.length));
  if (!m) throw new Error(`${name} not found`);
  return m[1] ?? '';
}

async function config(target?: string) {
  vi.resetModules();
  if (target) vi.stubEnv('SHELL_TARGET', target);
  return (await import('../../apps/pos-shell/capacitor.config')).default;
}
afterEach(() => vi.unstubAllEnvs());

describe('T-667 S1 cookie flush', () => {
  it('onPause and onStop each flush the CookieManager', () => {
    expect(java).toContain('import android.webkit.CookieManager;');
    expect(body('onPause')).toContain('CookieManager.getInstance().flush()');
    expect(body('onStop')).toContain('CookieManager.getInstance().flush()');
  });
  it('both shell targets (pos and erp) build from this one MainActivity', () => {
    expect(java).toMatch(/^package net\.shareat\.erppos;/);
    expect(read('capacitor.config.ts')).toContain("erp: { appId: 'net.shareat.erp2'");
  });
  it('the camera permission is declared but the camera is not required to install', () => {
    const m = read('android/app/src/main/AndroidManifest.xml');
    expect(m).toContain('android.permission.CAMERA');
    expect(m).toMatch(/android\.hardware\.camera" android:required="false"/);
  });
});

describe('T-667 S1 user-agent tag', () => {
  it('pos (default) and erp targets append ShareatShell/<target>', async () => {
    expect((await config()).appendUserAgent).toBe('ShareatShell/pos');
    expect((await config('erp')).appendUserAgent).toBe('ShareatShell/erp');
  });
  it('the tag comes from SHELL_TARGET, not a literal', () => {
    expect(read('capacitor.config.ts')).toContain('appendUserAgent: `ShareatShell/${target}`');
  });
});
