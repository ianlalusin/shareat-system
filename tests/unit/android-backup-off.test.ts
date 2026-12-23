/** A tablet's pairing data must not leave it through Android backup or device-to-device transfer. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const apps = path.resolve(__dirname, '..', '..', 'apps');

describe.each(['pos-shell', 'customer'])('%s: Android backup is off', (app) => {
  const read = (p: string) => readFileSync(path.join(apps, app, 'android', 'app', 'src', 'main', p), 'utf8');

  it('the manifest refuses backup and names the extraction rules', () => {
    const manifest = read('AndroidManifest.xml');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
  });

  it('the rules exclude every domain from device-to-device transfer', () => {
    const xml = read('res/xml/data_extraction_rules.xml');
    const transfer = xml.slice(xml.indexOf('<device-transfer>'), xml.indexOf('</device-transfer>'));
    // No device_* domains: Android lint in our build rejects them, and neither app uses device-protected storage.
    for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
      expect(transfer).toContain(`<exclude domain="${domain}" path="." />`);
    }
    expect(transfer).not.toContain('<include');
  });
});
