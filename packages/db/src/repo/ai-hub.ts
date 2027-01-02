/**
 * The AI hub: provider keys, models, settings, store switches and the call log. T-640 (docs/tasks/640-ai-hub.md, migration 0284).
 *
 * SQL only, every read and write filtered by `org_id` (RLS backstops it). The domain (`packages/domain/src/ai`) owns every rule, sentence, capability and audit row.
 * Nothing here authorizes.
 *
 * ⛔ A key is never selected by a list. `listKeys` names its columns and does not include `key_envelope`; `getKeyEnvelope` is the ONE read of the ciphertext, and only
 * the domain (which holds the master key) opens it. Neither function logs.
 * ⛔ `insertCall` takes the prompt's SHA-256 and never any text. Month and day boundaries are Manila's, worked out in SQL from the database clock.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { aiCalls, aiModels, aiProviderKeys, aiSettings, aiStoreSwitches, type AiModelRow, type AiProviderName, type AiSettingsRow } from '../../schema/ai-hub';
import { persons } from '../../schema/persons';
import { stores } from '../../schema/stores';

// -------------------------------------------------------------------------------------------------------------------
// Keys
// -------------------------------------------------------------------------------------------------------------------
export interface KeyListRow {
  provider: AiProviderName;
  keyLast4: string;
  setByName: string;
  updatedAt: Date | null;
  createdAt: Date;
  modelsCheckedAt: Date | null;
  modelsReadAt: Date | null;
}

/** Every key of the org, WITHOUT the ciphertext: the provider, the last four characters, who set it and when. */
export async function listKeys(tx: Tx, orgId: string): Promise<KeyListRow[]> {
  return tx
    .select({ provider: aiProviderKeys.provider, keyLast4: aiProviderKeys.keyLast4, setByName: persons.displayName, updatedAt: aiProviderKeys.updatedAt, createdAt: aiProviderKeys.createdAt, modelsCheckedAt: aiProviderKeys.modelsCheckedAt, modelsReadAt: aiProviderKeys.modelsReadAt })
    .from(aiProviderKeys)
    .innerJoin(persons, eq(persons.id, aiProviderKeys.setBy))
    .where(eq(aiProviderKeys.orgId, orgId))
    .orderBy(asc(aiProviderKeys.provider));
}

/** The row's id and the last four characters (never the ciphertext). */
export async function getKeyMeta(tx: Tx, orgId: string, provider: AiProviderName): Promise<{ id: string; keyLast4: string } | null> {
  const [row] = await tx
    .select({ id: aiProviderKeys.id, keyLast4: aiProviderKeys.keyLast4 })
    .from(aiProviderKeys)
    .where(and(eq(aiProviderKeys.orgId, orgId), eq(aiProviderKeys.provider, provider)));
  return row ?? null;
}

/** The ONE read of the ciphertext. The caller decrypts it in memory and never returns it. */
export async function getKeyEnvelope(tx: Tx, orgId: string, provider: AiProviderName): Promise<string | null> {
  const [row] = await tx.select({ envelope: aiProviderKeys.keyEnvelope }).from(aiProviderKeys).where(and(eq(aiProviderKeys.orgId, orgId), eq(aiProviderKeys.provider, provider)));
  return row?.envelope ?? null;
}

export async function upsertKey(tx: Tx, input: { orgId: string; provider: AiProviderName; keyEnvelope: string; keyLast4: string; setBy: string }): Promise<{ id: string }> {
  const [row] = await tx
    .insert(aiProviderKeys)
    .values(input)
    .onConflictDoUpdate({
      target: [aiProviderKeys.orgId, aiProviderKeys.provider],
      set: { keyEnvelope: input.keyEnvelope, keyLast4: input.keyLast4, setBy: input.setBy, updatedAt: sql`now()`, modelsCheckedAt: null, modelsReadAt: null },
    })
    .returning({ id: aiProviderKeys.id });
  return { id: row!.id };
}

/**
 * Replacing a key puts every model of that provider back to untested and off (a new key may belong to a different account, so what was tested no longer holds). Returns how many
 * models were reset. Their test results, tool fact and place in the order are cleared in one statement, so the active/priority CHECK holds.
 */
