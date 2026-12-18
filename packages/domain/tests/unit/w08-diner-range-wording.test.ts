import { describe, expect, it } from 'vitest';
import { lobbyDinerRangeRefusal } from '../../src/lobby/refusal';

describe('W-08 diner range refusal wording', () => {
  it('one diner reads singular; more read plural with the range', () => {
    expect(lobbyDinerRangeRefusal(1).userMessage).toBe('This table has 1 diner. Choose diner 1.');
    expect(lobbyDinerRangeRefusal(4).userMessage).toBe('This table has 4 diners. Choose a diner from 1 to 4.');
  });
});
