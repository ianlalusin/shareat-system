/**
 * T-794 - the buttons of one category row, for people who manage the menu: Add items, Arrange and Edit (rename; Retire by typing the name, T-793).
 */
import Link from 'next/link';
import { BUTTON_LINK } from '@/components/action-link';
import { EditableRecord } from '@/components/forms';
import type { typedFor } from '@/lib/keep-typing';
import { MENU_CATEGORY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { ConfirmDestructive, Field, FormGrid, Input } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import { editCategoryAction, retireCategoryAction } from './actions';
import { AddItemsButton } from './AddItemsModal';
import type { CategoryRow } from './lib';

function EditCategory({ c, storeId, typed, refusal }: { c: CategoryRow; storeId: string; typed: ReturnType<typeof typedFor>; refusal: string | null }) {
  const retire = (
    <div className="w-full space-y-2 border-t border-surface-border pt-4 text-left">
      <p className="text-xs">Retiring a category hides it, and every item in it, from every store menu. It is refused while the category still holds active items.</p>
      <form action={retireCategoryAction}>
        <input type="hidden" name="id" value={c.id} />
        <input type="hidden" name="store" value={storeId} />
        <ConfirmDestructive tier="retype" label="Retire category" consequence="Retires this category." expectedName={c.name} />
      </form>
    </div>
  );
  return (
    <EditableRecord action={editCategoryAction} rules={MENU_CATEGORY_RULES} label={c.name} hidden={{ id: c.id, store: storeId }} size="sm" typed={typed} errorText={refusal ?? undefined} extra={retire}>
      <FormGrid layout="fields">
        <Field label="Name" width="name" rule={MENU_CATEGORY_RULES.name}>
          <Input {...nativeAttrs(MENU_CATEGORY_RULES.name)} defaultValue={c.name} />
        </Field>
      </FormGrid>
    </EditableRecord>
  );
}

export function CategoryActions({ c, storeId, typed, refusal, redirectToken }: { c: CategoryRow; storeId: string; typed: ReturnType<typeof typedFor>; refusal: string | null; redirectToken: string }) {
  const arrange = `Arrange order: ${c.name}`;
  return (
    <>
      <AddItemsButton categoryId={c.id} name={c.name} />
      <Link href={`/menu/arrange?category=${c.id}`} aria-label={arrange} title={arrange} className={BUTTON_LINK} data-erp-control="single">
        <ActionIcon name="arrange" />
        Arrange
      </Link>
      <EditCategory key={redirectToken} c={c} storeId={storeId} typed={typed} refusal={refusal} />
    </>
  );
}
