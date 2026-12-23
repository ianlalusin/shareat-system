import type { MoneyLine } from '@shareat/domain/money-lines';

const str = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** The rows `<MoneyLines>` posts. T-374 S5 / DEF-579: the count is judged, never clamped or defaulted. */
export function readMoneyLines(formData: FormData): MoneyLine[] {
  const lineCountRaw = str(formData, 'lineCount');
  if (!/^\d+$/.test(lineCountRaw)) {
    throw new Error("The payment lines didn't arrive complete — reload the page and try again.");
  }
  const lineCount = Number(lineCountRaw);
  if (lineCount > 50) throw new Error('An expense can carry at most 50 payment lines.');
  const lines: MoneyLine[] = [];
  for (let i = 0; i < lineCount; i++) {
    const method = str(formData, `lineMethod_${i}`);
    const amount = str(formData, `lineAmount_${i}`);
    if (!method || !amount) continue;
    lines.push({
      method: method as MoneyLine['method'],
      amount,
      moneyAccountId: str(formData, `lineAccount_${i}`) || null,
      cashRequestId: str(formData, `lineRequest_${i}`) || null,
      staffId: str(formData, `lineStaff_${i}`) || null,
      referenceNo: str(formData, `lineRef_${i}`) || null,
    });
  }
  return lines;
}
