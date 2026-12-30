'use client';

/**
 * T-672 S2 - the Edit package window organized into 3 tabs:
 * 1. Store setup: what needs fixing, menu-hour schedule picker, Bundle toggle, prices, kitchen station, copy price.
 * 2. Refills & flavours (all stores): "Customers will see" preview pinned at top, quick Select all / Clear, allowed refills & flavours + limits.
 * 3. Details (all stores): package name and Retire link.
 * ONE Save sends only the sections that changed to `savePackageSetupAction`, which writes them in one transaction.
 */
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { Button, Checkbox, Dialog, Field, FormGrid, Input, Select, SignalTip, Switch } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { copyPriceToStoreAction, savePackageSetupAction } from './package-actions';
import { priceRows } from './PackageControls';
import { clampLimits, customersWillSee, hiddenLine, NO_FLAVOURS_HINT, PAIR_WORDS, willSeeLines, type HiddenRefill, type SetupProblem } from './setup-helpers';
import type { FlavourChoice, PackageRow, RefillChoice, StationChoice } from './one-page-data';

export interface EditPackageWindowProps {
  storeId: string;
  storeName: string;
  pkg: PackageRow;
  stations: StationChoice[];
  refillChoices: RefillChoice[];
  flavourChoices: FlavourChoice[];
  hourChoices?: { id: string; name: string }[];
  canPrice: boolean;
  canKitchen: boolean;
  canManage: boolean;
  defaultOpen: boolean;
  otherStores?: { id: string; name: string }[];
}

type ModalTab = 'store' | 'refills' | 'details';
type ScheduleMode = 'all' | 'hours';

interface SlotDraft {
  daypartId: string | null;
  name: string;
  amount: string;
  heads: string;
  extra: string;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
const plain = (v: string): string => v.replace(/,/g, '').trim();
const slotKey = (daypartId: string | null): string => daypartId ?? 'all';

const TAB_ITEMS: { id: ModalTab; label: string }[] = [
  { id: 'store', label: 'Store setup' },
  { id: 'refills', label: 'Refills & flavours' },
  { id: 'details', label: 'Details' },
];

export function EditPackageWindow({ storeId, storeName, pkg, stations, refillChoices, flavourChoices, hourChoices = [], canPrice, canKitchen, canManage, defaultOpen, otherStores = [] }: EditPackageWindowProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <Button type="button" variant="secondary" aria-label={`Edit ${pkg.name}`} data-edit-for={pkg.itemId} onClick={() => setOpen(true)}>
        Edit
      </Button>
      {/* Mounted only while open, so every opening starts from what the page now holds. */}
      {open && (
        <Window
          storeId={storeId}
          storeName={storeName}
          pkg={pkg}
          stations={stations}
          refillChoices={refillChoices}
          flavourChoices={flavourChoices}
          hourChoices={hourChoices}
          canPrice={canPrice}
          canKitchen={canKitchen}
          canManage={canManage}
          otherStores={otherStores}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function Window({ storeId, storeName, pkg, stations, refillChoices, flavourChoices, hourChoices = [], canPrice, canKitchen, canManage, otherStores = [], onClose }: Omit<EditPackageWindowProps, 'defaultOpen'> & { onClose: () => void }) {
  const [tab, setTab] = useState<ModalTab>('store');
  const [bundle, setBundle] = useState(pkg.isBundle);
  const [name, setName] = useState(pkg.name);

  const hasDaypartSlots = pkg.slots.some((s) => s.daypartId !== null);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>(() => (hasDaypartSlots ? 'hours' : 'all'));
  const [selectedHourIds, setSelectedHourIds] = useState<string[]>(() => pkg.slots.filter((s) => s.daypartId !== null).map((s) => s.daypartId!));
  const [slotDrafts, setSlotDrafts] = useState<Record<string, SlotDraft>>(() => {
    const map: Record<string, SlotDraft> = {};
    for (const s of pkg.slots) {
      map[slotKey(s.daypartId)] = {
        daypartId: s.daypartId,
        name: s.daypartName ?? 'All day',
        amount: s.amount ?? '',
        heads: s.bundleHeads === null ? '' : String(s.bundleHeads),
        extra: s.extraHeadAmount ?? '',
      };
    }
    if (!map.all) {
      map.all = { daypartId: null, name: 'All day', amount: '', heads: '', extra: '' };
    }
    for (const h of hourChoices) {
      if (!map[h.id]) {
        map[h.id] = { daypartId: h.id, name: h.name, amount: '', heads: '', extra: '' };
      }
    }
    return map;
  });

  const [station, setStation] = useState(pkg.stationId ?? '');
  const [refills, setRefills] = useState<string[]>(pkg.refillItemIds);
  const [flavours, setFlavours] = useState<string[]>(pkg.flavourIds);
  // Guests must pick this few to this many: a package that had no limits starts at the domain's 1 to 3, kept inside the number ticked.
  const [limits, setLimits] = useState<{ min: number | null; max: number | null }>({ min: pkg.flavourMin, max: pkg.flavourMax });
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const slots: SlotDraft[] = useMemo(() => {
    if (hourChoices.length === 0) {
      return pkg.slots.map((s) => slotDrafts[slotKey(s.daypartId)] ?? { daypartId: s.daypartId, name: s.daypartName ?? 'All day', amount: s.amount ?? '', heads: s.bundleHeads === null ? '' : String(s.bundleHeads), extra: s.extraHeadAmount ?? '' });
    }
    if (scheduleMode === 'all') {
      return [slotDrafts.all ?? { daypartId: null, name: 'All day', amount: '', heads: '', extra: '' }];
    }
    return hourChoices
      .filter((h) => selectedHourIds.includes(h.id))
      .map((h) => slotDrafts[h.id] ?? { daypartId: h.id, name: h.name, amount: '', heads: '', extra: '' });
  }, [hourChoices, pkg.slots, scheduleMode, selectedHourIds, slotDrafts]);

  const updateSlot = (daypartId: string | null, patch: Partial<SlotDraft>): void => {
    const key = slotKey(daypartId);
    setSlotDrafts((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] ?? { daypartId, name: daypartId === null ? 'All day' : hourChoices.find((h) => h.id === daypartId)?.name ?? 'Hour', amount: '', heads: '', extra: '' }),
        ...patch,
      },
    }));
  };

