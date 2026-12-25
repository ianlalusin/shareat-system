/**
 * Production — the document and posting layer. T-176.
 *
 * ⭐ **Draft -> post -> void/edit, and only post moves anything** — the same split T-168's usage
 * document and T-167's transfers already use. `authorize()` is this file's job; the pure math
 * lives in `validate.ts` and `unit-conversion.ts`; the FIFO/ledger primitives are T-161/T-162/
 * T-164's (`consume`, `reverseConsumption`, `postEntry`, `reverseEntry`) — never re-implemented.
 *
 * ## Account routing — reuses the ONE existing table, never a second copy
 *
 * Every leg's account comes from `INVENTORY_ACCOUNT_BY_ITEM_KIND` (`stock/receipt-posting.ts`),
 * exactly as `commissary/transfer.ts` and `stock/usage.ts` already do — an output line's account
 * is whatever ITS OWN item's `kind` maps to, never a hardcoded `1330`. ⚠️ **Spec-defect note,
 * reported per bible §3.4a:** T-176 §3's worked example books a `slice` run's output to `1330`
 * ("prepped/commissary goods"), but §6's own contract requires a sliced product's `kind` to stay
 * `meat_sliced` (the `parent_slab_item_id` CHECK demands it), and `meat_sliced` already maps to
 * `1310` in the existing, shared account table — the same bucket as the slab it came from. No
 * item can carry `kind = 'prepped'` today (`items_kind_check` forbids it, and adding it is
 * outside this task's stated Scope). Reusing the existing map rather than hardcoding `1330` is
 * the standard-and-boring choice (bible §0.2) and keeps ONE account router in the codebase; the
 * practical effect is that a `slice` run's output posts to `1310`, alongside its slab, until a
 * `prepped` kind is deliberately added. See the task report for the two ways to resolve this.
 *
 * ## The value identity and DEF-093's actual fix are in `validate.ts` / `unit-conversion.ts`
 *
 * This file's job is to CALL them, consume/create real layers accordingly, and post the entry
 * that has to balance to what they computed — never to recompute the arithmetic itself.
 */
