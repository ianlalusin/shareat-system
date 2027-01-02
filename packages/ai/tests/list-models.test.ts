import { describe, expect, it } from 'vitest';
import { AiProviderError } from '../src/errors';
import type { HttpClient, HttpRequest } from '../src/http';
import { listProviderModels } from '../src/list-models';

/** T-807 S2: each provider's model list, from hand-written replies in the documented shape. No network. */
const KEY = 'sk-test-0123456789abcdefghijklmnop-ZZZZ';
const NOW = new Date('2027-01-01T12:00:00Z');

function fake(status: number, reply: unknown): { http: HttpClient; seen: HttpRequest[] } {
  const seen: HttpRequest[] = [];
  return {
    seen,
    http: async (req) => {
      seen.push(req);
      return { status, body: typeof reply === 'string' ? reply : JSON.stringify(reply) };
    },
  };
}

const LONG_ID = `claude-${'x'.repeat(90)}`;
const anthropic = {
  data: [
    { id: 'claude-haiku-6', display_name: 'Claude Haiku 6', created_at: '2026-12-20T00:00:00Z', lifecycle: 'active', line: 'haiku' },
    { id: 'claude-sonnet-4', display_name: 'Claude Sonnet 4', created_at: '2025-05-01T00:00:00Z', lifecycle: 'retired', line: 'sonnet' },
    { id: 'claude-opus-6', display_name: 'Claude Opus 6', created_at: '2026-11-01T00:00:00Z', lifecycle: 'deprecated', line: 'opus' },
    { id: 'claude-fable-5', display_name: 'Claude Fable 5', line: 'fable' },
    { id: 'claude-other', display_name: 'Other', line: null },
    { display_name: 'no id', line: 'haiku' },
    { id: 'Claude_Bad', line: 'haiku' },
    { id: LONG_ID, line: 'haiku' },
  ],
  has_more: false,
};
const gen = (name: string) => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] });
const google = {
  models: [
    { ...gen('gemini-4-hydrogen'), displayName: 'Gemini 4 Hydrogen' },
    { ...gen('gemini-flash-latest'), displayName: 'Gemini Flash Latest' },
    gen('gemini-4-image'),
    gen('gemini-4-preview'),
    gen('gemini-4-exp'),
    gen('gemini-4-flash-tts'),
    gen('gemini-4-live'),
    gen('gemini-3.5-transcribe'),
    gen('gemini-omni-1.2-flash'),
    gen('gemini-nano-banana-3'),
    gen('gemini-1.5-pro'),
    gen('gemini-2.0-flash'),
    { name: 'models/gemini-4-vectors', supportedGenerationMethods: ['embedContent'] },
    gen('gemma-4'),
  ],
};
const openai = {
  data: [
    { id: 'gpt-6-luna', created: 1_790_000_000, shutdown_date: null },
    { id: 'gpt-6.2-sol', created: 1_795_000_000 },
    { id: 'gpt-4.1-mini', shutdown_date: '2027-01-14' },
    { id: 'gpt-5-terra', shutdown_date: '2027-01-01' },
    { id: 'gpt-5-sol', shutdown_date: '2027-01-02' },
    { id: 'gpt-4o', shutdown_date: null },
    { id: 'gpt-6-codex', shutdown_date: null },
    { id: 'gpt-6-nano', shutdown_date: null },
    { id: 'gpt-6-luna-2027-01-01', shutdown_date: null },
    { id: 'whisper-1' },
  ],
};

