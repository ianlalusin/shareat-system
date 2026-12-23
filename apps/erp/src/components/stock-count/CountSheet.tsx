import { paginateSheetRows, type SheetItem, type SheetRow } from './sheet-model';

export interface CountSheetRoom {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface CountSheetPack {
  readonly room: CountSheetRoom;
  readonly items: readonly SheetItem[];
}

export interface CountSheetProps {
  readonly storeName: string;
  readonly date: string;
  /** One pack of pages per room. */
  readonly packs: readonly CountSheetPack[];
}

function ColumnTable({ rows, roomName }: { rows: readonly SheetRow[]; roomName: string }) {
  if (rows.length === 0) return <div className="count-sheet-col-empty" />;
  return (
    <div className="count-sheet-col">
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
export function CountSheet({ storeName, date, packs }: CountSheetProps) {
  return (
    <div className="count-sheet-root">
      {/* Raw, so the `>` in the selectors is never escaped. */}
      <style dangerouslySetInnerHTML={{ __html: SHEET_CSS }} />

      {packs.flatMap(({ room, items }) => paginateSheetRows(items).map((page) => (
        <section key={`${room.id}:${page.pageNumber}`} className="count-sheet-page">
          <header className="count-sheet-header">
            <div>
              <h1 className="count-sheet-title">
                {storeName} — {room.name} ({room.code})
              </h1>
              <p className="count-sheet-sub">Stock count · {date}</p>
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
      )))}
    </div>
  );
}

// Compact A4 portrait geometry: 10 mm page margin leaves 190 x 277 mm.
// Two columns of at most 32 rows at 6.8 mm (~218 mm) + header (~13 mm) + column thead (~6 mm) + footer (~11 mm) = ~248 mm.
// A printed page is held to 275 mm: at the full 277 the footer's last pixels made an extra blank paper.
const SHEET_CSS = `
.count-sheet-root { display: grid; gap: 16px; color: #000; }
.count-sheet-page {
  background: #fff;
  color: #000;
  border: 1px solid #d4d4d4;
  padding: 10mm;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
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
.count-sheet-col, .count-sheet-col-empty { min-width: 0; min-height: 1px; }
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
/* This specific on purpose: globals.css sets 44px on .erp-page tbody > tr, which pushes a sheet onto a second paper. */
.count-sheet-table tbody > tr.count-sheet-row { height: 6.8mm; break-inside: avoid; }
.count-sheet-table tbody > tr.count-sheet-cat { height: 5.4mm; background: #efefef; break-inside: avoid; }
.count-sheet-table .count-sheet-row td { padding-block: 0.4mm; }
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
@media screen and (min-width: 1280px) {
  .count-sheet-root { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media screen and (max-width: 639.98px) {
  .count-sheet-page { padding: 3mm; }
  .count-sheet-columns { grid-template-columns: minmax(0, 1fr); }
}
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  body:has(.count-sheet-root) *:not(:has(.count-sheet-root)):not(.count-sheet-root):not(.count-sheet-root *) { display: none !important; }
  html, body { background: #fff !important; color: #000 !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }
  .count-sheet-root { display: block; }
  .count-sheet-page {
    width: auto;
    min-height: 275mm;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .count-sheet-cat { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`;
