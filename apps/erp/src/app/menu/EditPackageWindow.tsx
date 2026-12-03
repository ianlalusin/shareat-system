'use client';

/**
 * T-672 S2 - the Edit package window (v1's "Edit Store Package", same field order): what still needs fixing, Bundle, price per head per menu hour, kitchen
 * station, sort order, Allowed refills, Allowed flavours, and "Customers will see" redrawn as the refills are ticked. ONE Save sends only the sections that
 * changed to `savePackageSetupAction`, which writes them in one transaction.
 */
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { Button, Checkbox, Dialog, Input, Select } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { savePackageSetupAction } from './package-actions';
import { customersWillSee, willSeeLines, type SetupProblem } from './setup-helpers';
import type { FlavourChoice, PackageRow, RefillChoice, StationChoice } from './one-page-data';

export interface EditPackageWindowProps {
  storeId: string;
  storeName: string;
  pkg: PackageRow;
  stations: StationChoice[];
  refillChoices: RefillChoice[];
  flavourChoices: FlavourChoice[];
  canPrice: boolean;
  canKitchen: boolean;
  canManage: boolean;
  defaultOpen: boolean;
}

interface SlotDraft {
  daypartId: string | null;
  name: string;
  amount: string;
  heads: string;
  extra: string;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
const plain = (v: string): string => v.replace(/,/g, '').trim();

export function EditPackageWindow({ storeId, storeName, pkg, stations, refillChoices, flavourChoices, canPrice, canKitchen, canManage, defaultOpen }: EditPackageWindowProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <Button type="button" variant="secondary" icon={null} aria-label={`Edit ${pkg.name}`} onClick={() => setOpen(true)}>
        Edit
      </Button>
      {/* Mounted only while open, so every opening starts from what the page now holds. */}
      {open && <Window storeId={storeId} storeName={storeName} pkg={pkg} stations={stations} refillChoices={refillChoices} flavourChoices={flavourChoices} canPrice={canPrice} canKitchen={canKitchen} canManage={canManage} onClose={() => setOpen(false)} />}
    </>
  );
}

