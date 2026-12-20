import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** DEF-1072: the deploy job runs only for this repository's own pushes (or a manual dispatch). */
const text = readFileSync(join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const jobBlock = text.slice(text.indexOf('\n  deploy:'));
const m = /\n {4}if:\s*>-?\n((?: {6}.*\n)+)|\n {4}if:\s*(.*)\n/.exec(jobBlock);
const cond = (m?.[1] ?? m?.[2] ?? '').replace(/\s+/g, ' ').trim();

describe('deploy job condition', () => {
  it('has an if: expression', () => {
    expect(cond.length).toBeGreaterThan(0);
  });
  it('still allows workflow_dispatch', () => {
    expect(cond).toContain("github.event_name == 'workflow_dispatch'");
  });
  it('requires a successful CI run', () => {
    expect(cond).toContain("github.event.workflow_run.conclusion == 'success'");
  });
  it('requires the CI run to be a push', () => {
    expect(cond).toContain("github.event.workflow_run.event == 'push'");
  });
  it("requires the CI run's head repository to be this repository", () => {
    expect(cond).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository',
    );
  });
});
