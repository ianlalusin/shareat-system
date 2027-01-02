import { requirePageAccess } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { PrinterScreen } from '../_printer/PrinterScreen';
import { PrintByItself } from '../_printer/PrintByItself';
import { loadOwnPrinting } from './lib';

export const metadata = { title: 'Printer — Shareat POS' };
export const dynamic = 'force-dynamic';

/** T-532 S1: /pos/printer inherits `/pos` (record_sale) by prefix. The printer choice is the device's own; T-805's two settings are the cash register's (`./actions`). */
export default async function PosPrinterPage() {
  const { refusal, actor } = await requirePageAccess('/pos/printer');
  if (refusal) return refusal;
  const own = await loadOwnPrinting(actor);
  return (
    <Page density="table">
      <PrinterScreen />
      <PrintByItself own={own} />
    </Page>
  );
}
