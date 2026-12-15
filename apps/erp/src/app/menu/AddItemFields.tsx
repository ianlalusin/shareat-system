'use client';

/**
 * The type field of "+ Item", and the category field (passed in as children) shown for an a la carte item only. Packages and refills are filed
 * under their built-in category by the server, so they have no category picker. The category field stays in page.tsx so its rule check is
 * statically inside the form's <CheckedForm> (t440-s2 guard G2).
 */
import { useState, type ReactNode } from 'react';
import { Field, Select } from '@/components/ui';

export function AddItemFields({ initialType, children }: { initialType: string; children: ReactNode }) {
  const [type, setType] = useState(initialType);
  return (
    <>
      <Field label="Type" width="name">
        <Select name="itemType" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="a_la_carte">À la carte</option>
          <option value="package">Package</option>
          <option value="refill">Refill</option>
        </Select>
      </Field>
      {type === 'a_la_carte' && children}
    </>
  );
}
