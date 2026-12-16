import Link from 'next/link';
import { requirePageAccess } from '../../../../../lib/page-access';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Banner, FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { createRecipeAction } from '../actions';
import { RECIPES_PATH, canManageRecipes, recipeItemOptions } from '../lib';
import { RecipeFields } from '../recipe-form';
import { listStores } from '../../lib';

export const metadata = { title: 'New recipe - Shareat System' };
export const dynamic = 'force-dynamic';

const BLANK_ROWS = 8;

export default async function NewRecipePage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`${RECIPES_PATH}/new`);
  if (refusal) return refusal;
  const canManage = await canManageRecipes(actor.orgId, actor);
  const items = canManage ? await recipeItemOptions(actor.orgId) : [];
  const stores = canManage ? await listStores(actor.orgId) : [];

  return (
    <Page density="table" className="space-y-4">
      <PageHeader title="New recipe" description={<>
            Every quantity is in the item&apos;s own unit (kg for a kg item). The most one quantity can be is 10,000.
          </>} actions={
        <Link data-screen-return href={RECIPES_PATH} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
          Recipes
        </Link>
      } />

      <FlashBanner flash={sp} />

      {canManage ? (
        <form action={createRecipeAction} className="space-y-4">
          <RecipeFields items={items} name="" outputItemId="" outputQuantity="" outputUnit={null} lines={[]} blankRows={BLANK_ROWS} stores={stores} storeIds={[]} standardLabourCost="" />
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </form>
      ) : (
        <Banner tone="warning">Only an admin can add a recipe.</Banner>
      )}
    </Page>
  );
}
