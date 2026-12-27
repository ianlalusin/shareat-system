import { FilterRow } from '@/components/FilterRow';
import { NoMatches, SearchBox, SearchCount } from '@/components/SearchBox';
import { Badge, EmptyNote, LinkRow, RowLink, Table, Td, Th } from '@/components/ui';
import { clearSearchHref, matchesQuery } from '@/lib/search';
import type { OnlineShopRow } from '@shareat/domain';
import { priceWords } from './lib';

/** "What customers see": every a la carte item, its online price, and why it is off when it is off. A row opens the menu item. */
export function ShopSection({ storeId, rows, q }: { storeId: string; rows: OnlineShopRow[]; q: string }) {
  const shown = rows.filter((r) => matchesQuery(q, r.name));
  const on = rows.filter((r) => r.on).length;
  return (
    <section data-online-shop className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-medium">What customers see</h2>
          <p className="text-sm text-muted" data-shop-count>{`${rows.length} ${rows.length === 1 ? 'item' : 'items'}: ${on} on, ${rows.length - on} off`}</p>
        </div>
        <FilterRow>
          <input type="hidden" name="store" value={storeId} />
          <SearchBox q={q} placeholder="Item…" />
        </FilterRow>
      </div>
      <SearchCount q={q} shown={shown.length} total={rows.length} />
      {q && rows.length > 0 && shown.length === 0 && <NoMatches q={q} clearHref={clearSearchHref('/settings/online-ordering', { store: storeId })} />}
      {rows.length === 0 ? (
        <EmptyNote>There are no a la carte items on the menu yet.</EmptyNote>
      ) : (
        shown.length > 0 && (
          <Table label="What customers see">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th numeric>Online price</Th>
                <Th>Online</Th>
                <Th>Why</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <LinkRow key={r.itemId}>
                  <Td>
                    <RowLink href={`/menu/items/${r.itemId}`}>{r.name}</RowLink>
                  </Td>
                  <Td className="text-right tabular-nums">{priceWords(r.prices)}</Td>
                  <Td>
                    <Badge tone={r.on ? 'success' : 'closed'} label={r.on ? 'On' : 'Off'} />
                  </Td>
                  <Td className="text-muted">{r.reason ?? ''}</Td>
                </LinkRow>
              ))}
            </tbody>
          </Table>
        )
      )}
    </section>
  );
}
