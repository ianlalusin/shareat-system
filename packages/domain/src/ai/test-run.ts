/**
 * T-807 - the Test call itself, split from `testAiModel` so a replacement can run it with no person. INTERNAL and with no `authorize`: its two callers
 * (`test-model.ts` and `replace.ts`) have decided who may; it is not exported from the package.
 */
import { randomUUID } from 'node:crypto';
import { aiHubRepo, type Tx } from '@shareat/db';
import { adapterFor, costMicroPesos, errorCode, fetchHttpClient, judgeTestReply, testRequest, type AiProvider, type ChatResult, type ModelPrice } from '@shareat/ai';
import { asProviderError, failureSentence, guarded, settleUsage } from './engine';
import type { HubDeps } from './shared';

export interface TestRun {
  ok: boolean;
  toolCalling: boolean;
  latencyMs: number;
  note: string;
  /** What `ai_calls` gets for this attempt. */
  call: { tokensIn: number; tokensOut: number; costMicroPhp: number; toolCalls: number; errorCode: string | null; promptSha256: string; tokensEstimated: boolean };
}

/** Sends the tiny prompt. No transaction is open while the provider thinks. */
export async function callTestModel(provider: AiProvider, model: string, key: string, price: ModelPrice, pesosPerUsdHundredths: number, deps: HubDeps): Promise<TestRun> {
  const g = guarded(testRequest(model));
  const t0 = performance.now();
  let reply: ChatResult | null = null;
  let kind: ReturnType<typeof asProviderError> | null = null;
  try {
    reply = await adapterFor(provider).chat(g.request, key, deps.http ?? fetchHttpClient);
  } catch (e) {
    kind = asProviderError(e);
  }
  const latencyMs = Math.round(performance.now() - t0);
  const verdict = reply ? judgeTestReply(reply) : { passed: false, toolCalling: false };
  const ok = reply !== null && verdict.passed;
  const note = ok
    ? `Passed in ${latencyMs} ms. ${verdict.toolCalling ? 'It can call tools.' : 'It did not call the test tool, so treat it as plain answers only.'}`
    : kind
      ? failureSentence(kind.kind)
      : 'The model answered with nothing. Try the test again.';
  const usage = reply ? settleUsage(reply, g.request) : null;
  return {
    ok,
    toolCalling: verdict.toolCalling,
    latencyMs,
    note,
    call: {
      tokensIn: usage?.tokensIn ?? 0,
      tokensOut: usage?.tokensOut ?? 0,
      costMicroPhp: usage ? costMicroPesos(usage, price, pesosPerUsdHundredths) : 0,
      toolCalls: reply?.toolCalls.length ?? 0,
      errorCode: ok ? null : kind ? errorCode(kind) : 'empty_reply',
      promptSha256: g.sha256,
      tokensEstimated: usage?.estimated ?? false,
    },
  };
}

/** The `ai_calls` row of a paid attempt. */
export async function logTestRun(tx: Tx, orgId: string, personId: string | null, provider: AiProvider, model: string, run: TestRun): Promise<void> {
  await aiHubRepo.insertCall(tx, { orgId, storeId: null, personId, feature: 'hub.test', provider, model, latencyMs: run.latencyMs, ok: run.ok, groupRef: randomUUID(), ...run.call });
}

/** Logs the attempt and records the outcome on the model. */
export async function recordTestRun(tx: Tx, orgId: string, personId: string | null, provider: AiProvider, model: string, run: TestRun): Promise<void> {
  await logTestRun(tx, orgId, personId, provider, model, run);
  await aiHubRepo.recordTest(tx, { orgId, provider, model, ok: run.ok, toolCalling: run.toolCalling, latencyMs: run.latencyMs, note: run.note });
}
