// busiest-first: exempt (a list of setups, then one setup's rows; no peer panels). (T-683)
// T-701 S3: the Price setups tab of /prices - what wholesale customers and the franchise are charged. A setup (the database keeps price_lists) is a NAME + a RULE;
// per-item rows are optional exceptions. Every row reads Item | Base | Rule | Final price | Cost | Margin (R2).
import Link from 'next/link';
import { can, type Actor } from '@shareat/auth';
import { customersRepo, type PriceListItemRow, type PriceListRow, type Tx } from '@shareat/db';
import { costBasisReader, priceOfRow } from '@shareat/domain';
import { isPackUnit, packOf, type Pack } from '@shareat/domain/pack';
import { PRICE_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, LinkRow, RowAction, RowLink, Select, Table, Td, Th, Badge, EmptyNote, SignalTip } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { peso } from '@/lib/format';
import type { typedFor } from '@/lib/keep-typing';
import { createPriceListAction, setDefaultPriceListAction, updatePriceSetupAction } from '../customers/actions';
import { listItems } from '../items/lib';
import { PriceRateForm } from './PriceRateForm';
import { costAsMoney, hasCost } from './BranchTab';
import { marginOf } from './margin';
import { setupFigureInput, setupRuleText } from './setup-rule';

type TypedView = ReturnType<typeof typedFor>;

export interface SetupSummary {
  list: PriceListRow;
  exceptions: number;
}

export interface SetupRow {
  row: PriceListItemRow;
  cost: string | null;
  final: string | null;
  /** T-795: the price of one pack, when the item has one. */
  packFinal: { rate: string; pack: Pack } | null;
}

export interface SetupsData {
  /** Whoever holds manage_price_lists may change a rule; whoever holds manage_chart_of_accounts may add exceptions and pick the default list (the writers' own gates). */
  mayRule: boolean;
  mayRows: boolean;
  setups: SetupSummary[];
  open: { list: PriceListRow; rows: SetupRow[] } | null;
  items: { id: string; name: string; code: string; baseUnit: string; pack: Pack | null; perPack: boolean }[];
}

/** Reads only. Cost comes from `costBasisFor` and the price from the shared resolvers (`priceOfRow`); nothing is computed here. */
export async function loadSetups(tx: Tx, actor: Actor, setupId: string | undefined): Promise<SetupsData> {
  const mayRule = await can(tx, actor, 'manage_price_lists', {});
  const mayRows = await can(tx, actor, 'manage_chart_of_accounts', {});
  const lists = await customersRepo.listPriceLists(tx, actor.orgId);
  const setups: SetupSummary[] = [];
  for (const list of lists) setups.push({ list, exceptions: (await customersRepo.listPriceListItems(tx, actor.orgId, list.id)).length });
  const picked = setupId ? lists.find((l) => l.id === setupId) : undefined;
  if (!picked) return { mayRule, mayRows, setups, open: null, items: [] };
  const costOf = costBasisReader(tx, actor.orgId);
  const rows: SetupRow[] = [];
  for (const row of await customersRepo.listPriceListItems(tx, actor.orgId, picked.id)) {
    const priced = await priceOfRow(row, costOf);
    const packFinal = priced?.packRate && priced.pack ? { rate: priced.packRate, pack: priced.pack } : null;
    rows.push({ row, cost: (await costOf(row.itemId)) ?? null, final: priced?.rate ?? null, packFinal });
  }
  const rowUnits = new Map(rows.map((r) => [r.row.itemId, r.row.unit]));
  const items = mayRows ? (await listItems(actor.orgId, false, undefined, true)).map((it) => {
    const pack = packOf(it);
    return { id: it.id, name: it.name, code: it.code, baseUnit: it.baseUnit, pack, perPack: pack !== null && rowUnits.get(it.id) === pack.unit };
  }) : [];
  return { mayRule, mayRows, setups, open: { list: picked, rows }, items };
}

function rowRuleText(r: PriceListItemRow): string {
  if (r.pricingMode === 'fixed') return 'Fixed';
  return setupRuleText(r.pricingMode, r.pricingMode === 'fixed_markup' ? r.markupAmount : r.markupPercent);
}

function rowView(l: SetupRow) {
  const m = hasCost(l.cost) ? marginOf(l.final, costAsMoney(l.cost)) : null;
  return {
    base: l.row.pricingMode === 'fixed' ? '-' : l.cost === null ? 'No cost yet' : peso(l.cost),
    rule: rowRuleText(l.row),
    // T-795: a per-pack row whose item lost its pack has no price for that reason, not for want of a cost.
    final: l.final !== null ? peso(l.final) : isPackUnit(l.row.unit) && packOf(l.row)?.unit !== l.row.unit ? 'No pack on the item' : 'No cost yet',
    packLine: l.packFinal ? `${peso(l.packFinal.rate)} per ${l.packFinal.pack.unit} (${l.packFinal.pack.size} ${l.row.baseUnit})` : null,
    cost: hasCost(l.cost) ? peso(l.cost) : 'No cost yet',
    margin: m ? `${peso(m.amount)} (${m.percent}%)` : '-',
    negative: m?.negative === true,
  };
}

