/** T-778 WO-9a — the /menu page's prices from a v2 answer built by the real feed builder, through the website's fetch script. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildPackagesFeedFromProjection, type SiteProjectedMenu } from '../../packages/domain/src/site/packages-feed';

// Loaded by path so the root typecheck does not follow into the website (excluded in tsconfig).
const load = (rel: string) => import(/* @vite-ignore */ pathToFileURL(path.resolve(__dirname, '../../apps/website', rel)).href);

const offer = (amount: string, bundleHeads: number | null = null, extraHeadAmount: string | null = null) =>
  ({ orderable: true as const, amount, bundleHeads, extraHeadAmount });
const none = { orderable: false as const, notOffered: 'no_offer' as const };

function packageItem(name: string, store: ReturnType<typeof offer>, slots?: [string, string][]) {
  return {
    id: `item-${name}`,
    categoryId: 'c',
    name,
    description: null,
    itemType: 'package' as const,
    soldALaCarte: false,
    soldInPackageSession: false,
    dinerOrderable: false,
    sortOrder: 1,
    stationId: 's',
    variants: [
      {
        id: `var-${name}`,
        label: null,
        isDefault: true,
        sortOrder: 1,
        refillItemIds: [],
        optionGroups: [],
        channels: { store, online: none },
        ...(slots ? { slots: slots.map(([daypartId, amount]) => ({ daypartId, store: offer(amount), online: none })) } : {}),
      },
    ],
  };
}

const projected: SiteProjectedMenu = {
  contentHash: 'h',
  nextChangeAt: null,
  daypartNames: new Map([
    ['dl', 'Lunch'],
    ['dd', 'Dinner'],
  ]),
  menu: {
    schemaVersion: 2,
    storeId: 'store',
    stations: [],
    notOnPos: [],
    categories: [{ id: 'c', name: 'Packages', parentId: null, sortOrder: 1 }],
    hours: {
      timeZone: 'Asia/Manila',
      dayparts: [
        { id: 'dl', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '15:00' },
        { id: 'dd', days: [0, 1, 2, 3, 4, 5, 6], start: '17:00', end: '23:00' },
      ],
    },
    items: [
      packageItem('Seafood Cruise', offer('401.00'), [
        ['dl', '401.00'],
        ['dd', '451.00'],
      ]),
      packageItem('Triple Feast', offer('399.00')),
      packageItem('Barkada Bundle', offer('2111.00', 6, '421.00')),
    ],
  },
};

describe('T-778 WO-9a — /menu prices from the v2 feed', () => {
  it('lunch, dinner, all-day and bundle prices reach the page; the rest keep the snapshot', async () => {
    const { runFetch } = await load('scripts/fetch-site-packages.mjs');
    const { applyLivePrices } = await load('src/lib/live-prices.ts');
    const { MENUS } = await load('src/data/menu.ts');

    const dir = mkdtempSync(path.join(os.tmpdir(), 't778-wo9a-'));
    try {
      const branchesDir = path.join(dir, 'branches');
      mkdirSync(branchesDir);
      writeFileSync(path.join(branchesDir, 'lipa.md'), '---\nslug: lipa\nstoreCode: LIPA\n---\n');
      const outFile = path.join(dir, 'store-packages.json');
      const body = { ok: true, packages: buildPackagesFeedFromProjection(projected) };
      await runFetch({
        base: 'http://v2.test',
        branchesDir,
        outFile,
        log: () => {},
        fetchImpl: async () => new Response(JSON.stringify(body), { status: 200 }),
      });

      const out = applyLivePrices(MENUS, JSON.parse(readFileSync(outFile, 'utf8')));
      const lipa = out.find((m: { slug: string }) => m.slug === 'lipa');
      const row = (name: string) => lipa.rows.find((r: { name: string }) => r.name === name);
      expect([row('Seafood Cruise').lunch, row('Seafood Cruise').dinner]).toEqual([401, 451]);
      expect([row('Triple Feast').lunch, row('Triple Feast').dinner]).toEqual([399, 399]);
      expect([row('Enoki Party').lunch, row('Enoki Party').dinner]).toEqual([398, 398]);
      const barkada = lipa.bundles.find((b: { name: string }) => b.name === 'Barkada Bundle');
      expect([barkada.price, barkada.cap, barkada.extra]).toEqual([2111, 6, 421]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
