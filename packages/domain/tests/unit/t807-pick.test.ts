import { describe, expect, it } from 'vitest';
import { pickReplacement } from '../../src/ai/replace';

/** T-807 S5: which model would take a retired one's place. */
type Row = Parameters<typeof pickReplacement>[1];
const row = (provider: string, model: string, over: Record<string, unknown> = {}) => ({ provider, model, family: null, releasedAt: null, retiredAt: null, ...over }) as unknown as Row;

describe('T-807 pickReplacement', () => {
  it('Google is always the newest-Flash alias, and nothing when the alias is not there [kills: a preview or a dearer model picked]', () => {
    const old = row('google', 'gemini-old');
    const alias = row('google', 'gemini-flash-latest');
    expect(pickReplacement([old, row('google', 'gemini-4-neon'), alias], old)).toBe(alias);
    expect(pickReplacement([old, row('google', 'gemini-4-neon')], old)).toBeNull();
    expect(pickReplacement([alias], alias)).toBeNull();
  });

  it('OpenAI and Anthropic: the newest released of the same family that is not retired; none for an unknown family [kills: another family or a dearer size]', () => {
    const old = row('openai', 'gpt-9-luna', { family: 'luna' });
    const a = row('openai', 'gpt-10-luna', { family: 'luna', releasedAt: new Date('2026-01-01') });
    const b = row('openai', 'gpt-11-luna', { family: 'luna', releasedAt: new Date('2026-06-01') });
    const gone = row('openai', 'gpt-12-luna', { family: 'luna', releasedAt: new Date('2026-12-01'), retiredAt: new Date() });
    const other = row('openai', 'gpt-12-sol', { family: 'sol', releasedAt: new Date('2026-12-01') });
    expect(pickReplacement([old, a, b, gone, other], old)).toBe(b);
    expect(pickReplacement([a, b], row('openai', 'gpt-mystery'))).toBeNull();
  });
});
