import { paginateSheetRows, type SheetItem, type SheetRow } from './sheet-model';

export interface CountSheetRoom {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface CountSheetProps {
  readonly storeName: string;
  readonly date: string;
  readonly rooms: readonly CountSheetRoom[];
  readonly items: readonly SheetItem[];
}

function ColumnTable({ rows, roomName }: { rows: readonly SheetRow[]; roomName: string }) {
  if (rows.length === 0) return <div className="count-sheet-col-empty" />;
  return (
    <div className="relative overflow-x-auto print:overflow-visible">
      <table className="count-sheet-table" aria-label={`Stock count items, ${roomName}`}>
        <thead>
          <tr>
            <th className="col-item">Item</th>
            <th className="col-unit">Unit</th>
            <th className="col-qty">Qty</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => {
            if (row.kind === 'category') {
              return (
                <tr key={`cat-${idx}-${row.label}`} className="count-sheet-cat">
                  <td colSpan={3}>{row.label}</td>
                </tr>
              );
            }
            if (row.kind === 'blank') {
              return (
                <tr key={`blank-${row.index}`} className="count-sheet-row">
                  <td className="col-item" />
                  <td className="col-unit" />
                  <td className="col-qty" />
                </tr>
              );
            }
            const { item } = row;
            return (
              <tr key={item.code} className="count-sheet-row">
                <td className="col-item">
                  <span className="item-name">{item.name}</span>
                  <span className="item-meta">
                    {item.code}
                    {item.purchaseHint ? ` · ${item.purchaseHint}` : ''}
                  </span>
                </td>
                <td className="col-unit">{item.baseUnit}</td>
                <td className="col-qty" />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Compact A4 two-column printable blind stock count sheet (T-390 / WO-18).
 *
 * Every printed page carries the store, room, count date, page number ("Page X of Y"),
 * repeating table headings in both columns, writable compact rows, and a "Counted by" footer.
 * Never prints any quantity.
 */
export function CountSheet({ storeName, date, rooms, items }: CountSheetProps) {
  const pagesPerRoom = paginateSheetRows(items);

  return (
    <div className="count-sheet-root">
      <style>{SHEET_CSS}</style>

      {rooms.map((room, roomIdx) =>
        pagesPerRoom.map((page) => (
          <section key={`${room.id}-p${page.pageNumber}`} className="count-sheet-page">
            <header className="count-sheet-header">
              <div>
                <h1 className="count-sheet-title">
                  {storeName} — {room.name} ({room.code})
                </h1>
                <p className="count-sheet-sub">
                  Stock count · {date}
                  {rooms.length > 1 ? ` · Room ${roomIdx + 1} of ${rooms.length}` : ''}
                </p>
              </div>
              <div className="count-sheet-page-num">
                Page {page.pageNumber} of {page.totalPages}
              </div>
            </header>

            <div className="count-sheet-columns">
              <ColumnTable rows={page.left} roomName={room.name} />
              <ColumnTable rows={page.right} roomName={room.name} />
            </div>

            <footer className="count-sheet-footer">
              <div className="count-sheet-sig">Counted by</div>
              <div className="count-sheet-sig">Checked by</div>
              <div className="count-sheet-sig">Time</div>
            </footer>
          </section>
        )),
      )}
    </div>
  );
}

// Compact A4 portrait geometry: 10 mm page margin leaves 190 x 277 mm.
// Two columns of 32 rows at ~6.8 mm each (~218 mm) + header (~13 mm) + column thead (~6 mm) + footer (~11 mm) = ~248 mm.
const SHEET_CSS = `
.count-sheet-root { display: flex; flex-direction: column; gap: 16px; color: #000; }
.count-sheet-page {
  background: #fff;
  color: #000;
  border: 1px solid #d4d4d4;
  padding: 10mm;
  box-sizing: border-box;
  width: 210mm;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 3mm;
  break-after: page;
}
.count-sheet-page:last-child { break-after: auto; }
.count-sheet-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4mm;
  border-bottom: 0.4mm solid #000;
  padding-bottom: 1.5mm;
}
.count-sheet-title { margin: 0; font-size: 11.5pt; font-weight: 700; line-height: 1.2; }
.count-sheet-sub { margin: 0.5mm 0 0; font-size: 8pt; color: #333; line-height: 1.2; }
.count-sheet-page-num { font-size: 8.5pt; font-weight: 700; white-space: nowrap; }
.count-sheet-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 4.5mm;
  align-items: start;
}
.count-sheet-col-empty { min-height: 1px; }
.count-sheet-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 8pt;
  line-height: 1.15;
}
.count-sheet-table th {
  border-bottom: 0.35mm solid #000;
  padding: 1mm 1.2mm;
  text-align: left;
  font-size: 7.5pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.count-sheet-table td {
  border-bottom: 0.2mm solid #bbb;
  padding: 0.8mm 1.2mm;
  vertical-align: middle;
}
.count-sheet-row { height: 6.8mm; break-inside: avoid; }
.count-sheet-cat { height: 5.4mm; background: #efefef; break-inside: avoid; }
.count-sheet-cat td {
  font-size: 7.5pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  border-top: 0.3mm solid #777;
  border-bottom: 0.3mm solid #777;
  padding: 0.8mm 1.2mm;
}
.count-sheet-table .col-item { width: auto; overflow: hidden; }
.count-sheet-table .col-unit { width: 11mm; text-align: center; white-space: nowrap; font-size: 7.5pt; }
.count-sheet-table .col-qty { width: 17mm; border-left: 0.2mm solid #bbb; }
.count-sheet-table .item-name { display: block; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.count-sheet-table .item-meta { display: block; font-size: 6.5pt; color: #555; font-family: ui-monospace, Menlo, Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.count-sheet-footer {
  margin-top: auto;
  padding-top: 3mm;
  display: grid;
  grid-template-columns: 2fr 2fr 1fr;
  column-gap: 6mm;
  font-size: 8pt;
}
.count-sheet-sig { border-top: 0.3mm solid #444; padding-top: 1mm; }
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  body:has(.count-sheet-root) *:not(:has(.count-sheet-root)):not(.count-sheet-root):not(.count-sheet-root *) { display: none !important; }
  html, body { background: #fff !important; color: #000 !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }
  .count-sheet-root { gap: 0; }
  .count-sheet-page {
    width: auto;
    max-width: none;
    min-height: 277mm;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .count-sheet-cat { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`;
