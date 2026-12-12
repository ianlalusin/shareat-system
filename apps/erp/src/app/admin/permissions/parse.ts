/** T-695 - reads the "personId|kind|id" values the reset window posts (the repeated `item` field). A malformed value is dropped; the domain re-reads every row before it changes anything. */
import type { ResetItem } from '@shareat/domain';

export function parseResetItems(formData: FormData): ResetItem[] {
  const out: ResetItem[] = [];
  for (const raw of formData.getAll('item')) {
    const [personId, kind, id] = typeof raw === 'string' ? raw.split('|') : [];
    if (personId && id && (kind === 'grant' || kind === 'block')) out.push({ personId, kind, id });
  }
  return out;
}
