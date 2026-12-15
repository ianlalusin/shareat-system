'use client';

import { Button } from '@/components/ui';

/** T-728 S4: opens the browser's print dialog for the label sheet. The sheet's own print styles do the rest. */
export function PrintButton() {
  return (
    <Button type="button" variant="primary" icon={null} onClick={() => window.print()}>
      Print
    </Button>
  );
}