  const toggleHour = (hourId: string): void => {
    setSelectedHourIds((prev) => (prev.includes(hourId) ? prev.filter((x) => x !== hourId) : [...prev, hourId]));
  };

  // What the TABLET shows: ticked refills that are on and have a station here. The rest are named under the preview.
  const servable = refills.filter((id) => refillChoices.find((r) => r.id === id)?.blockedKind === null);
  const hidden: HiddenRefill[] = refills.flatMap((id) => {
    const c = refillChoices.find((r) => r.id === id);
    return c?.blockedKind ? [{ name: c.name, kind: c.blockedKind }] : [];
  });
  const willSee = useMemo(
    () => willSeeLines(customersWillSee({ refillItemIds: servable }, refillChoices.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sortOrder, refillIsSide: r.isSide })))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [servable.join('|'), refillChoices],
  );
  const hiddenWords = hiddenLine(storeName, hidden);

  const mayPrice = canPrice && pkg.mayFlip;
  const money = (v: string): boolean => /^\d+(\.\d{1,2})?$/.test(plain(v));
  const scheduleValid = slots.length > 0;
  const bundleValid = !bundle || slots.every((d) => money(d.amount) && /^[1-9]\d*$/.test(d.heads.trim()) && (plain(d.extra) === '' || money(d.extra)));

  const origByKey = useMemo(() => new Map(pkg.slots.map((s) => [slotKey(s.daypartId), s])), [pkg.slots]);
  // Turning Bundle on/off or changing menu hours is itself a change; Save waits until the schedule and bundle fields are valid.
  const priceChanged =
    bundle !== pkg.isBundle ||
    slots.length !== pkg.slots.length ||
    slots.some((d) => {
      const was = origByKey.get(slotKey(d.daypartId));
      if (!was) return true;
      return plain(d.amount) !== plain(was.amount ?? '') || (bundle ? d.heads !== String(was.bundleHeads ?? '') || plain(d.extra) !== plain(was.extraHeadAmount ?? '') : was.bundleHeads !== null);
    });
  const shown = clampLimits(limits.min, limits.max, Math.max(flavours.length, 1));
  const wasLimits = clampLimits(pkg.flavourMin, pkg.flavourMax, Math.max(pkg.flavourIds.length, 1));
  const limitsChanged = flavours.length > 0 && pkg.flavourIds.length > 0 && (shown.min !== wasLimits.min || shown.max !== wasLimits.max);
  const trimmedName = name.trim();
  const sections = {
    price: mayPrice && priceChanged && scheduleValid && bundleValid,
    kitchen: canKitchen && station !== '' && station !== (pkg.stationId ?? ''),
    name: canManage && trimmedName !== '' && trimmedName !== pkg.name,
    refills: canManage && !same(refills, pkg.refillItemIds),
    // Ticking flavours on a package that had none is a change (it writes a link with limits); so is moving a limit.
    flavours: canManage && (!same(flavours, pkg.flavourIds) || limitsChanged),
  };
  const dirty = Object.values(sections).some(Boolean);

  const focusTarget = (id: string): void => {
    const targetTab: ModalTab = id === 'pkg-refills' || id === 'pkg-flavours' ? 'refills' : id === 'pkg-name' ? 'details' : 'store';
    const focusEl = () => {
      const el = document.getElementById(id);
      el?.scrollIntoView?.({ block: 'center' });
      el?.focus?.();
    };
    if (tab === targetTab) {
      focusEl();
    } else {
      setTab(targetTab);
      setTimeout(focusEl, 0);
    }
  };
  const toggle = (list: string[], set: (v: string[]) => void, id: string): void => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', pkg.itemId);
    fd.set('mainVariantId', pkg.variantId);
    for (const v of pkg.variantIds) fd.append('variantId', v);
    for (const [secName, on] of Object.entries(sections)) if (on) fd.append('section', secName);
    if (sections.price) {
      for (const d of slots) {
        fd.append('slot', d.daypartId ?? 'all');
        fd.append('amount', plain(d.amount));
        fd.append('bundle', bundle ? d.heads.trim() : '');
        fd.append('extra', bundle ? plain(d.extra) || '0.00' : '');
      }
    }
    if (sections.kitchen) fd.set('stationId', station);
    if (sections.name) fd.set('name', trimmedName);
    if (sections.refills) for (const id of refills) fd.append('refillItemIds', id);
    if (sections.flavours) {
      for (const id of flavours) fd.append('flavourIds', id);
      if (flavours.length > 0) {
        fd.set('flavourMin', String(shown.min));
        fd.set('flavourMax', String(shown.max));
      }
    }
    setError(null);
    start(async () => {
      const r = await savePackageSetupAction(fd);
      if (!r.ok) setError(r.error);
      else if (r.note) setNote(r.message);
      else onClose();
    });
  };

  const canCopy = canPrice && otherStores.length > 0 && pkg.slots.some((s) => s.amount !== null);
  const copyTo = (toStoreId: string): void => {
    const fd = new FormData();
    fd.set('storeId', toStoreId);
    fd.set('variantId', pkg.variantId);
    priceRows(fd, pkg.slots);
    setError(null);
    setNote(null);
    start(async () => {
      const r = await copyPriceToStoreAction(fd);
      if (!r.ok) setError(r.error);
      else setNote(r.message);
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
          {note && (
            <p role="status" className="w-full text-sm text-success">
              {note}
            </p>
          )}
          <Button type="button" variant="secondary" icon={null} onClick={onClose}>
            {note ? 'Close' : 'Cancel'}
          </Button>
          <Button type="button" variant="primary" icon="save" disabled={!dirty || pending || !!note} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div role="tablist" aria-label="Package sections" className="flex flex-wrap gap-2 border-b border-surface-border pb-2">
          {TAB_ITEMS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`pkg-tab-${t.id}`}
                aria-selected={active}
                aria-controls={`pkg-panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`inline-flex min-h-11 items-center gap-2 rounded-[12px] px-4 py-2 text-sm font-semibold transition-colors ${
                  active ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === 'store' && (
          <div role="tabpanel" id="pkg-panel-store" aria-labelledby="pkg-tab-store" className="space-y-4">
            <NeedsSetupBox problems={pkg.problems} onFix={focusTarget} />

            {hourChoices.length > 0 && (
              <fieldset className="space-y-2 rounded-[12px] border border-surface-border p-4" disabled={!mayPrice}>
                <legend className="px-2 text-sm font-semibold">Schedule</legend>
                {canPrice && !pkg.mayFlip && <p className="text-xs text-warning-ink">{PAIR_WORDS}</p>}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={scheduleMode === 'all'}
                    disabled={!mayPrice}
                    onClick={() => setScheduleMode('all')}
                    className={`inline-flex min-h-11 items-center rounded-[12px] border px-4 py-2 text-sm font-semibold ${
                      scheduleMode === 'all' ? 'border-brand bg-brand-soft text-brand' : 'border-surface-border text-ink hover:bg-canvas'
                    } disabled:opacity-50`}
                  >
                    All day
                  </button>
                  <button
                    type="button"
                    aria-pressed={scheduleMode === 'hours'}
                    disabled={!mayPrice}
                    onClick={() => setScheduleMode('hours')}
                    className={`inline-flex min-h-11 items-center rounded-[12px] border px-4 py-2 text-sm font-semibold ${
                      scheduleMode === 'hours' ? 'border-brand bg-brand-soft text-brand' : 'border-surface-border text-ink hover:bg-canvas'
                    } disabled:opacity-50`}
                  >
                    Specific hours
                  </button>
                </div>
                {scheduleMode === 'hours' && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    {hourChoices.map((h) => {
                      const picked = selectedHourIds.includes(h.id);
                      return (
                        <button
                          key={h.id}
                          type="button"
                          aria-pressed={picked}
                          disabled={!mayPrice}
                          onClick={() => toggleHour(h.id)}
                          className={`inline-flex min-h-11 items-center rounded-full border px-4 py-2 text-sm font-semibold ${
                            picked ? 'border-brand bg-brand-soft text-brand' : 'border-surface-border text-ink hover:bg-canvas'
                          } disabled:opacity-50`}
                        >
                          {h.name}
                        </button>
                      );
                    })}
                    {!scheduleValid && <p className="w-full text-xs text-warning-ink">Pick at least one menu hour.</p>}
                  </div>
                )}
              </fieldset>
            )}

            <div className="flex items-center justify-between gap-2 rounded-[12px] border border-surface-border px-4 py-2">
              <div>
                <p className="text-sm font-semibold">Bundle package</p>
                <p className="text-xs text-muted">Bills as one flat price covering the first few guests.</p>
              </div>
              <Switch on={bundle} label="Bundle" busy={!mayPrice} onToggle={() => setBundle(!bundle)} />
            </div>

            <fieldset className="space-y-1" disabled={!mayPrice}>
              <legend className="text-sm font-semibold">{`Price per head at ${storeName}`}</legend>
              {hourChoices.length === 0 && canPrice && !pkg.mayFlip && <p className="text-xs text-warning-ink">{PAIR_WORDS}</p>}
              {bundle && !bundleValid && <p className="text-xs text-muted">A bundle needs a price, the number of guests it covers (1 or more), and a price for each extra guest as a number.</p>}
              {!pkg.on && <p className="text-xs text-muted">This package is off here. Changing a price and saving switches it on.</p>}
              <FormGrid>
                {slots.map((d, i) => (
                  <div key={d.daypartId ?? 'all'} className={`erp-form-field min-w-0 space-y-1 ${bundle ? 'erp-fs-L' : 'erp-fs-S'}`}>
                    {/* T-682: one price = the menu-hour name in a FIXED slot left of the box, so boxes share a left and right edge whatever the label says. */}
                    <label className={bundle ? 'block text-xs text-muted' : 'flex items-center gap-2 text-xs text-muted'}>
                      {bundle ? `${d.name}: bundle price` : <span className="w-16 shrink-0 truncate" data-testid="edit-price-label-slot">{d.name}</span>}
                      <Input
                        inputMode="decimal"
                        value={d.amount}
                        disabled={!mayPrice}
                        id={i === 0 ? 'pkg-price' : undefined}
                        aria-label={`${d.name} price`}
                        className={bundle ? 'w-full text-right tabular-nums' : 'w-full max-w-40 text-right tabular-nums'}
                        onChange={(e) => updateSlot(d.daypartId, { amount: e.target.value })}
                      />
                    </label>
                    {bundle && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="block text-xs text-muted">
                          Guests covered
                          <Input inputMode="numeric" disabled={!mayPrice} value={d.heads} aria-label={`${d.name} guests covered`} onChange={(e) => updateSlot(d.daypartId, { heads: e.target.value })} />
                        </label>
                        <label className="block text-xs text-muted">
                          Each extra guest
                          <Input inputMode="decimal" disabled={!mayPrice} value={d.extra} aria-label={`${d.name} extra guest price`} className="text-right tabular-nums" onChange={(e) => updateSlot(d.daypartId, { extra: e.target.value })} />
                        </label>
                      </div>
                    )}
                  </div>
                ))}
              </FormGrid>
              <p className="text-xs text-muted">One price for each menu hour this store uses. Change hours on the Hours tab.</p>
            </fieldset>

            <FormGrid>
              <Field label="Kitchen station" size="M">
                <Select id="pkg-station" value={station} disabled={!canKitchen} onChange={(e) => setStation(e.target.value)} invalid={station === ''} className="w-full">
                  {station === '' && <option value="">Pick a station</option>}
                  {stations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>

            {canCopy && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-surface-border pt-4">
                {otherStores.map((s) => (
                  <div key={s.id} className="flex items-center gap-2">
                    <span className="text-sm">{`Copy price to ${s.name}`}</span>
                    <Button type="button" variant="secondary" aria-label={`Copy price to ${s.name}`} disabled={pending} onClick={() => copyTo(s.id)}>
                      Copy
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'refills' && (
          <div role="tabpanel" id="pkg-panel-refills" aria-labelledby="pkg-tab-refills" className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">Refills &amp; flavours</p>
              <AllStoresBadge />
            </div>

            <section aria-label="Customers will see" className="rounded-[12px] border border-surface-border px-4 py-2">
              <p className="text-xs font-semibold text-muted">Customers will see</p>
              <p className="text-lg font-semibold">{willSee.headline}</p>
              {willSee.other && <p className="text-sm text-muted">{willSee.other}</p>}
              {hiddenWords && <p className="text-xs text-muted">{hiddenWords}</p>}
            </section>

            <div className="grid gap-4 sm:grid-cols-2">
              <fieldset id="pkg-refills" tabIndex={-1} className="rounded-[12px] border border-surface-border p-4">
                <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-semibold">
                  Allowed refills <SameEverywhere />
                </legend>
                {canManage && refillChoices.length > 0 && (
                  <div className="flex flex-wrap gap-2 pb-2">
                    <Button type="button" variant="secondary" aria-label="Select all refills" onClick={() => setRefills(refillChoices.map((r) => r.id))}>
                      Select all
                    </Button>
                    <Button type="button" variant="secondary" aria-label="Clear refills" onClick={() => setRefills([])}>
                      Clear
                    </Button>
                  </div>
                )}
                <p className="text-xs font-semibold uppercase text-muted">Meats</p>
                <ul>{meats.map(refillBox)}</ul>
                {sides.length > 0 && <p className="mt-1 text-xs font-semibold uppercase text-muted">Other refills</p>}
                <ul>{sides.map(refillBox)}</ul>
                {refillChoices.length === 0 && <p className="text-sm text-muted">There are no refill items yet. Add them on the Refills tab.</p>}
              </fieldset>
              <fieldset id="pkg-flavours" tabIndex={-1} className="rounded-[12px] border border-surface-border p-4">
                <legend className="flex w-full items-center justify-between gap-2 px-1 text-sm font-semibold">
                  Allowed flavours <SameEverywhere />
                </legend>
                {canManage && flavourChoices.length > 0 && (
                  <div className="flex flex-wrap gap-2 pb-2">
                    <Button type="button" variant="secondary" aria-label="Select all flavours" onClick={() => setFlavours(flavourChoices.map((f) => f.id))}>
                      Select all
                    </Button>
                    <Button type="button" variant="secondary" aria-label="Clear flavours" onClick={() => setFlavours([])}>
                      Clear
                    </Button>
                  </div>
                )}
                <ul>
                  {flavourChoices.map((f) => (
                    <li key={f.id}>
                      <Checkbox label={f.name} checked={flavours.includes(f.id)} disabled={!canManage} onChange={() => toggle(flavours, setFlavours, f.id)} />
                    </li>
                  ))}
                </ul>
                {flavourChoices.length === 0 && <p className="text-sm text-muted">There are no flavours yet. Add them on the Flavours tab.</p>}
                {flavours.length === 0 ? (
                  <SignalTip kind="help" label="No flavours ticked">{NO_FLAVOURS_HINT}</SignalTip>
                ) : (
                  <div className="mt-2 space-y-1 border-t border-surface-border pt-2">
                    <p className="text-sm font-semibold">{`Guests must pick ${shown.min} to ${shown.max}`}</p>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                      <Stepper label="Fewest" value={shown.min} lo={0} hi={shown.max} disabled={!canManage} onChange={(v) => setLimits({ min: v, max: shown.max })} />
                      <Stepper label="Most" value={shown.max} lo={Math.max(shown.min, 1)} hi={flavours.length} disabled={!canManage} onChange={(v) => setLimits({ min: shown.min, max: v })} />
                    </div>
                    <p className="text-xs text-muted">Ticked flavours also limit what refills offer.</p>
                  </div>
                )}
              </fieldset>
            </div>
          </div>
        )}

        {tab === 'details' && (
          <div role="tabpanel" id="pkg-panel-details" aria-labelledby="pkg-tab-details" className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">Details</p>
              <AllStoresBadge />
            </div>

            <FormGrid>
              <Field label="Package name" size="L" hint="Shown on the tablet and receipts at every store.">
                <Input
                  id="pkg-name"
                  value={name}
                  disabled={!canManage}
                  aria-label="Package name"
                  onChange={(e) => setName(e.target.value)}
                  invalid={canManage && trimmedName === ''}
                  className="w-full"
                />
              </Field>
            </FormGrid>

            {canManage && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-surface-border pt-4">
                <Link href={`/menu/items/${pkg.itemId}`} className={NAV_LINK}>
                  Retire (on the item page)
                </Link>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function AllStoresBadge() {
  return <span className="rounded-full bg-info-soft px-2 text-xs font-semibold text-info">All stores</span>;
}

function SameEverywhere() {
  return <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-semibold text-info">Same at every store</span>;
}

/** The button text of a problem the window itself can fix; any other problem links to the page that fixes it. */
const FIX_HERE: Partial<Record<SetupProblem['code'], { label: string; target: string }>> = {
  no_station: { label: 'Pick a station', target: 'pkg-station' },
  no_flavours_ticked: { label: 'Choose flavours', target: 'pkg-flavours' },
  no_refills_linked: { label: 'Choose refills', target: 'pkg-refills' },
  no_price_here: { label: 'Set a price', target: 'pkg-price' },
  no_hours_price: { label: 'Set a price', target: 'pkg-price' },
};

function Stepper({ label, value, lo, hi, disabled, onChange }: { label: string; value: number; lo: number; hi: number; disabled: boolean; onChange: (v: number) => void }) {
  const btn = 'inline-flex h-11 w-11 items-center justify-center rounded-full border border-surface-border text-base font-semibold text-ink hover:bg-canvas disabled:opacity-40';
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <button type="button" aria-label={`${label}: fewer`} className={btn} disabled={disabled || value <= lo} onClick={() => onChange(value - 1)}>
        −
      </button>
      <span className="w-5 text-center font-semibold tabular-nums text-ink" aria-live="polite">
        {value}
      </span>
      <button type="button" aria-label={`${label}: more`} className={btn} disabled={disabled || value >= hi} onClick={() => onChange(value + 1)}>
        +
      </button>
    </span>
  );
}

export function NeedsSetupBox({ problems, onFix }: { problems: readonly SetupProblem[]; onFix?: (target: string) => void }) {
  const real = problems.filter((p) => !p.info);
  if (real.length === 0) return null;
  return (
    <div role="status" className="rounded-[12px] border border-warning bg-warning-soft px-4 py-2 text-sm text-warning-ink">
      <p className="font-semibold">{`${real.length} ${real.length === 1 ? 'thing' : 'things'} to fix before this package works fully here`}</p>
      <ul className="list-disc pl-4">
        {real.map((p, i) => {
          const here = FIX_HERE[p.code];
          return (
            <li key={`${p.code}-${i}`}>
              {p.words}{' '}
              {here && p.fixHref?.includes('&edit=') ? (
                <button type="button" className={NAV_LINK} onClick={() => onFix?.(here.target)}>
                  {here.label}
                </button>
              ) : p.fixHref ? (
                <Link href={p.fixHref} className={NAV_LINK}>
                  Fix it
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
