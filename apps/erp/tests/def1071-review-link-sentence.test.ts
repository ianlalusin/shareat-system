// DEF-1071: the Customer app settings sentence must match the rule - the Google review link is offered at ANY rating
// (packages/domain/src/diner/feedback.ts, T-738 rule 11), never "enough stars".
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync(new URL('../src/app/settings/customer-app/ReviewLinkSection.tsx', import.meta.url), 'utf8');

describe('DEF-1071 review link sentence', () => {
  it('says every diner who leaves feedback is offered the link. Kills: the old "enough stars" sentence', () => {
    expect(src).toContain('Every diner who leaves feedback is offered the Google review link below.');
    expect(src).not.toContain('enough stars');
  });
});
