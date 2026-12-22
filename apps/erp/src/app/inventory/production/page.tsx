import Link from 'next/link';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { storePageScope } from '../../../lib/store-scope';
import { saveProductionDraftAction } from './actions';
import { productionScreenData } from './lib';
import { cookbookShortcut } from './recipes/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { ActionIcon } from '@/components/ui/action-icons';
import { Badge, Banner, DataTable, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, Tabs } from '@/components/ui';
import { LinkRowBar, NameLink, OpenLink, pickTab } from '../ui';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_PRODUCTION_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { FILTER_CHIP, FILTER_CHIP_ON, NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Production — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  tab?: string;
  kind?: string;
  error?: string;
  ok?: string;
}

const KIND_LABEL: Record<string, string> = { slice: 'Slice (slab to pieces)', cook: 'Cook (recipe batch)', convert: 'Convert (re-cut)' };

const LINE_ROWS = 5;

type Kind = 'slice' | 'cook' | 'convert';
const KINDS: readonly Kind[] = ['slice', 'cook', 'convert'];

export default async function ProductionPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/production', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Production</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const kind: Kind = KINDS.find((k) => k === sp.kind) ?? 'slice';
  const [{ locations, items, inputItems, recipes, records, slicers }, shortcut, may] = await Promise.all([
    productionScreenData(actor.orgId, storeId),
    kind === 'cook' ? cookbookShortcut(actor.orgId, actor) : Promise.resolve(null),
    actionsAllowed(actor, ['inventory/production/actions.ts:saveProductionDraftAction'], storeId),
  ]);
  // T-583 S2: the Cook tab's shortcut to the cookbook, matching what the recipes screens' read gate lets this person do (a hidden button is not a permission).
  const cookbookLink = shortcut ? (
    <Link href="/inventory/production/recipes" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas">
      {shortcut === 'read' ? <ActionIcon name="book" /> : null}
      {shortcut === 'settings' ? 'Cookbook settings' : 'Recipes'}
    </Link>
  ) : null;
  // T-409 R4: the pickers offer only what the server will accept. A slice takes a slab and makes sliced meat; a convert
  // re-cuts sliced meat into sliced meat. (The server refuses anything else too; this only saves the trip.)
  const slabInputs = inputItems.filter((i) => i.kind === 'meat_slab');
  const slicedInputs = inputItems.filter((i) => i.kind === 'meat_sliced');
  const slicedOutputs = items.filter((i) => i.kind === 'meat_sliced');
  const itemName = new Map(items.map((i) => [i.id, i]));
  const tab = pickTab(sp.tab, ['all', 'draft', 'posted', 'void'] as const, 'all');
  const shownRecords = tab === 'all' ? records : records.filter((r) => r.status === tab);
  const draftCount = records.filter((r) => r.status === 'draft').length;
  const cookNeedsRecipe = kind === 'cook' && recipes.length === 0;

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Production"
        description={<>
            A slicing run or prep batch takes the inputs out of stock and puts the outputs in. A floor worker records it; a manager posts it.
          </>}
        actions={
          locations.length > 0 && !cookNeedsRecipe && may['inventory/production/actions.ts:saveProductionDraftAction'] ? (

          <FormModal trigger="+ New record" triggerLabel="New record (a production record)" title={`New production record — ${KIND_LABEL[kind]}`} size="lg">
          <CheckedForm rules={INVENTORY_PRODUCTION_RULES} action={saveProductionDraftAction} className="mt-4 space-y-4">
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="tab" value={tab} />
            <input type="hidden" name="kind" value={kind} />
            <FormGrid>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Room</span>} className="text-sm">
                <Select name="locationId" defaultValue={locations[0]?.id} className="w-full">
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Date</span>} className="text-sm" rule={INVENTORY_PRODUCTION_RULES.producedOn}>
                <Input type="date" {...nativeAttrs(INVENTORY_PRODUCTION_RULES.producedOn)} defaultValue={toBusinessDate()} className="w-full" />
              </Field>
              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Labour cost (optional)</span>} className="text-sm" hint={kind === 'slice' ? 'Leave blank: slicing labour fills from the slicer rate (kg × rate per kg). A figure you type wins.' : kind === 'cook' ? "Leave blank: a cook takes its recipe's labour per batch, scaled to the quantity made. A figure you type wins." : undefined}>
                <Input type="text" name="labourCost" inputMode="decimal" placeholder="0.00" className="w-full" />
              </Field>
            </FormGrid>

            {kind === 'cook' ? (
              <FormGrid>
                <Field label={<span className="text-neutral-600 dark:text-neutral-400">Recipe</span>} className="text-sm">
                  <Select name="recipeId" defaultValue={recipes[0]?.id} className="w-full">
                    {recipes.map((r) => {
                      const out = itemName.get(r.outputItemId ?? '');
                      return (
                        <option key={r.id} value={r.id}>
                          {r.name} — makes {r.outputQuantity} {out?.baseUnit ?? ''} of {out?.name ?? 'its output'}
                        </option>
                      );
                    })}
                  </Select>
                </Field>
                <Field label={<span className="text-neutral-600 dark:text-neutral-400">Quantity made (in the recipe&apos;s unit)</span>} className="text-sm">
                  <Input name="outputQuantity" inputMode="decimal" placeholder="e.g. 4" className="w-full" />
                </Field>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  The ingredients are worked out from the recipe for the quantity made. You do not type them.
                </p>
              </FormGrid>
            ) : (
              <>
                {kind === 'slice' && (
                  <FormGrid>
                    <Field label={<span className="text-neutral-600 dark:text-neutral-400">Who sliced</span>} className="text-sm">
                      <Select name="performedByPersonId" defaultValue={slicers.some((p) => p.personId === actor.personId) ? actor.personId : ''} className="w-full">
                        <option value="">— pick the slicer —</option>
                        {slicers.map((p) => (
                          <option key={p.personId} value={p.personId}>
                            {p.personName}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <p className="text-sm text-neutral-600 dark:text-neutral-400">
                      The slicer is paid per kg of the paid output lines, once another staff member confirms the record. It must be filled in before the record can be posted.
                      {slicers.length === 0 && ' Nobody holds the Slicer position at this store yet. Give someone that position on their staff page.'}
                    </p>
                  </FormGrid>
                )}
                <LineRows label="Inputs (what goes out)" prefix="input" items={kind === 'slice' ? slabInputs : slicedInputs} />
                <LineRows label="Outputs (what comes in)" prefix="output" items={slicedOutputs} paidChoice={kind === 'slice'} />
              </>
            )}

            <DialogActions>
              <SubmitButton variant="primary">
                Save draft
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          ) : undefined
        }
      />
      <LinkRowBar>
        <Link data-screen-return href={`/inventory?store=${storeId}`} className={NAV_LINK}>
          Stock on hand
        </Link>
        <Link href={`/inventory/production/slicer-pay?store=${storeId}`} className={NAV_LINK}>
          Slicer pay
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />


      {locations.length === 0 ? (
        <Banner tone="warning">
          This store has no active operating room yet — a production run can only be recorded from
          one. Add one under{' '}
          <Link href={`/inventory/locations?store=${storeId}`} className={NAV_LINK}>
            Locations
          </Link>
          .
        </Banner>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="text-sm font-medium">New record</h2>
          <nav className="flex flex-wrap gap-2 text-sm" aria-label="Kind of record">
            {KINDS.map((k) => (
              <Link
                key={k}
                href={`/inventory/production?store=${storeId}&kind=${k}`}
                aria-current={k === kind ? 'page' : undefined}
                className={k === kind ? FILTER_CHIP_ON : FILTER_CHIP}
              >
                {KIND_LABEL[k]}
              </Link>
            ))}
          </nav>
          {cookNeedsRecipe && (
            <Banner tone="warning">
              A cook starts from a recipe, and there is no active recipe yet. Ask an admin to add one; recipes can only be added by an admin.
            </Banner>
          )}
          {cookbookLink}
        </div>
      )}

      <h2 className="text-lg font-medium">Records</h2>
      <Tabs
        basePath="/inventory/production"
        params={{ store: storeId, kind }}
        label="Record status"
        current={tab}
        attentionWords="waiting to be posted"
        items={[
          { key: 'all', label: 'All', count: records.length },
          { key: 'draft', label: 'Draft', count: draftCount, attention: draftCount },
          { key: 'posted', label: 'Posted', count: records.filter((r) => r.status === 'posted').length },
          { key: 'void', label: 'Void', count: records.filter((r) => r.status === 'void').length },
        ]}
      />
      <DataTable
        label="Production records"
        rows={shownRecords}
        rowKey={(r) => r.id}
        emptyWords={records.length === 0 ? 'Nothing recorded yet.' : 'No records in this tab.'}
        columns={[
          { key: 'date', header: 'Date', cell: (r) => <NameLink href={`/inventory/production/${r.id}`}>{formatBusinessDayLong(r.producedOn)}</NameLink> },
          { key: 'status', header: 'Status', phoneRight: true, cell: (r) => <Badge status={r.status} /> },
          { key: 'kind', header: 'Kind', cell: (r) => KIND_LABEL[r.kind] ?? r.kind },
          { key: 'revision', header: 'Revision', numeric: true, cell: (r) => r.revision },
          { key: 'open', header: 'Open', phoneBare: true, phoneClass: 'max-md:hidden', cell: (r) => <OpenLink href={`/inventory/production/${r.id}`} label="Open" name={formatBusinessDayLong(r.producedOn)} /> },
        ]}
      />
    </Page>
  );
}

