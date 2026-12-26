'use client';

/**
 * T-785 S4 (WO-25) - Out: the reason first, then the items the room holds, then Confirm. One reason per confirm.
 * What was typed is held by the page (`draft`), so it survives the PIN lock for the same person.
 */
import { useState } from 'react';
import { Banner, Button, Field, FormGrid, Input, Select } from '@/components/ui';
import { actionFailureSentence } from '@/lib/action-failure';
import { stockroomOutAction, type SignInReply } from './actions';
import { AddItem, BIG, ConfirmWindow, CountRow, type TypedLine } from './parts';

type StockroomView = Extract<SignInReply, { ok: true }>['view'];
type Room = StockroomView['rooms'][number];
export type OutReason = keyof StockroomView['out'];

export interface OutDraft {
  readonly reason: OutReason | null;
  readonly toRoomId: string;
  readonly wastageReason: string;
  readonly supplierId: string;
  readonly deliveryId: string;
  readonly why: string;
  readonly added: readonly string[];
  readonly values: Readonly<Record<string, string>>;
  /** "Done" or "Sent to the manager", until something new is typed. */
  readonly done: string | null;
}
export const EMPTY_OUT: OutDraft = { reason: null, toRoomId: '', wastageReason: '', supplierId: '', deliveryId: '', why: '', added: [], values: {}, done: null };

const REASONS: readonly { key: OutReason; label: string; full: string }[] = [
  { key: 'move', label: 'Move', full: 'Move to another room' },
  { key: 'used', label: 'Used', full: 'Used up' },
  { key: 'waste', label: 'Waste', full: 'Waste or spoilage' },
  { key: 'return', label: 'Return', full: 'Return to supplier' },
];
/** Used and Waste are recorded only from a room where stock is used. */
const NEEDS_USE_ROOM: ReadonlySet<OutReason> = new Set(['used', 'waste']);

