import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** T-663 S-12: a failed deploy health check prints what the app answered, not only "failed". */
describe('deploy.yml health step', () => {
  const yml = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const step = yml.slice(yml.indexOf('- name: Confirm the app is up'), yml.indexOf('# >>> Customer lobby (health)'));
  it('keeps the response body and status of the last attempt and prints them on failure', () => {
    expect(step).toContain("-w '%{http_code}'");
    expect(step).toMatch(/Last status: \$\{code\}/);
    expect(step).toMatch(/head -c 1000 "\$BODY"/);
  });
  it('no longer discards the body to /dev/null', () => {
    expect(step).not.toContain('-o /dev/null');
  });
});
