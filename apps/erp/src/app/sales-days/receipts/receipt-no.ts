/**
 * T-737 S3: a printed receipt number is `<store code>-<till, 2 digits>-<sequence, 6 digits>` (it is never stored; the receipt row holds the till and the
 * sequence). The store code may be left off. Returns null for text that is not a number of that shape.
 */
export interface ParsedReceiptNo {
  /** Upper-cased; '' when the person left the store code off. */
  storeCode: string;
  terminalNo: number;
  terminalSeq: number;
}

export function parseReceiptNo(text: string): ParsedReceiptNo | null {
  const parts = text.trim().toUpperCase().split('-');
  const seq = parts.at(-1) ?? '';
  const till = parts.at(-2) ?? '';
  if (!/^\d{1,6}$/.test(seq) || !/^\d{1,2}$/.test(till)) return null;
  const terminalSeq = Number(seq);
  const terminalNo = Number(till);
  if (terminalSeq === 0 || terminalNo === 0) return null; // both are \d-only, so 0 is the only value below 1
  return { storeCode: parts.slice(0, -2).join('-'), terminalNo, terminalSeq };
}

/** A business date (YYYY-MM-DD) to the UTC instant its Manila day starts (UTC+8, no daylight saving). */
export function manilaDayStart(date: string): Date {
  return new Date(`${date}T00:00:00+08:00`);
}
