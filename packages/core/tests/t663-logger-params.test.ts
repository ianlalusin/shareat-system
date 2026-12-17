import { describe, expect, it } from 'vitest';
import { errorFields } from '../src/logger';

/** T-663 - a drizzle "Failed query" message carries the row values after "params:". Logged errors must not. Synthetic values only. */
describe('T-663 errorFields - query params never logged', () => {
  it('drops "params: ..." on the same line', () => {
    const f = errorFields(new Error('Failed query: insert into t (a) values ($1) params: 1,secret'));
    expect(f.errMessage).not.toContain('secret');
    expect(f.errMessage).toContain('Failed query');
  });
  it('drops "params" when it starts a new line', () => {
    const f = errorFields(new Error('Failed query: insert into t (a) values ($1)\nparams: 1,secret'));
    expect(f.errMessage).not.toContain('secret');
    expect(f.errMessage).not.toContain('params');
  });
});