export function Out({
  view,
  room,
  draft,
  onDraft,
  request,
  onView,
  onLocked,
}: {
  view: StockroomView;
  room: Room | undefined;
  draft: OutDraft;
  onDraft: (change: (old: OutDraft) => OutDraft) => void;
  request: { idFor: (key: string) => string; sent: () => void };
  onView: (view: StockroomView) => void;
  onLocked: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const held = REASONS.filter((r) => view.out[r.key]);
  const storage = room !== undefined && !room.use;
  const reasons = held.filter((r) => !(storage && NEEDS_USE_ROOM.has(r.key)));
  const reason = reasons.find((r) => r.key === draft.reason)?.key ?? null;
  const byId = new Map(view.items.map((i) => [i.itemId, i]));
  const holds = new Set(room?.holds ?? []);
  const suppliers = [...new Map(view.deliveries.map((d) => [d.supplierId, d.supplierName]))];
  const ofSupplier = view.deliveries.filter((d) => d.supplierId === draft.supplierId);
  const delivery = ofSupplier.find((d) => d.deliveryId === draft.deliveryId);
  // A return lists what that delivery brought and this room holds; the other reasons are searched for.
  const picked = reason === 'return' ? (delivery?.itemIds ?? []) : draft.added;
  const rows = picked.filter((id) => holds.has(id)).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const lines: TypedLine[] = rows.flatMap((r) => {
    const quantity = (draft.values[r.itemId] ?? '').trim();
    return quantity ? [{ itemId: r.itemId, name: r.name, unit: r.unit, quantity }] : [];
  });
  const addable = view.items.filter((i) => holds.has(i.itemId) && !draft.added.includes(i.itemId)).map((i) => ({ id: i.itemId, label: i.name }));
  const destinations = view.rooms.filter((r) => r.id !== room?.id);
  const to = destinations.find((r) => r.id === draft.toRoomId);

  const change = (patch: Partial<OutDraft>) => {
    setProblem(null);
    onDraft((old) => ({ ...old, done: null, ...patch }));
  };

  const ask = () => {
    if (!room) return setProblem('Pick a room first.');
    if (reason === 'move' && !to) return setProblem('Pick a room to move them to.');
    if (reason === 'waste' && !draft.wastageReason) return setProblem('Pick why it is waste.');
    if (reason === 'return' && !draft.why.trim()) return setProblem('Say why it goes back.');
    setProblem(null);
    setAsking(true);
  };

  const send = async () => {
    if (!room || !reason) return;
    const what = { reason, roomId: room.id, toRoomId: reason === 'move' ? to?.id : undefined, wastageReason: reason === 'waste' ? draft.wastageReason : undefined, ...(reason === 'return' ? { supplierId: draft.supplierId, deliveryId: draft.deliveryId, why: draft.why.trim() } : {}), lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })) };
    setBusy(true);
    setProblem(null);
    try {
      const reply = await stockroomOutAction({ requestId: request.idFor(JSON.stringify([view.personId, what])), ...what });
      if (!reply.ok) {
        if (reply.locked) return onLocked();
        return setProblem(reply.message);
      }
      request.sent();
      onDraft((old) => ({ ...old, added: [], values: {}, why: '', done: reply.done }));
      onView(reply.view);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setAsking(false);
      setBusy(false);
    }
  };

  return (
    <>
      <div role="group" aria-label="What are they for?" className="grid grid-cols-2 gap-2">
        {reasons.map((r) => (
          <Button
            key={r.key}
            variant={r.key === reason ? 'primary' : 'secondary'}
            icon={null}
            aria-pressed={r.key === reason}
            title={r.full}
            aria-label={r.full}
            className={BIG}
            disabled={busy}
            // Return lists other items, so a number typed on one side of it is not carried to the other.
            onClick={() => change({ reason: r.key, ...((r.key === 'return') !== (reason === 'return') ? { values: {} } : {}) })}
          >
            {r.label}
          </Button>
        ))}
      </div>

      {reasons.length < held.length ? <p className="text-base text-muted">Move it to the kitchen first.</p> : null}

      {draft.done ? (
        <p role="status" className="text-base font-semibold text-success-ink">
          {draft.done}
        </p>
      ) : null}

      {reason === null ? null : (
        <>
          {reason === 'move' ? (
            <FormGrid>
              <Field label="To room" size="L">
                <Select name="toRoomId" className="min-h-12 text-base" value={to?.id ?? ''} onChange={(e) => change({ toRoomId: e.target.value })}>
                  <option value="">Pick a room</option>
                  {destinations.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
          ) : null}

          {reason === 'waste' ? (
            <FormGrid>
              <Field label="Why" size="L">
                <Select name="wastageReason" className="min-h-12 text-base" value={draft.wastageReason} onChange={(e) => change({ wastageReason: e.target.value })}>
                  <option value="">Pick why</option>
                  {view.wasteReasons.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
          ) : null}

          {reason === 'return' ? (
            <FormGrid>
              <Field label="Supplier" size="L">
                <Select name="supplierId" className="min-h-12 text-base" value={draft.supplierId} onChange={(e) => change({ supplierId: e.target.value, deliveryId: '', values: {} })}>
                  <option value="">Pick a supplier</option>
                  {suppliers.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Delivery" size="L">
                <Select name="deliveryId" className="min-h-12 text-base" value={delivery?.deliveryId ?? ''} onChange={(e) => change({ deliveryId: e.target.value, values: {} })}>
                  <option value="">Pick a delivery</option>
                  {ofSupplier.map((d) => (
                    <option key={d.deliveryId} value={d.deliveryId}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Why" size="L">
                <Input name="why" className="min-h-12 text-base" autoComplete="off" value={draft.why} onChange={(e) => change({ why: e.target.value })} />
              </Field>
            </FormGrid>
          ) : null}

          {!room ? <p className="text-base text-muted">Pick a room first.</p> : null}
          <ul className="space-y-2">
            {rows.map((r) => (
              <CountRow key={r.itemId} itemId={r.itemId} name={r.name} unit={r.unit} value={draft.values[r.itemId] ?? ''} onChange={(value) => change({ values: { ...draft.values, [r.itemId]: value } })}>
                {reason === 'used' && view.saleItems.includes(r.itemId) ? (
                  <p className="text-sm font-semibold text-warning-ink">Sales already lower this. Enter only what packages and refills used.</p>
                ) : null}
              </CountRow>
            ))}
          </ul>
          {reason === 'return' && delivery && rows.length === 0 ? <p className="text-base text-muted">Nothing from that delivery is in this room.</p> : null}
          {room && reason !== 'return' ? <AddItem options={addable} onAdd={(id) => change({ added: [...draft.added, id] })} /> : null}

          {problem ? <Banner full tone="warning">{problem}</Banner> : null}
          <div className="sticky bottom-0 bg-canvas py-2">
            <Button variant="primary" icon={null} className={`w-full ${BIG}`} disabled={busy || lines.length === 0} onClick={ask}>
              Confirm
            </Button>
          </div>

          <ConfirmWindow open={asking} title={room?.name ?? 'Room'} note={reason === 'move' && to ? `Move to ${to.name}` : reason === 'waste' ? `Waste: ${view.wasteReasons.find((r) => r.value === draft.wastageReason)?.label ?? ''}` : reason === 'used' ? 'Used' : reason === 'return' && delivery ? `Return to ${delivery.supplierName}` : undefined} lines={lines} busy={busy} onCancel={() => setAsking(false)} onConfirm={() => void send()} />
        </>
      )}
    </>
  );
}