import { authorize, type Actor } from '@shareat/auth';
import { payrollRepo, productionRepo, stockLayersRepo, journalRepo, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { stockLayers as stockLayersTable } from '@shareat/db/schema';
import { eq, sql as drizzleSql } from 'drizzle-orm';
import { add, compare, decimal, money, subtract, toCentavos, ZERO, type Decimal, type Money } from '@shareat/core/money';
import { parseDecimalInput } from '../shared/money-input';
import { notActiveItemSentence } from '../items/not-active';
import { postEntry, type PostEntryLine } from '../ledger/post-entry';
import { reverseEntry } from '../ledger/reverse-entry';
import { consume, isReceivingRoom, RECEIVING_SENTENCE, reverseConsumption } from '../stock/consume';
import { lineCost } from '../stock/layers';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from '../stock/receipt-posting';
import { WASTAGE_ACCOUNT } from '../stock/consumption-posting';
import { closedStockPeriodSentence } from '../stock/period-guard';
import {
  addQuantity,
  compareQuantity,
  fromThousandths,
  isPositiveQuantity,
  quantity,
  subtractQuantity,
  toThousandths,
  ZERO_QUANTITY,
  type Quantity,
} from '../stock/quantity';
import { convertUnit, divideRoundHalfUp, unitConversionFactor } from './unit-conversion';
import { slicerRefusal, sliceLabourFor } from './slicer-pay';
import { cookLabourFor } from './recipe-labour';
import {
  computeValueIdentity,
  PRODUCTION_QTY_EPS,
  validateConvertLineage,
  validateProductionLines,
  validateSliceCategories,
  type ProductionInputLine,
  type ProductionOutputLine,
} from './validate';
import { recordMovement, withSoldOutBatch } from '../stock/record-movement';

/** §3. "6xxx processing labour" — the spec leaves the exact code to this implementation. 6100
 *  ("Salaries and wages") is the natural target: labour was already expensed there through
 *  payroll, and crediting it here CAPITALISES it into the output's cost, the same mechanism
 *  `commissary/transfer.ts`'s `5175` uses to net a commissary's processing labour to zero. */
export const PROCESSING_LABOUR_ACCOUNT = '6100';
// ⭐ `WASTAGE_ACCOUNT` ('5300') is reused from `stock/consumption-posting.ts` (T-164) rather than
// redeclared — one account router, never a second copy under a different name.

// -----------------------------------------------------------------------------------------
// §7 — the slicer-payment lock. T-635 made it real: a slice record is paid when a POSTED pay run froze it
// (`production_records.paid_by_pay_run_id`); voiding that run lifts it. While it holds, the record cannot be
// edited or voided (the table's own paid-shape CHECK is the backstop), because the slicer was paid for exactly
// what the record said.
// -----------------------------------------------------------------------------------------
export interface SlicerPaymentLockInput {
  readonly orgId: string;
  readonly recordId: string;
}

export async function hasLiveSlicerPaymentCovering(tx: Tx, input: SlicerPaymentLockInput): Promise<boolean> {
  const record = await productionRepo.getProductionRecord(tx, input.recordId);
  if (!record?.paidByPayRunId) return false;
  const run = await payrollRepo.getPayRun(tx, input.orgId, record.paidByPayRunId);
  return run?.status === 'posted';
}

const slicerPaidSentence = (doing: string) =>
  `This slicing record was already paid to the slicer in a pay run, so it cannot be ${doing}. Void that pay run first, then ${doing === 'voided' ? 'void' : 'change'} it.`;

export * from './slicer-pay';
export * from './recipe-labour';

// Recipes (create / edit / retire / restore) live in `recipes.ts` (T-413), re-exported here.
export * from './recipes';

// -----------------------------------------------------------------------------------------
// Drafting a production record — staff-open (`record_stock_movement`), same bar as usage's own
// draft step: the floor worker recording what they cut or cooked does not need a manager present.
// -----------------------------------------------------------------------------------------
export interface DraftLineInput {
  readonly itemId: string;
  readonly quantity: string;
  readonly unit: string;
  /** T-635. An OUTPUT line of a slice record: false = a re-cut or trimming the slicer is not paid for. Default true. */
  readonly isPaid?: boolean;
}

export interface CreateProductionDraftInput {
  readonly orgId: string;
  readonly storeId: string;
  readonly locationId: string;
  readonly kind: 'slice' | 'cook' | 'convert';
  readonly recipeId?: string | null;
  readonly producedOn: string;
  readonly labourCost?: string;
  /** T-635. Who sliced it (a slice record). Required to POST a slice record; must hold the Slicer position at the store on `producedOn`. */
  readonly performedByPersonId?: string | null;
  readonly inputs: readonly DraftLineInput[];
  readonly outputs: readonly DraftLineInput[];
}

// ⚠️ Named `ProductionDraftOutcome`, not `DraftOutcome` — `stock/usage-records.ts` already
// exports a `DraftOutcome` and the domain barrel is `export *`; a same-named type here would be
// a duplicate-export compile error, not a shadow.
export type ProductionDraftOutcome = { readonly ok: true; readonly recordId: string; /** T-650 S1: why a blank slicing labour box stayed 0 (no rate in force, a unit that is not kg or g). */ readonly labourNote?: string } | { readonly ok: false; readonly reason: string };

export async function createProductionDraft(tx: Tx, actor: Actor, input: CreateProductionDraftInput): Promise<ProductionDraftOutcome> {
  await authorize(tx, actor, 'record_stock_movement', { storeId: input.storeId });
  if (await isReceivingRoom(tx, input.locationId)) return { ok: false, reason: RECEIVING_SENTENCE };

  // T-409 R2: a cook starts from a recipe, so its input lines are never typed (checked below, once the recipe is known).
  if (input.kind === 'cook' && !input.recipeId) return { ok: false, reason: 'A cook starts from a recipe. Pick the recipe and say how much was made.' };
  if (input.kind !== 'cook' && input.inputs.length === 0) return { ok: false, reason: 'a production run needs at least one input' };
  if (input.outputs.length === 0) {
    return { ok: false, reason: 'a production run needs at least one output — record a wastage instead' };
  }

  // T-371 R5/R6: every figure is parsed AFTER authorize() and BEFORE the first write, so a refused line can never leave an
  // orphan record behind. `labour_cost` is NOT NULL DEFAULT 0: a blank takes the column default.
  const parsedLabour = parseDecimalInput(input.labourCost, '14,2', 'createProductionDraft.labourCost', 'Labour cost', { blank: 'omit' });
  let labour = parsedLabour;
  let inputs = parseDraftLines(input.inputs, 'createProductionDraft.inputs', 'Input line');
  const outputs = parseDraftLines(input.outputs, 'createProductionDraft.outputs', 'Output line');

  if (input.kind !== 'cook' && input.recipeId) {
    return { ok: false, reason: 'Only a cook uses a recipe. Remove the recipe from this slice or convert.' };
  }
  if (input.kind === 'slice') {
    // T-409 R1: refused at save, before any row, in a sentence naming the item.
    const refusal = await sliceCategoryRefusal(tx, input.orgId, inputs, outputs);
    if (refusal) return { ok: false, reason: refusal };
  } else if (input.kind === 'cook') {
    if (!input.recipeId) return { ok: false, reason: 'A cook starts from a recipe. Pick the recipe and say how much was made.' };
    if (inputs.length > 0) {
      return { ok: false, reason: "A cook's ingredients come from its recipe. Do not send ingredient lines; send the recipe and the quantity made." };
    }
    const recipe = await productionRepo.getRecipe(tx, input.orgId, input.recipeId);
    if (!recipe) return { ok: false, reason: 'That recipe does not exist. Pick a recipe from the list.' };
    if (recipe.status !== 'active') return { ok: false, reason: `The recipe '${recipe.name}' is not active. Pick an active recipe.` };
    const notHere = await recipeStoreRefusal(tx, input.orgId, recipe, input.storeId);
    if (notHere) return { ok: false, reason: notHere };
    const derived = await deriveCookInputs(tx, input.orgId, recipe, outputs);
    if (!derived.ok) return derived;
    inputs = [...derived.inputs];
    // T-650 S2: a BLANK labour box takes the recipe's standard labour per batch x the batches cooked; a typed figure wins; no standard -> 0 as before.
    if (parsedLabour === undefined && recipe.standardLabourCost !== null) {
      const std = cookLabourFor(recipe.standardLabourCost, recipe.outputQuantity, derived.target);
      if (std) labour = std.pay;
    }
  }

  // T-635: who sliced, and which output lines are paid. Refused before the first write.
  if (input.kind === 'slice' && input.performedByPersonId) {
    const notSlicer = await slicerRefusal(tx, input.orgId, input.performedByPersonId, input.storeId, input.producedOn);
    if (notSlicer) return { ok: false, reason: notSlicer };
  }
  if (input.kind !== 'slice' && input.outputs.some((l) => l.isPaid === false)) {
    return { ok: false, reason: 'Only a slicing record has paid and unpaid lines.' };
  }

  // T-650 S1: a slice record with the labour box left BLANK takes the slicer pay computeRecordPay works out for it; a typed figure wins; no rate -> stays 0 and says why.
  // (declared before the cook branch so a cook's standard labour can fill it)
  let labourNote: string | undefined;
  // Audit fix: only when a slicer is NAMED on the record - the condition payroll pays on (performed_by_person_id) - so 6100 never keeps a credit payroll will not match.
  if (input.kind === 'slice' && parsedLabour === undefined && !input.performedByPersonId) {
    labourNote = 'No slicer named: labour not added.';
  } else if (input.kind === 'slice' && parsedLabour === undefined) {
    const names = await resolveItems(tx, input.orgId, outputs.map((l) => l.itemId));
    const auto = await sliceLabourFor(
      tx,
      input.orgId,
      input.producedOn,
      outputs.map((l, i) => ({ itemId: l.itemId, itemName: names.get(l.itemId)?.name ?? 'This item', quantity: String(l.quantity), unit: l.unit, isPaid: input.outputs[i]?.isPaid })),
    );
    if (auto.ok) labour = auto.pay;
    else labourNote = auto.reason;
  }

  const { id: recordId } = await productionRepo.insertProductionRecord(tx, {
    orgId: input.orgId,
    storeId: input.storeId,
    locationId: input.locationId,
    kind: input.kind,
    recipeId: input.recipeId ?? null,
    producedOn: input.producedOn,
    // T-371 R13: a blank labour cost is OMITTED, so the column's own DEFAULT applies.
    labourCost: labour,
    createdBy: actor.personId,
    performedByPersonId: input.kind === 'slice' ? (input.performedByPersonId ?? null) : null,
  });

  await productionRepo.insertProductionRecordLines(tx, recordId, 1, [
    ...inputs.map((l) => ({ direction: 'out' as const, itemId: l.itemId, quantity: l.quantity, unit: l.unit })),
    ...outputs.map((l) => ({ direction: 'in' as const, itemId: l.itemId, quantity: l.quantity, unit: l.unit, isPaid: l.isPaid ?? true })),
  ]);

  return { ok: true, recordId, ...(labourNote === undefined ? {} : { labourNote }) };
}

export const COOKBOOK_NOT_PRODUCED_SENTENCE = 'A cookbook recipe is not produced into stock; a dish that uses it takes its ingredients when sold.';
const COOK_INGREDIENTS_MISMATCH_PREFIX = 'The ingredients on this cook record do not match';
const COOK_WITHOUT_RECIPE_SENTENCE = 'This cook record has no recipe. Void it and record it again from a recipe.';

/** T-409 R1: resolves the lines' items once and runs the slice category rule; the refusal sentence, or null when fine. */
async function sliceCategoryRefusal(
  tx: Tx,
  orgId: string,
  inputs: readonly { itemId: string }[],
  outputs: readonly { itemId: string }[],
): Promise<string | null> {
  const items = await resolveItems(tx, orgId, [...new Set([...inputs, ...outputs].map((l) => l.itemId))]);
  const line = (l: { itemId: string }) => {
    const item = items.get(l.itemId);
    return { itemId: l.itemId, quantity: '1', unit: 'kg', resolved: item !== undefined, isActive: true, category: item?.kind ?? null, name: item?.name ?? null };
  };
  const checked = validateSliceCategories(inputs.map(line), outputs.map(line));
  return checked.ok ? null : checked.reason;
}

/**
 * T-409 R2/R3: a cook's inputs are the recipe scaled to the quantity made (T-176's `scaleRecipeToTarget`, the DEF-093
 * fix, in each ingredient's own base unit). Exactly one output line, and it is the recipe's own item. Never reads typed
 * input lines, so nothing can disagree with the recipe.
 */
async function deriveCookInputs(
  tx: Tx,
  orgId: string,
  recipe: { readonly id: string; readonly name: string; readonly outputItemId: string | null; readonly outputQuantity: string; readonly purpose: string },
  outputs: readonly { itemId: string; quantity: Quantity; unit: string }[],
): Promise<{ ok: true; inputs: { itemId: string; quantity: Quantity; unit: string }[]; target: Quantity } | { ok: false; reason: string }> {
  // T-650 S3: a cookbook recipe is a way of cooking a dish, not a production into stock. Refused at save AND at post (this runs for both).
  if (recipe.purpose === 'kitchen' || recipe.outputItemId === null) return { ok: false, reason: COOKBOOK_NOT_PRODUCED_SENTENCE };
  if (outputs.length !== 1) {
    return { ok: false, reason: `A cook has exactly one output: what the recipe '${recipe.name}' makes.` };
  }
  const out = outputs[0]!;
  if (out.itemId !== recipe.outputItemId) {
    return { ok: false, reason: `This cook must make what the recipe '${recipe.name}' makes. Pick the recipe for the dish you cooked.` };
  }
  const recipeLines = await productionRepo.listRecipeLines(tx, recipe.id);
  const items = await resolveItems(tx, orgId, [out.itemId, ...recipeLines.map((l) => l.itemId)]);
  const outItem = items.get(out.itemId);
  if (!outItem) return { ok: false, reason: `The output item of the recipe '${recipe.name}' does not exist.` };
  const target = convertUnit(out.quantity, out.unit, outItem.baseUnit);
  if (target === null) {
    return { ok: false, reason: `"${out.unit}" cannot be converted to "${outItem.baseUnit}", the unit the recipe '${recipe.name}' makes. Enter the quantity in ${outItem.baseUnit}.` };
  }
  const scaledLines = [];
  for (const l of recipeLines) {
    const item = items.get(l.itemId);
    if (!item) return { ok: false, reason: `Ingredient ${l.itemId} of the recipe '${recipe.name}' does not exist.` };
    scaledLines.push({ itemId: l.itemId, quantity: l.quantity, unit: l.unit, itemBaseUnit: item.baseUnit });
  }
  const scaled = scaleRecipeToTarget({ recipeLines: scaledLines, recipeOutputQuantity: recipe.outputQuantity, targetOutputQuantity: target });
  if (!scaled.ok) return { ok: false, reason: `${scaled.reason} (recipe '${recipe.name}')` };
  for (const l of scaled.lines) {
    if (!isPositiveQuantity(quantity(l.quantity))) {
      return { ok: false, reason: `At this quantity, ${items.get(l.itemId)?.name ?? l.itemId} comes to less than 0.001 ${l.unit}. Make a larger batch.` };
    }
  }
  return { ok: true, inputs: scaled.lines.map((l) => ({ itemId: l.itemId, quantity: quantity(l.quantity), unit: l.unit })), target };
}

/** T-650 S2: "Only Lipa make House sauce." - a recipe listed for stores can be made only at them. Null when the store may make it (or the recipe has no list). */
export async function recipeStoreRefusal(tx: Tx, orgId: string, recipe: { readonly id: string; readonly name: string }, storeId: string): Promise<string | null> {
  const allowed = await productionRepo.listRecipeStores(tx, orgId, recipe.id);
  if (allowed.length === 0 || allowed.some((s) => s.storeId === storeId)) return null;
  const names = allowed.map((s) => s.storeName);
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return `Only ${who} make ${recipe.name}.`;
}

/** Loads a cook record's recipe (any status: a recipe retired after the draft must not strand it) or the R3 sentence. */
async function cookRecipeOrRefusal(
  tx: Tx,
  record: { readonly orgId: string; readonly recipeId: string | null },
): Promise<{ ok: true; recipe: NonNullable<Awaited<ReturnType<typeof productionRepo.getRecipe>>> } | { ok: false; reason: string }> {
  if (!record.recipeId) return { ok: false, reason: COOK_WITHOUT_RECIPE_SENTENCE };
  const recipe = await productionRepo.getRecipe(tx, record.orgId, record.recipeId);
  if (!recipe) return { ok: false, reason: COOK_WITHOUT_RECIPE_SENTENCE };
  return { ok: true, recipe };
}

/** T-409 R3 at post: the stored inputs must equal the recipe scaled to the stored output (item set AND quantity). */
async function cookPostRefusal(
  tx: Tx,
  record: { readonly orgId: string; readonly recipeId: string | null },
  inputs: readonly { itemId: string; quantity: Quantity; unit: string }[],
  outputs: readonly { itemId: string; quantity: Quantity; unit: string }[],
): Promise<string | null> {
  const found = await cookRecipeOrRefusal(tx, record);
  if (!found.ok) return found.reason;
  const derived = await deriveCookInputs(tx, record.orgId, found.recipe, outputs);
  if (!derived.ok) return derived.reason;
  const key = (l: { itemId: string; quantity: Quantity; unit: string }) => `${l.itemId}|${l.quantity}|${l.unit.trim()}`;
  const want = derived.inputs.map(key).sort();
  const have = inputs.map(key).sort();
  if (want.length !== have.length || want.some((k, i) => k !== have[i])) {
    return `${COOK_INGREDIENTS_MISMATCH_PREFIX} the recipe '${found.recipe.name}' for the quantity made. Void it and record it again from the recipe.`;
  }
  return null;
}

/** T-371: one draft/edit line set, each `quantity` parsed into `production_record_lines.quantity`'s (14,3) brand. The column
 *  is NOT NULL with no default, so a blank is refused in words. `rawPath` is e.g. `createProductionDraft.inputs`. */
function parseDraftLines(
  lines: readonly DraftLineInput[],
  rawPath: string,
  humanNoun: string,
): { itemId: string; quantity: Quantity; unit: string; isPaid?: boolean }[] {
  return lines.map((l, i) => ({
    itemId: l.itemId,
    quantity: parseDecimalInput(l.quantity, '14,3', `${rawPath}[${i}].quantity`, `${humanNoun} ${i + 1} quantity`, { blank: 'refuse' }),
    unit: l.unit,
    ...(l.isPaid === undefined ? {} : { isPaid: l.isPaid }),
  }));
}

/**
 * Scales a recipe to `targetOutputQuantity`, converting every ingredient's recipe-line unit into
 * the ITEM's OWN base unit via `unit-conversion.ts` — the exact call DEF-093 names as missing in
 * v1 (`resolveUnitConversion(line.unit, line.unit)`, an identity that can never convert).
 */
export interface ScaleRecipeInput {
  readonly recipeLines: readonly { itemId: string; quantity: string; unit: string; itemBaseUnit: string }[];
  readonly recipeOutputQuantity: string;
  readonly targetOutputQuantity: string;
}
export type ScaleRecipeOutcome =
  | { readonly ok: true; readonly lines: readonly { itemId: string; quantity: string; unit: string }[] }
  | { readonly ok: false; readonly reason: string };

export function scaleRecipeToTarget(input: ScaleRecipeInput): ScaleRecipeOutcome {
  const recipeOut = quantity(input.recipeOutputQuantity);
  const target = quantity(input.targetOutputQuantity);
  // /code-review finding — only `target` was ever validated; a zero (or negative)
  // recipeOutputQuantity hit `d === 0n` in scaleQuantity and returned silent zeros for every
  // line instead of refusing (the DEF-412 "out of scope" note names this exact gap).
  if (!isPositiveQuantity(recipeOut)) {
    return { ok: false, reason: 'the recipe output quantity must be greater than zero' };
  }
  if (!isPositiveQuantity(target)) return { ok: false, reason: 'the target output quantity must be greater than zero' };

  const lines: { itemId: string; quantity: string; unit: string }[] = [];
  for (const line of input.recipeLines) {
    // /code-review regression — converting to the base unit BEFORE scaling (the earlier fix)
    // rounds `convertUnit`'s own result to 3dp, and then scaling rounds AGAIN: two roundings,
    // not one. That is fine coarse-to-fine (kg line, g base — the extra headroom absorbs it) but
    // loses precision fine-to-coarse (g line, kg base: 1.500 g -> kg rounds to 0.002 kg before
    // scaling ever runs, baking in an error `unit-conversion.ts`'s "round once, at the end" rule
    // forbids). Fixed by folding the RAW conversion ratio into the SAME division the scale uses —
    // `unitConversionFactor` returns it unrounded, `divideRoundHalfUp` runs exactly once. A
    // pairing that cannot convert still BLOCKS (DEF-093).
    const factor = unitConversionFactor(line.unit, line.itemBaseUnit);
    if (factor === null) {
      return {
        ok: false,
        reason: `recipe line for item ${line.itemId} is in "${line.unit}", which cannot be converted to its base unit "${line.itemBaseUnit}"`,
      };
    }
    const scaled = scaleQuantity(quantity(line.quantity), target, recipeOut, factor);
    lines.push({ itemId: line.itemId, quantity: scaled, unit: line.itemBaseUnit });
  }
  return { ok: true, lines };
}

function scaleQuantity(
  value: Quantity,
  numeratorQty: Quantity,
  denominatorQty: Quantity,
  unitFactor: { num: bigint; den: bigint },
): Quantity {
  // value * numeratorQty / denominatorQty * unitFactor, exact to 3dp, rounded half-up ONCE at the
  // end via unit-conversion.ts's shared `divideRoundHalfUp` (T-339) — folding the unit-conversion
  // ratio into this same division is what keeps it to one rounding instead of two.
  const v = toThousandths(value);
  const n = toThousandths(numeratorQty);
  const d = toThousandths(denominatorQty);
  if (d === 0n) return ZERO_QUANTITY;
  return fromThousandths(divideRoundHalfUp(v * n * unitFactor.num, d * unitFactor.den));
}

// -----------------------------------------------------------------------------------------
// Posting — the engine both the initial post and an edit's re-post share.
// -----------------------------------------------------------------------------------------
interface ResolvedItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly baseUnit: string;
  readonly status: string;
  readonly parentSlabItemId: string | null;
}

