// busiest-first: exempt (one flat table of items, no panels). (T-683)
// T-701 S2: the Branch tab of /prices - what the commissary charges the company's own stores, as Item | Base | Rule | Final | Cost | Margin.
import Link from 'next/link';
import { can, type Actor } from '@shareat/auth';
import { errorFields, logger } from '@shareat/core/logger';
import { itemsRepo, listBranchPriceRows, type BranchPriceRow, type Tx } from '@shareat/db';
import { computeBranchPrice } from '@shareat/domain';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { Table, Td, Th, EmptyNote, SignalTip } from '@/components/ui';
import { clearSearchHref, matchesQuery } from '@/lib/search';
import type { TypedView } from '@/lib/keep-typing';
import { peso } from '@/lib/format';
import { ItemPricingFields } from '../items/ItemPricingFields';
import { marginOf } from './margin';

export interface BranchLine {
  row: BranchPriceRow;
  /** costBasisFor, or null = "No cost yet". */
  cost: string | null;
  /** The price orders charge: the rule worked out on the cost, else the commissary's manual cost; null when a cost rule has no cost yet. */
  final: string | null;
  /** Where the final price comes from when it is not a branch rule. */
  source: string | null;
}

/** The rows of the tab. Cost and price come from `costBasisFor` and `computeBranchPrice` only; nothing is computed here. */
export async function loadBranchLines(tx: Tx, actor: Actor): Promise<{ lines: BranchLine[]; mayEdit: boolean }> {
  const mayEdit = await can(tx, actor, 'manage_price_lists', {});
  const rows = await listBranchPriceRows(tx, actor.orgId);
  const lines: BranchLine[] = [];
  for (const row of rows) {
    const basis = (await itemsRepo.costBasisFor(tx, actor.orgId, row.itemId))?.basis ?? null;
    let final: string | null = null;
    let source: string | null = null;
    if (row.rule) {
      if (basis !== null || row.rule.pricingMode === 'fixed') {
        try {
          final = computeBranchPrice(row.rule, basis ?? '0').price;
        } catch (err) {
          // T-663: shown as "No cost yet" (the screen cannot say more), but never silently - the cause goes to the log with the item.
          logger.error({ ...errorFields(err), itemId: row.itemId }, 'prices branch: could not work out the price');
          final = null;
        }
      }
    } else if (row.manual[0]) {
      final = row.manual[0].manualCost;
      // Two commissaries can hold different manual costs: every amount is named, so the one in Final is not mistaken for the only one.
      source = `Commissary manual cost: ${row.manual.map((m) => `${m.storeName} ${peso(m.manualCost)}`).join(', ')}`;
    }
    lines.push({ row, cost: basis, final, source });
  }
  return { lines, mayEdit };
}

/** Rule in words: "Fixed", "Cost + 10%", "Cost + ₱5.00"; no rule is "Manual cost" (a commissary prices it) or "No rule yet". */
export function ruleText(rule: BranchPriceRow['rule'], hasManual = false): string {
  if (!rule) return hasManual ? 'Manual cost' : 'No rule yet';
  if (rule.pricingMode === 'fixed') return 'Fixed';
  if (rule.pricingMode === 'percent_markup') return `Cost + ${trimZeros(rule.markupPercent)}%`;
  return `Cost + ${peso(rule.fixedMarkupAmount ?? '0')}`;
}

function trimZeros(v: string | null): string {
  if (v === null) return '0';
  return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v;
}

/** Base is Cost for a cost rule (R3); a typed Fixed price has none. */
function baseText(line: BranchLine): string {
  if (line.row.rule?.pricingMode === 'fixed') return '-';
  if (!line.row.rule) return line.row.manual.length > 0 ? 'Manual cost' : 'No rule yet';
  return line.cost === null ? 'No cost yet' : peso(line.cost);
}

/** True when the cost is a plain non-negative decimal (costBasisFor's text, any number of places). */
export function hasCost(cost: string | null): cost is string {
  return cost !== null && /^\d+(\.\d+)?$/.test(cost);
}