function Window({ storeId, storeName, pkg, stations, refillChoices, flavourChoices, canPrice, canKitchen, canManage, onClose }: Omit<EditPackageWindowProps, 'defaultOpen'> & { onClose: () => void }) {
  const [bundle, setBundle] = useState(pkg.isBundle);
  const [slots, setSlots] = useState<SlotDraft[]>(() =>
    pkg.slots.map((s) => ({ daypartId: s.daypartId, name: s.daypartName ?? 'All day', amount: s.amount ?? '', heads: s.bundleHeads === null ? '' : String(s.bundleHeads), extra: s.extraHeadAmount ?? '' })),
  );
  const [station, setStation] = useState(pkg.stationId ?? '');
  const [sort, setSort] = useState(String(pkg.sortOrder));
  const [refills, setRefills] = useState<string[]>(pkg.refillItemIds);
  const [flavours, setFlavours] = useState<string[]>(pkg.flavourIds);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const willSee = useMemo(
    () => willSeeLines(customersWillSee({ refillItemIds: refills }, refillChoices.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sortOrder, refillIsSide: r.isSide })))),
    [refills, refillChoices],
  );

  const priceChanged = slots.some((d, i) => {
    const was = pkg.slots[i];
    if (!was) return false;
    return plain(d.amount) !== plain(was.amount ?? '') || (bundle ? d.heads !== String(was.bundleHeads ?? '') || plain(d.extra) !== plain(was.extraHeadAmount ?? '') : was.bundleHeads !== null);
  });
  const sections = {
    price: canPrice && priceChanged,
    kitchen: canKitchen && station !== '' && station !== (pkg.stationId ?? ''),
    sort: canManage && sort.trim() !== String(pkg.sortOrder),
    refills: canManage && !same(refills, pkg.refillItemIds),
    flavours: canManage && !same(flavours, pkg.flavourIds),
  };
  const dirty = Object.values(sections).some(Boolean);

  const toggle = (list: string[], set: (v: string[]) => void, id: string): void => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', pkg.itemId);
    fd.set('mainVariantId', pkg.variantId);
    for (const v of pkg.variantIds) fd.append('variantId', v);
    for (const [name, on] of Object.entries(sections)) if (on) fd.append('section', name);
    if (sections.price) {
      for (const d of slots) {
        fd.append('slot', d.daypartId ?? 'all');
        fd.append('amount', plain(d.amount));
        fd.append('bundle', bundle ? d.heads.trim() : '');
        fd.append('extra', bundle ? plain(d.extra) || '0.00' : '');
      }
    }
    if (sections.kitchen) fd.set('stationId', station);
    if (sections.sort) fd.set('sortOrder', sort.trim());
    if (sections.refills) for (const id of refills) fd.append('refillItemIds', id);
    if (sections.flavours) for (const id of flavours) fd.append('flavourIds', id);
    setError(null);
    start(async () => {
      const r = await savePackageSetupAction(fd);
      if (r.ok) onClose();
      else setError(r.error);
    });
  };

  const meats = refillChoices.filter((r) => !r.isSide);
  const sides = refillChoices.filter((r) => r.isSide);
  const refillBox = (r: RefillChoice) => (
    <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-2">
      <Checkbox label={r.name} checked={refills.includes(r.id)} disabled={!canManage} onChange={() => toggle(refills, setRefills, r.id)} />
      {r.blockedHere && refills.includes(r.id) && <span className="text-xs font-semibold text-warning-ink">{r.blockedHere}</span>}
    </li>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Edit package: ${pkg.name}`}
      description={`Price and allowed refills for this package at ${storeName}.`}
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
          <Button type="button" variant="primary" icon="save" disabled={!dirty || pending} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <NeedsSetupBox problems={pkg.problems} />

        <div className="flex items-center justify-between gap-3 rounded-[12px] border border-surface-border px-3 py-2">
          <div>
            <p className="text-sm font-semibold">Bundle package</p>
            <p className="text-xs text-muted">Bills as one flat price covering the first few guests.</p>
          </div>
          <Checkbox label="Bundle" checked={bundle} disabled={!canPrice} onChange={() => setBundle(!bundle)} />
        </div>

        <fieldset className="space-y-1" disabled={!canPrice}>
          <legend className="text-sm font-semibold">{`Price per head at ${storeName}`}</legend>
          {!pkg.on && <p className="text-xs text-muted">This package is off here. Changing a price and saving switches it on.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {slots.map((d, i) => (
              <div key={d.daypartId ?? 'all'} className="space-y-1">
                <label className="block text-xs text-muted">
                  {bundle ? `${d.name}: bundle price` : d.name}
                  <Input
                    inputMode="decimal"
                    value={d.amount}
                    aria-label={`${d.name} price`}
                    className="w-full text-right tabular-nums"
                    onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                  />
                </label>
                {bundle && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs text-muted">
                      Guests covered
                      <Input inputMode="numeric" value={d.heads} aria-label={`${d.name} guests covered`} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, heads: e.target.value } : x)))} />
                    </label>
                    <label className="block text-xs text-muted">
                      Each extra guest
                      <Input inputMode="decimal" value={d.extra} aria-label={`${d.name} extra guest price`} className="text-right tabular-nums" onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, extra: e.target.value } : x)))} />
                    </label>
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="text-xs text-muted">One price for each menu hour this store uses. Change hours on the Hours tab.</p>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold">
            Kitchen station
            <Select value={station} disabled={!canKitchen} onChange={(e) => setStation(e.target.value)} invalid={station === ''} className="mt-1 w-full">
              {station === '' && <option value="">Pick a station</option>}
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="block text-sm font-semibold">
            Sort order
            <Input inputMode="numeric" value={sort} disabled={!canManage} onChange={(e) => setSort(e.target.value)} className="mt-1 w-full" />
            <span className="block text-xs font-normal text-muted">Lower shows first on the tablet, at every store.</span>
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <fieldset className="rounded-[12px] border border-surface-border p-3">
            <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-semibold">
              Allowed refills <SameEverywhere />
            </legend>
            <p className="text-xs font-semibold uppercase text-muted">Meats</p>
            <ul>{meats.map(refillBox)}</ul>
            {sides.length > 0 && <p className="mt-1 text-xs font-semibold uppercase text-muted">Sides (other refills)</p>}
            <ul>{sides.map(refillBox)}</ul>
            {refillChoices.length === 0 && <p className="text-sm text-muted">There are no refill items yet. Add them on the Refills tab.</p>}
          </fieldset>
          <fieldset className="rounded-[12px] border border-surface-border p-3">
            <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-semibold">
              Allowed flavours <SameEverywhere />
            </legend>
            <ul>
              {flavourChoices.map((f) => (
                <li key={f.id}>
                  <Checkbox label={f.name} checked={flavours.includes(f.id)} disabled={!canManage} onChange={() => toggle(flavours, setFlavours, f.id)} />
                </li>
              ))}
            </ul>
            {flavourChoices.length === 0 && <p className="text-sm text-muted">There are no flavours yet. Add them on the Flavours tab.</p>}
            <p className="mt-1 text-xs text-muted">None ticked: guests are not asked to pick a flavour for this package.</p>
          </fieldset>
        </div>

        <section aria-label="Customers will see" className="rounded-[12px] border border-surface-border px-3 py-2">
          <p className="text-xs font-semibold text-muted">Customers will see</p>
          <p className="text-lg font-semibold">{willSee.headline}</p>
          {willSee.other && <p className="text-sm text-muted">{willSee.other}</p>}
        </section>
      </div>
    </Dialog>
  );
}

function SameEverywhere() {
  return <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-semibold text-info">Same at every store</span>;
}

export function NeedsSetupBox({ problems }: { problems: readonly SetupProblem[] }) {
  const real = problems.filter((p) => !p.info);
  if (real.length === 0) return null;
  return (
    <div role="status" className="rounded-[12px] border border-warning bg-warning-soft px-3 py-2 text-sm text-warning-ink">
      <p className="font-semibold">{`${real.length} ${real.length === 1 ? 'thing' : 'things'} to fix before this package works fully here`}</p>
      <ul className="list-disc pl-5">
        {real.map((p, i) => (
          <li key={`${p.code}-${i}`}>
            {p.words}{' '}
            {!p.fixHref.includes('&edit=') && (
              <Link href={p.fixHref} className={NAV_LINK}>
                Fix it
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
