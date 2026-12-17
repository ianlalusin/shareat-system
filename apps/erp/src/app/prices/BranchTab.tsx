// busiest-first: exempt (one flat table of items, no panels). (T-683)
// T-701 S2: the Branch tab of /prices - what the commissary charges the company's own stores, as Item | Base | Rule | Final | Cost | Margin.
import Link from 'next/link';
import { can, type Actor } from '@shareat/auth';
import { itemsRepo, listBranchPriceRows, type BranchPriceRow, type Tx } from '@shareat/db';
import { computeBranchPrice } from '@shareat/domain';
import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { Table, Td, Th } from '@/components/ui';
import { clearSearchHref, matchesQuery } from '@/lib/search';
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
        } catch {
          final = null;
        }
      }
    } else if (row.manual[0]) {
      final = row.manual[0].manualCost;
      source = `Commissary manual cost (${row.manual.map((m) => m.storeName).join(', ')})`;
    }
    lines.push({ row, cost: basis, final, source });
  }
  return { lines, mayEdit };
}

/** Rule in words: "Fixed", "Cost + 10%", "Cost + ₱5.00", or the manual-cost fallback. */
export function ruleText(rule: BranchPriceRow['rule']): string {
  if (!rule) return 'Manual cost';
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
  if (!line.row.rule) return 'Manual cost';
  return line.cost === null ? 'No cost yet' : peso(line.cost);
}

/** True when the cost is a plain non-negative decimal (costBasisFor's text, any number of places). */
export function hasCost(cost: string | null): cost is string {
  return cost !== null && /^\d+(\.\d+)?$/.test(cost);
}

/** A cost at the centavo, rounded half up in integers (never floats), so the Margin can be taken as money. */
export function costAsMoney(cost: string): string {
  const [whole = '0', frac = ''] = cost.split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(3, '0').slice(0, 2)) + (frac.length > 2 && Number(frac[2]) >= 5 ? 1n : 0n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/** The cells of one row, as text. */
function view(line: BranchLine) {
  const m = hasCost(line.cost) ? marginOf(line.final, costAsMoney(line.cost)) : null;
  return {
    base: baseText(line),
    rule: ruleText(line.row.rule),
    final: line.final === null ? 'No cost yet' : peso(line.final),
    cost: hasCost(line.cost) ? peso(line.cost) : 'No cost yet',
    margin: m ? `${peso(m.amount)} (${m.percent}%)` : '-',
    negative: m?.negative === true,
  };
}

function EditButton({ line, mayEdit }: { line: BranchLine; mayEdit: boolean }) {
  if (!mayEdit) return null;
  const rule = line.row.rule;
  return (
    <ItemPricingFields
      itemId={line.row.itemId}
      itemName={line.row.name}
      typed={null}
      mode={rule?.pricingMode ?? 'percent_markup'}
      fixedAmount={rule?.fixedAmount ?? ''}
      fixedMarkupAmount={rule?.fixedMarkupAmount ?? ''}
      markupPercent={rule?.markupPercent ?? ''}
      marginAlertThresholdPct={rule?.marginAlertThresholdPct ?? ''}
      basis={hasCost(line.cost) ? line.cost : null}
    />
  );
}

export function BranchTab({ lines, mayEdit, q }: { lines: BranchLine[]; mayEdit: boolean; q: string }) {
  const shown = lines.filter((l) => matchesQuery(q, l.row.name));
  return (
    <>
      <FilterRow>
        <input type="hidden" name="tab" value="branch" />
        <SearchBox q={q} placeholder="Item…" />
      </FilterRow>
      <p className="text-sm text-muted">
        What the commissary charges your own stores. A price is Fixed, or the item&apos;s cost plus a percent or a peso amount.
        {!mayEdit && ' You can read these prices but not change them.'}
      </p>
      <SearchCount q={q} shown={shown.length} total={lines.length} />
      {q && lines.length > 0 && shown.length === 0 && <NoMatches q={q} clearHref={clearSearchHref('/prices', { tab: 'branch' })} />}
      {lines.length === 0 && <p className="text-sm text-muted">No item has a branch price yet. Open an item and choose Price to stores.</p>}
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
                      {mayEdit && <Td className="align-top"><EditButton line={l} mayEdit={mayEdit} /></Td>}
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
                  {mayEdit && <EditButton line={l} mayEdit={mayEdit} />}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
