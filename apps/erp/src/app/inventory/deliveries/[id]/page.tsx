import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SHORTAGE_REASONS } from '@shareat/db/schema';
import { PendingFormMirror } from '@/components/feedback/PendingControls';
import { canViewPhoto, photoKinds } from '../../../../lib/photo-link';
import { requirePageAccess } from '../../../../lib/page-access';
import { recordInScope } from '../../../../lib/store-scope';
import { peso } from '../../../../lib/format';
import { addBillAction, receiveDeliveryAction, voidDeliveryAction } from '../actions';
import { billFormData, deliveryDetail, withOrgPrincipal } from '../lib';
import { AddBillForm } from '../AddBillForm';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_DELIVERY_VOID_RULES } from '@shareat/domain/field-rules';
import { can } from '@shareat/auth';
import { ActionGate } from '@/components/ActionGate';
import { canAct } from '@/lib/action-access';
import { Page } from '@/components/shell/Page';
import {
  Button,
  ConfirmDestructive,
  FlashBanner,
  FormModal,
  Input,
  LinkRow,
  RowAction,
  RowLink,
  Select,
  StatusHero,
  SwitchField,
  deliverySteps,
  simpleStepIndexFor,
  statusLabel,
  type StatusIconKind,
  type Tone,
} from '@/components/ui';
import { PageDescription } from '@/components/shell/PageDescription';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { withFlash } from '@/lib/flash';
import { formatBusinessDateTime, formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Delivery — Shareat System' };
export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { supplier: 'Supplier delivery', purchase: 'Cash purchase', commissary: 'Commissary delivery', inter_entity: 'Shipment from another company' };
/** `not_received` is auto-set by the server on a zero-received line — a system conclusion,
 *  never an operator's picker choice (T-166's own design). */
const PICKABLE_REASONS = SHORTAGE_REASONS.filter((r) => r !== 'not_received');
const REASON_LABEL: Record<string, string> = {
  not_received: 'Not received',
  supplier_short: 'Supplier packed short',
  damaged_in_transit: 'Damaged in transit',
  damaged_on_arrival: 'Damaged on arrival',
  quality_reject: 'Quality reject',
  count_correction: 'Count correction',
  other: 'Other',
};

/** Delivery statuses -> hero. `void` is the exit (danger). */
const DELIVERY_HERO: Record<string, { kind: StatusIconKind; tone: Tone; line: string }> = {
  draft: { kind: 'counting', tone: 'info', line: 'Count what landed, line by line, then receive the delivery.' },
  received: { kind: 'received', tone: 'success', line: 'Received. The stock is in and the value is posted.' },
  void: { kind: 'void', tone: 'danger', line: 'This delivery was voided.' },
};

function when(d: Date | null): string {
  return d ? formatBusinessDateTime(new Date(d), { dateStyle: 'long', timeStyle: 'short' }) : '—';
}

export default async function DeliveryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; warning?: string }>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/inventory/deliveries/${id}`);
  if (refusal) return refusal;
  const detail = await deliveryDetail(actor, id);
  if (!detail || !(await recordInScope(actor, `/inventory/deliveries/${id}`, detail.doc.storeId))) notFound();
  const { doc, locations, billable, invoiceId, suppliers, needsCategory, hidden } = detail;
  const shown = (value: string) => (hidden ? 'Waiting' : value);

  const [canViewProof, may] = await Promise.all([
    canViewPhoto(actor, doc.proofFileId),
    withOrgPrincipal(actor.orgId, async (tx) => {
      const [canReceiveDelivery, canOverReceipt, canAddBill, canVoid] = await Promise.all([
        canAct(tx, actor, 'inventory/deliveries/actions.ts:receiveDeliveryAction', doc.storeId),
        can(tx, actor, 'allow_over_receipt', { storeId: doc.storeId }),
        canAct(tx, actor, 'inventory/deliveries/actions.ts:addBillAction', doc.storeId),
        canAct(tx, actor, 'inventory/deliveries/actions.ts:voidDeliveryAction', doc.storeId),
      ]);
      return { canReceiveDelivery, canOverReceipt, canAddBill, canVoid };
    }),
  ]);
  const proofKind = canViewProof && doc.proofFileId ? ((await photoKinds(actor, [doc.proofFileId])).get(doc.proofFileId) ?? 'image') : 'image';
  const canReceive = doc.status === 'draft' && may.canReceiveDelivery;
  const addBill = billable && billable.length > 0 && may.canAddBill ? billable : null;
  const billChoices = addBill ? await billFormData(actor, doc.storeId) : null;
  const canVoid = may.canVoid && doc.status !== 'void' && (doc.kind === 'supplier' || doc.kind === 'purchase');
  const hero = DELIVERY_HERO[doc.status];
  if (!hero) throw new Error(`DeliveryPage: no hero for status ${doc.status}`);
  // `void` is an exit and maps to the first step (the delivery has no step-level timestamps beyond receivedAt).
  const heroStep = simpleStepIndexFor('delivery', doc.status);
  const goods = doc.lines.reduce((n, l) => n + Number(l.orderedQuantity) * Number(l.unitCost), 0);

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <Link data-screen-return href={`/inventory/deliveries?store=${doc.storeId}`} className={NAV_LINK}>
          Deliveries
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {KIND_LABEL[doc.kind] ?? doc.kind}
          {doc.supplierName && <> — {doc.supplierName}</>}
        </h1>
        <PageDescription className="mt-1">
          {formatBusinessDayLong(doc.deliveredOn)}
          {doc.referenceNo && <> · ref {doc.referenceNo}</>}
        </PageDescription>
        {doc.proofFileId && canViewProof && !hidden && (
          <PhotoThumb purpose="receipt_photo" label="Delivery proof" existing={{ fileId: doc.proofFileId, kind: proofKind }} className="mt-2" />
        )}
      </div>

      <FlashBanner flash={sp} />

      <StatusHero kind={hero.kind} word={statusLabel(doc.status)} step={heroStep} steps={deliverySteps} line={hero.line} tone={hero.tone}>
        {canReceive && (
          <Button type="submit" form="receive-delivery-form" variant="primary">
            Receive
          </Button>
        )}
      </StatusHero>

      <form id="receive-delivery-form" action={receiveDeliveryAction} className="space-y-4">
        <PendingFormMirror forId="receive-delivery-form" />
        <input type="hidden" name="deliveryId" value={doc.id} />
        <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                <th className="px-2 py-2 font-medium">Item</th>
                <th className="px-2 py-2 text-right font-medium">Ordered</th>
                <th className="px-2 py-2 text-right font-medium">Unit cost</th>
                {canReceive ? (
                  <>
                    <th className="px-2 py-2 text-right font-medium">Received</th>
                    <th className="px-2 py-2 font-medium">If short: why</th>
                    <th className="px-2 py-2 font-medium">Room</th>
                  </>
                ) : (
                  <>
                    <th className="px-2 py-2 text-right font-medium">Received</th>
                    <th className="px-2 py-2 font-medium">Shortage reason</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <LinkRow key={l.id} className="border-b border-neutral-100 align-top last:border-0 dark:border-neutral-900">
                  <td className="px-2 py-2">
                    <RowLink href={`/items/${l.itemId}`}>
                      {l.itemName}
                    </RowLink>
                    <span className="ml-2 font-mono text-xs text-neutral-500">{l.itemCode}</span>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {shown(l.orderedQuantity)} {l.purchaseUnit}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">{shown(peso(l.unitCost))}</td>
                  {canReceive ? (
                    <>
                      <td className="px-2 py-2 text-right tabular-nums">
                        <RowAction>
                          <input type="hidden" name="lineId" value={l.id} />
                          <Input
                            name="receivedQuantity"
                            inputMode="decimal"
                            defaultValue={l.orderedQuantity}
                            className="w-24 text-right tabular-nums"
                          />
                        </RowAction>
                      </td>
                      <td className="px-2 py-2">
                        <RowAction>
                          <Select name="shortageReason" defaultValue="" className="text-xs">
                            <option value="">— only if short —</option>
                            {PICKABLE_REASONS.map((r) => (
                              <option key={r} value={r}>
                                {REASON_LABEL[r] ?? r}
                              </option>
                            ))}
                          </Select>
                        </RowAction>
                      </td>
                      <td className="px-2 py-2">
                        <RowAction>
                          <Select name="locationId" defaultValue="" className="text-xs">
                            <option value="">— keep as drafted —</option>
                            {locations.map((loc) => (
                              <option key={loc.id} value={loc.id}>
                                {loc.name}
                              </option>
                            ))}
                          </Select>
                        </RowAction>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {l.receivedQuantity !== null ? `${shown(l.receivedQuantity)} ${l.purchaseUnit}` : '—'}
                      </td>
                      <td className="px-2 py-2 text-neutral-600 dark:text-neutral-400">
                        {l.shortageReason && !hidden ? (REASON_LABEL[l.shortageReason] ?? l.shortageReason) : '—'}
                        {l.overReceiptAllowed && <span className="ml-1 text-warning-ink">(over-receipt approved)</span>}
                      </td>
                    </>
                  )}
                </LinkRow>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-neutral-200 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
                <td className="px-2 py-2" colSpan={2}>
                  As ordered
                </td>
                <td className="px-2 py-2 text-right font-mono tabular-nums" colSpan={canReceive ? 4 : 3}>
                  {shown(peso(goods.toFixed(2)))}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {canReceive && (
          <div className="flex flex-wrap items-start gap-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="grow">
              <h2 className="font-medium">Receive</h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Receiving adds the stock to the room and puts its cost on the books. A line left short needs a
                reason above; a line answered 0 counts as not received.
              </p>
              <ActionGate allowed={may.canOverReceipt}>
                <div className="mt-2 text-xs text-neutral-700 dark:text-neutral-300">
                  <SwitchField
                    name="overReceiptOk"
                    label="Allow receiving over what was ordered"
                    text={
                      <>
                        Allow receiving over what was ordered <span className="text-neutral-500">(needs a manager or admin)</span>
                      </>
                    }
                  />
                </div>
              </ActionGate>
            </div>
          </div>
        )}
      </form>

      {(doc.status === 'received' || doc.status === 'void') && (
        <dl className="grid gap-x-4 gap-y-1 text-xs text-neutral-600 sm:grid-cols-2 dark:text-neutral-400">
          <dt className="text-neutral-500 dark:text-neutral-400">Received</dt>
          <dd>{when(doc.receivedAt)}</dd>
          {doc.status === 'void' && (
            <>
              <dt className="text-neutral-500 dark:text-neutral-400">Voided</dt>
              <dd>
                {when(doc.voidedAt)} — {doc.voidReason}
              </dd>
            </>
          )}
        </dl>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {invoiceId && (
          <Link href={`/ap/invoices/${invoiceId}`} className={NAV_LINK}>
            View bill
          </Link>
        )}
        {addBill && billChoices && (
          <FormModal trigger="Add bill" title="Add bill" size="lg">
            <AddBillForm
              action={addBillAction}
              deliveryId={doc.id}
              supplierId={doc.supplierId}
              suppliers={suppliers}
              lines={addBill}
              billChoices={billChoices}
              needsCategory={needsCategory}
              today={toBusinessDate()}
            />
          </FormModal>
        )}
        {canVoid && (
          <CheckedForm rules={INVENTORY_DELIVERY_VOID_RULES} action={voidDeliveryAction}>
            <input type="hidden" name="deliveryId" value={doc.id} />
            <ConfirmDestructive
              tier="admin-pin"
              label="Void delivery"
              reason={{ rule: INVENTORY_DELIVERY_VOID_RULES.reason, label: 'Void reason' }}
              consequence="Undoes this delivery's stock and entry. Refused once any of it was used, sold or returned. An administrator must approve with their own PIN."
            />
          </CheckedForm>
        )}
        <Link href={`/inventory?store=${doc.storeId}`} className={NAV_LINK}>
          View stock on hand
        </Link>
      </div>
    </Page>
  );
}
