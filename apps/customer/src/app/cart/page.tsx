'use client';

import { RequireSession } from '@/components/app-shell';
import { CartView } from '@/components/cart-view';

export default function Page() {
  return (
    <RequireSession>
      <CartView />
    </RequireSession>
  );
}
