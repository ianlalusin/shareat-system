import { describe, expect, it } from 'vitest';
import { offeredModel } from '../src/models';

describe('T-807 the Claude 5.6 models in the code list', () => {
  it('are offered at the official prices, beside the 5.5 ones [kills: a stand-in price on a known model]', () => {
    expect(offeredModel('anthropic', 'claude-sonnet-5-6')).toMatchObject({ label: 'Claude Sonnet 5.6 (stronger)', centsPerMillionIn: 200, centsPerMillionOut: 1000, family: 'sonnet' });
    expect(offeredModel('anthropic', 'claude-opus-5-6')).toMatchObject({ label: 'Claude Opus 5.6 (strongest)', centsPerMillionIn: 400, centsPerMillionOut: 2000, family: 'opus' });
    expect(offeredModel('anthropic', 'claude-sonnet-5-5')).toBeDefined();
    expect(offeredModel('anthropic', 'claude-haiku-5-5')).toBeDefined();
  });
});
