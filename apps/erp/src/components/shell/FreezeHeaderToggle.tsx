'use client';
/** UX batch §9: one switch for every table. It flips a root attribute (CSS does the rest) and remembers the choice in a cookie. Default ON. */
import { useState } from 'react';
import { Checkbox } from '@/components/ui';
import { FREEZE_HEADER_COOKIE } from './freeze-header';

export function FreezeHeaderToggle({ initial }: { readonly initial: 'on' | 'off' }) {
  const [on, setOn] = useState(initial === 'on');
  return (
    <Checkbox
      label="Freeze table headers"
      className="text-xs"
      checked={on}
      onChange={(e) => {
        const next = e.target.checked;
        setOn(next);
        document.documentElement.dataset.freezeHeader = next ? 'on' : 'off';
        document.cookie = `${FREEZE_HEADER_COOKIE}=${next ? 'on' : 'off'}; path=/; max-age=31536000; samesite=lax`;
      }}
    />
  );
}