async function resolveItems(tx: Tx, orgId: string, ids: readonly string[]): Promise<Map<string, ResolvedItem>> {
  const rows = await productionRepo.getItemsForProduction(tx, orgId, ids);
  return new Map(rows.map((r) => [r.id, r]));
}

interface PostEngineLine {
  readonly lineRowId?: string;
  readonly itemId: string;
  readonly quantity: Quantity;
  readonly unit: string;
}

export interface PostEngineResult {
  readonly ok: true;
  readonly journalEntryId: string | null;
  readonly warnings: readonly string[];
  readonly inputMovements: readonly { itemId: string; movementId: string; quantity: Quantity; unit: string }[];
  readonly outputMovements: readonly { itemId: string; movementId: string; quantity: Quantity; unit: string }[];
}
export type PostEngineOutcome = PostEngineResult | { readonly ok: false; readonly reason: string };

/**
 * Runs the whole conversion: validate, consume inputs, create/route output layers, post the one
 * journal entry (never for `convert` — invariant 5), and hand back the movement ids the caller
 * writes onto `production_record_lines`.
 */
async function runProductionPostingUnbatched(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    locationId: string;
    kind: 'slice' | 'cook' | 'convert';
    recordId: string;
    producedOn: string;
    labourCost: Money;
    inputs: readonly PostEngineLine[];
    outputs: readonly PostEngineLine[];
    postedBy: string;
    idempotencySuffix: string;
  },
): Promise<PostEngineOutcome> {
  const allIds = [...new Set([...input.inputs.map((l) => l.itemId), ...input.outputs.map((l) => l.itemId)])];
  const items = await resolveItems(tx, input.orgId, allIds);

  const inputLines: ProductionInputLine[] = input.inputs.map((l) => {
    const item = items.get(l.itemId);
    return {
      itemId: l.itemId,
      quantity: l.quantity,
      unit: l.unit,
      resolved: item !== undefined,
      isActive: item?.status === 'active',
      parentSlabItemId: item?.parentSlabItemId ?? null,
      category: item?.kind ?? null,
      name: item?.name ?? null,
    };
  });
  const outputLines: ProductionOutputLine[] = input.outputs.map((l) => {
    const item = items.get(l.itemId);
    return {
      itemId: l.itemId,
      quantity: l.quantity,
      unit: l.unit,
      resolved: item !== undefined,
      isActive: item?.status === 'active',
      parentSlabItemId: item?.parentSlabItemId ?? null,
      category: item?.kind ?? null,
      name: item?.name ?? null,
    };
  });

  const validated = validateProductionLines({ kind: input.kind, inputs: inputLines, outputs: outputLines });
  if (!validated.ok) return validated;
  const warnings = [...validated.warnings];

  // ⭐ DEF-093's fix, applied at the POSTING boundary too: every line's ENTERED quantity/unit is
  // converted to its OWN ITEM's base unit here, once — `consume`/`recordMovement`/`createLayer`
  // all store quantities in the item's base unit with no unit column of their own (the same
  // convention `deliveries/receive.ts` already uses for a supplier's purchase unit). A line whose
  // unit does not convert already failed `validateProductionLines` above, so every conversion
  // here is expected to succeed — the assertion catches the codebase disagreeing with itself.
  const toBaseUnit = (lines: readonly PostEngineLine[]): PostEngineLine[] =>
    lines.map((l) => {
      const item = items.get(l.itemId)!;
      const converted = convertUnit(l.quantity, l.unit, item.baseUnit);
      if (converted === null) {
        throw new Error(`production posting: "${l.unit}" for item ${l.itemId} does not convert to its base unit "${item.baseUnit}" — validateProductionLines should have refused this already`);
      }
      return { ...l, quantity: converted, unit: item.baseUnit };
    });
  const baseInputs = toBaseUnit(input.inputs);
  const baseOutputs = toBaseUnit(input.outputs);

  if (input.kind === 'convert') {
    if (input.inputs.length !== 1 || input.outputs.length !== 1) {
      return { ok: false, reason: 'a convert moves exactly one source into exactly one target' };
    }
    const source = items.get(input.inputs[0]!.itemId);
    const target = items.get(input.outputs[0]!.itemId);
    const lineage = validateConvertLineage({
      sourceItemId: source?.id ?? null,
      targetItemId: target?.id ?? null,
      sourceParentSlabItemId: source?.parentSlabItemId ?? null,
      targetParentSlabItemId: target?.parentSlabItemId ?? null,
    });
    if (!lineage.ok) return lineage;
  } else {
    // §10.4 SOFT lineage-mismatch check for slice/cook: an output naming a slab different from
    // any input's is normal business (trimmings pooling) — warn, never block.
    //
    // ⚠️ An input's "own slab" is either ITS OWN id (when the input IS a slab — the ordinary
    // `slice` case: cutting straight off `meat_slab`) or its `parentSlabItemId` (when the input
    // is itself already a sliced/trimmed item being re-processed). Comparing only
    // `parentSlabItemId` would leave this warning permanently unreachable for the most common
    // shape — a slab has no `parentSlabItemId` of its own (the CHECK forbids it).
    const inputSlabs = new Set(
      inputLines.flatMap((l) => [l.category === 'meat_slab' ? l.itemId : null, l.parentSlabItemId]).filter((v): v is string => !!v),
    );
    for (const out of outputLines) {
      if (out.parentSlabItemId && inputSlabs.size > 0 && !inputSlabs.has(out.parentSlabItemId)) {
        warnings.push(`output ${out.itemId}'s source slab differs from this run's input — trimmings pooling across primals`);
      }
    }
  }

  // ---- Consume every input, oldest layers first (T-161/T-162's own primitive). ----------------
  const inputMovements: { itemId: string; movementId: string; quantity: Quantity; unit: string }[] = [];
  const costByAccount = new Map<string, Money>();
  let totalInputCost: Money = ZERO;
  let sourceQuantity: Quantity = ZERO_QUANTITY;

  for (const line of baseInputs) {
    const item = items.get(line.itemId)!;
    const account = INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind];
    if (!account) {
      if (inputMovements.length > 0) {
        throw new Error(`production posting: item kind "${item.kind}" has no inventory account, refused after stock was written`);
      }
      return { ok: false, reason: `item kind "${item.kind}" has no inventory account in COA-ALIGNMENT §4.1` };
    }
    // ⭐ §10.2 / invariant 17/18. `PRODUCTION_QTY_EPS` is a SCALE tolerance: cutting 10.005 from
    // 10.000 actually on the shelf is two scales disagreeing by five grams, not a real shortfall.
    // `consume()`/`planConsumption` have no tolerance of their own (an exact refusal is correct
    // for every OTHER caller) — production is the one caller that must CLAMP the request down to
    // what is actually there before asking, rather than asking `consume()` to bend its own rule.
    const openLayers = await stockLayersRepo.openLayersForUpdate(tx, line.itemId, input.storeId);
    const available = openLayers.reduce(
      (sum, l) => addQuantity(sum, quantity(l.remainingQuantity)),
      ZERO_QUANTITY,
    );
    let consumeQty = line.quantity;
    if (compareQuantity(line.quantity, available) > 0) {
      const shortfall = subtractQuantity(line.quantity, available);
      if (compareQuantity(shortfall, PRODUCTION_QTY_EPS) <= 0) {
        // Within tolerance — take exactly what is there, never invent the missing grams.
        consumeQty = available;
      }
      // Past tolerance: leave `consumeQty` as requested so `consume()` below refuses it with its
      // own real "only X available" message — a genuine shortfall, not scale noise.
    }

    const result = await consume(tx, {
      orgId: input.orgId,
      storeId: input.storeId,
      locationId: input.locationId,
      itemId: line.itemId,
      quantity: consumeQty,
      movedAt: new Date(`${input.producedOn}T00:00:00Z`),
      kind: 'production_out',
      sourceType: `production_${input.idempotencySuffix}`,
      // ⭐ DEF-140's own lesson: `source_id` is a plain uuid column, never a composite string.
      // Prefer the LINE's own id (so two lines touching one (item, location) never collide on
      // `stock_movements_source_pair_key`); fall back to the record id only when no line row
      // exists yet (a fresh edit-revision's lines are inserted with their movement already known
      // — see `editPostedProduction`).
      sourceId: line.lineRowId ?? input.recordId,
      createdBy: input.postedBy,
    });
    if (!result.ok) {
      if (inputMovements.length > 0) {
        throw new Error(`production posting: refused after stock was written — ${result.reason}`);
      }
      return result;
    }
    inputMovements.push({ itemId: line.itemId, movementId: result.movementId, quantity: consumeQty, unit: line.unit });
    totalInputCost = add(totalInputCost, result.totalCost);
    sourceQuantity = addQuantity(sourceQuantity, consumeQty);
    costByAccount.set(account, add(costByAccount.get(account) ?? ZERO, result.totalCost));
  }

  let outputQuantity: Quantity = ZERO_QUANTITY;
  for (const line of baseOutputs) outputQuantity = addQuantity(outputQuantity, line.quantity);

  // ---- `convert` — a pure count move. No journal entry, no value math (invariant 5). ----------
  if (input.kind === 'convert') {
    // The target layer carries the SAME per-unit rate the source carried — a re-cut changes the
    // count, never the value (zero GL impact, §4).
    const rate = compareQuantity(sourceQuantity, ZERO_QUANTITY) > 0 ? divideMoneyByQty(totalInputCost, sourceQuantity) : ZERO_RATE;
    const outputMovements: { itemId: string; movementId: string; quantity: Quantity; unit: string }[] = [];
    for (const line of baseOutputs) {
      const movement = await recordMovement(tx, {
        orgId: input.orgId,
        storeId: input.storeId,
        locationId: input.locationId,
        itemId: line.itemId,
        movedAt: new Date(`${input.producedOn}T00:00:00Z`),
        quantity: line.quantity,
        kind: 'production_in',
        sourceType: `production_${input.idempotencySuffix}`,
        sourceId: line.lineRowId ?? input.recordId,
        createdBy: input.postedBy,
      });
      await stockLayersRepo.createLayer(tx, {
        orgId: input.orgId,
        storeId: input.storeId,
        itemId: line.itemId,
        receivedAt: new Date(`${input.producedOn}T00:00:00Z`),
        quantity: line.quantity,
        unitCost: rate,
        source: 'production',
        sourceId: input.recordId,
        movementId: movement.id,
      });
      outputMovements.push({ itemId: line.itemId, movementId: movement.id, quantity: line.quantity, unit: line.unit });
    }
    return { ok: true, journalEntryId: null, warnings, inputMovements, outputMovements };
  }

  // ---- `slice` / `cook` — the value identity, the yield gap, one journal entry. ----------------
  const identity = computeValueIdentity({
    inputCost: totalInputCost,
    labourCost: input.labourCost,
    sourceQuantity,
    outputQuantity,
  });

  // Per-output-line value, proportional to quantity, LAST line absorbs the rounding remainder so
  // the sum ties to `identity.outputTotalValue` to the centavo (invariant 2) — the same
  // "round per line, never the total" discipline `stock/layers.ts` already uses.
  const outputRate =
    compareQuantity(outputQuantity, ZERO_QUANTITY) > 0
      ? divideMoneyByQty(identity.outputTotalValue, outputQuantity)
      : ZERO_RATE;

  const outputMovements: { itemId: string; movementId: string; quantity: Quantity; unit: string }[] = [];
  const debitByAccount = new Map<string, Money>();
  let allocated: Money = ZERO;

  for (let i = 0; i < baseOutputs.length; i++) {
    const line = baseOutputs[i]!;
    const item = items.get(line.itemId)!;
    const account = INVENTORY_ACCOUNT_BY_ITEM_KIND[item.kind];
    if (!account) {
      throw new Error(`production posting: output item kind "${item.kind}" has no inventory account, refused after stock was written`);
    }
    const isLast = i === baseOutputs.length - 1;
    const lineValue = isLast ? subtract(identity.outputTotalValue, allocated) : lineCost(line.quantity, outputRate);
    allocated = add(allocated, lineValue);

    const movement = await recordMovement(tx, {
      orgId: input.orgId,
      storeId: input.storeId,
      locationId: input.locationId,
      itemId: line.itemId,
      movedAt: new Date(`${input.producedOn}T00:00:00Z`),
      quantity: line.quantity,
      kind: 'production_in',
      sourceType: `production_${input.idempotencySuffix}`,
      sourceId: line.lineRowId ?? input.recordId,
      createdBy: input.postedBy,
    });
    // ⭐ Layered at THIS line's own rate (value / quantity) — never the blanket `outputRate`
    // directly, so the layer's own (quantity x unitCost) matches the entry's line to the centavo.
    const layerUnitCost = compareQuantity(line.quantity, ZERO_QUANTITY) > 0 ? divideMoneyByQty(lineValue, line.quantity) : ZERO_RATE;
    await stockLayersRepo.createLayer(tx, {
      orgId: input.orgId,
      storeId: input.storeId,
      itemId: line.itemId,
      receivedAt: new Date(`${input.producedOn}T00:00:00Z`),
      quantity: line.quantity,
      unitCost: layerUnitCost,
      source: 'production',
      sourceId: input.recordId,
      movementId: movement.id,
    });
    outputMovements.push({ itemId: line.itemId, movementId: movement.id, quantity: line.quantity, unit: line.unit });
    debitByAccount.set(account, add(debitByAccount.get(account) ?? ZERO, lineValue));
  }

  const lines: PostEntryLine[] = [];
  for (const [account, value] of debitByAccount) {
    if (compare(value, ZERO) > 0) lines.push({ accountCode: account, storeId: input.storeId, debit: value });
  }
  if (compare(identity.yieldLossValue, ZERO) > 0) {
    lines.push({ accountCode: WASTAGE_ACCOUNT, storeId: input.storeId, debit: identity.yieldLossValue });
  }
  for (const [account, cost] of costByAccount) {
    if (compare(cost, ZERO) > 0) lines.push({ accountCode: account, storeId: input.storeId, credit: cost });
  }
  if (compare(input.labourCost, ZERO) > 0) {
    lines.push({ accountCode: PROCESSING_LABOUR_ACCOUNT, storeId: input.storeId, credit: input.labourCost });
  }

  const posted = await postEntry(tx, {
    orgId: input.orgId,
    entryDate: input.producedOn,
    sourceType: `production_${input.idempotencySuffix}`,
    sourceId: input.recordId,
    idempotencyKey: `production:${input.recordId}:${input.idempotencySuffix}`,
    memo: input.kind === 'cook' ? 'Production — recipe batch' : 'Production — slicing run',
    postedBy: input.postedBy,
    lines,
  });

  return { ok: true, journalEntryId: posted.entryId, warnings, inputMovements, outputMovements };
}