/** A cost at the centavo, rounded half up in integers (never floats), so the Margin can be taken as money. */
export function costAsMoney(cost: string): string {
  const [whole = '0', frac = ''] = cost.split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(3, '0').slice(0, 2)) + ('56789'.includes(frac[2] ?? '0') ? 1n : 0n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/** The cells of one row, as text. */
function view(line: BranchLine) {
  const m = hasCost(line.cost) ? marginOf(line.final, costAsMoney(line.cost)) : null;
  return {
    base: baseText(line),
    rule: ruleText(line.row.rule, line.row.manual.length > 0),
    final: line.final === null ? (line.row.rule ? 'No cost yet' : 'No price yet') : peso(line.final),
    cost: hasCost(line.cost) ? peso(line.cost) : 'No cost yet',
    margin: m ? `${peso(m.amount)} (${m.percent}%)` : '-',
    negative: m?.negative === true,
  };
}

function EditButton({ line, mayEdit, typed }: { line: BranchLine; mayEdit: boolean; typed: TypedView | null }) {
  if (!mayEdit) return null;
  const rule = line.row.rule;
  return (
    <ItemPricingFields
      itemId={line.row.itemId}
      itemName={line.row.name}
      typed={typed}
      mode={rule?.pricingMode ?? 'percent_markup'}
      fixedAmount={rule?.fixedAmount ?? ''}
      fixedMarkupAmount={rule?.fixedMarkupAmount ?? ''}
      markupPercent={rule?.markupPercent ?? ''}
      marginAlertThresholdPct={rule?.marginAlertThresholdPct ?? ''}
      basis={hasCost(line.cost) ? line.cost : null}
    />
  );
}

/** `typedOf` is `(id) => typedFor(sp, ITEM_PRICING, id, personId)` from the page (T-389): a refused save brings the typing back. */
export function BranchTab({ lines, mayEdit, q, typedOf }: { lines: BranchLine[]; mayEdit: boolean; q: string; typedOf: (itemId: string) => TypedView | null }) {
  const shown = lines.filter((l) => matchesQuery(q, l.row.name));
  return (
    <>
      <FilterRow>
        <input type="hidden" name="tab" value="branch" />
        <SearchBox q={q} placeholder="Item…" />
      </FilterRow>
      <div className="flex items-center text-sm text-muted">
        {!mayEdit && <span>You can read these prices but not change them.</span>}
        <SignalTip kind="help" label="Branch prices">What the commissary charges your own stores. A price is Fixed, or the item&apos;s cost plus a percent or a peso amount.</SignalTip>
      </div>
      <SearchCount q={q} shown={shown.length} total={lines.length} />
      {q && lines.length > 0 && shown.length === 0 && <NoMatches q={q} clearHref={clearSearchHref('/prices', { tab: 'branch' })} />}
      {lines.length === 0 && <EmptyNote>No item is sold to branches yet. Turn on Wholesale on an item and it shows here to be priced.</EmptyNote>}
      {shown.length > 0 && (
        <>
          <div className="hidden md:block">
            <Table label="Branch prices">
              <thead>
                <tr>
                  <Th>Item</Th>
                  <Th numeric>Base</Th>
                  <Th>Rule</Th>
                  <Th numeric>Final</Th>
                  <Th numeric>Cost</Th>
                  <Th numeric>Margin</Th>
                  <Th>Source</Th>
                  {mayEdit && <Th>Edit</Th>}
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => {
                  const v = view(l);
                  return (
                    <tr key={l.row.itemId}>
                      <Td className="align-top font-medium">{l.row.name}</Td>
                      <Td className="align-top text-right tabular-nums">{v.base}</Td>
                      <Td className="align-top">{v.rule}</Td>
                      <Td className="align-top text-right tabular-nums">{v.final}</Td>
                      <Td className="align-top text-right tabular-nums">{v.cost}</Td>
                      <Td className={`align-top text-right tabular-nums ${v.negative ? 'text-danger' : ''}`}>{v.margin}</Td>
                      <Td className="align-top text-muted">{l.source ?? ''}</Td>
                      {mayEdit && <Td className="align-top"><EditButton line={l} mayEdit={mayEdit} typed={typedOf(l.row.itemId)} /></Td>}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
          <div className="space-y-4 md:hidden">
            {shown.map((l) => {
              const v = view(l);
              return (
                <div key={l.row.itemId} className="space-y-2 rounded-[14px] border border-surface-border p-4">
                  <Link href={`/items/${l.row.itemId}`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">{l.row.name}</Link>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted">Base</dt><dd className="text-right tabular-nums">{v.base}</dd>
                    <dt className="text-muted">Rule</dt><dd className="text-right">{v.rule}</dd>
                    <dt className="text-muted">Final</dt><dd className="text-right tabular-nums">{v.final}</dd>
                    <dt className="text-muted">Cost</dt><dd className="text-right tabular-nums">{v.cost}</dd>
                    <dt className="text-muted">Margin</dt><dd className={`text-right tabular-nums ${v.negative ? 'text-danger' : ''}`}>{v.margin}</dd>
                    {l.source && (<><dt className="text-muted">Source</dt><dd className="text-right">{l.source}</dd></>)}
                  </dl>
                  {mayEdit && <EditButton line={l} mayEdit={mayEdit} typed={typedOf(l.row.itemId)} />}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
