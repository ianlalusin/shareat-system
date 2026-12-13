/**
 * T-716 - `platform_paid` is set only by the channel settlement (Ian, 13 Dec 2026: "manager must not be able to do it it must be automatically marked as paid from
 * channel settlement"). A source guard, so the rule cannot be undone by a screen:
 *  G1  nothing under apps/ offers `platform_paid` to a person (no option value, no `disposition: 'platform_paid'`, no `as 'platform_paid'`);
 *  G2  nothing under apps/ imports or names the settlement-only writers (`resolveWastagesBySettlement`, `resolveLateWastage`, `reopenWastagesOfVoidedSettlement`, `resolveBySettlement`);
 *  G3  the package barrel does not export `wastage/settlement-resolve`, so an app cannot reach it;
 *  G4  in packages/ only `settlement-resolve.ts` calls `orderWastageRepo.resolveBySettlement`, and its domain callers are the approve, a late wastage (`recordOrderWastage`) and the void.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeOnly, repoRoot, trackedFiles } from './lib/document-facts';

const read = (f: string): string => codeOnly(readFileSync(path.join(repoRoot, f), 'utf8'));
const files = trackedFiles().filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes('/tests/') && !/\.test\.tsx?$/.test(f));
const appFiles = files.filter((f) => f.startsWith('apps/'));

describe('T-716 platform_paid is never set by a person', () => {
  it('G1 no app file offers platform_paid as a choice or passes it as a disposition', () => {
    const offending = appFiles.filter((f) => /value=["']platform_paid|disposition:\s*['"]platform_paid|['"]platform_paid['"]\s+as\s/.test(read(f)));
    expect(offending).toEqual([]);
  });

  it('G2 no app file names the settlement-only writers', () => {
    const offending = appFiles.filter((f) => /resolveWastagesBySettlement|resolveLateWastage|reopenWastagesOfVoidedSettlement|resolveBySettlement|settlement-resolve/.test(read(f)));
    expect(offending).toEqual([]);
  });

  it('G3 the domain barrel does not export settlement-resolve', () => {
    expect(read('packages/domain/src/index.ts')).not.toMatch(/settlement-resolve/);
  });

  it('G4 only settlement-resolve.ts writes the settlement resolution; the approve, a late wastage and the void are its callers', () => {
    const writers = files.filter((f) => f.startsWith('packages/') && /orderWastageRepo\.resolveBySettlement\(/.test(read(f)));
    expect(writers).toEqual(['packages/domain/src/wastage/settlement-resolve.ts']);
    const callers = files.filter((f) => f.startsWith('packages/') && /resolveWastagesBySettlement\(|resolveLateWastage\(|reopenWastagesOfVoidedSettlement\(/.test(read(f)) && !f.endsWith('settlement-resolve.ts'));
    expect(callers.sort()).toEqual(['packages/domain/src/channel-settlements/index.ts', 'packages/domain/src/settlement-intake/approve.ts', 'packages/domain/src/wastage/orders.ts']);
  });
});
