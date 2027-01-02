/**
 * T-807 - what models a provider offers right now. One GET, the key in a header only, through the same `HttpClient` (same size cap, same time limit).
 * Only plain text models that can answer a chat are offered. The reply body is never logged or returned.
 */
import { AiProviderError } from './errors';
import type { HttpClient } from './http';
import { LIST_ENDPOINT } from './adapters/list-endpoints';
import { asArray, asObject, asString, okJson, type Json } from './adapters/parse';
import type { AiProvider } from './types';

export interface FoundModel {
  readonly model: string;
  readonly label: string;
  readonly family: string | null;
  readonly releasedAt: Date | null;
  readonly retired: boolean;
}

export interface ProviderList {
  readonly models: FoundModel[];
  /** Every id the provider sent, before any filter: a stored model missing from here is gone. */
  readonly rawIds: string[];
  /** Every listed id the provider marks as shut down or retired, filtered or not. */
  readonly retiredIds: string[];
  /** False for an empty or partial list: such a list may never retire anything. */
  readonly complete: boolean;
}

const TIMEOUT_MS = 30_000;
const MAX_LABEL = 120;
const MAX_FAMILY = 40;
const USABLE_ID = /^[a-z0-9.-]{1,80}$/;

const dateOf = (v: unknown): Date | null => {
  const d = typeof v === 'string' ? new Date(v) : typeof v === 'number' && v > 0 ? new Date(v * 1000) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const labelOf = (v: unknown, fallback: string): string => (asString(v).trim() || fallback).slice(0, MAX_LABEL);

function isRetired(provider: AiProvider, e: Json, now: Date): boolean {
  if (provider === 'anthropic') return asString(e.lifecycle) === 'retired';
  if (provider !== 'openai') return false;
  const shutdown = asString(e.shutdown_date).slice(0, 10);
  return shutdown !== '' && Date.parse(shutdown) <= now.getTime();
}

function anthropicModel(e: Json, id: string): FoundModel | null {
  const line = asString(e.line);
  if (line !== 'haiku' && line !== 'sonnet' && line !== 'opus') return null;
  return { model: id, label: labelOf(e.display_name, id), family: line, releasedAt: dateOf(e.created_at), retired: false };
}

const GOOGLE_NOT_TEXT = /image|tts|audio|live|embedding|robotics|computer|preview|exp|transcribe|omni|banana/;

function googleModel(e: Json, id: string): FoundModel | null {
  if (!asArray(e.supportedGenerationMethods).includes('generateContent')) return null;
  if (!id.startsWith('gemini-') || id.startsWith('gemini-1') || id.startsWith('gemini-2') || GOOGLE_NOT_TEXT.test(id)) return null;
  const label = id === 'gemini-flash-latest' ? 'Gemini Flash, always the newest' : labelOf(e.displayName, id);
  return { model: id, label, family: null, releasedAt: null, retired: false };
}

const OPENAI_SHAPE = /^gpt-\d+(\.\d+)?-[a-z]+$/;
const OPENAI_NOT_CHAT = new Set(['mini', 'nano', 'audio', 'realtime', 'image', 'transcribe', 'tts', 'search', 'codex', 'chat', 'instruct', 'latest']);

function openaiModel(e: Json, id: string): FoundModel | null {
  if (!OPENAI_SHAPE.test(id)) return null;
  const [, version, word] = id.split('-') as [string, string, string];
  if (OPENAI_NOT_CHAT.has(word)) return null;
  const label = `GPT-${version} ${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  return { model: id, label, family: word.slice(0, MAX_FAMILY), releasedAt: dateOf(e.created), retired: false };
}

export async function listProviderModels(provider: AiProvider, apiKey: string, http: HttpClient, now: Date = new Date()): Promise<ProviderList> {
  const endpoint = LIST_ENDPOINT[provider];
  const json = okJson(await http({ method: 'GET', url: endpoint.url, headers: endpoint.headers(apiKey), body: '', timeoutMs: TIMEOUT_MS }));
  const entries = json[endpoint.field];
  if (!Array.isArray(entries)) throw new AiProviderError('bad_response');

  const models: FoundModel[] = [];
  const rawIds: string[] = [];
  const retiredIds: string[] = [];
  for (const entry of entries) {
    const e = asObject(entry);
    const id = provider === 'google' ? asString(e.name).replace(/^models\//, '') : asString(e.id);
    if (!id) continue;
    rawIds.push(id);
    const retired = isRetired(provider, e, now);
    if (retired) retiredIds.push(id);
    if (!USABLE_ID.test(id)) continue;
    const found = provider === 'anthropic' ? anthropicModel(e, id) : provider === 'google' ? googleModel(e, id) : openaiModel(e, id);
    if (found) models.push({ ...found, retired });
  }
  const partial = json.has_more === true || asString(json.nextPageToken) !== '';
  return { models, rawIds, retiredIds, complete: rawIds.length > 0 && !partial };
}
