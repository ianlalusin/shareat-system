'use client';

import { Button } from '@/components/ui';

/** Opens the browser's print window for the card sheet. */
export function PrintButton() {
  return (
    <Button type="button" variant="primary" icon={null} onClick={() => window.print()}>
      Print the cards
    </Button>
  );
}
