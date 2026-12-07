import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * T-685 (Ian, 5 Dec 2026: "no store will run ERP v2 with POS v1"): the v1 POS item mapping, the daily usage pull, the usage-source switch
 * and the usage auto-post are gone. This is a guard that they STAY gone: the files, the route, the names and the script. The tables
 * (`pos_item_maps`, `pos_map_requests`, `pos_usage_pulls`, `pos_usage_pull_lines`, `menu_usage_source_switches`) are deliberately NOT in
 * this list: they stay in the database, untouched, until a later task drops them.
 */
const repoRoot = path.resolve(__dirname, '../..');
const DELETED = [
  'packages/domain/src/pos/item-map.ts',
  'packages/domain/src/pos/usage-pull.ts',
  'packages/domain/src/pos/v1-sold-items.ts',
  'packages/domain/src/stock/usage-auto-post.ts',
  'apps/erp/src/app/menu/usage-source',
  'scripts/usage-auto-post.ts',
  'docs/ops/shareat-usage-auto-post.service',
  'docs/ops/shareat-usage-auto-post.timer',
];
const GONE_NAMES = [
  'upsertPosItemMap', 'requestMap', 'decideMapRequest', 'buildPlan', 'finalizeSections', 'voidPosUsagePull', 'switchUsageSource',
  'linkPosV1Item', 'unlinkPosV1Item', 'seedLinkFromMap', 'compareDepletionSources', 'storeReadsMenuRules', 'usageSourceInForce',
  'autoPostDueUsageDrafts', 'usageAutoPostSweep', 'assertNoPlannedPullAtLinkedSwitchedStores', 'soldItemsFromFeed',
];

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === '.next') return [];
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const production = ['apps', 'packages']
  .flatMap((d) => walk(path.join(repoRoot, d)))
  .filter((f) => !/[\/](tests?|__tests__)[\/]/.test(f) && !/\.test\.tsx?$/.test(f));

describe('T-685: the v1 POS mapping path stays retired', () => {
  it('scanned real files', () => expect(production.length).toBeGreaterThan(500));

  it.each(DELETED)('%s does not exist (a request for /menu/usage-source gets the normal 404)', (p) => {
    expect(existsSync(path.join(repoRoot, p))).toBe(false);
  });

  it('no production source names a deleted function, in code', () => {
    const hits = production.flatMap((f) => {
      const code = strip(readFileSync(f, 'utf8'));
      return GONE_NAMES.filter((n) => new RegExp(`\b${n}\b`).test(code)).map((n) => `${path.relative(repoRoot, f).split(path.sep).join('/')}: ${n}`);
    });
    expect(hits).toEqual([]);
  });

  it('no production source links or routes to /menu/usage-source', () => {
    const hits = production.filter((f) => /\/menu\/usage-source/.test(strip(readFileSync(f, 'utf8')))).map((f) => path.relative(repoRoot, f));
    expect(hits).toEqual([]);
  });

  it('there is no usage-auto-post npm script', () => {
    expect(JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts['usage-auto-post']).toBeUndefined();
  });
});