export async function resetModelsOfProvider(tx: Tx, orgId: string, provider: AiProviderName): Promise<number> {
  const rows = await tx
    .update(aiModels)
    .set({ active: false, priority: null, passedAt: null, toolCalling: null, lastTestOk: null, lastTestAt: null, lastTestLatencyMs: null, lastTestNote: null, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider)))
    .returning({ id: aiModels.id });
  return rows.length;
}

/** Removes a provider's key and, first, its models (a model cannot outlive its key). Returns whether a key was there and how many models went with it. */
export async function deleteKeyWithModels(tx: Tx, orgId: string, provider: AiProviderName): Promise<{ keyRemoved: boolean; modelsRemoved: number }> {
  const models = await tx.delete(aiModels).where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider))).returning({ id: aiModels.id });
  const keys = await tx.delete(aiProviderKeys).where(and(eq(aiProviderKeys.orgId, orgId), eq(aiProviderKeys.provider, provider))).returning({ id: aiProviderKeys.id });
  return { keyRemoved: keys.length > 0, modelsRemoved: models.length };
}

// -------------------------------------------------------------------------------------------------------------------
// Models
// -------------------------------------------------------------------------------------------------------------------
export type ModelRow = AiModelRow;

export async function listModels(tx: Tx, orgId: string): Promise<ModelRow[]> {
  return tx.select().from(aiModels).where(eq(aiModels.orgId, orgId)).orderBy(asc(aiModels.provider), asc(aiModels.model));
}

export async function getModel(tx: Tx, orgId: string, provider: AiProviderName, model: string): Promise<ModelRow | null> {
  const [row] = await tx.select().from(aiModels).where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, model)));
  return row ?? null;
}

/** The active models, first choice first. Ties (which the screen never makes) break by id so the order is always the same. */
export async function listActiveModels(tx: Tx, orgId: string): Promise<ModelRow[]> {
  return tx.select().from(aiModels).where(and(eq(aiModels.orgId, orgId), eq(aiModels.active, true))).orderBy(asc(aiModels.priority), asc(aiModels.id));
}

export interface TestOutcome {
  orgId: string;
  provider: AiProviderName;
  model: string;
  ok: boolean;
  /** Only read when `ok`. */
  toolCalling: boolean;
  latencyMs: number;
  note: string;
}

/**
 * Records a Test call. A pass sets `passed_at` and the tool-calling fact; a fail records the note and leaves `passed_at`, `tool_calling` and `active` as they were
 * (a failed test never switches an active model off, and never makes an untested one usable).
 */
export async function recordTest(tx: Tx, t: TestOutcome): Promise<void> {
  const base = { lastTestOk: t.ok, lastTestAt: sql`now()`, lastTestLatencyMs: t.latencyMs, lastTestNote: t.note, updatedAt: sql`now()` };
  const onPass = t.ok ? { toolCalling: t.toolCalling, passedAt: sql`now()` } : {};
  await tx
    .insert(aiModels)
    .values({ orgId: t.orgId, provider: t.provider, model: t.model, lastTestOk: t.ok, lastTestAt: sql`now()`, lastTestLatencyMs: t.latencyMs, lastTestNote: t.note, ...(t.ok ? { toolCalling: t.toolCalling, passedAt: sql`now()` } : {}) })
    .onConflictDoUpdate({ target: [aiModels.orgId, aiModels.provider, aiModels.model], set: { ...base, ...onPass } });
}

/** `recordTest` for a model that is already stored: a row removed meanwhile (with its key, say) stays removed. */
export async function recordTestIfStored(tx: Tx, t: TestOutcome): Promise<void> {
  await tx
    .update(aiModels)
    .set({ lastTestOk: t.ok, lastTestAt: sql`now()`, lastTestLatencyMs: t.latencyMs, lastTestNote: t.note, updatedAt: sql`now()`, ...(t.ok ? { toolCalling: t.toolCalling, passedAt: sql`now()` } : {}) })
    .where(and(eq(aiModels.orgId, t.orgId), eq(aiModels.provider, t.provider), eq(aiModels.model, t.model)));
}

