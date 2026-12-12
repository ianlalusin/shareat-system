import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-699 audit fix - the Loan check column of the review list. A booked day's loan check is not computed (listBookedReviewDays), so its cell must not say "Not used" (a booked Grab day that
 * DID deduct a loan would be misreported). Read from source, like the other review-screen shape tests: DayRows is a private server component.
 */
const page = readFileSync(join(__dirname, '..', 'src', 'app', 'channel-settlements', 'review', 'page.tsx'), 'utf8');

describe('T-699 loan column: "Not used" only when the check ran', () => {
  it('the work list renders its rows with loanChecked, the booked section with loanChecked={false} [kills: a booked Grab day shown as "Not used"]', () => {
    expect(page).toMatch(/<DayRows key=\{r\.lineId\} row=\{r\} previous=\{slice\.items\[i - 1\]\}[^>]*\bloanChecked \/>/);
    expect(page).toMatch(/<DayRows key=\{r\.lineId\} row=\{r\} previous=\{data\.booked\.days\[i - 1\]\}[^>]*loanChecked=\{false\} \/>/);
  });

  it('the cell says "Not used" only under loanChecked, and otherwise shows a dash with the sentence for a screen reader [kills: "Not used" for an unchecked row]', () => {
    expect(page).toMatch(/\{loan \? \(\s*<Badge tone=\{loan\.tone\} label=\{loan\.label\} \/>\s*\) : loanChecked \? \(\s*'Not used'\s*\) : \(\s*<span title="Open the day to see">[\s\S]*?—[\s\S]*?Open the day to see/);
  });

  it('a booked day is never rejected, so the Actions column does not scan the booked page', () => {
    expect(page).toMatch(/const showActions = data\.isAdminReopen && data\.list\.days\.some\(\(r\) => r\.reviewState === 'rejected'\);/);
  });
});
