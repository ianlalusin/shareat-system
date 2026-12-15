/**
 * T-727 rule 5 - the banner's tap, judged (`checkBannerClick`). Pure, no database.
 * [kills: a link kept on a "close" banner; a link-less "link" banner; a non-https or over-long link; an unknown behaviour]
 */
import { describe, expect, it } from 'vitest';
import { checkBannerClick, DINER_BANNER_LINK_MAX } from '../src/diner/banners';
import { RefusalError } from '@shareat/db';

const refused = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(RefusalError);
    return (e as RefusalError).userMessage;
  }
  throw new Error('expected a refusal');
};

describe('T-727 checkBannerClick', () => {
  it('close drops any typed link', () => {
    expect(checkBannerClick({ clickBehavior: 'close', linkUrl: 'https://example.com' })).toEqual({ clickBehavior: 'close', linkUrl: null });
  });
  it('link keeps a trimmed https link', () => {
    expect(checkBannerClick({ clickBehavior: 'link', linkUrl: '  https://shareat.net/promo  ' })).toEqual({ clickBehavior: 'link', linkUrl: 'https://shareat.net/promo' });
  });
  it('link without a link is refused', () => {
    expect(refused(() => checkBannerClick({ clickBehavior: 'link', linkUrl: '  ' }))).toMatch(/Add the link/);
    expect(refused(() => checkBannerClick({ clickBehavior: 'link' }))).toMatch(/Add the link/);
  });
  it('http, javascript: and spaced links are refused', () => {
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'https://exa mple.com', 'ftp://x.y', 'https://'])
      expect(refused(() => checkBannerClick({ clickBehavior: 'link', linkUrl: bad })), bad).toMatch(/https:\/\//);
  });
  it('a link over the cap is refused, one at the cap is kept', () => {
    const at = 'https://a.co/' + 'x'.repeat(DINER_BANNER_LINK_MAX - 13);
    expect(at).toHaveLength(DINER_BANNER_LINK_MAX);
    expect(checkBannerClick({ clickBehavior: 'link', linkUrl: at }).linkUrl).toBe(at);
    expect(refused(() => checkBannerClick({ clickBehavior: 'link', linkUrl: at + 'x' }))).toMatch(/at most 500/);
  });
  it('an unknown behaviour is refused', () => {
    expect(refused(() => checkBannerClick({ clickBehavior: 'open' }))).toMatch(/Choose what a tap does/);
  });
});
