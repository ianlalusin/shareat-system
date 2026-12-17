import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildDraftsFacts, draftsWouldPostCheck, DRAFTS_CHECK_FAILED } from '@shareat/domain/business-rules';
import { posStoreListReasonOf, POS_STORE_LIST_SENTENCES } from '../src/app/settings/pos-link/store-list-reason';
import { FenceView } from '../src/app/settings/pos-tablet/PendingSalesFence';
import { PENDING_UNREADABLE_SENTENCE } from '../src/app/settings/pos-tablet/pending-sales';

/** T-663 S-14 - a failed draft preview says "Couldn't check drafts."; an empty preview says nothing. MUTANT: the old `.catch(() => [])`. */
describe('S-14 draft preview', () => {
  it('failed preview -> warn sentence; empty preview -> no verdict', () => {
    const failed = draftsWouldPostCheck.run(buildDraftsFacts(null), {} as never);
    expect(failed).toMatchObject({ level: 'warn', sentence: DRAFTS_CHECK_FAILED });
    expect(draftsWouldPostCheck.run(buildDraftsFacts([]), {} as never)).toBeNull();
  });
});

/** T-663 S-16 - three causes, three sentences. */
describe('S-16 POS store list', () => {
  it('not configured / wrong key / unreachable are told apart', () => {
    const a = posStoreListReasonOf(Object.assign(new Error('x'), { name: 'PosNotConfiguredError' }));
    const b = posStoreListReasonOf(Object.assign(new Error('x'), { name: 'PosUnreachableError', kind: 'refused' }));
    const c = posStoreListReasonOf(Object.assign(new Error('x'), { name: 'PosUnreachableError', kind: 'unreachable' }));
    expect([a, b, c]).toEqual(['not_configured', 'refused', 'unreachable']);
    expect(new Set([a, b, c].map((r) => POS_STORE_LIST_SENTENCES[r])).size).toBe(3);
  });
});

/** T-663 S-17 - an unreadable outbox is not "nothing waiting". */
describe('S-17 pending sales fence', () => {
  const html = (p: { count: number | null; unreadable?: boolean }) => renderToStaticMarkup(createElement(FenceView, { ...p, children: createElement('i') }));
  it('unreadable shows the sentence; readable zero shows nothing', () => {
    expect(html({ count: null, unreadable: true })).toContain(PENDING_UNREADABLE_SENTENCE.replaceAll("'", '&#x27;'));
    expect(html({ count: 0 })).not.toContain('read this tablet');
  });
});