function LineRows({
  label,
  prefix,
  items,
  paidChoice = false,
}: {
  label: string;
  prefix: 'input' | 'output';
  items: { id: string; code: string; name: string; baseUnit: string }[];
  /** T-635: a slice's output line says whether the slicer is paid for it (a re-cut or trimming is not). */
  paidChoice?: boolean;
}) {
  return (
    <div>
      <span className="block text-sm font-medium text-neutral-700 dark:text-neutral-300">{label}</span>
      <div className="mt-2 space-y-2">
        {Array.from({ length: LINE_ROWS }).map((_, i) => (
          <div key={i} className={paidChoice ? 'grid grid-cols-1 gap-2 sm:grid-cols-4' : 'grid grid-cols-1 gap-2 sm:grid-cols-3'}>
            <Select name={`${prefix}ItemId`} defaultValue="" className="w-full">
              <option value="">— item —</option>
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.code} — {it.name}
                </option>
              ))}
            </Select>
            <Input name={`${prefix}Quantity`} inputMode="decimal" placeholder="quantity" className="w-full" />
            <Input name={`${prefix}Unit`} placeholder="unit (kg, g, ...)" className="w-full" />
            {paidChoice && (
              <Select name={`${prefix}Paid`} defaultValue="yes" className="w-full" aria-label="Paid to the slicer">
                <option value="yes">Paid</option>
                <option value="no">Not paid</option>
              </Select>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
