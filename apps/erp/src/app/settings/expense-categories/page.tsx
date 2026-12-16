import { requirePageAccess } from '../../../lib/page-access';
import {
  createCategoryAction,
  createSubcategoryAction,
  renameCategoryAction,
  renameSubcategoryAction,
  setSubcategoryActiveAction,
  setCategoryAccountAction,
  setCategoryActiveAction,
} from './actions';
import { categoriesForAdmin, mappableAccounts, subcategoriesForAdmin } from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { PendingFieldset } from '@/components/feedback/PendingFieldset';
import { ACTION_LINK } from '@/components/action-link';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { SETTINGS_EXPENSE_CATEGORY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, ConfirmDestructive, DataTable, DialogActions, EmptyState, Field, FlashBanner, FormGrid, FormModal, Input, RowActions, Select, Toolbar, type RowControl, type SheetItem } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { EXPENSE_CATEGORY_ACCOUNT, EXPENSE_CATEGORY_RENAME, EXPENSE_SUBCATEGORY_RENAME } from './typed-forms';

export const metadata = { title: 'Expense categories — Shareat System' };
export const dynamic = 'force-dynamic';

/** The group code stays in the data and the filter value; people see these words. */
const GROUP_WORDS: Record<string, string> = { CAPEX: 'Equipment', COGS: 'Cost of goods sold', OPEX: 'Running costs', PERSONAL: 'Owner’s drawings' };
const groupWord = (code: string) => GROUP_WORDS[code] ?? code;

interface SearchParams {
  ok?: string;
  error?: string;
  group?: string;
  /** The Toolbar's phone select posts `show`; it is the same group choice as `group`. */
  show?: string;
  q?: string;
}

/**
 * `/settings/expense-categories`. T-229 slice 1 — **DEF-193's remedy.**
 *
 * ⭐ The screen exists because a detector had nowhere to send anyone. T-213's
 * `expenseCategoryUnpostable` reports a draft expense stuck behind a category with no mapped
 * account and ends *"cannot post until one is"* — and until today the only writer
 * `expense_categories` had ever had was its seed file, so the instruction named an action nobody
 * could take.
 *
 * ⭐ **Unmapped rows sort first and say what they are holding up.** A list ordered by name would
 * bury the two rows that need a decision among thirty-eight that do not.
 *
 * ⛔ **Mapping only — no create, no rename, no retire.** Those wait for slice 2's migration,
 * because `unique (org_id, category)` is case- and whitespace-sensitive today and bible §4.4
 * rule 3 wants `lower(trim(...))`. Shipping creation first would re-open the duplicated-Rent
 * defect that rule exists to close.
 */
export default async function ExpenseCategoriesSettingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/expense-categories');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const [categories, accounts, subcategories] = await Promise.all([
    categoriesForAdmin(actor.orgId),
    mappableAccounts(actor.orgId),
    subcategoriesForAdmin(actor.orgId),
  ]);

  const unmapped = categories.filter((c) => c.accountCode === null);
  const blockedTotal = unmapped.reduce((n, c) => n + c.blockedDraftCount, 0);
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));
  const groupFilter =
    [sp.group, sp.show].find((g) => g && ['CAPEX', 'COGS', 'OPEX', 'PERSONAL'].includes(g)) ?? '';
  const query = (sp.q ?? '').trim().toLowerCase();
  const filtered = categories.filter((c) => {
    if (groupFilter && c.group !== groupFilter) return false;
    if (!query) return true;
    return [c.category, c.group, accountByCode.get(c.accountCode ?? '')?.name]
      .filter((value): value is string => Boolean(value))
      .some((value) => value.toLowerCase().includes(query));
  });
  const grouped = new Map<string, typeof filtered>();
  for (const category of filtered) {
    const rows = grouped.get(category.group) ?? [];
    rows.push(category);
    grouped.set(category.group, rows);
  }
  const ordered = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, rows]) => rows);

  const groupMeta = (rows: typeof filtered) => {
    const none = rows.filter((c) => c.accountCode === null).length;
    return `${rows.length} ${rows.length === 1 ? 'category' : 'categories'} · ${none === 0 ? 'all mapped' : `${none} with no account`}`;
  };

  return (
    <Page
      density="table"
      title="Expense categories"
      actions={
      <FormModal trigger="+ Add category" title="Add a category" size="md">
        <CheckedForm rules={SETTINGS_EXPENSE_CATEGORY_RULES} action={createCategoryAction} className="space-y-4 text-sm">
          <FormGrid layout="fields">
            <Field label="Name" width="name" rule={SETTINGS_EXPENSE_CATEGORY_RULES.category}>
              <Input {...nativeAttrs(SETTINGS_EXPENSE_CATEGORY_RULES.category)} placeholder="Scooter rental" className="w-full" />
            </Field>
            <Field label="Group" width="name">
              <Select name="group" defaultValue="OPEX" className="w-full">
                <option value="OPEX">{GROUP_WORDS.OPEX}</option>
                <option value="COGS">{GROUP_WORDS.COGS}</option>
                <option value="CAPEX">{GROUP_WORDS.CAPEX}</option>
                <option value="PERSONAL">{GROUP_WORDS.PERSONAL}</option>
              </Select>
            </Field>
            <Field label="Posts to" width="name">
              <Select name="accountCode" defaultValue="" className="w-full">
                <option value="">No account (blocks posting)</option>
                {accounts.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          </FormGrid>
          <p className="text-xs text-muted">
            A category is <strong>retired, never deleted</strong>, so everything already recorded in it keeps working.
          </p>
          <DialogActions>
            <SubmitButton variant="primary">
              Save
            </SubmitButton>
          </DialogActions>
        </CheckedForm>
      </FormModal>
      }
      description={
        <>
          Which account each kind of spend goes to. A category with{' '}
          <strong>no account blocks posting</strong> until you pick one.
        </>
      }
    >

      <FlashBanner flash={sp} />

      <p className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        {unmapped.length === 0 ? (
          <>
            All {categories.length} categories are mapped. Nothing is blocked on this screen.
          </>
        ) : (
          <>
            <strong>
              {unmapped.length} of {categories.length}
            </strong>{' '}
            {unmapped.length === 1 ? 'category has' : 'categories have'} no account, holding up{' '}
            <strong>{blockedTotal}</strong> draft {blockedTotal === 1 ? 'expense' : 'expenses'}.
            They are listed first.
          </>
        )}
      </p>

      <Toolbar
        hidden={{}}
        q={sp.q ?? ''}
        noun="categories"
        show={groupFilter === '' ? 'all' : groupFilter}
        chips={[
          { key: 'all', label: 'All groups', href: '/settings/expense-categories' },
          ...(['CAPEX', 'COGS', 'OPEX', 'PERSONAL'] as const).map((g) => ({ key: g, label: groupWord(g), href: `/settings/expense-categories?group=${g}` })),
        ]}
      />

      <p className="text-xs text-muted">
        {filtered.length} of {categories.length} categories · {unmapped.length} with no account
      </p>

      {filtered.length === 0 ? (
        <EmptyState
          illustration="magnifier"
          title="No categories match"
          body="Clear the group or search to see the rest."
        />
      ) : (
        <DataTable
          label="Expense categories"
          rows={ordered}
          rowKey={(c) => c.id}
          groupBy={(c) => `${groupWord(c.group)} · ${groupMeta(grouped.get(c.group) ?? [])}`}
          emptyWords="No categories yet."
          noun="categories"
          toolbar
          columns={[
            {
              key: 'name',
              header: 'Category',
              searchText: (c) => [c.category, ...subcategories.filter((s) => s.categoryId === c.id).map((s) => s.name)].join(' '),
              sortValue: (c) => c.category,
              cell: (c) => {
                const subs = subcategories.filter((s) => s.categoryId === c.id);
                return (
                  <div className={`min-w-0 ${c.isActive ? '' : 'opacity-60'}`}>
                    <div data-card-heading={c.category} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.category}</span>
                      {c.accountCode === null && <Badge tone="warning" label="no account" />}
                      {c.blockedDraftCount > 0 && (
                        <Badge tone="warning" label={`Holding up ${c.blockedDraftCount} ${c.blockedDraftCount === 1 ? 'draft' : 'drafts'}`} />
                      )}
                    </div>
                    {/* T-502 section 11: sub-categories, set on the ITEM (a cashier never picks one). Add, rename, retire; never delete. */}
                    {subs.length > 0 && (
                    <details className="text-xs" open={subs.some((x) => typedFor(sp, EXPENSE_SUBCATEGORY_RENAME, x.id, actor.personId) !== null)}>
                      <summary className="inline-flex min-h-11 cursor-pointer items-center text-muted md:min-h-8">{subs.length} {subs.length === 1 ? 'sub-category' : 'sub-categories'}</summary>
                      <div className="space-y-1 border-l border-surface-border pb-2 pl-4">
                        {subs.map((s) => (
                          <div key={s.id} className={`flex flex-wrap items-center gap-2 text-xs ${s.isActive ? '' : 'opacity-60'}`}>
                            <span>{s.name}{!s.isActive ? ' (retired)' : ''}</span>
                            <EditableRecord action={renameSubcategoryAction} label={s.name} hidden={{ subcategoryId: s.id }} typed={typedFor(sp, EXPENSE_SUBCATEGORY_RENAME, s.id, actor.personId)}>
                              <FormGrid layout="fields">
                                <Field label="Name" width="name">
                                  <Input name="name" defaultValue={s.name} aria-label={`Name of ${s.name}`} className="w-full" />
                                </Field>
                              </FormGrid>
                            </EditableRecord>
                            <form action={setSubcategoryActiveAction}>
                              <input type="hidden" name="subcategoryId" value={s.id} />
                              <input type="hidden" name="isActive" value={s.isActive ? 'false' : 'true'} />
                              <PendingFieldset>
                                <button type="submit" className={`${ACTION_LINK} text-muted hover:text-ink`}>
                                  {s.isActive ? 'Retire' : 'Reinstate'}
                                </button>
                              </PendingFieldset>
                            </form>
                          </div>
                        ))}
                        <FormModal trigger="+ Sub-category" triggerIcon={null} triggerVariant="ghost" title={`Add a sub-category to ${c.category}`} size="sm">
                          <form action={createSubcategoryAction} className="space-y-4">
                            <input type="hidden" name="categoryId" value={c.id} />
                            <FormGrid layout="fields">
                              <Field label="Name" width="name">
                                <Input name="name" placeholder="Pork" className="w-full" />
                              </Field>
                            </FormGrid>
                            <DialogActions>
                              <SubmitButton variant="primary">Save</SubmitButton>
                            </DialogActions>
                          </form>
                        </FormModal>
                      </div>
                    </details>
                    )}
                  </div>
                );
              },
            },
            {
              key: 'account',
              header: 'Posts to',
              sortValue: (c) => c.accountCode,
              cell: (c) => {
                const mapped = accountByCode.get(c.accountCode ?? '');
                return mapped ? (
                  <span className="min-w-0 max-md:truncate max-md:text-muted">
                    {c.accountCode} · {mapped.name}
                  </span>
                ) : (
                  <span className="min-w-0 text-warning-ink max-md:truncate">No account: blocks posting</span>
                );
              },
              phoneClass: 'max-md:min-w-0 max-md:flex-1 max-md:before:shrink-0 max-md:before:whitespace-nowrap',
            },
            { key: 'status', header: 'Status', phoneRight: true, filter: 'values', filterValue: (c) => (c.isActive ? 'Active' : 'Retired'), cell: (c) => (c.isActive ? <Badge tone="success" label="Active" /> : <Badge tone="closed" label="retired" />) },
            {
              key: 'actions',
              header: 'Actions',
              phoneBare: true,
              cell: (c) => {
                const mapped = accountByCode.get(c.accountCode ?? '');
                const subs = subcategories.filter((s) => s.categoryId === c.id);
                const controls: RowControl[] = [];
                // A refused save of an editor that lives in the ⋯ sheet: open the sheet so the typed values are visible.
                const sheetHoldsTyped = mapped
                  ? typedFor(sp, EXPENSE_CATEGORY_ACCOUNT, c.id, actor.personId) !== null
                  : !c.isSystem && typedFor(sp, EXPENSE_CATEGORY_RENAME, c.id, actor.personId) !== null;
                const sheetItems: SheetItem[] = [];
                // Phone row rule (Ian): at most 3 quick controls, the rest behind the three dots. Edit is the visible control; "Set account" and "Retire category" sit behind them,
                // unless the category has NO account: then "Set account" is the visible control (it is what unblocks posting) and Edit moves behind the dots.
                const rename: SheetItem | null = c.isSystem
                  ? null
                  : {
                      key: 'rename',
                      node: (
                        <EditableRecord
                          action={renameCategoryAction}
                          label={c.category}
                          hidden={{ categoryId: c.id }}
                          typed={typedFor(sp, EXPENSE_CATEGORY_RENAME, c.id, actor.personId)}
                          rules={SETTINGS_EXPENSE_CATEGORY_RULES}
                        >
                          <FormGrid layout="fields">
                            <Field label="Name" width="name" rule={SETTINGS_EXPENSE_CATEGORY_RULES.category}>
                              <Input
                                {...nativeAttrs(SETTINGS_EXPENSE_CATEGORY_RULES.category)}
                                defaultValue={c.category}
                                aria-label={`Name of ${c.category}`}
                                className="w-full"
                              />
                            </Field>
                          </FormGrid>
                        </EditableRecord>
                      ),
                    };
                if (mapped) {
                  if (rename) controls.push(rename);
                  sheetItems.push({
                    key: 'account',
                    node: (
                      <EditableRecord
                        action={setCategoryAccountAction}
                        label={`account for ${c.category}`}
                        hidden={{ categoryId: c.id, categoryLabel: c.category }}
                        typed={typedFor(sp, EXPENSE_CATEGORY_ACCOUNT, c.id, actor.personId)}
                      >
                        <FormGrid layout="fields">
                          <Field label="Posts to" width="name">
                            <Select
                              name="accountCode"
                              defaultValue={c.accountCode ?? ''}
                              className="w-full"
                              aria-label={`Account for ${c.category}`}
                            >
                              {/* ⭐ A real choice, not a placeholder: picking it CLEARS the mapping.
                                  `account_code` is nullable on purpose so a wrong mapping is
                                  removable — a wrong account posts silently, an absent one refuses. */}
                              <option value="">No account (blocks posting)</option>
                              {accounts.map((a) => (
                                <option key={a.code} value={a.code}>
                                  {a.code} · {a.name}
                                </option>
                              ))}
                            </Select>
                          </Field>
                        </FormGrid>
                      </EditableRecord>
                    ),
                  });
                } else {
                  controls.push({
                    key: 'account',
                    node: (
                      <FormModal trigger="Set account" triggerLabel={`Set account for ${c.category}`} title={`Set account for ${c.category}`} size="sm">
                        <form action={setCategoryAccountAction} className="space-y-4">
                          <input type="hidden" name="categoryId" value={c.id} />
                          <input type="hidden" name="categoryLabel" value={c.category} />
                          <FormGrid layout="fields">
                            <Field label="Posts to" width="name">
                              <Select
                                name="accountCode"
                                defaultValue=""
                                className="w-full"
                                aria-label={`Account for ${c.category}`}
                              >
                                <option value="">No account (blocks posting)</option>
                                {accounts.map((a) => (
                                  <option key={a.code} value={a.code}>
                                    {a.code} · {a.name}
                                  </option>
                                ))}
                              </Select>
                            </Field>
                          </FormGrid>
                          <DialogActions>
                            <SubmitButton variant="primary">
                              Save
                            </SubmitButton>
                          </DialogActions>
                        </form>
                      </FormModal>
                    ),
                  });
                  if (rename) sheetItems.push(rename);
                }
                if (subs.length === 0) {
                  // No "Sub-categories (0)" line in the row; adding the first one lives behind the dots.
                  sheetItems.push({
                    key: 'sub',
                    node: (
                      <FormModal trigger="+ Sub-category" triggerIcon={null} triggerVariant="ghost" title={`Add a sub-category to ${c.category}`} size="sm">
                        <form action={createSubcategoryAction} className="space-y-4">
                          <input type="hidden" name="categoryId" value={c.id} />
                          <FormGrid layout="fields">
                            <Field label="Name" width="name">
                              <Input name="name" placeholder="Pork" className="w-full" />
                            </Field>
                          </FormGrid>
                          <DialogActions>
                            <SubmitButton variant="primary">Save</SubmitButton>
                          </DialogActions>
                        </form>
                      </FormModal>
                    ),
                  });
                }
                sheetItems.push({
                  key: 'retire',
                  node: (
                    <form action={setCategoryActiveAction} className="contents">
                      <input type="hidden" name="categoryId" value={c.id} />
                      <input type="hidden" name="categoryLabel" value={c.category} />
                      <input type="hidden" name="isActive" value={c.isActive ? 'false' : 'true'} />
                      {c.isActive ? (
                        <ConfirmDestructive
                          tier="confirm"
                          quiet
                          label="Retire category"
                          consequence="It stays on every expense already recorded in it and stops being offered for new ones. You can reinstate it later."
                        />
                      ) : (
                        <PendingFieldset>
                          <button type="submit" className={`${ACTION_LINK} text-xs text-muted hover:text-ink`}>
                            Reinstate
                          </button>
                        </PendingFieldset>
                      )}
                    </form>
                  ),
                });
                return (
                  <div className="md:flex md:items-center md:gap-2 md:whitespace-nowrap">
                    <RowActions controls={controls} moreOnLaptop openMore={sheetHoldsTyped} more={{ name: c.category, items: sheetItems }} />
                  </div>
                );
              },
            },
          ]}
        />
      )}

      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        Stuck drafts show up on the{' '}
        <a href="/findings" className="underline">
          Findings
        </a>{' '}
        page once they are three days old.
      </p>
    </Page>
  );
}
