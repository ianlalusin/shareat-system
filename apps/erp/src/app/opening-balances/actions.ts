'use server';

/**
 * Server actions for the cutover screens. T-134.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect. ⛔ **No rule is enforced here** —
 * `attestStep` refuses a verified step and `authorize()` gates the capability, both in the domain.
 * A gate in a server action protects one caller; a gate in the domain protects every caller there
 * will ever be.
 */
import { type Tx } from '@shareat/db';
import {
  addOpeningFigure,
  attestStep,
  countedStockValue,
  lockOpeningCount,
  openingBlanks,
  postOpeningBalances,
  removeOpeningFigure,
  saveOpeningBox,
  unlockOpeningCount,
  valueOpeningAsset,
  valueOpeningStock,
} from '@shareat/domain';
import { requireActor } from '../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash } from '@/lib/flash';
import { revalidatePath } from 'next/cache';
import type { BlanksAnswer } from '@/components/stock-count/SaveAll';
import type { SaveResult } from '@/components/stock-count/draft-row';
import { recordingRefusalsFor, withOrgPrincipal } from '../expenses/lib';
import { verifyAdminApproval } from '@shareat/auth';
import { authorizeOrgLevel, recordApproval } from '@/lib/destructive';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function attestStepAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const stepCode = str(formData, 'stepCode');
  const storeId = str(formData, 'storeId');
  // The page that holds the form says where to come back to; only a /opening-balances screen is honoured.
  const back = str(formData, 'returnTo');
  const home = /^\/opening-balances(\/[a-z-]+)*$/.test(back) ? back : '/opening-balances';
  try {
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) =>
        attestStep(tx, actor, {
          stepCode,
          storeId: storeId || null,
          note: str(formData, 'note') || null,
        }),
      ),
    );
  } catch (err) {
    return await redirectWithFlash(home, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(home, {});
}

export interface SaveOpeningBoxInput {
  readonly storeId: string;
  readonly locationId: string;
  readonly itemId: string;
  readonly quantity: string;
  readonly unitCost: string;
  /** The person changed the cost box: only then is the cost written or cleared. */
  readonly costChanged: boolean;
}

const COUNT_PAGE = '/opening-balances/stock-count';
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** One row of the opening count, saved as the person leaves it. No revalidation: the page keeps its place. */
export async function saveOpeningBoxAction(input: SaveOpeningBoxInput): Promise<SaveResult & { total?: string }> {
  const actor = await requireActor();
  const storeId = text(input.storeId);
  try {
    const { unitCost, total } = await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, async (tx: Tx) => {
        const saved = await saveOpeningBox(tx, actor, {
          storeId,
          locationId: text(input.locationId),
          itemId: text(input.itemId),
          quantity: text(input.quantity),
          unitCost: text(input.unitCost),
          costChanged: input.costChanged === true,
        });
        return { unitCost: saved.unitCost, total: await countedStockValue(tx, actor.orgId, storeId) };
      }),
    );
    // A deleted line hands back no cost: the typed one stays in its box for the quantity to come.
    // A deleted line holds no cost either: the typed one stays in its box for the quantity to come.
    return { ok: true, at: Date.now(), ...(text(input.quantity) === '' ? { emptied: [1] } : { set: { 1: unitCost ?? '' } }), total };
  } catch (err) {
    return { ok: false, reason: errorMessage(err) };
  }
}

export async function previewOpeningLockAction(storeId: string): Promise<BlanksAnswer> {
  const actor = await requireActor();
  try {
    const { counted, blanks } = await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) => openingBlanks(tx, actor, { storeId: text(storeId) })),
    );
    return { ok: true, counted, blanks: blanks.map((b) => ({ key: b.key, label: b.name })) };
  } catch (err) {
    return { ok: false, reason: errorMessage(err) };
  }
}

export async function lockOpeningCountAction(storeId: string, confirmed: string[]): Promise<BlanksAnswer> {
  const actor = await requireActor();
  try {
    const result = await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) =>
        lockOpeningCount(tx, actor, { storeId: text(storeId), confirmed: Array.isArray(confirmed) ? confirmed.map(text) : [] }),
      ),
    );
    if (!result.ok) {
      return { ok: false, reason: result.reason, counted: result.counted, blanks: result.blanks.map((b) => ({ key: b.key, label: b.name })) };
    }
  } catch (err) {
    return { ok: false, reason: errorMessage(err) };
  }
  revalidatePath(COUNT_PAGE);
  return { ok: true };
}

