'use client';

/**
 * T-794 - the price boxes of one item row and the On / Online switches that send what is in them. The row's typed-but-unsaved text is shared, so a switch pressed
 * straight after typing sends the price on the screen, not the one the page was drawn with.
 */
import Link from 'next/link';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Toaster } from '@/components/feedback/Toaster';
import { Badge } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { keepPriceAction, onlinePriceAction, quickStorePriceAction } from './item-actions';
import { OnlineSwitch, ruleForm } from './ItemControls';
import { MoneyBox, plainMoney } from './MoneyBox';
import { RowSwitch } from './PackageControls';
import type { PriceBox, PriceText, PriceView } from './row-price';
import type { PackageRow } from './one-page-data';

type Slots = PackageRow['slots'];
interface Drafts {
  store: string | null;
  online: string | null;
  setStore: (v: string | null) => void;
  setOnline: (v: string | null) => void;
}
const Ctx = createContext<Drafts | null>(null);

export function RowDrafts({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<string | null>(null);
  const [online, setOnline] = useState<string | null>(null);
  return <Ctx.Provider value={{ store, online, setStore, setOnline }}>{children}</Ctx.Provider>;
}
const useDrafts = (): Drafts => {
  const v = useContext(Ctx);
  if (!v) throw new Error('RowDrafts is missing');
  return v;
};

const form = (fields: Record<string, string>): FormData => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

interface BoxProps {
  storeId: string;
  variantId: string;
  name: string;
  view: PriceBox;
  lockedBecause: string | null;
}

function Pesos({ children }: { children: ReactNode }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span aria-hidden="true" className="w-3 shrink-0 text-xs text-muted">
        ₱
      </span>
      {children}
    </span>
  );
}

const BOX = 'min-w-0 flex-1 basis-0';

export function StorePriceBox({ storeId, variantId, name, view, lockedBecause }: BoxProps) {
  const drafts = useDrafts();
  const [toast, setToast] = useState<{ token: string; text: string } | null>(null);
  const tip = view.suggestion ? `Price at ${view.suggestion.store}` : view.tip;
  return (
    <Pesos>
      <MoneyBox
        label={`Store price of ${name}`}
        value={view.value}
        placeholder={view.suggestion?.amount}
        title={lockedBecause ?? tip ?? undefined}
        disabled={lockedBecause !== null}
        saveOnLeave
        onDraft={drafts.setStore}
        onSaved={(r) => setToast({ token: `store-price-${variantId}-${Date.now()}`, text: r.message })}
        onSave={async (next) => {
          if (!view.live) return keepPriceAction(form({ storeId, variantId, channel: 'store', amount: next }));
          if (next === '') return { ok: false, error: 'Type the price. To stop selling it, switch it off.' };
          return quickStorePriceAction(form({ storeId, variantId, amount: next }));
        }}
        className={BOX}
      />
      {toast && <Toaster token={toast.token} ok={toast.text} />}
    </Pesos>
  );
}

export function OnlinePriceBox({ storeId, variantId, name, view, lockedBecause }: BoxProps) {
  const drafts = useDrafts();
  return (
    <Pesos>
      <MoneyBox
        label={view.live && view.tip ? `Online price of ${name}, ${view.tip}` : `Online price of ${name}`}
        value={view.value}
        title={lockedBecause ?? view.tip ?? undefined}
        disabled={lockedBecause !== null}
        saveOnLeave
        onDraft={drafts.setOnline}
        onSave={(next) => {
          if (!view.live) return keepPriceAction(form({ storeId, variantId, channel: 'online', amount: next }));
          const fd = ruleForm(storeId, [variantId], next === '' ? { kind: 'same' } : { kind: 'own', amount: next });
          fd.set('onlyIfOnline', '1');
          return onlinePriceAction(fd);
        }}
        className={view.live ? BOX : `${BOX} text-muted`}
      />
    </Pesos>
  );
}

/** A price with no box: by menu hour, from cost, scheduled. A link to /prices for people who may price, plain words for the rest. */
export function PriceWords({ view, href, label }: { view: PriceText; href: string | null; label: string }) {
  const badge = view.badge && <Badge tone="warning" label={view.badge} />;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2">
      {href ? (
        <Link href={href} className={`${NAV_LINK} min-w-0 tabular-nums md:min-h-8`} title={view.title ?? undefined} aria-label={`${label}: ${view.text}${view.title ? `, ${view.title}` : ''}`}>
          {view.text}
        </Link>
      ) : (
        <span className="tabular-nums" title={view.title ?? undefined}>
          {view.text}
        </span>
      )}
      {badge}
    </span>
  );
}

export function ItemOnSwitch({ storeId, variantId, name, on, slots, store, lockedBecause, noKitchen }: { storeId: string; variantId: string; name: string; on: boolean; slots: Slots; store: PriceView; lockedBecause: string | null; noKitchen: boolean }) {
  const drafts = useDrafts();
  let sent = slots;
  let badTyped = false;
  // An item that is off and has a box goes on sale at the price in it.
  if (!on && store.kind === 'box') {
    const amount = plainMoney(drafts.store ?? store.value);
    // Typed and not saved yet: only a whole peso above zero may go on sale. A stored figure with centavos still does.
    badTyped = drafts.store !== null && amount !== '' && !(/^\d+(\.0{1,2})?$/.test(amount) && Number(amount) > 0);
    sent = [{ daypartId: null, daypartName: null, amount: amount === '' || badTyped ? null : amount, bundleHeads: null, extraHeadAmount: null }];
  }
  return (
    <RowSwitch
      storeId={storeId}
      name={name}
      variantId={variantId}
      on={on}
      slots={sent}
      lockedBecause={lockedBecause}
      noKitchen={noKitchen}
      unpricedWords={badTyped ? 'Type a whole peso price.' : store.kind === 'box' ? 'Type a price first.' : 'Set a price on Prices first.'}
    />
  );
}

export function ItemOnlineSwitch({ storeId, variantId, name, on, storeLive, store, online, followed, lockedBecause }: { storeId: string; variantId: string; name: string; on: boolean; storeLive: boolean; store: PriceView; online: PriceView; followed: string | null; lockedBecause: string | null }) {
  const drafts = useDrafts();
  const amount = online.kind === 'box' && !online.live ? plainMoney(drafts.online ?? online.value) : '';
  const priced = storeLive || (store.kind === 'box' ? plainMoney(drafts.store ?? store.value) !== '' : store.text !== 'Not set');
  return (
    <OnlineSwitch
      storeId={storeId}
      name={name}
      variantId={variantId}
      on={on}
      storeLive={storeLive}
      hasStorePrice={priced}
      ownAmount={amount === '' ? null : amount}
      tip={on && followed ? `Off and on again gives Same as store, not ${followed}.` : null}
      lockedBecause={lockedBecause}
    />
  );
}
