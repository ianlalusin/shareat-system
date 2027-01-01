import qrcode from 'qrcode-generator';
import { fillTerms, loadVoucherBatch } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { NAV_LINK } from '@/components/action-link';
import { withActorPrincipal } from '../../../expenses/lib';
import { PrintButton } from '@/components/PrintButton';
import { peso } from '@/lib/format';
import { batchGives } from '../../words';

export const dynamic = 'force-dynamic';

/** Only the cards go on paper: the same rule as the item labels and the count sheet. */
const PRINT_CSS = `@media print {
  @page { size: A4; margin: 8mm; }
  body:has(.voucher-print-root) *:not(:has(.voucher-print-root)):not(.voucher-print-root):not(.voucher-print-root *) { display: none !important; }
  html, body { background: white !important; margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; }
}`;

/**
 * The card sheet (T-729 S3): one card per UNUSED code, with the code in big letters and a QR holding the code text only. The QR is drawn on the server as inline SVG, so
 * the codes never leave the page. Only active codes are printed: a used or cancelled card would be a trap on the counter.
 */
export default async function VoucherPrintPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  const { actor, refusal } = await requirePageAccess('/vouchers');
  if (refusal) return refusal;
  const { batch, codes } = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadVoucherBatch(tx, actor, batchId));
  const cards = codes.filter((c) => c.status === 'active' && !c.expired);
  const gives = batchGives(batch);
  const terms = fillTerms(batch.terms, { expiresAt: new Date(batch.expiresAt), minBill: batch.minBill });
  const qrOf = (code: string): { size: number; path: string } => {
    const qr = qrcode(0, 'M');
    qr.addData(code);
    qr.make();
    const size = qr.getModuleCount();
    const parts: string[] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (qr.isDark(r, c)) parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
    return { size, path: parts.join('') };
  };
  return (
    <Page density="table">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-center gap-4 print:hidden">
        <a className={NAV_LINK} href={`/vouchers/${batch.id}`}>
          Back to the batch
        </a>
        <PrintButton />
        <span className="text-sm text-muted">{cards.length} cards (unused and not expired).</span>
      </div>
      <div className="voucher-print-root grid grid-cols-2 gap-4 print:gap-2 md:grid-cols-3" data-voucher-cards>
        {cards.map((c) => {
          const qr = qrOf(c.code);
          return (
            <div key={c.id} className="break-inside-avoid space-y-2 rounded-lg border border-neutral-400 p-4 text-center">
              <p className="text-sm font-medium">Shareat voucher</p>
              <p className="text-sm font-semibold">{batch.gives === 'items' ? `Free: ${gives}` : gives}</p>
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                className="mx-auto size-28 bg-white"
                shapeRendering="crispEdges"
                role="img"
                aria-label={`QR code for voucher ${c.code}`}
              >
                <rect width={qr.size} height={qr.size} fill="white" />
                <path d={qr.path} fill="black" />
              </svg>
              <p className="font-mono text-xl font-semibold tracking-widest">{c.code}</p>
              {/* Said once: the card leaves out a line the terms already fill in. */}
              {batch.terms?.includes('{last day}') ? null : <p className="text-xs">Last day {toBusinessDate(new Date(batch.expiresAt))}</p>}
              {batch.minBill && !batch.terms?.includes('{minimum}') ? <p className="text-xs">Minimum bill {peso(batch.minBill)}</p> : null}
              {terms ? <p className="whitespace-pre-line text-left text-xs leading-snug">{terms}</p> : null}
            </div>
          );
        })}
      </div>
    </Page>
  );
}