export async function nextPriority(tx: Tx, orgId: string): Promise<number> {
  const [row] = await tx
    .select({ top: sql<number | null>`max(${aiModels.priority})` })
    .from(aiModels)
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.active, true)));
  return Number(row?.top ?? 0) + 1;
}

export async function setActive(tx: Tx, orgId: string, provider: AiProviderName, model: string, active: boolean, priority: number | null): Promise<void> {
  await tx
    .update(aiModels)
    .set({ active, priority: active ? priority : null, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, model)));
}

export async function setPriority(tx: Tx, orgId: string, provider: AiProviderName, model: string, priority: number): Promise<void> {
  await tx
    .update(aiModels)
    .set({ priority, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, model), eq(aiModels.active, true)));
}

// -------------------------------------------------------------------------------------------------------------------
// T-807: what the provider's list says, and who reads it
// -------------------------------------------------------------------------------------------------------------------
export interface ListedModelInfo {
  model: string;
  label: string;
  family: string | null;
  releasedAt: Date | null;
}

export async function insertFoundModel(tx: Tx, orgId: string, provider: AiProviderName, info: ListedModelInfo, foundAt: Date | null): Promise<void> {
  await tx.insert(aiModels).values({ orgId, provider, ...info, foundAt }).onConflictDoNothing();
}

/** The list's words for a stored model. `retired` sets `retired_at` once (and keeps it), or clears it. */
export async function updateModelInfo(tx: Tx, orgId: string, provider: AiProviderName, info: ListedModelInfo, retired: boolean): Promise<void> {
  await tx
    .update(aiModels)
    .set({ label: info.label, family: info.family, releasedAt: info.releasedAt, retiredAt: retired ? sql`coalesce(${aiModels.retiredAt}, now())` : null, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, info.model)));
}

/** Marks a stored model retired, or not, without touching the list's other words (it is on the list but filtered out, or gone from it). */
export async function setModelRetired(tx: Tx, orgId: string, provider: AiProviderName, model: string, retired: boolean): Promise<void> {
  await tx
    .update(aiModels)
    .set({ retiredAt: retired ? sql`coalesce(${aiModels.retiredAt}, now())` : null, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, model)));
}

