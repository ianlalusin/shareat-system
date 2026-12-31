'use client';

/**
 * T-672 S4 - the controls of the À la carte & add-ons tab that are not shared with Packages: the ONLINE price (its rule in words, the peso amount, and a small window to
 * change it), the category select, the Sold out today switch, and the batch bar ("Online price for 6 items: Store price + 5 Apply" and "Move 6 items to Drinks", each with a preview before Apply).
 * Each calls one server action and shows its answer in words; none leaves the page.
 */
import { createContext, useContext, useEffect, useMemo, useState, useTransition, type ReactNode } from 'react';
import { Button, Checkbox, Dialog, Segmented, Select, SignalTip, Switch } from '@/components/ui';
import { previewOnlinePrice, type OnlineRule } from '@shareat/domain/menu/online-price-rule';
import { addToMenuAction, moveCategoryAction, onlinePriceAction, soldOutTodayAction } from './item-actions';
import { quickKitchenAction, type RowResult } from './package-actions';
import { batchPreview, itemsWords, ruleFromFields, ruleToFields, type PreviewRow, type RuleFields } from './items-helpers';
import type { OnlineView } from './online-data';
import type { StationChoice } from './one-page-data';

const peso = (v: string): string => `₱${v.replace(/\.00$/, '')}`;

function useAnswer() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (call: () => Promise<RowResult>, onOk?: (r: RowResult & { ok: true }) => void, onFail?: () => void): void => {
    setError(null);
    start(async () => {
      const r = await call();
      if (r.ok) onOk?.(r);
      else {
        setError(r.error);
        onFail?.();
      }
    });
  };
  return { pending, error, run, clear: () => setError(null) };
}

/** The form the online-price action reads, from the typed fields. */
export function ruleForm(storeId: string, variantIds: readonly string[], rule: OnlineRule): FormData {
  const fd = new FormData();
  fd.set('storeId', storeId);
  for (const id of variantIds) fd.append('variantId', id);
  const f = ruleToFields(rule);
  fd.set('kind', f.kind);
  fd.set('value', f.value);
  return fd;
}

// ---------------------------------------------------------------------------------------------------------------------
// The online price cell
// ---------------------------------------------------------------------------------------------------------------------
export interface OnlinePriceCellProps {
  storeId: string;
  name: string;
  /** Every variant of the row (a package or dish has almost always one). */
  variantIds: string[];
  view: OnlineView;
  /** The store price the rule follows (first menu hour); null = none here yet. */
  storePrice: string | null;
  lockedBecause: string | null;
}

type WindowKind = RuleFields['kind'] | 'own';
const KINDS: { value: RuleFields['kind']; label: string }[] = [
  { value: 'same', label: 'Same as store' },
  { value: 'pesos', label: 'Store price + or − pesos' },
  { value: 'percent', label: 'Store price + or − percent' },
  { value: 'not_online', label: 'Not online' },
];

/** The online price as the row shows it: the rule in words, the peso amount beside it, and "Change" for the small window. */
export function OnlinePriceCell({ storeId, name, variantIds, view, storePrice, lockedBecause }: OnlinePriceCellProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col" data-online-cell>
      <button
        type="button"
        className="inline-flex min-h-11 min-w-0 flex-col items-start justify-center rounded-[8px] px-1 text-left text-xs hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink md:min-h-9"
        aria-label={`Online price of ${name}: ${view.text}${view.amount ? `, ${peso(view.amount)}` : ''}. Change`}
        title={lockedBecause ?? 'Change the online price'}
        onClick={() => setOpen(true)}
      >
        <span className="truncate">{view.text}</span>
        {view.amount !== null && <span className="font-semibold tabular-nums">{peso(view.amount)}</span>}
      </button>
      {open && <OnlineWindow storeId={storeId} name={name} variantIds={variantIds} view={view} storePrice={storePrice} lockedBecause={lockedBecause} onClose={() => setOpen(false)} />}
    </div>
  );
}