describe('T-807 listing a provider', () => {
  it('Anthropic: haiku, sonnet and opus only, family from line, retired from lifecycle; one GET with the key in a header [kills: fable on offer, a key in the URL]', async () => {
    const f = fake(200, anthropic);
    const r = await listProviderModels('anthropic', KEY, f.http, NOW);
    expect(r.models).toEqual([
      { model: 'claude-haiku-6', label: 'Claude Haiku 6', family: 'haiku', releasedAt: new Date('2026-12-20T00:00:00Z'), retired: false },
      { model: 'claude-sonnet-4', label: 'Claude Sonnet 4', family: 'sonnet', releasedAt: new Date('2025-05-01T00:00:00Z'), retired: true },
      { model: 'claude-opus-6', label: 'Claude Opus 6', family: 'opus', releasedAt: new Date('2026-11-01T00:00:00Z'), retired: false },
    ]);
    expect(r.rawIds).toEqual(['claude-haiku-6', 'claude-sonnet-4', 'claude-opus-6', 'claude-fable-5', 'claude-other', 'Claude_Bad', LONG_ID]);
    expect(r.complete).toBe(true);
    const sent = f.seen[0]!;
    expect(sent).toMatchObject({ method: 'GET', url: 'https://api.anthropic.com/v1/models?limit=1000', body: '' });
    expect(sent.headers['x-api-key']).toBe(KEY);
    expect(sent.headers['anthropic-version']).toBeTruthy();
    expect(sent.url).not.toContain(KEY);
  });

  it('Google: plain text Gemini only, the latest alias named, family null [kills: a preview or an image model on offer]', async () => {
    const f = fake(200, google);
    const r = await listProviderModels('google', KEY, f.http, NOW);
    expect(r.models).toEqual([
      { model: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', family: null, releasedAt: null, retired: false },
      { model: 'gemini-flash-latest', label: 'Gemini Flash, always the newest', family: null, releasedAt: null, retired: false },
    ]);
    expect(r.rawIds).toHaveLength(14);
    for (const id of ['gemini-4-preview', 'gemini-3.5-transcribe', 'gemini-omni-1.2-flash', 'gemini-nano-banana-3']) expect(r.rawIds).toContain(id);
    expect(f.seen[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
    expect(f.seen[0]!.headers['x-goog-api-key']).toBe(KEY);
    expect(f.seen[0]!.url).not.toContain(KEY);
  });

  it('OpenAI: gpt-N-word only, not mini or nano, family is the last word, retired when shut down today or earlier (UTC) [kills: a shut-down model offered, codex on offer]', async () => {
    const f = fake(200, openai);
    const r = await listProviderModels('openai', KEY, f.http, NOW);
    expect(r.models.map((m) => [m.model, m.family, m.retired])).toEqual([
      ['gpt-6-luna', 'luna', false],
      ['gpt-6.2-sol', 'sol', false],
      ['gpt-5-terra', 'terra', true],
      ['gpt-5-sol', 'sol', false],
    ]);
    expect(r.models[0]).toMatchObject({ label: 'GPT-6 Luna', releasedAt: new Date(1_790_000_000 * 1000) });
    expect(f.seen[0]!.url).toBe('https://api.openai.com/v1/models');
    expect(f.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('the retired mark is read for every listed id, those the filters drop too [kills: a shut-down gpt-4o-mini never marked]', async () => {
    const o = await listProviderModels('openai', KEY, fake(200, { data: [{ id: 'gpt-4o-mini', shutdown_date: '2026-01-14' }, { id: 'gpt-4.1', shutdown_date: '2027-01-14' }, { id: 'gpt-6-codex', shutdown_date: '2027-01-01' }, { id: 'gpt-6-luna' }] }).http, NOW);
    expect(o.retiredIds).toEqual(['gpt-4o-mini', 'gpt-6-codex']);
    const a = await listProviderModels('anthropic', KEY, fake(200, { data: [{ id: 'claude-fable-4', line: 'fable', lifecycle: 'retired' }, { id: 'claude-haiku-6', line: 'haiku', lifecycle: 'active' }] }).http, NOW);
    expect(a.retiredIds).toEqual(['claude-fable-4']);
  });

  it('a partial or empty list is not complete [kills: retiring models that are only on the next page]', async () => {
    expect((await listProviderModels('anthropic', KEY, fake(200, { ...anthropic, has_more: true }).http, NOW)).complete).toBe(false);
    expect((await listProviderModels('google', KEY, fake(200, { ...google, nextPageToken: 'abc' }).http, NOW)).complete).toBe(false);
    for (const [p, body] of [['anthropic', { data: [] }], ['openai', { data: [] }], ['google', { models: [] }]] as const) {
      expect((await listProviderModels(p, KEY, fake(200, body).http, NOW)).complete, p).toBe(false);
    }
  });

  it('a failure is an AiProviderError that holds neither the key nor the body [kills: a provider reply in an error]', async () => {
    const echo = { error: { message: `Incorrect API key provided: ${KEY}` } };
    for (const p of ['anthropic', 'google', 'openai'] as const) {
      for (const [status, body, kind] of [[500, echo, 'server'], [401, echo, 'auth'], [200, '<html>', 'bad_response'], [200, { nothing: 1 }, 'bad_response']] as const) {
        const err = await listProviderModels(p, KEY, fake(status, body).http, NOW).then(() => null, (e: unknown) => e);
        expect(err, `${p} ${status}`).toBeInstanceOf(AiProviderError);
        expect((err as AiProviderError).kind).toBe(kind);
        expect((err as Error).message).not.toContain(KEY.slice(0, 12));
        expect((err as Error).message).not.toContain('Incorrect');
      }
    }
  });
});
