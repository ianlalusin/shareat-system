'use client';

import { Button } from '@/components/ui';

/** Opens the browser's print window. The page's own print styles do the rest. */
export function PrintButton() {
  return (
    <Button type="button" variant="primary" icon={null} onClick={() => window.print()}>
      Print
    </Button>
  );
}