function OnlineWindow({ storeId, name, variantIds, view, storePrice, lockedBecause, onClose }: OnlinePriceCellProps & { onClose: () => void }) {
  // A typed own price is kept as it is: the window opens on "Own price ₱X", never on "Same as store" (which would silently replace it).
  const startKind: WindowKind = view.kind === 'none' ? 'not_online' : view.kind;
  const [kind, setKind] = useState<WindowKind>(startKind);
  const options: { value: WindowKind; label: string }[] = view.kind === 'own' ? [{ value: 'own', label: `Own price ${view.amount ? peso(view.amount) : ''}`.trim() }, ...KINDS] : KINDS;
  const [sign, setSign] = useState<'+' | '-'>(view.figure.startsWith('-') ? '-' : '+');
  const [value, setValue] = useState(view.figure.replace(/^[-+]/, ''));
  const { pending, error, run } = useAnswer();
  const parsed = ruleFromFields({ kind: kind === 'own' ? 'same' : kind, sign, value });
  const after = parsed.ok && storePrice !== null && kind !== 'own' ? previewOnlinePrice(storePrice, parsed.rule) : null;
  const save = (): void => {
    if (kind === 'own') return onClose(); // keeping the own price changes nothing: no write, no audit row
    if (!parsed.ok) return;
    run(() => onlinePriceAction(ruleForm(storeId, variantIds, parsed.rule)), onClose);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={`Online price: ${name}`}
      description={storePrice === null ? 'It has no store price here yet.' : `The store price is ${peso(storePrice)}. The online price follows it automatically when it changes.`}
      footer={
        <>
          {error && (
            <p role="alert" className="w-full text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="button" variant="secondary" icon={null} onClick={onClose}>
            Cancel
          </Button>
          <Button aria-label="Save price (online price)" type="button" variant="primary" icon="save" disabled={pending || lockedBecause !== null || (kind !== 'own' && !parsed.ok)} title={lockedBecause ?? 'Save price (online price)'} onClick={save}>
            Save price
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <Select aria-label="How the online price follows the store price" value={kind} onChange={(e) => setKind(options.find((k) => k.value === e.target.value)?.value ?? 'same')} className="w-full">
          {options.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </Select>
        {(kind === 'pesos' || kind === 'percent') && (
          <div className="flex items-center gap-2">
            <Segmented
              label="Add or take off"
              value={sign}
              options={[
                { value: '+', label: '+' },
                { value: '-', label: '−' },
              ]}
              onPick={setSign}
            />
            <span aria-hidden="true">{kind === 'pesos' ? '₱' : '%'}</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label={kind === 'pesos' ? 'Pesos to add or take off' : 'Percent to add or take off'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              data-erp-control="single"
              className="min-h-11 w-full max-w-24 rounded-[12px] border border-field-border bg-field px-4 py-2 text-right text-sm tabular-nums text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
            />
          </div>
        )}
        {!parsed.ok && <p className="text-xs text-muted">{parsed.error}</p>}
        {parsed.ok && storePrice !== null && kind !== 'not_online' && kind !== 'own' && (
          <p className="text-sm" role="status">
            {after === null ? 'That would take the price below zero.' : `Customers pay ${peso(after)} online.`}
          </p>
        )}
        {kind === 'own' && <SignalTip kind="help" label="Own online price">It keeps its own online price and does not follow the store price. Choose another option to replace it.</SignalTip>}
        {kind === 'not_online' && <p className="text-xs text-muted">Not shown on the website or the app.</p>}
        {lockedBecause && <p className="text-xs text-muted">{lockedBecause}</p>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Switches
// ---------------------------------------------------------------------------------------------------------------------
export interface CategoryChoice {
  id: string;
  name: string;
}

/** T-730 S2: the row's category as a select; picking another saves at once through `editMenuItem` and a refusal is said under it (the select goes back). */
export function CategoryPick({ itemId, name, categoryId, categoryName, options, lockedBecause }: { itemId: string; name: string; categoryId: string; categoryName: string; options: CategoryChoice[]; lockedBecause: string | null }) {
  const { pending, error, run } = useAnswer();
  const [value, setValue] = useState(categoryId);
  if (options.length === 0) return <span className="text-xs">{categoryName}</span>;
  const change = (next: string): void => {
    setValue(next);
    const fd = new FormData();
    fd.set('itemId', itemId);
    fd.set('categoryId', next);
    run(() => moveCategoryAction(fd), undefined, () => setValue(categoryId));
  };
  return (
    <div className="flex min-w-0 flex-col">
      <Select aria-label={`Category of ${name}`} value={value} disabled={lockedBecause !== null || pending} title={lockedBecause ?? undefined} onChange={(e) => change(e.target.value)} className="w-full md:px-2">
        {!options.some((o) => o.id === categoryId) && (
          <option value={categoryId} disabled>
            {categoryName}
          </option>
        )}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * T-696 R4b + T-702 R3: the "Add to the menu" button of a "Not on the menu yet" row. It opens a small picker of the store's kitchen stations (required: an item
 * is not put on the menu without a kitchen, so its orders reach the kitchen screen). The row disappears (the page redraws) once the item is on the menu; a refusal is said in the picker.
 */
export function AddToMenuButton({ storeId, stockItemId, name, stations }: { storeId: string; stockItemId: string; name: string; stations: { id: string; name: string }[] }) {
  const { pending, error, run, clear } = useAnswer();
  const [open, setOpen] = useState(false);
  const [stationId, setStationId] = useState('');
  const add = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', stockItemId);
    fd.set('stationId', stationId);
    run(() => addToMenuAction(fd), () => setOpen(false));
  };
  const close = (): void => {
    clear();
    setOpen(false);
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="secondary" icon={null} aria-label={`Add ${name} to the menu`} onClick={() => setOpen(true)}>
        Add to the menu
      </Button>
      <Dialog
        open={open}
        onClose={close}
        size="sm"
        title={`Add ${name} to the menu`}
        description="Pick the kitchen its orders go to. You set the price next, then switch it on."
        footer={
          <>
            {error && (
              <p role="alert" className="w-full text-sm text-danger">
                {error}
              </p>
            )}
            <Button type="button" variant="secondary" icon={null} onClick={close}>
              Cancel
            </Button>
            <Button type="button" icon={null} disabled={pending || stationId === ''} onClick={add}>
              {pending ? 'Adding...' : 'Add to the menu'}
            </Button>
          </>
        }
      >
        {stations.length === 0 ? (
          <p className="text-sm text-muted">This store has no kitchen station yet. Add one on the Kitchen stations tab first.</p>
        ) : (
          <Select aria-label="Kitchen station" value={stationId} invalid={stationId === ''} onChange={(e) => setStationId(e.target.value)} className="w-full">
            <option value="">Pick a station</option>
            {stations.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </Select>
        )}
      </Dialog>
    </div>
  );
}

/** Switching on needs the item on at the counter; it uses the price kept for online as the item's own, else "same as store". */
export function OnlineSwitch({ storeId, name, variantId, on, storeLive, hasStorePrice, ownAmount = null, tip = null, lockedBecause }: { storeId: string; name: string; variantId: string; on: boolean; storeLive: boolean; hasStorePrice: boolean; ownAmount?: string | null; tip?: string | null; lockedBecause: string | null }) {
  const { pending, error, run } = useAnswer();
  const blocked = lockedBecause ?? (!on && !storeLive ? (hasStorePrice ? 'Switch the item on first.' : 'Set a store price first.') : null);
  const flip = (): void => {
    if (!on && !storeLive) return;
    const rule: OnlineRule = on ? { kind: 'not_online' } : ownAmount !== null ? { kind: 'own', amount: ownAmount } : { kind: 'same' };
    run(() => onlinePriceAction(ruleForm(storeId, [variantId], rule)));
  };
  return (
    <div className="flex flex-col items-start">
      <Switch on={on} label={`Online for ${name}`} tip={tip} blockedBecause={blocked} busy={pending} onToggle={flip} />
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** T-673 rule 7: pressing "Available again" on a row the system sold out is the staff override, and the next sale sells it out again if stock is still 0. Ian should know. */
export const AUTO_CLEAR_NOTE = 'It goes sold out again at the next sale if stock is still 0.';

export function SoldOutSwitch({ storeId, itemId, variantId, name, soldOut, lockedBecause, auto = false, explain = false }: { storeId: string; itemId: string; variantId: string | null; name: string; soldOut: boolean; lockedBecause: string | null; auto?: boolean; explain?: boolean }) {
  const { pending, error, run } = useAnswer();
  const flip = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', itemId);
    fd.set('variantId', variantId ?? '');
    fd.set('soldOut', soldOut ? '0' : '1');
    run(() => soldOutTodayAction(fd));
  };
  return (
    <div className="flex flex-col items-start" {...(auto && soldOut ? { title: `Sold out by itself because stock is 0. Switch off to make it available again. ${AUTO_CLEAR_NOTE}`, 'data-auto-sold-out': '' } : {})}>
      <Switch on={soldOut} label={`${name} sold out today`} blockedBecause={lockedBecause} busy={pending} onToggle={flip} />
      {auto && soldOut && explain && (
        <p data-auto-clear-note className="max-w-56 text-xs text-muted">
          {AUTO_CLEAR_NOTE}
        </p>
      )}
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Batch online pricing: tick rows, then one bar
// ---------------------------------------------------------------------------------------------------------------------
interface BatchState {
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  setMany: (ids: readonly string[], on: boolean) => void;
  clear: () => void;
}
const BatchCtx = createContext<BatchState | null>(null);

export function BatchProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const state = useMemo<BatchState>(
    () => ({
      selected,
      toggle: (id) =>
        setSelected((cur) => {
          const next = new Set(cur);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }),
      setMany: (ids, on) =>
        setSelected((cur) => {
          const next = new Set(cur);
          for (const id of ids) if (on) next.add(id);
          else next.delete(id);
          return next;
        }),
      clear: () => setSelected(new Set()),
    }),
    [selected],
  );
  return <BatchCtx.Provider value={state}>{children}</BatchCtx.Provider>;
}

export const useBatch = (): BatchState => {
  const v = useContext(BatchCtx);
  if (!v) throw new Error('BatchProvider is missing');
  return v;
};

export function RowCheck({ id, name, disabledBecause }: { id: string; name: string; disabledBecause: string | null }) {
  const b = useBatch();
  return (
    <span title={disabledBecause ?? undefined}>
      <Checkbox label={<span className="sr-only">{`Select ${name}`}</span>} checked={b.selected.has(id)} disabled={disabledBecause !== null} onChange={() => b.toggle(id)} />
    </span>
  );
}

/** "Select all in <category>": ticks every row of the category that is showing; ticks nothing the search has hidden. */
export function SelectCategory({ ids, category }: { ids: string[]; category: string }) {
  const b = useBatch();
  const all = ids.length > 0 && ids.every((id) => b.selected.has(id));
  return (
    <button type="button" className="min-h-11 text-xs font-normal normal-case text-muted underline underline-offset-4 hover:text-ink md:min-h-6" onClick={() => b.setMany(ids, !all)}>
      {all ? `Clear ${category}` : `Select all in ${category}`}
    </button>
  );
}

/** T-730 S2: "Move N items to [category] Apply": one transaction through `moveMenuItemsToCategory`; the preview line says what it will do before it does it. */
function MoveBlock({ itemIds, options, lockedBecause, onSaid }: { itemIds: string[]; options: CategoryChoice[]; lockedBecause: string | null; onSaid: (m: string) => void }) {
  const b = useBatch();
  const [target, setTarget] = useState('');
  const { pending, error, run } = useAnswer();
  const picked = options.find((o) => o.id === target) ?? null;
  const apply = (): void => {
    const fd = new FormData();
    fd.set('categoryId', target);
    for (const id of itemIds) fd.append('itemId', id);
    run(() => moveCategoryAction(fd), (r) => {
      onSaid(r.message);
      b.clear();
      setTarget('');
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-move-block>
      <span className="font-semibold">Move to category:</span>
      <Select aria-label="Move the ticked items to category" value={target} onChange={(e) => setTarget(e.target.value)} disabled={lockedBecause !== null || pending} title={lockedBecause ?? undefined} className="w-full max-w-56">
        <option value="">Pick a category</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      <Button type="button" variant="primary" icon={null} disabled={pending || picked === null || lockedBecause !== null} title={lockedBecause ?? undefined} onClick={apply}>
        Move
      </Button>
      {picked && (
        <span className="text-xs text-muted" role="status">
          {`Move ${itemsWords(itemIds.length)} to ${picked.name}`}
        </span>
      )}
      {error && (
        <p role="alert" className="w-full text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * T-767 S2: "Kitchen station: [pick] Set": the ticked items move to the station, ONE `quickKitchenAction` call per item (the same action a row's own select uses, so a
 * row that is off or unpriced here is not refused as a group). A refusal is named per item; the ticks stay when any item was refused.
 */
function KitchenBlock({ storeId, items, stations, lockedBecause, onSaid }: { storeId: string; items: { id: string; name: string }[]; stations: StationChoice[]; lockedBecause: string | null; onSaid: (m: string) => void }) {
  const b = useBatch();
  const [target, setTarget] = useState('');
  const { pending, error, run } = useAnswer();
  const station = stations.find((s) => s.id === target);
  const apply = (): void => {
    run(
      async () => {
        const refused: string[] = [];
        for (const it of items) {
          const fd = new FormData();
          fd.set('storeId', storeId);
          fd.set('itemId', it.id);
          fd.set('stationId', target);
          const r = await quickKitchenAction(fd);
          if (!r.ok) refused.push(`${it.name}: ${r.error}`);
        }
        if (refused.length === 0) return { ok: true, message: `${itemsWords(items.length)} now cook at ${station?.name ?? 'that station'}.` } as const;
        return { ok: false, error: `${items.length - refused.length} of ${items.length} moved. Not moved: ${refused.join(' ')}` } as const;
      },
      (r) => {
        onSaid(r.message);
        b.clear();
        setTarget('');
      },
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-kitchen-block>
      <span className="font-semibold">Kitchen station:</span>
      <Select aria-label="Kitchen station for the ticked items" value={target} onChange={(e) => setTarget(e.target.value)} disabled={lockedBecause !== null || pending} title={lockedBecause ?? undefined} className="w-full max-w-56">
        <option value="">Pick a station</option>
        {stations.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      <Button type="button" variant="primary" icon={null} disabled={pending || target === '' || lockedBecause !== null} title={lockedBecause ?? undefined} onClick={apply}>
        Set
      </Button>
      {error && (
        <p role="alert" className="w-full text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function BatchBar({ storeId, rows, lockedBecause, moveTo = [], moveLockedBecause = null, stations = [], kitchenLockedBecause = null }: { storeId: string; rows: (PreviewRow & { itemId?: string })[]; lockedBecause: string | null; moveTo?: CategoryChoice[]; moveLockedBecause?: string | null; stations?: StationChoice[]; kitchenLockedBecause?: string | null }) {
  const b = useBatch();
  const [sign, setSign] = useState<'+' | '-'>('+');
  const [unit, setUnit] = useState<'pesos' | 'percent'>('pesos');
  const [value, setValue] = useState('');
  const { pending, error, run, clear } = useAnswer();
  const [said, setSaid] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = (): void => setPhone(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const ticked = rows.filter((r) => b.selected.has(r.id));
  const noneTicked = ticked.length === 0;
  useEffect(() => {
    if (noneTicked) setSheet(false);
  }, [noneTicked]);
  if (noneTicked && !said) return null;
  const tickedItems = [...new Set(ticked.flatMap((r) => (r.itemId ? [r.itemId] : [])))];
  const tickedNamed = [...new Map(ticked.flatMap((r) => (r.itemId ? [[r.itemId, { id: r.itemId, name: r.name }] as const] : []))).values()];
  const parsed = ruleFromFields({ kind: unit, sign, value });
  const lines = parsed.ok ? batchPreview(ticked, parsed.rule) : [];
  const blocked = lockedBecause ?? (!parsed.ok ? parsed.error : lines.some((l) => l.problem) ? 'Untick the items marked in red: they have no store price here, or the price would go below zero.' : null);
  const apply = (): void => {
    if (!parsed.ok) return;
    setSaid(null);
    run(
      () => onlinePriceAction(ruleForm(storeId, ticked.map((r) => r.id), parsed.rule)),
      (r) => {
        setSaid(r.message);
        b.clear();
        setValue('');
      },
    );
  };
  const controls = (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{`Online price for ${itemsWords(ticked.length)}:`}</span>
        <span className="rounded-full bg-canvas px-2 py-1 text-xs">Store price</span>
        <Segmented
          label="Add or take off"
          value={sign}
          options={[
            { value: '+', label: '+' },
            { value: '-', label: '−' },
          ]}
          onPick={(v) => {
            setSign(v);
            clear();
          }}
        />
        <Segmented
          label="Pesos or percent"
          value={unit}
          options={[
            { value: 'pesos', label: '₱' },
            { value: 'percent', label: '%' },
          ]}
          onPick={setUnit}
        />
        <input
          type="text"
          inputMode="decimal"
          aria-label="Amount to add or take off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          data-erp-control="single"
          className="min-h-11 w-full max-w-20 rounded-[12px] border border-field-border bg-field px-4 py-2 text-right text-sm tabular-nums text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        />
        <Button type="button" variant="primary" icon={null} disabled={pending || blocked !== null} title={blocked ?? undefined} onClick={apply}>
          Apply
        </Button>
        {!phone && (
          <Button type="button" variant="secondary" icon={null} disabled={pending} onClick={() => b.clear()}>
            Clear ticks
          </Button>
        )}
      </div>
      {parsed.ok && (
        <ul aria-label="Preview" className="relative max-h-32 space-y-0.5 overflow-auto text-xs">
          {lines.map((l) => (
            <li key={l.id} className={l.problem ? 'text-danger' : 'text-muted'}>
              {l.text}
            </li>
          ))}
        </ul>
      )}
      {!parsed.ok && value !== '' && <p className="text-xs text-muted">{parsed.error}</p>}
      {moveTo.length > 0 && <MoveBlock itemIds={tickedItems} options={moveTo} lockedBecause={moveLockedBecause} onSaid={setSaid} />}
      {stations.length > 0 && <KitchenBlock storeId={storeId} items={tickedNamed} stations={stations} lockedBecause={kitchenLockedBecause} onSaid={setSaid} />}
    </>
  );
  const errorLine = error && (
    <p role="alert" className="text-sm text-danger">
      {error}
    </p>
  );
  const saidLine = said && !error && (
    <p role="status" className="text-sm text-success">
      {said}
    </p>
  );
  if (phone) {
    // T-767 render fix: at phone width the bar is one compact line (count, Actions, Clear); the controls open in a sheet, so the bar never sits on the rows it acts on.
    return (
      <section aria-label="Online price for the ticked items" className="sticky bottom-2 z-10 space-y-2 rounded-[14px] border border-surface-border bg-surface p-2 shadow-lg max-sm:bottom-20">
        {ticked.length > 0 && (
          <div className="flex items-center gap-2 text-sm" data-batch-compact>
            <span className="min-w-0 flex-1 truncate font-semibold">{`${itemsWords(ticked.length)} ticked`}</span>
            <Button type="button" variant="primary" icon={null} onClick={() => setSheet(true)}>
              Actions
            </Button>
            <Button type="button" variant="secondary" icon={null} disabled={pending} onClick={() => b.clear()}>
              Clear
            </Button>
          </div>
        )}
        {saidLine}
        {sheet && ticked.length > 0 && (
          <Dialog open onClose={() => setSheet(false)} size="sheet" title={`${itemsWords(ticked.length)} ticked`}>
            <div className="space-y-2">
              {controls}
              {errorLine}
            </div>
          </Dialog>
        )}
      </section>
    );
  }
  return (
    <section aria-label="Online price for the ticked items" className="sticky bottom-2 z-10 space-y-2 rounded-[14px] border border-surface-border bg-surface p-4 shadow-lg max-sm:bottom-20">
      {ticked.length > 0 && controls}
      {errorLine}
      {saidLine}
    </section>
  );
}
