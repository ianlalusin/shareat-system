import { describe, expect, it } from 'vitest';
import { DINER_BANNER_EDIT } from '../src/app/settings/customer-app/typed-forms';
import { keepTyping, typedFor } from '../src/lib/keep-typing';

describe('DEF-1109: DINER_BANNER_EDIT keeps picked photo across refused saves', () => {
  it('includes imageFileId and imageRemoved in DINER_BANNER_EDIT', () => {
    expect(DINER_BANNER_EDIT.fields).toContain('imageFileId');
    expect(DINER_BANNER_EDIT.fields).toContain('imageRemoved');
  });

  it('round-trips imageFileId and imageRemoved through keepTyping and typedFor', () => {
    const fd = new FormData();
    fd.set('imageFileId', 'file-123');
    fd.set('imageRemoved', '1');
    fd.set('clickBehavior', 'link');
    fd.set('linkUrl', 'https://example.com');
    fd.set('sortOrder', '2');
    fd.set('active', 'on');

    const kept = keepTyping(fd, DINER_BANNER_EDIT, 'banner-1', { actorId: 'person-1', stale: false });
    expect(kept).toBeDefined();
    const view = typedFor({ typed: kept }, DINER_BANNER_EDIT, 'banner-1', 'person-1');
    expect(view?.kind).toBe('typed');
    if (view?.kind === 'typed') {
      expect(view.fields.imageFileId).toBe('file-123');
      expect(view.fields.imageRemoved).toBe('1');
    }
  });
});
