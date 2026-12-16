'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui';
import type { MenuItem } from '@/data/types';
import { flatChoices, displayTotal, missingGroups, ruleText, toggleChoice, type Choices } from '@/lib/menu-pick';
import { peso } from '@/lib/format';

/**
 * T-722 rule 5 - the option sheet (as in v1): pick a size, then the choices its groups allow. The groups' own minimum and maximum are enforced here; the server re-checks them in C3.
 * A sold-out size cannot be picked. Prices are display only. Compact: 44px taps, no arrows.
 */
export function OptionSheet({ item, onAdd, onClose }: { item: MenuItem; onAdd: (pick: { variantId: string; optionIds: string[] }) => void; onClose: () => void }) {
  const variants = item.variants ?? [];
  const firstOpen = variants.find((v) => !v.soldOut) ?? variants[0];
  const [variantId, setVariantId] = useState<string | null>(firstOpen?.id ?? null);
  const [choices, setChoices] = useState<Choices>({});
  const variant = useMemo(() => variants.find((v) => v.id === variantId) ?? null, [variants, variantId]);
  if (!variant) return null;
  const missing = missingGroups(variant, choices);
  const total = displayTotal(variant, choices);
  const blocked = variant.soldOut || missing.length > 0;

  return (
    <div className="motion-backdrop fixed inset-0 z-30 flex items-end bg-black/40" role="dialog" aria-modal="true" aria-label={`Options for ${item.name}`}>
      <div className="motion-sheet max-h-[90vh] w-full overflow-y-auto rounded-t-lg border border-border bg-card p-2 text-card-foreground">
        <p className="px-2 py-2 text-base font-semibold">{item.name}</p>
        {variants.length > 1 ? (
          <fieldset className="mb-2">
            <legend className="px-2 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Size</legend>
            <div className="space-y-2">
              {variants.map((v) => (
                <label key={v.id} className={`flex min-h-[44px] items-center justify-between gap-2 rounded-md border border-border px-2 ${v.soldOut ? 'opacity-60' : ''}`}>
                  <span className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="size"
                      checked={v.id === variantId}
                      disabled={v.soldOut}
                      onChange={() => {
                        setVariantId(v.id);
                        setChoices({});
                      }}
                    />
                    <span className="text-sm">{v.label ?? 'Regular'}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">{v.soldOut ? 'Sold out' : v.price === null ? 'Included' : peso(v.price)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        {variant.optionGroups.map((g) => {
          const have = choices[g.id] ?? [];
          return (
            <fieldset key={g.id} className="mb-2">
              <legend className="px-2 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {g.name} <span className="font-normal normal-case">{ruleText(g)}</span>
              </legend>
              <div className="space-y-2">
                {g.values.map((o) => {
                  const on = have.includes(o.id);
                  const full = !on && g.mode === 'multi' && g.max > 1 && have.length >= g.max;
                  return (
                    <label key={o.id} className={`flex min-h-[44px] items-center justify-between gap-2 rounded-md border border-border px-2 ${full ? 'opacity-60' : ''}`}>
                      <span className="flex items-center gap-2">
                        <input type={g.mode === 'single' || g.max === 1 ? 'radio' : 'checkbox'} name={g.id} checked={on} disabled={full} onChange={() => setChoices((c) => toggleChoice(g, c, o.id))} />
                        <span className="text-sm">{o.name}</span>
                      </span>
                      {o.priceDelta !== '0.00' ? (
                        <span className="text-sm text-muted-foreground">
                          {o.priceDelta.startsWith('-') ? '' : '+'}
                          {peso(o.priceDelta)}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        {missing.length > 0 ? <p className="px-2 py-2 text-xs text-muted-foreground">Still to choose: {missing.join(', ')}.</p> : null}
        <div className="flex items-center gap-2 pt-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button className="flex-1" disabled={blocked} onClick={() => onAdd({ variantId: variant.id, optionIds: flatChoices(choices) })}>
            {total === null ? 'Add' : `Add ${peso(total)}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