/** A zero `stock_layers.unit_cost`: numeric(14,4), minted rather than spelled `'0.0000'`. */
const ZERO_RATE = decimal(0n, '14,4');

/** Money / Quantity -> a numeric(14,4) rate string, half-up. Uses the real exported
 *  `toCentavos`/`toThousandths` — no private bigint mirrors. T-371: the result is minted by `decimal()` from the scaled
 *  bigint (the same digits the old hand formatting produced), so the (14,4) column gets a branded value. */
function divideMoneyByQty(total: Money, qty: Quantity): Decimal<'14,4'> {
  // rate = total/qty. We want the result as an integer count of TEN-THOUSANDTHS (numeric(14,4)):
  //   rate * 10^4 = (cents/10^2) / (thousandths/10^3) * 10^4 = cents * 10^5 / thousandths.
  const cents = toCentavos(total);
  const thousandths = toThousandths(qty);
  if (thousandths === 0n) return ZERO_RATE;
  const scaled = cents * 100_000n;
  const denom = thousandths;
  const rounded = (scaled + denom / 2n) / denom;
  return decimal(rounded, '14,4');
}

// -----------------------------------------------------------------------------------------
// Post — manager+ (`post_production`).
// -----------------------------------------------------------------------------------------
// ⚠️ `ProductionPostOutcome`, not `PostOutcome` — same duplicate-export reason as
// `ProductionDraftOutcome` above (`stock/usage-records.ts` already owns `PostOutcome`).
export type ProductionPostOutcome =
  | { readonly ok: true; readonly journalEntryId: string | null; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export async function postProduction(tx: Tx, actor: Actor, input: { recordId: string }): Promise<ProductionPostOutcome> {
  const record = await productionRepo.getProductionRecord(tx, input.recordId);
  if (!record) return { ok: false, reason: `production record ${input.recordId} does not exist` };
  // T-635: a slicer posts a slice record that names themselves with the same capability that let them record it; the check on their work is
  // the confirmation by someone else. Anyone else posts under `post_production`, as before.
  if (record.kind === 'slice' && record.performedByPersonId === actor.personId) {
    await authorize(tx, actor, 'record_stock_movement', { storeId: record.storeId });
  } else {
    await authorize(tx, actor, 'post_production', { storeId: record.storeId, orgId: record.orgId });
  }
  const closedPost = await closedStockPeriodSentence(tx, record.orgId, record.producedOn, 'produced');
  if (closedPost) return { ok: false, reason: closedPost };

  if (record.status !== 'draft') return { ok: false, reason: `production record ${input.recordId} is ${record.status}, not draft` };
  if (await isReceivingRoom(tx, record.locationId)) return { ok: false, reason: RECEIVING_SENTENCE };

  // T-635: a slice record has to say who sliced it, and that person has to hold Slicer at this store on the day.
  if (record.kind === 'slice') {
    if (!record.performedByPersonId) return { ok: false, reason: 'Say who sliced this before posting it. Pick the slicer on the record and save.' };
    const notSlicer = await slicerRefusal(tx, record.orgId, record.performedByPersonId, record.storeId, record.producedOn);
    if (notSlicer) return { ok: false, reason: notSlicer };
  }

  const rows = await productionRepo.listProductionRecordLines(tx, record.id, { revision: 1 });
  const inputRows = rows.filter((r) => r.direction === 'out');
  const outputRows = rows.filter((r) => r.direction === 'in');
  const inputs = inputRows.map((r) => ({ lineRowId: r.id, itemId: r.itemId, quantity: quantity(r.quantity), unit: r.unit }));
  const outputs = outputRows.map((r) => ({ lineRowId: r.id, itemId: r.itemId, quantity: quantity(r.quantity), unit: r.unit }));

  if (record.kind === 'cook') {
    const refusal = await cookPostRefusal(tx, record, inputs, outputs);
    if (refusal) return { ok: false, reason: refusal };
    // T-650 S2: a recipe limited to some stores after the draft was saved still cannot be posted at another store.
    const found = await cookRecipeOrRefusal(tx, record);
    if (found.ok) {
      const notHere = await recipeStoreRefusal(tx, record.orgId, found.recipe, record.storeId);
      if (notHere) return { ok: false, reason: notHere };
    }
  }

  // T-650 S1: the labour figure was fixed when the draft was saved (blank -> slicer pay; typed -> as typed). Post never re-decides it, so a TYPED 0.00 stays 0.00.
  const postLabour = money(record.labourCost);
  const result = await runProductionPosting(tx, {
    orgId: record.orgId,
    storeId: record.storeId,
    locationId: record.locationId,
    kind: record.kind,
    recordId: record.id,
    producedOn: record.producedOn,
    // T-371 R4: a database value that is re-written is re-minted, never cast.
    labourCost: postLabour,
    inputs,
    outputs,
    postedBy: actor.personId,
    idempotencySuffix: 'post',
  });
  if (!result.ok) return result;

  // ⚠️ Matched by POSITION, never by (itemId, quantity) — two lines can legitimately share both
  // (e.g. two identical output lines), and a value-match would silently mis-assign the second.
  // `runProductionPosting` returns movements in the same order its `inputs`/`outputs` were given.
  for (let i = 0; i < result.inputMovements.length; i++) {
    await productionRepo.setLineMovement(tx, inputRows[i]!.id, result.inputMovements[i]!.movementId);
  }
  for (let i = 0; i < result.outputMovements.length; i++) {
    await productionRepo.setLineMovement(tx, outputRows[i]!.id, result.outputMovements[i]!.movementId);
  }
  await productionRepo.markProductionPosted(tx, record.id, result.journalEntryId, actor.personId, result.warnings);

  return { ok: true, journalEntryId: result.journalEntryId, warnings: result.warnings };
}

// -----------------------------------------------------------------------------------------
// Edit a POSTED record in place — manager+ (`edit_posted_production`). Excluded for `convert`
// (invariant 8) — void and re-create instead.
// -----------------------------------------------------------------------------------------
export interface EditProductionInput {
  readonly recordId: string;
  /** T-635. Names (or changes) the slicer of a slice record, e.g. one posted before slicer pay existed. Omit to leave it. An edit clears the confirmation either way. */
  readonly performedByPersonId?: string | null;
  readonly inputs: readonly DraftLineInput[];
  readonly outputs: readonly DraftLineInput[];
  readonly labourCost?: string;
}
export type EditOutcome =
  | { readonly ok: true; readonly revision: number; readonly journalEntryId: string | null }
  | { readonly ok: false; readonly reason: string };

async function editPostedProductionUnbatched(tx: Tx, actor: Actor, input: EditProductionInput): Promise<EditOutcome> {
  const record = await productionRepo.getProductionRecord(tx, input.recordId);
  if (!record) return { ok: false, reason: `production record ${input.recordId} does not exist` };
  await authorize(tx, actor, 'edit_posted_production', { storeId: record.storeId, orgId: record.orgId });
  const closedEdit = await closedStockPeriodSentence(tx, record.orgId, record.producedOn, 'changed');
  if (closedEdit) return { ok: false, reason: closedEdit };

  if (record.status !== 'posted') return { ok: false, reason: `production record ${input.recordId} is ${record.status}, not posted` };
  if (record.kind === 'convert') {
    // Invariant 8's own exclusion, and test 9's "editing a convert is refused".
    return { ok: false, reason: 'a convert record cannot be edited — void it and record a new one' };
  }

  if (await hasLiveSlicerPaymentCovering(tx, { orgId: record.orgId, recordId: record.id })) {
    return { ok: false, reason: slicerPaidSentence('edited') };
  }

  // T-371 R5/R6: parsed AFTER authorize() and BEFORE any leg is reversed or written. A blank labour cost leaves it
  // unchanged (the column has a default); the stored value is re-minted, never cast (R4).
  const editLabour = parseDecimalInput(input.labourCost, '14,2', 'editPostedProduction.labourCost', 'Labour cost', { blank: 'omit' });
  let labourCost = editLabour ?? money(record.labourCost);
  let editInputs = parseDraftLines(input.inputs, 'editPostedProduction.inputs', 'Input line');
  const editOutputs = parseDraftLines(input.outputs, 'editPostedProduction.outputs', 'Output line');

  // T-409: both rules refuse HERE, before a single leg is reversed - after that point a refusal could only throw.
  if (record.kind === 'slice') {
    const refusal = await sliceCategoryRefusal(tx, record.orgId, editInputs, editOutputs);
    if (refusal) return { ok: false, reason: refusal };
    if (input.performedByPersonId) {
      const notSlicer = await slicerRefusal(tx, record.orgId, input.performedByPersonId, record.storeId, record.producedOn);
      if (notSlicer) return { ok: false, reason: notSlicer };
    }
  } else if (record.kind === 'cook') {
    const found = await cookRecipeOrRefusal(tx, record);
    if (!found.ok) return found;
    if (editInputs.length > 0) {
      return { ok: false, reason: "A cook's ingredients come from its recipe. Send only the new quantity made; the ingredients are worked out for you." };
    }
    // T-413 E3: the stored (unreversed) lines must still be what the recipe makes today. A mismatch means the recipe was
    // edited after this cook was posted; re-deriving from the new ratios would silently rewrite history.
    const stored = await productionRepo.listProductionRecordLines(tx, record.id, { revision: record.revision, unreversedOnly: true });
    const asLine = (l: { itemId: string; quantity: string; unit: string }) => ({ itemId: l.itemId, quantity: quantity(l.quantity), unit: l.unit });
    const storedRefusal = await cookPostRefusal(
      tx,
      record,
      stored.filter((l) => l.direction === 'out').map(asLine),
      stored.filter((l) => l.direction === 'in').map(asLine),
    );
    if (storedRefusal !== null) {
      return {
        ok: false,
        reason: storedRefusal.startsWith(COOK_INGREDIENTS_MISMATCH_PREFIX)
          ? `The recipe '${found.recipe.name}' changed after this cook was posted. Void it and record it again.`
          : storedRefusal,
      };
    }
    const derived = await deriveCookInputs(tx, record.orgId, found.recipe, editOutputs);
    if (!derived.ok) return derived;
    editInputs = [...derived.inputs];
    // T-650 S2 (audit): history stays editable - recipeStoreRefusal is deliberately NOT applied here, so a cook made at a store the recipe is no longer limited to can still be corrected.
    // A blank labour box re-takes the recipe standard for the NEW quantity, but ONLY when the stored labour is the standard of the OLD quantity (same rule as slice edits); a typed figure wins.
    if (editLabour === undefined && found.recipe.standardLabourCost !== null) {
      const oldDerived = await deriveCookInputs(tx, record.orgId, found.recipe, stored.filter((l) => l.direction === 'in').map(asLine));
      const oldStd = oldDerived.ok ? cookLabourFor(found.recipe.standardLabourCost, found.recipe.outputQuantity, oldDerived.target) : null;
      if (oldStd && compare(oldStd.pay, money(record.labourCost)) === 0) {
        const newStd = cookLabourFor(found.recipe.standardLabourCost, found.recipe.outputQuantity, derived.target);
        if (newStd) labourCost = newStd.pay;
      }
    }
  }

  const oldLines = await productionRepo.listProductionRecordLines(tx, record.id, { revision: record.revision, unreversedOnly: true });

  // ---- Reverse the old legs — stock first, ledger second (T-166's "unwind before write" order,
  // mirrored for the giving-back direction: reversing every physical leg before touching the
  // books mirrors postUsageRecord/voidUsageRecord's own ordering discipline). ----------------
  for (const line of oldLines) {
    if (!line.movementId) continue;
    if (line.direction === 'out') {
      const result = await reverseConsumption(tx, {
        orgId: record.orgId, storeId: record.storeId, locationId: record.locationId, itemId: line.itemId,
        originalMovementId: line.movementId, quantity: quantity(line.quantity),
        movedAt: new Date(`${record.producedOn}T00:00:00Z`), kind: 'production_out',
        sourceType: 'production_edit_reversal', sourceId: line.id, createdBy: actor.personId,
      });
      if (!result.ok) throw new Error(`editPostedProduction: could not reverse input line ${line.id} — ${result.reason}`);
    } else {
      const given = await reverseOwnLayer(tx, {
        orgId: record.orgId, storeId: record.storeId, locationId: record.locationId, itemId: line.itemId,
        movementId: line.movementId, quantity: quantity(line.quantity), asOf: record.producedOn,
        sourceType: 'production_edit_reversal', sourceId: line.id, createdBy: actor.personId,
      });
      if (!given.ok) return given;
    }
  }
  await productionRepo.markLinesReversed(tx, oldLines.map((l) => l.id));

  // ---- Reverse the old journal entry (never for a would-be convert — excluded above). ---------
  if (record.journalEntryId) {
    await reverseEntry(tx, {
      entryId: record.journalEntryId,
      reason: `production record ${record.id} edited — revision ${record.revision} -> ${record.revision + 1}`,
      reversalDate: record.producedOn,
      reversedBy: actor.personId,
    });
  }

  // ---- Apply the new legs. ----------------------------------------------------------------
  const newRevision = record.revision + 1;

  // ⭐ Row FIRST, movement SECOND — same ordering `postProduction` uses, and for the same reason:
  // `stock_movements.source_id` is a plain uuid, and giving every line a real row id BEFORE
  // posting means `runProductionPosting` never has to fall back to the record id (which would
  // collide on `stock_movements_source_pair_key` if two lines named the same (item, location)).
  const newInputRows = await productionRepo.insertProductionRecordLines(
    tx, record.id, newRevision,
    editInputs.map((l) => ({ direction: 'out' as const, itemId: l.itemId, quantity: l.quantity, unit: l.unit })),
  );
  // T-635 (BOSS, 25 Nov): an edit keeps each output line's existing paid / unpaid unless the form sends a new value, so a quiet reset to "paid" can never overpay.
  // A line is matched to the old output line of the same item (in order); a line for an item that had none is paid.
  const oldPaid = new Map<string, boolean[]>();
  for (const l of oldLines) if (l.direction === 'in') oldPaid.set(l.itemId, [...(oldPaid.get(l.itemId) ?? []), l.isPaid]);
  const newOutputRows = await productionRepo.insertProductionRecordLines(
    tx, record.id, newRevision,
    editOutputs.map((l) => ({
      direction: 'in' as const, itemId: l.itemId, quantity: l.quantity, unit: l.unit,
      isPaid: l.isPaid ?? oldPaid.get(l.itemId)?.shift() ?? true,
    })),
  );

  const inputs = editInputs.map((l, i) => ({ lineRowId: newInputRows[i]!.id, itemId: l.itemId, quantity: l.quantity, unit: l.unit }));
  const outputs = editOutputs.map((l, i) => ({ lineRowId: newOutputRows[i]!.id, itemId: l.itemId, quantity: l.quantity, unit: l.unit }));

  // T-650 S1: an edit with the labour box blank keeps the stored figure, EXCEPT when that figure was the automatic one (it equals the slicer pay of the OLD lines): then it follows the new lines. A typed figure, before or now, is never touched. (No flag is stored: equality with the recomputed old figure is the test.)
  if (record.kind === 'slice' && editLabour === undefined && record.performedByPersonId && (input.performedByPersonId ?? record.performedByPersonId)) {
    const names = await resolveItems(tx, record.orgId, [...oldLines, ...newOutputRows].map((l) => l.itemId));
    const asLine = (l: { itemId: string; quantity: string; unit: string; isPaid: boolean }) => ({ itemId: l.itemId, itemName: names.get(l.itemId)?.name ?? 'This item', quantity: l.quantity, unit: l.unit, isPaid: l.isPaid });
    const stored = money(record.labourCost);
    const before = await sliceLabourFor(tx, record.orgId, record.producedOn, oldLines.filter((l) => l.direction === 'in').map(asLine));
    const wasAuto = before.ok && compare(before.pay, stored) === 0;
    if (wasAuto) {
      const after = await sliceLabourFor(tx, record.orgId, record.producedOn, newOutputRows.map(asLine));
      if (after.ok) labourCost = after.pay;
    }
  }

  const result = await runProductionPosting(tx, {
    orgId: record.orgId, storeId: record.storeId, locationId: record.locationId, kind: record.kind,
    recordId: record.id, producedOn: record.producedOn,
    labourCost,
    inputs, outputs, postedBy: actor.personId, idempotencySuffix: `rev${newRevision}`,
  });
  if (!result.ok) throw new Error(`editPostedProduction: new legs refused after old ones were reversed — ${result.reason}`);
  for (let i = 0; i < result.inputMovements.length; i++) {
    await productionRepo.setLineMovement(tx, newInputRows[i]!.id, result.inputMovements[i]!.movementId);
  }
  for (let i = 0; i < result.outputMovements.length; i++) {
    await productionRepo.setLineMovement(tx, newOutputRows[i]!.id, result.outputMovements[i]!.movementId);
  }

  await productionRepo.bumpProductionRevision(tx, record.id, newRevision, result.journalEntryId, labourCost);
  if (record.kind === 'slice' && input.performedByPersonId) await productionRepo.setPerformedBy(tx, record.id, input.performedByPersonId);

  return { ok: true, revision: newRevision, journalEntryId: result.journalEntryId };
}

/** Gives back a layer THIS record created — the inverse of `stockLayersRepo.createLayer`, never
 *  FIFO-planned (an edit/void must return the EXACT layer it made, not whichever the planner
 *  would pick). Refuses if some of the output has already moved on. */
async function reverseOwnLayer(
  tx: Tx,
  input: {
    orgId: string; storeId: string; locationId: string; itemId: string; movementId: string;
    quantity: Quantity; asOf: string; sourceType: string; sourceId: string; createdBy: string;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const [layer] = await tx
    .select({ id: stockLayersTable.id, remaining: stockLayersTable.remainingQuantity })
    .from(stockLayersTable)
    .where(eq(stockLayersTable.movementId, input.movementId));
  if (!layer) {
    return { ok: false, reason: `no layer found for movement ${input.movementId} — cannot reverse this output` };
  }
  if (compareQuantity(quantity(layer.remaining), input.quantity) < 0) {
    return {
      ok: false,
      reason: `only ${layer.remaining} of this output remains on hand — the rest has already moved, so this line cannot be reversed`,
    };
  }
  await tx
    .update(stockLayersTable)
    .set({ remainingQuantity: drizzleSql`${stockLayersTable.remainingQuantity} - ${input.quantity}::numeric`, updatedAt: new Date() })
    .where(eq(stockLayersTable.id, layer.id));

  await recordMovement(tx, {
    orgId: input.orgId, storeId: input.storeId, locationId: input.locationId, itemId: input.itemId,
    movedAt: new Date(`${input.asOf}T00:00:00Z`), quantity: negate(input.quantity), kind: 'production_in',
    sourceType: input.sourceType, sourceId: input.sourceId, createdBy: input.createdBy,
  });
  return { ok: true };
}
function negate(q: Quantity): Quantity {
  // T-371 G3: minted from thousandths, never a cast onto a hand-flipped string.
  return fromThousandths(-toThousandths(q));
}

// -----------------------------------------------------------------------------------------
// Void — manager+ (`void_production`). Tolerant of a missing ledger leg (invariant 9): the
// reversal is reconstructed from the RECORD's own fields, and a missing entry is reported, never
// fabricated or a stuck record.
// -----------------------------------------------------------------------------------------
export type VoidOutcome =
  | { readonly ok: true; readonly ledgerGap: boolean; readonly ledgerGapReason: string | null }
  | { readonly ok: false; readonly reason: string };

async function voidProductionUnbatched(tx: Tx, actor: Actor, input: { recordId: string; reason: string }): Promise<VoidOutcome> {
  const record = await productionRepo.getProductionRecord(tx, input.recordId);
  if (!record) return { ok: false, reason: `production record ${input.recordId} does not exist` };
  await authorize(tx, actor, 'void_production', { storeId: record.storeId, orgId: record.orgId });
  const closedVoid = await closedStockPeriodSentence(tx, record.orgId, record.producedOn, 'voided');
  if (closedVoid) return { ok: false, reason: closedVoid };

  if (record.status !== 'posted') return { ok: false, reason: `production record ${input.recordId} is ${record.status}, not posted` };
  const reason = input.reason.trim();
  if (!reason) return { ok: false, reason: 'a void needs a reason' };

  if (await hasLiveSlicerPaymentCovering(tx, { orgId: record.orgId, recordId: record.id })) {
    return { ok: false, reason: slicerPaidSentence('voided') };
  }

  const lines = await productionRepo.listProductionRecordLines(tx, record.id, { revision: record.revision, unreversedOnly: true });

  // ⭐ Invariant 9 — proceed even when a leg is missing, from the RECORD's own fields.
  for (const line of lines) {
    if (!line.movementId) continue; // a gap in the STOCK side too — proceed and report, never invent.
    if (line.direction === 'out') {
      // ⚠️ Same date as the output-side reversal below and the ledger reversal further down —
      // `record.producedOn`, not "today". Voiding has no separate `voidedOn` input in this pass
      // (out of time budget to thread one through the UI too — see the task report); using one
      // consistent date for every leg of a single void is the load-bearing half of that trade.
      const result = await reverseConsumption(tx, {
        orgId: record.orgId, storeId: record.storeId, locationId: record.locationId, itemId: line.itemId,
        originalMovementId: line.movementId, quantity: quantity(line.quantity),
        movedAt: new Date(`${record.producedOn}T00:00:00Z`), kind: 'production_out',
        sourceType: 'production_void', sourceId: line.id, createdBy: actor.personId,
      });
      if (!result.ok) throw new Error(`voidProduction: could not reverse input line ${line.id} — ${result.reason}`);
    } else {
      const given = await reverseOwnLayer(tx, {
        orgId: record.orgId, storeId: record.storeId, locationId: record.locationId, itemId: line.itemId,
        movementId: line.movementId, quantity: quantity(line.quantity), asOf: record.producedOn,
        sourceType: 'production_void', sourceId: line.id, createdBy: actor.personId,
      });
      if (!given.ok) return given;
    }
  }
  await productionRepo.markLinesReversed(tx, lines.map((l) => l.id));

  let ledgerGap = false;
  let ledgerGapReason: string | null = null;
  if (record.journalEntryId) {
    try {
      const entry = await journalRepo.findEntryById(tx, record.journalEntryId);
      if (!entry) {
        ledgerGap = true;
        ledgerGapReason = `journal entry ${record.journalEntryId} no longer exists`;
      } else {
        await reverseEntry(tx, { entryId: record.journalEntryId, reason, reversalDate: record.producedOn, reversedBy: actor.personId });
      }
    } catch (err) {
      // ⭐ Invariant 9 — but narrowly: ONLY "the leg I expected is not there for me to reverse"
      // (already reversed by something else, or otherwise unreachable as a reversal target) is
      // tolerated here. A closed-period or frozen-location refusal is a DIFFERENT rule — invariant
      // 12 — and must still BLOCK the void, exactly as it blocks post and edit; swallowing that
      // one too would make void the one operation period locks cannot reach. `journal_entries`/
      // `journal_lines` are immutable once posted (a DB trigger refuses UPDATE/DELETE, T-105), so
      // in THIS schema "the row itself vanished" cannot happen post-FK — "already reversed" is
      // the reachable shape of "not there for me" that survives.
      const message = pgMessageOf(err);
      if (!/already reversed|does not exist/.test(message)) throw err;
      ledgerGap = true;
      ledgerGapReason = message;
    }
  }

  await productionRepo.markProductionVoid(tx, record.id, actor.personId, reason);

  return { ok: true, ledgerGap, ledgerGapReason };
}

// T-673 S2: every stock writer settles the auto sold-out state ONCE per call, on the net state (see stock/record-movement.ts).
const runProductionPosting = (...args: Parameters<typeof runProductionPostingUnbatched>): ReturnType<typeof runProductionPostingUnbatched> => withSoldOutBatch(args[0], () => runProductionPostingUnbatched(...args));
export const editPostedProduction = (...args: Parameters<typeof editPostedProductionUnbatched>): ReturnType<typeof editPostedProductionUnbatched> => withSoldOutBatch(args[0], () => editPostedProductionUnbatched(...args));
export const voidProduction = (...args: Parameters<typeof voidProductionUnbatched>): ReturnType<typeof voidProductionUnbatched> => withSoldOutBatch(args[0], () => voidProductionUnbatched(...args));
