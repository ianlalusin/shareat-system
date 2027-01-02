/**
 * T-640 - the models an admin may pick, as a LIST IN CODE (never typed: a mistyped model name took v1's Ask ERP down on 2026-08-20).
 * Adding or retiring a model is a change to this file. A listed model is still unusable until its Test call passes on the Settings screen.
 *
 * Prices are US cents per one million tokens, as published by each provider when this was written. They are what the cost in pesos is
 * worked out from, so a price change at a provider is a change here; check them before relying on the monthly cap for a new model.
 */
import type { AiProvider } from './types';

export interface CatalogueModel {
  readonly provider: AiProvider;
  readonly model: string;
  readonly label: string;
  readonly centsPerMillionIn: number;
  readonly centsPerMillionOut: number;
  /** The kind a retired model is replaced within, known even once the provider no longer lists it. */
  readonly family?: string;
  /** Dropped from the list: a model already stored keeps its price and label, but nobody is offered it. */
  readonly noLongerOffered?: boolean;
}

export const MODEL_CATALOGUE: readonly CatalogueModel[] = [
  // Claude prices: Anthropic first-party rates as of Nov 2026 (Haiku 5.5: $0.10/$0.50 per MTok up to 100K-token prompts; Sonnet 5.5: $2/$10).
  { provider: 'anthropic', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fast, lowest cost)', centsPerMillionIn: 10, centsPerMillionOut: 50, family: 'haiku' },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (stronger)', centsPerMillionIn: 200, centsPerMillionOut: 1000, family: 'sonnet' },
  { provider: 'anthropic', model: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (stronger)', centsPerMillionIn: 200, centsPerMillionOut: 1000, family: 'sonnet' },
  { provider: 'anthropic', model: 'claude-opus-5-6', label: 'Claude Opus 5.6 (strongest)', centsPerMillionIn: 400, centsPerMillionOut: 2000, family: 'opus' },
  // Gemini prices: Google's paid Standard tier on 1 Jan 2027. Thinking is billed as output.
  { provider: 'google', model: 'gemini-helium', label: 'Gemini Helium (newest, fast)', centsPerMillionIn: 150, centsPerMillionOut: 750 },
  { provider: 'google', model: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (fast)', centsPerMillionIn: 150, centsPerMillionOut: 750 },
  { provider: 'google', model: 'gemini-4-neon', label: 'Gemini 4 Neon (stronger, paid Google account only)', centsPerMillionIn: 300, centsPerMillionOut: 1500 },
  { provider: 'openai', model: 'gpt-6-luna', label: 'GPT-6 Luna (lowest cost)', centsPerMillionIn: 10, centsPerMillionOut: 50, family: 'luna' },
];

const dropped = (provider: AiProvider, model: string, label: string, centsPerMillionIn: number, centsPerMillionOut: number, family?: string): CatalogueModel => ({ provider, model, label, centsPerMillionIn, centsPerMillionOut, ...(family ? { family } : {}), noLongerOffered: true });

const NO_LONGER_OFFERED: readonly CatalogueModel[] = [
  dropped('google', 'gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite (lowest cost)', 10, 40),
  dropped('google', 'gemini-2.5-flash', 'Gemini 2.5 Flash (fast, low cost)', 30, 250),
  dropped('google', 'gemini-2.5-pro', 'Gemini 2.5 Pro (stronger)', 125, 1000),
  dropped('openai', 'gpt-4o-mini', 'GPT-4o mini (lowest cost)', 15, 60, 'luna'),
  dropped('openai', 'gpt-4.1-mini', 'GPT-4.1 mini (fast, low cost)', 40, 160, 'luna'),
  dropped('openai', 'gpt-4.1', 'GPT-4.1 (stronger)', 200, 800, 'luna'),
];

/** What the code knows about a model, offered or not: its price, label and family. */
export function catalogueModel(provider: string, model: string): CatalogueModel | undefined {
  return offeredModel(provider, model) ?? NO_LONGER_OFFERED.find((m) => m.provider === provider && m.model === model);
}

/** A model an admin may still pick from the list in code. */
export function offeredModel(provider: string, model: string): CatalogueModel | undefined {
  return MODEL_CATALOGUE.find((m) => m.provider === provider && m.model === model);
}