export async function unlockOpeningCountAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const storeId = str(formData, 'storeId');
  try {
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) => unlockOpeningCount(tx, actor, { storeId })),
    );
  } catch (err) {
    return await redirectWithFlash(COUNT_PAGE, { store: storeId }, { error: errorMessage(err) });
  }
  revalidatePath(COUNT_PAGE);
  return await redirectWithFlash(COUNT_PAGE, { store: storeId });
}

export async function addOpeningFigureAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) =>
        addOpeningFigure(tx, actor, {
          accountCode: str(formData, 'accountCode'),
          storeId: str(formData, 'storeId'),
          direction: str(formData, 'direction'),
          amount: str(formData, 'amount'),
          entryDate: str(formData, 'entryDate'),
          memo: str(formData, 'memo') || null,
          // R12: the control accounts (2110, 1210, ...) take the party; the domain says which ones require it.
          partyType: str(formData, 'partyType') || null,
          partyId: str(formData, 'partyId') || null,
        }),
      ),
    );
  } catch (err) {
    return await redirectWithFlash('/opening-balances/balance-sheet', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/opening-balances/balance-sheet', {});
}

export async function removeOpeningFigureAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    // T-412 Tier P, organisation-level (the cutover has no store): a wrong PIN charges the ORGANISATION's own bucket.
    await authorizeOrgLevel(actor, 'run_cutover');
    const entryId = str(formData, 'entryId');
    const approval = await verifyAdminApproval(null, { actor, storeId: null, pin: str(formData, 'adminPin'), capability: 'run_cutover' });
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, async (tx: Tx) => {
        await removeOpeningFigure(tx, actor, { entryId });
        await recordApproval(tx, actor, approval, { capability: 'run_cutover', entityType: 'opening_figure', entityId: entryId, storeId: null });
      }),
    );
  } catch (err) {
    return await redirectWithFlash('/opening-balances/balance-sheet', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/opening-balances/balance-sheet', {});
}

/**
 * ⛔ The one irreversible button in the application.
 *
 * It refuses on a residual, and the residual has been on screen the whole time the figures were
 * being entered — so this is never the moment anybody first learns the books do not balance.
 */
export async function postOpeningBalancesAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    // T-412 Tier P, organisation-level (the cutover has no store): a wrong PIN charges the ORGANISATION's own bucket.
    await authorizeOrgLevel(actor, 'run_cutover');
    const approval = await verifyAdminApproval(null, { actor, storeId: null, pin: str(formData, 'adminPin'), capability: 'run_cutover' });
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, async (tx: Tx) => {
        await postOpeningBalances(tx, actor);
        await recordApproval(tx, actor, approval, { capability: 'run_cutover', entityType: 'organization', entityId: actor.orgId, storeId: null });
      }),
    );
  } catch (err) {
    return await redirectWithFlash('/opening-balances/balance-sheet', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/opening-balances/balance-sheet', {}, { posted: '1' });
}

/** T-390 R5: write (or rewrite) the store's generated 1310/1320/1330 draft from the count. A refusal reaches the flash in words. */
export async function valueOpeningStockAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const storeId = str(formData, 'storeId');
  try {
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) => valueOpeningStock(tx, actor, { storeId })),
    );
  } catch (err) {
    return await redirectWithFlash('/opening-balances/balance-sheet', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/opening-balances/balance-sheet', {});
}

/** T-390 R10: value one pending shell at book value. The life arrives as TEXT and goes to the domain as a Number, never parseInt (a fraction must be refused, not truncated). */
export async function valueOpeningAssetAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const life = str(formData, 'remainingLifeMonths');
  try {
    await recordingRefusalsFor(actor.orgId, () =>
      withOrgPrincipal(actor.orgId, (tx: Tx) =>
        valueOpeningAsset(tx, actor, {
          assetId: str(formData, 'assetId'),
          bookValue: str(formData, 'bookValue'),
          // Plain digits only: Number() would accept '1e2' and '0x10'. Anything else goes to the domain as NaN and is refused in words.
          remainingLifeMonths: /^\d+$/.test(life) ? Number(life) : Number.NaN,
          salvageValue: str(formData, 'salvageValue') || '0',
        }),
      ),
    );
  } catch (err) {
    return await redirectWithFlash('/opening-balances/balance-sheet', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/opening-balances/balance-sheet', {});
}
