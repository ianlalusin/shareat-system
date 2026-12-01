import { RefusalError } from '@shareat/db';
import { describe, expect, it } from 'vitest';
import { tillLogFields } from './refusal';

describe('POS-FIX review: the Till logs real errors', () => {
  it('a non-refusal is logged with its name and code', () => {
    expect(tillLogFields(Object.assign(new TypeError('boom'), { code: '42P01' }))).toEqual({ route: '/pos/till', errorName: 'TypeError', code: '42P01' });
  });
  it('a refusal is not logged (the plain sentence is the story)', () => {
    expect(tillLogFields(new RefusalError('not set up', 'This tablet is not set up as a till.'))).toBeNull();
  });
});
