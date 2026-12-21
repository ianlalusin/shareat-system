/**
 * T-673 S3 - the one-line notice under the Menu header for the selected store: it either says this store lowers stock at each sale, or (when the organisation's
 * setting is On but this store's new POS is not live yet) says so and links to the page that fixes it. Setting Off = no notice at all.
 */
import Link from 'next/link';
import { Banner, SignalTip } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import type { SaleStockStatus } from '@shareat/domain';

export function SaleStockNotice({ status, storeId, storeName, canManageStores = false }: { status: SaleStockStatus; storeId: string; storeName: string; canManageStores?: boolean }) {
  if (!status.orgFlagOn) return null;
  if (status.lowers) {
    return (
      <div>
        <SignalTip kind="help" label="Stock at each sale">
          <span data-sale-stock-notice="on">
            This store lowers stock at each sale. An item that reaches 0 stock goes sold out by itself, and comes back when stock arrives.
          </span>
        </SignalTip>
      </div>
    );
  }
  return (
    <Banner tone="info">
      <span data-sale-stock-notice="off">
        {`Lower stock at each sale is On, but ${storeName} does not lower stock yet: its new POS is not live yet. `}
        {canManageStores ? (
          <Link href={`/admin/stores/${storeId}`} className={NAV_LINK}>
            Go to the store page
          </Link>
        ) : (
          <span data-ask-admin>Ask an admin to take it live.</span>
        )}
      </span>
    </Banner>
  );
}
