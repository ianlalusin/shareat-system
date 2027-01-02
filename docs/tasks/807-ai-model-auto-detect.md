# T-807 - the AI hub finds new models by itself

Ian, 1 Jan 2027: "cant it be auto detect like we dont need to update code when a new model reeplaces retired ones? cant the app scan for
releases and use them instead? so no need to update code everytime?" and "yes build the automatic ai model updates next".

**Status:** spec, 1 Jan 2027 (BOSS). Migration **0376**. Builder: Sonnet. Auditor: Sonnet (schema, provider keys, the spending cap).
Read first: docs/tasks/640-ai-hub.md, 642-ai-hub-screen-redesign.md, packages/ai/src/*, packages/domain/src/ai/*.

## 1. Facts (official docs, read 1 Jan 2027)
| | Anthropic `GET https://api.anthropic.com/v1/models?limit=1000` | Google `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000` | OpenAI `GET https://api.openai.com/v1/models` |
|---|---|---|---|
| Body | `data[]`: `id`, `display_name`, `created_at` | `models[]`: `name` ("models/x"), `displayName`, `supportedGenerationMethods` | `data[]`: `id`, `created` (unix), `shutdown_date` (date or null) |
| Retired | `lifecycle` "active" / "deprecated" / "retired" (retired is left out by default) | no mark | `shutdown_date` in the past |
| Size | `line`: haiku, sonnet, opus, fable, mythos or null | none | none (the last word of the id) |
| Price | none | none | none |

Google's alias `gemini-flash-latest` always points to its newest Flash model (it may be a preview).
OpenAI `gpt-4o-mini`, `gpt-4.1-mini`, `gpt-4.1` shut down on 14 Jan 2027. `gpt-6-luna` ($0.10 in, $0.50 out per million) replaces all three. It takes
function tools on Chat Completions ONLY with `reasoning_effort: "none"`; `gpt-6.2-sol` REFUSES "none".

## 2. Goal
A retired model never needs a code change: the app finds the replacement, tests it, and uses it only when the test passes. New models appear by
themselves for a super admin to test and switch on. The monthly cap stays safe although no provider tells us a price.

## 3. Slices (one commit each, tests first)

### S1 - OpenAI's current model
- `models.ts`: the three OpenAI rows become one: `gpt-6-luna`, label "GPT-6 Luna (lowest cost)", 10 / 50. Tests that name the old ids use the new one.
- `openai.ts`: when the request has tools, send `reasoning_effort: 'none'`; if the answer is HTTP 400, send it ONCE more without that field. No tools = no field.
  The same time limit covers both tries.

### S2 - read a provider's list
- `packages/ai/src/list-models.ts`: `listProviderModels(provider, key, http)` returns `FoundModel[]`: `{ model, label, family: string | null, releasedAt: Date | null, retired: boolean }`.
  Key in a header only, GET through the same `HttpClient`, same size cap and time limit, errors as `AiProviderError`. Never logs or returns the body.
- Keep only plain text models that can answer a chat:
  - Anthropic: `line` haiku, sonnet or opus. `family` = `line`. `retired` = lifecycle "retired".
  - Google: `supportedGenerationMethods` has `generateContent`, name starts with `gemini-`, and the name has none of: image, tts, audio, live, embedding,
    robotics, computer, preview, exp; nor starts with `gemini-1` or `gemini-2`. `gemini-flash-latest` stays, labelled "Gemini Flash, always the newest". `family` = null.
  - OpenAI: `^gpt-\d+(\.\d+)?-[a-z]+$` and the last word is none of: mini, nano, audio, realtime, image, transcribe, tts, search, codex, chat, instruct, latest. `family` = last word.
    `retired` = `shutdown_date` is today or earlier (UTC).
- An entry without a usable id, or with an id over 80 characters or outside `[a-z0-9.-]`, is not offered. `listProviderModels` also returns `rawIds` (all ids) and `complete` (yes or no) for S3.

### S3 - store them (migration 0376, hand-authored, ADR-012 section 5)
`ai_models` gets: `label` text null (1 to 120), `family` text null (up to 40), `released_at`, `found_at`, `retired_at` timestamptz null, `cents_in` and `cents_out` integer null
(0 to 100000, both or neither), `replaces_model` text null (up to 80), `replaced_at` timestamptz null. `ai_settings` gets `auto_replace` boolean not null default true.
`ai_provider_keys` gets `models_checked_at` timestamptz null. Column-level UPDATE grants for the new columns, as 0284 did. No new table. Existing rows need no backfill.
- `refreshProviderModels` (domain, internal): a model on the list and not stored is inserted untested and off, with `found_at`; a stored one gets label, family, released_at, and `retired_at`
  set or cleared. A STORED model whose id is missing from the RAW list (every id the provider sent, before the filters of S2) counts as retired; a model the filters drop but the provider still lists is NOT retired. Only a complete read may retire anything: a failed, empty, unreadable or partial list (Anthropic `has_more` true, Google `nextPageToken` present, or the 2 MB cap hit) changes NOTHING.
- The list in code stays as the starting list (shown before the first check) and as the source of known prices.
- Replacing a key (`saveProviderKey`) also clears `models_checked_at`. Removing a key already removes its models.

### S4 - prices
- `priceOf(row)`: the typed price, else the price in code, else a STAND-IN. Everything that used `catalogueModel(...)` to decide a price or whether a model may be used goes through it:
  the walk in `call.ts` (today a model outside the list is silently skipped), the Test, `hub.ts`.
- Stand-in for a model a person switches on: 1000 in, 5000 out (US cents per million), dearer than any model we list.
- Stand-in for a model that replaced another by itself: three times the price of the one it replaced. ⛔ Not 1000 / 5000: that would use up the cap in a day with nobody watching, and AI would go dark.
  Written to `cents_in` / `cents_out`? NO: keep those null so the screen still asks; work it out from `replaces_model`.
- `saveModelPrice` (authorizeHub; field rules; audit `ai_model.price_set`): dollars per million, in and out, from 0.01 to 1000, two decimals. Saving the same price writes nothing.

### S5 - replace a retired model
- `replaceRetiredModel(run, orgId, provider, model, deps)`, internal to packages/domain/src/ai and NOT exported from the package: it has no `authorize`, so no screen or feature may reach it directly.
  1. Stop unless `auto_replace` is on and the model is active and `retired_at` is set (from a list just read).
  2. Pick: Anthropic = newest `released_at`, not retired, same `family`. OpenAI = the same. Google = `gemini-flash-latest`. A model that is in code but has no family takes it from the provider's list row;
     a retired model whose family is unknown has no pick.
  3. If the pick is already active, only switch the old one off. Otherwise run the Test call on it (the Test's own code, split so it can run without a person; feature `hub.test`; under the cap). Only a pass that also
     called the tool goes on.
  4. In one transaction, under the organisation's AI lock: read both rows again; if the old one is still active, switch it off and put the new one in the same place. Audit `ai_model.replaced` (before, after),
     as the organisation's system person (the way the Messenger drafter does).
  5. No pick, or a failed test: nothing changes. The old model stays, the card in S6 says so, and the fallback carries the questions.
- When it runs:
  - **On a 404** from a model in `callAi`: after the walk, read that provider's list (at most once an hour per provider, by `models_checked_at`) and replace if it is retired there. If the walk had NO answer and a
    replacement happened, walk once more, once only. ⛔ A 400, 401, 402, 403, 429 or 5xx never starts it: no credit is not retirement.
  - **Once a week**: after an answered call, a provider with a key whose `models_checked_at` is older than 7 days (or empty) is read, and its retired models replaced. One provider per call. ⛔ No new timer on the server.
  - **"Check now"** on AI hub: every provider with a key, no hourly limit.
- The refresh claims its turn first (UPDATE of `models_checked_at` with the old value in the WHERE), so two questions at once do it once. The claim is kept when the read fails.
- Nothing here may break or refuse a question: any error is swallowed after a log line that has no key, no body and no prompt.
- Automated and tool-loop calls (`automated`, `continuation`) never start the weekly check; a 404 may still start a replacement.

### S6 - the screen (`/settings/ai-hub`)
- "Check now" button beside "Fallback order", with "Last checked {date}". The flash says: "2 new models found." / "No new models." / "Google could not be checked: {plain reason}." and any swap made.
- "Not in use" becomes a table on desktop and tablet, cards on a phone (the shared table): Model, Price, Last test, buttons Test / Switch on. Badge "New" for 30 days after `found_at`. Newest first within a provider.
  A retired model that is off is not listed.
- Each model, on or off, shows its price and an **Edit** that opens one small form (shared dialog) with the two prices. With no known price it shows the badge "Price needed" and "Counted at $X in, $Y out until you type it".
- A model that came in by itself shows "Replaced {old label} on {date}". An active retired model shows a red badge "Retired" and, in the (!) circle, why no replacement was made.
- The AI limits form gets the switch "Replace retired models" (`auto_replace`) with a (!) circle explaining it.
- Home: a tile for `manage_ai_hub` only, "AI models to check", = active models that need a price or are retired. Zero = no tile, the way the other waiting tiles do it.

## 4. Out
Reading price pages; moving to another family or a dearer size by itself; switching on a NEW model that replaces nothing; a server timer; models other than text.

## 5. Tests that must fail first
1. OpenAI: tools give `reasoning_effort: none`; a 400 is retried once without it; a second 400 is a refusal.
2. Each provider's list read from a hand-written reply: what is kept, what is dropped, key never in the URL.
3. A 404 on Claude Haiku with a newer Haiku on the list: the newer one is tested, takes the same place, the old one is off, one audit row; the SAME question is answered.
4. A 402 / 400 / 401 never reads a list. A 404 while the list still has the model changes nothing.
5. The new model's test fails, or does not call the tool: nothing changes.
6. Empty list, 500, unreadable list, or a list with more pages: nothing retired. A stored model the filters drop (a preview, or a name the OpenAI pattern refuses) but the raw list still has: not retired.
7. `auto_replace` off: nothing swapped; new models still found.
8. Two questions at once: one list read, one swap.
9. Cost: a model with no price costs the stand-in; a replaced one three times the old price; a typed price wins; the reservation uses the same price.
10. A manager, and an admin without the capability, are refused on Check now and on the price; another organisation's rows are never touched.
11. No key, list body or prompt in any log line, audit row or error (extend the T-640 pins).

## 6. Proof
Pictures (1280, 1024, 390): the hub before a check, after one with a New model and a "Price needed", the price form, a replaced model, a retired one without replacement, the Home tile. Fake providers only.
Not provable here: a real provider's list with a real key. Ian presses Check now once after it is live.

## 7. Review fixes (2 Jan 2027; these win over the sections above)
- Models dropped from the code list keep their price, label and family in code and are not offered.
- The retired mark is read for every listed id, the filtered ones too.
- A replacement with no price of its own counts at 3x the nearest real price up its chain, once.
- An answer is never held back by a look for new models; only when no model answered is the 404 look awaited.
- `ai_provider_keys.models_read_at` (0376) is the last list read in full, and is what "Last checked" shows.
- A model only the code knows that a complete list no longer has is stored as retired, so it is not offered.
- A retired model cannot be switched on. Switching and reordering take the same lock as a swap.
