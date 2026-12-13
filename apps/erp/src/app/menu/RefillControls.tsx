'use client';

/**
 * T-672 S3 - the controls of a Refills row that are not shared with Packages: the Other refill tick, and the Edit refill window (the flavours this refill offers).
 * Each calls one server action and shows its answer in words.
 */
import { useState, useTransition } from 'react';
import { Button, Checkbox, Dialog, Switch } from '@/components/ui';
import { quickRefillKindAction, saveRefillFlavoursAction } from './package-actions';
import { NeedsSetupBox } from './EditPackageWindow';
import type { FlavourChoice, RefillRow } from './one-page-data';

export function KindPick({ itemId, name, isSide, lockedBecause }: { itemId: string; name: string; isSide: boolean; lockedBecause: string | null }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const send = (kind: 'meat' | 'side'): void => {
    const fd = new FormData();
    fd.set('itemId', itemId);
    fd.set('kind', kind);
    setError(null);
    start(async () => {
      const r = await quickRefillKindAction(fd);
      if (!r.ok) setError(r.error);
    });
  };
  return (
    <div className="flex flex-col">
      <span className="inline-flex items-center gap-2 text-sm" title="Switch on for rice, cheese and other refills not tied to a meat. Meats are one per order.">
        <Switch
          on={isSide}
          label="Other refill"
          busy={lockedBecause !== null || pending}
          // Other refill to meat changes what a request may ask for (1 per order), so it asks first; meat to other refill only removes flavours and does not.
          onToggle={() => (isSide ? setAsking(true) : send('side'))}
        />
        Other refill
      </span>
      {asking && (
        <Dialog
          open
          onClose={() => setAsking(false)}
          size="sm"
          title={`Change ${name} to a meat?`}
          description="Meats are 1 per order. Orders already sent keep their quantity."
          footer={
            <>
              <Button type="button" variant="secondary" icon={null} onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                icon={null}
                onClick={() => {
                  setAsking(false);
                  send('meat');
                }}
              >
                Change to meat
              </Button>
            </>
          }
        >
          <p className="text-sm">{`Change ${name} to a meat? Meats are 1 per order. Orders already sent keep their quantity.`}</p>
        </Dialog>
      )}
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export interface EditRefillWindowProps {
  storeName: string;
  refill: RefillRow;
  flavourChoices: FlavourChoice[];
  canManage: boolean;
  defaultOpen: boolean;
}

export function EditRefillWindow({ storeName, refill, flavourChoices, canManage, defaultOpen }: EditRefillWindowProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <Button type="button" variant="secondary" icon={null} className="max-sm:px-4" aria-label={`Edit ${refill.name}`} data-edit-for={refill.itemId} onClick={() => setOpen(true)}>
        Edit
      </Button>
      {/* Mounted only while open, so every opening starts from what the page now holds. */}
      {open && <Window storeName={storeName} refill={refill} flavourChoices={flavourChoices} canManage={canManage} onClose={() => setOpen(false)} />}
    </>
  );
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

function Window({ storeName, refill, flavourChoices, canManage, onClose }: Omit<EditRefillWindowProps, 'defaultOpen'> & { onClose: () => void }) {
  const [flavours, setFlavours] = useState<string[]>(refill.flavourIds);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dirty = !same(flavours, refill.flavourIds);
  const toggle = (id: string): void => setFlavours(flavours.includes(id) ? flavours.filter((x) => x !== id) : [...flavours, id]);
  const allTicked = flavourChoices.length > 0 && flavourChoices.every((f) => flavours.includes(f.id));
  const save = (): void => {
    const fd = new FormData();
    fd.set('itemId', refill.itemId);
    for (const id of flavours) fd.append('flavourIds', id);
    setError(null);
    start(async () => {
      const r = await saveRefillFlavoursAction(fd);
      if (!r.ok) setError(r.error);
      else onClose();
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      title={`Edit refill: ${refill.name}`}
      description={`Which flavours guests can pick when they ask for ${refill.name}. The same at every store (this is ${storeName}'s view).`}
      footer={
        <>
          <p className="mr-auto text-xs text-muted">Changes show on the tablets within a minute.</p>
          {error && (
            <p role="alert" className="w-full text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="button" variant="secondary" icon={null} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="primary" icon="save" disabled={!dirty || pending || !canManage || refill.isSide} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <NeedsSetupBox problems={refill.problems} />
        {refill.isSide ? (
          <p className="text-sm text-muted">An other refill has no flavours. Untick Other refill on its row if it should.</p>
        ) : (
          <fieldset id="refill-flavours" className="rounded-[12px] border border-surface-border p-4">
            <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-semibold">
              Allowed flavours
              <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-semibold text-info">Same at every store</span>
            </legend>
            {flavourChoices.length > 0 && (
              <div className="mb-1">
                <Checkbox label="Select all" checked={allTicked} disabled={!canManage} onChange={() => setFlavours(allTicked ? [] : flavourChoices.map((f) => f.id))} />
              </div>
            )}
            <ul>
              {flavourChoices.map((f) => (
                <li key={f.id}>
                  <Checkbox label={f.name} checked={flavours.includes(f.id)} disabled={!canManage} onChange={() => toggle(f.id)} />
                </li>
              ))}
            </ul>
            {flavourChoices.length === 0 && <p className="text-sm text-muted">There are no flavours yet. Add them on the Flavours tab.</p>}
            {flavours.length === 0 && <p className="mt-1 text-xs text-muted">None ticked: a plain refill, guests are not asked for a flavour.</p>}
          </fieldset>
        )}
        {!canManage && <p className="text-xs text-muted">Only a menu manager can change flavours.</p>}
      </div>
    </Dialog>
  );
}
