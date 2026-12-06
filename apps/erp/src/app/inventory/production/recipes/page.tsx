import Link from 'next/link';
import { requirePageAccess } from '../../../../lib/page-access';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, DataTable, FlashBanner, Tabs, Toolbar } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink } from '../../ui';
import { NAV_LINK } from '@/components/action-link';
import { matchesQuery, readQ } from '@/lib/search';
import { withFlash } from '@/lib/flash';
import { COOKBOOK_PATH, RECIPES_PATH, canManageRecipes, fmtQty, recipeList } from './lib';

export const metadata = { title: 'Recipes - Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  status?: string;
  q?: string;
  error?: string;
  ok?: string;
}

export default async function RecipesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(RECIPES_PATH);
  if (refusal) return refusal;
  const q = readQ(sp.q);
  const status = sp.status === 'retired' || sp.status === 'all' ? sp.status : 'active';
  const [everything, canManage] = await Promise.all([recipeList(actor.orgId, 'all'), canManageRecipes(actor.orgId, actor)]);
  const activeCount = everything.filter((r) => r.status === 'active').length;
  const retiredCount = everything.filter((r) => r.status !== 'active').length;
  const rows = everything.filter((r) => (status === 'all' ? true : status === 'retired' ? r.status !== 'active' : r.status === 'active') && matchesQuery(q, r.name, r.outputName));

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Products we make"
        description={<>
            The recipes for things we stock and sell, like the home-made sauce. A cook works out its ingredients from the recipe, and each recipe can be limited to the stores that make it. How to cook a dish we do not stock is in the Cookbook. Only an admin changes a recipe.
          </>}
        actions={
          canManage ? (
            <Link href="/inventory/production/recipes/new" className="inline-flex min-h-11 items-center rounded-[12px] bg-brand px-4 py-2.5 font-semibold text-white">
              New recipe
            </Link>
          ) : null
        }
      />
      <LinkRowBar>
        <Link href={COOKBOOK_PATH} className={NAV_LINK}>
          Cookbook
        </Link>
        <Link data-screen-return href="/inventory/production" className={NAV_LINK}>
          Production
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />

      <Tabs
        basePath={RECIPES_PATH}
        param="status"
        params={q ? { q } : {}}
        label="Show recipes"
        current={status}
        items={[
          { key: 'active', label: 'Active', count: activeCount },
          { key: 'retired', label: 'Retired', count: retiredCount },
          { key: 'all', label: 'All', count: everything.length },
        ]}
      />
      <Toolbar hidden={{ status }} q={q} noun="recipes" show="all" chips={[]} />

      <DataTable
        label="Recipes"
        rows={rows}
        rowKey={(r) => r.id}
        emptyWords={q ? `Nothing matches “${q}”.` : 'No recipes to show here.'}
        columns={[
          { key: 'name', header: 'Recipe', cell: (r) => <NameLink href={`${RECIPES_PATH}/${r.id}`}>{r.name}</NameLink> },
          { key: 'status', header: 'Status', phoneRight: true, cell: (r) => <Badge status={r.status} /> },
          { key: 'makes', header: 'Makes', cell: (r) => `Makes ${fmtQty(r.outputQuantity)} ${r.outputUnit} of ${r.outputName}` },
          { key: 'ingredients', header: 'Ingredients', cell: (r) => `${r.ingredientCount} ingredient${r.ingredientCount === 1 ? '' : 's'}` },
          { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (r) => <OpenLink href={`${RECIPES_PATH}/${r.id}`} label="Open" name={r.name} /> },
        ]}
      />
    </Page>
  );
}