/** Claims this provider's turn to be read: true only when `models_checked_at` is still `seen`, so two questions at once read once. */
export async function claimModelsCheck(tx: Tx, orgId: string, provider: AiProviderName, seen: Date | null, at: Date): Promise<boolean> {
  const rows = await tx
    .update(aiProviderKeys)
    .set({ modelsCheckedAt: at })
    .where(
      and(
        eq(aiProviderKeys.orgId, orgId),
        eq(aiProviderKeys.provider, provider),
        seen === null ? isNull(aiProviderKeys.modelsCheckedAt) : sql`date_trunc('milliseconds', ${aiProviderKeys.modelsCheckedAt}) = ${seen.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: aiProviderKeys.id });
  return rows.length === 1;
}

export async function markModelsRead(tx: Tx, orgId: string, provider: AiProviderName, at: Date): Promise<void> {
  await tx
    .update(aiProviderKeys)
    .set({ modelsReadAt: at })
    .where(and(eq(aiProviderKeys.orgId, orgId), eq(aiProviderKeys.provider, provider)));
}

export async function setModelPrice(tx: Tx, orgId: string, provider: AiProviderName, model: string, centsIn: number, centsOut: number): Promise<void> {
  await tx
    .insert(aiModels)
    .values({ orgId, provider, model, centsIn, centsOut })
    .onConflictDoUpdate({ target: [aiModels.orgId, aiModels.provider, aiModels.model], set: { centsIn, centsOut, updatedAt: sql`now()` } });
}

export async function markReplacement(tx: Tx, orgId: string, provider: AiProviderName, model: string, replaces: string): Promise<void> {
  await tx
    .update(aiModels)
    .set({ replacesModel: replaces, replacedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(aiModels.orgId, orgId), eq(aiModels.provider, provider), eq(aiModels.model, model)));
}

// -------------------------------------------------------------------------------------------------------------------
// Settings and store switches
// -------------------------------------------------------------------------------------------------------------------
export type SettingsRow = AiSettingsRow;

export async function getSettings(tx: Tx, orgId: string): Promise<SettingsRow | null> {
  const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.orgId, orgId));
  return row ?? null;
}

export interface SettingsValues {
  enabled: boolean;
  monthlyCapPesos: number;
  dailyLimitPerPerson: number;
  pesosPerUsdHundredths: number;
  warnAtPercent: number;
  autoReplace: boolean;
}

export async function upsertSettings(tx: Tx, orgId: string, values: SettingsValues, updatedBy: string): Promise<{ id: string }> {
  const [row] = await tx
    .insert(aiSettings)
    .values({ orgId, ...values, updatedAt: sql`now()`, updatedBy })
    .onConflictDoUpdate({ target: [aiSettings.orgId], set: { ...values, updatedAt: sql`now()`, updatedBy } })
    .returning({ id: aiSettings.id });
  return { id: row!.id };
}

export interface StoreSwitchRow {
  storeId: string;
  storeName: string;
  storeCode: string;
  enabled: boolean;
}

/** Every store of the org with its switch (no row means on). */
export async function listStoreSwitches(tx: Tx, orgId: string): Promise<StoreSwitchRow[]> {
  const rows = await tx
    .select({ storeId: stores.id, storeName: stores.name, storeCode: stores.code, enabled: aiStoreSwitches.enabled })
    .from(stores)
    .leftJoin(aiStoreSwitches, eq(aiStoreSwitches.storeId, stores.id))
    .where(eq(stores.orgId, orgId))
    .orderBy(asc(stores.name));
  return rows.map((r) => ({ storeId: r.storeId, storeName: r.storeName, storeCode: r.storeCode, enabled: r.enabled ?? true }));
}

/** True unless the store has a switch row set to off. A store that is not the org's has no row either, so it reads as on: the caller checks the store belongs to the org. */
export async function isStoreOn(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [row] = await tx.select({ enabled: aiStoreSwitches.enabled }).from(aiStoreSwitches).where(and(eq(aiStoreSwitches.orgId, orgId), eq(aiStoreSwitches.storeId, storeId)));
  return row?.enabled ?? true;
}

export async function upsertStoreSwitch(tx: Tx, orgId: string, storeId: string, enabled: boolean, updatedBy: string): Promise<{ id: string }> {
  const [row] = await tx
    .insert(aiStoreSwitches)
    .values({ orgId, storeId, enabled, updatedAt: sql`now()`, updatedBy })
    .onConflictDoUpdate({ target: [aiStoreSwitches.storeId], set: { enabled, updatedAt: sql`now()`, updatedBy } })
    .returning({ id: aiStoreSwitches.id });
  return { id: row!.id };
}

export async function storeBelongsToOrg(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [row] = await tx.select({ id: stores.id }).from(stores).where(and(eq(stores.orgId, orgId), eq(stores.id, storeId)));
  return !!row;
}

// -------------------------------------------------------------------------------------------------------------------
// The call log
// -------------------------------------------------------------------------------------------------------------------
export interface CallInsert {
  orgId: string;
  storeId: string | null;
  personId: string | null;
  feature: string;
  provider: AiProviderName;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costMicroPhp: number;
  latencyMs: number;
  toolCalls: number;
  ok: boolean;
  errorCode: string | null;
  /** SHA-256 hex of the prompt as sent. The text itself is never passed to this layer. */
  promptSha256: string;
  groupRef: string;
  /** True when the provider reported no usage (or zero) and the tokens were estimated from the text (about 4 characters a token). */
  tokensEstimated: boolean;
}

export async function insertCall(tx: Tx, row: CallInsert): Promise<void> {
  await tx.insert(aiCalls).values(row);
}

/** The start of the current Manila calendar month, as an instant, for an SQL comparison. */
const MONTH_START = sql`(date_trunc('month', timezone('Asia/Manila', now())) at time zone 'Asia/Manila')`;
/** The start of the current Manila day, as an instant. */
const DAY_START = sql`(date_trunc('day', timezone('Asia/Manila', now())) at time zone 'Asia/Manila')`;

/**
 * The error code of a RESERVATION row. Before a provider is called, the router writes one row of this code carrying the worst-case cost of the call, under the per-organisation
 * lock, so two calls at the edge of the cap cannot both pass the check. Once any later row of the same `group_ref` exists (the answer, or a failed attempt) the reservation no
 * longer counts: only the real cost does. A reservation with nothing after it (a call in flight, or a process that died) counts as spent and as one question asked.
 * Append-only still holds: nothing is ever updated.
 */
export const RESERVED_CODE = 'reserved';
const SETTLED = sql`exists (select 1 from ai_calls s where s.org_id = c.org_id and s.group_ref = c.group_ref and s.id <> c.id)`;
/** A row that still counts: everything except a reservation that has been followed by a real row. Always used with the alias `c`. */
const LIVE = sql`(c.error_code is distinct from ${RESERVED_CODE} or not ${SETTLED})`;

/**
 * Takes the organisation's AI spending lock for the rest of the transaction (check the cap, the daily limit, then write the reservation, all under it). A transaction-scoped
 * advisory lock on a hash of the organisation and 'ai_cap': it never blocks another organisation and is released at commit.
 */
export async function lockOrgAiCap(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${orgId}:ai_cap`}, 0))`);
}

/** What this Manila month has cost so far, in micro-pesos (every attempt, the hub's own test calls included, plus calls still in flight at their reserved cost). */
export async function spendThisMonthMicro(tx: Tx, orgId: string): Promise<number> {
  const rows = (await tx.execute(
    sql`select coalesce(sum(c.cost_micro_php), 0)::text as total from ai_calls c where c.org_id = ${orgId} and c.created_at >= ${MONTH_START} and ${LIVE}`,
  )) as unknown as { total: string }[];
  return Number(rows[0]?.total ?? 0);
}

/** Questions this person has had answered today (Manila), plus any in flight. The hub's own test calls are not questions, and neither is a later step of one question's tool loop (`<feature>.step`, T-641). */
export async function answeredToday(tx: Tx, orgId: string, personId: string): Promise<number> {
  const rows = (await tx.execute(
    sql`select count(*)::int as n from ai_calls c
        where c.org_id = ${orgId} and c.person_id = ${personId} and c.feature <> 'hub.test' and c.feature not like '%.step' and c.created_at >= ${DAY_START}
          and (c.ok or (c.error_code = ${RESERVED_CODE} and not ${SETTLED}))`,
  )) as unknown as { n: number }[];
  return Number(rows[0]?.n ?? 0);
}

export interface UsageRow {
  key: string;
  label: string;
  calls: number;
  costMicroPhp: number;
}

/** This month's spend per feature, biggest first. */
export async function usageByFeatureThisMonth(tx: Tx, orgId: string): Promise<UsageRow[]> {
  const rows = (await tx.execute(
    sql`select c.feature as key, c.feature as label, count(*)::int as calls, coalesce(sum(c.cost_micro_php), 0)::text as cost
        from ai_calls c where c.org_id = ${orgId} and c.created_at >= ${MONTH_START} and ${LIVE} group by c.feature order by sum(c.cost_micro_php) desc, c.feature`,
  )) as unknown as { key: string; label: string; calls: number; cost: string }[];
  return rows.map((r) => ({ key: r.key, label: r.label, calls: Number(r.calls), costMicroPhp: Number(r.cost) }));
}

/** This month's spend per person, biggest first. Calls with no person (a system job) are grouped as one row with no name. */
export async function usageByPersonThisMonth(tx: Tx, orgId: string): Promise<UsageRow[]> {
  const rows = (await tx.execute(
    sql`select coalesce(c.person_id::text, '-') as key, coalesce(p.display_name, 'System') as label, count(*)::int as calls, coalesce(sum(c.cost_micro_php), 0)::text as cost
        from ai_calls c left join persons p on p.id = c.person_id
        where c.org_id = ${orgId} and c.created_at >= ${MONTH_START} and ${LIVE}
        group by c.person_id, p.display_name order by sum(c.cost_micro_php) desc, 2`,
  )) as unknown as { key: string; label: string; calls: number; cost: string }[];
  return rows.map((r) => ({ key: r.key, label: r.label, calls: Number(r.calls), costMicroPhp: Number(r.cost) }));
}
