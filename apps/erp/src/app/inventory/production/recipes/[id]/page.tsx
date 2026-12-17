import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { convertUnit, quantity } from '@shareat/domain';
import { requirePageAccess } from '../../../../../lib/page-access';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, Banner, ConfirmDestructive, FlashBanner } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { editRecipeAction, restoreRecipeAction, retireRecipeAction } from '../actions';
import { COOKBOOK_PATH, RECIPES_PATH, canManageRecipes, fmtQty, recipeDetail, recipeItemOptions, type RecipeItemOption } from '../lib';
import { RecipeFields, type FormLine } from '../recipe-form';
import { listStores } from '../../lib';

export const metadata = { title: 'Recipe - Shareat System' };
export const dynamic = 'force-dynamic';

const SPARE_ROWS = 3;

export default async function RecipePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`${RECIPES_PATH}/${id}`);
  if (refusal) return refusal;
  const recipe = await recipeDetail(actor.orgId, id);
  if (!recipe) notFound();
  // T-650 S3: an old link to a cookbook recipe still works - it lands on the recipe in the cookbook.
  if (recipe.purpose === 'kitchen') redirect(`${COOKBOOK_PATH}/${recipe.id}`);
  const productItemId = recipe.outputItemId ?? '';
  const canManage = await canManageRecipes(actor.orgId, actor);

  // A saved line in another unit is shown converted to the item's base unit; one that cannot be converted is not opened in words.
  const formLines: FormLine[] = [];
  const stuck: string[] = [];
  for (const l of recipe.lines) {
    const q = convertUnit(quantity(l.quantity), l.unit, l.baseUnit);
    if (q === null) {
      stuck.push(`${l.itemName} is saved in ${l.unit}, which cannot be turned into ${l.baseUnit}`);
      continue;
    }
    formLines.push({ itemId: l.itemId, quantity: fmtQty(q), baseUnit: l.baseUnit });
  }

  let items: RecipeItemOption[] = [];
  if (canManage) {
    items = await recipeItemOptions(actor.orgId);
    // A saved item that has since been retired is still this recipe's item: keep it selectable so saving does not drop it silently.
    const known = new Set(items.map((i) => i.id));
    const extra = [
      { id: productItemId, code: '', name: `${recipe.outputName} (retired)`, baseUnit: recipe.outputUnit },
      ...recipe.lines.map((l) => ({ id: l.itemId, code: '', name: `${l.itemName} (retired)`, baseUnit: l.baseUnit })),
    ].filter((i) => !known.has(i.id));
    items = [...items, ...extra.filter((e, i) => extra.findIndex((x) => x.id === e.id) === i)];
  }
  const stores = canManage ? await listStores(actor.orgId) : [];
  const retired = recipe.status !== 'active';

  return (
    <Page view="detail" sectioned density="table" className="space-y-4">
      <PageHeader title={recipe.name} description={<>
            {`Makes ${fmtQty(recipe.outputQuantity)} ${recipe.outputUnit} of ${recipe.outputName}`} <Badge status={recipe.status} />
          </>} actions={
        <Link data-screen-return href={RECIPES_PATH} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
          Recipes
        </Link>
      } />

      <FlashBanner flash={sp} />

      {canManage && stuck.length > 0 ? (
        <Banner tone="warning">
          {`This recipe cannot be edited here yet: ${stuck.join('; ')}. Ask for help before changing it.`}
        </Banner>
      ) : null}

      {canManage && stuck.length === 0 ? (
        <>
          <form action={editRecipeAction} className="space-y-4">
            <input type="hidden" name="recipeId" value={recipe.id} />
            <RecipeFields
              items={items}
              name={recipe.name}
              outputItemId={productItemId}
              outputQuantity={fmtQty(recipe.outputQuantity)}
              outputUnit={recipe.outputUnit}
              lines={formLines}
              blankRows={SPARE_ROWS}
              stores={stores}
              storeIds={recipe.storeIds}
              standardLabourCost={recipe.standardLabourCost ?? ''}
            />
            <SubmitButton variant="primary">
              Save recipe
            </SubmitButton>
          </form>
          <StatusForm recipeId={recipe.id} recipeName={recipe.name} retired={retired} />
        </>
      ) : null}

      {canManage && stuck.length > 0 ? (
        <StatusForm recipeId={recipe.id} recipeName={recipe.name} retired={retired} />
      ) : null}

      {!canManage ? (
        <section>
          <h2 className="text-lg font-medium">Ingredients</h2>
          <div className="relative mt-4 overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table className="w-full min-w-[320px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Ingredient</th>
                  <th className="px-4 py-2 font-medium">Quantity</th>
                </tr>
              </thead>
              <tbody>
                {recipe.lines.map((l) => (
                  <tr key={l.itemId} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2">{l.itemName}</td>
                    <td className="px-4 py-2">{`${fmtQty(l.quantity)} ${l.unit}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </Page>
  );
}

/** Retire a live recipe, or bring a retired one back. Two literal buttons, one shown. */
function StatusForm({ recipeId, recipeName, retired }: { recipeId: string; recipeName: string; retired: boolean }) {
  return retired ? (
    <form action={restoreRecipeAction}>
      <input type="hidden" name="recipeId" value={recipeId} />
      <SubmitButton variant="secondary">
        Restore recipe
      </SubmitButton>
    </form>
  ) : (
    <form action={retireRecipeAction}>
      <input type="hidden" name="recipeId" value={recipeId} />
      <ConfirmDestructive tier="retype" label="Retire recipe" consequence="Retires this recipe. A cook can no longer start a batch from it." expectedName={recipeName} />
    </form>
  );
}
