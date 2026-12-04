import Link from 'next/link';
import { requirePageAccess } from '../../../lib/page-access';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, FlashBanner, Tabs, Toolbar } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink } from '../ui';
import { NAV_LINK } from '@/components/action-link';
import { matchesQuery, readQ } from '@/lib/search';
import { withFlash } from '@/lib/flash';
import { COOKBOOK_PATH, RECIPES_PATH, canManageRecipes, fmtQty, recipeList } from '../production/recipes/lib';

export const metadata = { title: 'Cookbook - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  status?: string;
  q?: string;
  error?: string;
  ok?: string;
}

/** T-650 S3: how to cook the dishes we do not stock (fishcake and the like). Every store reads it; an admin writes it. */
export default async function CookbookPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(COOKBOOK_PATH);
  if (refusal) return refusal;
  const q = readQ(sp.q);
  const status = sp.status === 'retired' || sp.status === 'all' ? sp.status : 'active';
  const [everything, canManage] = await Promise.all([recipeList(actor.orgId, 'all', 'kitchen'), canManageRecipes(actor.orgId, actor)]);
  const activeCount = everything.filter((r) => r.status === 'active').length;
  const retiredCount = everything.filter((r) => r.status !== 'active').length;
  const rows = everything.filter((r) => (status === 'all' ? true : status === 'retired' ? r.status !== 'active' : r.status === 'active') && matchesQuery(q, r.name, r.outputName));

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Cookbook"
        description="How to cook the dishes we serve but do not stock, like the fishcake: ingredients and method. Every store can read it. A sale of the dish takes its ingredients out of stock when the menu item points at its recipe. Only an admin changes a recipe."
        actions={
          canManage ? (
            <Link href="/inventory/cookbook/new" className="inline-flex min-h-11 items-center rounded-[12px] bg-brand px-4 py-2.5 font-semibold text-white">
              New cookbook recipe
            </Link>
          ) : null
        }
      />
      <LinkRowBar>
        <Link href={RECIPES_PATH} className={NAV_LINK}>
          Products we make
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      <Tabs
        basePath={COOKBOOK_PATH}
        param="status"
        params={q ? { q } : {}}
        label="Show cookbook recipes"
        current={status}
        items={[
          { key: 'active', label: 'Active', count: activeCount },
          { key: 'retired', label: 'Retired', count: retiredCount },
          { key: 'all', label: 'All', count: everything.length },
        ]}
      />
      <Toolbar hidden={{ status }} q={q} noun="cookbook recipes" show="all" chips={[]} />

      <DataTable
        label="Cookbook recipes"
        rows={rows}
        rowKey={(r) => r.id}
        emptyWords={q ? `Nothing matches “${q}”.` : 'No cookbook recipes to show here.'}
        columns={[
          { key: 'name', header: 'Recipe', cell: (r) => <NameLink href={`${COOKBOOK_PATH}/${r.id}`}>{r.name}</NameLink> },
          { key: 'status', header: 'Status', phoneRight: true, cell: (r) => <Badge status={r.status} /> },
          { key: 'makes', header: 'Makes', cell: (r) => `${fmtQty(r.outputQuantity)} portion${fmtQty(r.outputQuantity) === '1' ? '' : 's'}` },
          { key: 'ingredients', header: 'Ingredients', cell: (r) => `${r.ingredientCount} ingredient${r.ingredientCount === 1 ? '' : 's'}` },
          { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (r) => <OpenLink href={`${COOKBOOK_PATH}/${r.id}`} label="Open" name={r.name} /> },
        ]}
      />
    </Page>
  );
}
