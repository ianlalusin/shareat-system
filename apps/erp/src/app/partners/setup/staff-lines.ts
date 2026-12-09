/** T-694 - the staff box on the setup screen: one person per line, `Last name, First name, Position`. Pure, so a test can run it. */
import type { PartnerStaff } from '@shareat/domain';

export const SETUP_POSITIONS = ['Cashier', 'Kitchen Staff', 'Server', 'Dishwasher', 'Slicer', 'Inventory Staff'] as const;

export function parseStaffLines(text: string): { staff: PartnerStaff[]; problem: string | null } {
  const staff: PartnerStaff[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i]!.split(',').map((p) => p.trim());
    const [last, first, position] = parts;
    const pos = SETUP_POSITIONS.find((p) => p.toLowerCase() === (position ?? '').toLowerCase());
    if (parts.length !== 3 || !last || !first || !pos) {
      return { staff, problem: `Staff line ${i + 1} should read: Last name, First name, Position. The position is one of ${SETUP_POSITIONS.join(', ')}.` };
    }
    staff.push({ last, first, middle: null, position: pos });
  }
  return { staff, problem: null };
}
