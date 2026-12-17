'use client';

import { RequireSession } from '@/components/app-shell';
import { BillView } from '@/components/bill-view';

export default function Page() {
  return (
    <RequireSession>
      <BillView />
    </RequireSession>
  );
}
