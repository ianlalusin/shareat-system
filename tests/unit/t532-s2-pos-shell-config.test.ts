/** T-532 S2 — the shell's identity and server URL (no Android toolchain needed). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const shell = path.resolve(__dirname, '..', '..', 'apps', 'pos-shell');
const read = (p: string) => readFileSync(path.join(shell, p), 'utf8').replace(/\r\n/g, '\n');

async function config(mode?: string, target?: string) {
  vi.resetModules();
  if (mode) vi.stubEnv('POS_SHELL_MODE', mode);
  if (target) vi.stubEnv('SHELL_TARGET', target);
  return (await import('../../apps/pos-shell/capacitor.config')).default;
}
afterEach(() => vi.unstubAllEnvs());

describe('pos-shell (T-532 S2)', () => {
  it('release: its own app id, the ERP /pos URL, navigation limited to erp2.shareat.net', async () => {
    const c = await config();
    expect(c.appId).toBe('net.shareat.erppos');
    expect(c.server?.url).toBe('https://erp2.shareat.net/pos');
    expect(c.server?.allowNavigation).toEqual(['erp2.shareat.net']);
    expect(c.server?.cleartext).toBeUndefined();
  });
  it('emulator mode: http://10.0.2.2:9008/pos, cleartext for 10.0.2.2 only', async () => {
    const c = await config('emulator');
    expect(c.server).toMatchObject({ url: 'http://10.0.2.2:9008/pos', cleartext: true, allowNavigation: ['10.0.2.2'] });
  });
  it('T-661 erp target: its own app id and name, opens erp2.shareat.net, emulator opens the dev server root', async () => {
    const c = await config(undefined, 'erp');
    expect(c).toMatchObject({ appId: 'net.shareat.erp2', appName: 'SharEat ERP' });
    expect(c.server).toEqual({ url: 'https://erp2.shareat.net', allowNavigation: ['erp2.shareat.net'] });
    const e = await config('emulator', 'erp');
    expect(e.server).toMatchObject({ url: 'http://10.0.2.2:9008/', cleartext: true, allowNavigation: ['10.0.2.2'] });
  });
  it('T-661: an unknown SHELL_TARGET throws instead of falling back', async () => {
    await expect(config(undefined, 'bogus')).rejects.toThrow(/SHELL_TARGET/);
  });
  it('Android project: erppos package, printer plugin registered, no v1 plugin; camera permission only as the T-667 S1 ride-along', () => {
    const java = 'android/app/src/main/java/net/shareat/erppos/';
    expect(read(`${java}MainActivity.java`)).toContain('registerPlugin(ThermalPrinterPlugin.class)');
    expect(read(`${java}MainActivity.java`)).not.toContain('Birthday');
    expect(read(`${java}ThermalPrinterPlugin.java`)).toMatch(/^package net\.shareat\.erppos;/);
    expect(read('android/app/build.gradle')).toContain('"net.shareat.erppos"');
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('BLUETOOTH_CONNECT');
    expect(manifest).toContain('android.permission.CAMERA');
  });
  it('the emulator flavour allows cleartext for 10.0.2.2/localhost only; the release guard blocks a 10.0.2.2 config', () => {
    expect(read('android/app/src/emulator/res/xml/emulator_network_security.xml')).toContain('<base-config cleartextTrafficPermitted="false" />');
    expect(read('android/app/build.gradle')).toMatch(/preReleaseBuild[\s\S]*10\.0\.2\.2/);
  });
});
