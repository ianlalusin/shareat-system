import Link from 'next/link';
import { requirePageAccess } from '../../../../lib/page-access';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Banner, FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { createRecipeAction } from '../../production/recipes/actions';
import { COOKBOOK_PATH, canManageRecipes, recipeItemOptions } from '../../production/recipes/lib';
import { CookbookFields } from '../cookbook-form';

export const metadata = { title: 'New cookbook recipe - Shareat System' };
export const dynamic = 'force-dynamic';

const BLANK_ROWS = 8;

export default async function NewCookbookRecipePage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`${COOKBOOK_PATH}/new`);
  if (refusal) return refusal;
  const canManage = await canManageRecipes(actor.orgId, actor);
  const items = canManage ? await recipeItemOptions(actor.orgId) : [];

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        title="New cookbook recipe"
        description="A way of cooking a dish we do not stock. Every quantity is in the item's own unit (kg for a kg item). Nothing is made into stock from it."
        actions={
          <Link data-screen-return href={COOKBOOK_PATH} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            Cookbook
          </Link>
        }
      />

      <FlashBanner flash={sp} />

      {canManage ? (
        <form action={createRecipeAction} className="space-y-4">
          <CookbookFields items={items} name="" portions="" method="" lines={[]} blankRows={BLANK_ROWS} />
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </form>
      ) : (
        <Banner tone="warning">Only an admin can add a cookbook recipe.</Banner>
      )}
    </Page>
  );
}
