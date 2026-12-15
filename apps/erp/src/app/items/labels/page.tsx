import { requirePageAccess } from '../../../lib/page-access';
import { itemsRepo } from '@shareat/db';
import { MAX_LABELS, withOrgPrincipal } from '../lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { Banner } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { PrintButton } from './PrintButton';
import { qrSvg } from './qr';

export const metadata = { title: 'Item labels — Shareat System' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * T-728 S4 - the label sheet. `?ids=a,b,c` names the items; each label shows the item name, its code in words and as a QR code (what a
 * scanner reads back into the Items search), and the maker's barcode as text when the item has one. A4, three labels across: the grid
 * is fixed print geometry. `@media print` hides everything but the sheet. Same read gate as /items (the route inherits it).
 */
export default async function ItemLabelsPage({ searchParams }: { searchParams: Promise<{ ids?: string | string[] }> }) {
  const { ids: rawIds } = await searchParams;
  const { actor, refusal } = await requirePageAccess('/items/labels');
  if (refusal) return refusal;

  const asked = [...new Set((Array.isArray(rawIds) ? rawIds.join(',') : (rawIds ?? '')).split(',').map((s) => s.trim()).filter((s) => UUID.test(s)))];
  const cut = asked.length > MAX_LABELS;
  const wanted = asked.slice(0, MAX_LABELS);
  const found = wanted.length === 0 ? [] : await withOrgPrincipal(actor.orgId, (tx) => itemsRepo.listItemsByIds(tx, actor.orgId, wanted));
  const byId = new Map(found.map((i) => [i.id, i]));
  const labels = wanted.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));

  return (
    <Page view="detail" density="table">
      <div className="label-sheet-chrome space-y-4">
        <PageHeader title="Item labels" description="Print on A4, three labels across. Each QR code holds the item code; scan it into the Items search to open the item." actions={<PrintButton />} />
        <a data-screen-return href="/items" className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}>Items</a>
        {cut && <Banner tone="warning">{`Only the first ${MAX_LABELS} of ${asked.length} items are shown. Narrow the list and print the rest separately.`}</Banner>}
        {labels.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No items to print. Open the Items list and use Print labels, or open one item and use Print label.</p>}
      </div>
      {labels.length > 0 && (
        <>
          <style>{LABEL_CSS}</style>
          <div className="label-print-root">
            <div className="label-grid">
              {labels.map((i) => {
                const qr = qrSvg(i.code);
                return (
                  <div key={i.id} className="label">
                    <svg className="label-qr" viewBox={qr.viewBox} role="img" aria-label={`QR code of ${i.code}`} shapeRendering="crispEdges">
                      <path d={qr.d} fill="#000" />
                    </svg>
                    <div className="label-text">
                      <div className="label-name">{i.name}</div>
                      <div className="label-code">{i.code}</div>
                      {i.barcode && <div className="label-barcode">{i.barcode}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

// Fixed print geometry: A4 with 8 mm margins holds 3 labels of 63.5 x 38.1 mm across and 7 down (194 x 281 mm usable). Black on white, whatever the theme.
const LABEL_CSS = `
.label-grid { display: grid; grid-template-columns: repeat(3, 63.5mm); gap: 0; width: max-content; background: #fff; color: #000; }
.label { box-sizing: border-box; width: 63.5mm; height: 38.1mm; padding: 2.5mm; display: flex; gap: 2.5mm; align-items: center; overflow: hidden; border: 0.2mm solid #bbb; break-inside: avoid; }
.label-qr { flex: none; width: 27mm; height: 27mm; background: #fff; }
.label-text { min-width: 0; flex: 1; }
.label-name { font-size: 9pt; line-height: 1.15; font-weight: 600; max-height: 3.45em; overflow: hidden; overflow-wrap: anywhere; }
.label-code { margin-top: 1.2mm; font: 700 10.5pt ui-monospace, Menlo, Consolas, monospace; }
.label-barcode { margin-top: 0.8mm; font: 7.5pt ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
@media print {
  @page { size: A4; margin: 8mm; }
  body:has(.label-print-root) *:not(:has(.label-print-root)):not(.label-print-root):not(.label-print-root *) { display: none !important; }
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }
  .label { border-color: #ddd; }
}`;
