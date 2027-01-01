import type { vouchersRepo } from '@shareat/db';
import { givesWords } from '@shareat/domain/pos/price';

/** A batch's "Gives" words, for the lists, the batch page, the cards and the CSV. */
export const batchGives = (b: vouchersRepo.BatchSummary): string =>
  b.gives === 'items' ? givesWords({ gives: 'items', items: b.items }) : givesWords({ gives: b.gives, value: b.value!, maxOff: b.maxOff });
