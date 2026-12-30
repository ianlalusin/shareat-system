import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = readFileSync(join(__dirname, '..', '..', 'docs', 'ops', 'home-backup', 'backup.ps1'), 'utf8');

describe('DEF-1087: home DB backup reports to JOB_ALERT_URL (DEF-632 pattern)', () => {
  it('reads AlertUrl from parameter or JOB_ALERT_URL env var and never logs it', () => {
    expect(SCRIPT).toMatch(/\[string\]\$AlertUrl\s*=\s*\$env:JOB_ALERT_URL/);
    expect(SCRIPT).not.toMatch(/Log\s+.*\$AlertUrl/i);
    expect(SCRIPT).not.toMatch(/Log\s+.*\$alertBase/i);
  });

  it('pings on success, posts /fail without log text on failure, and re-arms after /fail', () => {
    expect(SCRIPT).toMatch(/Send-JobAlert -Ok \$true/);
    expect(SCRIPT.match(/Send-JobAlert -Ok \$false/g)?.length).toBeGreaterThanOrEqual(2);
    expect(SCRIPT).toMatch(/-Uri "\$alertBase\/fail" -Method Post -Body "shareat-db-home-backup failed at \$ts"/);
    expect(SCRIPT).toMatch(/Start-Sleep -Seconds 5/);
  });
});