export function SetupsTab({ data, errorText, typed }: { data: SetupsData; errorText?: string; typed: TypedView | null }) {
  if (data.open) return <SetupDetail data={data} open={data.open} errorText={errorText} typed={typed} />;
  const { setups, mayRule, mayRows } = data;
  return (
    <>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <SignalTip kind="help" label="Price setups">What wholesale customers and the franchise are charged. A setup is a name and a rule; an item can have its own row as an exception. A customer with no setup uses the default one.</SignalTip>
        {mayRule && mayRows && (
          <FormModal trigger="+ Setup" triggerLabel="Setup (add a new one)" title="New setup" size="sm">
            <CheckedForm rules={PRICE_SETUP_RULES} action={createPriceListAction} className="space-y-4">
              <FormGrid>
                <Field width="name" label="Name" rule={PRICE_SETUP_RULES.name}>
                  <Input {...nativeAttrs(PRICE_SETUP_RULES.name)} placeholder="Wholesale - meat" className="w-full" />
                </Field>
                <Field width="long" label="Rule" rule={PRICE_SETUP_RULES.defaultMode} hint="How an item with no row of its own is priced.">
                  <Select {...nativeAttrs(PRICE_SETUP_RULES.defaultMode)} defaultValue="" className="w-full">
                    <option value="" disabled>
                      Select…
                    </option>
                    <option value="fixed">Fixed ₱</option>
                    <option value="fixed_markup">Cost + ₱</option>
                    <option value="percent_markup">Cost + %</option>
                  </Select>
                </Field>
                <Field width="short" label="Amount or percent" rule={PRICE_SETUP_RULES.defaultRate} hint="Pesos, or a percent for Cost + %. Negative on a Cost rule is a discount.">
                  <Input {...nativeAttrs(PRICE_SETUP_RULES.defaultRate)} defaultValue="" inputMode="decimal" className="w-full" />
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">Save</SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        )}
      </div>
      {setups.length === 0 && <EmptyNote>No setups yet.</EmptyNote>}
      {setups.length > 0 && (
        <>
          <div className="hidden md:block">
            <Table label="Price setups">
              <thead>
                <tr>
                  <Th>Setup</Th>
                  <Th>Rule</Th>
                  <Th numeric>Exceptions</Th>
                  <Th>Default</Th>
                  {mayRows && <Th>Actions</Th>}
                </tr>
              </thead>
              <tbody>
                {setups.map(({ list, exceptions }) => (
                  <LinkRow key={list.id}>
                    <Td className="font-medium">
                      <RowLink href={`/prices?tab=setups&setup=${list.id}`}>{list.name}</RowLink>
                    </Td>
                    <Td className={list.defaultMode ? '' : 'text-muted'}>{setupRuleText(list.defaultMode, list.defaultRate)}</Td>
                    <Td className="text-right tabular-nums">{exceptions}</Td>
                    <Td>{list.isDefault && <Badge tone="success" label="Default" />}</Td>
                    {mayRows && (
                      <Td>
                        <RowAction>
                          <DefaultControl list={list} anyDefault={setups.some((s) => s.list.isDefault)} />
                        </RowAction>
                      </Td>
                    )}
                  </LinkRow>
                ))}
              </tbody>
            </Table>
          </div>
          <div className="space-y-4 md:hidden">
            {setups.map(({ list, exceptions }) => (
              <div key={list.id} className="relative space-y-2 rounded-[14px] border border-surface-border p-4">
                <RowLink href={`/prices?tab=setups&setup=${list.id}`} className="inline-flex min-h-11 items-center font-medium underline-offset-4">
                  {list.name}
                </RowLink>
                {list.isDefault && <Badge tone="success" label="Default" />}
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted">Rule</dt>
                  <dd className="text-right">{setupRuleText(list.defaultMode, list.defaultRate)}</dd>
                  <dt className="text-muted">Exceptions</dt>
                  <dd className="text-right tabular-nums">{exceptions}</dd>
                </dl>
                {mayRows && (
                  <RowAction>
                    <DefaultControl list={list} anyDefault={setups.some((s) => s.list.isDefault)} />
                  </RowAction>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

/** Make default / Unset default: a confirm first, it changes what every customer with no setup of their own is charged. */
function DefaultControl({ list, anyDefault }: { list: PriceListRow; anyDefault: boolean }) {
  return (
    <form action={setDefaultPriceListAction}>
      {list.isDefault ? (
        <ConfirmDestructive
          tier="confirm"
          quiet
          label="Unset default"
          consequence={`${list.name} stops being the default. A customer with no setup of their own then has rates typed on each order.`}
        />
      ) : (
        <>
          <input type="hidden" name="priceListId" value={list.id} />
          <ConfirmDestructive
            tier="confirm"
            quiet
            label="Make default"
            consequence={`Make ${list.name} the default setup? A customer with no setup of their own is then priced from it.${anyDefault ? ' The current default stops being the default.' : ''}`}
          />
        </>
      )}
    </form>
  );
}

function SetupDetail({ data, open, errorText, typed }: { data: SetupsData; open: NonNullable<SetupsData['open']>; errorText?: string; typed: TypedView | null }) {
  const { list, rows } = open;
  const rule = setupRuleText(list.defaultMode, list.defaultRate);
  return (
    <>
      <div className="flex flex-wrap items-center gap-4">
        <Link data-screen-return href="/prices?tab=setups" className={NAV_LINK}>
          All setups
        </Link>
        <h2 className="text-lg font-semibold">{list.name}</h2>
        {list.isDefault && <Badge tone="success" label="Default" />}
        {data.mayRule && (
          <EditableRecord
            action={updatePriceSetupAction}
            label={list.name}
            hidden={{ priceListId: list.id }}
            typed={typed}
            rules={PRICE_SETUP_RULES}
            errorText={errorText}
          >
            <FormGrid>
              <Field size="M" label="Name" rule={PRICE_SETUP_RULES.name}>
                <Input {...nativeAttrs(PRICE_SETUP_RULES.name)} defaultValue={list.name} className="w-full" />
              </Field>
              <Field width="long" label="Rule" rule={PRICE_SETUP_RULES.defaultMode} hint="How an item with no row of its own is priced.">
                <Select {...nativeAttrs(PRICE_SETUP_RULES.defaultMode)} defaultValue={list.defaultMode ?? ''} className="w-full">
                  <option value="" disabled>
                    Select…
                  </option>
                  <option value="fixed">Fixed ₱</option>
                  <option value="fixed_markup">Cost + ₱</option>
                  <option value="percent_markup">Cost + %</option>
                </Select>
              </Field>
              <Field width="short" label="Amount or percent" rule={PRICE_SETUP_RULES.defaultRate} hint="Pesos, or a percent for Cost + %. Negative on a Cost rule is a discount.">
                <Input {...nativeAttrs(PRICE_SETUP_RULES.defaultRate)} defaultValue={setupFigureInput(list.defaultMode, list.defaultRate)} inputMode="decimal" className="w-full" />
              </Field>
            </FormGrid>
          </EditableRecord>
        )}
        {data.mayRows && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <FormModal
              trigger="+ Exception"
              title="Set an exception"
              size="md"
              description={<>An item with its own row is priced by that row, not by the rule. Setting a row for an item that has one <strong>replaces</strong> it.</>}
            >
              <PriceRateForm listId={list.id} items={data.items} />
            </FormModal>
          </div>
        )}
      </div>
      <p className={`text-sm ${list.defaultMode ? '' : 'text-muted'}`}>
        Rule for any item without its own row: <strong>{rule}</strong>
        {!list.defaultMode && ' - until it has one, only the rows below are priced, and any other item is refused.'}
      </p>
      {rows.length === 0 && <EmptyNote>No exceptions. Every item is priced by the rule above.</EmptyNote>}
      {rows.length > 0 && (
        <>
          <div className="hidden md:block">
            <Table label={`${list.name} exceptions`}>
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th numeric>Base</Th>
                  <Th>Rule</Th>
                  <Th numeric>Final price</Th>
                  <Th numeric>Cost</Th>
                  <Th numeric>Margin</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const v = rowView(l);
                  return (
                    <tr key={l.row.id}>
                      <Td className="align-top font-medium">{l.row.itemName}</Td>
                      <Td className="align-top text-right tabular-nums">{v.base}</Td>
                      <Td className="align-top">{v.rule}</Td>
                      <Td className="align-top text-right tabular-nums">
                        {v.final}
                        {v.packLine && <span className="block whitespace-nowrap text-xs text-muted">{v.packLine}</span>}
                      </Td>
                      <Td className="align-top text-right tabular-nums">{v.cost}</Td>
                      <Td className={`align-top text-right tabular-nums ${v.negative ? 'text-danger' : ''}`}>{v.margin}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
          <div className="space-y-4 md:hidden">
            {rows.map((l) => {
              const v = rowView(l);
              return (
                <div key={l.row.id} className="space-y-2 rounded-[14px] border border-surface-border p-4">
                  <div className="font-medium">{l.row.itemName}</div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted">Base</dt><dd className="text-right tabular-nums">{v.base}</dd>
                    <dt className="text-muted">Rule</dt><dd className="text-right">{v.rule}</dd>
                    <dt className="text-muted">Final price</dt>
                    <dd className="text-right tabular-nums">
                      {v.final}
                      {v.packLine && <span className="block text-xs text-muted">{v.packLine}</span>}
                    </dd>
                    <dt className="text-muted">Cost</dt><dd className="text-right tabular-nums">{v.cost}</dd>
                    <dt className="text-muted">Margin</dt><dd className={`text-right tabular-nums ${v.negative ? 'text-danger' : ''}`}>{v.margin}</dd>
                  </dl>
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
