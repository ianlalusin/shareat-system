'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Timer, Utensils, X } from 'lucide-react';
import { Button, IconButton, Stepper, Strip } from '@/components/ui';
import type { MenuItem, MenuOptionGroup } from '@/data/types';
import { peso } from '@/lib/format';
import { flatChoices, displayTotal, initialVariantId, missingGroups, ruleText, toggleChoice, type Choices } from '@/lib/menu-pick';
import { stagger } from '@/lib/motion';
import { clock } from '@/lib/refill-wait';

/** One round-radio row, as in the mockup: the selected one gets an ink border and a red dot. */
function Choice({ name, note, checked, disabled, type, group, onChange }: { name: string; note?: string; checked: boolean; disabled?: boolean; type: 'radio' | 'checkbox'; group: string; onChange: () => void }) {
  return (
    <label className={`motion-item flex min-h-12 cursor-pointer items-center justify-between gap-2 rounded-2xl border-2 px-4 font-medium transition-colors duration-150 ease-out motion-reduce:transition-none ${checked ? 'border-foreground bg-card' : 'border-border bg-background'} ${disabled ? 'opacity-60' : ''}`}>
      <input type={type} name={group} checked={checked} disabled={disabled} onChange={onChange} className="peer sr-only" />
      <span className="flex-1">{name}</span>
      {note ? <span className="text-sm font-normal text-muted-foreground">{note}</span> : null}
      <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center border-2 peer-focus-visible:ring-2 peer-focus-visible:ring-ring ${type === 'radio' ? 'rounded-full' : 'rounded-md'} ${checked ? 'border-primary' : 'border-input'}`}>
        {checked ? <span className={`h-3 w-3 bg-primary ${type === 'radio' ? 'rounded-full' : 'rounded-sm'}`} /> : null}
      </span>
    </label>
  );
}

const groupType = (g: MenuOptionGroup): 'radio' | 'checkbox' => (g.mode === 'single' || g.max === 1 ? 'radio' : 'checkbox');

/**
 * T-738 rule 7 - the item sheet (replaces T-722's option sheet): one bottom sheet that rises 250 ms and closes with the X, a tap on the dim layer, or Escape. Size, then the choice groups with the
 * group's own minimum and maximum (the server re-checks in C3), then quantity and Add in one row within thumb reach. The usual choice is pre-picked ONLY where the menu marks a default
 * (`initialVariantId`); nothing is invented. A refill that must wait shows why and when (the server's own wait, counting down) and a disabled button; the diner is never given a flat refusal.
 * No kitchen note: the order request carries no note field yet, so the sheet does not offer one.
 */
export function ItemSheet({
  item,
  waitMs,
  onAdd,
  onClose,
}: {
  item: MenuItem;
  /** Milliseconds a refill must still wait (0 = none). Comes from the server's answer, counted down by the screen. */
  waitMs: number;
  onAdd: (pick: { variantId: string; optionIds: string[] }, qty: number) => void;
  onClose: () => void;
}) {
  const variants = item.variants ?? [];
  const [variantId, setVariantId] = useState<string | null>(() => initialVariantId(variants));
  const [choices, setChoices] = useState<Choices>({});
  const [qty, setQty] = useState(1);
  const variant = useMemo(() => variants.find((v) => v.id === variantId) ?? null, [variants, variantId]);
  
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const refill = item.kind === 'refill';
  const missing = variant ? missingGroups(variant, choices) : variants.length > 0 ? ['Size'] : [];
  const total = variant ? displayTotal(variant, choices) : null;
  const waiting = refill && waitMs > 0;
  const blocked = waiting || variant?.soldOut === true || missing.length > 0;
  const oneOnly = refill && item.side !== true; // a meat refill is one at a time
  const cantGo = !variant && variants.length > 0;

  // Rendered on <body>: the screen above it animates, and an animated parent would trap the sheet under the tab bar.
  return createPortal(
    <div className="motion-backdrop fixed inset-0 z-30 flex items-end justify-center bg-foreground/50" role="dialog" aria-modal="true" aria-label={item.name} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="motion-sheet max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-card p-4 pt-2 text-card-foreground">
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-input" aria-hidden="true" />
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-2xl font-bold leading-tight">{item.name}</h2>
          <IconButton autoFocus aria-label="Close" title="Close" onClick={onClose}>
            <X className="h-5 w-5" aria-hidden="true" />
          </IconButton>
        </div>
        {item.photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed redirect from our own route; next/image would cache and proxy it
          <img src={item.photoUrl} alt="" className="my-2 h-36 w-full rounded-2xl object-cover" />
        ) : (
          <div className="my-2 flex h-36 items-center justify-center rounded-2xl bg-thumb text-thumb-foreground" aria-hidden="true">
            <Utensils className="h-10 w-10" />
          </div>
        )}
        {item.description ? <p className="mb-2 text-sm text-muted-foreground">{item.description}</p> : null}

        {waiting ? (
          <Strip tone="warn" className="my-2">
            <b>Next refill in {clock(waitMs)}.</b>
            <br />
            Your last one is on its way to the table.
          </Strip>
        ) : null}

        {variants.length > 1 ? (
          <fieldset className="mt-2">
            <legend className="mb-2 text-sm font-semibold">
              Size <span className="font-normal text-muted-foreground">(pick one)</span>
            </legend>
            <div className="grid gap-2">
              {variants.map((v, i) => (
                <div key={v.id} style={stagger(i)} className="contents">
                  <Choice
                    type="radio"
                    group="size"
                    name={v.label ?? 'Regular'}
                    note={v.soldOut ? 'Sold out' : v.price === null ? 'Included' : peso(v.price)}
                    checked={v.id === variantId}
                    disabled={v.soldOut}
                    onChange={() => {
                      setVariantId(v.id);
                      setChoices({});
                    }}
                  />
                </div>
              ))}
            </div>
          </fieldset>
        ) : null}

        {variant?.optionGroups.map((g) => {
          const have = choices[g.id] ?? [];
          return (
            <fieldset key={g.id} className="mt-4">
              <legend className="mb-2 text-sm font-semibold">
                {g.name} <span className="font-normal text-muted-foreground">({ruleText(g).toLowerCase()})</span>
              </legend>
              <div className="grid gap-2">
                {g.values.map((o) => {
                  const on = have.includes(o.id);
                  const full = !on && g.mode === 'multi' && g.max > 1 && have.length >= g.max;
                  return (
                    <Choice
                      key={o.id}
                      type={groupType(g)}
                      group={g.id}
                      name={o.name}
                      note={o.priceDelta !== '0.00' ? `${o.priceDelta.startsWith('-') ? '' : '+'}${peso(o.priceDelta)}` : undefined}
                      checked={on}
                      disabled={full}
                      onChange={() => setChoices((c) => toggleChoice(g, c, o.id))}
                    />
                  );
                })}
              </div>
            </fieldset>
          );
        })}

        {missing.length > 0 && !waiting ? <p className="mt-2 text-sm text-muted-foreground">Still to choose: {missing.join(', ')}.</p> : null}

        <div className="mt-4 flex items-center gap-4">
          {oneOnly ? null : <Stepper value={qty} label={item.name} onLess={() => setQty((q) => Math.max(1, q - 1))} onMore={() => setQty((q) => Math.min(20, q + 1))} />}
          <Button
            className="flex-1"
            disabled={blocked || cantGo}
            title={waiting ? `Add ${item.name} when the wait is over` : `Add ${item.name} to your order`}
            onClick={() => variant && onAdd({ variantId: variant.id, optionIds: flatChoices(choices) }, oneOnly ? 1 : qty)}
          >
            {waiting ? (
              <>
                <Timer className="h-5 w-5" aria-hidden="true" />
                {`Add in ${clock(waitMs)}`}
              </>
            ) : total === null ? (
              'Add'
            ) : (
              `Add ${peso(total)}`
            )}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
