'use client';
/** UX batch §9: one switch for every table. It flips a root attribute (CSS does the rest) and remembers the choice in a cookie. Default ON. */
import { useState } from 'react';
import { Switch } from '@/components/ui';
import { FREEZE_HEADER_COOKIE } from './freeze-header';

export function FreezeHeaderToggle({ initial }: { readonly initial: 'on' | 'off' }) {
  const [on, setOn] = useState(initial === 'on');
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <Switch
        label="Freeze table headers"
        on={on}
        onToggle={() => {
          const next = !on;
          setOn(next);
          document.documentElement.dataset.freezeHeader = next ? 'on' : 'off';
          document.cookie = `${FREEZE_HEADER_COOKIE}=${next ? 'on' : 'off'}; path=/; max-age=31536000; samesite=lax`;
        }}
      />
      Freeze table headers
    </span>
  );
}
