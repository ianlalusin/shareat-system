'use client';

/**
 * The two hierarchical switches for one page, inside the Edit dialog. Ticking Staff also ticks Managers; unticking Managers also unticks Staff.
 * Presentation only: `setStaffPageVisible` enforces the same rule on the server whatever is posted.
 */
import { useRef } from 'react';
import { SwitchField } from '@/components/ui';

export function StaffPageSwitchPair({ label, managersOn, staffOn }: { label: string; managersOn: boolean; staffOn: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const set = (name: 'managers' | 'staff', on: boolean) => {
    const input = box.current?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (input) input.checked = on;
  };
  return (
    <div ref={box} className="flex flex-wrap gap-x-6">
      <SwitchField name="managers" label={`Show ${label} to managers`} text="Managers" defaultOn={managersOn} onChange={(on) => !on && set('staff', false)} />
      <SwitchField name="staff" label={`Show ${label} to staff`} text="Staff" defaultOn={staffOn} onChange={(on) => on && set('managers', true)} />
    </div>
  );
}
